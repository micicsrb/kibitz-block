/**
 * Unit tests for auto-vs-manual overlap deduplication, verified manual hysteresis,
 * ROI cache merging, and bounded LRU local ROI cache storage.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { afterEach, describe, expect, it } from "vitest";
import {
  filterOverlappingAutoMasks,
  mergeCachedRoiEntries,
  rectsOverlapForMaskDedupe,
  resolveMaskVerificationMode,
  selectGuessTargetEvalMask,
  VerifiedManualMaskTracker,
} from "../src/core/presets/mask-merge.js";
import type { CachedRoiEntry, MaskDefinition, NormalizedRect } from "../src/core/types.js";
import type { ExtensionApi, StorageAreaLike } from "../src/platforms/webext/api.js";
import {
  loadCachedChannelRois,
  ROI_CACHE_KEY_PREFIX,
  saveCachedChannelRois,
} from "../src/platforms/webext/storage.js";

function makeMask(
  id: string,
  rect: NormalizedRect,
  role: MaskDefinition["role"] = "eval",
): MaskDefinition {
  return {
    id,
    rect,
    role,
    style: "sampled",
  };
}

describe("mask-merge & overlap deduplication", () => {
  it("suppresses overlapping auto masks so manual overrides always win", () => {
    const manualEval = makeMask("m1", { x: 0.03, y: 0.11, w: 0.024, h: 0.75 }, "eval");
    const manualLines = makeMask("m2", { x: 0.7, y: 0.08, w: 0.25, h: 0.18 }, "lines");

    const autoOverlapping = makeMask("auto:t1", { x: 0.032, y: 0.115, w: 0.022, h: 0.74 }, "eval");
    const autoMiniBoard = makeMask("auto:t2", { x: 0.789, y: 0.577, w: 0.008, h: 0.282 }, "eval");

    const kept = filterOverlappingAutoMasks(
      [manualEval, manualLines],
      [autoOverlapping, autoMiniBoard],
    );
    expect(kept.map((m) => m.id)).toEqual(["auto:t2"]);
  });

  it("deduplicates a thin auto bar contained inside a wider manual drag box", () => {
    const wideManual = { x: 0.01, y: 0.05, w: 0.08, h: 0.9 };
    const thinAuto = { x: 0.032, y: 0.115, w: 0.02, h: 0.74 };
    expect(rectsOverlapForMaskDedupe(thinAuto, wideManual)).toBe(true);

    const kept = filterOverlappingAutoMasks([makeMask("m1", wideManual)], [makeMask("auto:t1", thinAuto)]);
    expect(kept).toHaveLength(0);
  });

  it("filters user-suppressed auto mask rects without suppressing other boards", () => {
    const barA = makeMask("auto:t1", { x: 0.032, y: 0.115, w: 0.023, h: 0.744 });
    const barB = makeMask("auto:t2", { x: 0.789, y: 0.577, w: 0.008, h: 0.282 });

    const kept = filterOverlappingAutoMasks([], [barA, barB], [barA.rect]);
    expect(kept.map((m) => m.id)).toEqual(["auto:t2"]);
  });

  it("keeps non-eval masks strictly static even inside verified variants", () => {
    expect(
      resolveMaskVerificationMode({ role: "lines", verificationMode: "verified" }, { verificationMode: "verified" }),
    ).toBe("static");
    expect(
      resolveMaskVerificationMode({ role: "custom" }, { verificationMode: "verified" }),
    ).toBe("static");
    expect(
      resolveMaskVerificationMode({ role: "eval" }, { verificationMode: "verified" }),
    ).toBe("verified");
    expect(
      resolveMaskVerificationMode({ role: "eval", verificationMode: "static" }, { verificationMode: "verified" }),
    ).toBe("static");
  });

  it("applies camera-cut hysteresis and immediate seek-hide for verified manual masks", () => {
    const tracker = new VerifiedManualMaskTracker(2);
    tracker.markVerified("m1");
    expect(tracker.isVisible("m1")).toBe(true);

    // 1 missed tick keeps mask visible (absorbs transient glitches).
    const afterMiss1 = tracker.update(["m1"], new Set());
    expect(afterMiss1.has("m1")).toBe(true);

    // 2nd consecutive miss fades mask out on camera cut.
    const afterMiss2 = tracker.update(["m1"], new Set());
    expect(afterMiss2.has("m1")).toBe(false);

    // Returning board re-shows immediately on tick 1.
    const afterReturn = tracker.update(["m1"], new Set(["m1"]));
    expect(afterReturn.has("m1")).toBe(true);

    // Seeking away hides immediately without waiting for hysteresis ticks.
    const afterSeekAway = tracker.update(["m1"], new Set(), { immediateHide: true });
    expect(afterSeekAway.has("m1")).toBe(false);
  });

  it("merges and deduplicates cached ROI entries newest-first up to maxRois", () => {
    const oldEntry: CachedRoiEntry = {
      rect: { x: 0.032, y: 0.114, w: 0.023, h: 0.744 },
      boardSide: "right",
      lastVerifiedAt: 1000,
    };
    const updatedSame: CachedRoiEntry = {
      rect: { x: 0.0326, y: 0.1145, w: 0.0233, h: 0.7445 },
      boardSide: "right",
      lastVerifiedAt: 5000,
    };
    const miniBoard: CachedRoiEntry = {
      rect: { x: 0.7893, y: 0.5771, w: 0.0078, h: 0.2819 },
      boardSide: "right",
      lastVerifiedAt: 4000,
    };

    const merged = mergeCachedRoiEntries([oldEntry], [updatedSame, miniBoard], 4);
    expect(merged).toHaveLength(2);
    expect(merged[0]?.lastVerifiedAt).toBe(5000);
    expect(merged[1]?.lastVerifiedAt).toBe(4000);
  });

  it("targets hovered/nearest eval bar first for Guess-the-Eval, falling back to largest by area", () => {
    // Deliberately put the smaller mini-board eval bar at index 0 to prove largest-by-area wins over index 0.
    const miniEval = {
      id: "auto:mini",
      role: "eval" as const,
      rect: { x: 0.789, y: 0.577, w: 0.008, h: 0.282 },
      cssRect: { x: 789, y: 346, width: 8, height: 169 },
      hovered: false,
      peeking: false,
    };
    const mainEval = {
      id: "auto:main",
      role: "eval" as const,
      rect: { x: 0.032, y: 0.114, w: 0.024, h: 0.745 },
      cssRect: { x: 32, y: 68, width: 24, height: 447 },
      hovered: false,
      peeking: false,
    };
    const hugeLines = {
      id: "m_lines",
      role: "lines" as const,
      rect: { x: 0.5, y: 0.05, w: 0.45, h: 0.3 },
      cssRect: { x: 500, y: 30, width: 450, height: 180 },
      hovered: true,
      peeking: false,
    };

    // 1. No pointer / pointer far away -> picks largest eval mask by area (mainEval, NOT miniEval or hugeLines).
    expect(selectGuessTargetEvalMask([miniEval, mainEval, hugeLines], null)?.id).toBe("auto:main");
    expect(
      selectGuessTargetEvalMask([miniEval, mainEval, hugeLines], { x: 400, y: 200 })?.id,
    ).toBe("auto:main");

    // 2. Pointer near miniEval (within proximity radius) -> targets miniEval.
    expect(
      selectGuessTargetEvalMask([miniEval, mainEval, hugeLines], { x: 775, y: 400 })?.id,
    ).toBe("auto:mini");

    // 3. Directly hovering miniEval -> targets miniEval.
    expect(
      selectGuessTargetEvalMask(
        [{ ...miniEval, hovered: true }, mainEval, hugeLines],
        { x: 50, y: 100 },
      )?.id,
    ).toBe("auto:mini");

    // 4. When mainEval is already peeking (revealed after a guess), pressing E targets remaining hidden miniEval.
    expect(
      selectGuessTargetEvalMask(
        [miniEval, { ...mainEval, peeking: true }, hugeLines],
        null,
      )?.id,
    ).toBe("auto:mini");

    // 5. When all eval bars are already peeking, returns null cleanly.
    expect(
      selectGuessTargetEvalMask(
        [
          { ...miniEval, peeking: true },
          { ...mainEval, peeking: true },
          hugeLines,
        ],
        null,
      ),
    ).toBeNull();
  });
});

describe("storage.local bounded LRU ROI cache", () => {
  const globalObj = globalThis as unknown as { chrome?: ExtensionApi; browser?: ExtensionApi };
  const originalChrome = globalObj.chrome;
  const originalBrowser = globalObj.browser;

  afterEach(() => {
    globalObj.chrome = originalChrome;
    globalObj.browser = originalBrowser;
  });

  function createMemoryStorageArea(): {
    area: StorageAreaLike;
    store: Map<string, unknown>;
  } {
    const store = new Map<string, unknown>();
    const area: StorageAreaLike = {
      async get(keys) {
        if (keys === null || keys === undefined) {
          return Object.fromEntries(store.entries());
        }
        if (typeof keys === "string") {
          return store.has(keys) ? { [keys]: store.get(keys) } : {};
        }
        if (Array.isArray(keys)) {
          const out: Record<string, unknown> = {};
          for (const k of keys) {
            if (store.has(k)) out[k] = store.get(k);
          }
          return out;
        }
        const out: Record<string, unknown> = {};
        for (const k of Object.keys(keys)) {
          out[k] = store.has(k) ? store.get(k) : keys[k];
        }
        return out;
      },
      async set(items) {
        for (const [k, v] of Object.entries(items)) {
          store.set(k, v);
        }
      },
      async remove(keys) {
        const list = Array.isArray(keys) ? keys : [keys];
        for (const k of list) {
          store.delete(k);
        }
      },
    };
    return { area, store };
  }

  it("writes channel ROIs strictly to storage.local and evicts oldest entries beyond maxEntries", async () => {
    const syncMem = createMemoryStorageArea();
    const localMem = createMemoryStorageArea();

    globalObj.browser = undefined;
    globalObj.chrome = {
      storage: {
        sync: syncMem.area,
        local: localMem.area,
        onChanged: {
          addListener() {},
          removeListener() {},
        },
      },
      runtime: {
        getURL: (p) => p,
        sendMessage: async () => undefined,
        onMessage: {
          addListener() {},
          removeListener() {},
        },
      },
    };

    const sampleRoi: CachedRoiEntry = {
      rect: { x: 0.0326, y: 0.1145, w: 0.0233, h: 0.7445 },
      boardSide: "right",
      aspectRatio: 1.7778,
      lastVerifiedAt: 1000,
    };

    // Seed 3 channels with controlled timestamps, then insert a 4th with maxEntries = 3.
    await saveCachedChannelRois("youtube", "@chan1", [sampleRoi], 3);
    localMem.store.set(`${ROI_CACHE_KEY_PREFIX}youtube:@chan1`, {
      ...(localMem.store.get(`${ROI_CACHE_KEY_PREFIX}youtube:@chan1`) as object),
      lastAccessedAt: 100,
    });

    await saveCachedChannelRois("youtube", "@chan2", [sampleRoi], 3);
    localMem.store.set(`${ROI_CACHE_KEY_PREFIX}youtube:@chan2`, {
      ...(localMem.store.get(`${ROI_CACHE_KEY_PREFIX}youtube:@chan2`) as object),
      lastAccessedAt: 200,
    });

    await saveCachedChannelRois("twitch", "chan3", [sampleRoi], 3);
    localMem.store.set(`${ROI_CACHE_KEY_PREFIX}twitch:chan3`, {
      ...(localMem.store.get(`${ROI_CACHE_KEY_PREFIX}twitch:chan3`) as object),
      lastAccessedAt: 300,
    });

    // Adding a 4th channel must evict @chan1 (oldest lastAccessedAt = 100) and never touch sync.
    await saveCachedChannelRois("twitch", "chan4", [sampleRoi], 3);

    expect(syncMem.store.size).toBe(0);
    expect(await loadCachedChannelRois("youtube", "@chan1")).toBeNull();
    expect(await loadCachedChannelRois("youtube", "@chan2")).not.toBeNull();
    expect(await loadCachedChannelRois("twitch", "chan3")).not.toBeNull();
    expect(await loadCachedChannelRois("twitch", "chan4")).not.toBeNull();
  });
});
