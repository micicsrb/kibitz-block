/**
 * Click-to-Snap 4-way directional edge expansion + magnetic drag edge snapping.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * Designed specifically to snap cleanly onto:
 * - Vertical chess evaluation bars (including bimodal white/dark splits & top/bottom score digits)
 * - Horizontal chess evaluation bars (including left/right white/dark splits)
 * - Rectangular engine-line / spoiler boxes
 * With asymmetric, board-aware, resolution-normalized outward bleed (0 on board-facing edges).
 */

import {
  clamp,
  normalizeRect,
  projectNormalizedRectToFrameRect,
  round4,
} from "../geometry/content-rect.js";
import type { FrameBuffer, NormalizedRect, PixelRect, RgbColor, SnapResult } from "../types.js";

/** Default normalized bleed on the outer backdrop side (~1.3 px at 1920px width). */
export const DEFAULT_OUTER_BLEED_NORM = 0.0007;
/** Default normalized bleed on minor/end edges (~0.4 px at 1080px height). */
export const DEFAULT_MINOR_BLEED_NORM = 0.0004;
/** Flush / near-flush board seam overlap (~1.7 px at 1080p), matching CV auto-detection on chroma-bleed seams. */
export const DEFAULT_FLUSH_SEAM_OVERLAP_NORM = 0.0009;
/** Maximum normalized gap between bar and adjacent chessboard treated as flush / near-flush. */
const FLUSH_SEAM_MAX_GAP_NORM = 0.0025;
const BOARD_MIN_SCORE = 60;
const BOARD_MIN_ALTERNATIONS = 2;

export interface SnapExpandOptions {
  /** Resolution-normalized outward bleed on outer backdrop edge (default 0.0007). */
  outerBleedNorm?: number;
  /** Resolution-normalized outward bleed on top/bottom or non-major ends (default 0.0004). */
  minorBleedNorm?: number;
  /** Resolution-normalized overlap on flush board-facing seams (default 0.0009). */
  flushSeamOverlapNorm?: number;
  /** Maximum fraction of frame width considered for vertical eval bar expansion (default 0.10). */
  maxBarWidthFrac?: number;
  /** Maximum fraction of frame width/height for general box snap (default 0.55 / 0.98). */
  maxBoxWidthFrac?: number;
  maxBoxHeightFrac?: number;
  /** Minimum snapped dimension in frame pixels (default 4). */
  minBoxSizePx?: number;
}

export interface MagneticDragOptions {
  /** Search radius in frame pixels on each side of the dragged border (default 6). */
  searchRadiusPx?: number;
  /** Minimum edge gradient required to magnetically snap a border (default 22). */
  edgeThreshold?: number;
  /** Resolution-normalized outward bleed on outer backdrop edge (default 0.0007). */
  outerBleedNorm?: number;
  /** Resolution-normalized outward bleed on minor/end edges (default 0.0004). */
  minorBleedNorm?: number;
  /** Resolution-normalized overlap on flush board-facing seams (default 0.0009). */
  flushSeamOverlapNorm?: number;
}

function readRgb(frame: FrameBuffer, x: number, y: number): RgbColor {
  const cx = clamp(x, 0, frame.width - 1);
  const cy = clamp(y, 0, frame.height - 1);
  const idx = (cy * frame.width + cx) * 4;
  return {
    r: frame.data[idx] ?? 0,
    g: frame.data[idx + 1] ?? 0,
    b: frame.data[idx + 2] ?? 0,
  };
}

function rgbDist(a: RgbColor, b: RgbColor): number {
  return (Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b)) / 3;
}

function rgbMaxDiff(a: RgbColor, b: RgbColor): number {
  return Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b));
}

function rgbSat(c: RgbColor): number {
  return Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b);
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >>> 1;
  if ((sorted.length & 1) === 1) return sorted[mid] ?? 0;
  return Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2);
}

function sampleSeedColor(frame: FrameBuffer, sx: number, sy: number): RgbColor {
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const c = readRgb(frame, sx + dx, sy + dy);
      rs.push(c.r);
      gs.push(c.g);
      bs.push(c.b);
    }
  }
  return { r: median(rs), g: median(gs), b: median(bs) };
}

function isContinuousVerticalBoundary(frame: FrameBuffer, x: number, sy: number, seed: RgbColor): boolean {
  let hits = 0;
  let total = 0;
  for (let dy = -2; dy <= 2; dy++) {
    const y = sy + dy;
    if (y < 0 || y >= frame.height) continue;
    total += 1;
    if (rgbMaxDiff(readRgb(frame, x, y), seed) >= 24) {
      hits += 1;
    }
  }
  return total > 0 && hits >= Math.ceil(total * 0.6);
}

function isContinuousHorizontalBoundary(frame: FrameBuffer, sx: number, y: number, seed: RgbColor): boolean {
  let hits = 0;
  let total = 0;
  for (let dx = -2; dx <= 2; dx++) {
    const x = sx + dx;
    if (x < 0 || x >= frame.width) continue;
    total += 1;
    if (rgbMaxDiff(readRgb(frame, x, y), seed) >= 24) {
      hits += 1;
    }
  }
  return total > 0 && hits >= Math.ceil(total * 0.6);
}

/**
 * Scan along a single horizontal line from sx to find [left, right] wall indices
 * around a seed color, bridging only tiny 1 px non-continuous text strokes while
 * stopping strictly at continuous vertical box/bar walls.
 */
