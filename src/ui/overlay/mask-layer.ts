/**
 * Shadow DOM mask renderer: aligns multi-box masks to Rendered Video Content Rect,
 * computes lazy Auto outer-rim fills, Slate/Black solid fills, and Frosted Blur (non-eval only),
 * pointer-proximity outlines, opt-in hover-to-peek, click-to-peek, and Streamer Mode suppression.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { projectNormalizedRectToCss } from "../../core/geometry/content-rect.js";
import { DEFAULT_SOLID_COLORS, resolveEffectiveFill } from "../../core/presets/schema.js";
import { colorLuminanceDelta, computeRimFill } from "../../core/sampling/rim-fill.js";
import type {
  FrameBuffer,
  MaskDefinition,
  NormalizedRect,
  PixelRect,
  RgbColor,
  RimFillResult,
  UserSettings,
} from "../../core/types.js";
import { copyPixelsIntoImageData } from "../../platforms/dom/canvas-backend.js";

const PROXIMITY_RADIUS_PX = 28;
const HOVER_EXIT_GRACE_PX = 4;
const FLUSH_SEAM_TOLERANCE_NORM = 0.0035;
const FLUSH_SEAM_MAX_OVERLAP_RATIO = 0.18;

function isValidNormalizedRect(rect: NormalizedRect | null | undefined): rect is NormalizedRect {
  return (
    rect !== null &&
    rect !== undefined &&
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.w) &&
    Number.isFinite(rect.h) &&
    rect.w > 0 &&
    rect.h > 0
  );
}

/**
 * Determine whether a mask lies outside the Board Focus cutout (allowing flush CV eval bars
 * with a tiny anti-chroma-bleed seam sliver into the board edge to remain seamlessly subsumed).
 */
export function isMaskSubsumedByBoardFocus(
  maskRect: NormalizedRect,
  boardRect: NormalizedRect,
): boolean {
  const x0 = Math.max(maskRect.x, boardRect.x);
  const y0 = Math.max(maskRect.y, boardRect.y);
  const x1 = Math.min(maskRect.x + maskRect.w, boardRect.x + boardRect.w);
  const y1 = Math.min(maskRect.y + maskRect.h, boardRect.y + boardRect.h);
  const ix = x1 - x0;
  const iy = y1 - y0;
  if (ix <= 0 || iy <= 0) {
    return true;
  }
  const maskArea = Math.max(1e-9, maskRect.w * maskRect.h);
  const overlapRatio = (ix * iy) / maskArea;
  return (
    (ix <= FLUSH_SEAM_TOLERANCE_NORM || iy <= FLUSH_SEAM_TOLERANCE_NORM) &&
    overlapRatio <= FLUSH_SEAM_MAX_OVERLAP_RATIO
  );
}

interface MaskNodeEntry {
  mask: MaskDefinition;
  el: HTMLDivElement;
  canvas: HTMLCanvasElement | null;
  cssRect: PixelRect | null;
  fillKey: string;
  lastRimColor: RgbColor | null;
}

export interface MaskLayerCallbacks {
  onMaskClick: (mask: MaskDefinition, cssRect: PixelRect | null) => void;
  onMaskHoverChange?: (mask: MaskDefinition, hovering: boolean) => void;
}

type MaskLayerSettings = Pick<
  UserSettings,
  "defaultSolidVariant" | "streamerMode" | "peekKey" | "hoverPeekEnabled" | "guessEvalEnabled"
>;

