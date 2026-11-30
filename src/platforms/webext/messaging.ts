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
  selecting: boolean;
  canvasReadback: CanvasProbeStatus;
  defaultMaskStyle: MaskFillStyle;
  defaultSolidVariant: SolidColorVariant;
  settings: UserSettings;
  shareCode: string | null;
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
      role: MaskRole;
      style: MaskFillStyle;
      solidVariant?: SolidColorVariant;
    }
  | { type: "KB_TOGGLE_MASK_HIDDEN"; maskId: string; scope: MaskScope; hidden: boolean }
  | { type: "KB_HIGHLIGHT_MASK"; maskId: string | null }
  | { type: "KB_DELETE_MASK"; maskId: string; scope: MaskScope }
  | { type: "KB_CLEAR_CHANNEL_MASKS" }
  | {
      type: "KB_SET_FILL_STYLE";
      style: MaskFillStyle;
      solidVariant?: SolidColorVariant;
    }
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
  "KB_SET_FILL_STYLE",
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
 * Returns null cleanly when the active tab has no KibitzBlock content script.
 */
export async function sendMessageToActiveTab<T extends ContentResponse>(
  message: PopupToContentMessage,
): Promise<T | null> {
  const ext = getExtApi();
  if (!ext.tabs) return null;

  try {
    const tabs = await ext.tabs.query({ active: true, currentWindow: true });
    const activeTab = tabs[0];
    if (typeof activeTab?.id !== "number") {
      return null;
    }
    const response = await ext.tabs.sendMessage(activeTab.id, message);
    return (response as T) ?? null;
  } catch {
    // Active tab is not an eligible YouTube/Twitch/embed page or content script has not loaded yet.
    return null;
  }
}

/**
 * Register a content-script message handler for popup requests.
 * Uses sendResponse + return true for uniform Chrome/Firefox compatibility.
 */
export function registerContentMessageHandler(
  handler: (message: PopupToContentMessage) => Promise<ContentResponse>,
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
