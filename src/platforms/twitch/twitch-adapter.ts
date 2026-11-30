/**
 * Twitch platform adapter: Live streams & VODs (`www.twitch.tv`, `m.twitch.tv`),
 * canonical lowercase login extraction, live game/category reader ("Chess"),
 * SPA route tracking, and Theater/Fullscreen/resize/PiP player mounting.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { canonicalizeTwitchChannelId } from "../../core/presets/schema.js";
import type { ChannelInfo, PageMetadata, PlatformAdapter } from "../adapter.js";

function isVisibleElement(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el.hidden) return false;
  if (el.closest("[hidden]")) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 || rect.height > 0;
}

/**
 * Parse Twitch Live or VOD identity directly from the current URL.
 */
function parseTwitchRoute(url: URL): {
  kind: "live" | "vod" | "none";
  videoId: string | null;
  urlChannelLogin: string | null;
} {
  const host = url.hostname.toLowerCase();
  if (host === "clips.twitch.tv") {
    return { kind: "none", videoId: null, urlChannelLogin: null };
  }

  const segments = url.pathname
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (segments.length === 0) {
    return { kind: "none", videoId: null, urlChannelLogin: null };
  }

  const seg0 = segments[0]!.toLowerCase();
  const seg1 = segments[1]?.toLowerCase() ?? "";
  const seg2 = segments[2] ?? "";

  // Standard VOD route: /videos/<numericId>
  if (seg0 === "videos" && /^\d+$/.test(seg1)) {
    return { kind: "vod", videoId: `vod:${seg1}`, urlChannelLogin: null };
  }

  // Channel-prefixed VOD route: /<channel>/video/<numericId>
  if (seg1 === "video" && /^\d+$/.test(seg2)) {
    const login = canonicalizeTwitchChannelId(seg0);
    return { kind: "vod", videoId: `vod:${seg2}`, urlChannelLogin: login };
  }

  // Explicitly exclude channel clip sub-routes: /<channel>/clip/<slug>
  if (seg1 === "clip" || seg1 === "clips") {
    return { kind: "none", videoId: null, urlChannelLogin: null };
  }

  // Standard Live channel route: /<login>
  if (segments.length === 1) {
    const login = canonicalizeTwitchChannelId(seg0);
    if (login) {
      return { kind: "live", videoId: `live:${login}`, urlChannelLogin: login };
    }
  }

  return { kind: "none", videoId: null, urlChannelLogin: null };
}

/**
 * Extract channel login + display name from live Twitch DOM (essential on /videos/<id> VOD pages
 * where the URL doesn't carry the channel login, and for human display name on live pages).
 */
function readLiveTwitchChannelFromDom(urlChannelLogin: string | null): ChannelInfo | null {
  const headerSelectors = [
    // Desktop live & VOD channel info header links
    '.channel-info-content a[href^="/"] h1',
    '[data-target="channel-header-right"] a[href^="/"]',
    'a[data-a-target="user-channel-header-item"][href^="/"]',
    '.metadata-layout__support a[href^="/"]',
    'main section a[href^="/"] h1',
    // Mobile Twitch header
    'header a[href^="/"] h1',
    'main a[href^="/"] h1',
  ];

  for (const selector of headerSelectors) {
    const nodes = document.querySelectorAll(selector);
    for (const node of nodes) {
      const anchor = node instanceof HTMLAnchorElement ? node : node.closest("a");
      if (!(anchor instanceof HTMLAnchorElement)) continue;
      if (!isVisibleElement(anchor)) continue;

      const href = anchor.getAttribute("href");
      if (!href) continue;

      const login = canonicalizeTwitchChannelId(href);
      if (!login) continue;

      // If URL explicitly identifies the channel (live route), ensure we don't accidentally
      // read a sidebar recommended channel link instead of the active stream header.
      if (urlChannelLogin && login !== urlChannelLogin) {
        continue;
      }

      const displayName = (node.textContent ?? anchor.textContent)?.trim() || undefined;
      return { channelId: login, displayName };
    }
  }

  // Fallback for live pages where header h1 exists without an wrapping anchor
  if (urlChannelLogin) {
    const h1 =
      document.querySelector(".channel-info-content h1") ??
      document.querySelector("main h1.tw-title") ??
      document.querySelector("main h1");
    const displayName = h1 && isVisibleElement(h1) ? h1.textContent?.trim() || undefined : undefined;
    return { channelId: urlChannelLogin, displayName };
  }

  return null;
}

/**
 * Read the live Twitch game/category name (e.g. "Chess") from the active stream or VOD DOM.
 */
