/**
 * Click-to-Snap (10 fps live hover preview + single click) & 5 px drag-fallback Selection Mode
 * with compact Shadow DOM Save Scope HUD ("Save to channel" vs "This video only" + Esc cancel).
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import {
  clamp,
  projectCssBoxToNormalizedRect,
  projectCssPointToNormalized,
  projectNormalizedRectToCss,
} from "../../core/geometry/content-rect.js";
import { snapDragRectToEdges, snapExpandFromPoint } from "../../core/sampling/snap-expand.js";
import type { FrameBuffer, NormalizedRect, PixelRect } from "../../core/types.js";

export type SelectionSaveScope = "channel" | "video";

export interface SelectionCommit {
  rect: NormalizedRect;
  scope: SelectionSaveScope;
}

export interface SelectionToolCallbacks {
  getContentRect: () => PixelRect | null;
  captureFrame: () => FrameBuffer | null;
  onCommit: (commit: SelectionCommit) => void;
  onCancel: () => void;
}

const HOVER_THROTTLE_MS = 100; // ~10 fps hover preview
const DRAG_THRESHOLD_PX = 5;
const MIN_DRAG_NORMALIZED = 0.004;

export class SelectionTool {
  private container: HTMLDivElement;
  private callbacks: SelectionToolCallbacks;

  private backdrop: HTMLDivElement;
  private previewBox: HTMLDivElement;
  private hud: HTMLDivElement;
  private hudLabel: HTMLSpanElement;
  private channelBtn: HTMLButtonElement;
  private videoBtn: HTMLButtonElement;
  private cancelBtn: HTMLButtonElement;
  private hintEl: HTMLDivElement;

  private active = false;
  private canvasDegraded = false;
  private saveScope: SelectionSaveScope = "channel";
  private lastHoverTimestamp = 0;
  private lastSnapPreviewRect: NormalizedRect | null = null;

  private pointerDown = false;
  private pointerId: number | null = null;
  private dragStart = { x: 0, y: 0 };
  private isDragging = false;

  constructor(container: HTMLDivElement, callbacks: SelectionToolCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.backdrop = document.createElement("div");
    this.backdrop.className = "kb-selection";
    this.backdrop.hidden = true;

    this.previewBox = document.createElement("div");
    this.previewBox.className = "kb-preview-box";
    this.backdrop.appendChild(this.previewBox);

    this.hud = document.createElement("div");
    this.hud.className = "kb-hud";
    this.hud.setAttribute("role", "dialog");
    this.hud.setAttribute("aria-label", "KibitzBlock mask selection");

    this.hudLabel = document.createElement("span");
    this.hudLabel.className = "kb-hud-label";
    this.hudLabel.textContent = "Click eval bar to snap, or drag a box";

    const scopeGroup = document.createElement("div");
    scopeGroup.className = "kb-hud-scope";
    scopeGroup.setAttribute("role", "group");
    scopeGroup.setAttribute("aria-label", "Mask save scope");

    this.channelBtn = document.createElement("button");
    this.channelBtn.type = "button";
    this.channelBtn.className = "kb-hud-scope-btn";
    this.channelBtn.textContent = "Save to channel";

    this.videoBtn = document.createElement("button");
    this.videoBtn.type = "button";
    this.videoBtn.className = "kb-hud-scope-btn";
    this.videoBtn.textContent = "This video only";

    scopeGroup.append(this.channelBtn, this.videoBtn);

    this.cancelBtn = document.createElement("button");
    this.cancelBtn.type = "button";
    this.cancelBtn.className = "kb-hud-cancel";
    this.cancelBtn.textContent = "Cancel (Esc)";

    this.hintEl = document.createElement("div");
    this.hintEl.className = "kb-hud-hint";

    this.hud.append(this.hudLabel, scopeGroup, this.cancelBtn, this.hintEl);
    this.backdrop.appendChild(this.hud);
    this.container.appendChild(this.backdrop);

    // Prevent clicks on HUD buttons from triggering canvas selection underneath.
    this.hud.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.hud.addEventListener("pointermove", (e) => e.stopPropagation());
    this.hud.addEventListener("pointerup", (e) => e.stopPropagation());
    this.hud.addEventListener("click", (e) => e.stopPropagation());

    this.channelBtn.addEventListener("click", () => {
      if (this.channelBtn.disabled) return;
      this.setSaveScope("channel");
    });
    this.videoBtn.addEventListener("click", () => {
      this.setSaveScope("video");
    });
    this.cancelBtn.addEventListener("click", () => {
      this.cancel();
    });

    this.backdrop.addEventListener("pointermove", this.handlePointerMove);
    this.backdrop.addEventListener("pointerdown", this.handlePointerDown);
    this.backdrop.addEventListener("pointerup", this.handlePointerUp);
    this.backdrop.addEventListener("pointercancel", this.handlePointerCancel);
    this.backdrop.addEventListener("pointerleave", this.handlePointerLeave);
    // Prevent YouTube's player click/mousedown listeners from toggling play/pause during selection.
    this.backdrop.addEventListener("mousedown", (e) => {
      if (this.active) {
        e.preventDefault();
        e.stopPropagation();
      }
    });
    this.backdrop.addEventListener("mouseup", (e) => {
      if (this.active) {
        e.preventDefault();
        e.stopPropagation();
      }
    });
    this.backdrop.addEventListener("click", (e) => {
      if (this.active) {
        e.preventDefault();
        e.stopPropagation();
      }
    });
  }

  isActive(): boolean {
    return this.active;
  }

  start(options: { channelId: string | null; canvasDegraded: boolean }): void {
    this.active = true;
    this.canvasDegraded = options.canvasDegraded;
    this.pointerDown = false;
    this.pointerId = null;
    this.isDragging = false;
    this.lastSnapPreviewRect = null;
    this.lastHoverTimestamp = 0;

    if (options.channelId) {
      this.channelBtn.disabled = false;
      this.channelBtn.textContent = `Save to ${options.channelId}`;
      this.setSaveScope("channel");
    } else {
      this.channelBtn.disabled = true;
      this.channelBtn.textContent = "Save to channel";
      this.setSaveScope("video");
    }

    if (options.canvasDegraded) {
      this.hudLabel.textContent = "Drag a rectangle over the eval bar";
      this.showHint("Canvas readback blocked — drag manually (Slate fill)");
    } else {
      this.hudLabel.textContent = "Click eval bar to snap, or drag a box";
      this.clearHint();
    }

    this.hidePreview();
    this.backdrop.hidden = false;
    window.addEventListener("keydown", this.handleKeyDown, { capture: true });
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    this.pointerDown = false;
    this.pointerId = null;
    this.isDragging = false;
    this.lastSnapPreviewRect = null;
    this.hidePreview();
    this.clearHint();
    this.backdrop.hidden = true;
    window.removeEventListener("keydown", this.handleKeyDown, { capture: true });
  }

  cancel(): void {
    if (!this.active) return;
    this.stop();
    this.callbacks.onCancel();
  }

  dispose(): void {
    this.stop();
    this.backdrop.remove();
  }

  private setSaveScope(scope: SelectionSaveScope): void {
    this.saveScope = scope;
    this.channelBtn.setAttribute("aria-pressed", scope === "channel" ? "true" : "false");
    this.videoBtn.setAttribute("aria-pressed", scope === "video" ? "true" : "false");
  }

  private showHint(text: string): void {
    this.hintEl.textContent = text;
    this.hintEl.classList.add("kb-hud-hint--visible");
  }

  private clearHint(): void {
    this.hintEl.textContent = "";
    this.hintEl.classList.remove("kb-hud-hint--visible");
  }

  private hidePreview(): void {
    this.previewBox.className = "kb-preview-box";
  }

  private renderPreviewBox(box: PixelRect, mode: "snap" | "drag"): void {
    this.previewBox.className =
      mode === "snap" ? "kb-preview-box kb-preview-box--snap" : "kb-preview-box kb-preview-box--drag";
    const s = this.previewBox.style;
    s.left = `${box.x}px`;
    s.top = `${box.y}px`;
    s.width = `${box.width}px`;
    s.height = `${box.height}px`;
  }

  private getRelativePoint(event: PointerEvent): { x: number; y: number } {
    const rect = this.backdrop.getBoundingClientRect();
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  }

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (!this.active) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.cancel();
    }
  };

  private handlePointerMove = (event: PointerEvent): void => {
    if (!this.active) return;
    const contentRect = this.callbacks.getContentRect();
    if (!contentRect) {
      this.hidePreview();
      return;
    }

    const pt = this.getRelativePoint(event);

    if (this.pointerDown) {
      const dist = Math.hypot(pt.x - this.dragStart.x, pt.y - this.dragStart.y);
      if (dist > DRAG_THRESHOLD_PX) {
        this.isDragging = true;
      }

      if (this.isDragging) {
        const xMin = clamp(Math.min(this.dragStart.x, pt.x), contentRect.x, contentRect.x + contentRect.width);
        const xMax = clamp(Math.max(this.dragStart.x, pt.x), contentRect.x, contentRect.x + contentRect.width);
        const yMin = clamp(Math.min(this.dragStart.y, pt.y), contentRect.y, contentRect.y + contentRect.height);
        const yMax = clamp(Math.max(this.dragStart.y, pt.y), contentRect.y, contentRect.y + contentRect.height);
        this.renderPreviewBox(
          { x: xMin, y: yMin, width: Math.max(1, xMax - xMin), height: Math.max(1, yMax - yMin) },
          "drag",
        );
      }
      return;
    }

    // Idle hover: throttled (~10 fps) live Click-to-Snap preview outline.
    if (this.canvasDegraded) {
      this.hidePreview();
      return;
    }

    const now = performance.now();
    if (now - this.lastHoverTimestamp < HOVER_THROTTLE_MS) {
      return;
    }
    this.lastHoverTimestamp = now;

    const norm = projectCssPointToNormalized(pt.x, pt.y, contentRect);
    if (!norm) {
      this.lastSnapPreviewRect = null;
      this.hidePreview();
      return;
    }

    const frame = this.callbacks.captureFrame();
    if (!frame) {
      this.lastSnapPreviewRect = null;
      this.hidePreview();
      return;
    }

    const snap = snapExpandFromPoint(frame, norm.x, norm.y);
    if (snap.snapped && snap.rect) {
      this.lastSnapPreviewRect = snap.rect;
      const cssBox = projectNormalizedRectToCss(snap.rect, contentRect);
      this.renderPreviewBox(cssBox, "snap");
    } else {
      this.lastSnapPreviewRect = null;
      this.hidePreview();
    }
  };

  private handlePointerDown = (event: PointerEvent): void => {
    if (!this.active || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    const pt = this.getRelativePoint(event);
    this.pointerDown = true;
    this.pointerId = event.pointerId;
    this.dragStart = pt;
    this.isDragging = false;
    try {
      this.backdrop.setPointerCapture(event.pointerId);
    } catch {
      // Ignore synthetic events without active pointer capture.
    }
  };

  private handlePointerUp = (event: PointerEvent): void => {
    if (!this.active || !this.pointerDown) return;
    event.preventDefault();
    event.stopPropagation();

    if (this.pointerId !== null) {
      try {
        this.backdrop.releasePointerCapture(this.pointerId);
      } catch {
        // Ignore if capture was already released.
      }
    }

    const pt = this.getRelativePoint(event);
    const wasDragging = this.isDragging;
    this.pointerDown = false;
    this.pointerId = null;
    this.isDragging = false;

    const contentRect = this.callbacks.getContentRect();
    if (!contentRect) {
      this.showHint("Video frame is not ready yet — wait for video playback.");
      return;
    }

    if (wasDragging) {
      const rawRect = projectCssBoxToNormalizedRect(
        this.dragStart.x,
        this.dragStart.y,
        pt.x,
        pt.y,
        contentRect,
      );
      if (!rawRect || rawRect.w < MIN_DRAG_NORMALIZED || rawRect.h < MIN_DRAG_NORMALIZED) {
        this.hidePreview();
        this.showHint("Selection too small — drag a wider box over the spoiler.");
        return;
      }

      let finalRect = rawRect;
      if (!this.canvasDegraded) {
        const frame = this.callbacks.captureFrame();
        if (frame) {
          finalRect = snapDragRectToEdges(frame, rawRect);
        }
      }

      const scope = this.saveScope;
      this.stop();
      this.callbacks.onCommit({ rect: finalRect, scope });
      return;
    }

    // Single click: commit Click-to-Snap rectangle.
    if (this.canvasDegraded) {
      this.showHint("Privacy shield active — click and drag a rectangle over the eval bar.");
      return;
    }

    const norm = projectCssPointToNormalized(pt.x, pt.y, contentRect);
    if (!norm) {
      this.showHint("Click inside the active video frame (not in black letterbox bars).");
      return;
    }

    const frame = this.callbacks.captureFrame();
    const snap = frame ? snapExpandFromPoint(frame, norm.x, norm.y) : null;
    const chosenRect = (snap?.snapped ? snap.rect : null) ?? this.lastSnapPreviewRect;

    if (!chosenRect) {
      this.showHint("No crisp box found here — click directly on the eval bar or drag a box.");
      return;
    }

    const scope = this.saveScope;
    this.stop();
    this.callbacks.onCommit({ rect: chosenRect, scope });
  };

  private handlePointerCancel = (): void => {
    this.pointerDown = false;
    this.pointerId = null;
    this.isDragging = false;
    this.hidePreview();
  };

  private handlePointerLeave = (): void => {
    if (!this.pointerDown) {
      this.lastSnapPreviewRect = null;
      this.hidePreview();
    }
  };
}
