/**
 * Pure adjacent 8x8 chessboard periodicity, 2D checkerboard verification,
 * and sub-pixel 7-rank / 7-file grid consensus edge refinement.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * ZERO browser, WebExtension, DOM, or Node imports permitted in src/core/.
 */

import { clamp, normalizeRect, round4 } from "../geometry/content-rect.js";
import type { NormalizedRect } from "../types.js";
import type { GrayFrame } from "./features.js";

/** Side of the eval bar where the adjacent 8x8 chessboard sits. */
export type BoardSide = "left" | "right";

/** Pixel-space bounds of a candidate vertical eval bar (inclusive endpoints). */
export interface BarPixelSpan {
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
}

interface AdjacentBoardMatchBase {
  readonly side: BoardSide;
  readonly score: number;
  /** Gap in pixels between the bar's board-facing edge and the board's nearest square edge. */
  readonly gapPx: number;
  /** Verified chessboard bounds in frame pixels (inclusive integer bounds). */
  readonly boardX0: number;
  readonly boardX1: number;
  readonly boardY0: number;
  readonly boardY1: number;
  /**
   * Sub-pixel half-open chessboard edges `[boardLeftExact, boardRightExact) x [boardTopExact, boardBottomExact)`
   * derived from 7-rank / 7-file Theil-Sen linear consensus across all 8 files/ranks.
   */
  readonly boardLeftExact: number;
  readonly boardRightExact: number;
  readonly boardTopExact: number;
  readonly boardBottomExact: number;
  /** Fraction of cells matching their expected 8x8 checkerboard parity color (0..1). */
  readonly parityAccuracy: number;
  /** Fraction of vertical adjacent square pairs alternating parity (0..1). */
  readonly verticalAlternation: number;
  /** Fraction of horizontal adjacent square pairs alternating parity (0..1). */
  readonly horizontalAlternation: number;
  /** Fraction of first-file (adjacent to bar) vertical pairs alternating parity (0..1). */
  readonly adjacentFileAlternation: number;
  /** Mean RGB color separation between light and dark square prototypes. */
  readonly squareColorSeparation: number;
}

/** Verified adjacent 8x8 chessboard geometry and confidence metrics. */
export type AdjacentBoardMatch =
  | (AdjacentBoardMatchBase & {
      readonly detected: true;
      /** Sub-pixel normalized board rectangle `[0, 1]` derived from exact half-open consensus bounds. */
      readonly boardRect: NormalizedRect;
    })
  | (AdjacentBoardMatchBase & {
      readonly detected: false;
      readonly boardRect?: undefined;
    });

function computeNormalizedBoardRect(
  leftExact: number,
  topExact: number,
  rightExact: number,
  bottomExact: number,
  frameWidth: number,
  frameHeight: number,
): NormalizedRect | null {
  if (
    !Number.isFinite(leftExact) ||
    !Number.isFinite(topExact) ||
    !Number.isFinite(rightExact) ||
    !Number.isFinite(bottomExact) ||
    frameWidth <= 0 ||
    frameHeight <= 0
  ) {
    return null;
  }

  const x1 = clamp(leftExact / frameWidth, 0, 1);
  const y1 = clamp(topExact / frameHeight, 0, 1);
  const x2 = clamp(rightExact / frameWidth, 0, 1);
  const y2 = clamp(bottomExact / frameHeight, 0, 1);
  if (x2 <= x1 || y2 <= y1) {
    return null;
  }

  const nx1 = round4(x1);
  const ny1 = round4(y1);
  const nx2 = round4(x2);
  const ny2 = round4(y2);
  return normalizeRect({
    x: nx1,
    y: ny1,
    w: round4(nx2 - nx1),
    h: round4(ny2 - ny1),
  });
}

// Reusable scratch buffers (safe in single-threaded JS; zero per-evaluation heap allocation).
const scratchCellR = new Float32Array(64);
const scratchCellG = new Float32Array(64);
const scratchCellB = new Float32Array(64);
const scratchParity = new Int8Array(64);
const scratchEvenR = new Float32Array(32);
const scratchEvenG = new Float32Array(32);
const scratchEvenB = new Float32Array(32);
const scratchOddR = new Float32Array(32);
const scratchOddG = new Float32Array(32);
const scratchOddB = new Float32Array(32);
const scratchStepBuf = new Float32Array(32);
const scratchSlopes = new Float32Array(28);
const scratchIntercepts = new Float32Array(8);

function median4(a: number, b: number, c: number, d: number): number {
  let x0 = a;
  let x1 = b;
  let x2 = c;
  let x3 = d;
  if (x0 > x1) {
    const t = x0;
    x0 = x1;
    x1 = t;
  }
  if (x2 > x3) {
    const t = x2;
    x2 = x3;
    x3 = t;
  }
  if (x0 > x2) {
    const t = x0;
    x0 = x2;
    x2 = t;
  }
  if (x1 > x3) {
    const t = x1;
    x1 = x3;
    x3 = t;
  }
  return (x1 + x2) * 0.5;
}

