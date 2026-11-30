/**
 * Deterministic synthetic RGBA frame builder for pure CV regression tests.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import type { FrameBuffer, NormalizedRect } from "../../src/core/types.js";

export type Rgb = readonly [number, number, number];

export interface SyntheticBoardSpec {
  x: number;
  y: number;
  size: number;
  lightSquare: Rgb;
  darkSquare: Rgb;
  /** Optional simulated chess pieces drawn near square centers. */
  withPieces?: boolean;
  /** Optional highlighted last-move squares (e.g. yellow). */
  highlightCells?: ReadonlyArray<readonly [number, number, Rgb]>;
}

export interface SyntheticEvalBarSpec {
  x: number;
  y: number;
  width: number;
  height: number;
  topColor: Rgb;
  bottomColor: Rgb;
  /** Fraction of height occupied by topColor (0 = 100% bottomColor, 1 = 100% topColor). */
  splitFrac: number;
  /** Optional thin horizontal center tick line (e.g. red 0.0 equalizer mark). */
  centerTickColor?: Rgb;
  /** Optional subtle 1 px inner shadow bevel along left/right edges (Lichess style). */
  insetShadowDelta?: number;
  /** Optional simulated score text cap near top or bottom of the bar. */
  scoreTextAt?: "top" | "bottom";
}

export function createFrame(width: number, height: number, bg: Rgb): FrameBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = bg[0];
    data[i + 1] = bg[1];
    data[i + 2] = bg[2];
    data[i + 3] = 255;
  }
  return { data, width, height };
}

export function fillRect(
  frame: FrameBuffer,
  x: number,
  y: number,
  w: number,
  h: number,
  color: Rgb,
): void {
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(frame.width, Math.floor(x + w));
  const y1 = Math.min(frame.height, Math.floor(y + h));
  const data = frame.data;
  for (let py = y0; py < y1; py++) {
    const rowOff = py * frame.width;
    for (let px = x0; px < x1; px++) {
      const p = (rowOff + px) * 4;
      data[p] = color[0];
      data[p + 1] = color[1];
      data[p + 2] = color[2];
      data[p + 3] = 255;
    }
  }
}

export function drawChessboard(frame: FrameBuffer, spec: SyntheticBoardSpec): void {
  const sq = spec.size / 8;
  for (let r = 0; r < 8; r++) {
    const y0 = Math.round(spec.y + r * sq);
    const y1 = Math.round(spec.y + (r + 1) * sq);
    for (let c = 0; c < 8; c++) {
      const x0 = Math.round(spec.x + c * sq);
      const x1 = Math.round(spec.x + (c + 1) * sq);
      let color = (r + c) % 2 === 0 ? spec.lightSquare : spec.darkSquare;
      if (spec.highlightCells) {
        const hit = spec.highlightCells.find(([hr, hc]) => hr === r && hc === c);
        if (hit) color = hit[2];
      }
      fillRect(frame, x0, y0, x1 - x0, y1 - y0, color);

      // Draw realistic piece silhouettes in square centers on ranks 0, 1, 6, 7.
      if (spec.withPieces && (r <= 1 || r >= 6)) {
        const pw = Math.max(2, Math.round((x1 - x0) * 0.42));
        const ph = Math.max(2, Math.round((y1 - y0) * 0.48));
        const px = Math.round((x0 + x1 - pw) / 2);
        const py = Math.round((y0 + y1 - ph) / 2);
        const pieceRgb: Rgb = r <= 1 ? [25, 25, 28] : [245, 245, 248];
        fillRect(frame, px, py, pw, ph, pieceRgb);
      }
    }
  }
}

