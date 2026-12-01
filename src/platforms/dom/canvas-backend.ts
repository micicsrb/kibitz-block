/**
 * Unified content-script sampling canvas backend helper (`html-canvas` and `offscreen`),
 * Xray-safe pixel transfer helpers, and canvas readback error classification.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * Lives strictly in src/platforms/dom/ (never src/core/).
 */

export type CanvasBackendKind = "html-canvas" | "offscreen";

/**
 * Detached HTMLCanvasElement (`document.createElement("canvas")`) is tried first because
 * in Firefox content scripts it shares the page document's principal with `<video>`,
 * avoiding sandbox-principal taint/Xray errors on `OffscreenCanvas` while matching
 * main-thread `{ willReadFrequently: true }` readback performance in Chromium.
 */
export const DEFAULT_CANVAS_BACKEND_ORDER: readonly CanvasBackendKind[] = [
  "html-canvas",
  "offscreen",
];

export type SamplingCanvas2DContext =
  | CanvasRenderingContext2D
  | OffscreenCanvasRenderingContext2D;

export interface SamplingCanvasSurface {
  readonly backend: CanvasBackendKind;
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  readonly ctx: SamplingCanvas2DContext;
}

export interface CanvasBackendFactories {
  createHtmlCanvas?: () => HTMLCanvasElement | null;
  createOffscreenCanvas?: (width: number, height: number) => OffscreenCanvas | null;
}

export type CanvasErrorKind = "security" | "transient" | "backend-incompatible";

const NS_ERROR_NOT_AVAILABLE_RESULT = 0x80040111;

function get2DContextWithReadbackHint(
  canvas: HTMLCanvasElement | OffscreenCanvas,
): SamplingCanvas2DContext | null {
  try {
    return canvas.getContext("2d", {
      willReadFrequently: true,
    }) as SamplingCanvas2DContext | null;
  } catch {
    try {
      return canvas.getContext("2d") as SamplingCanvas2DContext | null;
    } catch {
      return null;
    }
  }
}

/**
 * Create a detached in-memory sampling canvas for the requested backend.
 * `html-canvas` creates an unattached `<canvas>` via `document.createElement("canvas")`
 * (never appended to the DOM); `offscreen` constructs `new OffscreenCanvas(width, height)`.
 */
export function createSamplingCanvas(
  backend: CanvasBackendKind,
  width: number,
  height: number,
  factories?: CanvasBackendFactories,
): SamplingCanvasSurface | null {
  const safeW = Math.max(1, Math.floor(width));
  const safeH = Math.max(1, Math.floor(height));

  if (backend === "html-canvas") {
    try {
      const canvas = factories?.createHtmlCanvas
        ? factories.createHtmlCanvas()
        : typeof document !== "undefined"
          ? document.createElement("canvas")
          : null;
      if (!canvas) return null;
      canvas.width = safeW;
      canvas.height = safeH;
      const ctx = get2DContextWithReadbackHint(canvas);
      if (!ctx) return null;
      return { backend, canvas, ctx };
    } catch {
      return null;
    }
  }

  try {
    const canvas = factories?.createOffscreenCanvas
      ? factories.createOffscreenCanvas(safeW, safeH)
      : typeof OffscreenCanvas !== "undefined"
        ? new OffscreenCanvas(safeW, safeH)
        : null;
    if (!canvas) return null;
    if (canvas.width !== safeW) canvas.width = safeW;
    if (canvas.height !== safeH) canvas.height = safeH;
    const ctx = get2DContextWithReadbackHint(canvas);
    if (!ctx) return null;
    return { backend, canvas, ctx };
  } catch {
    return null;
  }
}

/**
 * Resize an existing sampling canvas surface only when dimensions change.
 */
export function resizeSamplingCanvas(
  surface: SamplingCanvasSurface,
  width: number,
  height: number,
): void {
  const safeW = Math.max(1, Math.floor(width));
  const safeH = Math.max(1, Math.floor(height));
  if (surface.canvas.width !== safeW || surface.canvas.height !== safeH) {
    surface.canvas.width = safeW;
    surface.canvas.height = safeH;
  }
}

/**
 * Reuse and resize an existing surface if it matches `backend`, or allocate a fresh one.
 */
