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
  color-scheme: only dark;

  /* Surfaces (4-step luminance elevation) */
  --kb-bg: #0f131b;
  --kb-surface: #151a24;
  --kb-surface-elevated: #1c2331;
  --kb-surface-hover: #242d3e;
  --kb-track: #0b0e15;

  /* Hairlines & Borders */
  --kb-border-subtle: rgba(148, 163, 184, 0.10);
  --kb-border: rgba(148, 163, 184, 0.16);
  --kb-border-strong: rgba(148, 163, 184, 0.26);

  /* Text */
  --kb-text: #eef2f7;
  --kb-text-secondary: #9aa6ba;
  --kb-text-muted: #69758a;

  /* Brand Accent (Visor Blue) */
  --kb-accent: #3b82f6;
  --kb-accent-hover: #2563eb;
  --kb-accent-soft: rgba(59, 130, 246, 0.16);
  --kb-accent-border: rgba(59, 130, 246, 0.45);
  --kb-focus: #60a5fa;

  /* Semantic Status */
  --kb-ok: #22c55e;
  --kb-ok-text: #86efac;
  --kb-warn: #f59e0b;
  --kb-warn-bg: rgba(245, 158, 11, 0.12);
  --kb-warn-border: rgba(245, 158, 11, 0.34);
  --kb-warn-text: #fcd34d;
  --kb-danger: #ef4444;
  --kb-danger-bg: rgba(239, 68, 68, 0.14);
  --kb-danger-border: rgba(239, 68, 68, 0.34);
  --kb-danger-text: #fca5a5;
  --kb-dormant: #64748b;

  /* Overlay Glass & Shadows */
  --kb-hud-bg: rgba(15, 19, 27, 0.94);
  --kb-pill-bg: rgba(15, 19, 27, 0.80);
  --kb-hud-border: rgba(255, 255, 255, 0.14);
  --kb-hud-shadow: 0 8px 24px rgba(0, 0, 0, 0.52);

  /* Typography */
  --kb-font-sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  --kb-font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;

  /* Radii */
  --kb-radius-sm: 5px;
  --kb-radius-md: 7px;
  --kb-radius-lg: 10px;
  --kb-radius-pill: 999px;

  font-family: var(--kb-font-sans);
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
  transition: opacity 90ms ease-out;
}

.kb-focus-layer--visible {
  opacity: 1;
  transition: opacity 120ms ease-out;
}

@starting-style {
  .kb-focus-layer--visible {
    opacity: 0;
  }
}

.kb-focus-eval-underlay {
  position: absolute;
  pointer-events: none;
  margin: 0;
  padding: 0;
  border: 0;
  background: #0e1117;
}

.kb-focus-panel {
  position: absolute;
  pointer-events: none;
  margin: 0;
  padding: 0;
  border: 0;
}

