/**
 * Pure temporal locking, jitter smoothing, and camera-cut hysteresis state machine.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * ZERO browser, WebExtension, DOM, or Node imports permitted in src/core/.
 */

import { clamp, normalizeRect } from "../geometry/content-rect.js";
import type { NormalizedRect } from "../types.js";
import type { BoardSide } from "./chessboard.js";
import { computeRectIou, type EvalBarDetection, type EvalBarKind } from "./eval-detector.js";

/** High-level lifecycle phase of the temporal tracker. */
export type TemporalTrackerPhase = "searching" | "candidate" | "locked" | "hidden";

/** Active locked eval bar emitted by the temporal tracker. */
export interface TrackedEvalBar {
  readonly id: string;
  readonly rect: NormalizedRect;
  readonly boardSide: BoardSide;
  readonly kind: EvalBarKind;
  readonly confidence: number;
  readonly lockedTicks: number;
  readonly missedTicks: number;
}

/** Configuration for `TemporalEvalTracker`. */
export interface TemporalTrackerOptions {
  /** Consecutive spatially consistent ticks required to lock a newly discovered bar (default 3). */
  lockTicks?: number;
  /** Consecutive missed ticks before hiding a locked bar on camera cuts (default 3). */
  hideAfterMissedTicks?: number;
  /** Consecutive matching ticks required to re-lock a recently hidden bar after camera cut (default 1). */
  relockTicks?: number;
  /** Maximum ticks to retain hidden bars for fast re-lock before forgetting them (default 90). */
  rememberHiddenTicks?: number;
  /** Minimum IoU (or horizontal/vertical proximity) to associate a detection with an existing track (default 0.45). */
  matchIouThreshold?: number;
  /** Normalized coordinate deadband below which 1 px quantization flicker stays frozen while locked (default 0.0015). */
  jitterDeadbandNorm?: number;
}

/** Detection input accepted by `TemporalEvalTracker.update()`. */
export interface TemporalDetectionInput extends EvalBarDetection {
  /** Optional flag marking a fast-path verified cached/bundled ROI eligible for 1-tick lock. */
  readonly trusted?: boolean;
}

/** Per-tick behavior overrides for `TemporalEvalTracker.update()`. */
export interface TemporalUpdateOptions {
  /** Lock new detections on this tick immediately (used for fast-path verified cached/bundled ROIs). */
  immediateLock?: boolean;
  /** Transition missed locked tracks to hidden immediately (used on discontinuous video seeks). */
  immediateHide?: boolean;
}

/** Lightweight view of tracked bars for fast-path ROI re-verification. */
export interface TrackedRoiCandidate {
  readonly rect: NormalizedRect;
  readonly boardSide: BoardSide;
  readonly state: "locked" | "hidden" | "candidate";
}

/** Immutable snapshot returned on every tracker tick. */
export interface TemporalTrackerSnapshot {
  readonly tick: number;
  readonly phase: TemporalTrackerPhase;
  readonly activeBars: readonly TrackedEvalBar[];
  readonly candidateCount: number;
  readonly hiddenCount: number;
}

interface InternalTrack {
  id: string;
  state: "candidate" | "locked" | "hidden";
  rect: NormalizedRect;
  boardSide: BoardSide;
  kind: EvalBarKind;
  confidence: number;
  hits: number;
  lockedTicks: number;
  missedTicks: number;
  hiddenTicks: number;
  relockHits: number;
}

function maxEdgeDelta(a: NormalizedRect, b: NormalizedRect): number {
  const dx0 = Math.abs(a.x - b.x);
  const dy0 = Math.abs(a.y - b.y);
  const dx1 = Math.abs(a.x + a.w - (b.x + b.w));
  const dy1 = Math.abs(a.y + a.h - (b.y + b.h));
  return Math.max(dx0, dy0, dx1, dy1);
}

function snapRectWithDeadband(
  current: NormalizedRect,
  target: NormalizedRect,
  deadbandNorm: number,
): NormalizedRect {
  // Freeze completely against 1 px quantization flicker while locked.
  if (maxEdgeDelta(current, target) <= deadbandNorm) {
    return current;
  }

  // Snap immediately in 1 tick on real shifts (zero slow EMA crawling).
  return normalizeRect(target) ?? current;
}

