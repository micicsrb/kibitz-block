/**
 * Live CV auto-detection loop, fast-path ROI verification, multi-board discovery,
 * scene-cut fast drop, and 200 ms fast-confirm timer coordinator extracted from PlayerController.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import {
  detectEvalBars,
  type EvalRoiCandidate,
  verifyEvalRois,
} from "../core/cv/eval-detector.js";
import {
  analyzeSceneChangeOutsideRects,
  computeSceneDelta,
  computeSceneSignature,
} from "../core/cv/features.js";
import {
  selectPrimaryBoardRect,
  type TemporalDetectionInput,
  TemporalEvalTracker,
  type TemporalTrackerSnapshot,
  type TrackedEvalBar,
} from "../core/cv/temporal.js";
import {
  rectsOverlapForMaskDedupe,
  VerifiedManualMaskTracker,
} from "../core/presets/mask-merge.js";
import type {
  CachedChannelRois,
  ChannelPreset,
  FrameBuffer,
  MaskDefinition,
  NormalizedRect,
  UserSettings,
} from "../core/types.js";
import type { FrameCaptureOutcome } from "../platforms/dom/frame-sampler.js";
import type { MaskLayoutState, TaggedManualMask } from "./mask-layout-state.js";

export const CV_FRAME_MAX_LONG = 480;
export const CV_FRAME_MAX_SHORT = 270;
export const CV_TICK_INTERVAL_MS = 600; // ~1.67 fps (within 1.5-2 fps / 550-700 ms power budget)
export const FAST_CONFIRM_INTERVAL_MS = 200; // One-shot confirmation probe for hits===1 or missedTicks===1
export const PAUSED_CONFIRM_DELAY_MS = 260;
export const TRANSIENT_RETRY_DELAY_MS = 350;
export const MAX_TRANSIENT_CAPTURE_RETRIES = 4;
export const SCENE_CHANGE_WAKE_DELTA = 18;
export const OUTSIDE_SCENE_MEAN_DELTA = 14;
export const OUTSIDE_SCENE_CHANGED_CELLS = 4;
export const MULTI_BOARD_DISCOVERY_INTERVAL = 7; // ~4.2 s periodic check for newly appearing 2nd/3rd boards

export type CvTickReason = "timer" | "load" | "seek" | "play" | "wake";

export interface CvTickRenderUpdate {
  renderedMasks: MaskDefinition[];
  frame: FrameBuffer;
  largeSceneChange: boolean;
}

export interface CvSessionDiagnostics {
  readonly emptyScanStreak: number;
  readonly emptySkipCounter: number;
  readonly ticksSinceFullDiscovery: number;
  readonly lastSceneSignature: Uint8Array | null;
  readonly hasCvTimer: boolean;
  readonly hasRetryTimer: boolean;
  readonly hasFastConfirmTimer: boolean;
  readonly primaryBoardRect: NormalizedRect | null;
  readonly trackerSnapshot: TemporalTrackerSnapshot;
}

export interface CvRuntimeSessionDeps {
  masks: MaskLayoutState;
  getSettings: () => UserSettings;
  isAutoDetectEffective: () => boolean;
  isSelectionActive: () => boolean;
  isDegraded: () => boolean;
  ensureCanvasProbeRun: () => void;
  getNavEpoch: () => number;
  getObservedVideo: () => HTMLVideoElement | null;
  getAdapterVideo: () => HTMLVideoElement | null;
  isHostMounted: () => boolean;
  ensureMountedForVideo: (video: HTMLVideoElement) => void;
  onVideoMissing: () => void;
  captureCvFrame: (video: HTMLVideoElement) => FrameCaptureOutcome;
  getCachedChannelRois: () => CachedChannelRois | null;
  getBundledPreset: () => ChannelPreset | null;
  persistLockedRois: (bars: readonly TrackedEvalBar[], frameAspect: number) => void;
  onTickComplete: (update: CvTickRenderUpdate) => void;
}

interface FastRoiBatchItem {
  candidate: EvalRoiCandidate;
  kind: "manual" | "tracked" | "cached" | "bundled";
  manualMaskId?: string;
}

export class CvRuntimeSession {
  private readonly deps: CvRuntimeSessionDeps;

  private autoTracker = new TemporalEvalTracker({
    lockTicks: 2,
    hideAfterMissedTicks: 2,
    relockTicks: 1,
    rememberHiddenTicks: 90,
  });
  private verifiedManualTracker = new VerifiedManualMaskTracker(2);
  private verifiedManualBoards = new Map<
    string,
    {
      rect: NormalizedRect;
      boardRect: NormalizedRect;
      boardSide: "left" | "right";
      kind: "bimodal" | "uniform";
      confidence: number;
    }
  >();
  private primaryBoardRect: NormalizedRect | null = null;
  private lastSceneSignature: Uint8Array | null = null;
  private emptyScanStreak = 0;
  private emptySkipCounter = 0;
  private ticksSinceFullDiscovery = 0;
  private transientCaptureRetries = 0;
  private lastCachedRoiSignature = "";

  private cvTimer: number | null = null;
  private retryTimer: number | null = null;
  private fastConfirmTimer: number | null = null;

  constructor(deps: CvRuntimeSessionDeps) {
    this.deps = deps;
  }

  getTrackerSnapshot(): TemporalTrackerSnapshot {
    return this.autoTracker.getSnapshot();
  }

  getPrimaryBoardRect(): NormalizedRect | null {
    return this.primaryBoardRect;
  }

  getDiagnostics(): CvSessionDiagnostics {
    return {
      emptyScanStreak: this.emptyScanStreak,
      emptySkipCounter: this.emptySkipCounter,
      ticksSinceFullDiscovery: this.ticksSinceFullDiscovery,
      lastSceneSignature: this.lastSceneSignature,
      hasCvTimer: this.cvTimer !== null,
      hasRetryTimer: this.retryTimer !== null,
      hasFastConfirmTimer: this.fastConfirmTimer !== null,
      primaryBoardRect: this.primaryBoardRect,
      trackerSnapshot: this.autoTracker.getSnapshot(),
    };
  }

  isVerifiedManualVisible(maskId: string): boolean {
    return this.verifiedManualTracker.isVisible(maskId);
  }

  markManualMaskVerified(maskId: string): void {
    this.verifiedManualTracker.markVerified(maskId);
  }

  resetVerifiedManualTracker(): void {
    this.verifiedManualTracker.reset();
    this.verifiedManualBoards.clear();
    this.refreshPrimaryBoardRect(this.autoTracker.getSnapshot().activeBars);
  }

  resetAutoTracker(): void {
    this.autoTracker.reset();
    this.refreshPrimaryBoardRect([]);
  }

  reset(): void {
    this.resetRouteState();
  }

  suspend(): void {
    this.stopTimers();
    this.autoTracker.reset();
    this.verifiedManualTracker.reset();
    this.verifiedManualBoards.clear();
    this.primaryBoardRect = null;
  }

  resetRouteState(): void {
    this.stopTimers();
    this.autoTracker.reset();
    this.verifiedManualTracker.reset();
    this.verifiedManualBoards.clear();
    this.primaryBoardRect = null;
    this.lastSceneSignature = null;
    this.emptyScanStreak = 0;
    this.emptySkipCounter = 0;
    this.ticksSinceFullDiscovery = 0;
    this.transientCaptureRetries = 0;
    this.lastCachedRoiSignature = "";
  }

  pausePlaybackTimers(): void {
    this.clearCvInterval();
    this.clearFastConfirmTimer();
  }

  stopTimers(): void {
    this.clearCvInterval();
    this.clearRetryTimer();
    this.clearFastConfirmTimer();
  }

  /**
   * Explicitly reset empty-scan throttling and discovery backoff, cancel pending
   * retry/fast-confirm timers, and trigger an immediate "wake" CV probe even while paused.
   */
  rescan(): void {
    if (
      !this.deps.isAutoDetectEffective() ||
      document.visibilityState !== "visible" ||
      this.deps.isSelectionActive()
    ) {
      return;
    }

    this.emptyScanStreak = 0;
    this.emptySkipCounter = 0;
    this.ticksSinceFullDiscovery = 0;
    this.clearRetryTimer();
    this.clearFastConfirmTimer();
    this.syncLoopState("wake");
  }

  syncLoopState(triggerImmediate?: CvTickReason): void {
    if (
      !this.deps.isAutoDetectEffective() ||
      document.visibilityState !== "visible" ||
      this.deps.isSelectionActive()
    ) {
      this.stopTimers();
      return;
    }

    const video = this.deps.getObservedVideo() ?? this.deps.getAdapterVideo();
    if (!video) {
      this.stopTimers();
      return;
    }

    // Run startup anti-fingerprinting probe once per player session BEFORE starting CV loop.
    this.deps.ensureCanvasProbeRun();
    if (this.deps.isDegraded()) {
      this.stopTimers();
      return;
    }

    if (triggerImmediate === "seek") {
      this.clearFastConfirmTimer();
    }

    const isPlaying = !video.paused && !video.ended && video.readyState >= 2;
    if (isPlaying) {
      this.clearRetryTimer();
      if (this.cvTimer === null) {
        this.cvTimer = window.setInterval(() => {
          this.runTick("timer");
        }, CV_TICK_INTERVAL_MS);
      }
    } else {
      this.clearCvInterval();
      this.clearFastConfirmTimer();
    }

    if (
      triggerImmediate &&
      video.readyState >= 2 &&
      video.videoWidth > 0 &&
      video.videoHeight > 0
    ) {
      this.runTick(triggerImmediate);
    }
  }

  runTick(reason: CvTickReason): void {
    if (
      !this.deps.isAutoDetectEffective() ||
      document.visibilityState !== "visible" ||
      this.deps.isSelectionActive()
    ) {
      this.stopTimers();
      return;
    }

    // Cancel any queued fast-confirm probe since we are probing the current frame now.
    this.clearFastConfirmTimer();

    const observedVideo = this.deps.getObservedVideo();
    const adapterVideo = this.deps.getAdapterVideo();
    const video = adapterVideo && adapterVideo.isConnected ? adapterVideo : observedVideo;
    if (
      !video ||
      !video.isConnected ||
      video.readyState < 2 ||
      video.videoWidth <= 0 ||
      video.videoHeight <= 0
    ) {
      if (!video) {
        this.deps.onVideoMissing();
      }
      return;
    }

    if (video !== observedVideo || !this.deps.isHostMounted()) {
      this.deps.ensureMountedForVideo(video);
    }

    this.deps.ensureCanvasProbeRun();
    if (this.deps.isDegraded()) {
      this.stopTimers();
      return;
    }

    const capture = this.deps.captureCvFrame(video);
    if (capture.status !== "ok") {
      if (
        capture.status === "not-ready" &&
        !this.deps.isDegraded() &&
        this.cvTimer === null &&
        this.retryTimer === null &&
        this.transientCaptureRetries < MAX_TRANSIENT_CAPTURE_RETRIES
      ) {
        this.transientCaptureRetries += 1;
        this.scheduleRetryTimer(TRANSIENT_RETRY_DELAY_MS);
      }
      return;
    }
    this.transientCaptureRetries = 0;
    const frame = capture.buffer;

    const frameAspect = frame.width / frame.height;
    const prevSceneSig = this.lastSceneSignature;
    const sceneSig = computeSceneSignature(frame);
    const sceneDelta = computeSceneDelta(prevSceneSig, sceneSig);

    const largeSceneChange = prevSceneSig !== null && sceneDelta >= SCENE_CHANGE_WAKE_DELTA;
    const isSeek = reason === "seek";
    const isWake = reason === "wake";
    const immediateHide = isSeek || isWake || largeSceneChange;
    const isImmediateTrigger = reason !== "timer" || prevSceneSig === null || largeSceneChange;

    if (isImmediateTrigger) {
      this.emptyScanStreak = 0;
      this.emptySkipCounter = 0;
    }

    // Priority 1/2/3 candidate ROI batch (single shared GrayFrame extraction, ~1-2 ms total).
    // Strictly exclude hidden manual masks and currently unverified manual masks from blocking auto ROIs.
    const manualEntries = this.deps.masks.getAllManualMasks();
    const activeVerifiedManualEntries = manualEntries.filter(
      (entry) => entry.verificationMode === "verified" && !entry.mask.hidden,
    );
    const blockingStaticMasks = manualEntries
      .filter(
        (entry) =>
          entry.verificationMode === "static" &&
          !entry.mask.hidden &&
          (entry.scope === "session" || entry.variantIndex === 0),
      )
      .map((entry) => entry.mask);

    const prevVisibleVerifiedIds = new Set<string>();
    const blockingVerifiedMasks: MaskDefinition[] = [];
    for (const entry of activeVerifiedManualEntries) {
      if (this.verifiedManualTracker.isVisible(entry.mask.id)) {
        prevVisibleVerifiedIds.add(entry.mask.id);
        if (!immediateHide) {
          blockingVerifiedMasks.push(entry.mask);
        }
      }
    }

    const batchItems = this.buildFastPathRoiBatch(
      activeVerifiedManualEntries,
      blockingStaticMasks,
      blockingVerifiedMasks,
      frameAspect,
    );
    const batchResults =
      batchItems.length > 0
        ? verifyEvalRois(
            frame,
            batchItems.map((item) => item.candidate),
          )
        : [];

    // 1. Update Tier 1 user-saved verified manual masks with camera-cut hysteresis / immediate scene-cut drop.
    const verifiedManualIds = new Set<string>();
    const verifiedManualTrackedIds = activeVerifiedManualEntries.map((entry) => entry.mask.id);
    for (let i = 0; i < batchItems.length; i++) {
      const item = batchItems[i]!;
      if (item.kind !== "manual" || !item.manualMaskId) continue;
      const res = batchResults[i];
      if (res?.present) {
        verifiedManualIds.add(item.manualMaskId);
        if (res.boardRect && res.refinedRect && res.boardSide && res.kind) {
          this.verifiedManualBoards.set(item.manualMaskId, {
            rect: res.refinedRect,
            boardRect: res.boardRect,
            boardSide: res.boardSide,
            kind: res.kind,
            confidence: res.confidence,
          });
        }
      }
    }

    const visibleVerifiedManualIds = this.verifiedManualTracker.update(
      verifiedManualTrackedIds,
      verifiedManualIds,
      { immediateHide },
    );
    for (const id of Array.from(this.verifiedManualBoards.keys())) {
      if (!visibleVerifiedManualIds.has(id)) {
        this.verifiedManualBoards.delete(id);
      }
    }

    let verifiedManualDropped = false;
    for (const prevId of prevVisibleVerifiedIds) {
      if (!visibleVerifiedManualIds.has(prevId)) {
        verifiedManualDropped = true;
        break;
      }
    }

    const visibleManualMasks = this.deps.masks.selectVisibleManualMasks(
      manualEntries,
      true,
      (id) => visibleVerifiedManualIds.has(id),
    );

    // 2. Collect Tier 2 (cached + active/hidden tracks) & Tier 3 (bundled) fast-path hits.
    const suppressedAutoRects = this.deps.masks.getSuppressedAutoRects();
    const fastAutoDetections: TemporalDetectionInput[] = [];

    for (let i = 0; i < batchItems.length; i++) {
      const item = batchItems[i]!;
      if (item.kind === "manual") continue;
      const res = batchResults[i];
      if (!res?.present || !res.refinedRect || !res.boardSide || !res.kind) continue;

      // Never emit an auto hit overlapping an active visible manual mask or suppressed rect.
      if (
        visibleManualMasks.some((m) => rectsOverlapForMaskDedupe(res.refinedRect!, m.rect)) ||
        suppressedAutoRects.some((r) => rectsOverlapForMaskDedupe(res.refinedRect!, r))
      ) {
        continue;
      }

      // Deduplicate against earlier higher-priority fast-path hits on the same tick.
      if (fastAutoDetections.some((d) => rectsOverlapForMaskDedupe(res.refinedRect!, d.rect))) {
        continue;
      }

      fastAutoDetections.push({
        rect: res.refinedRect,
        confidence: res.confidence,
        boardSide: res.boardSide,
        kind: res.kind,
        trusted: item.kind === "cached" || item.kind === "bundled",
        ...(res.boardRect ? { boardRect: res.boardRect } : {}),
      });
    }

    const fastPathConfirmed = verifiedManualIds.size > 0 || fastAutoDetections.length > 0;
    let trackerSnapshot = this.autoTracker.getSnapshot();

    if (fastPathConfirmed) {
      this.lastSceneSignature = sceneSig;
      this.emptyScanStreak = 0;
      this.emptySkipCounter = 0;
      this.ticksSinceFullDiscovery += 1;

      // Measure scene changes strictly outside already-locked visible masks so a newly appearing
      // 2nd/3rd board (e.g. tournament LIVE BOARD pop-in) wakes full-frame discovery promptly.
      const lockedMaskRects: NormalizedRect[] = [
        ...visibleManualMasks.map((m) => m.rect),
        ...fastAutoDetections.map((d) => d.rect),
      ];
      const outsideScene = analyzeSceneChangeOutsideRects(prevSceneSig, sceneSig, lockedMaskRects);
      const outsideSceneChange =
        prevSceneSig !== null &&
        (outsideScene.meanDelta >= OUTSIDE_SCENE_MEAN_DELTA ||
          outsideScene.changedCells >= OUTSIDE_SCENE_CHANGED_CELLS);

      const shouldProbeExtraBoards =
        reason === "load" ||
        reason === "seek" ||
        reason === "wake" ||
        verifiedManualDropped ||
        outsideSceneChange ||
        this.ticksSinceFullDiscovery >= MULTI_BOARD_DISCOVERY_INTERVAL;

      let combinedDetections: TemporalDetectionInput[] = fastAutoDetections;
      if (shouldProbeExtraBoards) {
        this.ticksSinceFullDiscovery = 0;
        const extraDiscovered = detectEvalBars(frame).filter(
          (det) =>
            !visibleManualMasks.some((m) => rectsOverlapForMaskDedupe(det.rect, m.rect)) &&
            !suppressedAutoRects.some((r) => rectsOverlapForMaskDedupe(det.rect, r)) &&
            !fastAutoDetections.some((d) => rectsOverlapForMaskDedupe(det.rect, d.rect)),
        );
        if (extraDiscovered.length > 0) {
          combinedDetections = [...fastAutoDetections, ...extraDiscovered];
        }
      }

      trackerSnapshot = this.autoTracker.update(combinedDetections, {
        immediateHide,
      });
    } else {
      // No candidate ROI verified -> full-frame discovery fallback (throttled on prolonged non-board scenes).
      const hasLockedOrPending =
        trackerSnapshot.activeBars.length > 0 ||
        trackerSnapshot.candidateCount > 0 ||
        visibleVerifiedManualIds.size > 0 ||
        verifiedManualDropped;

      const skipLimit =
        !isImmediateTrigger && !hasLockedOrPending
          ? this.emptyScanStreak >= 16
            ? 3
            : this.emptyScanStreak >= 6
              ? 1
              : 0
          : 0;

      if (skipLimit > 0 && this.emptySkipCounter < skipLimit) {
        // Never overwrite lastSceneSignature on skipped ticks so gradual crossfades accumulate delta.
        this.emptySkipCounter += 1;
        return;
      }

      this.lastSceneSignature = sceneSig;
      this.emptySkipCounter = 0;
      this.ticksSinceFullDiscovery = 0;

      const discovered = detectEvalBars(frame).filter(
        (det) =>
          !visibleManualMasks.some((m) => rectsOverlapForMaskDedupe(det.rect, m.rect)) &&
          !suppressedAutoRects.some((r) => rectsOverlapForMaskDedupe(det.rect, r)),
      );

      trackerSnapshot = this.autoTracker.update(discovered, {
        immediateLock: false,
        immediateHide,
      });

      if (discovered.length > 0) {
        this.emptyScanStreak = 0;
      } else {
        this.emptyScanStreak += 1;
      }
    }

    // 3. Apply locked tracks strictly against visible manual masks (keeping muted slots tracked for restore).
    const renderedAutoMasks = this.deps.masks.applyAutoBars(
      trackerSnapshot.activeBars,
      visibleManualMasks,
      this.deps.getSettings(),
    );
    this.refreshPrimaryBoardRect(trackerSnapshot.activeBars);

    // 4. Persist newly locked auto-detected ROIs into storage.local when changed.
    if (trackerSnapshot.activeBars.length > 0) {
      this.maybePersistLockedRois(trackerSnapshot.activeBars, frameAspect);
    }

    // 5. Notify controller to sync overlay & lazy rim fills.
    const renderedMasks = [...visibleManualMasks, ...renderedAutoMasks];
    this.deps.onTickComplete({
      renderedMasks,
      frame,
      largeSceneChange,
    });

    // 6. Schedule a single 200 ms fast-confirm probe while playing when a candidate awaits lockTicks: 2
    //    or a locked track has missedTicks === 1; or schedule a single paused confirmation tick when paused.
    const isPlaying = !video.paused && !video.ended && video.readyState >= 2;
    const needsFastConfirm =
      trackerSnapshot.candidateCount > 0 ||
      trackerSnapshot.activeBars.some((bar) => bar.missedTicks === 1);

    if (isPlaying && needsFastConfirm && !this.deps.isDegraded()) {
      this.scheduleFastConfirmTimer();
    } else if (
      video.paused &&
      !video.ended &&
      trackerSnapshot.candidateCount > 0 &&
      this.retryTimer === null &&
      this.cvTimer === null
    ) {
      this.scheduleRetryTimer(PAUSED_CONFIRM_DELAY_MS);
    }
  }

  buildFastPathRoiBatch(
    activeVerifiedManualEntries: readonly TaggedManualMask[],
    blockingStaticMasks: readonly MaskDefinition[],
    blockingVerifiedMasks: readonly MaskDefinition[],
    frameAspect: number,
  ): FastRoiBatchItem[] {
    const items: FastRoiBatchItem[] = [];
    const autoCandidates: Array<{ rect: NormalizedRect; boardSide?: "left" | "right" }> = [];
    const suppressedAutoRects = this.deps.masks.getSuppressedAutoRects();

    // Priority 1: Non-hidden user-saved verified eval masks.
    for (const entry of activeVerifiedManualEntries) {
      items.push({
        candidate: {
          rect: entry.mask.rect,
          boardSide: entry.mask.boardSide,
        },
        kind: "manual",
        manualMaskId: entry.mask.id,
      });
    }

    const pushAutoCandidate = (
      rect: NormalizedRect,
      boardSide: "left" | "right" | undefined,
      kind: "tracked" | "cached" | "bundled",
    ): void => {
      if (blockingStaticMasks.some((m) => rectsOverlapForMaskDedupe(rect, m.rect))) return;
      if (
        blockingVerifiedMasks.some((m) => rectsOverlapForMaskDedupe(rect, m.rect, 0.55, 0.75))
      ) {
        return;
      }
      if (suppressedAutoRects.some((r) => rectsOverlapForMaskDedupe(rect, r))) return;
      if (
        autoCandidates.some(
          (c) =>
            c.boardSide === boardSide &&
            rectsOverlapForMaskDedupe(rect, c.rect, 0.55, 0.75),
        )
      ) {
        return;
      }
      autoCandidates.push({ rect, boardSide });
      items.push({
        candidate: { rect, boardSide },
        kind,
      });
    };

    // Priority 2a: Currently tracked locked/hidden/candidate bars (fast steady-state & re-lock).
    for (const track of this.autoTracker.getTrackedCandidates()) {
      pushAutoCandidate(track.rect, track.boardSide, "tracked");
    }

    // Priority 2b: Locally cached storage.local ROIs for the current channel.
    const cachedChannelRois = this.deps.getCachedChannelRois();
    if (cachedChannelRois && cachedChannelRois.rois.length > 0) {
      const sortedCached = cachedChannelRois.rois.slice().sort((a, b) => {
        const aDiff = a.aspectRatio !== undefined ? Math.abs(a.aspectRatio - frameAspect) : 0.25;
        const bDiff = b.aspectRatio !== undefined ? Math.abs(b.aspectRatio - frameAspect) : 0.25;
        if (Math.abs(aDiff - bDiff) > 0.12) return aDiff - bDiff;
        return b.lastVerifiedAt - a.lastVerifiedAt;
      });
      for (const roi of sortedCached) {
        pushAutoCandidate(roi.rect, roi.boardSide, "cached");
      }
    }

    // Priority 3: Curated bundled verified ROIs for the current channel.
    const bundledPreset = this.deps.getBundledPreset();
    if (bundledPreset && bundledPreset.variants.length > 0) {
      const sortedVariants = bundledPreset.variants.slice().sort((a, b) => {
        const aDiff = a.aspectRatio !== undefined ? Math.abs(a.aspectRatio - frameAspect) : 0.25;
        const bDiff = b.aspectRatio !== undefined ? Math.abs(b.aspectRatio - frameAspect) : 0.25;
        return aDiff - bDiff;
      });
      for (const variant of sortedVariants) {
        for (const mask of variant.masks) {
          if (mask.role !== "eval") continue;
          pushAutoCandidate(mask.rect, mask.boardSide ?? variant.boardSide, "bundled");
        }
      }
    }

    return items;
  }

  private refreshPrimaryBoardRect(activeBars: readonly TrackedEvalBar[]): void {
    const boardTracks: TrackedEvalBar[] = activeBars.slice();
    for (const [id, info] of this.verifiedManualBoards) {
      boardTracks.push({
        id: `manual:${id}`,
        rect: info.rect,
        boardRect: info.boardRect,
        boardSide: info.boardSide,
        kind: info.kind,
        confidence: info.confidence,
        lockedTicks: 1,
        missedTicks: 0,
      });
    }
    this.primaryBoardRect = selectPrimaryBoardRect(boardTracks, this.primaryBoardRect);
  }

  private maybePersistLockedRois(bars: readonly TrackedEvalBar[], frameAspect: number): void {
    const sig = bars
      .map((b) => `${b.boardSide}:${b.rect.x},${b.rect.y},${b.rect.w},${b.rect.h}`)
      .sort()
      .join("|");
    if (sig === this.lastCachedRoiSignature) return;

    const hasFreshLock = bars.some((b) => b.lockedTicks <= 2);
    if (!hasFreshLock && this.lastCachedRoiSignature.length > 0) return;

    this.lastCachedRoiSignature = sig;
    this.deps.persistLockedRois(bars, frameAspect);
  }

  private clearCvInterval(): void {
    if (this.cvTimer !== null) {
      window.clearInterval(this.cvTimer);
      this.cvTimer = null;
    }
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private clearFastConfirmTimer(): void {
    if (this.fastConfirmTimer !== null) {
      window.clearTimeout(this.fastConfirmTimer);
      this.fastConfirmTimer = null;
    }
  }

  private scheduleRetryTimer(delayMs: number): void {
    this.clearRetryTimer();
    const epoch = this.deps.getNavEpoch();
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      if (epoch === this.deps.getNavEpoch()) {
        this.runTick("wake");
      }
    }, delayMs);
  }

  private scheduleFastConfirmTimer(): void {
    this.clearFastConfirmTimer();
    const epoch = this.deps.getNavEpoch();
    this.fastConfirmTimer = window.setTimeout(() => {
      this.fastConfirmTimer = null;
      if (epoch === this.deps.getNavEpoch()) {
        this.runTick("timer");
      }
    }, FAST_CONFIRM_INTERVAL_MS);
  }
}
