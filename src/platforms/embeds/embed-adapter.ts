/**
 * Scoped embedded-player adapter for:
 * - https://www.youtube.com/embed/*
 * - https://youtube.com/embed/*
 * - https://www.youtube-nocookie.com/embed/*
 * - https://player.twitch.tv/*
 *
 * Strictly session-only manual masks (zero brittle cross-frame channel scrapers).
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { canonicalizeTwitchChannelId } from "../../core/presets/schema.js";
import type { PlatformId } from "../../core/types.js";
import type { ChannelInfo, PageMetadata, PlatformAdapter } from "../adapter.js";

function detectEmbedPlatform(hostname: string): PlatformId {
  return hostname.toLowerCase().includes("twitch.tv") ? "twitch" : "youtube";
}

export class EmbedAdapter implements PlatformAdapter {
  readonly platform: PlatformId;
  readonly isEmbed = true;

  constructor(url: URL = new URL(window.location.href)) {
    this.platform = detectEmbedPlatform(url.hostname);
  }

  isExcludedUrl(url: URL): boolean {
    const host = url.hostname.toLowerCase();
    if (host === "clips.twitch.tv") return true;
    if (this.platform === "youtube") {
      return !url.pathname.toLowerCase().startsWith("/embed/");
    }
    return host !== "player.twitch.tv";
  }

  getVideoId(url: URL): string | null {
    if (this.isExcludedUrl(url)) return null;

    if (this.platform === "youtube") {
      const match = url.pathname.match(/^\/embed\/([^/?#]+)/i);
      const id = match?.[1]?.trim();
      return id ? `embed:yt:${id}` : "embed:yt:unknown";
    }

    const channel = url.searchParams.get("channel")?.trim().toLowerCase();
    const video = url.searchParams.get("video")?.trim();
    if (video) return `embed:tw:vod:${video}`;
    if (channel) return `embed:tw:live:${channel}`;
    return "embed:tw:player";
  }

  getVideoElement(): HTMLVideoElement | null {
    const selectors =
      this.platform === "youtube"
        ? ["#movie_player video.html5-main-video", ".html5-video-player video", "video"]
        : [".video-player__container video", ".video-player video", "video"];

    for (const selector of selectors) {
      const el = document.querySelector(selector);
      if (el instanceof HTMLVideoElement) {
        return el;
      }
    }
    return null;
  }

  getOverlayContainer(video: HTMLVideoElement): HTMLElement | null {
    const container =
      this.platform === "youtube"
        ? (video.closest<HTMLElement>("#movie_player") ??
            video.closest<HTMLElement>(".html5-video-player") ??
            video.parentElement)
        : (video.closest<HTMLElement>(".video-player__container") ??
            video.closest<HTMLElement>(".video-player") ??
            video.parentElement);

    if (!container) return null;

    const fsElement = document.fullscreenElement;
    if (
      fsElement instanceof HTMLElement &&
      fsElement.contains(video) &&
      !fsElement.contains(container)
    ) {
      return fsElement;
    }

    return container;
  }

  /**
   * Intentionally returns null: embedded players support session-only manual masks
   * without brittle cross-frame channel scraping.
   */
  getChannelInfo(_expectedVideoId: string | null): ChannelInfo | null {
    return null;
  }

  getPageMetadata(_expectedVideoId: string | null): PageMetadata {
    let title: string | null = null;
    if (this.platform === "youtube") {
      const linkTitle = document.querySelector(".ytp-title-link")?.textContent?.trim();
      if (linkTitle && linkTitle.length > 0) {
        title = linkTitle;
      }
    }
    if (!title) {
      const rawTitle = document.title
        ?.replace(/\s*-\s*(YouTube|Twitch)\s*$/i, "")
        .trim();
      if (rawTitle && rawTitle.length > 0 && rawTitle.toLowerCase() !== "youtube" && rawTitle.toLowerCase() !== "twitch") {
        title = rawTitle;
      }
    }

    let embedChannelHint: string | null = null;
    if (this.platform === "twitch") {
      const url = new URL(window.location.href);
      const rawChannel = url.searchParams.get("channel");
      embedChannelHint = rawChannel ? canonicalizeTwitchChannelId(rawChannel) : null;
    }

    return {
      title,
      twitchCategory: null,
      embedChannelHint,
    };
  }

  observeNavigation(onNavigate: (reason: "start" | "update") => void): () => void {
    let lastHref = window.location.href;
    const handlePopState = (): void => {
      if (window.location.href !== lastHref) {
        lastHref = window.location.href;
        onNavigate("start");
      }
    };
    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
    };
  }
}
