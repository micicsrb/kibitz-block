/**
 * Click-to-Snap (10 fps live hover preview + single click) & 5 px drag-fallback Selection Mode
 * with a stationary bottom-center draggable pill HUD (inline segmented pill buttons, drag grip,
 * collapse chip, and drag-only ghost fade) supporting 2 streamlined roles (Eval / Other),
 * per-mask styles (Blur restricted to Other), save scope (Channel / Video), and Redraw.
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
export type ReplaceMaskScope = "channel" | "session" | "auto";

export interface SelectionCommit {
  rect: NormalizedRect;
  scope: SelectionSaveScope;
  role: MaskRole;
  style: MaskFillStyle;
  solidVariant?: SolidColorVariant;
  /** Present when redrawing an existing mask's bounds in-place or pinning an auto mask. */
  replaceMaskId?: string;
  replaceScope?: ReplaceMaskScope;
}

export interface SelectionStartOptions {
  channelId: string | null;
  canvasDegraded: boolean;
  role?: MaskRole;
  style?: MaskFillStyle;
  solidVariant?: SolidColorVariant;
  forceVideoScope?: boolean;
  replaceMaskId?: string;
  replaceScope?: ReplaceMaskScope;
}

export interface SelectionToolCallbacks {
  getContentRect: () => PixelRect | null;
  captureFrame: () => FrameBuffer | null;
  onCommit: (commit: SelectionCommit) => void;
  onCancel: () => void;
}

type UiRole = "eval" | "lines";
type HudFillChoice = "auto" | "slate" | "black" | "blur";

const HOVER_THROTTLE_MS = 100; // ~10 fps hover preview
const DRAG_THRESHOLD_PX = 5;
const MIN_DRAG_NORMALIZED = 0.004;
const HUD_MARGIN_PX = 8;

function toUiRole(role: MaskRole | undefined): UiRole {
  return role === "eval" || role === undefined ? "eval" : "lines";
}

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

export class SelectionTool {
  private container: HTMLDivElement;
  private callbacks: SelectionToolCallbacks;

  private backdrop: HTMLDivElement;
  private previewBox: HTMLDivElement;
  private hud: HTMLDivElement;
  private gripBtn: HTMLButtonElement;
  private controlsWrap: HTMLDivElement;
  private chipLabel: HTMLSpanElement;
  private redrawTag: HTMLSpanElement;
  private roleButtons: Record<UiRole, HTMLButtonElement>;
  private fillButtons: Record<HudFillChoice, HTMLButtonElement>;
  private channelBtn: HTMLButtonElement;
  private videoBtn: HTMLButtonElement;
  private cancelBtn: HTMLButtonElement;
  private collapseBtn: HTMLButtonElement;
  private hintEl: HTMLDivElement;

  private active = false;
  private canvasDegraded = false;
  private saveScope: SelectionSaveScope = "channel";
  private selectedRole: UiRole = "eval";
  private selectedFill: HudFillChoice = "auto";
  private replaceMaskId: string | undefined;
  private replaceScope: ReplaceMaskScope | undefined;

  private hudCollapsed = false;
  private hudDragging = false;
  private hudDragPointerId: number | null = null;
  private hudDragOffset = { x: 0, y: 0 };
  private customHudPos: { x: number; y: number } | null = null;

  private lastHoverTimestamp = 0;
  private lastSnapPreviewRect: NormalizedRect | null = null;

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

    this.gripBtn = document.createElement("button");
    this.gripBtn.type = "button";
    this.gripBtn.className = "kb-hud-grip";
    this.gripBtn.textContent = "⋮⋮";
    this.gripBtn.title = "Drag to move";
    this.gripBtn.setAttribute("aria-label", "Drag selection toolbar to reposition");

    this.controlsWrap = document.createElement("div");
    this.controlsWrap.className = "kb-hud-controls";

    this.redrawTag = document.createElement("span");
    this.redrawTag.className = "kb-hud-tag";
    this.redrawTag.textContent = "Redraw";
    this.redrawTag.hidden = true;

