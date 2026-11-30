/**
 * Unit tests for Schema v1 validation, normalization, canonical channel IDs & eval non-blur invariant.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { describe, expect, it } from "vitest";
import {
  canonicalizeTwitchChannelId,
  canonicalizeYoutubeChannelId,
  createCachedRoiKey,
  createChannelPresetKey,
  createChannelRuleKey,
  DEFAULT_USER_SETTINGS,
  getChannelRule,
  normalizeCachedChannelRois,
  normalizeChannelPreset,
  normalizeChannelRules,
  normalizeMaskDefinition,
  normalizeRecordedPeekKey,
  normalizeUserSettings,
  parseChannelRuleKey,
  PLAYER_SHORTCUT_WARNINGS,
  resolveEffectiveFill,
  sanitizeMaskStyle,
  updateChannelRules,
  updateMaskDefinition,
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
      peekKey: "5",
      defaultMaskStyle: "solid",
      defaultSolidVariant: "black",
    });
    expect(custom.peekDurationMs).toBe(15000);
    expect(custom.hoverPeekDelayMs).toBe(150);
    expect(custom.peekKey).toBe("e");
    expect(custom.defaultMaskStyle).toBe("solid");
    expect(custom.defaultSolidVariant).toBe("black");
  });

  it("canonicalizes Twitch channel login slugs and rejects reserved Twitch routes", () => {
    expect(canonicalizeTwitchChannelId("GMHikaru")).toBe("gmhikaru");
    expect(canonicalizeTwitchChannelId("https://www.twitch.tv/Chess/videos")).toBe("chess");
    expect(canonicalizeTwitchChannelId("/BotezLive?referrer=raid")).toBe("botezlive");
    expect(canonicalizeTwitchChannelId("https://www.twitch.tv/directory/category/chess")).toBeNull();
    expect(canonicalizeTwitchChannelId("https://www.twitch.tv/videos/123456789")).toBeNull();
    expect(canonicalizeTwitchChannelId("https://www.twitch.tv/settings")).toBeNull();
    expect(canonicalizeTwitchChannelId("bad-slug!")).toBeNull();
  });

  it("validates recorded peek hotkeys against modifiers, digits 0-9, and dangerous keys", () => {
    expect(normalizeRecordedPeekKey("E")).toBe("e");
    expect(normalizeRecordedPeekKey("q")).toBe("q");
    expect(normalizeRecordedPeekKey("`")).toBe("`");
    for (const digit of ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]) {
      expect(normalizeRecordedPeekKey(digit)).toBeNull();
    }
    expect(normalizeRecordedPeekKey("Shift")).toBeNull();
    expect(normalizeRecordedPeekKey("Control")).toBeNull();
    expect(normalizeRecordedPeekKey("Alt")).toBeNull();
    expect(normalizeRecordedPeekKey("Meta")).toBeNull();
    expect(normalizeRecordedPeekKey(" ")).toBeNull();
    expect(normalizeRecordedPeekKey("Enter")).toBeNull();
    expect(normalizeRecordedPeekKey("Escape")).toBeNull();
    expect(normalizeRecordedPeekKey("Tab")).toBeNull();
    expect(normalizeRecordedPeekKey("F5")).toBeNull();

    for (const key of ["k", "j", "l", "f", "t", "m", "c", "i"]) {
      expect(PLAYER_SHORTCUT_WARNINGS[key]).toBeTruthy();
    }
  });

  it("updates mask role/style/rect in-place and falls back blur -> sampled when switching to eval", () => {
    const linesMask = normalizeMaskDefinition({
      id: "m2",
      rect: { x: 0.7, y: 0.1, w: 0.25, h: 0.2 },
      role: "lines",
      style: "blur",
    })!;

    // Switching a blurred Lines mask to Eval must coerce style from "blur" -> "sampled" (Auto).
    const switchedToEval = updateMaskDefinition(linesMask, { role: "eval" });
    expect(switchedToEval).toEqual({
      id: "m2",
      rect: { x: 0.7, y: 0.1, w: 0.25, h: 0.2 },
      role: "eval",
      style: "sampled",
    });

    // Redrawing rect preserves id, role, and style while normalizing coordinates to 4 decimals.
    const redrawn = updateMaskDefinition(linesMask, {
      rect: { x: 0.651234, y: 0.123456, w: 0.20001, h: 0.18009 },
    });
    expect(redrawn).toEqual({
      id: "m2",
      rect: { x: 0.6512, y: 0.1235, w: 0.2, h: 0.1801 },
      role: "lines",
      style: "blur",
    });

    // Switching to solid black sets solidVariant; switching back to sampled drops solidVariant.
    const solidBlack = updateMaskDefinition(linesMask, { style: "solid", solidVariant: "black" });
    expect(solidBlack?.solidVariant).toBe("black");
    const backToAuto = updateMaskDefinition(solidBlack!, { style: "sampled" });
    expect(backToAuto?.solidVariant).toBeUndefined();

    // Toggling hidden persists `hidden: true` and omits `hidden` when false/restored.
    const hiddenMask = updateMaskDefinition(linesMask, { hidden: true });
    expect(hiddenMask?.hidden).toBe(true);
    const restoredMask = updateMaskDefinition(hiddenMask!, { hidden: false });
    expect(restoredMask?.hidden).toBeUndefined();
  });

  it("normalizes optional hidden flag backward-compatibly in MaskDefinition and ChannelPreset", () => {
    const legacyMask = normalizeMaskDefinition({
      id: "m1",
      rect: { x: 0.04, y: 0.08, w: 0.02, h: 0.8 },
      role: "eval",
      style: "sampled",
    });
    expect(legacyMask?.hidden).toBeUndefined();

    const explicitlyFalse = normalizeMaskDefinition({
      id: "m1",
      rect: { x: 0.04, y: 0.08, w: 0.02, h: 0.8 },
      role: "eval",
      style: "sampled",
      hidden: false,
    });
    expect(explicitlyFalse?.hidden).toBeUndefined();

    const presetWithHidden = normalizeChannelPreset({
      schemaVersion: 1,
      platform: "youtube",
      channelId: "@gothamchess",
      updatedAt: 1700000000000,
      variants: [
        {
          id: "v1",
          name: "Recap",
          masks: [
            {
              id: "m1",
              rect: { x: 0.04, y: 0.08, w: 0.02, h: 0.8 },
              role: "eval",
              style: "sampled",
              hidden: true,
            },
          ],
        },
      ],
    });
    expect(presetWithHidden?.variants[0]?.masks[0]?.hidden).toBe(true);
  });

  it("migrates legacy Schema v1 UserSettings without autoDetectEnabled to default true", () => {
    const legacyStage2Settings = {
      schemaVersion: 1,
      enabled: true,
      activationMode: "smart_auto",
      defaultMaskStyle: "sampled",
      defaultSolidVariant: "slate",
      peekKey: "q",
      peekDurationMs: 4000,
      hoverPeekEnabled: true,
      hoverPeekDelayMs: 250,
      guessEvalEnabled: true,
      streamerMode: false,
      hideYoutubeProgressBar: true,
    };

    const migrated = normalizeUserSettings(legacyStage2Settings);
    expect(migrated.schemaVersion).toBe(1);
    expect(migrated.autoDetectEnabled).toBe(true);
    expect(migrated.peekHoveredBoardOnly).toBe(true);
    expect(migrated.peekKey).toBe("q");
    expect(migrated.guessEvalEnabled).toBe(true);

    const disabledAuto = normalizeUserSettings({
      ...legacyStage2Settings,
      autoDetectEnabled: false,
      peekHoveredBoardOnly: false,
    });
    expect(disabledAuto.autoDetectEnabled).toBe(false);
    expect(disabledAuto.peekHoveredBoardOnly).toBe(false);
  });

  it("preserves backward compatibility for legacy 'lines' and 'custom' mask roles in Schema v1", () => {
    const preset = normalizeChannelPreset({
      schemaVersion: 1,
      platform: "twitch",
      channelId: "gmhikaru",
      updatedAt: 1700000000000,
      variants: [
        {
          id: "v1",
          name: "Multi",
          masks: [
            { id: "m1", rect: { x: 0.02, y: 0.08, w: 0.02, h: 0.8 }, role: "eval", style: "sampled" },
            { id: "m2", rect: { x: 0.7, y: 0.1, w: 0.25, h: 0.2 }, role: "lines", style: "blur" },
            { id: "m3", rect: { x: 0.7, y: 0.35, w: 0.25, h: 0.15 }, role: "custom", style: "blur" },
          ],
        },
      ],
    });
    expect(preset?.variants[0]?.masks.map((m) => m.role)).toEqual(["eval", "lines", "custom"]);
    expect(preset?.variants[0]?.masks.map((m) => m.style)).toEqual(["sampled", "blur", "blur"]);
  });

  it("normalizes CachedChannelRois records and cache keys cleanly", () => {
    expect(createCachedRoiKey("youtube", "@gothamchess")).toBe("cache:v1:youtube:@gothamchess");
    expect(createCachedRoiKey("twitch", "gmhikaru")).toBe("cache:v1:twitch:gmhikaru");

    const normalized = normalizeCachedChannelRois({
      schemaVersion: 1,
      platform: "youtube",
      channelId: "/@GothamChess",
      lastAccessedAt: 1700000005000,
      rois: [
        {
          rect: { x: 0.00681, y: 0.00754, w: 0.02401, h: 0.98392 },
          boardSide: "right",
          aspectRatio: 1.777777,
          lastVerifiedAt: 1700000005000,
        },
      ],
    });

    expect(normalized).toEqual({
      schemaVersion: 1,
      platform: "youtube",
      channelId: "@gothamchess",
      lastAccessedAt: 1700000005000,
      rois: [
        {
          rect: { x: 0.0068, y: 0.0075, w: 0.024, h: 0.9839 },
          boardSide: "right",
          aspectRatio: 1.7778,
          lastVerifiedAt: 1700000005000,
        },
      ],
    });

    expect(normalizeCachedChannelRois({ ...normalized, schemaVersion: 2 })).toBeNull();
    expect(normalizeCachedChannelRois({ ...normalized, rois: [] })).toBeNull();
  });

  it("normalizes, canonicalizes, caps, and updates channelRules backward-compatibly", () => {
    expect(createChannelRuleKey("youtube", "/@GothamChess")).toBe("youtube:@gothamchess");
    expect(createChannelRuleKey("twitch", "GMHikaru")).toBe("twitch:gmhikaru");
    expect(parseChannelRuleKey("youtube:@GothamChess")).toEqual({
      platform: "youtube",
      channelId: "@gothamchess",
      key: "youtube:@gothamchess",
    });

    // Legacy UserSettings without channelRules migrates to {}.
    const migrated = normalizeUserSettings({ schemaVersion: 1, enabled: true });
    expect(migrated.channelRules).toEqual({});

    // Invalid keys/values are pruned; valid keys canonicalized and capped to maxRules.
    const normalized = normalizeChannelRules(
      {
        "youtube:/@ChanOne": "allow",
        "twitch:ChanTwo": "block",
        "twitch:ChanThree": "allow",
        "badplatform:foo": "allow",
        "twitch:settings": "block",
        "youtube:@invalidval": "maybe",
      },
      2,
    );
    expect(normalized).toEqual({
      "twitch:chantwo": "block",
      "twitch:chanthree": "allow",
    });

    // updateChannelRules sets, switches, and removes cleanly.
    let rules = updateChannelRules({}, "youtube", "@GothamChess", "allow");
    expect(getChannelRule(rules, "youtube", "@gothamchess")).toBe("allow");
    rules = updateChannelRules(rules, "youtube", "@gothamchess", "block");
    expect(getChannelRule(rules, "youtube", "@gothamchess")).toBe("block");
    rules = updateChannelRules(rules, "youtube", "@gothamchess", null);
    expect(getChannelRule(rules, "youtube", "@gothamchess")).toBeNull();
    expect(rules).toEqual({});
  });
});
