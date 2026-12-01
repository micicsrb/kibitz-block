/**
 * Unified content orchestrator shared by YouTube, Twitch, and Scoped Embed adapters.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * Orchestrates Smart Auto chess-only dormancy, curated bundled verified ROIs,
 * local LRU ROI caching, live 1.5-2 fps CV auto-detection, temporal locking &
 * camera-cut hysteresis, tainted/privacy-shielded canvas fallback, multi-box
 * manual masks, remappable/hover peek, stateless 5-step Guess-the-Eval,
 * Streamer Mode, and YouTube Progress-Bar Spoiler Shield.
 */

import {
  detectEvalBars,
  type EvalRoiCandidate,
  verifyEvalRoi,
  verifyEvalRois,
} from "../core/cv/eval-detector.js";
import {
  analyzeSceneChangeOutsideRects,
  computeSceneDelta,
  computeSceneSignature,
} from "../core/cv/features.js";
import {
  type TemporalDetectionInput,
  TemporalEvalTracker,
  type TrackedEvalBar,
} from "../core/cv/temporal.js";
import {
  type HotkeyPeekAction,
  resolveHotkeyPeekAction,
} from "../core/geometry/board-proximity.js";
import { projectCssPointToNormalized, round4 } from "../core/geometry/content-rect.js";
import {
  findBundledChannelPreset,
  hasBundledChannelPreset,
} from "../core/presets/bundled-presets.js";
import {
  filterOverlappingAutoMasks,
  rectsOverlapForMaskDedupe,
  resolveMaskVerificationMode,
  VerifiedManualMaskTracker,
} from "../core/presets/mask-merge.js";
import {
  type ActivationDecision,
  evaluateActivation,
  type PageMatchContext,
} from "../core/presets/matcher.js";
import {
  createChannelPresetKey,
  createMaskDefinition,
  DEFAULT_USER_SETTINGS,
  getChannelRule,
  normalizeChannelPreset,
  normalizeUserSettings,
  sanitizeMaskStyle,
  updateChannelRules,
  updateMaskDefinition,
} from "../core/presets/schema.js";
import { encodeShareCode } from "../core/presets/share-code.js";
import { gradeEvalGuess } from "../core/sampling/eval-grader.js";
import type {
  CachedChannelRois,
  CachedRoiEntry,
  CanvasProbeStatus,
  ChannelPreset,
  EvalSymbol,
  FrameBuffer,
  LayoutVariant,
  MaskDefinition,
  MaskFillStyle,
  MaskRole,
  NormalizedRect,
  PixelRect,
  SolidColorVariant,
  UserSettings,
} from "../core/types.js";
import type { ChannelInfo, PageMetadata, PlatformAdapter } from "../platforms/adapter.js";
import { type FrameCaptureOutcome, FrameSampler } from "../platforms/dom/frame-sampler.js";
import { VideoObserver } from "../platforms/dom/video-observer.js";
import {
  type ContentResponse,
  type MaskScope,
  type MaskSummary,
  notifyBackgroundBadge,
  type PageStatus,
  type PopupToContentMessage,
  registerContentMessageHandler,
} from "../platforms/webext/messaging.js";
import {
  deleteChannelPreset,
  getFirstRunToastShown,
  loadCachedChannelRois,
  loadChannelPreset,
  loadSettings,
  markFirstRunToastShown,
  onSyncStorageChanged,
  saveCachedChannelRois,
  saveCanvasProbeDiagnostic,
  saveChannelPreset,
  saveSettings,
  SETTINGS_STORAGE_KEY,
} from "../platforms/webext/storage.js";
import { YouTubeProgressBarShield } from "../platforms/youtube/progress-bar.js";
import { GuessEvalPicker } from "../ui/overlay/guess-picker.js";
import { MaskLayer } from "../ui/overlay/mask-layer.js";
import { PeekController } from "../ui/overlay/peek-controller.js";
import {
  type SelectionCommit,
  type SelectionSaveScope,
  SelectionTool,
} from "../ui/overlay/selection-tool.js";
import { ShadowOverlayHost } from "../ui/overlay/shadow-host.js";
import { FirstRunToast } from "../ui/overlay/toast.js";

const CV_FRAME_MAX_LONG = 480;
const CV_FRAME_MAX_SHORT = 270;
const SNAP_FRAME_MAX_WIDTH = 640;
const SNAP_FRAME_MAX_HEIGHT = 360;
const CV_TICK_INTERVAL_MS = 600; // ~1.67 fps (within 1.5-2 fps / 550-700 ms power budget)
const PAUSED_CONFIRM_DELAY_MS = 260;
const TRANSIENT_RETRY_DELAY_MS = 350;
const MAX_TRANSIENT_CAPTURE_RETRIES = 4;
const SCENE_CHANGE_WAKE_DELTA = 18;
const OUTSIDE_SCENE_MEAN_DELTA = 14;
const OUTSIDE_SCENE_CHANGED_CELLS = 4;
const MULTI_BOARD_DISCOVERY_INTERVAL = 7; // ~4.2 s periodic check for newly appearing 2nd/3rd boards
const REBIND_RETRY_DELAY_MS = 250;
const MAX_REBIND_ATTEMPTS = 16;

type CvTickReason = "timer" | "load" | "seek" | "play" | "wake";

interface TaggedManualMask {
  mask: MaskDefinition;
  rawMaskId: string;
  variantIndex?: number;
  scope: "channel" | "session";
  verificationMode: "verified" | "static";
}

interface AutoMaskStyleOverride {
  id: string;
  rect: NormalizedRect;
  style: MaskFillStyle;
  solidVariant?: SolidColorVariant;
}

interface SelectionHudPreferences {
  role: MaskRole;
  style: MaskFillStyle;
  solidVariant?: SolidColorVariant;
  scope: SelectionSaveScope;
  autoCropDrag: boolean;
}

export interface PlayerControllerOptions {
  /** Optional synchronous predicate to suppress responses from idle/non-visible embed frames. */
  shouldHandlePopupMessage?: (message: PopupToContentMessage, status: PageStatus) => boolean;
}

interface FastRoiBatchItem {
  candidate: EvalRoiCandidate;
  kind: "manual" | "tracked" | "cached" | "bundled";
  manualMaskId?: string;
}

export class PlayerController {
  private adapter: PlatformAdapter;
  private options: PlayerControllerOptions;
  private host = new ShadowOverlayHost();
  private frameSampler: FrameSampler;
  private videoObserver: VideoObserver;
  private maskLayer: MaskLayer;
  private guessPicker: GuessEvalPicker;
  private selectionTool: SelectionTool;
  private peekController: PeekController;
  private toast: FirstRunToast;
  private ytProgressShield: YouTubeProgressBarShield | null = null;

  private settings: UserSettings = { ...DEFAULT_USER_SETTINGS };
  private probeCompleted = false;
  private currentVideoId: string | null = null;
  private currentChannel: ChannelInfo | null = null;
  private currentMetadata: PageMetadata = {
    title: null,
    titleFromDom: false,
    twitchCategory: null,
    embedChannelHint: null,
  };
  private channelPreset: ChannelPreset | null = null;
  private cachedChannelRois: CachedChannelRois | null = null;
  private bundledPreset: ChannelPreset | null = null;
  private sessionMasks: MaskDefinition[] = [];
  private autoMasks: MaskDefinition[] = [];
  private autoMaskStyleOverrides: AutoMaskStyleOverride[] = [];
  private suppressedAutoRects: NormalizedRect[] = [];
  private mutedAutoSlots: Array<{ id: string; rect: NormalizedRect }> = [];
  private tabOverrides = new Map<string, "active" | "paused">();
  private lastSelectionHudPrefs: SelectionHudPreferences | null = null;
  private activation: ActivationDecision;
  private storageNotice: string | null = null;

  private autoTracker = new TemporalEvalTracker({
    lockTicks: 2,
    hideAfterMissedTicks: 2,
    relockTicks: 1,
    rememberHiddenTicks: 90,
  });
  private verifiedManualTracker = new VerifiedManualMaskTracker(2);
  private lastSceneSignature: Uint8Array | null = null;
  private emptyScanStreak = 0;
  private emptySkipCounter = 0;
  private ticksSinceFullDiscovery = 0;
  private transientCaptureRetries = 0;
  private lastCachedRoiSignature = "";
  private lastRenderedMasksSignature = "";

  private navEpoch = 0;
  private isExcluded = false;
  private exclusionReason: "shorts" | "embed" | "unsupported" | null = null;
  private inPip = false;
  private domWaitTimer: number | null = null;
  private rebindTimer: number | null = null;
  private settleResampleTimer: number | null = null;
  private resizeResampleTimer: number | null = null;
  private cvTimer: number | null = null;
  private pausedConfirmTimer: number | null = null;
  private lastSampledRectSize: { w: number; h: number } | null = null;
  private toastAttemptedForVideo = false;
  private clearPopupHighlightCleanup: (() => void) | null = null;

  constructor(adapter: PlatformAdapter, options: PlayerControllerOptions = {}) {
    this.adapter = adapter;
    this.options = options;

    if (adapter.platform === "youtube" && !adapter.isEmbed) {
      this.ytProgressShield = new YouTubeProgressBarShield();
    }

    this.activation = evaluateActivation({
      settings: this.settings,
      context: { platform: adapter.platform },
      hasActiveMasks: false,
      tabOverride: null,
    });

    this.frameSampler = new FrameSampler((status) => {
      this.handleCanvasDegraded(status);
    });

    this.maskLayer = new MaskLayer(this.host.maskContainer, {
      onMaskClick: (mask, cssRect) => {
        this.handleMaskClick(mask, cssRect);
      },
      onMaskHoverChange: (mask, hovering) => {
        this.handleMaskHoverChange(mask, hovering);
      },
    });

    this.guessPicker = new GuessEvalPicker(this.host.guessContainer, {
      onPick: (maskId, guess) => {
        this.handleGuessPick(maskId, guess);
      },
      onClose: () => {
        this.maskLayer.setGuessHighlight(null);
        if (!this.selectionTool.isActive()) {
          this.host.setElevated(false);
        }
      },
    });

    this.selectionTool = new SelectionTool(this.host.selectionContainer, {
      getContentRect: () => this.videoObserver.getContentRect(),
      captureFrame: () =>
        this.captureCurrentVideoFrame(SNAP_FRAME_MAX_WIDTH, SNAP_FRAME_MAX_HEIGHT),
      onCommit: (commit) => {
        void this.handleSelectionCommit(commit);
      },
      onCancel: () => {
        this.host.setSelectionActive(false);
        this.maskLayer.setSelectionModeActive(false);
        this.syncCvLoopState();
      },
    });

    this.peekController = new PeekController({
      getPeekKey: () => this.settings.peekKey,
      getPeekDurationMs: () => this.settings.peekDurationMs,
      getHoverPeekEnabled: () => this.settings.hoverPeekEnabled,
      getHoverPeekDelayMs: () => this.settings.hoverPeekDelayMs,
      isEligible: () =>
        this.activation.active &&
        !this.settings.streamerMode &&
        !this.isExcluded &&
        !this.inPip &&
        !this.selectionTool.isActive() &&
        this.getRenderedMasks().length > 0,
      resolveHotkeyAction: () => this.resolveCurrentHotkeyAction(),
      onGuessHotkey: (maskId) => {
        this.openGuessPickerForMask(maskId);
      },
      onPeekStateChange: (peeking) => {
        this.maskLayer.setPeekingState(peeking);
      },
    });

    this.toast = new FirstRunToast(this.host.toastContainer);

    this.videoObserver = new VideoObserver({
      onGeometryChange: (contentRect) => {
        this.handleGeometryChange(contentRect);
      },
      onVideoReady: () => {
        this.handleVideoReady();
      },
      onVideoSeeked: () => {
        this.handleVideoSeeked();
      },
      onPlaybackStateChange: (playing) => {
        this.handlePlaybackStateChange(playing);
      },
      onPipChange: (inPip) => {
        this.handlePipChange(inPip);
      },
      onContainerReparentNeeded: (video) => {
        this.ensureMountedForVideo(video);
      },
      onDetached: () => {
        this.handleVideoDetached();
      },
      onVideoSwapCandidate: () => {
        this.checkForVideoSwap();
      },
    });
  }

