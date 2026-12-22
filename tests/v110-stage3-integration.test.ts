/**
 * Stage 3 (v1.1.0) PlayerController End-to-End Integration & Break-Tests:
 * 1. Layouts Per Channel CRUD via KB_* messages (create up to 6, 7th rejected, 8-mask cap,
 *    zero cross-layout bleed, rename, delete, activeVariantId & PageStatus.layouts).
 * 2. Custom Mask Color live DOM repaint & cache busting (manual + auto masks, clear via null,
 *    invalid/alpha hex rejection, solidVariant backward compatibility).
 * 3. Board Focus Mode end-to-end: auto primaryBoardRect framing with 4 pointer-events: none
 *    panels in solid (#12151c / custom hex) & frosted modes, immediate scene-cut drop (opacity 0),
 *    manual 1-drag board fallback via KB_START_BOARD_PICK & clear via KB_CLEAR_BOARD_RECT,
 *    SelectionTool suppression, and Pause/Wake coordination.
 * 4. Board Focus E-key & Guess-the-Eval coordination: hold E fades Board Focus + all masks when
 *    Guess is off; when Guess is on, E opens Guess Picker first, then fades Board Focus + eval
 *    mask together during reveal and restores both cleanly.
 * 5. Layout Switch Rescan while video.paused === true: switching from Layout A (manual mask
 *    covering eval bar) to empty Layout B triggers cvSession.rescan() and locks auto eval mask.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_USER_SETTINGS } from "../src/core/presets/schema.js";
import type { FrameBuffer, NormalizedRect, UserSettings } from "../src/core/types.js";
import { FAST_CONFIRM_INTERVAL_MS, PAUSED_CONFIRM_DELAY_MS } from "../src/entry/cv-session.js";
import { PlayerController } from "../src/entry/player-controller.js";
import type { ExtensionApi, StorageChange } from "../src/platforms/webext/api.js";
import type { ContentToBackgroundMessage } from "../src/platforms/webext/messaging.js";
import { SETTINGS_STORAGE_KEY } from "../src/platforms/webext/storage.js";
import {
  createFakeVideo,
  createMockStorageArea,
  createSyntheticCanvasFactories,
  createTestPlatformAdapter,
  FakeElement,
  findShadowOverlayRoot,
  type InstalledMockDom,
  installMockDom,
  installMockExtensionApi,
} from "./helpers/mock-dom.js";
import { createFrame, drawChessboard, drawEvalBar } from "./helpers/synthetic-chess.js";

function createChessScene(): {
  frame: FrameBuffer;
  barRect: NormalizedRect;
  boardRect: NormalizedRect;
} {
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

  return {
    frame,
    barRect: {
      x: Number((barX / width).toFixed(4)),
      y: Number((boardY / height).toFixed(4)),
      w: Number((barW / width).toFixed(4)),
      h: Number((boardSize / height).toFixed(4)),
    },
    boardRect: {
      x: Number((boardX / width).toFixed(4)),
      y: Number((boardY / height).toFixed(4)),
      w: Number((boardSize / width).toFixed(4)),
      h: Number((boardSize / height).toFixed(4)),
    },
  };
}

describe("v1.1.0 Stage 3: PlayerController End-to-End Integration", () => {
  let activeDom: InstalledMockDom | null = null;
  let activeController: PlayerController | null = null;

  afterEach(() => {
    activeController?.dispose();
    activeController = null;
    activeDom?.restore();
    activeDom = null;
    vi.useRealTimers();
  });

  async function setupController(options: {
    getFrame: () => FrameBuffer | null;
    settings?: Partial<UserSettings>;
    paused?: boolean;
    channelId?: string;
  }) {
    activeDom = installMockDom({ href: "https://www.youtube.com/watch?v=stage3vid01" });

    const syncStore = new Map<string, unknown>([
      [
        SETTINGS_STORAGE_KEY,
        {
          ...DEFAULT_USER_SETTINGS,
          autoDetectEnabled: true,
          activationMode: "smart_auto",
          ...(options.settings ?? {}),
        },
      ],
    ]);
    const localStore = new Map<string, unknown>([["firstRunToastShown", true]]);
    const syncListeners = new Set<(changes: Record<string, StorageChange>, area: string) => void>();
    const badgeCounts: number[] = [];

    const mockExt: ExtensionApi = {
      storage: {
        sync: createMockStorageArea(syncStore),
        local: createMockStorageArea(localStore),
        onChanged: {
          addListener(fn) {
            syncListeners.add(fn);
          },
          removeListener(fn) {
            syncListeners.delete(fn);
          },
        },
      },
      runtime: {
        getURL: (p: string) => p,
        sendMessage: async (msg: unknown) => {
          const payload = msg as ContentToBackgroundMessage | undefined;
          if (payload?.type === "KB_UPDATE_BADGE") {
            badgeCounts.push(payload.count);
          }
          return undefined;
        },
        onMessage: { addListener() {}, removeListener() {} },
      },
    };
    installMockExtensionApi(mockExt);

    const video = createFakeVideo({
      paused: options.paused ?? false,
      videoWidth: 480,
      videoHeight: 270,
    });
    const container = new FakeElement("DIV");
    container.appendChild(video);
    activeDom.body.appendChild(container);

    const adapter = createTestPlatformAdapter({
      video,
      container,
      channelId: options.channelId ?? "@customchesschannel",
      channelDisplayName: "Custom Chess",
      title: "Chess Analysis Stream",
    });

    const controller = new PlayerController(adapter, {
      frameSamplerOptions: {
        backendOrder: ["html-canvas"],
        factories: createSyntheticCanvasFactories({ getFrame: options.getFrame }),
      },
    });
    activeController = controller;
    await controller.init();

    const emitSyncSettingsChange = (nextSettings: UserSettings): void => {
      const prev = syncStore.get(SETTINGS_STORAGE_KEY);
      syncStore.set(SETTINGS_STORAGE_KEY, structuredClone(nextSettings));
      for (const fn of syncListeners) {
        fn({ [SETTINGS_STORAGE_KEY]: { oldValue: prev, newValue: nextSettings } }, "sync");
      }
    };

    return {
      controller,
      video,
      container,
      syncStore,
      badgeCounts,
      emitSyncSettingsChange,
    };
  }

  it("1. Layouts Per Channel CRUD enforces 6-layout & 8-mask caps with zero cross-layout bleed", async () => {
    vi.useFakeTimers();
    const darkBlank = createFrame(480, 270, [20, 22, 28]);
    const { controller } = await setupController({
      getFrame: () => darkBlank,
      settings: { autoDetectEnabled: false },
    });

    // Add one mask on initial Default layout.
    await controller.handleSelectionCommit({
      rect: { x: 0.05, y: 0.1, w: 0.04, h: 0.7 },
      scope: "channel",
      role: "custom",
      style: "solid",
      solidVariant: "slate",
    });

    let status = controller.getStatus();
    expect(status.layouts).toHaveLength(1);
    expect(status.layouts[0]!.maskCount).toBe(1);
    expect(status.layouts[0]!.active).toBe(true);
    const defaultId = status.activeVariantId!;

    // Create 5 more layouts (total = 6) -> all succeed.
    for (let i = 2; i <= 6; i++) {
      const res = await controller.handlePopupMessage({
        type: "KB_CREATE_LAYOUT",
        name: `Layout ${i}`,
      });
      expect(res.ok).toBe(true);
    }

    status = controller.getStatus();
    expect(status.layouts).toHaveLength(6);
    const layout6Id = status.activeVariantId!;
    expect(layout6Id).not.toBe(defaultId);
    expect(status.masks).toHaveLength(0); // Zero cross-layout bleed from Default!

    // 7th layout must be rejected cleanly.
    const seventh = await controller.handlePopupMessage({
      type: "KB_CREATE_LAYOUT",
      name: "Too Many",
    });
    expect(seventh.ok).toBe(false);
    expect(controller.getStatus().layouts).toHaveLength(6);

    // Add 8 masks into active Layout 6, then verify 9th is rejected cleanly.
    for (let m = 0; m < 8; m++) {
      await controller.handleSelectionCommit({
        rect: { x: 0.1 + m * 0.08, y: 0.1, w: 0.05, h: 0.2 },
        scope: "channel",
        role: "custom",
        style: "solid",
        solidVariant: "slate",
      });
    }
    expect(controller.getStatus().masks).toHaveLength(8);

    await controller.handleSelectionCommit({
      rect: { x: 0.85, y: 0.1, w: 0.05, h: 0.2 },
      scope: "channel",
      role: "custom",
      style: "solid",
      solidVariant: "slate",
    });
    expect(controller.getStatus().masks).toHaveLength(8);
    expect(controller.getStatus().storageNotice).toContain("Maximum of 8 masks");

    // Rename Layout 6 and switch back to Default -> Default still has its 1 original mask.
    const renamed = await controller.handlePopupMessage({
      type: "KB_RENAME_LAYOUT",
      variantId: layout6Id,
      name: "Studio Desk",
    });
    expect(renamed.ok).toBe(true);
    expect(controller.getStatus().layouts.find((l) => l.id === layout6Id)?.name).toBe("Studio Desk");

    const switched = await controller.handlePopupMessage({
      type: "KB_SWITCH_LAYOUT",
      variantId: defaultId,
    });
    expect(switched.ok).toBe(true);
    expect(controller.getStatus().activeVariantId).toBe(defaultId);
    expect(controller.getStatus().masks).toHaveLength(1);

    // Delete Studio Desk -> 5 layouts remain, Default stays active.
    const deleted = await controller.handlePopupMessage({
      type: "KB_DELETE_LAYOUT",
      variantId: layout6Id,
    });
    expect(deleted.ok).toBe(true);
    expect(controller.getStatus().layouts).toHaveLength(5);
    expect(controller.getStatus().activeVariantId).toBe(defaultId);
  });

  it("2. Custom Mask Color updates live DOM background immediately via KB_UPDATE_MASK and clears back to solidVariant on null", async () => {
    vi.useFakeTimers();
    const { frame } = createChessScene();
    const { controller, container } = await setupController({
      getFrame: () => frame,
      settings: { autoDetectEnabled: true },
    });

    // Lock auto:t1.
    vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);
    const autoMask = controller.getStatus().masks.find((m) => m.scope === "auto");
    expect(autoMask).toBeDefined();

    // Update auto mask with valid custom opaque hex #2B1E3A.
    const resAuto = await controller.handlePopupMessage({
      type: "KB_UPDATE_MASK",
      maskId: autoMask!.id,
      scope: "auto",
      role: "eval",
      style: "solid",
      solidVariant: "slate",
      customColor: "#2B1E3A",
    });
    expect(resAuto.ok).toBe(true);
    const shadow = findShadowOverlayRoot(container)!;
    const autoEl = shadow.querySelectorAll(".kb-mask")[0]!;
    expect(autoEl.style.backgroundColor).toBe("#2b1e3a");
    expect(controller.getStatus().masks[0]!.customColor).toBe("#2b1e3a");
    expect(controller.getStatus().masks[0]!.solidVariant).toBe("slate");

    // Clear customColor with null -> falls back to slate (#1e222a).
    await controller.handlePopupMessage({
      type: "KB_UPDATE_MASK",
      maskId: autoMask!.id,
      scope: "auto",
      role: "eval",
      style: "solid",
      solidVariant: "slate",
      customColor: null,
    });
    expect(autoEl.style.backgroundColor).toBe("#1e222a");
    expect(controller.getStatus().masks[0]!.customColor).toBeUndefined();

    // Add a manual channel mask and test customColor + invalid alpha hex rejection.
    await controller.handleSelectionCommit({
      rect: { x: 0.72, y: 0.1, w: 0.2, h: 0.2 },
      scope: "channel",
      role: "custom",
      style: "solid",
      solidVariant: "black",
    });
    const manualMask = controller.getStatus().masks.find((m) => m.scope === "channel")!;
    await controller.handlePopupMessage({
      type: "KB_UPDATE_MASK",
      maskId: manualMask.id,
      scope: "channel",
      style: "solid",
      customColor: "#142233",
    });
    const manualEl = shadow
      .querySelectorAll(".kb-mask")
      .find((el) => el.dataset.maskId === manualMask.id)!;
    expect(manualEl.style.backgroundColor).toBe("#142233");
    expect(controller.getStatus().masks.find((m) => m.id === manualMask.id)?.solidVariant).toBe(
      "black",
    );

    // Invalid alpha hex must be rejected (never applied).
    await controller.handlePopupMessage({
      type: "KB_UPDATE_MASK",
      maskId: manualMask.id,
      scope: "channel",
      style: "solid",
      customColor: "#12345680",
    });
    expect(manualEl.style.backgroundColor).toBe("#142233");
  });

  it("3. Board Focus Mode frames auto board with 4 pointer-events: none panels, switches solid/frosted, drops on scene cut, supports manual pick/clear, suppresses during selection, and hides on Pause", async () => {
    vi.useFakeTimers();
    const { frame: chessFrame } = createChessScene();
    const talkingHead = createFrame(480, 270, [205, 185, 165]);
    let currentFrame: FrameBuffer = chessFrame;

    const { controller, container, video, emitSyncSettingsChange } = await setupController({
      getFrame: () => currentFrame,
      settings: { autoDetectEnabled: true, boardFocusEnabled: false },
    });

    // Lock board first.
    vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);
    expect(controller.getCvSession().getPrimaryBoardRect()).not.toBeNull();

    // Enable Board Focus via KB_SET_BOARD_FOCUS.
    const enableRes = await controller.handlePopupMessage({
      type: "KB_SET_BOARD_FOCUS",
      enabled: true,
    });
    expect(enableRes.ok).toBe(true);
    const status = controller.getStatus();
    expect(status.boardFocusEnabled).toBe(true);
    expect(status.boardFocusActive).toBe(true);
    expect(status.hasManualBoardRect).toBe(false);

    const shadow = findShadowOverlayRoot(container)!;
    const focusLayer = shadow.querySelector(".kb-focus-layer")!;
    const panels = shadow.querySelectorAll(".kb-focus-panel");
    expect(panels).toHaveLength(4);
    expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(true);
    for (const panel of panels) {
      expect(panel.style.pointerEvents).toBe("none");
      expect(panel.style.backgroundColor).toBe("#12151c");
    }

    // Switch to frosted mode via sync storage change.
    emitSyncSettingsChange({
      ...controller.getStatus().settings,
      boardFocusEnabled: true,
      boardFocusStyle: "frosted",
    });
    const frostedBackdrop = shadow.querySelector(".kb-focus-frosted-backdrop")!;
    expect(frostedBackdrop).not.toBeNull();
    expect(frostedBackdrop.style.display).toBe("block");
    expect(frostedBackdrop.style.pointerEvents).toBe("none");
    expect(frostedBackdrop.style.maskPosition).toMatch(/^0 0, \d+px \d+px$/);
    expect(frostedBackdrop.style.maskSize).toMatch(/^100% 100%, \d+px \d+px$/);
    for (const panel of panels) {
      expect(panel.style.display).toBe("none");
      expect(panel.style.backgroundColor).toBe("");
    }

    // Open SelectionTool -> Board Focus suppresses temporarily; cancel -> restores.
    await controller.handlePopupMessage({ type: "KB_START_SELECTION" });
    expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(false);
    await controller.handlePopupMessage({ type: "KB_CANCEL_SELECTION" });
    expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(true);

    // Pause hides host (hiding masks + Board Focus together); Wake restores cleanly.
    await controller.handlePopupMessage({ type: "KB_TOGGLE_TAB_ACTIVE" });
    expect(controller.getOverlayHost().isVisible()).toBe(false);
    await controller.handlePopupMessage({ type: "KB_TOGGLE_TAB_ACTIVE" });
    expect(controller.getOverlayHost().isVisible()).toBe(true);
    expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(true);

    // Scene cut to talking head -> drops Board Focus immediately (zero full-screen blackout!).
    currentFrame = talkingHead;
    video.currentTime += 10;
    controller.getCvSession().runTick("timer");
    expect(controller.getCvSession().getPrimaryBoardRect()).toBeNull();
    expect(controller.getStatus().boardFocusActive).toBe(false);
    expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(false);

    // Manual 1-drag board fallback via KB_START_BOARD_PICK + handleBoardPickCommit works when no auto board.
    const pickStart = await controller.handlePopupMessage({
      type: "KB_START_BOARD_PICK",
      scope: "channel",
    });
    expect(pickStart.ok).toBe(true);
    expect(controller.getSelectionTool().isActive()).toBe(true);
    expect(controller.getSelectionTool().getMode()).toBe("board");

    await controller.handleBoardPickCommit(
      { x: 0.2, y: 0.12, w: 0.45, h: 0.78 },
      "channel",
    );
    expect(controller.getStatus().hasManualBoardRect).toBe(true);
    expect(controller.getStatus().boardFocusActive).toBe(true);
    expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(true);

    // KB_CLEAR_BOARD_RECT removes manual fallback and drops Board Focus cleanly.
    const clearRes = await controller.handlePopupMessage({ type: "KB_CLEAR_BOARD_RECT" });
    expect(clearRes.ok).toBe(true);
    expect(controller.getStatus().hasManualBoardRect).toBe(false);
    expect(controller.getStatus().boardFocusActive).toBe(false);
    expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(false);
  });

  it("4. Board Focus E-key peeks Board Focus + all masks when Guess is off, and opens Guess Picker first then reveals both when Guess is on", async () => {
    vi.useFakeTimers();
    const { frame } = createChessScene();
    const { controller, container } = await setupController({
      getFrame: () => frame,
      settings: {
        autoDetectEnabled: true,
        boardFocusEnabled: true,
        guessEvalEnabled: false,
        peekDurationMs: 3000,
      },
    });

    vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);
    await controller.handleSelectionCommit({
      rect: { x: 0.72, y: 0.1, w: 0.2, h: 0.2 },
      scope: "video",
      role: "lines",
      style: "blur",
    });

    const shadow = findShadowOverlayRoot(container)!;
    const focusLayer = shadow.querySelector(".kb-focus-layer")!;
    expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(true);

    // 4a. Guess OFF: holding E fades Board Focus + peeks ALL active masks (both eval and lines).
    activeDom!.dispatchWindowEvent("keydown", {
      key: "e",
      repeat: false,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(false);
    for (const mask of controller.getRenderedMasks()) {
      expect(controller.isMaskPeeking(mask.id)).toBe(true);
    }

    activeDom!.dispatchWindowEvent("keyup", {
      key: "e",
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(true);
    for (const mask of controller.getRenderedMasks()) {
      expect(controller.isMaskPeeking(mask.id)).toBe(false);
    }

    // 4b. Guess ON: pressing E opens Guess Picker FIRST while keeping Board Focus visible.
    await controller.handlePopupMessage({
      type: "KB_UPDATE_SETTINGS",
      patch: { guessEvalEnabled: true },
    });
    activeDom!.dispatchWindowEvent("keydown", {
      key: "e",
      repeat: false,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    expect(controller.isGuessPickerOpen()).toBe(true);
    expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(true);

    // Submit a guess (click "=" button -> key 3) -> BOTH Board Focus and eval mask reveal together!
    const evalMaskId = controller.getRenderedMasks().find((m) => m.role === "eval")!.id;
    const guessButtons = shadow.querySelectorAll(".kb-guess-btn");
    expect(guessButtons).toHaveLength(5);
    guessButtons[2]!.dispatch("click");

    expect(controller.isGuessPickerOpen()).toBe(false);
    expect(controller.isMaskPeeking(evalMaskId)).toBe(true);
    expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(false);

    // After reveal duration elapses, BOTH eval mask and Board Focus restore cleanly together.
    vi.advanceTimersByTime(5000);
    expect(controller.isMaskPeeking(evalMaskId)).toBe(false);
    expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(true);
  });

  it("5. Layout Switch Rescan: switching from Layout A (manual mask covering eval bar) to empty Layout B locks auto eval mask even while video.paused === true", async () => {
    vi.useFakeTimers();
    const { frame, barRect } = createChessScene();
    const { controller } = await setupController({
      getFrame: () => frame,
      settings: { autoDetectEnabled: true },
      paused: true,
    });

    // Save Layout A with a manual mask covering the eval bar.
    await controller.handleSelectionCommit({
      rect: barRect,
      scope: "channel",
      role: "custom",
      style: "solid",
      solidVariant: "slate",
    });

    // Create empty Layout B (which switches activeVariantId to Layout B), then switch back to Layout A first.
    const defaultId = controller.getStatus().activeVariantId!;
    const createRes = await controller.handlePopupMessage({
      type: "KB_CREATE_LAYOUT",
      name: "Clean Layout",
    });
    expect(createRes.ok).toBe(true);
    const layoutBId = controller.getStatus().activeVariantId!;

    // Switch back to Layout A (manual mask covers eval bar -> 0 auto masks!).
    await controller.handlePopupMessage({ type: "KB_SWITCH_LAYOUT", variantId: defaultId });
    vi.advanceTimersByTime(PAUSED_CONFIRM_DELAY_MS + 50);
    expect(controller.getStatus().autoMaskCount).toBe(0);
    expect(controller.getStatus().masks.filter((m) => m.scope === "channel")).toHaveLength(1);

    // Now switch from Layout A -> empty Layout B while video.paused === true!
    const rescanSpy = vi.spyOn(controller.getCvSession(), "rescan");
    await controller.handlePopupMessage({ type: "KB_SWITCH_LAYOUT", variantId: layoutBId });
    expect(rescanSpy).toHaveBeenCalled();

    // Advance paused confirmation timer -> auto eval mask locks cleanly even while paused!
    vi.advanceTimersByTime(PAUSED_CONFIRM_DELAY_MS + 50);
    const afterSwitch = controller.getStatus();
    expect(afterSwitch.activeVariantId).toBe(layoutBId);
    expect(afterSwitch.masks.filter((m) => m.scope === "channel")).toHaveLength(0);
    expect(afterSwitch.autoMaskCount).toBe(1);
    expect(controller.getCvSession().getTrackerSnapshot().phase).toBe("locked");
  });
});