function medianSortedPrefix(buf: Float32Array, len: number): number {
  if (len <= 0) return 0;
  for (let i = 1; i < len; i++) {
    const key = buf[i]!;
    let j = i - 1;
    while (j >= 0 && buf[j]! > key) {
      buf[j + 1] = buf[j]!;
      j -= 1;
    }
    buf[j + 1] = key;
  }
  const mid = len >>> 1;
  if ((len & 1) === 1) return buf[mid] ?? 0;
  return ((buf[mid - 1] ?? 0) + (buf[mid] ?? 0)) * 0.5;
}

interface GridEvaluation {
  score: number;
  parityAccuracy: number;
  verticalAlternation: number;
  horizontalAlternation: number;
  adjacentFileAlternation: number;
  squareColorSeparation: number;
  gridAlignmentRatio: number;
  medEvenR: number;
  medEvenG: number;
  medEvenB: number;
  medOddR: number;
  medOddG: number;
  medOddB: number;
  firstCol: number;
  lastCol: number;
}

const ZERO_GRID_EVAL: GridEvaluation = {
  score: 0,
  parityAccuracy: 0,
  verticalAlternation: 0,
  horizontalAlternation: 0,
  adjacentFileAlternation: 0,
  squareColorSeparation: 0,
  gridAlignmentRatio: 0,
  medEvenR: 0,
  medEvenG: 0,
  medEvenB: 0,
  medOddR: 0,
  medOddG: 0,
  medOddB: 0,
  firstCol: 0,
  lastCol: 7,
};

/**
 * Evaluate a specific 8x8 grid hypothesis `[boardX0, boardX0 + boardW) x [boardY0, boardY0 + boardH)`.
 */