function findHorizontalWallsAtRow(
  frame: FrameBuffer,
  sx: number,
  sy: number,
  seed: RgbColor,
  maxRadius: number,
): { left: number; right: number; leftEdge: number; rightEdge: number } {
  const { width } = frame;
  const colorTol = 30;
  const gradThresh = 26;

  let left = sx;
  let leftEdge = 0;
  const minX = Math.max(0, sx - maxRadius);
  for (let x = sx - 1; x >= minX; x--) {
    const cur = readRgb(frame, x, sy);
    const prev = readRgb(frame, x + 1, sy);
    const stepGrad = rgbMaxDiff(cur, prev);
    const seedDiff = rgbDist(cur, seed);

    if (stepGrad >= gradThresh || seedDiff > colorTol) {
      const next = x - 1 >= minX ? readRgb(frame, x - 1, sy) : null;
      // Only bridge a 1 px isolated stroke that returns sharply back to seed color.
      const bridgesStroke =
        next !== null &&
        !isContinuousVerticalBoundary(frame, x, sy, seed) &&
        rgbMaxDiff(next, seed) <= 14 &&
        rgbMaxDiff(cur, next) >= 18;
      if (!bridgesStroke) {
        leftEdge = Math.max(stepGrad, seedDiff);
        break;
      }
    }
    left = x;
  }

  let right = sx;
  let rightEdge = 0;
  const maxX = Math.min(width - 1, sx + maxRadius);
  for (let x = sx + 1; x <= maxX; x++) {
    const cur = readRgb(frame, x, sy);
    const prev = readRgb(frame, x - 1, sy);
    const stepGrad = rgbMaxDiff(cur, prev);
    const seedDiff = rgbDist(cur, seed);

    if (stepGrad >= gradThresh || seedDiff > colorTol) {
      const next = x + 1 <= maxX ? readRgb(frame, x + 1, sy) : null;
      const bridgesStroke =
        next !== null &&
        !isContinuousVerticalBoundary(frame, x, sy, seed) &&
        rgbMaxDiff(next, seed) <= 14 &&
        rgbMaxDiff(cur, next) >= 18;
      if (!bridgesStroke) {
        rightEdge = Math.max(stepGrad, seedDiff);
        break;
      }
    }
    right = x;
  }

  return { left, right, leftEdge, rightEdge };
}

/**
 * Scan along a single vertical line from sy to find [top, bottom] wall indices around seed color.
 */
function findVerticalWallsAtCol(
  frame: FrameBuffer,
  sx: number,
  sy: number,
  seed: RgbColor,
  maxRadius: number,
): { top: number; bottom: number; topEdge: number; bottomEdge: number } {
  const { height } = frame;
  const colorTol = 30;
  const gradThresh = 26;

  let top = sy;
  let topEdge = 0;
  const minY = Math.max(0, sy - maxRadius);
  for (let y = sy - 1; y >= minY; y--) {
    const cur = readRgb(frame, sx, y);
    const prev = readRgb(frame, sx, y + 1);
    const stepGrad = rgbMaxDiff(cur, prev);
    const seedDiff = rgbDist(cur, seed);

    if (stepGrad >= gradThresh || seedDiff > colorTol) {
      const next = y - 1 >= minY ? readRgb(frame, sx, y - 1) : null;
      const bridgesStroke =
        next !== null &&
        !isContinuousHorizontalBoundary(frame, sx, y, seed) &&
        rgbMaxDiff(next, seed) <= 14 &&
        rgbMaxDiff(cur, next) >= 18;
      if (!bridgesStroke) {
        topEdge = Math.max(stepGrad, seedDiff);
        break;
      }
    }
    top = y;
  }

  let bottom = sy;
  let bottomEdge = 0;
  const maxY = Math.min(height - 1, sy + maxRadius);
  for (let y = sy + 1; y <= maxY; y++) {
    const cur = readRgb(frame, sx, y);
    const prev = readRgb(frame, sx, y - 1);
    const stepGrad = rgbMaxDiff(cur, prev);
    const seedDiff = rgbDist(cur, seed);

    if (stepGrad >= gradThresh || seedDiff > colorTol) {
      const next = y + 1 <= maxY ? readRgb(frame, sx, y + 1) : null;
      const bridgesStroke =
        next !== null &&
        !isContinuousHorizontalBoundary(frame, sx, y, seed) &&
        rgbMaxDiff(next, seed) <= 14 &&
        rgbMaxDiff(cur, next) >= 18;
      if (!bridgesStroke) {
        bottomEdge = Math.max(stepGrad, seedDiff);
        break;
      }
    }
    bottom = y;
  }

  return { top, bottom, topEdge, bottomEdge };
}

interface StripSliceStats {
  medianColor: RgbColor;
  spread: number;
  saturation: number;
  edgeA: number;
  edgeB: number;
  extA: RgbColor | null;
  extB: RgbColor | null;
}

