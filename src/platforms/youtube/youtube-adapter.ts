/**
 * YouTube platform adapter: live owner-link @handle (fallback /channel/UC...),
 * SPA navigation tracking, and explicit /shorts/* & /embed/* exclusions.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { canonicalizeYoutubeChannelId } from "../../core/presets/schema.js";
import type { ChannelInfo, PageMetadata, PlatformAdapter } from "../adapter.js";

function isVisibleElement(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el.hidden) return false;
  if (el.closest("[hidden]")) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 || rect.height > 0;
}

/**
 * Extract canonical channel ID and display name strictly from live watch-page owner links.
 * Never reads stale <meta> tags or window.ytInitialPlayerResponse globals.
 */
function readLiveOwnerLink(expectedVideoId: string | null): ChannelInfo | null {
  // Guard against reading stale DOM during YouTube SPA transitions before watch-flexy updates.
  const watchFlexy = document.querySelector("ytd-watch-flexy");
  if (watchFlexy && expectedVideoId) {
    const domVideoId = watchFlexy.getAttribute("video-id");
    if (domVideoId && domVideoId !== expectedVideoId) {
      return null;
    }
  }

  const ownerSelectors = [
    // Desktop YouTube modern watch metadata owner renderer (handle preferred)
    'ytd-watch-flexy ytd-watch-metadata #owner ytd-video-owner-renderer #channel-name a[href^="/@"]',
    'ytd-watch-flexy ytd-watch-metadata #owner ytd-video-owner-renderer a[href^="/@"]',
    'ytd-watch-flexy #owner ytd-video-owner-renderer a[href^="/@"]',
    // Desktop fallback for handle-less /channel/UC... owners
    'ytd-watch-flexy ytd-watch-metadata #owner ytd-video-owner-renderer #channel-name a[href^="/channel/"]',
    'ytd-watch-flexy ytd-watch-metadata #owner ytd-video-owner-renderer a[href^="/channel/"]',
    'ytd-watch-flexy #owner ytd-video-owner-renderer a[href^="/channel/"]',
    // Generic active owner renderer fallback
    'ytd-video-owner-renderer #channel-name a[href]',
    'ytd-video-owner-renderer a.yt-simple-endpoint[href^="/@"]',
    'ytd-video-owner-renderer a.yt-simple-endpoint[href^="/channel/"]',
    // Mobile YouTube (m.youtube.com)
    'ytm-slim-owner-renderer a[href^="/@"]',
    'ytm-slim-owner-renderer a[href^="/channel/"]',
  ];

  for (const selector of ownerSelectors) {
    const candidates = document.querySelectorAll(selector);
    for (const anchor of candidates) {
      if (!(anchor instanceof HTMLAnchorElement)) continue;
      if (!isVisibleElement(anchor)) continue;

      const href = anchor.getAttribute("href");
      if (!href) continue;

      const channelId = canonicalizeYoutubeChannelId(href);
      if (!channelId) continue;

      const ownerRoot = anchor.closest("ytd-video-owner-renderer, ytm-slim-owner-renderer");
      const nameNode =
        ownerRoot?.querySelector("#channel-name yt-formatted-string, .slim-owner-channel-name") ??
        anchor;
      const displayName = nameNode.textContent?.trim() || undefined;

      return { channelId, displayName };
    }
  }

  return null;
}

export class YouTubeAdapter implements PlatformAdapter {
  readonly platform = "youtube" as const;
  readonly isEmbed = false;

  getExclusionReason(url: URL): "shorts" | "embed" | null {
    const path = url.pathname.toLowerCase();
    if (path === "/shorts" || path.startsWith("/shorts/")) {
      return "shorts";
    }
    if (path === "/embed" || path.startsWith("/embed/")) {
      return "embed";
    }
    return null;
  }

  isExcludedUrl(url: URL): boolean {
    return this.getExclusionReason(url) !== null;
  }

