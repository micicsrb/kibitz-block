/**
 * Quota-safe storage.sync (user settings & per-channel presets) and storage.local (bounded LRU ROI cache, flags, diagnostics).
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { mergeCachedRoiEntries } from "../../core/presets/mask-merge.js";
import {
  canonicalizeChannelId,
  createCachedRoiKey,
  createChannelPresetKey,
  DEFAULT_USER_SETTINGS,
  normalizeCachedChannelRois,
  normalizeChannelPreset,
  normalizeUserSettings,
  SCHEMA_VERSION,
} from "../../core/presets/schema.js";
import type {
  CachedChannelRois,
  CachedRoiEntry,
  CanvasProbeStatus,
  ChannelPreset,
  PlatformId,
  UserSettings,
} from "../../core/types.js";
import { getExtApi, type StorageChange } from "./api.js";

export const SETTINGS_STORAGE_KEY = "settings:v1";
export const PRESET_KEY_PREFIX = "preset:v1:";
export const ROI_CACHE_KEY_PREFIX = "cache:v1:";
export const MAX_CACHED_ROI_CHANNELS = 100;
export const SYNC_QUOTA_BYTES_PER_ITEM = 8_192;
const ROI_CACHE_TOUCH_INTERVAL_MS = 60 * 60 * 1000;
const FIRST_RUN_TOAST_KEY = "firstRunToastShown";
const LAST_CANVAS_PROBE_KEY = "lastCanvasProbe";

let settingsWriteQueue: Promise<unknown> = Promise.resolve();

function utf8ByteLength(str: string): number {
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * Compute UTF-8 byte size of a storage.sync item (key + JSON-serialized value),
 * matching Chromium's QUOTA_BYTES_PER_ITEM (8,192 bytes) limit.
 */
export function estimateSyncItemBytes(key: string, value: unknown): number {
  const serialized = JSON.stringify(value) ?? "";
  return utf8ByteLength(key) + utf8ByteLength(serialized);
}

export async function loadSettings(): Promise<UserSettings> {
  try {
    const ext = getExtApi();
    const record = await ext.storage.sync.get(SETTINGS_STORAGE_KEY);
    return normalizeUserSettings(record[SETTINGS_STORAGE_KEY]);
  } catch {
    return { ...DEFAULT_USER_SETTINGS, channelRules: {} };
  }
}

/**
 * Persist a partial UserSettings patch via a serialized async queue so rapid checkbox
 * toggles never clobber each other through stale read-modify-write races.
 * Quota or transient storage.sync failures are caught cleanly without unhandled rejections.
 */
export async function saveSettings(patch: Partial<UserSettings>): Promise<UserSettings> {
  const run = async (): Promise<UserSettings> => {
    const current = await loadSettings();
    const next = normalizeUserSettings({ ...current, ...patch });
    try {
      const ext = getExtApi();
      await ext.storage.sync.set({ [SETTINGS_STORAGE_KEY]: next });
      return next;
    } catch {
      return next;
    }
  };

  const task = settingsWriteQueue.then(run, run);
  settingsWriteQueue = task.catch(() => {
    // Keep queue healthy if an unexpected error occurs.
  });
  return task;
}

/**
 * Reset UserSettings (preferences and channel rules) back to Schema v1 defaults.
 * Preserves saved per-channel presets.
 */
export async function resetSettingsToDefaults(): Promise<UserSettings> {
  const run = async (): Promise<UserSettings> => {
    const defaults: UserSettings = { ...DEFAULT_USER_SETTINGS, channelRules: {} };
    try {
      const ext = getExtApi();
      await ext.storage.sync.set({ [SETTINGS_STORAGE_KEY]: defaults });
    } catch {
      // Non-fatal fallback; caller still receives defaults.
    }
    return defaults;
  };

  const task = settingsWriteQueue.then(run, run);
  settingsWriteQueue = task.catch(() => {
    // Keep queue healthy.
  });
  return task;
}

