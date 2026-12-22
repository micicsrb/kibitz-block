/**
 * Pure hybrid vertical chess evaluation bar detector and targeted ROI verifier.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * ZERO browser, WebExtension, DOM, or Node imports permitted in src/core/.
 */

import {
  clamp,
  normalizeRect,
  projectNormalizedRectToFrameRect,
  round4,
} from "../geometry/content-rect.js";
import { DEFAULT_MINOR_BLEED_NORM } from "../sampling/snap-expand.js";
import type { FrameBuffer, NormalizedRect } from "../types.js";

/** Default outer (non-board) horizontal bleed (~2.1 px at 1080p) covering 480p quantization & halos. */
const DEFAULT_CV_OUTER_BLEED_NORM = 0.0011;
/** Max board-facing gap pad (~1.7 px at 1080p), stopping strictly at boardEdgeExact on gapped layouts. */
const DEFAULT_CV_BOARD_GAP_BLEED_NORM = 0.0009;
/** Flush / near-flush seam overlap (~1.7 px at 1080p) eliminating YUV 4:2:0 chroma bleed without touching rank digits. */
const DEFAULT_CV_FLUSH_SEAM_OVERLAP_NORM = 0.0009;
/** Max normalized gap between bar edge and boardEdgeExact treated as flush / near-flush. */
const FLUSH_SEAM_MAX_GAP_NORM = 0.0025;
/** Minimal bounded vertical cap bleed (~1.3 px at 1080p) when bar walls continue cleanly at the cap. */
const DEFAULT_CV_CAP_BLEED_NORM = 0.0012;
import {
  type AdjacentBoardMatch,
  type BarPixelSpan,
  type BoardSide,
  verifyAdjacentChessboard,
} from "./chessboard.js";
import {
  classifyVerticalBarProfile,
  computeHorizontalFlatRunWidths,
  computeHorizontalWallContrast,
  computeSharpVerticalStep,
  computeVerticalWallContrast,
  extractGrayFrame,
  type GrayFrame,
  medianFilter1D5,
  rgbMaxDiffAt,
  rgbMaxDiffByIndex,
  type VerticalBarPhotometry,
} from "./features.js";

/** Photometric class of a detected evaluation bar. */
export type EvalBarKind = "bimodal" | "uniform";

/** Single detected vertical evaluation bar. */
export interface EvalBarDetection {
  readonly rect: NormalizedRect;
  readonly confidence: number;
  readonly boardSide: BoardSide;
  readonly kind: EvalBarKind;
  readonly boardRect?: NormalizedRect;
}

/** Tuning options for full-frame `detectEvalBars`. */
export interface DetectEvalBarsOptions {
  /** Minimum normalized bar height (default 0.20 to catch secondary/mini boards). */
  minHeightFrac?: number;
  /** Maximum normalized bar width (default 0.05). */
  maxWidthFrac?: number;
  /** Minimum combined detection confidence threshold (default 0.58). */
  minConfidence?: number;
  /** Maximum non-overlapping eval bars returned (default 6, supports quad/multi-board). */
  maxDetections?: number;
  /** Resolution-normalized outward bleed on the outer non-board side (default 0.0007). */
  outerBleedNorm?: number;
  /** Resolution-normalized outward bleed on top/bottom ends (default 0.0004). */
  minorBleedNorm?: number;
}

/** Tuning options for targeted `verifyEvalRoi`. */
export interface VerifyEvalRoiOptions {
  /** Minimum combined confidence to consider the ROI present (default 0.55). */
  minConfidence?: number;
  /** Resolution-normalized outward bleed on outer non-board side (default 0.0007). */
  outerBleedNorm?: number;
  /** Resolution-normalized outward bleed on top/bottom ends (default 0.0004). */
  minorBleedNorm?: number;
}

/** Result of targeted ROI verification (used for Stage 4 presets and camera-cut suppression). */
export interface VerifyEvalRoiResult {
  readonly present: boolean;
  readonly confidence: number;
  readonly refinedRect?: NormalizedRect;
  readonly boardSide?: BoardSide;
  readonly kind?: EvalBarKind;
  readonly boardRect?: NormalizedRect;
}

interface ColumnRun {
  x: number;
  y0: number;
  y1: number;
  kind: EvalBarKind;
  splitY: number;
  topLuma: number;
  botLuma: number;
}

interface StripProposal {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  kind: EvalBarKind;
}

interface RawCandidate {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  leftExact: number;
  rightExact: number;
  topExact: number;
  bottomExact: number;
  topCapClean: boolean;
  bottomCapClean: boolean;
  photo: VerticalBarPhotometry;
  board: AdjacentBoardMatch;
  confidence: number;
  rankScore: number;
}

/** Minimum normalized vertical overlap ratio (`yOverlap / min(hA, hB)`) for horizontal proximity conflict. */
export const EVAL_BAR_PROXIMITY_MIN_VOVERLAP = 0.45;
/** Minimum normalized horizontal edge-to-edge gap within which vertically aligned bars conflict. */
export const EVAL_BAR_PROXIMITY_MIN_GAP_X = 0.04;
/** Width multiplier defining the horizontal conflict gap (`max(0.04, max(wA, wB) * 3)`). */
export const EVAL_BAR_PROXIMITY_WIDTH_MULT = 3;
/** Minimum chessboard-box IoU treating two bar candidates as anchored to the same board. */
const SAME_BOARD_IOU_THRESHOLD = 0.30;
/** Minimum chessboard-box overlap over the smaller board area (`inter / min(areaA, areaB)`). */
const SAME_BOARD_CONTAINMENT_THRESHOLD = 0.50;

/**
 * Compute Intersection over Union (IoU) between two normalized rectangles.
 */
export function computeRectIou(a: NormalizedRect, b: NormalizedRect): number {
  const ax2 = a.x + a.w;
  const ay2 = a.y + a.h;
  const bx2 = b.x + b.w;
  const by2 = b.y + b.h;

  const ix1 = Math.max(a.x, b.x);
  const iy1 = Math.max(a.y, b.y);
  const ix2 = Math.min(ax2, bx2);
  const iy2 = Math.min(ay2, by2);

  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) return 0;

  const areaA = a.w * a.h;
  const areaB = b.w * b.h;
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Check whether two vertical eval-bar rectangles sit inside each other's horizontal proximity
 * conflict zone (strong vertical overlap AND a small edge-to-edge horizontal gap).
 * Suppresses thin adjacent border/margin slits (IoU = 0) next to a real eval bar while safely
 * preserving legitimate multi-board eval bars separated by a real chessboard width.
 */
export function areEvalBarsHorizontallyProximate(
  a: NormalizedRect,
  b: NormalizedRect,
): boolean {
  const minH = Math.min(a.h, b.h);
  if (minH <= 0) return false;

  const yOverlap = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  if (yOverlap / minH < EVAL_BAR_PROXIMITY_MIN_VOVERLAP) {
    return false;
  }

  const gapX = Math.max(0, Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w)));
  const maxGapX = Math.max(
    EVAL_BAR_PROXIMITY_MIN_GAP_X,
    Math.max(a.w, b.w) * EVAL_BAR_PROXIMITY_WIDTH_MULT,
  );
  return gapX <= maxGapX;
}

/**
 * Check whether two normalized chessboard rectangles refer to the same detected board
 * (IoU >= 0.30 or containment >= 0.50).
 */
export function areSameBoardRects(a: NormalizedRect, b: NormalizedRect): boolean {
  const ix1 = Math.max(a.x, b.x);
  const iy1 = Math.max(a.y, b.y);
  const ix2 = Math.min(a.x + a.w, b.x + b.w);
  const iy2 = Math.min(a.y + a.h, b.y + b.h);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) return false;

  const areaA = Math.max(1e-9, a.w * a.h);
  const areaB = Math.max(1e-9, b.w * b.h);
  const iou = inter / (areaA + areaB - inter);
  const containment = inter / Math.min(areaA, areaB);
  return iou >= SAME_BOARD_IOU_THRESHOLD || containment >= SAME_BOARD_CONTAINMENT_THRESHOLD;
}

function isSameDetectedBoard(a: AdjacentBoardMatch, b: AdjacentBoardMatch): boolean {
  if (a.boardRect && b.boardRect && areSameBoardRects(a.boardRect, b.boardRect)) {
    return true;
  }
  const ix0 = Math.max(a.boardX0, b.boardX0);
  const iy0 = Math.max(a.boardY0, b.boardY0);
  const ix1 = Math.min(a.boardX1, b.boardX1);
  const iy1 = Math.min(a.boardY1, b.boardY1);
  const iw = Math.max(0, ix1 - ix0 + 1);
  const ih = Math.max(0, iy1 - iy0 + 1);
  const inter = iw * ih;
  if (inter <= 0) return false;

  const areaA = Math.max(1, (a.boardX1 - a.boardX0 + 1) * (a.boardY1 - a.boardY0 + 1));
  const areaB = Math.max(1, (b.boardX1 - b.boardX0 + 1) * (b.boardY1 - b.boardY0 + 1));
  const iou = inter / (areaA + areaB - inter);
  const containment = inter / Math.min(areaA, areaB);

  return iou >= SAME_BOARD_IOU_THRESHOLD || containment >= SAME_BOARD_CONTAINMENT_THRESHOLD;
}

/**
 * Convert half-open sub-pixel bar bounds `[leftExact, rightExact) x [topExact, bottomExact)`
 * to a 4-decimal NormalizedRect using asymmetric, board-aware, zero-board-encroachment padding:
 * - Outer horizontal edge receives `outerBleedNorm` (~0.0015) to cover 480p quantization & halos.
 * - Board-facing horizontal edge pads across any positive gap up to `min(gap, boardGapBleedNorm)`,
 *   stopping strictly at `boardEdgeExact` so board squares are never touched.
 * - Top/bottom caps receive `capBleedNorm` (~0.0012) when cap walls continue cleanly, else `minorBleedNorm`.
 */
