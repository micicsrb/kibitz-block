/**
 * Pre-tag v1.1.0 Board Focus fix & UX pass tests:
 * 1. Pure standalone detectChessboards(), verifyChessboardRoi(), verifyChessboardAtOrInsideRoi(),
 *    and TemporalBoardTracker (zero false positives, multi-board recall including smaller secondary boards).
 * 2. Decoupled Automatic Board Focus activating on a temporally confirmed chessboard with 0 eval bars,
 *    dropping cleanly on scene cut, respecting dormancy, and preferring eval-bar-associated boardRect.
 * 3. Explicit manualBoardRect taking precedence over a larger autoBoardRect on multi-board layouts,
 *    staying locked across CV ticks, dropping cleanly on scene cut, and restoring when returning.
 * 4. Set board mode one-click commit of a detected board (including picking a smaller secondary board
 *    and nested smallest-containing hit-test) + drag-to-draw fallback + concise HUD hints + zero per-move readbacks.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  detectChessboards,
  verifyChessboardAtOrInsideRoi,
  verifyChessboardRoi,
} from "../src/core/cv/chessboard.js";
import { computeRectIou, detectEvalBars } from "../src/core/cv/eval-detector.js";
import { TemporalBoardTracker } from "../src/core/cv/temporal.js";
import { isEvalMaskBelongingToFocusedBoard } from "../src/core/geometry/board-proximity.js";
import { DEFAULT_USER_SETTINGS } from "../src/core/presets/schema.js";
import type { FrameBuffer, NormalizedRect, PixelRect, UserSettings } from "../src/core/types.js";
import {
  BOARD_FOCUS_PROBE_INTERVAL_MS,
  FAST_CONFIRM_INTERVAL_MS,
} from "../src/entry/cv-session.js";
import { PlayerController } from "../src/entry/player-controller.js";
import type { ExtensionApi } from "../src/platforms/webext/api.js";
import { SETTINGS_STORAGE_KEY } from "../src/platforms/webext/storage.js";
import { SelectionTool } from "../src/ui/overlay/selection-tool.js";
import { ShadowOverlayHost } from "../src/ui/overlay/shadow-host.js";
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
import {
  addDeterministicNoise,
  createFrame,
  drawChessboard,
  drawEvalBar,
  drawWebcamBox,
  fillRect,
} from "./helpers/synthetic-chess.js";

function createNoEvalBarBoardFrame(): { frame: FrameBuffer; boardRect: NormalizedRect } {
  const width = 480;
  const height = 270;
  const boardX = 128;
  const boardY = 27;
  const boardSize = 216;
  const frame = createFrame(width, height, [22, 24, 30]);
  drawChessboard(frame, {
    x: boardX,
    y: boardY,
    size: boardSize,
    lightSquare: [238, 238, 210],
    darkSquare: [118, 150, 86],
    withPieces: true,
  });
  return {
    frame,
    boardRect: {
      x: Number((boardX / width).toFixed(4)),
      y: Number((boardY / height).toFixed(4)),
      w: Number((boardSize / width).toFixed(4)),
      h: Number((boardSize / height).toFixed(4)),
    },
  };
}

function createMultiBoardBroadcastFrame(options: { secondaryHasEvalBar?: boolean } = {}): {
  frame: FrameBuffer;
  mainBoardRect: NormalizedRect;
  secondaryBoardRect: NormalizedRect;
} {
  const width = 480;
  const height = 270;
  const frame = createFrame(width, height, [20, 22, 28]);

  // Large main board on left with eval bar.
  const mainX = 44;
  const mainY = 26;
  const mainSize = 216;
  drawChessboard(frame, {
    x: mainX,
    y: mainY,
    size: mainSize,
    lightSquare: [238, 238, 210],
    darkSquare: [118, 150, 86],
    withPieces: true,
  });
  drawEvalBar(frame, {
    x: mainX - 12,
    y: mainY,
    width: 10,
    height: mainSize,
    topColor: [64, 61, 57],
    bottomColor: [248, 248, 248],
    splitFrac: 0.44,
    scoreTextAt: "bottom",
  });

  // Smaller secondary board on right (no eval bar by default, like multi-board broadcasts).
  const secX = 344;
  const secY = 148;
  const secSize = 96;
  drawChessboard(frame, {
    x: secX,
    y: secY,
    size: secSize,
    lightSquare: [240, 217, 181],
    darkSquare: [181, 136, 99],
    withPieces: true,
  });
  if (options.secondaryHasEvalBar) {
    drawEvalBar(frame, {
      x: secX - 7,
      y: secY,
      width: 5,
      height: secSize,
      topColor: [60, 58, 56],
      bottomColor: [248, 248, 248],
      splitFrac: 0.52,
    });
  }

  return {
    frame,
    mainBoardRect: {
      x: Number((mainX / width).toFixed(4)),
      y: Number((mainY / height).toFixed(4)),
      w: Number((mainSize / width).toFixed(4)),
      h: Number((mainSize / height).toFixed(4)),
    },
    secondaryBoardRect: {
      x: Number((secX / width).toFixed(4)),
      y: Number((secY / height).toFixed(4)),
      w: Number((secSize / width).toFixed(4)),
      h: Number((secSize / height).toFixed(4)),
    },
  };
}

function parsePx(value: string | undefined): number {
  return Number.parseFloat((value ?? "0").replace("px", ""));
}

describe("v1.1.0 Pre-Tag Board Focus Fix & Selection UX", () => {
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
    channelDisplayName?: string;
    title?: string;
  }) {
    activeDom = installMockDom({ href: "https://www.youtube.com/watch?v=bfuxpass01" });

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
      channelId: options.channelId ?? "@speedrunchess",
      channelDisplayName: options.channelDisplayName ?? "Speedrun Chess",
      title: options.title ?? "Chess Speedrun Climbing Elo",
    });

    const controller = new PlayerController(adapter, {
      frameSamplerOptions: {
        backendOrder: ["html-canvas"],
        factories: createSyntheticCanvasFactories({ getFrame: options.getFrame }),
      },
    });
    activeController = controller;
    await controller.init();

    return { controller, video, container, syncStore };
  }

  describe("1. Pure standalone detectChessboards() & TemporalBoardTracker", () => {
    it("detects boards with zero eval bars, detects main + smaller secondary boards, and produces 0 FP on negatives", () => {
      // Single board without any eval bar
      const { frame: noBarFrame, boardRect } = createNoEvalBarBoardFrame();
      expect(detectEvalBars(noBarFrame)).toEqual([]);
      const singleDets = detectChessboards(noBarFrame);
      expect(singleDets).toHaveLength(1);
      expect(computeRectIou(singleDets[0]!.rect, boardRect)).toBeGreaterThanOrEqual(0.92);
      expect(verifyChessboardRoi(noBarFrame, singleDets[0]!.rect)).not.toBeNull();

      // Multi-board broadcast: large main board + smaller secondary board (sorted largest first)
      const { frame: multiFrame, mainBoardRect, secondaryBoardRect } =
        createMultiBoardBroadcastFrame();
      addDeterministicNoise(multiFrame, 5, 19);
      const multiDets = detectChessboards(multiFrame);
      expect(multiDets).toHaveLength(2);
      expect(computeRectIou(multiDets[0]!.rect, mainBoardRect)).toBeGreaterThanOrEqual(0.90);
      expect(computeRectIou(multiDets[1]!.rect, secondaryBoardRect)).toBeGreaterThanOrEqual(0.88);

      // verifyChessboardAtOrInsideRoi verifies both exact and generously framed manual boxes
      const generousBox: NormalizedRect = {
        x: secondaryBoardRect.x - 0.02,
        y: secondaryBoardRect.y - 0.04,
        w: secondaryBoardRect.w + 0.04,
        h: secondaryBoardRect.h + 0.08,
      };
      expect(verifyChessboardAtOrInsideRoi(multiFrame, generousBox)).not.toBeNull();

      // Negatives: talking head, horizontal/vertical stripes, 4x3 sponsor wall -> strictly 0 FP
      const camFrame = createFrame(480, 270, [196, 88, 52]);
      drawWebcamBox(camFrame, 80, 12, 320, 250);
      expect(detectChessboards(camFrame)).toEqual([]);
      expect(verifyChessboardAtOrInsideRoi(camFrame, generousBox)).toBeNull();

      const wallFrame = createFrame(480, 270, [24, 24, 28]);
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 4; c++) {
          fillRect(
            wallFrame,
            60 + c * 90,
            20 + r * 70,
            90,
            70,
            (r + c) % 2 === 0 ? [245, 245, 248] : [20, 20, 24],
          );
        }
      }
      expect(detectChessboards(wallFrame)).toEqual([]);
    });

    it("TemporalBoardTracker requires 2 consecutive ticks to lock, drops immediately on scene cut, and fast re-locks", () => {
      const tracker = new TemporalBoardTracker({
        lockTicks: 2,
        hideAfterMissedTicks: 2,
        relockTicks: 1,
      });
      const det = {
        rect: { x: 0.2667, y: 0.1, w: 0.45, h: 0.8 },
        score: 0.94,
        parityAccuracy: 0.98,
        squareColorSeparation: 80,
      };

      const t1 = tracker.update([det]);
      expect(t1.phase).toBe("candidate");
      expect(t1.activeBoards).toHaveLength(0);

      const t2 = tracker.update([det]);
      expect(t2.phase).toBe("locked");
      expect(t2.activeBoards).toHaveLength(1);
      expect(t2.activeBoards[0]!.rect).toEqual(det.rect);

      // Immediate hide on scene cut
      const cut = tracker.update([], { immediateHide: true });
      expect(cut.phase).toBe("hidden");
      expect(cut.activeBoards).toHaveLength(0);

      // Fast 1-tick re-lock when returning to board
      const back = tracker.update([det]);
      expect(back.phase).toBe("locked");
      expect(back.activeBoards).toHaveLength(1);
    });
  });

  describe("2. Decoupled Auto Board Focus (0 eval bars, scene-cut drop, dormancy & eval-bar preference)", () => {
    it("activates Board Focus automatically on a confirmed board with 0 eval bars and drops cleanly on scene cut", async () => {
      vi.useFakeTimers();
      const { frame: boardFrame, boardRect } = createNoEvalBarBoardFrame();
      const talkingHead = createFrame(480, 270, [205, 185, 165]);
      let currentFrame: FrameBuffer = boardFrame;

      const { controller, container, video } = await setupController({
        getFrame: () => currentFrame,
        settings: { autoDetectEnabled: true, boardFocusEnabled: true },
      });

      // Tick 1 (init load) enters candidate; 200ms fast-confirm locks the standalone board!
      expect(controller.getStatus().autoMaskCount).toBe(0);
      vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);

      const status = controller.getStatus();
      expect(status.autoMaskCount).toBe(0);
      expect(status.boardFocusEnabled).toBe(true);
      expect(status.boardFocusActive).toBe(true);
      expect(status.hasManualBoardRect).toBe(false);

      const primary = controller.getCvSession().getPrimaryBoardRect();
      expect(primary).not.toBeNull();
      expect(computeRectIou(primary!, boardRect)).toBeGreaterThanOrEqual(0.90);

      const shadow = findShadowOverlayRoot(container)!;
      const focusLayer = shadow.querySelector(".kb-focus-layer")!;
      expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(true);

      // Scene cut to talking head -> drops cleanly in 1 tick.
      currentFrame = talkingHead;
      video.currentTime += 10;
      controller.getCvSession().runTick("timer");
      expect(controller.getCvSession().getPrimaryBoardRect()).toBeNull();
      expect(controller.getStatus().boardFocusActive).toBe(false);
      expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(false);

      // Return to board -> fast 1-tick re-lock restores Board Focus cleanly.
      currentFrame = boardFrame;
      video.currentTime += 5;
      controller.getCvSession().runTick("timer");
      expect(controller.getStatus().boardFocusActive).toBe(true);
      expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(true);
    });

    it("rides smoothly through 1-2 tick transient standalone dips & eval-to-standalone handoff while dropping immediately on genuine scene cuts", async () => {
      vi.useFakeTimers();
      const { frame: boardFrame, boardRect } = createNoEvalBarBoardFrame();

      // Create a transient-dip variant where low-delta board noise/overlays disrupt grid
      // verification (0 detections) while keeping board-region luminance change well below 18.
      const dipFrame: FrameBuffer = {
        width: boardFrame.width,
        height: boardFrame.height,
        data: new Uint8ClampedArray(boardFrame.data),
      };
      // Obscure square borders slightly (thin mid-tone bars along every rank/file seam) so
      // X-corner/grid verification returns null while average luminance delta inside the board stays < 10.
      const bx0 = Math.round(boardRect.x * dipFrame.width);
      const by0 = Math.round(boardRect.y * dipFrame.height);
      const bw = Math.round(boardRect.w * dipFrame.width);
      const bh = Math.round(boardRect.h * dipFrame.height);
      const cell = bw / 8;
      for (let k = 0; k <= 8; k++) {
        fillRect(dipFrame, bx0, Math.round(by0 + k * cell) - 2, bw, 5, [175, 185, 160]);
        fillRect(dipFrame, Math.round(bx0 + k * cell) - 2, by0, 5, bh, [175, 185, 160]);
      }
      // Also flash a bright banner strictly OUTSIDE the board (left webcam area) to prove
      // external scene spikes never trigger false board drops when the board itself is steady.
      fillRect(dipFrame, 0, 0, 118, 270, [245, 245, 245]);
      expect(detectChessboards(dipFrame)).toEqual([]);

      const talkingHead = createFrame(480, 270, [205, 185, 165]);
      let currentFrame: FrameBuffer = boardFrame;

      const { controller, container, video } = await setupController({
        getFrame: () => currentFrame,
        settings: { autoDetectEnabled: true, boardFocusEnabled: true },
      });

      vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);
      expect(controller.getStatus().boardFocusActive).toBe(true);
      const shadow = findShadowOverlayRoot(container)!;
      const focusLayer = shadow.querySelector(".kb-focus-layer")!;
      expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(true);

      // Tick 1 transient miss (low delta inside board, bright flash outside): stays locked!
      currentFrame = dipFrame;
      video.currentTime += 0.6;
      controller.getCvSession().runTick("timer");
      expect(controller.getStatus().boardFocusActive).toBe(true);
      expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(true);

      // Tick 2 transient miss: STILL stays locked!
      video.currentTime += 0.6;
      controller.getCvSession().runTick("timer");
      expect(controller.getStatus().boardFocusActive).toBe(true);
      expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(true);

      // Recovery on tick 3: board returns and stays locked without any blink.
      currentFrame = boardFrame;
      video.currentTime += 0.6;
      controller.getCvSession().runTick("timer");
      expect(controller.getStatus().boardFocusActive).toBe(true);
      expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(true);

      // Genuine camera cut to talking head: drops immediately on tick 1!
      currentFrame = talkingHead;
      video.currentTime += 1.2;
      controller.getCvSession().runTick("timer");
      expect(controller.getCvSession().getPrimaryBoardRect()).toBeNull();
      expect(controller.getStatus().boardFocusActive).toBe(false);
      expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(false);

      // Seamless eval-bar-to-standalone handoff (no 1-tick blink when eval bar disappears
      // while the chessboard stays right on screen, as on 2M-rhsdNqro at 12:36).
      const boardWithEvalFrame: FrameBuffer = {
        width: boardFrame.width,
        height: boardFrame.height,
        data: new Uint8ClampedArray(boardFrame.data),
      };
      drawEvalBar(boardWithEvalFrame, {
        x: bx0 - 12,
        y: by0,
        width: 10,
        height: bh,
        topColor: [64, 61, 57],
        bottomColor: [248, 248, 248],
        splitFrac: 0.45,
      });

      currentFrame = boardWithEvalFrame;
      video.currentTime += 1;
      controller.getCvSession().runTick("timer");
      video.currentTime += 0.2;
      controller.getCvSession().runTick("timer");
      expect(controller.getStatus().autoMaskCount).toBe(1);
      expect(controller.getStatus().boardFocusActive).toBe(true);

      // Eval bar vanishes while the board stays in place: autoTracker drops after 2 missed ticks,
      // and standaloneBoardTracker adopts the locked board immediately with ZERO blink!
      currentFrame = boardFrame;
      for (let i = 0; i < 3; i++) {
        video.currentTime += 0.6;
        controller.getCvSession().runTick("timer");
        expect(controller.getStatus().boardFocusActive).toBe(true);
        expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(true);
      }
      expect(controller.getStatus().autoMaskCount).toBe(0);

      // Camera cut from standalone handoff still drops in 1 tick.
      currentFrame = talkingHead;
      video.currentTime += 1;
      controller.getCvSession().runTick("timer");
      expect(controller.getStatus().boardFocusActive).toBe(false);
      expect(controller.getCvSession().getPrimaryBoardRect()).toBeNull();
    });

    it("never runs standalone board detection on dormant non-chess videos", async () => {
      vi.useFakeTimers();
      const { frame: boardFrame } = createNoEvalBarBoardFrame();
      const { controller } = await setupController({
        getFrame: () => boardFrame,
        settings: { autoDetectEnabled: true, boardFocusEnabled: true },
        channelId: "@cookingchannel",
        channelDisplayName: "Chef Cooking",
        title: "Pasta Recipe Tutorial",
      });

      vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS + 1000);
      const status = controller.getStatus();
      expect(status.state).toBe("dormant_non_chess");
      expect(status.boardFocusActive).toBe(false);
      expect(controller.getCvSession().getPrimaryBoardRect()).toBeNull();
    });

    it("prefers the eval-bar-associated boardRect when an auto-locked eval bar is present alongside a larger bar-less board", async () => {
      vi.useFakeTimers();
      const width = 480;
      const height = 270;
      const frame = createFrame(width, height, [20, 22, 28]);

      // Larger bar-less board on left (184x184)
      drawChessboard(frame, {
        x: 16,
        y: 42,
        size: 184,
        lightSquare: [240, 217, 181],
        darkSquare: [181, 136, 99],
        withPieces: true,
      });

      // Slightly smaller board on right (144x144) WITH an eval bar
      const evalBoardX = 304;
      const evalBoardY = 62;
      const evalBoardSize = 144;
      drawChessboard(frame, {
        x: evalBoardX,
        y: evalBoardY,
        size: evalBoardSize,
        lightSquare: [238, 238, 210],
        darkSquare: [118, 150, 86],
        withPieces: true,
      });
      drawEvalBar(frame, {
        x: evalBoardX - 10,
        y: evalBoardY,
        width: 8,
        height: evalBoardSize,
        topColor: [64, 61, 57],
        bottomColor: [248, 248, 248],
        splitFrac: 0.42,
      });
      const evalBoardGt: NormalizedRect = {
        x: Number((evalBoardX / width).toFixed(4)),
        y: Number((evalBoardY / height).toFixed(4)),
        w: Number((evalBoardSize / width).toFixed(4)),
        h: Number((evalBoardSize / height).toFixed(4)),
      };

      const { controller } = await setupController({
        getFrame: () => frame,
        settings: { autoDetectEnabled: true, boardFocusEnabled: true },
      });

      vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);
      expect(controller.getStatus().autoMaskCount).toBe(1);
      const primary = controller.getCvSession().getPrimaryBoardRect();
      expect(primary).not.toBeNull();
      // Must pick the eval-bar-associated board even though the bar-less board is larger!
      expect(computeRectIou(primary!, evalBoardGt)).toBeGreaterThanOrEqual(0.88);
    });
  });

  describe("3. Manual multi-board override precedence & scene-cut fail-safe", () => {
    it("manualBoardRect ALWAYS overrides larger autoBoardRect, stays locked across CV ticks, drops on scene cut, and restores on return", async () => {
      vi.useFakeTimers();
      const { frame: multiFrame, mainBoardRect, secondaryBoardRect } =
        createMultiBoardBroadcastFrame();
      const talkingHead = createFrame(480, 270, [205, 185, 165]);
      let currentFrame: FrameBuffer = multiFrame;

      const { controller, container, video } = await setupController({
        getFrame: () => currentFrame,
        settings: { autoDetectEnabled: true, boardFocusEnabled: true },
      });

      // Auto locks onto the large main board first.
      vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);
      const autoPrimary = controller.getCvSession().getPrimaryBoardRect()!;
      expect(computeRectIou(autoPrimary, mainBoardRect)).toBeGreaterThanOrEqual(0.90);

      // User enters Set board -> both boards are detected!
      const pickRes = await controller.handlePopupMessage({
        type: "KB_START_BOARD_PICK",
        scope: "channel",
      });
      expect(pickRes.ok).toBe(true);
      const detectedInPicker = controller.getSelectionTool().getDetectedBoards();
      expect(detectedInPicker).toHaveLength(2);
      expect(computeRectIou(detectedInPicker[1]!, secondaryBoardRect)).toBeGreaterThanOrEqual(0.88);

      // Commit the smaller secondary board (exact rect).
      await controller.handleBoardPickCommit(secondaryBoardRect, "channel", {
        fromDetectedBoard: true,
      });

      const shadow = findShadowOverlayRoot(container)!;
      const focusFrame = shadow.querySelector(".kb-focus-frame")!;
      const focusLayer = shadow.querySelector(".kb-focus-layer")!;
      expect(controller.getStatus().hasManualBoardRect).toBe(true);
      expect(controller.getStatus().boardFocusActive).toBe(true);

      // Focus cutout MUST frame the smaller secondary board, NOT the larger main autoBoardRect!
      const contentCssW = 800; // Default FakeVideo bounding box width in mock-dom.ts
      const expectedSecCssX = secondaryBoardRect.x * contentCssW;
      const expectedSecCssW = secondaryBoardRect.w * contentCssW;
      expect(Math.abs(parsePx(focusFrame.style.left) - expectedSecCssX)).toBeLessThan(2);
      expect(Math.abs(parsePx(focusFrame.style.width) - expectedSecCssW)).toBeLessThan(2);

      // Subsequent CV ticks (while autoBoardRect is still the larger main board!) MUST NOT overwrite manualBoardRect!
      for (let i = 0; i < 3; i++) {
        video.currentTime += 1;
        controller.getCvSession().runTick("timer");
      }
      expect(Math.abs(parsePx(focusFrame.style.left) - expectedSecCssX)).toBeLessThan(2);
      expect(Math.abs(parsePx(focusFrame.style.width) - expectedSecCssW)).toBeLessThan(2);

      // Scene cut away from the multi-board layout -> hides Board Focus cleanly in 1 tick!
      currentFrame = talkingHead;
      video.currentTime += 15;
      controller.getCvSession().runTick("timer");
      expect(controller.getStatus().boardFocusActive).toBe(false);
      expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(false);

      // Return to multi-board layout -> restores onto the user's smaller secondary board (NEVER jumping to main)!
      currentFrame = multiFrame;
      video.currentTime += 5;
      controller.getCvSession().runTick("timer");
      expect(controller.getStatus().boardFocusActive).toBe(true);
      expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(true);
      expect(Math.abs(parsePx(focusFrame.style.left) - expectedSecCssX)).toBeLessThan(2);
      expect(Math.abs(parsePx(focusFrame.style.width) - expectedSecCssW)).toBeLessThan(2);

      // Clearing manualBoardRect restores Auto Board Focus on the larger main board.
      await controller.handlePopupMessage({ type: "KB_CLEAR_BOARD_RECT" });
      expect(controller.getStatus().hasManualBoardRect).toBe(false);
      expect(controller.getStatus().boardFocusActive).toBe(true);
      expect(Math.abs(parsePx(focusFrame.style.left) - mainBoardRect.x * contentCssW)).toBeLessThan(4);
    });
  });

  describe("4. Set board one-click selection, hover hit-test, drag fallback & concise HUD hints", () => {
    it("renders dashed outlines, highlights smallest containing board on hover with 0 per-move readbacks, commits exact board on click, and falls back to exact drag", () => {
      activeDom = installMockDom();
      const host = new ShadowOverlayHost();
      const contentRect: PixelRect = { x: 100, y: 50, width: 600, height: 350 };
      const { frame: multiFrame } = createMultiBoardBroadcastFrame();
      const captureFrame = vi.fn(() => multiFrame);
      const onBoardCommit = vi.fn();

      const tool = new SelectionTool(host.selectionContainer, {
        getContentRect: () => contentRect,
        captureFrame,
        onCommit: vi.fn(),
        onBoardCommit,
        onCancel: vi.fn(),
      });

      // Start board mode without pre-supplied boards -> captures frame ONCE and detects both boards.
      tool.start({
        mode: "board",
        channelId: "@broadcast",
        canvasDegraded: false,
      });
      expect(captureFrame).toHaveBeenCalledTimes(1);

      const detected = tool.getDetectedBoards();
      expect(detected).toHaveLength(2);
      const smallerBoard = detected[1]!;

      const selectionHost = host.selectionContainer as unknown as FakeElement;
      const backdrop = selectionHost.querySelector(".kb-selection")!;
      const candidatesLayer = selectionHost.querySelector(".kb-board-candidates")!;
      const candidateEls = selectionHost.querySelectorAll(".kb-board-candidate");
      const hint = selectionHost.querySelector(".kb-hud-hint")!;

      expect(candidateEls).toHaveLength(2);
      expect(candidatesLayer.hidden).toBe(false);
      expect(hint.textContent).toBe("Click a board or drag · Esc to cancel");

      // Hover over the smaller secondary board -> highlights index 1 in Visor Blue with ZERO extra captureFrame calls!
      const secCenterX = contentRect.x + (smallerBoard.x + smallerBoard.w / 2) * contentRect.width;
      const secCenterY = contentRect.y + (smallerBoard.y + smallerBoard.h / 2) * contentRect.height;
      backdrop.dispatch("pointermove", {
        button: 0,
        pointerId: 1,
        clientX: secCenterX,
        clientY: secCenterY,
      });
      expect(captureFrame).toHaveBeenCalledTimes(1);
      expect(candidateEls[0]!.classList.contains("kb-board-candidate--hovered")).toBe(false);
      expect(candidateEls[1]!.classList.contains("kb-board-candidate--hovered")).toBe(true);
      expect(backdrop.classList.contains("kb-selection--board-hover")).toBe(true);

      // Clicking outside any detected board shows brief "Click a board or drag." warn hint and does not commit.
      backdrop.dispatch("pointerdown", { button: 0, pointerId: 2, clientX: 690, clientY: 60 });
      backdrop.dispatch("pointerup", { button: 0, pointerId: 2, clientX: 690, clientY: 60 });
      expect(onBoardCommit).not.toHaveBeenCalled();
      expect(hint.textContent).toBe("Click a board or drag.");
      expect(tool.isActive()).toBe(true);

      // Single click inside the smaller detected board -> commits that EXACT cached boardRect (100% parity).
      backdrop.dispatch("pointerdown", {
        button: 0,
        pointerId: 3,
        clientX: secCenterX,
        clientY: secCenterY,
      });
      backdrop.dispatch("pointerup", {
        button: 0,
        pointerId: 3,
        clientX: secCenterX + 1,
        clientY: secCenterY + 1,
      });
      expect(tool.isActive()).toBe(false);
      expect(onBoardCommit).toHaveBeenCalledTimes(1);
      expect(onBoardCommit).toHaveBeenCalledWith(smallerBoard, "channel", {
        fromDetectedBoard: true,
      });
      expect(captureFrame).toHaveBeenCalledTimes(1);

      // Nested / overlapping detected boards prefer the SMALLEST containing board on hover & click.
      const outerBoard: NormalizedRect = { x: 0.1, y: 0.1, w: 0.6, h: 0.8 };
      const innerBoard: NormalizedRect = { x: 0.25, y: 0.25, w: 0.2, h: 0.3 };
      tool.start({
        mode: "board",
        channelId: "@broadcast",
        canvasDegraded: false,
        detectedBoards: [outerBoard, innerBoard],
      });
      const nestedEls = selectionHost.querySelectorAll(".kb-board-candidate");
      const innerCenterX = contentRect.x + 0.35 * contentRect.width;
      const innerCenterY = contentRect.y + 0.40 * contentRect.height;
      backdrop.dispatch("pointermove", {
        button: 0,
        pointerId: 4,
        clientX: innerCenterX,
        clientY: innerCenterY,
      });
      expect(nestedEls[0]!.classList.contains("kb-board-candidate--hovered")).toBe(false);
      expect(nestedEls[1]!.classList.contains("kb-board-candidate--hovered")).toBe(true);

      // Dragging hides detected board highlights and commits the user's EXACT dragged rawRect!
      backdrop.dispatch("pointerdown", { button: 0, pointerId: 5, clientX: 400, clientY: 120 });
      backdrop.dispatch("pointermove", { button: 0, pointerId: 5, clientX: 640, clientY: 330 });
      expect(candidatesLayer.hidden).toBe(true);
      backdrop.dispatch("pointerup", { button: 0, pointerId: 5, clientX: 640, clientY: 330 });
      expect(onBoardCommit).toHaveBeenCalledTimes(2);
      expect(onBoardCommit).toHaveBeenLastCalledWith(
        { x: 0.5, y: 0.2, w: 0.4, h: 0.6 },
        "channel",
      );

      // When 0 boards are detected, HUD shows concise "Drag across a board · Esc to cancel".
      tool.start({
        mode: "board",
        channelId: "@broadcast",
        canvasDegraded: false,
        detectedBoards: [],
      });
      expect(hint.textContent).toBe("Drag across a board · Esc to cancel");
      expect(selectionHost.querySelectorAll(".kb-board-candidate")).toHaveLength(0);

      tool.dispose();
    });
  });

  describe("5. Hidden-board eval mask suppression during active Board Focus", () => {
    it("classifies focused-board vs hidden-board eval masks accurately via pure isEvalMaskBelongingToFocusedBoard", () => {
      const boardA: NormalizedRect = { x: 0.09, y: 0.10, w: 0.45, h: 0.80 };
      const boardB: NormalizedRect = { x: 0.71, y: 0.54, w: 0.20, h: 0.36 };
      const evalA = { rect: { x: 0.06, y: 0.10, w: 0.02, h: 0.80 }, boardSide: "right" as const };
      const evalB = { rect: { x: 0.695, y: 0.54, w: 0.012, h: 0.36 }, boardSide: "right" as const };

      // Auto eval masks with known boardRect
      expect(
        isEvalMaskBelongingToFocusedBoard(evalB, boardB, { maskBoardRect: boardB, totalEvalCount: 2 }),
      ).toBe(true);
      expect(
        isEvalMaskBelongingToFocusedBoard(evalA, boardB, { maskBoardRect: boardA, totalEvalCount: 2 }),
      ).toBe(false);

      // Static manual eval masks without boardRect
      expect(
        isEvalMaskBelongingToFocusedBoard(
          { rect: evalB.rect },
          boardB,
          { maskBoardRect: null, totalEvalCount: 2 },
        ),
      ).toBe(true);
      expect(
        isEvalMaskBelongingToFocusedBoard(
          { rect: evalA.rect },
          boardB,
          { maskBoardRect: null, totalEvalCount: 2 },
        ),
      ).toBe(false);

      // Single eval mask far from focused board (Board B bar-less, Board A has only eval bar) -> hidden!
      expect(
        isEvalMaskBelongingToFocusedBoard(
          { rect: evalA.rect },
          boardB,
          { maskBoardRect: null, totalEvalCount: 1 },
        ),
      ).toBe(false);
    });

    it("makes hidden Board A eval bar inert on hover/click, redirects E to focused Board B, and keeps Frosted Dark underlay for Board A", async () => {
      vi.useFakeTimers();
      const { frame: twoBoardTwoEval, secondaryBoardRect } = createMultiBoardBroadcastFrame({
        secondaryHasEvalBar: true,
      });

      const { controller, container } = await setupController({
        getFrame: () => twoBoardTwoEval,
        settings: {
          autoDetectEnabled: true,
          boardFocusEnabled: true,
          boardFocusStyle: "frosted",
          guessEvalEnabled: true,
          hoverPeekEnabled: true,
          hoverPeekDelayMs: 100,
        },
      });

      // Lock both auto eval bars (Board A on left, Board B on right).
      vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);
      const rendered = controller.getRenderedMasks();
      expect(rendered).toHaveLength(2);

      // Identify Board A's eval mask (left, x < 0.2) and Board B's eval mask (right, x > 0.6).
      const evalA = rendered.find((m) => m.rect.x < 0.2)!;
      const evalB = rendered.find((m) => m.rect.x > 0.6)!;
      expect(evalA).toBeDefined();
      expect(evalB).toBeDefined();

      // Focus Board B via manualBoardRect.
      await controller.handleBoardPickCommit(secondaryBoardRect, "channel", {
        fromDetectedBoard: true,
      });
      expect(controller.getStatus().boardFocusActive).toBe(true);

      const shadow = findShadowOverlayRoot(container)!;
      const maskEls = shadow.querySelectorAll(".kb-mask");
      const elA = maskEls.find((el) => el.dataset.maskId === evalA.id)!;
      const elB = maskEls.find((el) => el.dataset.maskId === evalB.id)!;

      // Board A's hidden eval mask MUST be inert; Board B's focused eval mask MUST remain interactive.
      expect(elA.classList.contains("kb-mask--focus-subsumed")).toBe(true);
      expect(elA.classList.contains("kb-mask--focus-hidden-eval")).toBe(true);
      expect(elB.classList.contains("kb-mask--focus-subsumed")).toBe(true);
      expect(elB.classList.contains("kb-mask--focus-hidden-eval")).toBe(false);

      // CRITICAL: Frosted Dark MUST still render .kb-focus-eval-underlay behind BOTH Board A (hidden) and Board B!
      const underlays = shadow.querySelectorAll(".kb-focus-eval-underlay");
      expect(underlays).toHaveLength(2);
      const underlayLefts = underlays.map((u) => parsePx(u.style.left)).sort((a, b) => a - b);
      expect(underlayLefts[0]!).toBeLessThan(120); // Board A's hidden eval bar underlay on left
      expect(underlayLefts[1]!).toBeGreaterThan(500); // Board B's focused eval bar underlay on right

      // Hovering over hidden Board A's eval bar produces NO .kb-mask--near outline and NO Hover-to-Peek!
      const aCssLeft = parsePx(elA.style.left);
      const aCssTop = parsePx(elA.style.top);
      container.dispatch("pointermove", { clientX: aCssLeft + 2, clientY: aCssTop + 20 });
      vi.advanceTimersByTime(150);
      expect(elA.classList.contains("kb-mask--near")).toBe(false);
      expect(controller.isMaskPeeking(evalA.id)).toBe(false);

      // Clicking hidden Board A's eval bar does NOTHING (no Guess Picker, no timed peek).
      elA.dispatch("click", { button: 0, preventDefault: vi.fn(), stopPropagation: vi.fn() });
      expect(controller.isGuessPickerOpen()).toBe(false);
      expect(controller.isMaskPeeking(evalA.id)).toBe(false);

      // Pressing E while pointer is near hidden Board A targets FOCUSED Board B's eval bar!
      expect(controller.resolveCurrentHotkeyAction()).toEqual({
        kind: "guess",
        maskId: evalB.id,
      });
    });

    it("lifts Board Focus on E instead of opening Guess the Eval on hidden Board A when focused Board B has no eval bar", async () => {
      vi.useFakeTimers();
      const { frame: boardBNoEval, secondaryBoardRect } = createMultiBoardBroadcastFrame({
        secondaryHasEvalBar: false,
      });

      const { controller, container } = await setupController({
        getFrame: () => boardBNoEval,
        settings: {
          autoDetectEnabled: true,
          boardFocusEnabled: true,
          boardFocusStyle: "frosted",
          guessEvalEnabled: true,
        },
      });

      // Only Board A's eval bar locks.
      vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);
      const rendered = controller.getRenderedMasks();
      expect(rendered).toHaveLength(1);
      const evalA = rendered[0]!;

      // Focus Board B (which has NO eval bar).
      await controller.handleBoardPickCommit(secondaryBoardRect, "channel", {
        fromDetectedBoard: true,
      });

      const shadow = findShadowOverlayRoot(container)!;
      const elA = shadow.querySelector(".kb-mask")!;
      expect(elA.classList.contains("kb-mask--focus-hidden-eval")).toBe(true);
      // Hidden Board A's eval bar STILL receives a Frosted Dark underlay!
      expect(shadow.querySelectorAll(".kb-focus-eval-underlay")).toHaveLength(1);

      // Pressing E lifts Board Focus cleanly instead of opening Guess the Eval on hidden Board A!
      const action = controller.resolveCurrentHotkeyAction();
      expect(action).toEqual({
        kind: "peek",
        maskIds: [],
        peekBoardFocus: true,
      });
    });
  });

  describe("6. Snappy Board Focus CSS fade & 180ms scene-cut probe", () => {
    it("uses asymmetric 90ms hide / 120ms show transitions without Backdrop Root triggers on .kb-focus-layer", () => {
      activeDom = installMockDom();
      const host = new ShadowOverlayHost();
      const shadow = host.shadowRoot as unknown as FakeElement;
      const css = shadow.children.find((c) => c.tagName === "STYLE")?.textContent ?? "";

      expect(css).toContain(".kb-focus-layer");
      expect(css).toContain("transition: opacity 90ms ease-out;");
      expect(css).toContain("transition: opacity 120ms ease-out;");

      // Must NEVER add will-change: opacity, isolation: isolate, or transform to .kb-focus-layer.
      const focusLayerBlock = css.match(/\.kb-focus-layer\s*\{[^}]*\}/)?.[0] ?? "";
      const focusVisibleBlock = css.match(/\.kb-focus-layer--visible\s*\{[^}]*\}/)?.[0] ?? "";
      for (const block of [focusLayerBlock, focusVisibleBlock]) {
        expect(block).not.toContain("will-change");
        expect(block).not.toContain("isolation");
        expect(block).not.toContain("transform");
      }
    });

    it("triggers immediate Board Focus drop on camera cut and 1-tick re-lock on return within 180ms probe cadence", async () => {
      vi.useFakeTimers();
      const { frame: boardFrame } = createNoEvalBarBoardFrame();
      const talkingHead = createFrame(480, 270, [205, 185, 165]);
      let currentFrame: FrameBuffer = boardFrame;

      const { controller, video } = await setupController({
        getFrame: () => currentFrame,
        settings: { autoDetectEnabled: true, boardFocusEnabled: true },
      });

      vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);
      expect(controller.getStatus().boardFocusActive).toBe(true);
      expect(controller.getCvSession().getDiagnostics().hasBoardFocusProbeTimer).toBe(true);

      // Cut to talking head -> lightweight 180ms probe drops Board Focus well before the 600ms CV tick!
      currentFrame = talkingHead;
      video.currentTime += 2;
      vi.advanceTimersByTime(BOARD_FOCUS_PROBE_INTERVAL_MS);
      expect(controller.getStatus().boardFocusActive).toBe(false);

      // Cut back to the same board layout -> lightweight 180ms probe triggers 1-tick fast re-lock!
      currentFrame = boardFrame;
      video.currentTime += 5;
      vi.advanceTimersByTime(BOARD_FOCUS_PROBE_INTERVAL_MS);
      expect(controller.getStatus().boardFocusActive).toBe(true);
    });
  });
});
