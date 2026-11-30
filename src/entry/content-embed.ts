/**
 * Scoped embed-frame content orchestrator (`youtube.com/embed/*`,
 * `www.youtube-nocookie.com/embed/*`, and `player.twitch.tv/*`).
 * Session-only manual masks; zero brittle cross-frame channel scrapers.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { EmbedAdapter } from "../platforms/embeds/embed-adapter.js";
import { PlayerController } from "./player-controller.js";

interface WindowWithEmbedGuard extends Window {
  __KIBITZ_BLOCK_EMBED_INIT__?: boolean;
}

const win = window as WindowWithEmbedGuard;
if (!win.__KIBITZ_BLOCK_EMBED_INIT__) {
  const url = new URL(window.location.href);
  const adapter = new EmbedAdapter(url);
  if (!adapter.isExcludedUrl(url)) {
    win.__KIBITZ_BLOCK_EMBED_INIT__ = true;
    const controller = new PlayerController(adapter);
    void controller.init();
  }
}