    // Inline segmented pill group: Role (Eval / Other)
    const roleGroup = document.createElement("div");
    roleGroup.className = "kb-hud-group";
    roleGroup.setAttribute("role", "group");
    roleGroup.setAttribute("aria-label", "Mask role");

    const evalRoleBtn = this.createSegButton("Eval", "Mask role: Eval bar");
    const otherRoleBtn = this.createSegButton("Other", "Mask role: Other (engine lines or box)");
    roleGroup.append(evalRoleBtn, otherRoleBtn);
    this.roleButtons = {
      eval: evalRoleBtn,
      lines: otherRoleBtn,
    };

    // Inline segmented pill group: Style (Match / Slate / Black / Blur)
    const styleGroup = document.createElement("div");
    styleGroup.className = "kb-hud-group";
    styleGroup.setAttribute("role", "group");
    styleGroup.setAttribute("aria-label", "Mask style");

    const autoFillBtn = this.createSegButton("Match", "Mask style: Match surrounding rim");
    const slateFillBtn = this.createSegButton("Slate", "Mask style: Flat Dark Slate");
    const blackFillBtn = this.createSegButton("Black", "Mask style: Solid Black");
    const blurFillBtn = this.createSegButton("Blur", "Mask style: Frosted Blur (Other masks only)");
    styleGroup.append(autoFillBtn, slateFillBtn, blackFillBtn, blurFillBtn);
    this.fillButtons = {
      auto: autoFillBtn,
      slate: slateFillBtn,
      black: blackFillBtn,
      blur: blurFillBtn,
    };

    // Inline segmented pill group: Save scope (Channel / Video)
    const scopeGroup = document.createElement("div");
    scopeGroup.className = "kb-hud-group";
    scopeGroup.setAttribute("role", "group");
    scopeGroup.setAttribute("aria-label", "Save scope");

    this.channelBtn = this.createSegButton("Channel", "Save mask to channel");
    this.videoBtn = this.createSegButton("Video", "Save mask for this video only");
    scopeGroup.append(this.channelBtn, this.videoBtn);

    this.controlsWrap.append(this.redrawTag, roleGroup, styleGroup, scopeGroup);

    this.chipLabel = document.createElement("span");
    this.chipLabel.className = "kb-hud-chip";
    this.chipLabel.textContent = "Mask";
    this.chipLabel.hidden = true;

    this.cancelBtn = document.createElement("button");
    this.cancelBtn.type = "button";
    this.cancelBtn.className = "kb-hud-cancel";
    this.cancelBtn.textContent = "Esc";
    this.cancelBtn.setAttribute("aria-label", "Cancel selection (Escape)");

    this.collapseBtn = document.createElement("button");
    this.collapseBtn.type = "button";
    this.collapseBtn.className = "kb-hud-collapse";
    this.collapseBtn.textContent = "▾";
    this.collapseBtn.title = "Collapse toolbar";
    this.collapseBtn.setAttribute("aria-expanded", "true");
    this.collapseBtn.setAttribute("aria-label", "Collapse selection toolbar");

    this.hintEl = document.createElement("div");
    this.hintEl.className = "kb-hud-hint";

    this.hud.append(
      this.gripBtn,
      this.controlsWrap,
      this.chipLabel,
      this.cancelBtn,
      this.collapseBtn,
      this.hintEl,
    );
    this.backdrop.appendChild(this.hud);
    this.container.appendChild(this.backdrop);

    // Keep HUD button interactions isolated from YouTube/Twitch player play/pause handlers
    // while keeping every HUD button 100% responsive on a single click.
    this.hud.addEventListener("pointerenter", () => {
      if (!this.isDragging) {
        this.lastSnapPreviewRect = null;
        this.hidePreview();
      }
    });
    this.hud.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.hud.addEventListener("pointermove", (e) => e.stopPropagation());
    this.hud.addEventListener("pointerup", (e) => e.stopPropagation());
    this.hud.addEventListener("mousedown", (e) => e.stopPropagation());
    this.hud.addEventListener("mouseup", (e) => e.stopPropagation());
    this.hud.addEventListener("click", (e) => e.stopPropagation());

