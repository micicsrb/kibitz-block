/**
 * Click-to-Snap (10 fps live hover preview + single click) & 5 px drag-fallback Selection Mode
 * with a non-blocking single-row (~34px) auto-dodging pill HUD supporting multi-box roles,
 * per-mask styles (Blur restricted to non-eval), save scope, and in-place Redraw mode.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import {
  clamp,
  projectCssBoxToNormalizedRect,
  projectCssPointToNormalized,
  projectNormalizedRectToCss,
} from "../../core/geometry/content-rect.js";
import { sanitizeMaskStyle } from "../../core/presets/schema.js";
import { snapDragRectToEdges, snapExpandFromPoint } from "../../core/sampling/snap-expand.js";
import type {
  FrameBuffer,
  MaskFillStyle,
  MaskRole,
  NormalizedRect,
  PixelRect,
  SolidColorVariant,
} from "../../core/types.js";

export type SelectionSaveScope = "channel" | "video";

export interface SelectionCommit {
  rect: NormalizedRect;
  scope: SelectionSaveScope;
  role: MaskRole;
  style: MaskFillStyle;
  solidVariant?: SolidColorVariant;
  /** Present when redrawing an existing mask's bounds in-place. */
  replaceMaskId?: string;
  replaceScope?: "channel" | "session";
}

export interface SelectionStartOptions {
  channelId: string | null;
  canvasDegraded: boolean;
  role?: MaskRole;
  style?: MaskFillStyle;
  solidVariant?: SolidColorVariant;
  forceVideoScope?: boolean;
  replaceMaskId?: string;
  replaceScope?: "channel" | "session";
}

export interface SelectionToolCallbacks {
  getContentRect: () => PixelRect | null;
  captureFrame: () => FrameBuffer | null;
  onCommit: (commit: SelectionCommit) => void;
  onCancel: () => void;
}

type HudFillChoice = "auto" | "slate" | "black" | "blur";
type HudDock = "top" | "bottom";

const HOVER_THROTTLE_MS = 100; // ~10 fps hover preview
const DRAG_THRESHOLD_PX = 5;
const MIN_DRAG_NORMALIZED = 0.004;

const HUD_TOP_OFFSET_PX = 10;
const HUD_BOTTOM_CLEARANCE_PX = 64; // Clears YouTube/Twitch bottom player controls
const HUD_DODGE_MARGIN_PX = 90;
const HUD_MIN_CONTAINER_HEIGHT_PX = 220;

function toHudFillChoice(style: MaskFillStyle, solidVariant: SolidColorVariant): HudFillChoice {
  if (style === "blur") return "blur";
  if (style === "solid") return solidVariant === "black" ? "black" : "slate";
  return "auto";
}

function fromHudFillChoice(choice: HudFillChoice): {
  style: MaskFillStyle;
  solidVariant?: SolidColorVariant;
} {
  if (choice === "blur") return { style: "blur" };
  if (choice === "black") return { style: "solid", solidVariant: "black" };
  if (choice === "slate") return { style: "solid", solidVariant: "slate" };
  return { style: "sampled" };
}

function rectsOverlap(a: PixelRect, b: PixelRect): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

export class SelectionTool {
  private container: HTMLDivElement;
  private callbacks: SelectionToolCallbacks;

  private backdrop: HTMLDivElement;
  private previewBox: HTMLDivElement;
  private hud: HTMLDivElement;
  private redrawTag: HTMLSpanElement;
  private roleSelect: HTMLSelectElement;
  private styleSelect: HTMLSelectElement;
  private blurOption: HTMLOptionElement;
  private channelBtn: HTMLButtonElement;
  private videoBtn: HTMLButtonElement;
  private cancelBtn: HTMLButtonElement;
  private hintEl: HTMLDivElement;

  private active = false;
  private canvasDegraded = false;
  private saveScope: SelectionSaveScope = "channel";
  private selectedRole: MaskRole = "eval";
  private selectedFill: HudFillChoice = "auto";
  private replaceMaskId: string | undefined;
  private replaceScope: "channel" | "session" | undefined;
  private hudDock: HudDock = "top";
  private hudInteracting = false;

