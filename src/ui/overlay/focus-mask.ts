/**
 * Board Focus Mode overlay: renders 4 non-overlapping click-through surround panels
 * strictly inside the rendered video content rect around the active chessboard cutout.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { clamp, projectNormalizedRectToCss } from "../../core/geometry/content-rect.js";
import type { BoardFocusStyle, NormalizedRect, PixelRect } from "../../core/types.js";

const DEFAULT_BOARD_FOCUS_COLOR = "#12151c";
const OPAQUE_HEX_RE = /^#[0-9a-f]{6}$/i;
const FADE_HIDE_DELAY_MS = 200;

type FocusPanelSide = "top" | "bottom" | "left" | "right";
const PANEL_SIDES: readonly FocusPanelSide[] = ["top", "bottom", "left", "right"];

export interface FocusMaskConfig {
  enabled: boolean;
  style: BoardFocusStyle;
  color: string;
}

function sanitizeBoardFocusColor(color: unknown): string {
  if (typeof color !== "string") return DEFAULT_BOARD_FOCUS_COLOR;
  const trimmed = color.trim();
  return OPAQUE_HEX_RE.test(trimmed) ? trimmed.toLowerCase() : DEFAULT_BOARD_FOCUS_COLOR;
}

function isValidNormalizedRect(rect: NormalizedRect | null): rect is NormalizedRect {
  return (
    rect !== null &&
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.w) &&
    Number.isFinite(rect.h) &&
    rect.w > 0 &&
    rect.h > 0
  );
}

function isValidPixelRect(rect: PixelRect | null): rect is PixelRect {
  return (
    rect !== null &&
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width > 0 &&
    rect.height > 0
  );
}

export class FocusMaskLayer {
  private container: HTMLDivElement;
  private root: HTMLDivElement;
  private panels: Record<FocusPanelSide, HTMLDivElement>;
  private frameEl: HTMLDivElement;

  private config: FocusMaskConfig = {
    enabled: false,
    style: "solid",
    color: DEFAULT_BOARD_FOCUS_COLOR,
  };
  private contentRect: PixelRect | null = null;
  private boardRect: NormalizedRect | null = null;
  private suppressed = false;
  private peeking = false;
  private hideTimer: number | null = null;

  constructor(container: HTMLDivElement) {
    this.container = container;

    this.root = document.createElement("div");
    this.root.className = "kb-focus-layer";
    this.root.setAttribute("aria-hidden", "true");
    this.root.style.pointerEvents = "none";
    this.root.style.display = "none";

    const createPanel = (side: FocusPanelSide): HTMLDivElement => {
      const panel = document.createElement("div");
      panel.className = "kb-focus-panel";
      panel.dataset.focusPanel = side;
      panel.setAttribute("data-focus-panel", side);
      panel.style.pointerEvents = "none";
      panel.style.display = "none";
      return panel;
    };

    this.panels = {
      top: createPanel("top"),
      bottom: createPanel("bottom"),
      left: createPanel("left"),
      right: createPanel("right"),
    };

    this.frameEl = document.createElement("div");
    this.frameEl.className = "kb-focus-frame";
    this.frameEl.style.pointerEvents = "none";
    this.frameEl.style.display = "none";

    for (const side of PANEL_SIDES) {
      this.root.appendChild(this.panels[side]);
    }
    this.root.appendChild(this.frameEl);
    this.container.appendChild(this.root);

    this.applyStyle();
  }

  setConfig(config: FocusMaskConfig): void {
    this.config = {
      enabled: Boolean(config.enabled),
      style: config.style === "frosted" ? "frosted" : "solid",
      color: sanitizeBoardFocusColor(config.color),
    };
    this.applyStyle();
    this.syncVisibility(false);
  }

  updateContentRect(contentRect: PixelRect | null): void {
    this.contentRect = isValidPixelRect(contentRect) ? contentRect : null;
    if (this.contentRect === null) {
      this.syncVisibility(true);
      return;
    }
    if (this.isVisible()) {
      this.applyGeometry();
    }
    this.syncVisibility(false);
  }

  setBoardRect(boardRect: NormalizedRect | null): void {
    this.boardRect = isValidNormalizedRect(boardRect) ? boardRect : null;
    if (this.isVisible()) {
      this.applyGeometry();
    }
    this.syncVisibility(false);
  }

  setSuppressed(suppressed: boolean): void {
    const next = Boolean(suppressed);
    if (this.suppressed === next) return;
    this.suppressed = next;
    this.syncVisibility(false);
  }

  setPeeking(peeking: boolean): void {
    const next = Boolean(peeking);
    if (this.peeking === next) return;
    this.peeking = next;
    this.syncVisibility(false);
  }

  isActive(): boolean {
    return this.config.enabled && this.contentRect !== null && this.boardRect !== null;
  }

  isVisible(): boolean {
    return this.isActive() && !this.suppressed && !this.peeking;
  }

  clear(): void {
    this.boardRect = null;
    this.hideImmediately();
  }

  dispose(): void {
    this.clearHideTimer();
    this.boardRect = null;
    this.contentRect = null;
    this.hideImmediately();
    this.root.remove();
  }

  private applyStyle(): void {
    const isFrosted = this.config.style === "frosted";
    const solidColor = sanitizeBoardFocusColor(this.config.color);

    for (const side of PANEL_SIDES) {
      const panel = this.panels[side];
      const style = panel.style as unknown as Record<string, string>;
      panel.style.pointerEvents = "none";

      if (isFrosted) {
        panel.classList.add("kb-focus-panel--frosted");
        panel.style.backgroundColor = "";
        style.backdropFilter = "";
        style.webkitBackdropFilter = "";
      } else {
        panel.classList.remove("kb-focus-panel--frosted");
        panel.style.backgroundColor = solidColor;
        style.backdropFilter = "";
        style.webkitBackdropFilter = "";
      }
    }
  }

  private applyGeometry(): void {
    if (!this.contentRect || !this.boardRect) return;

    const cx = this.contentRect.x;
    const cy = this.contentRect.y;
    const cw = Math.max(0, this.contentRect.width);
    const ch = Math.max(0, this.contentRect.height);
    const cRight = cx + cw;
    const cBottom = cy + ch;

    const projected = projectNormalizedRectToCss(this.boardRect, this.contentRect);
    const bx = clamp(projected.x, cx, cRight);
    const by = clamp(projected.y, cy, cBottom);
    const bx2 = clamp(projected.x + projected.width, bx, cRight);
    const by2 = clamp(projected.y + projected.height, by, cBottom);
    const bw = Math.max(0, bx2 - bx);
    const bh = Math.max(0, by2 - by);

    const topH = Math.max(0, by - cy);
    const bottomH = Math.max(0, cBottom - by2);
    const leftW = Math.max(0, bx - cx);
    const rightW = Math.max(0, cRight - bx2);

    this.setPanelBox(this.panels.top, cx, cy, cw, topH);
    this.setPanelBox(this.panels.bottom, cx, by2, cw, bottomH);
    this.setPanelBox(this.panels.left, cx, by, leftW, bh);
    this.setPanelBox(this.panels.right, bx2, by, rightW, bh);

    const fs = this.frameEl.style;
    fs.pointerEvents = "none";
    fs.left = `${bx}px`;
    fs.top = `${by}px`;
    fs.width = `${bw}px`;
    fs.height = `${bh}px`;
    fs.display = bw > 0 && bh > 0 ? "block" : "none";
  }

  private setPanelBox(
    panel: HTMLDivElement,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void {
    const s = panel.style;
    s.pointerEvents = "none";
    s.left = `${x}px`;
    s.top = `${y}px`;
    s.width = `${width}px`;
    s.height = `${height}px`;
    s.display = width > 0 && height > 0 ? "block" : "none";
  }

  private syncVisibility(immediateHide: boolean): void {
    if (this.isVisible()) {
      this.clearHideTimer();
      this.applyGeometry();
      this.root.style.pointerEvents = "none";
      this.root.style.display = "block";
      this.root.classList.add("kb-focus-layer--visible");
      return;
    }

    // Scene-cut fail-safe: immediately transition to opacity 0 so frames never black out.
    this.root.classList.remove("kb-focus-layer--visible");

    if (immediateHide || this.contentRect === null || this.root.style.display === "none") {
      this.hideImmediately();
      return;
    }

    if (this.hideTimer === null) {
      this.hideTimer = window.setTimeout(() => {
        this.hideTimer = null;
        if (!this.isVisible()) {
          this.setElementsDisplayNone();
        }
      }, FADE_HIDE_DELAY_MS);
    }
  }

  private hideImmediately(): void {
    this.clearHideTimer();
    this.root.classList.remove("kb-focus-layer--visible");
    this.setElementsDisplayNone();
  }

  private setElementsDisplayNone(): void {
    this.root.style.display = "none";
    for (const side of PANEL_SIDES) {
      this.panels[side].style.display = "none";
    }
    this.frameEl.style.display = "none";
  }

  private clearHideTimer(): void {
    if (this.hideTimer !== null) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  }
}
