/**
 * Unit tests for outer non-board rim median RGB, outlier rejection & axis-aware 1D stretch.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { describe, expect, it } from "vitest";
import { colorLuminanceDelta, computeRimFill } from "../src/core/sampling/rim-fill.js";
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

function setPixel(frame: FrameBuffer, x: number, y: number, r: number, g: number, b: number): void {
  const idx = (y * frame.width + x) * 4;
  frame.data[idx] = r;
  frame.data[idx + 1] = g;
  frame.data[idx + 2] = b;
  frame.data[idx + 3] = 255;
}

describe("rim-fill sampler", () => {
  it("automatically chooses the non-board outer rim and returns crisp solid median RGB", () => {
    const frame = createFrame(200, 200, 34, 40, 52);

    // High-variance chessboard on the RIGHT side of the eval bar (x >= 55)
    for (let y = 20; y < 180; y++) {
      const rank = Math.floor((y - 20) / 20);
      for (let x = 55; x < 190; x++) {
        const file = Math.floor((x - 55) / 20);
        const light = (rank + file) % 2 === 0;
        setPixel(frame, x, y, light ? 240 : 115, light ? 236 : 145, light ? 208 : 82);
      }
    }

    // Eval bar at x=[40..54), y=[20..180)
    for (let y = 20; y < 180; y++) {
      for (let x = 40; x < 54; x++) {
        setPixel(frame, x, y, y < 100 ? 45 : 245, y < 100 ? 45 : 245, y < 100 ? 45 : 245);
      }
    }

    const res = computeRimFill(frame, { x: 40 / 200, y: 20 / 200, w: 14 / 200, h: 160 / 200 });
    expect(res.mode).toBe("solid");
    if (res.mode === "solid") {
      expect(res.sampledSide).toBe("left");
      expect(res.color).toEqual({ r: 34, g: 40, b: 52 });
      expect(res.variance).toBe(0);
    }
  });

  it("rejects sparse bright outlier arrows on the rim via median RGB and trimmed variance", () => {
    const frame = createFrame(200, 200, 28, 32, 40);

    // Draw bright orange arrow crossing ~6% of the left outer rim (x in [35..38])
    for (let y = 60; y < 70; y++) {
      for (let x = 35; x < 39; x++) {
        setPixel(frame, x, y, 255, 140, 20);
      }
    }

    const res = computeRimFill(
      frame,
      { x: 40 / 200, y: 20 / 200, w: 14 / 200, h: 160 / 200 },
      { boardSide: "right" },
    );

    expect(res.mode).toBe("solid");
    if (res.mode === "solid") {
      expect(res.color).toEqual({ r: 28, g: 32, b: 40 });
      expect(res.variance).toBeLessThan(2);
    }
  });

  it("uses horizontal 1D border stretch (2 px vertical column) on high-variance vertical masks (h >= w)", () => {
    const frame = createFrame(200, 200, 0, 0, 0);

    // Smooth vertical studio gradient on the left side from rgb(15, 25, 40) to rgb(140, 165, 210)
    for (let y = 0; y < 200; y++) {
      const t = y / 199;
      const r = Math.round(15 + t * 125);
      const g = Math.round(25 + t * 140);
      const b = Math.round(40 + t * 170);
      for (let x = 0; x < 200; x++) {
        setPixel(frame, x, y, r, g, b);
      }
    }

    const res = computeRimFill(
      frame,
      { x: 50 / 200, y: 20 / 200, w: 16 / 200, h: 160 / 200 },
      { boardSide: "right" },
    );

    expect(res.mode).toBe("stretch-horizontal");
    if (res.mode === "stretch-horizontal") {
      expect(res.stripWidth).toBe(2);
      expect(res.stripHeight).toBe(160);
      expect(res.strip.length).toBe(2 * 160 * 4);
      expect(res.sampledSide).toBe("left");
      // Top of strip should be darker than bottom of strip matching the vertical gradient.
      expect(res.strip[0]).toBeLessThan(res.strip[(159 * 2) * 4]!);
    }
  });

  it("uses vertical 1D border stretch (2 px horizontal row) on high-variance horizontal masks (w > h)", () => {
    const frame = createFrame(200, 200, 0, 0, 0);

    // Horizontal backdrop gradient across x
    for (let x = 0; x < 200; x++) {
      const t = x / 199;
      const r = Math.round(20 + t * 160);
      const g = Math.round(30 + t * 120);
      const b = Math.round(50 + t * 100);
      for (let y = 0; y < 200; y++) {
        setPixel(frame, x, y, r, g, b);
      }
    }

    const res = computeRimFill(
      frame,
      { x: 20 / 200, y: 50 / 200, w: 160 / 200, h: 14 / 200 },
      { boardSide: "bottom" },
    );

    expect(res.mode).toBe("stretch-vertical");
    if (res.mode === "stretch-vertical") {
      expect(res.stripWidth).toBe(160);
      expect(res.stripHeight).toBe(2);
      expect(res.strip.length).toBe(160 * 2 * 4);
      expect(res.sampledSide).toBe("top");
      // Left end of strip should be darker than right end matching horizontal gradient.
      expect(res.strip[0]).toBeLessThan(res.strip[159 * 4]!);
    }
  });

  it("computes perceptual luminance delta accurately", () => {
    expect(colorLuminanceDelta({ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 })).toBeCloseTo(
      255,
      4,
    );
    expect(colorLuminanceDelta({ r: 30, g: 34, b: 42 }, { r: 30, g: 34, b: 42 })).toBe(0);
  });
});