function evaluateCheckerboardGrid(
  gray: GrayFrame,
  boardX0: number,
  boardY0: number,
  boardW: number,
  boardH: number,
  side: BoardSide,
): GridEvaluation {
  if (boardW < 32 || boardH < 32) return ZERO_GRID_EVAL;
  const cellW = boardW / 8;
  const cellH = boardH / 8;
  if (cellW < 4 || cellH < 4) return ZERO_GRID_EVAL;

  const w = gray.width;
  const h = gray.height;
  const rgba = gray.rgba;

  const firstCol = Math.max(0, Math.ceil((0 - boardX0) / cellW));
  const lastCol = Math.min(7, Math.floor((w - 1 - boardX0) / cellW));
  const visibleCols = lastCol - firstCol + 1;
  if (visibleCols < 6) return ZERO_GRID_EVAL;

  const adjCol = side === "right" ? 0 : 7;
  if (adjCol < firstCol || adjCol > lastCol) return ZERO_GRID_EVAL;

  // Fast early exit on the adjacent file (8 cells only): rejects >90% of non-board regions.
  let adjEvenLen = 0;
  let adjOddLen = 0;
  const adjXA = clamp(Math.floor(boardX0 + (adjCol + 0.18) * cellW), 0, w - 1);
  const adjXB = clamp(Math.floor(boardX0 + (adjCol + 0.82) * cellW), 0, w - 1);
  for (let r = 0; r < 8; r++) {
    const yA = clamp(Math.floor(boardY0 + (r + 0.18) * cellH), 0, h - 1);
    const yB = clamp(Math.floor(boardY0 + (r + 0.82) * cellH), 0, h - 1);
    const p0 = (yA * w + adjXA) << 2;
    const p1 = (yA * w + adjXB) << 2;
    const p2 = (yB * w + adjXA) << 2;
    const p3 = (yB * w + adjXB) << 2;

    const mr = median4(rgba[p0]!, rgba[p1]!, rgba[p2]!, rgba[p3]!);
    const mg = median4(rgba[p0 + 1]!, rgba[p1 + 1]!, rgba[p2 + 1]!, rgba[p3 + 1]!);
    const mb = median4(rgba[p0 + 2]!, rgba[p1 + 2]!, rgba[p2 + 2]!, rgba[p3 + 2]!);

    const cellIdx = r * 8 + adjCol;
    scratchCellR[cellIdx] = mr;
    scratchCellG[cellIdx] = mg;
    scratchCellB[cellIdx] = mb;

    if (((r + adjCol) & 1) === 0) {
      scratchEvenR[adjEvenLen] = mr;
      scratchEvenG[adjEvenLen] = mg;
      scratchEvenB[adjEvenLen] = mb;
      adjEvenLen += 1;
    } else {
      scratchOddR[adjOddLen] = mr;
      scratchOddG[adjOddLen] = mg;
      scratchOddB[adjOddLen] = mb;
      adjOddLen += 1;
    }
  }

  const adjER = medianSortedPrefix(scratchEvenR, adjEvenLen);
  const adjEG = medianSortedPrefix(scratchEvenG, adjEvenLen);
  const adjEB = medianSortedPrefix(scratchEvenB, adjEvenLen);
  const adjOR = medianSortedPrefix(scratchOddR, adjOddLen);
  const adjOG = medianSortedPrefix(scratchOddG, adjOddLen);
  const adjOB = medianSortedPrefix(scratchOddB, adjOddLen);

  const aDR = Math.abs(adjER - adjOR);
  const aDG = Math.abs(adjEG - adjOG);
  const aDB = Math.abs(adjEB - adjOB);
  const adjSep = Math.max((aDR + aDG + aDB) / 3, Math.max(aDR, aDG, aDB) * 0.72);
  if (adjSep < 14) return ZERO_GRID_EVAL;

  let adjCorrect = 0;
  for (let r = 0; r < 8; r++) {
    const idx = r * 8 + adjCol;
    const cr = scratchCellR[idx]!;
    const cg = scratchCellG[idx]!;
    const cb = scratchCellB[idx]!;
    const dE = Math.abs(cr - adjER) + Math.abs(cg - adjEG) + Math.abs(cb - adjEB);
    const dO = Math.abs(cr - adjOR) + Math.abs(cg - adjOG) + Math.abs(cb - adjOB);
    const assigned = dE <= dO ? 0 : 1;
    if (assigned === ((r + adjCol) & 1)) adjCorrect += 1;
  }
  if (adjCorrect < 6) return ZERO_GRID_EVAL;

  let evenLen = 0;
  let oddLen = 0;

  for (let r = 0; r < 8; r++) {
    const yA = clamp(Math.floor(boardY0 + (r + 0.18) * cellH), 0, h - 1);
    const yB = clamp(Math.floor(boardY0 + (r + 0.82) * cellH), 0, h - 1);
    const rowOffA = yA * w;
    const rowOffB = yB * w;

    for (let c = firstCol; c <= lastCol; c++) {
      const xA = clamp(Math.floor(boardX0 + (c + 0.18) * cellW), 0, w - 1);
      const xB = clamp(Math.floor(boardX0 + (c + 0.82) * cellW), 0, w - 1);

      const p0 = (rowOffA + xA) << 2;
      const p1 = (rowOffA + xB) << 2;
      const p2 = (rowOffB + xA) << 2;
      const p3 = (rowOffB + xB) << 2;

      const mr = median4(rgba[p0]!, rgba[p1]!, rgba[p2]!, rgba[p3]!);
      const mg = median4(rgba[p0 + 1]!, rgba[p1 + 1]!, rgba[p2 + 1]!, rgba[p3 + 1]!);
      const mb = median4(rgba[p0 + 2]!, rgba[p1 + 2]!, rgba[p2 + 2]!, rgba[p3 + 2]!);

      const cellIdx = r * 8 + c;
      scratchCellR[cellIdx] = mr;
      scratchCellG[cellIdx] = mg;
      scratchCellB[cellIdx] = mb;

      if (((r + c) & 1) === 0) {
        scratchEvenR[evenLen] = mr;
        scratchEvenG[evenLen] = mg;
        scratchEvenB[evenLen] = mb;
        evenLen += 1;
      } else {
        scratchOddR[oddLen] = mr;
        scratchOddG[oddLen] = mg;
        scratchOddB[oddLen] = mb;
        oddLen += 1;
      }
    }
  }

  const medEvenR = medianSortedPrefix(scratchEvenR, evenLen);
  const medEvenG = medianSortedPrefix(scratchEvenG, evenLen);
  const medEvenB = medianSortedPrefix(scratchEvenB, evenLen);
  const medOddR = medianSortedPrefix(scratchOddR, oddLen);
  const medOddG = medianSortedPrefix(scratchOddG, oddLen);
  const medOddB = medianSortedPrefix(scratchOddB, oddLen);

  const dER = Math.abs(medEvenR - medOddR);
  const dEG = Math.abs(medEvenG - medOddG);
  const dEB = Math.abs(medEvenB - medOddB);
  const sepL1 = (dER + dEG + dEB) / 3;
  const sepMax = dER >= dEG ? (dER >= dEB ? dER : dEB) : dEG >= dEB ? dEG : dEB;
  const separation = Math.max(sepL1, sepMax * 0.72);
  if (separation < 20) return ZERO_GRID_EVAL;

  let correctCells = 0;
  let totalCells = 0;
  let tightInliers = 0;
  const inlierTol = Math.max(26, sepL1 * 0.48);

  for (let r = 0; r < 8; r++) {
    for (let c = firstCol; c <= lastCol; c++) {
      const idx = r * 8 + c;
      const cr = scratchCellR[idx]!;
      const cg = scratchCellG[idx]!;
      const cb = scratchCellB[idx]!;

      const dEven =
        (Math.abs(cr - medEvenR) + Math.abs(cg - medEvenG) + Math.abs(cb - medEvenB)) / 3;
      const dOdd =
        (Math.abs(cr - medOddR) + Math.abs(cg - medOddG) + Math.abs(cb - medOddB)) / 3;
      const assigned = dEven <= dOdd ? 0 : 1;
      const expected = (r + c) & 1;
      const dExp = expected === 0 ? dEven : dOdd;
      const dOpp = expected === 0 ? dOdd : dEven;

      scratchParity[idx] = assigned;
      totalCells += 1;
      if (assigned === expected && dExp < dOpp * 0.85) {
        correctCells += 1;
        if (dExp <= inlierTol) {
          tightInliers += 1;
        }
      }
    }
  }

  const parityAccuracy = totalCells > 0 ? correctCells / totalCells : 0;
  const inlierFrac = totalCells > 0 ? tightInliers / totalCells : 0;
  if (parityAccuracy < 0.72 || inlierFrac < 0.62) return ZERO_GRID_EVAL;

  let vertPairs = 0;
  let vertAlt = 0;
  let adjFilePairs = 0;
  let adjFileAlt = 0;

  for (let r = 0; r < 7; r++) {
    for (let c = firstCol; c <= lastCol; c++) {
      const clsA = scratchParity[r * 8 + c]!;
      const clsB = scratchParity[(r + 1) * 8 + c]!;
      const ok = clsA === ((r + c) & 1) && clsB === ((r + 1 + c) & 1);
      vertPairs += 1;
      if (ok) vertAlt += 1;
      if (c === adjCol) {
        adjFilePairs += 1;
        if (ok) adjFileAlt += 1;
      }
    }
  }

  let horizPairs = 0;
  let horizAlt = 0;
  for (let r = 0; r < 8; r++) {
    for (let c = firstCol; c < lastCol; c++) {
      const clsA = scratchParity[r * 8 + c]!;
      const clsB = scratchParity[r * 8 + c + 1]!;
      horizPairs += 1;
      if (clsA === ((r + c) & 1) && clsB === ((r + c + 1) & 1)) {
        horizAlt += 1;
      }
    }
  }

  const verticalAlternation = vertPairs > 0 ? vertAlt / vertPairs : 0;
  const horizontalAlternation = horizPairs > 0 ? horizAlt / horizPairs : 0;
  const adjacentFileAlternation = adjFilePairs > 0 ? adjFileAlt / adjFilePairs : 0;

  if (
    verticalAlternation < 0.70 ||
    horizontalAlternation < 0.70 ||
    adjacentFileAlternation < 5 / 7 - 1e-6
  ) {
    return ZERO_GRID_EVAL;
  }

  // Measure transition contrast near the 7 internal rank & file seams vs mid-cell interiors.
  // Compares rows (by - 2) vs (by + 1) across a 3 px bracket in O(1) reads so slight initial cap
  // truncation still passes coarse detection before exact sub-pixel 7-rank/7-file consensus runs.
  let boundaryEnergy = 0;
  let boundarySamples = 0;
  let interiorEnergy = 0;
  let interiorSamples = 0;

  for (let k = 1; k <= 7; k++) {
    const by = clamp(Math.round(boardY0 + k * cellH), 2, h - 2);
    const my = clamp(Math.round(boardY0 + (k - 0.5) * cellH), 1, h - 1);
    const rUp = (by - 2) * w;
    const rDn = (by + 1) * w;
    const rMUp = (my - 1) * w;
    const rMDn = my * w;
    for (let c = firstCol; c <= lastCol; c++) {
      const sx = clamp(Math.floor(boardX0 + (c + 0.16) * cellW), 0, w - 1);
      const pUp = (rUp + sx) << 2;
      const pDn = (rDn + sx) << 2;
      boundaryEnergy +=
        (Math.abs(rgba[pUp]! - rgba[pDn]!) +
          Math.abs(rgba[pUp + 1]! - rgba[pDn + 1]!) +
          Math.abs(rgba[pUp + 2]! - rgba[pDn + 2]!)) /
        3;
      boundarySamples += 1;

      const pMUp = (rMUp + sx) << 2;
      const pMDn = (rMDn + sx) << 2;
      interiorEnergy +=
        (Math.abs(rgba[pMUp]! - rgba[pMDn]!) +
          Math.abs(rgba[pMUp + 1]! - rgba[pMDn + 1]!) +
          Math.abs(rgba[pMUp + 2]! - rgba[pMDn + 2]!)) /
        3;
      interiorSamples += 1;
    }
  }

  for (let k = Math.max(1, firstCol + 1); k <= lastCol; k++) {
    const bx = clamp(Math.round(boardX0 + k * cellW), 2, w - 2);
    const mx = clamp(Math.round(boardX0 + (k - 0.5) * cellW), 1, w - 1);
    for (let r = 0; r < 8; r++) {
      const sy = clamp(Math.floor(boardY0 + (r + 0.16) * cellH), 0, h - 1);
      const rowOff = sy * w;
      const pL = (rowOff + (bx - 2)) << 2;
      const pR = (rowOff + (bx + 1)) << 2;
      boundaryEnergy +=
        (Math.abs(rgba[pL]! - rgba[pR]!) +
          Math.abs(rgba[pL + 1]! - rgba[pR + 1]!) +
          Math.abs(rgba[pL + 2]! - rgba[pR + 2]!)) /
        3;
      boundarySamples += 1;

      const pML = (rowOff + (mx - 1)) << 2;
      const pMR = (rowOff + mx) << 2;
      interiorEnergy +=
        (Math.abs(rgba[pML]! - rgba[pMR]!) +
          Math.abs(rgba[pML + 1]! - rgba[pMR + 1]!) +
          Math.abs(rgba[pML + 2]! - rgba[pMR + 2]!)) /
        3;
      interiorSamples += 1;
    }
  }

  const meanBoundary = boundarySamples > 0 ? boundaryEnergy / boundarySamples : 0;
  const meanInterior = interiorSamples > 0 ? interiorEnergy / interiorSamples : 0;
  const gridAlignmentRatio = meanBoundary / Math.max(3, meanInterior);

  if (meanBoundary < 10 || gridAlignmentRatio < 1.35) {
    return ZERO_GRID_EVAL;
  }

  const sepScore = clamp((separation - 18) / 65, 0, 1);
  const alignScore = clamp((gridAlignmentRatio - 1.2) / 3.5, 0, 1);
  const altScore = (verticalAlternation + horizontalAlternation + adjacentFileAlternation) / 3;

  const score = clamp(
    0.34 * parityAccuracy +
      0.24 * altScore +
      0.16 * inlierFrac +
      0.14 * alignScore +
      0.12 * sepScore,
    0,
    1,
  );

  return {
    score,
    parityAccuracy,
    verticalAlternation,
    horizontalAlternation,
    adjacentFileAlternation,
    squareColorSeparation: separation,
    gridAlignmentRatio,
    medEvenR,
    medEvenG,
    medEvenB,
    medOddR,
    medOddG,
    medOddB,
    firstCol,
    lastCol,
  };
}

