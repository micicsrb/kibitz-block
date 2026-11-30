/**
 * Synthetic CV eval-bar detection regression suite covering all broadcast layouts and edge cases.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { describe, expect, it } from "vitest";
import { computeRectIou, detectEvalBars } from "../src/core/cv/eval-detector.js";
import {
  addDeterministicNoise,
  createFrame,
  drawChessboard,
  drawEvalBar,
  drawWebcamBox,
  fillRect,
} from "./helpers/synthetic-chess.js";

describe("detectEvalBars (synthetic CV regression suite)", () => {
  it("detects a Chess.com dark-theme bimodal eval bar with gap and bottom score text", () => {
    const frame = createFrame(480, 270, [22, 21, 19]);
    drawChessboard(frame, {
      x: 112,
      y: 22,
      size: 224,
      lightSquare: [238, 238, 210],
      darkSquare: [118, 150, 86],
      withPieces: true,
      highlightCells: [
        [4, 4, [246, 246, 105]],
        [6, 4, [186, 202, 43]],
      ],
    });
    const gt = drawEvalBar(frame, {
      x: 96,
      y: 22,
      width: 10,
      height: 224,
      topColor: [64, 61, 57],
      bottomColor: [255, 255, 255],
      splitFrac: 0.44,
      scoreTextAt: "bottom",
    });

    const dets = detectEvalBars(frame);
    expect(dets).toHaveLength(1);
    const det = dets[0]!;
    expect(det.boardSide).toBe("right");
    expect(det.kind).toBe("bimodal");
    expect(computeRectIou(det.rect, gt)).toBeGreaterThanOrEqual(0.85);
  });

  it("detects a flush 0px-gap Chess.com purple/white board with ZERO board encroachment", () => {
    const frame = createFrame(480, 270, [34, 24, 58]);
    const boardX = 148;
    drawChessboard(frame, {
      x: boardX,
      y: 32,
      size: 200,
      lightSquare: [250, 250, 252],
      darkSquare: [142, 124, 195],
      withPieces: true,
    });
    const gt = drawEvalBar(frame, {
      x: boardX - 8,
      y: 32,
      width: 8,
      height: 200,
      topColor: [62, 60, 58],
      bottomColor: [255, 255, 255],
      splitFrac: 0.55,
      scoreTextAt: "bottom",
    });

    const dets = detectEvalBars(frame);
    expect(dets).toHaveLength(1);
    const det = dets[0]!;
    expect(det.boardSide).toBe("right");
    expect(det.kind).toBe("bimodal");
    expect(computeRectIou(det.rect, gt)).toBeGreaterThanOrEqual(0.85);
    // Board-facing right edge MUST NOT cross into boardX (strict zero board encroachment).
    expect(det.rect.x + det.rect.w).toBeLessThanOrEqual(boardX / frame.width + 1e-6);
  });

  it("detects a Lichess right-side beveled low-contrast eval bar (boardSide: left)", () => {
    const frame = createFrame(480, 270, [22, 21, 18]);
    const boardX = 110;
    const boardSize = 216;
    drawChessboard(frame, {
      x: boardX,
      y: 26,
      size: boardSize,
      lightSquare: [240, 217, 181],
      darkSquare: [181, 136, 99],
      withPieces: true,
    });
    const barX = boardX + boardSize; // flush right side
    const gt = drawEvalBar(frame, {
      x: barX,
      y: 26,
      width: 8,
      height: boardSize,
      topColor: [98, 96, 93],
      bottomColor: [158, 158, 156],
      splitFrac: 0.52,
      insetShadowDelta: 34,
    });

    const dets = detectEvalBars(frame);
    expect(dets).toHaveLength(1);
    const det = dets[0]!;
    expect(det.boardSide).toBe("left");
    expect(det.kind).toBe("bimodal");
    expect(computeRectIou(det.rect, gt)).toBeGreaterThanOrEqual(0.80);
    // Board-facing left edge MUST NOT cross left into the chessboard.
    expect(det.rect.x).toBeGreaterThanOrEqual(barX / frame.width - 1e-6);
  });

  it("detects a 100% solid white mate eval bar (uniform)", () => {
    const frame = createFrame(480, 270, [68, 32, 128]);
    drawChessboard(frame, {
      x: 136,
      y: 20,
      size: 216,
      lightSquare: [255, 255, 255],
      darkSquare: [132, 114, 186],
      withPieces: true,
    });
    const gt = drawEvalBar(frame, {
      x: 122,
      y: 20,
      width: 10,
      height: 216,
      topColor: [255, 255, 255],
      bottomColor: [255, 255, 255],
      splitFrac: 1,
      scoreTextAt: "bottom",
    });

    const dets = detectEvalBars(frame);
    expect(dets).toHaveLength(1);
    const det = dets[0]!;
    expect(det.boardSide).toBe("right");
    expect(det.kind).toBe("uniform");
    expect(computeRectIou(det.rect, gt)).toBeGreaterThanOrEqual(0.85);
  });

  it("detects a 100% solid dark mate eval bar (uniform)", () => {
    const frame = createFrame(480, 270, [215, 130, 225]);
    drawChessboard(frame, {
      x: 152,
      y: 42,
      size: 184,
      lightSquare: [248, 248, 250],
      darkSquare: [134, 118, 178],
      withPieces: true,
    });
    const gt = drawEvalBar(frame, {
      x: 138,
      y: 42,
      width: 10,
      height: 184,
      topColor: [64, 61, 57],
      bottomColor: [64, 61, 57],
      splitFrac: 1,
      scoreTextAt: "top",
    });

    const dets = detectEvalBars(frame);
    expect(dets).toHaveLength(1);
    const det = dets[0]!;
    expect(det.boardSide).toBe("right");
    expect(det.kind).toBe("uniform");
    expect(computeRectIou(det.rect, gt)).toBeGreaterThanOrEqual(0.85);
  });

  it("detects all 4 eval bars in a multi-board quad layout", () => {
    const frame = createFrame(480, 270, [18, 22, 30]);
    const quadOrigins: ReadonlyArray<readonly [number, number]> = [
      [34, 18],
      [266, 18],
      [34, 148],
      [266, 148],
    ];
    const gtRects = quadOrigins.map(([bx, by], idx) => {
      const size = 104;
      drawChessboard(frame, {
        x: bx,
        y: by,
        size,
        lightSquare: [238, 238, 210],
        darkSquare: [118, 150, 86],
        withPieces: true,
      });
      return drawEvalBar(frame, {
        x: bx - 6,
        y: by,
        width: 5,
        height: size,
        topColor: [55, 55, 55],
        bottomColor: [250, 250, 250],
        splitFrac: 0.3 + idx * 0.14,
      });
    });

    const dets = detectEvalBars(frame);
    expect(dets).toHaveLength(4);
    for (const gt of gtRects) {
      const bestIou = Math.max(...dets.map((d) => computeRectIou(d.rect, gt)));
      expect(bestIou).toBeGreaterThanOrEqual(0.75);
    }
  });

  it("detects main + mini board when a dark LIVE header bar touches the mini eval bar top", () => {
    const frame = createFrame(480, 270, [20, 20, 24]);

    // Main board on left
    drawChessboard(frame, {
      x: 42,
      y: 34,
      size: 200,
      lightSquare: [236, 236, 214],
      darkSquare: [115, 149, 82],
      withPieces: true,
    });
    const gtMain = drawEvalBar(frame, {
      x: 34,
      y: 34,
      width: 8,
      height: 200,
      topColor: [62, 60, 58],
      bottomColor: [255, 255, 255],
      splitFrac: 0.48,
    });

    // Dark "LIVE" header bar touching top of mini board + mini eval bar
    fillRect(frame, 368, 152, 86, 14, [62, 60, 58]);
    fillRect(frame, 376, 156, 26, 6, [235, 235, 235]); // "LIVE" text block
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

    const dets = detectEvalBars(frame);
    expect(dets).toHaveLength(2);
    expect(Math.max(...dets.map((d) => computeRectIou(d.rect, gtMain)))).toBeGreaterThanOrEqual(
      0.85,
    );
    expect(Math.max(...dets.map((d) => computeRectIou(d.rect, gtMini)))).toBeGreaterThanOrEqual(
      0.75,
    );
  });

  it("handles noisy/low-bitrate frames with red center tick and nearby webcams", () => {
    const frame = createFrame(480, 270, [242, 238, 230]);
    drawWebcamBox(frame, 10, 24, 92, 100);
    drawWebcamBox(frame, 10, 134, 92, 100);
    drawChessboard(frame, {
      x: 132,
      y: 28,
      size: 208,
      lightSquare: [240, 217, 181],
      darkSquare: [181, 136, 99],
      withPieces: true,
    });
    const gt = drawEvalBar(frame, {
      x: 120,
      y: 28,
      width: 10,
      height: 208,
      topColor: [20, 20, 22],
      bottomColor: [252, 252, 252],
      splitFrac: 0.45,
      centerTickColor: [220, 40, 45],
    });
    addDeterministicNoise(frame, 8, 42);

    const dets = detectEvalBars(frame);
    expect(dets).toHaveLength(1);
    expect(computeRectIou(dets[0]!.rect, gt)).toBeGreaterThanOrEqual(0.82);
  });

  it("returns 0 false positives on board-no-eval WITH a flush white rank-coordinate gutter (8..1)", () => {
    const frame = createFrame(480, 270, [0, 0, 0]);
    const boardX = 126;
    const boardY = 8;
    const boardSize = 248;

    drawChessboard(frame, {
      x: boardX,
      y: boardY,
      size: boardSize,
      lightSquare: [232, 205, 165],
      darkSquare: [148, 106, 86],
      withPieces: true,
    });

    // White L-shaped coordinate border around left & bottom of board with dark digits 8..1 per rank.
    const gutterX = boardX - 11;
    fillRect(frame, gutterX, boardY, 11, boardSize + 10, [255, 255, 255]);
    fillRect(frame, gutterX, boardY + boardSize, boardSize + 11, 10, [255, 255, 255]);
    const sq = boardSize / 8;
    for (let rank = 0; rank < 8; rank++) {
      const cy = Math.round(boardY + (rank + 0.5) * sq);
      fillRect(frame, gutterX + 3, cy - 3, 5, 6, [25, 25, 28]);
    }

    const dets = detectEvalBars(frame);
    expect(dets).toEqual([]);
  });

  it("returns 0 false positives on camera-cut, talking-head, striped pattern, and giant 4x3 backdrop", () => {
    // 1. Talking head + wall frame + shelves
    const camFrame = createFrame(480, 270, [196, 88, 52]);
    drawWebcamBox(camFrame, 80, 12, 320, 250);
    // Vertical dark/white bookshelf edges
    fillRect(camFrame, 260, 10, 6, 250, [24, 24, 28]);
    fillRect(camFrame, 410, 10, 6, 250, [24, 24, 28]);
    expect(detectEvalBars(camFrame)).toEqual([]);

    // 2. High-contrast horizontal black/white striped figure next to vertical stripes (optical illusion)
    const stripeFrame = createFrame(480, 270, [185, 125, 165]);
    for (let y = 40; y < 220; y += 12) {
      fillRect(stripeFrame, 190, y, 42, 6, [20, 22, 30]);
      fillRect(stripeFrame, 190, y + 6, 42, 6, [245, 245, 250]);
    }
    for (let x = 270; x < 312; x += 12) {
      fillRect(stripeFrame, x, 40, 6, 180, [20, 22, 30]);
      fillRect(stripeFrame, x + 6, 40, 6, 180, [245, 245, 250]);
    }
    expect(detectEvalBars(stripeFrame)).toEqual([]);

    // 3. Giant 4x3 black-and-white sponsor wall backdrop (not an 8x8 chessboard)
    const wallFrame = createFrame(480, 270, [24, 24, 28]);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 4; c++) {
        const col: readonly [number, number, number] =
          (r + c) % 2 === 0 ? [245, 245, 248] : [20, 20, 24];
        fillRect(wallFrame, 60 + c * 90, 20 + r * 70, 90, 70, col);
      }
    }
    expect(detectEvalBars(wallFrame)).toEqual([]);
  });

  it("covers high-contrast score/mate text glyphs in top (-M1) and bottom (0.4 / +3.48) caps without truncation", () => {
    // Case 1: 100% solid dark mate bar with bright white "-M1" glyph block inside the top cap.
    const mateFrame = createFrame(480, 270, [215, 130, 225]);
    const boardY = 40;
    const boardSize = 184;
    drawChessboard(mateFrame, {
      x: 152,
      y: boardY,
      size: boardSize,
      lightSquare: [248, 248, 250],
      darkSquare: [134, 118, 178],
      withPieces: true,
    });
    const mateGt = drawEvalBar(mateFrame, {
      x: 138,
      y: boardY,
      width: 10,
      height: boardSize,
      topColor: [64, 61, 57],
      bottomColor: [64, 61, 57],
      splitFrac: 1,
    });
    // Draw bold high-contrast white glyph strokes inside the top 6 px cap (simulating "-M1").
    fillRect(mateFrame, 139, boardY + 1, 2, 5, [250, 250, 250]);
    fillRect(mateFrame, 142, boardY + 1, 2, 5, [250, 250, 250]);
    fillRect(mateFrame, 145, boardY + 1, 2, 5, [250, 250, 250]);

    const mateDets = detectEvalBars(mateFrame);
    expect(mateDets).toHaveLength(1);
    const mateDet = mateDets[0]!;
    const mateTopLeak = Math.max(0, (mateDet.rect.y - mateGt.y) / mateGt.h);
    const mateBotLeak = Math.max(
      0,
      (mateGt.y + mateGt.h - (mateDet.rect.y + mateDet.rect.h)) / mateGt.h,
    );
    expect(mateTopLeak).toBeLessThan(0.005);
    expect(mateBotLeak).toBeLessThan(0.005);
    expect(computeRectIou(mateDet.rect, mateGt)).toBeGreaterThanOrEqual(0.90);

    // Case 2: Bimodal bar with bold dark score glyphs ("0.4" / "+3.48") inside the bottom 7 px cap.
    const bimodalFrame = createFrame(480, 270, [14, 14, 16]);
    drawChessboard(bimodalFrame, {
      x: 24,
      y: 22,
      size: 224,
      lightSquare: [232, 205, 165],
      darkSquare: [181, 136, 99],
      withPieces: true,
    });
    const biGt = drawEvalBar(bimodalFrame, {
      x: 248,
      y: 22,
      width: 11,
      height: 224,
      topColor: [72, 70, 68],
      bottomColor: [215, 215, 215],
      splitFrac: 0.48,
    });
    // Draw bold high-contrast black digits right inside the bottom 7 px cap.
    fillRect(bimodalFrame, 249, 22 + 224 - 8, 3, 6, [12, 12, 12]);
    fillRect(bimodalFrame, 254, 22 + 224 - 8, 4, 6, [12, 12, 12]);

    const biDets = detectEvalBars(bimodalFrame);
    expect(biDets).toHaveLength(1);
    const biDet = biDets[0]!;
    const biTopLeak = Math.max(0, (biDet.rect.y - biGt.y) / biGt.h);
    const biBotLeak = Math.max(
      0,
      (biGt.y + biGt.h - (biDet.rect.y + biDet.rect.h)) / biGt.h,
    );
    expect(biTopLeak).toBeLessThan(0.005);
    expect(biBotLeak).toBeLessThan(0.005);
    expect(computeRectIou(biDet.rect, biGt)).toBeGreaterThanOrEqual(0.90);
  });

  it("clamps strictly at boardTop without upward overshoot when a dark header touches a dark eval bar top", () => {
    const frame = createFrame(480, 270, [44, 26, 92]);
    const boardX = 136;
    const boardY = 26;
    const boardSize = 216;

    // Dark header strip (exact same dark gray as top of eval bar) directly above bar & board.
    fillRect(frame, boardX - 14, 10, boardSize + 14, 16, [58, 56, 54]);
    // White text inside header to simulate player name / clock.
    fillRect(frame, boardX + 12, 14, 70, 7, [242, 242, 245]);

    drawChessboard(frame, {
      x: boardX,
      y: boardY,
      size: boardSize,
      lightSquare: [252, 252, 255],
      darkSquare: [134, 114, 186],
      withPieces: true,
    });
    const gt = drawEvalBar(frame, {
      x: boardX - 11,
      y: boardY,
      width: 10,
      height: boardSize,
      topColor: [58, 56, 54],
      bottomColor: [255, 255, 255],
      splitFrac: 0.22,
      scoreTextAt: "bottom",
    });

    const dets = detectEvalBars(frame);
    expect(dets).toHaveLength(1);
    const det = dets[0]!;
    // Must not overshoot upward into the dark header above boardY (allow <= 0.002 minimal border bleed).
    expect(det.rect.y).toBeGreaterThanOrEqual(gt.y - 0.002);
    // Must not truncate the bottom score cap either.
    expect(det.rect.y + det.rect.h).toBeGreaterThanOrEqual(gt.y + gt.h - 0.002);
    expect(computeRectIou(det.rect, gt)).toBeGreaterThanOrEqual(0.90);
  });

  it("aligns flush board on a bright cream backdrop with zero downward vertical shift", () => {
    // Mirrors Olympiad layout: bright cream backdrop, pure-black/pure-white flush bar with red midpoint tick.
    const frame = createFrame(480, 270, [245, 242, 235]);
    const boardX = 28;
    const boardY = 30;
    const boardSize = 200;

    drawChessboard(frame, {
      x: boardX,
      y: boardY,
      size: boardSize,
      lightSquare: [236, 212, 178],
      darkSquare: [168, 122, 88],
      withPieces: true,
    });
    const gt = drawEvalBar(frame, {
      x: boardX - 10,
      y: boardY,
      width: 10,
      height: boardSize,
      topColor: [12, 12, 14],
      bottomColor: [255, 255, 255],
      splitFrac: 0.46,
      centerTickColor: [215, 35, 42],
    });
    // Subtle dark 1 px left edge border along the outer edge of the eval bar.
    fillRect(frame, boardX - 10, boardY, 1, boardSize, [90, 88, 84]);

    const dets = detectEvalBars(frame);
    expect(dets).toHaveLength(1);
    const det = dets[0]!;
    expect(Math.abs(det.rect.y - gt.y)).toBeLessThan(0.003);
    expect(Math.abs(det.rect.y + det.rect.h - (gt.y + gt.h))).toBeLessThan(0.003);
    // Strict zero board encroachment on flush right edge.
    expect(det.rect.x + det.rect.w).toBeLessThanOrEqual(boardX / frame.width + 1e-6);
    expect(computeRectIou(det.rect, gt)).toBeGreaterThanOrEqual(0.90);
  });

  it("handles degenerate or tiny frame buffers safely", () => {
    expect(detectEvalBars({ data: new Uint8ClampedArray(16), width: 2, height: 2 })).toEqual([]);
    expect(detectEvalBars({ data: new Uint8ClampedArray(0), width: 480, height: 270 })).toEqual([]);
  });
});
