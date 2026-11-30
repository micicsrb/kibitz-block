/**
 * Chess-only dormancy classifier for Smart Auto mode & activation policy evaluator.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * ZERO browser, WebExtension, or DOM references permitted in src/core/.
 */

import type { ChannelRule, PlatformId, UserSettings } from "../types.js";
import { hasBundledChannelPreset } from "./bundled-presets.js";
import { getChannelRule } from "./schema.js";

export interface PageMatchContext {
  platform: PlatformId;
  /** Live Twitch stream/VOD category label (e.g. "Chess"). */
  twitchCategory?: string | null;
  /** Live video or stream title. */
  title?: string | null;
  /** Visible channel display name (e.g. "GothamChess", "GMHikaru"). */
  channelDisplayName?: string | null;
  /** Canonical channel ID (e.g. "@gothamchess", "gmhikaru"). */
  channelId?: string | null;
  /** True when the user has a saved preset for this channel in storage.sync. */
  hasSavedPreset?: boolean;
  /** True when a bundled preset exists for this channel (Stage 4+). */
  hasBundledPreset?: boolean;
  /** True when a cached CV detection exists for this channel (Stage 4+). */
  hasCachedDetection?: boolean;
}

export type ChessMatchReason =
  | "twitch_category"
  | "saved_preset"
  | "bundled_preset"
  | "cached_detection"
  | "keyword_title"
  | "keyword_channel"
  | "none";

export interface ChessMatchResult {
  isChess: boolean;
  reason: ChessMatchReason;
  matchedSignal?: string;
}

export type ActivationReason =
  | "disabled_global"
  | "tab_override_paused"
  | "tab_override_active"
  | "channel_rule_allow"
  | "channel_rule_block"
  | "always_on"
  | "manual_only"
  | "manual_only_dormant"
  | "smart_auto_matched"
  | "smart_auto_dormant";

export interface ActivationDecision {
  /** True when KibitzBlock should mount and manage masks/UI for this page. */
  active: boolean;
  /** True when KibitzBlock is sleeping due to Smart Auto non-chess dormancy. */
  dormant: boolean;
  reason: ActivationReason;
  match: ChessMatchResult;
}

interface SignalRule {
  label: string;
  pattern: RegExp;
}

/**
 * Case-insensitive word-bounded chess terms, openings, tournaments, platforms, and creators.
 * Carefully anchored with ASCII alphanumeric lookarounds so substrings like "medieval",
 * "bulletproof", "rapidly", or "evaluate" do NOT trigger false positives.
 */
