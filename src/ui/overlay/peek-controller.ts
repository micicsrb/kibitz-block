/**
 * Peek controller: input-safe remappable hold-hotkey peek (scoped to resolved mask IDs),
 * timed click/graded peek, opt-in hover-to-peek with dwell delay, and Guess-the-Eval interception.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import type { HotkeyPeekAction } from "../../core/geometry/board-proximity.js";
import { createHoldHotkeyListener } from "../../platforms/dom/input-guard.js";

export interface PeekControllerOptions {
  getPeekKey: () => string;
  getPeekDurationMs: () => number;
  getHoverPeekEnabled: () => boolean;
  getHoverPeekDelayMs: () => number;
  isEligible: () => boolean;
  /** Resolve which mask(s) the hold/press hotkey should peek or open Guess-the-Eval on. */
  resolveHotkeyAction: () => HotkeyPeekAction;
  /** Invoked when `resolveHotkeyAction()` returns `{ kind: "guess", maskId }`. */
  onGuessHotkey: (maskId: string) => void;
  onPeekStateChange: (peeking: ReadonlySet<string>) => void;
  /** Optional predicate indicating whether Board Focus is currently active. */
  isBoardFocusActive?: () => boolean;
  /** Optional callback invoked when Board Focus peek state changes. */
  onFocusPeekChange?: (peeking: boolean) => void;
}

export class PeekController {
  private options: PeekControllerOptions;
  private keyHeldIds: ReadonlySet<string> | null = null;
  private focusKeyHeld = false;
  private focusTimedTimer: number | null = null;
  private lastEmittedFocusPeeking = false;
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
        const action = this.options.resolveHotkeyAction();
        if (action.kind === "guess") {
          this.options.onGuessHotkey(action.maskId);
          return true;
        }
        if (action.kind === "peek") {
          const wantsMasks = action.maskIds.length > 0;
          const wantsFocus = action.peekBoardFocus === true;
          if (!wantsMasks && !wantsFocus) {
            return false;
          }
          if (wantsMasks) {
            this.keyHeldIds = new Set(action.maskIds);
            this.emit();
          }
          if (wantsFocus) {
            this.focusKeyHeld = true;
            this.emitFocusPeek();
          }
          return true;
        }
        return false;
      },
      onHoldEnd: () => {
        const hadMasks = this.keyHeldIds !== null;
        const hadFocus = this.focusKeyHeld;
        if (!hadMasks && !hadFocus) return;
        if (hadMasks) {
          this.keyHeldIds = null;
          this.emit();
        }
        if (hadFocus) {
          this.focusKeyHeld = false;
          this.emitFocusPeek();
        }
      },
    });
  }

  isMaskPeeking(maskId: string): boolean {
    return (
      (this.keyHeldIds?.has(maskId) ?? false) ||
      this.timedTimers.has(maskId) ||
      this.hoverActiveIds.has(maskId)
    );
  }

  isFocusPeeking(): boolean {
    const hoverFocus =
      this.hoverActiveIds.size > 0 &&
      (this.options.isBoardFocusActive ? this.options.isBoardFocusActive() : true);
    return this.focusKeyHeld || this.focusTimedTimer !== null || hoverFocus;
  }

  /**
   * Temporarily fade Board Focus surround panels and automatically restore after `durationMs`
   * (defaults to UserSettings.peekDurationMs).
   */
  triggerTimedFocusPeek(durationMs?: number): void {
    if (!this.options.isEligible()) return;

    if (this.focusTimedTimer !== null) {
      window.clearTimeout(this.focusTimedTimer);
      this.focusTimedTimer = null;
    }

    const duration = Math.max(500, durationMs ?? this.options.getPeekDurationMs());
    this.focusTimedTimer = window.setTimeout(() => {
      this.focusTimedTimer = null;
      this.emitFocusPeek();
    }, duration);

    this.emitFocusPeek();
  }

  /**
   * Reveal a single mask and automatically re-hide it after `durationMs`
   * (defaults to UserSettings.peekDurationMs).
   */
  triggerTimedPeek(
    maskId: string,
    durationMs?: number,
    options?: { peekBoardFocus?: boolean },
  ): void {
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

    if (options?.peekBoardFocus) {
      this.triggerTimedFocusPeek(duration);
    }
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
      const wasNonEmpty = this.hoverActiveIds.size > 0;
      if (this.hoverActiveIds.delete(maskId)) {
        this.emit();
        if (wasNonEmpty && this.hoverActiveIds.size === 0) {
          this.emitFocusPeek();
        }
      }
      return;
    }

    if (!this.options.isEligible() || !this.options.getHoverPeekEnabled()) {
      return;
    }

    if (this.hoverActiveIds.has(maskId) || this.hoverDwellTimers.has(maskId)) {
      return;
    }

    const delayMs = Math.max(100, this.options.getHoverPeekDelayMs());
    const timerId = window.setTimeout(() => {
      this.hoverDwellTimers.delete(maskId);
      if (!this.options.isEligible() || !this.options.getHoverPeekEnabled()) {
        return;
      }
      const wasEmpty = this.hoverActiveIds.size === 0;
      this.hoverActiveIds.add(maskId);
      this.emit();
      if (wasEmpty) {
        this.emitFocusPeek();
      }
    }, delayMs);

    this.hoverDwellTimers.set(maskId, timerId);
  }

  reset(): void {
    this.keyHeldIds = null;
    this.focusKeyHeld = false;
    if (this.focusTimedTimer !== null) {
      window.clearTimeout(this.focusTimedTimer);
      this.focusTimedTimer = null;
    }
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
    this.emitFocusPeek();
  }

  dispose(): void {
    this.reset();
    this.disposeHotkey();
  }

  private emit(): void {
    const ids = new Set<string>(this.timedTimers.keys());
    if (this.keyHeldIds) {
      for (const id of this.keyHeldIds) {
        ids.add(id);
      }
    }
    for (const id of this.hoverActiveIds) {
      ids.add(id);
    }
    this.options.onPeekStateChange(ids);
  }

  private emitFocusPeek(): void {
    const next = this.isFocusPeeking();
    if (next === this.lastEmittedFocusPeeking) return;
    this.lastEmittedFocusPeeking = next;
    this.options.onFocusPeekChange?.(next);
  }
}
