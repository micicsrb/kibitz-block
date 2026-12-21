/**
 * Pure mask merging, auto-vs-manual overlap deduplication, ROI cache merging,
 * and verified manual-mask camera-cut hysteresis tracking.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * ZERO browser, WebExtension, DOM, or Node imports permitted in src/core/.
 */

import { computeRectIou } from "../cv/eval-detector.js";
import type {
  CachedRoiEntry,
  LayoutVariant,
  MaskDefinition,
  NormalizedRect,
} from "../types.js";
import { MAX_ROIS_PER_CACHED_CHANNEL } from "./schema.js";

/**
 * Resolve effective verification mode for a mask within an optional layout variant.
 * Non-eval masks ("lines", "custom") are ALWAYS "static".
 */
export function resolveMaskVerificationMode(
  mask: Pick<MaskDefinition, "role" | "verificationMode">,
  variant?: Pick<LayoutVariant, "verificationMode"> | null,
): "verified" | "static" {
  if (mask.role !== "eval") {
    return "static";
  }
  return mask.verificationMode ?? variant?.verificationMode ?? "static";
}

/**
 * Compute overlap containment ratio `intersection / min(areaA, areaB)`.
 */
export function computeRectOverlapContainment(a: NormalizedRect, b: NormalizedRect): number {
  const ix1 = Math.max(a.x, b.x);
  const iy1 = Math.max(a.y, b.y);
  const ix2 = Math.min(a.x + a.w, b.x + b.w);
  const iy2 = Math.min(a.y + a.h, b.y + b.h);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) return 0;

  const minArea = Math.min(a.w * a.h, b.w * b.h);
  return minArea > 0 ? inter / minArea : 0;
}

/**
 * Returns true if two masks overlap strongly enough that an auto-detected mask must be
 * deduplicated in favor of a manual mask (or suppressed ROI).
 * Uses both IoU and containment so a wider manual drag box covering a thin auto bar always wins.
 */
export function rectsOverlapForMaskDedupe(
  a: NormalizedRect,
  b: NormalizedRect,
  iouThreshold = 0.2,
  containmentThreshold = 0.35,
): boolean {
  if (computeRectIou(a, b) >= iouThreshold) return true;
  if (computeRectOverlapContainment(a, b) >= containmentThreshold) return true;
  return false;
}

/**
 * Filter out any auto-detected masks that overlap active, visible manual masks or user-suppressed rects.
 * Manual masks with `hidden === true` are ignored so hidden manual overrides never block auto-detection.
 */
export function filterOverlappingAutoMasks<T extends { rect: NormalizedRect }>(
  manualMasks: readonly Pick<MaskDefinition, "rect" | "hidden">[],
  autoMasks: readonly T[],
  suppressedRects: readonly NormalizedRect[] = [],
): T[] {
  if (autoMasks.length === 0) return [];
  const activeManualMasks = manualMasks.filter((manual) => manual.hidden !== true);
  if (activeManualMasks.length === 0 && suppressedRects.length === 0) {
    return autoMasks.slice();
  }

  return autoMasks.filter((autoMask) => {
    for (const manual of activeManualMasks) {
      if (rectsOverlapForMaskDedupe(autoMask.rect, manual.rect)) {
        return false;
      }
    }
    for (const suppressed of suppressedRects) {
      if (rectsOverlapForMaskDedupe(autoMask.rect, suppressed)) {
        return false;
      }
    }
    return true;
  });
}

/**
 * Merge newly locked eval bar ROIs into a channel's cached ROI list (most recent first),
 * deduplicating overlapping entries with matching boardSide and capping at `maxRois`.
 */
export function mergeCachedRoiEntries(
  existing: readonly CachedRoiEntry[],
  incoming: readonly CachedRoiEntry[],
  maxRois = MAX_ROIS_PER_CACHED_CHANNEL,
): CachedRoiEntry[] {
  const merged: CachedRoiEntry[] = [];

  const upsert = (entry: CachedRoiEntry): void => {
    for (let i = 0; i < merged.length; i++) {
      const prev = merged[i]!;
      if (
        prev.boardSide === entry.boardSide &&
        rectsOverlapForMaskDedupe(prev.rect, entry.rect, 0.35, 0.55)
      ) {
        if (entry.lastVerifiedAt >= prev.lastVerifiedAt) {
          merged[i] = entry;
        }
        return;
      }
    }
    merged.push(entry);
  };

  for (const item of incoming) {
    upsert(item);
  }
  for (const item of existing) {
    upsert(item);
  }

  merged.sort((a, b) => b.lastVerifiedAt - a.lastVerifiedAt);
  return merged.slice(0, Math.max(1, maxRois));
}

interface VerifiedManualState {
  visible: boolean;
  missedTicks: number;
}

/**
 * Hysteresis state machine for user-saved `verified` eval masks so they fade out cleanly
 * on camera cuts and reappear immediately in 1 tick when the board returns.
 */
export class VerifiedManualMaskTracker {
  private readonly hideAfterMissedTicks: number;
  private states = new Map<string, VerifiedManualState>();

  constructor(hideAfterMissedTicks = 2) {
    this.hideAfterMissedTicks = Math.max(1, Math.round(hideAfterMissedTicks));
  }

  reset(): void {
    this.states.clear();
  }

  /** Explicitly seed a newly drawn verified manual mask as visible immediately. */
  markVerified(maskId: string): void {
    this.states.set(maskId, { visible: true, missedTicks: 0 });
  }

  /** Remove state for deleted masks. */
  prune(validIds: ReadonlySet<string>): void {
    for (const id of this.states.keys()) {
      if (!validIds.has(id)) {
        this.states.delete(id);
      }
    }
  }

  /**
   * Update hysteresis state for all verified manual masks given the set of IDs verified on this tick.
   */
  update(
    trackedIds: readonly string[],
    verifiedIds: ReadonlySet<string>,
    options?: { immediateHide?: boolean },
  ): Set<string> {
    const valid = new Set(trackedIds);
    this.prune(valid);

    const visibleIds = new Set<string>();
    const immediateHide = Boolean(options?.immediateHide);

    for (const id of trackedIds) {
      const prev = this.states.get(id);
      if (verifiedIds.has(id)) {
        this.states.set(id, { visible: true, missedTicks: 0 });
        visibleIds.add(id);
        continue;
      }

      if (!prev || !prev.visible) {
        this.states.set(id, { visible: false, missedTicks: this.hideAfterMissedTicks });
        continue;
      }

      const nextMissed = prev.missedTicks + 1;
      if (immediateHide || nextMissed >= this.hideAfterMissedTicks) {
        this.states.set(id, { visible: false, missedTicks: nextMissed });
      } else {
        this.states.set(id, { visible: true, missedTicks: nextMissed });
        visibleIds.add(id);
      }
    }

    return visibleIds;
  }

  isVisible(maskId: string): boolean {
    return this.states.get(maskId)?.visible === true;
  }
}