  private lastHoverTimestamp = 0;
  private lastSnapPreviewRect: NormalizedRect | null = null;
  private lastPreviewCssBox: PixelRect | null = null;

  private pointerDown = false;
  private pointerId: number | null = null;
  private dragStart = { x: 0, y: 0 };
  private isDragging = false;

  constructor(container: HTMLDivElement, callbacks: SelectionToolCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.backdrop = document.createElement("div");
    this.backdrop.className = "kb-selection";
    this.backdrop.hidden = true;

    this.previewBox = document.createElement("div");
    this.previewBox.className = "kb-preview-box";
    this.backdrop.appendChild(this.previewBox);

    this.hud = document.createElement("div");
    this.hud.className = "kb-hud";
    this.hud.setAttribute("role", "dialog");
    this.hud.setAttribute("aria-label", "Mask selection controls");

    this.redrawTag = document.createElement("span");
    this.redrawTag.className = "kb-hud-tag";
    this.redrawTag.textContent = "Redraw";
    this.redrawTag.hidden = true;

    this.roleSelect = document.createElement("select");
    this.roleSelect.className = "kb-hud-select";
    this.roleSelect.setAttribute("aria-label", "Mask role");
    const roleOptions: Array<{ value: MaskRole; label: string }> = [
      { value: "eval", label: "Eval" },
      { value: "lines", label: "Lines" },
      { value: "custom", label: "Custom" },
    ];
    for (const opt of roleOptions) {
      const el = document.createElement("option");
      el.value = opt.value;
      el.textContent = opt.label;
      this.roleSelect.appendChild(el);
    }

    this.styleSelect = document.createElement("select");
    this.styleSelect.className = "kb-hud-select";
    this.styleSelect.setAttribute("aria-label", "Mask style");
    const styleOptions: Array<{ value: HudFillChoice; label: string }> = [
      { value: "auto", label: "Auto" },
      { value: "slate", label: "Slate" },
      { value: "black", label: "Black" },
      { value: "blur", label: "Blur" },
    ];
    let blurOptRef: HTMLOptionElement | null = null;
    for (const opt of styleOptions) {
      const el = document.createElement("option");
      el.value = opt.value;
      el.textContent = opt.label;
      if (opt.value === "blur") {
        blurOptRef = el;
      }
      this.styleSelect.appendChild(el);
    }
    this.blurOption = blurOptRef!;

    const scopeGroup = document.createElement("div");
    scopeGroup.className = "kb-hud-group";
    scopeGroup.setAttribute("role", "group");
    scopeGroup.setAttribute("aria-label", "Save scope");

    this.channelBtn = document.createElement("button");
    this.channelBtn.type = "button";
    this.channelBtn.className = "kb-hud-seg-btn";
    this.channelBtn.textContent = "Channel";
    this.channelBtn.setAttribute("aria-label", "Save mask to channel");

    this.videoBtn = document.createElement("button");
    this.videoBtn.type = "button";
    this.videoBtn.className = "kb-hud-seg-btn";
    this.videoBtn.textContent = "This video";
    this.videoBtn.setAttribute("aria-label", "Save mask for this video only");

    scopeGroup.append(this.channelBtn, this.videoBtn);

    this.cancelBtn = document.createElement("button");
    this.cancelBtn.type = "button";
    this.cancelBtn.className = "kb-hud-cancel";
    this.cancelBtn.textContent = "Esc";
    this.cancelBtn.setAttribute("aria-label", "Cancel selection (Escape)");

    this.hintEl = document.createElement("div");
    this.hintEl.className = "kb-hud-hint";

    this.hud.append(
      this.redrawTag,
      this.roleSelect,
      this.styleSelect,
      scopeGroup,
      this.cancelBtn,
      this.hintEl,
    );
    this.backdrop.appendChild(this.hud);
    this.container.appendChild(this.backdrop);

    // Keep HUD controls usable without triggering backdrop selection or pointer auto-dodge.
    this.hud.addEventListener("pointerenter", () => {
      this.hudInteracting = true;
    });
    this.hud.addEventListener("pointerleave", () => {
      this.hudInteracting = false;
    });
    this.hud.addEventListener("focusin", () => {
      this.hudInteracting = true;
    });
    this.hud.addEventListener("focusout", () => {
      this.hudInteracting = false;
    });
    this.hud.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.hud.addEventListener("pointermove", (e) => e.stopPropagation());
    this.hud.addEventListener("pointerup", (e) => e.stopPropagation());
    this.hud.addEventListener("click", (e) => e.stopPropagation());

    this.roleSelect.addEventListener("change", () => {
      this.setRole(this.roleSelect.value as MaskRole);
    });
    this.styleSelect.addEventListener("change", () => {
      this.setFill(this.styleSelect.value as HudFillChoice);
    });
    this.channelBtn.addEventListener("click", () => {
      if (this.channelBtn.disabled) return;
      this.setSaveScope("channel");
    });
    this.videoBtn.addEventListener("click", () => {
      if (this.videoBtn.disabled) return;
      this.setSaveScope("video");
    });
    this.cancelBtn.addEventListener("click", () => {
      this.cancel();
    });

    this.backdrop.addEventListener("pointermove", this.handlePointerMove);
    this.backdrop.addEventListener("pointerdown", this.handlePointerDown);
    this.backdrop.addEventListener("pointerup", this.handlePointerUp);
    this.backdrop.addEventListener("pointercancel", this.handlePointerCancel);
    this.backdrop.addEventListener("pointerleave", this.handlePointerLeave);

    // Prevent host video player click/mousedown listeners from toggling play/pause during selection.
    this.backdrop.addEventListener("mousedown", (e) => {
      if (this.active) {
        e.preventDefault();
        e.stopPropagation();
      }
    });
    this.backdrop.addEventListener("mouseup", (e) => {
      if (this.active) {
        e.preventDefault();
        e.stopPropagation();
      }
    });
    this.backdrop.addEventListener("click", (e) => {
      if (this.active) {
        e.preventDefault();
        e.stopPropagation();
      }
    });
  }

