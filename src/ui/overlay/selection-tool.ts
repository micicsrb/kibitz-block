/**
 * Drag-to-draw Selection Mode (exact dragged box by default with optional Auto-crop edge snapping)
 * and a stationary bottom-center draggable pill HUD (inline segmented pill buttons, drag grip,
 * collapse chip, and drag-only ghost fade) supporting 2 streamlined roles (Eval / Other),
 * 3 mask styles (Match / Solid / Blur, Blur restricted to Other), save scope (Channel / Video),
 * and manual Board Focus selection.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { detectChessboards } from "../../core/cv/chessboard.js";
import {
  clamp,
  normalizeRect,
  projectCssBoxToNormalizedRect,
  projectCssPointToNormalized,
  projectNormalizedRectToCss,
} from "../../core/geometry/content-rect.js";
import { sanitizeMaskStyle } from "../../core/presets/schema.js";
import { snapDragRectToEdges } from "../../core/sampling/snap-expand.js";
import type {
  FrameBuffer,
  MaskFillStyle,
  MaskRole,
  NormalizedRect,
  PixelRect,
  SolidColorVariant,
} from "../../core/types.js";
import { toUiRoleValue, type UiRole } from "../shared/ui-helpers.js";

export type SelectionSaveScope = "channel" | "video";
export type SelectionMode = "mask" | "board";

export interface SelectionCommit {
  rect: NormalizedRect;
  scope: SelectionSaveScope;
  role: MaskRole;
  style: MaskFillStyle;
  solidVariant?: SolidColorVariant;
  /** Whether drag auto-crop was enabled when committing. */
  autoCropDrag?: boolean;
}

export interface BoardPickCommitMeta {
  /** True when the user single-clicked a cached detected chessboard outline. */
  fromDetectedBoard: boolean;
}

export interface SelectionStartOptions {
  /** Selection mode ("mask" default, or "board" for Board Focus selection). */
  mode?: SelectionMode;
  channelId: string | null;
  canvasDegraded: boolean;
  role?: MaskRole;
  style?: MaskFillStyle;
  solidVariant?: SolidColorVariant;
  /** Optional preferred save scope for new masks ("channel" | "video"). */
  scope?: SelectionSaveScope;
  forceVideoScope?: boolean;
  /** Optional initial state for drag auto-crop (defaults to false: exact drag). */
  autoCropDrag?: boolean;
  /**
   * Optional pre-detected chessboard rects for `mode === "board"` (skips extra frame capture).
   * When omitted in board mode on a non-degraded canvas, SelectionTool captures one frame on start.
   */
  detectedBoards?: readonly NormalizedRect[];
}

export interface SelectionToolCallbacks {
  getContentRect: () => PixelRect | null;
  captureFrame: () => FrameBuffer | null;
  onCommit: (commit: SelectionCommit) => void;
  onBoardCommit?: (
    rect: NormalizedRect,
    scope: SelectionSaveScope,
    meta?: BoardPickCommitMeta,
  ) => void;
  onCancel: () => void;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const DRAG_THRESHOLD_PX = 5;
const MIN_DRAG_NORMALIZED = 0.004;
const MIN_BOARD_DRAG_NORMALIZED = 0.04;
const MASK_DRAW_HINT = "Drag to draw a mask · Esc to cancel";
const MASK_DRAW_DEGRADED_HINT = "Drag to draw a mask (Auto-crop unavailable)";
const BOARD_CLICK_OR_DRAG_HINT = "Click a board or drag · Esc to cancel";
const BOARD_DRAG_ONLY_HINT = "Drag across a board · Esc to cancel";
const HUD_MARGIN_PX = 8;
const NARROW_HUD_AUTOCOLLAPSE_WIDTH = 520;

/**
 * Pure O(N) point-in-rect hit test across cached detected boards.
 * If multiple boards overlap/contain the point, prefers the smallest containing board by area.
 */
function findHoveredBoardIndex(
  boards: readonly NormalizedRect[],
  point: { x: number; y: number } | null,
): number {
  if (!point || boards.length === 0) return -1;
  let bestIdx = -1;
  let bestArea = Infinity;
  for (let i = 0; i < boards.length; i++) {
    const b = boards[i]!;
    if (
      point.x >= b.x &&
      point.x <= b.x + b.w &&
      point.y >= b.y &&
      point.y <= b.y + b.h
    ) {
      const area = b.w * b.h;
      if (area < bestArea) {
        bestArea = area;
        bestIdx = i;
      }
    }
  }
  return bestIdx;
}

function createChevronSvg(direction: "left" | "right"): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("data-icon", direction === "left" ? "chevron-left" : "chevron-right");

  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", direction === "left" ? "M7.5 3L4.5 6L7.5 9" : "M4.5 3L7.5 6L4.5 9");
  svg.appendChild(path);
  return svg;
}