export async function loadChannelPreset(
  platform: PlatformId,
  channelId: string,
): Promise<ChannelPreset | null> {
  try {
    const ext = getExtApi();
    const key = createChannelPresetKey(platform, channelId);
    const record = await ext.storage.sync.get(key);
    return normalizeChannelPreset(record[key]);
  } catch {
    return null;
  }
}

/**
 * Save a validated ChannelPreset to storage.sync.
 * Returns the normalized preset on success, or null if invalid, over per-item sync quota,
 * or rejected by quota/rate limits.
 */
export async function saveChannelPreset(preset: ChannelPreset): Promise<ChannelPreset | null> {
  const normalized = normalizeChannelPreset(preset);
  if (!normalized) {
    return null;
  }
  const key = createChannelPresetKey(normalized.platform, normalized.channelId);
  if (estimateSyncItemBytes(key, normalized) > SYNC_QUOTA_BYTES_PER_ITEM) {
    return null;
  }
  try {
    const ext = getExtApi();
    await ext.storage.sync.set({ [key]: normalized });
    return normalized;
  } catch {
    return null;
  }
}

/**
 * Delete a per-channel preset from storage.sync.
 * Returns true on success and false if storage.sync rejects.
 */
export async function deleteChannelPreset(
  platform: PlatformId,
  channelId: string,
): Promise<boolean> {
  try {
    const ext = getExtApi();
    const key = createChannelPresetKey(platform, channelId);
    await ext.storage.sync.remove(key);
    return true;
  } catch {
    return false;
  }
}

/**
 * List all user-saved per-channel presets stored in storage.sync, sorted newest first.
 */
export async function listAllChannelPresets(): Promise<ChannelPreset[]> {
  try {
    const ext = getExtApi();
    const all = await ext.storage.sync.get(null);
    const presets: ChannelPreset[] = [];
    for (const [key, value] of Object.entries(all)) {
      if (!key.startsWith(PRESET_KEY_PREFIX)) continue;
      const normalized = normalizeChannelPreset(value);
      if (normalized) {
        presets.push(normalized);
      }
    }
    presets.sort((a, b) => b.updatedAt - a.updatedAt);
    return presets;
  } catch {
    return [];
  }
}

export async function getFirstRunToastShown(): Promise<boolean> {
  try {
    const ext = getExtApi();
    const record = await ext.storage.local.get(FIRST_RUN_TOAST_KEY);
    return record[FIRST_RUN_TOAST_KEY] === true;
  } catch {
    return false;
  }
}

export async function markFirstRunToastShown(): Promise<void> {
  try {
    const ext = getExtApi();
    await ext.storage.local.set({ [FIRST_RUN_TOAST_KEY]: true });
  } catch {
    // Non-fatal; toast will simply stay silent on next load once storage is writable.
  }
}

export async function saveCanvasProbeDiagnostic(status: CanvasProbeStatus): Promise<void> {
  try {
    const ext = getExtApi();
    await ext.storage.local.set({
      [LAST_CANVAS_PROBE_KEY]: {
        status,
        checkedAt: Date.now(),
      },
    });
  } catch {
    // Non-fatal diagnostic write.
  }
}

/**
 * Load auto-detected eval bar ROIs cached for a channel in storage.local (`cache:v1:<platform>:<channelId>`).
 */
export async function loadCachedChannelRois(
  platform: PlatformId,
  channelId: string,
): Promise<CachedChannelRois | null> {
  const canonical = canonicalizeChannelId(platform, channelId);
  if (!canonical) return null;

  try {
    const ext = getExtApi();
    const key = createCachedRoiKey(platform, canonical);
    const record = await ext.storage.local.get(key);
    const normalized = normalizeCachedChannelRois(record[key]);
    if (!normalized) return null;

    const now = Date.now();
    if (now - normalized.lastAccessedAt >= ROI_CACHE_TOUCH_INTERVAL_MS) {
      const touched: CachedChannelRois = {
        ...normalized,
        lastAccessedAt: now,
      };
      void ext.storage.local.set({ [key]: touched }).catch(() => {
        // Non-fatal LRU timestamp touch.
      });
      return touched;
    }

    return normalized;
  } catch {
    return null;
  }
}