function finalizeBarRect(
  frameWidth: number,
  frameHeight: number,
  leftExact: number,
  topExact: number,
  rightExact: number,
  bottomExact: number,
  boardSide: BoardSide,
  boardEdgeExact: number,
  outerBleedNorm: number,
  minorBleedNorm: number,
  topCapClean: boolean,
  bottomCapClean: boolean,
): NormalizedRect | null {
  const boardEdgeNorm = clamp(boardEdgeExact / frameWidth, 0, 1);
  const rawBarW = Math.max(0.002, (rightExact - leftExact) / frameWidth);
  // Keep bleed proportional on ultra-thin mini bars while delivering ~2 px coverage on main bars.
  const effectiveOuterBleed =
    outerBleedNorm > 0
      ? Math.min(outerBleedNorm, Math.max(0.0006, rawBarW * 0.055))
      : 0;
  const boardGapBleedNorm =
    outerBleedNorm > 0
      ? Math.min(DEFAULT_CV_BOARD_GAP_BLEED_NORM, effectiveOuterBleed)
      : 0;
  const flushSeamOverlapNorm =
    outerBleedNorm > 0 ? Math.min(DEFAULT_CV_FLUSH_SEAM_OVERLAP_NORM, outerBleedNorm) : 0;

  let rawX1: number;
  let rawX2: number;

  if (boardSide === "right") {
    rawX1 = clamp(leftExact / frameWidth - effectiveOuterBleed, 0, 1);
    const barRightNorm = clamp(rightExact / frameWidth, 0, boardEdgeNorm);
    const gapNorm = Math.max(0, boardEdgeNorm - barRightNorm);
    if (gapNorm <= FLUSH_SEAM_MAX_GAP_NORM) {
      rawX2 = clamp(
        barRightNorm + flushSeamOverlapNorm,
        0,
        Math.min(1, boardEdgeNorm + flushSeamOverlapNorm),
      );
    } else {
      rawX2 = clamp(barRightNorm + Math.min(gapNorm, boardGapBleedNorm), 0, boardEdgeNorm);
    }
  } else {
    const barLeftNorm = clamp(leftExact / frameWidth, boardEdgeNorm, 1);
    const gapNorm = Math.max(0, barLeftNorm - boardEdgeNorm);
    if (gapNorm <= FLUSH_SEAM_MAX_GAP_NORM) {
      rawX1 = clamp(
        barLeftNorm - flushSeamOverlapNorm,
        Math.max(0, boardEdgeNorm - flushSeamOverlapNorm),
        1,
      );
    } else {
      rawX1 = clamp(barLeftNorm - Math.min(gapNorm, boardGapBleedNorm), boardEdgeNorm, 1);
    }
    rawX2 = clamp(rightExact / frameWidth + effectiveOuterBleed, 0, 1);
  }

  const topBleed = topCapClean ? Math.max(minorBleedNorm, DEFAULT_CV_CAP_BLEED_NORM) : minorBleedNorm;
  const bottomBleed = bottomCapClean
    ? Math.max(minorBleedNorm, DEFAULT_CV_CAP_BLEED_NORM)
    : minorBleedNorm;

  const rawY1 = clamp(topExact / frameHeight - topBleed, 0, 1);
  const rawY2 = clamp(bottomExact / frameHeight + bottomBleed, 0, 1);

  // Exact seam alignment at boardEdgeExact via round4 (covers bar edge pixel cleanly without encroaching).
  const nx1 = round4(rawX1);
  const nx2 = round4(rawX2);
  const ny1 = round4(rawY1);
  const ny2 = round4(rawY2);

  return normalizeRect({
    x: nx1,
    y: ny1,
    w: round4(nx2 - nx1),
    h: round4(ny2 - ny1),
  });
}

/**
 * Check whether column `x` on row `y` is bounded on at least one horizontal side (left or right)
 * within `maxDist` pixels. Allows dark eval-bar halves blending into pure-black studio backdrops
 * to keep expanding cleanly along the adjacent chessboard edge while stopping above/below the board.
 */
function isOneSideBoundedAtRow(
  gray: GrayFrame,
  x: number,
  y: number,
  maxDist: number,
  refLuma: number,
): boolean {
  const { width, luma, sat } = gray;
  const rowOff = y * width;

  const leftEnd = Math.max(0, x - maxDist);
  for (let lx = x - 1; lx >= leftEnd; lx--) {
    const idx = rowOff + lx;
    if (Math.abs((luma[idx] ?? 0) - refLuma) >= 18 || (sat[idx] ?? 0) >= 42) {
      return true;
    }
  }

  const rightEnd = Math.min(width - 1, x + maxDist);
  for (let rx = x + 1; rx <= rightEnd; rx++) {
    const idx = rowOff + rx;
    if (Math.abs((luma[idx] ?? 0) - refLuma) >= 18 || (sat[idx] ?? 0) >= 42) {
      return true;
    }
  }

  return false;
}

/**
 * Fast single-pass column-run proposal generator (~1-2 ms at 480x270).
 *
 * Precomputes O(1) horizontal flat-run widths per pixel, then scans every column `x` for:
 * 1. Bimodal vertical runs: local-maximum dark<->light transition peaks (sampling plateaus
 *    3 px clear of any anti-aliased transition row) expanding strictly while flat & narrow.
 * 2. Uniform vertical runs: contiguous flat achromatic dark/light segments bounded horizontally
 *    within `maxWidthPx` (catching 100% solid white/dark winning/mate bars).
 *
 * Groups adjacent columns sharing compatible `(y0, y1, kind, splitY)` into crisp vertical
 * strip proposals `[x0, x1] x [y0, y1]`.
 */
