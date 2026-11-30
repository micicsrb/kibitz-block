/**
 * Peek controller: input-safe remappable hold-hotkey peek, timed click/graded peek,
 * opt-in hover-to-peek with dwell delay, and Guess-the-Eval hotkey interception.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { createHoldHotkeyListener } from "../../platforms/dom/input-guard.js";

export interface PeekControllerOptions {
  getPeekKey: () => string;
  getPeekDurationMs: () => number;
  getHoverPeekEnabled: () => boolean;
  getHoverPeekDelayMs: () => number;
  isEligible: () => boolean;
  /** Optional hook: return true to open Guess-the-Eval instead of immediate hold-unmask. */
  shouldInterceptHotkeyForGuess?: () => boolean;
  onGuessHotkey?: () => void;
  onPeekStateChange: (peeking: ReadonlySet<string> | "all") => void;
}

export class PeekController {
  private options: PeekControllerOptions;
  private keyHeld = false;
  private timedTimers = new Map<string, number>();
  private hoverDwellTimers = new Map<string, number>();
  private hoverActiveIds = new Set<string>();
  private disposeHotkey: () => void;

  constructor(options: PeekControllerOptions) {
    this.options = options;
    this.disposeHotkey = createHoldHotkeyListener({
      getKey: () => this.options.getPeekKey(),
      isActive: () => this.options.isEligible(),
      onHoldStart: () => {
        if (this.options.shouldInterceptHotkeyForGuess?.()) {
          this.options.onGuessHotkey?.();
          return;
        }
        this.keyHeld = true;
        this.emit();
      },
      onHoldEnd: () => {
        if (!this.keyHeld) return;
        this.keyHeld = false;
        this.emit();
      },
    });
  }

  isMaskPeeking(maskId: string): boolean {
    return this.keyHeld || this.timedTimers.has(maskId) || this.hoverActiveIds.has(maskId);
  }

  /**
   * Reveal a single mask and automatically re-hide it after `durationMs`
   * (defaults to UserSettings.peekDurationMs).
   */
  triggerTimedPeek(maskId: string, durationMs?: number): void {
    if (!this.options.isEligible()) return;

    const existing = this.timedTimers.get(maskId);
    if (existing !== undefined) {
      window.clearTimeout(existing);
    }

    const duration = Math.max(500, durationMs ?? this.options.getPeekDurationMs());
    const timerId = window.setTimeout(() => {
      this.timedTimers.delete(maskId);
      this.emit();
    }, duration);

    this.timedTimers.set(maskId, timerId);
    this.emit();
  }

  /**
   * Convenience alias for default click-to-peek duration.
   */
  triggerClickPeek(maskId: string): void {
    this.triggerTimedPeek(maskId);
  }

  /**
   * Handle opt-in hover-to-peek with customizable dwell delay.
   */
  setHoveringMask(maskId: string, hovering: boolean): void {
    if (!hovering) {
      const pending = this.hoverDwellTimers.get(maskId);
      if (pending !== undefined) {
        window.clearTimeout(pending);
        this.hoverDwellTimers.delete(maskId);
      }
      if (this.hoverActiveIds.delete(maskId)) {
        this.emit();
      }
      return;
    }

    if (!this.options.isEligible() || !this.options.getHoverPeekEnabled()) {
      return;
    }

    if (this.hoverActiveIds.has(maskId) || this.hoverDwellTimers.has(maskId)) {
      return;
    }

    const delayMs = Math.max(50, this.options.getHoverPeekDelayMs());
    const timerId = window.setTimeout(() => {
      this.hoverDwellTimers.delete(maskId);
      if (!this.options.isEligible() || !this.options.getHoverPeekEnabled()) {
        return;
      }
      this.hoverActiveIds.add(maskId);
      this.emit();
    }, delayMs);

    this.hoverDwellTimers.set(maskId, timerId);
  }

  reset(): void {
    this.keyHeld = false;
    for (const timerId of this.timedTimers.values()) {
      window.clearTimeout(timerId);
    }
    this.timedTimers.clear();
    for (const timerId of this.hoverDwellTimers.values()) {
      window.clearTimeout(timerId);
    }
    this.hoverDwellTimers.clear();
    this.hoverActiveIds.clear();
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
    const ids = new Set<string>(this.timedTimers.keys());
    for (const id of this.hoverActiveIds) {
      ids.add(id);
    }
    this.options.onPeekStateChange(ids);
  }
}
