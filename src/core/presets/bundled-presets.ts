/**
 * Curated verified ROI layout hints for major chess YouTube channels and Twitch broadcasters.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * ZERO browser, WebExtension, DOM, or Node imports permitted in src/core/.
 * Every bundled layout variant strictly uses verificationMode: "verified" so candidate ROIs
 * are confirmed against live bar + chessboard structure before masking.
 */

import type { ChannelPreset, PlatformId } from "../types.js";
import { canonicalizeChannelId, SCHEMA_VERSION } from "./schema.js";

const CATALOG_UPDATED_AT = 1_767_225_600_000; // 2026-01-01T00:00:00.000Z
const ASPECT_16_9 = 1.7778;

export const BUNDLED_CHANNEL_PRESETS: readonly ChannelPreset[] = [
  // --- YouTube Channels (12) ---
  {
    schemaVersion: SCHEMA_VERSION,
    platform: "youtube",
    channelId: "@gothamchess",
    displayName: "GothamChess",
    updatedAt: CATALOG_UPDATED_AT,
    variants: [
      {
        id: "recap_left",
        name: "Chess.com Full Recap",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.0068, y: 0.0075, w: 0.024, h: 0.9839 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "studio_center",
        name: "Chess.com Studio Analysis",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.256, y: 0.0696, w: 0.0246, h: 0.8067 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
    ],
  },
  {
    schemaVersion: SCHEMA_VERSION,
    platform: "youtube",
    channelId: "@gmhikaru",
    displayName: "GMHikaru",
    updatedAt: CATALOG_UPDATED_AT,
    variants: [
      {
        id: "stream_center",
        name: "Chess.com Stream Layout",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.4592, y: 0.0673, w: 0.0207, h: 0.8677 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "analysis_left",
        name: "Chess.com Left Board",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.007, y: 0.015, w: 0.023, h: 0.97 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
    ],
  },
  {
    schemaVersion: SCHEMA_VERSION,
    platform: "youtube",
    channelId: "@chess",
    displayName: "Chess.com",
    updatedAt: CATALOG_UPDATED_AT,
    variants: [
      {
        id: "championship_dual",
        name: "Championship Broadcast",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.1569, y: 0.1329, w: 0.0149, h: 0.7468 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
          {
            id: "m2",
            rect: { x: 0.8211, y: 0.622, w: 0.0052, h: 0.2566 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "speed_chess",
        name: "Speed Chess Broadcast",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.2832, y: 0.1318, w: 0.0142, h: 0.748 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "studio_dual",
        name: "Studio Dual Board",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.0326, y: 0.1145, w: 0.0233, h: 0.7445 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
          {
            id: "m2",
            rect: { x: 0.7893, y: 0.5771, w: 0.0078, h: 0.2819 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "event_webcam",
        name: "Event Webcam Layout",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.256, y: 0.0696, w: 0.0246, h: 0.8067 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
    ],
  },
  {
    schemaVersion: SCHEMA_VERSION,
    platform: "youtube",
    channelId: "@agadmator",
    displayName: "agadmator",
    updatedAt: CATALOG_UPDATED_AT,
    variants: [
      {
        id: "lichess_right",
        name: "Lichess Analysis",
        aspectRatio: ASPECT_16_9,
        boardSide: "left",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.7499, y: 0.0949, w: 0.0129, h: 0.8677 },
            role: "eval",
            style: "sampled",
            boardSide: "left",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "analysis_left",
        name: "Left Eval Analysis",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.032, y: 0.065, w: 0.018, h: 0.87 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
    ],
  },
  {
    schemaVersion: SCHEMA_VERSION,
    platform: "youtube",
    channelId: "@danielnaroditskygm",
    displayName: "Daniel Naroditsky",
    updatedAt: CATALOG_UPDATED_AT,
    variants: [
      {
        id: "chesscom_left",
        name: "Chess.com Speedrun",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.007, y: 0.02, w: 0.023, h: 0.96 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "chesscom_center",
        name: "Chess.com Centered",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.2547, y: 0.0616, w: 0.0207, h: 0.8182 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
    ],
  },
  {
    schemaVersion: SCHEMA_VERSION,
    platform: "youtube",
    channelId: "@ericrosen",
    displayName: "Eric Rosen",
    updatedAt: CATALOG_UPDATED_AT,
    variants: [
      {
        id: "lichess_standard",
        name: "Lichess Standard",
        aspectRatio: ASPECT_16_9,
        boardSide: "left",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.7499, y: 0.0949, w: 0.0129, h: 0.8677 },
            role: "eval",
            style: "sampled",
            boardSide: "left",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "lichess_compact",
        name: "Lichess Compact",
        aspectRatio: ASPECT_16_9,
        boardSide: "left",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.6797, y: 0.0556, w: 0.0133, h: 0.7708 },
            role: "eval",
            style: "sampled",
            boardSide: "left",
            verificationMode: "verified",
          },
        ],
      },
    ],
  },
  {
    schemaVersion: SCHEMA_VERSION,
    platform: "youtube",
    channelId: "@johnbartholomew",
    displayName: "John Bartholomew",
    updatedAt: CATALOG_UPDATED_AT,
    variants: [
      {
        id: "lichess_analysis",
        name: "Lichess Analysis",
        aspectRatio: ASPECT_16_9,
        boardSide: "left",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.7499, y: 0.0949, w: 0.0129, h: 0.8677 },
            role: "eval",
            style: "sampled",
            boardSide: "left",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "chesscom_left",
        name: "Chess.com Analysis",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.007, y: 0.02, w: 0.023, h: 0.96 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
    ],
  },
  {
    schemaVersion: SCHEMA_VERSION,
    platform: "youtube",
    channelId: "@stlchessclub",
    displayName: "Saint Louis Chess Club",
    updatedAt: CATALOG_UPDATED_AT,
    variants: [
      {
        id: "broadcast_left",
        name: "Live Broadcast Left",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.0326, y: 0.1145, w: 0.0233, h: 0.7445 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "broadcast_center",
        name: "Studio Center Board",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.2877, y: 0.1594, w: 0.0207, h: 0.6686 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
    ],
  },
  {
    schemaVersion: SCHEMA_VERSION,
    platform: "youtube",
    channelId: "@chessbaseindiaofficial",
    displayName: "ChessBase India",
    updatedAt: CATALOG_UPDATED_AT,
    variants: [
      {
        id: "lichess_broadcast",
        name: "Lichess Broadcast Dual",
        aspectRatio: ASPECT_16_9,
        boardSide: "left",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.4864, y: 0.0765, w: 0.0246, h: 0.8458 },
            role: "eval",
            style: "sampled",
            boardSide: "left",
            verificationMode: "verified",
          },
          {
            id: "m2",
            rect: { x: 0.9822, y: 0.5529, w: 0.0091, h: 0.3682 },
            role: "eval",
            style: "sampled",
            boardSide: "left",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "tour_broadcast",
        name: "Tournament Broadcast",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.0424, y: 0.1352, w: 0.0162, h: 0.6824 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
    ],
  },
  {
    schemaVersion: SCHEMA_VERSION,
    platform: "youtube",
    channelId: "@anishgiriofficial",
    displayName: "Anish Giri",
    updatedAt: CATALOG_UPDATED_AT,
    variants: [
      {
        id: "lichess_compact",
        name: "Lichess Analysis",
        aspectRatio: ASPECT_16_9,
        boardSide: "left",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.6797, y: 0.0556, w: 0.0133, h: 0.7708 },
            role: "eval",
            style: "sampled",
            boardSide: "left",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "chesscom_left",
        name: "Chess.com Recap",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.007, y: 0.02, w: 0.023, h: 0.96 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
    ],
  },
  {
    schemaVersion: SCHEMA_VERSION,
    platform: "youtube",
    channelId: "@botezlive",
    displayName: "BotezLive",
    updatedAt: CATALOG_UPDATED_AT,
    variants: [
      {
        id: "stream_overlay",
        name: "Chess.com Stream",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.3388, y: 0.1133, w: 0.0091, h: 0.5282 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "event_center",
        name: "Event Center Board",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.256, y: 0.0696, w: 0.0246, h: 0.8067 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
    ],
  },
  {
    schemaVersion: SCHEMA_VERSION,
    platform: "youtube",
    channelId: "@fide_chess",
    displayName: "FIDE Chess",
    updatedAt: CATALOG_UPDATED_AT,
    variants: [
      {
        id: "wcc_broadcast",
        name: "World Championship",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.1569, y: 0.1329, w: 0.0149, h: 0.7468 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "lichess_dual",
        name: "Broadcast Lichess Layout",
        aspectRatio: ASPECT_16_9,
        boardSide: "left",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.4864, y: 0.0765, w: 0.0246, h: 0.8458 },
            role: "eval",
            style: "sampled",
            boardSide: "left",
            verificationMode: "verified",
          },
          {
            id: "m2",
            rect: { x: 0.9822, y: 0.5529, w: 0.0091, h: 0.3682 },
            role: "eval",
            style: "sampled",
            boardSide: "left",
            verificationMode: "verified",
          },
        ],
      },
    ],
  },

  // --- Twitch Broadcasters (8) ---
  {
    schemaVersion: SCHEMA_VERSION,
    platform: "twitch",
    channelId: "gmhikaru",
    displayName: "GMHikaru",
    updatedAt: CATALOG_UPDATED_AT,
    variants: [
      {
        id: "live_center",
        name: "Chess.com Live Stream",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.4592, y: 0.0673, w: 0.0207, h: 0.8677 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "live_event",
        name: "Chess.com Event",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.2547, y: 0.0616, w: 0.0207, h: 0.8182 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
    ],
  },
  {
    schemaVersion: SCHEMA_VERSION,
    platform: "twitch",
    channelId: "chess",
    displayName: "Chess",
    updatedAt: CATALOG_UPDATED_AT,
    variants: [
      {
        id: "championship_dual",
        name: "Championship Broadcast",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.1569, y: 0.1329, w: 0.0149, h: 0.7468 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
          {
            id: "m2",
            rect: { x: 0.8211, y: 0.622, w: 0.0052, h: 0.2566 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "speed_chess",
        name: "Speed Chess Championship",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.2832, y: 0.1318, w: 0.0142, h: 0.748 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "studio_dual",
        name: "Olympiad Studio Dual",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.0326, y: 0.1145, w: 0.0233, h: 0.7445 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
          {
            id: "m2",
            rect: { x: 0.7893, y: 0.5771, w: 0.0078, h: 0.2819 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "tour_dual",
        name: "Tour Broadcast Dual",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.0424, y: 0.1352, w: 0.0162, h: 0.6824 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
          {
            id: "m2",
            rect: { x: 0.7699, y: 0.569, w: 0.0065, h: 0.3165 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
    ],
  },
  {
    schemaVersion: SCHEMA_VERSION,
    platform: "twitch",
    channelId: "gothamchess",
    displayName: "GothamChess",
    updatedAt: CATALOG_UPDATED_AT,
    variants: [
      {
        id: "live_left",
        name: "Chess.com Full Left",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.0068, y: 0.0075, w: 0.024, h: 0.9839 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "live_center",
        name: "Chess.com Centered",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.256, y: 0.0696, w: 0.0246, h: 0.8067 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
    ],
  },
  {
    schemaVersion: SCHEMA_VERSION,
    platform: "twitch",
    channelId: "botezlive",
    displayName: "BotezLive",
    updatedAt: CATALOG_UPDATED_AT,
    variants: [
      {
        id: "stream_compact",
        name: "Chess.com Stream",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.3388, y: 0.1133, w: 0.0091, h: 0.5282 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "stream_full",
        name: "Chess.com Event",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.256, y: 0.0696, w: 0.0246, h: 0.8067 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
    ],
  },
  {
    schemaVersion: SCHEMA_VERSION,
    platform: "twitch",
    channelId: "gmnaroditsky",
    displayName: "GMNaroditsky",
    updatedAt: CATALOG_UPDATED_AT,
    variants: [
      {
        id: "chesscom_left",
        name: "Chess.com Live",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.007, y: 0.02, w: 0.023, h: 0.96 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "lichess_right",
        name: "Lichess Live",
        aspectRatio: ASPECT_16_9,
        boardSide: "left",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.7499, y: 0.0949, w: 0.0129, h: 0.8677 },
            role: "eval",
            style: "sampled",
            boardSide: "left",
            verificationMode: "verified",
          },
        ],
      },
    ],
  },
  {
    schemaVersion: SCHEMA_VERSION,
    platform: "twitch",
    channelId: "imrosen",
    displayName: "IMRosen",
    updatedAt: CATALOG_UPDATED_AT,
    variants: [
      {
        id: "lichess_standard",
        name: "Lichess Live",
        aspectRatio: ASPECT_16_9,
        boardSide: "left",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.7499, y: 0.0949, w: 0.0129, h: 0.8677 },
            role: "eval",
            style: "sampled",
            boardSide: "left",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "lichess_compact",
        name: "Lichess Compact",
        aspectRatio: ASPECT_16_9,
        boardSide: "left",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.6797, y: 0.0556, w: 0.0133, h: 0.7708 },
            role: "eval",
            style: "sampled",
            boardSide: "left",
            verificationMode: "verified",
          },
        ],
      },
    ],
  },
  {
    schemaVersion: SCHEMA_VERSION,
    platform: "twitch",
    channelId: "chessbrah",
    displayName: "chessbrah",
    updatedAt: CATALOG_UPDATED_AT,
    variants: [
      {
        id: "chesscom_left",
        name: "Chess.com Left Board",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.007, y: 0.02, w: 0.023, h: 0.96 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "chesscom_center",
        name: "Chess.com Stream Center",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.2877, y: 0.1594, w: 0.0207, h: 0.6686 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
    ],
  },
  {
    schemaVersion: SCHEMA_VERSION,
    platform: "twitch",
    channelId: "annacramling",
    displayName: "AnnaCramling",
    updatedAt: CATALOG_UPDATED_AT,
    variants: [
      {
        id: "chesscom_center",
        name: "Chess.com Stream",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.256, y: 0.0696, w: 0.0246, h: 0.8067 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
      {
        id: "chesscom_left",
        name: "Chess.com Left Board",
        aspectRatio: ASPECT_16_9,
        boardSide: "right",
        verificationMode: "verified",
        masks: [
          {
            id: "m1",
            rect: { x: 0.007, y: 0.02, w: 0.023, h: 0.96 },
            role: "eval",
            style: "sampled",
            boardSide: "right",
            verificationMode: "verified",
          },
        ],
      },
    ],
  },
];

const BUNDLED_PRESET_INDEX = (() => {
  const map = new Map<string, ChannelPreset>();
  for (const preset of BUNDLED_CHANNEL_PRESETS) {
    map.set(`${preset.platform}:${preset.channelId}`, preset);
  }
  return map;
})();

/**
 * Look up a curated bundled preset for a platform + canonical (or raw) channel identifier.
 */
export function findBundledChannelPreset(
  platform: PlatformId,
  channelId: string | null | undefined,
): ChannelPreset | null {
  if (!channelId) return null;
  const canonical = canonicalizeChannelId(platform, channelId);
  if (!canonical) return null;
  return BUNDLED_PRESET_INDEX.get(`${platform}:${canonical}`) ?? null;
}

/**
 * Returns true if the given platform + channelId exists in the curated bundled catalog.
 */
export function hasBundledChannelPreset(
  platform: PlatformId,
  channelId: string | null | undefined,
): boolean {
  return findBundledChannelPreset(platform, channelId) !== null;
}
