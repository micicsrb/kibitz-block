/**
 * Compact KB1:<url-safe-base64> Preset Share Code encoder & strict validator/decoder.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * ZERO browser, WebExtension, or DOM references permitted in src/core/.
 */

import { normalizeRect, round4 } from "../geometry/content-rect.js";
import type {
  ChannelPreset,
  LayoutVariant,
  MaskDefinition,
  MaskFillStyle,
  MaskRole,
  NormalizedRect,
  PlatformId,
  ShareCodePayload,
  SolidColorVariant,
} from "../types.js";
import {
  canonicalizeChannelId,
  countTotalPresetMasks,
  estimateChannelPresetSyncBytes,
  MAX_MASK_LABEL_LENGTH,
  MAX_MASKS_PER_USER_LAYOUT,
  MAX_TOTAL_MASKS_PER_CHANNEL,
  MAX_USER_LAYOUTS_PER_CHANNEL,
  normalizeChannelPreset,
  normalizeOpaqueHexColor,
  SCHEMA_VERSION,
  SYNC_QUOTA_BYTES_PER_ITEM,
} from "./schema.js";

export const SHARE_CODE_PREFIX = "KB1:";
const MAX_SHARE_CODE_LENGTH = 11_000;
const MAX_VARIANTS = MAX_USER_LAYOUTS_PER_CHANNEL;
const MAX_MASKS_PER_VARIANT = MAX_MASKS_PER_USER_LAYOUT;
const WORST_CASE_CHANNEL_ID_FOR_QUOTA_ESTIMATE = "/channel/UC0123456789abcdefghijkl";

const BASE64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

const BASE64URL_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64URL_ALPHABET.length; i++) {
    table[BASE64URL_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

const VALID_PLATFORMS = new Set<PlatformId>(["youtube", "twitch"]);
const VALID_ROLES = new Set<MaskRole>(["eval", "lines", "custom"]);
const VALID_STYLES = new Set<MaskFillStyle>(["sampled", "solid", "blur"]);
const VALID_SOLID_VARIANTS = new Set<SolidColorVariant>(["slate", "black"]);

export type ShareCodeDecodeResult =
  | { ok: true; payload: ShareCodePayload }
  | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Pure UTF-8 encoder (zero Node Buffer or DOM globals).
 */
function encodeUtf8(str: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i++) {
    let codePoint = str.charCodeAt(i);
    if (codePoint >= 0xd800 && codePoint <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        codePoint = ((codePoint - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i += 1;
      }
    }

    if (codePoint <= 0x7f) {
      bytes.push(codePoint);
    } else if (codePoint <= 0x7ff) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint <= 0xffff) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

/**
 * Pure strict UTF-8 decoder (rejects malformed byte sequences).
 */
function decodeUtf8(bytes: Uint8Array): string | null {
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i]!;
    if (b0 <= 0x7f) {
      out += String.fromCharCode(b0);
      i += 1;
    } else if ((b0 & 0xe0) === 0xc0) {
      if (i + 1 >= bytes.length) return null;
      const b1 = bytes[i + 1]!;
      if ((b1 & 0xc0) !== 0x80) return null;
      const cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
      if (cp < 0x80) return null; // Overlong sequence
      out += String.fromCharCode(cp);
      i += 2;
    } else if ((b0 & 0xf0) === 0xe0) {
      if (i + 2 >= bytes.length) return null;
      const b1 = bytes[i + 1]!;
      const b2 = bytes[i + 2]!;
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) return null;
      const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
      if (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff)) return null;
      out += String.fromCharCode(cp);
      i += 3;
    } else if ((b0 & 0xf8) === 0xf0) {
      if (i + 3 >= bytes.length) return null;
      const b1 = bytes[i + 1]!;
      const b2 = bytes[i + 2]!;
      const b3 = bytes[i + 3]!;
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) return null;
      const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      if (cp < 0x10000 || cp > 0x10ffff) return null;
      const offset = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff));
      i += 4;
    } else {
      return null;
    }
  }
  return out;
}