  async init(): Promise<void> {
    this.settings = await loadSettings();
    this.maskLayer.setSettings(this.settings);

    registerContentMessageHandler(
      (msg) => this.handlePopupMessage(msg),
      this.options.shouldHandlePopupMessage
        ? (msg) => this.options.shouldHandlePopupMessage!(msg, this.buildStatus())
        : undefined,
    );

    onSyncStorageChanged((changes) => {
      if (changes[SETTINGS_STORAGE_KEY]) {
        const nextSettings = normalizeUserSettings(changes[SETTINGS_STORAGE_KEY].newValue);
        if (JSON.stringify(nextSettings) !== JSON.stringify(this.settings)) {
          const prevAuto = this.isAutoDetectEffective();
          const prevAutoSetting = this.settings.autoDetectEnabled;
          this.settings = nextSettings;
          if (!prevAutoSetting && this.settings.autoDetectEnabled) {
            this.suppressedAutoRects = [];
            this.mutedAutoSlots = [];
          }
          this.applySettingsChange(prevAuto);
        }
      }

      if (!this.adapter.isEmbed && this.currentChannel) {
        const key = createChannelPresetKey(this.adapter.platform, this.currentChannel.channelId);
        if (changes[key]) {
          this.channelPreset = normalizeChannelPreset(changes[key].newValue);
          this.recomputeActivation(true);
        }
      }
    });

    document.addEventListener("visibilitychange", this.handleVisibilityChange);

    this.adapter.observeNavigation((reason) => {
      if (reason === "start") {
        this.handleNavigationStart();
      } else {
        void this.syncCurrentRoute();
      }
    });

    await this.syncCurrentRoute();
  }

  private setPopupHoverHighlight(maskId: string | null): void {
    this.maskLayer.setPopupHoverHighlight(maskId);
    if (this.clearPopupHighlightCleanup) {
      this.clearPopupHighlightCleanup();
      this.clearPopupHighlightCleanup = null;
    }
    if (maskId !== null) {
      const clear = (): void => {
        this.setPopupHoverHighlight(null);
      };
      window.addEventListener("pointermove", clear, { capture: true, passive: true, once: true });
      window.addEventListener("pointerdown", clear, { capture: true, passive: true, once: true });
      this.clearPopupHighlightCleanup = () => {
        window.removeEventListener("pointermove", clear, { capture: true });
        window.removeEventListener("pointerdown", clear, { capture: true });
      };
    }
  }

  private handleVisibilityChange = (): void => {
    if (document.visibilityState !== "visible") {
      this.setPopupHoverHighlight(null);
      this.stopCvTimers();
      return;
    }
    this.syncCvLoopState("wake");
  };

  private handleCanvasDegraded(status: CanvasProbeStatus): void {
    this.stopCvTimers();
    this.autoTracker.reset();
    this.verifiedManualTracker.reset();
    this.autoMasks = [];
    this.guessPicker.close();
    this.guessPicker.clearGradeOutline();
    if (!this.selectionTool.isActive()) {
      this.host.setElevated(false);
    } else {
      this.selectionTool.setCanvasDegraded(true);
    }
    this.maskLayer.setCanvasDegraded(true);
    if (this.activation.active) {
      this.syncMasksToOverlay(true, false);
    } else {
      this.maskLayer.refreshFills(() => null, true);
    }
    void saveCanvasProbeDiagnostic(status);
  }

  private ensureCanvasProbeRun(): void {
    if (this.probeCompleted) return;
    this.probeCompleted = true;
    const probeStatus = this.frameSampler.runStartupProbe();
    this.maskLayer.setCanvasDegraded(probeStatus !== "ok");
    void saveCanvasProbeDiagnostic(probeStatus);
  }

  private isGuessEvalEffective(): boolean {
    if (!this.settings.guessEvalEnabled) return false;
    this.ensureCanvasProbeRun();
    return !this.frameSampler.isDegraded();
  }

  private getTabOverrideKey(): string {
    return this.currentChannel?.channelId ?? this.currentVideoId ?? "__tab__";
  }

  private getCurrentTabOverride(): "active" | "paused" | null {
    const channelKey = this.currentChannel?.channelId;
    if (channelKey && this.tabOverrides.has(channelKey)) {
      return this.tabOverrides.get(channelKey) ?? null;
    }
    const videoKey = this.currentVideoId;
    if (videoKey && this.tabOverrides.has(videoKey)) {
      return this.tabOverrides.get(videoKey) ?? null;
    }
    return this.tabOverrides.get("__tab__") ?? null;
  }

  private getEffectiveChannelIdHint(): string | null {
    return this.currentChannel?.channelId ?? this.currentMetadata.embedChannelHint ?? null;
  }

  private isAutoDetectEffective(): boolean {
    const modeAllowsAuto =
      this.settings.activationMode !== "manual_only" ||
      this.activation.reason === "channel_rule_allow";
    return (
      this.activation.active &&
      !this.activation.dormant &&
      this.settings.autoDetectEnabled &&
      modeAllowsAuto &&
      !this.isExcluded &&
      !this.inPip &&
      !this.frameSampler.isDegraded() &&
      this.currentVideoId !== null
    );
  }

  private getAllManualMasks(): TaggedManualMask[] {
    const out: TaggedManualMask[] = [];
    const usedIds = new Set<string>();
    const variants = this.channelPreset?.variants ?? [];

    for (let vIdx = 0; vIdx < variants.length; vIdx++) {
      const variant = variants[vIdx]!;
      for (const mask of variant.masks) {
        let runtimeId = mask.id;
        if (vIdx > 0 && usedIds.has(runtimeId)) {
          runtimeId = `${variant.id}::${mask.id}`;
        }
        let suffix = 2;
        while (usedIds.has(runtimeId)) {
          runtimeId = `${variant.id}::${mask.id}_${suffix++}`;
        }
        usedIds.add(runtimeId);
        const runtimeMask = runtimeId === mask.id ? mask : { ...mask, id: runtimeId };
        out.push({
          mask: runtimeMask,
          rawMaskId: mask.id,
          variantIndex: vIdx,
          scope: "channel",
          verificationMode: resolveMaskVerificationMode(mask, variant),
        });
      }
    }

    for (const mask of this.sessionMasks) {
      out.push({
        mask,
        rawMaskId: mask.id,
        scope: "session",
        verificationMode: resolveMaskVerificationMode(mask, null),
      });
    }
    return out;
  }

  private findAutoMaskStyleOverride(
    mask: Pick<MaskDefinition, "id" | "rect">,
  ): AutoMaskStyleOverride | undefined {
    return this.autoMaskStyleOverrides.find(
      (slot) => slot.id === mask.id || rectsOverlapForMaskDedupe(mask.rect, slot.rect),
    );
  }

  private upsertAutoMaskStyleOverride(
    mask: Pick<MaskDefinition, "id" | "rect">,
    style: MaskFillStyle,
    solidVariant?: SolidColorVariant,
  ): void {
    const nextSlot: AutoMaskStyleOverride = {
      id: mask.id,
      rect: mask.rect,
      style,
      ...(style === "solid" && solidVariant ? { solidVariant } : {}),
    };
    this.autoMaskStyleOverrides = [
      ...this.autoMaskStyleOverrides.filter(
        (slot) => slot.id !== mask.id && !rectsOverlapForMaskDedupe(mask.rect, slot.rect),
      ),
      nextSlot,
    ];
  }

  private isAutoMaskMuted(mask: Pick<MaskDefinition, "id" | "rect">): boolean {
    return this.mutedAutoSlots.some(
      (slot) => slot.id === mask.id || rectsOverlapForMaskDedupe(mask.rect, slot.rect),
    );
  }

  private selectVisibleManualMasks(
    manual: readonly TaggedManualMask[],
    verifiedVisibleIds?: ReadonlySet<string>,
  ): MaskDefinition[] {
    if (!this.isAutoDetectEffective()) {
      // Degraded canvas, Auto-Detect off, or Manual Only: render non-hidden session & primary-variant masks.
      const hasPrimaryChannelMasks = manual.some(
        (entry) => entry.scope === "channel" && entry.variantIndex === 0,
      );
      return manual
        .filter((entry) => {
          if (entry.mask.hidden) return false;
          if (entry.scope === "session") return true;
          if (entry.variantIndex === 0) return true;
          return !hasPrimaryChannelMasks;
        })
        .map((entry) => entry.mask);
    }

    const isVerifiedVisible = (id: string): boolean =>
      verifiedVisibleIds ? verifiedVisibleIds.has(id) : this.verifiedManualTracker.isVisible(id);

    const activeVariantIndices = new Set<number>();
    for (const entry of manual) {
      if (
        entry.verificationMode === "verified" &&
        !entry.mask.hidden &&
        entry.variantIndex !== undefined &&
        isVerifiedVisible(entry.mask.id)
      ) {
        activeVariantIndices.add(entry.variantIndex);
      }
    }

    const visible: MaskDefinition[] = [];
    for (const entry of manual) {
      if (entry.mask.hidden) continue;
      if (entry.verificationMode === "verified") {
        if (isVerifiedVisible(entry.mask.id)) {
          visible.push(entry.mask);
        }
      } else if (
        entry.scope === "session" ||
        entry.variantIndex === 0 ||
        (entry.variantIndex !== undefined && activeVariantIndices.has(entry.variantIndex))
      ) {
        visible.push(entry.mask);
      }
    }
    return visible;
  }

  private getVisibleManualMasks(): MaskDefinition[] {
    return this.selectVisibleManualMasks(this.getAllManualMasks());
  }

  private getTrackedAutoMasks(allManualMasks: readonly MaskDefinition[]): MaskDefinition[] {
    if (!this.isAutoDetectEffective() || this.autoMasks.length === 0) {
      return [];
    }
    return filterOverlappingAutoMasks(
      allManualMasks,
      this.autoMasks,
      this.suppressedAutoRects,
    );
  }

  private getVisibleAutoMasks(allManualMasks: readonly MaskDefinition[]): MaskDefinition[] {
    return this.getTrackedAutoMasks(allManualMasks).filter((mask) => !this.isAutoMaskMuted(mask));
  }

