/**
 * Schema v1 preset validation, normalization, defaults, and role === "eval" invariants.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { clamp, normalizeRect, round4 } from "../geometry/content-rect.js";
import type {
  ActivationMode,
  ChannelPreset,
  LayoutVariant,
  MaskDefinition,
  MaskFillStyle,
  MaskRole,
  NormalizedRect,
  PlatformId,
  SolidColorVariant,
  UserSettings,
} from "../types.js";

export const SCHEMA_VERSION = 1 as const;

export const DEFAULT_SOLID_COLORS: Readonly<Record<SolidColorVariant, string>> = {
  slate: "#1e222a",
  black: "#000000",
};

export const DEFAULT_USER_SETTINGS: Readonly<UserSettings> = {
  schemaVersion: SCHEMA_VERSION,
  enabled: true,
  activationMode: "smart_auto",
  defaultMaskStyle: "sampled",
  defaultSolidVariant: "slate",
  peekKey: "e",
  peekDurationMs: 3000,
  hoverPeekEnabled: false,
  hoverPeekDelayMs: 300,
  guessEvalEnabled: false,
  streamerMode: false,
  hideYoutubeProgressBar: false,
};

const VALID_PLATFORMS = new Set<PlatformId>(["youtube", "twitch"]);
const VALID_ROLES = new Set<MaskRole>(["eval", "lines", "custom"]);
const VALID_STYLES = new Set<MaskFillStyle>(["sampled", "solid", "blur"]);
const VALID_SOLID_VARIANTS = new Set<SolidColorVariant>(["slate", "black"]);
const VALID_ACTIVATION_MODES = new Set<ActivationMode>([
  "smart_auto",
  "always_on",
  "manual_only",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
 * Resolve the effective fill style and solid variant at render time, honoring:
 * 1. role === "eval" non-blur invariant
 * 2. Degraded canvas readback fallback to Flat Dark Slate ("solid" + "slate")
 */
export function resolveEffectiveFill(
  mask: Pick<MaskDefinition, "role" | "style" | "solidVariant">,
  settings: Pick<UserSettings, "defaultSolidVariant">,
  canvasDegraded: boolean,
): { style: MaskFillStyle; solidVariant: SolidColorVariant } {
  const safeStyle = sanitizeMaskStyle(mask.role, mask.style);
  const solidVariant = mask.solidVariant ?? settings.defaultSolidVariant;

  if (canvasDegraded && safeStyle === "sampled") {
    return {
      style: "solid",
      solidVariant: "slate",
    };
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

  if (
    typeof input.solidVariant === "string" &&
    VALID_SOLID_VARIANTS.has(input.solidVariant as SolidColorVariant)
  ) {
    normalized.solidVariant = input.solidVariant as SolidColorVariant;
  }

  if (typeof input.label === "string") {
    const trimmed = input.label.trim();
    if (trimmed.length > 0) {
      normalized.label = trimmed.slice(0, 48);
    }
  }

  return normalized;
}

/**
 * Validate and normalize a LayoutVariant.
 */
export function normalizeLayoutVariant(
  input: unknown,
  fallbackId = "v1",
): LayoutVariant | null {
  if (!isRecord(input)) return null;
  if (!Array.isArray(input.masks) || input.masks.length === 0) return null;

  const masks: MaskDefinition[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < input.masks.length; i++) {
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

  if (masks.length === 0) return null;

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
 * Validate and normalize a user-recorded peek hotkey (single printable non-space key).
 * Returns normalized lowercase key string, or null if unsafe/unsupported.
 */
export function normalizeRecordedPeekKey(rawKey: string): string | null {
  if (typeof rawKey !== "string") return null;
  const lower = rawKey.toLowerCase();
  if (lower.length === 0 || lower.trim().length === 0) return null;
  if (DISALLOWED_PEEK_KEYS.has(lower)) return null;
  // Allow single printable ASCII keys (letters, digits, punctuation) except space.
  if (lower.length === 1 && /^[\x21-\x7e]$/.test(lower)) {
    return lower;
  }
  return null;
}

/**
 * Build the quota-safe per-channel sync storage key (`preset:v1:<platform>:<channelId>`).
 */
export function createChannelPresetKey(platform: PlatformId, channelId: string): string {
  return `preset:v1:${platform}:${channelId}`;
}

/**
 * Validate and normalize a Schema v1 ChannelPreset.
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

  for (let i = 0; i < input.variants.length; i++) {
    const variant = normalizeLayoutVariant(input.variants[i], `v${i + 1}`);
    if (!variant) continue;
    let uniqueId = variant.id;
    let suffix = 2;
    while (seenIds.has(uniqueId)) {
      uniqueId = `${variant.id}_${suffix++}`;
    }
    seenIds.add(uniqueId);
    variants.push({ ...variant, id: uniqueId });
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

  return preset;
}

/**
 * Merge partial/unknown stored data onto Schema v1 UserSettings defaults.
 */
export function normalizeUserSettings(input: unknown): UserSettings {
  if (!isRecord(input)) {
    return { ...DEFAULT_USER_SETTINGS };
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
  const peekKey = rawPeekKey.length > 0 && rawPeekKey.length <= 16 ? rawPeekKey : DEFAULT_USER_SETTINGS.peekKey;

  const peekDurationMs =
    typeof input.peekDurationMs === "number" && Number.isFinite(input.peekDurationMs)
      ? Math.round(clamp(input.peekDurationMs, 500, 15_000))
      : DEFAULT_USER_SETTINGS.peekDurationMs;

  const hoverPeekDelayMs =
    typeof input.hoverPeekDelayMs === "number" && Number.isFinite(input.hoverPeekDelayMs)
      ? Math.round(clamp(input.hoverPeekDelayMs, 50, 3_000))
      : DEFAULT_USER_SETTINGS.hoverPeekDelayMs;

  return {
    schemaVersion: SCHEMA_VERSION,
    enabled: typeof input.enabled === "boolean" ? input.enabled : DEFAULT_USER_SETTINGS.enabled,
    activationMode,
    defaultMaskStyle,
    defaultSolidVariant,
    peekKey,
    peekDurationMs,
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
    label?: string;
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
    mask.solidVariant = options?.solidVariant ?? settings.defaultSolidVariant;
  }
  if (options?.label) {
    const trimmed = options.label.trim();
    if (trimmed.length > 0) {
      mask.label = trimmed.slice(0, 48);
    }
  }
  return mask;
}

/**
 * Return a new MaskDefinition with updated role, style, solidVariant, and/or rect.
 * Strictly enforces the eval non-blur invariant (auto-falling back to "sampled" if a blurred
 * mask is switched to role === "eval").
 */
export function updateMaskDefinition(
  existing: MaskDefinition,
  patch: {
    role?: MaskRole;
    style?: MaskFillStyle;
    solidVariant?: SolidColorVariant;
    rect?: NormalizedRect;
    label?: string;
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
    updated.solidVariant = patch.solidVariant ?? existing.solidVariant ?? defaultSolidVariant;
  }

  const nextLabel = patch.label !== undefined ? patch.label.trim() : existing.label;
  if (nextLabel && nextLabel.length > 0) {
    updated.label = nextLabel.slice(0, 48);
  }

  return updated;
}
