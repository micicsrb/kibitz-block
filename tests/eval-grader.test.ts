/**
 * Unit tests for stateless 5-step Guess-the-Eval grader (`+-`, `±`, `=`, `∓`, `-+`).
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
 * whose bottom `whiteFraction` is white (242,242,242) and top remainder is dark (42,40,38),
 * optionally drawing bright/dark cap score digits inside the top/bottom 10% cap.
 */
function makeEvalBarFrame(
  whiteFraction: number,
  options?: {
    width?: number;
    height?: number;
    whiteRgb?: [number, number, number];
    darkRgb?: [number, number, number];
    flipped?: boolean;
    capText?: "top-bright" | "bottom-bright" | "top-dark" | "bottom-dark";
    centerTick?: boolean;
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

  // Optional red midpoint tick at 50% (like Olympiad/Chess.com themes)
  if (options?.centerTick) {
    const midY = by0 + Math.floor(barH / 2);
    for (let x = bx0; x < bx1; x++) {
      const idx = (midY * width + x) * 4;
      data[idx] = 215;
      data[idx + 1] = 40;
      data[idx + 2] = 45;
      data[idx + 3] = 255;
    }
  }

  // Optional bright/dark score digits inside top or bottom 10% cap (e.g., "0.6" or "-M1")
  if (options?.capText) {
    const isTop = options.capText.startsWith("top");
    const isBright = options.capText.endsWith("bright");
    const cy0 = isTop ? by0 + 2 : by1 - 16;
    const cy1 = isTop ? by0 + 16 : by1 - 2;
    const [tr, tg, tb] = isBright ? [252, 252, 252] : [20, 20, 20];
    for (let y = cy0; y < cy1; y++) {
      for (let x = bx0 + 3; x < bx1 - 3; x++) {
        const idx = (y * width + x) * 4;
        data[idx] = tr;
        data[idx + 1] = tg;
        data[idx + 2] = tb;
        data[idx + 3] = 255;
      }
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

describe("eval-grader: 5-step Guess-the-Eval", () => {
  it("maps white proportions w to exact tightened 5-step threshold buckets", () => {
    expect(whiteRatioToEvalBucket(1.0)).toEqual({ symbol: "+-", index: 0 });
    expect(whiteRatioToEvalBucket(0.68)).toEqual({ symbol: "+-", index: 0 });
    expect(whiteRatioToEvalBucket(0.6799)).toEqual({ symbol: "±", index: 1 });
    expect(whiteRatioToEvalBucket(0.5401)).toEqual({ symbol: "±", index: 1 });
    expect(whiteRatioToEvalBucket(0.54)).toEqual({ symbol: "=", index: 2 });
    expect(whiteRatioToEvalBucket(0.5)).toEqual({ symbol: "=", index: 2 });
    expect(whiteRatioToEvalBucket(0.46)).toEqual({ symbol: "=", index: 2 });
    expect(whiteRatioToEvalBucket(0.4599)).toEqual({ symbol: "∓", index: 3 });
    expect(whiteRatioToEvalBucket(0.445)).toEqual({ symbol: "∓", index: 3 });
    expect(whiteRatioToEvalBucket(0.3201)).toEqual({ symbol: "∓", index: 3 });
    expect(whiteRatioToEvalBucket(0.32)).toEqual({ symbol: "-+", index: 4 });
    expect(whiteRatioToEvalBucket(0.0)).toEqual({ symbol: "-+", index: 4 });
  });

  it("grades exact, near (1 step), and far (2+ steps) with correct outlines and durations", () => {
    const { frame, rect } = makeEvalBarFrame(0.5, { centerTick: true }); // "=" (index 2)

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

  it("ignores bright/dark cap score digits (-0.6 with '0.6' cap text grades as '∓', 0.0 to ±0.4 grades as '=')", () => {
    // -0.6 eval (~44.5% white bottom) WITH heavy bright white "0.6" digits inside top dark cap.
    const minus06 = makeEvalBarFrame(0.445, { capText: "top-bright" });
    const mMinus06 = measureEvalBarWhiteRatio(minus06.frame, minus06.rect);
    expect(mMinus06.whiteRatio).toBeGreaterThan(0.43);
    expect(mMinus06.whiteRatio).toBeLessThan(0.46);
    expect(mMinus06.bucket).toBe("∓");
    expect(gradeEvalGuess(minus06.frame, minus06.rect, "∓").grade).toBe("exact");

    // 0.0 to ±0.4 range (~0.465 to ~0.535) with cap text grades strictly as "=".
    const plus04 = makeEvalBarFrame(0.535, { capText: "bottom-dark" });
    expect(measureEvalBarWhiteRatio(plus04.frame, plus04.rect).bucket).toBe("=");

    const minus04 = makeEvalBarFrame(0.465, { capText: "top-bright" });
    expect(measureEvalBarWhiteRatio(minus04.frame, minus04.rect).bucket).toBe("=");

    // 100% dark mate bar with bright "-M1" text in top cap still grades cleanly as "-+".
    const darkMateWithText = makeEvalBarFrame(0.0, { capText: "top-bright" });
    expect(measureEvalBarWhiteRatio(darkMateWithText.frame, darkMateWithText.rect).bucket).toBe(
      "-+",
    );
  });

  it("handles flipped boards and decisive 100% white / 100% black bars accurately", () => {
    // Flipped board with -0.6 (white on top 44.5%, dark on bottom 55.5%, bright "0.6" in bottom dark cap)
    const flippedMinus06 = makeEvalBarFrame(0.445, {
      flipped: true,
      capText: "bottom-bright",
    });
    const mFlipped = measureEvalBarWhiteRatio(flippedMinus06.frame, flippedMinus06.rect);
    expect(mFlipped.whiteRatio).toBeCloseTo(0.445, 2);
    expect(mFlipped.bucket).toBe("∓");
    expect(gradeEvalGuess(flippedMinus06.frame, flippedMinus06.rect, "∓").grade).toBe("exact");

    // Flipped board with White winning (white on top 85%)
    const whiteWinning = makeEvalBarFrame(0.85, { flipped: true, capText: "top-dark" });
    expect(gradeEvalGuess(whiteWinning.frame, whiteWinning.rect, "+-").grade).toBe("exact");

    // Flipped board with White slightly better (+0.9 -> ~0.60 white on top)
    const flippedWhiteBetter = makeEvalBarFrame(0.6, { flipped: true, capText: "top-dark" });
    expect(measureEvalBarWhiteRatio(flippedWhiteBetter.frame, flippedWhiteBetter.rect).bucket).toBe(
      "±",
    );

    const mateWhite = makeEvalBarFrame(1.0, { capText: "bottom-dark" });
    expect(measureEvalBarWhiteRatio(mateWhite.frame, mateWhite.rect).bucket).toBe("+-");

    const mateBlack = makeEvalBarFrame(0.0);
    expect(measureEvalBarWhiteRatio(mateBlack.frame, mateBlack.rect).bucket).toBe("-+");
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