function measureRowSlice(
  frame: FrameBuffer,
  y: number,
  left: number,
  right: number,
): StripSliceStats {
  const bw = right - left + 1;
  const innerL = bw >= 5 ? left + 1 : left;
  const innerR = bw >= 5 ? right - 1 : right;
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  for (let x = innerL; x <= innerR; x++) {
    const c = readRgb(frame, x, y);
    rs.push(c.r);
    gs.push(c.g);
    bs.push(c.b);
  }
  const med: RgbColor = { r: median(rs), g: median(gs), b: median(bs) };
  let totalDev = 0;
  for (let i = 0; i < rs.length; i++) {
    totalDev +=
      (Math.abs((rs[i] ?? 0) - med.r) +
        Math.abs((gs[i] ?? 0) - med.g) +
        Math.abs((bs[i] ?? 0) - med.b)) /
      3;
  }
  const spread = rs.length > 0 ? totalDev / rs.length : 0;

  const extA1 = left >= 1 ? readRgb(frame, left - 1, y) : null;
  const extA2 = left >= 2 ? readRgb(frame, left - 2, y) : extA1;
  const extB1 = right + 1 < frame.width ? readRgb(frame, right + 1, y) : null;
  const extB2 = right + 2 < frame.width ? readRgb(frame, right + 2, y) : extB1;

  const edgeA = extA1 && extA2 ? Math.max(rgbMaxDiff(med, extA1), rgbMaxDiff(med, extA2)) : 40;
  const edgeB = extB1 && extB2 ? Math.max(rgbMaxDiff(med, extB1), rgbMaxDiff(med, extB2)) : 40;

  return {
    medianColor: med,
    spread,
    saturation: rgbSat(med),
    edgeA,
    edgeB,
    extA: extA1,
    extB: extB1,
  };
}

function measureColSlice(
  frame: FrameBuffer,
  x: number,
  top: number,
  bottom: number,
): StripSliceStats {
  const bh = bottom - top + 1;
  const innerT = bh >= 5 ? top + 1 : top;
  const innerB = bh >= 5 ? bottom - 1 : bottom;
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  for (let y = innerT; y <= innerB; y++) {
    const c = readRgb(frame, x, y);
    rs.push(c.r);
    gs.push(c.g);
    bs.push(c.b);
  }
  const med: RgbColor = { r: median(rs), g: median(gs), b: median(bs) };
  let totalDev = 0;
  for (let i = 0; i < rs.length; i++) {
    totalDev +=
      (Math.abs((rs[i] ?? 0) - med.r) +
        Math.abs((gs[i] ?? 0) - med.g) +
        Math.abs((bs[i] ?? 0) - med.b)) /
      3;
  }
  const spread = rs.length > 0 ? totalDev / rs.length : 0;

  const extA1 = top >= 1 ? readRgb(frame, x, top - 1) : null;
  const extA2 = top >= 2 ? readRgb(frame, x, top - 2) : extA1;
  const extB1 = bottom + 1 < frame.height ? readRgb(frame, x, bottom + 1) : null;
  const extB2 = bottom + 2 < frame.height ? readRgb(frame, x, bottom + 2) : extB1;

  const edgeA = extA1 && extA2 ? Math.max(rgbMaxDiff(med, extA1), rgbMaxDiff(med, extA2)) : 40;
  const edgeB = extB1 && extB2 ? Math.max(rgbMaxDiff(med, extB1), rgbMaxDiff(med, extB2)) : 40;

  return {
    medianColor: med,
    spread,
    saturation: rgbSat(med),
    edgeA,
    edgeB,
    extA: extA1,
    extB: extB1,
  };
}

/**
 * Expand a narrow vertical eval bar upward and downward from sy across internal
 * white/dark bimodal splits and score text digits while left/right bar walls persist.
 */
function expandVerticalBar(
  frame: FrameBuffer,
  sy: number,
  left: number,
  right: number,
): { top: number; bottom: number; confidence: number } {
  const seedSlice = measureRowSlice(frame, sy, left, right);
  const maxTextBridge = Math.max(10, Math.round(frame.height * 0.045));

  const expandDir = (step: -1 | 1): number => {
    let lastValid = sy;
    let prevColor = seedSlice.medianColor;
    let textBridgeCount = 0;

    for (let y = sy + step; y >= 0 && y < frame.height; y += step) {
      const slice = measureRowSlice(frame, y, left, right);
      const hasStrongWallA = slice.edgeA >= 20;
      const hasStrongWallB = slice.edgeB >= 20;
      const hasMildWallA = slice.edgeA >= 10;
      const hasMildWallB = slice.edgeB >= 10;

      if (!hasStrongWallA && !hasStrongWallB) {
        break;
      }

      // Stop if interior merges nearly identically into a side exterior while the opposite side isn't a strong wall.
      const blendedLeft =
        slice.extA !== null &&
        slice.edgeA < 10 &&
        !hasStrongWallB &&
        rgbDist(slice.medianColor, prevColor) > 18;
      const blendedRight =
        slice.extB !== null &&
        slice.edgeB < 10 &&
        !hasStrongWallA &&
        rgbDist(slice.medianColor, prevColor) > 18;
      if (blendedLeft || blendedRight) {
        break;
      }

      const sameRun = rgbDist(slice.medianColor, prevColor) <= 32 && slice.spread <= 30;
      const bimodalSplit =
        slice.saturation <= 48 &&
        slice.spread <= 30 &&
        ((hasStrongWallA && hasMildWallB) || (hasStrongWallB && hasMildWallA));

      if (sameRun || bimodalSplit) {
        lastValid = y;
        prevColor = slice.medianColor;
        textBridgeCount = 0;
        continue;
      }

      // Tolerate compact score text inside the bar (e.g. "+1.5" or "M3") when walls persist.
      if ((hasStrongWallA || hasStrongWallB) && textBridgeCount < maxTextBridge) {
        textBridgeCount += 1;
        if (hasMildWallA && hasMildWallB) {
          lastValid = y;
        }
        continue;
      }

      break;
    }

    return lastValid;
  };

  const top = expandDir(-1);
  const bottom = expandDir(1);

  const bh = bottom - top + 1;
  const bw = right - left + 1;
  const aspectBonus = bh >= bw * 2.5 ? 0.3 : 0.1;
  const wallScore = clamp((Math.min(seedSlice.edgeA, seedSlice.edgeB) + Math.max(seedSlice.edgeA, seedSlice.edgeB)) / 160, 0, 0.7);

  return {
    top,
    bottom,
    confidence: clamp(aspectBonus + wallScore, 0, 1),
  };
}

