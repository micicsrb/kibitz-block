/**
 * Schema v1 preset validation, normalization, defaults, and role === "eval" invariants.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { clamp, normalizeRect, round4 } from "../geometry/content-rect.js";
import type {
  ActivationMode,
  BoardFocusStyle,
  CachedChannelRois,
  CachedRoiEntry,
  ChannelPreset,
  ChannelRule,
  LayoutVariant,
  MaskDefinition,
  MaskFillStyle,
  MaskRole,
  NormalizedRect,
  PlatformId,
  QuickToggleScope,
  SolidColorVariant,
  UserSettings,
} from "../types.js";

export const SCHEMA_VERSION = 1 as const;

export const DEFAULT_BOARD_FOCUS_COLOR = "#12151c";
export const MAX_USER_LAYOUTS_PER_CHANNEL = 6;
export const MAX_MASKS_PER_USER_LAYOUT = 8;
export const MAX_TOTAL_MASKS_PER_CHANNEL = 24;
export const MAX_MASK_LABEL_LENGTH = 24;
export const SYNC_QUOTA_BYTES_PER_ITEM = 8_192;

/**
 * Pure UTF-8 byte length calculation (zero Node Buffer or browser globals).
 */
export function utf8ByteLength(str: string): number {
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * Compute UTF-8 byte size of a storage.sync item (key + JSON-serialized value),
 * matching Chromium's QUOTA_BYTES_PER_ITEM (8,192 bytes) limit.
 */
export function estimateSyncItemBytes(key: string, value: unknown): number {
  const serialized = JSON.stringify(value) ?? "";
  return utf8ByteLength(key) + utf8ByteLength(serialized);
}

/**
 * Compute UTF-8 byte size of a ChannelPreset under its canonical storage.sync key.
 */
export function estimateChannelPresetSyncBytes(preset: ChannelPreset): number {
  const key = createChannelPresetKey(preset.platform, preset.channelId);
  return estimateSyncItemBytes(key, preset);
}

/**
 * Count total masks across all layout variants in a ChannelPreset or variant list.
 */
export function countTotalPresetMasks(variants: readonly Pick<LayoutVariant, "masks">[]): number {
  let total = 0;
  for (const variant of variants) {
    total += variant.masks.length;
  }
  return total;
}

export const DEFAULT_SOLID_COLORS: Readonly<Record<SolidColorVariant, string>> = {
  slate: "#1e222a",
  black: "#000000",
};

export const DEFAULT_USER_SETTINGS: Readonly<UserSettings> = {
  schemaVersion: SCHEMA_VERSION,
  enabled: true,
  activationMode: "smart_auto",
  autoDetectEnabled: true,
  defaultMaskStyle: "sampled",
  defaultSolidVariant: "slate",
  peekKey: "e",
  peekDurationMs: 3000,
  peekHoveredBoardOnly: true,
  hoverPeekEnabled: false,
  hoverPeekDelayMs: 300,
  guessEvalEnabled: false,
  streamerMode: false,
  hideYoutubeProgressBar: false,
  boardFocusEnabled: false,
  boardFocusStyle: "solid",
  boardFocusColor: DEFAULT_BOARD_FOCUS_COLOR,
  quickToggleEnabled: false,
  quickToggleScope: "all",
  channelRules: {},
};

export const MAX_CHANNEL_RULES = 100;

const VALID_PLATFORMS = new Set<PlatformId>(["youtube", "twitch"]);
const VALID_ROLES = new Set<MaskRole>(["eval", "lines", "custom"]);
const VALID_STYLES = new Set<MaskFillStyle>(["sampled", "solid", "blur"]);
const VALID_SOLID_VARIANTS = new Set<SolidColorVariant>(["slate", "black"]);
const VALID_BOARD_FOCUS_STYLES = new Set<BoardFocusStyle>(["solid", "frosted"]);
const VALID_QUICK_TOGGLE_SCOPES = new Set<QuickToggleScope>(["all", "custom", "auto"]);
const VALID_ACTIVATION_MODES = new Set<ActivationMode>([
  "smart_auto",
  "always_on",
  "manual_only",
]);
const OPAQUE_HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate and normalize an opaque 6-digit hex color ("#rrggbb").
 * Rejects shorthand (#RGB), alpha hex (#RGBA / #RRGGBBAA), rgb(), CSS color names, and non-strings.
 */
export function normalizeOpaqueHexColor(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!OPAQUE_HEX_COLOR_RE.test(trimmed)) return undefined;
  return trimmed.toLowerCase();
}

/**
 * Enforce the Schema v1 eval-bar non-blur invariant:
 * Frosted blur leaks white-vs-black eval bar area ratios, so role === "eval"
 * NEVER permits style === "blur" and coerces it to "sampled".
 */
export function sanitizeMaskStyle(role: MaskRole, style: MaskFillStyle): MaskFillStyle {
  if (role === "eval" && style === "blur") {
    return "sampled";
  }
  return style;
}

/**
 * Resolve the effective fill style, solid variant, and optional opaque custom color at render time, honoring:
 * 1. role === "eval" non-blur invariant
 * 2. Degraded canvas readback fallback to Flat Dark Slate ("solid" + "slate")
 */
export function resolveEffectiveFill(
  mask: Pick<MaskDefinition, "role" | "style" | "solidVariant" | "customColor">,
  settings: Pick<UserSettings, "defaultSolidVariant">,
  canvasDegraded: boolean,
): { style: MaskFillStyle; solidVariant: SolidColorVariant; customColor?: string } {
  const safeStyle = sanitizeMaskStyle(mask.role, mask.style);
  const solidVariant = mask.solidVariant ?? settings.defaultSolidVariant;

  if (canvasDegraded && safeStyle === "sampled") {
    return {
      style: "solid",
      solidVariant: "slate",
    };
  }

  if (safeStyle === "solid") {
    const customColor = normalizeOpaqueHexColor(mask.customColor);
    if (customColor) {
      return {
        style: "solid",
        solidVariant,
        customColor,
      };
    }
  }

  return {
    style: safeStyle,
    solidVariant,
  };
}

/**
 * Validate and normalize a MaskDefinition (clamps rect to [0, 1] at 4 decimals and enforces non-blur for eval).
 */
export function normalizeMaskDefinition(
  input: unknown,
  fallbackId = "m1",
): MaskDefinition | null {
  if (!isRecord(input)) return null;

  const rawRect = input.rect;
  if (!isRecord(rawRect)) return null;

  const rect = normalizeRect({
    x: Number(rawRect.x),
    y: Number(rawRect.y),
    w: Number(rawRect.w),
    h: Number(rawRect.h),
  });
  if (!rect) return null;

  const rawId = typeof input.id === "string" ? input.id.trim() : "";
  const id = rawId.length > 0 ? rawId.slice(0, 32) : fallbackId;

  const role: MaskRole =
    typeof input.role === "string" && VALID_ROLES.has(input.role as MaskRole)
      ? (input.role as MaskRole)
      : "eval";

  const requestedStyle: MaskFillStyle =
    typeof input.style === "string" && VALID_STYLES.has(input.style as MaskFillStyle)
      ? (input.style as MaskFillStyle)
      : "sampled";

  const style = sanitizeMaskStyle(role, requestedStyle);

  const normalized: MaskDefinition = {
    id,
    rect,
    role,
    style,
  };

  if (style === "solid") {
    if (
      typeof input.solidVariant === "string" &&
      VALID_SOLID_VARIANTS.has(input.solidVariant as SolidColorVariant)
    ) {
      normalized.solidVariant = input.solidVariant as SolidColorVariant;
    }

    const customColor = normalizeOpaqueHexColor(input.customColor);
    if (customColor) {
      normalized.customColor = customColor;
      if (!normalized.solidVariant) {
        normalized.solidVariant = "slate";
      }
    }
  }

  if (typeof input.label === "string") {
    const trimmed = input.label.trim();
    if (trimmed.length > 0) {
      normalized.label = trimmed.slice(0, MAX_MASK_LABEL_LENGTH);
    }
  }

  if (role === "eval") {
    if (input.verificationMode === "verified" || input.verificationMode === "static") {
      normalized.verificationMode = input.verificationMode;
    }
    if (input.boardSide === "left" || input.boardSide === "right") {
      normalized.boardSide = input.boardSide;
    }
  }

  if (input.hidden === true) {
    normalized.hidden = true;
  }

  return normalized;
}

/**
 * Validate and normalize a LayoutVariant.
 * Allows empty masks: [] for stored layouts (e.g. newly created or cleared layouts),
 * caps stored masks at MAX_MASKS_PER_USER_LAYOUT, and normalizes optional manualBoardRect.
 */
export function normalizeLayoutVariant(
  input: unknown,
  fallbackId = "v1",
): LayoutVariant | null {
  if (!isRecord(input)) return null;
  if (!Array.isArray(input.masks)) return null;

  const masks: MaskDefinition[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < input.masks.length; i++) {
    if (masks.length >= MAX_MASKS_PER_USER_LAYOUT) break;
    const normalized = normalizeMaskDefinition(input.masks[i], `m${i + 1}`);
    if (!normalized) continue;
    let uniqueId = normalized.id;
    let suffix = 2;
    while (seenIds.has(uniqueId)) {
      uniqueId = `${normalized.id}_${suffix++}`;
    }
    seenIds.add(uniqueId);
    masks.push({ ...normalized, id: uniqueId });
  }

  const rawId = typeof input.id === "string" ? input.id.trim() : "";
  const id = rawId.length > 0 ? rawId.slice(0, 32) : fallbackId;

  const rawName = typeof input.name === "string" ? input.name.trim() : "";
  const name = rawName.length > 0 ? rawName.slice(0, 64) : "Default";

  const variant: LayoutVariant = {
    id,
    name,
    masks,
  };

  if (typeof input.aspectRatio === "number" && Number.isFinite(input.aspectRatio) && input.aspectRatio > 0) {
    variant.aspectRatio = round4(input.aspectRatio);
  }

  if (input.boardSide === "left" || input.boardSide === "right") {
    variant.boardSide = input.boardSide;
  }

  if (input.verificationMode === "verified" || input.verificationMode === "static") {
    variant.verificationMode = input.verificationMode;
  }

  if (isRecord(input.manualBoardRect)) {
    const manualBoardRect = normalizeRect({
      x: Number(input.manualBoardRect.x),
      y: Number(input.manualBoardRect.y),
      w: Number(input.manualBoardRect.w),
      h: Number(input.manualBoardRect.h),
    });
    if (manualBoardRect) {
      variant.manualBoardRect = manualBoardRect;
    }
  }

  return variant;
}

/**
 * Canonicalize a raw YouTube watch-page owner href or identifier into:
 * - normalized lowercase "@handle" (preferred), OR
 * - "/channel/UC..." fallback for handle-less channels.
 */
export function canonicalizeYoutubeChannelId(raw: string): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (value.length === 0) return null;

  // Strip scheme + host if a full URL was provided (pure string parsing, no URL dependency assumptions).
  const schemeIdx = value.indexOf("://");
  if (schemeIdx !== -1) {
    const pathStart = value.indexOf("/", schemeIdx + 3);
    value = pathStart === -1 ? "" : value.slice(pathStart);
  }

  // Strip query string and hash fragment.
  const queryIdx = value.search(/[?#]/);
  if (queryIdx !== -1) {
    value = value.slice(0, queryIdx);
  }

  // Normalize leading/trailing slashes.
  value = value.replace(/\/+$/, "");
  if (value.length === 0) return null;

  // Match /@handle or @handle (possibly followed by /videos, /featured, etc.).
  const handleMatch = value.match(/^\/?(@[^/]+)/);
  if (handleMatch?.[1]) {
    let decoded = handleMatch[1];
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      // Keep raw string if malformed percent-encoding.
    }
    const lower = decoded.trim().toLowerCase();
    return lower.length > 1 ? lower : null;
  }

  // Match /channel/UC... (fallback for handle-less channels).
  const channelMatch = value.match(/^\/?channel\/(UC[A-Za-z0-9_-]{8,})/i);
  if (channelMatch?.[1]) {
    return `/channel/${channelMatch[1]}`;
  }

  // Direct bare UC... ID fallback.
  if (/^UC[A-Za-z0-9_-]{8,}$/.test(value)) {
    return `/channel/${value}`;
  }

  return null;
}

/**
 * Canonicalize a raw Twitch URL, path, or username into a normalized lowercase channel login slug.
 * Returns null if empty, malformed, or clearly a reserved non-channel Twitch path.
 */
const RESERVED_TWITCH_SLUGS = new Set([
  "directory",
  "videos",
  "downloads",
  "jobs",
  "turbo",
  "settings",
  "subscriptions",
  "inventory",
  "drops",
  "wallet",
  "p",
  "u",
  "moderator",
  "popout",
  "search",
  "prime",
  "friends",
  "messages",
  "following",
  "browse",
  "team",
  "teams",
  "activate",
  "login",
  "signup",
  "logout",
  "store",
  "products",
  "broadcast",
  "creatorcamp",
  "safety",
  "security",
  "privacy",
  "about",
  "press",
  "partners",
  "affiliates",
  "developers",
  "mobile",
  "clip",
  "clips",
]);

export function canonicalizeTwitchChannelId(raw: string): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (value.length === 0) return null;

  const schemeIdx = value.indexOf("://");
  if (schemeIdx !== -1) {
    const pathStart = value.indexOf("/", schemeIdx + 3);
    value = pathStart === -1 ? "" : value.slice(pathStart);
  }

  const queryIdx = value.search(/[?#]/);
  if (queryIdx !== -1) {
    value = value.slice(0, queryIdx);
  }

  value = value.replace(/^\/+/, "").replace(/\/+$/, "");
  if (value.length === 0) return null;

  const firstSeg = value.split("/")[0]?.trim().toLowerCase() ?? "";
  if (!/^[a-z0-9_]{2,32}$/.test(firstSeg)) {
    return null;
  }
  if (RESERVED_TWITCH_SLUGS.has(firstSeg)) {
    return null;
  }

  return firstSeg;
}

/**
 * Canonicalize a channel ID for a given platform.
 */
export function canonicalizeChannelId(platform: PlatformId, raw: string): string | null {
  return platform === "youtube"
    ? canonicalizeYoutubeChannelId(raw)
    : canonicalizeTwitchChannelId(raw);
}

/**
 * Keys disallowed for remapped hold-to-peek shortcuts (modifier-only, player-breaking, or browser navigation).
 */
const DISALLOWED_PEEK_KEYS = new Set([
  "shift",
  "control",
  "ctrl",
  "alt",
  "meta",
  "os",
  "fn",
  "altgraph",
  "capslock",
  "numlock",
  "scrolllock",
  "dead",
  "process",
  "unidentified",
  "tab",
  "enter",
  "escape",
  "esc",
  "backspace",
  "delete",
  "insert",
  " ",
  "space",
  "spacebar",
  "arrowup",
  "arrowdown",
  "arrowleft",
  "arrowright",
  "home",
  "end",
  "pageup",
  "pagedown",
  "contextmenu",
  "printscreen",
  "pause",
  "f1",
  "f2",
  "f3",
  "f4",
  "f5",
  "f6",
  "f7",
  "f8",
  "f9",
  "f10",
  "f11",
  "f12",
]);

/**
 * Common YouTube and Twitch player shortcuts that still work as peek hotkeys
 * but warrant a non-blocking collision notice when recorded in Options.
 */
export const PLAYER_SHORTCUT_WARNINGS: Readonly<Record<string, string>> = {
  k: "play/pause on YouTube",
  j: "rewind 10s on YouTube",
  l: "forward 10s on YouTube",
  f: "fullscreen on YouTube and Twitch",
  t: "theater mode on YouTube",
  m: "mute on YouTube and Twitch",
  c: "captions on YouTube",
  i: "miniplayer on YouTube",
};

/**
 * Validate and normalize a user-recorded peek hotkey (single printable non-space, non-digit key).
 * Digits 0-9 are disallowed to prevent YouTube %-seek spoilers and 1-5 Guess-the-Eval collisions.
 * Returns normalized lowercase key string, or null if unsafe/unsupported.
 */
export function normalizeRecordedPeekKey(rawKey: string): string | null {
  if (typeof rawKey !== "string") return null;
  const lower = rawKey.toLowerCase();
  if (lower.length === 0 || lower.trim().length === 0) return null;
  if (DISALLOWED_PEEK_KEYS.has(lower)) return null;
  if (/^[0-9]$/.test(lower)) return null;
  // Allow single printable ASCII keys (letters and punctuation) except space and digits 0-9.
  if (lower.length === 1 && /^[\x21-\x7e]$/.test(lower)) {
    return lower;
  }
  return null;
}

/**
 * Build canonical persistent channel rule key (`<platform>:<canonicalChannelId>`).
 */
export function createChannelRuleKey(platform: PlatformId, channelId: string): string | null {
  if (!VALID_PLATFORMS.has(platform)) return null;
  const canonical = canonicalizeChannelId(platform, channelId);
  if (!canonical) return null;
  return `${platform}:${canonical}`;
}

/**
 * Parse a `<platform>:<channelId>` rule key into canonical platform + channelId.
 */
export function parseChannelRuleKey(
  rawKey: string,
): { platform: PlatformId; channelId: string; key: string } | null {
  if (typeof rawKey !== "string") return null;
  const sep = rawKey.indexOf(":");
  if (sep <= 0) return null;
  const rawPlatform = rawKey.slice(0, sep).trim().toLowerCase();
  if (!VALID_PLATFORMS.has(rawPlatform as PlatformId)) return null;
  const platform = rawPlatform as PlatformId;
  const canonical = canonicalizeChannelId(platform, rawKey.slice(sep + 1));
  if (!canonical) return null;
  return {
    platform,
    channelId: canonical,
    key: `${platform}:${canonical}`,
  };
}

/**
 * Validate, canonicalize, and cap a channelRules map (keeps most recently inserted entries
 * up to MAX_CHANNEL_RULES so settings:v1 stays well within Chromium's 8 KB sync item quota).
 */
export function normalizeChannelRules(
  input: unknown,
  maxRules = MAX_CHANNEL_RULES,
): Record<string, ChannelRule> {
  if (!isRecord(input)) return {};

  const entries: Array<[string, ChannelRule]> = [];
  const seen = new Map<string, number>();

  for (const [rawKey, rawVal] of Object.entries(input)) {
    if (rawVal !== "allow" && rawVal !== "block") continue;
    const parsed = parseChannelRuleKey(rawKey);
    if (!parsed) continue;
    const existingIdx = seen.get(parsed.key);
    if (existingIdx !== undefined) {
      entries[existingIdx] = [parsed.key, rawVal];
    } else {
      seen.set(parsed.key, entries.length);
      entries.push([parsed.key, rawVal]);
    }
  }

  const limit = Math.max(1, Math.floor(maxRules));
  const bounded = entries.length > limit ? entries.slice(entries.length - limit) : entries;
  const result: Record<string, ChannelRule> = {};
  for (const [key, rule] of bounded) {
    result[key] = rule;
  }
  return result;
}

/**
 * Look up the persistent channel rule ("allow" | "block" | null) for a platform + channelId.
 */
export function getChannelRule(
  rules: Readonly<Record<string, ChannelRule>> | undefined,
  platform: PlatformId,
  channelId: string | null | undefined,
): ChannelRule | null {
  if (!rules || !channelId) return null;
  const key = createChannelRuleKey(platform, channelId);
  if (!key) return null;
  const value = rules[key];
  return value === "allow" || value === "block" ? value : null;
}

/**
 * Return a new channelRules record with a channel's rule set ("allow" | "block") or cleared (null).
 */
export function updateChannelRules(
  existing: Readonly<Record<string, ChannelRule>> | undefined,
  platform: PlatformId,
  channelId: string,
  rule: ChannelRule | null,
  maxRules = MAX_CHANNEL_RULES,
): Record<string, ChannelRule> {
  const normalized = normalizeChannelRules(existing, maxRules);
  const key = createChannelRuleKey(platform, channelId);
  if (!key) return normalized;

  const next: Record<string, ChannelRule> = {};
  for (const [k, v] of Object.entries(normalized)) {
    if (k !== key) {
      next[k] = v;
    }
  }
  if (rule === "allow" || rule === "block") {
    next[key] = rule;
  }
  return normalizeChannelRules(next, maxRules);
}

/**
 * Build the quota-safe per-channel sync storage key (`preset:v1:<platform>:<channelId>`).
 */
export function createChannelPresetKey(platform: PlatformId, channelId: string): string {
  return `preset:v1:${platform}:${channelId}`;
}

/**
 * Build the per-channel local ROI cache key (`cache:v1:<platform>:<channelId>`).
 */
export function createCachedRoiKey(platform: PlatformId, channelId: string): string {
  return `cache:v1:${platform}:${channelId}`;
}

export const MAX_ROIS_PER_CACHED_CHANNEL = 6;

/**
 * Validate and normalize a CachedChannelRois record stored in storage.local.
 */
export function normalizeCachedChannelRois(input: unknown): CachedChannelRois | null {
  if (!isRecord(input)) return null;
  if (input.schemaVersion !== SCHEMA_VERSION) return null;
  if (typeof input.platform !== "string" || !VALID_PLATFORMS.has(input.platform as PlatformId)) {
    return null;
  }
  const platform = input.platform as PlatformId;
  if (typeof input.channelId !== "string") return null;
  const channelId = canonicalizeChannelId(platform, input.channelId);
  if (!channelId) return null;

  if (!Array.isArray(input.rois) || input.rois.length === 0) return null;

  const rois: CachedRoiEntry[] = [];
  for (const item of input.rois) {
    if (!isRecord(item) || !isRecord(item.rect)) continue;
    const rect = normalizeRect({
      x: Number(item.rect.x),
      y: Number(item.rect.y),
      w: Number(item.rect.w),
      h: Number(item.rect.h),
    });
    if (!rect) continue;
    if (item.boardSide !== "left" && item.boardSide !== "right") continue;

    const lastVerifiedAt =
      typeof item.lastVerifiedAt === "number" &&
      Number.isFinite(item.lastVerifiedAt) &&
      item.lastVerifiedAt > 0
        ? Math.floor(item.lastVerifiedAt)
        : Date.now();

    const entry: CachedRoiEntry = {
      rect,
      boardSide: item.boardSide,
      lastVerifiedAt,
    };
    if (
      typeof item.aspectRatio === "number" &&
      Number.isFinite(item.aspectRatio) &&
      item.aspectRatio >= 0.2 &&
      item.aspectRatio <= 5
    ) {
      entry.aspectRatio = round4(item.aspectRatio);
    }
    rois.push(entry);
    if (rois.length >= MAX_ROIS_PER_CACHED_CHANNEL) break;
  }

  if (rois.length === 0) return null;

  const lastAccessedAt =
    typeof input.lastAccessedAt === "number" &&
    Number.isFinite(input.lastAccessedAt) &&
    input.lastAccessedAt > 0
      ? Math.floor(input.lastAccessedAt)
      : Date.now();

  return {
    schemaVersion: SCHEMA_VERSION,
    platform,
    channelId,
    rois,
    lastAccessedAt,
  };
}

/**
 * Resolve the active LayoutVariant for a ChannelPreset (matching activeVariantId or falling back to variants[0]).
 */
export function resolveActiveVariant(preset: ChannelPreset): LayoutVariant | null {
  if (preset.variants.length === 0) return null;
  if (typeof preset.activeVariantId === "string" && preset.activeVariantId.length > 0) {
    const matched = preset.variants.find((variant) => variant.id === preset.activeVariantId);
    if (matched) return matched;
  }
  return preset.variants[0] ?? null;
}

/**
 * Validate and normalize a Schema v1 ChannelPreset.
 * Caps stored variants at MAX_USER_LAYOUTS_PER_CHANNEL and heals activeVariantId when present.
 */
export function normalizeChannelPreset(input: unknown): ChannelPreset | null {
  if (!isRecord(input)) return null;
  if (input.schemaVersion !== SCHEMA_VERSION) return null;

  if (typeof input.platform !== "string" || !VALID_PLATFORMS.has(input.platform as PlatformId)) {
    return null;
  }
  const platform = input.platform as PlatformId;

  if (typeof input.channelId !== "string") return null;
  const channelId = canonicalizeChannelId(platform, input.channelId);
  if (!channelId) return null;

  if (!Array.isArray(input.variants) || input.variants.length === 0) return null;
  const variants: LayoutVariant[] = [];
  const seenIds = new Set<string>();
  let remainingMaskBudget = MAX_TOTAL_MASKS_PER_CHANNEL;

  for (let i = 0; i < input.variants.length; i++) {
    if (variants.length >= MAX_USER_LAYOUTS_PER_CHANNEL) break;
    const variant = normalizeLayoutVariant(input.variants[i], `v${i + 1}`);
    if (!variant) continue;
    let uniqueId = variant.id;
    let suffix = 2;
    while (seenIds.has(uniqueId)) {
      uniqueId = `${variant.id}_${suffix++}`;
    }
    seenIds.add(uniqueId);

    const boundedMasks =
      variant.masks.length > remainingMaskBudget
        ? variant.masks.slice(0, Math.max(0, remainingMaskBudget))
        : variant.masks;
    remainingMaskBudget = Math.max(0, remainingMaskBudget - boundedMasks.length);

    variants.push({ ...variant, id: uniqueId, masks: boundedMasks });
  }

  if (variants.length === 0) return null;

  const updatedAt =
    typeof input.updatedAt === "number" && Number.isFinite(input.updatedAt) && input.updatedAt > 0
      ? Math.floor(input.updatedAt)
      : Date.now();

  const preset: ChannelPreset = {
    schemaVersion: SCHEMA_VERSION,
    platform,
    channelId,
    variants,
    updatedAt,
  };

  if (typeof input.displayName === "string") {
    const trimmed = input.displayName.trim();
    if (trimmed.length > 0) {
      preset.displayName = trimmed.slice(0, 80);
    }
  }

  if (input.activeVariantId !== undefined) {
    const rawActive =
      typeof input.activeVariantId === "string" ? input.activeVariantId.trim() : "";
    preset.activeVariantId =
      rawActive.length > 0 && seenIds.has(rawActive) ? rawActive : variants[0]!.id;
  }

  return preset;
}

/**
 * Merge partial/unknown stored data onto Schema v1 UserSettings defaults.
 */
export function normalizeUserSettings(input: unknown): UserSettings {
  if (!isRecord(input)) {
    return { ...DEFAULT_USER_SETTINGS, channelRules: {} };
  }

  const activationMode: ActivationMode =
    typeof input.activationMode === "string" &&
    VALID_ACTIVATION_MODES.has(input.activationMode as ActivationMode)
      ? (input.activationMode as ActivationMode)
      : DEFAULT_USER_SETTINGS.activationMode;

  const rawDefaultStyle: MaskFillStyle =
    typeof input.defaultMaskStyle === "string" &&
    VALID_STYLES.has(input.defaultMaskStyle as MaskFillStyle)
      ? (input.defaultMaskStyle as MaskFillStyle)
      : DEFAULT_USER_SETTINGS.defaultMaskStyle;

  // Default mask style applies to eval masks, so disallow "blur".
  const defaultMaskStyle = sanitizeMaskStyle("eval", rawDefaultStyle);

  const defaultSolidVariant: SolidColorVariant =
    typeof input.defaultSolidVariant === "string" &&
    VALID_SOLID_VARIANTS.has(input.defaultSolidVariant as SolidColorVariant)
      ? (input.defaultSolidVariant as SolidColorVariant)
      : DEFAULT_USER_SETTINGS.defaultSolidVariant;

  const rawPeekKey = typeof input.peekKey === "string" ? input.peekKey.trim() : "";
  const peekKey =
    rawPeekKey.length > 0 && rawPeekKey.length <= 16 && !/^[0-9]$/.test(rawPeekKey)
      ? rawPeekKey
      : DEFAULT_USER_SETTINGS.peekKey;

  const peekDurationMs =
    typeof input.peekDurationMs === "number" && Number.isFinite(input.peekDurationMs)
      ? Math.round(clamp(input.peekDurationMs, 500, 15_000))
      : DEFAULT_USER_SETTINGS.peekDurationMs;

  const hoverPeekDelayMs =
    typeof input.hoverPeekDelayMs === "number" && Number.isFinite(input.hoverPeekDelayMs)
      ? Math.round(clamp(input.hoverPeekDelayMs, 100, 3_000))
      : DEFAULT_USER_SETTINGS.hoverPeekDelayMs;

  const boardFocusStyle: BoardFocusStyle =
    typeof input.boardFocusStyle === "string" &&
    VALID_BOARD_FOCUS_STYLES.has(input.boardFocusStyle as BoardFocusStyle)
      ? (input.boardFocusStyle as BoardFocusStyle)
      : DEFAULT_USER_SETTINGS.boardFocusStyle;

  const boardFocusColor =
    normalizeOpaqueHexColor(input.boardFocusColor) ?? DEFAULT_USER_SETTINGS.boardFocusColor;

  const quickToggleScope: QuickToggleScope =
    typeof input.quickToggleScope === "string" &&
    VALID_QUICK_TOGGLE_SCOPES.has(input.quickToggleScope as QuickToggleScope)
      ? (input.quickToggleScope as QuickToggleScope)
      : DEFAULT_USER_SETTINGS.quickToggleScope;

  return {
    schemaVersion: SCHEMA_VERSION,
    enabled: typeof input.enabled === "boolean" ? input.enabled : DEFAULT_USER_SETTINGS.enabled,
    activationMode,
    autoDetectEnabled:
      typeof input.autoDetectEnabled === "boolean"
        ? input.autoDetectEnabled
        : DEFAULT_USER_SETTINGS.autoDetectEnabled,
    defaultMaskStyle,
    defaultSolidVariant,
    peekKey,
    peekDurationMs,
    peekHoveredBoardOnly:
      typeof input.peekHoveredBoardOnly === "boolean"
        ? input.peekHoveredBoardOnly
        : DEFAULT_USER_SETTINGS.peekHoveredBoardOnly,
    hoverPeekEnabled:
      typeof input.hoverPeekEnabled === "boolean"
        ? input.hoverPeekEnabled
        : DEFAULT_USER_SETTINGS.hoverPeekEnabled,
    hoverPeekDelayMs,
    guessEvalEnabled:
      typeof input.guessEvalEnabled === "boolean"
        ? input.guessEvalEnabled
        : DEFAULT_USER_SETTINGS.guessEvalEnabled,
    streamerMode:
      typeof input.streamerMode === "boolean"
        ? input.streamerMode
        : DEFAULT_USER_SETTINGS.streamerMode,
    hideYoutubeProgressBar:
      typeof input.hideYoutubeProgressBar === "boolean"
        ? input.hideYoutubeProgressBar
        : DEFAULT_USER_SETTINGS.hideYoutubeProgressBar,
    boardFocusEnabled:
      typeof input.boardFocusEnabled === "boolean"
        ? input.boardFocusEnabled
        : DEFAULT_USER_SETTINGS.boardFocusEnabled,
    boardFocusStyle,
    boardFocusColor,
    quickToggleEnabled:
      typeof input.quickToggleEnabled === "boolean"
        ? input.quickToggleEnabled
        : DEFAULT_USER_SETTINGS.quickToggleEnabled,
    quickToggleScope,
    channelRules: normalizeChannelRules(input.channelRules),
  };
}

/**
 * Helper to create a new normalized mask definition from a rect, role, and optional style overrides.
 */
export function createMaskDefinition(
  id: string,
  rect: NormalizedRect,
  settings: Pick<UserSettings, "defaultMaskStyle" | "defaultSolidVariant">,
  role: MaskRole = "eval",
  options?: {
    style?: MaskFillStyle;
    solidVariant?: SolidColorVariant;
    customColor?: string;
    label?: string;
    verificationMode?: "verified" | "static";
    boardSide?: "left" | "right";
    hidden?: boolean;
  },
): MaskDefinition | null {
  const normalizedRect = normalizeRect(rect);
  if (!normalizedRect) return null;

  const requestedStyle = options?.style ?? settings.defaultMaskStyle;
  const style = sanitizeMaskStyle(role, requestedStyle);
  const mask: MaskDefinition = {
    id,
    rect: normalizedRect,
    role,
    style,
  };
  if (style === "solid") {
    const validSolidVariant =
      options?.solidVariant && VALID_SOLID_VARIANTS.has(options.solidVariant)
        ? options.solidVariant
        : undefined;
    const safeDefaultSolid: SolidColorVariant = VALID_SOLID_VARIANTS.has(
      settings.defaultSolidVariant,
    )
      ? settings.defaultSolidVariant
      : "slate";
    const customColor = normalizeOpaqueHexColor(options?.customColor);
    mask.solidVariant = validSolidVariant ?? (customColor ? "slate" : safeDefaultSolid);
    if (customColor) {
      mask.customColor = customColor;
    }
  }
  if (options?.label) {
    const trimmed = options.label.trim();
    if (trimmed.length > 0) {
      mask.label = trimmed.slice(0, MAX_MASK_LABEL_LENGTH);
    }
  }
  if (role === "eval") {
    if (options?.verificationMode === "verified" || options?.verificationMode === "static") {
      mask.verificationMode = options.verificationMode;
    }
    if (options?.boardSide === "left" || options?.boardSide === "right") {
      mask.boardSide = options.boardSide;
    }
  }
  if (options?.hidden === true) {
    mask.hidden = true;
  }
  return mask;
}

/**
 * Return a new MaskDefinition with updated role, style, solidVariant, customColor, rect, and/or hidden flag.
 * Strictly enforces the eval non-blur invariant (auto-falling back to "sampled" if a blurred
 * mask is switched to role === "eval") and opaque "#rrggbb" customColor validation.
 */
export function updateMaskDefinition(
  existing: MaskDefinition,
  patch: {
    role?: MaskRole;
    style?: MaskFillStyle;
    solidVariant?: SolidColorVariant;
    customColor?: string | null;
    rect?: NormalizedRect;
    label?: string;
    verificationMode?: "verified" | "static";
    boardSide?: "left" | "right" | null;
    hidden?: boolean;
  },
  defaultSolidVariant: SolidColorVariant = "slate",
): MaskDefinition | null {
  const nextRole = patch.role ?? existing.role;
  const requestedStyle = patch.style ?? existing.style;
  const nextStyle = sanitizeMaskStyle(nextRole, requestedStyle);

  let nextRect = existing.rect;
  if (patch.rect !== undefined) {
    const normalized = normalizeRect(patch.rect);
    if (!normalized) return null;
    nextRect = normalized;
  }

  const updated: MaskDefinition = {
    id: existing.id,
    rect: nextRect,
    role: nextRole,
    style: nextStyle,
  };

  if (nextStyle === "solid") {
    const safeDefaultSolid: SolidColorVariant = VALID_SOLID_VARIANTS.has(defaultSolidVariant)
      ? defaultSolidVariant
      : "slate";
    const validPatchSolid =
      patch.solidVariant && VALID_SOLID_VARIANTS.has(patch.solidVariant)
        ? patch.solidVariant
        : undefined;
    const validExistingSolid =
      existing.solidVariant && VALID_SOLID_VARIANTS.has(existing.solidVariant)
        ? existing.solidVariant
        : undefined;

    let nextCustomColor: string | undefined;
    if (patch.customColor === null) {
      nextCustomColor = undefined;
    } else if (patch.customColor !== undefined) {
      const normalizedColor = normalizeOpaqueHexColor(patch.customColor);
      nextCustomColor = normalizedColor ?? normalizeOpaqueHexColor(existing.customColor);
    } else {
      nextCustomColor = normalizeOpaqueHexColor(existing.customColor);
    }

    updated.solidVariant =
      validPatchSolid ?? validExistingSolid ?? (nextCustomColor ? "slate" : safeDefaultSolid);
    if (nextCustomColor) {
      updated.customColor = nextCustomColor;
    }
  }

  const nextLabel = patch.label !== undefined ? patch.label.trim() : existing.label;
  if (nextLabel && nextLabel.length > 0) {
    updated.label = nextLabel.slice(0, MAX_MASK_LABEL_LENGTH);
  }

  if (nextRole === "eval") {
    const nextVerification = patch.verificationMode ?? existing.verificationMode;
    if (nextVerification === "verified" || nextVerification === "static") {
      updated.verificationMode = nextVerification;
    }
    const nextBoardSide = patch.boardSide === null ? undefined : (patch.boardSide ?? existing.boardSide);
    if (nextBoardSide === "left" || nextBoardSide === "right") {
      updated.boardSide = nextBoardSide;
    }
  }

  const nextHidden = patch.hidden !== undefined ? patch.hidden : existing.hidden;
  if (nextHidden === true) {
    updated.hidden = true;
  }

  return updated;
}
