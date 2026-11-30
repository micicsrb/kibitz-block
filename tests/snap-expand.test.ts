/**
 * Unit tests for Click-to-Snap 4-way edge expansion, asymmetric board-aware bleed,
 * and magnetic drag snapping.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { describe, expect, it } from "vitest";
import {
  DEFAULT_FLUSH_SEAM_OVERLAP_NORM,
  DEFAULT_MINOR_BLEED_NORM,
  DEFAULT_OUTER_BLEED_NORM,
  snapDragRectToEdges,
  snapExpandFromPoint,
} from "../src/core/sampling/snap-expand.js";
import type { FrameBuffer } from "../src/core/types.js";

function createFrame(width: number, height: number, r: number, g: number, b: number): FrameBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  return { data, width, height };
}

function fillRect(
  frame: FrameBuffer,
  x0: number,
  y0: number,
  w: number,
  h: number,
  r: number,
  g: number,
  b: number,
): void {
  const xEnd = Math.min(frame.width, x0 + w);
  const yEnd = Math.min(frame.height, y0 + h);
  for (let y = Math.max(0, y0); y < yEnd; y++) {
    for (let x = Math.max(0, x0); x < xEnd; x++) {
      const idx = (y * frame.width + x) * 4;
      frame.data[idx] = r;
      frame.data[idx + 1] = g;
      frame.data[idx + 2] = b;
      frame.data[idx + 3] = 255;
    }
  }
}

function drawChessboard(
  frame: FrameBuffer,
  x0: number,
  y0: number,
  boardSize: number,
): void {
  const sq = Math.floor(boardSize / 8);
  for (let rank = 0; rank < 8; rank++) {
    for (let file = 0; file < 8; file++) {
      const isLight = (rank + file) % 2 === 0;
      fillRect(
        frame,
        x0 + file * sq,
        y0 + rank * sq,
        sq,
        sq,
        isLight ? 238 : 118,
        isLight ? 238 : 150,
        isLight ? 210 : 86,
      );
    }
  }
}

describe("snap-expand", () => {
  it("snaps the entire vertical split eval bar whether clicked in the dark top or white bottom", () => {
    const frame = createFrame(480, 270, 28, 32, 42);
    // Vertical eval bar at x=[70..81] (12px wide), y=[15..254] (240px tall)
    fillRect(frame, 70, 15, 12, 110, 62, 62, 62); // Dark top half
    fillRect(frame, 70, 125, 12, 130, 242, 242, 242); // White bottom half
    // Adjacent 8x8 chessboard to the right
    drawChessboard(frame, 84, 15, 240);

    const fromWhite = snapExpandFromPoint(frame, 76 / 480, 200 / 270);
    const fromDark = snapExpandFromPoint(frame, 75 / 480, 50 / 270);

    expect(fromWhite.snapped).toBe(true);
    expect(fromWhite.kind).toBe("vertical-bar");
    expect(fromDark.snapped).toBe(true);
    expect(fromDark.kind).toBe("vertical-bar");
    expect(fromDark.rect).toEqual(fromWhite.rect);

    // Outer left side receives small normalized bleed; board-facing right side has 0 bleed
    expect(fromWhite.rect!.x).toBeCloseTo(70 / 480 - DEFAULT_OUTER_BLEED_NORM, 4);
    expect(fromWhite.rect!.x + fromWhite.rect!.w).toBeLessThanOrEqual(82 / 480);
    expect(fromWhite.rect!.y).toBeCloseTo(15 / 270 - DEFAULT_MINOR_BLEED_NORM, 4);
    expect(fromWhite.rect!.y + fromWhite.rect!.h).toBeCloseTo(
      255 / 270 + DEFAULT_MINOR_BLEED_NORM,
      4,
    );
  });

  it("applies bounded 0.0009 flush-seam overlap when vertical eval bar sits flush (0 px gap) left of a checkerboard", () => {
    // 640x360 downscaled Chess.com-style broadcast frame
    const frame = createFrame(640, 360, 49, 46, 43);
    const barLeft = 80;
    const barWidth = 16; // exclusive right = 96
    const boardStart = barLeft + barWidth; // 0 px gap! board starts directly at x = 96
    const barTop = 20;
    const barHeight = 320; // exclusive bottom = 340

    fillRect(frame, barLeft, barTop, barWidth, 160, 64, 61, 57); // Dark top half
    fillRect(frame, barLeft, barTop + 160, barWidth, 160, 255, 255, 255); // White bottom half
    drawChessboard(frame, boardStart, barTop, barHeight);

    const res = snapExpandFromPoint(frame, (barLeft + 8) / 640, (barTop + 240) / 360);
    expect(res.snapped).toBe(true);
    expect(res.kind).toBe("vertical-bar");
    expect(res.rect).not.toBeNull();

    const boardStartNorm = boardStart / 640; // 0.1500
    const barLeftNorm = barLeft / 640; // 0.1250
    const barTopNorm = barTop / 360;
    const barBottomNorm = (barTop + barHeight) / 360;

    // Flush board-facing seam gets bounded 0.0009 anti-chroma overlap (matches CV auto-detection, well clear of rank digits)
    expect(res.rect!.x + res.rect!.w).toBeCloseTo(
      boardStartNorm + DEFAULT_FLUSH_SEAM_OVERLAP_NORM,
      4,
    );
    expect(res.rect!.x + res.rect!.w).toBeLessThan(boardStartNorm + 0.0015);

    // Outer left backdrop edge gets resolution-normalized bleed (~0.0007)
    expect(res.rect!.x).toBeLessThan(barLeftNorm);
    expect(barLeftNorm - res.rect!.x).toBeCloseTo(DEFAULT_OUTER_BLEED_NORM, 4);

    // Top/bottom ends keep bleed minimal (<= 0.0005 normalized) so clocks/banners stay untouched
    expect(barTopNorm - res.rect!.y).toBeLessThanOrEqual(0.0005);
    expect(res.rect!.y + res.rect!.h - barBottomNorm).toBeLessThanOrEqual(0.0005);
  });

  it("applies bounded 0.0009 flush-seam overlap when vertical eval bar sits flush right of a checkerboard", () => {
    const frame = createFrame(640, 360, 49, 46, 43);
    const boardLeft = 96;
    const boardSize = 320;
    const barLeft = boardLeft + boardSize; // 416 (0 px gap!)
    const barWidth = 16; // exclusive right = 432
    const barTop = 20;

    drawChessboard(frame, boardLeft, barTop, boardSize);
    fillRect(frame, barLeft, barTop, barWidth, 150, 64, 61, 57);
    fillRect(frame, barLeft, barTop + 150, barWidth, 170, 250, 250, 250);

    const res = snapExpandFromPoint(frame, (barLeft + 8) / 640, (barTop + 240) / 360);
    expect(res.snapped).toBe(true);
    expect(res.kind).toBe("vertical-bar");

    const boardEndNorm = barLeft / 640; // 0.6500
    const barRightNorm = (barLeft + barWidth) / 640; // 0.6750

    // Flush board-facing left seam gets bounded 0.0009 anti-chroma overlap without touching inner rank digits
    expect(res.rect!.x).toBeCloseTo(boardEndNorm - DEFAULT_FLUSH_SEAM_OVERLAP_NORM, 4);
    expect(res.rect!.x).toBeGreaterThan(boardEndNorm - 0.0015);
    // Outer right backdrop edge receives clean normalized bleed
    expect(res.rect!.x + res.rect!.w).toBeGreaterThan(barRightNorm);
    expect(res.rect!.x + res.rect!.w - barRightNorm).toBeCloseTo(DEFAULT_OUTER_BLEED_NORM, 4);
  });

  it("snaps Chess.com dark-theme eval bar where dark half has subtle contrast against studio backdrop", () => {
    // Chess.com dark theme backdrop #312e2b (49, 46, 43) and dark eval bar half #403d39 (64, 61, 57)
    const frame = createFrame(480, 270, 49, 46, 43);
    fillRect(frame, 70, 15, 12, 115, 64, 61, 57); // Subtle dark top half (diff = 15 vs backdrop)
    fillRect(frame, 70, 130, 12, 125, 255, 255, 255); // White bottom half
    drawChessboard(frame, 83, 15, 240); // 1 px near-flush gap to chessboard on right

    const res = snapExpandFromPoint(frame, 76 / 480, 190 / 270);
    expect(res.snapped).toBe(true);
    expect(res.kind).toBe("vertical-bar");
    // 1 px near-flush gap gets bounded 0.0009 overlap and still stays short of the board edge (83 / 480)
    expect(res.rect!.x + res.rect!.w).toBeCloseTo(
      82 / 480 + DEFAULT_FLUSH_SEAM_OVERLAP_NORM,
      4,
    );
    expect(res.rect!.x + res.rect!.w).toBeLessThan(83 / 480);
    expect(res.rect!.x).toBeCloseTo(70 / 480 - DEFAULT_OUTER_BLEED_NORM, 4);
  });

  it("bridges compact score text inside a vertical eval bar", () => {
    const frame = createFrame(480, 270, 24, 28, 36);
    fillRect(frame, 60, 20, 14, 100, 58, 58, 58);
    fillRect(frame, 60, 120, 14, 120, 240, 240, 240);
    // Simulated bright score text digits inside dark top of bar at y=25..31
    fillRect(frame, 63, 25, 2, 6, 235, 235, 235);
    fillRect(frame, 67, 25, 4, 2, 235, 235, 235);
    fillRect(frame, 67, 29, 4, 2, 235, 235, 235);

    const res = snapExpandFromPoint(frame, 67 / 480, 160 / 270);
    expect(res.snapped).toBe(true);
    expect(res.kind).toBe("vertical-bar");
    // No adjacent chessboard -> both outer horizontal edges receive normalized outer bleed
    expect(res.rect!.x).toBeCloseTo(60 / 480 - DEFAULT_OUTER_BLEED_NORM, 4);
    expect(res.rect!.x + res.rect!.w).toBeCloseTo(74 / 480 + DEFAULT_OUTER_BLEED_NORM, 4);
    expect(res.rect!.y).toBeCloseTo(20 / 270 - DEFAULT_MINOR_BLEED_NORM, 4);
    expect(res.rect!.y + res.rect!.h).toBeCloseTo(240 / 270 + DEFAULT_MINOR_BLEED_NORM, 4);
  });

  it("snaps a 100% white decisive vertical eval bar with bounded flush seam overlap", () => {
    const frame = createFrame(480, 270, 26, 30, 38);
    fillRect(frame, 50, 20, 10, 220, 245, 245, 245);
    drawChessboard(frame, 60, 20, 220); // flush at x = 60

    const res = snapExpandFromPoint(frame, 55 / 480, 130 / 270);
    expect(res.snapped).toBe(true);
    expect(res.kind).toBe("vertical-bar");
    expect(res.rect!.x + res.rect!.w).toBeCloseTo(
      60 / 480 + DEFAULT_FLUSH_SEAM_OVERLAP_NORM,
      4,
    );
    expect(res.rect!.x).toBeCloseTo(50 / 480 - DEFAULT_OUTER_BLEED_NORM, 4);
  });

  it("snaps a horizontal split eval bar flush above a checkerboard with bounded flush seam overlap", () => {
    const frame = createFrame(480, 270, 26, 30, 38);
    // Horizontal bar at x=[120..359] (240px wide), y=[16..27] (12px tall, exclusive bottom = 28)
    fillRect(frame, 120, 16, 140, 12, 242, 242, 242);
    fillRect(frame, 260, 16, 100, 12, 56, 56, 56);
    // Flush checkerboard directly below at y = 28
    drawChessboard(frame, 120, 28, 240);

    const res = snapExpandFromPoint(frame, 180 / 480, 22 / 270);
    expect(res.snapped).toBe(true);
    expect(res.kind).toBe("horizontal-bar");

    const boardTopNorm = 28 / 270;
    const barTopNorm = 16 / 270;
    // Flush board-facing bottom edge gets bounded 0.0009 anti-chroma seam overlap
    expect(res.rect!.y + res.rect!.h).toBeCloseTo(
      boardTopNorm + DEFAULT_FLUSH_SEAM_OVERLAP_NORM,
      4,
    );
    // Outer top edge gets normalized bleed
    expect(res.rect!.y).toBeLessThan(barTopNorm);
    expect(barTopNorm - res.rect!.y).toBeCloseTo(DEFAULT_OUTER_BLEED_NORM, 4);
  });

  it("snaps a rectangular Stockfish engine lines panel", () => {
    const frame = createFrame(480, 270, 20, 24, 32);
    // Distinct lighter panel at x=[330..459] (130px), y=[40..109] (70px)
    fillRect(frame, 330, 40, 130, 70, 64, 72, 88);

    const res = snapExpandFromPoint(frame, 390 / 480, 75 / 270);
    expect(res.snapped).toBe(true);
    expect(res.kind).toBe("box");
    expect(res.rect!.x).toBeCloseTo(330 / 480 - DEFAULT_MINOR_BLEED_NORM, 4);
    expect(res.rect!.x + res.rect!.w).toBeCloseTo(460 / 480 + DEFAULT_MINOR_BLEED_NORM, 4);
    expect(res.rect!.y).toBeCloseTo(40 / 270 - DEFAULT_OUTER_BLEED_NORM, 4);
    expect(res.rect!.y + res.rect!.h).toBeCloseTo(110 / 270 + DEFAULT_OUTER_BLEED_NORM, 4);
  });

  it("returns snapped: false on a blank uniform frame", () => {
    const frame = createFrame(480, 270, 30, 34, 42);
    const res = snapExpandFromPoint(frame, 0.5, 0.5);
    expect(res.snapped).toBe(false);
    expect(res.rect).toBeNull();
  });

  it("magnetically snaps slightly off-target dragged box edges with bounded flush-seam overlap", () => {
    const frame = createFrame(640, 360, 20, 24, 30);
    // Vertical bar at x=[100..116), y=[20..340) flush against checkerboard at x=116
    fillRect(frame, 100, 20, 16, 320, 235, 235, 235);
    drawChessboard(frame, 116, 20, 320);

    // User dragged slightly off: x=[103..113), y=[23..336)
    const raw = { x: 103 / 640, y: 23 / 360, w: 10 / 640, h: 313 / 360 };
    const snapped = snapDragRectToEdges(frame, raw, { searchRadiusPx: 6 });

    expect(snapped.x).toBeCloseTo(100 / 640 - DEFAULT_OUTER_BLEED_NORM, 4);
    expect(snapped.x + snapped.w).toBeCloseTo(
      116 / 640 + DEFAULT_FLUSH_SEAM_OVERLAP_NORM,
      4,
    );
    expect(snapped.y).toBeCloseTo(20 / 360 - DEFAULT_MINOR_BLEED_NORM, 4);
    expect(snapped.y + snapped.h).toBeCloseTo(340 / 360 + DEFAULT_MINOR_BLEED_NORM, 4);
  });
});