    // Draggable pill grip handlers.
    this.gripBtn.addEventListener("pointerdown", this.handleHudGripDown);
    this.gripBtn.addEventListener("pointermove", this.handleHudGripMove);
    this.gripBtn.addEventListener("pointerup", this.handleHudGripUp);
    this.gripBtn.addEventListener("pointercancel", this.handleHudGripUp);

    this.collapseBtn.addEventListener("click", () => {
      this.setHudCollapsed(!this.hudCollapsed);
    });

    this.roleButtons.eval.addEventListener("click", () => {
      this.setRole("eval");
    });
    this.roleButtons.lines.addEventListener("click", () => {
      this.setRole("lines");
    });

    (Object.keys(this.fillButtons) as HudFillChoice[]).forEach((choice) => {
      this.fillButtons[choice].addEventListener("click", () => {
        if (this.fillButtons[choice].disabled) return;
        this.setFill(choice);
      });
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

    // Prevent host video player click/mousedown listeners from toggling play/pause during selection,
    // skipping completely when the event originated inside the HUD.
    this.backdrop.addEventListener("mousedown", (e) => {
      if (!this.active || this.isEventInsideHud(e)) return;
      e.preventDefault();
      e.stopPropagation();
    });
    this.backdrop.addEventListener("mouseup", (e) => {
      if (!this.active || this.isEventInsideHud(e)) return;
      e.preventDefault();
      e.stopPropagation();
    });
    this.backdrop.addEventListener("click", (e) => {
      if (!this.active || this.isEventInsideHud(e)) return;
      e.preventDefault();
      e.stopPropagation();
    });
  }

  private createSegButton(label: string, ariaLabel: string): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "kb-hud-seg-btn";
    btn.textContent = label;
    btn.setAttribute("aria-label", ariaLabel);
    btn.setAttribute("aria-pressed", "false");
    return btn;
  }