  private getRenderedMasks(): MaskDefinition[] {
    const manualEntries = this.getAllManualMasks();
    const allManual = manualEntries.map((entry) => entry.mask);
    const visibleManual = this.selectVisibleManualMasks(manualEntries);
    const visibleAuto = this.getVisibleAutoMasks(allManual);
    if (visibleAuto.length === 0) return visibleManual;
    return [...visibleManual, ...visibleAuto];
  }

  private hasAnyStoredOrActiveMasks(): boolean {
    if (this.channelPreset?.variants.some((variant) => variant.masks.length > 0)) return true;
    if (this.sessionMasks.length > 0) return true;
    return this.autoMasks.length > 0;
  }

  private buildMaskSummaries(): MaskSummary[] {
    const summaries: MaskSummary[] = [];
    const manual = this.getAllManualMasks();
    for (const item of manual) {
      summaries.push({
        id: item.mask.id,
        role: item.mask.role,
        style: item.mask.style,
        solidVariant: item.mask.solidVariant,
        scope: item.scope,
        verificationMode: item.verificationMode,
        label: item.mask.label,
        hidden: Boolean(item.mask.hidden),
      });
    }

    const allManualMasks = manual.map((entry) => entry.mask);
    const trackedAuto = this.getTrackedAutoMasks(allManualMasks);
    for (const mask of trackedAuto) {
      summaries.push({
        id: mask.id,
        role: mask.role,
        style: mask.style,
        solidVariant: mask.solidVariant,
        scope: "auto",
        verificationMode: "verified",
        label: mask.label,
        hidden: this.isAutoMaskMuted(mask),
      });
    }

    return summaries;
  }

  private captureCurrentVideoFrame(
    maxWidth = SNAP_FRAME_MAX_WIDTH,
    maxHeight = SNAP_FRAME_MAX_HEIGHT,
  ): FrameBuffer | null {
    this.ensureCanvasProbeRun();
    const video = this.videoObserver.getVideo();
    if (!video) return null;
    return this.frameSampler.captureVideoFrame(video, maxWidth, maxHeight);
  }

  private captureCvVideoFrame(video: HTMLVideoElement): FrameBuffer | null {
    return this.captureCvVideoFrameWithStatus(video).buffer;
  }

  private captureCvVideoFrameWithStatus(video: HTMLVideoElement): FrameCaptureOutcome {
    this.ensureCanvasProbeRun();
    return this.frameSampler.captureVideoFrameBoundedWithStatus(
      video,
      CV_FRAME_MAX_LONG,
      CV_FRAME_MAX_SHORT,
    );
  }

  private applySettingsChange(wasAutoDetectEffective = false): void {
    this.maskLayer.setSettings(this.settings);

    if (this.settings.streamerMode) {
      this.guessPicker.close();
      this.guessPicker.clearGradeOutline();
      this.peekController.reset();
      this.toast.hide();
      if (!this.selectionTool.isActive()) {
        this.host.setElevated(false);
      }
    }

    const currentRule =
      !this.adapter.isEmbed && this.currentChannel
        ? getChannelRule(
            this.settings.channelRules,
            this.adapter.platform,
            this.currentChannel.channelId,
          )
        : null;
    const allowCv =
      this.settings.autoDetectEnabled &&
      currentRule !== "block" &&
      (this.settings.activationMode !== "manual_only" || currentRule === "allow");

    if (!allowCv) {
      this.stopCvTimers();
      this.autoTracker.reset();
      this.autoMasks = [];
    } else if (this.autoMasks.length > 0) {
      this.refreshAutoMaskStylesFromSettings();
    }

    const triggerCvWake = !wasAutoDetectEffective && allowCv;
    this.recomputeActivation(true, triggerCvWake);
  }

  private refreshAutoMaskStylesFromSettings(): void {
    const defaultStyle = sanitizeMaskStyle("eval", this.settings.defaultMaskStyle);
    this.autoMasks = this.autoMasks.map((mask) => {
      const override = this.findAutoMaskStyleOverride(mask);
      const style = sanitizeMaskStyle("eval", override?.style ?? defaultStyle);
      const next: MaskDefinition = {
        ...mask,
        style,
      };
      if (style === "solid") {
        next.solidVariant = override?.solidVariant ?? this.settings.defaultSolidVariant;
      } else {
        delete next.solidVariant;
      }
      return next;
    });
  }

  private buildMatchContext(): PageMatchContext {
    const channelId = this.getEffectiveChannelIdHint();
    return {
      platform: this.adapter.platform,
      twitchCategory: this.currentMetadata.twitchCategory,
      title: this.currentMetadata.title,
      channelDisplayName: this.currentChannel?.displayName ?? null,
      channelId,
      hasSavedPreset:
        !this.adapter.isEmbed &&
        Boolean(this.channelPreset?.variants.some((variant) => variant.masks.length > 0)),
      hasBundledPreset:
        this.bundledPreset !== null || hasBundledChannelPreset(this.adapter.platform, channelId),
      hasCachedDetection: !this.adapter.isEmbed && (this.cachedChannelRois?.rois.length ?? 0) > 0,
    };
  }

  private recomputeActivation(forceResample = false, triggerCvWake = false): void {
    const prevActive = this.activation.active;

    this.activation = evaluateActivation({
      settings: this.settings,
      context: this.buildMatchContext(),
      hasActiveMasks: this.hasAnyStoredOrActiveMasks(),
      tabOverride: this.getCurrentTabOverride(),
    });

    this.updateProgressBarShield();

    if (!this.activation.active || this.isExcluded || !this.currentVideoId) {
      // Dormant or paused: tear down overlay, CV timers, and canvas resources cleanly.
      this.stopCvTimers();
      this.clearRebindTimer();
      if (prevActive || this.host.isMounted()) {
        this.suspendActiveOverlay();
      }
      void notifyBackgroundBadge(0);
      return;
    }

    // Active: mount overlay lazily (or recover from a swapped/detached <video>).
    const adapterVideo = this.adapter.getVideoElement();
    const observedVideo = this.videoObserver.getVideo();
    const video =
      adapterVideo && adapterVideo.isConnected ? adapterVideo : observedVideo;
    if (video && video.isConnected) {
      this.ensureMountedForVideo(video);
    }

    this.syncMasksToOverlay(forceResample || !prevActive, false);
    this.syncCvLoopState(!prevActive || triggerCvWake ? "wake" : undefined);
  }

  private updateProgressBarShield(): void {
    if (!this.ytProgressShield) return;
    const shouldHide =
      this.settings.hideYoutubeProgressBar &&
      this.activation.active &&
      !this.isExcluded &&
      this.currentVideoId !== null;
    this.ytProgressShield.setEnabled(shouldHide);
  }

  private suspendActiveOverlay(): void {
    this.stopCvTimers();
    this.clearRebindTimer();
    this.clearResampleTimers();
    this.selectionTool.stop();
    this.guessPicker.close();
    this.guessPicker.clearGradeOutline();
    this.host.setElevated(false);
    this.setPopupHoverHighlight(null);
    this.maskLayer.setSelectionModeActive(false);
    this.peekController.reset();
    this.toast.hide();
    this.autoTracker.reset();
    this.verifiedManualTracker.reset();
    this.autoMasks = [];
    this.lastRenderedMasksSignature = "";
    this.maskLayer.setMasks([], { animateExit: false });
    this.maskLayer.invalidateFillCache();
    this.videoObserver.detach();
    this.maskLayer.attachProximityHost(null);
    this.host.unmount();
    this.inPip = false;
  }

  private handleVideoDetached(): void {
    this.stopCvTimers();
    this.lastSampledRectSize = null;
    this.maskLayer.attachProximityHost(null);
    if (!this.host.isMounted()) {
      this.host.unmount();
    }
    if (!this.activation.active || this.isExcluded || !this.currentVideoId) {
      return;
    }
    this.schedulePlayerRebind(this.navEpoch, 0);
  }

  private checkForVideoSwap(): void {
    if (!this.activation.active || this.isExcluded || !this.currentVideoId) {
      return;
    }
    const observed = this.videoObserver.getVideo();
    const current = this.adapter.getVideoElement();
    if (!current || !current.isConnected) {
      if (!observed) {
        this.schedulePlayerRebind(this.navEpoch, 0);
      }
      return;
    }
    if (observed !== current || !this.host.isMounted()) {
      this.ensureMountedForVideo(current);
      this.syncMasksToOverlay(true, false);
      this.syncCvLoopState("wake");
    }
  }

  private schedulePlayerRebind(epoch: number, attempt: number): void {
    if (epoch !== this.navEpoch || this.isExcluded || !this.activation.active || !this.currentVideoId) {
      this.clearRebindTimer();
      return;
    }
    if (attempt > MAX_REBIND_ATTEMPTS) {
      this.clearRebindTimer();
      return;
    }

    const candidate = this.adapter.getVideoElement();
    if (candidate && candidate.isConnected) {
      const container = this.adapter.getOverlayContainer(candidate);
      if (container && container.isConnected) {
        this.clearRebindTimer();
        this.ensureMountedForVideo(candidate);
        this.syncMasksToOverlay(true, false);
        this.syncCvLoopState("wake");
        return;
      }
    }

    this.clearRebindTimer();
    this.rebindTimer = window.setTimeout(() => {
      this.rebindTimer = null;
      this.schedulePlayerRebind(epoch, attempt + 1);
    }, REBIND_RETRY_DELAY_MS);
  }

  private handleNavigationStart(): void {
    const nextUrl = new URL(window.location.href);
    const nextVideoId = this.adapter.getVideoId(nextUrl);
    const nextExcluded = this.adapter.isExcludedUrl(nextUrl);

    if (nextExcluded || nextVideoId !== this.currentVideoId) {
      this.navEpoch += 1;
      this.clearRouteState();
    }

    if (!nextExcluded) {
      void this.syncCurrentRoute();
    } else {
      this.isExcluded = true;
      this.exclusionReason = this.adapter.getExclusionReason?.(nextUrl) ?? "unsupported";
      this.currentVideoId = null;
      this.updateProgressBarShield();
      this.suspendActiveOverlay();
      void notifyBackgroundBadge(0);
    }
  }

  private clearRouteState(): void {
    this.clearAllTimers();
    this.selectionTool.stop();
    this.guessPicker.close();
    this.guessPicker.clearGradeOutline();
    this.host.setElevated(false);
    this.setPopupHoverHighlight(null);
    this.maskLayer.setSelectionModeActive(false);
    this.peekController.reset();
    this.toast.hide();

    this.currentChannel = null;
    this.currentMetadata = {
      title: null,
      titleFromDom: false,
      twitchCategory: null,
      embedChannelHint: null,
    };
    this.channelPreset = null;
    this.cachedChannelRois = null;
    this.bundledPreset = null;
    this.sessionMasks = [];
    this.autoMasks = [];
    this.autoMaskStyleOverrides = [];
    this.suppressedAutoRects = [];
    this.mutedAutoSlots = [];
    this.storageNotice = null;
    this.autoTracker.reset();
    this.verifiedManualTracker.reset();
    this.lastSceneSignature = null;
    this.emptyScanStreak = 0;
    this.emptySkipCounter = 0;
    this.ticksSinceFullDiscovery = 0;
    this.transientCaptureRetries = 0;
    this.lastCachedRoiSignature = "";
    this.lastRenderedMasksSignature = "";
    this.lastSampledRectSize = null;
    this.toastAttemptedForVideo = false;

    if (this.frameSampler.resetStreamTaint()) {
      this.maskLayer.setCanvasDegraded(false);
    }

    this.maskLayer.setMasks([], { animateExit: false });
    this.maskLayer.invalidateFillCache();
    this.ytProgressShield?.setEnabled(false);
    void notifyBackgroundBadge(0);
  }

