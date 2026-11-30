/**
 * Peek controller: input-safe hold-E peek & click-to-peek with auto-rehide timer.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { createHoldHotkeyListener } from "../../platforms/dom/input-guard.js";

export interface PeekControllerOptions {
  getPeekKey: () => string;
  getPeekDurationMs: () => number;
  isEligible: () => boolean;
  onPeekStateChange: (peeking: ReadonlySet<string> | "all") => void;
}

export class PeekController {
  private options: PeekControllerOptions;
  private keyHeld = false;
  private clickTimers = new Map<string, number>();
  private disposeHotkey: () => void;

  constructor(options: PeekControllerOptions) {
    this.options = options;
    this.disposeHotkey = createHoldHotkeyListener({
      getKey: () => this.options.getPeekKey(),
      isActive: () => this.options.isEligible(),
      onHoldStart: () => {
        this.keyHeld = true;
        this.emit();
      },
      onHoldEnd: () => {
        this.keyHeld = false;
        this.emit();
      },
    });
  }

  /**
   * Reveal a single clicked mask and automatically re-hide it after peekDurationMs (default 3000 ms).
   */
  triggerClickPeek(maskId: string): void {
    if (!this.options.isEligible()) return;

    const existing = this.clickTimers.get(maskId);
    if (existing !== undefined) {
      window.clearTimeout(existing);
    }

    const duration = Math.max(500, this.options.getPeekDurationMs());
    const timerId = window.setTimeout(() => {
      this.clickTimers.delete(maskId);
      this.emit();
    }, duration);

    this.clickTimers.set(maskId, timerId);
    this.emit();
  }

  reset(): void {
    this.keyHeld = false;
    for (const timerId of this.clickTimers.values()) {
      window.clearTimeout(timerId);
    }
    this.clickTimers.clear();
    this.emit();
  }

  dispose(): void {
    this.reset();
    this.disposeHotkey();
  }

  private emit(): void {
    if (this.keyHeld) {
      this.options.onPeekStateChange("all");
      return;
    }
    this.options.onPeekStateChange(new Set(this.clickTimers.keys()));
  }
}