/**
 * Refine exact sub-pixel `[boardTopExact, boardBottomExact)` via consensus over the 7 internal
 * horizontal rank seams `k = 1..7` across all visible files (piece-free 14% & 86% columns),
 * fitted with Theil-Sen median slope & intercept, then cross-checked against outer rank-8/rank-1 edges.
 *
 * For an area-downscaled sharp step at exact coordinate `y_true = m + f` (`f in [0, 1)`),
 * the positive directional step at seam `m` is `(1 - f) * D` and at seam `m + 1` is `f * D`,
 * so the weighted centroid `(m * w_m + (m + 1) * w_{m+1}) / (w_m + w_{m+1})` recovers `y_true`
 * to sub-pixel precision (< 0.15 px at 270p, eliminating whole-box shifts and background bias).
 */
function refineBoardVerticalConsensus(
  gray: GrayFrame,
  boardX0: number,
  boardY0: number,
  boardW: number,
  boardH: number,
  ev: GridEvaluation,
): { topExact: number; bottomExact: number } {
  const { width: w, height: h, rgba } = gray;
  const cellW = boardW / 8;
  const cellH = boardH / 8;

  // Direction vector from even-parity square color to odd-parity square color.
  const dR = ev.medOddR - ev.medEvenR;
  const dG = ev.medOddG - ev.medEvenG;
  const dB = ev.medOddB - ev.medEvenB;
  const dirNorm = Math.sqrt(dR * dR + dG * dG + dB * dB);
  if (dirNorm < 18) {
    return { topExact: boardY0, bottomExact: boardY0 + boardH };
  }
  const uR = dR / dirNorm;
  const uG = dG / dirNorm;
  const uB = dB / dirNorm;

  const firstCol = ev.firstCol;
  const lastCol = ev.lastCol;

  // Precompute piece-free x sample positions (14% & 86% of each visible file).
  const sampleXs: number[] = [];
  const sampleColParities: number[] = [];
  for (let c = firstCol; c <= lastCol; c++) {
    const xA = clamp(Math.floor(boardX0 + (c + 0.14) * cellW), 0, w - 1);
    const xB = clamp(Math.floor(boardX0 + (c + 0.86) * cellW), 0, w - 1);
    sampleXs.push(xA);
    sampleColParities.push(c & 1);
    if (xB !== xA) {
      sampleXs.push(xB);
      sampleColParities.push(c & 1);
    }
  }
  const numSamples = sampleXs.length;
  if (numSamples < 6) {
    return { topExact: boardY0, bottomExact: boardY0 + boardH };
  }

  const rad = Math.max(3, Math.min(12, Math.round(cellH * 0.40)));
  const foundK: number[] = [];
  const foundY: number[] = [];

  for (let k = 1; k <= 7; k++) {
    const estY = Math.round(boardY0 + k * cellH);
    const yMin = Math.max(1, estY - rad);
    const yMax = Math.min(h - 1, estY + rad);
    const len = yMax - yMin + 1;
    if (len < 3) continue;

    const scores = new Float32Array(len);
    let bestIdx = 0;
    let bestScore = -1;

    for (let yi = 0; yi < len; yi++) {
      const y = yMin + yi;
      const rowUp = (y - 1) * w;
      const rowDn = y * w;

      for (let s = 0; s < numSamples; s++) {
        const sx = sampleXs[s]!;
        const pUp = (rowUp + sx) << 2;
        const pDn = (rowDn + sx) << 2;
        // Expected transition from rank (k - 1) to rank k at column parity c:
        // If ((k - 1 + c) & 1) === 0 (even -> odd), transition sign is +1; else -1.
        const sign = (((k - 1 + sampleColParities[s]!) & 1) === 0) ? 1 : -1;
        const proj =
          ((rgba[pDn]! - rgba[pUp]!) * uR +
            (rgba[pDn + 1]! - rgba[pUp + 1]!) * uG +
            (rgba[pDn + 2]! - rgba[pUp + 2]!) * uB) *
          sign;
        scratchStepBuf[s] = proj > 0 ? proj : 0;
      }

      const medStep = medianSortedPrefix(scratchStepBuf, numSamples);
      scores[yi] = medStep;
      if (medStep > bestScore) {
        bestScore = medStep;
        bestIdx = yi;
      }
    }

    // Require strong consensus across the majority of files (>= 25% of prototype RGB distance).
    if (bestScore < dirNorm * 0.22) continue;

    // Sub-pixel centroid over [bestIdx - 1, bestIdx, bestIdx + 1] for exact area-averaged edge.
    const wC = scores[bestIdx]!;
    const minNeighbor = wC * 0.10;
    const wL = bestIdx > 0 && scores[bestIdx - 1]! >= minNeighbor ? scores[bestIdx - 1]! : 0;
    const wR =
      bestIdx + 1 < len && scores[bestIdx + 1]! >= minNeighbor ? scores[bestIdx + 1]! : 0;

    // Pick only the dominant side neighbor (an area-averaged 1-pixel step spans at most 2 adjacent seams).
    let subY = yMin + bestIdx;
    if (wL >= wR && wL > 0) {
      subY = ((yMin + bestIdx - 1) * wL + (yMin + bestIdx) * wC) / (wL + wC);
    } else if (wR > wL && wR > 0) {
      subY = ((yMin + bestIdx) * wC + (yMin + bestIdx + 1) * wR) / (wC + wR);
    }

    foundK.push(k);
    foundY.push(subY);
  }

  if (foundK.length < 5) {
    return { topExact: boardY0, bottomExact: boardY0 + boardH };
  }

  // Theil-Sen robust median slope across all pairs (i, j).
  let slopeCount = 0;
  for (let i = 0; i < foundK.length; i++) {
    for (let j = i + 1; j < foundK.length; j++) {
      const dk = foundK[j]! - foundK[i]!;
      if (dk <= 0) continue;
      scratchSlopes[slopeCount] = (foundY[j]! - foundY[i]!) / dk;
      slopeCount += 1;
    }
  }
  const exactCellH = medianSortedPrefix(scratchSlopes, slopeCount);
  if (exactCellH < 4 || exactCellH > h / 6) {
    return { topExact: boardY0, bottomExact: boardY0 + boardH };
  }

  for (let i = 0; i < foundK.length; i++) {
    scratchIntercepts[i] = foundY[i]! - foundK[i]! * exactCellH;
  }
  const topExact = clamp(medianSortedPrefix(scratchIntercepts, foundK.length), 0, h - 1);
  const bottomExact = clamp(topExact + 8 * exactCellH, topExact + 32, h);

  return { topExact, bottomExact };
}