  private async syncCurrentRoute(): Promise<void> {
    const url = new URL(window.location.href);
    this.isExcluded = this.adapter.isExcludedUrl(url);
    this.exclusionReason =
      this.adapter.getExclusionReason?.(url) ?? (this.isExcluded ? "unsupported" : null);

    if (this.isExcluded) {
      this.currentVideoId = null;
      this.clearRouteState();
      this.suspendActiveOverlay();
      return;
    }

    const videoId = this.adapter.getVideoId(url);
    if (!videoId) {
      this.currentVideoId = null;
      this.clearRouteState();
      this.suspendActiveOverlay();
      return;
    }

    const isNewVideo = videoId !== this.currentVideoId;
    if (isNewVideo) {
      this.navEpoch += 1;
      this.currentVideoId = videoId;
      this.clearRouteState();
    }

    const epoch = this.navEpoch;
    this.pollForVideoAndMetadata(epoch, videoId, 0);
  }

  private pollForVideoAndMetadata(epoch: number, videoId: string, attempt: number): void {
    if (epoch !== this.navEpoch || this.isExcluded) return;

    const metadata = this.adapter.getPageMetadata(videoId);
    let metadataChanged = false;
    if (
      metadata.title !== this.currentMetadata.title ||
      metadata.titleFromDom !== this.currentMetadata.titleFromDom ||
      metadata.twitchCategory !== this.currentMetadata.twitchCategory ||
      metadata.embedChannelHint !== this.currentMetadata.embedChannelHint
    ) {
      this.currentMetadata = metadata;
      metadataChanged = true;
      if (this.adapter.isEmbed && metadata.embedChannelHint) {
        this.bundledPreset = findBundledChannelPreset(
          this.adapter.platform,
          metadata.embedChannelHint,
        );
      }
    }

    const channel = this.adapter.isEmbed ? null : this.adapter.getChannelInfo(videoId);
    let channelChanged = false;
    if (channel && channel.channelId !== this.currentChannel?.channelId) {
      this.currentChannel = channel;
      this.bundledPreset = findBundledChannelPreset(this.adapter.platform, channel.channelId);
      channelChanged = true;
      void this.loadPresetAndCacheForChannel(epoch, channel.channelId);
    } else if (
      channel &&
      this.currentChannel &&
      channel.displayName &&
      !this.currentChannel.displayName
    ) {
      this.currentChannel = channel;
      metadataChanged = true;
    }

    if (metadataChanged || channelChanged || attempt === 0) {
      this.recomputeActivation(false);
    }

    const video = this.adapter.getVideoElement();
    if (video && video.isConnected && this.activation.active) {
      this.ensureMountedForVideo(video);
      this.syncCvLoopState(attempt === 0 ? "load" : undefined);
    }

    const needsChannel = !this.adapter.isEmbed && !this.currentChannel;
    const needsTwitchCategory =
      !this.adapter.isEmbed &&
      this.adapter.platform === "twitch" &&
      !this.currentMetadata.twitchCategory;
    // Do not let early document.title fallbacks terminate SPA polling while live h1 is still hydrating.
    const needsTitle =
      !this.currentMetadata.title ||
      (!this.adapter.isEmbed && this.currentMetadata.titleFromDom === false && attempt < 15);

    const maxAttempts = this.adapter.isEmbed ? 12 : 35;
    if ((!video || needsChannel || needsTwitchCategory || needsTitle) && attempt < maxAttempts) {
      this.clearDomWaitTimer();
      const delayMs = attempt < 10 ? 180 : 350;
      this.domWaitTimer = window.setTimeout(() => {
        this.domWaitTimer = null;
        this.pollForVideoAndMetadata(epoch, videoId, attempt + 1);
      }, delayMs);
    }
  }

  private ensureMountedForVideo(video: HTMLVideoElement): void {
    if (!video.isConnected) return;
    const container = this.adapter.getOverlayContainer(video);
    if (!container || !container.isConnected) return;

    this.host.mount(container);
    this.host.setVisible(!this.inPip);
    this.maskLayer.attachProximityHost(container);

    if (this.videoObserver.getVideo() !== video) {
      this.videoObserver.attach(video, container);
    } else if (this.videoObserver.getContainer() !== container) {
      this.videoObserver.updateContainer(container);
    }
  }

  private async loadPresetAndCacheForChannel(epoch: number, channelId: string): Promise<void> {
    const [preset, cachedRois] = await Promise.all([
      loadChannelPreset(this.adapter.platform, channelId),
      loadCachedChannelRois(this.adapter.platform, channelId),
    ]);
    if (epoch !== this.navEpoch) return;

    this.channelPreset = preset;
    this.cachedChannelRois = cachedRois;
    this.recomputeActivation(true);
    this.syncCvLoopState("load");
  }

  private syncCvLoopState(triggerImmediate?: CvTickReason): void {
    if (!this.isAutoDetectEffective() || document.visibilityState !== "visible") {
      this.stopCvTimers();
      return;
    }

    if (this.selectionTool.isActive()) {
      this.stopCvTimers();
      return;
    }

    const video = this.videoObserver.getVideo() ?? this.adapter.getVideoElement();
    if (!video) {
      this.stopCvTimers();
      return;
    }

    // Run startup anti-fingerprinting probe once per player session BEFORE starting CV loop.
    this.ensureCanvasProbeRun();
    if (this.frameSampler.isDegraded()) {
      this.stopCvTimers();
      return;
    }

    if (triggerImmediate && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
      this.runCvTick(triggerImmediate);
    }

    const isPlaying = !video.paused && !video.ended && video.readyState >= 2;
    if (isPlaying && !this.frameSampler.isDegraded()) {
      this.clearPausedConfirmTimer();
      if (this.cvTimer === null) {
        this.cvTimer = window.setInterval(() => {
          this.runCvTick("timer");
        }, CV_TICK_INTERVAL_MS);
      }
    } else {
      this.clearCvInterval();
    }
  }