/**
 * Pure URL-safe Base64 (RFC 4648 §5, unpadded) encoder.
 */
export function encodeBase64Url(bytes: Uint8Array): string {
  let out = "";
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i]!;
    const hasB1 = i + 1 < len;
    const hasB2 = i + 2 < len;
    const b1 = hasB1 ? bytes[i + 1]! : 0;
    const b2 = hasB2 ? bytes[i + 2]! : 0;

    out += BASE64URL_ALPHABET[b0 >> 2];
    out += BASE64URL_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
    if (hasB1) {
      out += BASE64URL_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)];
    }
    if (hasB2) {
      out += BASE64URL_ALPHABET[b2 & 0x3f];
    }
  }
  return out;
}

/**
 * Pure strict URL-safe Base64 (unpadded) decoder.
 */
export function decodeBase64Url(encoded: string): Uint8Array | null {
  if (encoded.length === 0 || encoded.length % 4 === 1) {
    return null;
  }

  const outLen = Math.floor((encoded.length * 3) / 4);
  const out = new Uint8Array(outLen);
  let outIdx = 0;

  for (let i = 0; i < encoded.length; i += 4) {
    const c0 = encoded.charCodeAt(i);
    const c1 = encoded.charCodeAt(i + 1);
    const v0 = c0 < 128 ? BASE64URL_LOOKUP[c0]! : -1;
    const v1 = c1 < 128 ? BASE64URL_LOOKUP[c1]! : -1;
    if (v0 < 0 || v1 < 0) return null;

    const rem = encoded.length - i;
    if (rem === 2) {
      // Lower 4 bits of v1 must be zero in canonical unpadded Base64URL
      if ((v1 & 0x0f) !== 0) return null;
      out[outIdx++] = (v0 << 2) | (v1 >> 4);
    } else if (rem === 3) {
      const c2 = encoded.charCodeAt(i + 2);
      const v2 = c2 < 128 ? BASE64URL_LOOKUP[c2]! : -1;
      if (v2 < 0 || (v2 & 0x03) !== 0) return null;
      out[outIdx++] = (v0 << 2) | (v1 >> 4);
      out[outIdx++] = ((v1 & 0x0f) << 4) | (v2 >> 2);
    } else {
      const c2 = encoded.charCodeAt(i + 2);
      const c3 = encoded.charCodeAt(i + 3);
      const v2 = c2 < 128 ? BASE64URL_LOOKUP[c2]! : -1;
      const v3 = c3 < 128 ? BASE64URL_LOOKUP[c3]! : -1;
      if (v2 < 0 || v3 < 0) return null;
      out[outIdx++] = (v0 << 2) | (v1 >> 4);
      out[outIdx++] = ((v1 & 0x0f) << 4) | (v2 >> 2);
      out[outIdx++] = ((v2 & 0x03) << 6) | v3;
    }
  }

  return out;
}

function validateStrictRect(
  input: unknown,
  fieldPath: string,
): { ok: true; rect: NormalizedRect } | { ok: false; error: string } {
  if (!isRecord(input)) {
    return { ok: false, error: `${fieldPath} must be an object.` };
  }

  const { x, y, w, h } = input;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof w !== "number" ||
    typeof h !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(w) ||
    !Number.isFinite(h)
  ) {
    return { ok: false, error: `${fieldPath} coordinates must be finite numbers.` };
  }

  if (x < 0 || x > 1 || y < 0 || y > 1) {
    return { ok: false, error: `${fieldPath} origin (x, y) must be within [0, 1].` };
  }

  if (w <= 0 || w > 1 || h <= 0 || h > 1) {
    return { ok: false, error: `${fieldPath} size (w, h) must be within (0, 1].` };
  }

  // Allow tiny 1e-4 tolerance for floating point sum while rejecting clearly out-of-frame boxes.
  if (x + w > 1.0001 || y + h > 1.0001) {
    return { ok: false, error: `${fieldPath} extends outside [0, 1] video bounds.` };
  }

  const normalized = normalizeRect({ x, y, w, h });
  if (!normalized) {
    return { ok: false, error: `${fieldPath} collapses to empty area after 4-decimal rounding.` };
  }

  return { ok: true, rect: normalized };
}