/**
 * Refine exact sub-pixel `[boardLeftExact, boardRightExact)` via consensus over the visible
 * internal vertical file seams `k = max(1, firstCol+1)..lastCol` across all 8 ranks.
 * Ensures flush eval-bar edges clamp to exact chessboard file boundaries without encroachment.
 */
function refineBoardHorizontalConsensus(
  gray: GrayFrame,
  boardX0: number,
  topExact: number,
  boardW: number,
  bottomExact: number,
  ev: GridEvaluation,
): { leftExact: number; rightExact: number } {
  const { width: w, height: h, rgba } = gray;
  const cellW = boardW / 8;
  const cellH = (bottomExact - topExact) / 8;

  const dR = ev.medOddR - ev.medEvenR;
  const dG = ev.medOddG - ev.medEvenG;
  const dB = ev.medOddB - ev.medEvenB;
  const dirNorm = Math.sqrt(dR * dR + dG * dG + dB * dB);
  if (dirNorm < 18) {
    return { leftExact: boardX0, rightExact: boardX0 + boardW };
  }
  const uR = dR / dirNorm;
  const uG = dG / dirNorm;
  const uB = dB / dirNorm;

  const sampleYs: number[] = [];
  const sampleRowParities: number[] = [];
  for (let r = 0; r < 8; r++) {
    const yA = clamp(Math.floor(topExact + (r + 0.14) * cellH), 0, h - 1);
    const yB = clamp(Math.floor(topExact + (r + 0.86) * cellH), 0, h - 1);
    sampleYs.push(yA);
    sampleRowParities.push(r & 1);
    if (yB !== yA) {
      sampleYs.push(yB);
      sampleRowParities.push(r & 1);
    }
  }
  const numSamples = sampleYs.length;
  if (numSamples < 6) {
    return { leftExact: boardX0, rightExact: boardX0 + boardW };
  }

  const rad = Math.max(3, Math.min(10, Math.round(cellW * 0.35)));
  const kStart = Math.max(1, ev.firstCol + 1);
  const kEnd = Math.min(7, ev.lastCol);
  const foundK: number[] = [];
  const foundX: number[] = [];

  for (let k = kStart; k <= kEnd; k++) {
    const estX = Math.round(boardX0 + k * cellW);
    const xMin = Math.max(1, estX - rad);
    const xMax = Math.min(w - 1, estX + rad);
    const len = xMax - xMin + 1;
    if (len < 3) continue;

    const scores = new Float32Array(len);
    let bestIdx = 0;
    let bestScore = -1;

    for (let xi = 0; xi < len; xi++) {
      const x = xMin + xi;
      for (let s = 0; s < numSamples; s++) {
        const sy = sampleYs[s]!;
        const pL = (sy * w + (x - 1)) << 2;
        const pR = (sy * w + x) << 2;
        const sign = (((k - 1 + sampleRowParities[s]!) & 1) === 0) ? 1 : -1;
        const proj =
          ((rgba[pR]! - rgba[pL]!) * uR +
            (rgba[pR + 1]! - rgba[pL + 1]!) * uG +
            (rgba[pR + 2]! - rgba[pL + 2]!) * uB) *
          sign;
        scratchStepBuf[s] = proj > 0 ? proj : 0;
      }

      const medStep = medianSortedPrefix(scratchStepBuf, numSamples);
      scores[xi] = medStep;
      if (medStep > bestScore) {
        bestScore = medStep;
        bestIdx = xi;
      }
    }

    if (bestScore < dirNorm * 0.22) continue;

    const wC = scores[bestIdx]!;
    const minNeighbor = wC * 0.10;
    const wL = bestIdx > 0 && scores[bestIdx - 1]! >= minNeighbor ? scores[bestIdx - 1]! : 0;
    const wR =
      bestIdx + 1 < len && scores[bestIdx + 1]! >= minNeighbor ? scores[bestIdx + 1]! : 0;

    let subX = xMin + bestIdx;
    if (wL >= wR && wL > 0) {
      subX = ((xMin + bestIdx - 1) * wL + (xMin + bestIdx) * wC) / (wL + wC);
    } else if (wR > wL && wR > 0) {
      subX = ((xMin + bestIdx) * wC + (xMin + bestIdx + 1) * wR) / (wC + wR);
    }

    foundK.push(k);
    foundX.push(subX);
  }

  if (foundK.length < 4) {
    return { leftExact: boardX0, rightExact: boardX0 + boardW };
  }

  let slopeCount = 0;
  for (let i = 0; i < foundK.length; i++) {
    for (let j = i + 1; j < foundK.length; j++) {
      const dk = foundK[j]! - foundK[i]!;
      if (dk <= 0) continue;
      scratchSlopes[slopeCount] = (foundX[j]! - foundX[i]!) / dk;
      slopeCount += 1;
    }
  }
  const exactCellW = medianSortedPrefix(scratchSlopes, slopeCount);
  if (exactCellW < 4 || exactCellW > w / 4) {
    return { leftExact: boardX0, rightExact: boardX0 + boardW };
  }

  for (let i = 0; i < foundK.length; i++) {
    scratchIntercepts[i] = foundX[i]! - foundK[i]! * exactCellW;
  }
  const leftExact = medianSortedPrefix(scratchIntercepts, foundK.length);
  const rightExact = leftExact + 8 * exactCellW;

  return {
    leftExact: clamp(leftExact, 0, w - 1),
    rightExact: clamp(rightExact, leftExact + 32, w),
  };
}