  private runCvTick(reason: CvTickReason): void {
    if (
      !this.isAutoDetectEffective() ||
      document.visibilityState !== "visible" ||
      this.selectionTool.isActive()
    ) {
      this.stopCvTimers();
      return;
    }

    const observedVideo = this.videoObserver.getVideo();
    const adapterVideo = this.adapter.getVideoElement();
    const video = adapterVideo && adapterVideo.isConnected ? adapterVideo : observedVideo;
    if (!video || !video.isConnected || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
      if (!video) {
        this.handleVideoDetached();
      }
      return;
    }

    if (video !== observedVideo || !this.host.isMounted()) {
      this.ensureMountedForVideo(video);
    }

    this.ensureCanvasProbeRun();
    if (this.frameSampler.isDegraded()) {
      this.stopCvTimers();
      return;
    }

    const capture = this.captureCvVideoFrameWithStatus(video);
    if (capture.status !== "ok") {
      if (
        capture.status === "not-ready" &&
        !this.frameSampler.isDegraded() &&
        this.cvTimer === null &&
        this.pausedConfirmTimer === null &&
        this.transientCaptureRetries < MAX_TRANSIENT_CAPTURE_RETRIES
      ) {
        this.transientCaptureRetries += 1;
        const epoch = this.navEpoch;
        this.pausedConfirmTimer = window.setTimeout(() => {
          this.pausedConfirmTimer = null;
          if (epoch === this.navEpoch) {
            this.runCvTick("wake");
          }
        }, TRANSIENT_RETRY_DELAY_MS);
      }
      return;
    }
    this.transientCaptureRetries = 0;
    const frame = capture.buffer;

    const frameAspect = frame.width / frame.height;
    const prevSceneSig = this.lastSceneSignature;
    const sceneSig = computeSceneSignature(frame);
    const sceneDelta = computeSceneDelta(prevSceneSig, sceneSig);
    this.lastSceneSignature = sceneSig;

    const largeSceneChange = sceneDelta >= SCENE_CHANGE_WAKE_DELTA;
    const isSeek = reason === "seek";
    const isImmediateTrigger = reason !== "timer" || largeSceneChange;

    if (isImmediateTrigger) {
      this.emptyScanStreak = 0;
      this.emptySkipCounter = 0;
    }

    // Priority 1/2/3 candidate ROI batch (single shared GrayFrame extraction, ~1-2 ms total).
    const manualEntries = this.getAllManualMasks();
    const allManualMasks = manualEntries.map((e) => e.mask);
    const staticManualMasks = manualEntries
      .filter((e) => e.verificationMode === "static")
      .map((e) => e.mask);
    const verifiedManualEntries = manualEntries.filter((e) => e.verificationMode === "verified");

    const batchItems = this.buildFastPathRoiBatch(
      verifiedManualEntries,
      staticManualMasks,
      frameAspect,
    );
    const batchResults =
      batchItems.length > 0
        ? verifyEvalRois(
            frame,
            batchItems.map((item) => item.candidate),
          )
        : [];

    // 1. Update Tier 1 user-saved verified manual masks with camera-cut hysteresis.
    const verifiedManualIds = new Set<string>();
    const verifiedManualTrackedIds = verifiedManualEntries.map((e) => e.mask.id);
    for (let i = 0; i < batchItems.length; i++) {
      const item = batchItems[i]!;
      if (item.kind !== "manual" || !item.manualMaskId) continue;
      if (batchResults[i]?.present) {
        verifiedManualIds.add(item.manualMaskId);
      }
    }

    const visibleVerifiedManualIds = this.verifiedManualTracker.update(
      verifiedManualTrackedIds,
      verifiedManualIds,
      { immediateHide: isSeek },
    );

    const visibleManualMasks = this.selectVisibleManualMasks(
      manualEntries,
      visibleVerifiedManualIds,
    );

    // 2. Collect Tier 2 (cached + active/hidden tracks) & Tier 3 (bundled) fast-path hits.
    const fastAutoDetections: TemporalDetectionInput[] = [];

    for (let i = 0; i < batchItems.length; i++) {
      const item = batchItems[i]!;
      if (item.kind === "manual") continue;
      const res = batchResults[i];
      if (!res?.present || !res.refinedRect || !res.boardSide || !res.kind) continue;

      // Never emit an auto hit overlapping any manual mask (visible or hidden) or cleared rect.
      if (
        allManualMasks.some((m) => rectsOverlapForMaskDedupe(res.refinedRect!, m.rect)) ||
        this.suppressedAutoRects.some((r) => rectsOverlapForMaskDedupe(res.refinedRect!, r))
      ) {
        continue;
      }

      // Deduplicate against earlier higher-priority fast-path hits on the same tick.
      if (
        fastAutoDetections.some((d) => rectsOverlapForMaskDedupe(res.refinedRect!, d.rect))
      ) {
        continue;
      }

      fastAutoDetections.push({
        rect: res.refinedRect,
        confidence: res.confidence,
        boardSide: res.boardSide,
        kind: res.kind,
        trusted: item.kind === "cached" || item.kind === "bundled",
      });
    }

    const fastPathConfirmed = verifiedManualIds.size > 0 || fastAutoDetections.length > 0;

    let trackerSnapshot = this.autoTracker.getSnapshot();
    if (fastPathConfirmed) {
      this.emptyScanStreak = 0;
      this.emptySkipCounter = 0;
      this.ticksSinceFullDiscovery += 1;

      // Measure scene changes strictly outside already-locked eval masks so a newly appearing
      // 2nd/3rd board (e.g. tournament LIVE BOARD pop-in) wakes full-frame discovery promptly.
      const lockedMaskRects: NormalizedRect[] = [
        ...allManualMasks.map((m) => m.rect),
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
        outsideSceneChange ||
        this.ticksSinceFullDiscovery >= MULTI_BOARD_DISCOVERY_INTERVAL;

      let combinedDetections: TemporalDetectionInput[] = fastAutoDetections;
      if (shouldProbeExtraBoards) {
        this.ticksSinceFullDiscovery = 0;
        const extraDiscovered = detectEvalBars(frame).filter(
          (det) =>
            !allManualMasks.some((m) => rectsOverlapForMaskDedupe(det.rect, m.rect)) &&
            !this.suppressedAutoRects.some((r) => rectsOverlapForMaskDedupe(det.rect, r)) &&
            !fastAutoDetections.some((d) => rectsOverlapForMaskDedupe(det.rect, d.rect)),
        );
        if (extraDiscovered.length > 0) {
          combinedDetections = [...fastAutoDetections, ...extraDiscovered];
        }
      }

      trackerSnapshot = this.autoTracker.update(combinedDetections, {
        immediateHide: isSeek,
      });
    } else {
      // No candidate ROI verified -> full-frame discovery fallback (throttled on prolonged non-board scenes).
      const hasLockedOrPending =
        trackerSnapshot.activeBars.length > 0 ||
        trackerSnapshot.candidateCount > 0 ||
        visibleVerifiedManualIds.size > 0;

      const skipLimit =
        !isImmediateTrigger && !hasLockedOrPending
          ? this.emptyScanStreak >= 16
            ? 3
            : this.emptyScanStreak >= 6
              ? 1
              : 0
          : 0;

      if (skipLimit > 0 && this.emptySkipCounter < skipLimit) {
        this.emptySkipCounter += 1;
        return;
      }
      this.emptySkipCounter = 0;
      this.ticksSinceFullDiscovery = 0;

      const discovered = detectEvalBars(frame).filter(
        (det) =>
          !allManualMasks.some((m) => rectsOverlapForMaskDedupe(det.rect, m.rect)) &&
          !this.suppressedAutoRects.some((r) => rectsOverlapForMaskDedupe(det.rect, r)),
      );

      trackerSnapshot = this.autoTracker.update(discovered, {
        immediateLock: false,
        immediateHide: isSeek,
      });

      if (discovered.length > 0) {
        this.emptyScanStreak = 0;
      } else {
        this.emptyScanStreak += 1;
      }
    }

    // 3. Build active auto-detected MaskDefinitions from locked tracks (keeping muted slots tracked for 1-click restore).
    const nextAutoMasks = this.materializeAutoMasks(trackerSnapshot.activeBars);
    this.autoMasks = filterOverlappingAutoMasks(
      allManualMasks,
      nextAutoMasks,
      this.suppressedAutoRects,
    );
    const renderedAutoMasks = this.autoMasks.filter((m) => !this.isAutoMaskMuted(m));

    // 4. Persist newly locked auto-detected ROIs into storage.local (skipped on embeds).
    if (!this.adapter.isEmbed && this.currentChannel && trackerSnapshot.activeBars.length > 0) {
      void this.persistLockedRoisIfChanged(trackerSnapshot.activeBars, frameAspect);
    }

    // 5. Sync overlay cleanly with smooth camera-cut fade-out & lazy rim sampling only on new/re-locked masks.
    const renderedMasks = [...visibleManualMasks, ...renderedAutoMasks];
    const signature = this.computeMasksSignature(renderedMasks);
    if (signature !== this.lastRenderedMasksSignature) {
      this.lastRenderedMasksSignature = signature;
      this.maskLayer.setMasks(renderedMasks, { animateExit: true });
      this.maskLayer.updateContentRect(this.videoObserver.getContentRect());

      if (renderedMasks.length > 0 && !this.inPip) {
        this.maskLayer.refreshFills(
          () => this.captureCurrentVideoFrame(SNAP_FRAME_MAX_WIDTH, SNAP_FRAME_MAX_HEIGHT) ?? frame,
          false,
        );
        void this.maybeShowFirstRunToast();
      } else {
        this.peekController.reset();
        this.guessPicker.close();
      }

      void notifyBackgroundBadge(renderedMasks.length);
    } else if (renderedMasks.length > 0 && !this.inPip) {
      this.maskLayer.refreshStaleRimFills(
        frame,
        () => this.captureCurrentVideoFrame(SNAP_FRAME_MAX_WIDTH, SNAP_FRAME_MAX_HEIGHT),
        { force: largeSceneChange, minLuminanceDelta: 14 },
      );
    }

    // 6. If paused on a newly discovered candidate during load/seek, schedule one confirmation tick so paused videos still mask promptly without ongoing idle polling.
    if (
      video.paused &&
      !video.ended &&
      trackerSnapshot.candidateCount > 0 &&
      this.pausedConfirmTimer === null &&
      this.cvTimer === null
    ) {
      const epoch = this.navEpoch;
      this.pausedConfirmTimer = window.setTimeout(() => {
        this.pausedConfirmTimer = null;
        if (epoch === this.navEpoch) {
          this.runCvTick("wake");
        }
      }, PAUSED_CONFIRM_DELAY_MS);
    }
  }

  private buildFastPathRoiBatch(
    verifiedManualEntries: readonly TaggedManualMask[],
    staticManualMasks: readonly MaskDefinition[],
    frameAspect: number,
  ): FastRoiBatchItem[] {
    const items: FastRoiBatchItem[] = [];
    const autoCandidates: Array<{ rect: NormalizedRect; boardSide?: "left" | "right" }> = [];

    // Priority 1: User-saved verified eval masks.
    for (const entry of verifiedManualEntries) {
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
      if (staticManualMasks.some((m) => rectsOverlapForMaskDedupe(rect, m.rect))) return;
      if (
        verifiedManualEntries.some((m) =>
          rectsOverlapForMaskDedupe(rect, m.mask.rect, 0.55, 0.75),
        )
      ) {
        return;
      }
      if (this.suppressedAutoRects.some((r) => rectsOverlapForMaskDedupe(rect, r))) return;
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
    if (this.cachedChannelRois && this.cachedChannelRois.rois.length > 0) {
      const sortedCached = this.cachedChannelRois.rois.slice().sort((a, b) => {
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
    if (this.bundledPreset && this.bundledPreset.variants.length > 0) {
      const sortedVariants = this.bundledPreset.variants.slice().sort((a, b) => {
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

  private materializeAutoMasks(bars: readonly TrackedEvalBar[]): MaskDefinition[] {
    const defaultStyle = sanitizeMaskStyle("eval", this.settings.defaultMaskStyle);
    return bars.map((bar) => {
      const id = `auto:${bar.id}`;
      const override = this.findAutoMaskStyleOverride({ id, rect: bar.rect });
      const style = sanitizeMaskStyle("eval", override?.style ?? defaultStyle);
      const mask: MaskDefinition = {
        id,
        rect: bar.rect,
        role: "eval",
        style,
        boardSide: bar.boardSide,
        verificationMode: "verified",
      };
      if (style === "solid") {
        mask.solidVariant = override?.solidVariant ?? this.settings.defaultSolidVariant;
      }
      return mask;
    });
  }

  private async persistLockedRoisIfChanged(
    bars: readonly TrackedEvalBar[],
    frameAspect: number,
  ): Promise<void> {
    if (this.adapter.isEmbed || !this.currentChannel || bars.length === 0) return;

    const sig = bars
      .map((b) => `${b.boardSide}:${b.rect.x},${b.rect.y},${b.rect.w},${b.rect.h}`)
      .sort()
      .join("|");
    if (sig === this.lastCachedRoiSignature) return;

    const hasFreshLock = bars.some((b) => b.lockedTicks <= 2);
    if (!hasFreshLock && this.lastCachedRoiSignature.length > 0) return;

    this.lastCachedRoiSignature = sig;
    const now = Date.now();
    const entries: CachedRoiEntry[] = bars.map((bar) => ({
      rect: bar.rect,
      boardSide: bar.boardSide,
      aspectRatio: round4(frameAspect),
      lastVerifiedAt: now,
    }));

    const epoch = this.navEpoch;
    const saved = await saveCachedChannelRois(
      this.adapter.platform,
      this.currentChannel.channelId,
      entries,
    );
    if (epoch === this.navEpoch && saved) {
      this.cachedChannelRois = saved;
    }
  }

  private computeMasksSignature(masks: readonly MaskDefinition[]): string {
    return masks
      .map(
        (m) =>
          `${m.id}:${m.role}:${m.style}:${m.solidVariant ?? ""}:${m.boardSide ?? ""}:${m.rect.x},${m.rect.y},${m.rect.w},${m.rect.h}`,
      )
      .join(";");
  }

  private syncMasksToOverlay(forceResample: boolean, animateExit = false): void {
    if (!this.activation.active) {
      this.lastRenderedMasksSignature = "";
      this.maskLayer.setMasks([], { animateExit: false });
      void notifyBackgroundBadge(0);
      return;
    }

    const masks = this.getRenderedMasks();
    this.lastRenderedMasksSignature = this.computeMasksSignature(masks);
    this.maskLayer.setMasks(masks, { animateExit });
    this.maskLayer.updateContentRect(this.videoObserver.getContentRect());

    if (masks.length > 0 && !this.inPip) {
      if (masks.some((m) => m.style === "sampled")) {
        this.ensureCanvasProbeRun();
      }
      this.maskLayer.refreshFills(() => this.captureCurrentVideoFrame(), forceResample);
      this.scheduleSettleResample();
      void this.maybeShowFirstRunToast();
    } else {
      this.peekController.reset();
      this.guessPicker.close();
    }

    void notifyBackgroundBadge(masks.length);
  }

  private handleMaskClick(mask: MaskDefinition, cssRect: PixelRect | null): void {
    if (!this.activation.active || this.settings.streamerMode) return;

    if (
      this.isGuessEvalEffective() &&
      mask.role === "eval" &&
      !this.peekController.isMaskPeeking(mask.id)
    ) {
      this.host.setElevated(true);
      this.maskLayer.setGuessHighlight(mask.id);
      this.guessPicker.open(mask.id, cssRect ?? this.maskLayer.getMaskCssRect(mask.id));
      return;
    }

    this.peekController.triggerClickPeek(mask.id);
  }

  private handleMaskHoverChange(mask: MaskDefinition, hovering: boolean): void {
    if (!this.activation.active || this.settings.streamerMode) {
      this.peekController.setHoveringMask(mask.id, false);
      return;
    }

    // Do not auto-reveal eval bars on hover when Guess-the-Eval is active (prevents accidental spoilers).
    if (hovering && this.isGuessEvalEffective() && mask.role === "eval") {
      return;
    }

    this.peekController.setHoveringMask(mask.id, hovering);
  }

  private resolveCurrentHotkeyAction(): HotkeyPeekAction {
    if (this.settings.streamerMode || this.guessPicker.isOpen()) {
      return { kind: "none" };
    }

    const contentRect = this.videoObserver.getContentRect();
    const video = this.videoObserver.getVideo() ?? this.adapter.getVideoElement();
    const videoAspectRatio =
      video && video.videoWidth > 0 && video.videoHeight > 0
        ? video.videoWidth / video.videoHeight
        : contentRect && contentRect.width > 0 && contentRect.height > 0
          ? contentRect.width / contentRect.height
          : 16 / 9;

    const pointerHost = this.maskLayer.getLastPointerInHost();
    const pointerNorm =
      pointerHost && contentRect
        ? projectCssPointToNormalized(pointerHost.x, pointerHost.y, contentRect)
        : null;

    const candidates = this.maskLayer.getMaskCandidates().map((entry) => ({
      id: entry.mask.id,
      role: entry.mask.role,
      rect: entry.mask.rect,
      boardSide: entry.mask.boardSide,
      hovered: entry.hovered,
      peeking: this.peekController.isMaskPeeking(entry.mask.id),
    }));

    return resolveHotkeyPeekAction(candidates, pointerNorm, videoAspectRatio, {
      guessEvalEnabled: this.isGuessEvalEffective(),
      peekHoveredBoardOnly: this.settings.peekHoveredBoardOnly,
    });
  }

  private openGuessPickerForMask(maskId: string): void {
    if (!this.isGuessEvalEffective()) {
      this.peekController.triggerClickPeek(maskId);
      return;
    }
    if (this.guessPicker.isOpen()) return;
    const cssRect = this.maskLayer.getMaskCssRect(maskId);
    const pointerHost = this.maskLayer.getLastPointerInHost();
    this.host.setElevated(true);
    this.maskLayer.setGuessHighlight(maskId);
    this.guessPicker.open(maskId, cssRect, { anchorPoint: pointerHost });
  }

  private handleGuessPick(maskId: string, guess: EvalSymbol): void {
    this.maskLayer.setGuessHighlight(null);
    if (!this.selectionTool.isActive()) {
      this.host.setElevated(false);
    }

    const mask = this.getRenderedMasks().find((m) => m.id === maskId);
    if (!mask) return;

    // Sample video pixels immediately BEFORE unmasking to grade the guess locally.
    const frame = this.captureCurrentVideoFrame();
    const result = gradeEvalGuess(frame, mask.rect, guess, this.settings.peekDurationMs);

    const cssRect = this.maskLayer.getMaskCssRect(maskId);
    this.guessPicker.flashGradeOutline(
      cssRect,
      result.outlineTone,
      result.revealDurationMs,
      result.actualBucket,
    );
    this.peekController.triggerTimedPeek(maskId, result.revealDurationMs);
  }

  private handleGeometryChange(contentRect: PixelRect | null): void {
    this.maskLayer.updateContentRect(contentRect);

    if (!contentRect || !this.activation.active || this.getRenderedMasks().length === 0) {
      return;
    }

    const prev = this.lastSampledRectSize;
    if (
      !prev ||
      Math.abs(contentRect.width - prev.w) > 24 ||
      Math.abs(contentRect.height - prev.h) > 24
    ) {
      this.lastSampledRectSize = { w: contentRect.width, h: contentRect.height };
      if (this.resizeResampleTimer !== null) {
        window.clearTimeout(this.resizeResampleTimer);
      }
      this.resizeResampleTimer = window.setTimeout(() => {
        this.resizeResampleTimer = null;
        if (this.activation.active && !this.inPip && this.getRenderedMasks().length > 0) {
          this.maskLayer.refreshFills(() => this.captureCurrentVideoFrame(), true);
        }
      }, 220);
    }
  }

  private handleVideoReady(): void {
    if (!this.activation.active || this.inPip) return;
    if (this.getRenderedMasks().length > 0) {
      this.maskLayer.refreshFills(() => this.captureCurrentVideoFrame(), true);
      this.scheduleSettleResample();
    }
    this.syncCvLoopState("load");
  }

  private handleVideoSeeked(): void {
    if (!this.activation.active || this.inPip) return;
    this.syncCvLoopState("seek");
  }

  private handlePlaybackStateChange(playing: boolean): void {
    if (!this.activation.active || this.inPip) return;
    if (playing) {
      this.syncCvLoopState("play");
    } else {
      this.clearCvInterval();
    }
  }

  private scheduleSettleResample(): void {
    if (this.settleResampleTimer !== null) {
      window.clearTimeout(this.settleResampleTimer);
    }
    const epoch = this.navEpoch;
    this.settleResampleTimer = window.setTimeout(() => {
      this.settleResampleTimer = null;
      if (
        epoch !== this.navEpoch ||
        !this.activation.active ||
        this.inPip ||
        this.getRenderedMasks().length === 0
      ) {
        return;
      }
      this.maskLayer.refreshFills(() => this.captureCurrentVideoFrame(), true);
    }, 1200);
  }

  private handlePipChange(inPip: boolean): void {
    this.inPip = inPip;
    if (inPip) {
      this.stopCvTimers();
      this.selectionTool.stop();
      this.guessPicker.close();
      this.guessPicker.clearGradeOutline();
      this.host.setElevated(false);
      this.setPopupHoverHighlight(null);
      this.maskLayer.setSelectionModeActive(false);
      this.peekController.reset();
      this.toast.hide();
      this.host.setVisible(false);
    } else {
      this.host.setVisible(true);
      this.videoObserver.scheduleGeometryUpdate();
      if (this.activation.active && this.getRenderedMasks().length > 0) {
        this.maskLayer.refreshFills(() => this.captureCurrentVideoFrame(), true);
      }
      this.syncCvLoopState("wake");
    }
  }

  private async maybeShowFirstRunToast(): Promise<void> {
    if (this.settings.streamerMode || this.toastAttemptedForVideo || this.inPip) return;
    if (!this.host.isMounted() || this.getRenderedMasks().length === 0) return;

    this.toastAttemptedForVideo = true;
    const alreadyShown = await getFirstRunToastShown();
    if (alreadyShown) return;

    await markFirstRunToastShown();
    if (
      this.settings.streamerMode ||
      !this.host.isMounted() ||
      this.inPip ||
      this.getRenderedMasks().length === 0
    ) {
      return;
    }

    const keyLabel = this.settings.peekKey.toUpperCase();
    this.toast.show(this.host.hostElement, `Eval hidden. Hold ${keyLabel} or click to peek.`);
  }

  /**
   * Test a manually drawn or redrawn eval mask once on the current frame:
   * - Verifies cleanly -> default to "verified" (camera-cut fade-out automatically).
   * - Does not verify (unusual theme, horizontal bar, or degraded canvas) -> save as "static".
   * Non-eval masks ("lines", "custom") always save as "static".
   */
  private probeManualMaskVerification(
    role: MaskRole,
    rect: NormalizedRect,
  ): { verificationMode: "verified" | "static"; boardSide?: "left" | "right" } {
    if (role !== "eval" || this.frameSampler.isDegraded()) {
      return { verificationMode: "static" };
    }

    const video = this.videoObserver.getVideo() ?? this.adapter.getVideoElement();
    const frame = video ? this.captureCvVideoFrame(video) : null;
    if (!frame) {
      return { verificationMode: "static" };
    }

    const res = verifyEvalRoi(frame, rect);
    if (res.present && res.boardSide) {
      return {
        verificationMode: "verified",
        boardSide: res.boardSide,
      };
    }

    return { verificationMode: "static" };
  }

  private computeVariantVerificationMode(masks: readonly MaskDefinition[]): "verified" | "static" {
    const evalMasks = masks.filter((m) => m.role === "eval");
    if (evalMasks.length === 0) return "static";
    return evalMasks.every((m) => m.verificationMode === "verified") ? "verified" : "static";
  }

  private async handleSelectionCommit(commit: SelectionCommit): Promise<void> {
    this.host.setSelectionActive(false);
    this.maskLayer.setSelectionModeActive(false);

    // In-place Redraw strictly for existing manual masks; safely ignore non-manual/auto IDs.
    if (commit.replaceMaskId !== undefined) {
      if (
        (commit.replaceScope !== "channel" && commit.replaceScope !== "session") ||
        commit.replaceMaskId.startsWith("auto:")
      ) {
        this.syncCvLoopState();
        return;
      }
      const existingManual = this.getAllManualMasks().find(
        (entry) => entry.mask.id === commit.replaceMaskId && entry.scope === commit.replaceScope,
      );
      if (!existingManual) {
        this.syncCvLoopState();
        return;
      }

      const probe = this.probeManualMaskVerification(commit.role, commit.rect);
      await this.handleUpdateMask(commit.replaceMaskId, commit.replaceScope, {
        role: commit.role,
        style: commit.style,
        solidVariant: commit.solidVariant,
        rect: commit.rect,
        verificationMode: probe.verificationMode,
        boardSide: probe.boardSide ?? null,
      });
      if (probe.verificationMode === "verified") {
        this.verifiedManualTracker.markVerified(commit.replaceMaskId);
      }
      this.syncMasksToOverlay(true, false);
      this.syncCvLoopState();
      return;
    }

    // Remember last-used + Add Mask HUD preferences strictly in memory for this tab session
    // (zero storage writes; never clobbered by Redraw).
    const degraded = this.frameSampler.isDegraded();
    const prevPrefs = this.lastSelectionHudPrefs;
    const rememberedStyle: MaskFillStyle =
      degraded &&
      prevPrefs?.style === "sampled" &&
      commit.style === "solid" &&
      commit.solidVariant === "slate"
        ? "sampled"
        : commit.style;
    this.lastSelectionHudPrefs = {
      role: commit.role,
      style: rememberedStyle,
      ...(rememberedStyle === "solid" && commit.solidVariant
        ? { solidVariant: commit.solidVariant }
        : {}),
      scope: commit.scope,
      autoCropDrag: degraded ? (prevPrefs?.autoCropDrag ?? false) : Boolean(commit.autoCropDrag),
    };

    const probe = this.probeManualMaskVerification(commit.role, commit.rect);
    const existingCount = this.getAllManualMasks().length;
    const maskId = `m${existingCount + 1}_${Date.now().toString(36).slice(-4)}`;
    const newMask = createMaskDefinition(maskId, commit.rect, this.settings, commit.role, {
      style: commit.style,
      solidVariant: commit.solidVariant,
      verificationMode: probe.verificationMode,
      boardSide: probe.boardSide,
    });
    if (!newMask) {
      this.syncCvLoopState();
      return;
    }

    if (probe.verificationMode === "verified") {
      this.verifiedManualTracker.markVerified(newMask.id);
    }

    if (!this.adapter.isEmbed && commit.scope === "channel" && this.currentChannel) {
      const firstVariant = this.channelPreset?.variants[0];
      const existingMasks = firstVariant?.masks ?? [];
      const combined = [...existingMasks, newMask];
      const updatedFirstVariant: LayoutVariant = {
        ...(firstVariant ?? { id: "v1", name: "Manual", masks: [] }),
        masks: combined,
        verificationMode: this.computeVariantVerificationMode(combined),
      };
      const nextPreset: ChannelPreset = {
        schemaVersion: 1,
        platform: this.adapter.platform,
        channelId: this.currentChannel.channelId,
        displayName: this.currentChannel.displayName ?? this.channelPreset?.displayName,
        variants: [
          updatedFirstVariant,
          ...(this.channelPreset?.variants.slice(1) ?? []),
        ],
        updatedAt: Date.now(),
      };

      const saved = await saveChannelPreset(nextPreset);
      if (saved) {
        this.channelPreset = saved;
        this.storageNotice = null;
      } else {
        this.sessionMasks = [...this.sessionMasks, newMask];
        this.storageNotice = "Sync storage full or busy. Saved mask for this video only.";
        if (!this.settings.streamerMode && this.host.isMounted() && !this.inPip) {
          this.toast.show(this.host.hostElement, this.storageNotice);
        }
      }
    } else {
      this.sessionMasks = [...this.sessionMasks, newMask];
    }

    this.recomputeActivation(true);
  }

  private async handleUpdateMask(
    maskId: string,
    scope: MaskScope,
    patch: {
      role?: MaskRole;
      style?: MaskFillStyle;
      solidVariant?: SolidColorVariant;
      rect?: MaskDefinition["rect"];
      verificationMode?: "verified" | "static";
      boardSide?: "left" | "right" | null;
      hidden?: boolean;
    },
  ): Promise<void> {
    if (scope === "auto") {
      const existing = this.autoMasks.find((m) => m.id === maskId);
      if (!existing) return;
      const safeStyle = sanitizeMaskStyle("eval", patch.style ?? existing.style);
      const nextSolidVariant =
        safeStyle === "solid"
          ? (patch.solidVariant ?? this.settings.defaultSolidVariant)
          : undefined;
      this.upsertAutoMaskStyleOverride(existing, safeStyle, nextSolidVariant);
      this.refreshAutoMaskStylesFromSettings();
      this.syncMasksToOverlay(true, false);
      return;
    }

    if (scope === "session") {
      let changed = false;
      this.sessionMasks = this.sessionMasks.map((mask) => {
        if (mask.id !== maskId) return mask;
        const effectivePatch = this.resolveMaskUpdatePatch(mask, patch);
        const next = updateMaskDefinition(mask, effectivePatch, this.settings.defaultSolidVariant);
        if (!next) return mask;
        changed = true;
        if (next.role === "eval" && next.verificationMode === "verified") {
          this.verifiedManualTracker.markVerified(next.id);
        }
        return next;
      });
      if (changed) {
        this.recomputeActivation(true);
      }
      return;
    }

    if (!this.adapter.isEmbed && this.channelPreset && this.currentChannel) {
      const tagged = this.getAllManualMasks().find(
        (entry) => entry.scope === "channel" && entry.mask.id === maskId,
      );
      const targetVariantIndex = tagged?.variantIndex ?? 0;
      const targetRawMaskId = tagged?.rawMaskId ?? maskId;
      const variant = this.channelPreset.variants[targetVariantIndex];
      if (!variant) return;

      let changed = false;
      const nextMasks = variant.masks.map((mask) => {
        if (mask.id !== targetRawMaskId) return mask;
        const effectivePatch = this.resolveMaskUpdatePatch(mask, patch);
        const next = updateMaskDefinition(mask, effectivePatch, this.settings.defaultSolidVariant);
        if (!next) return mask;
        changed = true;
        if (next.role === "eval" && next.verificationMode === "verified") {
          this.verifiedManualTracker.markVerified(maskId);
        }
        return next;
      });

      if (!changed) return;

      const nextVariants = this.channelPreset.variants.map((v, idx) =>
        idx === targetVariantIndex
          ? {
              ...v,
              masks: nextMasks,
              verificationMode: this.computeVariantVerificationMode(nextMasks),
            }
          : v,
      );

      const nextPreset: ChannelPreset = {
        ...this.channelPreset,
        variants: nextVariants,
        updatedAt: Date.now(),
      };
      const saved = await saveChannelPreset(nextPreset);
      if (saved) {
        this.channelPreset = saved;
        this.storageNotice = null;
      } else {
        this.storageNotice = "Sync storage full or busy. Could not save mask changes.";
      }
      this.recomputeActivation(true);
    }
  }

  private resolveMaskUpdatePatch(
    existing: MaskDefinition,
    patch: {
      role?: MaskRole;
      style?: MaskFillStyle;
      solidVariant?: SolidColorVariant;
      rect?: MaskDefinition["rect"];
      verificationMode?: "verified" | "static";
      boardSide?: "left" | "right" | null;
      hidden?: boolean;
    },
  ) {
    const nextRole = patch.role ?? existing.role;
    if (nextRole !== "eval") {
      return { ...patch, verificationMode: "static" as const, boardSide: null };
    }
    if (patch.verificationMode !== undefined) {
      return patch;
    }
    if (existing.role !== "eval") {
      const probe = this.probeManualMaskVerification("eval", patch.rect ?? existing.rect);
      return {
        ...patch,
        verificationMode: probe.verificationMode,
        boardSide: probe.boardSide ?? null,
      };
    }
    return patch;
  }

  private async handleToggleMaskHidden(
    maskId: string,
    scope: MaskScope,
    hidden: boolean,
  ): Promise<void> {
    if (hidden) {
      this.setPopupHoverHighlight(null);
    }

    if (scope === "auto") {
      const target = this.autoMasks.find((m) => m.id === maskId);
      if (hidden) {
        if (target && !this.isAutoMaskMuted(target)) {
          this.mutedAutoSlots.push({ id: target.id, rect: target.rect });
        }
      } else {
        this.mutedAutoSlots = this.mutedAutoSlots.filter((slot) => {
          if (slot.id === maskId) return false;
          if (target && rectsOverlapForMaskDedupe(slot.rect, target.rect)) return false;
          return true;
        });
      }
      this.syncMasksToOverlay(!hidden, hidden);
      return;
    }

    await this.handleUpdateMask(maskId, scope, { hidden });
  }

  private async handleDeleteMask(maskId: string, scope: "channel" | "session"): Promise<void> {
    if (scope === "session") {
      this.sessionMasks = this.sessionMasks.filter((m) => m.id !== maskId);
    } else if (!this.adapter.isEmbed && this.channelPreset && this.currentChannel) {
      const tagged = this.getAllManualMasks().find(
        (entry) => entry.scope === "channel" && entry.mask.id === maskId,
      );
      const targetVariantIndex = tagged?.variantIndex ?? 0;
      const targetRawMaskId = tagged?.rawMaskId ?? maskId;
      const variant = this.channelPreset.variants[targetVariantIndex];
      if (variant) {
        const remaining = variant.masks.filter((m) => m.id !== targetRawMaskId);
        const nextVariants =
          remaining.length === 0
            ? this.channelPreset.variants.filter((_, idx) => idx !== targetVariantIndex)
            : this.channelPreset.variants.map((v, idx) =>
                idx === targetVariantIndex
                  ? {
                      ...v,
                      masks: remaining,
                      verificationMode: this.computeVariantVerificationMode(remaining),
                    }
                  : v,
              );

        if (nextVariants.length === 0) {
          const deleted = await deleteChannelPreset(
            this.adapter.platform,
            this.currentChannel.channelId,
          );
          if (deleted) {
            this.channelPreset = null;
            this.storageNotice = null;
          } else {
            this.storageNotice = "Sync storage busy. Could not delete channel preset.";
          }
        } else {
          const nextPreset: ChannelPreset = {
            ...this.channelPreset,
            variants: nextVariants,
            updatedAt: Date.now(),
          };
          const saved = await saveChannelPreset(nextPreset);
          if (saved) {
            this.channelPreset = saved;
            this.storageNotice = null;
          } else {
            this.storageNotice = "Sync storage full or busy. Could not update channel preset.";
          }
        }
      }
    }

    this.recomputeActivation(false);
  }

  private async handleClearMasks(): Promise<number> {
    const manualEntries = this.getAllManualMasks();
    const clearedCount = manualEntries.length;
    if (clearedCount === 0) {
      return 0;
    }

    const hadChannelPreset = this.channelPreset !== null;
    if (!this.adapter.isEmbed && this.currentChannel && hadChannelPreset) {
      const deleted = await deleteChannelPreset(
        this.adapter.platform,
        this.currentChannel.channelId,
      );
      if (!deleted) {
        this.storageNotice = "Sync storage busy. Cleared manual masks for this session.";
      } else {
        this.storageNotice = null;
      }
    }

    // Clear manual masks only; never delete cached ROIs or suppress AUTO masks.
    this.channelPreset = null;
    this.sessionMasks = [];
    this.verifiedManualTracker.reset();
    this.suppressedAutoRects = [];
    this.emptyScanStreak = 0;
    this.emptySkipCounter = 0;
    this.ticksSinceFullDiscovery = 0;

    // Recompute activation and trigger an immediate CV check so any AUTO masks that
    // were previously suppressed by overlapping manual masks re-attach cleanly.
    this.recomputeActivation(false, true);
    return clearedCount;
  }

  private cleanMasksForExport(masks: readonly MaskDefinition[]): MaskDefinition[] {
    return masks.map((mask, index) => {
      const clean: MaskDefinition = {
        id: `m${index + 1}`,
        rect: mask.rect,
        role: mask.role,
        style: sanitizeMaskStyle(mask.role, mask.style),
      };
      if (clean.style === "solid" && mask.solidVariant) {
        clean.solidVariant = mask.solidVariant;
      }
      if (mask.label) {
        clean.label = mask.label;
      }
      if (clean.role === "eval") {
        if (mask.verificationMode) {
          clean.verificationMode = mask.verificationMode;
        }
        if (mask.boardSide) {
          clean.boardSide = mask.boardSide;
        }
      }
      if (mask.hidden) {
        clean.hidden = true;
      }
      return clean;
    });
  }

  private buildShareCodeForActiveMasks(): string | null {
    const manualEntries = this.getAllManualMasks();
    const allManualMasks = manualEntries.map((entry) => entry.mask);
    const activeAutoMasks = this.getVisibleAutoMasks(allManualMasks);

    if (allManualMasks.length === 0 && activeAutoMasks.length === 0) {
      return null;
    }

    const buildVariant = (
      base: Partial<LayoutVariant>,
      rawMasks: readonly MaskDefinition[],
      fallbackId: string,
      fallbackName: string,
    ): LayoutVariant => {
      const exportMasks = this.cleanMasksForExport(rawMasks);
      const variant: LayoutVariant = {
        id: base.id ?? fallbackId,
        name: base.name ?? fallbackName,
        masks: exportMasks,
        verificationMode: this.computeVariantVerificationMode(exportMasks),
      };
      if (base.aspectRatio !== undefined) {
        variant.aspectRatio = base.aspectRatio;
      }
      const evalSides = new Set(
        exportMasks
          .filter((m) => m.role === "eval" && m.boardSide)
          .map((m) => m.boardSide!),
      );
      if (evalSides.size === 1) {
        variant.boardSide = Array.from(evalSides)[0];
      } else if (base.boardSide) {
        variant.boardSide = base.boardSide;
      }
      return variant;
    };

    const variants: LayoutVariant[] = [];
    if (this.channelPreset && this.channelPreset.variants.length > 0) {
      const firstVariant = this.channelPreset.variants[0]!;
      const primaryCombined = [...firstVariant.masks, ...this.sessionMasks, ...activeAutoMasks];
      if (primaryCombined.length > 0) {
        variants.push(buildVariant(firstVariant, primaryCombined, "v1", "Manual"));
      }
      for (let i = 1; i < this.channelPreset.variants.length; i++) {
        const extra = this.channelPreset.variants[i]!;
        if (extra.masks.length > 0) {
          variants.push(buildVariant(extra, extra.masks, `v${i + 1}`, `Layout ${i + 1}`));
        }
      }
    } else {
      const combined = [...this.sessionMasks, ...activeAutoMasks];
      if (combined.length > 0) {
        variants.push(buildVariant({}, combined, "v1", "Active Layout"));
      }
    }

    if (variants.length === 0) return null;

    try {
      return encodeShareCode({
        schemaVersion: 1,
        platform: this.adapter.platform,
        channelId: this.currentChannel?.channelId ?? undefined,
        displayName: this.currentChannel?.displayName ?? this.channelPreset?.displayName,
        variants,
      });
    } catch {
      return null;
    }
  }

  private buildStatus(): PageStatus {
    const url = new URL(window.location.href);
    const excluded = this.adapter.isExcludedUrl(url);
    const exclusionReason = this.adapter.getExclusionReason?.(url) ?? this.exclusionReason;
    const videoId = this.adapter.getVideoId(url);
    const video = this.videoObserver.getVideo() ?? this.adapter.getVideoElement();

    let state: PageStatus["state"] = "ready";
    if (excluded && exclusionReason === "shorts") {
      state = "excluded_shorts";
    } else if (excluded || !videoId || !video) {
      state = "no_video";
    } else if (this.inPip) {
      state = "pip_paused";
    } else if (!this.activation.active) {
      state = this.activation.dormant ? "dormant_non_chess" : "paused";
    }

    const summaries = this.buildMaskSummaries();
    const autoMaskCount = summaries.filter((s) => s.scope === "auto").length;
    const sessionMaskCount = summaries.filter((s) => s.scope === "session").length;
    const autoDetectActive = this.isAutoDetectEffective();

    return {
      state,
      platform: this.adapter.platform,
      isEmbed: Boolean(this.adapter.isEmbed),
      channelId: this.currentChannel?.channelId ?? null,
      channelDisplayName: this.currentChannel?.displayName ?? null,
      videoId,
      videoTitle: this.currentMetadata.title,
      twitchCategory: this.currentMetadata.twitchCategory,
      activationMode: this.settings.activationMode,
      activationReason: this.activation.reason,
      channelRule:
        !this.adapter.isEmbed && this.currentChannel
          ? getChannelRule(
              this.settings.channelRules,
              this.adapter.platform,
              this.currentChannel.channelId,
            )
          : null,
      tabOverride: this.getCurrentTabOverride(),
      matchReason: this.activation.match.reason,
      masks: summaries,
      maskCount: summaries.length,
      sessionMaskCount,
      autoMaskCount,
      autoDetectActive,
      autoDetectPhase: autoDetectActive ? this.autoTracker.getSnapshot().phase : "searching",
      suppressedAutoCount: this.suppressedAutoRects.length,
      storageNotice: this.storageNotice,
      selecting: this.selectionTool.isActive(),
      canvasReadback: this.frameSampler.getStatus(),
      defaultMaskStyle: this.settings.defaultMaskStyle,
      defaultSolidVariant: this.settings.defaultSolidVariant,
      settings: this.settings,
      shareCode: this.buildShareCodeForActiveMasks(),
    };
  }

  private async handlePopupMessage(message: PopupToContentMessage): Promise<ContentResponse> {
    switch (message.type) {
      case "KB_GET_STATUS":
        this.checkForVideoSwap();
        return { ok: true, status: this.buildStatus() };

      case "KB_TOGGLE_TAB_ACTIVE": {
        const key = this.getTabOverrideKey();
        if (this.activation.active) {
          this.tabOverrides.set(key, "paused");
        } else {
          this.tabOverrides.set(key, "active");
        }
        this.recomputeActivation(true);
        return { ok: true, status: this.buildStatus() };
      }

      case "KB_SET_CHANNEL_RULE": {
        if (this.adapter.isEmbed || !this.currentChannel) {
          return { ok: false, error: "Channel rules require a recognized channel." };
        }
        const prevAutoEffective = this.isAutoDetectEffective();
        const nextRules = updateChannelRules(
          this.settings.channelRules,
          this.adapter.platform,
          this.currentChannel.channelId,
          message.rule,
        );
        // Clear any temporary session tab override so the chosen persistent rule takes effect immediately.
        this.tabOverrides.delete(this.currentChannel.channelId);
        this.tabOverrides.delete(this.getTabOverrideKey());
        this.settings = await saveSettings({ channelRules: nextRules });
        this.applySettingsChange(prevAutoEffective);
        return { ok: true, status: this.buildStatus() };
      }

      case "KB_UPDATE_SETTINGS": {
        // Popup persists once via saveSettings(); apply in-memory here to avoid double storage.sync writes.
        const prevAutoEffective = this.isAutoDetectEffective();
        const prevAutoSetting = this.settings.autoDetectEnabled;
        this.settings = normalizeUserSettings({ ...this.settings, ...message.patch });
        if (!prevAutoSetting && this.settings.autoDetectEnabled) {
          // Re-enabling Auto-Detect clears per-video dismissed/muted auto masks so detection starts fresh.
          this.suppressedAutoRects = [];
          this.mutedAutoSlots = [];
        }
        this.applySettingsChange(prevAutoEffective);
        return { ok: true, status: this.buildStatus() };
      }

      case "KB_START_SELECTION": {
        if (
          message.replaceScope === "auto" ||
          (typeof message.replaceMaskId === "string" &&
            (message.replaceMaskId.startsWith("auto:") ||
              this.autoMasks.some((m) => m.id === message.replaceMaskId)))
        ) {
          return { ok: false, error: "Auto-detected masks cannot be redrawn." };
        }

        let replaceMaskId: string | undefined;
        let replaceScope: "channel" | "session" | undefined;
        let redrawTargetMask: MaskDefinition | null = null;
        if (message.replaceMaskId !== undefined) {
          if (message.replaceScope !== "channel" && message.replaceScope !== "session") {
            return { ok: false, error: "Only manual masks can be redrawn." };
          }
          const existingManual = this.getAllManualMasks().find(
            (entry) =>
              entry.mask.id === message.replaceMaskId && entry.scope === message.replaceScope,
          );
          if (!existingManual) {
            return { ok: false, error: "Only existing manual masks can be redrawn." };
          }
          replaceMaskId = existingManual.mask.id;
          replaceScope = existingManual.scope;
          redrawTargetMask = existingManual.mask;
        }

        const status = this.buildStatus();
        if (
          status.state === "excluded_shorts" ||
          status.state === "no_video" ||
          status.state === "pip_paused"
        ) {
          return { ok: false, error: "Selection is unavailable on this page." };
        }

        if (!this.activation.active) {
          this.tabOverrides.set(this.getTabOverrideKey(), "active");
          this.recomputeActivation(false);
        }

        this.stopCvTimers();
        this.ensureCanvasProbeRun();
        const video = this.adapter.getVideoElement();
        if (video) {
          this.ensureMountedForVideo(video);
          this.videoObserver.recomputeGeometry();
        }
        this.guessPicker.close();
        this.setPopupHoverHighlight(null);
        this.peekController.reset();
        this.host.setSelectionActive(true);
        this.maskLayer.setSelectionModeActive(true);

        const canvasDegraded = this.frameSampler.isDegraded();
        const remembered = this.lastSelectionHudPrefs;

        const role = redrawTargetMask
          ? redrawTargetMask.role
          : (remembered?.role ?? message.role ?? "eval");
        const requestedStyle = redrawTargetMask
          ? redrawTargetMask.style
          : (remembered?.style ?? message.style ?? this.settings.defaultMaskStyle);
        const solidVariant = redrawTargetMask
          ? (redrawTargetMask.solidVariant ?? this.settings.defaultSolidVariant)
          : remembered !== null
            ? (remembered.solidVariant ?? this.settings.defaultSolidVariant)
            : (message.solidVariant ?? this.settings.defaultSolidVariant);
        const preferredScope = redrawTargetMask ? undefined : remembered?.scope;
        const autoCropDrag = canvasDegraded ? false : (remembered?.autoCropDrag ?? false);

        this.selectionTool.start({
          channelId: this.adapter.isEmbed ? null : (this.currentChannel?.channelId ?? null),
          canvasDegraded,
          role,
          style: sanitizeMaskStyle(role, requestedStyle),
          solidVariant,
          scope: preferredScope,
          forceVideoScope: Boolean(this.adapter.isEmbed),
          autoCropDrag,
          replaceMaskId,
          replaceScope,
        });
        return { ok: true };
      }

      case "KB_CANCEL_SELECTION":
        this.selectionTool.cancel();
        return { ok: true };

      case "KB_UPDATE_MASK":
        await this.handleUpdateMask(message.maskId, message.scope, {
          role: message.role,
          style: message.style,
          solidVariant: message.solidVariant,
        });
        return { ok: true, status: this.buildStatus() };

      case "KB_TOGGLE_MASK_HIDDEN":
        await this.handleToggleMaskHidden(message.maskId, message.scope, message.hidden);
        return { ok: true, status: this.buildStatus() };

      case "KB_HIGHLIGHT_MASK":
        this.setPopupHoverHighlight(message.maskId);
        return { ok: true };

      case "KB_DELETE_MASK":
        await this.handleDeleteMask(message.maskId, message.scope);
        return { ok: true, status: this.buildStatus() };

      case "KB_CLEAR_CHANNEL_MASKS": {
        const clearedCount = await this.handleClearMasks();
        return { ok: true, clearedCount };
      }
    }
  }

  private clearDomWaitTimer(): void {
    if (this.domWaitTimer !== null) {
      window.clearTimeout(this.domWaitTimer);
      this.domWaitTimer = null;
    }
  }

  private clearRebindTimer(): void {
    if (this.rebindTimer !== null) {
      window.clearTimeout(this.rebindTimer);
      this.rebindTimer = null;
    }
  }

  private clearResampleTimers(): void {
    if (this.settleResampleTimer !== null) {
      window.clearTimeout(this.settleResampleTimer);
      this.settleResampleTimer = null;
    }
    if (this.resizeResampleTimer !== null) {
      window.clearTimeout(this.resizeResampleTimer);
      this.resizeResampleTimer = null;
    }
  }

  private clearCvInterval(): void {
    if (this.cvTimer !== null) {
      window.clearInterval(this.cvTimer);
      this.cvTimer = null;
    }
  }

  private clearPausedConfirmTimer(): void {
    if (this.pausedConfirmTimer !== null) {
      window.clearTimeout(this.pausedConfirmTimer);
      this.pausedConfirmTimer = null;
    }
  }

  private stopCvTimers(): void {
    this.clearCvInterval();
    this.clearPausedConfirmTimer();
  }

  private clearAllTimers(): void {
    this.clearDomWaitTimer();
    this.clearRebindTimer();
    this.clearResampleTimers();
    this.stopCvTimers();
  }
}