export class MaskLayer {
  private container: HTMLDivElement;
  private callbacks: MaskLayerCallbacks;
  private entries = new Map<string, MaskNodeEntry>();
  private closingEntries = new Map<string, MaskNodeEntry>();
  private closingTimers = new Map<string, number>();
  private masks: MaskDefinition[] = [];
  private contentRect: PixelRect | null = null;
  private settings: MaskLayerSettings = {
    defaultSolidVariant: "slate",
    streamerMode: false,
    peekKey: "e",
    hoverPeekEnabled: false,
    guessEvalEnabled: false,
  };
  private canvasDegraded = false;
  private peeking: ReadonlySet<string> | "all" = new Set();
  private guessHighlightId: string | null = null;
  private popupHoverHighlightId: string | null = null;
  private popupHoverGhostRect: NormalizedRect | null = null;
  private ghostEl: HTMLDivElement | null = null;
  private boardFocusActive = false;
  private boardFocusRect: NormalizedRect | null = null;
  private hiddenFocusEvalIds: ReadonlySet<string> = new Set();
  private hoveredIds = new Set<string>();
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
      this.clearAllHoverStates();
    }
  }

  setSettings(settings: MaskLayerSettings): void {
    const prevSolid = this.settings.defaultSolidVariant;
    const prevStreamer = this.settings.streamerMode;
    this.settings = settings;

    if (prevSolid !== settings.defaultSolidVariant) {
      this.invalidateFillCache();
    }

    if (settings.streamerMode) {
      this.clearProximityHighlights();
      this.clearAllHoverStates();
    }

    if (prevStreamer !== settings.streamerMode || true) {
      this.applyInteractivityAttributes();
    }
  }

  setCanvasDegraded(degraded: boolean): void {
    if (this.canvasDegraded === degraded) return;
    this.canvasDegraded = degraded;
    this.invalidateFillCache();
  }

  getMaskCssRect(maskId: string): PixelRect | null {
    return this.entries.get(maskId)?.cssRect ?? null;
  }

  getMaskCandidates(): Array<{
    mask: MaskDefinition;
    cssRect: PixelRect | null;
    hovered: boolean;
  }> {
    const out: Array<{ mask: MaskDefinition; cssRect: PixelRect | null; hovered: boolean }> = [];
    for (const [id, entry] of this.entries) {
      out.push({
        mask: entry.mask,
        cssRect: entry.cssRect,
        hovered: this.hoveredIds.has(id),
      });
    }
    return out;
  }

  getLastPointerInHost(): { x: number; y: number } | null {
    if (!this.lastPointerClient || !this.proximityHost) return null;
    const hostRect = this.proximityHost.getBoundingClientRect();
    return {
      x: this.lastPointerClient.x - hostRect.left,
      y: this.lastPointerClient.y - hostRect.top,
    };
  }

  setMasks(masks: MaskDefinition[], options?: { animateExit?: boolean }): void {
    this.masks = masks;
    const animateExit = Boolean(options?.animateExit);
    const nextIds = new Set(masks.map((m) => m.id));

    if (!animateExit && this.closingEntries.size > 0) {
      for (const timerId of this.closingTimers.values()) {
        window.clearTimeout(timerId);
      }
      this.closingTimers.clear();
      for (const closing of this.closingEntries.values()) {
        closing.el.remove();
      }
      this.closingEntries.clear();
    }

    for (const [id, entry] of this.entries) {
      if (!nextIds.has(id)) {
        if (this.hoveredIds.has(id)) {
          this.hoveredIds.delete(id);
          this.callbacks.onMaskHoverChange?.(entry.mask, false);
        }
        entry.el.classList.remove("kb-mask--near");
        this.entries.delete(id);

        if (animateExit) {
          this.beginMaskFadeOut(id, entry);
        } else {
          entry.el.remove();
        }
      }
    }

    for (const mask of masks) {
      let entry = this.entries.get(mask.id);
      if (!entry) {
        const reviving = this.closingEntries.get(mask.id);
        if (reviving) {
          const timerId = this.closingTimers.get(mask.id);
          if (timerId !== undefined) {
            window.clearTimeout(timerId);
            this.closingTimers.delete(mask.id);
          }
          this.closingEntries.delete(mask.id);
          reviving.el.removeAttribute("data-closing");
          reviving.mask = mask;
          reviving.el.dataset.maskRole = mask.role;
          this.entries.set(mask.id, reviving);
          entry = reviving;
        }
      }

      if (!entry) {
        const el = document.createElement("div");
        el.className = "kb-mask";
        el.dataset.maskId = mask.id;
        el.dataset.maskRole = mask.role;
        el.addEventListener("pointerdown", (event) => {
          if (
            event.button !== 0 ||
            this.selectionModeActive ||
            this.settings.streamerMode ||
            this.isHiddenFocusEvalMask(mask.id)
          ) {
            return;
          }
          event.stopPropagation();
        });
        el.addEventListener("mousedown", (event) => {
          if (
            event.button !== 0 ||
            this.selectionModeActive ||
            this.settings.streamerMode ||
            this.isHiddenFocusEvalMask(mask.id)
          ) {
            return;
          }
          event.stopPropagation();
        });
        el.addEventListener("mouseup", (event) => {
          if (
            event.button !== 0 ||
            this.selectionModeActive ||
            this.settings.streamerMode ||
            this.isHiddenFocusEvalMask(mask.id)
          ) {
            return;
          }
          event.stopPropagation();
        });
        el.addEventListener("click", (event) => {
          if (
            this.selectionModeActive ||
            this.settings.streamerMode ||
            this.isHiddenFocusEvalMask(mask.id)
          ) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          const current = this.entries.get(mask.id);
          if (current) {
            this.callbacks.onMaskClick(current.mask, current.cssRect);
          }
        });
        this.container.appendChild(el);
        entry = {
          mask,
          el,
          canvas: null,
          cssRect: null,
          fillKey: "",
          lastRimColor: null,
        };
        this.entries.set(mask.id, entry);
      } else {
        entry.mask = mask;
        entry.el.dataset.maskRole = mask.role;
      }
    }

    this.applyInteractivityAttributes();
    this.applyLayout();
    this.applyBoardFocusSubsumedClasses();
    this.applyPeekClasses();
    this.applyGuessHighlightClass();
  }

  private beginMaskFadeOut(id: string, entry: MaskNodeEntry): void {
    const prevTimer = this.closingTimers.get(id);
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer);
      this.closingTimers.delete(id);
    }
    const existingClosing = this.closingEntries.get(id);
    if (existingClosing && existingClosing !== entry) {
      existingClosing.el.remove();
    }

    this.closingEntries.set(id, entry);
    entry.el.setAttribute("data-closing", "");

    const finishRemoval = (): void => {
      const timerId = this.closingTimers.get(id);
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
        this.closingTimers.delete(id);
      }
      if (this.closingEntries.get(id) === entry) {
        this.closingEntries.delete(id);
        entry.el.remove();
      }
    };

    const animations =
      typeof entry.el.getAnimations === "function" ? entry.el.getAnimations() : [];
    if (animations.length === 0) {
      this.closingTimers.set(id, window.setTimeout(finishRemoval, 180));
      return;
    }

    void Promise.race([
      Promise.allSettled(animations.map((a) => a.finished)),
      new Promise<void>((resolve) => {
        this.closingTimers.set(id, window.setTimeout(resolve, 240));
      }),
    ]).then(finishRemoval);
  }

  updateContentRect(contentRect: PixelRect | null): void {
    this.contentRect = contentRect;
    this.applyLayout();
  }

  setPeekingState(peeking: ReadonlySet<string> | "all"): void {
    this.peeking = peeking;
    this.applyPeekClasses();
  }

  setBoardFocusContext(
    active: boolean,
    boardRect: NormalizedRect | null,
    hiddenEvalMaskIds?: ReadonlySet<string>,
  ): void {
    const nextActive = Boolean(active) && isValidNormalizedRect(boardRect);
    this.boardFocusActive = nextActive;
    this.boardFocusRect = nextActive
      ? { x: boardRect.x, y: boardRect.y, w: boardRect.w, h: boardRect.h }
      : null;
    this.hiddenFocusEvalIds =
      nextActive && hiddenEvalMaskIds && hiddenEvalMaskIds.size > 0
        ? new Set(hiddenEvalMaskIds)
        : new Set();

    for (const id of this.hiddenFocusEvalIds) {
      const entry = this.entries.get(id);
      if (!entry) continue;
      entry.el.classList.remove("kb-mask--near");
      if (this.hoveredIds.delete(id)) {
        this.callbacks.onMaskHoverChange?.(entry.mask, false);
      }
    }

    this.applyBoardFocusSubsumedClasses();
  }

  setGuessHighlight(maskId: string | null): void {
    if (this.guessHighlightId === maskId) return;
    this.guessHighlightId = maskId;
    this.applyGuessHighlightClass();
  }

  setPopupHoverHighlight(maskId: string | null, ghostRect?: NormalizedRect | null): void {
    const nextGhostRect =
      maskId !== null && isValidNormalizedRect(ghostRect)
        ? { x: ghostRect.x, y: ghostRect.y, w: ghostRect.w, h: ghostRect.h }
        : null;
    this.popupHoverHighlightId = maskId;
    this.popupHoverGhostRect = nextGhostRect;
    this.applyGuessHighlightClass();
    this.applyGhostPreview();
  }

  clearGhost(): void {
    this.popupHoverGhostRect = null;
    if (this.ghostEl) {
      this.ghostEl.style.display = "none";
    }
  }

  invalidateFillCache(): void {
    this.fillEpoch += 1;
    for (const entry of this.entries.values()) {
      entry.fillKey = "";
      entry.lastRimColor = null;
    }
  }

  /**
   * Check whether any `"sampled"` (Match) mask's outer-rim color has shifted noticeably
   * (e.g. after a dark video fade-in or large scene change) and refresh those masks cleanly.
   */
  refreshStaleRimFills(
    probeFrame: FrameBuffer,
    captureCrispFrame: () => FrameBuffer | null,
    options?: { force?: boolean; minLuminanceDelta?: number },
  ): boolean {
    if (this.canvasDegraded || this.entries.size === 0) return false;
    const force = Boolean(options?.force);
    const minLuminanceDelta = options?.minLuminanceDelta ?? 14;

    const staleEntries: Array<{ entry: MaskNodeEntry; boardSide: "left" | "right" | "auto" }> = [];
    for (const entry of this.entries.values()) {
      const effective = resolveEffectiveFill(entry.mask, this.settings, this.canvasDegraded);
      if (effective.style !== "sampled") continue;
      const boardSide = entry.mask.boardSide ?? "auto";
      if (force || !entry.lastRimColor) {
        staleEntries.push({ entry, boardSide });
        continue;
      }
      const probeRim = computeRimFill(probeFrame, entry.mask.rect, { boardSide });
      if (
        probeRim.mode !== "fallback" &&
        colorLuminanceDelta(entry.lastRimColor, probeRim.color) >= minLuminanceDelta
      ) {
        staleEntries.push({ entry, boardSide });
      }
    }

    if (staleEntries.length === 0) return false;

    const crispFrame = captureCrispFrame() ?? probeFrame;
    for (const { entry, boardSide } of staleEntries) {
      const rimResult = computeRimFill(crispFrame, entry.mask.rect, { boardSide });
      this.applyRimFillResult(entry, rimResult);
    }
    return true;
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
      const customColor =
        effective.style === "solid" &&
        typeof entry.mask.customColor === "string" &&
        /^#[0-9a-f]{6}$/i.test(entry.mask.customColor.trim())
          ? entry.mask.customColor.trim().toLowerCase()
          : "";
      const boardSide = entry.mask.boardSide ?? "auto";
      const desiredKey = `${this.fillEpoch}:${effective.style}:${effective.solidVariant}:${customColor}:${boardSide}:${entry.mask.rect.x},${entry.mask.rect.y},${entry.mask.rect.w},${entry.mask.rect.h}`;

      if (!forceResample && entry.fillKey === desiredKey) {
        continue;
      }

      if (effective.style === "blur") {
        this.applyBlurFill(entry);
        entry.fillKey = desiredKey;
        continue;
      }

      if (effective.style === "solid") {
        this.applySolidFill(entry, customColor || DEFAULT_SOLID_COLORS[effective.solidVariant]);
        entry.fillKey = desiredKey;
        continue;
      }

      if (effective.style === "sampled") {
        if (sharedFrame === undefined) {
          sharedFrame = captureFrame();
        }
        if (!sharedFrame) {
          this.applySolidFill(entry, DEFAULT_SOLID_COLORS.slate);
          if (this.canvasDegraded) {
            entry.fillKey = desiredKey;
          }
          continue;
        }

        const rimResult = computeRimFill(sharedFrame, entry.mask.rect, { boardSide });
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
    for (const timerId of this.closingTimers.values()) {
      window.clearTimeout(timerId);
    }
    this.closingTimers.clear();
    this.hoveredIds.clear();
    for (const entry of this.entries.values()) {
      entry.el.remove();
    }
    this.entries.clear();
    for (const entry of this.closingEntries.values()) {
      entry.el.remove();
    }
    this.closingEntries.clear();
    if (this.ghostEl) {
      this.ghostEl.remove();
      this.ghostEl = null;
    }
    this.popupHoverHighlightId = null;
    this.popupHoverGhostRect = null;
    this.boardFocusActive = false;
    this.boardFocusRect = null;
    this.hiddenFocusEvalIds = new Set();
  }

  private isHiddenFocusEvalMask(maskId: string): boolean {
    return this.boardFocusActive && this.hiddenFocusEvalIds.has(maskId);
  }

  private applyInteractivityAttributes(): void {
    for (const entry of this.entries.values()) {
      entry.el.classList.toggle("kb-mask--streamer", this.settings.streamerMode);
      // Plain non-focusable overlay divs must not carry role="button" or orphaned aria-labels.
      entry.el.removeAttribute("role");
      entry.el.removeAttribute("aria-label");
    }
  }

  private applyLayout(): void {
    if (!this.contentRect) {
      for (const entry of this.entries.values()) {
        entry.el.style.display = "none";
        entry.cssRect = null;
      }
      this.applyBoardFocusSubsumedClasses();
      this.applyGhostPreview();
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

    this.applyBoardFocusSubsumedClasses();
    this.applyGhostPreview();
  }

  private applyBoardFocusSubsumedClasses(): void {
    const active = this.boardFocusActive && this.boardFocusRect !== null;
    for (const entry of this.entries.values()) {
      const subsumed =
        active &&
        this.boardFocusRect !== null &&
        isMaskSubsumedByBoardFocus(entry.mask.rect, this.boardFocusRect);
      const hiddenFocusEval = subsumed && this.hiddenFocusEvalIds.has(entry.mask.id);
      entry.el.classList.toggle("kb-mask--focus-subsumed", subsumed);
      entry.el.classList.toggle("kb-mask--focus-hidden-eval", hiddenFocusEval);
      if (hiddenFocusEval) {
        entry.el.classList.remove("kb-mask--near");
      }
    }
  }

  private applyGhostPreview(): void {
    const shouldShow =
      this.popupHoverHighlightId !== null &&
      !this.entries.has(this.popupHoverHighlightId) &&
      this.popupHoverGhostRect !== null &&
      this.contentRect !== null;

    if (!shouldShow || !this.popupHoverGhostRect || !this.contentRect) {
      if (this.ghostEl) {
        this.ghostEl.style.display = "none";
      }
      return;
    }

    if (!this.ghostEl) {
      const el = document.createElement("div");
      el.className = "kb-mask-ghost";
      el.setAttribute("aria-hidden", "true");
      el.style.pointerEvents = "none";
      el.style.display = "none";
      this.container.appendChild(el);
      this.ghostEl = el;
    }

    const css = projectNormalizedRectToCss(this.popupHoverGhostRect, this.contentRect);
    const s = this.ghostEl.style;
    s.display = "block";
    s.left = `${css.x}px`;
    s.top = `${css.y}px`;
    s.width = `${css.width}px`;
    s.height = `${css.height}px`;
  }

  private applyPeekClasses(): void {
    for (const [id, entry] of this.entries) {
      const isPeeking = this.peeking === "all" || this.peeking.has(id);
      entry.el.classList.toggle("kb-mask--peeking", isPeeking);
    }
  }

  private applyGuessHighlightClass(): void {
    for (const [id, entry] of this.entries) {
      entry.el.classList.toggle("kb-mask--guess-target", this.guessHighlightId === id);
      entry.el.classList.toggle(
        "kb-mask--popup-hover",
        this.popupHoverHighlightId === id && this.guessHighlightId !== id,
      );
    }
  }

  private applyBlurFill(entry: MaskNodeEntry): void {
    entry.lastRimColor = null;
    if (entry.canvas) {
      entry.canvas.remove();
      entry.canvas = null;
    }
    entry.el.style.backgroundColor = "";
    entry.el.classList.add("kb-mask--blur");
  }

  private applySolidFill(entry: MaskNodeEntry, cssColor: string): void {
    entry.lastRimColor = null;
    entry.el.classList.remove("kb-mask--blur");
    if (entry.canvas) {
      entry.canvas.remove();
      entry.canvas = null;
    }
    entry.el.style.backgroundColor = cssColor;
  }

  private applyRimFillResult(entry: MaskNodeEntry, result: RimFillResult): void {
    entry.el.classList.remove("kb-mask--blur");

    if (result.mode === "solid") {
      this.applySolidFill(
        entry,
        `rgb(${result.color.r}, ${result.color.g}, ${result.color.b})`,
      );
      entry.lastRimColor = result.color;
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
        copyPixelsIntoImageData(imgData.data, result.strip);
        ctx.putImageData(imgData, 0, 0);
        entry.el.style.backgroundColor = `rgb(${result.color.r}, ${result.color.g}, ${result.color.b})`;
        entry.lastRimColor = result.color;
        return;
      }
    }

    this.applySolidFill(entry, DEFAULT_SOLID_COLORS.slate);
  }

  private handlePointerMove = (event: PointerEvent): void => {
    this.lastPointerClient = { x: event.clientX, y: event.clientY };
    if (this.selectionModeActive || this.settings.streamerMode || this.entries.size === 0) return;
    if (this.proximityRafId !== null) return;
    this.proximityRafId = window.requestAnimationFrame(() => {
      this.proximityRafId = null;
      this.updatePointerStates();
    });
  };

  private handlePointerLeave = (): void => {
    this.lastPointerClient = null;
    this.clearProximityHighlights();
    this.clearAllHoverStates();
  };

  private updatePointerStates(): void {
    if (
      !this.lastPointerClient ||
      !this.proximityHost ||
      this.selectionModeActive ||
      this.settings.streamerMode
    ) {
      this.clearProximityHighlights();
      this.clearAllHoverStates();
      return;
    }

    const hostRect = this.proximityHost.getBoundingClientRect();
    const px = this.lastPointerClient.x - hostRect.left;
    const py = this.lastPointerClient.y - hostRect.top;

    for (const [id, entry] of this.entries) {
      if (this.isHiddenFocusEvalMask(id)) {
        entry.el.classList.remove("kb-mask--near");
        if (this.hoveredIds.delete(id)) {
          this.callbacks.onMaskHoverChange?.(entry.mask, false);
        }
        continue;
      }

      const box = entry.cssRect;
      if (!box) {
        entry.el.classList.remove("kb-mask--near");
        if (this.hoveredIds.delete(id)) {
          this.callbacks.onMaskHoverChange?.(entry.mask, false);
        }
        continue;
      }

      const dx = Math.max(box.x - px, 0, px - (box.x + box.width));
      const dy = Math.max(box.y - py, 0, py - (box.y + box.height));
      const dist = Math.hypot(dx, dy);
      entry.el.classList.toggle("kb-mask--near", dist <= PROXIMITY_RADIUS_PX);

      // Flicker-free hover tracking using pointer coordinates (even while peeking sets pointer-events: none).
      const wasHovered = this.hoveredIds.has(id);
      const margin = wasHovered ? HOVER_EXIT_GRACE_PX : 0;
      const isInside =
        px >= box.x - margin &&
        px <= box.x + box.width + margin &&
        py >= box.y - margin &&
        py <= box.y + box.height + margin;

      if (isInside && !wasHovered) {
        this.hoveredIds.add(id);
        this.callbacks.onMaskHoverChange?.(entry.mask, true);
      } else if (!isInside && wasHovered) {
        this.hoveredIds.delete(id);
        this.callbacks.onMaskHoverChange?.(entry.mask, false);
      }
    }
  }

  private clearProximityHighlights(): void {
    for (const entry of this.entries.values()) {
      entry.el.classList.remove("kb-mask--near");
    }
  }

  private clearAllHoverStates(): void {
    if (this.hoveredIds.size === 0) return;
    for (const id of Array.from(this.hoveredIds)) {
      this.hoveredIds.delete(id);
      const entry = this.entries.get(id);
      if (entry) {
        this.callbacks.onMaskHoverChange?.(entry.mask, false);
      }
    }
  }
}
