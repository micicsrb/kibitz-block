/**
 * Optional YouTube Spoiler Shield: hides scrubber progress bar, preview timeline,
 * chapter spoilers, and total duration while preserving play/pause, volume, and fullscreen.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * Uses a single scoped HTML attribute + removable <style> tag per AGENTS.md §2.
 */

const STYLE_ELEMENT_ID = "kibitz-block-yt-progress-shield";
const ROOT_ATTR = "data-kb-hide-yt-progress";

const PROGRESS_SHIELD_CSS = `
html[${ROOT_ATTR}="true"] .html5-video-player .ytp-progress-bar-container,
html[${ROOT_ATTR}="true"] .html5-video-player .ytp-scrubber-container,
html[${ROOT_ATTR}="true"] .html5-video-player .ytp-heat-map-container,
html[${ROOT_ATTR}="true"] .ytm-progress-bar-container,
html[${ROOT_ATTR}="true"] .player-controls-content .progress-bar-line {
  opacity: 0 !important;
  visibility: hidden !important;
  pointer-events: none !important;
}

html[${ROOT_ATTR}="true"] .html5-video-player .ytp-time-duration,
html[${ROOT_ATTR}="true"] .html5-video-player .ytp-time-separator,
html[${ROOT_ATTR}="true"] .html5-video-player .ytp-chapter-container,
html[${ROOT_ATTR}="true"] .html5-video-player .ytp-tooltip.ytp-preview,
html[${ROOT_ATTR}="true"] .player-controls-content .time-delimiter,
html[${ROOT_ATTR}="true"] .player-controls-content .time-second {
  display: none !important;
}
`;

export class YouTubeProgressBarShield {
  private active = false;
  private styleEl: HTMLStyleElement | null = null;

  setEnabled(enabled: boolean): void {
    if (this.active === enabled) {
      // Ensure DOM state stays consistent even if YouTube mutates <head>.
      if (enabled) {
        this.ensureInjected();
      }
      return;
    }

    this.active = enabled;
    if (enabled) {
      this.ensureInjected();
    } else {
      this.remove();
    }
  }

  isEnabled(): boolean {
    return this.active;
  }

  dispose(): void {
    this.active = false;
    this.remove();
  }

  private ensureInjected(): void {
    const root = document.documentElement;
    if (root && root.getAttribute(ROOT_ATTR) !== "true") {
      root.setAttribute(ROOT_ATTR, "true");
    }

    const existing = document.getElementById(STYLE_ELEMENT_ID);
    if (existing instanceof HTMLStyleElement) {
      this.styleEl = existing;
      return;
    }

    const style = document.createElement("style");
    style.id = STYLE_ELEMENT_ID;
    style.textContent = PROGRESS_SHIELD_CSS;
    (document.head ?? document.documentElement)?.appendChild(style);
    this.styleEl = style;
  }

  private remove(): void {
    document.documentElement?.removeAttribute(ROOT_ATTR);
    if (this.styleEl?.isConnected) {
      this.styleEl.remove();
    }
    this.styleEl = null;

    const orphaned = document.getElementById(STYLE_ELEMENT_ID);
    if (orphaned) {
      orphaned.remove();
    }
  }
}
