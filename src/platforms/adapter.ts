/**
 * Host platform adapter contract implemented by YouTube, Twitch, and Embeds.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import type { PlatformId } from "../core/types.js";

export interface ChannelInfo {
  /** Canonical channel ID (YouTube lowercase "@handle" / "/channel/UC...", or Twitch lowercase login). */
  channelId: string;
  /** Human-readable channel name if visible in the live DOM. */
  displayName?: string;
}

export interface PageMetadata {
  /** Live video or stream title, if detectable in the DOM. */
  title: string | null;
  /** True when `title` came from a live DOM heading rather than the `document.title` fallback. */
  titleFromDom?: boolean;
  /** Live Twitch stream/VOD game category (e.g. "Chess"), null on non-Twitch platforms. */
  twitchCategory: string | null;
  /** Optional read-only channel hint from embed query parameters (never persisted on embeds). */
  embedChannelHint?: string | null;
}

export interface PlatformAdapter {
  readonly platform: PlatformId;
  /** True when running inside a scoped embed iframe (`youtube.com/embed/*`, `player.twitch.tv/*`, etc.). */
  readonly isEmbed?: boolean;
  isExcludedUrl(url: URL): boolean;
  getExclusionReason?(url: URL): "shorts" | "embed" | "unsupported" | null;
  getVideoId(url: URL): string | null;
  getVideoElement(): HTMLVideoElement | null;
  getOverlayContainer(video: HTMLVideoElement): HTMLElement | null;
  getChannelInfo(expectedVideoId: string | null): ChannelInfo | null;
  getPageMetadata(expectedVideoId: string | null): PageMetadata;
  observeNavigation(onNavigate: (reason: "start" | "update") => void): () => void;
}
