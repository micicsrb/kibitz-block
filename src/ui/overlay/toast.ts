/**
 * Subtle, dismissible 3-second first-run toast inside Shadow DOM using popover="manual",
 * focus-aware auto-dismiss pause, and accessible announcements.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

export const FIRST_RUN_TOAST_MESSAGE = "Eval hidden — hold E or click bar to peek";
const DEFAULT_TOAST_DURATION_MS = 3000;

interface DocumentWithAriaNotify extends Document {
  ariaNotify?: (announcement: string) => void;
}

export class FirstRunToast {
  private region: HTMLDivElement;
  private liveRegion: HTMLDivElement;
  private toastEl: HTMLDivElement;
  private textEl: HTMLSpanElement;
  private closeBtn: HTMLButtonElement;
  private dismissTimer: number | null = null;
  private isOpen = false;
  private isHovered = false;
  private isFocused = false;
  private durationMs = DEFAULT_TOAST_DURATION_MS;

  constructor(region: HTMLDivElement) {
    this.region = region;

    // Pre-populated hidden live region fallback for browsers without document.ariaNotify().
    this.liveRegion = document.createElement("div");
    this.liveRegion.className = "kb-sr-only";
    this.liveRegion.setAttribute("aria-live", "polite");
    this.liveRegion.setAttribute("aria-atomic", "true");
    this.region.appendChild(this.liveRegion);

    this.toastEl = document.createElement("div");
    this.toastEl.id = "kb-first-run-toast";
    this.toastEl.className = "kb-toast";
    this.toastEl.setAttribute("popover", "manual");

    this.textEl = document.createElement("span");
    this.textEl.className = "kb-toast-text";

    this.closeBtn = document.createElement("button");
    this.closeBtn.type = "button";
    this.closeBtn.className = "kb-toast-close";
    this.closeBtn.setAttribute("popovertarget", this.toastEl.id);
    this.closeBtn.setAttribute("popovertargetaction", "hide");
    this.closeBtn.setAttribute("aria-label", "Dismiss notification");
    this.closeBtn.textContent = "×";

    this.toastEl.append(this.textEl, this.closeBtn);
    this.region.appendChild(this.toastEl);

    this.closeBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      this.hide();
    });

    this.toastEl.addEventListener("pointerenter", () => {
      this.isHovered = true;
      this.clearTimer();
    });
    this.toastEl.addEventListener("pointerleave", () => {
      this.isHovered = false;
      if (this.isOpen && !this.isFocused) {
        this.scheduleDismiss(1200);
      }
    });
    this.toastEl.addEventListener("focusin", () => {
      this.isFocused = true;
      this.clearTimer();
    });
    this.toastEl.addEventListener("focusout", () => {
      this.isFocused = false;
      if (this.isOpen && !this.isHovered) {
        this.scheduleDismiss(1200);
      }
    });
  }

  /**
   * Show the toast positioned over the top-center of the player host element (clamped to viewport).
   */
  show(
    anchorHost: HTMLElement,
    message = FIRST_RUN_TOAST_MESSAGE,
    durationMs = DEFAULT_TOAST_DURATION_MS,
  ): void {
    this.durationMs = durationMs;
    this.textEl.textContent = message;
    this.positionOverHost(anchorHost);

    this.isOpen = true;
    this.openPopover();
    this.announce(message);
    this.scheduleDismiss(this.durationMs);
  }

  hide(): void {
    this.clearTimer();
    if (!this.isOpen) return;
    this.isOpen = false;
    this.closePopover();
  }

  dispose(): void {
    this.hide();
    this.toastEl.remove();
    this.liveRegion.remove();
  }

  private positionOverHost(host: HTMLElement): void {
    const rect = host.getBoundingClientRect();
    const centerX = Math.max(
      140,
      Math.min(window.innerWidth - 140, rect.left + rect.width / 2),
    );
    const topY = Math.max(12, Math.min(window.innerHeight - 64, rect.top + 14));
    this.toastEl.style.left = `${centerX}px`;
    this.toastEl.style.top = `${topY}px`;
  }

  private openPopover(): void {
    if (typeof this.toastEl.showPopover === "function") {
      try {
        if (!this.toastEl.matches(":popover-open")) {
          this.toastEl.showPopover();
        }
        return;
      } catch {
        // Fall through to CSS fallback class if host is detached or popover unavailable.
      }
    }
    this.toastEl.classList.add("kb-toast--open");
  }

  private closePopover(): void {
    this.toastEl.classList.remove("kb-toast--open");
    if (typeof this.toastEl.hidePopover === "function") {
      try {
        if (this.toastEl.matches(":popover-open")) {
          this.toastEl.hidePopover();
        }
      } catch {
        // Ignore if already closed.
      }
    }
  }

  private announce(message: string): void {
    const doc = document as DocumentWithAriaNotify;
    if (typeof doc.ariaNotify === "function") {
      try {
        doc.ariaNotify(message);
        return;
      } catch {
        // Fallback to live region below.
      }
    }
    this.liveRegion.textContent = "";
    window.requestAnimationFrame(() => {
      this.liveRegion.textContent = message;
    });
  }

  private scheduleDismiss(delayMs: number): void {
    this.clearTimer();
    this.dismissTimer = window.setTimeout(() => {
      this.dismissTimer = null;
      // Pause auto-dismiss if keyboard focus or pointer hover is on the toast.
      if (this.isFocused || this.isHovered) {
        return;
      }
      this.hide();
    }, delayMs);
  }

  private clearTimer(): void {
    if (this.dismissTimer !== null) {
      window.clearTimeout(this.dismissTimer);
      this.dismissTimer = null;
    }
  }
}