const CHESS_SIGNAL_RULES: readonly SignalRule[] = [
  // Platforms & engines
  { label: "chess.com", pattern: /(?<![a-z0-9])chess\.com(?![a-z0-9])/i },
  { label: "chesscom", pattern: /(?<![a-z0-9])chesscom(?![a-z0-9])/i },
  { label: "lichess", pattern: /(?<![a-z0-9])lichess(?![a-z0-9])/i },
  { label: "stockfish", pattern: /(?<![a-z0-9])stockfish(?![a-z0-9])/i },
  { label: "leela chess", pattern: /(?<![a-z0-9])leela\s+chess(?![a-z0-9])/i },
  { label: "chessable", pattern: /(?<![a-z0-9])chessable(?![a-z0-9])/i },
  { label: "chessbase", pattern: /(?<![a-z0-9])chessbase(?![a-z0-9])/i },
  { label: "chess24", pattern: /(?<![a-z0-9])chess24(?![a-z0-9])/i },

  // Core chess terminology
  { label: "chess", pattern: /(?<![a-z0-9])chess(?![a-z0-9])/i },
  { label: "chessboard", pattern: /(?<![a-z0-9])chessboard(?![a-z0-9])/i },
  { label: "chess960", pattern: /(?<![a-z0-9])chess\s*960(?![a-z0-9])/i },
  { label: "fischer random", pattern: /(?<![a-z0-9])fischer\s+random(?![a-z0-9])/i },
  { label: "eval", pattern: /(?<![a-z0-9])eval(?![a-z0-9])/i },
  { label: "grandmaster", pattern: /(?<![a-z0-9])grandmasters?(?![a-z0-9])/i },
  { label: "supergm", pattern: /(?<![a-z0-9])super[\s-]?gm(?![a-z0-9])/i },
  { label: "fide", pattern: /(?<![a-z0-9])fide(?![a-z0-9])/i },
  { label: "checkmate", pattern: /(?<![a-z0-9])checkmates?(?![a-z0-9])/i },
  { label: "stalemate", pattern: /(?<![a-z0-9])stalemates?(?![a-z0-9])/i },
  { label: "endgame", pattern: /(?<![a-z0-9])endgames?(?![a-z0-9])/i },
  { label: "middlegame", pattern: /(?<![a-z0-9])middlegames?(?![a-z0-9])/i },
  { label: "gambit", pattern: /(?<![a-z0-9])gambits?(?![a-z0-9])/i },
  { label: "zugzwang", pattern: /(?<![a-z0-9])zugzwang(?![a-z0-9])/i },
  { label: "fianchetto", pattern: /(?<![a-z0-9])fianchetto(?![a-z0-9])/i },
  { label: "en passant", pattern: /(?<![a-z0-9])en\s+passant(?![a-z0-9])/i },
  { label: "bongcloud", pattern: /(?<![a-z0-9])bongcloud(?![a-z0-9])/i },
  { label: "sicilian defense", pattern: /(?<![a-z0-9])sicilian\s+defen[cs]e(?![a-z0-9])/i },
  { label: "caro-kann", pattern: /(?<![a-z0-9])caro[\s-]kann(?![a-z0-9])/i },
  { label: "ruy lopez", pattern: /(?<![a-z0-9])ruy\s+lopez(?![a-z0-9])/i },
  { label: "london system", pattern: /(?<![a-z0-9])london\s+system(?![a-z0-9])/i },
  { label: "smothered mate", pattern: /(?<![a-z0-9])smothered\s+mate(?![a-z0-9])/i },
  { label: "brilliant move", pattern: /(?<![a-z0-9])brilliant\s+move(?![a-z0-9])/i },

  // Tournaments & time controls
  { label: "titled tuesday", pattern: /(?<![a-z0-9])titled\s+tuesday(?![a-z0-9])/i },
  { label: "candidates", pattern: /(?<![a-z0-9])candidates(?![a-z0-9])/i },
  { label: "tata steel", pattern: /(?<![a-z0-9])tata\s+steel(?![a-z0-9])/i },
  { label: "sinquefield cup", pattern: /(?<![a-z0-9])sinquefield\s+cup(?![a-z0-9])/i },
  { label: "bullet brawl", pattern: /(?<![a-z0-9])bullet\s+brawl(?![a-z0-9])/i },
  { label: "blitz", pattern: /(?<![a-z0-9])blitz(?![a-z0-9])/i },
  { label: "rapid", pattern: /(?<![a-z0-9])rapid(?![a-z0-9])/i },
  { label: "bullet", pattern: /(?<![a-z0-9])bullet(?![a-z0-9])/i },

  // Major chess creators, broadcasts & top players
  { label: "magnus", pattern: /(?<![a-z0-9])magnus(?![a-z0-9])/i },
  { label: "carlsen", pattern: /(?<![a-z0-9])carlsen(?![a-z0-9])/i },
  { label: "hikaru", pattern: /(?<![a-z0-9])hikaru(?![a-z0-9])/i },
  { label: "gmhikaru", pattern: /(?<![a-z0-9])gmhikaru(?![a-z0-9])/i },
  { label: "nakamura", pattern: /(?<![a-z0-9])nakamura(?![a-z0-9])/i },
  { label: "gothamchess", pattern: /(?<![a-z0-9])gothamchess(?![a-z0-9])/i },
  { label: "levy rozman", pattern: /(?<![a-z0-9])levy\s+rozman(?![a-z0-9])/i },
  { label: "agadmator", pattern: /(?<![a-z0-9])agadmator(?![a-z0-9])/i },
  { label: "naroditsky", pattern: /(?<![a-z0-9])naroditsky(?![a-z0-9])/i },
  { label: "gmnaroditsky", pattern: /(?<![a-z0-9])gmnaroditsky(?![a-z0-9])/i },
  { label: "eric rosen", pattern: /(?<![a-z0-9])eric\s+rosen(?![a-z0-9])/i },
  { label: "imrosen", pattern: /(?<![a-z0-9])imrosen(?![a-z0-9])/i },
  { label: "botezlive", pattern: /(?<![a-z0-9])botezlive(?![a-z0-9])/i },
  { label: "anna cramling", pattern: /(?<![a-z0-9])anna\s+cramling(?![a-z0-9])/i },
  { label: "ben finegold", pattern: /(?<![a-z0-9])ben\s+finegold(?![a-z0-9])/i },
  { label: "john bartholomew", pattern: /(?<![a-z0-9])john\s+bartholomew(?![a-z0-9])/i },
  { label: "stlchessclub", pattern: /(?<![a-z0-9])stlchessclub(?![a-z0-9])/i },
  { label: "saint louis chess", pattern: /(?<![a-z0-9])saint\s+louis\s+chess(?![a-z0-9])/i },
  { label: "chessbrah", pattern: /(?<![a-z0-9])chessbrah(?![a-z0-9])/i },
  { label: "chessnetwork", pattern: /(?<![a-z0-9])chessnetwork(?![a-z0-9])/i },
  { label: "powerplaychess", pattern: /(?<![a-z0-9])powerplaychess(?![a-z0-9])/i },
  { label: "hanging pawns", pattern: /(?<![a-z0-9])hanging\s+pawns(?![a-z0-9])/i },
  { label: "firouzja", pattern: /(?<![a-z0-9])firouzja(?![a-z0-9])/i },
  { label: "nepomniachtchi", pattern: /(?<![a-z0-9])nepomniachtchi(?![a-z0-9])/i },
  { label: "caruana", pattern: /(?<![a-z0-9])caruana(?![a-z0-9])/i },
  { label: "ding liren", pattern: /(?<![a-z0-9])ding\s+liren(?![a-z0-9])/i },
  { label: "gukesh", pattern: /(?<![a-z0-9])gukesh(?![a-z0-9])/i },
  { label: "praggnanandhaa", pattern: /(?<![a-z0-9])praggnanandhaa(?![a-z0-9])/i },
  { label: "kasparov", pattern: /(?<![a-z0-9])kasparov(?![a-z0-9])/i },
  { label: "bobby fischer", pattern: /(?<![a-z0-9])bobby\s+fischer(?![a-z0-9])/i },
  { label: "kramnik", pattern: /(?<![a-z0-9])kramnik(?![a-z0-9])/i },
  { label: "hans niemann", pattern: /(?<![a-z0-9])hans\s+niemann(?![a-z0-9])/i },
  { label: "dina belenkaya", pattern: /(?<![a-z0-9])dina\s+belenkaya(?![a-z0-9])/i },

  // Case-sensitive FIDE title prefixes to avoid matching casual "im", "fm", "gm" lowercase words
  { label: "GM", pattern: /(?<![A-Za-z0-9])(?:W?GM)(?![A-Za-z0-9])/ },
  { label: "WIM", pattern: /(?<![A-Za-z0-9])WIM(?![A-Za-z0-9])/ },
  // Require TitleCase surname after "IM" so all-caps titles like "IM BACK!" do not false-positive
  { label: "IM", pattern: /(?<![A-Za-z0-9])IM\s+[A-Z][a-z]{2,}(?![A-Za-z0-9])/ },
];