export function ensureSamplingCanvas(
  current: SamplingCanvasSurface | null,
  backend: CanvasBackendKind,
  width: number,
  height: number,
  factories?: CanvasBackendFactories,
): SamplingCanvasSurface | null {
  if (current && current.backend === backend) {
    resizeSamplingCanvas(current, width, height);
    return current;
  }
  return createSamplingCanvas(backend, width, height, factories);
}

/**
 * Copy RGBA bytes into a canvas `ImageData.data` buffer safely across realms.
 * In Firefox content scripts, `ImageData.data` from `document.createElement("canvas")`
 * lives in the page compartment, where `target.set(contentScriptArray)` can throw
 * cross-compartment `Permission denied`. Falling back to primitive indexed writes avoids
 * passing content-script objects into page-compartment methods.
 */
export function copyPixelsIntoImageData(
  target: Uint8ClampedArray | { length: number; [index: number]: number },
  source: Uint8ClampedArray,
): void {
  if (target instanceof Uint8ClampedArray && source instanceof Uint8ClampedArray) {
    try {
      target.set(source);
      return;
    } catch {
      // Fall through to primitive element-wise copy for cross-realm wrappers.
    }
  }
  const len = Math.min(target.length, source.length);
  for (let i = 0; i < len; i++) {
    target[i] = source[i] ?? 0;
  }
}

/**
 * Ensure readback RGBA pixels live in a local-realm `Uint8ClampedArray` so pure `src/core/`
 * loops avoid per-pixel cross-compartment wrapper overhead in Firefox content scripts.
 */
export function toLocalPixelBuffer(
  data: Uint8ClampedArray | ArrayLike<number>,
): Uint8ClampedArray {
  if (data instanceof Uint8ClampedArray) {
    return data;
  }
  const len = data.length;
  try {
    const copied = new Uint8ClampedArray(data);
    if (copied.length === len) {
      return copied;
    }
  } catch {
    // Fall back to primitive indexed copy below.
  }
  const out = new Uint8ClampedArray(len);
  for (let i = 0; i < len; i++) {
    out[i] = data[i] ?? 0;
  }
  return out;
}

/**
 * Classify errors thrown by `drawImage(video)` or `getImageData()` into:
 * - `"security"`: genuine `SecurityError` / tainted canvas / cross-origin block
 * - `"transient"`: undecoded frame / seeking / startup error (`InvalidStateError`,
 *   Firefox `NS_ERROR_NOT_AVAILABLE`, `IndexSizeError`, `AbortError`)
 * - `"backend-incompatible"`: backend/wrapper mismatch (`TypeError`, `NotSupportedError`, etc.)
 */
export function classifyCanvasError(error: unknown): CanvasErrorKind {
  let name = "";
  let message = "";
  let code: number | undefined;
  let result: number | undefined;

  if (typeof error === "object" && error !== null) {
    const record = error as {
      name?: unknown;
      message?: unknown;
      code?: unknown;
      result?: unknown;
    };
    if (typeof record.name === "string") name = record.name;
    if (typeof record.message === "string") message = record.message;
    if (typeof record.code === "number") code = record.code;
    if (typeof record.result === "number") result = record.result;
  } else if (typeof error === "string") {
    message = error;
  }

  // 1. Transient video startup / undecoded-frame / seeking errors (never permanent stream taint).
  if (
    name === "InvalidStateError" ||
    name === "NS_ERROR_NOT_AVAILABLE" ||
    name === "IndexSizeError" ||
    name === "AbortError" ||
    code === 11 || // DOMException.INVALID_STATE_ERR
    code === 1 || // DOMException.INDEX_SIZE_ERR
    result === NS_ERROR_NOT_AVAILABLE_RESULT ||
    /NS_ERROR_NOT_AVAILABLE|Component is not available|InvalidStateError/i.test(message)
  ) {
    return "transient";
  }

  // 2. Explicit canvas taint / cross-origin security restrictions.
  if (
    name === "SecurityError" ||
    code === 18 || // DOMException.SECURITY_ERR
    /SecurityError|tainted|operation is insecure|cross[- ]?origin/i.test(message)
  ) {
    return "security";
  }

  // 3. Backend/wrapper incompatibility (e.g. TypeError passing page <video> to sandbox OffscreenCanvas).
  return "backend-incompatible";
}
