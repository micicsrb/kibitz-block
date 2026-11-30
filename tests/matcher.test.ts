/**
 * Unit tests for Smart Auto chess-only dormancy classifier & activation policy evaluator.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { describe, expect, it } from "vitest";
import {
  evaluateActivation,
  findChessKeywordSignal,
  isTwitchChessCategory,
  matchChessContext,
} from "../src/core/presets/matcher.js";

describe("matcher — Smart Auto chess-only dormancy classifier", () => {
  it("recognizes Twitch Chess category case-insensitively", () => {
    expect(isTwitchChessCategory("Chess")).toBe(true);
    expect(isTwitchChessCategory("  chess  ")).toBe(true);
    expect(isTwitchChessCategory("CHESS")).toBe(true);
    expect(isTwitchChessCategory("Just Chatting")).toBe(false);
    expect(isTwitchChessCategory("Auto Chess")).toBe(false);
    expect(isTwitchChessCategory(null)).toBe(false);

    const res = matchChessContext({
      platform: "twitch",
      twitchCategory: "Chess",
      title: "Late night stream!",
      channelDisplayName: "RandomStreamer",
    });
    expect(res).toEqual({
      isChess: true,
      reason: "twitch_category",
      matchedSignal: "Chess",
    });
  });

  it("activates immediately when channel already has a saved preset", () => {
    const res = matchChessContext({
      platform: "youtube",
      title: "Special Q&A Vlog #10",
      channelDisplayName: "MysteryCreator",
      hasSavedPreset: true,
    });
    expect(res.isChess).toBe(true);
    expect(res.reason).toBe("saved_preset");
  });

  it("matches curated chess keywords & creators in titles and channel names", () => {
    const positives = [
      "Magnus Carlsen Destroys Titled Tuesday!",
      "Guess the Eval #142 — Insane Endgame",
      "Stockfish 17 vs Human Grandmaster",
      "2024 Candidates Round 9 Recap",
      "Lichess 3+0 Blitz Arena",
      "Chess.com Rapid Speedrun to 2200",
      "Crazy Queen's Gambit Checkmate Trap",
      "1+0 Bullet Brawl Highlights",
      "GM Hikaru vs Daniel Naroditsky",
      "IM Eric Rosen Plays the Stafford Gambit",
      "Agadmator's Immortal Game Analysis",
    ];

    for (const title of positives) {
      expect(findChessKeywordSignal(title), `expected "${title}" to match`).not.toBeNull();
    }

    const byChannel = matchChessContext({
      platform: "youtube",
      title: "I Can't Believe This Happened",
      channelDisplayName: "GothamChess",
      channelId: "@gothamchess",
    });
    expect(byChannel.isChess).toBe(true);
    expect(byChannel.reason).toBe("keyword_channel");

    const byHandle = matchChessContext({
      platform: "youtube",
      title: "Watch This Today!",
      channelDisplayName: "Daily Broadcast",
      channelId: "@stlchessclub",
    });
    expect(byHandle.isChess).toBe(true);
    expect(byHandle.reason).toBe("keyword_channel");
  });

  it("stays dormant on non-chess videos and avoids substring false positives", () => {
    const negatives = [
      "Medieval Castle Architecture Documentary",
      "Retrieval Augmented Generation Explained",
      "Bulletproof Coffee Morning Routine",
      "Rapidly Scaling PostgreSQL in Production",
      "IM SO EXCITED FOR THIS UPDATE!!",
      "im building a mechanical keyboard",
      "Evaluating TypeScript 5.8 Compiler Changes",
      "Minecraft Hardcore Survival Episode 42",
      "Valorant Ranked Clutch Highlights",
      "Italian Pasta Cooking Tutorial",
      "Music Lo-fi Beats to Study To",
      "FM Radio Restoration Project",
    ];

    for (const title of negatives) {
      expect(findChessKeywordSignal(title), `expected "${title}" NOT to match`).toBeNull();
    }

    const res = matchChessContext({
      platform: "youtube",
      title: "Medieval Castle Architecture Documentary",
      channelDisplayName: "HistoryDaily",
      channelId: "@historydaily",
    });
    expect(res).toEqual({ isChess: false, reason: "none" });
  });

  it("evaluates activation modes and 1-click tab wake/pause overrides cleanly", () => {
    const nonChessCtx = {
      platform: "youtube" as const,
      title: "Cooking Pasta at Home",
      channelDisplayName: "ChefChannel",
    };

    // Smart Auto on non-chess -> dormant
    const dormant = evaluateActivation({
      settings: { enabled: true, activationMode: "smart_auto" },
      context: nonChessCtx,
      hasActiveMasks: false,
    });
    expect(dormant.active).toBe(false);
    expect(dormant.dormant).toBe(true);
    expect(dormant.reason).toBe("smart_auto_dormant");

    // 1-click Wake override activates dormant non-chess video
    const woken = evaluateActivation({
      settings: { enabled: true, activationMode: "smart_auto" },
      context: nonChessCtx,
      hasActiveMasks: false,
      tabOverride: "active",
    });
    expect(woken.active).toBe(true);
    expect(woken.dormant).toBe(false);
    expect(woken.reason).toBe("tab_override_active");

    // Always On activates non-chess video
    const alwaysOn = evaluateActivation({
      settings: { enabled: true, activationMode: "always_on" },
      context: nonChessCtx,
      hasActiveMasks: false,
    });
    expect(alwaysOn.active).toBe(true);
    expect(alwaysOn.reason).toBe("always_on");

    // 1-click Pause override pauses even an active chess video
    const paused = evaluateActivation({
      settings: { enabled: true, activationMode: "smart_auto" },
      context: {
        platform: "twitch",
        twitchCategory: "Chess",
        title: "Titled Tuesday",
      },
      hasActiveMasks: true,
      tabOverride: "paused",
    });
    expect(paused.active).toBe(false);
    expect(paused.reason).toBe("tab_override_paused");

    // Manual Only stays dormant on pages without masks (preventing YouTube progress bar hiding on non-chess videos)
    const manualOnlyDormant = evaluateActivation({
      settings: { enabled: true, activationMode: "manual_only" },
      context: nonChessCtx,
      hasActiveMasks: false,
    });
    expect(manualOnlyDormant.active).toBe(false);
    expect(manualOnlyDormant.dormant).toBe(true);
    expect(manualOnlyDormant.reason).toBe("manual_only_dormant");

    // Manual Only stays dormant even on a chess video if no masks exist yet (until user wakes or adds a mask)
    const manualOnlyChessNoMasks = evaluateActivation({
      settings: { enabled: true, activationMode: "manual_only" },
      context: {
        platform: "twitch",
        twitchCategory: "Chess",
        title: "Titled Tuesday",
      },
      hasActiveMasks: false,
    });
    expect(manualOnlyChessNoMasks.active).toBe(false);
    expect(manualOnlyChessNoMasks.dormant).toBe(true);
    expect(manualOnlyChessNoMasks.reason).toBe("manual_only_dormant");

    // Manual Only activates when masks exist, or when user wakes via tabOverride="active"
    const manualOnlyWithMasks = evaluateActivation({
      settings: { enabled: true, activationMode: "manual_only" },
      context: nonChessCtx,
      hasActiveMasks: true,
    });
    expect(manualOnlyWithMasks.active).toBe(true);
    expect(manualOnlyWithMasks.dormant).toBe(false);
    expect(manualOnlyWithMasks.reason).toBe("manual_only");

    const manualOnlyWoken = evaluateActivation({
      settings: { enabled: true, activationMode: "manual_only" },
      context: nonChessCtx,
      hasActiveMasks: false,
      tabOverride: "active",
    });
    expect(manualOnlyWoken.active).toBe(true);
    expect(manualOnlyWoken.dormant).toBe(false);
    expect(manualOnlyWoken.reason).toBe("tab_override_active");
  });

  it("enforces channelRules allow/block precedence over ActivationMode while per-tab Wake/Pause still overrides", () => {
    const nonChessChannel = {
      platform: "youtube" as const,
      channelId: "@chefchannel",
      channelDisplayName: "ChefChannel",
      title: "Cooking Pasta at Home",
    };

    const chessChannel = {
      platform: "twitch" as const,
      channelId: "gmhikaru",
      channelDisplayName: "GMHikaru",
      twitchCategory: "Chess",
      title: "Titled Tuesday!",
      hasSavedPreset: true,
      hasBundledPreset: true,
    };

    // "allow" forces active in Smart Auto on a non-chess channel and in Manual Only.
    const allowSmart = evaluateActivation({
      settings: {
        enabled: true,
        activationMode: "smart_auto",
        channelRules: { "youtube:@chefchannel": "allow" },
      },
      context: nonChessChannel,
      hasActiveMasks: false,
    });
    expect(allowSmart.active).toBe(true);
    expect(allowSmart.dormant).toBe(false);
    expect(allowSmart.reason).toBe("channel_rule_allow");

    const allowManual = evaluateActivation({
      settings: {
        enabled: true,
        activationMode: "manual_only",
        channelRules: { "youtube:@chefchannel": "allow" },
      },
      context: nonChessChannel,
      hasActiveMasks: false,
    });
    expect(allowManual.active).toBe(true);
    expect(allowManual.reason).toBe("channel_rule_allow");

    // "block" forces dormant/disabled even in Always On with Twitch Chess + saved/bundled presets.
    const blockAlwaysOn = evaluateActivation({
      settings: {
        enabled: true,
        activationMode: "always_on",
        channelRules: { "twitch:gmhikaru": "block" },
      },
      context: chessChannel,
      hasActiveMasks: true,
    });
    expect(blockAlwaysOn.active).toBe(false);
    expect(blockAlwaysOn.dormant).toBe(true);
    expect(blockAlwaysOn.reason).toBe("channel_rule_block");

    // Manual per-tab Wake/Pause still overrides channelRules for the current session only.
    const wakeOverBlock = evaluateActivation({
      settings: {
        enabled: true,
        activationMode: "always_on",
        channelRules: { "twitch:gmhikaru": "block" },
      },
      context: chessChannel,
      hasActiveMasks: false,
      tabOverride: "active",
    });
    expect(wakeOverBlock.active).toBe(true);
    expect(wakeOverBlock.reason).toBe("tab_override_active");

    const pauseOverAllow = evaluateActivation({
      settings: {
        enabled: true,
        activationMode: "smart_auto",
        channelRules: { "youtube:@chefchannel": "allow" },
      },
      context: nonChessChannel,
      hasActiveMasks: false,
      tabOverride: "paused",
    });
    expect(pauseOverAllow.active).toBe(false);
    expect(pauseOverAllow.reason).toBe("tab_override_paused");
  });
});
