/**
 * Typed Popup <-> Content <-> Background message bus.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import type { TemporalTrackerPhase } from "../../core/cv/temporal.js";
import type { ActivationReason, ChessMatchReason } from "../../core/presets/matcher.js";
import type {
  ActivationMode,
  CanvasProbeStatus,
  ChannelRule,
  LayoutSummary,
  MaskFillStyle,
  MaskRole,
  PlatformId,
  SolidColorVariant,
  UserSettings,
} from "../../core/types.js";
import { getExtApi, type MessageSenderLike } from "./api.js";

export type PageAvailabilityState =
  | "ready"
  | "dormant_non_chess"
  | "paused"
  | "excluded_shorts"
  | "no_video"
  | "pip_paused";

export type MaskScope = "channel" | "session" | "auto";

export interface MaskSummary {
  id: string;
  role: MaskRole;
  style: MaskFillStyle;
  solidVariant?: SolidColorVariant;
  customColor?: string;
  scope: MaskScope;
  verificationMode?: "verified" | "static";
  label?: string;
  hidden?: boolean;
}

export interface PageStatus {
  state: PageAvailabilityState;
  platform: PlatformId;
  isEmbed: boolean;
  channelId: string | null;
  channelDisplayName: string | null;
  videoId: string | null;
  videoTitle: string | null;
  twitchCategory: string | null;
  activationMode: ActivationMode;
  activationReason: ActivationReason;
  channelRule: ChannelRule | null;
  tabOverride: "active" | "paused" | null;
  matchReason: ChessMatchReason;
  masks: MaskSummary[];
  maskCount: number;
  sessionMaskCount: number;
  autoMaskCount: number;
  autoDetectActive: boolean;
  autoDetectPhase: TemporalTrackerPhase;
  suppressedAutoCount: number;
  storageNotice: string | null;
  selecting: boolean;
  canvasReadback: CanvasProbeStatus;
  defaultMaskStyle: MaskFillStyle;
  defaultSolidVariant: SolidColorVariant;
  settings: UserSettings;
  shareCode: string | null;
  activeVariantId: string | null;
  layouts: LayoutSummary[];
  boardFocusEnabled: boolean;
  boardFocusActive: boolean;
  hasManualBoardRect: boolean;
}

export type PopupToContentMessage =
  | { type: "KB_GET_STATUS" }
  | {
      type: "KB_START_SELECTION";
      role?: MaskRole;
      style?: MaskFillStyle;
      solidVariant?: SolidColorVariant;
      replaceMaskId?: string;
      replaceScope?: MaskScope;
    }
  | { type: "KB_CANCEL_SELECTION" }
  | {
      type: "KB_UPDATE_MASK";
      maskId: string;
      scope: MaskScope;
      role?: MaskRole;
      style?: MaskFillStyle;
      solidVariant?: SolidColorVariant;
      customColor?: string | null;
    }
  | { type: "KB_TOGGLE_MASK_HIDDEN"; maskId: string; scope: MaskScope; hidden: boolean }
  | { type: "KB_HIGHLIGHT_MASK"; maskId: string | null }
  | { type: "KB_DELETE_MASK"; maskId: string; scope: "channel" | "session" }
  | { type: "KB_CLEAR_CHANNEL_MASKS" }
  | { type: "KB_RESCAN" }
  | { type: "KB_SWITCH_LAYOUT"; variantId: string }
  | { type: "KB_CREATE_LAYOUT"; name: string }
  | { type: "KB_RENAME_LAYOUT"; variantId: string; name: string }
  | { type: "KB_DELETE_LAYOUT"; variantId: string }
  | { type: "KB_SET_BOARD_FOCUS"; enabled: boolean }
  | { type: "KB_START_BOARD_PICK"; scope: "channel" | "video" }
  | { type: "KB_CLEAR_BOARD_RECT" }
  | { type: "KB_TOGGLE_TAB_ACTIVE" }
  | { type: "KB_SET_CHANNEL_RULE"; rule: ChannelRule | null }
  | { type: "KB_UPDATE_SETTINGS"; patch: Partial<UserSettings> };

export type ContentToBackgroundMessage = {
  type: "KB_UPDATE_BADGE";
  count: number;
};

export type ContentResponse =
  | { ok: true; status: PageStatus }
  | { ok: true; clearedCount: number }
  | { ok: true }
  | { ok: false; error: string };

const POPUP_MESSAGE_TYPES = new Set<PopupToContentMessage["type"]>([
  "KB_GET_STATUS",
  "KB_START_SELECTION",
  "KB_CANCEL_SELECTION",
  "KB_UPDATE_MASK",
  "KB_TOGGLE_MASK_HIDDEN",
  "KB_HIGHLIGHT_MASK",
  "KB_DELETE_MASK",
  "KB_CLEAR_CHANNEL_MASKS",
  "KB_RESCAN",
  "KB_SWITCH_LAYOUT",
  "KB_CREATE_LAYOUT",
  "KB_RENAME_LAYOUT",
  "KB_DELETE_LAYOUT",
  "KB_SET_BOARD_FOCUS",
  "KB_START_BOARD_PICK",
  "KB_CLEAR_BOARD_RECT",
  "KB_TOGGLE_TAB_ACTIVE",
  "KB_SET_CHANNEL_RULE",
  "KB_UPDATE_SETTINGS",
]);

function isPopupToContentMessage(value: unknown): value is PopupToContentMessage {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { type?: unknown };
  return (
    typeof candidate.type === "string" &&
    POPUP_MESSAGE_TYPES.has(candidate.type as PopupToContentMessage["type"])
  );
}

/**
 * Send a typed message from the popup to the active tab's content script.
 * Targets top frame (`frameId: 0`) first and falls back to subframe messaging only
 * when Frame 0 has no active KibitzBlock listener (e.g. third-party page with embeds).
 */