/**
 * Returns true if the Twitch stream/VOD category is "Chess" (case-insensitive, trimmed).
 */
export function isTwitchChessCategory(category: string | null | undefined): boolean {
  if (typeof category !== "string") return false;
  return category.trim().toLowerCase() === "chess";
}

/**
 * Normalize a channel identifier or handle into matchable text (strips leading "@" or "/channel/").
 */
function normalizeChannelTextForMatching(raw: string | null | undefined): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (trimmed.startsWith("/channel/")) {
    return "";
  }
  return trimmed.replace(/^@+/, "");
}

/**
 * Return the first curated chess signal matched in the given text, or null if none match.
 */
export function findChessKeywordSignal(text: string | null | undefined): string | null {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;

  for (const rule of CHESS_SIGNAL_RULES) {
    if (rule.pattern.test(trimmed)) {
      return rule.label;
    }
  }
  return null;
}

/**
 * Classify whether the current YouTube/Twitch page should activate under Smart Auto mode.
 */
export function matchChessContext(ctx: PageMatchContext): ChessMatchResult {
  if (ctx.platform === "twitch" && isTwitchChessCategory(ctx.twitchCategory)) {
    return {
      isChess: true,
      reason: "twitch_category",
      matchedSignal: "Chess",
    };
  }

  if (ctx.hasSavedPreset) {
    return {
      isChess: true,
      reason: "saved_preset",
    };
  }

  if (ctx.hasBundledPreset) {
    return {
      isChess: true,
      reason: "bundled_preset",
    };
  }

  if (ctx.hasCachedDetection) {
    return {
      isChess: true,
      reason: "cached_detection",
    };
  }

  const titleSignal = findChessKeywordSignal(ctx.title);
  if (titleSignal) {
    return {
      isChess: true,
      reason: "keyword_title",
      matchedSignal: titleSignal,
    };
  }

  const channelNameSignal = findChessKeywordSignal(ctx.channelDisplayName);
  if (channelNameSignal) {
    return {
      isChess: true,
      reason: "keyword_channel",
      matchedSignal: channelNameSignal,
    };
  }

  const channelIdSignal = findChessKeywordSignal(normalizeChannelTextForMatching(ctx.channelId));
  if (channelIdSignal) {
    return {
      isChess: true,
      reason: "keyword_channel",
      matchedSignal: channelIdSignal,
    };
  }

  if (hasBundledChannelPreset(ctx.platform, ctx.channelId)) {
    return {
      isChess: true,
      reason: "bundled_preset",
      matchedSignal: ctx.channelId?.trim().toLowerCase() ?? undefined,
    };
  }

  return {
    isChess: false,
    reason: "none",
  };
}

