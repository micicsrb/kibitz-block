/**
 * Targeted ROI verification tests (`verifyEvalRoi`) for Stage 4 presets and camera-cut suppression.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { describe, expect, it } from "vitest";
import { computeRectIou, verifyEvalRoi } from "../src/core/cv/eval-detector.js";
import {
  createFrame,
  drawChessboard,
  drawEvalBar,
  drawWebcamBox,
  fillRect,
} from "./helpers/synthetic-chess.js";

describe("verifyEvalRoi", () => {
  it("verifies a present bimodal eval bar ROI and returns tight refinedRect", () => {
    const frame = createFrame(480, 270, [24, 26, 32]);
    const boardX = 128;
    drawChessboard(frame, {
      x: boardX,
      y: 28,
      size: 208,
      lightSquare: [238, 238, 210],
      darkSquare: [118, 150, 86],
      withPieces: true,
    });
    const gt = drawEvalBar(frame, {
      x: boardX - 10,
      y: 28,
      width: 10,
      height: 208,
      topColor: [64, 61, 57],
      bottomColor: [255, 255, 255],
      splitFrac: 0.42,
      scoreTextAt: "bottom",
    });

    // Slight 1 px horizontal jitter in stored preset ROI should still verify and refine cleanly.
    const jitteredRoi = {
      x: gt.x - 0.002,
      y: gt.y,
      w: gt.w + 0.002,
      h: gt.h,
    };

    const res = verifyEvalRoi(frame, jitteredRoi);
    expect(res.present).toBe(true);
    expect(res.boardSide).toBe("right");
    expect(res.kind).toBe("bimodal");
    expect(res.confidence).toBeGreaterThanOrEqual(0.75);
    expect(res.refinedRect).toBeDefined();
    expect(computeRectIou(res.refinedRect!, gt)).toBeGreaterThanOrEqual(0.85);
    expect(res.refinedRect!.x + res.refinedRect!.w).toBeLessThanOrEqual(boardX / frame.width + 1e-6);
  });

  it("verifies a right-side Lichess ROI with explicit boardSide='left' and rejects wrong boardSide", () => {
    const frame = createFrame(480, 270, [22, 22, 24]);
    drawChessboard(frame, {
      x: 96,
      y: 24,
      size: 216,
      lightSquare: [240, 217, 181],
      darkSquare: [181, 136, 99],
      withPieces: true,
    });
    const gt = drawEvalBar(frame, {
      x: 312,
      y: 24,
      width: 8,
      height: 216,
      topColor: [94, 92, 88],
      bottomColor: [168, 168, 165],
      splitFrac: 0.58,
    });

    const okRes = verifyEvalRoi(frame, gt, "left");
    expect(okRes.present).toBe(true);
    expect(okRes.boardSide).toBe("left");

    const wrongSide = verifyEvalRoi(frame, gt, "right");
    expect(wrongSide.present).toBe(false);
  });

  it("verifies a 100% solid white mate bar ROI", () => {
    const frame = createFrame(480, 270, [52, 28, 108]);
    drawChessboard(frame, {
      x: 140,
      y: 24,
      size: 208,
      lightSquare: [255, 255, 255],
      darkSquare: [132, 114, 186],
      withPieces: true,
    });
    const gt = drawEvalBar(frame, {
      x: 126,
      y: 24,
      width: 10,
      height: 208,
      topColor: [255, 255, 255],
      bottomColor: [255, 255, 255],
      splitFrac: 1,
      scoreTextAt: "bottom",
    });

    const res = verifyEvalRoi(frame, gt);
    expect(res.present).toBe(true);
    expect(res.kind).toBe("uniform");
    expect(res.boardSide).toBe("right");
  });

  it("returns present=false during camera cuts so presets never cover commentators", () => {
    const cameraCut = createFrame(480, 270, [190, 95, 60]);
    drawWebcamBox(cameraCut, 40, 10, 400, 250);

    const presetRoi = { x: 0.2458, y: 0.1037, w: 0.0208, h: 0.7704 };
    const res = verifyEvalRoi(cameraCut, presetRoi);
    expect(res.present).toBe(false);
  });

  it("returns present=false when a layout shifted away from a stale preset ROI", () => {
    const frame = createFrame(480, 270, [24, 26, 32]);
    // Board moved to the right half of the frame while stale ROI still points to the left side.
    drawChessboard(frame, {
      x: 240,
      y: 28,
      size: 208,
      lightSquare: [238, 238, 210],
      darkSquare: [118, 150, 86],
      withPieces: true,
    });
    drawEvalBar(frame, {
      x: 228,
      y: 28,
      width: 10,
      height: 208,
      topColor: [64, 61, 57],
      bottomColor: [255, 255, 255],
      splitFrac: 0.5,
    });

    const staleRoi = { x: 0.04, y: 0.1037, w: 0.0208, h: 0.7704 };
    expect(verifyEvalRoi(frame, staleRoi).present).toBe(false);
  });

  it("returns present=false for a board-no-eval rank-coordinate gutter ROI", () => {
    const frame = createFrame(480, 270, [0, 0, 0]);
    const boardX = 128;
    const boardY = 12;
    const size = 240;
    drawChessboard(frame, {
      x: boardX,
      y: boardY,
      size,
      lightSquare: [232, 205, 165],
      darkSquare: [148, 106, 86],
      withPieces: true,
    });
    fillRect(frame, boardX - 10, boardY, 10, size, [255, 255, 255]);
    const sq = size / 8;
    for (let rank = 0; rank < 8; rank++) {
      fillRect(frame, boardX - 7, Math.round(boardY + (rank + 0.5) * sq) - 3, 4, 6, [25, 25, 25]);
    }

    const gutterRoi = {
      x: (boardX - 10) / 480,
      y: boardY / 270,
      w: 10 / 480,
      h: size / 270,
    };
    expect(verifyEvalRoi(frame, gutterRoi).present).toBe(false);
  });
});