export async function sendMessageToActiveTab<T extends ContentResponse>(
  message: PopupToContentMessage,
): Promise<T | null> {
  const ext = getExtApi();
  if (!ext.tabs) return null;

  let activeTabId: number | undefined;
  try {
    const tabs = await ext.tabs.query({ active: true, currentWindow: true });
    activeTabId = tabs[0]?.id;
  } catch {
    return null;
  }

  if (typeof activeTabId !== "number") {
    return null;
  }

  try {
    const topResponse = await ext.tabs.sendMessage(activeTabId, message, { frameId: 0 });
    if (topResponse !== undefined && topResponse !== null) {
      return topResponse as T;
    }
  } catch {
    // Frame 0 has no active KibitzBlock listener; fall back to embed subframes below.
  }

  try {
    const subResponse = await ext.tabs.sendMessage(activeTabId, message);
    return (subResponse as T) ?? null;
  } catch {
    // Active tab is not an eligible YouTube/Twitch/embed page or content script has not loaded yet.
    return null;
  }
}

/**
 * Register a content-script message handler for popup requests.
 * Uses sendResponse + return true for uniform Chrome/Firefox compatibility.
 * When `shouldHandle` returns false, returns undefined synchronously so another
 * active visible frame (e.g. visible embed) can claim the response cleanly.
 */
export function registerContentMessageHandler(
  handler: (message: PopupToContentMessage) => Promise<ContentResponse>,
  shouldHandle?: (message: PopupToContentMessage) => boolean,
): () => void {
  const ext = getExtApi();

  const listener = (
    message: unknown,
    _sender: MessageSenderLike,
    sendResponse: (response?: unknown) => void,
  ): boolean | void => {
    if (!isPopupToContentMessage(message)) {
      return undefined;
    }

    if (shouldHandle && !shouldHandle(message)) {
      return undefined;
    }

    (async () => {
      try {
        const result = await handler(message);
        sendResponse(result);
      } catch (error) {
        const msg = error instanceof Error ? error.message : "Unexpected error";
        sendResponse({ ok: false, error: msg } satisfies ContentResponse);
      }
    })();

    return true;
  };

  ext.runtime.onMessage.addListener(listener);
  return () => {
    ext.runtime.onMessage.removeListener(listener);
  };
}

/**
 * Notify the ephemeral background script to update the current tab's action badge.
 */
export async function notifyBackgroundBadge(count: number): Promise<void> {
  const ext = getExtApi();
  const payload: ContentToBackgroundMessage = {
    type: "KB_UPDATE_BADGE",
    count: Math.max(0, Math.floor(count)),
  };
  try {
    await ext.runtime.sendMessage(payload);
  } catch {
    // Background worker may be waking or reloading; ignore transient disconnect.
  }
}
