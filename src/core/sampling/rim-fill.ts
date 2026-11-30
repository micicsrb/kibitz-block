/**
 * Outer non-board rim median RGB sampler, trimmed-variance check, and axis-aware 1D stretch.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * - Vertical/square masks (h >= w): stretches a 2 px vertical border column horizontally.
 * - Horizontal masks (w > h): stretches a 2 px horizontal border row vertically.
 */

import { clamp, projectNormalizedRectToFrameRect } from "../geometry/content-rect.js";
import type { FrameBuffer, NormalizedRect, RgbColor, RimFillResult } from "../types.js";

export interface RimFillOptions {
  /** Pixels to skip immediately outside the mask edge to avoid codec bleed (default 1). */
  rimGapPx?: number;
  /** Thickness of the sampled outer rim in pixels, in [2, 4] (default 3). */
  rimThicknessPx?: number;
  /** Trimmed RMS RGB spread threshold above which axis-aware 1D stretch activates (default 14). */
  varianceThreshold?: number;
  /** Optional known chessboard side to exclude from rim sampling ("auto" picks lower-variance side). */
  boardSide?: "left" | "right" | "top" | "bottom" | "auto";
}

interface SideStats {
  side: "left" | "right" | "top" | "bottom";
  color: RgbColor;
  variance: number;
  sampleCount: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const STRETCH_STRIP_PX = 2;

function medianOfSorted(sorted: number[]): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = n >>> 1;
  if ((n & 1) === 1) {
    return sorted[mid] ?? 0;
  }
  return Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2);
}

/**
 * Sample an inclusive-exclusive pixel box [x0, x1) x [y0, y1) clamped to frame bounds,
 * returning channel-wise median RGB and top-10%-trimmed RMS color spread.
 * Trimming only the farthest 10% of samples rejects sparse arrows/UI chrome while
 * preserving high variance for smooth gradients, webcam overlaps, and chessboards.
 */
function analyzeRimRegion(
  frame: FrameBuffer,
  side: "left" | "right" | "top" | "bottom",
  rawX0: number,
  rawY0: number,
  rawX1: number,
  rawY1: number,
): SideStats | null {
  const x0 = Math.max(0, Math.min(frame.width, rawX0));
  const y0 = Math.max(0, Math.min(frame.height, rawY0));
  const x1 = Math.max(0, Math.min(frame.width, rawX1));
  const y1 = Math.max(0, Math.min(frame.height, rawY1));

  if (x1 <= x0 || y1 <= y0) {
    return null;
  }

  const count = (x1 - x0) * (y1 - y0);
  const rs: number[] = new Array(count);
  const gs: number[] = new Array(count);
  const bs: number[] = new Array(count);

  const { data, width } = frame;
  let k = 0;
  for (let y = y0; y < y1; y++) {
    const rowBase = y * width * 4;
    for (let x = x0; x < x1; x++) {
      const idx = rowBase + x * 4;
      rs[k] = data[idx] ?? 0;
      gs[k] = data[idx + 1] ?? 0;
      bs[k] = data[idx + 2] ?? 0;
      k += 1;
    }
  }

  const sortedR = rs.slice().sort((a, b) => a - b);
  const sortedG = gs.slice().sort((a, b) => a - b);
  const sortedB = bs.slice().sort((a, b) => a - b);

  const medR = medianOfSorted(sortedR);
  const medG = medianOfSorted(sortedG);
  const medB = medianOfSorted(sortedB);

  // Per-pixel mean-squared channel distance from the median color.
  const sqDists: number[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const dr = (rs[i] ?? 0) - medR;
    const dg = (gs[i] ?? 0) - medG;
    const db = (bs[i] ?? 0) - medB;
    sqDists[i] = (dr * dr + dg * dg + db * db) / 3;
  }
  sqDists.sort((a, b) => a - b);

  // Trim top 10% outliers (at least keep 1 sample).
  const keepCount = Math.max(1, Math.floor(count * 0.9));
  let sumSq = 0;
  for (let i = 0; i < keepCount; i++) {
    sumSq += sqDists[i] ?? 0;
  }
  const variance = Math.sqrt(sumSq / keepCount);

  return {
    side,
    color: { r: medR, g: medG, b: medB },
    variance,
    sampleCount: count,
    x0,
    y0,
    x1,
    y1,
  };
}

