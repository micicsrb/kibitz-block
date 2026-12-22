/**
 * Pure low-level visual feature extraction and vertical eval-bar photometric scoring.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * ZERO browser, WebExtension, DOM, or Node imports permitted in src/core/.
 */

import { clamp } from "../geometry/content-rect.js";
import type { FrameBuffer, NormalizedRect } from "../types.js";

/** Precomputed single-pass grayscale luminance & chroma saturation view over an RGBA FrameBuffer. */
export interface GrayFrame {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8ClampedArray;
  readonly luma: Uint8Array;
  readonly sat: Uint8Array;
}

/** Per-row vertical strip summary. */
export interface StripProfile {
  readonly height: number;
  readonly rowLuma: Float32Array;
  readonly rowSpread: Float32Array;
  readonly rowSat: Float32Array;
  readonly rowMinLuma: Float32Array;
  readonly rowMaxLuma: Float32Array;
  readonly meanRowSpread: number;
  readonly lowSatFrac: number;
  readonly rowUniformFrac: number;
}

/** Result of classifying a vertical strip as bimodal eval bar, uniform mate bar, or neither. */
export interface VerticalBarPhotometry {
  readonly kind: "bimodal" | "uniform" | "none";
  readonly score: number;
  readonly splitY: number | null;
  readonly topLuma: number;
  readonly bottomLuma: number;
  readonly contrast: number;
  readonly rSquared: number;
  readonly rowUniformity: number;
  readonly lowSatFrac: number;
  readonly midSpanUniformity: number;
  readonly interiorGlyphRanks: number;
}

/** Wall contrast summary across a vertical or horizontal pixel boundary. */
export interface EdgeWallMetrics {
  readonly meanDiff: number;
  readonly strongFrac: number;
  readonly activeFrac: number;
}

/**
 * Single-pass RGBA -> luminance (Rec. 601 integer approx) & saturation (`max - min`) extraction.
 */
export function extractGrayFrame(frame: FrameBuffer): GrayFrame {
  const { width, height, data } = frame;
  const count = width * height;
  const luma = new Uint8Array(count);
  const sat = new Uint8Array(count);
  const safeCount = Math.min(count, data.length >>> 2);

  for (let i = 0, p = 0; i < safeCount; i++, p += 4) {
    const r = data[p]!;
    const g = data[p + 1]!;
    const b = data[p + 2]!;

    luma[i] = (77 * r + 150 * g + 29 * b) >> 8;

    const maxC = r >= g ? (r >= b ? r : b) : g >= b ? g : b;
    const minC = r <= g ? (r <= b ? r : b) : g <= b ? g : b;
    sat[i] = maxC - minC;
  }

  return { width, height, rgba: data, luma, sat };
}

/** Maximum per-channel absolute RGB difference between two pixel indices in a GrayFrame. */
export function rgbMaxDiffByIndex(gray: GrayFrame, idxA: number, idxB: number): number {
  const pA = idxA << 2;
  const pB = idxB << 2;
  const d = gray.rgba;
  const dr = d[pA]! - d[pB]!;
  const adr = dr < 0 ? -dr : dr;
  const dg = d[pA + 1]! - d[pB + 1]!;
  const adg = dg < 0 ? -dg : dg;
  const db = d[pA + 2]! - d[pB + 2]!;
  const adb = db < 0 ? -db : db;
  return adr >= adg ? (adr >= adb ? adr : adb) : adg >= adb ? adg : adb;
}

/** Maximum per-channel absolute RGB difference between two pixel coordinates. */
export function rgbMaxDiffAt(
  gray: GrayFrame,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const cx1 = clamp(x1, 0, gray.width - 1);
  const cy1 = clamp(y1, 0, gray.height - 1);
  const cx2 = clamp(x2, 0, gray.width - 1);
  const cy2 = clamp(y2, 0, gray.height - 1);
  return rgbMaxDiffByIndex(gray, cy1 * gray.width + cx1, cy2 * gray.width + cx2);
}

/**
 * Compute per-pixel contiguous horizontal flat-luminance/chroma run width in a single O(W*H) pass.
 * Allows O(1) rejection of wide uniform background/panel rows during bar proposal.
 */
