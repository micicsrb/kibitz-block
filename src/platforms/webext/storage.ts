/**
 * Quota-safe storage.sync (user settings & per-channel presets) and storage.local (flags/diagnostics).
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import {
  createChannelPresetKey,
  DEFAULT_USER_SETTINGS,
  normalizeChannelPreset,
  normalizeUserSettings,
} from "../../core/presets/schema.js";
import type {
  CanvasProbeStatus,
  ChannelPreset,
  PlatformId,
  UserSettings,
} from "../../core/types.js";
import { getExtApi, type StorageChange } from "./api.js";

export const SETTINGS_STORAGE_KEY = "settings:v1";
export const PRESET_KEY_PREFIX = "preset:v1:";
const FIRST_RUN_TOAST_KEY = "firstRunToastShown";
const LAST_CANVAS_PROBE_KEY = "lastCanvasProbe";

export async function loadSettings(): Promise<UserSettings> {
  try {
    const ext = getExtApi();
    const record = await ext.storage.sync.get(SETTINGS_STORAGE_KEY);
    return normalizeUserSettings(record[SETTINGS_STORAGE_KEY]);
  } catch {
    return { ...DEFAULT_USER_SETTINGS };
  }
}

export async function saveSettings(patch: Partial<UserSettings>): Promise<UserSettings> {
  const current = await loadSettings();
  const next = normalizeUserSettings({ ...current, ...patch });
  const ext = getExtApi();
  await ext.storage.sync.set({ [SETTINGS_STORAGE_KEY]: next });
  return next;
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

export async function saveChannelPreset(preset: ChannelPreset): Promise<ChannelPreset> {
  const normalized = normalizeChannelPreset(preset);
  if (!normalized) {
    throw new Error("KibitzBlock: Refused to store invalid ChannelPreset.");
  }
  const ext = getExtApi();
  const key = createChannelPresetKey(normalized.platform, normalized.channelId);
  await ext.storage.sync.set({ [key]: normalized });
  return normalized;
}

export async function deleteChannelPreset(
  platform: PlatformId,
  channelId: string,
): Promise<void> {
  const ext = getExtApi();
  const key = createChannelPresetKey(platform, channelId);
  await ext.storage.sync.remove(key);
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