/**
 * Extract a 2 px wide vertical border column of height fh from the chosen left or right side.
 */
function extractVerticalBorderStrip(
  frame: FrameBuffer,
  side: "left" | "right",
  fx: number,
  fy: number,
  fw: number,
  fh: number,
  gapPx: number,
): Uint8ClampedArray {
  const strip = new Uint8ClampedArray(STRETCH_STRIP_PX * fh * 4);
  const { data, width, height } = frame;

  const baseCol =
    side === "left"
      ? clamp(fx - gapPx - STRETCH_STRIP_PX, 0, Math.max(0, width - STRETCH_STRIP_PX))
      : clamp(fx + fw + gapPx, 0, Math.max(0, width - STRETCH_STRIP_PX));

  for (let row = 0; row < fh; row++) {
    const sy = clamp(fy + row, 0, height - 1);
    for (let col = 0; col < STRETCH_STRIP_PX; col++) {
      const sx = clamp(baseCol + col, 0, width - 1);
      const srcIdx = (sy * width + sx) * 4;
      const dstIdx = (row * STRETCH_STRIP_PX + col) * 4;
      strip[dstIdx] = data[srcIdx] ?? 0;
      strip[dstIdx + 1] = data[srcIdx + 1] ?? 0;
      strip[dstIdx + 2] = data[srcIdx + 2] ?? 0;
      strip[dstIdx + 3] = 255;
    }
  }

  return strip;
}

/**
 * Extract a 2 px tall horizontal border row of width fw from the chosen top or bottom side.
 */
function extractHorizontalBorderStrip(
  frame: FrameBuffer,
  side: "top" | "bottom",
  fx: number,
  fy: number,
  fw: number,
  fh: number,
  gapPx: number,
): Uint8ClampedArray {
  const strip = new Uint8ClampedArray(fw * STRETCH_STRIP_PX * 4);
  const { data, width, height } = frame;

  const baseRow =
    side === "top"
      ? clamp(fy - gapPx - STRETCH_STRIP_PX, 0, Math.max(0, height - STRETCH_STRIP_PX))
      : clamp(fy + fh + gapPx, 0, Math.max(0, height - STRETCH_STRIP_PX));

  for (let row = 0; row < STRETCH_STRIP_PX; row++) {
    const sy = clamp(baseRow + row, 0, height - 1);
    for (let col = 0; col < fw; col++) {
      const sx = clamp(fx + col, 0, width - 1);
      const srcIdx = (sy * width + sx) * 4;
      const dstIdx = (row * fw + col) * 4;
      strip[dstIdx] = data[srcIdx] ?? 0;
      strip[dstIdx + 1] = data[srcIdx + 1] ?? 0;
      strip[dstIdx + 2] = data[srcIdx + 2] ?? 0;
      strip[dstIdx + 3] = 255;
    }
  }

  return strip;
}

/**
 * Compute outer non-board rim fill for a mask rect on a FrameBuffer.
 * - Low border variance -> solid median RGB.
 * - High border variance -> axis-aware 1D perpendicular border stretch:
 *   - h >= w: stretches a 2 px vertical border column horizontally.
 *   - w > h: stretches a 2 px horizontal border row vertically.
 */
