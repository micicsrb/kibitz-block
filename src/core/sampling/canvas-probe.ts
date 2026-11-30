/**
 * Deterministic startup pixel readback probe for detecting tainted or anti-fingerprinting canvases.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import type { FrameBuffer } from "../types.js";

export const PROBE_WIDTH = 4;
export const PROBE_HEIGHT = 4;

export interface ProbeVerificationResult {
  ok: boolean;
  maxChannelDelta: number;
  mismatchedPixels: number;
}

/**
 * Generate a deterministic 4x4 RGBA test pattern with non-trivial RGB channels
 * and opaque alpha (255) so lossless 2D readback preserves exact byte values,
 * while privacy-shield noise injection perturbs at least one channel.
 */
export function getProbePattern(): FrameBuffer {
  const data = new Uint8ClampedArray(PROBE_WIDTH * PROBE_HEIGHT * 4);
  for (let y = 0; y < PROBE_HEIGHT; y++) {
    for (let x = 0; x < PROBE_WIDTH; x++) {
      const idx = (y * PROBE_WIDTH + x) * 4;
      data[idx] = 23 + x * 57;
      data[idx + 1] = 41 + y * 53;
      data[idx + 2] = 19 + (x + y) * 31;
      data[idx + 3] = 255;
    }
  }
  return {
    data,
    width: PROBE_WIDTH,
    height: PROBE_HEIGHT,
  };
}

/**
 * Compare readback pixels against the deterministic 4x4 probe pattern.
 */
export function verifyProbeReadback(
  actual: FrameBuffer,
  tolerance = 0,
): ProbeVerificationResult {
  const expected = getProbePattern();

  if (
    actual.width !== expected.width ||
    actual.height !== expected.height ||
    actual.data.length !== expected.data.length
  ) {
    return {
      ok: false,
      maxChannelDelta: 255,
      mismatchedPixels: PROBE_WIDTH * PROBE_HEIGHT,
    };
  }

  let maxChannelDelta = 0;
  let mismatchedPixels = 0;

  for (let i = 0; i < expected.data.length; i += 4) {
    const dr = Math.abs((actual.data[i] ?? 0) - (expected.data[i] ?? 0));
    const dg = Math.abs((actual.data[i + 1] ?? 0) - (expected.data[i + 1] ?? 0));
    const db = Math.abs((actual.data[i + 2] ?? 0) - (expected.data[i + 2] ?? 0));
    const da = Math.abs((actual.data[i + 3] ?? 0) - (expected.data[i + 3] ?? 0));

    const pixelMax = Math.max(dr, dg, db, da);
    if (pixelMax > maxChannelDelta) {
      maxChannelDelta = pixelMax;
    }
    if (pixelMax > tolerance) {
      mismatchedPixels += 1;
    }
  }

  return {
    ok: mismatchedPixels === 0,
    maxChannelDelta,
    mismatchedPixels,
  };
}
