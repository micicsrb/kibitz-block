/**
 * Exact Rendered Video Content Rect math, forward/inverse projection, and clamping.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import type { FitMode, NormalizedRect, PixelRect } from "../types.js";

/** Clamp a numeric value into [min, max]. */
export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/** Round to 4 decimal places (0.0001 precision), normalizing -0 to 0. */
export function round4(value: number): number {
  const rounded = Math.round(value * 10_000) / 10_000;
  return rounded === 0 ? 0 : rounded;
}

/**
 * Normalize and clamp a NormalizedRect into [0, 1] at 4-decimal precision.
 * Returns null if any field is non-finite or the resulting width/height is <= 0.
 */
export function normalizeRect(rect: NormalizedRect): NormalizedRect | null {
  if (
    !Number.isFinite(rect.x) ||
    !Number.isFinite(rect.y) ||
    !Number.isFinite(rect.w) ||
    !Number.isFinite(rect.h)
  ) {
    return null;
  }

  const x1 = clamp(rect.x, 0, 1);
  const y1 = clamp(rect.y, 0, 1);
  const x2 = clamp(rect.x + rect.w, 0, 1);
  const y2 = clamp(rect.y + rect.h, 0, 1);

  const x = round4(x1);
  const y = round4(y1);
  let w = round4(x2 - x1);
  let h = round4(y2 - y1);

  // Guard against 4-decimal rounding pushing x + w or y + h slightly above 1.
  if (x + w > 1) {
    w = round4(1 - x);
  }
  if (y + h > 1) {
    h = round4(1 - y);
  }

  if (w <= 0 || h <= 0) {
    return null;
  }

  return { x, y, w, h };
}

/**
 * Compute the active rendered video content rectangle (Ox, Oy, Cw, Ch) fitted inside
 * the video layout box (Bx, By, Bw, Bh) using object-fit: contain (default) or cover.
 *
 * Returns null when layout or intrinsic stream dimensions are not yet positive.
 */
export function computeRenderedContentRect(
  videoBox: PixelRect,
  videoWidth: number,
  videoHeight: number,
  fitMode: FitMode = "contain",
): PixelRect | null {
  if (
    !Number.isFinite(videoBox.x) ||
    !Number.isFinite(videoBox.y) ||
    !Number.isFinite(videoBox.width) ||
    !Number.isFinite(videoBox.height) ||
    !Number.isFinite(videoWidth) ||
    !Number.isFinite(videoHeight)
  ) {
    return null;
  }

  if (videoBox.width <= 0 || videoBox.height <= 0 || videoWidth <= 0 || videoHeight <= 0) {
    return null;
  }

  const scaleX = videoBox.width / videoWidth;
  const scaleY = videoBox.height / videoHeight;
  const scale = fitMode === "cover" ? Math.max(scaleX, scaleY) : Math.min(scaleX, scaleY);

  const width = videoWidth * scale;
  const height = videoHeight * scale;
  const x = videoBox.x + (videoBox.width - width) / 2;
  const y = videoBox.y + (videoBox.height - height) / 2;

  return { x, y, width, height };
}

/**
 * Forward projection: NormalizedRect [0, 1] -> CSS pixels relative to overlay host.
 */
export function projectNormalizedRectToCss(
  rect: NormalizedRect,
  contentRect: PixelRect,
): PixelRect {
  return {
    x: contentRect.x + rect.x * contentRect.width,
    y: contentRect.y + rect.y * contentRect.height,
    width: rect.w * contentRect.width,
    height: rect.h * contentRect.height,
  };
}

/**
 * Inverse projection: pointer CSS endpoints relative to overlay host -> 4-decimal NormalizedRect.
 * Strictly clamps both endpoints to the active rendered video content rect so selections never
 * spill into letterbox or pillarbox bars.
 */
export function projectCssBoxToNormalizedRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  contentRect: PixelRect,
): NormalizedRect | null {
  if (
    !Number.isFinite(x1) ||
    !Number.isFinite(y1) ||
    !Number.isFinite(x2) ||
    !Number.isFinite(y2) ||
    contentRect.width <= 0 ||
    contentRect.height <= 0
  ) {
    return null;
  }

  const ox = contentRect.x;
  const oy = contentRect.y;
  const maxX = ox + contentRect.width;
  const maxY = oy + contentRect.height;

  const xMin = clamp(Math.min(x1, x2), ox, maxX);
  const xMax = clamp(Math.max(x1, x2), ox, maxX);
  const yMin = clamp(Math.min(y1, y2), oy, maxY);
  const yMax = clamp(Math.max(y1, y2), oy, maxY);

  const rawX = (xMin - ox) / contentRect.width;
  const rawY = (yMin - oy) / contentRect.height;
  const rawW = (xMax - xMin) / contentRect.width;
  const rawH = (yMax - yMin) / contentRect.height;

  return normalizeRect({ x: rawX, y: rawY, w: rawW, h: rawH });
}

/**
 * Project a single overlay-relative CSS point into normalized video coordinates [0, 1]^2.
 * Returns null if the point falls outside the active video content rect unless clampToBounds is true.
 */
export function projectCssPointToNormalized(
  px: number,
  py: number,
  contentRect: PixelRect,
  options?: { clampToBounds?: boolean },
): { x: number; y: number } | null {
  if (
    !Number.isFinite(px) ||
    !Number.isFinite(py) ||
    contentRect.width <= 0 ||
    contentRect.height <= 0
  ) {
    return null;
  }

  const ox = contentRect.x;
  const oy = contentRect.y;
  const maxX = ox + contentRect.width;
  const maxY = oy + contentRect.height;

  const clampToBounds = options?.clampToBounds ?? false;
  if (!clampToBounds && (px < ox || px > maxX || py < oy || py > maxY)) {
    return null;
  }

  const cx = clamp(px, ox, maxX);
  const cy = clamp(py, oy, maxY);

  return {
    x: round4((cx - ox) / contentRect.width),
    y: round4((cy - oy) / contentRect.height),
  };
}

/**
 * Offscreen frame-buffer isomorphism: map NormalizedRect directly to integer FrameBuffer pixels.
 */
export function projectNormalizedRectToFrameRect(
  rect: NormalizedRect,
  frameWidth: number,
  frameHeight: number,
): PixelRect | null {
  if (frameWidth <= 0 || frameHeight <= 0) {
    return null;
  }

  const normalized = normalizeRect(rect);
  if (!normalized) {
    return null;
  }

  const fx = clamp(Math.floor(normalized.x * frameWidth), 0, frameWidth - 1);
  const fy = clamp(Math.floor(normalized.y * frameHeight), 0, frameHeight - 1);
  const fw = clamp(Math.ceil(normalized.w * frameWidth), 1, frameWidth - fx);
  const fh = clamp(Math.ceil(normalized.h * frameHeight), 1, frameHeight - fy);

  return { x: fx, y: fy, width: fw, height: fh };
}

/**
 * Compute orientation-aware downscaled capture dimensions bounded by long/short edge
 * (`maxLongEdge` x `maxShortEdge` for landscape, `maxShortEdge` x `maxLongEdge` for portrait).
 * Ensures portrait 9:16 videos analyze at 270x480 instead of squashing to 152x270.
 */
export function computeBoundedFrameSize(
  videoWidth: number,
  videoHeight: number,
  maxLongEdge = 480,
  maxShortEdge = 270,
): { width: number; height: number } | null {
  if (
    !Number.isFinite(videoWidth) ||
    !Number.isFinite(videoHeight) ||
    videoWidth <= 0 ||
    videoHeight <= 0 ||
    maxLongEdge <= 0 ||
    maxShortEdge <= 0
  ) {
    return null;
  }

  const isPortrait = videoHeight > videoWidth;
  const maxW = isPortrait ? maxShortEdge : maxLongEdge;
  const maxH = isPortrait ? maxLongEdge : maxShortEdge;
  const scale = Math.min(1, maxW / videoWidth, maxH / videoHeight);

  return {
    width: Math.max(1, Math.round(videoWidth * scale)),
    height: Math.max(1, Math.round(videoHeight * scale)),
  };
}