export function drawEvalBar(frame: FrameBuffer, spec: SyntheticEvalBarSpec): NormalizedRect {
  const splitH = Math.round(spec.height * spec.splitFrac);
  if (splitH > 0) {
    fillRect(frame, spec.x, spec.y, spec.width, splitH, spec.topColor);
  }
  if (splitH < spec.height) {
    fillRect(frame, spec.x, spec.y + splitH, spec.width, spec.height - splitH, spec.bottomColor);
  }

  // Optional 1 px inset bevel shading along outer bar columns (Lichess style).
  if (spec.insetShadowDelta && spec.width >= 5) {
    const delta = spec.insetShadowDelta;
    const xCols = [spec.x, spec.x + spec.width - 1];
    for (const cx of xCols) {
      for (let py = spec.y; py < spec.y + spec.height; py++) {
        if (cx < 0 || cx >= frame.width || py < 0 || py >= frame.height) continue;
        const p = (py * frame.width + cx) * 4;
        frame.data[p] = Math.max(0, (frame.data[p] ?? 0) - delta);
        frame.data[p + 1] = Math.max(0, (frame.data[p + 1] ?? 0) - delta);
        frame.data[p + 2] = Math.max(0, (frame.data[p + 2] ?? 0) - delta);
      }
    }
  }

  // Optional 1 px horizontal 0.0 center tick line.
  if (spec.centerTickColor) {
    const midY = spec.y + Math.floor(spec.height / 2);
    fillRect(frame, spec.x, midY, spec.width, 1, spec.centerTickColor);
  }

  // Optional compact score digits near top or bottom cap.
  if (spec.scoreTextAt && spec.width >= 4) {
    const capH = Math.max(2, Math.min(4, Math.floor(spec.height * 0.03)));
    const ty = spec.scoreTextAt === "top" ? spec.y + 2 : spec.y + spec.height - capH - 2;
    const bgLuma =
      spec.scoreTextAt === "top"
        ? (spec.topColor[0] + spec.topColor[1] + spec.topColor[2]) / 3
        : (spec.bottomColor[0] + spec.bottomColor[1] + spec.bottomColor[2]) / 3;
    const textColor: Rgb = bgLuma > 128 ? [35, 35, 38] : [235, 235, 240];
    fillRect(frame, spec.x + 1, ty, Math.max(2, spec.width - 2), capH, textColor);
  }

  return {
    x: Number((spec.x / frame.width).toFixed(4)),
    y: Number((spec.y / frame.height).toFixed(4)),
    w: Number((spec.width / frame.width).toFixed(4)),
    h: Number((spec.height / frame.height).toFixed(4)),
  };
}

/**
 * Draw a deterministic simulated webcam portrait box beside a board/bar.
 */
export function drawWebcamBox(
  frame: FrameBuffer,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  // Wall background
  fillRect(frame, x, y, w, h, [175, 130, 105]);
  // Shoulders / shirt
  fillRect(frame, x + Math.floor(w * 0.15), y + Math.floor(h * 0.62), Math.floor(w * 0.7), Math.floor(h * 0.38), [42, 68, 118]);
  // Head oval approximation
  fillRect(frame, x + Math.floor(w * 0.32), y + Math.floor(h * 0.22), Math.floor(w * 0.36), Math.floor(h * 0.38), [218, 174, 146]);
  // Framed art on background wall (tests false vertical-edge rejection)
  fillRect(frame, x + 6, y + 6, Math.max(10, Math.floor(w * 0.2)), Math.max(14, Math.floor(h * 0.26)), [30, 30, 34]);
  fillRect(frame, x + 8, y + 8, Math.max(6, Math.floor(w * 0.2) - 4), Math.max(10, Math.floor(h * 0.26) - 4), [240, 238, 232]);
}

/**
 * Apply deterministic pseudo-random compression/bitrate noise to a FrameBuffer in place.
 */
export function addDeterministicNoise(frame: FrameBuffer, amplitude: number, seed = 1337): void {
  let state = seed >>> 0;
  const data = frame.data;
  for (let i = 0; i < data.length; i += 4) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const n = ((state >>> 24) / 255) * 2 - 1;
    const delta = Math.round(n * amplitude);
    data[i] = Math.min(255, Math.max(0, (data[i] ?? 0) + delta));
    data[i + 1] = Math.min(255, Math.max(0, (data[i + 1] ?? 0) + delta));
    data[i + 2] = Math.min(255, Math.max(0, (data[i + 2] ?? 0) + delta));
  }
}
