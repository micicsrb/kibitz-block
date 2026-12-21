/**
 * Pure temporal locking, jitter smoothing, and camera-cut hysteresis state machine.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * ZERO browser, WebExtension, DOM, or Node imports permitted in src/core/.
 */

import { clamp, normalizeRect } from "../geometry/content-rect.js";
import type { NormalizedRect } from "../types.js";
import type { BoardSide } from "./chessboard.js";
import {
  areEvalBarsHorizontallyProximate,
  computeRectIou,
  type EvalBarDetection,
  type EvalBarKind,
} from "./eval-detector.js";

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
  readonly boardRect?: NormalizedRect;
}

/** Options for selecting the primary board rectangle across locked tracks. */
export interface SelectPrimaryBoardOptions {
  /** Minimum area ratio (`candidateArea / currentArea`) required to switch away from `previousPrimary` (default 1.15). */
  readonly switchAreaRatio?: number;
  /** Minimum IoU to associate a locked track's `boardRect` with `previousPrimary` (default 0.50). */
  readonly matchIouThreshold?: number;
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
  boardRect?: NormalizedRect;
  boardSide: BoardSide;
  kind: EvalBarKind;
  confidence: number;
  hits: number;
  lockedTicks: number;
  missedTicks: number;
  hiddenTicks: number;
  relockHits: number;
}

function sanitizeBoardRect(rect: NormalizedRect | undefined): NormalizedRect | undefined {
  if (!rect) return undefined;
  return normalizeRect(rect) ?? undefined;
}

/**
 * Select the primary chessboard rectangle across active locked tracks:
 * - Picks the largest locked/visible `boardRect` by area.
 * - Applies area hysteresis (default `switchAreaRatio = 1.15`): if a locked track matches
 *   `previousPrimary` (`IoU >= matchIouThreshold`, default 0.50), keeps tracking that board
 *   unless another locked board's area exceeds it by at least `switchAreaRatio`.
 * - Returns `null` immediately when no locked track carries a valid `boardRect`.
 */