function isSpatialMatch(
  trackRect: NormalizedRect,
  detRect: NormalizedRect,
  iouThreshold: number,
): { matched: boolean; score: number } {
  const iou = computeRectIou(trackRect, detRect);
  if (iou >= iouThreshold) {
    return { matched: true, score: iou };
  }

  // Thin vertical bars (~0.008 wide) can shift by 1-2 px and drop raw IoU slightly even when aligned.
  const cxA = trackRect.x + trackRect.w * 0.5;
  const cxB = detRect.x + detRect.w * 0.5;
  const maxCxDiff = Math.max(0.008, Math.max(trackRect.w, detRect.w) * 0.75);
  const yOverlap = Math.max(
    0,
    Math.min(trackRect.y + trackRect.h, detRect.y + detRect.h) - Math.max(trackRect.y, detRect.y),
  );
  const yUnion = Math.max(
    1e-6,
    Math.max(trackRect.y + trackRect.h, detRect.y + detRect.h) - Math.min(trackRect.y, detRect.y),
  );
  const yIou = yOverlap / yUnion;

  if (Math.abs(cxA - cxB) <= maxCxDiff && yIou >= 0.75) {
    return { matched: true, score: 0.4 * iou + 0.6 * yIou };
  }

  return { matched: false, score: 0 };
}

/**
 * Deterministic temporal locking and camera-cut hysteresis tracker for detected vertical eval bars.
 */
export class TemporalEvalTracker {
  private readonly lockTicks: number;
  private readonly hideAfterMissedTicks: number;
  private readonly relockTicks: number;
  private readonly rememberHiddenTicks: number;
  private readonly matchIouThreshold: number;
  private readonly jitterDeadbandNorm: number;

  private tracks: InternalTrack[] = [];
  private tickCount = 0;
  private nextTrackId = 1;

  constructor(options?: TemporalTrackerOptions) {
    this.lockTicks = Math.max(1, Math.round(options?.lockTicks ?? 3));
    this.hideAfterMissedTicks = Math.max(1, Math.round(options?.hideAfterMissedTicks ?? 3));
    this.relockTicks = Math.max(1, Math.round(options?.relockTicks ?? 1));
    this.rememberHiddenTicks = Math.max(1, Math.round(options?.rememberHiddenTicks ?? 90));
    this.matchIouThreshold = clamp(options?.matchIouThreshold ?? 0.45, 0.1, 0.95);
    this.jitterDeadbandNorm = clamp(options?.jitterDeadbandNorm ?? 0.0015, 0, 0.01);
  }

  /** Reset all tracks and counters (e.g. on SPA navigation or new video load). */
  reset(): void {
    this.tracks = [];
    this.tickCount = 0;
  }

