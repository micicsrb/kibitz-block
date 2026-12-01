/**
 * Unit tests for unified content-script canvas backend fallback, transient video-frame
 * error handling, true SecurityError taint degradation, and anti-fingerprinting detection.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { describe, expect, it, vi } from "vitest";
import {
  classifyCanvasError,
  copyPixelsIntoImageData,
  toLocalPixelBuffer,
} from "../src/platforms/dom/canvas-backend.js";
import { FrameSampler } from "../src/platforms/dom/frame-sampler.js";

interface MockCanvasOptions {
  /** Pixel RGBA written by `drawImage(video)` into this canvas's backing buffer. */
  videoPixel?: [number, number, number, number];
  /** Optional error factory invoked inside `drawImage`. */
  onDrawImage?: (callIndex: number, video: HTMLVideoElement) => void;
  /** Optional error factory invoked inside `getImageData` (after drawImage or putImageData). */
  onGetImageData?: (callIndex: number, afterVideoDraw: boolean) => void;
  /** Optional error factory invoked inside `putImageData`. */
  onPutImageData?: (callIndex: number) => void;
  /** Perturb a pixel byte during `getImageData` to simulate Brave Shields / Firefox Strict ETP. */
  farbleOnReadCall?: (readCallIndex: number, data: Uint8ClampedArray) => void;
}

interface MockCanvasHandle {
  canvas: HTMLCanvasElement;
  drawCalls: number;
  getImageDataCalls: number;
  putImageDataCalls: number;
}

function createMockCanvas(options: MockCanvasOptions = {}): MockCanvasHandle {
  let width = 1;
  let height = 1;
  let backing = new Uint8ClampedArray(4);
  let lastOpWasVideoDraw = false;
  const handle: MockCanvasHandle = {
    canvas: null as unknown as HTMLCanvasElement,
    drawCalls: 0,
    getImageDataCalls: 0,
    putImageDataCalls: 0,
  };

  const resetBacking = (): void => {
    backing = new Uint8ClampedArray(Math.max(1, width) * Math.max(1, height) * 4);
    lastOpWasVideoDraw = false;
  };

  const ctx = {
    createImageData(w: number, h: number): ImageData {
      return {
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
        colorSpace: "srgb",
      } as ImageData;
    },
    putImageData(imageData: ImageData, _dx: number, _dy: number): void {
      handle.putImageDataCalls += 1;
      options.onPutImageData?.(handle.putImageDataCalls);
      backing = new Uint8ClampedArray(imageData.data);
      lastOpWasVideoDraw = false;
    },
    drawImage(video: HTMLVideoElement, _dx: number, _dy: number, dw: number, dh: number): void {
      handle.drawCalls += 1;
      options.onDrawImage?.(handle.drawCalls, video);
      const pixel = options.videoPixel ?? [44, 128, 212, 255];
      backing = new Uint8ClampedArray(dw * dh * 4);
      for (let i = 0; i < backing.length; i += 4) {
        backing[i] = pixel[0];
        backing[i + 1] = pixel[1];
        backing[i + 2] = pixel[2];
        backing[i + 3] = pixel[3];
      }
      lastOpWasVideoDraw = true;
    },
    getImageData(_sx: number, _sy: number, sw: number, sh: number): ImageData {
      handle.getImageDataCalls += 1;
      options.onGetImageData?.(handle.getImageDataCalls, lastOpWasVideoDraw);
      const out = new Uint8ClampedArray(sw * sh * 4);
      out.set(backing.subarray(0, out.length));
      options.farbleOnReadCall?.(handle.getImageDataCalls, out);
      return {
        width: sw,
        height: sh,
        data: out,
        colorSpace: "srgb",
      } as ImageData;
    },
  };

  const canvasObj = {
    get width(): number {
      return width;
    },
    set width(value: number) {
      width = value;
      resetBacking();
    },
    get height(): number {
      return height;
    },
    set height(value: number) {
      height = value;
      resetBacking();
    },
    getContext(kind: string, _opts?: unknown): unknown {
      return kind === "2d" ? ctx : null;
    },
  };

  handle.canvas = canvasObj as unknown as HTMLCanvasElement;
  return handle;
}