function validateStrictMask(
  input: unknown,
  path: string,
): { ok: true; mask: MaskDefinition } | { ok: false; error: string } {
  if (!isRecord(input)) {
    return { ok: false, error: `${path} must be an object.` };
  }

  if (typeof input.id !== "string" || input.id.trim().length === 0 || input.id.trim().length > 32) {
    return { ok: false, error: `${path}.id must be a non-empty string (<= 32 chars).` };
  }

  if (typeof input.role !== "string" || !VALID_ROLES.has(input.role as MaskRole)) {
    return { ok: false, error: `${path}.role must be "eval", "lines", or "custom".` };
  }
  const role = input.role as MaskRole;

  if (typeof input.style !== "string" || !VALID_STYLES.has(input.style as MaskFillStyle)) {
    return { ok: false, error: `${path}.style must be "sampled", "solid", or "blur".` };
  }
  const style = input.style as MaskFillStyle;

  // Strict security/anti-leak rule: REJECT frosted blur on eval masks rather than silently coercing.
  if (role === "eval" && style === "blur") {
    return {
      ok: false,
      error: `${path} uses style "blur" on an "eval" mask, which is disallowed because blur leaks eval ratios.`,
    };
  }

  const rectResult = validateStrictRect(input.rect, `${path}.rect`);
  if (!rectResult.ok) {
    return rectResult;
  }

  const mask: MaskDefinition = {
    id: input.id.trim(),
    rect: rectResult.rect,
    role,
    style,
  };

  if (input.solidVariant !== undefined) {
    if (
      typeof input.solidVariant !== "string" ||
      !VALID_SOLID_VARIANTS.has(input.solidVariant as SolidColorVariant)
    ) {
      return { ok: false, error: `${path}.solidVariant must be "slate" or "black".` };
    }
    if (style === "solid") {
      mask.solidVariant = input.solidVariant as SolidColorVariant;
    }
  }

  if (input.customColor !== undefined) {
    if (style !== "solid") {
      return {
        ok: false,
        error: `${path}.customColor is only permitted when style is "solid".`,
      };
    }
    const normalizedColor = normalizeOpaqueHexColor(input.customColor);
    if (!normalizedColor) {
      return {
        ok: false,
        error: `${path}.customColor must be an opaque 6-digit hex color ("#rrggbb").`,
      };
    }
    mask.customColor = normalizedColor;
    if (!mask.solidVariant) {
      mask.solidVariant = "slate";
    }
  }

  if (input.label !== undefined) {
    if (typeof input.label !== "string") {
      return { ok: false, error: `${path}.label must be a string.` };
    }
    const trimmed = input.label.trim();
    if (trimmed.length > MAX_MASK_LABEL_LENGTH) {
      return {
        ok: false,
        error: `${path}.label must be <= ${MAX_MASK_LABEL_LENGTH} characters.`,
      };
    }
    if (trimmed.length > 0) {
      mask.label = trimmed;
    }
  }

  if (input.verificationMode !== undefined) {
    if (input.verificationMode !== "verified" && input.verificationMode !== "static") {
      return { ok: false, error: `${path}.verificationMode must be "verified" or "static".` };
    }
    if (role === "eval") {
      mask.verificationMode = input.verificationMode;
    }
  }

  if (input.boardSide !== undefined) {
    if (input.boardSide !== "left" && input.boardSide !== "right") {
      return { ok: false, error: `${path}.boardSide must be "left" or "right".` };
    }
    if (role === "eval") {
      mask.boardSide = input.boardSide;
    }
  }

  if (input.hidden !== undefined) {
    if (typeof input.hidden !== "boolean") {
      return { ok: false, error: `${path}.hidden must be a boolean.` };
    }
    if (input.hidden === true) {
      mask.hidden = true;
    }
  }

  return { ok: true, mask };
}