/**
 * Symmetric horizontal eval bar expansion across left/right bimodal white/dark splits.
 */
function expandHorizontalBar(
  frame: FrameBuffer,
  sx: number,
  top: number,
  bottom: number,
): { left: number; right: number; confidence: number } {
  const seedSlice = measureColSlice(frame, sx, top, bottom);
  const maxTextBridge = Math.max(10, Math.round(frame.width * 0.045));

  const expandDir = (step: -1 | 1): number => {
    let lastValid = sx;
    let prevColor = seedSlice.medianColor;
    let textBridgeCount = 0;

    for (let x = sx + step; x >= 0 && x < frame.width; x += step) {
      const slice = measureColSlice(frame, x, top, bottom);
      const hasStrongWallA = slice.edgeA >= 20;
      const hasStrongWallB = slice.edgeB >= 20;
      const hasMildWallA = slice.edgeA >= 10;
      const hasMildWallB = slice.edgeB >= 10;

      if (!hasStrongWallA && !hasStrongWallB) {
        break;
      }

      const blendedTop =
        slice.extA !== null &&
        slice.edgeA < 10 &&
        !hasStrongWallB &&
        rgbDist(slice.medianColor, prevColor) > 18;
      const blendedBottom =
        slice.extB !== null &&
        slice.edgeB < 10 &&
        !hasStrongWallA &&
        rgbDist(slice.medianColor, prevColor) > 18;
      if (blendedTop || blendedBottom) {
        break;
      }

      const sameRun = rgbDist(slice.medianColor, prevColor) <= 32 && slice.spread <= 30;
      const bimodalSplit =
        slice.saturation <= 48 &&
        slice.spread <= 30 &&
        ((hasStrongWallA && hasMildWallB) || (hasStrongWallB && hasMildWallA));

      if (sameRun || bimodalSplit) {
        lastValid = x;
        prevColor = slice.medianColor;
        textBridgeCount = 0;
        continue;
      }

      if ((hasStrongWallA || hasStrongWallB) && textBridgeCount < maxTextBridge) {
        textBridgeCount += 1;
        if (hasMildWallA && hasMildWallB) {
          lastValid = x;
        }
        continue;
      }

      break;
    }

    return lastValid;
  };

  const left = expandDir(-1);
  const right = expandDir(1);

  const bw = right - left + 1;
  const bh = bottom - top + 1;
  const aspectBonus = bw >= bh * 2.5 ? 0.3 : 0.1;
  const wallScore = clamp((Math.min(seedSlice.edgeA, seedSlice.edgeB) + Math.max(seedSlice.edgeA, seedSlice.edgeB)) / 160, 0, 0.7);

  return {
    left,
    right,
    confidence: clamp(aspectBonus + wallScore, 0, 1),
  };
}

/**
 * Compute mean perpendicular gradient along a candidate vertical column x over [y0, y1].
 */
function verticalEdgeStrength(frame: FrameBuffer, x: number, y0: number, y1: number): number {
  if (x <= 0 || x >= frame.width) return 0;
  const startY = clamp(y0, 0, frame.height - 1);
  const endY = clamp(y1, 0, frame.height - 1);
  if (endY < startY) return 0;

  let sum = 0;
  let count = 0;
  for (let y = startY; y <= endY; y++) {
    const leftC = readRgb(frame, x - 1, y);
    const rightC = readRgb(frame, x, y);
    sum += rgbMaxDiff(leftC, rightC);
    count += 1;
  }
  return count > 0 ? sum / count : 0;
}

/**
 * Compute mean perpendicular gradient along a candidate horizontal row y over [x0, x1].
 */
function horizontalEdgeStrength(frame: FrameBuffer, y: number, x0: number, x1: number): number {
  if (y <= 0 || y >= frame.height) return 0;
  const startX = clamp(x0, 0, frame.width - 1);
  const endX = clamp(x1, 0, frame.width - 1);
  if (endX < startX) return 0;

  let sum = 0;
  let count = 0;
  for (let x = startX; x <= endX; x++) {
    const topC = readRgb(frame, x, y - 1);
    const botC = readRgb(frame, x, y);
    sum += rgbMaxDiff(topC, botC);
    count += 1;
  }
  return count > 0 ? sum / count : 0;
}

interface BoardProfileScore {
  score: number;
  alternations: number;
  minMatchGapPx: number | null;
}

interface AdjacentBoardFlags {
  leftIsBoard: boolean;
  rightIsBoard: boolean;
  topIsBoard: boolean;
  bottomIsBoard: boolean;
  leftFlush: boolean;
  rightFlush: boolean;
  topFlush: boolean;
  bottomFlush: boolean;
}

function lumaAt(frame: FrameBuffer, x: number, y: number): number {
  const c = readRgb(frame, x, y);
  return 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
}

function floor4(value: number): number {
  const floored = Math.floor(value * 10_000 + 1e-9) / 10_000;
  return floored === 0 ? 0 : floored;
}

function ceil4(value: number): number {
  const ceiled = Math.ceil(value * 10_000 - 1e-9) / 10_000;
  return ceiled === 0 ? 0 : ceiled;
}

/**
 * Evaluate a 1D luminance profile along a bar edge for chessboard-like alternating rank/file
 * variance. Smooth studio gradients and single webcam transitions score near 0 alternations,
 * while an 8-square chessboard edge yields periodic high-contrast sign-flipping transitions.
 */
