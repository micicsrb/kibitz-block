/**
 * Stage 5 (v1.1.0) Pre-Release Audit Fix Regression Tests:
 * 1.1 [P0] Self-echo storage.onChanged suppression (no verified manual reset / rescan flash),
 *          serialized preset mutation queue (no concurrent clobbering), and hex blur guard.
 * 1.3 [P1] Hover-to-Peek lifting Board Focus (Solid & Frosted) and restoring on hover exit / reset.
 * 1.5 [P1] no_video embed subframe ignoring all Popup message types.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createChannelPresetKey,
  DEFAULT_USER_SETTINGS,
  SCHEMA_VERSION,
} from "../src/core/presets/schema.js";
import type { ChannelPreset, FrameBuffer } from "../src/core/types.js";
import { shouldEmbedHandlePopupMessage } from "../src/entry/content-embed.js";
import { PlayerController } from "../src/entry/player-controller.js";
import type { ExtensionApi, StorageAreaLike, StorageChange } from "../src/platforms/webext/api.js";
import type { PopupToContentMessage } from "../src/platforms/webext/messaging.js";
import { SETTINGS_STORAGE_KEY } from "../src/platforms/webext/storage.js";
import { PeekController } from "../src/ui/overlay/peek-controller.js";
import { createMaskListController } from "../src/ui/popup/mask-list-view.js";
import {
  buildSamplePageStatus,
  createFakeVideo,
  createMockStorageArea,
  createSyntheticCanvasFactories,
  createTestPlatformAdapter,
  FakeElement,
  type InstalledMockDom,
  installMockDom,
  installMockExtensionApi,
} from "./helpers/mock-dom.js";
import { createFrame, drawChessboard, drawEvalBar } from "./helpers/synthetic-chess.js";

function createChessSceneFrame(): FrameBuffer {
  const width = 480;
  const height = 270;
  const barX = 42;
  const barW = 10;
  const boardY = 30;
  const boardSize = 208;
  const boardX = barX + barW + 2;

  const frame = createFrame(width, height, [26, 28, 34]);
  drawChessboard(frame, {
    x: boardX,
    y: boardY,
    size: boardSize,
    lightSquare: [238, 238, 210],
    darkSquare: [118, 150, 86],
    withPieces: true,
  });
  drawEvalBar(frame, {
    x: barX,
    y: boardY,
    width: barW,
    height: boardSize,
    topColor: [64, 61, 57],
    bottomColor: [248, 248, 248],
    splitFrac: 0.44,
    scoreTextAt: "bottom",
  });
  return frame;
}

function createEchoingSyncArea(
  store: Map<string, unknown>,
  emitChange: (changes: Record<string, StorageChange>) => void,
  options: { delayMs?: number } = {},
): StorageAreaLike {
  const maybeDelay = async (): Promise<void> => {
    if (options.delayMs && options.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, options.delayMs));
    }
  };

  return {
    async get(keys?: string | string[] | Record<string, unknown> | null) {
      await maybeDelay();
      if (keys === null || keys === undefined) return Object.fromEntries(store.entries());
      if (typeof keys === "string") {
        return store.has(keys) ? { [keys]: structuredClone(store.get(keys)) } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) if (store.has(k)) out[k] = structuredClone(store.get(k));
        return out;
      }
      const out: Record<string, unknown> = {};
      for (const [k, def] of Object.entries(keys)) {
        out[k] = store.has(k) ? structuredClone(store.get(k)) : def;
      }
      return out;
    },
    async set(items: Record<string, unknown>) {
      await maybeDelay();
      const changes: Record<string, StorageChange> = {};
      for (const [k, v] of Object.entries(items)) {
        const oldValue = store.has(k) ? structuredClone(store.get(k)) : undefined;
        const newValue = structuredClone(v);
        store.set(k, newValue);
        changes[k] = { oldValue, newValue };
      }
      emitChange(changes);
    },
    async remove(keys: string | string[]) {
      await maybeDelay();
      const list = Array.isArray(keys) ? keys : [keys];
      const changes: Record<string, StorageChange> = {};
      for (const k of list) {
        if (store.has(k)) {
          changes[k] = { oldValue: structuredClone(store.get(k)), newValue: undefined };
          store.delete(k);
        }
      }
      if (Object.keys(changes).length > 0) {
        emitChange(changes);
      }
    },
  };
}

describe("v1.1.0 Stage 5: Pre-Release Audit Fixes", () => {
  let dom: InstalledMockDom | null = null;

  afterEach(() => {
    dom?.restore();
    dom = null;
    vi.useRealTimers();
  });

  describe("1.1 Self-echo storage.onChanged suppression, serialized preset queue & hex blur guard", () => {
    it("does not reset verified manual masks or trigger rescan on identical storage.onChanged self-echo, while applying genuine external updates", async () => {
      dom = installMockDom({ href: "https://www.youtube.com/watch?v=audit11echo" });
      const chessFrame = createChessSceneFrame();

      const presetKey = createChannelPresetKey("youtube", "@gothamchess");
      const initialPreset: ChannelPreset = {
        schemaVersion: SCHEMA_VERSION,
        platform: "youtube",
        channelId: "@gothamchess",
        displayName: "GothamChess",
        activeVariantId: "v1",
        updatedAt: 1_770_000_000_000,
        variants: [
          {
            id: "v1",
            name: "Default",
            verificationMode: "verified",
            masks: [
              {
                id: "m1",
                rect: { x: 0.0875, y: 0.1111, w: 0.0208, h: 0.7704 },
                role: "eval",
                style: "solid",
                solidVariant: "slate",
                verificationMode: "verified",
                boardSide: "right",
              },
            ],
          },
        ],
      };

      const syncStore = new Map<string, unknown>([
        [SETTINGS_STORAGE_KEY, { ...DEFAULT_USER_SETTINGS, autoDetectEnabled: true }],
        [presetKey, structuredClone(initialPreset)],
      ]);
      const localStore = new Map<string, unknown>([["firstRunToastShown", true]]);

      const listeners = new Set<(changes: Record<string, StorageChange>, area: string) => void>();
      const emitSyncChange = (changes: Record<string, StorageChange>) => {
        for (const fn of listeners) {
          fn(changes, "sync");
        }
      };

      const mockExt: ExtensionApi = {
        storage: {
          sync: createEchoingSyncArea(syncStore, emitSyncChange),
          local: createMockStorageArea(localStore),
          onChanged: {
            addListener(fn) {
              listeners.add(fn);
            },
            removeListener(fn) {
              listeners.delete(fn);
            },
          },
        },
        runtime: {
          getURL: (p: string) => p,
          sendMessage: async () => undefined,
          onMessage: { addListener() {}, removeListener() {} },
        },
      };
      installMockExtensionApi(mockExt);

      const video = createFakeVideo({ paused: false, videoWidth: 480, videoHeight: 270 });
      const container = new FakeElement("DIV");
      container.appendChild(video);
      dom.body.appendChild(container);

      const adapter = createTestPlatformAdapter({
        video,
        container,
        channelId: "@gothamchess",
        channelDisplayName: "GothamChess",
        title: "Chess Recap",
      });

      const controller = new PlayerController(adapter, {
        frameSamplerOptions: {
          backendOrder: ["html-canvas"],
          factories: createSyntheticCanvasFactories({ getFrame: () => chessFrame }),
        },
      });
      await controller.init();

      // Confirm m1 is verified and visible
      expect(controller.getCvSession().isVerifiedManualVisible("m1")).toBe(true);

      const resetSpy = vi.spyOn(controller.getCvSession(), "resetVerifiedManualTracker");
      const rescanSpy = vi.spyOn(controller.getCvSession(), "rescan");

      // Local swatch / customColor edit triggers storage.sync.set -> immediate onChanged echo.
      await controller.handlePopupMessage({
        type: "KB_UPDATE_MASK",
        maskId: "m1",
        scope: "channel",
        role: "eval",
        style: "solid",
        solidVariant: "slate",
        customColor: "#12151c",
      });

      // Self-echo MUST NOT reset verified manual masks or trigger rescan!
      expect(resetSpy).not.toHaveBeenCalled();
      expect(rescanSpy).not.toHaveBeenCalled();
      expect(controller.getCvSession().isVerifiedManualVisible("m1")).toBe(true);
      expect(controller.getMaskState().getChannelPreset()?.variants[0]?.masks[0]?.customColor).toBe(
        "#12151c",
      );

      // Re-emitting an identical echo manually also stays a no-op.
      const savedCopy = structuredClone(syncStore.get(presetKey));
      emitSyncChange({ [presetKey]: { oldValue: savedCopy, newValue: structuredClone(savedCopy) } });
      expect(resetSpy).not.toHaveBeenCalled();
      expect(rescanSpy).not.toHaveBeenCalled();

      // A genuine external update from another tab (different preset) MUST apply & reset tracker.
      const externalPreset: ChannelPreset = {
        ...initialPreset,
        updatedAt: 1_770_000_999_999,
        variants: [
          {
            ...initialPreset.variants[0]!,
            masks: [
              {
                ...initialPreset.variants[0]!.masks[0]!,
                customColor: "#262421",
              },
            ],
          },
        ],
      };
      emitSyncChange({
        [presetKey]: { oldValue: savedCopy, newValue: structuredClone(externalPreset) },
      });
      expect(resetSpy).toHaveBeenCalledTimes(1);
      expect(rescanSpy).toHaveBeenCalledTimes(1);
      expect(controller.getMaskState().getChannelPreset()?.variants[0]?.masks[0]?.customColor).toBe(
        "#262421",
      );

      controller.dispose();
    });

    it("serializes rapid concurrent channel-preset mutations without clobbering each other", async () => {
      dom = installMockDom({ href: "https://www.youtube.com/watch?v=audit11queue" });
      const chessFrame = createChessSceneFrame();
      const presetKey = createChannelPresetKey("youtube", "@gothamchess");

      const initialPreset: ChannelPreset = {
        schemaVersion: SCHEMA_VERSION,
        platform: "youtube",
        channelId: "@gothamchess",
        displayName: "GothamChess",
        activeVariantId: "v1",
        updatedAt: 1_770_000_000_000,
        variants: [
          {
            id: "v1",
            name: "Default",
            masks: [
              {
                id: "m1",
                rect: { x: 0.04, y: 0.08, w: 0.025, h: 0.8 },
                role: "eval",
                style: "solid",
                solidVariant: "slate",
              },
              {
                id: "m2",
                rect: { x: 0.72, y: 0.12, w: 0.2, h: 0.2 },
                role: "lines",
                style: "solid",
                solidVariant: "slate",
              },
            ],
          },
        ],
      };

      const syncStore = new Map<string, unknown>([
        [SETTINGS_STORAGE_KEY, { ...DEFAULT_USER_SETTINGS, autoDetectEnabled: false }],
        [presetKey, structuredClone(initialPreset)],
      ]);
      const localStore = new Map<string, unknown>([["firstRunToastShown", true]]);

      const listeners = new Set<(changes: Record<string, StorageChange>, area: string) => void>();
      const emitSyncChange = (changes: Record<string, StorageChange>) => {
        for (const fn of listeners) fn(changes, "sync");
      };

      const mockExt: ExtensionApi = {
        storage: {
          sync: createEchoingSyncArea(syncStore, emitSyncChange, { delayMs: 8 }),
          local: createMockStorageArea(localStore),
          onChanged: {
            addListener(fn) {
              listeners.add(fn);
            },
            removeListener(fn) {
              listeners.delete(fn);
            },
          },
        },
        runtime: {
          getURL: (p: string) => p,
          sendMessage: async () => undefined,
          onMessage: { addListener() {}, removeListener() {} },
        },
      };
      installMockExtensionApi(mockExt);

      const video = createFakeVideo({ paused: false, videoWidth: 480, videoHeight: 270 });
      const container = new FakeElement("DIV");
      container.appendChild(video);
      dom.body.appendChild(container);

      const adapter = createTestPlatformAdapter({
        video,
        container,
        channelId: "@gothamchess",
        channelDisplayName: "GothamChess",
        title: "Chess Recap",
      });

      const controller = new PlayerController(adapter, {
        frameSamplerOptions: {
          backendOrder: ["html-canvas"],
          factories: createSyntheticCanvasFactories({ getFrame: () => chessFrame }),
        },
      });
      await controller.init();

      // Fire 3 concurrent preset mutations against the same channel with async storage latency:
      // 1) Update m1 customColor
      // 2) Update m2 customColor
      // 3) Rename layout v1 -> "Recap"
      await Promise.all([
        controller.handlePopupMessage({
          type: "KB_UPDATE_MASK",
          maskId: "m1",
          scope: "channel",
          role: "eval",
          style: "solid",
          solidVariant: "slate",
          customColor: "#112233",
        }),
        controller.handlePopupMessage({
          type: "KB_UPDATE_MASK",
          maskId: "m2",
          scope: "channel",
          role: "lines",
          style: "solid",
          solidVariant: "slate",
          customColor: "#445566",
        }),
        controller.handlePopupMessage({
          type: "KB_RENAME_LAYOUT",
          variantId: "v1",
          name: "Recap",
        }),
      ]);

      // All 3 mutations must be preserved in both memory and storage.sync!
      const persisted = syncStore.get(presetKey) as ChannelPreset;
      expect(persisted.variants[0]?.name).toBe("Recap");
      expect(persisted.variants[0]?.masks.find((m) => m.id === "m1")?.customColor).toBe("#112233");
      expect(persisted.variants[0]?.masks.find((m) => m.id === "m2")?.customColor).toBe("#445566");

      controller.dispose();
    });

    it("skips hex commit on blur when relatedTarget is an interactive control inside the same mask <li>", () => {
      dom = installMockDom();
      const listEl = new FakeElement("UL");
      dom.body.appendChild(listEl);

      const onUpdateMask = vi.fn();
      const onToggleMaskHidden = vi.fn();
      const onDeleteMask = vi.fn();

      const ctrl = createMaskListController(listEl as unknown as HTMLElement, {
        onUpdateMask,
        onToggleMaskHidden,
        onDeleteMask,
        onHighlightMask: () => {},
      });

      ctrl.render({
        masks: [
          {
            id: "m1",
            role: "lines",
            style: "solid",
            solidVariant: "slate",
            scope: "channel",
            hidden: false,
          },
        ],
        showList: true,
        isPaused: false,
        canvasReadback: "ok",
        defaultSolidVariant: "slate",
      });

      // Open the Style/Color drawer
      const row = listEl.children[0]!;
      row.querySelector(".kb-style-trigger")!.dispatch("click");

      const reopenedRow = listEl.children[0]!;
      const hexInput = reopenedRow.querySelector(".kb-hex-input")!;
      const swatchBtn = reopenedRow.querySelectorAll(".kb-swatch-btn")[1]!;
      const modeBtn = reopenedRow.querySelectorAll(".kb-drawer-mode-btn")[0]!;
      const eyeBtn = reopenedRow.querySelector(".kb-row-btn--eye")!;
      const delBtn = reopenedRow.querySelector(".kb-row-btn--del")!;

      // Type a new valid hex color, then blur onto same-row interactive controls -> must NOT fire commitHex!
      hexInput.value = "#abcdef";
      hexInput.dispatch("input");

      for (const control of [swatchBtn, modeBtn, eyeBtn, delBtn]) {
        hexInput.dispatch("blur", { relatedTarget: control });
      }
      expect(onUpdateMask).not.toHaveBeenCalled();

      // Blurring to an outside element (or null) DOES commit the hex value cleanly.
      const outsideEl = new FakeElement("BUTTON");
      dom.body.appendChild(outsideEl);
      hexInput.dispatch("blur", { relatedTarget: outsideEl });
      expect(onUpdateMask).toHaveBeenCalledTimes(1);
      expect(onUpdateMask.mock.calls[0]![0]).toMatchObject({
        maskId: "m1",
        style: "solid",
        customColor: "#abcdef",
      });

      ctrl.dispose();
    });
  });

  describe("1.3 Hover-to-Peek lifts and restores Board Focus", () => {
    it("triggers onFocusPeekChange on hover-dwell reveal and restores focus on hover exit and reset()", () => {
      vi.useFakeTimers();
      dom = installMockDom();

      let boardFocusActive = true;
      const focusEvents: boolean[] = [];
      const peekEvents: string[][] = [];

      const peek = new PeekController({
        getPeekKey: () => "e",
        getPeekDurationMs: () => 3000,
        getHoverPeekEnabled: () => true,
        getHoverPeekDelayMs: () => 250,
        isEligible: () => true,
        isBoardFocusActive: () => boardFocusActive,
        resolveHotkeyAction: () => ({ kind: "none" }),
        onGuessHotkey: () => {},
        onPeekStateChange: (ids) => peekEvents.push(Array.from(ids)),
        onFocusPeekChange: (peeking) => focusEvents.push(peeking),
      });

      // Start hovering m1 -> before dwell delay, neither mask nor focus peeks.
      peek.setHoveringMask("m1", true);
      vi.advanceTimersByTime(249);
      expect(peek.isMaskPeeking("m1")).toBe(false);
      expect(peek.isFocusPeeking()).toBe(false);
      expect(focusEvents).toEqual([]);

      // Dwell completes -> both mask AND Board Focus lift cleanly!
      vi.advanceTimersByTime(1);
      expect(peek.isMaskPeeking("m1")).toBe(true);
      expect(peek.isFocusPeeking()).toBe(true);
      expect(peekEvents.at(-1)).toEqual(["m1"]);
      expect(focusEvents).toEqual([true]);

      // Hover exit -> mask re-hides and Board Focus restores cleanly!
      peek.setHoveringMask("m1", false);
      expect(peek.isMaskPeeking("m1")).toBe(false);
      expect(peek.isFocusPeeking()).toBe(false);
      expect(focusEvents).toEqual([true, false]);

      // Re-dwell then reset() -> restores Board Focus cleanly with zero dangling timers.
      peek.setHoveringMask("m1", true);
      vi.advanceTimersByTime(250);
      expect(peek.isFocusPeeking()).toBe(true);
      expect(focusEvents).toEqual([true, false, true]);

      peek.reset();
      expect(peek.isMaskPeeking("m1")).toBe(false);
      expect(peek.isFocusPeeking()).toBe(false);
      expect(focusEvents).toEqual([true, false, true, false]);

      // When Board Focus is inactive, hover-dwell peeks the mask without emitting focus peek.
      boardFocusActive = false;
      peek.setHoveringMask("m1", true);
      vi.advanceTimersByTime(250);
      expect(peek.isMaskPeeking("m1")).toBe(true);
      expect(peek.isFocusPeeking()).toBe(false);
      expect(focusEvents).toEqual([true, false, true, false]);

      peek.dispose();
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("1.5 no_video embed subframe ignores all Popup messages", () => {
    it("returns false for every Popup message type when status.state === 'no_video'", () => {
      const noVideoStatus = buildSamplePageStatus({ state: "no_video", isEmbed: true });
      const readyStatus = buildSamplePageStatus({ state: "ready", isEmbed: true });
      const visibleEnv = {
        visibilityState: "visible" as DocumentVisibilityState,
        innerWidth: 640,
        innerHeight: 360,
      };

      const allMessages: PopupToContentMessage[] = [
        { type: "KB_GET_STATUS" },
        { type: "KB_RESCAN" },
        { type: "KB_TOGGLE_TAB_ACTIVE" },
        { type: "KB_SET_CHANNEL_RULE", rule: "allow" },
        { type: "KB_UPDATE_SETTINGS", patch: { streamerMode: true } },
        { type: "KB_START_SELECTION" },
        { type: "KB_CANCEL_SELECTION" },
        { type: "KB_UPDATE_MASK", maskId: "m1", scope: "session", style: "solid" },
        { type: "KB_SWITCH_LAYOUT", variantId: "v1" },
        { type: "KB_CREATE_LAYOUT", name: "Studio" },
        { type: "KB_RENAME_LAYOUT", variantId: "v1", name: "Main" },
        { type: "KB_DELETE_LAYOUT", variantId: "v1" },
        { type: "KB_SET_BOARD_FOCUS", enabled: true },
        { type: "KB_START_BOARD_PICK", scope: "video" },
        { type: "KB_CLEAR_BOARD_RECT" },
        { type: "KB_TOGGLE_MASK_HIDDEN", maskId: "m1", scope: "session", hidden: true },
        { type: "KB_HIGHLIGHT_MASK", maskId: "m1" },
        { type: "KB_DELETE_MASK", maskId: "m1", scope: "session" },
        { type: "KB_CLEAR_CHANNEL_MASKS" },
      ];

      for (const msg of allMessages) {
        expect(
          shouldEmbedHandlePopupMessage(msg, noVideoStatus, visibleEnv),
          `no_video embed should ignore ${msg.type}`,
        ).toBe(false);
        expect(
          shouldEmbedHandlePopupMessage(msg, readyStatus, visibleEnv),
          `ready visible embed should accept ${msg.type}`,
        ).toBe(true);
      }

      // Hidden or tiny ready embeds remain suppressed.
      expect(
        shouldEmbedHandlePopupMessage(
          { type: "KB_TOGGLE_TAB_ACTIVE" },
          readyStatus,
          { visibilityState: "hidden", innerWidth: 640, innerHeight: 360 },
        ),
      ).toBe(false);
      expect(
        shouldEmbedHandlePopupMessage(
          { type: "KB_TOGGLE_TAB_ACTIVE" },
          readyStatus,
          { visibilityState: "visible", innerWidth: 20, innerHeight: 360 },
        ),
      ).toBe(false);
    });
  });
});