function validateStrictVariant(
  input: unknown,
  path: string,
): { ok: true; variant: LayoutVariant } | { ok: false; error: string } {
  if (!isRecord(input)) {
    return { ok: false, error: `${path} must be an object.` };
  }

  if (typeof input.id !== "string" || input.id.trim().length === 0 || input.id.trim().length > 32) {
    return { ok: false, error: `${path}.id must be a non-empty string (<= 32 chars).` };
  }

  if (
    typeof input.name !== "string" ||
    input.name.trim().length === 0 ||
    input.name.trim().length > 64
  ) {
    return { ok: false, error: `${path}.name must be a non-empty string (<= 64 chars).` };
  }

  if (!Array.isArray(input.masks) || input.masks.length === 0) {
    return { ok: false, error: `${path}.masks must be a non-empty array.` };
  }
  if (input.masks.length > MAX_MASKS_PER_VARIANT) {
    return { ok: false, error: `${path}.masks exceeds limit of ${MAX_MASKS_PER_VARIANT} masks.` };
  }

  const masks: MaskDefinition[] = [];
  const seenMaskIds = new Set<string>();
  for (let i = 0; i < input.masks.length; i++) {
    const res = validateStrictMask(input.masks[i], `${path}.masks[${i}]`);
    if (!res.ok) return res;
    if (seenMaskIds.has(res.mask.id)) {
      return { ok: false, error: `${path}.masks contains duplicate mask id "${res.mask.id}".` };
    }
    seenMaskIds.add(res.mask.id);
    masks.push(res.mask);
  }

  const variant: LayoutVariant = {
    id: input.id.trim(),
    name: input.name.trim(),
    masks,
  };

  if (input.aspectRatio !== undefined) {
    if (
      typeof input.aspectRatio !== "number" ||
      !Number.isFinite(input.aspectRatio) ||
      input.aspectRatio < 0.2 ||
      input.aspectRatio > 5
    ) {
      return { ok: false, error: `${path}.aspectRatio must be a finite number in [0.2, 5].` };
    }
    variant.aspectRatio = round4(input.aspectRatio);
  }

  if (input.boardSide !== undefined) {
    if (input.boardSide !== "left" && input.boardSide !== "right") {
      return { ok: false, error: `${path}.boardSide must be "left" or "right".` };
    }
    variant.boardSide = input.boardSide;
  }

  if (input.verificationMode !== undefined) {
    if (input.verificationMode !== "verified" && input.verificationMode !== "static") {
      return { ok: false, error: `${path}.verificationMode must be "verified" or "static".` };
    }
    variant.verificationMode = input.verificationMode;
  }

  if (input.manualBoardRect !== undefined) {
    const boardRectResult = validateStrictRect(
      input.manualBoardRect,
      `${path}.manualBoardRect`,
    );
    if (!boardRectResult.ok) {
      return boardRectResult;
    }
    variant.manualBoardRect = boardRectResult.rect;
  }

  return { ok: true, variant };
}

/**
 * Strictly validate a ShareCodePayload (Schema v1), enforcing all bounds and rejecting
 * blur on eval masks.
 */