function scoreBoardLuminanceProfile(profile: number[]): { score: number; alternations: number } {
  const n = profile.length;
  if (n < 16) {
    return { score: 0, alternations: 0 };
  }

  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += profile[i] ?? 0;
  }
  const mean = sum / n;

  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const d = (profile[i] ?? 0) - mean;
    sumSq += d * d;
  }
  const stdL = Math.sqrt(sumSq / n);

  const minStepGap = Math.max(4, Math.floor(n / 16));
  const deltaStep = Math.max(1, Math.min(2, Math.floor(n / 60)));
  let transitions = 0;
  let alternations = 0;
  let lastTransitionIdx = -minStepGap;
  let lastSign = 0;

  for (let i = deltaStep; i < n - deltaStep; i++) {
    if (i - lastTransitionIdx < minStepGap) continue;
    const diff = (profile[i + deltaStep] ?? 0) - (profile[i - deltaStep] ?? 0);
    if (Math.abs(diff) >= 22) {
      const sign = diff > 0 ? 1 : -1;
      transitions += 1;
      if (lastSign !== 0 && sign !== lastSign) {
        alternations += 1;
      }
      lastSign = sign;
      lastTransitionIdx = i;
    }
  }

  return {
    score: stdL + transitions * 14 + alternations * 24,
    alternations,
  };
}

function bestVerticalSideBoardScore(
  frame: FrameBuffer,
  side: "left" | "right",
  left: number,
  right: number,
  top: number,
  bottom: number,
): BoardProfileScore {
  const height = bottom - top + 1;
  if (height < 16) return { score: 0, alternations: 0, minMatchGapPx: null };

  let best: BoardProfileScore = { score: 0, alternations: 0, minMatchGapPx: null };
  const profile: number[] = new Array(height);

  for (let offset = 1; offset <= 4; offset++) {
    const x = side === "left" ? left - offset : right + offset;
    if (x < 0 || x >= frame.width) continue;

    for (let i = 0; i < height; i++) {
      profile[i] = lumaAt(frame, x, top + i);
    }

    const res = scoreBoardLuminanceProfile(profile);
    if (res.score > best.score) {
      best.score = res.score;
      best.alternations = res.alternations;
    }
    if (
      best.minMatchGapPx === null &&
      res.alternations >= BOARD_MIN_ALTERNATIONS &&
      res.score >= BOARD_MIN_SCORE
    ) {
      best.minMatchGapPx = offset - 1;
    }
  }

  return best;
}

function bestHorizontalSideBoardScore(
  frame: FrameBuffer,
  side: "top" | "bottom",
  left: number,
  right: number,
  top: number,
  bottom: number,
): BoardProfileScore {
  const width = right - left + 1;
  if (width < 16) return { score: 0, alternations: 0, minMatchGapPx: null };

  let best: BoardProfileScore = { score: 0, alternations: 0, minMatchGapPx: null };
  const profile: number[] = new Array(width);

  for (let offset = 1; offset <= 4; offset++) {
    const y = side === "top" ? top - offset : bottom + offset;
    if (y < 0 || y >= frame.height) continue;

    for (let i = 0; i < width; i++) {
      profile[i] = lumaAt(frame, left + i, y);
    }

    const res = scoreBoardLuminanceProfile(profile);
    if (res.score > best.score) {
      best.score = res.score;
      best.alternations = res.alternations;
    }
    if (
      best.minMatchGapPx === null &&
      res.alternations >= BOARD_MIN_ALTERNATIONS &&
      res.score >= BOARD_MIN_SCORE
    ) {
      best.minMatchGapPx = offset - 1;
    }
  }

  return best;
}

/**
 * Detect which side(s) of a snapped region border a chessboard along the major axis,
 * and whether each board-facing boundary is flush / near-flush (`gapNorm <= 0.0025`).
 */
function detectAdjacentBoardSides(
  frame: FrameBuffer,
  left: number,
  top: number,
  right: number,
  bottom: number,
  kind: SnapResult["kind"],
): AdjacentBoardFlags {
  const bw = right - left + 1;
  const bh = bottom - top + 1;
  const isVerticalAxis = kind === "vertical-bar" || (kind === "box" && bh >= bw);

  const isFlushGap = (gapPx: number | null, frameDim: number): boolean =>
    gapPx !== null && gapPx / Math.max(1, frameDim) <= FLUSH_SEAM_MAX_GAP_NORM;

  if (isVerticalAxis) {
    const leftStats = bestVerticalSideBoardScore(frame, "left", left, right, top, bottom);
    const rightStats = bestVerticalSideBoardScore(frame, "right", left, right, top, bottom);

    let leftIsBoard =
      leftStats.alternations >= BOARD_MIN_ALTERNATIONS && leftStats.score >= BOARD_MIN_SCORE;
    let rightIsBoard =
      rightStats.alternations >= BOARD_MIN_ALTERNATIONS && rightStats.score >= BOARD_MIN_SCORE;

    if (leftIsBoard && rightIsBoard) {
      if (rightStats.score > leftStats.score * 1.4 + 15) {
        leftIsBoard = false;
      } else if (leftStats.score > rightStats.score * 1.4 + 15) {
        rightIsBoard = false;
      }
    }

    return {
      leftIsBoard,
      rightIsBoard,
      topIsBoard: false,
      bottomIsBoard: false,
      leftFlush: leftIsBoard && isFlushGap(leftStats.minMatchGapPx, frame.width),
      rightFlush: rightIsBoard && isFlushGap(rightStats.minMatchGapPx, frame.width),
      topFlush: false,
      bottomFlush: false,
    };
  }

  const topStats = bestHorizontalSideBoardScore(frame, "top", left, right, top, bottom);
  const bottomStats = bestHorizontalSideBoardScore(frame, "bottom", left, right, top, bottom);

  let topIsBoard =
    topStats.alternations >= BOARD_MIN_ALTERNATIONS && topStats.score >= BOARD_MIN_SCORE;
  let bottomIsBoard =
    bottomStats.alternations >= BOARD_MIN_ALTERNATIONS && bottomStats.score >= BOARD_MIN_SCORE;

  if (topIsBoard && bottomIsBoard) {
    if (bottomStats.score > topStats.score * 1.4 + 15) {
      topIsBoard = false;
    } else if (topStats.score > bottomStats.score * 1.4 + 15) {
      bottomIsBoard = false;
    }
  }

  return {
    leftIsBoard: false,
    rightIsBoard: false,
    topIsBoard,
    bottomIsBoard,
    leftFlush: false,
    rightFlush: false,
    topFlush: topIsBoard && isFlushGap(topStats.minMatchGapPx, frame.height),
    bottomFlush: bottomIsBoard && isFlushGap(bottomStats.minMatchGapPx, frame.height),
  };
}