.kb-focus-frosted-backdrop {
  position: absolute;
  pointer-events: none;
  margin: 0;
  padding: 0;
  border: 0;
  background: rgba(14, 17, 23, 0.90);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  transform: translateZ(0);
  mask-image: linear-gradient(#fff, #fff), linear-gradient(#fff, #fff);
  mask-repeat: no-repeat;
  mask-composite: exclude;
  -webkit-mask-image: linear-gradient(#fff, #fff), linear-gradient(#fff, #fff);
  -webkit-mask-repeat: no-repeat;
  -webkit-mask-composite: xor;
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

.kb-mask--focus-subsumed {
  background: transparent !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  pointer-events: auto;
}

.kb-mask--focus-subsumed .kb-mask-canvas {
  visibility: hidden;
}

.kb-mask--focus-hidden-eval {
  pointer-events: none !important;
  cursor: default !important;
  outline-color: transparent !important;
}

.kb-mask[data-closing] {
  opacity: 0;
  pointer-events: none;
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

.kb-mask-ghost {
  position: absolute;
  pointer-events: none;
  border: 2px dashed rgba(96, 165, 250, 0.92);
  background: rgba(96, 165, 250, 0.12);
  border-radius: 2px;
  box-shadow: 0 0 0 1px rgba(15, 19, 27, 0.60);
  box-sizing: border-box;
}

/* On-Screen Eye Pill Quick Toggle */
.kb-eye-pill {
  appearance: none;
  position: absolute;
  display: inline-flex;
  flex-direction: row-reverse;
  align-items: center;
  justify-content: center;
  height: 28px;
  min-width: 28px;
  padding: 0 8px 0 10px;
  border-radius: var(--kb-radius-pill);
  gap: 5px;
  font: inherit;
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1;
  background: var(--kb-pill-bg);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  border: 1px solid var(--kb-hud-border);
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.45);
  color: var(--kb-text);
  color-scheme: only dark;
  pointer-events: auto;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
  opacity: 1;
  transition: opacity 180ms ease, background-color 140ms ease, border-color 140ms ease;
}

.kb-eye-pill:hover {
  background: var(--kb-hud-bg);
  border-color: var(--kb-border-strong);
}

.kb-eye-pill--icon-only {
  padding: 0 8px;
}

.kb-eye-pill--revealed {
  background:
    linear-gradient(rgba(59, 130, 246, 0.20), rgba(59, 130, 246, 0.20)),
    var(--kb-pill-bg);
  border-color: rgba(59, 130, 246, 0.72);
  color: #e8f1ff;
}

.kb-eye-pill--revealed:hover {
  background:
    linear-gradient(rgba(59, 130, 246, 0.28), rgba(59, 130, 246, 0.28)),
    var(--kb-hud-bg);
  border-color: rgba(96, 165, 250, 0.86);
}

.kb-eye-pill--revealed svg {
  color: #60a5fa;
}

.kb-eye-pill--idle {
  opacity: 0;
  pointer-events: none;
}

.kb-eye-pill:focus-visible {
  outline: 2px solid var(--kb-focus);
  outline-offset: 2px;
}

/* Guess-the-Eval 5-Step Picker & Bold 3px Graded Ring Flash */
.kb-grade-ring {
  --kb-grade-width: 3px;
  position: absolute;
  pointer-events: none;
  box-sizing: border-box;
  border-radius: 1px;
  opacity: 0;
  transition: opacity 180ms ease;
}

.kb-grade-ring--thin {
  --kb-grade-width: 2px;
}

.kb-grade-ring--visible {
  opacity: 1;
}

.kb-grade-ring--green {
  box-shadow:
    inset 0 0 0 var(--kb-grade-width) #22c55e,
    0 0 8px rgba(34, 197, 94, 0.55);
}

.kb-grade-ring--amber {
  box-shadow:
    inset 0 0 0 var(--kb-grade-width) #f59e0b,
    0 0 8px rgba(245, 158, 11, 0.55);
}

.kb-grade-ring--red {
  box-shadow:
    inset 0 0 0 var(--kb-grade-width) #ef4444,
    0 0 8px rgba(239, 68, 68, 0.55);
}

.kb-guess-picker {
  position: absolute;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border-radius: 9px;
  background: var(--kb-hud-bg);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  color: var(--kb-text);
  color-scheme: only dark;
  border: 1px solid var(--kb-hud-border);
  box-shadow: var(--kb-hud-shadow);
  pointer-events: auto;
  user-select: none;
  width: 248px;
  max-width: calc(100% - 16px);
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
  color: var(--kb-text-secondary);
  font-weight: 600;
}

.kb-guess-close {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--kb-text-secondary);
  font: inherit;
  font-size: 14px;
  line-height: 1;
  min-width: 24px;
  min-height: 24px;
  border-radius: var(--kb-radius-sm);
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
  gap: 3px;
  min-width: 0;
  min-height: 42px;
  padding: 4px 2px;
  border-radius: 6px;
  border: 1px solid var(--kb-border);
  background: var(--kb-surface-elevated);
  color: var(--kb-text);
  font: inherit;
  cursor: pointer;
  transition: background-color 110ms ease, border-color 110ms ease;
}

.kb-guess-btn:hover {
  background: var(--kb-accent-hover);
  border-color: var(--kb-focus);
  color: #ffffff;
}

.kb-guess-sym {
  font-size: 15px;
  font-weight: 700;
  line-height: 1.1;
}

.kb-glyph-flip {
  display: inline-block;
  transform: translateY(0.14em) scaleY(-1);
  line-height: 1;
}

.kb-guess-key {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px;
  color: var(--kb-text-secondary);
  opacity: 0.8;
  line-height: 1;
}

.kb-guess-btn:hover .kb-guess-key {
  color: #dbeafe;
  opacity: 1;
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

.kb-selection--board-hover {
  cursor: pointer;
}

.kb-board-candidates {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.kb-board-candidates[hidden] {
  display: none;
}

.kb-board-candidate {
  position: absolute;
  pointer-events: none;
  box-sizing: border-box;
  border: 2px dashed rgba(238, 242, 247, 0.48);
  background: rgba(96, 165, 250, 0.06);
  border-radius: 2px;
  box-shadow: 0 0 0 1px rgba(15, 23, 42, 0.55);
  transition: border-color 110ms ease, background-color 110ms ease, box-shadow 110ms ease;
}

.kb-board-candidate--hovered {
  border: 2px solid #60a5fa;
  background: rgba(96, 165, 250, 0.18);
  box-shadow: 0 0 0 1px rgba(15, 23, 42, 0.72), 0 0 12px rgba(96, 165, 250, 0.32);
}

.kb-preview-box {
  position: absolute;
  pointer-events: none;
  border-radius: 2px;
  display: none;
}

.kb-preview-box--drag {
  display: block;
  border: 2px dashed #60a5fa;
  background: rgba(96, 165, 250, 0.18);
  box-shadow: 0 0 0 1px rgba(15, 23, 42, 0.7);
}

/* Stationary Bottom-Center Draggable Selection Pill (single row on standard players, wraps gracefully < 560px) */
.kb-hud {
  position: absolute;
  bottom: 68px;
  left: 50%;
  transform: translateX(-50%);
  width: max-content;
  max-width: calc(100% - 24px);
  display: inline-flex;
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  padding: 5px 8px;
  border-radius: 18px;
  background: var(--kb-hud-bg);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  color: var(--kb-text);
  color-scheme: only dark;
  border: 1px solid var(--kb-hud-border);
  box-shadow: var(--kb-hud-shadow);
  pointer-events: auto;
  cursor: default;
  font-size: 11.5px;
  line-height: 1;
  opacity: 1;
  transition: opacity 150ms ease;
}

.kb-hud--dragging {
  cursor: grabbing;
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.62);
}

.kb-hud--ghost {
  opacity: 0.14;
  pointer-events: none;
}

.kb-hud-grip {
  appearance: none;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 24px;
  min-width: 18px;
  padding: 0 2px;
  border: 0;
  border-radius: var(--kb-radius-pill);
  background: transparent;
  color: var(--kb-text-secondary);
  font: inherit;
  font-size: 12px;
  letter-spacing: -1px;
  cursor: grab;
  user-select: none;
  touch-action: none;
}

.kb-hud-grip:hover {
  color: var(--kb-text);
  background: rgba(148, 163, 184, 0.14);
}

.kb-hud--dragging .kb-hud-grip {
  cursor: grabbing;
  color: #ffffff;
}

.kb-hud-controls {
  display: contents;
}

.kb-hud-controls[hidden] {
  display: none;
}

.kb-hud-chip {
  flex-shrink: 0;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--kb-text);
  padding: 0 2px;
  white-space: nowrap;
}

.kb-hud-chip[hidden] {
  display: none;
}

.kb-hud-collapse {
  appearance: none;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  min-width: 24px;
  min-height: 24px;
  padding: 0;
  border: 1px solid var(--kb-border-subtle);
  border-radius: var(--kb-radius-pill);
  background: transparent;
  color: var(--kb-text-secondary);
  font: inherit;
  line-height: 0;
  cursor: pointer;
  transition: background-color 110ms ease, color 110ms ease, border-color 110ms ease;
}

.kb-hud-collapse svg {
  display: block;
  flex-shrink: 0;
}

.kb-hud-collapse:hover {
  color: var(--kb-text);
  background: var(--kb-surface-hover);
  border-color: var(--kb-border);
}

.kb-hud-collapse[hidden],
.kb-hud-group[hidden],
.kb-hud-toggle-btn[hidden] {
  display: none;
}

.kb-hud-group {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  height: 24px;
  border-radius: var(--kb-radius-pill);
  background: var(--kb-track);
  padding: 2px;
  border: 1px solid var(--kb-border);
}

.kb-hud-seg-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  background: transparent;
  color: var(--kb-text-secondary);
  font: inherit;
  font-size: 11px;
  font-weight: 550;
  height: 20px;
  padding: 0 8px;
  border-radius: var(--kb-radius-pill);
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 110ms ease, border-color 110ms ease, color 110ms ease;
}

.kb-hud-seg-btn:not(:disabled):not([aria-pressed="true"]):hover {
  color: var(--kb-text);
  background: rgba(148, 163, 184, 0.14);
}

.kb-hud-seg-btn[aria-pressed="true"] {
  background: #2c3547;
  color: #eef2f7;
  border: 1px solid rgba(148, 163, 184, 0.28);
  font-weight: 550;
}

.kb-hud-seg-btn:disabled {
  opacity: 0.36;
  cursor: not-allowed;
}

.kb-hud-toggle-btn {
  appearance: none;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 9px;
  border-radius: var(--kb-radius-pill);
  border: 1px solid var(--kb-border);
  background: var(--kb-track);
  color: var(--kb-text-secondary);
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
  background: var(--kb-text-muted);
  flex-shrink: 0;
}

.kb-hud-toggle-btn:not(:disabled):not([aria-pressed="true"]):hover {
  color: var(--kb-text);
  background: rgba(148, 163, 184, 0.14);
}

.kb-hud-toggle-btn[aria-pressed="true"] {
  background: var(--kb-accent);
  border-color: var(--kb-focus);
  color: #ffffff;
}

.kb-hud-toggle-btn[aria-pressed="true"]::before {
  background: #ffffff;
}

.kb-hud-toggle-btn:disabled {
  opacity: 0.36;
  cursor: not-allowed;
}

.kb-hud-cancel {
  appearance: none;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 24px;
  min-width: 34px;
  padding: 0 9px;
  border: 1px solid var(--kb-border-strong);
  background: var(--kb-surface-elevated);
  color: var(--kb-text);
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  border-radius: var(--kb-radius-pill);
  cursor: pointer;
  white-space: nowrap;
}

.kb-hud-cancel:hover {
  background: var(--kb-surface-hover);
}

.kb-hud-hint {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 6px);
  transform: translateX(-50%);
  padding: 4px 10px;
  border-radius: var(--kb-radius-pill);
  background: var(--kb-hud-bg);
  border: 1px solid var(--kb-warn-border);
  color: var(--kb-warn-text);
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
  border-color: var(--kb-hud-border);
  color: var(--kb-text-secondary);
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
  background: var(--kb-hud-bg);
  color: var(--kb-text);
  color-scheme: only dark;
  border: 1px solid var(--kb-hud-border);
  box-shadow: var(--kb-hud-shadow);
  font-family: var(--kb-font-sans);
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
  color: var(--kb-text-secondary);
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
  outline: 2px solid var(--kb-focus);
  outline-offset: 1px;
}

@media (prefers-reduced-motion: reduce) {
  .kb-focus-layer,
  .kb-mask,
  .kb-board-candidate,
  .kb-eye-pill,
  .kb-hud,
  .kb-hud-collapse,
  .kb-hud-seg-btn,
  .kb-hud-toggle-btn,
  .kb-toast,
  .kb-grade-ring,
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
  readonly quickToggleContainer: HTMLDivElement;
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

    this.quickToggleContainer = document.createElement("div");
    this.quickToggleContainer.className = "kb-layer kb-quick-toggle-host";
    this.quickToggleContainer.style.pointerEvents = "none";
    this.shadowRoot.appendChild(this.quickToggleContainer);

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
    // Keep normal overlays above video (10) and YouTube hover gradients (.ytp-gradient-bottom: 24,
    // .ytp-gradient-top: 25) while staying strictly below YouTube player controls (.ytp-chrome-top: 58,
    // .ytp-chrome-bottom: 59). Raise above controls only during Selection Mode or Guess-the-Eval.
    s.zIndex = elevated ? "100" : "26";
  }
}