  isActive(): boolean {
    return this.active;
  }

  start(options: SelectionStartOptions): void {
    this.active = true;
    this.canvasDegraded = options.canvasDegraded;
    this.replaceMaskId = options.replaceMaskId;
    this.replaceScope = options.replaceScope;
    this.pointerDown = false;
    this.pointerId = null;
    this.isDragging = false;
    this.hudInteracting = false;
    this.lastSnapPreviewRect = null;
    this.lastPreviewCssBox = null;
    this.lastHoverTimestamp = 0;

    const isRedraw = Boolean(options.replaceMaskId);
    this.redrawTag.hidden = !isRedraw;

    const initialRole: MaskRole = options.role ?? "eval";
    const safeStyle = sanitizeMaskStyle(initialRole, options.style ?? "sampled");
    this.selectedFill = toHudFillChoice(safeStyle, options.solidVariant ?? "slate");
    this.setRole(initialRole);

    if (isRedraw) {
      const targetScope: SelectionSaveScope =
        options.replaceScope === "session" ? "video" : "channel";
      this.channelBtn.disabled = targetScope !== "channel";
      this.videoBtn.disabled = targetScope !== "video";
      this.setSaveScope(targetScope);
    } else if (options.channelId && !options.forceVideoScope) {
      this.channelBtn.disabled = false;
      this.videoBtn.disabled = false;
      this.channelBtn.setAttribute("aria-label", `Save mask to ${options.channelId}`);
      this.setSaveScope("channel");
    } else {
      this.channelBtn.disabled = true;
      this.videoBtn.disabled = false;
      this.channelBtn.setAttribute("aria-label", "Save mask to channel (unavailable)");
      this.setSaveScope("video");
    }

    if (options.canvasDegraded) {
      this.showHint("Privacy shield active. Drag a box over the region.");
    } else {
      this.clearHint();
    }

    this.hidePreview();
    this.backdrop.hidden = false;
    this.setHudDock("top");
    window.addEventListener("keydown", this.handleKeyDown, { capture: true });
    window.addEventListener("resize", this.handleWindowResize, { passive: true });
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    this.replaceMaskId = undefined;
    this.replaceScope = undefined;
    this.pointerDown = false;
    this.pointerId = null;
    this.isDragging = false;
    this.hudInteracting = false;
    this.lastSnapPreviewRect = null;
    this.lastPreviewCssBox = null;
    this.hidePreview();
    this.clearHint();
    this.backdrop.hidden = true;
    window.removeEventListener("keydown", this.handleKeyDown, { capture: true });
    window.removeEventListener("resize", this.handleWindowResize);
  }

