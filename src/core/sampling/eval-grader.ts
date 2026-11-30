/**
 * Stateless 5-step local Guess-the-Eval pixel-ratio grader (`+-`, `±`, `=`, `∓`, `-+`).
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
  /** White pixel proportion w in [0, 1] among classified neutral white/dark pixels. */
  whiteRatio: number;
  /** Fraction of inner-core bar pixels matching neutral white or dark colors in [0, 1]. */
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
  /** Minimum fraction of neutral white+dark pixels inside the bar core required to grade (default 0.65). */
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

/**
 * Map a white-vs-dark pixel proportion w in [0, 1] to its canonical 5-step eval bucket:
 * - `+-` (0): w >= 0.72
 * - `±`  (1): 0.57 <= w < 0.72
 * - `=`  (2): 0.43 < w < 0.57
 * - `∓`  (3): 0.28 < w <= 0.43
 * - `-+` (4): w <= 0.28
 */
export function whiteRatioToEvalBucket(w: number): { symbol: EvalSymbol; index: number } {
  const clamped = clamp(w, 0, 1);
  if (clamped >= 0.72) {
    return { symbol: "+-", index: 0 };
  }
  if (clamped >= 0.57) {
    return { symbol: "±", index: 1 };
  }
  if (clamped > 0.43) {
    return { symbol: "=", index: 2 };
  }
  if (clamped > 0.28) {
    return { symbol: "∓", index: 3 };
  }
  return { symbol: "-+", index: 4 };
}

/**
 * Measure the white-vs-dark pixel proportion `w` inside the inner core of a masked eval bar.
 * Orientation-invariant (works for vertical, flipped, and horizontal standard monochrome eval bars).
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

  // Trim outer rim/border pixels to inspect the inner core free of compression bleed or outline chrome.
  const insetX = isHorizontal
    ? box.width >= 12
      ? Math.max(1, Math.floor(box.width * 0.04))
      : box.width >= 6
        ? 1
        : 0
    : box.width >= 6
      ? Math.max(1, Math.floor(box.width * 0.2))
      : box.width >= 4
        ? 1
        : 0;

  const insetY = isHorizontal
    ? box.height >= 6
      ? Math.max(1, Math.floor(box.height * 0.2))
      : box.height >= 4
        ? 1
        : 0
    : box.height >= 12
      ? Math.max(1, Math.floor(box.height * 0.04))
      : box.height >= 6
        ? 1
        : 0;

  const x0 = box.x + insetX;
  const y0 = box.y + insetY;
  const x1 = Math.max(x0 + 1, box.x + box.width - insetX);
  const y1 = Math.max(y0 + 1, box.y + box.height - insetY);

  const clampedX0 = clamp(x0, 0, frame.width - 1);
  const clampedY0 = clamp(y0, 0, frame.height - 1);
  const clampedX1 = clamp(x1, clampedX0 + 1, frame.width);
  const clampedY1 = clamp(y1, clampedY0 + 1, frame.height);

  const totalPixels = (clampedX1 - clampedX0) * (clampedY1 - clampedY0);
  if (totalPixels < MIN_CORE_PIXELS) {
    return { ...empty, totalPixels };
  }

  let whitePixels = 0;
  let darkPixels = 0;
  const { data, width } = frame;

  for (let y = clampedY0; y < clampedY1; y++) {
    const rowBase = y * width * 4;
    for (let x = clampedX0; x < clampedX1; x++) {
      const idx = rowBase + x * 4;
      const r = data[idx] ?? 0;
      const g = data[idx + 1] ?? 0;
      const b = data[idx + 2] ?? 0;

      const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
      const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
      const chroma = maxC - minC;
      if (chroma > maxChroma) {
        continue;
      }

      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum >= whiteLumMin) {
        whitePixels += 1;
      } else if (lum <= darkLumMax) {
        darkPixels += 1;
      }
    }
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

  const whiteRatio = whitePixels / classified;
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
 * - exact (0 steps off): green outline + peekDurationMs
 * - near  (1 step off):  amber outline + peekDurationMs
 * - far   (2+ steps):    muted red outline + (peekDurationMs + 1500)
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
