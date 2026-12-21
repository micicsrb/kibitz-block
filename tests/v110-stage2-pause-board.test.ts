/**
 * Stage 2 (v1.1.0) Non-Destructive Pause/Wake State Machine + boardRect CV Plumbing tests:
 * 1. Non-destructive Pause: 0 CV timers, host mounted & hidden, autoMasks/trackers intact,
 *    badge=0, progress shield off, KB_RESCAN & KB_HIGHLIGHT_MASK no-ops, frozen rows intact.
 * 2. Frame-0 Wake + Stale Verification: immediate host.setVisible(true) + re-projection on
 *    frame 0 (including resize while paused), plus stale auto-mask drop on "wake" tick.
 * 3. Route-Scoped Pause & No Key Drift: pausing before channel hydration stays paused after
 *    hydration; navigating to a second video on the same channel resets Pause via clearRouteState().
 * 4. True Teardown Preserved: /shorts/*, no_video, dormant_non_chess, and !settings.enabled
 *    still run suspendActiveOverlay() and unmount cleanly.
 * 5. Popup Paused UI: frozen Auto-only & mixed Manual+Auto lists remain visible, rows get
 *    .kb-mask-item--paused with all interactive controls disabled, + Add Mask & Clear disabled,
 *    Wake remains clickable, and Wake restores normal interactivity immediately.
 * 6. Live CvRuntimeSession.getPrimaryBoardRect(): selects largest verified board, preserves
 *    across Pause, and resets to null on scene drop, reset(), and route changes.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { computeRectIou, detectEvalBars } from "../src/core/cv/eval-detector.js";
import { DEFAULT_USER_SETTINGS } from "../src/core/presets/schema.js";
import type { FrameBuffer, NormalizedRect, UserSettings } from "../src/core/types.js";
import { FAST_CONFIRM_INTERVAL_MS } from "../src/entry/cv-session.js";
import { PlayerController } from "../src/entry/player-controller.js";
import type { ExtensionApi } from "../src/platforms/webext/api.js";
import type {
  ContentResponse,
  ContentToBackgroundMessage,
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
  findShadowOverlayRoot,
  type InstalledMockDom,
  installMockDom,
  installMockExtensionApi,
} from "./helpers/mock-dom.js";
import { createFrame, drawChessboard, drawEvalBar } from "./helpers/synthetic-chess.js";

function createChessSceneFrame(options: {
  barX?: number;
  boardSide?: "left" | "right";
  bg?: readonly [number, number, number];
  includeMiniBoard?: boolean;
} = {}): { frame: FrameBuffer; mainBoardGt: NormalizedRect } {
  const width = 480;
  const height = 270;
  const bg = options.bg ?? [26, 28, 34];
  const barX = options.barX ?? 42;
  const barW = 10;
  const boardY = 30;
  const boardSize = 208;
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

  if (options.includeMiniBoard) {
    const miniX = 368;
    const miniY = 148;
    const miniSize = 96;
    drawChessboard(frame, {
      x: miniX,
      y: miniY,
      size: miniSize,
      lightSquare: [240, 217, 181],
      darkSquare: [181, 136, 99],
      withPieces: true,
    });
    drawEvalBar(frame, {
      x: miniX - 6,
      y: miniY,
      width: 5,
      height: miniSize,
      topColor: [58, 56, 54],
      bottomColor: [250, 250, 250],
      splitFrac: 0.52,
    });
  }

  return {
    frame,
    mainBoardGt: {
      x: Number((boardX / width).toFixed(4)),
      y: Number((boardY / height).toFixed(4)),
      w: Number((boardSize / width).toFixed(4)),
      h: Number((boardSize / height).toFixed(4)),
    },
  };
}

describe("v1.1.0 Stage 2: Non-Destructive Pause/Wake & boardRect CV Plumbing", () => {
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
    initialHref?: string;
    initialChannelId?: string | null;
    initialTitle?: string | null;
  }) {
    const initialHref = options.initialHref ?? "https://www.youtube.com/watch?v=stage2vid01";
    activeDom = installMockDom({ href: initialHref });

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
    const badgeCounts: number[] = [];

    const mockExt: ExtensionApi = {
      storage: {
        sync: createMockStorageArea(syncStore),
        local: createMockStorageArea(localStore),
        onChanged: { addListener() {}, removeListener() {} },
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

    let channelId: string | null =
      options.initialChannelId !== undefined ? options.initialChannelId : "@gothamchess";
    let channelDisplayName = "GothamChess";
    let title: string | null =
      options.initialTitle !== undefined ? options.initialTitle : "WCC 2026 Chess Game 1 Recap";
    let triggerNav: ((reason: "start" | "update") => void) | null = null;

    const baseAdapter = createTestPlatformAdapter({
      video,
      container,
      onRegisterNav: (cb) => {
        triggerNav = cb;
      },
    });
    const adapter = {
      ...baseAdapter,
      isExcludedUrl: (url: URL) => url.pathname.startsWith("/shorts/"),
      getExclusionReason: (url: URL) =>
        url.pathname.startsWith("/shorts/") ? ("shorts" as const) : null,
      getVideoId: (url: URL) =>
        url.pathname.startsWith("/watch") ? url.searchParams.get("v") : null,
      getChannelInfo: () =>
        channelId === null ? null : { channelId, displayName: channelDisplayName },
      getPageMetadata: () => ({
        title,
        titleFromDom: true,
        twitchCategory: null,
        embedChannelHint: null,
      }),
    };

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
      badgeCounts,
      setChannel: (nextId: string | null, nextName = "GothamChess") => {
        channelId = nextId;
        channelDisplayName = nextName;
      },
      setTitle: (nextTitle: string | null) => {
        title = nextTitle;
      },
      triggerNav: (reason: "start" | "update") => triggerNav?.(reason),
    };
  }

  it("1. non-destructive Pause stops all CV timers, hides mounted host, preserves autoMasks/trackers, sets badge 0, and makes KB_RESCAN/KB_HIGHLIGHT_MASK no-ops", async () => {
    vi.useFakeTimers();
    const { frame } = createChessSceneFrame();
    const { controller, container, badgeCounts } = await setupController({
      getFrame: () => frame,
      settings: { hideYoutubeProgressBar: true },
      paused: false,
    });

    // Lock auto:t1 via fast-confirm timer (200 ms).
    vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);
    expect(controller.getCvSession().getTrackerSnapshot().phase).toBe("locked");
    expect(controller.getMaskState().getAutoMasks()).toHaveLength(1);
    expect(controller.getCvSession().getPrimaryBoardRect()).not.toBeNull();

    // Add a manual non-overlapping mask alongside auto:t1.
    controller.getMaskState().addSessionMask({
      id: "m_lines_1",
      rect: { x: 0.72, y: 0.08, w: 0.22, h: 0.25 },
      role: "lines",
      style: "blur",
    });
    await controller.handlePopupMessage({ type: "KB_GET_STATUS" });

    // Progress shield active before Pause.
    expect(document.documentElement.getAttribute("data-kb-hide-yt-progress")).toBe("true");
    expect(controller.getOverlayHost().isMounted()).toBe(true);
    expect(controller.getOverlayHost().isVisible()).toBe(true);

    // Pause the video session.
    badgeCounts.length = 0;
    const pauseRes = await controller.handlePopupMessage({ type: "KB_TOGGLE_TAB_ACTIVE" });
    expect(pauseRes.ok).toBe(true);
    if (!pauseRes.ok || !("status" in pauseRes)) {
      throw new Error("Expected PageStatus on Pause");
    }

    // 0 pending CV timers (0% CPU).
    const diag = controller.getCvSession().getDiagnostics();
    expect(diag.hasCvTimer).toBe(false);
    expect(diag.hasRetryTimer).toBe(false);
    expect(diag.hasFastConfirmTimer).toBe(false);

    // Shadow DOM host remains mounted, visually hidden (display: none), trackers & autoMasks intact.
    expect(controller.getOverlayHost().isMounted()).toBe(true);
    expect(controller.getOverlayHost().isVisible()).toBe(false);
    expect(controller.getMaskState().getAutoMasks()).toHaveLength(1);
    expect(controller.getCvSession().getTrackerSnapshot().activeBars).toHaveLength(1);
    expect(controller.getCvSession().getPrimaryBoardRect()).not.toBeNull();

    // Progress bar shield disabled and badge set to 0.
    expect(document.documentElement.getAttribute("data-kb-hide-yt-progress")).toBeNull();
    expect(badgeCounts[badgeCounts.length - 1]).toBe(0);

    // Status reports paused with BOTH frozen Auto + manual rows intact.
    expect(pauseRes.status.state).toBe("paused");
    expect(pauseRes.status.activationReason).toBe("tab_override_paused");
    expect(pauseRes.status.tabOverride).toBe("paused");
    expect(pauseRes.status.autoDetectActive).toBe(false);
    expect(pauseRes.status.autoMaskCount).toBe(1);
    expect(pauseRes.status.maskCount).toBe(2);
    expect(pauseRes.status.masks.map((m) => m.scope).sort()).toEqual(["auto", "session"]);

    // KB_RESCAN and KB_HIGHLIGHT_MASK are safe no-ops while paused.
    const runTickSpy = vi.spyOn(controller.getCvSession(), "runTick");
    const rescanRes = await controller.handlePopupMessage({ type: "KB_RESCAN" });
    expect(rescanRes.ok).toBe(true);
    expect(runTickSpy).not.toHaveBeenCalled();

    const autoId = controller.getMaskState().getAutoMasks()[0]!.id;
    await controller.handlePopupMessage({ type: "KB_HIGHLIGHT_MASK", maskId: autoId });
    const shadow = findShadowOverlayRoot(container)!;
    const maskNodes = shadow.querySelectorAll(".kb-mask");
    expect(maskNodes.length).toBeGreaterThanOrEqual(1);
    expect(maskNodes.some((el) => el.classList.contains("kb-mask--popup-hover"))).toBe(false);
  });

  it("2. Frame-0 Wake restores host visibility & re-projects resized geometry immediately and drops stale auto-mask if scene cut while paused", async () => {
    vi.useFakeTimers();
    const { frame: chessFrame } = createChessSceneFrame();
    const darkNonBoardCut = createFrame(480, 270, [24, 26, 32]); // Same dark avg luma (low sceneDelta)
    let currentFrame: FrameBuffer = chessFrame;

    const { controller, video, container, badgeCounts } = await setupController({
      getFrame: () => currentFrame,
      settings: { hideYoutubeProgressBar: true },
      paused: false,
    });

    // Lock auto:t1.
    vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);
    expect(controller.getCvSession().getTrackerSnapshot().activeBars).toHaveLength(1);
    const frozenAutoId = controller.getMaskState().getAutoMasks()[0]!.id;

    // Pause session.
    await controller.handlePopupMessage({ type: "KB_TOGGLE_TAB_ACTIVE" });
    expect(controller.getOverlayHost().isVisible()).toBe(false);

    // Resize player container while paused (simulating Theater Mode toggle while paused).
    video.clientWidth = 1280;
    video.clientHeight = 720;
    container.clientWidth = 1280;
    container.clientHeight = 720;

    // Spy on syncLoopState("wake") to verify host is ALREADY visible & re-projected on frame 0 BEFORE wake CV tick runs!
    const cvSession = controller.getCvSession();
    const origSyncLoop = cvSession.syncLoopState.bind(cvSession);
    let visibleAtFrame0 = false;
    let maskWidthAtFrame0 = 0;
    const shadow = findShadowOverlayRoot(container)!;
    const syncSpy = vi.spyOn(cvSession, "syncLoopState").mockImplementation((trigger) => {
      if (trigger === "wake") {
        visibleAtFrame0 = controller.getOverlayHost().isVisible();
        const maskEl = shadow.querySelector(".kb-mask");
        maskWidthAtFrame0 = parseFloat(maskEl?.style.width ?? "0");
      }
      return origSyncLoop(trigger);
    });

    // 2a. Wake on unchanged chess scene -> frame-0 restore + resized geometry + progress shield + badge restored.
    badgeCounts.length = 0;
    const wakeSameRes = await controller.handlePopupMessage({ type: "KB_TOGGLE_TAB_ACTIVE" });
    expect(wakeSameRes.ok).toBe(true);
    expect(visibleAtFrame0).toBe(true);
    // At 1280px width, a ~0.023 normalized bar is ~29 px wide (vs ~18 px at 800px).
    expect(maskWidthAtFrame0).toBeGreaterThan(24);
    expect(syncSpy).toHaveBeenCalledWith("wake");
    expect(controller.getOverlayHost().isVisible()).toBe(true);
    expect(controller.getMaskState().getAutoMasks()[0]?.id).toBe(frozenAutoId);
    expect(document.documentElement.getAttribute("data-kb-hide-yt-progress")).toBe("true");
    expect(badgeCounts[badgeCounts.length - 1]).toBe(1);

    // 2b. Pause again, cut video to a dark non-board frame (even while video.paused === true), then Wake:
    //     frame-0 shows host, then "wake" tick immediately drops stale auto-mask and clears primaryBoardRect!
    video.paused = true;
    await controller.handlePopupMessage({ type: "KB_TOGGLE_TAB_ACTIVE" });
    expect(controller.getOverlayHost().isVisible()).toBe(false);
    expect(controller.getMaskState().getAutoMasks()).toHaveLength(1);

    currentFrame = darkNonBoardCut;
    video.currentTime += 15;
    badgeCounts.length = 0;
    const wakeStaleRes = await controller.handlePopupMessage({ type: "KB_TOGGLE_TAB_ACTIVE" });
    expect(wakeStaleRes.ok).toBe(true);
    if (!wakeStaleRes.ok || !("status" in wakeStaleRes)) {
      throw new Error("Expected PageStatus on Wake");
    }

    expect(controller.getOverlayHost().isVisible()).toBe(true);
    expect(controller.getMaskState().getAutoMasks()).toHaveLength(0);
    expect(controller.getCvSession().getTrackerSnapshot().activeBars).toHaveLength(0);
    expect(controller.getCvSession().getPrimaryBoardRect()).toBeNull();
    expect(wakeStaleRes.status.autoMaskCount).toBe(0);
    expect(badgeCounts[badgeCounts.length - 1]).toBe(0);
  });

  it("3. route-scoped Pause has zero pre-hydration key drift and resets automatically on navigating to a second video on the same channel", async () => {
    vi.useFakeTimers();
    const { frame } = createChessSceneFrame();

    // Start before channel metadata hydrates (channelId === null, title matches chess).
    const { controller, setChannel, triggerNav } = await setupController({
      getFrame: () => frame,
      initialHref: "https://www.youtube.com/watch?v=vid_prehydrate",
      initialChannelId: null,
      initialTitle: "WCC 2026 Chess Recap",
      paused: false,
    });

    expect(controller.getStatus().state).toBe("ready");
    expect(controller.getStatus().channelId).toBeNull();

    // Pause BEFORE channel metadata hydrates.
    const pausedRes = await controller.handlePopupMessage({ type: "KB_TOGGLE_TAB_ACTIVE" });
    expect(pausedRes.ok && "status" in pausedRes && pausedRes.status.state).toBe("paused");
    expect(controller.getOverlayHost().isVisible()).toBe(false);

    // Channel metadata now hydrates to @gothamchess -> must stay paused with ZERO key drift!
    setChannel("@gothamchess", "GothamChess");
    triggerNav("update");
    await vi.advanceTimersByTimeAsync(250);

    const afterHydration = controller.getStatus();
    expect(afterHydration.channelId).toBe("@gothamchess");
    expect(afterHydration.state).toBe("paused");
    expect(afterHydration.tabOverride).toBe("paused");
    expect(controller.getOverlayHost().isVisible()).toBe(false);
    expect(controller.getCvSession().getDiagnostics().hasCvTimer).toBe(false);

    // Navigate to a second video on the SAME channel -> clearRouteState() resets Pause!
    activeDom!.setHref("https://www.youtube.com/watch?v=vid_second_same_channel");
    triggerNav("start");
    await vi.advanceTimersByTimeAsync(0);
    // Complete lock on second video.
    vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);

    const secondVideoStatus = controller.getStatus();
    expect(secondVideoStatus.videoId).toBe("vid_second_same_channel");
    expect(secondVideoStatus.state).toBe("ready");
    expect(secondVideoStatus.tabOverride).toBeNull();
    expect(controller.getOverlayHost().isMounted()).toBe(true);
    expect(controller.getOverlayHost().isVisible()).toBe(true);
    expect(secondVideoStatus.autoMaskCount).toBe(1);
  });

  it("4. true teardown states (/shorts/*, no_video, dormant_non_chess, !settings.enabled) still run suspendActiveOverlay() and unmount cleanly", async () => {
    vi.useFakeTimers();
    const { frame } = createChessSceneFrame();

    // 4a. /shorts/* teardown from active state
    const setupA = await setupController({ getFrame: () => frame, paused: false });
    vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);
    expect(setupA.controller.getOverlayHost().isMounted()).toBe(true);
    expect(setupA.controller.getMaskState().getAutoMasks()).toHaveLength(1);

    activeDom!.setHref("https://www.youtube.com/shorts/abc123xyz");
    setupA.triggerNav("start");
    await vi.advanceTimersByTimeAsync(0);
    expect(setupA.controller.getStatus().state).toBe("excluded_shorts");
    expect(setupA.controller.getOverlayHost().isMounted()).toBe(false);
    expect(setupA.controller.getMaskState().getAutoMasks()).toHaveLength(0);
    expect(setupA.controller.getCvSession().getPrimaryBoardRect()).toBeNull();

    // 4b. no_video (homepage) teardown from a paused session
    activeDom!.setHref("https://www.youtube.com/watch?v=vid_teardown_2");
    setupA.triggerNav("start");
    await vi.advanceTimersByTimeAsync(0);
    vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);
    await setupA.controller.handlePopupMessage({ type: "KB_TOGGLE_TAB_ACTIVE" });
    expect(setupA.controller.getOverlayHost().isMounted()).toBe(true);

    activeDom!.setHref("https://www.youtube.com/");
    setupA.triggerNav("start");
    await vi.advanceTimersByTimeAsync(0);
    expect(setupA.controller.getStatus().state).toBe("no_video");
    expect(setupA.controller.getOverlayHost().isMounted()).toBe(false);
    expect(setupA.controller.getMaskState().getAutoMasks()).toHaveLength(0);

    // 4c. dormant_non_chess teardown when navigating to non-chess video
    activeDom!.setHref("https://www.youtube.com/watch?v=vid_teardown_3");
    setupA.triggerNav("start");
    await vi.advanceTimersByTimeAsync(0);
    vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);
    expect(setupA.controller.getOverlayHost().isMounted()).toBe(true);

    setupA.setChannel("@chefchannel", "ChefChannel");
    setupA.setTitle("Homemade Pasta Recipe");
    activeDom!.setHref("https://www.youtube.com/watch?v=vid_cooking_99");
    setupA.triggerNav("start");
    await vi.advanceTimersByTimeAsync(0);
    expect(setupA.controller.getStatus().state).toBe("dormant_non_chess");
    expect(setupA.controller.getOverlayHost().isMounted()).toBe(false);
    expect(setupA.controller.getMaskState().getAutoMasks()).toHaveLength(0);
    expect(setupA.controller.getCvSession().getPrimaryBoardRect()).toBeNull();

    // 4d. !settings.enabled teardown (even if already paused!)
    setupA.setChannel("@gothamchess", "GothamChess");
    setupA.setTitle("Chess Blitz Game");
    activeDom!.setHref("https://www.youtube.com/watch?v=vid_teardown_4");
    setupA.triggerNav("start");
    await vi.advanceTimersByTimeAsync(0);
    vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);
    await setupA.controller.handlePopupMessage({ type: "KB_TOGGLE_TAB_ACTIVE" });
    expect(setupA.controller.getOverlayHost().isMounted()).toBe(true);

    await setupA.controller.handlePopupMessage({
      type: "KB_UPDATE_SETTINGS",
      patch: { enabled: false },
    });
    expect(setupA.controller.getOverlayHost().isMounted()).toBe(false);
    expect(setupA.controller.getMaskState().getAutoMasks()).toHaveLength(0);
    expect(setupA.controller.getCvSession().getPrimaryBoardRect()).toBeNull();
    expect(setupA.controller.getCvSession().getDiagnostics().hasCvTimer).toBe(false);
  });

  it("5. Popup renders frozen Auto-only & mixed Manual+Auto rows dimmed/disabled while paused and restores interactivity immediately on Wake", async () => {
    activeDom = installMockDom({ withPopupIds: true });
    const syncStore = new Map<string, unknown>([
      [SETTINGS_STORAGE_KEY, { ...DEFAULT_USER_SETTINGS, autoDetectEnabled: true }],
    ]);

    const autoOnlyMasks: MaskSummary[] = [
      { id: "auto:t1", role: "eval", style: "sampled", scope: "auto", hidden: false },
    ];
    const mixedMasks: MaskSummary[] = [
      { id: "m1_manual", role: "lines", style: "blur", scope: "channel", hidden: false },
      { id: "auto:t1", role: "eval", style: "sampled", scope: "auto", hidden: false },
    ];

    let isPaused = true;
    let activeMasks: MaskSummary[] = autoOnlyMasks;
    const sentMessages: PopupToContentMessage[] = [];

    const buildCurrentStatus = () =>
      buildSamplePageStatus({
        state: isPaused ? "paused" : "ready",
        activationReason: isPaused ? "tab_override_paused" : "smart_auto_matched",
        tabOverride: isPaused ? "paused" : null,
        autoDetectActive: !isPaused,
        masks: activeMasks,
        maskCount: activeMasks.length,
        autoMaskCount: activeMasks.filter((m) => m.scope === "auto").length,
        sessionMaskCount: 0,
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
          sentMessages.push(message);
          if (message.type === "KB_TOGGLE_TAB_ACTIVE") {
            isPaused = !isPaused;
          }
          return { ok: true, status: buildCurrentStatus() };
        },
      },
    };
    installMockExtensionApi(mockExt);

    // 5a. Frozen Auto-only mask list while paused -> must NOT collapse!
    await initPopupView();

    const listEl = activeDom.elementsById.get("kb-mask-list")!;
    const newMaskBtn = activeDom.elementsById.get("kb-add-mask")!;
    const clearBtn = activeDom.elementsById.get("kb-clear-masks")!;
    const wakeBtn = activeDom.elementsById.get("kb-toggle-active")!;

    expect(listEl.hidden).toBe(false);
    expect(listEl.children).toHaveLength(1);

    const frozenAutoRow = listEl.children[0]!;
    expect(frozenAutoRow.classList.contains("kb-mask-item--paused")).toBe(true);
    expect(frozenAutoRow.querySelector(".kb-auto-pill")).not.toBeNull();
    expect(frozenAutoRow.querySelector(".kb-role-select")).toBeNull();
    expect(frozenAutoRow.querySelector(".kb-role-label")!.textContent).toBe("Eval");
    expect(frozenAutoRow.querySelector(".kb-row-btn-spacer")).not.toBeNull();
    expect(frozenAutoRow.querySelector(".kb-style-trigger")!.disabled).toBe(true);
    expect(frozenAutoRow.querySelector(".kb-row-btn--eye")!.disabled).toBe(true);

    // Mutating actions disabled while Resume remains prominently clickable.
    expect(newMaskBtn.disabled).toBe(true);
    expect(clearBtn.disabled).toBe(true);
    expect(wakeBtn.hidden).toBe(false);
    expect(wakeBtn.disabled).toBe(false);
    expect(wakeBtn.textContent).toBe("Resume");
    expect(wakeBtn.classList.contains("kb-header-btn--primary")).toBe(true);

    // Hovering a paused row never leaks a non-null highlight message.
    sentMessages.length = 0;
    frozenAutoRow.dispatch("mouseenter");
    expect(
      sentMessages.some((m) => m.type === "KB_HIGHLIGHT_MASK" && m.maskId !== null),
    ).toBe(false);

    // 5b. Mixed Manual + Frozen Auto while paused on a fresh popup mount, then click Resume -> everything restores!
    activeDom.restore();
    activeDom = installMockDom({ withPopupIds: true });
    installMockExtensionApi(mockExt);
    activeMasks = mixedMasks;
    await initPopupView();

    const listEl2 = activeDom.elementsById.get("kb-mask-list")!;
    const newMaskBtn2 = activeDom.elementsById.get("kb-add-mask")!;
    const clearBtn2 = activeDom.elementsById.get("kb-clear-masks")!;
    const wakeBtn2 = activeDom.elementsById.get("kb-toggle-active")!;

    expect(listEl2.hidden).toBe(false);
    expect(listEl2.children).toHaveLength(2);
    const pausedManualRow = listEl2.children[0]!;
    expect(pausedManualRow.classList.contains("kb-mask-item--paused")).toBe(true);
    expect(pausedManualRow.querySelector(".kb-role-select")!.disabled).toBe(true);
    expect(pausedManualRow.querySelector(".kb-style-trigger")!.disabled).toBe(true);
    expect(pausedManualRow.querySelector(".kb-row-btn--eye")!.disabled).toBe(true);
    expect(pausedManualRow.querySelector(".kb-row-btn--del")!.disabled).toBe(true);
    expect(clearBtn2.disabled).toBe(true);
    expect(newMaskBtn2.disabled).toBe(true);

    // Click Resume -> restores active state immediately.
    wakeBtn2.dispatch("click");
    await vi.waitFor(() => {
      expect(wakeBtn2.textContent).toBe("Pause");
    });

    expect(wakeBtn2.classList.contains("kb-header-btn--primary")).toBe(false);
    expect(newMaskBtn2.disabled).toBe(false);
    expect(clearBtn2.disabled).toBe(false);

    expect(listEl2.children).toHaveLength(2);
    const activeManualRow = listEl2.children[0]!;
    const activeAutoRow = listEl2.children[1]!;
    expect(activeManualRow.classList.contains("kb-mask-item--paused")).toBe(false);
    expect(activeManualRow.querySelector(".kb-role-select")!.disabled).toBe(false);
    expect(activeManualRow.querySelector(".kb-style-trigger")!.disabled).toBe(false);
    expect(activeManualRow.querySelector(".kb-row-btn--eye")!.disabled).toBe(false);
    expect(activeManualRow.querySelector(".kb-row-btn--del")!.disabled).toBe(false);

    expect(activeAutoRow.classList.contains("kb-mask-item--paused")).toBe(false);
    expect(activeAutoRow.querySelector(".kb-role-select")).toBeNull(); // AUTO role is a plain read-only label
    expect(activeAutoRow.querySelector(".kb-role-label")!.textContent).toBe("Eval");
    expect(activeAutoRow.querySelector(".kb-row-btn-spacer")).not.toBeNull();
    expect(activeAutoRow.querySelector(".kb-style-trigger")!.disabled).toBe(false);
    expect(activeAutoRow.querySelector(".kb-row-btn--eye")!.disabled).toBe(false);
  });

  it("6. CvRuntimeSession tracks primaryBoardRect for the largest board, preserves across Pause, and resets to null on scene drop & reset()", async () => {
    vi.useFakeTimers();
    const { frame: multiFrame, mainBoardGt } = createChessSceneFrame({ includeMiniBoard: true });
    const studioCut = createFrame(480, 270, [210, 195, 180]);
    expect(detectEvalBars(multiFrame)).toHaveLength(2);

    let currentFrame: FrameBuffer = multiFrame;
    const { controller, video } = await setupController({
      getFrame: () => currentFrame,
      paused: false,
    });

    // Fast-confirm locks both main + mini board; primaryBoardRect must select the larger main board.
    vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);
    const cv = controller.getCvSession();
    expect(cv.getTrackerSnapshot().activeBars).toHaveLength(2);
    const primary = cv.getPrimaryBoardRect();
    expect(primary).not.toBeNull();
    expect(computeRectIou(primary!, mainBoardGt)).toBeGreaterThanOrEqual(0.98);

    // Non-destructive Pause preserves primaryBoardRect for instant Stage 3 readiness on Wake.
    await controller.handlePopupMessage({ type: "KB_TOGGLE_TAB_ACTIVE" });
    expect(cv.getPrimaryBoardRect()).toEqual(primary);

    // Wake on studio camera cut -> drops primaryBoardRect immediately to null!
    currentFrame = studioCut;
    video.currentTime += 5;
    await controller.handlePopupMessage({ type: "KB_TOGGLE_TAB_ACTIVE" });
    expect(cv.getPrimaryBoardRect()).toBeNull();

    // Return to multiFrame -> re-locks and repopulates primaryBoardRect; explicit reset() clears it.
    currentFrame = multiFrame;
    video.currentTime += 5;
    cv.runTick("timer");
    expect(cv.getPrimaryBoardRect()).not.toBeNull();

    cv.reset();
    expect(cv.getPrimaryBoardRect()).toBeNull();
  });
});