  cancel(): void {
    if (!this.active) return;
    this.stop();
    this.callbacks.onCancel();
  }

  dispose(): void {
    this.stop();
    this.backdrop.remove();
  }

  private setRole(role: MaskRole): void {
    this.selectedRole = role;
    this.roleSelect.value = role;
    this.blurOption.disabled = role === "eval";

    if (role === "eval" && this.selectedFill === "blur") {
      this.setFill("auto");
    } else {
      this.setFill(this.selectedFill);
    }
  }

  private setFill(fill: HudFillChoice): void {
    const safeFill = this.selectedRole === "eval" && fill === "blur" ? "auto" : fill;
    this.selectedFill = safeFill;
    this.styleSelect.value = safeFill;
  }

  private setSaveScope(scope: SelectionSaveScope): void {
    this.saveScope = scope;
    this.channelBtn.setAttribute("aria-pressed", scope === "channel" ? "true" : "false");
    this.videoBtn.setAttribute("aria-pressed", scope === "video" ? "true" : "false");
  }

  private setHudDock(dock: HudDock): void {
    this.hudDock = dock;
    this.hud.classList.toggle("kb-hud--bottom", dock === "bottom");

    if (dock === "top") {
      this.hud.style.setProperty("--kb-hud-y", "0px");
      return;
    }

    const backdropH = this.backdrop.clientHeight;
    const hudH = this.hud.offsetHeight || 34;
    const shiftY = Math.max(0, backdropH - HUD_BOTTOM_CLEARANCE_PX - hudH - HUD_TOP_OFFSET_PX);
    this.hud.style.setProperty("--kb-hud-y", `${Math.round(shiftY)}px`);
  }

  /**
   * Auto-dodge the single-row HUD between top-center and bottom-center whenever the pointer
   * moves within ~90px vertically of the HUD edge (while keeping the HUD clickable when approached
   * directly on-center without dragging or overlapping a snapped target).
   */
  private updateHudDodge(pt: { x: number; y: number }): void {
    if (this.hudInteracting) return;

    const backdropW = this.backdrop.clientWidth;
    const backdropH = this.backdrop.clientHeight;
    if (backdropH < HUD_MIN_CONTAINER_HEIGHT_PX || backdropW <= 0) return;

    const hudW = this.hud.offsetWidth || 300;
    const hudH = this.hud.offsetHeight || 34;
    const hudLeft = (backdropW - hudW) / 2;
    const hudRight = hudLeft + hudW;

    const topHudRect: PixelRect = {
      x: hudLeft,
      y: HUD_TOP_OFFSET_PX,
      width: hudW,
      height: hudH,
    };
    const bottomY = Math.max(HUD_TOP_OFFSET_PX, backdropH - HUD_BOTTOM_CLEARANCE_PX - hudH);
    const bottomHudRect: PixelRect = {
      x: hudLeft,
      y: bottomY,
      width: hudW,
      height: hudH,
    };

    const outsideHorizontalPill = pt.x < hudLeft || pt.x > hudRight;
    const preview = this.lastPreviewCssBox;

    if (this.hudDock === "top") {
      const nearTopEdge = pt.y <= topHudRect.y + topHudRect.height + HUD_DODGE_MARGIN_PX;
      const previewHitsTop = preview !== null && rectsOverlap(preview, topHudRect);
      const closerToTop = pt.y < bottomY - 24;
      if (
        (nearTopEdge && closerToTop && (this.pointerDown || outsideHorizontalPill || previewHitsTop)) ||
        previewHitsTop
      ) {
        this.setHudDock("bottom");
      }
    } else {
      const nearBottomEdge = pt.y >= bottomY - HUD_DODGE_MARGIN_PX;
      const previewHitsBottom = preview !== null && rectsOverlap(preview, bottomHudRect);
      const closerToBottom = pt.y > topHudRect.y + topHudRect.height + 24;
      if (
        (nearBottomEdge &&
          closerToBottom &&
          (this.pointerDown || outsideHorizontalPill || previewHitsBottom)) ||
        previewHitsBottom
      ) {
        this.setHudDock("top");
      }
    }
  }

