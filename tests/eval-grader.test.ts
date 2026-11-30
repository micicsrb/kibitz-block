/**
 * Unit tests for stateless 5-step Guess-the-Eval pixel-ratio grader (`+-`, `±`, `=`, `∓`, `-+`).
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { describe, expect, it } from "vitest";
import {
  gradeEvalGuess,
  measureEvalBarWhiteRatio,
  whiteRatioToEvalBucket,
} from "../src/core/sampling/eval-grader.js";
import type { FrameBuffer, NormalizedRect } from "../src/core/types.js";

/**
 * Create a synthetic 200x200 FrameBuffer containing a vertical eval bar inside `barRect`
 * whose bottom `whiteFraction` is white (242,242,242) and top remainder is dark (42,40,38).
 */
function makeEvalBarFrame(
  whiteFraction: number,
  options?: {
    width?: number;
    height?: number;
    whiteRgb?: [number, number, number];
    darkRgb?: [number, number, number];
    flipped?: boolean;
  },
): { frame: FrameBuffer; rect: NormalizedRect } {
  const width = options?.width ?? 200;
  const height = options?.height ?? 200;
  const data = new Uint8ClampedArray(width * height * 4);
  const [wr, wg, wb] = options?.whiteRgb ?? [242, 242, 242];
  const [dr, dg, db] = options?.darkRgb ?? [42, 40, 38];

  // Fill frame background with neutral studio slate
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 30;
    data[i + 1] = 34;
    data[i + 2] = 42;
    data[i + 3] = 255;
  }

  // Bar occupies x in [20, 40), y in [10, 190) -> 20x180 px
  const bx0 = 20;
  const bx1 = 40;
  const by0 = 10;
  const by1 = 190;
  const barH = by1 - by0;
  const whiteRows = Math.round(barH * whiteFraction);

  for (let y = by0; y < by1; y++) {
    const offsetFromTop = y - by0;
    const isWhite = options?.flipped
      ? offsetFromTop < whiteRows
      : offsetFromTop >= barH - whiteRows;

    for (let x = bx0; x < bx1; x++) {
      const idx = (y * width + x) * 4;
      data[idx] = isWhite ? wr : dr;
      data[idx + 1] = isWhite ? wg : dg;
      data[idx + 2] = isWhite ? wb : db;
      data[idx + 3] = 255;
    }
  }

  return {
    frame: { data, width, height },
    rect: {
      x: bx0 / width,
      y: by0 / height,
      w: (bx1 - bx0) / width,
      h: (by1 - by0) / height,
    },
  };
}