export function computeHorizontalFlatRunWidths(gray: GrayFrame, colorTol = 16): Uint16Array {
  const { width, height, luma, sat } = gray;
  const runW = new Uint16Array(width * height);
  const anchorTol = colorTol + 6;

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    let x = 0;
    while (x < width) {
      const start = x;
      const anchorL = luma[rowOff + start]!;
      const anchorS = sat[rowOff + start]!;
      let prevL = anchorL;
      x += 1;
      while (x < width) {
        const curIdx = rowOff + x;
        const curL = luma[curIdx]!;
        const dl = curL - prevL;
        if (dl > colorTol || dl < -colorTol) break;
        const da = curL - anchorL;
        if (da > anchorTol || da < -anchorTol) break;
        const ds = sat[curIdx]! - anchorS;
        if (ds > anchorTol || ds < -anchorTol) break;
        prevL = curL;
        x += 1;
      }
      const len = x - start;
      for (let rx = start; rx < x; rx++) {
        runW[rowOff + rx] = len;
      }
    }
  }

  return runW;
}

/**
 * Measure vertical edge contrast across boundary between columns `x - 1` and `x` over `[y0, y1]`.
 * Uses max-channel RGB difference so colored borders (e.g. cyan/purple/green boards vs white bar)
 * remain strong even when luminance values are close.
 */
export function computeVerticalWallContrast(
  gray: GrayFrame,
  x: number,
  y0: number,
  y1: number,
): EdgeWallMetrics {
  if (x <= 0 || x >= gray.width) {
    return { meanDiff: 0, strongFrac: 0, activeFrac: 0 };
  }
  const sy = clamp(y0, 0, gray.height - 1);
  const ey = clamp(y1, 0, gray.height - 1);
  if (ey < sy) {
    return { meanDiff: 0, strongFrac: 0, activeFrac: 0 };
  }

  let sum = 0;
  let strong = 0;
  let active = 0;
  const count = ey - sy + 1;
  const w = gray.width;

  for (let y = sy; y <= ey; y++) {
    const idx = y * w + x;
    let diff = rgbMaxDiffByIndex(gray, idx - 1, idx);
    if (x >= 2 && x + 1 < w) {
      const wide = rgbMaxDiffByIndex(gray, idx - 2, idx + 1);
      if (wide > diff) diff = wide;
    }
    sum += diff;
    if (diff >= 24) strong += 1;
    if (diff >= 14) active += 1;
  }

  return {
    meanDiff: sum / count,
    strongFrac: strong / count,
    activeFrac: active / count,
  };
}

/**
 * Measure immediate 1 px vertical step gradient right across column boundary `(x - 1, x)` over `[y0, y1]`.
 */
export function computeSharpVerticalStep(
  gray: GrayFrame,
  x: number,
  y0: number,
  y1: number,
): number {
  if (x <= 0 || x >= gray.width) return 0;
  const sy = clamp(y0, 0, gray.height - 1);
  const ey = clamp(y1, 0, gray.height - 1);
  if (ey < sy) return 0;

  let sum = 0;
  const w = gray.width;
  for (let y = sy; y <= ey; y++) {
    const idx = y * w + x;
    sum += rgbMaxDiffByIndex(gray, idx - 1, idx);
  }
  return sum / (ey - sy + 1);
}

/**
 * Measure horizontal edge contrast across boundary between rows `y - 1` and `y` over `[x0, x1]`.
 */
export function computeHorizontalWallContrast(
  gray: GrayFrame,
  y: number,
  x0: number,
  x1: number,
): EdgeWallMetrics {
  if (y <= 0 || y >= gray.height) {
    return { meanDiff: 0, strongFrac: 0, activeFrac: 0 };
  }
  const sx = clamp(x0, 0, gray.width - 1);
  const ex = clamp(x1, 0, gray.width - 1);
  if (ex < sx) {
    return { meanDiff: 0, strongFrac: 0, activeFrac: 0 };
  }

  let sum = 0;
  let strong = 0;
  let active = 0;
  const count = ex - sx + 1;
  const w = gray.width;

  for (let x = sx; x <= ex; x++) {
    const idx = y * w + x;
    const diff = rgbMaxDiffByIndex(gray, idx - w, idx);
    sum += diff;
    if (diff >= 24) strong += 1;
    if (diff >= 14) active += 1;
  }

  return {
    meanDiff: sum / count,
    strongFrac: strong / count,
    activeFrac: active / count,
  };
}