export function selectPrimaryBoardRect(
  tracks: readonly TrackedEvalBar[],
  previousPrimary: NormalizedRect | null,
  options?: SelectPrimaryBoardOptions,
): NormalizedRect | null {
  const candidates: Array<{ rect: NormalizedRect; area: number; confidence: number }> = [];
  for (const track of tracks) {
    const normalized = sanitizeBoardRect(track.boardRect);
    if (!normalized) continue;
    candidates.push({
      rect: normalized,
      area: normalized.w * normalized.h,
      confidence: track.confidence,
    });
  }

  if (candidates.length === 0) {
    return null;
  }

  let largest = candidates[0]!;
  for (let i = 1; i < candidates.length; i++) {
    const cand = candidates[i]!;
    if (
      cand.area > largest.area + 1e-9 ||
      (Math.abs(cand.area - largest.area) <= 1e-9 && cand.confidence > largest.confidence)
    ) {
      largest = cand;
    }
  }

  const prevNorm = previousPrimary ? normalizeRect(previousPrimary) : null;
  if (!prevNorm) {
    return largest.rect;
  }

  const matchIouThreshold = clamp(options?.matchIouThreshold ?? 0.5, 0.1, 0.99);
  const rawSwitchRatio = options?.switchAreaRatio;
  const switchAreaRatio =
    typeof rawSwitchRatio === "number" && Number.isFinite(rawSwitchRatio)
      ? Math.max(1, rawSwitchRatio)
      : 1.15;

  let matchedCurrent: { rect: NormalizedRect; area: number; confidence: number } | null = null;
  let bestIou = 0;
  for (const cand of candidates) {
    const iou = computeRectIou(cand.rect, prevNorm);
    if (iou >= matchIouThreshold && iou > bestIou) {
      bestIou = iou;
      matchedCurrent = cand;
    }
  }

  if (!matchedCurrent) {
    return largest.rect;
  }

  if (
    largest !== matchedCurrent &&
    largest.area >= matchedCurrent.area * switchAreaRatio - 1e-9
  ) {
    return largest.rect;
  }

  return matchedCurrent.rect;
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

function detectionPriorityScore(det: TemporalDetectionInput): number {
  return det.confidence + (det.trusted ? 0.2 : 0) + (det.kind === "bimodal" ? 0.08 : 0);
}

function trackPriorityScore(track: Pick<InternalTrack, "confidence" | "kind">): number {
  return track.confidence + (track.kind === "bimodal" ? 0.08 : 0);
}

function rectsConflictInProximity(a: NormalizedRect, b: NormalizedRect): boolean {
  return computeRectIou(a, b) > 0.20 || areEvalBarsHorizontallyProximate(a, b);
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

    const lockedTracks = this.tracks.filter((t) => t.state === "locked");
    const nonLockedTracks = this.tracks
      .filter((t) => t.state !== "locked")
      .sort((a, b) => (a.state === "hidden" ? 0 : 1) - (b.state === "hidden" ? 0 : 1));

    const matchTrackAgainstDetections = (track: InternalTrack): void => {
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

      if (bestIdx < 0) return;

      const det = detections[bestIdx]!;
      usedDet[bestIdx] = 1;
      matchedTrackIds.add(track.id);

      track.kind = det.kind;
      track.confidence = det.confidence;
      track.missedTicks = 0;

      if (track.state === "locked") {
        track.rect = snapRectWithDeadband(track.rect, det.rect, this.jitterDeadbandNorm);
        const nextBoardRect = sanitizeBoardRect(det.boardRect);
        if (nextBoardRect) {
          track.boardRect = track.boardRect
            ? snapRectWithDeadband(track.boardRect, nextBoardRect, this.jitterDeadbandNorm)
            : nextBoardRect;
        } else {
          track.boardRect = undefined;
        }
        track.lockedTicks += 1;
      } else if (track.state === "hidden") {
        track.relockHits += 1;
        // Snap immediately to the latest verified box on re-lock (no slow crawl).
        track.rect = normalizeRect(det.rect) ?? track.rect;
        track.boardRect = sanitizeBoardRect(det.boardRect);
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
        track.boardRect = sanitizeBoardRect(det.boardRect);
        if (immediateLock || det.trusted || track.hits >= this.lockTicks) {
          track.state = "locked";
          track.lockedTicks = 1;
        }
      }
    };

    // 1. Match active locked tracks first so confirmed bars always retain priority.
    for (const track of lockedTracks) {
      matchTrackAgainstDetections(track);
    }

    // Suppress any remaining detection inside the proximity zone of an already-matched locked track.
    for (let i = 0; i < detections.length; i++) {
      if (usedDet[i]) continue;
      const detRect = detections[i]!.rect;
      if (
        lockedTracks.some(
          (t) => matchedTrackIds.has(t.id) && rectsConflictInProximity(detRect, t.rect),
        )
      ) {
        usedDet[i] = 1;
      }
    }

    // 2. Deduplicate remaining unmatched detections by priority so weaker adjacent slits never
    //    compete with or lock ahead of a stronger real eval bar in the same tick.
    const remainingIndices: number[] = [];
    for (let i = 0; i < detections.length; i++) {
      if (!usedDet[i]) remainingIndices.push(i);
    }
    remainingIndices.sort(
      (a, b) => detectionPriorityScore(detections[b]!) - detectionPriorityScore(detections[a]!),
    );
    const keptRemainingRects: NormalizedRect[] = [];
    for (const idx of remainingIndices) {
      const detRect = detections[idx]!.rect;
      if (keptRemainingRects.some((keptRect) => rectsConflictInProximity(detRect, keptRect))) {
        usedDet[idx] = 1;
      } else {
        keptRemainingRects.push(detRect);
      }
    }

    // 3. Match hidden (fast re-lock) and candidate tracks against deduplicated remaining detections.
    for (const track of nonLockedTracks) {
      if (
        track.state === "hidden" &&
        lockedTracks.some((locked) => rectsConflictInProximity(track.rect, locked.rect))
      ) {
        continue;
      }
      matchTrackAgainstDetections(track);
    }

    // 4. Age unmatched tracks and prune expired candidates / stale hidden memories.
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
          track.boardRect = undefined;
          track.hiddenTicks = 1;
          track.relockHits = 0;
        }
        surviving.push(track);
        continue;
      }

      // Hidden track awaiting return from camera cut.
      track.boardRect = undefined;
      track.hiddenTicks += 1;
      track.relockHits = 0;
      if (track.hiddenTicks <= this.rememberHiddenTicks) {
        surviving.push(track);
      }
    }

    // 5. Spawn new candidate/locked tracks for remaining unmatched detections (highest priority first),
    //    suppressing any slit inside the proximity conflict zone of an active locked/candidate track.
    for (const idx of remainingIndices) {
      if (usedDet[idx]) continue;
      const det = detections[idx]!;
      const detPriority = detectionPriorityScore(det);

      if (
        surviving.some(
          (t) => t.state === "locked" && rectsConflictInProximity(det.rect, t.rect),
        )
      ) {
        continue;
      }

      const conflictingCandidateIdx = surviving.findIndex(
        (t) => t.state === "candidate" && rectsConflictInProximity(det.rect, t.rect),
      );
      if (conflictingCandidateIdx >= 0) {
        const existing = surviving[conflictingCandidateIdx]!;
        if (detPriority <= trackPriorityScore(existing) + 0.05) {
          continue;
        }
        surviving.splice(conflictingCandidateIdx, 1);
      }

      const shouldLockNow = immediateLock || Boolean(det.trusted) || this.lockTicks <= 1;
      const track: InternalTrack = {
        id: `t${this.nextTrackId++}`,
        state: shouldLockNow ? "locked" : "candidate",
        rect: det.rect,
        boardRect: sanitizeBoardRect(det.boardRect),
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

    // 6. Prune stale hidden tracks that now conflict with an active locked track.
    const activeLockedRects = surviving
      .filter((t) => t.state === "locked")
      .map((t) => t.rect);
    this.tracks =
      activeLockedRects.length > 0
        ? surviving.filter(
            (t) =>
              t.state !== "hidden" ||
              !activeLockedRects.some((lockedRect) =>
                rectsConflictInProximity(t.rect, lockedRect),
              ),
          )
        : surviving;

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
          ...(track.boardRect ? { boardRect: track.boardRect } : {}),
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