function createMockVideo(overrides: Partial<HTMLVideoElement> = {}): HTMLVideoElement {
  return {
    readyState: 4,
    videoWidth: 1280,
    videoHeight: 720,
    paused: false,
    seeking: false,
    currentTime: 12.5,
    ...overrides,
  } as unknown as HTMLVideoElement;
}

function makeSecurityError(message = "The operation is insecure."): Error {
  const err = new Error(message);
  err.name = "SecurityError";
  return err;
}

function makeInvalidStateError(message = "Video frame not decoded yet."): Error {
  const err = new Error(message);
  err.name = "InvalidStateError";
  return err;
}

function makeNsErrorNotAvailable(): Error {
  const err = new Error("Component returned failure code: 0x80040111 (NS_ERROR_NOT_AVAILABLE)");
  err.name = "NS_ERROR_NOT_AVAILABLE";
  (err as unknown as { result: number }).result = 0x80040111;
  return err;
}

describe("canvas-backend helpers", () => {
  it("classifies security, transient video-frame, and backend-incompatible errors accurately", () => {
    expect(classifyCanvasError(makeSecurityError())).toBe("security");
    expect(classifyCanvasError({ code: 18, message: "Tainted canvas" })).toBe("security");

    expect(classifyCanvasError(makeInvalidStateError())).toBe("transient");
    expect(classifyCanvasError(makeNsErrorNotAvailable())).toBe("transient");
    expect(classifyCanvasError({ result: 0x80040111 })).toBe("transient");
    expect(classifyCanvasError({ name: "IndexSizeError", code: 1 })).toBe("transient");

    expect(
      classifyCanvasError(new TypeError("Argument 1 could not be converted to CanvasImageSource")),
    ).toBe("backend-incompatible");
  });

  it("copies pixels safely even when cross-realm ImageData.data.set throws Permission denied", () => {
    const backing = new Uint8ClampedArray(8);
    const xrayLikeTarget = Object.assign(backing, {
      set() {
        throw new Error('Permission denied to access property "length"');
      },
    });
    const source = new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 255]);

    copyPixelsIntoImageData(xrayLikeTarget, source);
    expect(Array.from(backing)).toEqual([10, 20, 30, 255, 40, 50, 60, 255]);
  });

  it("normalizes cross-realm array-like pixel buffers into local Uint8ClampedArray", () => {
    const foreignBuffer = {
      0: 12,
      1: 34,
      2: 56,
      3: 255,
      length: 4,
    } as unknown as Uint8ClampedArray;

    const local = toLocalPixelBuffer(foreignBuffer);
    expect(local).toBeInstanceOf(Uint8ClampedArray);
    expect(Array.from(local)).toEqual([12, 34, 56, 255]);
  });
});

