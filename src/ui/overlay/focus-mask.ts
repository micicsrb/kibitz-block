/**
 * Board Focus Mode overlay: frames the active chessboard cutout strictly inside
 * the rendered video content rect using 4 click-through surround panels for Solid
 * Matte and a single CSS-masked backdrop layer for Frosted Dark.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { clamp, projectNormalizedRectToCss } from "../../core/geometry/content-rect.js";
import type { BoardFocusStyle, NormalizedRect, PixelRect } from "../../core/types.js";
import { isMaskSubsumedByBoardFocus } from "./mask-layer.js";

const DEFAULT_BOARD_FOCUS_COLOR = "#12151c";
const OPAQUE_HEX_RE = /^#[0-9a-f]{6}$/i;
const FADE_HIDE_DELAY_MS = 110;
const FROSTED_UNDERLAY_PAD_PX = 2;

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
  private evalUnderlays: HTMLDivElement[] = [];
  private panels: Record<FocusPanelSide, HTMLDivElement>;
  private frostedBackdrop: HTMLDivElement;
  private frameEl: HTMLDivElement;

  private config: FocusMaskConfig = {
    enabled: false,
    style: "solid",
    color: DEFAULT_BOARD_FOCUS_COLOR,
  };
  private contentRect: PixelRect | null = null;
  private boardRect: NormalizedRect | null = null;
  private evalUnderlayRects: NormalizedRect[] = [];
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

    this.frostedBackdrop = document.createElement("div");
    this.frostedBackdrop.className = "kb-focus-frosted-backdrop";
    this.frostedBackdrop.style.pointerEvents = "none";
    this.frostedBackdrop.style.display = "none";

    this.frameEl = document.createElement("div");
    this.frameEl.className = "kb-focus-frame";
    this.frameEl.style.pointerEvents = "none";
    this.frameEl.style.display = "none";

    for (const side of PANEL_SIDES) {
      this.root.appendChild(this.panels[side]);
    }
    this.root.appendChild(this.frostedBackdrop);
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

  setEvalUnderlayRects(rects: readonly NormalizedRect[]): void {
    this.evalUnderlayRects = rects
      .filter((rect) => isValidNormalizedRect(rect))
      .map((rect) => ({ x: rect.x, y: rect.y, w: rect.w, h: rect.h }));
    if (this.isVisible()) {
      this.applyEvalUnderlays();
    } else if (this.config.style !== "frosted" || this.evalUnderlayRects.length === 0) {
      this.clearEvalUnderlayNodes();
    }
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
    this.evalUnderlayRects = [];
    this.clearEvalUnderlayNodes();
    this.hideImmediately();
    this.root.remove();
  }

  private applyStyle(): void {
    const isFrosted = this.config.style === "frosted";
    const solidColor = sanitizeBoardFocusColor(this.config.color);

    for (const side of PANEL_SIDES) {
      const panel = this.panels[side];
      panel.style.pointerEvents = "none";
      if (isFrosted) {
        panel.style.backgroundColor = "";
        panel.style.display = "none";
      } else {
        panel.style.backgroundColor = solidColor;
      }
    }

    if (!isFrosted) {
      this.clearFrostedBackdropMask();
      this.frostedBackdrop.style.display = "none";
      this.clearEvalUnderlayNodes();
    } else if (this.isVisible()) {
      this.applyEvalUnderlays();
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

    if (this.config.style === "frosted") {
      for (const side of PANEL_SIDES) {
        this.panels[side].style.display = "none";
      }

      const fx = Math.round(cx);
      const fy = Math.round(cy);
      const fx2 = Math.round(cRight);
      const fy2 = Math.round(cBottom);
      const fw = Math.max(0, fx2 - fx);
      const fh = Math.max(0, fy2 - fy);

      const rx = clamp(Math.round(bx) - fx, 0, fw);
      const ry = clamp(Math.round(by) - fy, 0, fh);
      const rx2 = clamp(Math.round(bx2) - fx, rx, fw);
      const ry2 = clamp(Math.round(by2) - fy, ry, fh);
      const rbw = Math.max(0, rx2 - rx);
      const rbh = Math.max(0, ry2 - ry);

      const bs = this.frostedBackdrop.style;
      const rawStyle = bs as unknown as Record<string, string>;
      bs.pointerEvents = "none";
      bs.left = `${fx}px`;
      bs.top = `${fy}px`;
      bs.width = `${fw}px`;
      bs.height = `${fh}px`;
      if (fw > 0 && fh > 0) {
        const maskPosition = `0 0, ${rx}px ${ry}px`;
        const maskSize = `100% 100%, ${rbw}px ${rbh}px`;
        bs.maskPosition = maskPosition;
        bs.maskSize = maskSize;
        rawStyle.webkitMaskPosition = maskPosition;
        rawStyle.webkitMaskSize = maskSize;
        bs.display = "block";
      } else {
        this.clearFrostedBackdropMask();
        bs.display = "none";
      }

      const fs = this.frameEl.style;
      fs.pointerEvents = "none";
      fs.left = `${fx + rx}px`;
      fs.top = `${fy + ry}px`;
      fs.width = `${rbw}px`;
      fs.height = `${rbh}px`;
      fs.display = rbw > 0 && rbh > 0 ? "block" : "none";

      this.applyEvalUnderlays();
      return;
    }

    this.clearFrostedBackdropMask();
    this.frostedBackdrop.style.display = "none";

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

    this.clearEvalUnderlayNodes();
  }

  private clearFrostedBackdropMask(): void {
    const bs = this.frostedBackdrop.style;
    const rawStyle = bs as unknown as Record<string, string>;
    bs.maskPosition = "";
    bs.maskSize = "";
    rawStyle.webkitMaskPosition = "";
    rawStyle.webkitMaskSize = "";
  }

  private clearEvalUnderlayNodes(): void {
    for (const node of this.evalUnderlays) {
      node.remove();
    }
    this.evalUnderlays = [];
  }

  /**
   * In Frosted Dark mode, render opaque #0e1117 underlay blocker divs BEFORE the
   * .kb-focus-frosted-backdrop element inside .kb-focus-layer so white/black eval bar
   * pixels never enter the blur(18px) kernel. Each underlay pads 2px on edges away from
   * boardRect and clamps strictly outside the integer-rounded board cutout so it never
   * enters the chessboard region.
   */
  private applyEvalUnderlays(): void {
    if (
      this.config.style !== "frosted" ||
      !this.contentRect ||
      !this.boardRect ||
      this.evalUnderlayRects.length === 0
    ) {
      this.clearEvalUnderlayNodes();
      return;
    }

    const cx = Math.round(this.contentRect.x);
    const cy = Math.round(this.contentRect.y);
    const cRight = Math.round(this.contentRect.x + Math.max(0, this.contentRect.width));
    const cBottom = Math.round(this.contentRect.y + Math.max(0, this.contentRect.height));

    const boardCss = projectNormalizedRectToCss(this.boardRect, this.contentRect);
    const bx = clamp(Math.round(boardCss.x), cx, cRight);
    const by = clamp(Math.round(boardCss.y), cy, cBottom);
    const bx2 = clamp(Math.round(boardCss.x + boardCss.width), bx, cRight);
    const by2 = clamp(Math.round(boardCss.y + boardCss.height), by, cBottom);

    const boxes: PixelRect[] = [];
    for (const rect of this.evalUnderlayRects) {
      if (!isMaskSubsumedByBoardFocus(rect, this.boardRect)) continue;
      const box = this.computeClampedUnderlayBox(rect, cx, cy, cRight, cBottom, bx, by, bx2, by2);
      if (box) {
        boxes.push(box);
      }
    }

    while (this.evalUnderlays.length > boxes.length) {
      const removed = this.evalUnderlays.pop();
      removed?.remove();
    }

    for (let i = 0; i < boxes.length; i++) {
      let el = this.evalUnderlays[i];
      if (!el) {
        el = document.createElement("div");
        el.className = "kb-focus-eval-underlay";
        el.style.pointerEvents = "none";
        this.root.insertBefore(el, this.panels.top);
        this.evalUnderlays.push(el);
      }
      const box = boxes[i]!;
      const s = el.style;
      s.pointerEvents = "none";
      s.left = `${box.x}px`;
      s.top = `${box.y}px`;
      s.width = `${box.width}px`;
      s.height = `${box.height}px`;
      s.display = "block";
    }
  }

  private computeClampedUnderlayBox(
    rect: NormalizedRect,
    cx: number,
    cy: number,
    cRight: number,
    cBottom: number,
    bx: number,
    by: number,
    bx2: number,
    by2: number,
  ): PixelRect | null {
    if (!this.contentRect) return null;
    const m = projectNormalizedRectToCss(rect, this.contentRect);
    const mx1 = m.x;
    const my1 = m.y;
    const mx2 = m.x + m.width;
    const my2 = m.y + m.height;

    const leftExtent = Math.max(0, bx - mx1);
    const rightExtent = Math.max(0, mx2 - bx2);
    const topExtent = Math.max(0, by - my1);
    const bottomExtent = Math.max(0, my2 - by2);
    const maxExtent = Math.max(leftExtent, rightExtent, topExtent, bottomExtent);
    if (maxExtent <= 0) return null;

    let uLeft: number;
    let uRight: number;
    let uTop: number;
    let uBottom: number;

    if (leftExtent === maxExtent) {
      // Mask lies to the left of boardRect: pad left/top/bottom by 2px, clamp right strictly <= bx.
      uLeft = clamp(mx1 - FROSTED_UNDERLAY_PAD_PX, cx, bx);
      uRight = clamp(mx2 + FROSTED_UNDERLAY_PAD_PX, uLeft, bx);
      uTop = clamp(my1 - FROSTED_UNDERLAY_PAD_PX, cy, cBottom);
      uBottom = clamp(my2 + FROSTED_UNDERLAY_PAD_PX, uTop, cBottom);
    } else if (rightExtent === maxExtent) {
      // Mask lies to the right of boardRect: clamp left strictly >= bx2, pad right/top/bottom by 2px.
      uLeft = clamp(mx1 - FROSTED_UNDERLAY_PAD_PX, bx2, cRight);
      uRight = clamp(mx2 + FROSTED_UNDERLAY_PAD_PX, uLeft, cRight);
      uTop = clamp(my1 - FROSTED_UNDERLAY_PAD_PX, cy, cBottom);
      uBottom = clamp(my2 + FROSTED_UNDERLAY_PAD_PX, uTop, cBottom);
    } else if (topExtent === maxExtent) {
      // Mask lies above boardRect: pad top/left/right by 2px, clamp bottom strictly <= by.
      uLeft = clamp(mx1 - FROSTED_UNDERLAY_PAD_PX, cx, cRight);
      uRight = clamp(mx2 + FROSTED_UNDERLAY_PAD_PX, uLeft, cRight);
      uTop = clamp(my1 - FROSTED_UNDERLAY_PAD_PX, cy, by);
      uBottom = clamp(my2 + FROSTED_UNDERLAY_PAD_PX, uTop, by);
    } else {
      // Mask lies below boardRect: clamp top strictly >= by2, pad bottom/left/right by 2px.
      uLeft = clamp(mx1 - FROSTED_UNDERLAY_PAD_PX, cx, cRight);
      uRight = clamp(mx2 + FROSTED_UNDERLAY_PAD_PX, uLeft, cRight);
      uTop = clamp(my1 - FROSTED_UNDERLAY_PAD_PX, by2, cBottom);
      uBottom = clamp(my2 + FROSTED_UNDERLAY_PAD_PX, uTop, cBottom);
    }

    const width = uRight - uLeft;
    const height = uBottom - uTop;
    if (width <= 0 || height <= 0) return null;
    return { x: uLeft, y: uTop, width, height };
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
    for (const underlay of this.evalUnderlays) {
      underlay.style.display = "none";
    }
    for (const side of PANEL_SIDES) {
      this.panels[side].style.display = "none";
    }
    this.frostedBackdrop.style.display = "none";
    this.frameEl.style.display = "none";
  }

  private clearHideTimer(): void {
    if (this.hideTimer !== null) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  }
}
