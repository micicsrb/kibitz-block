/**
 * Host platform adapter contract implemented by YouTube (Stage 1) and Twitch (Stage 2).
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import type { PlatformId } from "../core/types.js";

export interface ChannelInfo {
  /** Canonical channel ID (YouTube lowercase "@handle" or "/channel/UC..."). */
  channelId: string;
  /** Human-readable channel name if visible in the live DOM. */
  displayName?: string;
}

export interface PlatformAdapter {
  readonly platform: PlatformId;
  isExcludedUrl(url: URL): boolean;
  getVideoId(url: URL): string | null;
  getVideoElement(): HTMLVideoElement | null;
  getOverlayContainer(video: HTMLVideoElement): HTMLElement | null;
  getChannelInfo(expectedVideoId: string | null): ChannelInfo | null;
  observeNavigation(onNavigate: (reason: "start" | "update") => void): () => void;
}
