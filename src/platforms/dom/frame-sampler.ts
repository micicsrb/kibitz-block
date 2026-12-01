/**
 * Unified content-script downscaled frame sampler with automatic canvas backend fallback
 * (detached HTMLCanvasElement <-> OffscreenCanvas), deterministic anti-fingerprinting probe,
 * transient startup/seek retry handling, and graceful CORS/DRM taint fallback.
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
import {
  type CanvasBackendFactories,
  type CanvasBackendKind,
  classifyCanvasError,
  copyPixelsIntoImageData,
  createSamplingCanvas,
  DEFAULT_CANVAS_BACKEND_ORDER,
  ensureSamplingCanvas,
  type SamplingCanvasSurface,
  toLocalPixelBuffer,
} from "./canvas-backend.js";

const CONSECUTIVE_PLAYBACK_FAILURES_TO_TAINT = 3;

export interface FrameSamplerOptions {
  /** Preferred backend order; defaults to `["html-canvas", "offscreen"]`. */
  backendOrder?: readonly CanvasBackendKind[];
  /** Optional canvas factories for deterministic unit testing. */
  factories?: CanvasBackendFactories;
}

export type FrameCaptureOutcome =
  | { status: "ok"; buffer: FrameBuffer; backend: CanvasBackendKind }
  | { status: "not-ready"; buffer: null; reason: "video-not-ready" | "transient-error" }
  | { status: "tainted"; buffer: null }
  | { status: "randomized"; buffer: null };

type DegradedReason = "startup-unavailable" | "randomized" | "stream-tainted";

interface PausedFrameCache {
  video: HTMLVideoElement;
  currentTime: number;
  videoWidth: number;
  videoHeight: number;
  width: number;
  height: number;
  buffer: FrameBuffer;
}

function normalizeBackendOrder(order?: readonly CanvasBackendKind[]): CanvasBackendKind[] {
  const source = order && order.length > 0 ? order : DEFAULT_CANVAS_BACKEND_ORDER;
  const unique: CanvasBackendKind[] = [];
  for (const backend of source) {
    if ((backend === "html-canvas" || backend === "offscreen") && !unique.includes(backend)) {
      unique.push(backend);
    }
  }
  return unique.length > 0 ? unique : [...DEFAULT_CANVAS_BACKEND_ORDER];
}

export class FrameSampler {
  private status: CanvasProbeStatus = "ok";
  private degradedReason: DegradedReason | null = null;
  private backendOrder: CanvasBackendKind[];
  private factories?: CanvasBackendFactories;
  private activeBackend: CanvasBackendKind | null = null;
  private probedBackends = new Set<CanvasBackendKind>();
  private surface: SamplingCanvasSurface | null = null;
  private pausedCache: PausedFrameCache | null = null;
  private lastCaptureOutcome: FrameCaptureOutcome["status"] | null = null;
  private consecutivePlaybackFailures = 0;
  private onDegradedCallback?: (status: CanvasProbeStatus) => void;

  constructor(
    onDegraded?: (status: CanvasProbeStatus) => void,
    options?: FrameSamplerOptions,
  ) {
    this.onDegradedCallback = onDegraded;
    this.backendOrder = normalizeBackendOrder(options?.backendOrder);
    this.factories = options?.factories;
  }

  getStatus(): CanvasProbeStatus {
    return this.status;
  }

  getActiveBackend(): CanvasBackendKind | null {
    return this.activeBackend;
  }

  getLastCaptureOutcome(): FrameCaptureOutcome["status"] | null {
    return this.lastCaptureOutcome;
  }

  isDegraded(): boolean {
    return this.status !== "ok";
  }

  /**
   * Clear per-video stream taint when navigating to a new video in an SPA.
   * Preserves browser-wide privacy-shield (`"randomized"`) and startup-unavailable states.
   * Returns true if status recovered from `"tainted"` back to `"ok"`.
   */
  resetStreamTaint(): boolean {
    this.pausedCache = null;
    this.consecutivePlaybackFailures = 0;
    this.lastCaptureOutcome = null;
    if (this.status === "tainted" && this.degradedReason === "stream-tainted") {
      this.status = "ok";
      this.degradedReason = null;
      this.surface = null;
      return true;
    }
    return false;
  }

