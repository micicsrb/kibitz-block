/**
 * Stateless 5-step local Guess-the-Eval grader (`+-`, `±`, `=`, `∓`, `-+`) using cap-excluded
 * bimodal split-row measurement (immune to bright/dark score digits inside top/bottom 12% caps).
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * ZERO browser, WebExtension, or DOM references permitted in src/core/.
 */

import { clamp, projectNormalizedRectToFrameRect } from "../geometry/content-rect.js";
import type { EvalSymbol, FrameBuffer, NormalizedRect } from "../types.js";

/** Ordered 5-step chess evaluation symbols: White winning (0) -> Black winning (4). */
export const EVAL_SYMBOLS: readonly EvalSymbol[] = ["+-", "±", "=", "∓", "-+"] as const;

export type EvalGrade = "exact" | "near" | "far" | "ungraded";
export type EvalOutlineTone = "green" | "amber" | "red" | "neutral";

export interface EvalRatioMeasurement {
  /** White proportion w in [0, 1] measured from the cap-free bimodal split (or uniform polarity). */
  whiteRatio: number;
  /** Fraction of cap-free inner-core bar pixels matching neutral white or dark colors in [0, 1]. */
  confidence: number;
  whitePixels: number;
  darkPixels: number;
  totalPixels: number;
  /** Resolved 5-step symbol if confidence passes threshold, otherwise null. */
  bucket: EvalSymbol | null;
  bucketIndex: number | null;
}

export interface EvalGradeResult {
  grade: EvalGrade;
  confidence: number;
  actualBucket?: EvalSymbol;
  actualIndex?: number;
  guessBucket: EvalSymbol;
  guessIndex: number;
  whiteRatio?: number;
  outlineTone: EvalOutlineTone;
  revealDurationMs: number;
}

export interface EvalGraderOptions {
  /** Minimum fraction of neutral white+dark pixels inside the cap-free bar core required to grade (default 0.65). */
  minConfidence?: number;
  /** Maximum RGB channel spread (max - min) allowed for neutral white/dark pixels (default 52). */
  maxChroma?: number;
  /** Minimum Rec.601 luminance for a white eval-bar pixel (default 160). */
  whiteLumMin?: number;
  /** Maximum Rec.601 luminance for a dark eval-bar pixel (default 105). */
  darkLumMax?: number;
}

const DEFAULT_PEEK_DURATION_MS = 3000;
const FAR_EXTRA_DURATION_MS = 1500;
const MIN_CORE_PIXELS = 8;
/** Exclude top & bottom 12% score-text caps ("0.6", "-M1", "+3.48") from polarity/split fitting. */
const CAP_EXCLUSION_FRAC = 0.12;
/** Treat clean interior as decisive uniform when >= 96% of neutral pixels share one polarity. */
const UNIFORM_POLARITY_FRAC = 0.96;

/**
 * Map a white-vs-dark proportion w in [0, 1] to its 5-step eval bucket matching real
 * Chess.com and Lichess eval bar curves:
 * - `+-` (0): w >= 0.68
 * - `±`  (1): 0.54 < w < 0.68
 * - `=`  (2): 0.46 <= w <= 0.54
 * - `∓`  (3): 0.32 < w < 0.46
 * - `-+` (4): w <= 0.32
 */
export function whiteRatioToEvalBucket(w: number): { symbol: EvalSymbol; index: number } {
  const clamped = clamp(w, 0, 1);
  if (clamped >= 0.68) {
    return { symbol: "+-", index: 0 };
  }
  if (clamped > 0.54) {
    return { symbol: "±", index: 1 };
  }
  if (clamped >= 0.46) {
    return { symbol: "=", index: 2 };
  }
  if (clamped > 0.32) {
    return { symbol: "∓", index: 3 };
  }
  return { symbol: "-+", index: 4 };
}

/**
 * Measure the white proportion `w` of a masked eval bar directly from its bimodal split row
 * while excluding top/bottom 12% score-text caps and respecting both standard (white-on-bottom)
 * and flipped (white-on-top) orientations as well as horizontal bars.
 */