export function validateShareCodePayload(input: unknown): ShareCodeDecodeResult {
  if (!isRecord(input)) {
    return { ok: false, error: "Share Code payload must be a JSON object." };
  }

  if (input.schemaVersion !== SCHEMA_VERSION) {
    return {
      ok: false,
      error: `Unsupported Share Code schemaVersion (expected ${SCHEMA_VERSION}).`,
    };
  }

  let platform: PlatformId | undefined;
  if (input.platform !== undefined) {
    if (typeof input.platform !== "string" || !VALID_PLATFORMS.has(input.platform as PlatformId)) {
      return { ok: false, error: 'Share Code platform must be "youtube" or "twitch".' };
    }
    platform = input.platform as PlatformId;
  }

  let channelId: string | undefined;
  if (input.channelId !== undefined) {
    if (typeof input.channelId !== "string" || input.channelId.trim().length === 0) {
      return { ok: false, error: "Share Code channelId must be a non-empty string." };
    }
    if (platform) {
      const canonical = canonicalizeChannelId(platform, input.channelId);
      if (!canonical) {
        return {
          ok: false,
          error: `Invalid ${platform} channelId "${input.channelId}" in Share Code.`,
        };
      }
      channelId = canonical;
    } else {
      const trimmed = input.channelId.trim();
      if (trimmed.length > 80) {
        return { ok: false, error: "Share Code channelId is too long." };
      }
      channelId = trimmed;
    }
  }

  let displayName: string | undefined;
  if (input.displayName !== undefined) {
    if (typeof input.displayName !== "string") {
      return { ok: false, error: "Share Code displayName must be a string." };
    }
    const trimmed = input.displayName.trim();
    if (trimmed.length > 80) {
      return { ok: false, error: "Share Code displayName must be <= 80 characters." };
    }
    if (trimmed.length > 0) {
      displayName = trimmed;
    }
  }

  if (!Array.isArray(input.variants) || input.variants.length === 0) {
    return { ok: false, error: "Share Code must include at least one layout variant." };
  }
  if (input.variants.length > MAX_VARIANTS) {
    return { ok: false, error: `Share Code exceeds limit of ${MAX_VARIANTS} variants.` };
  }

  const variants: LayoutVariant[] = [];
  const seenVariantIds = new Set<string>();
  for (let i = 0; i < input.variants.length; i++) {
    const res = validateStrictVariant(input.variants[i], `variants[${i}]`);
    if (!res.ok) return res;
    if (seenVariantIds.has(res.variant.id)) {
      return {
        ok: false,
        error: `Share Code contains duplicate variant id "${res.variant.id}".`,
      };
    }
    seenVariantIds.add(res.variant.id);
    variants.push(res.variant);
  }

  const totalMasks = countTotalPresetMasks(variants);
  if (totalMasks > MAX_TOTAL_MASKS_PER_CHANNEL) {
    return {
      ok: false,
      error: `Share Code exceeds limit of ${MAX_TOTAL_MASKS_PER_CHANNEL} total masks per channel.`,
    };
  }

  const payload: ShareCodePayload = {
    schemaVersion: SCHEMA_VERSION,
    variants,
  };
  if (platform) payload.platform = platform;
  if (channelId) payload.channelId = channelId;
  if (displayName) payload.displayName = displayName;

  // Validate that the imported preset fits strictly under Chromium/Firefox storage.sync 8,192-byte item limit.
  const estimatedPreset: ChannelPreset = {
    schemaVersion: SCHEMA_VERSION,
    platform: platform ?? "youtube",
    channelId: channelId ?? WORST_CASE_CHANNEL_ID_FOR_QUOTA_ESTIMATE,
    ...(displayName ? { displayName } : {}),
    variants,
    activeVariantId: variants[0]!.id,
    updatedAt: 9_999_999_999_999,
  };
  if (estimateChannelPresetSyncBytes(estimatedPreset) >= SYNC_QUOTA_BYTES_PER_ITEM) {
    return {
      ok: false,
      error: "Share Code exceeds the 8 KB per-channel sync storage limit. Reduce masks or shorten layout names.",
    };
  }

  return { ok: true, payload };
}

/**
 * Encode a validated ShareCodePayload into a compact `KB1:<url-safe-base64>` string.
 * Strips empty variants (masks.length === 0) before encoding for v1.0.1 decoder compatibility,
 * and throws an explicit Error if all variants are empty or if Schema v1 validation fails.
 */
