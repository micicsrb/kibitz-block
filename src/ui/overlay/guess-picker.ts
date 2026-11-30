/**
 * Compact Shadow DOM 5-step Guess-the-Eval picker (`+-`, `±`, `=`, `∓`, `-+`)
 * and transient green/amber/red grade outline flash.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { EVAL_SYMBOLS, type EvalOutlineTone } from "../../core/sampling/eval-grader.js";
import type { EvalSymbol, PixelRect } from "../../core/types.js";
import { shouldIgnoreKeyboardEvent } from "../../platforms/dom/input-guard.js";

const SYMBOL_ACCESSIBLE_LABELS: Readonly<Record<EvalSymbol, string>> = {
  "+-": "1: White winning (+-)",
  "±": "2: White better (±)",
  "=": "3: Equal (=)",
  "∓": "4: Black better (∓)",
  "-+": "5: Black winning (-+)",
};

export interface GuessPickerCallbacks {
  onPick: (maskId: string, guess: EvalSymbol) => void;
  onClose: () => void;
}

export class GuessEvalPicker {
  private container: HTMLDivElement;
  private callbacks: GuessPickerCallbacks;
  private pickerEl: HTMLDivElement;
  private gradeRingEl: HTMLDivElement;
  private ratingButtons: HTMLButtonElement[] = [];
  private activeMaskId: string | null = null;
  private ringTimer: number | null = null;

  constructor(container: HTMLDivElement, callbacks: GuessPickerCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.gradeRingEl = document.createElement("div");
    this.gradeRingEl.className = "kb-grade-ring";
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
    title.textContent = "Guess eval (1–5)";

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "kb-guess-close";
    closeBtn.setAttribute("aria-label", "Cancel Guess the Eval");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.close();
    });

    header.append(title, closeBtn);

    const buttonsRow = document.createElement("div");
    buttonsRow.className = "kb-guess-buttons";

    EVAL_SYMBOLS.forEach((symbol, index) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "kb-guess-btn";
      btn.setAttribute("aria-label", SYMBOL_ACCESSIBLE_LABELS[symbol]);

      const symSpan = document.createElement("span");
      symSpan.className = "kb-guess-sym";
      symSpan.textContent = symbol;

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
    options?: { anchorPoint?: { x: number; y: number } | null },
  ): void {
    this.activeMaskId = maskId;
    this.pickerEl.hidden = false;
    const pt = options?.anchorPoint ?? null;
    if (pt && this.positionNearCursor(pt)) {
      // Anchored cleanly near cursor inside player bounds.
    } else {
      this.positionBeside(anchorRect);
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
    this.callbacks.onClose();
  }

  /**
   * Flash a green/amber/red outline around the revealed eval bar (skipped for "neutral").
   */
  flashGradeOutline(rect: PixelRect | null, tone: EvalOutlineTone, durationMs = 1200): void {
    this.clearGradeOutline();
    if (!rect || tone === "neutral") return;

    const s = this.gradeRingEl.style;
    s.left = `${rect.x - 2}px`;
    s.top = `${rect.y - 2}px`;
    s.width = `${rect.width + 4}px`;
    s.height = `${rect.height + 4}px`;

    this.gradeRingEl.className = `kb-grade-ring kb-grade-ring--${tone} kb-grade-ring--visible`;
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
  }

  dispose(): void {
    this.close();
    this.clearGradeOutline();
    this.pickerEl.remove();
    this.gradeRingEl.remove();
  }

  private submitGuess(symbol: EvalSymbol): void {
    const maskId = this.activeMaskId;
    if (!maskId) return;
    this.activeMaskId = null;
    this.pickerEl.hidden = true;
    window.removeEventListener("keydown", this.handleKeyDown, { capture: true });
    window.removeEventListener("pointerdown", this.handleOutsidePointerDown, { capture: true });
    this.callbacks.onPick(maskId, symbol);
  }

  private positionNearCursor(point: { x: number; y: number }): boolean {
    const hostRect = this.container.getBoundingClientRect();
    const hostW = hostRect.width || 640;
    const hostH = hostRect.height || 360;
    if (
      !Number.isFinite(point.x) ||
      !Number.isFinite(point.y) ||
      point.x < 0 ||
      point.y < 0 ||
      point.x > hostW ||
      point.y > hostH
    ) {
      return false;
    }

    const pickerW = this.pickerEl.offsetWidth || 212;
    const pickerH = this.pickerEl.offsetHeight || 74;
    const margin = 10;
    const bottomClearance = Math.min(68, Math.max(margin, hostH - pickerH - margin));
    const offset = 14;

    const maxLeft = Math.max(margin, hostW - pickerW - margin);
    const maxTop = Math.max(margin, hostH - pickerH - bottomClearance);

    // Offset slightly right/below the cursor so it does not sit directly under the pointer;
    // flip left or above when approaching the player edges or bottom controls.
    let left = point.x + offset;
    if (left > maxLeft) {
      left = point.x - pickerW - offset;
    }
    left = Math.max(margin, Math.min(maxLeft, left));

    let top = point.y + offset;
    if (top > maxTop) {
      top = point.y - pickerH - offset;
    }
    top = Math.max(margin, Math.min(maxTop, top));

    this.pickerEl.style.left = `${Math.round(left)}px`;
    this.pickerEl.style.top = `${Math.round(top)}px`;
    return true;
  }

  private positionBeside(anchor: PixelRect | null): void {
    const hostRect = this.container.getBoundingClientRect();
    const hostW = hostRect.width || 640;
    const hostH = hostRect.height || 360;
    const pickerW = this.pickerEl.offsetWidth || 212;
    const pickerH = this.pickerEl.offsetHeight || 74;
    const margin = 10;

    if (!anchor) {
      this.pickerEl.style.left = `${Math.max(margin, (hostW - pickerW) / 2)}px`;
      this.pickerEl.style.top = `${Math.max(margin, (hostH - pickerH) / 2)}px`;
      return;
    }

    // Prefer placing right of the eval bar; fall back to left if insufficient space.
    const rightSpace = hostW - (anchor.x + anchor.width + margin);
    let left =
      rightSpace >= pickerW + margin
        ? anchor.x + anchor.width + margin
        : anchor.x - pickerW - margin;
    left = Math.max(margin, Math.min(hostW - pickerW - margin, left));

    let top = anchor.y + (anchor.height - pickerH) / 2;
    top = Math.max(margin, Math.min(hostH - pickerH - margin, top));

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