  private showHint(text: string): void {
    this.hintEl.textContent = text;
    this.hintEl.classList.add("kb-hud-hint--visible");
  }

  private clearHint(): void {
    this.hintEl.textContent = "";
    this.hintEl.classList.remove("kb-hud-hint--visible");
  }

  private hidePreview(): void {
    this.lastPreviewCssBox = null;
    this.previewBox.className = "kb-preview-box";
  }

  private renderPreviewBox(box: PixelRect, mode: "snap" | "drag"): void {
    this.lastPreviewCssBox = box;
    this.previewBox.className =
      mode === "snap" ? "kb-preview-box kb-preview-box--snap" : "kb-preview-box kb-preview-box--drag";
    const s = this.previewBox.style;
    s.left = `${box.x}px`;
    s.top = `${box.y}px`;
    s.width = `${box.width}px`;
    s.height = `${box.height}px`;
  }

  private getRelativePoint(event: PointerEvent): { x: number; y: number } {
    const rect = this.backdrop.getBoundingClientRect();
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  }

  private commitRect(rect: NormalizedRect): void {
    const scope = this.saveScope;
    const role = this.selectedRole;
    const { style: rawStyle, solidVariant } = fromHudFillChoice(this.selectedFill);
    const style = sanitizeMaskStyle(role, rawStyle);
    const replaceMaskId = this.replaceMaskId;
    const replaceScope = this.replaceScope;
    this.stop();
    this.callbacks.onCommit({
      rect,
      scope,
      role,
      style,
      solidVariant,
      replaceMaskId,
      replaceScope,
    });
  }

