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
import { DEFAULT_MINOR_BLEED_NORM, DEFAULT_OUTER_BLEED_NORM } from "../sampling/snap-expand.js";
import type { FrameBuffer, NormalizedRect } from "../types.js";
import {
  type AdjacentBoardMatch,
  type BarPixelSpan,
  type BoardSide,
  verifyAdjacentChessboard,
} from "./chessboard.js";
import {
  classifyVerticalBarProfile,
  computeHorizontalFlatRunWidths,
  computeSharpVerticalStep,
  computeVerticalWallContrast,
  extractGrayFrame,
  type GrayFrame,
  medianFilter1D5,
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
  photo: VerticalBarPhotometry;
  board: AdjacentBoardMatch;
  confidence: number;
  rankScore: number;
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

function computePixelBoxIou(
  ax0: number,
  ay0: number,
  ax1: number,
  ay1: number,
  bx0: number,
  by0: number,
  bx1: number,
  by1: number,
): number {
  const ix0 = Math.max(ax0, bx0);
  const iy0 = Math.max(ay0, by0);
  const ix1 = Math.min(ax1, bx1);
  const iy1 = Math.min(ay1, by1);
  const iw = Math.max(0, ix1 - ix0 + 1);
  const ih = Math.max(0, iy1 - iy0 + 1);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(1, (ax1 - ax0 + 1) * (ay1 - ay0 + 1));
  const areaB = Math.max(1, (bx1 - bx0 + 1) * (by1 - by0 + 1));
  return inter / (areaA + areaB - inter);
}

/**
 * Convert half-open sub-pixel bar bounds `[leftExact, rightExact) x [topExact, bottomExact)`
 * to a 4-decimal NormalizedRect using asymmetric, board-aware, zero-board-bleed padding.
 */
function finalizeBarRect(
  frameWidth: number,
  frameHeight: number,
  leftExact: number,
  topExact: number,
  rightExact: number,
  bottomExact: number,
  boardSide: BoardSide,
  outerBleedNorm: number,
  minorBleedNorm: number,
): NormalizedRect | null {
  const leftIsBoard = boardSide === "left";
  const rightIsBoard = boardSide === "right";

  const leftBleed = leftIsBoard ? 0 : outerBleedNorm;
  const rightBleed = rightIsBoard ? 0 : outerBleedNorm;

  const rawX1 = clamp(leftExact / frameWidth - leftBleed, 0, 1);
  const rawX2 = clamp(rightExact / frameWidth + rightBleed, 0, 1);
  const rawY1 = clamp(topExact / frameHeight - minorBleedNorm, 0, 1);
  const rawY2 = clamp(bottomExact / frameHeight + minorBleedNorm, 0, 1);

  // Strictly round board-facing edge inward so masks NEVER encroach onto flush board squares.
  const nx1 = leftIsBoard ? ceil4(rawX1) : round4(rawX1);
  const nx2 = rightIsBoard ? floor4(rawX2) : round4(rawX2);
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
    if (narrowRows < Math.floor(minHeightPx * 0.5)) {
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

interface RefinedBarBounds extends BarPixelSpan {
  leftExact: number;
  rightExact: number;
  topExact: number;
  bottomExact: number;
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
    const minBoundary = Math.max(x0 + 2, x1 + 1 - 2);
    const maxBoundary = Math.min(Math.round(board.boardLeftExact), x1 + 1 + 2);
    if (board.gapPx === 0 && Math.abs(x1 + 1 - board.boardLeftExact) <= 1.25) {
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
      rightExact = Math.min(board.boardLeftExact, snappedBoundary);
      x1 = Math.min(maxAllowedX1, Math.floor(rightExact) - 1);
    } else {
      x1 = maxAllowedX1;
      rightExact = board.boardLeftExact;
    }

    const minLeft = Math.max(0, x0 - 2, x1 - maxBarW + 1);
    const maxLeft = Math.min(x1 - 1, x0 + 2);
    if (minLeft <= maxLeft) {
      x0 = snapOuterEdgeToPeakGradient(gray, x0, minLeft, maxLeft, snapY0, snapY1);
    }
    leftExact = x0;
  } else {
    const minAllowedX0 = Math.min(width - 1, Math.ceil(board.boardRightExact));
    const minBoundary = Math.max(Math.round(board.boardRightExact), x0 - 2);
    const maxBoundary = Math.min(x1 - 1, x0 + 2);
    if (board.gapPx === 0 && Math.abs(x0 - board.boardRightExact) <= 1.25) {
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
      leftExact = Math.max(board.boardRightExact, snappedBoundary);
      x0 = Math.max(minAllowedX0, Math.ceil(leftExact));
    } else {
      x0 = minAllowedX0;
      leftExact = board.boardRightExact;
    }

    const minRightBoundary = Math.max(x0 + 2, x1 + 1 - 2);
    const maxRightBoundary = Math.min(width, x1 + 1 + 2, x0 + maxBarW);
    if (minRightBoundary <= maxRightBoundary) {
      const snappedBoundary = snapOuterEdgeToPeakGradient(
        gray,
        x1 + 1,
        minRightBoundary,
        maxRightBoundary,
        snapY0,
        snapY1,
      );
      x1 = Math.min(width - 1, snappedBoundary - 1);
    }
    rightExact = x1 + 1;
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
  } else {
    topExact = Math.max(board.boardTopExact, bar.y0);
    bottomExact = Math.min(board.boardBottomExact, bar.y1 + 1);
  }

  const y0 = clamp(Math.round(topExact), 0, height - 1);
  const y1 = clamp(Math.round(bottomExact) - 1, y0, height - 1);

  return {
    x0,
    x1,
    y0,
    y1,
    leftExact: clamp(leftExact, 0, width - 1),
    rightExact: clamp(rightExact, leftExact + 1, width),
    topExact: clamp(topExact, 0, height - 1),
    bottomExact: clamp(bottomExact, topExact + 1, height),
  };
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

    if (bestHalfActive < 0.78 || bestHalfMean < 24 || outerWall.activeFrac < 0.42) {
      return { ok: false, outerWall };
    }
    return { ok: true, outerWall };
  }

  if (outerWall.activeFrac < 0.72 || outerWall.meanDiff < 24) {
    return { ok: false, outerWall };
  }
  return { ok: true, outerWall };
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
  if (
    Math.max(preLeftWall.activeFrac, preRightWall.activeFrac) < 0.42 ||
    Math.min(preLeftWall.activeFrac, preRightWall.activeFrac) < 0.25
  ) {
    return null;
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
  const maxWidthFrac = clamp(options?.maxWidthFrac ?? 0.05, 0.015, 0.12);
  const minConfidence = clamp(options?.minConfidence ?? 0.58, 0.1, 0.99);
  const maxDetections = Math.max(1, Math.round(options?.maxDetections ?? 6));
  const outerBleedNorm = clamp(options?.outerBleedNorm ?? DEFAULT_OUTER_BLEED_NORM, 0, 0.004);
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

  const kept: RawCandidate[] = [];
  const detections: EvalBarDetection[] = [];

  for (const cand of candidates) {
    const rect = finalizeBarRect(
      frame.width,
      frame.height,
      cand.leftExact,
      cand.topExact,
      cand.rightExact,
      cand.bottomExact,
      cand.board.side,
      outerBleedNorm,
      minorBleedNorm,
    );
    if (!rect) continue;

    let overlapsExisting = false;
    for (let k = 0; k < kept.length; k++) {
      const prev = kept[k]!;
      const prevRect = detections[k]!.rect;

      const barIou = computeRectIou(rect, prevRect);
      const boardIou = computePixelBoxIou(
        cand.board.boardX0,
        cand.board.boardY0,
        cand.board.boardX1,
        cand.board.boardY1,
        prev.board.boardX0,
        prev.board.boardY0,
        prev.board.boardX1,
        prev.board.boardY1,
      );

      if (barIou > 0.20 || boardIou > 0.35) {
        overlapsExisting = true;
        break;
      }
    }

    if (overlapsExisting) continue;

    kept.push(cand);
    detections.push({
      rect,
      confidence: round4(cand.confidence),
      boardSide: cand.board.side,
      kind: cand.photo.kind as EvalBarKind,
    });

    if (detections.length >= maxDetections) break;
  }

  return detections;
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

  const normalized = normalizeRect(rect);
  if (!normalized) {
    return { present: false, confidence: 0 };
  }

  const px = projectNormalizedRectToFrameRect(normalized, frame.width, frame.height);
  if (!px || px.width < 2 || px.height < 36) {
    return { present: false, confidence: 0 };
  }

  const minConfidence = clamp(options?.minConfidence ?? 0.55, 0.1, 0.99);
  const outerBleedNorm = clamp(options?.outerBleedNorm ?? DEFAULT_OUTER_BLEED_NORM, 0, 0.004);
  const minorBleedNorm = clamp(options?.minorBleedNorm ?? DEFAULT_MINOR_BLEED_NORM, 0, 0.002);

  const gray = extractGrayFrame(frame);

  const baseX0 = px.x;
  const baseX1 = Math.min(frame.width - 1, px.x + px.width - 1);
  const baseY0 = px.y;
  const baseY1 = Math.min(frame.height - 1, px.y + px.height - 1);

  const offsets: Array<[number, number]> = [
    [0, 0],
    [1, 0],
    [0, -1],
    [1, -1],
    [-1, 0],
    [0, 1],
    [-1, 1],
  ];

  let best: RawCandidate | null = null;
  for (const [dx0, dx1] of offsets) {
    const cx0 = clamp(baseX0 + dx0, 0, frame.width - 2);
    const cx1 = clamp(baseX1 + dx1, cx0 + 1, frame.width - 1);
    const cand = evaluateBarCandidate(
      gray,
      { x0: cx0, x1: cx1, y0: baseY0, y1: baseY1 },
      boardSide,
    );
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

  const refinedRect = finalizeBarRect(
    frame.width,
    frame.height,
    best.leftExact,
    best.topExact,
    best.rightExact,
    best.bottomExact,
    best.board.side,
    outerBleedNorm,
    minorBleedNorm,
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
  };
}