/**
 * Combine UserSettings, page chess signals, active masks, and per-tab wake/pause overrides
 * into a single deterministic activation decision.
 */
export function evaluateActivation(input: {
  settings: Pick<UserSettings, "enabled" | "activationMode"> & {
    channelRules?: Readonly<Record<string, ChannelRule>>;
  };
  context: PageMatchContext;
  hasActiveMasks: boolean;
  tabOverride?: "active" | "paused" | null;
}): ActivationDecision {
  const match = matchChessContext(input.context);

  if (input.tabOverride === "paused") {
    return {
      active: false,
      dormant: false,
      reason: "tab_override_paused",
      match,
    };
  }

  if (input.tabOverride === "active") {
    return {
      active: true,
      dormant: false,
      reason: "tab_override_active",
      match,
    };
  }

  if (!input.settings.enabled) {
    return {
      active: false,
      dormant: false,
      reason: "disabled_global",
      match,
    };
  }

  // Persistent per-channel rules take precedence over ActivationMode and presets.
  const channelRule = getChannelRule(
    input.settings.channelRules,
    input.context.platform,
    input.context.channelId,
  );
  if (channelRule === "block") {
    return {
      active: false,
      dormant: true,
      reason: "channel_rule_block",
      match,
    };
  }
  if (channelRule === "allow") {
    return {
      active: true,
      dormant: false,
      reason: "channel_rule_allow",
      match,
    };
  }

  if (input.settings.activationMode === "always_on") {
    return {
      active: true,
      dormant: false,
      reason: "always_on",
      match,
    };
  }

  if (input.settings.activationMode === "manual_only") {
    if (input.hasActiveMasks) {
      return {
        active: true,
        dormant: false,
        reason: "manual_only",
        match,
      };
    }
    return {
      active: false,
      dormant: true,
      reason: "manual_only_dormant",
      match,
    };
  }

  // Default: "smart_auto" — chess-only dormancy.
  if (match.isChess || input.hasActiveMasks) {
    return {
      active: true,
      dormant: false,
      reason: "smart_auto_matched",
      match,
    };
  }

  return {
    active: false,
    dormant: true,
    reason: "smart_auto_dormant",
    match,
  };
}
