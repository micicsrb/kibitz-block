/**
 * Unit tests for curated bundled ROI presets and Smart Auto bundled-channel recognition.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { describe, expect, it } from "vitest";
import {
  BUNDLED_CHANNEL_PRESETS,
  findBundledChannelPreset,
  hasBundledChannelPreset,
} from "../src/core/presets/bundled-presets.js";
import { evaluateActivation, matchChessContext } from "../src/core/presets/matcher.js";
import { DEFAULT_USER_SETTINGS, normalizeChannelPreset } from "../src/core/presets/schema.js";
import {
  channelPresetToSharePayload,
  decodeShareCode,
  encodeShareCode,
  validateShareCodePayload,
} from "../src/core/presets/share-code.js";

describe("bundled-presets catalog", () => {
  it("contains 15-20 curated YouTube and Twitch chess channels with unique keys", () => {
    expect(BUNDLED_CHANNEL_PRESETS.length).toBeGreaterThanOrEqual(15);
    expect(BUNDLED_CHANNEL_PRESETS.length).toBeLessThanOrEqual(20);

    const ytCount = BUNDLED_CHANNEL_PRESETS.filter((p) => p.platform === "youtube").length;
    const twCount = BUNDLED_CHANNEL_PRESETS.filter((p) => p.platform === "twitch").length;
    expect(ytCount).toBeGreaterThanOrEqual(8);
    expect(twCount).toBeGreaterThanOrEqual(5);

    const keys = new Set(BUNDLED_CHANNEL_PRESETS.map((p) => `${p.platform}:${p.channelId}`));
    expect(keys.size).toBe(BUNDLED_CHANNEL_PRESETS.length);
  });

  it("passes Schema v1 validation strictly with verificationMode 'verified' and zero eval+blur violations", () => {
    for (const preset of BUNDLED_CHANNEL_PRESETS) {
      expect(preset.schemaVersion).toBe(1);
      expect(preset.variants.length).toBeGreaterThanOrEqual(1);

      const normalized = normalizeChannelPreset(preset);
      expect(normalized, `${preset.platform}:${preset.channelId} failed schema normalization`).toEqual(
        preset,
      );

      for (const variant of preset.variants) {
        expect(
          variant.verificationMode,
          `${preset.channelId}/${variant.id} must be verified`,
        ).toBe("verified");
        expect(variant.boardSide === "left" || variant.boardSide === "right").toBe(true);

        for (const mask of variant.masks) {
          expect(mask.role).toBe("eval");
          expect(mask.style).not.toBe("blur");
          expect(mask.verificationMode).toBe("verified");
          expect(mask.rect.x).toBeGreaterThanOrEqual(0);
          expect(mask.rect.y).toBeGreaterThanOrEqual(0);
          expect(mask.rect.x + mask.rect.w).toBeLessThanOrEqual(1);
          expect(mask.rect.y + mask.rect.h).toBeLessThanOrEqual(1);
        }
      }

      // Every bundled preset must also round-trip cleanly as a strict KB1: Share Code.
      const sharePayload = channelPresetToSharePayload(preset);
      const validated = validateShareCodePayload(sharePayload);
      expect(validated.ok, `${preset.channelId} failed ShareCode validation`).toBe(true);
      const encoded = encodeShareCode(sharePayload);
      const decoded = decodeShareCode(encoded);
      expect(decoded.ok).toBe(true);
    }
  });

  it("looks up bundled presets case-insensitively across YouTube handles and Twitch logins", () => {
    expect(findBundledChannelPreset("youtube", "@GothamChess")?.channelId).toBe("@gothamchess");
    expect(
      findBundledChannelPreset("youtube", "https://www.youtube.com/@JohnBartholomew/videos")?.channelId,
    ).toBe("@johnbartholomew");
    expect(findBundledChannelPreset("twitch", "GMHikaru")?.channelId).toBe("gmhikaru");
    expect(hasBundledChannelPreset("twitch", "imrosen")).toBe(true);
    expect(hasBundledChannelPreset("youtube", "@unknowncookingchannel")).toBe(false);
    expect(findBundledChannelPreset("twitch", "nonexistent_channel")).toBeNull();
  });

  it("wakes Smart Auto dormancy immediately for every bundled chess channel", () => {
    for (const preset of BUNDLED_CHANNEL_PRESETS) {
      const match = matchChessContext({
        platform: preset.platform,
        channelId: preset.channelId,
        channelDisplayName: "Unrelated Stream Name",
        title: "Special Morning Q&A Episode #12",
      });
      expect(
        match.isChess,
        `expected Smart Auto to recognize bundled channel ${preset.platform}:${preset.channelId}`,
      ).toBe(true);

      const decision = evaluateActivation({
        settings: DEFAULT_USER_SETTINGS,
        context: {
          platform: preset.platform,
          channelId: preset.channelId,
          title: "Special Morning Q&A Episode #12",
        },
        hasActiveMasks: false,
      });
      expect(decision.active).toBe(true);
      expect(decision.dormant).toBe(false);
    }
  });
});