  /** Advance the temporal tracker by one sampled video tick. */
  update(
    detections: readonly TemporalDetectionInput[],
    options?: TemporalUpdateOptions,
  ): TemporalTrackerSnapshot {
    this.tickCount += 1;
    const immediateLock = Boolean(options?.immediateLock);
    const immediateHide = Boolean(options?.immediateHide);

    const usedDet = new Uint8Array(detections.length);
    const matchedTrackIds = new Set<string>();

    // Priority order when greedily matching detections: locked -> hidden (fast re-lock) -> candidate.
    const statePriority: Record<InternalTrack["state"], number> = {
      locked: 0,
      hidden: 1,
      candidate: 2,
    };
    const sortedTracks = this.tracks
      .slice()
      .sort((a, b) => statePriority[a.state] - statePriority[b.state]);

    for (const track of sortedTracks) {
      let bestIdx = -1;
      let bestScore = 0;

      for (let i = 0; i < detections.length; i++) {
        if (usedDet[i]) continue;
        const det = detections[i]!;
        if (det.boardSide !== track.boardSide) continue;
        const match = isSpatialMatch(track.rect, det.rect, this.matchIouThreshold);
        if (match.matched && match.score > bestScore) {
          bestScore = match.score;
          bestIdx = i;
        }
      }

      if (bestIdx < 0) continue;

      const det = detections[bestIdx]!;
      usedDet[bestIdx] = 1;
      matchedTrackIds.add(track.id);

      track.kind = det.kind;
      track.confidence = det.confidence;
      track.missedTicks = 0;

      if (track.state === "locked") {
        track.rect = snapRectWithDeadband(track.rect, det.rect, this.jitterDeadbandNorm);
        track.lockedTicks += 1;
      } else if (track.state === "hidden") {
        track.relockHits += 1;
        // Snap immediately to the latest verified box on re-lock (no slow crawl).
        track.rect = normalizeRect(det.rect) ?? track.rect;
        if (track.relockHits >= this.relockTicks) {
          track.state = "locked";
          track.hiddenTicks = 0;
          track.relockHits = 0;
          track.lockedTicks += 1;
        }
      } else {
        // Candidate track accumulating consecutive confirmations: snap directly to latest box.
        track.hits += 1;
        track.rect = normalizeRect(det.rect) ?? track.rect;
        if (immediateLock || det.trusted || track.hits >= this.lockTicks) {
          track.state = "locked";
          track.lockedTicks = 1;
        }
      }
    }

    // Age unmatched tracks and prune expired candidates / stale hidden memories.
    const surviving: InternalTrack[] = [];
    for (const track of this.tracks) {
      if (matchedTrackIds.has(track.id)) {
        surviving.push(track);
        continue;
      }

      if (track.state === "candidate") {
        // Require consecutive ticks to lock; a single miss resets unconfirmed candidates.
        continue;
      }

      if (track.state === "locked") {
        track.missedTicks += 1;
        if (immediateHide || track.missedTicks >= this.hideAfterMissedTicks) {
          track.state = "hidden";
          track.hiddenTicks = 1;
          track.relockHits = 0;
        }
        surviving.push(track);
        continue;
      }

      // Hidden track awaiting return from camera cut.
      track.hiddenTicks += 1;
      track.relockHits = 0;
      if (track.hiddenTicks <= this.rememberHiddenTicks) {
        surviving.push(track);
      }
    }

    // Spawn new candidate tracks for any unmatched detections.
    for (let i = 0; i < detections.length; i++) {
      if (usedDet[i]) continue;
      const det = detections[i]!;
      const shouldLockNow = immediateLock || Boolean(det.trusted) || this.lockTicks <= 1;
      const track: InternalTrack = {
        id: `t${this.nextTrackId++}`,
        state: shouldLockNow ? "locked" : "candidate",
        rect: det.rect,
        boardSide: det.boardSide,
        kind: det.kind,
        confidence: det.confidence,
        hits: 1,
        lockedTicks: shouldLockNow ? 1 : 0,
        missedTicks: 0,
        hiddenTicks: 0,
        relockHits: 0,
      };
      surviving.push(track);
    }

    this.tracks = surviving;
    return this.getSnapshot();
  }

  /** Return active locked, hidden, and candidate tracks for fast-path ROI re-verification. */
  getTrackedCandidates(): TrackedRoiCandidate[] {
    const statePriority: Record<InternalTrack["state"], number> = {
      locked: 0,
      hidden: 1,
      candidate: 2,
    };
    return this.tracks
      .slice()
      .sort((a, b) => statePriority[a.state] - statePriority[b.state])
      .map((t) => ({
        rect: t.rect,
        boardSide: t.boardSide,
        state: t.state,
      }));
  }

  /** Read the current tracker snapshot without advancing a tick. */
  getSnapshot(): TemporalTrackerSnapshot {
    const activeBars: TrackedEvalBar[] = [];
    let candidateCount = 0;
    let hiddenCount = 0;

    for (const track of this.tracks) {
      if (track.state === "locked") {
        activeBars.push({
          id: track.id,
          rect: track.rect,
          boardSide: track.boardSide,
          kind: track.kind,
          confidence: track.confidence,
          lockedTicks: track.lockedTicks,
          missedTicks: track.missedTicks,
        });
      } else if (track.state === "candidate") {
        candidateCount += 1;
      } else {
        hiddenCount += 1;
      }
    }

    let phase: TemporalTrackerPhase = "searching";
    if (activeBars.length > 0) {
      phase = "locked";
    } else if (hiddenCount > 0) {
      phase = "hidden";
    } else if (candidateCount > 0) {
      phase = "candidate";
    }

    return {
      tick: this.tickCount,
      phase,
      activeBars,
      candidateCount,
      hiddenCount,
    };
  }
}
