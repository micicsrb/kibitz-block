/**
 * Unit tests for deterministic startup canvas readback probe.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { describe, expect, it } from "vitest";
import {
  getProbePattern,
  PROBE_HEIGHT,
  PROBE_WIDTH,
  verifyProbeReadback,
} from "../src/core/sampling/canvas-probe.js";

describe("canvas-probe", () => {
  it("passes when readback matches the deterministic 4x4 pattern exactly", () => {
    const expected = getProbePattern();
    expect(expected.width).toBe(PROBE_WIDTH);
    expect(expected.height).toBe(PROBE_HEIGHT);
    expect(expected.data.length).toBe(4 * 4 * 4);

    const check = verifyProbeReadback({
      width: expected.width,
      height: expected.height,
      data: new Uint8ClampedArray(expected.data),
    });
    expect(check).toEqual({
      ok: true,
      maxChannelDelta: 0,
      mismatchedPixels: 0,
    });
  });

  it("detects even 1-LSB anti-fingerprinting randomization noise", () => {
    const noisy = new Uint8ClampedArray(getProbePattern().data);
    noisy[12] = (noisy[12] ?? 0) + 1; // perturb R of pixel 3 by 1

    const check = verifyProbeReadback({
      width: PROBE_WIDTH,
      height: PROBE_HEIGHT,
      data: noisy,
    });
    expect(check.ok).toBe(false);
    expect(check.maxChannelDelta).toBe(1);
    expect(check.mismatchedPixels).toBe(1);
  });

  it("rejects wrong dimensions or truncated buffers", () => {
    const check = verifyProbeReadback({
      width: 2,
      height: 2,
      data: new Uint8ClampedArray(16),
    });
    expect(check.ok).toBe(false);
    expect(check.mismatchedPixels).toBe(16);
  });
});