/**
 * Compute a 5-tap edge-preserving 1D median filter over `src`.
 * Preserves sharp vertical eval-bar split steps while eliminating 1-2 px red midpoint tick marks
 * and single-row compression speckles.
 */
export function medianFilter1D5(src: Float32Array, dst?: Float32Array): Float32Array {
  const n = src.length;
  const out = dst && dst.length >= n ? dst : new Float32Array(n);
  if (n === 0) return out;
  if (n < 5) {
    for (let i = 0; i < n; i++) out[i] = src[i] ?? 0;
    return out;
  }

  for (let i = 0; i < n; i++) {
    let b0 = src[i >= 2 ? i - 2 : 0] ?? 0;
    let b1 = src[i >= 1 ? i - 1 : 0] ?? 0;
    let b2 = src[i] ?? 0;
    let b3 = src[i + 1 < n ? i + 1 : n - 1] ?? 0;
    let b4 = src[i + 2 < n ? i + 2 : n - 1] ?? 0;

    if (b0 > b1) {
      const t = b0;
      b0 = b1;
      b1 = t;
    }
    if (b3 > b4) {
      const t = b3;
      b3 = b4;
      b4 = t;
    }
    if (b0 > b2) {
      const t = b0;
      b0 = b2;
      b2 = t;
    }
    if (b1 > b2) {
      const t = b1;
      b1 = b2;
      b2 = t;
    }
    if (b0 > b3) {
      const t = b0;
      b0 = b3;
      b3 = t;
    }
    if (b2 > b3) {
      const t = b2;
      b2 = b3;
      b3 = t;
    }
    if (b1 > b4) {
      const t = b1;
      b1 = b4;
      b4 = t;
    }
    if (b1 > b2) {
      const t = b1;
      b1 = b2;
      b2 = t;
    }
    if (b2 > b3) {
      b2 = b3;
    }
    out[i] = b2;
  }

  return out;
}

/** Compute median of a small numeric array without mutating the caller's slice. */
export function medianOfArray(values: readonly number[]): number {
  const n = values.length;
  if (n === 0) return 0;
  const copy = values.slice().sort((a, b) => a - b);
  const mid = n >>> 1;
  if ((n & 1) === 1) return copy[mid] ?? 0;
  return ((copy[mid - 1] ?? 0) + (copy[mid] ?? 0)) / 2;
}

/**
 * Analyze row-by-row luminance, horizontal spread, and saturation across a vertical strip
 * `[x0..x1] x [y0..y1]` (inclusive pixel coordinates).
 *
 * Uses a bevel-trimmed inner core for luminance/spread so bars with subtle CSS inset shadows
 * (e.g. Lichess 3D bevel) remain uniform, while tracking min/max across the full interior so
 * printed rank-coordinate gutters ("8 7 6 5 4 3 2 1") are still caught reliably.
 */