export function measureEvalBarWhiteRatio(
  frame: FrameBuffer | null,
  rect: NormalizedRect,
  options?: EvalGraderOptions,
): EvalRatioMeasurement {
  const empty: EvalRatioMeasurement = {
    whiteRatio: 0,
    confidence: 0,
    whitePixels: 0,
    darkPixels: 0,
    totalPixels: 0,
    bucket: null,
    bucketIndex: null,
  };

  if (
    !frame ||
    frame.width < 2 ||
    frame.height < 2 ||
    frame.data.length < frame.width * frame.height * 4
  ) {
    return empty;
  }

  const box = projectNormalizedRectToFrameRect(rect, frame.width, frame.height);
  if (!box) {
    return empty;
  }

  const minConfidence = options?.minConfidence ?? 0.65;
  const maxChroma = options?.maxChroma ?? 52;
  const whiteLumMin = options?.whiteLumMin ?? 160;
  const darkLumMax = options?.darkLumMax ?? 105;

  const isHorizontal = box.width > box.height;
  const majorStart = isHorizontal ? box.x : box.y;
  const majorLen = isHorizontal ? box.width : box.height;
  const minorStart = isHorizontal ? box.y : box.x;
  const minorLen = isHorizontal ? box.height : box.width;

  // Trim outer minor-axis rim pixels free of bevels/compression halos.
  const minorInset =
    minorLen >= 6 ? Math.max(1, Math.floor(minorLen * 0.2)) : minorLen >= 4 ? 1 : 0;
  const minor0 = clamp(minorStart + minorInset, 0, (isHorizontal ? frame.height : frame.width) - 1);
  const minor1 = clamp(
    minorStart + minorLen - minorInset,
    minor0 + 1,
    isHorizontal ? frame.height : frame.width,
  );

  // Exclude top & bottom ~12% score-text cap regions along the major axis.
  const capSkip =
    majorLen >= 24 ? Math.floor(majorLen * CAP_EXCLUSION_FRAC) : majorLen >= 12 ? 1 : 0;
  const bodyStartOffset = capSkip;
  const bodyEndOffset = Math.max(bodyStartOffset + 1, majorLen - capSkip);
  const bodyLen = bodyEndOffset - bodyStartOffset;

  const sliceWhite = new Int32Array(bodyLen);
  const sliceDark = new Int32Array(bodyLen);

  let whitePixels = 0;
  let darkPixels = 0;
  let totalPixels = 0;
  const { data, width, height } = frame;

  for (let i = 0; i < bodyLen; i++) {
    const majorCoord = majorStart + bodyStartOffset + i;
    if (isHorizontal) {
      if (majorCoord < 0 || majorCoord >= width) continue;
    } else if (majorCoord < 0 || majorCoord >= height) {
      continue;
    }

    let sw = 0;
    let sd = 0;
    for (let m = minor0; m < minor1; m++) {
      const px = isHorizontal ? majorCoord : m;
      const py = isHorizontal ? m : majorCoord;
      const idx = (py * width + px) * 4;
      const r = data[idx] ?? 0;
      const g = data[idx + 1] ?? 0;
      const b = data[idx + 2] ?? 0;

      totalPixels += 1;

      const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
      const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
      if (maxC - minC > maxChroma) {
        continue;
      }

      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum >= whiteLumMin) {
        sw += 1;
      } else if (lum <= darkLumMax) {
        sd += 1;
      }
    }

    sliceWhite[i] = sw;
    sliceDark[i] = sd;
    whitePixels += sw;
    darkPixels += sd;
  }

  if (totalPixels < MIN_CORE_PIXELS) {
    return { ...empty, totalPixels };
  }

  const classified = whitePixels + darkPixels;
  const confidence = classified / totalPixels;

  if (classified === 0 || confidence < minConfidence) {
    return {
      whiteRatio: classified > 0 ? whitePixels / classified : 0,
      confidence,
      whitePixels,
      darkPixels,
      totalPixels,
      bucket: null,
      bucketIndex: null,
    };
  }

  // Uniform decisive body (e.g. +M1, -M1, or extreme >= 0.88 / <= 0.12 bars where any split lies inside caps).
  let whiteRatio: number;
  if (whitePixels / classified >= UNIFORM_POLARITY_FRAC) {
    whiteRatio = 1;
  } else if (darkPixels / classified >= UNIFORM_POLARITY_FRAC) {
    whiteRatio = 0;
  } else {
    // O(bodyLen) prefix-sum bimodal split search over clean interior slices for both polarities:
    // - Standard (dark-first, white-second): dark on [0..k), white on [k..bodyLen)
    // - Flipped  (white-first, dark-second): white on [0..k), dark on [k..bodyLen)
    let prefWhite = 0;
    let prefDark = 0;
    let bestStdScore = -1;
    let bestStdFirst = 0;
    let bestStdLast = 0;
    let bestFlipScore = -1;
    let bestFlipFirst = 0;
    let bestFlipLast = 0;

    for (let k = 0; k <= bodyLen; k++) {
      const stdScore = prefDark + (whitePixels - prefWhite);
      if (stdScore > bestStdScore) {
        bestStdScore = stdScore;
        bestStdFirst = k;
        bestStdLast = k;
      } else if (stdScore === bestStdScore) {
        bestStdLast = k;
      }

      const flipScore = prefWhite + (darkPixels - prefDark);
      if (flipScore > bestFlipScore) {
        bestFlipScore = flipScore;
        bestFlipFirst = k;
        bestFlipLast = k;
      } else if (flipScore === bestFlipScore) {
        bestFlipLast = k;
      }

      if (k < bodyLen) {
        prefWhite += sliceWhite[k]!;
        prefDark += sliceDark[k]!;
      }
    }

    if (bestStdScore >= bestFlipScore) {
      const splitOffset = bodyStartOffset + (bestStdFirst + bestStdLast) * 0.5;
      whiteRatio = clamp((majorLen - splitOffset) / majorLen, 0, 1);
    } else {
      const splitOffset = bodyStartOffset + (bestFlipFirst + bestFlipLast) * 0.5;
      whiteRatio = clamp(splitOffset / majorLen, 0, 1);
    }
  }

  const { symbol, index } = whiteRatioToEvalBucket(whiteRatio);

  return {
    whiteRatio,
    confidence,
    whitePixels,
    darkPixels,
    totalPixels,
    bucket: symbol,
    bucketIndex: index,
  };
}