function proposeVerticalBarStrips(
  gray: GrayFrame,
  minHeightPx: number,
  maxWidthPx: number,
): StripProposal[] {
  const { width, height, luma, sat } = gray;
  const flatRunW = computeHorizontalFlatRunWidths(gray, 16);
  const rawCol = new Float32Array(height);
  const smoothCol = new Float32Array(height);
  const runsByCol: ColumnRun[][] = new Array(width);

  const wideLimit = maxWidthPx + 3;
  // Allow bridging one full flush light square (~1/8 of a full-height board) when a flush
  // white bar segment merges horizontally with an adjacent pure-white square.
  const maxWideBridge = Math.max(24, Math.ceil(height * 0.145));

  for (let x = 0; x < width; x++) {
    const colRuns: ColumnRun[] = [];
    runsByCol[x] = colRuns;

    // Quick skip: if almost the entire column lies inside wide flat backgrounds, skip column.
    let narrowRows = 0;
    for (let y = 0; y < height; y++) {
      const idx = y * width + x;
      rawCol[y] = luma[idx] ?? 0;
      if ((flatRunW[idx] ?? 0) <= wideLimit) {
        narrowRows += 1;
      }
    }
    if (narrowRows < Math.max(8, Math.floor(minHeightPx * 0.22))) {
      continue;
    }

    medianFilter1D5(rawCol, smoothCol);

    // 1. Bimodal split proposals: find local-maximum dark<->light step transitions.
    let y = 4;
    while (y < height - 5) {
      const stepHere = Math.abs((smoothCol[y + 2] ?? 0) - (smoothCol[y - 2] ?? 0));
      if (stepHere < 36) {
        y += 1;
        continue;
      }

      // Advance to the exact peak step within the local transition neighborhood so we never
      // anchor plateau luminance on a 1 px anti-aliased blended edge row.
      let peakY = y;
      let peakStep = stepHere;
      const scanEnd = Math.min(height - 5, y + 3);
      for (let sy = y + 1; sy <= scanEnd; sy++) {
        const s = Math.abs((smoothCol[sy + 2] ?? 0) - (smoothCol[sy - 2] ?? 0));
        if (s > peakStep) {
          peakStep = s;
          peakY = sy;
        }
      }

      const topSampleY = Math.max(0, peakY - 3);
      const botSampleY = Math.min(height - 1, peakY + 3);
      const topL = smoothCol[topSampleY] ?? 0;
      const botL = smoothCol[botSampleY] ?? 0;
      const diff = Math.abs(topL - botL);

      const darkL = Math.min(topL, botL);
      const lightL = Math.max(topL, botL);

      if (
        diff >= 36 &&
        darkL <= 145 &&
        lightL >= 138 &&
        (sat[topSampleY * width + x] ?? 0) <= 46 &&
        (sat[botSampleY * width + x] ?? 0) <= 46
      ) {
        // Expand upward along the top plateau.
        let y0 = topSampleY;
        let badUp = 0;
        let wideUp = 0;
        const topIsDark = topL <= 62;
        for (let yy = topSampleY - 1; yy >= 0; yy--) {
          const idx = yy * width + x;
          const lv = smoothCol[yy] ?? 0;
          const sv = sat[idx] ?? 0;
          if (Math.abs(lv - topL) > 22 || sv > 52) {
            badUp += 1;
            if (badUp > 3) break;
            continue;
          }
          badUp = 0;
          if ((flatRunW[idx] ?? 0) > wideLimit) {
            if (topIsDark && isOneSideBoundedAtRow(gray, x, yy, maxWidthPx + 2, topL)) {
              wideUp = 0;
              y0 = yy;
              continue;
            }
            wideUp += 1;
            if (wideUp > maxWideBridge) break;
            continue;
          }
          wideUp = 0;
          y0 = yy;
        }

        // Expand downward along the bottom plateau.
        let y1 = botSampleY;
        let badDn = 0;
        let wideDn = 0;
        const botIsDark = botL <= 62;
        for (let yy = botSampleY + 1; yy < height; yy++) {
          const idx = yy * width + x;
          const lv = smoothCol[yy] ?? 0;
          const sv = sat[idx] ?? 0;
          if (Math.abs(lv - botL) > 22 || sv > 52) {
            badDn += 1;
            if (badDn > 3) break;
            continue;
          }
          badDn = 0;
          if ((flatRunW[idx] ?? 0) > wideLimit) {
            if (botIsDark && isOneSideBoundedAtRow(gray, x, yy, maxWidthPx + 2, botL)) {
              wideDn = 0;
              y1 = yy;
              continue;
            }
            wideDn += 1;
            if (wideDn > maxWideBridge) break;
            continue;
          }
          wideDn = 0;
          y1 = yy;
        }

        const spanH = y1 - y0 + 1;
        if (spanH >= minHeightPx) {
          colRuns.push({
            x,
            y0,
            y1,
            kind: "bimodal",
            splitY: peakY,
            topLuma: topL,
            botLuma: botL,
          });
        }
      }

      y = peakY + 5;
    }

    // 2. Uniform achromatic run proposals (100% solid white or solid dark mate bars).
    let uy = 0;
    while (uy < height) {
      const idx0 = uy * width + x;
      const lv0 = smoothCol[uy] ?? 0;
      const sv0 = sat[idx0] ?? 0;
      const isDark = lv0 <= 105;
      const isLight = lv0 >= 185;
      if ((!isDark && !isLight) || sv0 > 42 || (flatRunW[idx0] ?? 0) > wideLimit) {
        uy += 1;
        continue;
      }

      const startY = uy;
      let endY = uy;
      let bad = 0;
      let wide = 0;
      let sumL = lv0;
      let countL = 1;
      uy += 1;

      while (uy < height) {
        const idx = uy * width + x;
        const meanL = sumL / countL;
        const lv = smoothCol[uy] ?? 0;
        const sv = sat[idx] ?? 0;
        if (Math.abs(lv - meanL) <= 18 && sv <= 46) {
          bad = 0;
          if ((flatRunW[idx] ?? 0) > wideLimit) {
            wide += 1;
            if (wide > maxWideBridge) break;
          } else {
            wide = 0;
            endY = uy;
            sumL += lv;
            countL += 1;
          }
        } else {
          bad += 1;
          if (bad > 3) break;
        }
        uy += 1;
      }

      const spanH = endY - startY + 1;
      if (spanH >= minHeightPx) {
        const avgL = sumL / countL;
        colRuns.push({
          x,
          y0: startY,
          y1: endY,
          kind: "uniform",
          splitY: -1,
          topLuma: avgL,
          botLuma: avgL,
        });
      }
    }
  }

  // Group horizontally adjacent compatible column runs into 2D strip proposals.
  interface ActiveStrip {
    x0: number;
    x1: number;
    y0: number;
    y1: number;
    kind: EvalBarKind;
    splitY: number;
    topLuma: number;
    botLuma: number;
    sumY0: number;
    sumY1: number;
    cols: number;
  }

  const finished: ActiveStrip[] = [];
  let active: ActiveStrip[] = [];

  for (let x = 0; x < width; x++) {
    const runs = runsByCol[x]!;
    const usedRun = new Uint8Array(runs.length);
    const nextActive: ActiveStrip[] = [];

    for (const strip of active) {
      let bestIdx = -1;
      let bestErr = Infinity;

      for (let r = 0; r < runs.length; r++) {
        if (usedRun[r]) continue;
        const run = runs[r]!;
        if (run.kind !== strip.kind) continue;

        const stripH = strip.y1 - strip.y0 + 1;
        const yTol = Math.max(7, Math.round(stripH * 0.12));
        const dy0 = Math.abs(run.y0 - strip.y0);
        const dy1 = Math.abs(run.y1 - strip.y1);
        if (dy0 > yTol || dy1 > yTol) continue;

        if (strip.kind === "bimodal" && Math.abs(run.splitY - strip.splitY) > 6) continue;
        // Allow slightly wider column-to-column luminance tolerance for beveled bars (e.g. Lichess shadow).
        if (
          Math.abs(run.topLuma - strip.topLuma) > 42 ||
          Math.abs(run.botLuma - strip.botLuma) > 42
        ) {
          continue;
        }

        const err = dy0 + dy1;
        if (err < bestErr) {
          bestErr = err;
          bestIdx = r;
        }
      }

      if (bestIdx >= 0) {
        const run = runs[bestIdx]!;
        usedRun[bestIdx] = 1;
        strip.x1 = x;
        strip.cols += 1;
        strip.sumY0 += run.y0;
        strip.sumY1 += run.y1;
        strip.y0 = Math.round(strip.sumY0 / strip.cols);
        strip.y1 = Math.round(strip.sumY1 / strip.cols);
        if (strip.kind === "bimodal") {
          strip.splitY = Math.round((strip.splitY * (strip.cols - 1) + run.splitY) / strip.cols);
        }
        nextActive.push(strip);
      } else {
        finished.push(strip);
      }
    }

    for (let r = 0; r < runs.length; r++) {
      if (usedRun[r]) continue;
      const run = runs[r]!;
      nextActive.push({
        x0: x,
        x1: x,
        y0: run.y0,
        y1: run.y1,
        kind: run.kind,
        splitY: run.splitY,
        topLuma: run.topLuma,
        botLuma: run.botLuma,
        sumY0: run.y0,
        sumY1: run.y1,
        cols: 1,
      });
    }

    active = nextActive;
  }

  for (const strip of active) {
    finished.push(strip);
  }

  const proposals: StripProposal[] = [];
  for (const strip of finished) {
    const bw = strip.x1 - strip.x0 + 1;
    if (bw > maxWidthPx) continue;
    if (strip.y1 - strip.y0 + 1 < minHeightPx) continue;

    let x0 = strip.x0;
    let x1 = strip.x1;
    if (bw === 1) {
      // Expand 1 px core (typical for 2-3 px mini-bars) toward the blended edge side.
      const leftStep = x0 > 0 ? computeSharpVerticalStep(gray, x0, strip.y0, strip.y1) : 255;
      const rightStep =
        x1 + 1 < width ? computeSharpVerticalStep(gray, x1 + 1, strip.y0, strip.y1) : 255;
      if (leftStep <= rightStep && x0 > 0) {
        x0 -= 1;
      } else if (x1 + 1 < width) {
        x1 += 1;
      }
    }

    // Deduplicate near-identical proposals before expensive chessboard verification.
    let duplicate = false;
    for (const prev of proposals) {
      if (
        prev.kind === strip.kind &&
        Math.abs(prev.x0 - x0) <= 1 &&
        Math.abs(prev.x1 - x1) <= 1 &&
        Math.abs(prev.y0 - strip.y0) <= 4 &&
        Math.abs(prev.y1 - strip.y1) <= 4
      ) {
        duplicate = true;
        break;
      }
    }
    if (duplicate) continue;

    proposals.push({
      x0,
      x1,
      y0: strip.y0,
      y1: strip.y1,
      kind: strip.kind,
    });
  }

  return proposals;
}

/**
 * Snap a single vertical wall edge to the sharpest 1 px RGB transition around `edgeX`
 * within `[minEdge, maxEdge]`, avoiding interior shrinkage on thin bars.
 */
function snapOuterEdgeToPeakGradient(
  gray: GrayFrame,
  edgeX: number,
  minEdge: number,
  maxEdge: number,
  y0: number,
  y1: number,
): number {
  let bestEdge = clamp(edgeX, minEdge, maxEdge);
  let bestStep = computeSharpVerticalStep(gray, bestEdge, y0, y1);

  for (let cand = minEdge; cand <= maxEdge; cand++) {
    const step = computeSharpVerticalStep(gray, cand, y0, y1);
    if (step > bestStep * 1.05 + 3) {
      bestStep = step;
      bestEdge = cand;
    }
  }
  return bestEdge;
}

/**
 * Signed-monotonic sub-pixel vertical edge estimation around peak integer boundary `edgeX`.
 * Only counts adjacent 1 px transitions that move in the SAME luminance direction as the
 * primary wall (true bilinear/box anti-aliased ramps), ignoring opposite-sign walls across
 * 1-2 px gaps or borders. Returns a sub-pixel coordinate in `[edgeX - 0.5, edgeX + 0.5]`.
 */
function estimateSubpixelVerticalEdge(
  gray: GrayFrame,
  edgeX: number,
  y0: number,
  y1: number,
): number {
  const { width, height, luma } = gray;
  if (edgeX <= 1 || edgeX >= width - 1) {
    return edgeX;
  }
  const sy = clamp(y0, 0, height - 1);
  const ey = clamp(y1, sy, height - 1);
  if (ey - sy + 1 < 6) {
    return edgeX;
  }

  let sumPrev = 0;
  let sumCurr = 0;
  let sumNext = 0;
  let validRows = 0;

  for (let y = sy; y <= ey; y++) {
    const rowOff = y * width;
    const dCurr = (luma[rowOff + edgeX] ?? 0) - (luma[rowOff + edgeX - 1] ?? 0);
    const absCurr = Math.abs(dCurr);
    if (absCurr < 14) continue;

    const dPrev = (luma[rowOff + edgeX - 1] ?? 0) - (luma[rowOff + edgeX - 2] ?? 0);
    const dNext = (luma[rowOff + edgeX + 1] ?? 0) - (luma[rowOff + edgeX] ?? 0);

    // Only accumulate monotonic same-sign transitions (anti-aliased edge ramp).
    const samePrev = dPrev * dCurr > 0 ? Math.abs(dPrev) : 0;
    const sameNext = dNext * dCurr > 0 ? Math.abs(dNext) : 0;

    // Require edgeX to be the local peak on this row.
    if (absCurr < samePrev || absCurr < sameNext) continue;

    sumCurr += absCurr;
    if (samePrev >= 8) sumPrev += samePrev;
    if (sameNext >= 8) sumNext += sameNext;
    validRows += 1;
  }

  if (validRows < 4 || sumCurr <= 0) {
    return edgeX;
  }

  const denom = sumPrev + sumCurr + sumNext;
  if (denom <= 0) {
    return edgeX;
  }

  const offset = clamp((sumNext - sumPrev) / denom, -0.5, 0.5);
  return edgeX + offset;
}

/**
 * Check whether the bar's left and right walls are clean at a top/bottom cap boundary
 * (no merged wide header across the cap and no high-contrast adjacent clock clutter).
 */