describe("eval-grader — 5-step pixel-ratio Guess-the-Eval", () => {
  it("maps white pixel proportions w to exact 5-step threshold buckets", () => {
    expect(whiteRatioToEvalBucket(1.0)).toEqual({ symbol: "+-", index: 0 });
    expect(whiteRatioToEvalBucket(0.72)).toEqual({ symbol: "+-", index: 0 });
    expect(whiteRatioToEvalBucket(0.7199)).toEqual({ symbol: "±", index: 1 });
    expect(whiteRatioToEvalBucket(0.57)).toEqual({ symbol: "±", index: 1 });
    expect(whiteRatioToEvalBucket(0.5699)).toEqual({ symbol: "=", index: 2 });
    expect(whiteRatioToEvalBucket(0.5)).toEqual({ symbol: "=", index: 2 });
    expect(whiteRatioToEvalBucket(0.4301)).toEqual({ symbol: "=", index: 2 });
    expect(whiteRatioToEvalBucket(0.43)).toEqual({ symbol: "∓", index: 3 });
    expect(whiteRatioToEvalBucket(0.2801)).toEqual({ symbol: "∓", index: 3 });
    expect(whiteRatioToEvalBucket(0.28)).toEqual({ symbol: "-+", index: 4 });
    expect(whiteRatioToEvalBucket(0.0)).toEqual({ symbol: "-+", index: 4 });
  });

  it("grades exact, near (1 step), and far (2+ steps) with correct outlines and durations", () => {
    const { frame, rect } = makeEvalBarFrame(0.5); // "=" (index 2)

    const exact = gradeEvalGuess(frame, rect, "=", 3000);
    expect(exact.grade).toBe("exact");
    expect(exact.actualBucket).toBe("=");
    expect(exact.outlineTone).toBe("green");
    expect(exact.revealDurationMs).toBe(3000);
    expect(exact.confidence).toBeGreaterThan(0.95);

    const nearUp = gradeEvalGuess(frame, rect, "±", 3000);
    expect(nearUp.grade).toBe("near");
    expect(nearUp.actualBucket).toBe("=");
    expect(nearUp.outlineTone).toBe("amber");
    expect(nearUp.revealDurationMs).toBe(3000);

    const nearDown = gradeEvalGuess(frame, rect, "∓", 2500);
    expect(nearDown.grade).toBe("near");
    expect(nearDown.outlineTone).toBe("amber");
    expect(nearDown.revealDurationMs).toBe(2500);

    const far = gradeEvalGuess(frame, rect, "+-", 3000);
    expect(far.grade).toBe("far");
    expect(far.actualBucket).toBe("=");
    expect(far.outlineTone).toBe("red");
    expect(far.revealDurationMs).toBe(4500);

    const farBlack = gradeEvalGuess(frame, rect, "-+", 2000);
    expect(farBlack.grade).toBe("far");
    expect(farBlack.outlineTone).toBe("red");
    expect(farBlack.revealDurationMs).toBe(3500);
  });

  it("handles flipped bars and 100% white / 100% black decisive bars accurately", () => {
    const whiteWinning = makeEvalBarFrame(0.85, { flipped: true });
    expect(gradeEvalGuess(whiteWinning.frame, whiteWinning.rect, "+-").grade).toBe("exact");

    const mateWhite = makeEvalBarFrame(1.0);
    expect(measureEvalBarWhiteRatio(mateWhite.frame, mateWhite.rect).bucket).toBe("+-");

    const mateBlack = makeEvalBarFrame(0.0);
    expect(measureEvalBarWhiteRatio(mateBlack.frame, mateBlack.rect).bucket).toBe("-+");

    const blackBetter = makeEvalBarFrame(0.35);
    expect(measureEvalBarWhiteRatio(blackBetter.frame, blackBetter.rect).bucket).toBe("∓");
  });

  it("returns ungraded neutral reveal on non-standard colored bars, mid-gray noise, or null/tainted frames", () => {
    // Non-standard saturated green vs purple bar -> low neutral confidence
    const colorful = makeEvalBarFrame(0.5, {
      whiteRgb: [34, 197, 94],
      darkRgb: [168, 85, 247],
    });
    const colorResult = gradeEvalGuess(colorful.frame, colorful.rect, "=", 3000);
    expect(colorResult.grade).toBe("ungraded");
    expect(colorResult.actualBucket).toBeUndefined();
    expect(colorResult.outlineTone).toBe("neutral");
    expect(colorResult.revealDurationMs).toBe(3000);
    expect(colorResult.confidence).toBeLessThan(0.1);

    // Mid-gray bar (ambiguous luminance)
    const midGray = makeEvalBarFrame(0.5, {
      whiteRgb: [130, 130, 130],
      darkRgb: [125, 125, 125],
    });
    expect(gradeEvalGuess(midGray.frame, midGray.rect, "=", 3200)).toMatchObject({
      grade: "ungraded",
      outlineTone: "neutral",
      revealDurationMs: 3200,
    });

    // Null / tainted canvas buffer
    const tainted = gradeEvalGuess(null, colorful.rect, "+-", 2800);
    expect(tainted).toMatchObject({
      grade: "ungraded",
      confidence: 0,
      outlineTone: "neutral",
      revealDurationMs: 2800,
    });
    expect(tainted.actualBucket).toBeUndefined();
  });
});