/**
 * Apply asymmetric, board-aware, resolution-normalized outward bleed to inclusive pixel bounds
 * [left, top, right, bottom]:
 * - Flush board-facing edge: bounded `0.0009` seam overlap matching auto-detection to hide YUV chroma bleed without touching rank digits.
 * - Gapped board-facing edge: strictly 0 bleed (rounded inward if needed so it NEVER crosses into the board).
 * - Outer backdrop edge: tiny normalized bleed (default 0.0007, ~1.3 px at 1080p).
 * - Non-major / end edges: minimal normalized bleed (default 0.0004, ~0.4 px at 1080p).
 */
function applyAsymmetricNormalizedBleed(
  frame: FrameBuffer,
  left: number,
  top: number,
  right: number,
  bottom: number,
  kind: SnapResult["kind"],
  outerBleedNorm: number,
  minorBleedNorm: number,
  flushSeamOverlapNorm: number,
): NormalizedRect | null {
  const bw = right - left + 1;
  const bh = bottom - top + 1;
  const isVerticalAxis = kind === "vertical-bar" || (kind === "box" && bh >= bw);

  const board = detectAdjacentBoardSides(frame, left, top, right, bottom, kind);

  const leftBleed = isVerticalAxis
    ? board.leftIsBoard
      ? board.leftFlush
        ? flushSeamOverlapNorm
        : 0
      : outerBleedNorm
    : minorBleedNorm;
  const rightBleed = isVerticalAxis
    ? board.rightIsBoard
      ? board.rightFlush
        ? flushSeamOverlapNorm
        : 0
      : outerBleedNorm
    : minorBleedNorm;
  const topBleed = isVerticalAxis
    ? minorBleedNorm
    : board.topIsBoard
      ? board.topFlush
        ? flushSeamOverlapNorm
        : 0
      : outerBleedNorm;
  const bottomBleed = isVerticalAxis
    ? minorBleedNorm
    : board.bottomIsBoard
      ? board.bottomFlush
        ? flushSeamOverlapNorm
        : 0
      : outerBleedNorm;

  const rawX1 = clamp(left / frame.width - leftBleed, 0, 1);
  const rawX2 = clamp((right + 1) / frame.width + rightBleed, 0, 1);
  const rawY1 = clamp(top / frame.height - topBleed, 0, 1);
  const rawY2 = clamp((bottom + 1) / frame.height + bottomBleed, 0, 1);

  // Round gapped board-facing edges strictly non-encroaching; round flush seam overlaps cleanly to 4 decimals.
  const x1 = board.leftIsBoard && !board.leftFlush ? ceil4(rawX1) : round4(rawX1);
  const x2 = board.rightIsBoard && !board.rightFlush ? floor4(rawX2) : round4(rawX2);
  const y1 = board.topIsBoard && !board.topFlush ? ceil4(rawY1) : round4(rawY1);
  const y2 = board.bottomIsBoard && !board.bottomFlush ? floor4(rawY2) : round4(rawY2);

  return normalizeRect({
    x: x1,
    y: y1,
    w: round4(x2 - x1),
    h: round4(y2 - y1),
  });
}

function finalizeSnap(
  frame: FrameBuffer,
  left: number,
  top: number,
  right: number,
  bottom: number,
  outerBleedNorm: number,
  minorBleedNorm: number,
  flushSeamOverlapNorm: number,
  confidence: number,
  kind: SnapResult["kind"],
): SnapResult {
  const rect = applyAsymmetricNormalizedBleed(
    frame,
    left,
    top,
    right,
    bottom,
    kind,
    outerBleedNorm,
    minorBleedNorm,
    flushSeamOverlapNorm,
  );

  if (!rect) {
    return { snapped: false, rect: null, pixelRect: null, confidence: 0, kind: "none" };
  }

  const pixelRect: PixelRect = {
    x: rect.x * frame.width,
    y: rect.y * frame.height,
    width: rect.w * frame.width,
    height: rect.h * frame.height,
  };

  return {
    snapped: true,
    rect,
    pixelRect,
    confidence,
    kind,
  };
}

/**
 * Click-to-Snap 4-way edge expansion from a normalized seed point (normX, normY) in [0, 1]^2.
 */