function capBoundaryWallsClean(
  gray: GrayFrame,
  x0: number,
  x1: number,
  insideRowY: number,
  outsideRowY: number,
): boolean {
  const { width, height, luma } = gray;
  if (insideRowY < 0 || insideRowY >= height) return false;

  const hasDualWallsAtRow = (rowY: number): boolean => {
    if (rowY < 0 || rowY >= height) return false;
    const leftOk =
      x0 === 0 ||
      rgbMaxDiffAt(gray, x0 - 1, rowY, x0, rowY) >= 16 ||
      (x0 >= 2 && rgbMaxDiffAt(gray, x0 - 2, rowY, x0, rowY) >= 18);
    const rightOk =
      x1 === width - 1 ||
      rgbMaxDiffAt(gray, x1, rowY, x1 + 1, rowY) >= 16 ||
      (x1 + 2 < width && rgbMaxDiffAt(gray, x1, rowY, x1 + 2, rowY) >= 18);
    return leftOk && rightOk;
  };

  if (!hasDualWallsAtRow(insideRowY)) {
    return false;
  }

  if (outsideRowY < 0 || outsideRowY >= height) {
    return false;
  }

  // If the immediately outside row STILL has crisp dual walls aligned to [x0..x1], it is an
  // anti-aliased cap edge row -> safe to apply bounded cap coverage.
  if (hasDualWallsAtRow(outsideRowY)) {
    return true;
  }

  // Otherwise, reject if outsideRowY has a merged wide header matching the cap color OR
  // high-contrast UI/clock clutter inside [x0..x1].
  const outOff = outsideRowY * width;
  const inOff = insideRowY * width;
  let minOutL = 255;
  let maxOutL = 0;
  let diffSum = 0;
  let count = 0;
  for (let x = x0; x <= x1; x++) {
    const ol = luma[outOff + x] ?? 0;
    if (ol < minOutL) minOutL = ol;
    if (ol > maxOutL) maxOutL = ol;
    diffSum += rgbMaxDiffByIndex(gray, inOff + x, outOff + x);
    count += 1;
  }
  if (count === 0) return false;
  // Adjacent clock text / busy UI right above or below the cap.
  if (maxOutL - minOutL > 24) return false;
  // Same-color header seamlessly merging past the cap without dual walls (e.g. PogChamps header).
  if (diffSum / count < 18) return false;

  return true;
}

interface RefinedBarBounds extends BarPixelSpan {
  leftExact: number;
  rightExact: number;
  topExact: number;
  bottomExact: number;
  topCapClean: boolean;
  bottomCapClean: boolean;
}

/**
 * Check that vertical bar walls still bound a top/bottom cap extension `[capY0..capY1]`,
 * permitting arbitrary interior text glyphs (e.g. "-M1", "+3.48", "0.4").
 */
function capHasBoundingWalls(
  gray: GrayFrame,
  x0: number,
  x1: number,
  capY0: number,
  capY1: number,
): boolean {
  const sy = clamp(capY0, 0, gray.height - 1);
  const ey = clamp(capY1, sy, gray.height - 1);
  if (ey < sy) return true;

  const leftWall =
    x0 === 0
      ? { meanDiff: 30, strongFrac: 0.8, activeFrac: 0.9 }
      : computeVerticalWallContrast(gray, x0, sy, ey);
  const rightWall =
    x1 === gray.width - 1
      ? { meanDiff: 30, strongFrac: 0.8, activeFrac: 0.9 }
      : computeVerticalWallContrast(gray, x1 + 1, sy, ey);

  return Math.max(leftWall.activeFrac, rightWall.activeFrac) >= 0.35;
}

/**
 * Compute median RGB of clean horizontally uniform rows inside `[x0..x1] x [y0..y1]`.
 */
function sampleCleanRegionRgb(
  gray: GrayFrame,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): [number, number, number] | null {
  const sy = clamp(y0, 0, gray.height - 1);
  const ey = clamp(y1, sy, gray.height - 1);
  const sx = clamp(x0, 0, gray.width - 1);
  const ex = clamp(x1, sx, gray.width - 1);
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const { width, rgba, luma } = gray;

  for (let y = sy; y <= ey; y++) {
    let minL = 255;
    let maxL = 0;
    const rowOff = y * width;
    for (let x = sx; x <= ex; x++) {
      const lv = luma[rowOff + x] ?? 0;
      if (lv < minL) minL = lv;
      if (lv > maxL) maxL = lv;
    }
    if (maxL - minL > 28) continue;
    for (let x = sx; x <= ex; x++) {
      const p = (rowOff + x) << 2;
      rs.push(rgba[p] ?? 0);
      gs.push(rgba[p + 1] ?? 0);
      bs.push(rgba[p + 2] ?? 0);
    }
  }

  if (rs.length === 0) {
    for (let y = sy; y <= ey; y++) {
      const rowOff = y * width;
      for (let x = sx; x <= ex; x++) {
        const p = (rowOff + x) << 2;
        rs.push(rgba[p] ?? 0);
        gs.push(rgba[p + 1] ?? 0);
        bs.push(rgba[p + 2] ?? 0);
      }
    }
  }
  if (rs.length === 0) return null;

  rs.sort((a, b) => a - b);
  gs.sort((a, b) => a - b);
  bs.sort((a, b) => a - b);
  const mid = rs.length >>> 1;
  return [rs[mid]!, gs[mid]!, bs[mid]!];
}

function maxRgbDiffTuple(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number,
): number {
  return Math.max(Math.abs(r1 - r2), Math.abs(g1 - g2), Math.abs(b1 - b2));
}

/**
 * Scan up to 3.5% of board height above `topExact` and below `bottomExact` strictly inside
 * `[x0..x1]`, extending only over rows that stay horizontally uniform, keep crisp left/right
 * vertical walls aligned to `[x0, x1]`, match the bar's cap color, and differ clearly from
 * adjacent outer backdrop pixels (covers slightly over-tall OBS eval bars without header bleed).
 */
function extendBoundedOverTallCaps(
  gray: GrayFrame,
  x0: number,
  x1: number,
  topExact: number,
  bottomExact: number,
  boardH: number,
  boardSide: BoardSide,
): { topExact: number; bottomExact: number } {
  const { width, height, rgba, luma, sat } = gray;
  const maxExt = Math.max(2, Math.ceil(boardH * 0.035));
  const anchorY0 = clamp(Math.round(topExact), 0, height - 1);
  const anchorY1 = clamp(Math.round(bottomExact) - 1, anchorY0, height - 1);
  const capSampleSpan = Math.min(12, Math.max(4, Math.floor((anchorY1 - anchorY0 + 1) * 0.14)));

  const topRef = sampleCleanRegionRgb(
    gray,
    x0,
    x1,
    anchorY0,
    Math.min(anchorY1, anchorY0 + capSampleSpan),
  );
  const botRef = sampleCleanRegionRgb(
    gray,
    x0,
    x1,
    Math.max(anchorY0, anchorY1 - capSampleSpan),
    anchorY1,
  );

  const rowExtendsCap = (y: number, refRgb: [number, number, number]): boolean => {
    if (y < 0 || y >= height) return false;
    const rowOff = y * width;
    let minL = 255;
    let maxL = 0;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumSat = 0;
    const bw = x1 - x0 + 1;

    for (let x = x0; x <= x1; x++) {
      const idx = rowOff + x;
      const lv = luma[idx] ?? 0;
      if (lv < minL) minL = lv;
      if (lv > maxL) maxL = lv;
      sumSat += sat[idx] ?? 0;
      const p = idx << 2;
      sumR += rgba[p] ?? 0;
      sumG += rgba[p + 1] ?? 0;
      sumB += rgba[p + 2] ?? 0;
    }

    if (maxL - minL > 22 || sumSat / bw > 44) return false;

    const meanR = sumR / bw;
    const meanG = sumG / bw;
    const meanB = sumB / bw;
    if (maxRgbDiffTuple(meanR, meanG, meanB, refRgb[0], refRgb[1], refRgb[2]) > 18) {
      return false;
    }

    // Both left and right edges must have crisp walls aligned strictly to [x0, x1].
    // This immediately stops dark headers spanning across [barLeft .. boardRight].
    if (x0 > 0) {
      const leftStep = Math.max(
        rgbMaxDiffAt(gray, x0 - 1, y, x0, y),
        x0 >= 2 ? rgbMaxDiffAt(gray, x0 - 2, y, x0, y) : 0,
      );
      if (leftStep < 22) return false;
      const pLeft = (rowOff + x0 - 1) << 2;
      if (
        maxRgbDiffTuple(meanR, meanG, meanB, rgba[pLeft]!, rgba[pLeft + 1]!, rgba[pLeft + 2]!) < 22
      ) {
        return false;
      }
    }

    if (x1 + 1 < width) {
      const rightStep = Math.max(
        rgbMaxDiffAt(gray, x1, y, x1 + 1, y),
        x1 + 2 < width ? rgbMaxDiffAt(gray, x1, y, x1 + 2, y) : 0,
      );
      if (rightStep < 22) return false;
      const pRight = (rowOff + x1 + 1) << 2;
      if (
        maxRgbDiffTuple(meanR, meanG, meanB, rgba[pRight]!, rgba[pRight + 1]!, rgba[pRight + 2]!) <
        22
      ) {
        return false;
      }
    }

    // Confirm row differs clearly from the outer backdrop 2-3 px outside the bar.
    const outerSampleX =
      boardSide === "right"
        ? x0 >= 3
          ? x0 - 2
          : x0 >= 1
            ? x0 - 1
            : -1
        : x1 + 3 < width
          ? x1 + 2
          : x1 + 1 < width
            ? x1 + 1
            : -1;
    if (outerSampleX >= 0) {
      const pOut = (rowOff + outerSampleX) << 2;
      if (
        maxRgbDiffTuple(meanR, meanG, meanB, rgba[pOut]!, rgba[pOut + 1]!, rgba[pOut + 2]!) < 24
      ) {
        return false;
      }
    }

    return true;
  };

  let nextTop = topExact;
  if (topRef) {
    const startUp = Math.round(topExact) - 1;
    for (let step = 0; step < maxExt; step++) {
      const y = startUp - step;
      if (y < 0) break;
      // Stop if there is a crisp horizontal cap border separating row y from row y+1.
      if (y + 1 < height && computeHorizontalWallContrast(gray, y + 1, x0, x1).meanDiff >= 18) {
        break;
      }
      if (!rowExtendsCap(y, topRef)) break;
      nextTop = y;
    }
  }

  let nextBottom = bottomExact;
  if (botRef) {
    const startDn = Math.round(bottomExact);
    for (let step = 0; step < maxExt; step++) {
      const y = startDn + step;
      if (y >= height) break;
      if (y > 0 && computeHorizontalWallContrast(gray, y, x0, x1).meanDiff >= 18) {
        break;
      }
      if (!rowExtendsCap(y, botRef)) break;
      nextBottom = y + 1;
    }
  }

  return { topExact: nextTop, bottomExact: nextBottom };
}

