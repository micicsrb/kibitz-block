/**
 * OffscreenCanvas / canvas downscaled frame sampler with startup anti-fingerprinting probe
 * and graceful CORS-taint fallback.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { computeBoundedFrameSize } from "../../core/geometry/content-rect.js";
import {
  getProbePattern,
  PROBE_HEIGHT,
  PROBE_WIDTH,
  verifyProbeReadback,
} from "../../core/sampling/canvas-probe.js";
import type { CanvasProbeStatus, FrameBuffer } from "../../core/types.js";

type Canvas2DContext = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

interface ScratchSurface {
  canvas: OffscreenCanvas | HTMLCanvasElement;
  ctx: Canvas2DContext;
}

function createSurface(width: number, height: number): ScratchSurface | null {
  try {
    if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (ctx) return { canvas, ctx };
    }
  } catch {
    // Fall back to standard HTMLCanvasElement below.
  }

  try {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx) return { canvas, ctx };
  } catch {
    return null;
  }

  return null;
}

interface PausedFrameCache {
  video: HTMLVideoElement;
  currentTime: number;
  videoWidth: number;
  videoHeight: number;
  width: number;
  height: number;
  buffer: FrameBuffer;
}

export class FrameSampler {
  private status: CanvasProbeStatus = "ok";
  private surface: ScratchSurface | null = null;
  private pausedCache: PausedFrameCache | null = null;
  private onDegradedCallback?: (status: CanvasProbeStatus) => void;

  constructor(onDegraded?: (status: CanvasProbeStatus) => void) {
    this.onDegradedCallback = onDegraded;
  }

  getStatus(): CanvasProbeStatus {
    return this.status;
  }

  isDegraded(): boolean {
    return this.status !== "ok";
  }

  /**
   * Run the deterministic 4x4 pixel readback probe once at startup to detect
   * anti-fingerprinting noise (Brave Strict Shields, Firefox RFP) or blocked readback.
   */
  runStartupProbe(): CanvasProbeStatus {
    const probeSurface = createSurface(PROBE_WIDTH, PROBE_HEIGHT);
    if (!probeSurface) {
      this.markDegraded("tainted");
      return this.status;
    }

    try {
      const expected = getProbePattern();
      const imageData = probeSurface.ctx.createImageData(PROBE_WIDTH, PROBE_HEIGHT);
      imageData.data.set(expected.data);
      probeSurface.ctx.putImageData(imageData, 0, 0);

      const readback = probeSurface.ctx.getImageData(0, 0, PROBE_WIDTH, PROBE_HEIGHT);
      const verification = verifyProbeReadback({
        data: readback.data,
        width: readback.width,
        height: readback.height,
      });

      if (!verification.ok) {
        this.markDegraded("randomized");
      } else {
        this.status = "ok";
      }
    } catch {
      this.markDegraded("tainted");
    }

    return this.status;
  }

  /**
   * Capture a downscaled RGBA FrameBuffer directly from the intrinsic decoded video frame.
   * Caps both width and height (default 640x360) and reuses the cached FrameBuffer while
   * `video.paused` and `video.currentTime` are unchanged.
   */
  captureVideoFrame(
    video: HTMLVideoElement,
    maxWidth = 640,
    maxHeight = 360,
  ): FrameBuffer | null {
    if (this.status !== "ok") {
      return null;
    }

    if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
      return null;
    }

    const scaleW = video.videoWidth > maxWidth ? maxWidth / video.videoWidth : 1;
    const scaleH = video.videoHeight > maxHeight ? maxHeight / video.videoHeight : 1;
    const scale = Math.min(scaleW, scaleH);
    const width = Math.max(1, Math.round(video.videoWidth * scale));
    const height = Math.max(1, Math.round(video.videoHeight * scale));

    return this.captureVideoFrameExact(video, width, height);
  }

  /**
   * Capture an orientation-aware downscaled FrameBuffer bounded by long/short edge
   * (480x270 landscape, 270x480 portrait) for CV detection and verification.
   */
  captureVideoFrameBounded(
    video: HTMLVideoElement,
    maxLongEdge = 480,
    maxShortEdge = 270,
  ): FrameBuffer | null {
    if (this.status !== "ok") {
      return null;
    }

    if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
      return null;
    }

    const size = computeBoundedFrameSize(
      video.videoWidth,
      video.videoHeight,
      maxLongEdge,
      maxShortEdge,
    );
    if (!size) return null;

    return this.captureVideoFrameExact(video, size.width, size.height);
  }

  private captureVideoFrameExact(
    video: HTMLVideoElement,
    width: number,
    height: number,
  ): FrameBuffer | null {
    if (
      video.paused &&
      !video.seeking &&
      this.pausedCache &&
      this.pausedCache.video === video &&
      this.pausedCache.currentTime === video.currentTime &&
      this.pausedCache.videoWidth === video.videoWidth &&
      this.pausedCache.videoHeight === video.videoHeight &&
      this.pausedCache.width === width &&
      this.pausedCache.height === height
    ) {
      return this.pausedCache.buffer;
    }

    if (!this.surface) {
      this.surface = createSurface(width, height);
    }
    if (!this.surface) {
      this.markDegraded("tainted");
      return null;
    }

    if (this.surface.canvas.width !== width || this.surface.canvas.height !== height) {
      this.surface.canvas.width = width;
      this.surface.canvas.height = height;
    }

    try {
      this.surface.ctx.drawImage(video, 0, 0, width, height);
      const img = this.surface.ctx.getImageData(0, 0, width, height);
      const buffer: FrameBuffer = {
        data: img.data,
        width: img.width,
        height: img.height,
      };
      if (video.paused && !video.seeking) {
        this.pausedCache = {
          video,
          currentTime: video.currentTime,
          videoWidth: video.videoWidth,
          videoHeight: video.videoHeight,
          width,
          height,
          buffer,
        };
      } else {
        this.pausedCache = null;
      }
      return buffer;
    } catch {
      // SecurityError from CORS-tainted video or privacy shield restriction.
      this.markDegraded("tainted");
      return null;
    }
  }

  dispose(): void {
    this.surface = null;
    this.pausedCache = null;
  }

  private markDegraded(next: CanvasProbeStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.surface = null;
    this.pausedCache = null;
    this.onDegradedCallback?.(next);
  }
}