export function computeRimFill(
  frame: FrameBuffer,
  rect: NormalizedRect,
  options?: RimFillOptions,
): RimFillResult {
  if (frame.width < 2 || frame.height < 2 || frame.data.length < frame.width * frame.height * 4) {
    return { mode: "fallback", reason: "invalid_frame" };
  }

  const box = projectNormalizedRectToFrameRect(rect, frame.width, frame.height);
  if (!box) {
    return { mode: "fallback", reason: "invalid_rect" };
  }

  const gapPx = Math.max(0, Math.min(4, Math.round(options?.rimGapPx ?? 1)));
  const thicknessPx = Math.max(2, Math.min(4, Math.round(options?.rimThicknessPx ?? 3)));
  const varianceThreshold = options?.varianceThreshold ?? 14;
  const boardSide = options?.boardSide ?? "auto";

  const { x: fx, y: fy, width: fw, height: fh } = box;
  const isVerticalOrSquare = fh >= fw;

  const leftStats = analyzeRimRegion(
    frame,
    "left",
    fx - gapPx - thicknessPx,
    fy,
    fx - gapPx,
    fy + fh,
  );
  const rightStats = analyzeRimRegion(
    frame,
    "right",
    fx + fw + gapPx,
    fy,
    fx + fw + gapPx + thicknessPx,
    fy + fh,
  );
  const topStats = analyzeRimRegion(
    frame,
    "top",
    fx,
    fy - gapPx - thicknessPx,
    fx + fw,
    fy - gapPx,
  );
  const bottomStats = analyzeRimRegion(
    frame,
    "bottom",
    fx,
    fy + fh + gapPx,
    fx + fw,
    fy + fh + gapPx + thicknessPx,
  );

  const primaryCandidates: SideStats[] = isVerticalOrSquare
    ? [leftStats, rightStats].filter((s): s is SideStats => s !== null && s.side !== boardSide)
    : [topStats, bottomStats].filter((s): s is SideStats => s !== null && s.side !== boardSide);

  const secondaryCandidates: SideStats[] = isVerticalOrSquare
    ? [topStats, bottomStats].filter((s): s is SideStats => s !== null && s.side !== boardSide)
    : [leftStats, rightStats].filter((s): s is SideStats => s !== null && s.side !== boardSide);

  // Pick the lowest-variance candidate along the primary axis first (avoids chessboard edge).
  primaryCandidates.sort((a, b) => a.variance - b.variance);
  secondaryCandidates.sort((a, b) => a.variance - b.variance);

  const chosenPrimary = primaryCandidates[0] ?? null;

  if (chosenPrimary) {
    if (chosenPrimary.variance <= varianceThreshold) {
      return {
        mode: "solid",
        color: chosenPrimary.color,
        variance: chosenPrimary.variance,
        sampleCount: chosenPrimary.sampleCount,
        sampledSide: chosenPrimary.side,
      };
    }

    // High border variance: emit axis-aware 1D perpendicular border stretch.
    if (isVerticalOrSquare && (chosenPrimary.side === "left" || chosenPrimary.side === "right")) {
      const strip = extractVerticalBorderStrip(
        frame,
        chosenPrimary.side,
        fx,
        fy,
        fw,
        fh,
        gapPx,
      );
      return {
        mode: "stretch-horizontal",
        strip,
        stripWidth: STRETCH_STRIP_PX,
        stripHeight: fh,
        color: chosenPrimary.color,
        variance: chosenPrimary.variance,
        sampledSide: chosenPrimary.side,
      };
    }

    if (!isVerticalOrSquare && (chosenPrimary.side === "top" || chosenPrimary.side === "bottom")) {
      const strip = extractHorizontalBorderStrip(
        frame,
        chosenPrimary.side,
        fx,
        fy,
        fw,
        fh,
        gapPx,
      );
      return {
        mode: "stretch-vertical",
        strip,
        stripWidth: fw,
        stripHeight: STRETCH_STRIP_PX,
        color: chosenPrimary.color,
        variance: chosenPrimary.variance,
        sampledSide: chosenPrimary.side,
      };
    }
  }

  // Fallback to secondary axis if primary axis rims were completely out of frame bounds.
  const chosenSecondary = secondaryCandidates[0] ?? null;
  if (chosenSecondary) {
    return {
      mode: "solid",
      color: chosenSecondary.color,
      variance: chosenSecondary.variance,
      sampleCount: chosenSecondary.sampleCount,
      sampledSide: chosenSecondary.side,
    };
  }

  return { mode: "fallback", reason: "no_outer_rim_samples" };
}

/**
 * Compute perceptual luminance delta between two RGB colors in [0, 255].
 */
export function colorLuminanceDelta(a: RgbColor, b: RgbColor): number {
  const lumA = 0.299 * a.r + 0.587 * a.g + 0.114 * a.b;
  const lumB = 0.299 * b.r + 0.587 * b.g + 0.114 * b.b;
  return Math.abs(lumA - lumB);
}