export function analyzeVerticalStrip(
  gray: GrayFrame,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): StripProfile {
  const sx = clamp(x0, 0, gray.width - 1);
  const ex = clamp(x1, sx, gray.width - 1);
  const sy = clamp(y0, 0, gray.height - 1);
  const ey = clamp(y1, sy, gray.height - 1);

  const bw = ex - sx + 1;
  const bh = ey - sy + 1;

  // Inner core trims 2 px on wider bars (>= 7 px) to avoid CSS inset shadow bevels, 1 px on 3-6 px bars.
  const coreTrim = bw >= 7 ? 2 : bw >= 3 ? 1 : 0;
  const cx0 = sx + coreTrim;
  const cx1 = ex - coreTrim;
  const cw = cx1 - cx0 + 1;

  // Full interior (1 px edge trim when bw >= 3) for min/max glyph inspection.
  const ix0 = bw >= 3 ? sx + 1 : sx;
  const ix1 = bw >= 3 ? ex - 1 : ex;

  const rowLuma = new Float32Array(bh);
  const rowSpread = new Float32Array(bh);
  const rowSat = new Float32Array(bh);
  const rowMinLuma = new Float32Array(bh);
  const rowMaxLuma = new Float32Array(bh);

  const w = gray.width;
  const lumaBuf = gray.luma;
  const satBuf = gray.sat;

  let spreadSum = 0;
  let lowSatCount = 0;
  let uniformCount = 0;

  const capTrim = Math.min(Math.floor(bh * 0.075), Math.max(3, Math.floor(bh / 10)));
  const coreStart = capTrim;
  const coreEnd = Math.max(coreStart, bh - 1 - capTrim);
  let coreRows = 0;

  for (let i = 0; i < bh; i++) {
    const rowOff = (sy + i) * w;
    let sumL = 0;
    let sumS = 0;
    let coreMinL = 255;
    let coreMaxL = 0;

    for (let x = cx0; x <= cx1; x++) {
      const idx = rowOff + x;
      const lv = lumaBuf[idx] ?? 0;
      const sv = satBuf[idx] ?? 0;
      sumL += lv;
      sumS += sv;
      if (lv < coreMinL) coreMinL = lv;
      if (lv > coreMaxL) coreMaxL = lv;
    }

    let fullMinL = coreMinL;
    let fullMaxL = coreMaxL;
    for (let x = ix0; x < cx0; x++) {
      const lv = lumaBuf[rowOff + x] ?? 0;
      if (lv < fullMinL) fullMinL = lv;
      if (lv > fullMaxL) fullMaxL = lv;
    }
    for (let x = cx1 + 1; x <= ix1; x++) {
      const lv = lumaBuf[rowOff + x] ?? 0;
      if (lv < fullMinL) fullMinL = lv;
      if (lv > fullMaxL) fullMaxL = lv;
    }

    const meanL = sumL / cw;
    const meanS = sumS / cw;
    const spread = coreMaxL - coreMinL;

    rowLuma[i] = meanL;
    rowSpread[i] = spread;
    rowSat[i] = meanS;
    rowMinLuma[i] = fullMinL;
    rowMaxLuma[i] = fullMaxL;

    if (i >= coreStart && i <= coreEnd) {
      coreRows += 1;
      spreadSum += spread;
      if (meanS <= 42) lowSatCount += 1;
      if (spread <= 34) uniformCount += 1;
    }
  }

  const denom = Math.max(1, coreRows);
  return {
    height: bh,
    rowLuma,
    rowSpread,
    rowSat,
    rowMinLuma,
    rowMaxLuma,
    meanRowSpread: spreadSum / denom,
    lowSatFrac: lowSatCount / denom,
    rowUniformFrac: uniformCount / denom,
  };
}

/**
 * Count how many of the 6 interior eighth-ranks (ranks 1..6 out of 0..7) show dark/bright glyph
 * ink blobs or strong horizontal contrast relative to a uniform strip's median luminance.
 *
 * A 100% solid white/black mate eval bar scores 0 (or at most 1 if a thin center tick is present).
 * A rank-coordinate gutter ("8 7 6 5 4 3 2 1" printed on a white/dark border strip) scores 4..6.
 */
function countInteriorGlyphRanks(
  profile: StripProfile,
  medianLuma: number,
  isLight: boolean,
): number {
  const bh = profile.height;
  if (bh < 24) return 0;

  let glyphRanks = 0;
  for (let rank = 1; rank <= 6; rank++) {
    const rStart = Math.floor((rank * bh) / 8);
    const rEnd = Math.min(bh - 1, Math.floor(((rank + 1) * bh) / 8) - 1);
    if (rEnd <= rStart) continue;

    let dipRows = 0;
    for (let i = rStart; i <= rEnd; i++) {
      const extreme = isLight ? (profile.rowMinLuma[i] ?? 255) : (profile.rowMaxLuma[i] ?? 0);
      const dev = isLight ? medianLuma - extreme : extreme - medianLuma;
      const spread = profile.rowSpread[i] ?? 0;
      if (dev >= 28 || spread >= 30) {
        dipRows += 1;
      }
    }

    const isMidRank = rank === 3 || rank === 4;
    const minDipRows = isMidRank ? Math.max(3, Math.floor((rEnd - rStart + 1) * 0.22)) : 2;
    if (dipRows >= minDipRows) {
      glyphRanks += 1;
    }
  }

  return glyphRanks;
}

/**
 * Classify whether a vertical strip `[x0..x1] x [y0..y1]` exhibits valid eval-bar photometry:
 * - "bimodal": single sharp vertical step separating a dark half and a light half (either orientation).
 * - "uniform": 100% solid dark or solid light bar with clean interior (rejecting rank-number gutters).
 * - "none": fails horizontal uniformity, low-saturation, bimodal fit, or clean-uniform criteria.
 */