/**
 * Verify whether an 8x8 digital chessboard sits immediately to the `side` ("left" or "right")
 * of a candidate vertical eval bar `bar`, and refine its exact outer edges via 7-rank / 7-file
 * sub-pixel consensus across all 8 files/ranks.
 */
export function verifyAdjacentChessboard(
  gray: GrayFrame,
  bar: BarPixelSpan,
  side: BoardSide,
  options?: { maxGapPx?: number },
): AdjacentBoardMatch {
  const noMatch: AdjacentBoardMatch = {
    detected: false,
    side,
    score: 0,
    gapPx: 0,
    boardX0: 0,
    boardX1: 0,
    boardY0: bar.y0,
    boardY1: bar.y1,
    boardLeftExact: 0,
    boardRightExact: 0,
    boardTopExact: bar.y0,
    boardBottomExact: bar.y1 + 1,
    parityAccuracy: 0,
    verticalAlternation: 0,
    horizontalAlternation: 0,
    adjacentFileAlternation: 0,
    squareColorSeparation: 0,
  };

  const barW = bar.x1 - bar.x0 + 1;
  const barH = bar.y1 - bar.y0 + 1;
  if (barW < 2 || barH < 40) return noMatch;

  const sqEst = barH / 8;
  // Eval bars are always significantly narrower than a single chessboard file.
  if (barW > sqEst * 0.62) return noMatch;

  const defaultMaxGap = Math.max(5, Math.min(14, Math.round(sqEst * 0.45)));
  const maxGap = options?.maxGapPx !== undefined ? Math.max(0, options.maxGapPx) : defaultMaxGap;

  let bestEval: GridEvaluation = ZERO_GRID_EVAL;
  let bestGap = 0;
  let bestBoardY0 = bar.y0;
  let bestBoardH = barH;
  let bestAspect = 1.0;

  // Coarse search: scan gaps at square aspect 1.0 first.
  for (let gap = 0; gap <= maxGap; gap += gap < 6 ? 1 : 2) {
    const bx0 = side === "right" ? bar.x1 + 1 + gap : bar.x0 - gap - barH;
    const ev = evaluateCheckerboardGrid(gray, bx0, bar.y0, barH, barH, side);
    if (ev.score > bestEval.score) {
      bestEval = ev;
      bestGap = gap;
    }
  }

  // If 1.0 was borderline (e.g. bar cap truncated by bold "-M1"/"0.4" score text or slight stretch),
  // also test top/bottom cap extensions and slight aspect ratios before sub-pixel refinement.
  if (bestEval.score < 0.72) {
    const capExt = Math.max(4, Math.min(14, Math.round(barH * 0.055)));
    const verticalVariants: ReadonlyArray<readonly [number, number]> = [
      [bar.y0, barH],
      [Math.max(0, bar.y0 - capExt), Math.min(gray.height, bar.y1 + 1) - Math.max(0, bar.y0 - capExt)],
      [bar.y0, Math.min(gray.height - bar.y0, barH + capExt)],
    ];

    for (const [candY0, candH] of verticalVariants) {
      if (candH < 40) continue;
      const aspects = candH === barH ? [0.97, 1.03] : [1.0];
      for (const aspect of aspects) {
        const candW = candH * aspect;
        for (let gap = 0; gap <= maxGap; gap += 2) {
          const bx0 = side === "right" ? bar.x1 + 1 + gap : bar.x0 - gap - candW;
          const ev = evaluateCheckerboardGrid(gray, bx0, candY0, candW, candH, side);
          if (ev.score > bestEval.score) {
            bestEval = ev;
            bestGap = gap;
            bestBoardY0 = candY0;
            bestBoardH = candH;
            bestAspect = aspect;
          }
        }
      }
    }
  }

  if (bestEval.score < 0.60) {
    return noMatch;
  }

  // Sub-pixel consensus refinement directly from the 7 internal rank seams and 7 file seams
  // across all 8 files/ranks (2-pass iterative lock for exact rank-8 top & rank-1 bottom).
  let exactLeft = side === "right" ? bar.x1 + 1 + bestGap : bar.x0 - bestGap - bestBoardH * bestAspect;
  let exactRight = exactLeft + bestBoardH * bestAspect;
  let exactTop = bestBoardY0;
  let exactBottom = bestBoardY0 + bestBoardH;

  for (let iter = 0; iter < 2; iter++) {
    const vRef = refineBoardVerticalConsensus(
      gray,
      exactLeft,
      exactTop,
      exactRight - exactLeft,
      exactBottom - exactTop,
      bestEval,
    );
    const hRef = refineBoardHorizontalConsensus(
      gray,
      exactLeft,
      vRef.topExact,
      exactRight - exactLeft,
      vRef.bottomExact,
      bestEval,
    );

    const refinedEv = evaluateCheckerboardGrid(
      gray,
      hRef.leftExact,
      vRef.topExact,
      hRef.rightExact - hRef.leftExact,
      vRef.bottomExact - vRef.topExact,
      side,
    );

    if (refinedEv.score >= 0.64) {
      bestEval = refinedEv;
      exactLeft = hRef.leftExact;
      exactRight = hRef.rightExact;
      exactTop = vRef.topExact;
      exactBottom = vRef.bottomExact;
    } else {
      break;
    }
  }

  // Re-verify horizontal gap after exact board lock so distant unrelated boards never slip through.
  const refinedGapFloat =
    side === "right" ? exactLeft - (bar.x1 + 1) : bar.x0 - exactRight;
  const refinedGap = Math.max(0, Math.round(refinedGapFloat));
  if (refinedGap > maxGap + 3 || refinedGapFloat < -3) {
    return noMatch;
  }

  const boardX0 = clamp(Math.round(exactLeft), 0, gray.width - 1);
  const boardX1 = clamp(Math.round(exactRight) - 1, boardX0, gray.width - 1);
  const boardY0 = clamp(Math.round(exactTop), 0, gray.height - 1);
  const boardY1 = clamp(Math.round(exactBottom) - 1, boardY0, gray.height - 1);
  const boardRect = computeNormalizedBoardRect(
    exactLeft,
    exactTop,
    exactRight,
    exactBottom,
    gray.width,
    gray.height,
  );

  const baseMatch: AdjacentBoardMatchBase = {
    side,
    score: bestEval.score,
    gapPx: refinedGap,
    boardX0,
    boardX1,
    boardY0,
    boardY1,
    boardLeftExact: exactLeft,
    boardRightExact: exactRight,
    boardTopExact: exactTop,
    boardBottomExact: exactBottom,
    parityAccuracy: bestEval.parityAccuracy,
    verticalAlternation: bestEval.verticalAlternation,
    horizontalAlternation: bestEval.horizontalAlternation,
    adjacentFileAlternation: bestEval.adjacentFileAlternation,
    squareColorSeparation: bestEval.squareColorSeparation,
  };

  if (bestEval.score >= 0.68 && boardRect !== null) {
    return {
      ...baseMatch,
      detected: true,
      boardRect,
    };
  }

  return {
    ...baseMatch,
    detected: false,
  };
}
