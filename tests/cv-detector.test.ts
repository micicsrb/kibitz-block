/**
 * Synthetic CV eval-bar detection regression suite covering all broadcast layouts and edge cases.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { describe, expect, it } from "vitest";
import {
  areEvalBarsHorizontallyProximate,
  computeRectIou,
  detectEvalBars,
} from "../src/core/cv/eval-detector.js";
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

  it("detects a flush 0px-gap Chess.com purple/white board with bounded seam coverage outside rank digits", () => {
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
    // Flush seam extends ~0.0009 across boardX to cover YUV 4:2:0 white chroma bleed without touching rank digits (~0.004+ inside board).
    const boardLeftNorm = boardX / frame.width;
    expect(det.rect.x + det.rect.w).toBeGreaterThanOrEqual(boardLeftNorm + 0.0005);
    expect(det.rect.x + det.rect.w).toBeLessThanOrEqual(boardLeftNorm + 0.0014);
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
    // Flush board-facing left edge covers seam (~0.0009 anti-chroma-bleed) without encroaching into rank digits.
    const barLeftNorm = barX / frame.width;
    expect(det.rect.x).toBeLessThanOrEqual(barLeftNorm - 0.0005);
    expect(det.rect.x).toBeGreaterThanOrEqual(barLeftNorm - 0.0014);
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
    // Bounded flush seam anti-chroma overlap (~0.0009), well clear of rank digits.
    expect(det.rect.x + det.rect.w).toBeGreaterThanOrEqual(boardX / frame.width + 0.0005);
    expect(det.rect.x + det.rect.w).toBeLessThanOrEqual(boardX / frame.width + 0.0014);
    expect(computeRectIou(det.rect, gt)).toBeGreaterThanOrEqual(0.85);
  });

  it("returns 0 false positives on Lichess-style empty dark background gutter next to a segmented or solid sidebar", () => {
    // Case 1: Lichess dark theme without eval bar (board + dark background gap + segmented clocks/move list).
    const segmented = createFrame(480, 270, [22, 21, 18]);
    const boardX = 88;
    const boardY = 24;
    const boardSize = 216;
    drawChessboard(segmented, {
      x: boardX,
      y: boardY,
      size: boardSize,
      lightSquare: [240, 217, 181],
      darkSquare: [181, 136, 99],
      withPieces: true,
    });
    // Segmented right sidebar starting 8 px right of board (leaving an 8 px dark background gutter).
    const sidebarX = boardX + boardSize + 8;
    fillRect(segmented, sidebarX, boardY, 120, 32, [42, 41, 38]); // Top clock
    fillRect(segmented, sidebarX, boardY + 46, 120, 124, [38, 37, 34]); // Move list (14 px gap above & below)
    fillRect(segmented, sidebarX, boardY + 184, 120, 32, [42, 41, 38]); // Bottom clock
    expect(detectEvalBars(segmented)).toEqual([]);

    // Case 2: Continuous solid sidebar next to seamless dark background gutter (no horizontal cap boundary, no cap text).
    const continuous = createFrame(480, 270, [22, 21, 18]);
    drawChessboard(continuous, {
      x: boardX,
      y: boardY,
      size: boardSize,
      lightSquare: [240, 217, 181],
      darkSquare: [181, 136, 99],
      withPieces: true,
    });
    fillRect(continuous, sidebarX, boardY, 120, boardSize, [68, 66, 62]);
    expect(detectEvalBars(continuous)).toEqual([]);
  });

  it("covers a slightly over-tall OBS eval bar extending ~2-3% above boardTop and below boardBottom", () => {
    const frame = createFrame(480, 270, [24, 28, 38]);
    const boardX = 140;
    const boardY = 30;
    const boardSize = 200;
    drawChessboard(frame, {
      x: boardX,
      y: boardY,
      size: boardSize,
      lightSquare: [238, 238, 210],
      darkSquare: [118, 150, 86],
      withPieces: true,
    });

    // Eval bar protrudes 5 px (2.5% of board height) above boardTop and 4 px (2%) below boardBottom.
    const barY = boardY - 5;
    const barH = boardSize + 9;
    const gt = drawEvalBar(frame, {
      x: boardX - 11,
      y: barY,
      width: 10,
      height: barH,
      topColor: [64, 62, 58],
      bottomColor: [248, 248, 248],
      splitFrac: 0.48,
    });

    const dets = detectEvalBars(frame);
    expect(dets).toHaveLength(1);
    const det = dets[0]!;
    // Must extend cleanly over both protruding caps.
    expect(det.rect.y).toBeLessThanOrEqual(gt.y + 0.002);
    expect(det.rect.y + det.rect.h).toBeGreaterThanOrEqual(gt.y + gt.h - 0.002);
    expect(computeRectIou(det.rect, gt)).toBeGreaterThanOrEqual(0.90);
  });

  it("detects a thin bimodal mini-board eval bar on a pure-black studio backdrop", () => {
    const frame = createFrame(480, 270, [0, 0, 0]);
    const boardX = 368;
    const boardY = 148;
    const boardSize = 96;
    drawChessboard(frame, {
      x: boardX,
      y: boardY,
      size: boardSize,
      lightSquare: [236, 236, 212],
      darkSquare: [118, 150, 86],
      withPieces: true,
    });
    // Dark top 72% blends into pure-black backdrop; bright white bottom 28% has crisp outer contrast.
    const gt = drawEvalBar(frame, {
      x: boardX - 6,
      y: boardY,
      width: 5,
      height: boardSize,
      topColor: [12, 12, 14],
      bottomColor: [250, 250, 250],
      splitFrac: 0.72,
    });

    const dets = detectEvalBars(frame);
    expect(dets).toHaveLength(1);
    expect(dets[0]!.boardSide).toBe("right");
    expect(dets[0]!.kind).toBe("bimodal");
    expect(computeRectIou(dets[0]!.rect, gt)).toBeGreaterThanOrEqual(0.80);
  });

  it("extends flush white-segment bars ~0.0009 across the board seam without touching rank digits", () => {
    const frame = createFrame(480, 270, [24, 24, 28]);
    const boardX = 144;
    const boardY = 26;
    const boardSize = 208;
    const sq = boardSize / 8; // 26 px per square; rank digits sit ~3-6 px inside boardX

    drawChessboard(frame, {
      x: boardX,
      y: boardY,
      size: boardSize,
      lightSquare: [238, 238, 210],
      darkSquare: [118, 150, 86],
      withPieces: true,
    });

    // Draw simulated rank digits ("8".."1") starting 3 px inside the board's left edge (~0.00625 norm).
    const rankDigitLeftX = boardX + 3;
    for (let rank = 0; rank < 8; rank++) {
      const ry = Math.round(boardY + rank * sq + 3);
      fillRect(frame, rankDigitLeftX, ry, 3, 5, rank % 2 === 0 ? [118, 150, 86] : [238, 238, 210]);
    }

    // Flush eval bar with bright white bottom segment directly abutting boardX.
    const gt = drawEvalBar(frame, {
      x: boardX - 10,
      y: boardY,
      width: 10,
      height: boardSize,
      topColor: [56, 54, 52],
      bottomColor: [255, 255, 255],
      splitFrac: 0.35,
    });

    const dets = detectEvalBars(frame);
    expect(dets).toHaveLength(1);
    const det = dets[0]!;
    const boardLeftNorm = boardX / frame.width;
    const rankDigitLeftNorm = rankDigitLeftX / frame.width;
    const predRight = det.rect.x + det.rect.w;

    // Covers the flush seam (~0.0009) so YUV 4:2:0 white chroma bleed never leaks.
    expect(predRight).toBeGreaterThanOrEqual(boardLeftNorm + 0.0007);
    expect(predRight).toBeLessThanOrEqual(boardLeftNorm + 0.0013);
    // Stays well outside the rank-digit region inside the first file.
    expect(predRight).toBeLessThan(rankDigitLeftNorm - 0.002);
    expect(computeRectIou(det.rect, gt)).toBeGreaterThanOrEqual(0.85);
  });

  it("detects a vertical eval bar cleanly in a portrait 9:16 frame (270x480)", () => {
    const frame = createFrame(270, 480, [22, 24, 30]);
    const boardX = 36;
    const boardY = 128;
    const boardSize = 216;
    drawChessboard(frame, {
      x: boardX,
      y: boardY,
      size: boardSize,
      lightSquare: [238, 238, 210],
      darkSquare: [118, 150, 86],
      withPieces: true,
    });
    // Wide portrait eval bar (16 px / 270 px = 5.9% width > landscape 5% cap, covered by portrait 8% cap)
    const gt = drawEvalBar(frame, {
      x: boardX - 16,
      y: boardY,
      width: 16,
      height: boardSize,
      topColor: [60, 58, 56],
      bottomColor: [250, 250, 250],
      splitFrac: 0.44,
      scoreTextAt: "bottom",
    });

    const dets = detectEvalBars(frame);
    expect(dets).toHaveLength(1);
    expect(dets[0]!.boardSide).toBe("right");
    expect(dets[0]!.kind).toBe("bimodal");
    expect(computeRectIou(dets[0]!.rect, gt)).toBeGreaterThanOrEqual(0.85);
  });

  it("collapses an eval bar plus an adjacent thin non-overlapping slit (IoU = 0) and opposite-side strip on the same board to one winning mask", () => {
    const frame = createFrame(480, 270, [24, 26, 32]);
    const boardX = 148;
    const boardY = 26;
    const boardSize = 208;
    drawChessboard(frame, {
      x: boardX,
      y: boardY,
      size: boardSize,
      lightSquare: [238, 238, 210],
      darkSquare: [118, 150, 86],
      withPieces: true,
    });

    // Real bimodal eval bar left of board.
    const gt = drawEvalBar(frame, {
      x: boardX - 12,
      y: boardY,
      width: 10,
      height: boardSize,
      topColor: [58, 56, 54],
      bottomColor: [252, 252, 252],
      splitFrac: 0.45,
      scoreTextAt: "bottom",
    });

    // Adjacent non-overlapping thin slit (IoU = 0) sitting 4 px outside the real bar.
    const slitRect = drawEvalBar(frame, {
      x: boardX - 21,
      y: boardY,
      width: 5,
      height: boardSize,
      topColor: [248, 248, 248],
      bottomColor: [248, 248, 248],
      splitFrac: 1,
    });
    expect(computeRectIou(gt, slitRect)).toBe(0);
    expect(areEvalBarsHorizontallyProximate(gt, slitRect)).toBe(true);
    // Low vertical overlap (< 0.45) in the same column is not treated as horizontally proximate.
    expect(
      areEvalBarsHorizontallyProximate(gt, { x: slitRect.x, y: 0.82, w: slitRect.w, h: 0.16 }),
    ).toBe(false);

    // Opposite-side uniform white strip anchored to the same chessboard (per-board single-bar cap).
    drawEvalBar(frame, {
      x: boardX + boardSize + 2,
      y: boardY,
      width: 6,
      height: boardSize,
      topColor: [246, 246, 246],
      bottomColor: [246, 246, 246],
      splitFrac: 1,
    });

    const dets = detectEvalBars(frame);
    expect(dets).toHaveLength(1);
    expect(dets[0]!.boardSide).toBe("right");
    expect(dets[0]!.kind).toBe("bimodal");
    expect(computeRectIou(dets[0]!.rect, gt)).toBeGreaterThanOrEqual(0.85);
  });

  it("preserves two legitimate side-by-side multi-board eval bars on the same frame", () => {
    const frame = createFrame(480, 270, [20, 22, 28]);
    const boardY = 44;
    const boardSize = 176;

    // Left board + eval bar
    drawChessboard(frame, {
      x: 32,
      y: boardY,
      size: boardSize,
      lightSquare: [238, 238, 210],
      darkSquare: [118, 150, 86],
      withPieces: true,
    });
    const gtLeft = drawEvalBar(frame, {
      x: 20,
      y: boardY,
      width: 9,
      height: boardSize,
      topColor: [56, 54, 52],
      bottomColor: [250, 250, 250],
      splitFrac: 0.4,
    });

    // Right board + eval bar separated by a full board width
    drawChessboard(frame, {
      x: 268,
      y: boardY,
      size: boardSize,
      lightSquare: [240, 217, 181],
      darkSquare: [181, 136, 99],
      withPieces: true,
    });
    const gtRight = drawEvalBar(frame, {
      x: 256,
      y: boardY,
      width: 9,
      height: boardSize,
      topColor: [56, 54, 52],
      bottomColor: [250, 250, 250],
      splitFrac: 0.62,
    });

    expect(areEvalBarsHorizontallyProximate(gtLeft, gtRight)).toBe(false);

    const dets = detectEvalBars(frame);
    expect(dets).toHaveLength(2);
    expect(Math.max(...dets.map((d) => computeRectIou(d.rect, gtLeft)))).toBeGreaterThanOrEqual(0.85);
    expect(Math.max(...dets.map((d) => computeRectIou(d.rect, gtRight)))).toBeGreaterThanOrEqual(0.85);
  });

  it("exposes tight sub-pixel normalized boardRect adjacent to the eval bar for both right-side and left-side boards", () => {
    // 1. Right-side board (bar on left of board)
    const rightFrame = createFrame(480, 270, [22, 24, 30]);
    const rBoardX = 112;
    const rBoardY = 22;
    const rBoardSize = 224;
    drawChessboard(rightFrame, {
      x: rBoardX,
      y: rBoardY,
      size: rBoardSize,
      lightSquare: [238, 238, 210],
      darkSquare: [118, 150, 86],
      withPieces: true,
    });
    const rBarGt = drawEvalBar(rightFrame, {
      x: 96,
      y: rBoardY,
      width: 10,
      height: rBoardSize,
      topColor: [64, 61, 57],
      bottomColor: [255, 255, 255],
      splitFrac: 0.44,
      scoreTextAt: "bottom",
    });

    const rDets = detectEvalBars(rightFrame);
    expect(rDets).toHaveLength(1);
    const rDet = rDets[0]!;
    expect(rDet.boardSide).toBe("right");
    expect(computeRectIou(rDet.rect, rBarGt)).toBeGreaterThanOrEqual(0.85);
    expect(rDet.boardRect).toBeDefined();

    const rBoardGt = {
      x: Number((rBoardX / rightFrame.width).toFixed(4)),
      y: Number((rBoardY / rightFrame.height).toFixed(4)),
      w: Number((rBoardSize / rightFrame.width).toFixed(4)),
      h: Number((rBoardSize / rightFrame.height).toFixed(4)),
    };
    const rBoard = rDet.boardRect!;
    expect(rBoard.x).toBeGreaterThanOrEqual(0);
    expect(rBoard.y).toBeGreaterThanOrEqual(0);
    expect(rBoard.w).toBeGreaterThan(0);
    expect(rBoard.h).toBeGreaterThan(0);
    expect(rBoard.x + rBoard.w).toBeLessThanOrEqual(1);
    expect(rBoard.y + rBoard.h).toBeLessThanOrEqual(1);
    // Sub-pixel tolerance (< 0.5 px at 480x270: ~0.0011 norm in x, ~0.0019 norm in y).
    expect(Math.abs(rBoard.x - rBoardGt.x)).toBeLessThanOrEqual(0.0015);
    expect(Math.abs(rBoard.y - rBoardGt.y)).toBeLessThanOrEqual(0.0025);
    expect(Math.abs(rBoard.w - rBoardGt.w)).toBeLessThanOrEqual(0.0025);
    expect(Math.abs(rBoard.h - rBoardGt.h)).toBeLessThanOrEqual(0.003);
    expect(computeRectIou(rBoard, rBoardGt)).toBeGreaterThanOrEqual(0.98);
    // Board sits strictly to the right of the eval bar.
    expect(rBoard.x).toBeGreaterThanOrEqual(rDet.rect.x + rDet.rect.w - 0.002);

    // 2. Left-side board (Lichess style: bar flush on right of board)
    const leftFrame = createFrame(480, 270, [22, 21, 18]);
    const lBoardX = 110;
    const lBoardY = 26;
    const lBoardSize = 216;
    drawChessboard(leftFrame, {
      x: lBoardX,
      y: lBoardY,
      size: lBoardSize,
      lightSquare: [240, 217, 181],
      darkSquare: [181, 136, 99],
      withPieces: true,
    });
    const lBarGt = drawEvalBar(leftFrame, {
      x: lBoardX + lBoardSize,
      y: lBoardY,
      width: 8,
      height: lBoardSize,
      topColor: [98, 96, 93],
      bottomColor: [158, 158, 156],
      splitFrac: 0.52,
      insetShadowDelta: 34,
    });

    const lDets = detectEvalBars(leftFrame);
    expect(lDets).toHaveLength(1);
    const lDet = lDets[0]!;
    expect(lDet.boardSide).toBe("left");
    expect(computeRectIou(lDet.rect, lBarGt)).toBeGreaterThanOrEqual(0.80);
    expect(lDet.boardRect).toBeDefined();

    const lBoardGt = {
      x: Number((lBoardX / leftFrame.width).toFixed(4)),
      y: Number((lBoardY / leftFrame.height).toFixed(4)),
      w: Number((lBoardSize / leftFrame.width).toFixed(4)),
      h: Number((lBoardSize / leftFrame.height).toFixed(4)),
    };
    const lBoard = lDet.boardRect!;
    expect(computeRectIou(lBoard, lBoardGt)).toBeGreaterThanOrEqual(0.98);
    // Board sits adjacent to the left edge of the eval bar.
    expect(Math.abs(lBoard.x + lBoard.w - lDet.rect.x)).toBeLessThanOrEqual(0.003);
  });

  it("returns 0 false positives on a bar-less chessboard with a symmetric 4-sided decorative dark border", () => {
    const frame = createFrame(480, 270, [18, 19, 21]);
    const boardX = 34;
    const boardY = 28;
    const boardSize = 208;
    const borderPx = 4;

    // 1 px warm outer hairline + 3 px dark wooden decorative border around all 4 sides of the board.
    fillRect(
      frame,
      boardX - borderPx - 1,
      boardY - borderPx - 1,
      boardSize + (borderPx + 1) * 2,
      boardSize + (borderPx + 1) * 2,
      [96, 88, 76],
    );
    fillRect(
      frame,
      boardX - borderPx,
      boardY - borderPx,
      boardSize + borderPx * 2,
      boardSize + borderPx * 2,
      [28, 28, 30],
    );
    drawChessboard(frame, {
      x: boardX,
      y: boardY,
      size: boardSize,
      lightSquare: [224, 210, 184],
      darkSquare: [148, 118, 92],
      withPieces: true,
    });

    expect(detectEvalBars(frame)).toEqual([]);
  });

  it("handles degenerate or tiny frame buffers safely", () => {
    expect(detectEvalBars({ data: new Uint8ClampedArray(16), width: 2, height: 2 })).toEqual([]);
    expect(detectEvalBars({ data: new Uint8ClampedArray(0), width: 480, height: 270 })).toEqual([]);
  });
});
