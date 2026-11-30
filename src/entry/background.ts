/**
 * Ephemeral MV3 background script (Chrome Service Worker / Firefox Event Page).
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * Strictly stateless across events — never relies on persistent module-level mutable state.
 * Silent first-run UX: never opens an onboarding tab on install or update.
 */

import { DEFAULT_USER_SETTINGS } from "../core/presets/schema.js";
import { getExtApi, type MessageSenderLike } from "../platforms/webext/api.js";
import type { ContentToBackgroundMessage } from "../platforms/webext/messaging.js";
import { SETTINGS_STORAGE_KEY } from "../platforms/webext/storage.js";

const ext = getExtApi();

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

ext.runtime.onMessage.addListener((message: unknown, sender: MessageSenderLike) => {
  if (typeof message !== "object" || message === null) return undefined;
  const candidate = message as Partial<ContentToBackgroundMessage>;
  if (candidate.type !== "KB_UPDATE_BADGE") return undefined;

  const tabId = sender.tab?.id;
  if (typeof tabId !== "number" || !ext.action) return undefined;

  const count = typeof candidate.count === "number" && candidate.count > 0 ? Math.floor(candidate.count) : 0;
  const text = count > 0 ? String(count) : "";

  void (async () => {
    try {
      await ext.action?.setBadgeText({ tabId, text });
      if (count > 0) {
        await ext.action?.setBadgeBackgroundColor({ tabId, color: "#2563eb" });
      }
    } catch {
      // Tab may have closed before badge updated.
    }
  })();

  return undefined;
});
