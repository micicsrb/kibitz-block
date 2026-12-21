/**
 * Isolated Shadow DOM overlay host mounted inside the host video player container.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

const HOST_ATTR = "data-kibitz-block-host";

const OVERLAY_STYLES = `
:host {
  all: initial;
  display: block;
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  box-sizing: border-box;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  -webkit-font-smoothing: antialiased;
}

*, *::before, *::after {
  box-sizing: border-box;
}

.kb-layer {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.kb-focus-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
  opacity: 0;
  transition: opacity 180ms ease;
}

.kb-focus-layer--visible {
  opacity: 1;
}

@starting-style {
  .kb-focus-layer--visible {
    opacity: 0;
  }
}

.kb-focus-panel {
  position: absolute;
  pointer-events: none;
  margin: 0;
  padding: 0;
  border: 0;
}

.kb-focus-panel--frosted {
  background: rgba(14, 17, 23, 0.90);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
}

.kb-focus-frame {
  position: absolute;
  pointer-events: none;
  box-sizing: border-box;
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.08);
}

.kb-mask {
  position: absolute;
  pointer-events: auto;
  overflow: hidden;
  border: 0;
  margin: 0;
  padding: 0;
  outline: 1px solid transparent;
  outline-offset: -1px;
  user-select: none;
  opacity: 1;
  transition: opacity 160ms ease, outline-color 140ms ease;
}

@starting-style {
  .kb-mask {
    opacity: 0;
  }
}

.kb-mask[data-closing] {
  opacity: 0;
  pointer-events: none;
}

.kb-mask--blur {
  background-color: rgba(18, 22, 31, 0.36);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
}

.kb-mask--near {
  outline-color: rgba(255, 255, 255, 0.36);
  cursor: pointer;
}

.kb-mask--guess-target::after,
.kb-mask--popup-hover::after {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  box-sizing: border-box;
}

.kb-mask--guess-target::after {
  box-shadow: inset 0 0 0 2px #60a5fa;
}

.kb-mask--popup-hover::after {
  box-shadow: inset 0 0 0 2px rgba(96, 165, 250, 0.9);
}

.kb-mask--streamer {
  pointer-events: none !important;
  cursor: default !important;
  outline-color: transparent !important;
}

.kb-mask--peeking {
  opacity: 0;
  pointer-events: none;
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
}

.kb-mask-canvas {
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

/* Guess-the-Eval 5-Step Picker, Graded Inset Border Flash & Non-Color Pill Badge */
.kb-grade-ring {
  --kb-grade-inset: 2px;
  position: absolute;
  pointer-events: none;
  box-sizing: border-box;
  border-radius: 0;
  opacity: 0;
  transition: opacity 180ms ease;
}

.kb-grade-ring--thin {
  --kb-grade-inset: 1px;
}

.kb-grade-ring--visible {
  opacity: 1;
}

.kb-grade-ring--green {
  box-shadow: inset 0 0 0 var(--kb-grade-inset) #22c55e;
}

.kb-grade-ring--amber {
  box-shadow: inset 0 0 0 var(--kb-grade-inset) #f59e0b;
}

.kb-grade-ring--red {
  box-shadow: inset 0 0 0 var(--kb-grade-inset) #dc5b5b;
}

.kb-grade-badge {
  position: absolute;
  pointer-events: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(15, 19, 28, 0.95);
  border: 1px solid rgba(148, 163, 184, 0.34);
  color: #f8fafc;
  font-size: 11px;
  font-weight: 700;
  line-height: 1.25;
  white-space: nowrap;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.48);
  opacity: 0;
  transition: opacity 180ms ease;
}

.kb-grade-badge--visible {
  opacity: 1;
}

.kb-grade-badge--green {
  border-color: rgba(34, 197, 94, 0.72);
  color: #86efac;
}

.kb-grade-badge--amber {
  border-color: rgba(245, 158, 11, 0.72);
  color: #fcd34d;
}

.kb-grade-badge--red {
  border-color: rgba(220, 91, 91, 0.78);
  color: #fca5a5;
}

.kb-guess-picker {
  position: absolute;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border-radius: 9px;
  background: rgba(15, 19, 28, 0.96);
  color: #f1f5f9;
  color-scheme: only dark;
  border: 1px solid rgba(148, 163, 184, 0.3);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.52);
  pointer-events: auto;
  user-select: none;
  min-width: 196px;
}

.kb-guess-picker[hidden] {
  display: none;
}

.kb-guess-picker:focus {
  outline: none;
}

.kb-guess-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: #cbd5e1;
  font-weight: 600;
}