  /**
   * Run the deterministic 4x4 double-read pixel probe once at startup to detect
   * anti-fingerprinting noise (Brave Strict Shields, Firefox Strict ETP / RFP)
   * and lock a working sampling canvas backend (`"html-canvas"` or `"offscreen"`).
   */
  runStartupProbe(): CanvasProbeStatus {
    for (const backend of this.backendOrder) {
      const result = this.probeBackendReadback(backend);
      if (result === "ok") {
        this.probedBackends.add(backend);
        this.activeBackend = backend;
        this.status = "ok";
        this.degradedReason = null;
        return this.status;
      }
      if (result === "randomized") {
        // Respect browser privacy shields immediately; never attempt to bypass via another backend.
        this.markDegraded("randomized", "randomized");
        return this.status;
      }
      // Single-backend construction or readback error: fall through and try the fallback backend.
    }

    this.markDegraded("tainted", "startup-unavailable");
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
    return this.captureVideoFrameWithStatus(video, maxWidth, maxHeight).buffer;
  }

  /**
   * Structured capture variant exposing `"ok"`, retryable `"not-ready"`, `"tainted"`,
   * and `"randomized"` outcomes along with the working backend.
   */
  captureVideoFrameWithStatus(
    video: HTMLVideoElement,
    maxWidth = 640,
    maxHeight = 360,
  ): FrameCaptureOutcome {
    if (this.status !== "ok") {
      this.lastCaptureOutcome = this.status;
      return { status: this.status, buffer: null };
    }

    if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
      this.lastCaptureOutcome = "not-ready";
      return { status: "not-ready", buffer: null, reason: "video-not-ready" };
    }

    const scaleW = video.videoWidth > maxWidth ? maxWidth / video.videoWidth : 1;
    const scaleH = video.videoHeight > maxHeight ? maxHeight / video.videoHeight : 1;
    const scale = Math.min(scaleW, scaleH);
    const width = Math.max(1, Math.round(video.videoWidth * scale));
    const height = Math.max(1, Math.round(video.videoHeight * scale));