export function encodeShareCode(payload: ShareCodePayload): string {
  let candidate: unknown = payload;
  if (isRecord(payload) && Array.isArray(payload.variants)) {
    const nonEmptyVariants = payload.variants.filter(
      (variant) => !(isRecord(variant) && Array.isArray(variant.masks) && variant.masks.length === 0),
    );
    if (nonEmptyVariants.length === 0) {
      throw new Error(
        "Cannot encode Share Code: all layout variants are empty (at least one mask is required).",
      );
    }
    candidate = {
      ...payload,
      variants: nonEmptyVariants,
    };
  }

  const validated = validateShareCodePayload(candidate);
  if (!validated.ok) {
    throw new Error(`Invalid ShareCodePayload: ${validated.error}`);
  }
  const json = JSON.stringify(validated.payload);
  const bytes = encodeUtf8(json);
  const code = `${SHARE_CODE_PREFIX}${encodeBase64Url(bytes)}`;
  if (code.length > MAX_SHARE_CODE_LENGTH) {
    throw new Error("Encoded Share Code exceeds maximum allowed length.");
  }
  return code;
}

/**
 * Decode and strictly validate a `KB1:<url-safe-base64>` Share Code string.
 */
export function decodeShareCode(raw: string): ShareCodeDecodeResult {
  if (typeof raw !== "string") {
    return { ok: false, error: "Share Code must be a string." };
  }

  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "Paste a KB1: Share Code to import." };
  }
  if (trimmed.length > MAX_SHARE_CODE_LENGTH) {
    return { ok: false, error: "Share Code exceeds maximum allowed length." };
  }
  if (!trimmed.startsWith(SHARE_CODE_PREFIX)) {
    return { ok: false, error: 'Share Code must start with "KB1:".' };
  }

  const body = trimmed.slice(SHARE_CODE_PREFIX.length);
  const bytes = decodeBase64Url(body);
  if (!bytes) {
    return { ok: false, error: "Share Code contains invalid Base64URL data." };
  }

  const jsonText = decodeUtf8(bytes);
  if (jsonText === null) {
    return { ok: false, error: "Share Code contains malformed UTF-8 data." };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: "Share Code payload is not valid JSON." };
  }

  return validateShareCodePayload(parsed);
}

/**
 * Convert a stored ChannelPreset into a ShareCodePayload ready for encodeShareCode().
 * Strips empty stored layout variants (masks.length === 0) for v1.0.1 compatibility.
 */
export function channelPresetToSharePayload(preset: ChannelPreset): ShareCodePayload {
  const nonEmptyVariants = preset.variants.filter(
    (variant) => Array.isArray(variant.masks) && variant.masks.length > 0,
  );
  const payload: ShareCodePayload = {
    schemaVersion: SCHEMA_VERSION,
    platform: preset.platform,
    channelId: preset.channelId,
    variants: nonEmptyVariants,
  };
  if (preset.displayName) {
    payload.displayName = preset.displayName;
  }
  return payload;
}

/**
 * Convert a decoded ShareCodePayload into a normalized ChannelPreset using optional
 * fallback target platform/channelId when omitted from the Share Code.
 */
export function sharePayloadToChannelPreset(
  payload: ShareCodePayload,
  target?: {
    platform?: PlatformId;
    channelId?: string;
    displayName?: string;
  },
): ChannelPreset | null {
  const platform = target?.platform ?? payload.platform;
  const rawChannelId = target?.channelId?.trim() || payload.channelId;
  if (!platform || !rawChannelId) {
    return null;
  }

  return normalizeChannelPreset({
    schemaVersion: SCHEMA_VERSION,
    platform,
    channelId: rawChannelId,
    displayName: target?.displayName?.trim() || payload.displayName,
    variants: payload.variants,
    updatedAt: Date.now(),
  });
}
