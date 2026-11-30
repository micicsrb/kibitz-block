/**
 * Unit tests for rendered video content rect math & projections.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { describe, expect, it } from "vitest";
import {
  computeBoundedFrameSize,
  computeRenderedContentRect,
  normalizeRect,
  projectCssBoxToNormalizedRect,
  projectCssPointToNormalized,
  projectNormalizedRectToCss,
  projectNormalizedRectToFrameRect,
  round4,
} from "../src/core/geometry/content-rect.js";

describe("content-rect math", () => {
  it("returns null when video or layout dimensions are non-positive or non-finite", () => {
    expect(
      computeRenderedContentRect({ x: 0, y: 0, width: 0, height: 720 }, 1920, 1080),
    ).toBeNull();
    expect(
      computeRenderedContentRect({ x: 0, y: 0, width: 1280, height: 720 }, 0, 1080),
    ).toBeNull();
    expect(
      computeRenderedContentRect({ x: 0, y: 0, width: 1280, height: -1 }, 1920, 1080),
    ).toBeNull();
    expect(
      computeRenderedContentRect({ x: 0, y: 0, width: Number.NaN, height: 720 }, 1920, 1080),
    ).toBeNull();
  });

  it("handles exact 16:9 fit with offset", () => {
    const rect = computeRenderedContentRect({ x: 10, y: 20, width: 1280, height: 720 }, 1920, 1080);
    expect(rect).toEqual({ x: 10, y: 20, width: 1280, height: 720 });
  });

  it("computes letterboxed rect (16:9 video inside 4:3 container)", () => {
    const rect = computeRenderedContentRect({ x: 0, y: 0, width: 800, height: 600 }, 1920, 1080);
    expect(rect).not.toBeNull();
    expect(rect!.x).toBeCloseTo(0, 6);
    expect(rect!.width).toBeCloseTo(800, 6);
    expect(rect!.height).toBeCloseTo(450, 6);
    expect(rect!.y).toBeCloseTo(75, 6);
  });

  it("computes pillarboxed rect (16:9 video inside 21:9 ultrawide Theater/Fullscreen box)", () => {
    const rect = computeRenderedContentRect({ x: 0, y: 0, width: 2560, height: 1080 }, 1920, 1080);
    expect(rect).not.toBeNull();
    expect(rect!.y).toBeCloseTo(0, 6);
    expect(rect!.height).toBeCloseTo(1080, 6);
    expect(rect!.width).toBeCloseTo(1920, 6);
    expect(rect!.x).toBeCloseTo(320, 6);
  });

  it("supports cover fitMode when requested", () => {
    const rect = computeRenderedContentRect(
      { x: 0, y: 0, width: 800, height: 600 },
      1920,
      1080,
      "cover",
    );
    expect(rect).not.toBeNull();
    expect(rect!.height).toBeCloseTo(600, 6);
    expect(rect!.width).toBeCloseTo((1920 * 600) / 1080, 6);
    expect(rect!.x).toBeCloseTo((800 - rect!.width) / 2, 6);
  });

  it("round-trips forward and inverse projection across pillarboxed Theater Mode", () => {
    const content = computeRenderedContentRect(
      { x: 0, y: 0, width: 2560, height: 1080 },
      1920,
      1080,
    )!;
    const norm = { x: 0.0525, y: 0.0625, w: 0.025, h: 0.875 };
    const css = projectNormalizedRectToCss(norm, content);

    expect(css.x).toBeCloseTo(320 + 0.0525 * 1920, 5);
    expect(css.y).toBeCloseTo(0.0625 * 1080, 5);
    expect(css.width).toBeCloseTo(0.025 * 1920, 5);
    expect(css.height).toBeCloseTo(0.875 * 1080, 5);

    const recovered = projectCssBoxToNormalizedRect(
      css.x + css.width,
      css.y + css.height,
      css.x,
      css.y,
      content,
    );
    expect(recovered).toEqual(norm);
  });

  it("strictly clamps pointer selections spilling into black pillarbox/letterbox bars", () => {
    const content = { x: 320, y: 50, width: 1920, height: 1080 };
    // Drag starting way outside left pillarbox (-50) to inside frame (416) and past bottom (1400).
    const rect = projectCssBoxToNormalizedRect(-50, 50, 416, 1400, content);
    expect(rect).toEqual({
      x: 0,
      y: 0,
      w: round4((416 - 320) / 1920),
      h: 1,
    });

    // Selection completely inside left pillarbox returns null.
    expect(projectCssBoxToNormalizedRect(10, 100, 200, 400, content)).toBeNull();
  });

  it("projects pointer points inside content rect and rejects points in black bars by default", () => {
    const content = { x: 100, y: 50, width: 1000, height: 500 };
    expect(projectCssPointToNormalized(50, 200, content)).toBeNull();
    expect(projectCssPointToNormalized(50, 200, content, { clampToBounds: true })).toEqual({
      x: 0,
      y: 0.3,
    });
    expect(projectCssPointToNormalized(600, 300, content)).toEqual({ x: 0.5, y: 0.5 });
  });

  it("maps NormalizedRect cleanly to FrameBuffer pixels via isomorphism", () => {
    const frameRect = projectNormalizedRectToFrameRect(
      { x: 0.1, y: 0.05, w: 0.025, h: 0.9 },
      480,
      270,
    );
    expect(frameRect).toEqual({
      x: 48,
      y: 13,
      width: 12,
      height: 243,
    });
  });

  it("clamps normalizeRect rounding overflow so x + w <= 1 and y + h <= 1", () => {
    const r = normalizeRect({ x: 0.99994, y: 0, w: 0.00014, h: 1.5 });
    expect(r).not.toBeNull();
    expect(r!.x + r!.w).toBeLessThanOrEqual(1);
    expect(r!.y + r!.h).toBeLessThanOrEqual(1);
    expect(Object.is(round4(-0.00001), -0)).toBe(false);
  });

  it("bounds CV capture dimensions by long/short edge so portrait 9:16 analyzes at 270x480", () => {
    expect(computeBoundedFrameSize(1920, 1080, 480, 270)).toEqual({ width: 480, height: 270 });
    expect(computeBoundedFrameSize(1080, 1920, 480, 270)).toEqual({ width: 270, height: 480 });
    expect(computeBoundedFrameSize(1440, 1080, 480, 270)).toEqual({ width: 360, height: 270 });
    expect(computeBoundedFrameSize(320, 180, 480, 270)).toEqual({ width: 320, height: 180 });
    expect(computeBoundedFrameSize(0, 1080, 480, 270)).toBeNull();
    expect(computeBoundedFrameSize(1920, Number.NaN, 480, 270)).toBeNull();
  });
});