export function classifyVerticalBarProfile(
  gray: GrayFrame,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): VerticalBarPhotometry {
  const none: VerticalBarPhotometry = {
    kind: "none",
    score: 0,
    splitY: null,
    topLuma: 0,
    bottomLuma: 0,
    contrast: 0,
    rSquared: 0,
    rowUniformity: 0,
    lowSatFrac: 0,
    midSpanUniformity: 0,
    interiorGlyphRanks: 0,
  };

  const bh = y1 - y0 + 1;
  if (bh < 20) return none;

  const profile = analyzeVerticalStrip(gray, x0, x1, y0, y1);
  if (profile.lowSatFrac < 0.72 || profile.rowUniformFrac < 0.62 || profile.meanRowSpread > 38) {
    return none;
  }

  const smooth = medianFilter1D5(profile.rowLuma);

  // Exclude outer ~7.5% score-text caps ("+3.48", "-M1", "0.4") when evaluating internal step structure.
  const cap = Math.max(3, Math.min(Math.floor(bh * 0.075), Math.floor(bh / 9)));
  const c0 = cap;
  const c1 = bh - 1 - cap;
  const n = c1 - c0 + 1;
  if (n < 12) return none;

  const pSum = new Float64Array(n + 1);
  const pSq = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const v = smooth[c0 + i] ?? 0;
    pSum[i + 1] = (pSum[i] ?? 0) + v;
    pSq[i + 1] = (pSq[i] ?? 0) + v * v;
  }

  const totalSum = pSum[n] ?? 0;
  const totalSq = pSq[n] ?? 0;
  const totalMean = totalSum / n;
  const sst = Math.max(0, totalSq - (totalSum * totalSum) / n);
  const totalStd = Math.sqrt(sst / n);

  const rowUniformity = clamp(1 - profile.meanRowSpread / 42, 0, 1);

  // 1. Optimal single-step bimodal split search.
  const minSeg = Math.max(2, Math.floor(n * 0.04));
  let bestSplit = -1;
  let bestSse = Infinity;
  let bestTopMean = totalMean;
  let bestBotMean = totalMean;

  for (let s = minSeg; s <= n - minSeg; s++) {
    const sumTop = pSum[s] ?? 0;
    const sqTop = pSq[s] ?? 0;
    const sumBot = totalSum - sumTop;
    const sqBot = totalSq - sqTop;

    const sseTop = Math.max(0, sqTop - (sumTop * sumTop) / s);
    const sseBot = Math.max(0, sqBot - (sumBot * sumBot) / (n - s));
    const sse = sseTop + sseBot;

    if (sse < bestSse) {
      bestSse = sse;
      bestSplit = s;
      bestTopMean = sumTop / s;
      bestBotMean = sumBot / (n - s);
    }
  }

  const contrast = Math.abs(bestTopMean - bestBotMean);
  const withinStd = Math.sqrt(bestSse / n);
  const rSquared = sst > 1e-6 ? clamp(1 - bestSse / sst, 0, 1) : 0;

  const darkHalf = Math.min(bestTopMean, bestBotMean);
  const lightHalf = Math.max(bestTopMean, bestBotMean);

  let majorTransitions = 0;
  if (contrast >= 34) {
    const midThresh = (bestTopMean + bestBotMean) / 2;
    const hyst = Math.min(10, contrast * 0.2);
    let prevAbove = (smooth[c0] ?? 0) >= midThresh;
    for (let i = 1; i < n; i++) {
      const v = smooth[c0 + i] ?? 0;
      if (prevAbove && v < midThresh - hyst) {
        majorTransitions += 1;
        prevAbove = false;
      } else if (!prevAbove && v > midThresh + hyst) {
        majorTransitions += 1;
        prevAbove = true;
      }
    }
  }

  const isBimodal =
    bestSplit >= 0 &&
    contrast >= 36 &&
    darkHalf <= 145 &&
    lightHalf >= 138 &&
    withinStd <= 18 &&
    rSquared >= 0.78 &&
    majorTransitions === 1;

  if (isBimodal) {
    const contrastScore = clamp((contrast - 32) / 145, 0, 1);
    const fitScore = clamp((rSquared - 0.72) / 0.27, 0, 1);
    const score = clamp(
      0.38 * fitScore + 0.30 * contrastScore + 0.18 * rowUniformity + 0.14 * profile.lowSatFrac,
      0,
      1,
    );
    return {
      kind: "bimodal",
      score,
      splitY: y0 + c0 + bestSplit,
      topLuma: bestTopMean,
      bottomLuma: bestBotMean,
      contrast,
      rSquared,
      rowUniformity,
      lowSatFrac: profile.lowSatFrac,
      midSpanUniformity: clamp(1 - withinStd / 24, 0, 1),
      interiorGlyphRanks: 0,
    };
  }

  // 2. 100% uniform solid white or solid dark winning/mate eval bar.
  const midTrim = Math.max(3, Math.floor(bh * 0.09));
  const m0 = midTrim;
  const m1 = bh - 1 - midTrim;
  const mCount = m1 - m0 + 1;
  if (mCount < 10) return none;

  const midVals: number[] = new Array(mCount);
  for (let i = 0; i < mCount; i++) {
    midVals[i] = smooth[m0 + i] ?? 0;
  }
  const midMedian = medianOfArray(midVals);

  let midDevSum = 0;
  let outlierRows = 0;
  for (let i = 0; i < mCount; i++) {
    const dev = Math.abs((midVals[i] ?? 0) - midMedian);
    midDevSum += dev;
    if (dev > 14) outlierRows += 1;
  }
  const midMad = midDevSum / mCount;
  const outlierFrac = outlierRows / mCount;

  const isUniformDark = midMedian <= 105;
  const isUniformLight = midMedian >= 185;
  if (!isUniformDark && !isUniformLight) {
    return none;
  }

  const interiorGlyphRanks = countInteriorGlyphRanks(profile, midMedian, isUniformLight);
  if (interiorGlyphRanks >= 2) {
    return none;
  }

  if (totalStd <= 16 && midMad <= 6.5 && outlierFrac <= 0.08 && profile.lowSatFrac >= 0.85) {
    const midSpanUniformity = clamp(1 - midMad / 12, 0, 1);
    const score = clamp(
      0.42 * midSpanUniformity + 0.30 * rowUniformity + 0.28 * profile.lowSatFrac,
      0,
      1,
    );
    return {
      kind: "uniform",
      score,
      splitY: null,
      topLuma: midMedian,
      bottomLuma: midMedian,
      contrast: 0,
      rSquared: 0,
      rowUniformity,
      lowSatFrac: profile.lowSatFrac,
      midSpanUniformity,
      interiorGlyphRanks,
    };
  }

  return none;
}

