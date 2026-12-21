/**
 * Targeted ROI verification tests (`verifyEvalRoi`) for Stage 4 presets and camera-cut suppression.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { describe, expect, it } from "vitest";
import { computeRectIou, verifyEvalRoi, verifyEvalRois } from "../src/core/cv/eval-detector.js";
import {
  analyzeSceneChangeOutsideRects,
  computeSceneDelta,
  computeSceneSignature,
} from "../src/core/cv/features.js";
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
    // Flush seam extends ~0.0009 across boardX to cover YUV 4:2:0 chroma bleed without touching rank digits.
    const boardLeftNorm = boardX / frame.width;
    expect(res.refinedRect!.x + res.refinedRect!.w).toBeGreaterThanOrEqual(boardLeftNorm + 0.0005);
    expect(res.refinedRect!.x + res.refinedRect!.w).toBeLessThanOrEqual(boardLeftNorm + 0.0014);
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

  it("batch-verifies multiple candidate ROIs with a shared GrayFrame and detects scene deltas", () => {
    const frame = createFrame(480, 270, [24, 26, 32]);
    drawChessboard(frame, {
      x: 128,
      y: 28,
      size: 208,
      lightSquare: [238, 238, 210],
      darkSquare: [118, 150, 86],
      withPieces: true,
    });
    const gt = drawEvalBar(frame, {
      x: 118,
      y: 28,
      width: 10,
      height: 208,
      topColor: [64, 61, 57],
      bottomColor: [255, 255, 255],
      splitFrac: 0.45,
    });

    const missRoi = { x: 0.02, y: 0.1, w: 0.02, h: 0.75 };
    const results = verifyEvalRois(frame, [
      { rect: missRoi, boardSide: "right" },
      { rect: gt, boardSide: "right" },
    ]);

    expect(results).toHaveLength(2);
    expect(results[0]?.present).toBe(false);
    expect(results[1]?.present).toBe(true);
    expect(results[1]?.boardSide).toBe("right");

    const sigA = computeSceneSignature(frame);
    const sigSame = computeSceneSignature(frame);
    expect(computeSceneDelta(sigA, sigSame)).toBe(0);

    const brightCut = createFrame(480, 270, [215, 195, 175]);
    const sigCut = computeSceneSignature(brightCut);
    expect(computeSceneDelta(sigA, sigCut)).toBeGreaterThan(50);

    // A localized LIVE BOARD pop-in outside locked masks triggers outside scene-change cells,
    // while changes strictly inside an already-locked eval bar are ignored.
    const withPopIn = createFrame(480, 270, [24, 26, 32]);
    withPopIn.data.set(frame.data);
    fillRect(withPopIn, 330, 120, 140, 140, [235, 235, 215]);
    const sigPop = computeSceneSignature(withPopIn);
    const outside = analyzeSceneChangeOutsideRects(sigA, sigPop, [gt]);
    expect(outside.changedCells).toBeGreaterThanOrEqual(4);
  });

  it("trims a merged same-color header cap in verifyEvalRoi instead of falsely rejecting the ROI", () => {
    const frame = createFrame(480, 270, [20, 20, 24]);
    // Dark 18 px header bar spanning the eval bar + mini board top (same color as bar's dark top)
    fillRect(frame, 368, 148, 86, 18, [62, 60, 58]);
    fillRect(frame, 376, 154, 28, 6, [235, 235, 235]); // "LIVE" label inside header
    drawChessboard(frame, {
      x: 374,
      y: 166,
      size: 80,
      lightSquare: [236, 236, 214],
      darkSquare: [115, 149, 82],
      withPieces: true,
    });
    const gtMini = drawEvalBar(frame, {
      x: 368,
      y: 166,
      width: 5,
      height: 80,
      topColor: [62, 60, 58],
      bottomColor: [255, 255, 255],
      splitFrac: 0.5,
    });

    // Overshoot ROI starting 18 px into the merged same-color header above the eval bar.
    const mergedRoi = {
      x: 368 / 480,
      y: 148 / 270,
      w: 5 / 480,
      h: (246 - 148) / 270,
    };
    const res = verifyEvalRoi(frame, mergedRoi, "right");
    expect(res.present).toBe(true);
    expect(res.boardSide).toBe("right");
    expect(res.refinedRect).toBeDefined();
    // Trimmed top should lock near the actual eval bar top (y=166) rather than y=148.
    expect(res.refinedRect!.y).toBeGreaterThanOrEqual(gtMini.y - 0.015);
    expect(computeRectIou(res.refinedRect!, gtMini)).toBeGreaterThanOrEqual(0.75);
  });

  it("populates tight sub-pixel boardRect on verified ROIs and omits boardRect on misses", () => {
    const frame = createFrame(480, 270, [24, 26, 32]);
    const boardX = 128;
    const boardY = 28;
    const boardSize = 208;
    drawChessboard(frame, {
      x: boardX,
      y: boardY,
      size: boardSize,
      lightSquare: [238, 238, 210],
      darkSquare: [118, 150, 86],
      withPieces: true,
    });
    const gtBar = drawEvalBar(frame, {
      x: boardX - 10,
      y: boardY,
      width: 10,
      height: boardSize,
      topColor: [64, 61, 57],
      bottomColor: [255, 255, 255],
      splitFrac: 0.46,
    });
    const gtBoard = {
      x: Number((boardX / frame.width).toFixed(4)),
      y: Number((boardY / frame.height).toFixed(4)),
      w: Number((boardSize / frame.width).toFixed(4)),
      h: Number((boardSize / frame.height).toFixed(4)),
    };

    const hit = verifyEvalRoi(frame, gtBar, "right");
    expect(hit.present).toBe(true);
    expect(hit.boardRect).toBeDefined();
    expect(computeRectIou(hit.boardRect!, gtBoard)).toBeGreaterThanOrEqual(0.98);
    expect(Math.abs(hit.boardRect!.x - gtBoard.x)).toBeLessThanOrEqual(0.0015);
    expect(Math.abs(hit.boardRect!.y - gtBoard.y)).toBeLessThanOrEqual(0.0025);

    const miss = verifyEvalRoi(frame, { x: 0.02, y: 0.1, w: 0.02, h: 0.75 }, "right");
    expect(miss.present).toBe(false);
    expect(miss.boardRect).toBeUndefined();
  });
});
