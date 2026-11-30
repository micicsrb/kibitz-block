/**
 * Ephemeral MV3 background script (Chrome Service Worker / Firefox Event Page).
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * Strictly stateless across events; never relies on persistent module-level mutable state.
 * Silent first-run UX: never opens an onboarding tab on install or update.
 */

import { DEFAULT_USER_SETTINGS } from "../core/presets/schema.js";
import { getExtApi, type MessageSenderLike, type StorageAreaLike } from "../platforms/webext/api.js";
import type { ContentToBackgroundMessage } from "../platforms/webext/messaging.js";
import { SETTINGS_STORAGE_KEY } from "../platforms/webext/storage.js";

const ext = getExtApi();
const BADGE_OWNERS_KEY = "kbBadgeOwners:v1";
const MAX_BADGE_OWNER_ENTRIES = 64;

let badgeUpdateQueue: Promise<unknown> = Promise.resolve();

function getBadgeOwnerStorage(): StorageAreaLike {
  return ext.storage.session ?? ext.storage.local;
}

async function readBadgeOwners(): Promise<Record<string, number>> {
  try {
    const record = await getBadgeOwnerStorage().get(BADGE_OWNERS_KEY);
    const raw = record[BADGE_OWNERS_KEY];
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return {};
    }
    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === "number" && Number.isInteger(v) && v >= 0) {
        clean[k] = v;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

async function writeBadgeOwners(owners: Record<string, number>): Promise<void> {
  try {
    const entries = Object.entries(owners);
    const bounded =
      entries.length > MAX_BADGE_OWNER_ENTRIES
        ? Object.fromEntries(entries.slice(entries.length - MAX_BADGE_OWNER_ENTRIES))
        : owners;
    await getBadgeOwnerStorage().set({ [BADGE_OWNERS_KEY]: bounded });
  } catch {
    // Non-fatal badge ownership persistence failure.
  }
}

function enqueueBadgeTask(fn: () => Promise<void>): void {
  badgeUpdateQueue = badgeUpdateQueue.then(fn, fn).catch(() => {
    // Keep background badge queue alive across transient closed-tab errors.
  });
}

ext.runtime.onInstalled?.addListener(() => {
  void (async () => {
    try {
      const existing = await ext.storage.sync.get(SETTINGS_STORAGE_KEY);
      if (!existing[SETTINGS_STORAGE_KEY]) {
        await ext.storage.sync.set({ [SETTINGS_STORAGE_KEY]: DEFAULT_USER_SETTINGS });
      }
    } catch {
      // Ignore transient storage unavailability during install.
    }
  })();
});

ext.tabs?.onRemoved?.addListener((tabId: number) => {
  const tabKey = String(tabId);
  enqueueBadgeTask(async () => {
    const owners = await readBadgeOwners();
    if (tabKey in owners) {
      delete owners[tabKey];
      await writeBadgeOwners(owners);
    }
  });
});

ext.runtime.onMessage.addListener((message: unknown, sender: MessageSenderLike) => {
  if (typeof message !== "object" || message === null) return undefined;
  const candidate = message as Partial<ContentToBackgroundMessage>;
  if (candidate.type !== "KB_UPDATE_BADGE") return undefined;

  const tabId = sender.tab?.id;
  if (typeof tabId !== "number" || !ext.action) return undefined;

  const frameId = typeof sender.frameId === "number" ? sender.frameId : 0;
  const count =
    typeof candidate.count === "number" && candidate.count > 0 ? Math.floor(candidate.count) : 0;
  const tabKey = String(tabId);

  enqueueBadgeTask(async () => {
    try {
      const owners = await readBadgeOwners();

      if (count > 0) {
        delete owners[tabKey];
        owners[tabKey] = frameId;
        await writeBadgeOwners(owners);
        await ext.action?.setBadgeText({ tabId, text: String(count) });
        await ext.action?.setBadgeBackgroundColor({ tabId, color: "#2563eb" });
        return;
      }

      // Ignore count: 0 resets from idle/non-owning subframes so they never wipe another frame's badge.
      if (frameId !== 0 && owners[tabKey] !== frameId) {
        return;
      }

      if (tabKey in owners) {
        delete owners[tabKey];
        await writeBadgeOwners(owners);
      }
      await ext.action?.setBadgeText({ tabId, text: "" });
    } catch {
      // Tab may have closed before badge updated.
    }
  });

  return undefined;
});