  private handleWindowResize = (): void => {
    if (!this.active) return;
    if (this.hudDock === "bottom") {
      this.setHudDock("bottom");
    }
  };

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (!this.active) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.cancel();
    }
  };

  private handlePointerMove = (event: PointerEvent): void => {
    if (!this.active) return;
    const contentRect = this.callbacks.getContentRect();
    const pt = this.getRelativePoint(event);

    if (!contentRect) {
      this.hidePreview();
      this.updateHudDodge(pt);
      return;
    }

    if (this.pointerDown) {
      const dist = Math.hypot(pt.x - this.dragStart.x, pt.y - this.dragStart.y);
      if (dist > DRAG_THRESHOLD_PX) {
        this.isDragging = true;
      }

      if (this.isDragging) {
        const xMin = clamp(Math.min(this.dragStart.x, pt.x), contentRect.x, contentRect.x + contentRect.width);
        const xMax = clamp(Math.max(this.dragStart.x, pt.x), contentRect.x, contentRect.x + contentRect.width);
        const yMin = clamp(Math.min(this.dragStart.y, pt.y), contentRect.y, contentRect.y + contentRect.height);
        const yMax = clamp(Math.max(this.dragStart.y, pt.y), contentRect.y, contentRect.y + contentRect.height);
        this.renderPreviewBox(
          { x: xMin, y: yMin, width: Math.max(1, xMax - xMin), height: Math.max(1, yMax - yMin) },
          "drag",
        );
      }
      this.updateHudDodge(pt);
      return;
    }

    // Idle hover: throttled (~10 fps) live Click-to-Snap preview outline.
    if (this.canvasDegraded) {
      this.hidePreview();
      this.updateHudDodge(pt);
      return;
    }

    const now = performance.now();
    if (now - this.lastHoverTimestamp >= HOVER_THROTTLE_MS) {
      this.lastHoverTimestamp = now;

      const norm = projectCssPointToNormalized(pt.x, pt.y, contentRect);
      if (!norm) {
        this.lastSnapPreviewRect = null;
        this.hidePreview();
      } else {
        const frame = this.callbacks.captureFrame();
        if (!frame) {
          this.lastSnapPreviewRect = null;
          this.hidePreview();
        } else {
          const snap = snapExpandFromPoint(frame, norm.x, norm.y);
          if (snap.snapped && snap.rect) {
            this.lastSnapPreviewRect = snap.rect;
            const cssBox = projectNormalizedRectToCss(snap.rect, contentRect);
            this.renderPreviewBox(cssBox, "snap");
          } else {
            this.lastSnapPreviewRect = null;
            this.hidePreview();
          }
        }
      }
    }

    this.updateHudDodge(pt);
  };

  private handlePointerDown = (event: PointerEvent): void => {
    if (!this.active || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    const pt = this.getRelativePoint(event);
    this.pointerDown = true;
    this.pointerId = event.pointerId;
    this.dragStart = pt;
    this.isDragging = false;
    this.updateHudDodge(pt);
    try {
      this.backdrop.setPointerCapture(event.pointerId);
    } catch {
      // Ignore synthetic events without active pointer capture.
    }
  };

  private handlePointerUp = (event: PointerEvent): void => {
    if (!this.active || !this.pointerDown) return;
    event.preventDefault();
    event.stopPropagation();

    if (this.pointerId !== null) {
      try {
        this.backdrop.releasePointerCapture(this.pointerId);
      } catch {
        // Ignore if capture was already released.
      }
    }

    const pt = this.getRelativePoint(event);
    const wasDragging = this.isDragging;
    this.pointerDown = false;
    this.pointerId = null;
    this.isDragging = false;

    const contentRect = this.callbacks.getContentRect();
    if (!contentRect) {
      this.showHint("Video not ready yet. Wait for playback.");
      return;
    }

    if (wasDragging) {
      const rawRect = projectCssBoxToNormalizedRect(
        this.dragStart.x,
        this.dragStart.y,
        pt.x,
        pt.y,
        contentRect,
      );
      if (!rawRect || rawRect.w < MIN_DRAG_NORMALIZED || rawRect.h < MIN_DRAG_NORMALIZED) {
        this.hidePreview();
        this.showHint("Selection too small. Drag a wider box.");
        return;
      }

      let finalRect = rawRect;
      if (!this.canvasDegraded && this.selectedRole === "eval") {
        const frame = this.callbacks.captureFrame();
        if (frame) {
          finalRect = snapDragRectToEdges(frame, rawRect);
        }
      }

      this.commitRect(finalRect);
      return;
    }

    // Single click: commit Click-to-Snap rectangle.
    if (this.canvasDegraded) {
      this.showHint("Privacy shield active. Drag a box over the region.");
      return;
    }

    const norm = projectCssPointToNormalized(pt.x, pt.y, contentRect);
    if (!norm) {
      this.showHint("Click inside the video frame.");
      return;
    }

    const frame = this.callbacks.captureFrame();
    const snap = frame ? snapExpandFromPoint(frame, norm.x, norm.y) : null;
    const chosenRect = (snap?.snapped ? snap.rect : null) ?? this.lastSnapPreviewRect;

    if (!chosenRect) {
      this.showHint("No crisp box found. Click directly on the bar or drag.");
      return;
    }

    this.commitRect(chosenRect);
  };

  private handlePointerCancel = (): void => {
    this.pointerDown = false;
    this.pointerId = null;
    this.isDragging = false;
    this.hidePreview();
  };

  private handlePointerLeave = (): void => {
    if (!this.pointerDown) {
      this.lastSnapPreviewRect = null;
      this.hidePreview();
    }
  };
}
