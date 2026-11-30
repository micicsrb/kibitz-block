/**
 * Main-frame YouTube & Twitch content orchestrator entrypoint.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import type { PlatformAdapter } from "../platforms/adapter.js";
import { TwitchAdapter } from "../platforms/twitch/twitch-adapter.js";
import { YouTubeAdapter } from "../platforms/youtube/youtube-adapter.js";
import { PlayerController } from "./player-controller.js";

interface WindowWithGuard extends Window {
  __KIBITZ_BLOCK_MAIN_INIT__?: boolean;
}

function selectMainAdapter(hostname: string): PlatformAdapter | null {
  const host = hostname.toLowerCase();
  if (host === "youtube.com" || host === "www.youtube.com" || host === "m.youtube.com") {
    return new YouTubeAdapter();
  }
  if (host === "twitch.tv" || host === "www.twitch.tv" || host === "m.twitch.tv") {
    return new TwitchAdapter();
  }
  return null;
}

const win = window as WindowWithGuard;
if (!win.__KIBITZ_BLOCK_MAIN_INIT__) {
  const adapter = selectMainAdapter(window.location.hostname);
  if (adapter) {
    win.__KIBITZ_BLOCK_MAIN_INIT__ = true;
    const controller = new PlayerController(adapter);
    void controller.init();
  }
}