  getVideoId(url: URL): string | null {
    if (this.isExcludedUrl(url)) {
      return null;
    }

    const path = url.pathname;
    if (path === "/watch") {
      const id = url.searchParams.get("v")?.trim();
      return id && id.length > 0 ? id : null;
    }

    const liveMatch = path.match(/^\/live\/([^/?#]+)/);
    if (liveMatch?.[1]) {
      return liveMatch[1];
    }

    return null;
  }

  getVideoElement(): HTMLVideoElement | null {
    const selectors = [
      "ytd-watch-flexy #movie_player video.html5-main-video",
      "#movie_player video.html5-main-video",
      ".html5-video-player video.html5-main-video",
      "video.html5-main-video",
    ];

    for (const selector of selectors) {
      const el = document.querySelector(selector);
      if (el instanceof HTMLVideoElement) {
        return el;
      }
    }
    return null;
  }

  getOverlayContainer(video: HTMLVideoElement): HTMLElement | null {
    const player =
      video.closest<HTMLElement>("#movie_player") ??
      video.closest<HTMLElement>(".html5-video-player") ??
      video.parentElement;

    if (!player) return null;

    // Ensure fullscreen element contains the overlay host cleanly.
    const fsElement = document.fullscreenElement;
    if (fsElement instanceof HTMLElement && fsElement.contains(video) && !fsElement.contains(player)) {
      return fsElement;
    }

    return player;
  }

  getChannelInfo(expectedVideoId: string | null): ChannelInfo | null {
    return readLiveOwnerLink(expectedVideoId);
  }

  getPageMetadata(expectedVideoId: string | null): PageMetadata {
    const watchFlexy = document.querySelector("ytd-watch-flexy");
    if (watchFlexy && expectedVideoId) {
      const domVideoId = watchFlexy.getAttribute("video-id");
      if (domVideoId && domVideoId !== expectedVideoId) {
        return { title: null, twitchCategory: null };
      }
    }

    const titleSelectors = [
      "ytd-watch-flexy ytd-watch-metadata h1 yt-formatted-string",
      "ytd-watch-flexy #title h1 yt-formatted-string",
      "ytd-watch-flexy h1.ytd-watch-metadata",
      "ytm-slim-video-information-renderer h2",
    ];

    for (const selector of titleSelectors) {
      const el = document.querySelector(selector);
      if (el && isVisibleElement(el)) {
        const text = el.textContent?.trim();
        if (text && text.length > 0) {
          return { title: text, titleFromDom: true, twitchCategory: null };
        }
      }
    }

    const docTitle = document.title.replace(/\s*-\s*YouTube\s*$/i, "").trim();
    return {
      title: docTitle.length > 0 && docTitle.toLowerCase() !== "youtube" ? docTitle : null,
      titleFromDom: false,
      twitchCategory: null,
    };
  }

  observeNavigation(onNavigate: (reason: "start" | "update") => void): () => void {
    let lastHref = window.location.href;

    const checkUrlChanged = (): void => {
      if (window.location.href !== lastHref) {
        lastHref = window.location.href;
        onNavigate("start");
      }
    };

    const handleNavigateStart = (): void => {
      lastHref = window.location.href;
      onNavigate("start");
    };

    const handleNavigateFinish = (): void => {
      lastHref = window.location.href;
      onNavigate("update");
    };

    const handlePopState = (): void => {
      checkUrlChanged();
      onNavigate("update");
    };

    window.addEventListener("yt-navigate-start", handleNavigateStart);
    window.addEventListener("yt-navigate-finish", handleNavigateFinish);
    window.addEventListener("yt-page-data-updated", handleNavigateFinish);
    window.addEventListener("popstate", handlePopState);

    // Lightweight URL-change guard in case YouTube triggers history.pushState without yt-navigate-finish.
    const urlGuardTimer = window.setInterval(checkUrlChanged, 500);

    return () => {
      window.removeEventListener("yt-navigate-start", handleNavigateStart);
      window.removeEventListener("yt-navigate-finish", handleNavigateFinish);
      window.removeEventListener("yt-page-data-updated", handleNavigateFinish);
      window.removeEventListener("popstate", handlePopState);
      window.clearInterval(urlGuardTimer);
    };
  }
}
