/**
 * Unit tests for KB1:<base64url> Preset Share Code encoding & strict validation/decoding.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { describe, expect, it } from "vitest";
import {
  channelPresetToSharePayload,
  decodeShareCode,
  encodeBase64Url,
  encodeShareCode,
  SHARE_CODE_PREFIX,
  sharePayloadToChannelPreset,
} from "../src/core/presets/share-code.js";
import type { ChannelPreset, ShareCodePayload } from "../src/core/types.js";

function makeRawKb1(obj: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  return `${SHARE_CODE_PREFIX}${encodeBase64Url(bytes)}`;
}

describe("KB1: Preset Share Code codec", () => {
  it("round-trips a multi-box ShareCodePayload with eval + blurred lines masks and Unicode names", () => {
    const payload: ShareCodePayload = {
      schemaVersion: 1,
      platform: "youtube",
      channelId: "@gothamchess",
      displayName: "GothamChess · Café ±",
      variants: [
        {
          id: "v1",
          name: "Recap Multi-Box",
          verificationMode: "static",
          boardSide: "right",
          aspectRatio: 1.7778,
          masks: [
            {
              id: "m1",
              rect: { x: 0.0421, y: 0.0312, w: 0.0285, h: 0.9375 },
              role: "eval",
              style: "sampled",
              label: "Eval Bar",
            },
            {
              id: "m2",
              rect: { x: 0.72, y: 0.08, w: 0.24, h: 0.19 },
              role: "lines",
              style: "blur",
              label: "Stockfish Lines",
            },
            {
              id: "m3",
              rect: { x: 0.72, y: 0.3, w: 0.24, h: 0.1 },
              role: "custom",
              style: "solid",
              solidVariant: "black",
            },
          ],
        },
      ],
    };

    const code = encodeShareCode(payload);
    expect(code.startsWith("KB1:")).toBe(true);
    // Must be URL-safe Base64 (no +, /, or = padding)
    expect(code.slice(4)).toMatch(/^[A-Za-z0-9_-]+$/);

    const decoded = decodeShareCode(code);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.payload).toEqual(payload);
    }
  });

  it("converts between ChannelPreset and ShareCodePayload seamlessly", () => {
    const preset: ChannelPreset = {
      schemaVersion: 1,
      platform: "twitch",
      channelId: "gmhikaru",
      displayName: "GMHikaru",
      updatedAt: 1730000000000,
      variants: [
        {
          id: "v1",
          name: "Live",
          masks: [
            {
              id: "m1",
              rect: { x: 0.02, y: 0.04, w: 0.025, h: 0.9 },
              role: "eval",
              style: "solid",
              solidVariant: "slate",
            },
          ],
        },
      ],
    };

    const code = encodeShareCode(channelPresetToSharePayload(preset));
    const decoded = decodeShareCode(`  ${code}  `);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      const rebuilt = sharePayloadToChannelPreset(decoded.payload);
      expect(rebuilt?.platform).toBe("twitch");
      expect(rebuilt?.channelId).toBe("gmhikaru");
      expect(rebuilt?.variants).toEqual(preset.variants);
    }
  });

  it("strictly REJECTS style === 'blur' on role === 'eval' masks (encode & decode)", () => {
    const illegalPayload: ShareCodePayload = {
      schemaVersion: 1,
      platform: "youtube",
      channelId: "@gothamchess",
      variants: [
        {
          id: "v1",
          name: "Bad Eval Blur",
          masks: [
            {
              id: "m1",
              rect: { x: 0.04, y: 0.04, w: 0.03, h: 0.9 },
              role: "eval",
              style: "blur",
            },
          ],
        },
      ],
    };

    expect(() => encodeShareCode(illegalPayload)).toThrow(/blur/i);

    const forgedCode = makeRawKb1(illegalPayload);
    const decoded = decodeShareCode(forgedCode);
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) {
      expect(decoded.error).toMatch(/blur/i);
    }
  });

  it("rejects bad prefixes, corrupted Base64URL, wrong schemaVersion, and out-of-bounds rects", () => {
    expect(decodeShareCode("").ok).toBe(false);
    expect(decodeShareCode("KB2:abc").ok).toBe(false);
    expect(decodeShareCode("KB1:not+valid/base64=").ok).toBe(false);
    expect(decodeShareCode("KB1:a").ok).toBe(false);

    // Wrong schemaVersion
    const wrongVer = makeRawKb1({
      schemaVersion: 2,
      variants: [
        {
          id: "v1",
          name: "Default",
          masks: [{ id: "m1", rect: { x: 0.1, y: 0.1, w: 0.03, h: 0.8 }, role: "eval", style: "sampled" }],
        },
      ],
    });
    expect(decodeShareCode(wrongVer).ok).toBe(false);

    // Out-of-bounds rect (x + w > 1)
    const oobRect = makeRawKb1({
      schemaVersion: 1,
      variants: [
        {
          id: "v1",
          name: "Default",
          masks: [{ id: "m1", rect: { x: 0.95, y: 0.1, w: 0.2, h: 0.8 }, role: "eval", style: "sampled" }],
        },
      ],
    });
    expect(decodeShareCode(oobRect).ok).toBe(false);

    // Negative origin
    const negOrigin = makeRawKb1({
      schemaVersion: 1,
      variants: [
        {
          id: "v1",
          name: "Default",
          masks: [{ id: "m1", rect: { x: -0.05, y: 0.1, w: 0.05, h: 0.8 }, role: "eval", style: "sampled" }],
        },
      ],
    });
    expect(decodeShareCode(negOrigin).ok).toBe(false);

    // Unknown platform
    const badPlatform = makeRawKb1({
      schemaVersion: 1,
      platform: "vimeo",
      variants: [
        {
          id: "v1",
          name: "Default",
          masks: [{ id: "m1", rect: { x: 0.1, y: 0.1, w: 0.03, h: 0.8 }, role: "eval", style: "sampled" }],
        },
      ],
    });
    expect(decodeShareCode(badPlatform).ok).toBe(false);
  });

  it("round-trips optional hidden flag backward-compatibly and rejects non-boolean hidden values", () => {
    const payload: ShareCodePayload = {
      schemaVersion: 1,
      platform: "youtube",
      channelId: "@gothamchess",
      variants: [
        {
          id: "v1",
          name: "Hidden Mask",
          masks: [
            {
              id: "m1",
              rect: { x: 0.04, y: 0.05, w: 0.025, h: 0.85 },
              role: "eval",
              style: "sampled",
              hidden: true,
            },
            {
              id: "m2",
              rect: { x: 0.72, y: 0.1, w: 0.24, h: 0.18 },
              role: "lines",
              style: "blur",
            },
          ],
        },
      ],
    };

    const code = encodeShareCode(payload);
    const decoded = decodeShareCode(code);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.payload.variants[0]?.masks[0]?.hidden).toBe(true);
      expect(decoded.payload.variants[0]?.masks[1]?.hidden).toBeUndefined();
    }

    const badHidden = makeRawKb1({
      schemaVersion: 1,
      variants: [
        {
          id: "v1",
          name: "Bad Hidden",
          masks: [
            {
              id: "m1",
              rect: { x: 0.1, y: 0.1, w: 0.03, h: 0.8 },
              role: "eval",
              style: "sampled",
              hidden: "yes",
            },
          ],
        },
      ],
    });
    expect(decodeShareCode(badHidden).ok).toBe(false);
  });

  it("strips empty variants on encode, rejects all-empty payloads, and round-trips customColor and manualBoardRect", () => {
    const preset: ChannelPreset = {
      schemaVersion: 1,
      platform: "youtube",
      channelId: "@gothamchess",
      displayName: "GothamChess",
      updatedAt: 1730000000000,
      activeVariantId: "v2",
      variants: [
        {
          id: "v1",
          name: "Empty Studio",
          masks: [],
        },
        {
          id: "v2",
          name: "Main Broadcast",
          manualBoardRect: { x: 0.12, y: 0.06, w: 0.52, h: 0.86 },
          masks: [
            {
              id: "m1",
              rect: { x: 0.04, y: 0.06, w: 0.025, h: 0.86 },
              role: "eval",
              style: "solid",
              customColor: "#2B3C4D",
            },
          ],
        },
      ],
    };

    const sharePayload = channelPresetToSharePayload(preset);
    expect(sharePayload.variants).toHaveLength(1);
    expect(sharePayload.variants[0]!.id).toBe("v2");

    // encodeShareCode also strips empty variants even if passed directly in payload.
    const code = encodeShareCode({
      schemaVersion: 1,
      platform: "youtube",
      channelId: "@gothamchess",
      variants: preset.variants,
    });
    const decoded = decodeShareCode(code);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.payload.schemaVersion).toBe(1);
      expect(decoded.payload.variants).toHaveLength(1);
      const v = decoded.payload.variants[0]!;
      expect(v.id).toBe("v2");
      expect(v.manualBoardRect).toEqual({ x: 0.12, y: 0.06, w: 0.52, h: 0.86 });
      expect(v.masks[0]!.customColor).toBe("#2b3c4d");
      expect(v.masks[0]!.solidVariant).toBe("slate");
    }

    // All-empty variants must throw on encode.
    expect(() =>
      encodeShareCode({
        schemaVersion: 1,
        variants: [
          { id: "v1", name: "Empty 1", masks: [] },
          { id: "v2", name: "Empty 2", masks: [] },
        ],
      }),
    ).toThrow(/empty/i);

    // Decoder still strictly rejects empty variants (v1.0.1 invariant).
    const forgedEmpty = makeRawKb1({
      schemaVersion: 1,
      variants: [{ id: "v1", name: "Empty", masks: [] }],
    });
    expect(decodeShareCode(forgedEmpty).ok).toBe(false);

    // Reject invalid customColor, alpha hex, non-solid customColor, hex in solidVariant, and OOB manualBoardRect.
    const badAlphaColor = makeRawKb1({
      schemaVersion: 1,
      variants: [
        {
          id: "v1",
          name: "Bad Color",
          masks: [
            {
              id: "m1",
              rect: { x: 0.1, y: 0.1, w: 0.03, h: 0.8 },
              role: "eval",
              style: "solid",
              solidVariant: "slate",
              customColor: "#12345680",
            },
          ],
        },
      ],
    });
    expect(decodeShareCode(badAlphaColor).ok).toBe(false);

    const colorOnSampled = makeRawKb1({
      schemaVersion: 1,
      variants: [
        {
          id: "v1",
          name: "Color On Sampled",
          masks: [
            {
              id: "m1",
              rect: { x: 0.1, y: 0.1, w: 0.03, h: 0.8 },
              role: "eval",
              style: "sampled",
              customColor: "#123456",
            },
          ],
        },
      ],
    });
    expect(decodeShareCode(colorOnSampled).ok).toBe(false);

    const hexInSolidVariant = makeRawKb1({
      schemaVersion: 1,
      variants: [
        {
          id: "v1",
          name: "Hex In SolidVariant",
          masks: [
            {
              id: "m1",
              rect: { x: 0.1, y: 0.1, w: 0.03, h: 0.8 },
              role: "eval",
              style: "solid",
              solidVariant: "#123456",
            },
          ],
        },
      ],
    });
    expect(decodeShareCode(hexInSolidVariant).ok).toBe(false);

    const badManualBoardRect = makeRawKb1({
      schemaVersion: 1,
      variants: [
        {
          id: "v1",
          name: "Bad Board Rect",
          manualBoardRect: { x: 0.8, y: 0.1, w: 0.5, h: 0.8 },
          masks: [
            {
              id: "m1",
              rect: { x: 0.1, y: 0.1, w: 0.03, h: 0.8 },
              role: "eval",
              style: "sampled",
            },
          ],
        },
      ],
    });
    expect(decodeShareCode(badManualBoardRect).ok).toBe(false);

    // Reject KB1 codes exceeding the channel-wide 24-mask cap or 8 KB sync storage limit.
    const overMaskCap = makeRawKb1({
      schemaVersion: 1,
      platform: "youtube",
      channelId: "@gothamchess",
      variants: Array.from({ length: 4 }, (_, vIdx) => ({
        id: `v${vIdx + 1}`,
        name: `Layout ${vIdx + 1}`,
        masks: Array.from({ length: 7 }, (_, mIdx) => ({
          id: `m${mIdx + 1}`,
          rect: { x: 0.05 + mIdx * 0.08, y: 0.1, w: 0.03, h: 0.7 },
          role: "eval",
          style: "solid",
          solidVariant: "slate",
        })),
      })),
    });
    const decodedOverCap = decodeShareCode(overMaskCap);
    expect(decodedOverCap.ok).toBe(false);
    if (!decodedOverCap.ok) {
      expect(decodedOverCap.error).toMatch(/24/);
    }

    const oversizedSyncBytes = makeRawKb1({
      schemaVersion: 1,
      platform: "youtube",
      channelId: "/channel/UC0123456789abcdefghijkl",
      displayName: "将".repeat(80),
      variants: Array.from({ length: 6 }, (_, vIdx) => ({
        id: `v${vIdx + 1}`,
        name: `${"棋".repeat(60)}${vIdx + 1}`,
        manualBoardRect: { x: 0.1425, y: 0.0625, w: 0.5255, h: 0.8755 },
        masks: Array.from({ length: 4 }, (_, mIdx) => ({
          id: `m${mIdx + 1}`,
          rect: { x: 0.05 + mIdx * 0.08, y: 0.1, w: 0.03, h: 0.7 },
          role: "eval",
          style: "solid",
          solidVariant: "slate",
          customColor: "#1a2b3c",
          verificationMode: "verified",
          boardSide: "right",
          hidden: true,
          label: "駒".repeat(24),
        })),
      })),
    });
    const decodedOversized = decodeShareCode(oversizedSyncBytes);
    expect(decodedOversized.ok).toBe(false);
    if (!decodedOversized.ok) {
      expect(decodedOversized.error).toMatch(/8 KB|length/i);
    }
  });
});