describe("FrameSampler backend fallback and transient recovery", () => {
  it("prefers detached HTMLCanvasElement by default and reuses it across all downstream readers", () => {
    const htmlCreated: MockCanvasHandle[] = [];
    const offscreenCreated: MockCanvasHandle[] = [];
    const onDegraded = vi.fn();

    const sampler = new FrameSampler(onDegraded, {
      factories: {
        createHtmlCanvas: () => {
          const handle = createMockCanvas({ videoPixel: [18, 92, 164, 255] });
          htmlCreated.push(handle);
          return handle.canvas;
        },
        createOffscreenCanvas: () => {
          const handle = createMockCanvas();
          offscreenCreated.push(handle);
          return handle.canvas as unknown as OffscreenCanvas;
        },
      },
    });

    expect(sampler.runStartupProbe()).toBe("ok");
    expect(sampler.getActiveBackend()).toBe("html-canvas");
    expect(offscreenCreated.length).toBe(0);

    const video = createMockVideo();
    const cvOutcome = sampler.captureVideoFrameBoundedWithStatus(video, 480, 270);
    expect(cvOutcome.status).toBe("ok");
    if (cvOutcome.status === "ok") {
      expect(cvOutcome.backend).toBe("html-canvas");
      expect(cvOutcome.buffer.width).toBe(480);
      expect(cvOutcome.buffer.height).toBe(270);
      expect(Array.from(cvOutcome.buffer.data.slice(0, 4))).toEqual([18, 92, 164, 255]);
    }

    // Rim fill / Guess-the-Eval capture reuses the exact same html-canvas surface.
    const rimBuffer = sampler.captureVideoFrame(video, 640, 360);
    expect(rimBuffer).not.toBeNull();
    expect(rimBuffer?.width).toBe(640);
    expect(rimBuffer?.height).toBe(360);
    expect(offscreenCreated.length).toBe(0);
    // 1 probe canvas + 1 reused sampling canvas
    expect(htmlCreated.length).toBe(2);
    expect(onDegraded).not.toHaveBeenCalled();
  });

  it("falls back automatically to detached HTMLCanvasElement when OffscreenCanvas throws SecurityError on drawImage/getImageData", () => {
    const htmlCreated: MockCanvasHandle[] = [];
    const offscreenCreated: MockCanvasHandle[] = [];
    const onDegraded = vi.fn();

    const sampler = new FrameSampler(onDegraded, {
      backendOrder: ["offscreen", "html-canvas"],
      factories: {
        createOffscreenCanvas: (w, h) => {
          const handle = createMockCanvas({
            onGetImageData: (_call, afterVideoDraw) => {
              // Simulates Firefox content-script sandbox: startup 4x4 putImageData/getImageData
              // passes, but drawing a page <video> taints OffscreenCanvas and throws SecurityError.
              if (afterVideoDraw) {
                throw makeSecurityError("The operation is insecure.");
              }
            },
          });
          handle.canvas.width = w;
          handle.canvas.height = h;
          offscreenCreated.push(handle);
          return handle.canvas as unknown as OffscreenCanvas;
        },
        createHtmlCanvas: () => {
          const handle = createMockCanvas({ videoPixel: [200, 150, 75, 255] });
          htmlCreated.push(handle);
          return handle.canvas;
        },
      },
    });

    // Startup probe initially passes on OffscreenCanvas.
    expect(sampler.runStartupProbe()).toBe("ok");
    expect(sampler.getActiveBackend()).toBe("offscreen");

    // First video capture hits SecurityError on OffscreenCanvas -> automatically falls back to html-canvas.
    const video = createMockVideo();
    const first = sampler.captureVideoFrameBoundedWithStatus(video, 480, 270);
    expect(first.status).toBe("ok");
    if (first.status === "ok") {
      expect(first.backend).toBe("html-canvas");
      expect(Array.from(first.buffer.data.slice(0, 4))).toEqual([200, 150, 75, 255]);
    }
    expect(sampler.getStatus()).toBe("ok");
    expect(sampler.isDegraded()).toBe(false);
    expect(sampler.getActiveBackend()).toBe("html-canvas");
    expect(onDegraded).not.toHaveBeenCalled();

    // Subsequent captures go straight to html-canvas and never touch OffscreenCanvas again.
    const offscreenCountBefore = offscreenCreated.length;
    const second = sampler.captureVideoFrameWithStatus(video, 640, 360);
    expect(second.status).toBe("ok");
    if (second.status === "ok") {
      expect(second.backend).toBe("html-canvas");
    }
    expect(offscreenCreated.length).toBe(offscreenCountBefore);
  });

  it("falls back automatically to detached HTMLCanvasElement when OffscreenCanvas throws TypeError on drawImage", () => {
    const onDegraded = vi.fn();

    const sampler = new FrameSampler(onDegraded, {
      backendOrder: ["offscreen", "html-canvas"],
      factories: {
        createOffscreenCanvas: (w, h) => {
          const handle = createMockCanvas({
            onDrawImage: () => {
              throw new TypeError(
                "OffscreenCanvasRenderingContext2D.drawImage: Argument 1 could not be converted to CanvasImageSource.",
              );
            },
          });
          handle.canvas.width = w;
          handle.canvas.height = h;
          return handle.canvas as unknown as OffscreenCanvas;
        },
        createHtmlCanvas: () => createMockCanvas({ videoPixel: [32, 64, 96, 255] }).canvas,
      },
    });

    expect(sampler.runStartupProbe()).toBe("ok");
    const outcome = sampler.captureVideoFrameBoundedWithStatus(createMockVideo(), 480, 270);
    expect(outcome.status).toBe("ok");
    if (outcome.status === "ok") {
      expect(outcome.backend).toBe("html-canvas");
      expect(Array.from(outcome.buffer.data.slice(0, 4))).toEqual([32, 64, 96, 255]);
    }
    expect(sampler.getActiveBackend()).toBe("html-canvas");
    expect(sampler.getStatus()).toBe("ok");
    expect(onDegraded).not.toHaveBeenCalled();
  });

  it("falls back automatically during startup probe when primary backend throws SecurityError", () => {
    const onDegraded = vi.fn();
    const sampler = new FrameSampler(onDegraded, {
      backendOrder: ["offscreen", "html-canvas"],
      factories: {
        createOffscreenCanvas: (w, h) => {
          const handle = createMockCanvas({
            onGetImageData: () => {
              throw makeSecurityError();
            },
          });
          handle.canvas.width = w;
          handle.canvas.height = h;
          return handle.canvas as unknown as OffscreenCanvas;
        },
        createHtmlCanvas: () => createMockCanvas().canvas,
      },
    });

    expect(sampler.runStartupProbe()).toBe("ok");
    expect(sampler.getActiveBackend()).toBe("html-canvas");
    expect(onDegraded).not.toHaveBeenCalled();
  });

  it("guards readyState < 2 and videoWidth === 0 without calling drawImage or marking tainted", () => {
    const htmlCreated: MockCanvasHandle[] = [];
    const onDegraded = vi.fn();

    const sampler = new FrameSampler(onDegraded, {
      factories: {
        createHtmlCanvas: () => {
          const handle = createMockCanvas();
          htmlCreated.push(handle);
          return handle.canvas;
        },
      },
    });

    expect(sampler.runStartupProbe()).toBe("ok");

    const loadingVideo = createMockVideo({ readyState: 1, videoWidth: 1280, videoHeight: 720 });
    expect(sampler.captureVideoFrameBoundedWithStatus(loadingVideo)).toEqual({
      status: "not-ready",
      buffer: null,
      reason: "video-not-ready",
    });

    const zeroDimVideo = createMockVideo({ readyState: 4, videoWidth: 0, videoHeight: 0 });
    expect(sampler.captureVideoFrameWithStatus(zeroDimVideo)).toEqual({
      status: "not-ready",
      buffer: null,
      reason: "video-not-ready",
    });

    expect(sampler.getStatus()).toBe("ok");
    expect(sampler.isDegraded()).toBe(false);
    expect(htmlCreated.every((h) => h.drawCalls === 0)).toBe(true);
    expect(onDegraded).not.toHaveBeenCalled();
  });

  it("returns retryable not-ready status on transient InvalidStateError and Firefox NS_ERROR_NOT_AVAILABLE, then recovers", () => {
    let videoDrawAttempt = 0;
    const onDegraded = vi.fn();

    const sampler = new FrameSampler(onDegraded, {
      factories: {
        createHtmlCanvas: () =>
          createMockCanvas({
            videoPixel: [240, 240, 240, 255],
            onDrawImage: () => {
              videoDrawAttempt += 1;
              if (videoDrawAttempt === 1) {
                throw makeInvalidStateError();
              }
              if (videoDrawAttempt === 2) {
                throw makeNsErrorNotAvailable();
              }
            },
          }).canvas,
        createOffscreenCanvas: (w, h) => {
          const handle = createMockCanvas({
            onDrawImage: () => {
              throw makeSecurityError();
            },
          });
          handle.canvas.width = w;
          handle.canvas.height = h;
          return handle.canvas as unknown as OffscreenCanvas;
        },
      },
    });

    expect(sampler.runStartupProbe()).toBe("ok");
    const video = createMockVideo();

    // Tick 1: InvalidStateError -> retryable not-ready (Auto-Detect stays active).
    expect(sampler.captureVideoFrameBoundedWithStatus(video, 480, 270)).toEqual({
      status: "not-ready",
      buffer: null,
      reason: "transient-error",
    });
    expect(sampler.getStatus()).toBe("ok");
    expect(sampler.isDegraded()).toBe(false);

    // Tick 2: Firefox NS_ERROR_NOT_AVAILABLE -> retryable not-ready (Auto-Detect stays active).
    expect(sampler.captureVideoFrameBoundedWithStatus(video, 480, 270)).toEqual({
      status: "not-ready",
      buffer: null,
      reason: "transient-error",
    });
    expect(sampler.getStatus()).toBe("ok");
    expect(sampler.isDegraded()).toBe(false);

    // Tick 3: Frame decoded -> succeeds cleanly!
    const recovered = sampler.captureVideoFrameBoundedWithStatus(video, 480, 270);
    expect(recovered.status).toBe("ok");
    if (recovered.status === "ok") {
      expect(recovered.backend).toBe("html-canvas");
      expect(Array.from(recovered.buffer.data.slice(0, 4))).toEqual([240, 240, 240, 255]);
    }
    expect(onDegraded).not.toHaveBeenCalled();
  });

  it("marks tainted when a decoded frame throws SecurityError across BOTH canvas backends and supports SPA reset", () => {
    let drmBlocked = true;
    const onDegraded = vi.fn();

    const sampler = new FrameSampler(onDegraded, {
      factories: {
        createHtmlCanvas: () =>
          createMockCanvas({
            videoPixel: [80, 120, 160, 255],
            onGetImageData: (_call, afterVideoDraw) => {
              if (afterVideoDraw && drmBlocked) {
                throw makeSecurityError("Canvas tainted by cross-origin data.");
              }
            },
          }).canvas,
        createOffscreenCanvas: (w, h) => {
          const handle = createMockCanvas({
            onGetImageData: (_call, afterVideoDraw) => {
              if (afterVideoDraw && drmBlocked) {
                throw makeSecurityError("The operation is insecure.");
              }
            },
          });
          handle.canvas.width = w;
          handle.canvas.height = h;
          return handle.canvas as unknown as OffscreenCanvas;
        },
      },
    });

    expect(sampler.runStartupProbe()).toBe("ok");

    const drmVideo = createMockVideo();
    const outcome = sampler.captureVideoFrameBoundedWithStatus(drmVideo, 480, 270);
    expect(outcome).toEqual({ status: "tainted", buffer: null });
    expect(sampler.getStatus()).toBe("tainted");
    expect(sampler.isDegraded()).toBe(true);
    expect(onDegraded).toHaveBeenCalledTimes(1);
    expect(onDegraded).toHaveBeenCalledWith("tainted");

    // Navigating to a normal video in an SPA can reset stream-level taint cleanly.
    drmBlocked = false;
    expect(sampler.resetStreamTaint()).toBe(true);
    expect(sampler.getStatus()).toBe("ok");

    const normalOutcome = sampler.captureVideoFrameBoundedWithStatus(createMockVideo(), 480, 270);
    expect(normalOutcome.status).toBe("ok");
  });

  it("preserves privacy-shield randomized detection on Strict ETP / Brave Shields without bypassing via fallback", () => {
    const offscreenFactory = vi.fn(() => createMockCanvas().canvas as unknown as OffscreenCanvas);
    const onDegraded = vi.fn();

    const sampler = new FrameSampler(onDegraded, {
      factories: {
        createHtmlCanvas: () =>
          createMockCanvas({
            farbleOnReadCall: (readCall, data) => {
              if (readCall === 2) {
                // Perturb 1 LSB on the second deterministic readback.
                data[0] = ((data[0] ?? 0) + 1) & 0xff;
              }
            },
          }).canvas,
        createOffscreenCanvas: offscreenFactory,
      },
    });

    expect(sampler.runStartupProbe()).toBe("randomized");
    expect(sampler.getStatus()).toBe("randomized");
    expect(sampler.isDegraded()).toBe(true);
    expect(onDegraded).toHaveBeenCalledWith("randomized");
    // Must not attempt to bypass privacy shields via the secondary backend.
    expect(offscreenFactory).not.toHaveBeenCalled();
    // Privacy-shield status persists across SPA route changes.
    expect(sampler.resetStreamTaint()).toBe(false);
    expect(sampler.getStatus()).toBe("randomized");
  });

  it("still detects privacy-shield randomization when failing over to a secondary backend on video capture", () => {
    const onDegraded = vi.fn();

    const sampler = new FrameSampler(onDegraded, {
      backendOrder: ["offscreen", "html-canvas"],
      factories: {
        createOffscreenCanvas: (w, h) => {
          const handle = createMockCanvas({
            onGetImageData: (_call, afterVideoDraw) => {
              if (afterVideoDraw) {
                throw makeSecurityError();
              }
            },
          });
          handle.canvas.width = w;
          handle.canvas.height = h;
          return handle.canvas as unknown as OffscreenCanvas;
        },
        createHtmlCanvas: () =>
          createMockCanvas({
            farbleOnReadCall: (_readCall, data) => {
              data[4] = ((data[4] ?? 0) + 2) & 0xff;
            },
          }).canvas,
      },
    });

    expect(sampler.runStartupProbe()).toBe("ok");

    const outcome = sampler.captureVideoFrameBoundedWithStatus(createMockVideo(), 480, 270);
    expect(outcome).toEqual({ status: "randomized", buffer: null });
    expect(sampler.getStatus()).toBe("randomized");
    expect(onDegraded).toHaveBeenCalledWith("randomized");
  });

  it("only marks tainted after consistent playback failures when both backends throw non-SecurityError non-transient errors", () => {
    const onDegraded = vi.fn();

    const sampler = new FrameSampler(onDegraded, {
      factories: {
        createHtmlCanvas: () =>
          createMockCanvas({
            onDrawImage: () => {
              throw new TypeError("Unexpected drawImage failure");
            },
          }).canvas,
        createOffscreenCanvas: (w, h) => {
          const handle = createMockCanvas({
            onDrawImage: () => {
              throw new TypeError("Unexpected drawImage failure");
            },
          });
          handle.canvas.width = w;
          handle.canvas.height = h;
          return handle.canvas as unknown as OffscreenCanvas;
        },
      },
    });

    expect(sampler.runStartupProbe()).toBe("ok");
    const playingVideo = createMockVideo({ paused: false, seeking: false });

    expect(sampler.captureVideoFrameBoundedWithStatus(playingVideo)).toEqual({
      status: "not-ready",
      buffer: null,
      reason: "transient-error",
    });
    expect(sampler.captureVideoFrameBoundedWithStatus(playingVideo)).toEqual({
      status: "not-ready",
      buffer: null,
      reason: "transient-error",
    });
    expect(sampler.getStatus()).toBe("ok");

    // 3rd consecutive failure after playback starts -> degraded cleanly to tainted.
    expect(sampler.captureVideoFrameBoundedWithStatus(playingVideo)).toEqual({
      status: "tainted",
      buffer: null,
    });
    expect(sampler.getStatus()).toBe("tainted");
    expect(onDegraded).toHaveBeenCalledWith("tainted");
  });
});