    return this.captureVideoFrameExactWithStatus(video, width, height);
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
    return this.captureVideoFrameBoundedWithStatus(video, maxLongEdge, maxShortEdge).buffer;
  }

  /**
   * Structured orientation-aware bounded capture variant.
   */
  captureVideoFrameBoundedWithStatus(
    video: HTMLVideoElement,
    maxLongEdge = 480,
    maxShortEdge = 270,
  ): FrameCaptureOutcome {
    if (this.status !== "ok") {
      this.lastCaptureOutcome = this.status;
      return { status: this.status, buffer: null };
    }

    if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
      this.lastCaptureOutcome = "not-ready";
      return { status: "not-ready", buffer: null, reason: "video-not-ready" };
    }

    const size = computeBoundedFrameSize(
      video.videoWidth,
      video.videoHeight,
      maxLongEdge,
      maxShortEdge,
    );
    if (!size) {
      this.lastCaptureOutcome = "not-ready";
      return { status: "not-ready", buffer: null, reason: "video-not-ready" };
    }

    return this.captureVideoFrameExactWithStatus(video, size.width, size.height);
  }

  private probeBackendReadback(backend: CanvasBackendKind): "ok" | "randomized" | "error" {
    const probeSurface = createSamplingCanvas(
      backend,
      PROBE_WIDTH,
      PROBE_HEIGHT,
      this.factories,
    );
    if (!probeSurface) {
      return "error";
    }

    try {
      const expected = getProbePattern();
      const imageData = probeSurface.ctx.createImageData(PROBE_WIDTH, PROBE_HEIGHT);
      copyPixelsIntoImageData(imageData.data, expected.data);
      probeSurface.ctx.putImageData(imageData, 0, 0);

      // Perform two consecutive deterministic readbacks to detect both per-session
      // farbling (Brave Strict Shields / Firefox Strict ETP / RFP) and per-read noise.
      const read1 = probeSurface.ctx.getImageData(0, 0, PROBE_WIDTH, PROBE_HEIGHT);
      const check1 = verifyProbeReadback({
        data: toLocalPixelBuffer(read1.data),
        width: read1.width,
        height: read1.height,
      });
      if (!check1.ok) {
        return "randomized";
      }

      const read2 = probeSurface.ctx.getImageData(0, 0, PROBE_WIDTH, PROBE_HEIGHT);
      const check2 = verifyProbeReadback({
        data: toLocalPixelBuffer(read2.data),
        width: read2.width,
        height: read2.height,
      });
      if (!check2.ok) {
        return "randomized";
      }

      return "ok";
    } catch {
      return "error";
    }
  }

  private getCandidateBackends(): CanvasBackendKind[] {
    if (!this.activeBackend) {
      return [...this.backendOrder];
    }
    const candidates: CanvasBackendKind[] = [this.activeBackend];
    for (const backend of this.backendOrder) {
      if (!candidates.includes(backend)) {
        candidates.push(backend);
      }
    }
    return candidates;
  }

  private captureVideoFrameExactWithStatus(
    video: HTMLVideoElement,
    width: number,
    height: number,
  ): FrameCaptureOutcome {
    if (
      video.readyState < 2 ||
      video.videoWidth <= 0 ||
      video.videoHeight <= 0 ||
      width <= 0 ||
      height <= 0
    ) {
      this.lastCaptureOutcome = "not-ready";
      return { status: "not-ready", buffer: null, reason: "video-not-ready" };
    }

    if (
      video.paused &&
      !video.seeking &&
      this.activeBackend &&
      this.pausedCache &&
      this.pausedCache.video === video &&
      this.pausedCache.currentTime === video.currentTime &&
      this.pausedCache.videoWidth === video.videoWidth &&
      this.pausedCache.videoHeight === video.videoHeight &&
      this.pausedCache.width === width &&
      this.pausedCache.height === height
    ) {
      this.lastCaptureOutcome = "ok";
      return {
        status: "ok",
        buffer: this.pausedCache.buffer,
        backend: this.activeBackend,
      };
    }

    const candidates = this.getCandidateBackends();
    let attemptedCount = 0;
    let securityErrorCount = 0;

    for (const backend of candidates) {
      const surface = ensureSamplingCanvas(
        this.surface,
        backend,
        width,
        height,
        this.factories,
      );
      if (!surface) {
        continue;
      }
      attemptedCount += 1;

      try {
        surface.ctx.drawImage(video, 0, 0, width, height);
        const img = surface.ctx.getImageData(0, 0, width, height);

        // If we fell back to a backend not yet validated by runStartupProbe(),
        // ensure browser privacy-shield farbling detection still runs on it.
        if (!this.probedBackends.has(backend)) {
          const probe = this.probeBackendReadback(backend);
          if (probe === "randomized") {
            this.markDegraded("randomized", "randomized");
            this.lastCaptureOutcome = "randomized";
            return { status: "randomized", buffer: null };
          }
          if (probe === "ok") {
            this.probedBackends.add(backend);
          }
        }

        this.activeBackend = backend;
        this.surface = surface;
        this.consecutivePlaybackFailures = 0;
        this.lastCaptureOutcome = "ok";

        const buffer: FrameBuffer = {
          data: toLocalPixelBuffer(img.data),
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

        return { status: "ok", buffer, backend };
      } catch (error) {
        const errorKind = classifyCanvasError(error);
        if (errorKind === "transient") {
          // Undecoded startup frame or mid-seek video state (e.g. InvalidStateError /
          // Firefox NS_ERROR_NOT_AVAILABLE): never misclassify as a protected stream.
          this.lastCaptureOutcome = "not-ready";
          return { status: "not-ready", buffer: null, reason: "transient-error" };
        }

        // Drop a potentially tainted or incompatible canvas instance before trying fallback.
        if (this.surface === surface) {
          this.surface = null;
        }
        if (errorKind === "security") {
          securityErrorCount += 1;
        }
      }
    }

    if (attemptedCount === 0) {
      this.markDegraded("tainted", "startup-unavailable");
      this.lastCaptureOutcome = "tainted";
      return { status: "tainted", buffer: null };
    }

    // All candidate backends failed without a transient video-state error.
    // Classify immediately as tainted when SecurityError occurred on a decoded frame.
    if (securityErrorCount > 0) {
      this.markDegraded("tainted", "stream-tainted");
      this.lastCaptureOutcome = "tainted";
      return { status: "tainted", buffer: null };
    }

    // Non-SecurityError, non-transient failures across all backends: require consistent
    // failure after playback starts before declaring the stream tainted.
    if (!video.paused && !video.seeking) {
      this.consecutivePlaybackFailures += 1;
      if (this.consecutivePlaybackFailures >= CONSECUTIVE_PLAYBACK_FAILURES_TO_TAINT) {
        this.markDegraded("tainted", "stream-tainted");
        this.lastCaptureOutcome = "tainted";
        return { status: "tainted", buffer: null };
      }
    }

    this.lastCaptureOutcome = "not-ready";
    return { status: "not-ready", buffer: null, reason: "transient-error" };
  }

  dispose(): void {
    this.surface = null;
    this.pausedCache = null;
  }

  private markDegraded(next: CanvasProbeStatus, reason: DegradedReason): void {
    if (this.status === next) return;
    this.status = next;
    this.degradedReason = reason;
    this.surface = null;
    this.pausedCache = null;
    this.onDegradedCallback?.(next);
  }
}