/**
 * Returns true if vertical column `colX` over `[y0..y1]` matches the outer backdrop rather
 * than the bar interior `barRefX` (indicating a 1-2 px backdrop gap between bar and board
 * that must not be swallowed when snapping the board-facing edge).
 */
function isColumnBackdropGap(
  gray: GrayFrame,
  colX: number,
  barRefX: number,
  outerBackdropX: number,
  y0: number,
  y1: number,
): boolean {
  if (
    colX < 0 ||
    colX >= gray.width ||
    barRefX < 0 ||
    barRefX >= gray.width ||
    outerBackdropX < 0 ||
    outerBackdropX >= gray.width
  ) {
    return false;
  }
  const sy = clamp(y0, 0, gray.height - 1);
  const ey = clamp(y1, sy, gray.height - 1);
  const { width } = gray;

  let diffToBar = 0;
  let diffToBg = 0;
  let count = 0;

  for (let y = sy; y <= ey; y++) {
    const rowOff = y * width;
    diffToBar += rgbMaxDiffByIndex(gray, rowOff + colX, rowOff + barRefX);
    diffToBg += rgbMaxDiffByIndex(gray, rowOff + colX, rowOff + outerBackdropX);
    count += 1;
  }

  if (count === 0) return false;
  const meanToBar = diffToBar / count;
  const meanToBg = diffToBg / count;
  return meanToBg <= 16 && meanToBar >= 36 && meanToBar > meanToBg * 2.5;
}

/**
 * Refine pixel & sub-pixel boundaries using the verified adjacent 8x8 chessboard:
 * - Whenever the bar spans >= 65% of the board height, anchor vertical endpoints directly
 *   to the board's exact sub-pixel `[boardTopExact, boardBottomExact)` (recovering score-text
 *   caps like "-M1"/"0.4"/"+3.48" and clamping any dark-header/webcam overshoot strictly at
 *   the board edge).
 * - Snap board-facing horizontal edge strictly outside the board (`<= boardLeftExact` or `>= boardRightExact`).
 * - Snap outer edge to the sharpest peak vertical wall gradient (preserving exact bar width).
 */
function refineBarWithBoard(
  gray: GrayFrame,
  bar: BarPixelSpan,
  board: AdjacentBoardMatch,
): RefinedBarBounds {
  const { width, height } = gray;
  const boardH = Math.max(1, board.boardBottomExact - board.boardTopExact);
  const maxBarW = Math.max(4, Math.floor((boardH / 8) * 0.60));

  let x0 = bar.x0;
  let x1 = bar.x1;

  // Initial integer vertical bounds for horizontal snapping.
  const bY0 = board.boardY0;
  const bY1 = board.boardY1;
  const overlap = Math.max(0, Math.min(bar.y1, bY1) - Math.max(bar.y0, bY0) + 1);
  const overlapFrac = overlap / Math.max(1, bY1 - bY0 + 1);

  const snapY0 = overlapFrac >= 0.65 ? bY0 : clamp(Math.max(bar.y0, bY0), 0, height - 1);
  const snapY1 = overlapFrac >= 0.65 ? bY1 : clamp(Math.min(bar.y1, bY1), snapY0, height - 1);

  let leftExact: number;
  let rightExact: number;

  if (board.side === "right") {
    const maxAllowedX1 = Math.max(0, Math.floor(board.boardLeftExact) - 1);
    const outerBgX = x0 >= 2 ? x0 - 2 : x0 >= 1 ? x0 - 1 : -1;
    let maxGapSafeBoundary = Math.round(board.boardLeftExact);
    // Do not swallow a genuine 1-2 px backdrop gap between bar and board.
    if (outerBgX >= 0 && board.gapPx >= 1 && board.gapPx <= 2) {
      let allGap = true;
      for (let gx = x1 + 1; gx < maxGapSafeBoundary; gx++) {
        if (!isColumnBackdropGap(gray, gx, x1, outerBgX, snapY0, snapY1)) {
          allGap = false;
          break;
        }
      }
      if (allGap) {
        maxGapSafeBoundary = x1 + 1;
      }
    }

    const minBoundary = Math.max(x0 + 2, x1 + 1 - 2);
    const maxBoundary = Math.min(maxGapSafeBoundary, x1 + 1 + 2);
    if (board.gapPx === 0 && Math.abs(x1 + 1 - board.boardLeftExact) <= 1.5) {
      x1 = maxAllowedX1;
      rightExact = board.boardLeftExact;
    } else if (minBoundary <= maxBoundary) {
      const snappedBoundary = snapOuterEdgeToPeakGradient(
        gray,
        x1 + 1,
        minBoundary,
        maxBoundary,
        snapY0,
        snapY1,
      );
      const subRight = estimateSubpixelVerticalEdge(gray, snappedBoundary, snapY0, snapY1);
      rightExact = Math.min(board.boardLeftExact, subRight);
      x1 = Math.min(maxAllowedX1, Math.max(x0 + 1, Math.floor(rightExact) - 1));
    } else {
      x1 = maxAllowedX1;
      rightExact = board.boardLeftExact;
    }

    const minLeft = Math.max(0, x0 - 2, x1 - maxBarW + 1);
    const maxLeft = Math.min(x1 - 1, x0 + 2);
    if (minLeft <= maxLeft) {
      x0 = snapOuterEdgeToPeakGradient(gray, x0, minLeft, maxLeft, snapY0, snapY1);
    }
    leftExact = Math.min(
      rightExact - 1,
      clamp(estimateSubpixelVerticalEdge(gray, x0, snapY0, snapY1), 0, width - 1),
    );
  } else {
    const minAllowedX0 = Math.min(width - 1, Math.ceil(board.boardRightExact));
    const outerBgX = x1 + 2 < width ? x1 + 2 : x1 + 1 < width ? x1 + 1 : -1;
    let minGapSafeBoundary = Math.round(board.boardRightExact);
    if (outerBgX >= 0 && board.gapPx >= 1 && board.gapPx <= 2) {
      let allGap = true;
      for (let gx = minGapSafeBoundary; gx < x0; gx++) {
        if (!isColumnBackdropGap(gray, gx, x0, outerBgX, snapY0, snapY1)) {
          allGap = false;
          break;
        }
      }
      if (allGap) {
        minGapSafeBoundary = x0;
      }
    }

    const minBoundary = Math.max(minGapSafeBoundary, x0 - 2);
    const maxBoundary = Math.min(x1 - 1, x0 + 2);
    if (board.gapPx === 0 && Math.abs(x0 - board.boardRightExact) <= 1.5) {
      x0 = minAllowedX0;
      leftExact = board.boardRightExact;
    } else if (minBoundary <= maxBoundary) {
      const snappedBoundary = snapOuterEdgeToPeakGradient(
        gray,
        x0,
        minBoundary,
        maxBoundary,
        snapY0,
        snapY1,
      );
      const subLeft = estimateSubpixelVerticalEdge(gray, snappedBoundary, snapY0, snapY1);
      leftExact = Math.max(board.boardRightExact, subLeft);
      x0 = Math.max(minAllowedX0, Math.min(x1 - 1, Math.ceil(leftExact)));
    } else {
      x0 = minAllowedX0;
      leftExact = board.boardRightExact;
    }

    const minRightBoundary = Math.max(x0 + 2, x1 + 1 - 2);
    const maxRightBoundary = Math.min(width, x1 + 1 + 2, x0 + maxBarW);
    let snappedRightEdge = x1 + 1;
    if (minRightBoundary <= maxRightBoundary) {
      snappedRightEdge = snapOuterEdgeToPeakGradient(
        gray,
        x1 + 1,
        minRightBoundary,
        maxRightBoundary,
        snapY0,
        snapY1,
      );
      x1 = Math.min(width - 1, snappedRightEdge - 1);
    }
    rightExact = Math.max(
      leftExact + 1,
      clamp(estimateSubpixelVerticalEdge(gray, snappedRightEdge, snapY0, snapY1), 1, width),
    );
  }

  x0 = clamp(x0, 0, width - 1);
  x1 = clamp(x1, x0, width - 1);

  // Anchor vertical bounds to the verified chessboard's exact [boardTopExact, boardBottomExact).
  // Clamp any upward/downward overshoot strictly at board edges; extend across truncated score-text
  // caps whenever bounding vertical bar walls persist.
  let topExact = bar.y0;
  let bottomExact = bar.y1 + 1;

  if (overlapFrac >= 0.65) {
    // Top cap: clamp upward overshoot to boardTopExact; extend upward across text caps if bounded.
    if (bar.y0 <= bY0) {
      topExact = board.boardTopExact;
    } else if (capHasBoundingWalls(gray, x0, x1, bY0, bar.y0)) {
      topExact = board.boardTopExact;
    }

    // Bottom cap: clamp downward overshoot to boardBottomExact; extend downward across text caps if bounded.
    if (bar.y1 >= bY1) {
      bottomExact = board.boardBottomExact;
    } else if (capHasBoundingWalls(gray, x0, x1, bar.y1, bY1)) {
      bottomExact = board.boardBottomExact;
    }

    // Bounded cap continuation up to 3.5% of board height for slightly over-tall OBS eval bars.
    const extended = extendBoundedOverTallCaps(
      gray,
      x0,
      x1,
      topExact,
      bottomExact,
      boardH,
      board.side,
    );
    topExact = extended.topExact;
    bottomExact = extended.bottomExact;
  } else {
    topExact = Math.max(board.boardTopExact, bar.y0);
    bottomExact = Math.min(board.boardBottomExact, bar.y1 + 1);
  }

  const y0 = clamp(Math.round(topExact), 0, height - 1);
  const y1 = clamp(Math.round(bottomExact) - 1, y0, height - 1);

  const topCapClean = capBoundaryWallsClean(gray, x0, x1, y0, y0 - 1);
  const bottomCapClean = capBoundaryWallsClean(gray, x0, x1, y1, y1 + 1);

  return {
    x0,
    x1,
    y0,
    y1,
    leftExact: clamp(leftExact, 0, width - 1),
    rightExact: clamp(rightExact, leftExact + 1, width),
    topExact: clamp(topExact, 0, height - 1),
    bottomExact: clamp(bottomExact, topExact + 1, height),
    topCapClean,
    bottomCapClean,
  };
}