function readTwitchCategoryFromDom(): string | null {
  const categorySelectors = [
    'a[data-a-target="stream-game-link"]',
    '.channel-info-content a[href^="/directory/category/"]',
    '.channel-info-content a[href^="/directory/game/"]',
    'main a[href^="/directory/category/"]',
    'main a[href^="/directory/game/"]',
  ];

  for (const selector of categorySelectors) {
    const nodes = document.querySelectorAll(selector);
    for (const node of nodes) {
      if (!(node instanceof HTMLAnchorElement)) continue;
      if (!isVisibleElement(node)) continue;

      const text = node.textContent?.trim();
      if (text && text.length > 0) {
        return text;
      }

      const href = node.getAttribute("href")?.toLowerCase() ?? "";
      if (href === "/directory/category/chess" || href === "/directory/game/chess") {
        return "Chess";
      }
    }
  }

  return null;
}

/**
 * Read the active Twitch stream or VOD title from the DOM.
 */
function readTwitchTitleFromDom(): { title: string | null; fromDom: boolean } {
  const titleSelectors = [
    '[data-a-target="stream-title"]',
    'h2[data-a-target="stream-title"]',
    ".channel-info-content h2",
    'main [data-test-selector="stream-info-card-component__subtitle"]',
  ];

  for (const selector of titleSelectors) {
    const el = document.querySelector(selector);
    if (el && isVisibleElement(el)) {
      const text = el.textContent?.trim();
      if (text && text.length > 0) {
        return { title: text, fromDom: true };
      }
    }
  }

  const docTitle = document.title.replace(/\s*-\s*Twitch\s*$/i, "").trim();
  return {
    title: docTitle.length > 0 && docTitle.toLowerCase() !== "twitch" ? docTitle : null,
    fromDom: false,
  };
}

export class TwitchAdapter implements PlatformAdapter {
  readonly platform = "twitch" as const;
  readonly isEmbed = false;

  getExclusionReason(url: URL): "unsupported" | null {
    if (url.hostname.toLowerCase() === "clips.twitch.tv") {
      return "unsupported";
    }
    return null;
  }

  isExcludedUrl(url: URL): boolean {
    return this.getExclusionReason(url) !== null;
  }

  getVideoId(url: URL): string | null {
    if (this.isExcludedUrl(url)) return null;
    return parseTwitchRoute(url).videoId;
  }

  getVideoElement(): HTMLVideoElement | null {
    const selectors = [
      '.video-player__container video',
      '[data-a-target="video-player"] video',
      ".video-player video",
      "main video",
    ];

    for (const selector of selectors) {
      const candidates = document.querySelectorAll(selector);
      let best: HTMLVideoElement | null = null;
      let bestArea = 0;

      for (const el of candidates) {
        if (!(el instanceof HTMLVideoElement)) continue;
        const rect = el.getBoundingClientRect();
        const area = rect.width * rect.height;
        if (area > bestArea) {
          bestArea = area;
          best = el;
        }
      }

      if (best) return best;
    }

    return null;
  }

  getOverlayContainer(video: HTMLVideoElement): HTMLElement | null {
    const container =
      video.closest<HTMLElement>(".video-player__container") ??
      video.closest<HTMLElement>('[data-a-target="video-player"]') ??
      video.closest<HTMLElement>(".video-player") ??
      video.parentElement;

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

  getChannelInfo(_expectedVideoId: string | null): ChannelInfo | null {
    const route = parseTwitchRoute(new URL(window.location.href));
    if (route.kind === "none") return null;
    return readLiveTwitchChannelFromDom(route.urlChannelLogin);
  }

  getPageMetadata(_expectedVideoId: string | null): PageMetadata {
    const titleInfo = readTwitchTitleFromDom();
    return {
      title: titleInfo.title,
      titleFromDom: titleInfo.fromDom,
      twitchCategory: readTwitchCategoryFromDom(),
    };
  }

  observeNavigation(onNavigate: (reason: "start" | "update") => void): () => void {
    let lastHref = window.location.href;
    let lastCategory = readTwitchCategoryFromDom();
    let lastTitle = readTwitchTitleFromDom().title;

    const checkRouteOrMetadata = (): void => {
      const currentHref = window.location.href;
      if (currentHref !== lastHref) {
        lastHref = currentHref;
        lastCategory = readTwitchCategoryFromDom();
        lastTitle = readTwitchTitleFromDom().title;
        onNavigate("start");
        return;
      }

      // Detect any live stream category transition (including "Chess" -> null) or stream title update.
      const currentCategory = readTwitchCategoryFromDom();
      const currentTitle = readTwitchTitleFromDom().title;
      if (currentCategory !== lastCategory || currentTitle !== lastTitle) {
        lastCategory = currentCategory;
        lastTitle = currentTitle;
        onNavigate("update");
      }
    };

    const handlePopState = (): void => {
      lastHref = window.location.href;
      lastCategory = readTwitchCategoryFromDom();
      lastTitle = readTwitchTitleFromDom().title;
      onNavigate("start");
    };

    window.addEventListener("popstate", handlePopState);
    // Twitch uses React Router history.pushState without custom navigation events.
    const urlGuardTimer = window.setInterval(checkRouteOrMetadata, 700);

    return () => {
      window.removeEventListener("popstate", handlePopState);
      window.clearInterval(urlGuardTimer);
    };
  }
}
