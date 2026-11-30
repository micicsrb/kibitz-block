/**
 * Unit tests for Schema v1 validation, normalization, canonical channel IDs & eval non-blur invariant.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { describe, expect, it } from "vitest";
import {
  canonicalizeYoutubeChannelId,
  createChannelPresetKey,
  DEFAULT_USER_SETTINGS,
  normalizeChannelPreset,
  normalizeMaskDefinition,
  normalizeUserSettings,
  resolveEffectiveFill,
  sanitizeMaskStyle,
} from "../src/core/presets/schema.js";

describe("presets schema v1", () => {
  it("enforces role === 'eval' non-blur invariant everywhere", () => {
    expect(sanitizeMaskStyle("eval", "blur")).toBe("sampled");
    expect(sanitizeMaskStyle("lines", "blur")).toBe("blur");
    expect(sanitizeMaskStyle("custom", "blur")).toBe("blur");

    const evalMask = normalizeMaskDefinition({
      id: "m1",
      rect: { x: 0.05, y: 0.05, w: 0.03, h: 0.9 },
      role: "eval",
      style: "blur",
    });
    expect(evalMask?.style).toBe("sampled");

    const linesMask = normalizeMaskDefinition({
      id: "m2",
      rect: { x: 0.7, y: 0.1, w: 0.25, h: 0.2 },
      role: "lines",
      style: "blur",
    });
    expect(linesMask?.style).toBe("blur");

    const settings = normalizeUserSettings({ defaultMaskStyle: "blur" });
    expect(settings.defaultMaskStyle).toBe("sampled");
  });

  it("degrades sampled masks to Flat Dark Slate when canvas readback is blocked", () => {
    const degraded = resolveEffectiveFill(
      { role: "eval", style: "sampled" },
      { defaultSolidVariant: "black" },
      true,
    );
    expect(degraded).toEqual({ style: "solid", solidVariant: "slate" });

    // Explicit solid black remains solid black even when degraded
    const explicitBlack = resolveEffectiveFill(
      { role: "eval", style: "solid", solidVariant: "black" },
      { defaultSolidVariant: "slate" },
      true,
    );
    expect(explicitBlack).toEqual({ style: "solid", solidVariant: "black" });
  });

  it("canonicalizes YouTube @handles (lowercase) and /channel/UC... fallbacks", () => {
    expect(canonicalizeYoutubeChannelId("/@GothamChess")).toBe("@gothamchess");
    expect(canonicalizeYoutubeChannelId("https://www.youtube.com/@GothamChess/videos?sort=dd")).toBe(
      "@gothamchess",
    );
    expect(canonicalizeYoutubeChannelId("@STLChessClub")).toBe("@stlchessclub");
    expect(canonicalizeYoutubeChannelId("/channel/UCQHX6ViZmPsWiYSFAyS0a3Q")).toBe(
      "/channel/UCQHX6ViZmPsWiYSFAyS0a3Q",
    );
    expect(
      canonicalizeYoutubeChannelId("https://www.youtube.com/channel/UCQHX6ViZmPsWiYSFAyS0a3Q/live"),
    ).toBe("/channel/UCQHX6ViZmPsWiYSFAyS0a3Q");
    expect(canonicalizeYoutubeChannelId("/watch?v=abc")).toBeNull();
    expect(canonicalizeYoutubeChannelId("")).toBeNull();
  });

  it("validates and normalizes full ChannelPreset records", () => {
    const preset = normalizeChannelPreset({
      schemaVersion: 1,
      platform: "youtube",
      channelId: "/@GothamChess",
      displayName: "  GothamChess  ",
      updatedAt: 1700000000000,
      variants: [
        {
          id: "v1",
          name: "Recap",
          masks: [
            {
              id: "m1",
              rect: { x: 0.051234, y: 0.049999, w: 0.025678, h: 0.900012 },
              role: "eval",
              style: "blur",
            },
          ],
        },
      ],
    });

    expect(preset).toEqual({
      schemaVersion: 1,
      platform: "youtube",
      channelId: "@gothamchess",
      displayName: "GothamChess",
      updatedAt: 1700000000000,
      variants: [
        {
          id: "v1",
          name: "Recap",
          masks: [
            {
              id: "m1",
              rect: { x: 0.0512, y: 0.05, w: 0.0257, h: 0.9 },
              role: "eval",
              style: "sampled",
            },
          ],
        },
      ],
    });

    expect(createChannelPresetKey("youtube", preset!.channelId)).toBe(
      "preset:v1:youtube:@gothamchess",
    );

    // Reject wrong schemaVersion or empty variants
    expect(normalizeChannelPreset({ ...preset, schemaVersion: 2 })).toBeNull();
    expect(normalizeChannelPreset({ ...preset, variants: [] })).toBeNull();
  });

  it("normalizes UserSettings with safe defaults and clamped durations", () => {
    expect(normalizeUserSettings(null)).toEqual(DEFAULT_USER_SETTINGS);

    const custom = normalizeUserSettings({
      peekDurationMs: 999999,
      hoverPeekDelayMs: 1,
      defaultMaskStyle: "solid",
      defaultSolidVariant: "black",
    });
    expect(custom.peekDurationMs).toBe(15000);
    expect(custom.hoverPeekDelayMs).toBe(50);
    expect(custom.defaultMaskStyle).toBe("solid");
    expect(custom.defaultSolidVariant).toBe("black");
  });
});