/**
 * Compute mean luminance immediately outside the outer vertical wall over `[y0..y1]`.
 */
function meanOuterBackdropLuma(
  gray: GrayFrame,
  bar: BarPixelSpan,
  boardSide: BoardSide,
  y0: number,
  y1: number,
): number {
  const sy = clamp(y0, 0, gray.height - 1);
  const ey = clamp(y1, sy, gray.height - 1);
  const sampleX =
    boardSide === "right"
      ? clamp(bar.x0 - 2, 0, gray.width - 1)
      : clamp(bar.x1 + 2, 0, gray.width - 1);
  let sum = 0;
  let count = 0;
  for (let y = sy; y <= ey; y++) {
    sum += gray.luma[y * gray.width + sampleX] ?? 0;
    count += 1;
  }
  return count > 0 ? sum / count : 128;
}

/**
 * Measure longest contiguous run of inactive outer-wall rows (`diff < 14`) across `[y0..y1]`.
 * Rejects segmented sidebars (clock + gap + move-list + gap + clock) next to an empty gutter.
 */
function computeOuterWallContinuity(
  gray: GrayFrame,
  wallX: number,
  y0: number,
  y1: number,
): { activeFrac: number; maxGapPx: number } {
  const sy = clamp(y0, 0, gray.height - 1);
  const ey = clamp(y1, sy, gray.height - 1);
  const total = ey - sy + 1;
  if (total <= 0 || wallX <= 0 || wallX >= gray.width) {
    return { activeFrac: 0, maxGapPx: total };
  }

  let active = 0;
  let curGap = 0;
  let maxGap = 0;
  const w = gray.width;

  for (let y = sy; y <= ey; y++) {
    const idx = y * w + wallX;
    let diff = rgbMaxDiffByIndex(gray, idx - 1, idx);
    if (wallX >= 2 && wallX + 1 < w) {
      const wide = rgbMaxDiffByIndex(gray, idx - 2, idx + 1);
      if (wide > diff) diff = wide;
    }
    if (diff >= 14) {
      active += 1;
      curGap = 0;
    } else {
      curGap += 1;
      if (curGap > maxGap) maxGap = curGap;
    }
  }

  return {
    activeFrac: active / total,
    maxGapPx: maxGap,
  };
}

/**
 * Verify that a 100% uniform (non-bimodal) candidate is a genuine bounded eval bar rather
 * than a seamless dark/light page background gutter between a chessboard and a side panel.
 */
function verifyUniformBarBounded(
  gray: GrayFrame,
  bar: BarPixelSpan,
  boardSide: BoardSide,
  photo: VerticalBarPhotometry,
): boolean {
  const { width, height, rgba, luma, sat } = gray;
  const { x0, x1, y0, y1 } = bar;
  const bh = y1 - y0 + 1;

  // 1. Require a continuous outer vertical wall (rejects segmented clock/panel sidebars).
  const isFrameBorder =
    (boardSide === "right" && x0 === 0) || (boardSide === "left" && x1 === width - 1);
  if (!isFrameBorder) {
    const wallX = boardSide === "right" ? x0 : x1 + 1;
    const inset = Math.min(3, Math.floor(bh * 0.04));
    const continuity = computeOuterWallContinuity(gray, wallX, y0 + inset, y1 - inset);
    const maxAllowedGap = Math.max(4, Math.round(bh * 0.06));
    if (continuity.activeFrac < 0.85 || continuity.maxGapPx > maxAllowedGap) {
      return false;
    }
  }

  // 2. Reject candidates whose interior seamlessly continues into page background above and
  //    below [y0, y1] unless high-contrast mate/score cap text ("-M1", "+M1") is present.
  const midTrim = Math.max(4, Math.floor(bh * 0.18));
  const interiorRgb = sampleCleanRegionRgb(
    gray,
    x0,
    x1,
    y0 + midTrim,
    Math.max(y0 + midTrim, y1 - midTrim),
  );
  if (!interiorRgb) return false;

  const meanDiffToInterior = (sy: number, ey: number): number => {
    let sum = 0;
    let count = 0;
    for (let y = sy; y <= ey; y++) {
      const rowOff = y * width;
      for (let x = x0; x <= x1; x++) {
        const p = (rowOff + x) << 2;
        sum += maxRgbDiffTuple(
          rgba[p]!,
          rgba[p + 1]!,
          rgba[p + 2]!,
          interiorRgb[0],
          interiorRgb[1],
          interiorRgb[2],
        );
        count += 1;
      }
    }
    return count > 0 ? sum / count : 255;
  };

  const canCheckTop = y0 >= 2;
  const canCheckBot = y1 <= height - 3;

  let topSeamless = false;
  if (canCheckTop) {
    const bgDiff = meanDiffToInterior(Math.max(0, y0 - 5), y0 - 2);
    const edgeDiff = Math.max(
      computeHorizontalWallContrast(gray, y0, x0, x1).meanDiff,
      y0 >= 1 ? computeHorizontalWallContrast(gray, y0 - 1, x0, x1).meanDiff : 0,
      y0 + 1 < height ? computeHorizontalWallContrast(gray, y0 + 1, x0, x1).meanDiff : 0,
    );
    topSeamless = bgDiff <= 13 && edgeDiff < 15;
  }

  let botSeamless = false;
  if (canCheckBot) {
    const bgDiff = meanDiffToInterior(y1 + 2, Math.min(height - 1, y1 + 5));
    const edgeDiff = Math.max(
      computeHorizontalWallContrast(gray, y1 + 1, x0, x1).meanDiff,
      computeHorizontalWallContrast(gray, y1, x0, x1).meanDiff,
      y1 + 2 < height ? computeHorizontalWallContrast(gray, y1 + 2, x0, x1).meanDiff : 0,
    );
    botSeamless = bgDiff <= 13 && edgeDiff < 15;
  }

  const isSeamlessBg =
    canCheckTop && canCheckBot
      ? topSeamless && botSeamless
      : canCheckTop
        ? topSeamless
        : canCheckBot
          ? botSeamless
          : false;

  if (!isSeamlessBg) {
    return true;
  }

  // Check for high-contrast mate/score cap text inside the top or bottom 10% cap.
  const capH = clamp(Math.round(bh * 0.11), 6, 22);
  const refLuma = photo.topLuma;

  const capHasTextGlyphs = (sy: number, ey: number): boolean => {
    let contrastRows = 0;
    let contrastPixels = 0;
    for (let y = sy; y <= ey; y++) {
      let rowHits = 0;
      const rowOff = y * width;
      for (let x = x0; x <= x1; x++) {
        const idx = rowOff + x;
        if (Math.abs((luma[idx] ?? 0) - refLuma) >= 38 && (sat[idx] ?? 0) <= 65) {
          rowHits += 1;
          contrastPixels += 1;
        }
      }
      if (rowHits > 0) contrastRows += 1;
    }
    return contrastRows >= 2 && contrastPixels >= 3;
  };

  return (
    capHasTextGlyphs(y0, Math.min(y1, y0 + capH - 1)) ||
    capHasTextGlyphs(Math.max(y0, y1 - capH + 1), y1)
  );
}

/**
 * Verify that the outer (non-board) side of a candidate bar is genuinely bounded rather than
 * slicing off the edge of a wide UI panel/card.
 */
function hasBoundedOuterWall(
  gray: GrayFrame,
  bar: BarPixelSpan,
  boardSide: BoardSide,
  photo: VerticalBarPhotometry,
): { ok: boolean; outerWall: ReturnType<typeof computeVerticalWallContrast> } {
  const { width } = gray;
  const isFrameBorder =
    (boardSide === "right" && bar.x0 === 0) ||
    (boardSide === "left" && bar.x1 === width - 1);

  if (isFrameBorder) {
    return {
      ok: true,
      outerWall: { meanDiff: 32, strongFrac: 0.8, activeFrac: 0.95 },
    };
  }

  const wallX = boardSide === "right" ? bar.x0 : bar.x1 + 1;
  const outerWall = computeVerticalWallContrast(gray, wallX, bar.y0, bar.y1);

  if (photo.kind === "bimodal" && photo.splitY !== null) {
    const sy = clamp(photo.splitY, bar.y0 + 3, bar.y1 - 3);
    const topWall = computeVerticalWallContrast(gray, wallX, bar.y0, sy - 1);
    const botWall = computeVerticalWallContrast(gray, wallX, sy, bar.y1);
    const bestHalfActive = Math.max(topWall.activeFrac, botWall.activeFrac);
    const bestHalfMean = Math.max(topWall.meanDiff, botWall.meanDiff);

    if (bestHalfActive >= 0.78 && bestHalfMean >= 24 && outerWall.activeFrac >= 0.42) {
      return { ok: true, outerWall };
    }

    // Pure-black studio backdrop support: allow bimodal bars whose dark half blends seamlessly
    // into a near-black outer backdrop to validate via their higher-contrast light segment.
    const topIsLight = photo.topLuma >= photo.bottomLuma;
    const lightWall = topIsLight ? topWall : botWall;
    const darkLuma = Math.min(photo.topLuma, photo.bottomLuma);
    const darkY0 = topIsLight ? sy : bar.y0;
    const darkY1 = topIsLight ? bar.y1 : sy - 1;
    if (
      darkLuma <= 62 &&
      lightWall.activeFrac >= 0.78 &&
      lightWall.meanDiff >= 32 &&
      meanOuterBackdropLuma(gray, bar, boardSide, darkY0, darkY1) <= 36
    ) {
      return {
        ok: true,
        outerWall: {
          meanDiff: Math.max(outerWall.meanDiff, lightWall.meanDiff * 0.7),
          strongFrac: Math.max(outerWall.strongFrac, lightWall.strongFrac * 0.7),
          activeFrac: Math.max(outerWall.activeFrac, lightWall.activeFrac * 0.7),
        },
      };
    }

    return { ok: false, outerWall };
  }

  if (outerWall.activeFrac < 0.72 || outerWall.meanDiff < 24) {
    return { ok: false, outerWall };
  }
  return { ok: true, outerWall };
}