export class SelectionTool {
  private container: HTMLDivElement;
  private callbacks: SelectionToolCallbacks;

  private backdrop: HTMLDivElement;
  private boardCandidatesLayer: HTMLDivElement;
  private boardCandidateEls: HTMLDivElement[] = [];
  private previewBox: HTMLDivElement;
  private hud: HTMLDivElement;
  private gripBtn: HTMLButtonElement;
  private controlsWrap: HTMLDivElement;
  private roleGroup: HTMLDivElement;
  private styleGroup: HTMLDivElement;
  private scopeGroup: HTMLDivElement;
  private chipLabel: HTMLSpanElement;
  private roleButtons: Record<UiRole, HTMLButtonElement>;
  private styleButtons: Record<MaskFillStyle, HTMLButtonElement>;
  private channelBtn: HTMLButtonElement;
  private videoBtn: HTMLButtonElement;
  private autoCropBtn: HTMLButtonElement;
  private cancelBtn: HTMLButtonElement;
  private collapseBtn: HTMLButtonElement;
  private hintEl: HTMLDivElement;

  private active = false;
  private mode: SelectionMode = "mask";
  private canvasDegraded = false;
  private autoCropDrag = false;
  private saveScope: SelectionSaveScope = "channel";
  private selectedRole: UiRole = "eval";
  private selectedStyle: MaskFillStyle = "sampled";

  private hudCollapsed = false;
  private hudDragging = false;
  private hudDragPointerId: number | null = null;
  private hudDragOffset = { x: 0, y: 0 };
  private customHudPos: { x: number; y: number } | null = null;

  private pointerDown = false;
  private pointerId: number | null = null;
  private dragStart = { x: 0, y: 0 };
  private isDragging = false;
  private detectedBoards: NormalizedRect[] = [];
  private hoveredBoardIndex = -1;