export function snapExpandFromPoint(
  frame: FrameBuffer,
  normX: number,
  normY: number,
  options?: SnapExpandOptions,
): SnapResult {
  const none: SnapResult = {
    snapped: false,
    rect: null,
    pixelRect: null,
    confidence: 0,
    kind: "none",
  };

  if (
    frame.width < 8 ||
    frame.height < 8 ||
    frame.data.length < frame.width * frame.height * 4 ||
    !Number.isFinite(normX) ||
    !Number.isFinite(normY) ||
    normX < 0 ||
    normX > 1 ||
    normY < 0 ||
    normY > 1
  ) {
    return none;
  }

  const outerBleedNorm = clamp(options?.outerBleedNorm ?? DEFAULT_OUTER_BLEED_NORM, 0, 0.004);
  const minorBleedNorm = clamp(options?.minorBleedNorm ?? DEFAULT_MINOR_BLEED_NORM, 0, 0.002);
  const flushSeamOverlapNorm = clamp(
    options?.flushSeamOverlapNorm ?? DEFAULT_FLUSH_SEAM_OVERLAP_NORM,
    0,
    0.002,
  );
  const maxBarWidthFrac = options?.maxBarWidthFrac ?? 0.1;
  const maxBoxWidthFrac = options?.maxBoxWidthFrac ?? 0.55;
  const maxBoxHeightFrac = options?.maxBoxHeightFrac ?? 0.98;
  const minBoxSizePx = Math.max(3, Math.round(options?.minBoxSizePx ?? 4));

  const sx = clamp(Math.floor(normX * frame.width), 0, frame.width - 1);
  const sy = clamp(Math.floor(normY * frame.height), 0, frame.height - 1);
  const seed = sampleSeedColor(frame, sx, sy);

  const maxHorizRadius = Math.max(8, Math.floor(frame.width * maxBoxWidthFrac));
  const maxVertRadius = Math.max(8, Math.floor(frame.height * maxBoxHeightFrac));

  // Sample horizontal walls over a small vertical band around sy to resist isolated text strokes.
  const leftSamples: number[] = [];
  const rightSamples: number[] = [];
  let maxLeftEdge = 0;
  let maxRightEdge = 0;
  for (let dy = -2; dy <= 2; dy++) {
    const y = clamp(sy + dy, 0, frame.height - 1);
    const res = findHorizontalWallsAtRow(frame, sx, y, seed, maxHorizRadius);
    leftSamples.push(res.left);
    rightSamples.push(res.right);
    maxLeftEdge = Math.max(maxLeftEdge, res.leftEdge);
    maxRightEdge = Math.max(maxRightEdge, res.rightEdge);
  }
  const hLeft = median(leftSamples);
  const hRight = median(rightSamples);
  const hWidth = hRight - hLeft + 1;

  // Sample vertical walls over a small horizontal band around sx.
  const topSamples: number[] = [];
  const botSamples: number[] = [];
  let maxTopEdge = 0;
  let maxBotEdge = 0;
  for (let dx = -2; dx <= 2; dx++) {
    const x = clamp(sx + dx, 0, frame.width - 1);
    const res = findVerticalWallsAtCol(frame, x, sy, seed, maxVertRadius);
    topSamples.push(res.top);
    botSamples.push(res.bottom);
    maxTopEdge = Math.max(maxTopEdge, res.topEdge);
    maxBotEdge = Math.max(maxBotEdge, res.bottomEdge);
  }
  const vTop = median(topSamples);
  const vBottom = median(botSamples);
  const vHeight = vBottom - vTop + 1;

  const hasLeftBound = hLeft === 0 || maxLeftEdge >= 22;
  const hasRightBound = hRight === frame.width - 1 || maxRightEdge >= 22;
  const hasTopBound = vTop === 0 || maxTopEdge >= 22;
  const hasBotBound = vBottom === frame.height - 1 || maxBotEdge >= 22;

  // Path 1: Vertical eval bar (narrow horizontal width with strong left & right walls).
  const maxVertBarWidthPx = Math.max(12, Math.floor(frame.width * maxBarWidthFrac));
  if (hWidth >= minBoxSizePx && hWidth <= maxVertBarWidthPx && hasLeftBound && hasRightBound) {
    const expanded = expandVerticalBar(frame, sy, hLeft, hRight);
    const totalH = expanded.bottom - expanded.top + 1;
    if (totalH >= Math.max(minBoxSizePx * 2, hWidth * 1.5)) {
      return finalizeSnap(
        frame,
        hLeft,
        expanded.top,
        hRight,
        expanded.bottom,
        outerBleedNorm,
        minorBleedNorm,
        flushSeamOverlapNorm,
        expanded.confidence,
        "vertical-bar",
      );
    }
  }

  // Path 2: Horizontal eval bar (narrow vertical height with strong top & bottom walls).
  const maxHorizBarHeightPx = Math.max(12, Math.floor(frame.height * maxBarWidthFrac));
  if (vHeight >= minBoxSizePx && vHeight <= maxHorizBarHeightPx && hasTopBound && hasBotBound) {
    const expanded = expandHorizontalBar(frame, sx, vTop, vBottom);
    const totalW = expanded.right - expanded.left + 1;
    if (totalW >= Math.max(minBoxSizePx * 2, vHeight * 1.5)) {
      return finalizeSnap(
        frame,
        expanded.left,
        vTop,
        expanded.right,
        vBottom,
        outerBleedNorm,
        minorBleedNorm,
        flushSeamOverlapNorm,
        expanded.confidence,
        "horizontal-bar",
      );
    }
  }

  // Path 3: General bounded rectangular spoiler box (e.g. engine lines panel).
  const boundedSides =
    (hasLeftBound && maxLeftEdge >= 22 ? 1 : 0) +
    (hasRightBound && maxRightEdge >= 22 ? 1 : 0) +
    (hasTopBound && maxTopEdge >= 22 ? 1 : 0) +
    (hasBotBound && maxBotEdge >= 22 ? 1 : 0);

  const areaFrac = (hWidth * vHeight) / (frame.width * frame.height);
  if (
    boundedSides >= 3 &&
    hWidth >= minBoxSizePx &&
    vHeight >= minBoxSizePx &&
    hWidth <= frame.width * maxBoxWidthFrac &&
    vHeight <= frame.height * maxBoxHeightFrac &&
    areaFrac <= 0.5
  ) {
    const edgeL = hLeft === 0 ? 30 : verticalEdgeStrength(frame, hLeft, vTop, vBottom);
    const edgeR = hRight === frame.width - 1 ? 30 : verticalEdgeStrength(frame, hRight + 1, vTop, vBottom);
    const edgeT = vTop === 0 ? 30 : horizontalEdgeStrength(frame, vTop, hLeft, hRight);
    const edgeB = vBottom === frame.height - 1 ? 30 : horizontalEdgeStrength(frame, vBottom + 1, hLeft, hRight);
    const meanEdge = (edgeL + edgeR + edgeT + edgeB) / 4;

    if (meanEdge >= 18) {
      const confidence = clamp(meanEdge / 80, 0.25, 1);
      return finalizeSnap(
        frame,
        hLeft,
        vTop,
        hRight,
        vBottom,
        outerBleedNorm,
        minorBleedNorm,
        flushSeamOverlapNorm,
        confidence,
        "box",
      );
    }
  }

  return none;
}