/**
 * Detect symmetric decorative left+right uniform borders framing a chessboard (e.g. a 4-sided
 * wood/dark border around a bar-less board). Real 100% uniform mate eval bars sit on only one
 * side of the board and never have an identical bounded uniform twin on the opposite board edge.
 */
function isSymmetricUniformBoardFrame(
  gray: GrayFrame,
  bar: BarPixelSpan,
  board: AdjacentBoardMatch,
  photo: VerticalBarPhotometry,
  refinedGap: number,
): boolean {
  const barW = bar.x1 - bar.x0 + 1;
  const oppositeSide: BoardSide = board.side === "right" ? "left" : "right";
  const baseX0 =
    oppositeSide === "left"
      ? Math.round(board.boardRightExact) + refinedGap
      : Math.floor(board.boardLeftExact) - refinedGap - barW;

  for (let dx = -1; dx <= 1; dx++) {
    for (let dw = -1; dw <= 1; dw++) {
      const mw = barW + dw;
      if (mw < 2) continue;
      const mx0 = baseX0 + dx;
      const mx1 = mx0 + mw - 1;
      if (mx0 < 0 || mx1 >= gray.width) continue;

      const mirrorPhoto = classifyVerticalBarProfile(gray, mx0, mx1, bar.y0, bar.y1);
      if (mirrorPhoto.kind !== "uniform") continue;
      if (Math.abs(mirrorPhoto.topLuma - photo.topLuma) > 28) continue;

      const mirrorSpan: BarPixelSpan = { x0: mx0, x1: mx1, y0: bar.y0, y1: bar.y1 };
      if (!hasBoundedOuterWall(gray, mirrorSpan, oppositeSide, mirrorPhoto).ok) continue;
      if (!verifyUniformBarBounded(gray, mirrorSpan, oppositeSide, mirrorPhoto)) continue;

      const mirrorBoardWallX = oppositeSide === "right" ? mx1 + 1 : mx0;
      const mirrorBoardWall = computeVerticalWallContrast(gray, mirrorBoardWallX, bar.y0, bar.y1);
      if (mirrorBoardWall.activeFrac >= 0.35 && mirrorBoardWall.meanDiff >= 16) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Evaluate a single candidate bar span `(x0, x1, y0, y1)` against photometry, walls, and adjacent board.
 */
function evaluateBarCandidate(
  gray: GrayFrame,
  span: BarPixelSpan,
  forcedSide?: BoardSide,
): RawCandidate | null {
  const { x0, x1, y0, y1 } = span;
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  if (bw < 2 || bh < 40) return null;
  if (bh / bw < 5.5) return null;

  const initPhoto = classifyVerticalBarProfile(gray, x0, x1, y0, y1);
  if (initPhoto.kind === "none") return null;

  // Cheap wall pre-filter before running adjacent 8x8 chessboard verification.
  const preLeftWall =
    x0 === 0
      ? { meanDiff: 30, strongFrac: 0.7, activeFrac: 0.9 }
      : computeVerticalWallContrast(gray, x0, y0, y1);
  const preRightWall =
    x1 === gray.width - 1
      ? { meanDiff: 30, strongFrac: 0.7, activeFrac: 0.9 }
      : computeVerticalWallContrast(gray, x1 + 1, y0, y1);
  if (Math.max(preLeftWall.activeFrac, preRightWall.activeFrac) < 0.42) {
    return null;
  }
  if (Math.min(preLeftWall.activeFrac, preRightWall.activeFrac) < 0.25) {
    let blackBackdropBimodalOk = false;
    if (initPhoto.kind === "bimodal" && initPhoto.splitY !== null) {
      const weakerWallX = preLeftWall.activeFrac <= preRightWall.activeFrac ? x0 : x1 + 1;
      const sy = clamp(initPhoto.splitY, y0 + 3, y1 - 3);
      const segA = computeVerticalWallContrast(gray, weakerWallX, y0, sy - 1);
      const segB = computeVerticalWallContrast(gray, weakerWallX, sy, y1);
      if (
        (segA.activeFrac >= 0.72 && segA.meanDiff >= 24) ||
        (segB.activeFrac >= 0.72 && segB.meanDiff >= 24)
      ) {
        blackBackdropBimodalOk = true;
      }
    }
    if (!blackBackdropBimodalOk) {
      return null;
    }
  }

  const maxGapPx =
    initPhoto.kind === "uniform"
      ? Math.max(4, Math.min(8, Math.round((bh / 8) * 0.28)))
      : undefined;

  let bestBoard: AdjacentBoardMatch | null = null;
  const sidesToTest: BoardSide[] = forcedSide ? [forcedSide] : ["right", "left"];
  for (const side of sidesToTest) {
    const match = verifyAdjacentChessboard(gray, span, side, { maxGapPx });
    if (match.detected && match.score > (bestBoard?.score ?? 0)) {
      bestBoard = match;
    }
  }
  if (!bestBoard) return null;

  const refined = refineBarWithBoard(gray, span, bestBoard);
  const rW = refined.x1 - refined.x0 + 1;
  const rH = refined.y1 - refined.y0 + 1;
  if (rW < 2 || rH < 40 || rH / rW < 5.5) return null;

  const finalPhoto = classifyVerticalBarProfile(
    gray,
    refined.x0,
    refined.x1,
    refined.y0,
    refined.y1,
  );
  if (finalPhoto.kind === "none") return null;

  const refinedGap =
    bestBoard.side === "right"
      ? Math.max(0, bestBoard.boardX0 - (refined.x1 + 1))
      : Math.max(0, refined.x0 - (bestBoard.boardX1 + 1));

  if (finalPhoto.kind === "uniform") {
    const maxUniGap = Math.max(4, Math.min(8, Math.round((rH / 8) * 0.28)));
    if (refinedGap > maxUniGap || bestBoard.score < 0.74) return null;
    if (!verifyUniformBarBounded(gray, refined, bestBoard.side, finalPhoto)) return null;
    if (isSymmetricUniformBoardFrame(gray, refined, bestBoard, finalPhoto, refinedGap)) {
      return null;
    }
  }

  const outerCheck = hasBoundedOuterWall(gray, refined, bestBoard.side, finalPhoto);
  if (!outerCheck.ok) return null;

  const boardWallX = bestBoard.side === "right" ? refined.x1 + 1 : refined.x0;
  const boardWall = computeVerticalWallContrast(gray, boardWallX, refined.y0, refined.y1);

  if (boardWall.activeFrac < 0.35 || boardWall.meanDiff < 16) return null;

  const wallScore = clamp(
    0.5 * Math.min(1, (outerCheck.outerWall.meanDiff + boardWall.meanDiff) / 115) +
      0.5 * ((outerCheck.outerWall.activeFrac + boardWall.activeFrac) / 2),
    0,
    1,
  );

  const gapPenalty = refinedGap > 2 ? Math.min(0.12, (refinedGap - 2) * 0.015) : 0;

  const confidence = clamp(
    0.46 * bestBoard.score + 0.36 * finalPhoto.score + 0.18 * wallScore - gapPenalty * 0.5,
    0,
    1,
  );

  const kindRankBonus = finalPhoto.kind === "bimodal" ? 0.14 : 0;
  const rankScore =
    confidence + kindRankBonus - gapPenalty + outerCheck.outerWall.strongFrac * 0.04;

  return {
    x0: refined.x0,
    x1: refined.x1,
    y0: refined.y0,
    y1: refined.y1,
    leftExact: refined.leftExact,
    rightExact: refined.rightExact,
    topExact: refined.topExact,
    bottomExact: refined.bottomExact,
    topCapClean: refined.topCapClean,
    bottomCapClean: refined.bottomCapClean,
    photo: finalPhoto,
    board: bestBoard,
    confidence,
    rankScore,
  };
}

/**
 * Trim leading/trailing rows where the bar strip merges into a same-colored header or footer
 * nameplate (e.g. dark "LIVE" or player header bar touching the dark top of an eval bar).
 * Returns null if no significant header/footer merge is detected.
 */
function trimMergedHeaderFooterCaps(
  gray: GrayFrame,
  span: BarPixelSpan,
  minHeightPx: number,
): BarPixelSpan | null {
  const { width } = gray;
  const { x0, x1, y0, y1 } = span;
  const h = y1 - y0 + 1;
  const maxTrim = Math.min(28, Math.floor(h * 0.35));

  const bothWallsActive = (y: number): boolean => {
    const rowOff = y * width;
    const leftOk =
      x0 === 0 ||
      rgbMaxDiffByIndex(gray, rowOff + x0 - 1, rowOff + x0) >= 14 ||
      (x0 >= 2 && rgbMaxDiffByIndex(gray, rowOff + x0 - 2, rowOff + x0) >= 16);
    const rightOk =
      x1 === width - 1 ||
      rgbMaxDiffByIndex(gray, rowOff + x1, rowOff + x1 + 1) >= 14 ||
      (x1 + 2 < width && rgbMaxDiffByIndex(gray, rowOff + x1, rowOff + x1 + 2) >= 16);
    return leftOk && rightOk;
  };

  let newY0 = y0;
  while (newY0 - y0 < maxTrim && newY0 < y1 && !bothWallsActive(newY0)) {
    newY0 += 1;
  }

  let newY1 = y1;
  while (y1 - newY1 < maxTrim && newY1 > newY0 && !bothWallsActive(newY1)) {
    newY1 -= 1;
  }

  if (newY0 === y0 && newY1 === y1) return null;
  if (newY1 - newY0 + 1 < minHeightPx) return null;
  return { x0, x1, y0: newY0, y1: newY1 };
}

/**
 * Full-frame vertical chess evaluation bar detector.
 * Detects single-board and multi-board (e.g. dual / quad) vertical eval bars, supporting
 * both bimodal splits and 100% solid white/dark winning bars with zero board encroachment.
 */
export function detectEvalBars(
  frame: FrameBuffer,
  options?: DetectEvalBarsOptions,
): EvalBarDetection[] {
  if (
    frame.width < 64 ||
    frame.height < 64 ||
    frame.data.length < frame.width * frame.height * 4
  ) {
    return [];
  }

  const minHeightFrac = clamp(options?.minHeightFrac ?? 0.20, 0.10, 0.90);
  const defaultMaxWidthFrac = frame.height > frame.width ? 0.08 : 0.05;
  const maxWidthFrac = clamp(options?.maxWidthFrac ?? defaultMaxWidthFrac, 0.015, 0.12);
  const minConfidence = clamp(options?.minConfidence ?? 0.58, 0.1, 0.99);
  const maxDetections = Math.max(1, Math.round(options?.maxDetections ?? 6));
  const outerBleedNorm = clamp(options?.outerBleedNorm ?? DEFAULT_CV_OUTER_BLEED_NORM, 0, 0.004);
  const minorBleedNorm = clamp(options?.minorBleedNorm ?? DEFAULT_MINOR_BLEED_NORM, 0, 0.002);

  const gray = extractGrayFrame(frame);
  const minHeightPx = Math.max(40, Math.floor(frame.height * minHeightFrac));
  const maxWidthPx = Math.max(4, Math.ceil(frame.width * maxWidthFrac));

  const proposals = proposeVerticalBarStrips(gray, minHeightPx, maxWidthPx);
  if (proposals.length === 0) return [];

  const candidates: RawCandidate[] = [];
  for (const prop of proposals) {
    let evaluated = evaluateBarCandidate(gray, prop);
    if (!evaluated) {
      const trimmed = trimMergedHeaderFooterCaps(gray, prop, minHeightPx);
      if (trimmed) {
        evaluated = evaluateBarCandidate(gray, trimmed);
      }
    }
    if (evaluated && evaluated.confidence >= minConfidence) {
      candidates.push(evaluated);
    }
  }

  if (candidates.length === 0) return [];

  candidates.sort((a, b) => b.rankScore - a.rankScore);

  // Enforce strict 0-1 eval bar per owning detected board: group accepted candidates by their
  // owning board and keep only the single highest-scoring candidate per board.
  const bestPerBoard: RawCandidate[] = [];
  for (const cand of candidates) {
    if (bestPerBoard.some((existing) => isSameDetectedBoard(cand.board, existing.board))) {
      continue;
    }
    bestPerBoard.push(cand);
  }

  const kept: RawCandidate[] = [];
  const detections: EvalBarDetection[] = [];

  for (const cand of bestPerBoard) {
    const boardEdgeExact =
      cand.board.side === "right" ? cand.board.boardLeftExact : cand.board.boardRightExact;
    const rect = finalizeBarRect(
      frame.width,
      frame.height,
      cand.leftExact,
      cand.topExact,
      cand.rightExact,
      cand.bottomExact,
      cand.board.side,
      boardEdgeExact,
      outerBleedNorm,
      minorBleedNorm,
      cand.topCapClean,
      cand.bottomCapClean,
    );
    if (!rect) continue;

    let conflictsWithExisting = false;
    for (let k = 0; k < kept.length; k++) {
      const prev = kept[k]!;
      const prevRect = detections[k]!.rect;

      const barIou = computeRectIou(rect, prevRect);
      if (
        barIou > 0.20 ||
        isSameDetectedBoard(cand.board, prev.board) ||
        areEvalBarsHorizontallyProximate(rect, prevRect)
      ) {
        conflictsWithExisting = true;
        break;
      }
    }

    if (conflictsWithExisting) continue;

    kept.push(cand);
    detections.push({
      rect,
      confidence: round4(cand.confidence),
      boardSide: cand.board.side,
      kind: cand.photo.kind as EvalBarKind,
      ...(cand.board.boardRect ? { boardRect: cand.board.boardRect } : {}),
    });

    if (detections.length >= maxDetections) break;
  }

  return detections;
}

/** Candidate ROI input for batch verification against a single shared GrayFrame. */
export interface EvalRoiCandidate {
  readonly rect: NormalizedRect;
  readonly boardSide?: BoardSide;
}

const ROI_JITTER_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [1, 0],
  [0, -1],
  [1, -1],
  [-1, 0],
  [0, 1],
  [-1, 1],
];

function verifyEvalRoiOnGray(
  gray: GrayFrame,
  rect: NormalizedRect,
  boardSide: BoardSide | undefined,
  minConfidence: number,
  outerBleedNorm: number,
  minorBleedNorm: number,
): VerifyEvalRoiResult {
  const normalized = normalizeRect(rect);
  if (!normalized) {
    return { present: false, confidence: 0 };
  }

  const px = projectNormalizedRectToFrameRect(normalized, gray.width, gray.height);
  if (!px || px.width < 2 || px.height < 36) {
    return { present: false, confidence: 0 };
  }

  const baseX0 = px.x;
  const baseX1 = Math.min(gray.width - 1, px.x + px.width - 1);
  const baseY0 = px.y;
  const baseY1 = Math.min(gray.height - 1, px.y + px.height - 1);

  let best: RawCandidate | null = null;
  for (const [dx0, dx1] of ROI_JITTER_OFFSETS) {
    const cx0 = clamp(baseX0 + dx0, 0, gray.width - 2);
    const cx1 = clamp(baseX1 + dx1, cx0 + 1, gray.width - 1);
    const span: BarPixelSpan = { x0: cx0, x1: cx1, y0: baseY0, y1: baseY1 };
    let cand = evaluateBarCandidate(gray, span, boardSide);
    if (!cand) {
      const trimmed = trimMergedHeaderFooterCaps(gray, span, 40);
      if (trimmed) {
        cand = evaluateBarCandidate(gray, trimmed, boardSide);
      }
    }
    if (cand && cand.rankScore > (best?.rankScore ?? -1)) {
      best = cand;
    }
  }

  if (!best || best.confidence < minConfidence) {
    return {
      present: false,
      confidence: best ? round4(best.confidence) : 0,
    };
  }

  const boardEdgeExact =
    best.board.side === "right" ? best.board.boardLeftExact : best.board.boardRightExact;
  const refinedRect = finalizeBarRect(
    gray.width,
    gray.height,
    best.leftExact,
    best.topExact,
    best.rightExact,
    best.bottomExact,
    best.board.side,
    boardEdgeExact,
    outerBleedNorm,
    minorBleedNorm,
    best.topCapClean,
    best.bottomCapClean,
  );

  if (!refinedRect) {
    return { present: false, confidence: 0 };
  }

  return {
    present: true,
    confidence: round4(best.confidence),
    refinedRect,
    boardSide: best.board.side,
    kind: best.photo.kind as EvalBarKind,
    ...(best.board.boardRect ? { boardRect: best.board.boardRect } : {}),
  };
}

/**
 * Targeted ROI verifier for Stage 4 bundled/cached/user presets.
 * Inspects only the candidate rectangle (with tiny ±1 px horizontal jitter tolerance) and its
 * adjacent chessboard strip so camera cuts and stale layouts stay cleanly uncovered.
 */
export function verifyEvalRoi(
  frame: FrameBuffer,
  rect: NormalizedRect,
  boardSide?: BoardSide,
  options?: VerifyEvalRoiOptions,
): VerifyEvalRoiResult {
  if (
    frame.width < 64 ||
    frame.height < 64 ||
    frame.data.length < frame.width * frame.height * 4
  ) {
    return { present: false, confidence: 0 };
  }

  const minConfidence = clamp(options?.minConfidence ?? 0.55, 0.1, 0.99);
  const outerBleedNorm = clamp(options?.outerBleedNorm ?? DEFAULT_CV_OUTER_BLEED_NORM, 0, 0.004);
  const minorBleedNorm = clamp(options?.minorBleedNorm ?? DEFAULT_MINOR_BLEED_NORM, 0, 0.002);
  const gray = extractGrayFrame(frame);
  return verifyEvalRoiOnGray(gray, rect, boardSide, minConfidence, outerBleedNorm, minorBleedNorm);
}

/**
 * Batch targeted ROI verifier that extracts GrayFrame once across all candidate ROIs
 * (fast-path priority verification for manual verified masks, cached ROIs, and bundled variants).
 */
export function verifyEvalRois(
  frame: FrameBuffer,
  candidates: readonly EvalRoiCandidate[],
  options?: VerifyEvalRoiOptions,
): VerifyEvalRoiResult[] {
  if (candidates.length === 0) return [];
  if (
    frame.width < 64 ||
    frame.height < 64 ||
    frame.data.length < frame.width * frame.height * 4
  ) {
    return candidates.map(() => ({ present: false, confidence: 0 }));
  }

  const minConfidence = clamp(options?.minConfidence ?? 0.55, 0.1, 0.99);
  const outerBleedNorm = clamp(options?.outerBleedNorm ?? DEFAULT_CV_OUTER_BLEED_NORM, 0, 0.004);
  const minorBleedNorm = clamp(options?.minorBleedNorm ?? DEFAULT_MINOR_BLEED_NORM, 0, 0.002);
  const gray = extractGrayFrame(frame);

  return candidates.map((cand) =>
    verifyEvalRoiOnGray(
      gray,
      cand.rect,
      cand.boardSide,
      minConfidence,
      outerBleedNorm,
      minorBleedNorm,
    ),
  );
}