  constructor(container: HTMLDivElement, callbacks: SelectionToolCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.backdrop = document.createElement("div");
    this.backdrop.className = "kb-selection";
    this.backdrop.hidden = true;

    this.boardCandidatesLayer = document.createElement("div");
    this.boardCandidatesLayer.className = "kb-board-candidates";
    this.boardCandidatesLayer.hidden = true;
    this.backdrop.appendChild(this.boardCandidatesLayer);

    this.previewBox = document.createElement("div");
    this.previewBox.className = "kb-preview-box";
    this.backdrop.appendChild(this.previewBox);

    this.hud = document.createElement("div");
    this.hud.className = "kb-hud";
    this.hud.setAttribute("role", "toolbar");
    this.hud.setAttribute("aria-label", "Mask selection controls");

    this.gripBtn = document.createElement("button");
    this.gripBtn.type = "button";
    this.gripBtn.className = "kb-hud-grip";
    this.gripBtn.textContent = "⋮⋮";
    this.gripBtn.title = "Drag to move";
    this.gripBtn.setAttribute("aria-label", "Drag selection toolbar to reposition");

    this.controlsWrap = document.createElement("div");
    this.controlsWrap.className = "kb-hud-controls";

    // Inline segmented pill group: Role (Eval / Other)
    this.roleGroup = document.createElement("div");
    this.roleGroup.className = "kb-hud-group";
    this.roleGroup.setAttribute("role", "group");
    this.roleGroup.setAttribute("aria-label", "Mask role");

    const evalRoleBtn = this.createSegButton("Eval", "Mask role: Eval bar");
    const otherRoleBtn = this.createSegButton("Other", "Mask role: Other (engine lines or box)");
    this.roleGroup.append(evalRoleBtn, otherRoleBtn);
    this.roleButtons = {
      eval: evalRoleBtn,
      lines: otherRoleBtn,
    };

    // Inline segmented pill group: Style (Match / Solid / Blur)
    this.styleGroup = document.createElement("div");
    this.styleGroup.className = "kb-hud-group";
    this.styleGroup.setAttribute("role", "group");
    this.styleGroup.setAttribute("aria-label", "Mask style");

    const matchFillBtn = this.createSegButton("Match", "Mask style: Match surrounding rim");
    const solidFillBtn = this.createSegButton("Solid", "Mask style: Solid dark matte");
    const blurFillBtn = this.createSegButton("Blur", "Mask style: Frosted Blur (Other masks only)");
    this.styleGroup.append(matchFillBtn, solidFillBtn, blurFillBtn);
    this.styleButtons = {
      sampled: matchFillBtn,
      solid: solidFillBtn,
      blur: blurFillBtn,
    };

    // Inline segmented pill group: Save scope (Channel / Video)
    this.scopeGroup = document.createElement("div");
    this.scopeGroup.className = "kb-hud-group";
    this.scopeGroup.setAttribute("role", "group");
    this.scopeGroup.setAttribute("aria-label", "Save scope");

    this.channelBtn = this.createSegButton("Channel", "Save mask to channel");
    this.videoBtn = this.createSegButton("Video", "Save mask for this video only");
    this.scopeGroup.append(this.channelBtn, this.videoBtn);

    // Compact opt-in toggle for auto-fitting dragged boxes to high-contrast edges (default OFF).
    this.autoCropBtn = document.createElement("button");
    this.autoCropBtn.type = "button";
    this.autoCropBtn.className = "kb-hud-toggle-btn";
    this.autoCropBtn.textContent = "Auto-crop";
    this.autoCropBtn.setAttribute("aria-pressed", "false");
    this.autoCropBtn.setAttribute(
      "aria-label",
      "Auto-crop dragged box to nearby high-contrast edges",
    );
    this.autoCropBtn.title = "Snap dragged box to nearby edges";

    this.controlsWrap.append(
      this.roleGroup,
      this.styleGroup,
      this.scopeGroup,
      this.autoCropBtn,
    );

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
    this.collapseBtn.appendChild(createChevronSvg("left"));
    this.collapseBtn.title = "Collapse toolbar";
    this.collapseBtn.setAttribute("aria-expanded", "true");
    this.collapseBtn.setAttribute("aria-label", "Collapse selection toolbar");

    this.hintEl = document.createElement("div");
    this.hintEl.className = "kb-hud-hint";

    this.hud.append(
      this.gripBtn,
      this.chipLabel,
      this.controlsWrap,
      this.cancelBtn,
      this.collapseBtn,
      this.hintEl,
    );
    this.backdrop.appendChild(this.hud);
    this.container.appendChild(this.backdrop);

    // Keep HUD button interactions isolated from YouTube/Twitch player play/pause handlers
    // while keeping every HUD button 100% responsive on a single click.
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

    (Object.keys(this.styleButtons) as MaskFillStyle[]).forEach((styleChoice) => {
      this.styleButtons[styleChoice].addEventListener("click", () => {
        if (this.styleButtons[styleChoice].disabled) return;
        this.setStyle(styleChoice);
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
    this.autoCropBtn.addEventListener("click", () => {
      if (this.autoCropBtn.disabled) return;
      this.setAutoCropDrag(!this.autoCropDrag);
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

  getMode(): SelectionMode {
    return this.mode;
  }

  getDetectedBoards(): readonly NormalizedRect[] {
    return this.detectedBoards;
  }

  updateLayout(): void {
    if (!this.active) return;
    if (this.mode === "board" && this.detectedBoards.length > 0) {
      this.positionBoardCandidateElements();
    }
    if (this.customHudPos) {
      this.applyCustomHudPosition(this.customHudPos.x, this.customHudPos.y);
    }
  }

  start(options: SelectionStartOptions): void {
    this.active = true;
    this.mode = options.mode === "board" ? "board" : "mask";
    this.canvasDegraded = options.canvasDegraded;
    this.pointerDown = false;
    this.pointerId = null;
    this.isDragging = false;
    this.hudDragging = false;
    this.hudDragPointerId = null;
    this.clearDetectedBoards();

    const isBoardMode = this.mode === "board";
    this.hud.setAttribute(
      "aria-label",
      isBoardMode ? "Board Focus selection controls" : "Mask selection controls",
    );

    this.roleGroup.hidden = isBoardMode;
    this.styleGroup.hidden = isBoardMode;
    this.scopeGroup.hidden = false;
    this.autoCropBtn.hidden = isBoardMode;
    this.collapseBtn.hidden = isBoardMode;
    this.chipLabel.textContent = isBoardMode ? "Board Focus" : "Mask";

    if (!isBoardMode) {
      const initialRole: UiRole = toUiRoleValue(options.role);
      const safeStyle = sanitizeMaskStyle(initialRole, options.style ?? "sampled");
      this.selectedStyle =
        options.canvasDegraded && safeStyle === "sampled" ? "solid" : safeStyle;
      this.setRole(initialRole);
      this.setAutoCropDrag(Boolean(options.autoCropDrag) && !options.canvasDegraded);
    } else {
      this.setAutoCropDrag(false);
      if (options.detectedBoards !== undefined) {
        this.setDetectedBoards(options.detectedBoards);
      } else if (!options.canvasDegraded) {
        const frame = this.callbacks.captureFrame();
        if (frame) {
          this.setDetectedBoards(detectChessboards(frame).map((b) => b.rect));
        }
      }
    }

    if (options.channelId && !options.forceVideoScope) {
      this.channelBtn.disabled = false;
      this.videoBtn.disabled = false;
      this.channelBtn.setAttribute(
        "aria-label",
        isBoardMode
          ? `Save Board Focus area to ${options.channelId}`
          : `Save mask to ${options.channelId}`,
      );
      this.setSaveScope(options.scope === "video" ? "video" : "channel");
    } else {
      this.channelBtn.disabled = true;
      this.videoBtn.disabled = false;
      this.channelBtn.setAttribute(
        "aria-label",
        isBoardMode
          ? "Save Board Focus area to channel (unavailable)"
          : "Save mask to channel (unavailable)",
      );
      this.setSaveScope("video");
    }

    this.setCanvasDegraded(options.canvasDegraded);

    this.hidePreview();
    this.resetHudPosition();
    this.backdrop.hidden = false;
    if (isBoardMode) {
      this.hudCollapsed = false;
      this.controlsWrap.hidden = false;
      this.chipLabel.hidden = false;
    } else {
      const isNarrow =
        this.backdrop.clientWidth > 0 && this.backdrop.clientWidth < NARROW_HUD_AUTOCOLLAPSE_WIDTH;
      this.setHudCollapsed(isNarrow);
    }
    this.updateHudGhostState();
    window.addEventListener("keydown", this.handleKeyDown, { capture: true });
    window.addEventListener("resize", this.handleWindowResize, { passive: true });
  }

  setCanvasDegraded(degraded: boolean): void {
    this.canvasDegraded = degraded;

    this.styleButtons.sampled.disabled = degraded;
    this.styleButtons.sampled.title = degraded
      ? "Pixel readback blocked"
      : "Match surrounding rim color";

    this.autoCropBtn.disabled = degraded;
    this.autoCropBtn.title = degraded
      ? "Pixel readback blocked"
      : "Snap dragged box to nearby edges";

    if (degraded) {
      this.setAutoCropDrag(false);
      this.hidePreview();
      if (this.mode === "board") {
        this.clearDetectedBoards();
      }
      if (this.selectedStyle === "sampled") {
        this.setStyle("solid");
      }
      if (this.active) {
        this.showHint(
          this.mode === "board" ? BOARD_DRAG_ONLY_HINT : MASK_DRAW_DEGRADED_HINT,
          this.mode === "board" ? "info" : "warn",
        );
      }
    } else if (this.active) {
      this.showHint(
        this.mode === "board"
          ? this.detectedBoards.length > 0
            ? BOARD_CLICK_OR_DRAG_HINT
            : BOARD_DRAG_ONLY_HINT
          : MASK_DRAW_HINT,
        "info",
      );
    }
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    this.mode = "mask";
    this.pointerDown = false;
    this.pointerId = null;
    this.isDragging = false;
    this.hudDragging = false;
    this.hudDragPointerId = null;
    this.clearDetectedBoards();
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
    this.styleButtons.blur.disabled = blurDisabled;
    this.styleButtons.blur.title = blurDisabled ? "Disabled on Eval masks" : "";

    if (blurDisabled && this.selectedStyle === "blur") {
      this.setStyle(this.canvasDegraded ? "solid" : "sampled");
    } else {
      this.setStyle(this.selectedStyle);
    }
  }

  private setStyle(style: MaskFillStyle): void {
    let safeStyle: MaskFillStyle =
      this.selectedRole === "eval" && style === "blur" ? "sampled" : style;
    if (this.canvasDegraded && safeStyle === "sampled") {
      safeStyle = "solid";
    }
    this.selectedStyle = safeStyle;
    (Object.keys(this.styleButtons) as MaskFillStyle[]).forEach((choice) => {
      this.styleButtons[choice].setAttribute("aria-pressed", choice === safeStyle ? "true" : "false");
    });
  }

  private setAutoCropDrag(enabled: boolean): void {
    const next = !this.canvasDegraded && enabled;
    this.autoCropDrag = next;
    this.autoCropBtn.setAttribute("aria-pressed", next ? "true" : "false");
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
    this.collapseBtn.textContent = "";
    this.collapseBtn.appendChild(createChevronSvg(collapsed ? "right" : "left"));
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
   * Never disables pointer events on idle hover so HUD controls stay clickable.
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

  private showHint(text: string, tone: "warn" | "info" = "warn"): void {
    this.hintEl.textContent = text;
    this.hintEl.classList.toggle("kb-hud-hint--info", tone === "info");
    this.hintEl.classList.add("kb-hud-hint--visible");
  }

  private clearHint(): void {
    this.hintEl.textContent = "";
    this.hintEl.classList.remove("kb-hud-hint--visible", "kb-hud-hint--info");
  }

  private hidePreview(): void {
    this.previewBox.className = "kb-preview-box";
  }

  private renderPreviewBox(box: PixelRect): void {
    this.previewBox.className = "kb-preview-box kb-preview-box--drag";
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
    const style = sanitizeMaskStyle(role, this.selectedStyle);
    const solidVariant: SolidColorVariant | undefined = style === "solid" ? "slate" : undefined;
    const autoCropDrag = this.autoCropDrag;
    this.stop();
    this.callbacks.onCommit({
      rect,
      scope,
      role,
      style,
      solidVariant,
      autoCropDrag,
    });
  }

  private clearDetectedBoards(): void {
    this.detectedBoards = [];
    this.hoveredBoardIndex = -1;
    this.boardCandidateEls = [];
    this.boardCandidatesLayer.textContent = "";
    this.boardCandidatesLayer.hidden = true;
    this.backdrop.classList.remove("kb-selection--board-hover");
  }

  private setDetectedBoards(boards: readonly NormalizedRect[]): void {
    this.clearDetectedBoards();
    const cleaned: NormalizedRect[] = [];
    for (const raw of boards) {
      const normalized = normalizeRect(raw);
      if (normalized) {
        cleaned.push(normalized);
      }
    }
    this.detectedBoards = cleaned;
    if (cleaned.length === 0) return;

    for (let i = 0; i < cleaned.length; i++) {
      const el = document.createElement("div");
      el.className = "kb-board-candidate";
      el.dataset.boardIndex = String(i);
      el.setAttribute("data-board-index", String(i));
      this.boardCandidatesLayer.appendChild(el);
      this.boardCandidateEls.push(el);
    }
    this.positionBoardCandidateElements();
    this.boardCandidatesLayer.hidden = false;
  }

  private positionBoardCandidateElements(): void {
    const contentRect = this.callbacks.getContentRect();
    if (!contentRect || this.boardCandidateEls.length === 0) return;

    for (let i = 0; i < this.boardCandidateEls.length; i++) {
      const el = this.boardCandidateEls[i]!;
      const rect = this.detectedBoards[i];
      if (!rect) continue;
      const box = projectNormalizedRectToCss(rect, contentRect);
      const s = el.style;
      s.left = `${box.x}px`;
      s.top = `${box.y}px`;
      s.width = `${box.width}px`;
      s.height = `${box.height}px`;
    }
  }

  private setHoveredBoardIndex(nextIndex: number): void {
    const clamped =
      nextIndex >= 0 && nextIndex < this.boardCandidateEls.length ? nextIndex : -1;
    if (this.hoveredBoardIndex === clamped) return;

    if (this.hoveredBoardIndex >= 0) {
      this.boardCandidateEls[this.hoveredBoardIndex]?.classList.remove(
        "kb-board-candidate--hovered",
      );
    }
    this.hoveredBoardIndex = clamped;
    if (clamped >= 0) {
      this.boardCandidateEls[clamped]?.classList.add("kb-board-candidate--hovered");
    }
    this.backdrop.classList.toggle("kb-selection--board-hover", clamped >= 0);
  }

  private handleWindowResize = (): void => {
    this.updateLayout();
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

    const contentRect = this.callbacks.getContentRect();
    if (!contentRect) {
      this.hidePreview();
      this.setHoveredBoardIndex(-1);
      return;
    }

    if (!this.pointerDown) {
      if (this.mode === "board" && this.detectedBoards.length > 0) {
        if (this.isEventInsideHud(event)) {
          this.setHoveredBoardIndex(-1);
          return;
        }
        const pt = this.getRelativePoint(event);
        const normPt = projectCssPointToNormalized(pt.x, pt.y, contentRect);
        this.setHoveredBoardIndex(findHoveredBoardIndex(this.detectedBoards, normPt));
      }
      return;
    }

    const pt = this.getRelativePoint(event);
    const dist = Math.hypot(pt.x - this.dragStart.x, pt.y - this.dragStart.y);
    if (dist > DRAG_THRESHOLD_PX) {
      this.isDragging = true;
    }

    if (this.isDragging) {
      if (this.mode === "board" && this.detectedBoards.length > 0) {
        this.boardCandidatesLayer.hidden = true;
        this.setHoveredBoardIndex(-1);
      }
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
      this.renderPreviewBox({
        x: xMin,
        y: yMin,
        width: Math.max(1, xMax - xMin),
        height: Math.max(1, yMax - yMin),
      });
      this.updateHudGhostState();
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

    if (this.mode === "board") {
      if (!wasDragging) {
        const normPt = projectCssPointToNormalized(pt.x, pt.y, contentRect);
        const hitIdx = findHoveredBoardIndex(this.detectedBoards, normPt);
        if (hitIdx >= 0) {
          const exactBoard = this.detectedBoards[hitIdx]!;
          const scope = this.saveScope;
          this.stop();
          this.callbacks.onBoardCommit?.(exactBoard, scope, { fromDetectedBoard: true });
          return;
        }
        this.boardCandidatesLayer.hidden = this.detectedBoards.length === 0;
        this.hidePreview();
        this.showHint(
          this.detectedBoards.length > 0 ? "Click a board or drag." : "Drag across a board.",
          "warn",
        );
        return;
      }

      const rawRect = projectCssBoxToNormalizedRect(
        this.dragStart.x,
        this.dragStart.y,
        pt.x,
        pt.y,
        contentRect,
      );
      if (
        !rawRect ||
        rawRect.w < MIN_BOARD_DRAG_NORMALIZED ||
        rawRect.h < MIN_BOARD_DRAG_NORMALIZED
      ) {
        this.boardCandidatesLayer.hidden = this.detectedBoards.length === 0;
        this.hidePreview();
        this.showHint("Selection too small. Drag across a board.", "warn");
        return;
      }

      const scope = this.saveScope;
      this.stop();
      this.callbacks.onBoardCommit?.(rawRect, scope);
      return;
    }

    if (!wasDragging) {
      this.hidePreview();
      this.showHint("Drag to draw a mask.", "warn");
      return;
    }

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
    if (!this.canvasDegraded && this.autoCropDrag) {
      const frame = this.callbacks.captureFrame();
      if (frame) {
        finalRect = snapDragRectToEdges(frame, rawRect);
      }
    }

    this.commitRect(finalRect);
  };

  private handlePointerCancel = (): void => {
    this.pointerDown = false;
    this.pointerId = null;
    this.isDragging = false;
    this.updateHudGhostState();
    this.hidePreview();
    if (this.mode === "board") {
      this.boardCandidatesLayer.hidden = this.detectedBoards.length === 0;
      this.setHoveredBoardIndex(-1);
    }
  };

  private handlePointerLeave = (): void => {
    if (!this.pointerDown) {
      this.hidePreview();
      this.setHoveredBoardIndex(-1);
    }
  };
}
