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
  transition: opacity 120ms ease, outline-color 140ms ease;
}

.kb-mask--near {
  outline-color: rgba(255, 255, 255, 0.36);
  cursor: pointer;
}

.kb-mask--peeking {
  opacity: 0;
  pointer-events: none;
}

.kb-mask-canvas {
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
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

/* Compact Selection HUD — opaque dark surface with explicit color-scheme */
.kb-hud {
  position: absolute;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  max-width: calc(100% - 24px);
  padding: 7px 10px;
  border-radius: 8px;
  background: rgba(18, 22, 31, 0.94);
  color: #f1f5f9;
  color-scheme: only dark;
  border: 1px solid rgba(148, 163, 184, 0.28);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
  pointer-events: auto;
  cursor: default;
  font-size: 12px;
  line-height: 1.3;
}

.kb-hud-label {
  font-weight: 500;
  color: #e2e8f0;
  white-space: nowrap;
}

.kb-hud-scope {
  display: inline-flex;
  border-radius: 6px;
  background: #0f131c;
  padding: 2px;
  border: 1px solid rgba(148, 163, 184, 0.2);
}

.kb-hud-scope-btn {
  appearance: none;
  border: 0;
  background: transparent;
  color: #94a3b8;
  font: inherit;
  font-size: 11px;
  font-weight: 500;
  padding: 4px 8px;
  border-radius: 4px;
  cursor: pointer;
  white-space: nowrap;
}

.kb-hud-scope-btn[aria-pressed="true"] {
  background: #2563eb;
  color: #ffffff;
}

.kb-hud-scope-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.kb-hud-cancel {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.3);
  background: rgba(30, 41, 59, 0.7);
  color: #e2e8f0;
  font: inherit;
  font-size: 11px;
  font-weight: 500;
  padding: 4px 8px;
  border-radius: 5px;
  cursor: pointer;
  white-space: nowrap;
}

.kb-hud-cancel:hover {
  background: rgba(51, 65, 85, 0.9);
}

.kb-hud-hint {
  width: 100%;
  font-size: 11px;
  color: #fbbf24;
  display: none;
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
  clip: rect(0, 0, 0, 0);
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
  padding: 2px 5px;
  border-radius: 4px;
  cursor: pointer;
}

.kb-toast-close:hover,
.kb-toast-close:focus-visible {
  color: #ffffff;
  background: rgba(148, 163, 184, 0.2);
}

.kb-hud-scope-btn:focus-visible,
.kb-hud-cancel:focus-visible,
.kb-toast-close:focus-visible {
  outline: 2px solid #60a5fa;
  outline-offset: 1px;
}

@media (prefers-reduced-motion: reduce) {
  .kb-mask,
  .kb-toast {
    transition: none;
  }
}
`;

export class ShadowOverlayHost {
  readonly hostElement: HTMLDivElement;
  readonly shadowRoot: ShadowRoot;
  readonly maskContainer: HTMLDivElement;
  readonly selectionContainer: HTMLDivElement;
  readonly toastContainer: HTMLDivElement;
  private mountedParent: HTMLElement | null = null;

  constructor() {
    this.hostElement = document.createElement("div");
    this.hostElement.setAttribute(HOST_ATTR, "true");
    this.applyHostStyle(false);

    this.shadowRoot = this.hostElement.attachShadow({ mode: "open" });

    const styleEl = document.createElement("style");
    styleEl.textContent = OVERLAY_STYLES;
    this.shadowRoot.appendChild(styleEl);

    this.maskContainer = document.createElement("div");
    this.maskContainer.className = "kb-layer";
    this.shadowRoot.appendChild(this.maskContainer);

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

    // Remove any orphaned stale host elements in the target container.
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
    return this.hostElement.isConnected;
  }

  getMountedParent(): HTMLElement | null {
    return this.mountedParent;
  }

  setVisible(visible: boolean): void {
    this.hostElement.style.display = visible ? "block" : "none";
  }

  setSelectionActive(active: boolean): void {
    this.applyHostStyle(active);
  }

  private applyHostStyle(selectionActive: boolean): void {
    const s = this.hostElement.style;
    s.position = "absolute";
    s.inset = "0";
    s.width = "100%";
    s.height = "100%";
    s.pointerEvents = "none";
    s.overflow = "hidden";
    s.boxSizing = "border-box";
    // Keep normal masks below YouTube bottom controls (~60) and above video (~10),
    // raising above controls only during active Selection Mode.
    s.zIndex = selectionActive ? "100" : "20";
  }
}