.kb-guess-close {
  appearance: none;
  border: 0;
  background: transparent;
  color: #94a3b8;
  font: inherit;
  font-size: 14px;
  line-height: 1;
  min-width: 24px;
  min-height: 24px;
  border-radius: 5px;
  cursor: pointer;
}

.kb-guess-close:hover,
.kb-guess-close:focus-visible {
  color: #ffffff;
  background: rgba(148, 163, 184, 0.2);
}

.kb-guess-buttons {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 5px;
}

.kb-guess-btn {
  appearance: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
  min-width: 34px;
  min-height: 36px;
  padding: 4px 3px;
  border-radius: 6px;
  border: 1px solid rgba(148, 163, 184, 0.28);
  background: #1a2130;
  color: #f8fafc;
  font: inherit;
  cursor: pointer;
  transition: background-color 110ms ease, border-color 110ms ease;
}

.kb-guess-btn:hover {
  background: #2563eb;
  border-color: #60a5fa;
  color: #ffffff;
}

.kb-guess-sym {
  font-size: 13px;
  font-weight: 700;
  line-height: 1.1;
}

.kb-glyph-flip {
  display: inline-block;
  transform: translateY(0.14em) scaleY(-1);
  line-height: 1;
}

.kb-guess-key {
  font-size: 10px;
  color: #94a3b8;
  line-height: 1;
}

.kb-guess-btn:hover .kb-guess-key {
  color: #dbeafe;
}

/* Selection Mode Overlay */
.kb-selection {
  position: absolute;
  inset: 0;
  pointer-events: auto;
  cursor: crosshair;
  background: rgba(8, 12, 20, 0.16);
  user-select: none;
}

.kb-selection[hidden] {
  display: none;
}

.kb-preview-box {
  position: absolute;
  pointer-events: none;
  border-radius: 2px;
  display: none;
}

.kb-preview-box--snap {
  display: block;
  border: 2px solid #60a5fa;
  background: rgba(96, 165, 250, 0.22);
  box-shadow: 0 0 0 1px rgba(15, 23, 42, 0.7);
}

.kb-preview-box--drag {
  display: block;
  border: 2px dashed #60a5fa;
  background: rgba(96, 165, 250, 0.18);
  box-shadow: 0 0 0 1px rgba(15, 23, 42, 0.7);
}

/* Stationary Bottom-Center Draggable Selection Pill (wraps gracefully on narrow players) */
.kb-hud {
  position: absolute;
  bottom: 68px;
  left: 50%;
  transform: translateX(-50%);
  display: inline-flex;
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  gap: 5px 6px;
  min-height: 34px;
  max-width: calc(100% - 16px);
  padding: 4px 6px;
  border-radius: 18px;
  background: rgba(15, 19, 28, 0.95);
  color: #f1f5f9;
  color-scheme: only dark;
  border: 1px solid rgba(148, 163, 184, 0.3);
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.48);
  pointer-events: auto;
  cursor: default;
  font-size: 11.5px;
  line-height: 1;
  opacity: 0.78;
  transition: opacity 150ms ease;
}

.kb-hud:hover,
.kb-hud:focus-within,
.kb-hud--dragging {
  opacity: 1;
}

.kb-hud--dragging {
  cursor: grabbing;
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.62);
}

.kb-hud--ghost {
  opacity: 0.15;
  pointer-events: none;
}

.kb-hud-grip {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 24px;
  min-width: 18px;
  padding: 0 2px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: #94a3b8;
  font: inherit;
  font-size: 12px;
  letter-spacing: -1px;
  cursor: grab;
  user-select: none;
  touch-action: none;
}

.kb-hud-grip:hover {
  color: #e2e8f0;
  background: rgba(148, 163, 184, 0.14);
}

.kb-hud--dragging .kb-hud-grip {
  cursor: grabbing;
  color: #f8fafc;
}

.kb-hud-controls {
  display: inline-flex;
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  gap: 5px;
}

.kb-hud-controls[hidden] {
  display: none;
}

.kb-hud-chip {
  font-size: 11.5px;
  font-weight: 600;
  color: #e2e8f0;
  padding: 0 2px;
  white-space: nowrap;
}

.kb-hud-chip[hidden] {
  display: none;
}

.kb-hud-collapse {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 24px;
  min-width: 24px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: #94a3b8;
  font: inherit;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
}

.kb-hud-collapse:hover {
  color: #f8fafc;
  background: rgba(148, 163, 184, 0.16);
}

.kb-hud-collapse[hidden],
.kb-hud-group[hidden],
.kb-hud-toggle-btn[hidden] {
  display: none;
}