  private isEventInsideHud(event: Event): boolean {
    if (typeof event.composedPath === "function") {
      return event.composedPath().includes(this.hud);
    }
    const target = event.target;
    return target instanceof Node && this.hud.contains(target);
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
    this.hudDragging = false;
    this.hudDragPointerId = null;
    this.lastSnapPreviewRect = null;
    this.lastHoverTimestamp = 0;

    const isRedraw = Boolean(options.replaceMaskId);
    this.redrawTag.hidden = !isRedraw;
    this.chipLabel.textContent = isRedraw ? "Redraw" : "Mask";

    const initialRole: UiRole = toUiRole(options.role);
    const safeStyle = sanitizeMaskStyle(initialRole, options.style ?? "sampled");
    this.selectedFill = toHudFillChoice(safeStyle, options.solidVariant ?? "slate");
    this.setRole(initialRole);

    if (isRedraw && options.replaceScope !== "auto") {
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
    this.resetHudPosition();
    this.setHudCollapsed(false);
    this.backdrop.hidden = false;
    this.updateHudGhostState();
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
    this.hudDragging = false;
    this.hudDragPointerId = null;
    this.lastSnapPreviewRect = null;
    this.hud.classList.remove("kb-hud--ghost", "kb-hud--dragging");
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

  private setRole(role: UiRole): void {
    this.selectedRole = role;
    this.roleButtons.eval.setAttribute("aria-pressed", role === "eval" ? "true" : "false");
    this.roleButtons.lines.setAttribute("aria-pressed", role === "lines" ? "true" : "false");

    const blurDisabled = role === "eval";
    this.fillButtons.blur.disabled = blurDisabled;
    this.fillButtons.blur.title = blurDisabled ? "Blur is disabled for Eval masks" : "";

    if (blurDisabled && this.selectedFill === "blur") {
      this.setFill("auto");
    } else {
      this.setFill(this.selectedFill);
    }
  }

  private setFill(fill: HudFillChoice): void {
    const safeFill = this.selectedRole === "eval" && fill === "blur" ? "auto" : fill;
    this.selectedFill = safeFill;
    (Object.keys(this.fillButtons) as HudFillChoice[]).forEach((choice) => {
      this.fillButtons[choice].setAttribute("aria-pressed", choice === safeFill ? "true" : "false");
    });
  }

  private setSaveScope(scope: SelectionSaveScope): void {
    this.saveScope = scope;
    this.channelBtn.setAttribute("aria-pressed", scope === "channel" ? "true" : "false");
    this.videoBtn.setAttribute("aria-pressed", scope === "video" ? "true" : "false");
  }

  private setHudCollapsed(collapsed: boolean): void {
    this.hudCollapsed = collapsed;
    this.controlsWrap.hidden = collapsed;
    this.chipLabel.hidden = !collapsed;
    this.collapseBtn.textContent = collapsed ? "▸" : "▾";
    this.collapseBtn.title = collapsed ? "Expand toolbar" : "Collapse toolbar";
    this.collapseBtn.setAttribute("aria-expanded", collapsed ? "false" : "true");
    this.collapseBtn.setAttribute(
      "aria-label",
      collapsed ? "Expand selection toolbar" : "Collapse selection toolbar",
    );
    if (this.customHudPos) {
      this.applyCustomHudPosition(this.customHudPos.x, this.customHudPos.y);
    }
  }

  private resetHudPosition(): void {
    this.customHudPos = null;
    this.hud.style.left = "";
    this.hud.style.top = "";
    this.hud.style.bottom = "";
    this.hud.style.transform = "";
    this.hud.classList.remove("kb-hud--hint-below");
  }

  private applyCustomHudPosition(rawX: number, rawY: number): void {
    const backdropW = this.backdrop.clientWidth;
    const backdropH = this.backdrop.clientHeight;
    const hudW = this.hud.offsetWidth || 200;
    const hudH = this.hud.offsetHeight || 34;

    const maxX = Math.max(HUD_MARGIN_PX, backdropW - hudW - HUD_MARGIN_PX);
    const maxY = Math.max(HUD_MARGIN_PX, backdropH - hudH - HUD_MARGIN_PX);
    const x = Math.round(clamp(rawX, HUD_MARGIN_PX, maxX));
    const y = Math.round(clamp(rawY, HUD_MARGIN_PX, maxY));

    this.customHudPos = { x, y };
    this.hud.style.left = `${x}px`;
    this.hud.style.top = `${y}px`;
    this.hud.style.bottom = "auto";
    this.hud.style.transform = "none";
    this.hud.classList.toggle("kb-hud--hint-below", y < 56);
  }

  /**
   * Fade the HUD to a non-blocking ghost strictly while an active box-drag gesture is in progress.
   * Never disables pointer events on idle hover or Click-to-Snap preview so HUD controls stay clickable.
   */
  private updateHudGhostState(): void {
    const shouldGhost = !this.hudDragging && this.isDragging;
    this.hud.classList.toggle("kb-hud--ghost", shouldGhost);
  }

  private handleHudGripDown = (event: PointerEvent): void => {
    if (!this.active || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    const backdropRect = this.backdrop.getBoundingClientRect();
    const hudRect = this.hud.getBoundingClientRect();
    const currentX = hudRect.left - backdropRect.left;
    const currentY = hudRect.top - backdropRect.top;

    this.hudDragging = true;
    this.hudDragPointerId = event.pointerId;
    this.hudDragOffset = {
      x: event.clientX - backdropRect.left - currentX,
      y: event.clientY - backdropRect.top - currentY,
    };
    this.hud.classList.add("kb-hud--dragging");
    this.applyCustomHudPosition(currentX, currentY);
    this.updateHudGhostState();

    try {
      this.gripBtn.setPointerCapture(event.pointerId);
    } catch {
      // Ignore synthetic events without active pointer capture.
    }
  };

  private handleHudGripMove = (event: PointerEvent): void => {
    if (!this.hudDragging) return;
    event.preventDefault();
    event.stopPropagation();

    const backdropRect = this.backdrop.getBoundingClientRect();
    const nextX = event.clientX - backdropRect.left - this.hudDragOffset.x;
    const nextY = event.clientY - backdropRect.top - this.hudDragOffset.y;
    this.applyCustomHudPosition(nextX, nextY);
  };

  private handleHudGripUp = (event: PointerEvent): void => {
    if (!this.hudDragging) return;
    event.preventDefault();
    event.stopPropagation();

    if (this.hudDragPointerId !== null) {
      try {
        this.gripBtn.releasePointerCapture(this.hudDragPointerId);
      } catch {
        // Ignore if already released.
      }
    }
    this.hudDragging = false;
    this.hudDragPointerId = null;
    this.hud.classList.remove("kb-hud--dragging");
    this.updateHudGhostState();
  };

  private showHint(text: string): void {
    this.hintEl.textContent = text;
    this.hintEl.classList.add("kb-hud-hint--visible");
  }

  private clearHint(): void {
    this.hintEl.textContent = "";
    this.hintEl.classList.remove("kb-hud-hint--visible");
  }

  private hidePreview(): void {
    this.previewBox.className = "kb-preview-box";
  }

  private renderPreviewBox(box: PixelRect, mode: "snap" | "drag"): void {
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
    const role: MaskRole = this.selectedRole;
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
    if (this.customHudPos) {
      this.applyCustomHudPosition(this.customHudPos.x, this.customHudPos.y);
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
    if (!this.active || this.hudDragging) return;
    if (!this.pointerDown && this.isEventInsideHud(event)) return;

    const contentRect = this.callbacks.getContentRect();
    const pt = this.getRelativePoint(event);

    if (!contentRect) {
      this.lastSnapPreviewRect = null;
      this.hidePreview();
      return;
    }

    if (this.pointerDown) {
      const dist = Math.hypot(pt.x - this.dragStart.x, pt.y - this.dragStart.y);
      if (dist > DRAG_THRESHOLD_PX) {
        this.isDragging = true;
      }

      if (this.isDragging) {
        const xMin = clamp(
          Math.min(this.dragStart.x, pt.x),
          contentRect.x,
          contentRect.x + contentRect.width,
        );
        const xMax = clamp(
          Math.max(this.dragStart.x, pt.x),
          contentRect.x,
          contentRect.x + contentRect.width,
        );
        const yMin = clamp(
          Math.min(this.dragStart.y, pt.y),
          contentRect.y,
          contentRect.y + contentRect.height,
        );
        const yMax = clamp(
          Math.max(this.dragStart.y, pt.y),
          contentRect.y,
          contentRect.y + contentRect.height,
        );
        this.renderPreviewBox(
          {
            x: xMin,
            y: yMin,
            width: Math.max(1, xMax - xMin),
            height: Math.max(1, yMax - yMin),
          },
          "drag",
        );
        this.updateHudGhostState();
      }
      return;
    }

    // Idle hover: throttled (~10 fps) live Click-to-Snap preview outline.
    if (this.canvasDegraded) {
      this.lastSnapPreviewRect = null;
      this.hidePreview();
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
  };

  private handlePointerDown = (event: PointerEvent): void => {
    if (!this.active || event.button !== 0 || this.isEventInsideHud(event)) return;
    event.preventDefault();
    event.stopPropagation();

    const pt = this.getRelativePoint(event);
    this.pointerDown = true;
    this.pointerId = event.pointerId;
    this.dragStart = pt;
    this.isDragging = false;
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
    this.updateHudGhostState();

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
    this.updateHudGhostState();
    this.hidePreview();
  };

  private handlePointerLeave = (): void => {
    if (!this.pointerDown) {
      this.lastSnapPreviewRect = null;
      this.hidePreview();
    }
  };
}
