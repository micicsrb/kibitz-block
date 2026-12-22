/**
 * Compact Shadow DOM 5-step Guess-the-Eval picker (`+-`, `±`, `=`, `∓`, `-+`)
 * and transient green/amber/red grade outline flash.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { EVAL_SYMBOLS, type EvalOutlineTone } from "../../core/sampling/eval-grader.js";
import type { EvalSymbol, PixelRect } from "../../core/types.js";
import { getDeepActiveElement, shouldIgnoreKeyboardEvent } from "../../platforms/dom/input-guard.js";

const SYMBOL_ACCESSIBLE_LABELS: Readonly<Record<EvalSymbol, string>> = {
  "+-": "White winning",
  "±": "White better",
  "=": "Equal",
  "∓": "Black better",
  "-+": "Black winning",
};

const TONE_ARIA_LABELS: Readonly<Record<Exclude<EvalOutlineTone, "neutral">, string>> = {
  green: "Exact match",
  amber: "Close guess",
  red: "Off target",
};

function renderEvalSymbol(target: HTMLElement, symbol: EvalSymbol): void {
  if (symbol === "∓") {
    target.textContent = "";
    const flipped = document.createElement("span");
    flipped.className = "kb-glyph-flip";
    flipped.setAttribute("aria-hidden", "true");
    flipped.textContent = "±";
    target.appendChild(flipped);
    return;
  }
  target.textContent = symbol;
}

export interface GuessPickerCallbacks {
  onPick: (maskId: string, guess: EvalSymbol) => void;
  onClose: () => void;
}

export class GuessEvalPicker {
  private container: HTMLDivElement;
  private callbacks: GuessPickerCallbacks;
  private pickerEl: HTMLDivElement;
  private closeBtn: HTMLButtonElement;
  private gradeRingEl: HTMLDivElement;
  private ratingButtons: HTMLButtonElement[] = [];
  private activeMaskId: string | null = null;
  private previouslyFocused: HTMLElement | null = null;
  private ringTimer: number | null = null;

  constructor(container: HTMLDivElement, callbacks: GuessPickerCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.gradeRingEl = document.createElement("div");
    this.gradeRingEl.className = "kb-grade-ring";
    this.gradeRingEl.setAttribute("role", "status");
    this.gradeRingEl.setAttribute("aria-live", "polite");
    this.container.appendChild(this.gradeRingEl);

    this.pickerEl = document.createElement("div");
    this.pickerEl.className = "kb-guess-picker";
    this.pickerEl.tabIndex = -1;
    this.pickerEl.setAttribute("role", "dialog");
    this.pickerEl.setAttribute("aria-label", "Guess the evaluation");
    this.pickerEl.hidden = true;

    const header = document.createElement("div");
    header.className = "kb-guess-header";

    const title = document.createElement("span");
    title.textContent = "Guess the eval";

    this.closeBtn = document.createElement("button");
    this.closeBtn.type = "button";
    this.closeBtn.className = "kb-guess-close";
    this.closeBtn.setAttribute("aria-label", "Cancel Guess the Eval");
    this.closeBtn.textContent = "×";
    this.closeBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.close();
    });

    header.append(title, this.closeBtn);

    const buttonsRow = document.createElement("div");
    buttonsRow.className = "kb-guess-buttons";

    EVAL_SYMBOLS.forEach((symbol, index) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "kb-guess-btn";
      const label = SYMBOL_ACCESSIBLE_LABELS[symbol];
      btn.setAttribute("aria-label", label);
      btn.title = label;

      const symSpan = document.createElement("span");
      symSpan.className = "kb-guess-sym";
      renderEvalSymbol(symSpan, symbol);

      const keySpan = document.createElement("span");
      keySpan.className = "kb-guess-key";
      keySpan.textContent = String(index + 1);

      btn.append(symSpan, keySpan);
      btn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.submitGuess(symbol);
      });
      this.ratingButtons.push(btn);
      buttonsRow.appendChild(btn);
    });

    this.pickerEl.append(header, buttonsRow);
    this.container.appendChild(this.pickerEl);

    // Prevent host video player click-to-pause when interacting with the picker.
    const swallow = (event: Event): void => {
      event.stopPropagation();
    };
    this.pickerEl.addEventListener("pointerdown", swallow);
    this.pickerEl.addEventListener("mousedown", swallow);
    this.pickerEl.addEventListener("mouseup", swallow);
    this.pickerEl.addEventListener("click", swallow);
  }

  isOpen(): boolean {
    return this.activeMaskId !== null;
  }

  open(
    maskId: string,
    anchorRect: PixelRect | null,
    options?: {
      anchorPoint?: { x: number; y: number } | null;
      contentRect?: PixelRect | null;
    },
  ): void {
    const activeBefore = getDeepActiveElement(document);
    if (
      activeBefore instanceof HTMLElement &&
      !this.pickerEl.contains(activeBefore) &&
      activeBefore !== this.pickerEl
    ) {
      this.previouslyFocused = activeBefore;
    }

    this.activeMaskId = maskId;
    this.pickerEl.hidden = false;
    const pt = options?.anchorPoint ?? null;
    const contentRect = options?.contentRect ?? null;
    if (pt && this.positionNearCursor(pt, contentRect)) {
      // Anchored cleanly near cursor inside content bounds.
    } else {
      this.positionBeside(anchorRect, contentRect);
    }

    window.addEventListener("keydown", this.handleKeyDown, { capture: true });
    window.addEventListener("pointerdown", this.handleOutsidePointerDown, { capture: true });

    // Focus the picker container itself so all 5 buttons stay visually neutral on open
    // while 1-5, ArrowLeft/ArrowRight, Tab, and Esc remain immediately usable.
    this.pickerEl.focus({ preventScroll: true });
  }

  close(): void {
    if (this.activeMaskId === null) return;
    this.activeMaskId = null;
    this.pickerEl.hidden = true;
    window.removeEventListener("keydown", this.handleKeyDown, { capture: true });
    window.removeEventListener("pointerdown", this.handleOutsidePointerDown, { capture: true });
    this.restorePriorFocus();
    this.callbacks.onClose();
  }

  /**
   * Flash a bold 3px graded outline + subtle glow directly on the revealed eval bar
   * (2px on ultra-thin < 10px bars) with zero floating badge obstruction over the board.
   * Skipped for "neutral".
   */
  flashGradeOutline(
    rect: PixelRect | null,
    tone: EvalOutlineTone,
    durationMs = 1200,
    actualBucket?: EvalSymbol,
  ): void {
    this.clearGradeOutline();
    if (!rect || tone === "neutral") return;

    const s = this.gradeRingEl.style;
    s.left = `${rect.x}px`;
    s.top = `${rect.y}px`;
    s.width = `${rect.width}px`;
    s.height = `${rect.height}px`;

    const isThin = Math.min(rect.width, rect.height) < 10;
    this.gradeRingEl.className = isThin
      ? `kb-grade-ring kb-grade-ring--thin kb-grade-ring--${tone} kb-grade-ring--visible`
      : `kb-grade-ring kb-grade-ring--${tone} kb-grade-ring--visible`;
    this.gradeRingEl.setAttribute(
      "aria-label",
      actualBucket ? `${TONE_ARIA_LABELS[tone]}: ${actualBucket}` : TONE_ARIA_LABELS[tone],
    );

    this.ringTimer = window.setTimeout(() => {
      this.ringTimer = null;
      this.gradeRingEl.classList.remove("kb-grade-ring--visible");
    }, Math.min(durationMs, 1500));
  }

  clearGradeOutline(): void {
    if (this.ringTimer !== null) {
      window.clearTimeout(this.ringTimer);
      this.ringTimer = null;
    }
    this.gradeRingEl.className = "kb-grade-ring";
    this.gradeRingEl.removeAttribute?.("aria-label");
  }

  dispose(): void {
    this.close();
    this.clearGradeOutline();
    this.pickerEl.remove();
    this.gradeRingEl.remove();
  }

  private restorePriorFocus(): void {
    const target = this.previouslyFocused;
    this.previouslyFocused = null;
    if (target && target.isConnected && typeof target.focus === "function") {
      try {
        target.focus({ preventScroll: true });
      } catch {
        // Ignore if host element is no longer focusable.
      }
    }
  }

  private submitGuess(symbol: EvalSymbol): void {
    const maskId = this.activeMaskId;
    if (!maskId) return;
    this.activeMaskId = null;
    this.pickerEl.hidden = true;
    window.removeEventListener("keydown", this.handleKeyDown, { capture: true });
    window.removeEventListener("pointerdown", this.handleOutsidePointerDown, { capture: true });
    this.restorePriorFocus();
    this.callbacks.onPick(maskId, symbol);
  }

  private resolveClampBounds(contentRect: PixelRect | null): PixelRect {
    if (
      contentRect &&
      Number.isFinite(contentRect.x) &&
      Number.isFinite(contentRect.y) &&
      Number.isFinite(contentRect.width) &&
      Number.isFinite(contentRect.height) &&
      contentRect.width > 0 &&
      contentRect.height > 0
    ) {
      return contentRect;
    }
    const hostRect = this.container.getBoundingClientRect();
    return {
      x: 0,
      y: 0,
      width: hostRect.width || 640,
      height: hostRect.height || 360,
    };
  }

  private positionNearCursor(point: { x: number; y: number }, contentRect: PixelRect | null): boolean {
    const bounds = this.resolveClampBounds(contentRect);
    if (
      !Number.isFinite(point.x) ||
      !Number.isFinite(point.y) ||
      point.x < bounds.x ||
      point.y < bounds.y ||
      point.x > bounds.x + bounds.width ||
      point.y > bounds.y + bounds.height
    ) {
      return false;
    }

    const pickerW = this.pickerEl.offsetWidth || 248;
    const pickerH = this.pickerEl.offsetHeight || 90;
    const margin = 10;
    const effMarginX = Math.min(margin, Math.max(0, (bounds.width - pickerW) / 2));
    const effMarginY = Math.min(margin, Math.max(0, (bounds.height - pickerH) / 2));
    const bottomClearance = Math.min(68, Math.max(effMarginY, bounds.height - pickerH - effMarginY));
    const offset = 14;

    const minLeft = bounds.x + effMarginX;
    const maxLeft = Math.max(minLeft, bounds.x + bounds.width - pickerW - effMarginX);
    const minTop = bounds.y + effMarginY;
    const maxTop = Math.max(minTop, bounds.y + bounds.height - pickerH - bottomClearance);

    // Offset slightly right/below the cursor so it does not sit directly under the pointer;
    // flip left or above when approaching the player edges or bottom controls.
    let left = point.x + offset;
    if (left > maxLeft) {
      left = point.x - pickerW - offset;
    }
    left = Math.max(minLeft, Math.min(maxLeft, left));

    let top = point.y + offset;
    if (top > maxTop) {
      top = point.y - pickerH - offset;
    }
    top = Math.max(minTop, Math.min(maxTop, top));

    this.pickerEl.style.left = `${Math.round(left)}px`;
    this.pickerEl.style.top = `${Math.round(top)}px`;
    return true;
  }

  private positionBeside(anchor: PixelRect | null, contentRect: PixelRect | null): void {
    const bounds = this.resolveClampBounds(contentRect);
    const pickerW = this.pickerEl.offsetWidth || 248;
    const pickerH = this.pickerEl.offsetHeight || 90;
    const margin = 10;
    const effMarginX = Math.min(margin, Math.max(0, (bounds.width - pickerW) / 2));
    const effMarginY = Math.min(margin, Math.max(0, (bounds.height - pickerH) / 2));
    const bottomClearance = Math.min(68, Math.max(effMarginY, bounds.height - pickerH - effMarginY));
    const minLeft = bounds.x + effMarginX;
    const maxLeft = Math.max(minLeft, bounds.x + bounds.width - pickerW - effMarginX);
    const minTop = bounds.y + effMarginY;
    const maxTop = Math.max(minTop, bounds.y + bounds.height - pickerH - bottomClearance);

    if (!anchor) {
      const centeredLeft = bounds.x + (bounds.width - pickerW) / 2;
      const centeredTop = bounds.y + (bounds.height - pickerH) / 2;
      this.pickerEl.style.left = `${Math.round(Math.max(minLeft, Math.min(maxLeft, centeredLeft)))}px`;
      this.pickerEl.style.top = `${Math.round(Math.max(minTop, Math.min(maxTop, centeredTop)))}px`;
      return;
    }

    // Prefer placing right of the eval bar; fall back to left if insufficient space.
    const rightSpace = bounds.x + bounds.width - (anchor.x + anchor.width + margin);
    let left =
      rightSpace >= pickerW + effMarginX
        ? anchor.x + anchor.width + margin
        : anchor.x - pickerW - margin;
    left = Math.max(minLeft, Math.min(maxLeft, left));

    let top = anchor.y + (anchor.height - pickerH) / 2;
    top = Math.max(minTop, Math.min(maxTop, top));

    this.pickerEl.style.left = `${Math.round(left)}px`;
    this.pickerEl.style.top = `${Math.round(top)}px`;
  }

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (this.activeMaskId === null) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.close();
      return;
    }

    if (event.key === "Tab") {
      const focusables: HTMLElement[] = [this.closeBtn, ...this.ratingButtons];
      if (focusables.length > 0) {
        event.preventDefault();
        event.stopPropagation();
        const root = this.pickerEl.getRootNode();
        const activeEl =
          root instanceof ShadowRoot ? root.activeElement : document.activeElement;
        const currentIdx = focusables.indexOf(activeEl as HTMLElement);
        const len = focusables.length;
        const nextIdx = event.shiftKey
          ? currentIdx <= 0
            ? len - 1
            : currentIdx - 1
          : currentIdx === -1 || currentIdx >= len - 1
            ? 0
            : currentIdx + 1;
        focusables[nextIdx]?.focus({ preventScroll: true });
      }
      return;
    }

    if (shouldIgnoreKeyboardEvent(event)) return;

    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      if (this.ratingButtons.length > 0) {
        event.preventDefault();
        event.stopPropagation();
        const root = this.pickerEl.getRootNode();
        const activeEl =
          root instanceof ShadowRoot ? root.activeElement : document.activeElement;
        const currentIdx = this.ratingButtons.indexOf(activeEl as HTMLButtonElement);
        const len = this.ratingButtons.length;
        const nextIdx =
          currentIdx === -1
            ? event.key === "ArrowRight"
              ? 0
              : len - 1
            : (currentIdx + (event.key === "ArrowRight" ? 1 : -1) + len) % len;
        this.ratingButtons[nextIdx]?.focus({ preventScroll: true });
      }
      return;
    }

    const digit = Number(event.key);
    if (Number.isInteger(digit) && digit >= 1 && digit <= 5) {
      const symbol = EVAL_SYMBOLS[digit - 1];
      if (symbol) {
        event.preventDefault();
        event.stopPropagation();
        this.submitGuess(symbol);
      }
    }
  };

  private handleOutsidePointerDown = (event: PointerEvent): void => {
    if (this.activeMaskId === null) return;
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    if (path.includes(this.pickerEl)) return;
    this.close();
  };
}