.kb-hud-tag {
  font-size: 10.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: #93c5fd;
  background: rgba(59, 130, 246, 0.18);
  border: 1px solid rgba(59, 130, 246, 0.35);
  padding: 3px 7px;
  border-radius: 999px;
  white-space: nowrap;
}

.kb-hud-tag[hidden] {
  display: none;
}

.kb-hud-group {
  display: inline-flex;
  align-items: center;
  height: 24px;
  border-radius: 999px;
  background: #0f131c;
  padding: 2px;
  border: 1px solid rgba(148, 163, 184, 0.22);
}

.kb-hud-seg-btn {
  appearance: none;
  border: 0;
  background: transparent;
  color: #94a3b8;
  font: inherit;
  font-size: 11px;
  font-weight: 550;
  height: 20px;
  padding: 0 7px;
  border-radius: 999px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 110ms ease, color 110ms ease;
}

.kb-hud-seg-btn:not(:disabled):not([aria-pressed="true"]):hover {
  color: #e2e8f0;
  background: rgba(148, 163, 184, 0.14);
}

.kb-hud-seg-btn[aria-pressed="true"] {
  background: #2563eb;
  color: #ffffff;
}

.kb-hud-seg-btn:disabled {
  opacity: 0.38;
  cursor: not-allowed;
}

.kb-hud-toggle-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid rgba(148, 163, 184, 0.24);
  background: #0f131c;
  color: #94a3b8;
  font: inherit;
  font-size: 11px;
  font-weight: 550;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 110ms ease, border-color 110ms ease, color 110ms ease;
}

.kb-hud-toggle-btn::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: rgba(148, 163, 184, 0.48);
  flex-shrink: 0;
}

.kb-hud-toggle-btn:not(:disabled):not([aria-pressed="true"]):hover {
  color: #e2e8f0;
  background: rgba(148, 163, 184, 0.14);
}

.kb-hud-toggle-btn[aria-pressed="true"] {
  background: #2563eb;
  border-color: #60a5fa;
  color: #ffffff;
}

.kb-hud-toggle-btn[aria-pressed="true"]::before {
  background: #ffffff;
}

.kb-hud-toggle-btn:disabled {
  opacity: 0.38;
  cursor: not-allowed;
}

.kb-hud-cancel {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 24px;
  min-width: 34px;
  padding: 0 8px;
  border: 1px solid rgba(148, 163, 184, 0.3);
  background: rgba(30, 41, 59, 0.78);
  color: #e2e8f0;
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  border-radius: 999px;
  cursor: pointer;
  white-space: nowrap;
}

.kb-hud-cancel:hover {
  background: rgba(51, 65, 85, 0.95);
}

.kb-hud-hint {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 6px);
  transform: translateX(-50%);
  padding: 4px 10px;
  border-radius: 999px;
  background: rgba(15, 19, 28, 0.94);
  border: 1px solid rgba(245, 158, 11, 0.42);
  color: #fcd34d;
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  pointer-events: none;
  display: none;
}

.kb-hud--hint-below .kb-hud-hint {
  bottom: auto;
  top: calc(100% + 6px);
}

.kb-hud-hint--info {
  border-color: rgba(148, 163, 184, 0.32);
  color: #cbd5e1;
}

.kb-hud-hint--visible {
  display: block;
}

/* First-Run Toast Region & Popover */
.kb-toast-region {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.kb-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}

.kb-toast {
  position: fixed;
  inset: auto;
  margin: 0;
  display: none;
  align-items: center;
  gap: 10px;
  max-width: min(360px, calc(100vw - 24px));
  padding: 8px 12px;
  border-radius: 8px;
  background: rgba(18, 22, 31, 0.94);
  color: #f1f5f9;
  color-scheme: only dark;
  border: 1px solid rgba(148, 163, 184, 0.28);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 12.5px;
  line-height: 1.35;
  pointer-events: auto;
  opacity: 0;
  transform: translate(-50%, -6px);
  transition: opacity 180ms ease, transform 180ms ease, display 180ms ease, overlay 180ms ease;
  transition-behavior: allow-discrete;
}

.kb-toast:is(:popover-open, .kb-toast--open) {
  display: flex;
  opacity: 1;
  transform: translate(-50%, 0);
}

@starting-style {
  .kb-toast:is(:popover-open, .kb-toast--open) {
    opacity: 0;
    transform: translate(-50%, -6px);
  }
}

