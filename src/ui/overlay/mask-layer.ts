/**
 * Shadow DOM mask renderer: aligns masks to Rendered Video Content Rect, computes lazy
 * Auto outer-rim fills (median RGB or axis-aware 1D stretch), Slate/Black fills,
 * pointer-proximity subtle outlines, and click-to-peek interception.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { projectNormalizedRectToCss } from "../../core/geometry/content-rect.js";
import { DEFAULT_SOLID_COLORS, resolveEffectiveFill } from "../../core/presets/schema.js";
import { computeRimFill } from "../../core/sampling/rim-fill.js";
import type {
  FrameBuffer,
  MaskDefinition,
  PixelRect,
  RimFillResult,
  UserSettings,
} from "../../core/types.js";

const PROXIMITY_RADIUS_PX = 28;

interface MaskNodeEntry {
  mask: MaskDefinition;
  el: HTMLDivElement;
  canvas: HTMLCanvasElement | null;
  cssRect: PixelRect | null;
  fillKey: string;
}

export interface MaskLayerCallbacks {
  onMaskClick: (maskId: string) => void;
}

export class MaskLayer {
  private container: HTMLDivElement;
  private callbacks: MaskLayerCallbacks;
  private entries = new Map<string, MaskNodeEntry>();
  private masks: MaskDefinition[] = [];
  private contentRect: PixelRect | null = null;
  private settings: Pick<UserSettings, "defaultSolidVariant"> = { defaultSolidVariant: "slate" };
  private canvasDegraded = false;
  private peeking: ReadonlySet<string> | "all" = new Set();
  private proximityHost: HTMLElement | null = null;
  private proximityRafId: number | null = null;
  private lastPointerClient: { x: number; y: number } | null = null;
  private selectionModeActive = false;
  private fillEpoch = 0;

  constructor(container: HTMLDivElement, callbacks: MaskLayerCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
  }

  attachProximityHost(host: HTMLElement | null): void {
    if (this.proximityHost === host) return;

    if (this.proximityHost) {
      this.proximityHost.removeEventListener("pointermove", this.handlePointerMove);
      this.proximityHost.removeEventListener("pointerleave", this.handlePointerLeave);
    }

    this.proximityHost = host;

    if (this.proximityHost) {
      this.proximityHost.addEventListener("pointermove", this.handlePointerMove, { passive: true });
      this.proximityHost.addEventListener("pointerleave", this.handlePointerLeave, {
        passive: true,
      });
    }
  }

  setSelectionModeActive(active: boolean): void {
    this.selectionModeActive = active;
    if (active) {
      this.clearProximityHighlights();
    }
  }

  setSettings(settings: Pick<UserSettings, "defaultSolidVariant">): void {
    this.settings = settings;
    this.invalidateFillCache();
  }

  setCanvasDegraded(degraded: boolean): void {
    if (this.canvasDegraded === degraded) return;
    this.canvasDegraded = degraded;
    this.invalidateFillCache();
  }

  setMasks(masks: MaskDefinition[]): void {
    this.masks = masks;
    const nextIds = new Set(masks.map((m) => m.id));

    for (const [id, entry] of this.entries) {
      if (!nextIds.has(id)) {
        entry.el.remove();
        this.entries.delete(id);
      }
    }

    for (const mask of masks) {
      let entry = this.entries.get(mask.id);
      if (!entry) {
        const el = document.createElement("div");
        el.className = "kb-mask";
        el.setAttribute("role", "button");
        el.setAttribute("aria-label", "Evaluation hidden — click or hold E to peek");
        el.addEventListener("pointerdown", (event) => {
          if (event.button !== 0 || this.selectionModeActive) return;
          event.stopPropagation();
        });
        el.addEventListener("mousedown", (event) => {
          if (event.button !== 0 || this.selectionModeActive) return;
          event.stopPropagation();
        });
        el.addEventListener("mouseup", (event) => {
          if (event.button !== 0 || this.selectionModeActive) return;
          event.stopPropagation();
        });
        el.addEventListener("click", (event) => {
          if (this.selectionModeActive) return;
          event.preventDefault();
          event.stopPropagation();
          this.callbacks.onMaskClick(mask.id);
        });
        this.container.appendChild(el);
        entry = {
          mask,
          el,
          canvas: null,
          cssRect: null,
          fillKey: "",
        };
        this.entries.set(mask.id, entry);
      } else {
        entry.mask = mask;
      }
    }

    this.applyLayout();
    this.applyPeekClasses();
  }

  updateContentRect(contentRect: PixelRect | null): void {
    this.contentRect = contentRect;
    this.applyLayout();
  }

  setPeekingState(peeking: ReadonlySet<string> | "all"): void {
    this.peeking = peeking;
    this.applyPeekClasses();
  }

  invalidateFillCache(): void {
    this.fillEpoch += 1;
    for (const entry of this.entries.values()) {
      entry.fillKey = "";
    }
  }

  /**
   * Lazily compute/apply fills for all current masks.
   * Captures at most ONE shared FrameBuffer per call if any mask requires "sampled" fill.
   */
  refreshFills(captureFrame: () => FrameBuffer | null, forceResample = false): void {
    if (forceResample) {
      this.fillEpoch += 1;
    }

    let sharedFrame: FrameBuffer | null | undefined;

    for (const entry of this.entries.values()) {
      const effective = resolveEffectiveFill(entry.mask, this.settings, this.canvasDegraded);
      const desiredKey = `${this.fillEpoch}:${effective.style}:${effective.solidVariant}:${entry.mask.rect.x},${entry.mask.rect.y},${entry.mask.rect.w},${entry.mask.rect.h}`;

      if (!forceResample && entry.fillKey === desiredKey) {
        continue;
      }

      if (effective.style === "solid") {
        this.applySolidFill(entry, DEFAULT_SOLID_COLORS[effective.solidVariant]);
        entry.fillKey = desiredKey;
        continue;
      }

      if (effective.style === "sampled") {
        if (sharedFrame === undefined) {
          sharedFrame = captureFrame();
        }
        if (!sharedFrame) {
          // Video frame not decodable yet or readback unavailable: render clean Slate until ready.
          this.applySolidFill(entry, DEFAULT_SOLID_COLORS.slate);
          // Leave fillKey empty when video simply isn't decoded yet so next ready event resamples.
          if (this.canvasDegraded) {
            entry.fillKey = desiredKey;
          }
          continue;
        }

        const rimResult = computeRimFill(sharedFrame, entry.mask.rect);
        this.applyRimFillResult(entry, rimResult);
        entry.fillKey = desiredKey;
      }
    }
  }

  dispose(): void {
    this.attachProximityHost(null);
    if (this.proximityRafId !== null) {
      window.cancelAnimationFrame(this.proximityRafId);
      this.proximityRafId = null;
    }
    for (const entry of this.entries.values()) {
      entry.el.remove();
    }
    this.entries.clear();
  }

  private applyLayout(): void {
    if (!this.contentRect) {
      for (const entry of this.entries.values()) {
        entry.el.style.display = "none";
        entry.cssRect = null;
      }
      return;
    }

    for (const entry of this.entries.values()) {
      const css = projectNormalizedRectToCss(entry.mask.rect, this.contentRect);
      entry.cssRect = css;
      const s = entry.el.style;
      s.display = "block";
      s.left = `${css.x}px`;
      s.top = `${css.y}px`;
      s.width = `${css.width}px`;
      s.height = `${css.height}px`;
    }
  }

  private applyPeekClasses(): void {
    for (const [id, entry] of this.entries) {
      const isPeeking = this.peeking === "all" || this.peeking.has(id);
      entry.el.classList.toggle("kb-mask--peeking", isPeeking);
    }
  }

  private applySolidFill(entry: MaskNodeEntry, cssColor: string): void {
    if (entry.canvas) {
      entry.canvas.remove();
      entry.canvas = null;
    }
    entry.el.style.backgroundColor = cssColor;
  }

  private applyRimFillResult(entry: MaskNodeEntry, result: RimFillResult): void {
    if (result.mode === "solid") {
      this.applySolidFill(
        entry,
        `rgb(${result.color.r}, ${result.color.g}, ${result.color.b})`,
      );
      return;
    }

    if (result.mode === "stretch-horizontal" || result.mode === "stretch-vertical") {
      let canvas = entry.canvas;
      if (!canvas) {
        canvas = document.createElement("canvas");
        canvas.className = "kb-mask-canvas";
        entry.el.appendChild(canvas);
        entry.canvas = canvas;
      }
      canvas.width = result.stripWidth;
      canvas.height = result.stripHeight;

      const ctx = canvas.getContext("2d");
      if (ctx) {
        const imgData = ctx.createImageData(result.stripWidth, result.stripHeight);
        imgData.data.set(result.strip);
        ctx.putImageData(imgData, 0, 0);
        entry.el.style.backgroundColor = `rgb(${result.color.r}, ${result.color.g}, ${result.color.b})`;
        return;
      }
    }

    this.applySolidFill(entry, DEFAULT_SOLID_COLORS.slate);
  }

  private handlePointerMove = (event: PointerEvent): void => {
    if (this.selectionModeActive || this.entries.size === 0) return;
    this.lastPointerClient = { x: event.clientX, y: event.clientY };
    if (this.proximityRafId !== null) return;
    this.proximityRafId = window.requestAnimationFrame(() => {
      this.proximityRafId = null;
      this.updateProximityHighlights();
    });
  };

  private handlePointerLeave = (): void => {
    this.lastPointerClient = null;
    this.clearProximityHighlights();
  };

  private updateProximityHighlights(): void {
    if (!this.lastPointerClient || !this.proximityHost || this.selectionModeActive) {
      this.clearProximityHighlights();
      return;
    }

    const hostRect = this.proximityHost.getBoundingClientRect();
    const px = this.lastPointerClient.x - hostRect.left;
    const py = this.lastPointerClient.y - hostRect.top;

    for (const entry of this.entries.values()) {
      const box = entry.cssRect;
      if (!box) {
        entry.el.classList.remove("kb-mask--near");
        continue;
      }
      const dx = Math.max(box.x - px, 0, px - (box.x + box.width));
      const dy = Math.max(box.y - py, 0, py - (box.y + box.height));
      const dist = Math.hypot(dx, dy);
      entry.el.classList.toggle("kb-mask--near", dist <= PROXIMITY_RADIUS_PX);
    }
  }

  private clearProximityHighlights(): void {
    for (const entry of this.entries.values()) {
      entry.el.classList.remove("kb-mask--near");
    }
  }
}
