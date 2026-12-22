/**
 * Stage 3 (v1.1.0) Per-Channel Layouts, Custom Mask Color, Storage Quota Safety & Share Code tests.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { afterEach, describe, expect, it } from "vitest";
import type { TrackedEvalBar } from "../src/core/cv/temporal.js";
import {
  createChannelPresetKey,
  createMaskDefinition,
  DEFAULT_BOARD_FOCUS_COLOR,
  DEFAULT_USER_SETTINGS,
  MAX_MASKS_PER_USER_LAYOUT,
  MAX_TOTAL_MASKS_PER_CHANNEL,
  MAX_USER_LAYOUTS_PER_CHANNEL,
  normalizeChannelPreset,
  normalizeMaskDefinition,
  normalizeOpaqueHexColor,
  normalizeUserSettings,
  resolveEffectiveFill,
  SCHEMA_VERSION,
  updateMaskDefinition,
} from "../src/core/presets/schema.js";
import {
  channelPresetToSharePayload,
  decodeShareCode,
  encodeShareCode,
} from "../src/core/presets/share-code.js";
import type { ChannelPreset, MaskDefinition, NormalizedRect } from "../src/core/types.js";
import { MaskLayoutState } from "../src/entry/mask-layout-state.js";
import type { ExtensionApi, StorageAreaLike } from "../src/platforms/webext/api.js";
import {
  estimateSyncItemBytes,
  loadChannelPreset,
  loadSettings,
  saveChannelPreset,
  saveSettings,
  SYNC_QUOTA_BYTES_PER_ITEM,
} from "../src/platforms/webext/storage.js";

const CHANNEL = {
  channelId: "@gothamchess",
  displayName: "GothamChess",
};

function makeMask(id: string, x: number, extra: Partial<MaskDefinition> = {}): MaskDefinition {
  return {
    id,
    rect: { x, y: 0.08, w: 0.025, h: 0.82 },
    role: "eval",
    style: "solid",
    solidVariant: "slate",
    ...extra,
  };
}

function createMockArea(store: Map<string, unknown>): StorageAreaLike {
  return {
    async get(keys?: string | string[] | Record<string, unknown> | null) {
      if (keys === null || keys === undefined) return Object.fromEntries(store.entries());
      if (typeof keys === "string") {
        return store.has(keys) ? { [keys]: structuredClone(store.get(keys)) } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) if (store.has(k)) out[k] = structuredClone(store.get(k));
        return out;
      }
      const out: Record<string, unknown> = {};
      for (const [k, def] of Object.entries(keys)) {
        out[k] = store.has(k) ? structuredClone(store.get(k)) : def;
      }
      return out;
    },
    async set(items: Record<string, unknown>) {
      for (const [k, v] of Object.entries(items)) {
        store.set(k, structuredClone(v));
      }
    },
    async remove(keys: string | string[]) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) store.delete(k);
    },
  };
}

function installMockStorage(): Map<string, unknown> {
  const syncStore = new Map<string, unknown>();
  const localStore = new Map<string, unknown>();
  const mockApi: ExtensionApi = {
    storage: {
      sync: createMockArea(syncStore),
      local: createMockArea(localStore),
      onChanged: { addListener() {}, removeListener() {} },
    },
    runtime: {
      getURL: (p: string) => `chrome-extension://test/${p}`,
      sendMessage: async () => undefined,
      onMessage: { addListener() {}, removeListener() {} },
    },
  };
  (globalThis as unknown as { browser?: ExtensionApi }).browser = mockApi;
  return syncStore;
}

describe("v1.1.0 Stage 3: Per-Channel Layouts, Custom Color & Quota Safety", () => {
  afterEach(() => {
    delete (globalThis as unknown as { browser?: ExtensionApi }).browser;
  });

  describe("1. Layout/Mask Caps & storage.sync 8,192-byte Quota Safety", () => {
    it("enforces 6 layouts per channel (rejecting 7th) and 8 masks per layout (rejecting 9th)", () => {
      const state = new MaskLayoutState();

      // Creating first layout on null preset initializes v1 ("Default") + v2 ("Studio") -> 2 layouts.
      const firstCreate = state.buildPresetWithCreatedLayout("youtube", CHANNEL, "Studio");
      expect(firstCreate.ok).toBe(true);
      if (!firstCreate.ok) return;
      expect(firstCreate.createdVariantId).toBe("v2");
      expect(firstCreate.preset.variants.map((v) => v.name)).toEqual(["Default", "Studio"]);
      expect(firstCreate.preset.activeVariantId).toBe("v2");
      state.setChannelPreset(firstCreate.preset);

      // Create layouts 3..6 cleanly.
      for (let i = 3; i <= MAX_USER_LAYOUTS_PER_CHANNEL; i++) {
        const res = state.buildPresetWithCreatedLayout("youtube", CHANNEL, `Broadcast ${i}`);
        expect(res.ok).toBe(true);
        if (res.ok) {
          state.setChannelPreset(res.preset);
        }
      }
      expect(state.getLayoutsSummary()).toHaveLength(6);

      // 7th layout must be rejected cleanly.
      const seventh = state.buildPresetWithCreatedLayout("youtube", CHANNEL, "Overflow");
      expect(seventh.ok).toBe(false);
      if (!seventh.ok) {
        expect(seventh.error).toMatch(/6/);
      }

      // Add 8 masks to the active layout.
      for (let m = 1; m <= MAX_MASKS_PER_USER_LAYOUT; m++) {
        const addRes = state.buildPresetWithAddedMask(
          "youtube",
          CHANNEL,
          makeMask(`m${m}`, 0.04 * m, { customColor: "#223344" }),
        );
        expect(addRes.ok).toBe(true);
        if (addRes.ok) {
          state.setChannelPreset(addRes.preset);
        }
      }
      expect(state.getActiveVariant()?.masks).toHaveLength(8);

      // 9th mask in active layout must be rejected cleanly.
      const ninth = state.buildPresetWithAddedMask("youtube", CHANNEL, makeMask("m9", 0.5));
      expect(ninth.ok).toBe(false);
      if (!ninth.ok) {
        expect(ninth.error).toMatch(/8/);
      }

      // Switching to another layout (v1, which has 0 masks) allows adding masks there.
      const switched = state.buildPresetWithSwitchedLayout("v1");
      expect(switched.ok).toBe(true);
      if (!switched.ok) return;
      state.setChannelPreset(switched.preset);

      const addInOther = state.buildPresetWithAddedMask("youtube", CHANNEL, makeMask("m1", 0.05));
      expect(addInOther.ok).toBe(true);
    });

    it("keeps a real worst-case multibyte UTF-8 channel preset (6 layouts, 24 total masks, customColor, manualBoardRect, verificationMode) strictly under 8,192 bytes and rejects oversized presets & KB1 codes", async () => {
      installMockStorage();
      const cjkLayoutBase = "棋".repeat(60); // 180 UTF-8 bytes per layout name
      const masksPerLayout = Math.floor(MAX_TOTAL_MASKS_PER_CHANNEL / MAX_USER_LAYOUTS_PER_CHANNEL); // 4 x 6 = 24 total masks

      const variants = Array.from({ length: MAX_USER_LAYOUTS_PER_CHANNEL }, (_, vIdx) => ({
        id: `v${vIdx + 1}`,
        name: `${cjkLayoutBase}${vIdx + 1}`,
        verificationMode: "verified" as const,
        boardSide: "right" as const,
        aspectRatio: 1.7778,
        manualBoardRect: { x: 0.1425, y: 0.0625, w: 0.5255, h: 0.8755 },
        masks: Array.from({ length: masksPerLayout }, (_, mIdx) => ({
          id: `m${mIdx + 1}`,
          rect: {
            x: Number((0.02 + mIdx * 0.09).toFixed(4)),
            y: 0.0625,
            w: 0.0246,
            h: 0.8677,
          },
          role: "eval" as const,
          style: "solid" as const,
          solidVariant: "slate" as const,
          customColor: "#1a2b3c",
          verificationMode: "verified" as const,
          boardSide: "right" as const,
          hidden: true,
        })),
      }));

      const worstCasePreset: ChannelPreset = {
        schemaVersion: SCHEMA_VERSION,
        platform: "youtube",
        channelId: "/channel/UC0123456789abcdefghijkl",
        displayName: "将".repeat(80), // 240 UTF-8 bytes
        activeVariantId: "v6",
        variants,
        updatedAt: 1_770_000_000_000,
      };

      const key = createChannelPresetKey("youtube", worstCasePreset.channelId);
      const jsonBytes = Buffer.byteLength(JSON.stringify(worstCasePreset), "utf8");
      const itemBytes = estimateSyncItemBytes(key, worstCasePreset);

      expect(jsonBytes).toBeLessThan(SYNC_QUOTA_BYTES_PER_ITEM);
      expect(itemBytes).toBeLessThan(SYNC_QUOTA_BYTES_PER_ITEM);

      const saved = await saveChannelPreset(worstCasePreset);
      expect(saved).not.toBeNull();
      const loaded = await loadChannelPreset("youtube", worstCasePreset.channelId);
      expect(loaded?.variants).toHaveLength(MAX_USER_LAYOUTS_PER_CHANNEL);
      expect(loaded?.variants[5]?.masks).toHaveLength(masksPerLayout);
      expect(loaded?.activeVariantId).toBe("v6");
      expect(loaded?.variants[0]?.manualBoardRect).toEqual({
        x: 0.1425,
        y: 0.0625,
        w: 0.5255,
        h: 0.8755,
      });

      // Channel-wide total mask cap (24) rejects a 25th mask cleanly in MaskLayoutState.
      const capState = new MaskLayoutState();
      capState.setChannelPreset(loaded);
      const overflowAdd = capState.buildPresetWithAddedMask(
        "youtube",
        { channelId: worstCasePreset.channelId, displayName: worstCasePreset.displayName },
        makeMask("m5", 0.5),
      );
      expect(overflowAdd.ok).toBe(false);
      if (!overflowAdd.ok) {
        expect(overflowAdd.error).toMatch(new RegExp(String(MAX_TOTAL_MASKS_PER_CHANNEL)));
      }

      // Default-valued fields are omitted on non-eval masks and non-solid masks.
      const leanNonEval = normalizeMaskDefinition({
        id: "m1",
        rect: { x: 0.7, y: 0.1, w: 0.2, h: 0.2 },
        role: "lines",
        style: "blur",
        solidVariant: "slate",
        verificationMode: "static",
        hidden: false,
      })!;
      expect(leanNonEval.solidVariant).toBeUndefined();
      expect(leanNonEval.verificationMode).toBeUndefined();
      expect(leanNonEval.hidden).toBeUndefined();

      // Empty-variant presets and new Board Focus UserSettings also round-trip cleanly in storage.sync.
      const emptyPreset: ChannelPreset = {
        schemaVersion: 1,
        platform: "twitch",
        channelId: "gmhikaru",
        activeVariantId: "v2",
        updatedAt: 1_770_000_000_000,
        variants: [
          { id: "v1", name: "Default", masks: [] },
          { id: "v2", name: "Studio", masks: [] },
        ],
      };
      expect(await saveChannelPreset(emptyPreset)).not.toBeNull();
      const loadedEmpty = await loadChannelPreset("twitch", "gmhikaru");
      expect(loadedEmpty?.variants).toHaveLength(2);
      expect(loadedEmpty?.variants[1]?.masks).toEqual([]);

      await saveSettings({
        boardFocusEnabled: true,
        boardFocusStyle: "frosted",
        boardFocusColor: "#334455",
      });
      const loadedSettings = await loadSettings();
      expect(loadedSettings.boardFocusEnabled).toBe(true);
      expect(loadedSettings.boardFocusStyle).toBe("frosted");
      expect(loadedSettings.boardFocusColor).toBe("#334455");

      // Artificially oversized preset (>= 8,192 bytes, e.g. with 24-char CJK labels on all 24 masks)
      // is rejected proactively by saveChannelPreset AND encodeShareCode / decodeShareCode.
      const oversizedVariants = variants.map((v) => ({
        ...v,
        masks: v.masks.map((m) => ({
          ...m,
          label: "駒".repeat(24), // 72 UTF-8 bytes per label -> +1,728 bytes
        })),
      }));
      const oversizedPreset: ChannelPreset = {
        ...worstCasePreset,
        variants: oversizedVariants,
      };
      expect(estimateSyncItemBytes(key, oversizedPreset)).toBeGreaterThanOrEqual(
        SYNC_QUOTA_BYTES_PER_ITEM,
      );
      expect(await saveChannelPreset(oversizedPreset)).toBeNull();
      expect(() => encodeShareCode(channelPresetToSharePayload(oversizedPreset))).toThrow(/8 KB/i);
    });
  });

  describe("2. Active-Variant Isolation, Layout CRUD & v1.0.1 Upgrade", () => {
    it("isolates masks strictly to the active layout with zero cross-layout bleed", () => {
      const state = new MaskLayoutState();
      const preset: ChannelPreset = {
        schemaVersion: 1,
        platform: "youtube",
        channelId: "@gothamchess",
        displayName: "GothamChess",
        activeVariantId: "v1",
        updatedAt: 1_770_000_000_000,
        variants: [
          {
            id: "v1",
            name: "Recap",
            masks: [makeMask("m_recap", 0.02, { verificationMode: "static" })],
          },
          {
            id: "v2",
            name: "Studio",
            masks: [makeMask("m_studio", 0.25, { verificationMode: "static" })],
          },
        ],
      };
      state.setChannelPreset(preset);

      // Active = v1: only m_recap is exposed; m_studio cannot bleed in or be edited/deleted.
      expect(state.getActiveVariantId()).toBe("v1");
      expect(state.getAllManualMasks().map((m) => m.mask.id)).toEqual(["m_recap"]);
      expect(state.getRenderedMasks(true, () => true).map((m) => m.id)).toEqual(["m_recap"]);
      expect(state.buildMaskSummaries(true, () => true).map((m) => m.id)).toEqual(["m_recap"]);
      expect(
        state.buildPresetWithUpdatedMask("m_studio", () => ({ hidden: true }), "slate").changed,
      ).toBe(false);
      expect(state.buildPresetAfterDeleteMask("m_studio").found).toBe(false);

      // Switch to v2: only m_studio is exposed; m_recap is completely isolated.
      const switched = state.buildPresetWithSwitchedLayout("v2");
      expect(switched.ok).toBe(true);
      if (!switched.ok) return;
      expect(switched.changed).toBe(true);
      state.setChannelPreset(switched.preset);

      expect(state.getActiveVariantId()).toBe("v2");
      expect(state.getAllManualMasks().map((m) => m.mask.id)).toEqual(["m_studio"]);
      expect(state.getRenderedMasks(true, () => true).map((m) => m.id)).toEqual(["m_studio"]);
      expect(state.getRenderedMasks(false, () => false).map((m) => m.id)).toEqual(["m_studio"]);

      // Editing m_studio leaves v1 untouched and preserves activeVariantId: "v2".
      const updated = state.buildPresetWithUpdatedMask(
        "m_studio",
        () => ({ customColor: "#ff5500" }),
        "slate",
      );
      expect(updated.changed).toBe(true);
      expect(updated.nextPreset?.activeVariantId).toBe("v2");
      expect(updated.nextPreset?.variants[0]?.masks[0]?.customColor).toBeUndefined();
      expect(updated.nextPreset?.variants[1]?.masks[0]?.customColor).toBe("#ff5500");

      // Switching to already-active v2 reports changed: false.
      const noopSwitch = state.buildPresetWithSwitchedLayout("v2");
      expect(noopSwitch.ok && !noopSwitch.changed).toBe(true);
    });

    it("handles create, rename, name deduplication, and delete fallbacks cleanly", () => {
      const state = new MaskLayoutState();

      // Blank name on null preset -> v1 ("Default") + v2 ("Layout 2").
      const createdBlank = state.buildPresetWithCreatedLayout("youtube", CHANNEL, "   ");
      expect(createdBlank.ok).toBe(true);
      if (!createdBlank.ok) return;
      expect(createdBlank.preset.variants.map((v) => v.name)).toEqual(["Default", "Layout 2"]);
      state.setChannelPreset(createdBlank.preset);

      // Duplicate name (case-insensitive) -> auto-deduped preserving user casing ("default (2)").
      const createdDup = state.buildPresetWithCreatedLayout("youtube", CHANNEL, "default");
      expect(createdDup.ok).toBe(true);
      if (!createdDup.ok) return;
      expect(createdDup.preset.variants[2]?.name).toBe("default (2)");
      state.setChannelPreset(createdDup.preset);

      // Overlong name (> 64 chars) is clamped to <= 64 chars.
      const longName = "A".repeat(90);
      const createdLong = state.buildPresetWithCreatedLayout("youtube", CHANNEL, longName);
      expect(createdLong.ok).toBe(true);
      if (!createdLong.ok) return;
      expect(createdLong.preset.variants[3]!.name.length).toBeLessThanOrEqual(64);
      state.setChannelPreset(createdLong.preset);

      // Rename rejects blank names and dedupes against other variants.
      expect(state.buildPresetWithRenamedLayout("v2", "   ").ok).toBe(false);
      const renamedDup = state.buildPresetWithRenamedLayout("v2", "Default");
      expect(renamedDup.ok).toBe(true);
      if (!renamedDup.ok) return;
      // "Default" and "Default (2)" already exist, so v2 dedupes to "Default (3)".
      expect(renamedDup.preset.variants.find((v) => v.id === "v2")?.name).toBe("Default (3)");
      state.setChannelPreset(renamedDup.preset);

      // Deleting the currently active layout (v4) falls back activeVariantId to remaining[0].id ("v1").
      expect(state.getActiveVariantId()).toBe("v4");
      const delActive = state.buildPresetAfterDeleteLayout("v4");
      expect(delActive.ok).toBe(true);
      if (!delActive.ok) return;
      expect(delActive.shouldDeletePreset).toBe(false);
      expect(delActive.nextPreset?.activeVariantId).toBe("v1");
      state.setChannelPreset(delActive.nextPreset);

      // Deleting remaining layouts until last sets shouldDeletePreset: true.
      for (const id of ["v2", "v3"]) {
        const res = state.buildPresetAfterDeleteLayout(id);
        expect(res.ok && !res.shouldDeletePreset).toBe(true);
        if (res.ok) state.setChannelPreset(res.nextPreset);
      }
      const delLast = state.buildPresetAfterDeleteLayout("v1");
      expect(delLast).toEqual({
        ok: true,
        nextPreset: null,
        shouldDeletePreset: true,
      });
    });

    it("preserves empty user-named, multi-layout, or board-rect layouts while cleanly deleting single empty Default/Manual layouts", () => {
      // Case A: Single unnamed "Default" layout with 1 mask and no manualBoardRect -> delete/clear deletes preset.
      const stateDefault = new MaskLayoutState();
      stateDefault.setChannelPreset({
        schemaVersion: 1,
        platform: "youtube",
        channelId: "@gothamchess",
        updatedAt: 1,
        variants: [{ id: "v1", name: "Default", masks: [makeMask("m1", 0.04)] }],
      });
      expect(stateDefault.buildPresetAfterDeleteMask("m1")).toEqual({
        found: true,
        nextPreset: null,
        shouldDeletePreset: true,
      });

      const clearedDefault = stateDefault.buildPresetAfterClearActiveMasks();
      expect(clearedDefault).toEqual({
        clearedCount: 1,
        nextPreset: null,
        shouldDeletePreset: true,
      });

      // Case B: Single legacy "Manual" layout with 1 mask -> also deletes preset cleanly.
      const stateManual = new MaskLayoutState();
      stateManual.setChannelPreset({
        schemaVersion: 1,
        platform: "youtube",
        channelId: "@gothamchess",
        updatedAt: 1,
        variants: [{ id: "v1", name: "Manual", masks: [makeMask("m1", 0.04)] }],
      });
      expect(stateManual.buildPresetAfterDeleteMask("m1").shouldDeletePreset).toBe(true);

      // Case C: Single explicitly user-named layout ("Studio") -> empty layout persists!
      const stateNamed = new MaskLayoutState();
      stateNamed.setChannelPreset({
        schemaVersion: 1,
        platform: "youtube",
        channelId: "@gothamchess",
        updatedAt: 1,
        variants: [{ id: "v1", name: "Studio", masks: [makeMask("m1", 0.04)] }],
      });
      const delNamed = stateNamed.buildPresetAfterDeleteMask("m1");
      expect(delNamed.found).toBe(true);
      expect(delNamed.shouldDeletePreset).toBe(false);
      expect(delNamed.nextPreset?.variants[0]?.name).toBe("Studio");
      expect(delNamed.nextPreset?.variants[0]?.masks).toEqual([]);

      // Case D: Multi-layout preset -> clearing active layout preserves BOTH empty active layout and other layouts!
      const stateMulti = new MaskLayoutState();
      stateMulti.setChannelPreset({
        schemaVersion: 1,
        platform: "youtube",
        channelId: "@gothamchess",
        activeVariantId: "v1",
        updatedAt: 1,
        variants: [
          { id: "v1", name: "Default", masks: [makeMask("m1", 0.04)] },
          { id: "v2", name: "Studio", masks: [makeMask("m2", 0.25)] },
        ],
      });
      stateMulti.addSessionMask(makeMask("s1", 0.7));
      const clearedMulti = stateMulti.buildPresetAfterClearActiveMasks();
      expect(clearedMulti.clearedCount).toBe(2);
      expect(clearedMulti.shouldDeletePreset).toBe(false);
      expect(clearedMulti.nextPreset?.variants[0]?.masks).toEqual([]);
      expect(clearedMulti.nextPreset?.variants[1]?.masks.map((m) => m.id)).toEqual(["m2"]);
      expect(stateMulti.getSessionMasks()).toEqual([]);

      // Switching to the now-empty v1 must STILL return hasChannelPresetMasks() === true because v2 has masks!
      stateMulti.setChannelPreset(clearedMulti.nextPreset);
      expect(stateMulti.getActiveVariant()?.masks).toEqual([]);
      expect(stateMulti.hasChannelPresetMasks()).toBe(true);
    });

    it("upgrades v1.0.1 presets without activeVariantId seamlessly to variants[0]", () => {
      const legacyPreset = normalizeChannelPreset({
        schemaVersion: 1,
        platform: "youtube",
        channelId: "@gothamchess",
        displayName: "GothamChess",
        updatedAt: 1_700_000_000_000,
        variants: [
          { id: "recap", name: "Recap", masks: [makeMask("m1", 0.02)] },
          { id: "live", name: "Live", masks: [makeMask("m2", 0.25)] },
        ],
      })!;

      expect(legacyPreset.activeVariantId).toBeUndefined();

      const state = new MaskLayoutState();
      state.setChannelPreset(legacyPreset);

      expect(state.getActiveVariantId()).toBe("recap");
      expect(state.getActiveVariant()?.id).toBe("recap");
      expect(state.getAllManualMasks().map((m) => m.mask.id)).toEqual(["m1"]);
      expect(state.getLayoutsSummary()).toEqual([
        { id: "recap", name: "Recap", maskCount: 1, active: true, hasManualBoardRect: false },
        { id: "live", name: "Live", maskCount: 1, active: false, hasManualBoardRect: false },
      ]);
    });

    it("manages session and per-layout manualBoardRect with proper precedence and cleanup", () => {
      const state = new MaskLayoutState();
      const channelBoard: NormalizedRect = { x: 0.15, y: 0.08, w: 0.52, h: 0.84 };
      const sessionBoard: NormalizedRect = { x: 0.2, y: 0.1, w: 0.48, h: 0.8 };

      // Setting manualBoardRect on null preset initializes Default layout v1.
      const setRes = state.buildPresetWithManualBoardRect("youtube", CHANNEL, channelBoard);
      expect(setRes.ok).toBe(true);
      if (!setRes.ok) return;
      expect(setRes.shouldDeletePreset).toBe(false);
      expect(setRes.nextPreset?.variants[0]?.name).toBe("Default");
      expect(setRes.nextPreset?.variants[0]?.manualBoardRect).toEqual(channelBoard);
      state.setChannelPreset(setRes.nextPreset);

      expect(state.hasChannelPresetMasks()).toBe(true);
      expect(state.getLayoutsSummary()[0]?.hasManualBoardRect).toBe(true);
      expect(state.getEffectiveManualBoardRect()).toEqual(channelBoard);

      // Session board rect overrides active layout board rect, and clears on resetRouteState().
      state.setSessionManualBoardRect(sessionBoard);
      expect(state.getEffectiveManualBoardRect()).toEqual(sessionBoard);

      // Clearing channel manualBoardRect on single empty Default layout deletes preset cleanly.
      const clearRes = state.buildPresetWithManualBoardRect("youtube", CHANNEL, null);
      expect(clearRes).toEqual({
        ok: true,
        nextPreset: null,
        shouldDeletePreset: true,
      });

      state.resetRouteState();
      expect(state.getSessionManualBoardRect()).toBeNull();
      expect(state.getEffectiveManualBoardRect()).toBeNull();
    });
  });

  describe("3. Share Codes, Empty-Variant Stripping & Active-Variant Export", () => {
    it("merges session + auto masks into the active variant, omits empty variants, and preserves customColor & manualBoardRect", () => {
      const state = new MaskLayoutState();
      const boardRect: NormalizedRect = { x: 0.14, y: 0.07, w: 0.52, h: 0.86 };

      state.setChannelPreset({
        schemaVersion: 1,
        platform: "youtube",
        channelId: "@gothamchess",
        displayName: "GothamChess",
        activeVariantId: "v2",
        updatedAt: 1_770_000_000_000,
        variants: [
          { id: "v1", name: "Empty Layout", masks: [] },
          {
            id: "v2",
            name: "Studio",
            manualBoardRect: boardRect,
            masks: [
              {
                id: "m_custom",
                rect: { x: 0.05, y: 0.07, w: 0.025, h: 0.86 },
                role: "eval",
                style: "solid",
                customColor: "#3A4B5C",
              },
            ],
          },
          {
            id: "v3",
            name: "Recap",
            masks: [makeMask("m_recap", 0.02)],
          },
        ],
      });

      state.addSessionMask({
        id: "s1",
        rect: { x: 0.72, y: 0.1, w: 0.22, h: 0.2 },
        role: "lines",
        style: "blur",
      });
      state.setAutoMasks([
        {
          id: "auto:t1",
          rect: { x: 0.82, y: 0.55, w: 0.015, h: 0.35 },
          role: "eval",
          style: "solid",
          solidVariant: "black",
          customColor: "#112233",
          verificationMode: "verified",
          boardSide: "right",
        },
      ]);

      const code = state.buildShareCodeForActiveMasks({
        platform: "youtube",
        channelId: "@gothamchess",
        channelDisplayName: "GothamChess",
        autoDetectEffective: true,
        isVerifiedVisible: () => true,
      });
      expect(code).not.toBeNull();

      const decoded = decodeShareCode(code!);
      expect(decoded.ok).toBe(true);
      if (!decoded.ok) return;

      expect(decoded.payload.schemaVersion).toBe(1);
      // v1 was empty so it MUST be stripped!
      expect(decoded.payload.variants.map((v) => v.id)).toEqual(["v2", "v3"]);

      const exportedStudio = decoded.payload.variants[0]!;
      expect(exportedStudio.manualBoardRect).toEqual(boardRect);
      // v2 merged its own m_custom + session s1 + auto:t1 = 3 masks.
      expect(exportedStudio.masks).toHaveLength(3);
      expect(exportedStudio.masks[0]!.customColor).toBe("#3a4b5c");
      expect(exportedStudio.masks[0]!.solidVariant).toBe("slate");
      expect(exportedStudio.masks[2]!.customColor).toBe("#112233");
      expect(exportedStudio.masks[2]!.solidVariant).toBe("black");

      // All-empty channel preset returns null from buildShareCodeForActiveMasks and throws in encodeShareCode.
      const emptyState = new MaskLayoutState();
      const emptyPreset: ChannelPreset = {
        schemaVersion: 1,
        platform: "youtube",
        channelId: "@gothamchess",
        updatedAt: 1,
        variants: [{ id: "v1", name: "Empty", masks: [] }],
      };
      emptyState.setChannelPreset(emptyPreset);
      expect(
        emptyState.buildShareCodeForActiveMasks({
          platform: "youtube",
          channelId: "@gothamchess",
          channelDisplayName: "GothamChess",
          autoDetectEffective: true,
          isVerifiedVisible: () => true,
        }),
      ).toBeNull();
      expect(() => encodeShareCode(channelPresetToSharePayload(emptyPreset))).toThrow(/empty/i);
    });
  });

  describe("4. Custom Mask Color Validation, Auto Mask Overrides & Signature Busting", () => {
    it("normalizes valid #RRGGBB, rejects all invalid formats, clears via null, and busts computeMasksSignature", () => {
      // Reject every invalid color format.
      const invalidValues: unknown[] = [
        "#fff",
        "#FFF",
        "#1234",
        "#12345680",
        "#12345g",
        "123456",
        "red",
        "rgb(0,0,0)",
        "rgba(0,0,0,1)",
        "",
        "   ",
        null,
        undefined,
        123456,
        {},
      ];
      for (const bad of invalidValues) {
        expect(normalizeOpaqueHexColor(bad)).toBeUndefined();
      }
      expect(normalizeOpaqueHexColor(" #A0b1C2 ")).toBe("#a0b1c2");
      expect(normalizeUserSettings({ boardFocusColor: "#12345680" }).boardFocusColor).toBe(
        DEFAULT_BOARD_FOCUS_COLOR,
      );

      // Manual mask create/update/resolve lifecycle.
      const mask = createMaskDefinition(
        "m1",
        { x: 0.04, y: 0.08, w: 0.025, h: 0.8 },
        { defaultMaskStyle: "solid", defaultSolidVariant: "slate" },
        "eval",
        { style: "solid", customColor: "#AABBCC" },
      )!;
      expect(mask.customColor).toBe("#aabbcc");
      expect(mask.solidVariant).toBe("slate");
      expect(
        resolveEffectiveFill(mask, { defaultSolidVariant: "slate" }, false),
      ).toEqual({ style: "solid", solidVariant: "slate", customColor: "#aabbcc" });

      // Invalid customColor patch never overwrites or gets stored.
      const plainSolid = normalizeMaskDefinition(makeMask("m_plain", 0.04))!;
      expect(updateMaskDefinition(plainSolid, { customColor: "#12345680" })?.customColor).toBeUndefined();
      expect(updateMaskDefinition(plainSolid, { customColor: "red" })?.customColor).toBeUndefined();

      // Clearing with customColor: null returns to solidVariant cleanly.
      const cleared = updateMaskDefinition(mask, { customColor: null })!;
      expect(cleared.customColor).toBeUndefined();
      expect(cleared.solidVariant).toBe("slate");

      // computeMasksSignature MUST bust whenever customColor is added, modified, or cleared.
      const state = new MaskLayoutState();
      const sigPlain = state.computeMasksSignature([cleared]);
      const sigColorA = state.computeMasksSignature([mask]);
      const sigColorB = state.computeMasksSignature([{ ...mask, customColor: "#112233" }]);
      expect(sigPlain).not.toBe(sigColorA);
      expect(sigColorA).not.toBe(sigColorB);
      expect(sigPlain).not.toBe(sigColorB);

      // Auto masks also support customColor overrides across materialize, summaries, and clearing.
      const bar: TrackedEvalBar = {
        id: "t1",
        rect: { x: 0.05, y: 0.08, w: 0.024, h: 0.84 },
        boardSide: "right",
        kind: "bimodal",
        confidence: 0.95,
        lockedTicks: 3,
        missedTicks: 0,
      };
      const settings = { ...DEFAULT_USER_SETTINGS };
      state.applyAutoBars([bar], [], settings);

      expect(state.updateAutoMaskStyle("auto:t1", "solid", undefined, settings, "#44AA66")).toBe(
        true,
      );
      expect(state.getAutoMasks()[0]?.customColor).toBe("#44aa66");
      expect(state.getAutoMasks()[0]?.solidVariant).toBe("slate");
      expect(state.buildMaskSummaries(true, () => true)[0]?.customColor).toBe("#44aa66");

      // Re-materializing auto masks preserves customColor via spatial override.
      const rematerialized = state.materializeAutoMasks([bar], settings);
      expect(rematerialized[0]?.customColor).toBe("#44aa66");
      expect(rematerialized[0]?.solidVariant).toBe("slate");

      // Invalid hex string on auto mask update is ignored (never stored).
      expect(state.updateAutoMaskStyle("auto:t1", "solid", undefined, settings, "#fff")).toBe(true);
      expect(state.getAutoMasks()[0]?.customColor).toBe("#44aa66");

      // Clearing customColor: null restores solidVariant without customColor.
      expect(state.updateAutoMaskStyle("auto:t1", "solid", "black", settings, null)).toBe(true);
      expect(state.getAutoMasks()[0]?.customColor).toBeUndefined();
      expect(state.getAutoMasks()[0]?.solidVariant).toBe("black");

      // Switching auto mask back to sampled drops solidVariant & customColor.
      expect(state.updateAutoMaskStyle("auto:t1", "sampled", undefined, settings, "#112233")).toBe(
        true,
      );
      expect(state.getAutoMasks()[0]?.style).toBe("sampled");
      expect(state.getAutoMasks()[0]?.customColor).toBeUndefined();
      expect(state.getAutoMasks()[0]?.solidVariant).toBeUndefined();
    });
  });
});
