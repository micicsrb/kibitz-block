/**
 * Pure temporal locking, jitter smoothing, and camera-cut hysteresis unit tests.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { describe, expect, it } from "vitest";
import { computeRectIou, type EvalBarDetection } from "../src/core/cv/eval-detector.js";
import { TemporalEvalTracker } from "../src/core/cv/temporal.js";

function makeDet(
  x: number,
  y: number,
  w: number,
  h: number,
  boardSide: "left" | "right" = "right",
  kind: "bimodal" | "uniform" = "bimodal",
  confidence = 0.92,
): EvalBarDetection {
  return {
    rect: { x, y, w, h },
    boardSide,
    kind,
    confidence,
  };
}

describe("TemporalEvalTracker", () => {
  it("requires lockTicks consecutive consistent detections before locking", () => {
    const tracker = new TemporalEvalTracker({ lockTicks: 3 });
    const bar = makeDet(0.15, 0.12, 0.02, 0.75);

    const s1 = tracker.update([bar]);
    expect(s1.phase).toBe("candidate");
    expect(s1.activeBars).toHaveLength(0);
    expect(s1.candidateCount).toBe(1);

    const s2 = tracker.update([bar]);
    expect(s2.phase).toBe("candidate");
    expect(s2.activeBars).toHaveLength(0);

    const s3 = tracker.update([bar]);
    expect(s3.phase).toBe("locked");
    expect(s3.activeBars).toHaveLength(1);
    expect(s3.activeBars[0]!.rect).toEqual(bar.rect);
  });

  it("drops transient glitches when a candidate misses before locking", () => {
    const tracker = new TemporalEvalTracker({ lockTicks: 3 });
    const bar = makeDet(0.15, 0.12, 0.02, 0.75);

    tracker.update([bar]);
    tracker.update([bar]);
    const miss = tracker.update([]);
    expect(miss.phase).toBe("searching");
    expect(miss.candidateCount).toBe(0);
    expect(miss.activeBars).toHaveLength(0);

    // Must start a fresh 3-tick lock streak.
    expect(tracker.update([bar]).activeBars).toHaveLength(0);
    expect(tracker.update([bar]).activeBars).toHaveLength(0);
    expect(tracker.update([bar]).activeBars).toHaveLength(1);
  });

  it("freezes minor 1 px jitter inside deadband and snaps immediately in 1 tick on larger shifts", () => {
    const tracker = new TemporalEvalTracker({
      lockTicks: 2,
      jitterDeadbandNorm: 0.0015,
    });
    const base = makeDet(0.25, 0.1, 0.02, 0.75);
    // Initial lock-in snaps immediately to the latest verified rect (no multi-tick blend).
    tracker.update([makeDet(0.244, 0.1, 0.02, 0.75)]);
    const locked = tracker.update([base]);
    expect(locked.activeBars).toHaveLength(1);
    expect(locked.activeBars[0]!.rect).toEqual(base.rect);

    // Minor quantization flicker (<= 0.0015) stays completely frozen.
    const jittered = makeDet(0.2512, 0.101, 0.02, 0.75);
    const afterJitter = tracker.update([jittered]);
    expect(afterJitter.activeBars[0]!.rect).toEqual(base.rect);

    // Real shift beyond deadband (> 0.0018) snaps immediately in 1 tick (zero slow EMA crawling).
    const shifted = makeDet(0.256, 0.1025, 0.021, 0.75);
    const afterShift = tracker.update([shifted]);
    expect(afterShift.activeBars[0]!.rect).toEqual(shifted.rect);
  });

  it("debounces camera cuts over hideAfterMissedTicks and fast re-locks when returning", () => {
    const tracker = new TemporalEvalTracker({
      lockTicks: 3,
      hideAfterMissedTicks: 3,
      relockTicks: 1,
      rememberHiddenTicks: 30,
    });
    const bar = makeDet(0.0326, 0.1145, 0.0233, 0.7445);

    tracker.update([bar]);
    tracker.update([bar]);
    expect(tracker.update([bar]).phase).toBe("locked");

    // Missed ticks 1 & 2 keep the mask visible (no single-frame flicker).
    const m1 = tracker.update([]);
    expect(m1.phase).toBe("locked");
    expect(m1.activeBars).toHaveLength(1);
    expect(m1.activeBars[0]!.missedTicks).toBe(1);

    const m2 = tracker.update([]);
    expect(m2.phase).toBe("locked");
    expect(m2.activeBars).toHaveLength(1);
    expect(m2.activeBars[0]!.missedTicks).toBe(2);

    // Missed tick 3 transitions cleanly to hidden during camera cut.
    const m3 = tracker.update([]);
    expect(m3.phase).toBe("hidden");
    expect(m3.activeBars).toHaveLength(0);
    expect(m3.hiddenCount).toBe(1);

    // Returning to the board re-locks immediately in 1 tick (fast re-lock).
    const relocked = tracker.update([bar]);
    expect(relocked.phase).toBe("locked");
    expect(relocked.activeBars).toHaveLength(1);
    expect(relocked.hiddenCount).toBe(0);
  });

  it("forgets remembered hidden bars after rememberHiddenTicks elapse", () => {
    const tracker = new TemporalEvalTracker({
      lockTicks: 2,
      hideAfterMissedTicks: 1,
      relockTicks: 1,
      rememberHiddenTicks: 2,
    });
    const bar = makeDet(0.2, 0.1, 0.02, 0.75);
    tracker.update([bar]);
    tracker.update([bar]);

    // Tick 1 missed -> hidden (hiddenTicks = 1)
    expect(tracker.update([]).phase).toBe("hidden");
    // Tick 2 missed -> still remembered (hiddenTicks = 2)
    expect(tracker.update([]).hiddenCount).toBe(1);
    // Tick 3 missed -> expired (hiddenTicks = 3 > 2)
    const expired = tracker.update([]);
    expect(expired.phase).toBe("searching");
    expect(expired.hiddenCount).toBe(0);

    // Next detection requires full lockTicks=2 again instead of fast 1-tick relock.
    expect(tracker.update([bar]).phase).toBe("candidate");
    expect(tracker.update([bar]).phase).toBe("locked");
  });

  it("tracks multiple eval bars independently (multi-board layout) and resets cleanly", () => {
    const tracker = new TemporalEvalTracker({ lockTicks: 2, hideAfterMissedTicks: 2 });
    const mainBar = makeDet(0.0326, 0.1145, 0.0233, 0.7445, "right");
    const miniBar = makeDet(0.7893, 0.5771, 0.0078, 0.2819, "right");

    tracker.update([mainBar, miniBar]);
    const locked = tracker.update([mainBar, miniBar]);
    expect(locked.phase).toBe("locked");
    expect(locked.activeBars).toHaveLength(2);

    // Mini board disappears while main board stays locked.
    tracker.update([mainBar]);
    const afterMiniCut = tracker.update([mainBar]);
    expect(afterMiniCut.phase).toBe("locked");
    expect(afterMiniCut.activeBars).toHaveLength(1);
    expect(afterMiniCut.activeBars[0]!.rect).toEqual(mainBar.rect);
    expect(afterMiniCut.hiddenCount).toBe(1);

    tracker.reset();
    const afterReset = tracker.getSnapshot();
    expect(afterReset.phase).toBe("searching");
    expect(afterReset.activeBars).toHaveLength(0);
    expect(afterReset.tick).toBe(0);
  });

  it("supports immediateLock for trusted verified ROIs and immediateHide on discontinuous seeks", () => {
    const tracker = new TemporalEvalTracker({ lockTicks: 3, hideAfterMissedTicks: 3, relockTicks: 1 });
    const bar = makeDet(0.0326, 0.1145, 0.0233, 0.7445, "right");

    // Fast-path cached/bundled ROI locks immediately in 1 tick.
    const locked = tracker.update([bar], { immediateLock: true });
    expect(locked.phase).toBe("locked");
    expect(locked.activeBars).toHaveLength(1);
    expect(tracker.getTrackedCandidates()).toHaveLength(1);

    // Seeking away hides immediately while keeping bar remembered for fast 1-tick re-lock.
    const seekHidden = tracker.update([], { immediateHide: true });
    expect(seekHidden.phase).toBe("hidden");
    expect(seekHidden.activeBars).toHaveLength(0);
    expect(seekHidden.hiddenCount).toBe(1);

    const seekBack = tracker.update([bar]);
    expect(seekBack.phase).toBe("locked");
    expect(seekBack.activeBars).toHaveLength(1);
  });

  it("suppresses an adjacent non-overlapping thin slit (IoU = 0) next to an active or candidate eval bar", () => {
    const tracker = new TemporalEvalTracker({ lockTicks: 2, hideAfterMissedTicks: 2 });
    const realBar = makeDet(0.145, 0.1, 0.02, 0.78, "right", "bimodal", 0.94);
    // Non-overlapping thin margin slit 0.005 left of realBar (IoU = 0, gapX = 0.005 <= 0.06).
    const adjacentSlit = makeDet(0.132, 0.1, 0.008, 0.78, "right", "uniform", 0.68);
    // Opposite-side slit 0.004 right of realBar (IoU = 0, different boardSide).
    const oppositeSideSlit = makeDet(0.169, 0.12, 0.006, 0.72, "left", "uniform", 0.66);

    expect(computeRectIou(realBar.rect, adjacentSlit.rect)).toBe(0);
    expect(computeRectIou(realBar.rect, oppositeSideSlit.rect)).toBe(0);

    // Even if the weaker slit appears first in the detections array, only realBar tracks & locks.
    const t1 = tracker.update([adjacentSlit, realBar]);
    expect(t1.phase).toBe("candidate");
    expect(t1.candidateCount).toBe(1);

    const t2 = tracker.update([adjacentSlit, realBar, oppositeSideSlit]);
    expect(t2.phase).toBe("locked");
    expect(t2.activeBars).toHaveLength(1);
    expect(t2.candidateCount).toBe(0);
    expect(t2.activeBars[0]!.rect).toEqual(realBar.rect);

    // On a momentary missed tick for realBar (still locked), an adjacent slit MUST NOT spawn a 2nd track.
    const t3 = tracker.update([adjacentSlit, oppositeSideSlit]);
    expect(t3.phase).toBe("locked");
    expect(t3.activeBars).toHaveLength(1);
    expect(t3.candidateCount).toBe(0);
    expect(t3.activeBars[0]!.rect).toEqual(realBar.rect);
  });

  it("keeps two legitimate side-by-side multi-board eval bars active simultaneously", () => {
    const tracker = new TemporalEvalTracker({ lockTicks: 2, hideAfterMissedTicks: 2 });
    const leftBoardBar = makeDet(0.042, 0.15, 0.019, 0.66, "right", "bimodal", 0.92);
    const rightBoardBar = makeDet(0.533, 0.15, 0.019, 0.66, "right", "bimodal", 0.91);

    tracker.update([leftBoardBar, rightBoardBar]);
    const locked = tracker.update([leftBoardBar, rightBoardBar]);
    expect(locked.phase).toBe("locked");
    expect(locked.activeBars).toHaveLength(2);
    expect(locked.activeBars.map((b) => b.rect)).toEqual([leftBoardBar.rect, rightBoardBar.rect]);
  });
});