.kb-toast-close {
  appearance: none;
  border: 0;
  background: transparent;
  color: #94a3b8;
  font: inherit;
  font-size: 14px;
  line-height: 1;
  min-width: 24px;
  min-height: 24px;
  border-radius: 4px;
  cursor: pointer;
}

.kb-toast-close:hover,
.kb-toast-close:focus-visible {
  color: #ffffff;
  background: rgba(148, 163, 184, 0.2);
}

.kb-hud-grip:focus-visible,
.kb-hud-collapse:focus-visible,
.kb-hud-seg-btn:focus-visible,
.kb-hud-toggle-btn:focus-visible,
.kb-hud-cancel:focus-visible,
.kb-toast-close:focus-visible,
.kb-guess-btn:focus-visible,
.kb-guess-close:focus-visible {
  outline: 2px solid #60a5fa;
  outline-offset: 1px;
}

@media (prefers-reduced-motion: reduce) {
  .kb-focus-layer,
  .kb-mask,
  .kb-hud,
  .kb-hud-toggle-btn,
  .kb-toast,
  .kb-grade-ring,
  .kb-grade-badge,
  .kb-guess-btn {
    transition: none;
  }
}
`;

export class ShadowOverlayHost {
  readonly hostElement: HTMLDivElement;
  readonly shadowRoot: ShadowRoot;
  readonly focusContainer: HTMLDivElement;
  readonly maskContainer: HTMLDivElement;
  readonly guessContainer: HTMLDivElement;
  readonly selectionContainer: HTMLDivElement;
  readonly toastContainer: HTMLDivElement;
  private mountedParent: HTMLElement | null = null;
  private elevated = false;

  constructor() {
    this.hostElement = document.createElement("div");
    this.hostElement.setAttribute(HOST_ATTR, "true");
    this.applyHostStyle(false);

    this.shadowRoot = this.hostElement.attachShadow({ mode: "open" });

    const styleEl = document.createElement("style");
    styleEl.textContent = OVERLAY_STYLES;
    this.shadowRoot.appendChild(styleEl);

    this.focusContainer = document.createElement("div");
    this.focusContainer.className = "kb-layer kb-focus-host";
    this.focusContainer.style.pointerEvents = "none";
    this.shadowRoot.appendChild(this.focusContainer);

    this.maskContainer = document.createElement("div");
    this.maskContainer.className = "kb-layer";
    this.shadowRoot.appendChild(this.maskContainer);

    this.guessContainer = document.createElement("div");
    this.guessContainer.className = "kb-layer";
    this.shadowRoot.appendChild(this.guessContainer);

    this.selectionContainer = document.createElement("div");
    this.selectionContainer.className = "kb-layer";
    this.shadowRoot.appendChild(this.selectionContainer);

    this.toastContainer = document.createElement("div");
    this.toastContainer.className = "kb-toast-region";
    this.toastContainer.setAttribute("role", "region");
    this.toastContainer.setAttribute("aria-label", "KibitzBlock notifications");
    this.shadowRoot.appendChild(this.toastContainer);
  }

  mount(parent: HTMLElement): void {
    if (this.mountedParent === parent && this.hostElement.parentElement === parent) {
      return;
    }

    const existing = parent.querySelectorAll(`:scope > [${HOST_ATTR}="true"]`);
    for (const node of existing) {
      if (node !== this.hostElement) {
        node.remove();
      }
    }

    parent.appendChild(this.hostElement);
    this.mountedParent = parent;
  }

  unmount(): void {
    if (this.hostElement.parentElement) {
      this.hostElement.remove();
    }
    this.mountedParent = null;
  }

  isMounted(): boolean {
    return this.mountedParent !== null && this.hostElement.isConnected;
  }

  getMountedParent(): HTMLElement | null {
    return this.mountedParent;
  }

  setVisible(visible: boolean): void {
    this.hostElement.style.display = visible ? "block" : "none";
  }

  isVisible(): boolean {
    return this.hostElement.style.display !== "none";
  }

  setSelectionActive(active: boolean): void {
    this.setElevated(active);
  }

  setElevated(active: boolean): void {
    this.elevated = active;
    this.applyHostStyle(this.elevated);
  }

  private applyHostStyle(elevated: boolean): void {
    const s = this.hostElement.style;
    s.position = "absolute";
    s.inset = "0";
    s.width = "100%";
    s.height = "100%";
    s.pointerEvents = "none";
    s.overflow = "hidden";
    s.boxSizing = "border-box";
    // Keep normal masks below YouTube bottom controls (~60) and above video (~10),
    // raising above controls only during active Selection Mode or open Guess-the-Eval picker.
    s.zIndex = elevated ? "100" : "20";
  }
}