/**
 * Magnetic edge-snap helper for click-and-drag fallback selection.
 * Pulls each dragged edge toward the strongest nearby parallel high-contrast boundary
 * within searchRadiusPx, applying asymmetric board-aware normalized bleed.
 */
export function snapDragRectToEdges(
  frame: FrameBuffer,
  rawRect: NormalizedRect,
  options?: MagneticDragOptions,
): NormalizedRect {
  const normalized = normalizeRect(rawRect);
  if (!normalized || frame.width < 8 || frame.height < 8) {
    return rawRect;
  }

  const box = projectNormalizedRectToFrameRect(normalized, frame.width, frame.height);
  if (!box) {
    return normalized;
  }

  const radius = Math.max(1, Math.round(options?.searchRadiusPx ?? 6));
  const threshold = options?.edgeThreshold ?? 22;
  const outerBleedNorm = clamp(options?.outerBleedNorm ?? DEFAULT_OUTER_BLEED_NORM, 0, 0.004);
  const minorBleedNorm = clamp(options?.minorBleedNorm ?? DEFAULT_MINOR_BLEED_NORM, 0, 0.002);
  const flushSeamOverlapNorm = clamp(
    options?.flushSeamOverlapNorm ?? DEFAULT_FLUSH_SEAM_OVERLAP_NORM,
    0,
    0.002,
  );

  let x0 = box.x;
  let y0 = box.y;
  let x1 = box.x + box.width; // exclusive
  let y1 = box.y + box.height; // exclusive

  // Snap left edge
  let bestLeft = x0;
  let bestLeftScore = 0;
  for (let cand = Math.max(1, x0 - radius); cand <= Math.min(x1 - 2, x0 + radius); cand++) {
    const score = verticalEdgeStrength(frame, cand, y0, y1 - 1);
    if (score > bestLeftScore) {
      bestLeftScore = score;
      bestLeft = cand;
    }
  }
  if (bestLeftScore >= threshold) {
    x0 = bestLeft;
  }

  // Snap right edge (column boundary at x1)
  let bestRight = x1;
  let bestRightScore = 0;
  for (let cand = Math.max(x0 + 2, x1 - radius); cand <= Math.min(frame.width - 1, x1 + radius); cand++) {
    const score = verticalEdgeStrength(frame, cand, y0, y1 - 1);
    if (score > bestRightScore) {
      bestRightScore = score;
      bestRight = cand;
    }
  }
  if (bestRightScore >= threshold) {
    x1 = bestRight;
  }

  // Snap top edge
  let bestTop = y0;
  let bestTopScore = 0;
  for (let cand = Math.max(1, y0 - radius); cand <= Math.min(y1 - 2, y0 + radius); cand++) {
    const score = horizontalEdgeStrength(frame, cand, x0, x1 - 1);
    if (score > bestTopScore) {
      bestTopScore = score;
      bestTop = cand;
    }
  }
  if (bestTopScore >= threshold) {
    y0 = bestTop;
  }

  // Snap bottom edge
  let bestBottom = y1;
  let bestBottomScore = 0;
  for (let cand = Math.max(y0 + 2, y1 - radius); cand <= Math.min(frame.height - 1, y1 + radius); cand++) {
    const score = horizontalEdgeStrength(frame, cand, x0, x1 - 1);
    if (score > bestBottomScore) {
      bestBottomScore = score;
      bestBottom = cand;
    }
  }
  if (bestBottomScore >= threshold) {
    y1 = bestBottom;
  }

  const kind: SnapResult["kind"] = y1 - y0 >= x1 - x0 ? "vertical-bar" : "horizontal-bar";
  const snapped = applyAsymmetricNormalizedBleed(
    frame,
    x0,
    y0,
    Math.max(x0, x1 - 1),
    Math.max(y0, y1 - 1),
    kind,
    outerBleedNorm,
    minorBleedNorm,
    flushSeamOverlapNorm,
  );

  return snapped ?? normalized;
}