/**
 * Grade a user's 5-step Guess-the-Eval pick against the live FrameBuffer eval bar.
 *
 * Reaction durations & outline tones:
 * - exact (0 steps off): green inset border + peekDurationMs
 * - near  (1 step off):  amber inset border + peekDurationMs
 * - far   (2+ steps):    muted red inset border + (peekDurationMs + 1500)
 * - ungraded (low confidence / tainted / null buffer): neutral reveal + peekDurationMs
 */
export function gradeEvalGuess(
  frame: FrameBuffer | null,
  rect: NormalizedRect,
  guess: EvalSymbol,
  peekDurationMs = DEFAULT_PEEK_DURATION_MS,
  options?: EvalGraderOptions,
): EvalGradeResult {
  const baseDurationMs =
    Number.isFinite(peekDurationMs) && peekDurationMs >= 500
      ? Math.round(peekDurationMs)
      : DEFAULT_PEEK_DURATION_MS;

  const guessIndex = EVAL_SYMBOLS.indexOf(guess);
  const safeGuessIndex = guessIndex >= 0 ? guessIndex : 2;
  const safeGuessSymbol = EVAL_SYMBOLS[safeGuessIndex]!;

  const measurement = measureEvalBarWhiteRatio(frame, rect, options);

  if (measurement.bucket === null || measurement.bucketIndex === null) {
    return {
      grade: "ungraded",
      confidence: measurement.confidence,
      guessBucket: safeGuessSymbol,
      guessIndex: safeGuessIndex,
      outlineTone: "neutral",
      revealDurationMs: baseDurationMs,
    };
  }

  const stepDiff = Math.abs(safeGuessIndex - measurement.bucketIndex);

  if (stepDiff === 0) {
    return {
      grade: "exact",
      confidence: measurement.confidence,
      actualBucket: measurement.bucket,
      actualIndex: measurement.bucketIndex,
      guessBucket: safeGuessSymbol,
      guessIndex: safeGuessIndex,
      whiteRatio: measurement.whiteRatio,
      outlineTone: "green",
      revealDurationMs: baseDurationMs,
    };
  }

  if (stepDiff === 1) {
    return {
      grade: "near",
      confidence: measurement.confidence,
      actualBucket: measurement.bucket,
      actualIndex: measurement.bucketIndex,
      guessBucket: safeGuessSymbol,
      guessIndex: safeGuessIndex,
      whiteRatio: measurement.whiteRatio,
      outlineTone: "amber",
      revealDurationMs: baseDurationMs,
    };
  }

  return {
    grade: "far",
    confidence: measurement.confidence,
    actualBucket: measurement.bucket,
    actualIndex: measurement.bucketIndex,
    guessBucket: safeGuessSymbol,
    guessIndex: safeGuessIndex,
    whiteRatio: measurement.whiteRatio,
    outlineTone: "red",
    revealDurationMs: baseDurationMs + FAR_EXTRA_DURATION_MS,
  };
}