const SCENE_GRID_COLS = 8;
const SCENE_GRID_ROWS = 6;
const RECT_SIG_COLS = 8;
const RECT_SIG_ROWS = 8;

/**
 * Extract a compact 64-sample (8x8) bare-square-corner luminance signature strictly inside `rect`
 * (~0.003 ms) so Board Focus can distinguish real camera cuts inside a locked chessboard from
 * external webcam/overlay changes, piece moves, or brief 1-2 tick board-detection dips.
 */
export function computeRectLumaSignature(
  input: FrameBuffer | GrayFrame,
  rect: NormalizedRect,
): Uint8Array {
  const sig = new Uint8Array(RECT_SIG_COLS * RECT_SIG_ROWS);
  const w = input.width;
  const h = input.height;
  if (w < 1 || h < 1 || rect.w <= 0 || rect.h <= 0) {
    return sig;
  }

  const rx0 = clamp(rect.x, 0, 1);
  const ry0 = clamp(rect.y, 0, 1);
  const rx1 = clamp(rect.x + rect.w, rx0, 1);
  const ry1 = clamp(rect.y + rect.h, ry0, 1);
  const rw = rx1 - rx0;
  const rh = ry1 - ry0;
  if (rw <= 0 || rh <= 0) {
    return sig;
  }

  const hasLuma = "luma" in input;
  const luma = hasLuma ? input.luma : null;
  const data = hasLuma ? null : input.data;
  if (!hasLuma && (!data || data.length < w * h * 4)) {
    return sig;
  }

  let k = 0;
  for (let gy = 0; gy < RECT_SIG_ROWS; gy++) {
    const ny = ry0 + ((gy + 0.2) / RECT_SIG_ROWS) * rh;
    const y = clamp(Math.floor(ny * h), 0, h - 1);
    const rowOff = y * w;
    for (let gx = 0; gx < RECT_SIG_COLS; gx++) {
      const nx = rx0 + ((gx + 0.2) / RECT_SIG_COLS) * rw;
      const x = clamp(Math.floor(nx * w), 0, w - 1);
      if (luma) {
        sig[k++] = luma[rowOff + x] ?? 0;
      } else {
        const p = (rowOff + x) << 2;
        const r = data![p]!;
        const g = data![p + 1]!;
        const b = data![p + 2]!;
        sig[k++] = (77 * r + 150 * g + 29 * b) >> 8;
      }
    }
  }
  return sig;
}

