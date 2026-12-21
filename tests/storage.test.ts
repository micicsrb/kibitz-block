/**
 * Unit tests for serialized, quota-safe storage.sync & storage.local helpers.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { afterEach, describe, expect, it } from "vitest";
import { SCHEMA_VERSION } from "../src/core/presets/schema.js";
import type { ChannelPreset } from "../src/core/types.js";
import type { ExtensionApi, StorageAreaLike } from "../src/platforms/webext/api.js";
import {
  clearAllCachedChannelRois,
  deleteChannelPreset,
  listAllChannelPresets,
  loadSettings,
  resetSettingsToDefaults,
  saveCachedChannelRois,
  saveChannelPreset,
  saveSettings,
} from "../src/platforms/webext/storage.js";

interface MockStorageOptions {
  delayMs?: number;
  failSyncSet?: boolean;
  failSyncRemove?: boolean;
}

function createMockArea(
  store: Map<string, unknown>,
  opts: { delayMs?: number; failSet?: boolean; failRemove?: boolean } = {},
): StorageAreaLike {
  const maybeDelay = async (): Promise<void> => {
    if (opts.delayMs && opts.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, opts.delayMs));
    }
  };

  return {
    async get(keys?: string | string[] | Record<string, unknown> | null) {
      await maybeDelay();
      if (keys === null || keys === undefined) {
        return Object.fromEntries(store.entries());
      }
      if (typeof keys === "string") {
        return store.has(keys) ? { [keys]: structuredClone(store.get(keys)) } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) {
          if (store.has(k)) out[k] = structuredClone(store.get(k));
        }
        return out;
      }
      const out: Record<string, unknown> = {};
      for (const [k, def] of Object.entries(keys)) {
        out[k] = store.has(k) ? structuredClone(store.get(k)) : def;
      }
      return out;
    },
    async set(items: Record<string, unknown>) {
      await maybeDelay();
      if (opts.failSet) {
        throw new Error("MAX_WRITE_OPERATIONS_PER_MINUTE quota exceeded");
      }
      for (const [k, v] of Object.entries(items)) {
        store.set(k, structuredClone(v));
      }
    },
    async remove(keys: string | string[]) {
      await maybeDelay();
      if (opts.failRemove) {
        throw new Error("Quota exceeded on remove");
      }
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        store.delete(k);
      }
    },
  };
}

function installMockExtensionApi(options: MockStorageOptions = {}): {
  syncStore: Map<string, unknown>;
  localStore: Map<string, unknown>;
} {
  const syncStore = new Map<string, unknown>();
  const localStore = new Map<string, unknown>();
  const mockApi: ExtensionApi = {
    storage: {
      sync: createMockArea(syncStore, {
        delayMs: options.delayMs,
        failSet: options.failSyncSet,
        failRemove: options.failSyncRemove,
      }),
      local: createMockArea(localStore),
      onChanged: {
        addListener() {},
        removeListener() {},
      },
    },
    runtime: {
      getURL: (path: string) => `chrome-extension://test/${path}`,
      sendMessage: async () => undefined,
      onMessage: {
        addListener() {},
        removeListener() {},
      },
    },
  };

  (globalThis as unknown as { browser?: ExtensionApi }).browser = mockApi;
  return { syncStore, localStore };
}

function samplePreset(): ChannelPreset {
  return {
    schemaVersion: SCHEMA_VERSION,
    platform: "youtube",
    channelId: "@gothamchess",
    displayName: "GothamChess",
    updatedAt: 1700000000000,
    variants: [
      {
        id: "default",
        name: "Default",
        masks: [
          {
            id: "m1",
            role: "eval",
            rect: { x: 0.1, y: 0.05, w: 0.025, h: 0.85 },
            style: "sampled",
          },
        ],
      },
    ],
  };
}

describe("webext storage helpers", () => {
  afterEach(() => {
    delete (globalThis as unknown as { browser?: ExtensionApi }).browser;
  });

  it("serializes rapid concurrent saveSettings calls so toggles never clobber each other", async () => {
    installMockExtensionApi({ delayMs: 8 });

    const [r1, r2, r3] = await Promise.all([
      saveSettings({ streamerMode: true }),
      saveSettings({ guessEvalEnabled: true }),
      saveSettings({ hideYoutubeProgressBar: true }),
    ]);

    expect(r1.streamerMode).toBe(true);
    expect(r2.streamerMode).toBe(true);
    expect(r2.guessEvalEnabled).toBe(true);
    expect(r3.streamerMode).toBe(true);
    expect(r3.guessEvalEnabled).toBe(true);
    expect(r3.hideYoutubeProgressBar).toBe(true);

    const persisted = await loadSettings();
    expect(persisted.streamerMode).toBe(true);
    expect(persisted.guessEvalEnabled).toBe(true);
    expect(persisted.hideYoutubeProgressBar).toBe(true);
  });

  it("handles storage.sync quota rejections gracefully without unhandled errors", async () => {
    installMockExtensionApi({ failSyncSet: true, failSyncRemove: true });

    const next = await saveSettings({ streamerMode: true });
    expect(next.streamerMode).toBe(true);

    const savedPreset = await saveChannelPreset(samplePreset());
    expect(savedPreset).toBeNull();

    const deleted = await deleteChannelPreset("youtube", "@gothamchess");
    expect(deleted).toBe(false);
  });

  it("resets settings to defaults while preserving saved channel presets", async () => {
    installMockExtensionApi();

    await saveSettings({
      streamerMode: true,
      activationMode: "manual_only",
      peekKey: "q",
      quickToggleEnabled: true,
      quickToggleScope: "custom",
      channelRules: { "youtube:@gothamchess": "block" },
    });
    const savedBeforeReset = await loadSettings();
    expect(savedBeforeReset.quickToggleEnabled).toBe(true);
    expect(savedBeforeReset.quickToggleScope).toBe("custom");

    const saved = await saveChannelPreset(samplePreset());
    expect(saved).not.toBeNull();

    const reset = await resetSettingsToDefaults();
    expect(reset.streamerMode).toBe(false);
    expect(reset.activationMode).toBe("smart_auto");
    expect(reset.peekKey).toBe("e");
    expect(reset.quickToggleEnabled).toBe(false);
    expect(reset.quickToggleScope).toBe("all");
    expect(reset.channelRules).toEqual({});

    const presets = await listAllChannelPresets();
    expect(presets).toHaveLength(1);
    expect(presets[0]!.channelId).toBe("@gothamchess");
  });

  it("clearAllCachedChannelRois deletes only cache:v1:* entries in storage.local", async () => {
    const { localStore } = installMockExtensionApi();
    localStore.set("firstRunToastShown", true);
    localStore.set("lastCanvasProbe", { status: "clean", checkedAt: 123 });

    await saveCachedChannelRois("youtube", "@gothamchess", [
      { rect: { x: 0.1, y: 0.05, w: 0.02, h: 0.85 }, boardSide: "right", lastVerifiedAt: 1700000000000 },
    ]);
    await saveCachedChannelRois("twitch", "gmhikaru", [
      { rect: { x: 0.12, y: 0.06, w: 0.02, h: 0.84 }, boardSide: "right", lastVerifiedAt: 1700000000000 },
    ]);

    const cleared = await clearAllCachedChannelRois();
    expect(cleared).toBe(2);
    expect(localStore.get("firstRunToastShown")).toBe(true);
    expect(localStore.has("lastCanvasProbe")).toBe(true);
    expect([...localStore.keys()].filter((k) => k.startsWith("cache:v1:"))).toEqual([]);
  });
});
