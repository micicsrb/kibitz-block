/**
 * Stage 1 (v1.1.0) Core Refactor & Detection Reliability break-test suite:
 * 1. Hidden manual mask allows overlapping auto-mask detection & rendering; unhiding yields cleanly.
 * 2. Unverified manual verified eval mask allows shifted overlapping auto bar; re-verifying yields cleanly.
 * 3. Deleting/hiding/updating a blocking mask while video.paused===true resets throttle state and wakes CV.
 * 4. KB_RESCAN resets throttle state, triggers "wake", returns PageStatus, and is a no-op when paused/dormant/off.
 * 5. Skipped throttle ticks do not clobber lastSceneSignature so gradual crossfades still wake discovery.
 * 6. High sceneDelta drops locked auto-masks in 1 tick; low sceneDelta keeps 2-tick hysteresis;
 *    200 ms fast-confirm accelerates hits===1 lock and missedTicks===1 drop with zero dangling timers.
 * 7. Popup scheduleFollowUpScanRefresh polls after delete/hide/clear even when maskCount > 0 and stops early.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { detectEvalBars, verifyEvalRoi } from "../src/core/cv/eval-detector.js";
import { rectsOverlapForMaskDedupe } from "../src/core/presets/mask-merge.js";
import { createChannelPresetKey, DEFAULT_USER_SETTINGS } from "../src/core/presets/schema.js";
import type { ChannelPreset, FrameBuffer, UserSettings } from "../src/core/types.js";
import {
  CV_TICK_INTERVAL_MS,
  FAST_CONFIRM_INTERVAL_MS,
  PAUSED_CONFIRM_DELAY_MS,
} from "../src/entry/cv-session.js";
import { PlayerController } from "../src/entry/player-controller.js";
import type { ExtensionApi } from "../src/platforms/webext/api.js";
import type {
  ContentResponse,
  MaskSummary,
  PopupToContentMessage,
} from "../src/platforms/webext/messaging.js";
import { SETTINGS_STORAGE_KEY } from "../src/platforms/webext/storage.js";
import { initPopupView } from "../src/ui/popup/popup-view.js";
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
import { createFrame, drawChessboard, drawEvalBar, fillRect } from "./helpers/synthetic-chess.js";

function createStandardChessFrame(
  options: {
    barX?: number;
    boardSide?: "left" | "right";
    bg?: [number, number, number];
    splitFrac?: number;
    obscureBar?: boolean;
  } = {},
): FrameBuffer {
  const width = 480;
  const height = 270;
  const bg = options.bg ?? [26, 28, 34];
  const barX = options.barX ?? 72;
  const barW = 12;
  const boardY = 27;
  const boardSize = 216;
  const boardSide = options.boardSide ?? "right";
  const boardX = boardSide === "right" ? barX + barW + 2 : barX - boardSize - 2;

  const frame = createFrame(width, height, bg);
  drawChessboard(frame, {
    x: boardX,
    y: boardY,
    size: boardSize,
    lightSquare: [238, 238, 210],
    darkSquare: [118, 150, 86],
    withPieces: true,
  });

  if (!options.obscureBar) {
    drawEvalBar(frame, {
      x: barX,
      y: boardY,
      width: barW,
      height: boardSize,
      topColor: [64, 61, 57],
      bottomColor: [245, 245, 245],
      splitFrac: options.splitFrac ?? 0.38,
    });
  } else {
    // Cover only the eval bar region with backdrop color (low sceneDelta across the full frame).
    fillRect(frame, barX - 2, boardY - 2, barW + 4, boardSize + 4, bg);
  }
  return frame;
}

describe("v1.1.0 Stage 1: Core Refactor & Detection Reliability", () => {
  let activeDom: InstalledMockDom | null = null;
  let activeController: PlayerController | null = null;

  afterEach(() => {
    activeController?.dispose();
    activeController = null;
    activeDom?.restore();
    activeDom = null;
    vi.useRealTimers();
  });

  async function setupLiveController(options: {
    getFrame: () => FrameBuffer | null;
    settings?: Partial<UserSettings>;
    syncSeed?: Array<[string, unknown]>;
    localSeed?: Array<[string, unknown]>;
    paused?: boolean;
    channelId?: string | null;
    title?: string | null;
    videoId?: string | null;
  }) {
    activeDom = installMockDom({
      href: `https://www.youtube.com/watch?v=${options.videoId ?? "stage1vid01"}`,
    });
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
      ...(options.syncSeed ?? []),
    ]);
    const localStore = new Map<string, unknown>([
      ["firstRunToastShown", true],
      ...(options.localSeed ?? []),
    ]);

    const mockExt: ExtensionApi = {
      storage: {
        sync: createMockStorageArea(syncStore),
        local: createMockStorageArea(localStore),
        onChanged: { addListener() {}, removeListener() {} },
      },
      runtime: {
        getURL: (p: string) => p,
        sendMessage: async () => undefined,
        onMessage: { addListener() {}, removeListener() {} },
      },
    };
    installMockExtensionApi(mockExt);

    const video = createFakeVideo({
      paused: options.paused ?? true,
      videoWidth: 480,
      videoHeight: 270,
    });
    const container = new FakeElement("DIV");
    container.appendChild(video);
    activeDom.body.appendChild(container);

    let triggerNav: ((reason: "start" | "update") => void) | null = null;
    const adapter = createTestPlatformAdapter({
      video,
      container,
      videoId: options.videoId,
      channelId: options.channelId !== undefined ? options.channelId : "@unknownchess",
      channelDisplayName: "UnknownChess",
      title: options.title !== undefined ? options.title : "Chess Blitz Game",
      onRegisterNav: (cb) => {
        triggerNav = cb;
      },
    });

    const controller = new PlayerController(adapter, {
      frameSamplerOptions: {
        backendOrder: ["html-canvas"],
        factories: createSyntheticCanvasFactories({ getFrame: options.getFrame }),
      },
    });
    activeController = controller;
    await controller.init();

    return {
      controller,
      video,
      container,
      syncStore,
      localStore,
      triggerNav: (reason: "start" | "update") => triggerNav?.(reason),
    };
  }

  it("1. hidden manual mask allows overlapping auto-mask detection & rendering; unhiding yields with zero duplicate boxes", async () => {
    vi.useFakeTimers();
    const frame = createStandardChessFrame({ barX: 72, boardSide: "right" });
    const detected = detectEvalBars(frame);
    expect(detected).toHaveLength(1);
    const barRect = detected[0]!.rect;

    const presetKey = createChannelPresetKey("youtube", "@unknownchess");
    const preset: ChannelPreset = {
      schemaVersion: 1,
      platform: "youtube",
      channelId: "@unknownchess",
      displayName: "UnknownChess",
      updatedAt: 1700000000000,
      variants: [
        {
          id: "v1",
          name: "Manual",
          verificationMode: "static",
          masks: [
            {
              id: "m_blocking",
              rect: barRect,
              role: "eval",
              style: "solid",
              solidVariant: "slate",
              verificationMode: "static",
            },
          ],
        },
      ],
    };

    const { controller } = await setupLiveController({
      getFrame: () => frame,
      syncSeed: [[presetKey, preset]],
      paused: true,
    });

    // While manual mask is visible, auto-mask is suppressed and only manual renders.
    expect(controller.getRenderedMasks().map((m) => m.id)).toEqual(["m_blocking"]);
    expect(controller.getStatus().autoMaskCount).toBe(0);

    // Hide the manual mask via popup toggle -> triggers immediate rescan ("wake") + paused confirm.
    const hideRes = await controller.handlePopupMessage({
      type: "KB_TOGGLE_MASK_HIDDEN",
      maskId: "m_blocking",
      scope: "channel",
      hidden: true,
    });
    expect(hideRes.ok).toBe(true);

    // Complete 2-tick lock while paused via paused-confirm timer.
    vi.advanceTimersByTime(PAUSED_CONFIRM_DELAY_MS + 10);

    const renderedWhileHidden = controller.getRenderedMasks();
    expect(renderedWhileHidden).toHaveLength(1);
    expect(renderedWhileHidden[0]!.id.startsWith("auto:")).toBe(true);
    const statusWhileHidden = controller.getStatus();
    expect(statusWhileHidden.autoMaskCount).toBe(1);
    expect(statusWhileHidden.masks.find((m) => m.id === "m_blocking")?.hidden).toBe(true);

    // Unhide the manual mask -> immediately yields auto-mask back to manual with zero duplicate boxes.
    const unhideRes = await controller.handlePopupMessage({
      type: "KB_TOGGLE_MASK_HIDDEN",
      maskId: "m_blocking",
      scope: "channel",
      hidden: false,
    });
    expect(unhideRes.ok).toBe(true);
    if (unhideRes.ok && "status" in unhideRes) {
      expect(unhideRes.status.autoMaskCount).toBe(0);
    }

    const renderedAfterUnhide = controller.getRenderedMasks();
    expect(renderedAfterUnhide).toHaveLength(1);
    expect(renderedAfterUnhide[0]!.id).toBe("m_blocking");
  });

  it("2. unverified manual verified eval mask allows an overlapping shifted auto bar to lock and yields cleanly upon re-verification", async () => {
    // Original frame: bar at x=228..240 with board on RIGHT.
    const frameOriginal = createStandardChessFrame({ barX: 228, boardSide: "right" });
    const origDet = detectEvalBars(frameOriginal);
    expect(origDet).toHaveLength(1);
    const origRect = origDet[0]!.rect;

    // Shifted overlapping frame: bar at x=232..244 with board on LEFT.
    // Overlaps origRect under mask dedupe, yet origRect with boardSide="right" fails verifyEvalRoi.
    const frameShifted = createStandardChessFrame({ barX: 232, boardSide: "left" });
    const shiftedDet = detectEvalBars(frameShifted);
    expect(shiftedDet).toHaveLength(1);
    expect(rectsOverlapForMaskDedupe(shiftedDet[0]!.rect, origRect)).toBe(true);
    expect(verifyEvalRoi(frameShifted, origRect, "right").present).toBe(false);
    expect(verifyEvalRoi(frameOriginal, origRect, "right").present).toBe(true);

    let currentFrame: FrameBuffer = frameShifted;
    const presetKey = createChannelPresetKey("youtube", "@unknownchess");
    const preset: ChannelPreset = {
      schemaVersion: 1,
      platform: "youtube",
      channelId: "@unknownchess",
      displayName: "UnknownChess",
      updatedAt: 1700000000000,
      variants: [
        {
          id: "v1",
          name: "Verified Manual",
          verificationMode: "verified",
          boardSide: "right",
          masks: [
            {
              id: "m_verified_right",
              rect: origRect,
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

    const { controller, video } = await setupLiveController({
      getFrame: () => currentFrame,
      syncSeed: [[presetKey, preset]],
      paused: true,
    });

    // Tick 1 happened during init (load); run tick 2 so shifted overlapping auto bar locks.
    controller.getCvSession().runTick("timer");

    expect(controller.getCvSession().isVerifiedManualVisible("m_verified_right")).toBe(false);
    const renderedOnShifted = controller.getRenderedMasks();
    expect(renderedOnShifted).toHaveLength(1);
    expect(renderedOnShifted[0]!.id.startsWith("auto:")).toBe(true);
    expect(controller.getStatus().autoMaskCount).toBe(1);

    // Switch back to frameOriginal at a new timestamp -> manual verified mask immediately re-verifies
    // on tick 1 and overlapping auto bar yields cleanly with ZERO duplicate boxes.
    currentFrame = frameOriginal;
    video.currentTime += 1;
    controller.getCvSession().runTick("timer");

    expect(controller.getCvSession().isVerifiedManualVisible("m_verified_right")).toBe(true);
    const renderedOnOriginal = controller.getRenderedMasks();
    expect(renderedOnOriginal).toHaveLength(1);
    expect(renderedOnOriginal[0]!.id).toBe("m_verified_right");
    expect(controller.getStatus().autoMaskCount).toBe(0);
  });

  it("3. deleting, hiding, or updating a blocking custom mask while video.paused===true resets throttle state and executes immediate wake tick", async () => {
    vi.useFakeTimers();
    const darkEmpty = createFrame(480, 270, [20, 20, 20]);
    const chessFrame = createStandardChessFrame({ barX: 72, boardSide: "right" });
    const barRect = detectEvalBars(chessFrame)[0]!.rect;

    let currentFrame: FrameBuffer = darkEmpty;
    const { controller, video } = await setupLiveController({
      getFrame: () => currentFrame,
      paused: true,
    });
    expect(video.paused).toBe(true);

    // Drive throttle state up: 8 empty scans -> emptyScanStreak >= 6, then 1 skipped tick -> emptySkipCounter === 1.
    for (let i = 0; i < 8; i++) {
      controller.getCvSession().runTick("timer");
    }
    expect(controller.getCvSession().getDiagnostics().emptyScanStreak).toBeGreaterThanOrEqual(6);
    expect(controller.getCvSession().getDiagnostics().emptySkipCounter).toBeGreaterThanOrEqual(1);

    // Add a blocking manual eval mask while paused.
    controller.getMaskState().addSessionMask({
      id: "m_block_1",
      rect: barRect,
      role: "eval",
      style: "solid",
      solidVariant: "slate",
      verificationMode: "static",
    });

    // Switch frame to live chess board at a new timestamp while video remains paused, then delete blocking mask.
    currentFrame = chessFrame;
    video.currentTime += 1;
    const runTickSpy = vi.spyOn(controller.getCvSession(), "runTick");

    const delRes = await controller.handlePopupMessage({
      type: "KB_DELETE_MASK",
      maskId: "m_block_1",
      scope: "session",
    });
    expect(delRes.ok).toBe(true);
    expect(video.paused).toBe(true);
    expect(runTickSpy).toHaveBeenCalledWith("wake");

    const diagAfterDelete = controller.getCvSession().getDiagnostics();
    expect(diagAfterDelete.emptyScanStreak).toBe(0);
    expect(diagAfterDelete.emptySkipCounter).toBe(0);
    expect(diagAfterDelete.ticksSinceFullDiscovery).toBe(0);

    // Paused confirm timer completes lock while still paused.
    vi.advanceTimersByTime(PAUSED_CONFIRM_DELAY_MS + 10);
    expect(controller.getRenderedMasks().some((m) => m.id.startsWith("auto:"))).toBe(true);

    // Now test KB_UPDATE_MASK (changing role on a manual mask) triggers rescan while paused.
    runTickSpy.mockClear();
    controller.getMaskState().addSessionMask({
      id: "m_role_test",
      rect: { x: 0.72, y: 0.1, w: 0.2, h: 0.2 },
      role: "lines",
      style: "blur",
      verificationMode: "static",
    });
    await controller.handlePopupMessage({
      type: "KB_UPDATE_MASK",
      maskId: "m_role_test",
      scope: "session",
      role: "eval",
      style: "solid",
      solidVariant: "slate",
    });
    expect(runTickSpy).toHaveBeenCalledWith("wake");
  });

  it("4. KB_RESCAN resets throttle state, triggers wake, returns PageStatus, and is a safe no-op when paused/dormant/off", async () => {
    vi.useFakeTimers();
    const darkEmpty = createFrame(480, 270, [20, 20, 20]);
    const chessFrame = createStandardChessFrame({ barX: 72, boardSide: "right" });
    let currentFrame: FrameBuffer = darkEmpty;

    const { controller, video } = await setupLiveController({
      getFrame: () => currentFrame,
      paused: true,
    });

    // Build throttle state.
    for (let i = 0; i < 8; i++) {
      controller.getCvSession().runTick("timer");
    }
    expect(controller.getCvSession().getDiagnostics().emptyScanStreak).toBeGreaterThanOrEqual(6);

    // Active + Auto-Detect on: KB_RESCAN resets throttle state, fires "wake", returns PageStatus.
    currentFrame = chessFrame;
    video.currentTime += 1;
    const runTickSpy = vi.spyOn(controller.getCvSession(), "runTick");
    const rescanActive = await controller.handlePopupMessage({ type: "KB_RESCAN" });
    expect(rescanActive.ok).toBe(true);
    expect("status" in rescanActive && rescanActive.status.state).toBe("ready");
    expect(runTickSpy).toHaveBeenCalledWith("wake");
    expect(controller.getCvSession().getDiagnostics().emptyScanStreak).toBe(0);
    expect(controller.getCvSession().getDiagnostics().emptySkipCounter).toBe(0);
    expect(controller.getCvSession().getDiagnostics().ticksSinceFullDiscovery).toBe(0);

    // Paused tab: KB_RESCAN is a safe no-op.
    await controller.handlePopupMessage({ type: "KB_TOGGLE_TAB_ACTIVE" });
    runTickSpy.mockClear();
    const rescanPaused = await controller.handlePopupMessage({ type: "KB_RESCAN" });
    expect(rescanPaused.ok).toBe(true);
    expect("status" in rescanPaused && rescanPaused.status.state).toBe("paused");
    expect(runTickSpy).not.toHaveBeenCalled();

    // Wake back up, then turn Auto-Detect OFF: KB_RESCAN is a safe no-op.
    await controller.handlePopupMessage({ type: "KB_TOGGLE_TAB_ACTIVE" });
    await controller.handlePopupMessage({
      type: "KB_UPDATE_SETTINGS",
      patch: { autoDetectEnabled: false },
    });
    runTickSpy.mockClear();
    const rescanAutoOff = await controller.handlePopupMessage({ type: "KB_RESCAN" });
    expect(rescanAutoOff.ok).toBe(true);
    expect("status" in rescanAutoOff && rescanAutoOff.status.autoDetectActive).toBe(false);
    expect(runTickSpy).not.toHaveBeenCalled();

    // Dormant non-chess video: KB_RESCAN is a safe no-op.
    controller.dispose();
    activeController = null;
    activeDom?.restore();
    activeDom = null;

    const dormantSetup = await setupLiveController({
      getFrame: () => chessFrame,
      title: "Cooking Pasta Tutorial",
      channelId: "@chefchannel",
      paused: true,
    });
    const dormantRunTickSpy = vi.spyOn(dormantSetup.controller.getCvSession(), "runTick");
    const rescanDormant = await dormantSetup.controller.handlePopupMessage({ type: "KB_RESCAN" });
    expect(rescanDormant.ok).toBe(true);
    expect("status" in rescanDormant && rescanDormant.status.state).toBe("dormant_non_chess");
    expect(dormantRunTickSpy).not.toHaveBeenCalled();
  });

  it("5. skipped throttle ticks do not overwrite lastSceneSignature so gradual multi-tick crossfades still wake discovery", async () => {
    let currentFrame: FrameBuffer = createFrame(480, 270, [20, 20, 20]);
    const { controller, video } = await setupLiveController({
      getFrame: () => currentFrame,
      paused: true,
    });

    const cv = controller.getCvSession();

    // Advance past emptyScanStreak >= 16 (skipLimit = 3) on luma=20 frames.
    while (cv.getDiagnostics().emptyScanStreak < 16) {
      video.currentTime += 1;
      cv.runTick("timer");
    }
    // Wait until emptySkipCounter resets to 0 on a scanned tick so the next 3 ticks are eligible for skip.
    while (cv.getDiagnostics().emptySkipCounter !== 0) {
      video.currentTime += 1;
      cv.runTick("timer");
    }

    const sigBeforeCrossfade = new Uint8Array(cv.getDiagnostics().lastSceneSignature!);
    expect(sigBeforeCrossfade[0]).toBe(20);

    // Crossfade step 1: luma=30 (delta = 10 < 18). Tick is skipped, so lastSceneSignature MUST remain 20!
    currentFrame = createFrame(480, 270, [30, 30, 30]);
    video.currentTime += 1;
    cv.runTick("timer");
    expect(cv.getDiagnostics().emptySkipCounter).toBe(1);
    expect(cv.getDiagnostics().lastSceneSignature![0]).toBe(20);

    // Crossfade step 2: luma=40 (step delta from 30 would be only 10, but cumulative delta from 20 is 20 >= 18!).
    // Must wake discovery immediately and update lastSceneSignature to 40!
    currentFrame = createFrame(480, 270, [40, 40, 40]);
    video.currentTime += 1;
    cv.runTick("timer");
    expect(cv.getDiagnostics().emptySkipCounter).toBe(0);
    expect(cv.getDiagnostics().emptyScanStreak).toBe(1);
    expect(cv.getDiagnostics().lastSceneSignature![0]).toBe(40);
  });

  it("6. high sceneDelta drops locked auto-masks in 1 tick; low sceneDelta keeps 2-tick hysteresis; 200 ms fast-confirm accelerates lock & drop with zero dangling timers", async () => {
    vi.useFakeTimers();
    const chessFrame = createStandardChessFrame({ barX: 72, boardSide: "right", bg: [26, 28, 34] });
    const brightCameraCut = createFrame(480, 270, [215, 210, 205]); // sceneDelta >> 18
    const lowDeltaGlitchFrame = createStandardChessFrame({
      barX: 72,
      boardSide: "right",
      bg: [26, 28, 34],
      obscureBar: true, // Same scene except eval bar obscured -> low sceneDelta < 18
    });

    let currentFrame: FrameBuffer = chessFrame;
    const { controller, video, triggerNav } = await setupLiveController({
      getFrame: () => currentFrame,
      paused: false,
    });
    const cv = controller.getCvSession();

    // 6a. On initial playing load tick (t=0): uncached bar enters candidate (hits===1) and schedules 200 ms fast-confirm.
    expect(cv.getTrackerSnapshot().phase).toBe("candidate");
    expect(cv.getTrackerSnapshot().candidateCount).toBe(1);
    expect(cv.getDiagnostics().hasCvTimer).toBe(true);
    expect(cv.getDiagnostics().hasFastConfirmTimer).toBe(true);

    // Advance 200 ms (well before 600 ms steady-state tick): fast-confirm locks the bar immediately!
    vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);
    expect(cv.getTrackerSnapshot().phase).toBe("locked");
    expect(cv.getTrackerSnapshot().activeBars).toHaveLength(1);
    expect(cv.getDiagnostics().hasFastConfirmTimer).toBe(false);
    expect(cv.getDiagnostics().hasCvTimer).toBe(true);

    // 6b. High sceneDelta camera cut drops locked auto-mask in 1 tick (immediateHide: true).
    currentFrame = brightCameraCut;
    cv.runTick("timer");
    expect(cv.getTrackerSnapshot().phase).toBe("hidden");
    expect(cv.getTrackerSnapshot().activeBars).toHaveLength(0);
    expect(controller.getRenderedMasks()).toHaveLength(0);

    // Return to chess frame -> fast 1-tick relock from hidden memory.
    currentFrame = chessFrame;
    cv.runTick("timer");
    expect(cv.getTrackerSnapshot().phase).toBe("locked");
    expect(cv.getTrackerSnapshot().activeBars).toHaveLength(1);

    // 6c. Low sceneDelta miss keeps 2-tick hysteresis (stays locked on tick 1 with missedTicks===1)
    //     and schedules 200 ms fast-confirm!
    currentFrame = lowDeltaGlitchFrame;
    cv.runTick("timer");
    expect(cv.getTrackerSnapshot().phase).toBe("locked");
    expect(cv.getTrackerSnapshot().activeBars).toHaveLength(1);
    expect(cv.getTrackerSnapshot().activeBars[0]!.missedTicks).toBe(1);
    expect(cv.getDiagnostics().hasFastConfirmTimer).toBe(true);

    // If single-frame glitch recovers before 200 ms fast-confirm fires -> zero flicker, stays locked!
    currentFrame = chessFrame;
    vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);
    expect(cv.getTrackerSnapshot().phase).toBe("locked");
    expect(cv.getTrackerSnapshot().activeBars[0]!.missedTicks).toBe(0);
    expect(cv.getDiagnostics().hasFastConfirmTimer).toBe(false);

    // If low-delta disappearance persists across the 200 ms fast-confirm -> drops in 200 ms (not 600 ms)!
    currentFrame = lowDeltaGlitchFrame;
    cv.runTick("timer");
    expect(cv.getTrackerSnapshot().activeBars[0]!.missedTicks).toBe(1);
    expect(cv.getDiagnostics().hasFastConfirmTimer).toBe(true);

    vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);
    expect(cv.getTrackerSnapshot().phase).toBe("hidden");
    expect(cv.getTrackerSnapshot().activeBars).toHaveLength(0);
    expect(cv.getDiagnostics().hasFastConfirmTimer).toBe(false);

    // 6d. Cancel fastConfirmTimer cleanly on pause, seek, rescan, route change, and dispose.
    // Re-lock and create a pending fastConfirmTimer via missedTicks === 1.
    currentFrame = chessFrame;
    cv.runTick("timer");
    currentFrame = lowDeltaGlitchFrame;
    cv.runTick("timer");
    expect(cv.getDiagnostics().hasFastConfirmTimer).toBe(true);

    // Pause cancels both cvTimer and fastConfirmTimer.
    video.paused = true;
    video.dispatch("pause");
    expect(cv.getDiagnostics().hasFastConfirmTimer).toBe(false);
    expect(cv.getDiagnostics().hasCvTimer).toBe(false);

    // Resume playing, trigger fastConfirmTimer again, then seek to empty frame -> cancels fastConfirmTimer.
    video.paused = false;
    currentFrame = chessFrame;
    video.dispatch("play");
    currentFrame = lowDeltaGlitchFrame;
    cv.runTick("timer");
    expect(cv.getDiagnostics().hasFastConfirmTimer).toBe(true);

    currentFrame = brightCameraCut;
    video.dispatch("seeked");
    expect(cv.getDiagnostics().hasFastConfirmTimer).toBe(false);
    expect(cv.getTrackerSnapshot().activeBars).toHaveLength(0);

    // Trigger a fresh candidate (hits===1 -> fastConfirmTimer active), then cancel via rescan() on empty frame.
    cv.resetAutoTracker();
    currentFrame = chessFrame;
    cv.runTick("timer");
    expect(cv.getDiagnostics().hasFastConfirmTimer).toBe(true);
    currentFrame = brightCameraCut;
    cv.rescan();
    expect(cv.getDiagnostics().hasFastConfirmTimer).toBe(false);

    // Trigger a fresh candidate (hits===1 -> fastConfirmTimer active), then simulate SPA route change to next video
    // and then to homepage (non-video) -> fastConfirmTimer & all timers clear cleanly!
    cv.resetAutoTracker();
    currentFrame = chessFrame;
    cv.runTick("timer");
    expect(cv.getDiagnostics().hasFastConfirmTimer).toBe(true);

    activeDom!.setHref("https://www.youtube.com/watch?v=nextvid9999");
    triggerNav("start");
    expect(cv.getDiagnostics().hasFastConfirmTimer).toBe(false);
    expect(cv.getDiagnostics().hasRetryTimer).toBe(false);

    activeDom!.setHref("https://www.youtube.com/");
    triggerNav("start");
    expect(cv.getDiagnostics().hasFastConfirmTimer).toBe(false);
    expect(cv.getDiagnostics().hasCvTimer).toBe(false);
    expect(cv.getDiagnostics().hasRetryTimer).toBe(false);

    // Final teardown leaves zero dangling timers.
    controller.dispose();
    activeController = null;
    expect(cv.getDiagnostics().hasFastConfirmTimer).toBe(false);
    expect(cv.getDiagnostics().hasCvTimer).toBe(false);
    expect(cv.getDiagnostics().hasRetryTimer).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    // Verify steady-state interval constant remains unchanged at 600 ms.
    expect(CV_TICK_INTERVAL_MS).toBe(600);
    expect(FAST_CONFIRM_INTERVAL_MS).toBe(200);
  });

  it("7. Popup scheduleFollowUpScanRefresh polls after delete/hide/clear even when maskCount > 0 and stops early once auto-mask appears", async () => {
    vi.useFakeTimers();
    activeDom = installMockDom({ withPopupIds: true });

    const syncStore = new Map<string, unknown>([
      [SETTINGS_STORAGE_KEY, { ...DEFAULT_USER_SETTINGS, autoDetectEnabled: true }],
    ]);

    const manual1: MaskSummary = {
      id: "m1_eval",
      role: "eval",
      style: "solid",
      solidVariant: "slate",
      scope: "channel",
      hidden: false,
    };
    const manual2: MaskSummary = {
      id: "m2_lines",
      role: "lines",
      style: "blur",
      scope: "session",
      hidden: false,
    };
    const autoMask: MaskSummary = {
      id: "auto:t1",
      role: "eval",
      style: "sampled",
      scope: "auto",
      hidden: false,
    };

    let currentMasks: MaskSummary[] = [manual1, manual2];
    let currentPhase: "searching" | "candidate" | "locked" | "hidden" = "searching";
    let statusPollsAfterDelete = 0;
    let deletedOnce = false;
    let hidOnce = false;
    let statusPollsAfterHide = 0;

    const makeStatus = () =>
      buildSamplePageStatus({
        masks: currentMasks,
        maskCount: currentMasks.length,
        autoMaskCount: currentMasks.filter((m) => m.scope === "auto").length,
        sessionMaskCount: currentMasks.filter((m) => m.scope === "session").length,
        autoDetectActive: true,
        autoDetectPhase: currentPhase,
      });

    const mockExt: ExtensionApi = {
      storage: {
        sync: createMockStorageArea(syncStore),
        local: createMockStorageArea(new Map()),
        onChanged: { addListener() {}, removeListener() {} },
      },
      runtime: {
        getURL: (p: string) => p,
        sendMessage: async () => undefined,
        onMessage: { addListener() {}, removeListener() {} },
      },
      tabs: {
        query: async () => [{ id: 1 }],
        sendMessage: async (_tabId: number, msg: unknown): Promise<ContentResponse> => {
          const message = msg as PopupToContentMessage;

          if (message.type === "KB_DELETE_MASK") {
            deletedOnce = true;
            // After deleting m1_eval, m2_lines STILL remains (maskCount === 1 > 0) while auto bar is candidate!
            currentMasks = [manual2];
            currentPhase = "candidate";
            return { ok: true, status: makeStatus() };
          }

          if (message.type === "KB_TOGGLE_MASK_HIDDEN") {
            hidOnce = true;
            currentMasks = [{ ...manual1, hidden: true }, manual2];
            currentPhase = "candidate";
            return { ok: true, status: makeStatus() };
          }

          if (message.type === "KB_GET_STATUS") {
            if (deletedOnce) {
              statusPollsAfterDelete += 1;
              if (statusPollsAfterDelete === 1) {
                // Auto-mask locks on follow-up poll 1!
                currentMasks = [manual2, autoMask];
                currentPhase = "locked";
              }
            } else if (hidOnce) {
              statusPollsAfterHide += 1;
              if (statusPollsAfterHide === 1) {
                currentMasks = [{ ...manual1, hidden: true }, manual2, autoMask];
                currentPhase = "locked";
              }
            }
            return { ok: true, status: makeStatus() };
          }

          return { ok: true, status: makeStatus() };
        },
      },
    };
    installMockExtensionApi(mockExt);

    await initPopupView();

    const listEl = activeDom.elementsById.get("kb-mask-list")!;
    expect(listEl.children).toHaveLength(2);

    // 7a. Test Hide (Eye) while maskCount === 2 (> 0): polls KB_GET_STATUS and stops early once AUTO appears.
    const eyeBtn = listEl.children[0]!.querySelector(".kb-mask-action--eye")!;
    eyeBtn.dispatch("click");
    await vi.advanceTimersByTimeAsync(0);
    expect(statusPollsAfterHide).toBe(0);

    // Advance 350 ms -> follow-up poll triggers and discovers autoMask!
    await vi.advanceTimersByTimeAsync(400);
    expect(statusPollsAfterHide).toBe(1);
    expect(listEl.children).toHaveLength(3);
    expect(listEl.querySelector(".kb-mask-badge--auto")).not.toBeNull();

    // Advance another 5 seconds -> stopped early, zero extra polls!
    await vi.advanceTimersByTimeAsync(5000);
    expect(statusPollsAfterHide).toBe(1);

    // 7b. Test Delete when another manual mask remains (maskCount === 1 > 0): polls and stops early!
    hidOnce = false;
    currentMasks = [manual1, manual2];
    currentPhase = "searching";
    await initPopupView();

    const delBtn = listEl.children[0]!.querySelector(".kb-mask-action--del")!;
    delBtn.dispatch("click");
    await vi.advanceTimersByTimeAsync(0);
    expect(statusPollsAfterDelete).toBe(0);
    expect(listEl.children).toHaveLength(1); // Only m2_lines initially (maskCount === 1 > 0)

    await vi.advanceTimersByTimeAsync(400);
    expect(statusPollsAfterDelete).toBe(1);
    expect(listEl.children).toHaveLength(2); // m2_lines + auto:t1!
    expect(listEl.querySelector(".kb-mask-badge--auto")).not.toBeNull();

    // Advance another 5 seconds -> stopped early, zero extra polls!
    await vi.advanceTimersByTimeAsync(5000);
    expect(statusPollsAfterDelete).toBe(1);

    // Clean up popup listeners/timers via pagehide.
    activeDom.dispatchWindowEvent("pagehide");
  });

  it("1b. hiding and unhiding a verified manual eval mask while paused cleanly swaps to AUTO and back with zero duplicate boxes", async () => {
    vi.useFakeTimers();
    const frame = createStandardChessFrame({ barX: 72, boardSide: "right" });
    const detected = detectEvalBars(frame);
    expect(detected).toHaveLength(1);
    const barRect = detected[0]!.rect;

    const presetKey = createChannelPresetKey("youtube", "@unknownchess");
    const preset: ChannelPreset = {
      schemaVersion: 1,
      platform: "youtube",
      channelId: "@unknownchess",
      displayName: "UnknownChess",
      updatedAt: 1700000000000,
      variants: [
        {
          id: "v1",
          name: "Verified Manual",
          verificationMode: "verified",
          boardSide: "right",
          masks: [
            {
              id: "m_verified_blocking",
              rect: barRect,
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

    const { controller } = await setupLiveController({
      getFrame: () => frame,
      syncSeed: [[presetKey, preset]],
      paused: true,
    });

    // Verified manual mask verified on load tick; auto-mask suppressed.
    expect(controller.getRenderedMasks().map((m) => m.id)).toEqual(["m_verified_blocking"]);
    expect(controller.getStatus().autoMaskCount).toBe(0);

    // Hide verified manual mask while paused -> auto-mask detects & locks cleanly.
    await controller.handlePopupMessage({
      type: "KB_TOGGLE_MASK_HIDDEN",
      maskId: "m_verified_blocking",
      scope: "channel",
      hidden: true,
    });
    vi.advanceTimersByTime(PAUSED_CONFIRM_DELAY_MS + 10);
    expect(controller.getRenderedMasks()).toHaveLength(1);
    expect(controller.getRenderedMasks()[0]!.id.startsWith("auto:")).toBe(true);

    // Unhide verified manual mask while paused -> immediate rescan re-verifies manual mask and drops AUTO!
    await controller.handlePopupMessage({
      type: "KB_TOGGLE_MASK_HIDDEN",
      maskId: "m_verified_blocking",
      scope: "channel",
      hidden: false,
    });
    expect(controller.getRenderedMasks().map((m) => m.id)).toEqual(["m_verified_blocking"]);
    expect(controller.getStatus().autoMaskCount).toBe(0);
  });

  it("7b. Popup follow-up polling works after Clear and stops cleanly when max attempts exhaust without an auto-mask", async () => {
    vi.useFakeTimers();
    activeDom = installMockDom({ withPopupIds: true });

    const syncStore = new Map<string, unknown>([
      [SETTINGS_STORAGE_KEY, { ...DEFAULT_USER_SETTINGS, autoDetectEnabled: true }],
    ]);

    const manual1: MaskSummary = {
      id: "m1_eval",
      role: "eval",
      style: "solid",
      solidVariant: "slate",
      scope: "channel",
      hidden: false,
    };
    const manual2: MaskSummary = {
      id: "m2_lines",
      role: "lines",
      style: "blur",
      scope: "session",
      hidden: false,
    };
    const autoMask: MaskSummary = {
      id: "auto:t1",
      role: "eval",
      style: "sampled",
      scope: "auto",
      hidden: false,
    };

    let currentMasks: MaskSummary[] = [manual1, manual2];
    let currentPhase: "searching" | "candidate" | "locked" | "hidden" = "searching";
    let clearPollCount = 0;
    let cleared = false;
    let neverFindAuto = false;
    let exhaustedPolls = 0;

    const makeStatus = () =>
      buildSamplePageStatus({
        masks: currentMasks,
        maskCount: currentMasks.length,
        autoMaskCount: currentMasks.filter((m) => m.scope === "auto").length,
        sessionMaskCount: currentMasks.filter((m) => m.scope === "session").length,
        autoDetectActive: true,
        autoDetectPhase: currentPhase,
      });

    const mockExt: ExtensionApi = {
      storage: {
        sync: createMockStorageArea(syncStore),
        local: createMockStorageArea(new Map()),
        onChanged: { addListener() {}, removeListener() {} },
      },
      runtime: {
        getURL: (p: string) => p,
        sendMessage: async () => undefined,
        onMessage: { addListener() {}, removeListener() {} },
      },
      tabs: {
        query: async () => [{ id: 1 }],
        sendMessage: async (_tabId: number, msg: unknown): Promise<ContentResponse> => {
          const message = msg as PopupToContentMessage;
          if (message.type === "KB_CLEAR_CHANNEL_MASKS") {
            cleared = true;
            currentMasks = [];
            currentPhase = "candidate";
            return { ok: true, clearedCount: 2 };
          }
          if (message.type === "KB_DELETE_MASK") {
            neverFindAuto = true;
            currentMasks = [manual2];
            currentPhase = "searching";
            return { ok: true, status: makeStatus() };
          }
          if (message.type === "KB_GET_STATUS") {
            if (cleared) {
              clearPollCount += 1;
              if (clearPollCount === 2) {
                currentMasks = [autoMask];
                currentPhase = "locked";
              }
            } else if (neverFindAuto) {
              exhaustedPolls += 1;
            }
            return { ok: true, status: makeStatus() };
          }
          return { ok: true, status: makeStatus() };
        },
      },
    };
    installMockExtensionApi(mockExt);

    await initPopupView();

    // Two-click Clear confirmation polls and stops once autoMask appears on follow-up poll.
    const clearBtn = activeDom.elementsById.get("kb-clear-masks")!;
    clearBtn.dispatch("click"); // Arm "Confirm?"
    clearBtn.dispatch("click"); // Confirm Clear
    await vi.advanceTimersByTimeAsync(0);
    expect(clearPollCount).toBe(1); // Initial refreshStatus after Clear

    await vi.advanceTimersByTimeAsync(400);
    expect(clearPollCount).toBe(2); // Follow-up poll discovers autoMask
    const listEl = activeDom.elementsById.get("kb-mask-list")!;
    expect(listEl.children).toHaveLength(1);
    expect(listEl.querySelector(".kb-mask-badge--auto")).not.toBeNull();

    // Stops early once autoMask appears.
    await vi.advanceTimersByTimeAsync(5000);
    expect(clearPollCount).toBe(2);

    // Exhaustion check: deleting m1 while m2 stays (maskCount=1) and NO auto-mask ever arrives stops after 5 attempts.
    cleared = false;
    currentMasks = [manual1, manual2];
    currentPhase = "searching";
    await initPopupView();
    const delBtn = listEl.children[0]!.querySelector(".kb-mask-action--del")!;
    delBtn.dispatch("click");
    await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(10000);
    expect(exhaustedPolls).toBe(5);
    activeDom.dispatchWindowEvent("pagehide");
  });
});
