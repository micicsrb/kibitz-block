/**
 * Scoped embed-frame content orchestrator (`youtube.com/embed/*`,
 * `www.youtube-nocookie.com/embed/*`, and `player.twitch.tv/*`).
 * Session-only manual masks; zero brittle cross-frame channel scrapers.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { EmbedAdapter } from "../platforms/embeds/embed-adapter.js";
import type { PageStatus, PopupToContentMessage } from "../platforms/webext/messaging.js";
import { PlayerController } from "./player-controller.js";

interface WindowWithEmbedGuard extends Window {
  __KIBITZ_BLOCK_EMBED_INIT__?: boolean;
}

export interface EmbedMessageEnv {
  visibilityState?: DocumentVisibilityState;
  innerWidth?: number;
  innerHeight?: number;
}

/**
 * Suppresses Popup message interception from placeholder/unclicked (`no_video`),
 * hidden, or tiny embed subframes so multi-embed pages route actions cleanly to the active player.
 */
export function shouldEmbedHandlePopupMessage(
  _message: PopupToContentMessage,
  status: Pick<PageStatus, "state">,
  env: EmbedMessageEnv = {},
): boolean {
  if (status.state === "no_video") {
    return false;
  }
  const visibilityState =
    env.visibilityState ?? (typeof document !== "undefined" ? document.visibilityState : "visible");
  const innerWidth =
    env.innerWidth ?? (typeof window !== "undefined" ? window.innerWidth : 0);
  const innerHeight =
    env.innerHeight ?? (typeof window !== "undefined" ? window.innerHeight : 0);

  if (visibilityState === "hidden" || innerWidth < 40 || innerHeight < 40) {
    return false;
  }
  return true;
}

if (typeof window !== "undefined") {
  const win = window as WindowWithEmbedGuard;
  if (!win.__KIBITZ_BLOCK_EMBED_INIT__) {
    const url = new URL(window.location.href);
    const adapter = new EmbedAdapter(url);
    if (!adapter.isExcludedUrl(url)) {
      win.__KIBITZ_BLOCK_EMBED_INIT__ = true;
      const controller = new PlayerController(adapter, {
        shouldHandlePopupMessage: (message, status) =>
          shouldEmbedHandlePopupMessage(message, status),
      });
      void controller.init();
    }
  }
}