/**
 * Extract a compact 48-sample (8x6) luminance signature across a FrameBuffer (~0.01 ms)
 * to detect major scene changes (camera cuts, intro transitions) and wake throttled CV scans.
 */
export function computeSceneSignature(frame: FrameBuffer): Uint8Array {
  const sig = new Uint8Array(SCENE_GRID_COLS * SCENE_GRID_ROWS);
  if (frame.width < 1 || frame.height < 1 || frame.data.length < frame.width * frame.height * 4) {
    return sig;
  }

  let k = 0;
  for (let gy = 0; gy < SCENE_GRID_ROWS; gy++) {
    const y = Math.min(frame.height - 1, Math.floor(((gy + 0.5) / SCENE_GRID_ROWS) * frame.height));
    const rowOff = y * frame.width;
    for (let gx = 0; gx < SCENE_GRID_COLS; gx++) {
      const x = Math.min(frame.width - 1, Math.floor(((gx + 0.5) / SCENE_GRID_COLS) * frame.width));
      const p = (rowOff + x) << 2;
      const r = frame.data[p]!;
      const g = frame.data[p + 1]!;
      const b = frame.data[p + 2]!;
      sig[k++] = (77 * r + 150 * g + 29 * b) >> 8;
    }
  }
  return sig;
}

/**
 * Mean absolute luminance difference in [0, 255] between two scene signatures.
 */
export function computeSceneDelta(a: Uint8Array | null, b: Uint8Array | null): number {
  if (!a || !b || a.length === 0 || a.length !== b.length) return 255;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = a[i]! - b[i]!;
    sum += diff < 0 ? -diff : diff;
  }
  return sum / a.length;
}

/**
 * Analyze luminance change between two 8x6 scene signatures while ignoring grid cells
 * that fall inside already-locked eval mask rects (so eval bar swings do not masquerade
 * as external scene changes, while a newly appearing 2nd/3rd board triggers discovery).
 */
export function analyzeSceneChangeOutsideRects(
  a: Uint8Array | null,
  b: Uint8Array | null,
  excludeRects: readonly { x: number; y: number; w: number; h: number }[] = [],
  cellDeltaThreshold = 30,
): { meanDelta: number; changedCells: number; sampledCells: number } {
  if (!a || !b || a.length === 0 || a.length !== b.length) {
    return { meanDelta: 255, changedCells: SCENE_GRID_COLS * SCENE_GRID_ROWS, sampledCells: 0 };
  }

  let sum = 0;
  let changedCells = 0;
  let sampledCells = 0;

  let k = 0;
  for (let gy = 0; gy < SCENE_GRID_ROWS; gy++) {
    const cy = (gy + 0.5) / SCENE_GRID_ROWS;
    for (let gx = 0; gx < SCENE_GRID_COLS; gx++) {
      const cx = (gx + 0.5) / SCENE_GRID_COLS;
      const idx = k++;

      let insideExcluded = false;
      for (const r of excludeRects) {
        if (
          cx >= r.x - 0.015 &&
          cx <= r.x + r.w + 0.015 &&
          cy >= r.y - 0.015 &&
          cy <= r.y + r.h + 0.015
        ) {
          insideExcluded = true;
          break;
        }
      }
      if (insideExcluded) continue;

      const diff = Math.abs(a[idx]! - b[idx]!);
      sum += diff;
      sampledCells += 1;
      if (diff >= cellDeltaThreshold) {
        changedCells += 1;
      }
    }
  }

  if (sampledCells === 0) {
    return { meanDelta: 0, changedCells: 0, sampledCells: 0 };
  }
  return {
    meanDelta: sum / sampledCells,
    changedCells,
    sampledCells,
  };
}
