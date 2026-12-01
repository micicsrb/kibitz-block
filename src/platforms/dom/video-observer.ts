/**
 * Video element lifecycle tracker: ResizeObserver, Theater/Fullscreen container reparenting,
 * rAF-batched rendered content rect updates, and Picture-in-Picture pause/resume.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { computeRenderedContentRect } from "../../core/geometry/content-rect.js";
import type { PixelRect } from "../../core/types.js";

export interface VideoObserverCallbacks {
  onGeometryChange: (contentRect: PixelRect | null, video: HTMLVideoElement) => void;
  onVideoReady: (video: HTMLVideoElement) => void;
  onVideoSeeked?: (video: HTMLVideoElement) => void;
  onPlaybackStateChange?: (playing: boolean, video: HTMLVideoElement) => void;
  onPipChange: (inPip: boolean) => void;
  onContainerReparentNeeded: (video: HTMLVideoElement) => void;
  onDetached?: () => void;
  onVideoSwapCandidate?: () => void;
}

function addedNodesContainVideo(mutations: readonly MutationRecord[]): boolean {
  for (const m of mutations) {
    for (const node of m.addedNodes) {
      if (node instanceof HTMLVideoElement) {
        return true;
      }
      if (node instanceof Element && node.querySelector("video") !== null) {
        return true;
      }
    }
  }
  return false;
}

export class VideoObserver {
  private video: HTMLVideoElement | null = null;
  private container: HTMLElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private mutationObserver: MutationObserver | null = null;
  private rafId: number | null = null;
  private lastContentRect: PixelRect | null = null;
  private inPip = false;
  private callbacks: VideoObserverCallbacks;

  constructor(callbacks: VideoObserverCallbacks) {
    this.callbacks = callbacks;
  }

  getVideo(): HTMLVideoElement | null {
    if (this.video && (!this.video.isConnected || !this.container?.isConnected)) {
      this.handleDisconnected();
      return null;
    }
    return this.video;
  }

  getContainer(): HTMLElement | null {
    if (this.container && (!this.container.isConnected || !this.video?.isConnected)) {
      this.handleDisconnected();
      return null;
    }
    return this.container;
  }

  getContentRect(): PixelRect | null {
    return this.lastContentRect;
  }

  isInPip(): boolean {
    return this.inPip;
  }

  attach(video: HTMLVideoElement, container: HTMLElement): void {
    if (!video.isConnected || !container.isConnected) {
      return;
    }

    if (
      this.video === video &&
      this.container === container &&
      this.video.isConnected &&
      this.container.isConnected
    ) {
      this.scheduleGeometryUpdate();
      return;
    }

    this.detach();

    this.video = video;
    this.container = container;
    this.inPip = document.pictureInPictureElement === video;

    this.resizeObserver = new ResizeObserver(() => {
      if (!this.video?.isConnected || !this.container?.isConnected) {
        this.handleDisconnected();
        return;
      }
      this.scheduleGeometryUpdate();
    });
    this.resizeObserver.observe(video);
    if (container !== video) {
      this.resizeObserver.observe(container);
    }

    this.observeContainerMutations(container);

    video.addEventListener("loadedmetadata", this.handleVideoReady);
    video.addEventListener("loadeddata", this.handleVideoReady);
    video.addEventListener("canplay", this.handleVideoReady);
    video.addEventListener("resize", this.handleVideoGeometryEvent);
    video.addEventListener("play", this.handleVideoPlay);
    video.addEventListener("playing", this.handleVideoPlaying);
    video.addEventListener("pause", this.handleVideoPaused);
    video.addEventListener("ended", this.handleVideoPaused);
    video.addEventListener("seeked", this.handleVideoSeeked);
    video.addEventListener("enterpictureinpicture", this.handleEnterPip);
    video.addEventListener("leavepictureinpicture", this.handleLeavePip);

    window.addEventListener("resize", this.handleWindowResize, { passive: true });
    document.addEventListener("fullscreenchange", this.handleFullscreenChange);
    document.addEventListener("webkitfullscreenchange", this.handleFullscreenChange);

    if (this.inPip) {
      this.callbacks.onPipChange(true);
    }

    this.scheduleGeometryUpdate();

    if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
      this.callbacks.onVideoReady(video);
    }
  }

  updateContainer(container: HTMLElement): void {
    if (!this.video || !this.video.isConnected || !container.isConnected) {
      this.handleDisconnected();
      return;
    }
    if (this.container === container) return;
    if (this.resizeObserver && this.container && this.container !== this.video) {
      this.resizeObserver.unobserve(this.container);
    }
    this.container = container;
    if (this.resizeObserver && container !== this.video) {
      this.resizeObserver.observe(container);
    }
    this.observeContainerMutations(container);
    this.scheduleGeometryUpdate();
  }

  scheduleGeometryUpdate(): void {
    if (this.rafId !== null) return;
    this.rafId = window.requestAnimationFrame(() => {
      this.rafId = null;
      this.recomputeGeometry();
    });
  }

  recomputeGeometry(): PixelRect | null {
    if (!this.video || !this.container) {
      this.lastContentRect = null;
      return null;
    }

    if (!this.video.isConnected || !this.container.isConnected) {
      this.handleDisconnected();
      return null;
    }

    const videoRect = this.video.getBoundingClientRect();
    const containerRect = this.container.getBoundingClientRect();

    const videoBox: PixelRect = {
      x: videoRect.left - containerRect.left,
      y: videoRect.top - containerRect.top,
      width: videoRect.width,
      height: videoRect.height,
    };

    const computedStyle = window.getComputedStyle(this.video);
    const fitMode = computedStyle.objectFit === "cover" ? "cover" : "contain";

    const next = computeRenderedContentRect(
      videoBox,
      this.video.videoWidth,
      this.video.videoHeight,
      fitMode,
    );
    this.lastContentRect = next;
    this.callbacks.onGeometryChange(next, this.video);
    return next;
  }

  detach(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    if (this.mutationObserver) {
      this.mutationObserver.disconnect();
      this.mutationObserver = null;
    }

    if (this.video) {
      this.video.removeEventListener("loadedmetadata", this.handleVideoReady);
      this.video.removeEventListener("loadeddata", this.handleVideoReady);
      this.video.removeEventListener("canplay", this.handleVideoReady);
      this.video.removeEventListener("resize", this.handleVideoGeometryEvent);
      this.video.removeEventListener("play", this.handleVideoPlay);
      this.video.removeEventListener("playing", this.handleVideoPlaying);
      this.video.removeEventListener("pause", this.handleVideoPaused);
      this.video.removeEventListener("ended", this.handleVideoPaused);
      this.video.removeEventListener("seeked", this.handleVideoSeeked);
      this.video.removeEventListener("enterpictureinpicture", this.handleEnterPip);
      this.video.removeEventListener("leavepictureinpicture", this.handleLeavePip);
    }

    window.removeEventListener("resize", this.handleWindowResize);
    document.removeEventListener("fullscreenchange", this.handleFullscreenChange);
    document.removeEventListener("webkitfullscreenchange", this.handleFullscreenChange);

    this.video = null;
    this.container = null;
    this.lastContentRect = null;
    this.inPip = false;
  }

  private observeContainerMutations(container: HTMLElement): void {
    if (this.mutationObserver) {
      this.mutationObserver.disconnect();
      this.mutationObserver = null;
    }
    if (typeof MutationObserver === "undefined") return;

    this.mutationObserver = new MutationObserver((mutations) => {
      if (!this.video?.isConnected || !this.container?.isConnected) {
        this.handleDisconnected();
        return;
      }
      if (addedNodesContainVideo(mutations)) {
        this.callbacks.onVideoSwapCandidate?.();
      }
    });

    this.mutationObserver.observe(container, { childList: true, subtree: true });
    const parent = container.parentElement;
    if (parent && parent !== document.body && parent !== document.documentElement) {
      this.mutationObserver.observe(parent, { childList: true });
    }
  }

  private handleDisconnected(): void {
    if (!this.video && !this.container) return;
    this.detach();
    this.callbacks.onDetached?.();
  }

  private handleVideoReady = (): void => {
    if (!this.video) return;
    this.scheduleGeometryUpdate();
    if (this.video.readyState >= 2 && this.video.videoWidth > 0 && this.video.videoHeight > 0) {
      this.callbacks.onVideoReady(this.video);
    }
  };

  private handleVideoPlay = (): void => {
    if (!this.video) return;
    this.callbacks.onPlaybackStateChange?.(true, this.video);
  };

  private handleVideoPlaying = (): void => {
    if (!this.video) return;
    this.scheduleGeometryUpdate();
    if (this.video.readyState >= 2 && this.video.videoWidth > 0 && this.video.videoHeight > 0) {
      this.callbacks.onVideoReady(this.video);
    }
    this.callbacks.onPlaybackStateChange?.(true, this.video);
  };

  private handleVideoPaused = (): void => {
    if (!this.video) return;
    this.callbacks.onPlaybackStateChange?.(false, this.video);
  };

  private handleVideoSeeked = (): void => {
    if (!this.video) return;
    this.scheduleGeometryUpdate();
    if (this.video.readyState >= 2 && this.video.videoWidth > 0 && this.video.videoHeight > 0) {
      this.callbacks.onVideoSeeked?.(this.video);
    }
  };

  private handleVideoGeometryEvent = (): void => {
    this.scheduleGeometryUpdate();
  };

  private handleWindowResize = (): void => {
    this.scheduleGeometryUpdate();
  };

  private handleFullscreenChange = (): void => {
    if (!this.video) return;
    this.callbacks.onContainerReparentNeeded(this.video);
    this.scheduleGeometryUpdate();
    // Schedule a second rAF check after fullscreen layout transition settles.
    window.requestAnimationFrame(() => {
      this.scheduleGeometryUpdate();
    });
  };

  private handleEnterPip = (): void => {
    if (this.inPip) return;
    this.inPip = true;
    this.callbacks.onPipChange(true);
  };

  private handleLeavePip = (): void => {
    if (!this.inPip) return;
    this.inPip = false;
    this.callbacks.onPipChange(false);
    this.scheduleGeometryUpdate();
  };
}
