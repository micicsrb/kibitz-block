/**
 * Optional On-Screen Eye Pill quick toggle mounted inside the Shadow DOM overlay.
 * Provides compact Protected (icon-only dark glass) vs. Revealed (Visor Blue tint + scope label)
 * feedback, horizontal collision nudging away from top-right masks, and 2000ms pointer-idle fade.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { clamp } from "../../core/geometry/content-rect.js";
import type { PixelRect, QuickToggleScope } from "../../core/types.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const PILL_HEIGHT_PX = 28;
const PILL_TOP_OFFSET_PX = 54;
const PILL_EDGE_INSET_PX = 14;
const PILL_MASK_GAP_PX = 10;
const MAX_NUDGE_MASK_WIDTH_PX = 80;
const MAX_NUDGE_MASK_WIDTH_FRAC = 0.1;
const MAX_COLLISION_STEPS = 6;
const IDLE_FADE_MS = 2000;

const PROTECTED_LABELS: Readonly<Record<QuickToggleScope, string>> = {
  all: "Show masked regions (All)",
  custom: "Show masked regions (Custom)",
  auto: "Show masked regions (Auto)",
};

const REVEALED_TEXT: Readonly<Record<QuickToggleScope, string>> = {
  all: "Shown",
  custom: "Custom shown",
  auto: "Auto shown",
};

const REVEALED_ARIA_LABEL = "Hide masked regions again";

export interface QuickToggleUpdateOptions {
  enabled: boolean;
  scope: QuickToggleScope;
  revealed: boolean;
  visible: boolean;
  contentRect: PixelRect | null;
  activeMaskCssRects: readonly PixelRect[];
}

export interface QuickToggleCallbacks {
  onToggle: () => void;
}

function createSvgElement(tag: string, attrs: Record<string, string>): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    el.setAttribute(key, value);
  }
  return el;
}

function createEyeOpenIcon(): SVGElement {
  const svg = createSvgElement("svg", {
    width: "14",
    height: "14",
    viewBox: "0 0 16 16",
    "aria-hidden": "true",
    "data-icon": "eye",
  });
  svg.appendChild(
    createSvgElement("path", {
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.5",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      d: "M1.5 8C2.3 6.2 4.7 4 8 4s5.7 2.2 6.5 4c-.8 1.8-3.2 4-6.5 4S2.3 9.8 1.5 8z",
    }),
  );
  svg.appendChild(
    createSvgElement("circle", {
      cx: "8",
      cy: "8",
      r: "2",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.5",
    }),
  );
  return svg;
}

function createEyeOffIcon(): SVGElement {
  const svg = createSvgElement("svg", {
    width: "15",
    height: "15",
    viewBox: "0 0 16 16",
    "aria-hidden": "true",
    "data-icon": "eye-off",
  });
  svg.appendChild(
    createSvgElement("path", {
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.5",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      d: "M2.5 2.5l11 11",
    }),
  );
  svg.appendChild(
    createSvgElement("path", {
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.5",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      d: "M6.6 4.2A6.5 6.5 0 0 1 8 4c3.3 0 5.7 2.2 6.5 4-.4.9-1.1 1.9-2.1 2.7M4.1 5.7C2.9 6.5 2 7.3 1.5 8c.8 1.8 3.2 4 6.5 4 1 0 1.9-.2 2.7-.5",
    }),
  );
  return svg;
}

function isValidPixelRect(rect: PixelRect | null | undefined): rect is PixelRect {
  return (
    rect !== null &&
    rect !== undefined &&
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width > 0 &&
    rect.height > 0
  );
}

function rectsOverlap(
  x: number,
  y: number,
  width: number,
  height: number,
  other: PixelRect,
): boolean {
  return (
    x < other.x + other.width &&
    x + width > other.x &&
    y < other.y + other.height &&
    y + height > other.y
  );
}

export class QuickTogglePill {
  private container: HTMLDivElement;
  private callbacks: QuickToggleCallbacks;
  private button: HTMLButtonElement;
  private eyeOpenSvg: SVGElement;
  private eyeOffSvg: SVGElement;
  private labelEl: HTMLSpanElement;

  private visible = false;
  private hovered = false;
  private focused = false;
  private disposed = false;
  private idleTimer: number | null = null;
  private renderedRevealed: boolean | null = null;

  constructor(container: HTMLDivElement, callbacks: QuickToggleCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.button = document.createElement("button");
    this.button.type = "button";
    this.button.className = "kb-eye-pill kb-eye-pill--icon-only";
    this.button.style.display = "none";

    this.eyeOpenSvg = createEyeOpenIcon();
    this.eyeOffSvg = createEyeOffIcon();
    this.labelEl = document.createElement("span");
    this.labelEl.className = "kb-eye-pill-label";

    this.applyVisualState(false, "all");
    this.container.appendChild(this.button);

    this.button.addEventListener("pointerdown", this.handleSwallow);
    this.button.addEventListener("mousedown", this.handleSwallow);
    this.button.addEventListener("mouseup", this.handleSwallow);
    this.button.addEventListener("click", this.handleClick);
    this.button.addEventListener("pointerenter", this.handlePointerEnter);
    this.button.addEventListener("pointerleave", this.handlePointerLeave);
    this.button.addEventListener("focus", this.handleFocus);
    this.button.addEventListener("blur", this.handleBlur);
  }

  isVisible(): boolean {
    return this.visible;
  }

  update(options: QuickToggleUpdateOptions): void {
    if (this.disposed) return;

    if (!options.enabled || !options.visible) {
      this.hide();
      return;
    }

    const wasVisible = this.visible;
    this.visible = true;
    this.button.style.display = "inline-flex";

    this.applyVisualState(options.revealed, options.scope);
    this.applyPosition(
      options.contentRect,
      options.activeMaskCssRects,
      options.revealed,
      options.scope,
    );

    if (!wasVisible) {
      this.wake();
    }
  }

  notifyPointerActivity(): void {
    if (this.disposed || !this.visible) return;
    this.wake();
  }

  hide(): void {
    this.clearIdleTimer();
    this.visible = false;
    this.hovered = false;
    this.focused = false;
    this.button.style.display = "none";
    this.button.classList.remove("kb-eye-pill--idle");
  }

  dispose(): void {
    this.disposed = true;
    this.hide();
    this.button.removeEventListener("pointerdown", this.handleSwallow);
    this.button.removeEventListener("mousedown", this.handleSwallow);
    this.button.removeEventListener("mouseup", this.handleSwallow);
    this.button.removeEventListener("click", this.handleClick);
    this.button.removeEventListener("pointerenter", this.handlePointerEnter);
    this.button.removeEventListener("pointerleave", this.handlePointerLeave);
    this.button.removeEventListener("focus", this.handleFocus);
    this.button.removeEventListener("blur", this.handleBlur);
    this.button.remove();
  }

  private applyVisualState(revealed: boolean, scope: QuickToggleScope): void {
    this.button.classList.toggle("kb-eye-pill--revealed", revealed);
    this.button.classList.toggle("kb-eye-pill--icon-only", !revealed);
    this.button.setAttribute("aria-pressed", revealed ? "true" : "false");

    const tooltip = revealed ? REVEALED_ARIA_LABEL : PROTECTED_LABELS[scope];
    this.button.setAttribute("aria-label", tooltip);
    this.button.title = tooltip;

    if (this.renderedRevealed !== revealed) {
      this.renderedRevealed = revealed;
      this.eyeOpenSvg.remove();
      this.eyeOffSvg.remove();
      this.labelEl.remove();

      if (revealed) {
        this.button.append(this.eyeOpenSvg as unknown as Node, this.labelEl);
      } else {
        this.button.append(this.eyeOffSvg as unknown as Node);
      }
    }

    if (revealed) {
      this.labelEl.textContent = REVEALED_TEXT[scope];
    } else {
      this.labelEl.textContent = "";
    }
  }

  private measurePillWidth(revealed: boolean, scope: QuickToggleScope): number {
    const measured = this.button.offsetWidth;
    if (Number.isFinite(measured) && measured > 0) {
      return measured;
    }
    if (!revealed) {
      return 33;
    }
    switch (scope) {
      case "custom":
        return 118;
      case "auto":
        return 104;
      default:
        return 74;
    }
  }

  private applyPosition(
    contentRect: PixelRect | null,
    activeMaskCssRects: readonly PixelRect[],
    revealed: boolean,
    scope: QuickToggleScope,
  ): void {
    if (!isValidPixelRect(contentRect)) {
      this.button.style.left = "";
      this.button.style.right = `${PILL_EDGE_INSET_PX}px`;
      this.button.style.top = `${PILL_TOP_OFFSET_PX}px`;
      return;
    }

    const pillWidth = this.measurePillWidth(revealed, scope);
    const pillHeight = PILL_HEIGHT_PX;

    const minTop = contentRect.y;
    const maxTop = Math.max(minTop, contentRect.y + contentRect.height - pillHeight);
    const top = clamp(contentRect.y + PILL_TOP_OFFSET_PX, minTop, maxTop);

    const hasHorizontalPadding = contentRect.width >= pillWidth + PILL_EDGE_INSET_PX * 2;
    const minLeft = hasHorizontalPadding ? contentRect.x + PILL_EDGE_INSET_PX : contentRect.x;
    const maxLeft = hasHorizontalPadding
      ? contentRect.x + contentRect.width - PILL_EDGE_INSET_PX - pillWidth
      : Math.max(contentRect.x, contentRect.x + contentRect.width - pillWidth);

    let left = maxLeft;

    const maxNudgeWidth = Math.min(
      MAX_NUDGE_MASK_WIDTH_PX,
      contentRect.width * MAX_NUDGE_MASK_WIDTH_FRAC,
    );

    for (let step = 0; step < MAX_COLLISION_STEPS; step += 1) {
      let nudged = false;
      for (const mask of activeMaskCssRects) {
        if (!isValidPixelRect(mask)) continue;
        // Only nudge around narrow right-edge bars; keep the pill anchored above wider masks.
        if (mask.width > maxNudgeWidth) continue;
        if (rectsOverlap(left, top, pillWidth, pillHeight, mask)) {
          const candidateLeft = clamp(mask.x - PILL_MASK_GAP_PX - pillWidth, minLeft, maxLeft);
          if (candidateLeft < left) {
            left = candidateLeft;
            nudged = true;
            break;
          }
        }
      }
      if (!nudged) break;
    }

    this.button.style.right = "";
    this.button.style.left = `${Math.round(left)}px`;
    this.button.style.top = `${Math.round(top)}px`;
  }

  private wake(): void {
    this.button.classList.remove("kb-eye-pill--idle");
    this.clearIdleTimer();
    if (!this.hovered && !this.focused && this.visible) {
      this.scheduleIdleFade();
    }
  }

  private scheduleIdleFade(): void {
    this.clearIdleTimer();
    if (!this.visible || this.hovered || this.focused) return;
    this.idleTimer = window.setTimeout(() => {
      this.idleTimer = null;
      if (this.visible && !this.hovered && !this.focused) {
        this.button.classList.add("kb-eye-pill--idle");
      }
    }, IDLE_FADE_MS);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      window.clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private handleSwallow = (event: Event): void => {
    event.stopPropagation();
  };

  private handleClick = (event: MouseEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    if (!this.visible) return;
    this.wake();
    this.callbacks.onToggle();
  };

  private handlePointerEnter = (): void => {
    this.hovered = true;
    this.wake();
  };

  private handlePointerLeave = (): void => {
    this.hovered = false;
    this.scheduleIdleFade();
  };

  private handleFocus = (): void => {
    this.focused = true;
    this.wake();
  };

  private handleBlur = (): void => {
    this.focused = false;
    this.scheduleIdleFade();
  };
}