/**
 * Upsert auto-detected eval bar ROIs for a channel strictly into storage.local,
 * enforcing a bounded LRU cap (`maxEntries`) so storage.local never bloats.
 */
export async function saveCachedChannelRois(
  platform: PlatformId,
  channelId: string,
  incomingRois: readonly CachedRoiEntry[],
  maxEntries = MAX_CACHED_ROI_CHANNELS,
): Promise<CachedChannelRois | null> {
  const canonical = canonicalizeChannelId(platform, channelId);
  if (!canonical || incomingRois.length === 0) return null;

  try {
    const ext = getExtApi();
    const key = createCachedRoiKey(platform, canonical);
    const existingRecord = await ext.storage.local.get(key);
    const existing = normalizeCachedChannelRois(existingRecord[key]);
    const mergedRois = mergeCachedRoiEntries(existing?.rois ?? [], incomingRois);
    if (mergedRois.length === 0) return null;

    const next = normalizeCachedChannelRois({
      schemaVersion: SCHEMA_VERSION,
      platform,
      channelId: canonical,
      rois: mergedRois,
      lastAccessedAt: Date.now(),
    });
    if (!next) return null;

    await ext.storage.local.set({ [key]: next });
    await evictExcessCachedChannelRois(Math.max(1, Math.floor(maxEntries)));
    return next;
  } catch {
    return null;
  }
}

/**
 * Delete cached auto-detected ROIs for a single channel from storage.local.
 */
export async function deleteCachedChannelRois(
  platform: PlatformId,
  channelId: string,
): Promise<void> {
  const canonical = canonicalizeChannelId(platform, channelId);
  if (!canonical) return;

  try {
    const ext = getExtApi();
    const key = createCachedRoiKey(platform, canonical);
    await ext.storage.local.remove(key);
  } catch {
    // Non-fatal cache cleanup.
  }
}

/**
 * Remove all locally cached auto-detected channel ROIs (`cache:v1:*`) from storage.local.
 * Returns the number of cached channel entries cleared.
 */
export async function clearAllCachedChannelRois(): Promise<number> {
  try {
    const ext = getExtApi();
    const all = await ext.storage.local.get(null);
    const keys = Object.keys(all).filter((key) => key.startsWith(ROI_CACHE_KEY_PREFIX));
    if (keys.length === 0) return 0;
    await ext.storage.local.remove(keys);
    return keys.length;
  } catch {
    return 0;
  }
}

async function evictExcessCachedChannelRois(maxEntries: number): Promise<void> {
  const ext = getExtApi();
  const all = await ext.storage.local.get(null);
  const entries: Array<{ key: string; lastAccessedAt: number }> = [];

  for (const [key, value] of Object.entries(all)) {
    if (!key.startsWith(ROI_CACHE_KEY_PREFIX)) continue;
    const normalized = normalizeCachedChannelRois(value);
    entries.push({
      key,
      lastAccessedAt: normalized?.lastAccessedAt ?? 0,
    });
  }

  if (entries.length <= maxEntries) return;

  entries.sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
  const toRemove = entries.slice(0, entries.length - maxEntries).map((e) => e.key);
  if (toRemove.length > 0) {
    await ext.storage.local.remove(toRemove);
  }
}

/**
 * Subscribe to sync storage changes for settings and per-channel presets.
 */
export function onSyncStorageChanged(
  callback: (changes: Record<string, StorageChange>) => void,
): () => void {
  const ext = getExtApi();
  const listener = (changes: Record<string, StorageChange>, areaName: string): void => {
    if (areaName !== "sync") return;
    callback(changes);
  };
  ext.storage.onChanged.addListener(listener);
  return () => {
    ext.storage.onChanged.removeListener(listener);
  };
}
