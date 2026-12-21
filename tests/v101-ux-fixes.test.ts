/**
 * Unit tests for v1.0.1 UX & logic fixes:
 * 1. AUTO masks omit Redraw in Popup & controller rejects auto-mask redraw without duplicates.
 * 2. Manual drag draws the exact dragged box by default; opt-in Auto-crop HUD pill fits edges.
 * 3. Degraded (tainted / randomized) readback disables pixel-dependent controls without
 *    mutating storage.sync and gracefully falls back Guess-the-Eval peeks to plain peek.
 * 4. Manual-only Clear & in-memory per-tab Selection HUD preference memory.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { projectCssBoxToNormalizedRect } from "../src/core/geometry/content-rect.js";
import {
  createCachedRoiKey,
  createChannelPresetKey,
  DEFAULT_USER_SETTINGS,
} from "../src/core/presets/schema.js";
import { snapDragRectToEdges } from "../src/core/sampling/snap-expand.js";
import type {
  CanvasProbeStatus,
  ChannelPreset,
  FrameBuffer,
  MaskDefinition,
  PixelRect,
  UserSettings,
} from "../src/core/types.js";
import { PlayerController } from "../src/entry/player-controller.js";
import type { ExtensionApi } from "../src/platforms/webext/api.js";
import type { ContentResponse, MaskSummary } from "../src/platforms/webext/messaging.js";
import { SETTINGS_STORAGE_KEY } from "../src/platforms/webext/storage.js";
import { type SelectionCommit, SelectionTool } from "../src/ui/overlay/selection-tool.js";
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

describe("v1.0.1 UX & logic fixes", () => {
  let activeDom: InstalledMockDom | null = null;
  let activeController: PlayerController | null = null;

  afterEach(() => {
    activeController?.dispose();
    activeController = null;
    activeDom?.restore();
    activeDom = null;
  });

  describe("1. Popup AUTO mask rows & degraded readback controls", () => {
    it("omits Redraw button on AUTO mask rows while keeping Eye toggle and manual Redraw/Delete", async () => {
      activeDom = installMockDom({ withPopupIds: true });
      const syncStore = new Map<string, unknown>([
        [SETTINGS_STORAGE_KEY, { ...DEFAULT_USER_SETTINGS }],
      ]);
      const masks: MaskSummary[] = [
        { id: "auto:slot_1", role: "eval", style: "sampled", scope: "auto", hidden: false },
        { id: "m1_abc", role: "eval", style: "sampled", scope: "channel", hidden: false },
        { id: "m2_def", role: "lines", style: "blur", scope: "session", hidden: false },
      ];
      const status = buildSamplePageStatus({
        masks,
        maskCount: masks.length,
        autoMaskCount: 1,
        sessionMaskCount: 1,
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
          sendMessage: async (): Promise<ContentResponse> => ({ ok: true, status }),
        },
      };
      installMockExtensionApi(mockExt);

      await initPopupView();

      const listEl = activeDom.elementsById.get("kb-mask-list")!;
      expect(listEl.children).toHaveLength(3);

      // Row 0: AUTO mask -> has Eye toggle, NO Redraw, NO Delete.
      const autoRow = listEl.children[0]!;
      expect(autoRow.querySelector(".kb-mask-badge--auto")).not.toBeNull();
      expect(autoRow.querySelector(".kb-mask-action--eye")).not.toBeNull();
      expect(autoRow.querySelector(".kb-mask-action--redraw")).toBeNull();
      expect(autoRow.querySelector(".kb-mask-action--del")).toBeNull();

      // Row 1 & Row 2: Manual masks -> keep Eye, Redraw, and Delete.
      const channelRow = listEl.children[1]!;
      expect(channelRow.querySelector(".kb-mask-action--eye")).not.toBeNull();
      expect(channelRow.querySelector(".kb-mask-action--redraw")).not.toBeNull();
      expect(channelRow.querySelector(".kb-mask-action--del")).not.toBeNull();

      const sessionRow = listEl.children[2]!;
      expect(sessionRow.querySelector(".kb-mask-action--redraw")).not.toBeNull();
      expect(sessionRow.querySelector(".kb-mask-action--del")).not.toBeNull();
    });

    it.each<CanvasProbeStatus>(["tainted", "randomized"])(
      "disables Auto-Detect, Guess the Eval, and Match style option when canvasReadback is %s without overwriting storage.sync",
      async (degradedState) => {
        activeDom = installMockDom({ withPopupIds: true });
        const savedSettings: UserSettings = {
          ...DEFAULT_USER_SETTINGS,
          autoDetectEnabled: true,
          guessEvalEnabled: true,
          defaultMaskStyle: "sampled",
          streamerMode: false,
          hideYoutubeProgressBar: false,
        };
        const syncStore = new Map<string, unknown>([[SETTINGS_STORAGE_KEY, savedSettings]]);
        const syncSetSpy = vi.fn();

        const masks: MaskSummary[] = [
          { id: "m1", role: "eval", style: "sampled", scope: "channel", hidden: false },
          { id: "m2", role: "lines", style: "blur", scope: "session", hidden: false },
        ];
        let currentTabStatus = buildSamplePageStatus({
          canvasReadback: degradedState,
          autoDetectActive: false,
          masks,
          maskCount: masks.length,
          sessionMaskCount: 1,
          settings: savedSettings,
        });

        const mockExt: ExtensionApi = {
          storage: {
            sync: createMockStorageArea(syncStore, syncSetSpy),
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
            sendMessage: async (): Promise<ContentResponse> => ({
              ok: true,
              status: currentTabStatus,
            }),
          },
        };
        installMockExtensionApi(mockExt);

        await initPopupView();

        const autoCheckbox = activeDom.elementsById.get("kb-toggle-autodetect")!;
        const autoRow = activeDom.elementsById.get("kb-autodetect-row")!;
        const guessCheckbox = activeDom.elementsById.get("kb-toggle-guess")!;
        const guessRow = activeDom.elementsById.get("kb-guess-row")!;
        const streamerCheckbox = activeDom.elementsById.get("kb-toggle-streamer")!;
        const ytProgressCheckbox = activeDom.elementsById.get("kb-toggle-yt-progress")!;
        const newMaskBtn = activeDom.elementsById.get("kb-new-mask")!;
        const copyShareBtn = activeDom.elementsById.get("kb-copy-share")!;
        const clearMasksBtn = activeDom.elementsById.get("kb-clear-masks")!;
        const listEl = activeDom.elementsById.get("kb-mask-list")!;

        // Auto-Detect & Guess the Eval are visually and functionally disabled with clear tooltips.
        expect(autoCheckbox.disabled).toBe(true);
        expect(autoRow.classList.contains("kb-toggle-cell--disabled")).toBe(true);
        expect(guessCheckbox.disabled).toBe(true);
        expect(guessRow.classList.contains("kb-toggle-cell--disabled")).toBe(true);
        if (degradedState === "tainted") {
          expect(autoRow.title).toContain("pixel readback blocked on this stream");
          expect(guessRow.title).toContain("pixel readback blocked on this stream");
        } else {
          expect(autoRow.title).toContain("browser privacy shield blocked pixel readback");
          expect(guessRow.title).toContain("browser privacy shield blocked pixel readback");
        }
        expect(autoRow.title).not.toContain("\u2014");
        expect(guessRow.title).not.toContain("\u2014");

        // Each mask row disables Match while allowing Slate, Black, and Blur (for Other role).
        const evalStyleSelect = listEl.children[0]!.querySelector(".kb-mask-select--style")!;
        const evalOptions = evalStyleSelect.children;
        expect(evalOptions.find((o) => o.value === "auto")?.disabled).toBe(true);
        expect(evalOptions.find((o) => o.value === "slate")?.disabled).toBe(false);
        expect(evalOptions.find((o) => o.value === "black")?.disabled).toBe(false);
        expect(evalOptions.find((o) => o.value === "blur")?.disabled).toBe(true);
        // Stored "sampled" displays as Slate fallback while degraded without overwriting storage.
        expect(evalStyleSelect.value).toBe("slate");

        const otherStyleSelect = listEl.children[1]!.querySelector(".kb-mask-select--style")!;
        expect(otherStyleSelect.children.find((o) => o.value === "auto")?.disabled).toBe(true);
        expect(otherStyleSelect.children.find((o) => o.value === "slate")?.disabled).toBe(false);
        expect(otherStyleSelect.children.find((o) => o.value === "black")?.disabled).toBe(false);
        expect(otherStyleSelect.children.find((o) => o.value === "blur")?.disabled).toBe(false);

        // Manual masking controls remain fully enabled.
        expect(newMaskBtn.disabled).toBe(false);
        expect(copyShareBtn.disabled).toBe(false);
        expect(clearMasksBtn.disabled).toBe(false);
        expect(streamerCheckbox.disabled).toBe(false);
        expect(ytProgressCheckbox.disabled).toBe(false);
        for (const id of ["kb-rule-auto", "kb-rule-allow", "kb-rule-block"]) {
          expect(activeDom.elementsById.get(id)!.disabled).toBe(false);
        }

        // CRITICAL: Persisted storage.sync preferences were NEVER overwritten!
        expect(syncSetSpy).not.toHaveBeenCalled();
        const persisted = syncStore.get(SETTINGS_STORAGE_KEY) as UserSettings;
        expect(persisted.autoDetectEnabled).toBe(true);
        expect(persisted.guessEvalEnabled).toBe(true);
        expect(persisted.defaultMaskStyle).toBe("sampled");

        // Switching to a readable tab restores all saved settings and enables Match untouched.
        currentTabStatus = buildSamplePageStatus({
          canvasReadback: "ok",
          autoDetectActive: true,
          masks,
          maskCount: masks.length,
          sessionMaskCount: 1,
          settings: persisted,
        });
        await initPopupView();
        expect(autoCheckbox.disabled).toBe(false);
        expect(autoCheckbox.checked).toBe(true);
        expect(guessCheckbox.disabled).toBe(false);
        expect(guessCheckbox.checked).toBe(true);
        const restoredEvalStyle = listEl.children[0]!.querySelector(".kb-mask-select--style")!;
        expect(restoredEvalStyle.children.find((o) => o.value === "auto")?.disabled).toBe(false);
        expect(restoredEvalStyle.value).toBe("auto");
      },
    );
  });

  describe("2. SelectionTool exact drag by default vs opt-in Auto-crop & degraded mode", () => {
    function runDragGesture(
      backdrop: FakeElement,
      start: { x: number; y: number },
      end: { x: number; y: number },
    ): void {
      backdrop.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: start.x, clientY: start.y });
      backdrop.dispatch("pointermove", { button: 0, pointerId: 1, clientX: end.x, clientY: end.y });
      backdrop.dispatch("pointerup", { button: 0, pointerId: 1, clientX: end.x, clientY: end.y });
    }

    it("draws the exact dragged rectangle by default and snaps only when Auto-crop is toggled on", () => {
      activeDom = installMockDom();
      const container = new FakeElement("DIV");
      const contentRect: PixelRect = { x: 0, y: 0, width: 640, height: 360 };
      const frame = createFrame(640, 360, [26, 28, 34]);
      drawChessboard(frame, {
        x: 108,
        y: 36,
        size: 288,
        lightSquare: [238, 238, 210],
        darkSquare: [118, 150, 86],
        withPieces: true,
      });
      drawEvalBar(frame, {
        x: 90,
        y: 36,
        width: 16,
        height: 288,
        topColor: [64, 61, 57],
        bottomColor: [245, 245, 245],
        splitFrac: 0.35,
      });

      const captureFrame = vi.fn(() => frame);
      const commits: SelectionCommit[] = [];
      const tool = new SelectionTool(container as unknown as HTMLDivElement, {
        getContentRect: () => contentRect,
        captureFrame,
        onCommit: (commit) => commits.push(commit),
        onCancel: () => {},
      });

      const backdrop = container.children[0]!;
      const autoCropBtn = backdrop.querySelector(".kb-hud-toggle-btn")!;
      const hintEl = backdrop.querySelector(".kb-hud-hint")!;

      // Drag a rough rectangle 4 px wider than the actual bar (86..110 vs bar 90..106).
      const dragStart = { x: 86, y: 32 };
      const dragEnd = { x: 110, y: 328 };
      const expectedExactRect = projectCssBoxToNormalizedRect(
        dragStart.x,
        dragStart.y,
        dragEnd.x,
        dragEnd.y,
        contentRect,
      )!;
      const expectedSnappedRect = snapDragRectToEdges(frame, expectedExactRect);
      expect(expectedSnappedRect).not.toEqual(expectedExactRect);

      // 1) Default drag (Auto-crop OFF): commits the exact dragged box without calling captureFrame.
      tool.start({
        channelId: "@gothamchess",
        canvasDegraded: false,
        role: "eval",
        style: "sampled",
      });
      expect(autoCropBtn.disabled).toBe(false);
      expect(autoCropBtn.getAttribute("aria-pressed")).toBe("false");
      expect(hintEl.textContent).toBe("Drag for exact box · Click to snap");

      runDragGesture(backdrop, dragStart, dragEnd);
      expect(commits).toHaveLength(1);
      expect(commits[0]!.rect).toEqual(expectedExactRect);
      expect(captureFrame).not.toHaveBeenCalled();

      // 2) Opt-in Auto-crop ON: fits the rough dragged box to the high-contrast bar edges.
      tool.start({
        channelId: "@gothamchess",
        canvasDegraded: false,
        role: "eval",
        style: "sampled",
      });
      autoCropBtn.dispatch("click");
      expect(autoCropBtn.getAttribute("aria-pressed")).toBe("true");

      runDragGesture(backdrop, dragStart, dragEnd);
      expect(commits).toHaveLength(2);
      expect(commits[1]!.rect).toEqual(expectedSnappedRect);
      expect(captureFrame).toHaveBeenCalledTimes(1);

      // 3) Single click continues to trigger Click-to-Snap when pixel readback is available.
      tool.start({
        channelId: "@gothamchess",
        canvasDegraded: false,
        role: "eval",
        style: "sampled",
      });
      const clickPt = { x: 98, y: 180 };
      backdrop.dispatch("pointerdown", { button: 0, pointerId: 2, clientX: clickPt.x, clientY: clickPt.y });
      backdrop.dispatch("pointerup", { button: 0, pointerId: 2, clientX: clickPt.x, clientY: clickPt.y });
      expect(commits).toHaveLength(3);
      expect(commits[2]!.rect.w).toBeGreaterThan(0.015);
      expect(commits[2]!.rect.w).toBeLessThan(0.05);
    });

    it("disables Auto-crop, Match style, and Click-to-Snap while degraded and keeps exact manual drag working", () => {
      activeDom = installMockDom();
      const container = new FakeElement("DIV");
      const contentRect: PixelRect = { x: 0, y: 0, width: 640, height: 360 };
      const captureFrame = vi.fn(() => null);
      const commits: SelectionCommit[] = [];

      const tool = new SelectionTool(container as unknown as HTMLDivElement, {
        getContentRect: () => contentRect,
        captureFrame,
        onCommit: (commit) => commits.push(commit),
        onCancel: () => {},
      });

      const backdrop = container.children[0]!;
      const autoCropBtn = backdrop.querySelector(".kb-hud-toggle-btn")!;
      const hintEl = backdrop.querySelector(".kb-hud-hint")!;
      const matchBtn = backdrop
        .querySelectorAll(".kb-hud-seg-btn")
        .find((b) => b.textContent === "Match")!;

      tool.start({
        channelId: "@gothamchess",
        canvasDegraded: true,
        role: "eval",
        style: "sampled",
      });

      expect(autoCropBtn.disabled).toBe(true);
      expect(autoCropBtn.getAttribute("aria-pressed")).toBe("false");
      expect(matchBtn.disabled).toBe(true);
      expect(hintEl.textContent).toBe("Drag to draw box (snap unavailable)");

      // Clicking Auto-crop while disabled does nothing.
      autoCropBtn.dispatch("click");
      expect(autoCropBtn.getAttribute("aria-pressed")).toBe("false");

      // Single click does not snap or call captureFrame.
      backdrop.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
      backdrop.dispatch("pointerup", { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
      expect(commits).toHaveLength(0);
      expect(captureFrame).not.toHaveBeenCalled();

      // Exact manual drag still works seamlessly and uses Slate fallback fill.
      runDragGesture(backdrop, { x: 80, y: 40 }, { x: 112, y: 320 });
      expect(commits).toHaveLength(1);
      expect(commits[0]!.rect).toEqual(projectCssBoxToNormalizedRect(80, 40, 112, 320, contentRect));
      expect(commits[0]!.style).toBe("solid");
      expect(commits[0]!.solidVariant).toBe("slate");
    });
  });

  describe("3. PlayerController auto-mask redraw guard & degraded Guess-the-Eval plain-peek fallback", () => {
    async function createInitializedController(options: {
      settingsOverrides?: Partial<UserSettings>;
      syncSeed?: Array<[string, unknown]>;
      localSeed?: Array<[string, unknown]>;
      frameProvider?: () => FrameBuffer | null;
      degradedMode?: "ok" | "tainted" | "randomized";
      paused?: boolean;
    } = {}) {
      activeDom = installMockDom({ href: "https://www.youtube.com/watch?v=testvid1234" });
      const syncStore = new Map<string, unknown>([
        [SETTINGS_STORAGE_KEY, { ...DEFAULT_USER_SETTINGS, ...(options.settingsOverrides ?? {}) }],
        ...(options.syncSeed ?? []),
      ]);
      const localStore = new Map<string, unknown>(options.localSeed ?? []);
      const syncSetSpy = vi.fn();
      const localSetSpy = vi.fn();

      const mockExt: ExtensionApi = {
        storage: {
          sync: createMockStorageArea(syncStore, syncSetSpy),
          local: createMockStorageArea(localStore, localSetSpy),
          onChanged: { addListener() {}, removeListener() {} },
        },
        runtime: {
          getURL: (p: string) => p,
          sendMessage: async () => undefined,
          onMessage: { addListener() {}, removeListener() {} },
        },
      };
      installMockExtensionApi(mockExt);

      const video = createFakeVideo({ paused: options.paused ?? true });
      const container = new FakeElement("DIV");
      container.appendChild(video);
      activeDom.body.appendChild(container);

      const adapter = createTestPlatformAdapter({ video, container });
      const controller = new PlayerController(adapter, {
        frameSamplerOptions: {
          backendOrder: ["html-canvas"],
          factories: createSyntheticCanvasFactories({
            getFrame: options.frameProvider ?? (() => null),
            degradedMode: options.degradedMode ?? "ok",
          }),
        },
      });
      activeController = controller;
      await controller.init();
      return { controller, container, video, syncStore, localStore, syncSetSpy, localSetSpy };
    }

    it("rejects redraw requests targeting AUTO masks without spawning duplicates and suppresses overlapping auto masks on new manual masks", async () => {
      const { controller } = await createInitializedController({
        settingsOverrides: { autoDetectEnabled: true },
        localSeed: [["firstRunToastShown", true]],
      });

      const autoEvalMask: MaskDefinition = {
        id: "auto:slot_1",
        rect: { x: 0.14, y: 0.1, w: 0.025, h: 0.8 },
        role: "eval",
        style: "sampled",
        verificationMode: "verified",
      };
      controller.getMaskState().setAutoMasks([autoEvalMask]);

      // 1) Popup redraw message targeting AUTO mask is cleanly rejected.
      const res = await controller.handlePopupMessage({
        type: "KB_START_SELECTION",
        role: "eval",
        style: "sampled",
        replaceMaskId: "auto:slot_1",
        replaceScope: "auto",
      });
      expect(res.ok).toBe(false);
      expect(controller.getSelectionTool().isActive()).toBe(false);
      expect(controller.getMaskState().getSessionMasks()).toHaveLength(0);

      // 2) Even a direct selection commit carrying an auto mask ID is ignored without creating duplicates.
      await controller.handleSelectionCommit({
        rect: { x: 0.14, y: 0.1, w: 0.025, h: 0.8 },
        scope: "video",
        role: "eval",
        style: "solid",
        solidVariant: "slate",
        replaceMaskId: "auto:slot_1",
        replaceScope: "channel",
      });
      expect(controller.getMaskState().getSessionMasks()).toHaveLength(0);

      // 3) Adding a fresh manual mask via + Add Mask suppresses the overlapping AUTO mask cleanly.
      await controller.handleSelectionCommit({
        rect: { x: 0.14, y: 0.1, w: 0.025, h: 0.8 },
        scope: "video",
        role: "eval",
        style: "solid",
        solidVariant: "slate",
      });
      const sessionMasks = controller.getMaskState().getSessionMasks();
      expect(sessionMasks).toHaveLength(1);
      const rendered = controller.getRenderedMasks();
      expect(rendered).toHaveLength(1);
      expect(rendered[0]!.id).toBe(sessionMasks[0]!.id);
    });

    it("falls back Guess-the-Eval hotkey and mask click to plain peek when pixel readback is degraded without changing saved settings", async () => {
      const { controller, syncStore, syncSetSpy } = await createInitializedController({
        settingsOverrides: {
          activationMode: "always_on",
          guessEvalEnabled: true,
          autoDetectEnabled: true,
        },
        localSeed: [["firstRunToastShown", true]],
        degradedMode: "tainted",
      });

      await controller.handleSelectionCommit({
        rect: { x: 0.14, y: 0.1, w: 0.025, h: 0.8 },
        scope: "video",
        role: "eval",
        style: "solid",
        solidVariant: "slate",
      });

      const evalMask = controller.getMaskState().getSessionMasks()[0]!;
      expect(controller.getFrameSampler().isDegraded()).toBe(true);

      // Pressing E resolves plain peek instead of opening the 1-5 Guess picker.
      expect(controller.resolveCurrentHotkeyAction()).toEqual({
        kind: "peek",
        maskIds: [evalMask.id],
      });

      // Clicking the eval mask triggers plain timed peek instead of opening the Guess picker.
      controller.triggerMaskClick(evalMask, { x: 100, y: 40, width: 20, height: 280 });
      expect(controller.isGuessPickerOpen()).toBe(false);
      expect(controller.isMaskPeeking(evalMask.id)).toBe(true);

      // Saved storage.sync preference remains untouched.
      expect(syncSetSpy).not.toHaveBeenCalled();
      expect((syncStore.get(SETTINGS_STORAGE_KEY) as UserSettings).guessEvalEnabled).toBe(true);
    });

    it("disables Clear in Popup when 0 manual masks exist even if AUTO masks are present", async () => {
      activeDom = installMockDom({ withPopupIds: true });
      const syncStore = new Map<string, unknown>([
        [SETTINGS_STORAGE_KEY, { ...DEFAULT_USER_SETTINGS }],
      ]);
      const autoOnlyMasks: MaskSummary[] = [
        { id: "auto:slot_1", role: "eval", style: "sampled", scope: "auto", hidden: false },
      ];
      let status = buildSamplePageStatus({
        masks: autoOnlyMasks,
        maskCount: 1,
        autoMaskCount: 1,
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
          sendMessage: async (): Promise<ContentResponse> => ({ ok: true, status }),
        },
      };
      installMockExtensionApi(mockExt);

      await initPopupView();

      const clearBtn = activeDom.elementsById.get("kb-clear-masks")!;
      expect(clearBtn.hidden).toBe(false);
      expect(clearBtn.disabled).toBe(true);
      expect(clearBtn.title).toBe("No manual masks to clear");

      // Once a manual mask exists alongside AUTO, Clear becomes enabled.
      status = buildSamplePageStatus({
        masks: [
          { id: "m1", role: "lines", style: "blur", scope: "session", hidden: false },
          ...autoOnlyMasks,
        ],
        maskCount: 2,
        autoMaskCount: 1,
        sessionMaskCount: 1,
      });
      await initPopupView();
      expect(clearBtn.disabled).toBe(false);
      expect(clearBtn.title).toBe("Clear manual masks");
    });

    it("Clear removes manual masks only, preserves cached/AUTO masks, and triggers an immediate CV wake check", async () => {
      const presetKey = createChannelPresetKey("youtube", "@gothamchess");
      const cacheKey = createCachedRoiKey("youtube", "@gothamchess");
      const channelPreset: ChannelPreset = {
        schemaVersion: 1,
        platform: "youtube",
        channelId: "@gothamchess",
        displayName: "GothamChess",
        updatedAt: 1700000000000,
        variants: [
          {
            id: "v1",
            name: "Manual",
            masks: [
              {
                id: "m_channel_eval",
                rect: { x: 0.14, y: 0.1, w: 0.025, h: 0.8 },
                role: "eval",
                style: "solid",
                solidVariant: "slate",
              },
            ],
          },
        ],
      };

      const { controller, syncStore, localStore } = await createInitializedController({
        settingsOverrides: {
          autoDetectEnabled: true,
          activationMode: "smart_auto",
        },
        syncSeed: [[presetKey, channelPreset]],
        localSeed: [
          ["firstRunToastShown", true],
          [
            cacheKey,
            {
              schemaVersion: 1,
              platform: "youtube",
              channelId: "@gothamchess",
              rois: [
                {
                  rect: { x: 0.14, y: 0.1, w: 0.025, h: 0.8 },
                  boardSide: "right",
                  lastVerifiedAt: 1700000000000,
                },
              ],
              lastAccessedAt: 1700000000000,
            },
          ],
        ],
      });

      controller.getMaskState().addSessionMask({
        id: "m_session_lines",
        rect: { x: 0.65, y: 0.12, w: 0.25, h: 0.2 },
        role: "lines",
        style: "blur",
      });
      const overlappingAutoMask: MaskDefinition = {
        id: "auto:slot_1",
        rect: { x: 0.14, y: 0.1, w: 0.025, h: 0.8 },
        role: "eval",
        style: "sampled",
        verificationMode: "verified",
      };
      controller.getMaskState().setAutoMasks([overlappingAutoMask]);

      // Before Clear: manual eval mask suppresses the overlapping AUTO mask.
      expect(controller.getRenderedMasks().map((m) => m.id)).toEqual([
        "m_channel_eval",
        "m_session_lines",
      ]);

      const runTickSpy = vi.spyOn(controller.getCvSession(), "runTick").mockImplementation(() => {});

      const clearRes = await controller.handlePopupMessage({ type: "KB_CLEAR_CHANNEL_MASKS" });
      expect(clearRes).toEqual({ ok: true, clearedCount: 2 });

      // Manual masks removed from state & sync storage; cached ROIs & AUTO masks preserved.
      expect(controller.getMaskState().getChannelPreset()).toBeNull();
      expect(controller.getMaskState().getSessionMasks()).toEqual([]);
      expect(syncStore.has(presetKey)).toBe(false);
      expect(localStore.has(cacheKey)).toBe(true);
      expect(controller.getMaskState().getSuppressedAutoRects()).toEqual([]);

      // Overlapping AUTO mask immediately re-attaches and fresh CV wake check fires.
      expect(controller.getRenderedMasks().map((m) => m.id)).toEqual(["auto:slot_1"]);
      expect(runTickSpy).toHaveBeenCalledWith("wake");

      // Calling Clear again with 0 manual masks is a safe no-op that never removes AUTO masks.
      const secondClear = await controller.handlePopupMessage({ type: "KB_CLEAR_CHANNEL_MASKS" });
      expect(secondClear).toEqual({ ok: true, clearedCount: 0 });
      expect(controller.getRenderedMasks().map((m) => m.id)).toEqual(["auto:slot_1"]);
    });

    it("remembers Selection HUD preferences in memory per tab without storage writes, preserves them across Redraw, and clamps when degraded", async () => {
      const { controller, container, syncSetSpy, localSetSpy } = await createInitializedController({
        settingsOverrides: {
          autoDetectEnabled: true,
          defaultMaskStyle: "sampled",
          defaultSolidVariant: "slate",
        },
        localSeed: [["firstRunToastShown", true]],
      });

      // Clear any diagnostic write performed during initial startup probe so we assert zero writes during HUD actions.
      syncSetSpy.mockClear();
      localSetSpy.mockClear();

      const startSpy = vi.spyOn(controller.getSelectionTool(), "start");

      // 1) User adds a video-only "Other" Blur mask with Auto-crop ON (no channel preset write).
      await controller.handleSelectionCommit({
        rect: { x: 0.6, y: 0.2, w: 0.2, h: 0.25 },
        scope: "video",
        role: "lines",
        style: "blur",
        autoCropDrag: true,
      });
      // Zero storage writes for HUD preference memory!
      expect(syncSetSpy).not.toHaveBeenCalled();
      expect(localSetSpy).not.toHaveBeenCalled();

      // 2) Next + Add Mask pre-populates remembered role, fillStyle, scope, and autoCropDrag.
      const addRes = await controller.handlePopupMessage({ type: "KB_START_SELECTION" });
      expect(addRes.ok).toBe(true);
      expect(startSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          role: "lines",
          style: "blur",
          scope: "video",
          autoCropDrag: true,
          canvasDegraded: false,
          replaceMaskId: undefined,
        }),
      );
      controller.getSelectionTool().stop();

      // 3) Add a video Eval/Black mask to test Redraw isolation.
      const existingEvalMask: MaskDefinition = {
        id: "m_eval_target",
        rect: { x: 0.14, y: 0.1, w: 0.025, h: 0.8 },
        role: "eval",
        style: "solid",
        solidVariant: "black",
      };
      controller.getMaskState().addSessionMask(existingEvalMask);

      const redrawStart = await controller.handlePopupMessage({
        type: "KB_START_SELECTION",
        replaceMaskId: "m_eval_target",
        replaceScope: "session",
      });
      expect(redrawStart.ok).toBe(true);
      // Redraw pre-populates the target mask's own role/fill/scope while keeping autoCropDrag.
      expect(startSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          role: "eval",
          style: "solid",
          solidVariant: "black",
          autoCropDrag: true,
          replaceMaskId: "m_eval_target",
          replaceScope: "session",
        }),
      );

      // Committing the Redraw with Slate and autoCropDrag=false MUST NOT clobber + Add Mask defaults.
      await controller.handleSelectionCommit({
        rect: { x: 0.15, y: 0.1, w: 0.024, h: 0.8 },
        scope: "video",
        role: "eval",
        style: "solid",
        solidVariant: "slate",
        autoCropDrag: false,
        replaceMaskId: "m_eval_target",
        replaceScope: "session",
      });

      await controller.handlePopupMessage({ type: "KB_START_SELECTION" });
      expect(startSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          role: "lines",
          style: "blur",
          scope: "video",
          autoCropDrag: true,
          replaceMaskId: undefined,
        }),
      );
      controller.getSelectionTool().stop();

      // 4) Remember Eval + Match + Auto-crop ON, then simulate degraded readback -> HUD clamps to Slate + autoCropDrag=false.
      await controller.handleSelectionCommit({
        rect: { x: 0.2, y: 0.1, w: 0.025, h: 0.8 },
        scope: "video",
        role: "eval",
        style: "sampled",
        autoCropDrag: true,
      });

      vi.spyOn(controller.getFrameSampler(), "isDegraded").mockReturnValue(true);
      await controller.handlePopupMessage({ type: "KB_START_SELECTION" });
      expect(startSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          role: "eval",
          style: "sampled",
          scope: "video",
          autoCropDrag: false,
          canvasDegraded: true,
        }),
      );

      // Verify SelectionTool's live Shadow DOM HUD actually clamped Match -> Slate and disabled Auto-crop.
      const shadowRoot = findShadowOverlayRoot(container)!;
      expect(shadowRoot).not.toBeNull();
      const autoCropBtn = shadowRoot.querySelector(".kb-hud-toggle-btn")!;
      const segButtons = shadowRoot.querySelectorAll(".kb-hud-seg-btn");
      const matchBtn = segButtons.find((b) => b.textContent === "Match")!;
      const slateBtn = segButtons.find((b) => b.textContent === "Slate")!;

      expect(matchBtn.disabled).toBe(true);
      expect(matchBtn.getAttribute("aria-pressed")).toBe("false");
      expect(slateBtn.getAttribute("aria-pressed")).toBe("true");
      expect(autoCropBtn.disabled).toBe(true);
      expect(autoCropBtn.getAttribute("aria-pressed")).toBe("false");

      expect(syncSetSpy).not.toHaveBeenCalled();
      expect(localSetSpy).not.toHaveBeenCalled();
    });
  });
});
