/**
 * Unified content orchestrator shared by YouTube, Twitch, and Scoped Embed adapters.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * Delegates mask layout/dedupe/export state to MaskLayoutState and live CV detection/
 * verification/hysteresis timers to CvRuntimeSession while orchestrating SPA routing,
 * overlay mounting, peek/Guess-the-Eval, Streamer Mode, and Popup messaging.
 */

import {
  detectChessboards,
  verifyChessboardAtOrInsideRoi,
} from "../core/cv/chessboard.js";
import { verifyEvalRoi } from "../core/cv/eval-detector.js";
import type { TrackedEvalBar } from "../core/cv/temporal.js";
import {
  type HotkeyPeekAction,
  isEvalMaskBelongingToFocusedBoard,
  resolveHotkeyPeekAction,
} from "../core/geometry/board-proximity.js";
import { projectCssPointToNormalized, round4 } from "../core/geometry/content-rect.js";
import {
  findBundledChannelPreset,
  hasBundledChannelPreset,
} from "../core/presets/bundled-presets.js";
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
} from "../core/presets/schema.js";
import { gradeEvalGuess } from "../core/sampling/eval-grader.js";
import type {
  CachedChannelRois,
  CachedRoiEntry,
  CanvasProbeStatus,
  ChannelPreset,
  EvalSymbol,
  FrameBuffer,
  MaskDefinition,
  MaskFillStyle,
  MaskRole,
  NormalizedRect,
  PixelRect,
  PlatformId,
  SolidColorVariant,
  UserSettings,
} from "../core/types.js";
import type { ChannelInfo, PageMetadata, PlatformAdapter } from "../platforms/adapter.js";
import {
  type FrameCaptureOutcome,
  FrameSampler,
  type FrameSamplerOptions,
} from "../platforms/dom/frame-sampler.js";
import { VideoObserver } from "../platforms/dom/video-observer.js";
import {
  type ContentResponse,
  type MaskScope,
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
import { FocusMaskLayer } from "../ui/overlay/focus-mask.js";
import { GuessEvalPicker } from "../ui/overlay/guess-picker.js";
import { isMaskSubsumedByBoardFocus, MaskLayer } from "../ui/overlay/mask-layer.js";
import { PeekController } from "../ui/overlay/peek-controller.js";
import { QuickTogglePill } from "../ui/overlay/quick-toggle.js";
import {
  type BoardPickCommitMeta,
  type SelectionCommit,
  type SelectionSaveScope,
  SelectionTool,
} from "../ui/overlay/selection-tool.js";
import { ShadowOverlayHost } from "../ui/overlay/shadow-host.js";
import { FirstRunToast } from "../ui/overlay/toast.js";
import {
  CV_FRAME_MAX_LONG,
  CV_FRAME_MAX_SHORT,
  CvRuntimeSession,
  type CvTickRenderUpdate,
} from "./cv-session.js";
import { MaskLayoutState, type MaskUpdatePatch } from "./mask-layout-state.js";

const SNAP_FRAME_MAX_WIDTH = 640;
const SNAP_FRAME_MAX_HEIGHT = 360;
const REBIND_RETRY_DELAY_MS = 250;
const MAX_REBIND_ATTEMPTS = 16;

type CvActivationAction = "auto" | "wake" | "rescan" | "none";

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
  /** Optional FrameSampler configuration (e.g. deterministic canvas factories for tests). */
  frameSamplerOptions?: FrameSamplerOptions;
}

export class PlayerController {
  private adapter: PlatformAdapter;
  private options: PlayerControllerOptions;
  private host = new ShadowOverlayHost();
  private frameSampler: FrameSampler;
  private videoObserver: VideoObserver;
  private focusMaskLayer: FocusMaskLayer;
  private maskLayer: MaskLayer;
  private quickTogglePill: QuickTogglePill;
  private guessPicker: GuessEvalPicker;
  private selectionTool: SelectionTool;
  private peekController: PeekController;
  private toast: FirstRunToast;
  private ytProgressShield: YouTubeProgressBarShield | null = null;
  private masks = new MaskLayoutState();
  private cvSession: CvRuntimeSession;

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
  private cachedChannelRois: CachedChannelRois | null = null;
  private bundledPreset: ChannelPreset | null = null;
  private tabOverride: "active" | "paused" | null = null;
  private quickToggleRevealed = false;
  private lastPeekedMaskIds: ReadonlySet<string> = new Set();
  private quickTogglePointerHost: HTMLElement | null = null;
  private lastSelectionHudPrefs: SelectionHudPreferences | null = null;
  private activation: ActivationDecision;
  private storageNotice: string | null = null;
  private lastRenderedMasksSignature = "";
  private presetMutationQueue: Promise<unknown> = Promise.resolve();
  private recentLocalPresetSaves = new Map<string, string[]>();

  private navEpoch = 0;
  private pendingChannelLoad = false;
  private suppressAttachReadyCv = false;
  private isExcluded = false;
  private exclusionReason: "shorts" | "embed" | "unsupported" | null = null;
  private inPip = false;
  private domWaitTimer: number | null = null;
  private rebindTimer: number | null = null;
  private settleResampleTimer: number | null = null;
  private resizeResampleTimer: number | null = null;
  private lastSampledRectSize: { w: number; h: number } | null = null;
  private toastAttemptedForVideo = false;
  private clearPopupHighlightCleanup: (() => void) | null = null;
  private unsubMessages: (() => void) | null = null;
  private unsubStorage: (() => void) | null = null;
  private unsubNavigation: (() => void) | null = null;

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
    }, options.frameSamplerOptions);

    this.focusMaskLayer = new FocusMaskLayer(this.host.focusContainer);

    this.maskLayer = new MaskLayer(this.host.maskContainer, {
      onMaskClick: (mask, cssRect) => {
        this.handleMaskClick(mask, cssRect);
      },
      onMaskHoverChange: (mask, hovering) => {
        this.handleMaskHoverChange(mask, hovering);
      },
    });

    this.quickTogglePill = new QuickTogglePill(this.host.quickToggleContainer, {
      onToggle: () => {
        this.handleQuickToggleClick();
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
      onBoardCommit: (rect, scope, meta) => {
        void this.handleBoardPickCommit(rect, scope, meta);
      },
      onCancel: () => {
        this.host.setSelectionActive(false);
        this.maskLayer.setSelectionModeActive(false);
        this.syncFocusSuppressed();
        this.syncBoardFocusContextOnMaskLayer();
        this.syncQuickTogglePill();
        this.cvSession.syncLoopState();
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
        (this.getRenderedMasks().length > 0 || this.focusMaskLayer.isActive()),
      resolveHotkeyAction: () => this.resolveCurrentHotkeyAction(),
      onGuessHotkey: (maskId) => {
        this.openGuessPickerForMask(maskId);
      },
      onPeekStateChange: (peeking) => {
        this.lastPeekedMaskIds = new Set(peeking);
        this.syncEffectiveMaskPeeking();
      },
      isBoardFocusActive: () => this.focusMaskLayer.isActive(),
      onFocusPeekChange: (peeking) => {
        this.focusMaskLayer.setPeeking(peeking);
        this.syncBoardFocusContextOnMaskLayer();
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

    this.cvSession = new CvRuntimeSession({
      masks: this.masks,
      getSettings: () => this.settings,
      isAutoDetectEffective: () => this.isAutoDetectEffective(),
      isBoardDetectEffective: () => this.isBoardDetectEffective(),
      isSelectionActive: () => this.selectionTool.isActive(),
      isDegraded: () => this.frameSampler.isDegraded(),
      ensureCanvasProbeRun: () => this.ensureCanvasProbeRun(),
      getNavEpoch: () => this.navEpoch,
      getObservedVideo: () => this.videoObserver.getVideo(),
      getAdapterVideo: () => this.adapter.getVideoElement(),
      isHostMounted: () => this.host.isMounted(),
      ensureMountedForVideo: (video) => this.ensureMountedForVideo(video),
      onVideoMissing: () => this.handleVideoDetached(),
      captureCvFrame: (video) => this.captureCvVideoFrameWithStatus(video),
      getCachedChannelRois: () => this.cachedChannelRois,
      getBundledPreset: () => this.bundledPreset,
      persistLockedRois: (bars, frameAspect) => {
        void this.persistLockedRois(bars, frameAspect);
      },
      onTickComplete: (update) => {
        this.handleCvTickComplete(update);
      },
    });
  }

  async init(): Promise<void> {
    this.settings = await loadSettings();
    this.maskLayer.setSettings(this.settings);
    this.syncFocusMaskLayer();

    this.unsubMessages = registerContentMessageHandler(
      (msg) => this.handlePopupMessage(msg),
      this.options.shouldHandlePopupMessage
        ? (msg) => this.options.shouldHandlePopupMessage!(msg, this.buildStatus())
        : undefined,
    );

    this.unsubStorage = onSyncStorageChanged((changes) => {
      if (changes[SETTINGS_STORAGE_KEY]) {
        const nextSettings = normalizeUserSettings(changes[SETTINGS_STORAGE_KEY].newValue);
        if (JSON.stringify(nextSettings) !== JSON.stringify(this.settings)) {
          const prevAuto = this.isAutoDetectEffective();
          const prevBoardDetect = this.isBoardDetectEffective();
          const prevAutoSetting = this.settings.autoDetectEnabled;
          const prevQuickEnabled = this.settings.quickToggleEnabled;
          const prevQuickScope = this.settings.quickToggleScope;
          this.settings = nextSettings;
          if (!prevAutoSetting && this.settings.autoDetectEnabled) {
            this.masks.clearAutoSuppressionsAndMutes();
          }
          if (
            prevQuickEnabled !== this.settings.quickToggleEnabled ||
            prevQuickScope !== this.settings.quickToggleScope
          ) {
            this.quickToggleRevealed = false;
          }
          this.applySettingsChange(prevAuto, prevBoardDetect);
        }
      }

      if (!this.adapter.isEmbed && this.currentChannel) {
        const key = createChannelPresetKey(this.adapter.platform, this.currentChannel.channelId);
        if (changes[key]) {
          const nextPreset = normalizeChannelPreset(changes[key].newValue);
          const nextJson = JSON.stringify(nextPreset);
          const currentJson = JSON.stringify(this.masks.getChannelPreset());
          const matchedLocal = this.consumeMatchingLocalPresetSave(key, nextJson);
          if (matchedLocal || nextJson === currentJson) {
            return;
          }
          this.recentLocalPresetSaves.delete(key);
          this.masks.setChannelPreset(nextPreset);
          this.cvSession.resetVerifiedManualTracker();
          this.recomputeActivation(true, "rescan");
        }
      }
    });

    document.addEventListener("visibilitychange", this.handleVisibilityChange);

    this.unsubNavigation = this.adapter.observeNavigation((reason) => {
      if (reason === "start") {
        this.handleNavigationStart();
      } else {
        void this.syncCurrentRoute();
      }
    });

    await this.syncCurrentRoute();
  }

  dispose(): void {
    this.clearAllTimers();
    this.suspendActiveOverlay();
    this.attachQuickTogglePointerHost(null);
    this.quickTogglePill.dispose();
    this.focusMaskLayer.dispose();
    this.peekController.dispose();
    document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    this.unsubMessages?.();
    this.unsubMessages = null;
    this.unsubStorage?.();
    this.unsubStorage = null;
    this.unsubNavigation?.();
    this.unsubNavigation = null;
    this.ytProgressShield?.setEnabled(false);
  }

  getMaskState(): MaskLayoutState {
    return this.masks;
  }

  getCvSession(): CvRuntimeSession {
    return this.cvSession;
  }

  getFrameSampler(): FrameSampler {
    return this.frameSampler;
  }

  getSelectionTool(): SelectionTool {
    return this.selectionTool;
  }

  getOverlayHost(): ShadowOverlayHost {
    return this.host;
  }

  getFocusMaskLayer(): FocusMaskLayer {
    return this.focusMaskLayer;
  }

  getQuickTogglePill(): QuickTogglePill {
    return this.quickTogglePill;
  }

  isQuickToggleRevealed(): boolean {
    return this.quickToggleRevealed;
  }

  getStatus(): PageStatus {
    return this.buildStatus();
  }

  getRenderedMasks(): MaskDefinition[] {
    return this.masks.getRenderedMasks(this.isAutoDetectEffective(), (id) =>
      this.cvSession.isVerifiedManualVisible(id),
    );
  }

  isGuessPickerOpen(): boolean {
    return this.guessPicker.isOpen();
  }

  isMaskPeeking(maskId: string): boolean {
    return this.peekController.isMaskPeeking(maskId);
  }

  triggerMaskClick(mask: MaskDefinition, cssRect: PixelRect | null): void {
    this.handleMaskClick(mask, cssRect);
  }

  resolveCurrentHotkeyAction(): HotkeyPeekAction {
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

    const focusVisible = this.focusMaskLayer.isVisible();
    const focusedBoardRect = focusVisible ? this.resolveEffectiveBoardRect() : null;
    const hiddenFocusEvalIds = this.computeHiddenFocusEvalMaskIds(
      focusedBoardRect,
      videoAspectRatio,
    );

    const candidates = this.maskLayer
      .getMaskCandidates()
      .filter((entry) => !hiddenFocusEvalIds.has(entry.mask.id))
      .map((entry) => ({
        id: entry.mask.id,
        role: entry.mask.role,
        rect: entry.mask.rect,
        boardSide: entry.mask.boardSide,
        hovered: entry.hovered,
        peeking: this.isMaskEffectivelyPeeking(entry.mask.id),
      }));

    return resolveHotkeyPeekAction(candidates, pointerNorm, videoAspectRatio, {
      guessEvalEnabled: this.isGuessEvalEffective(),
      peekHoveredBoardOnly: this.settings.peekHoveredBoardOnly,
      boardFocusActive: this.focusMaskLayer.isActive(),
    });
  }

  async handleBoardPickCommit(
    rect: NormalizedRect,
    scope: SelectionSaveScope,
    meta?: BoardPickCommitMeta,
  ): Promise<void> {
    this.selectionTool.stop();
    this.host.setSelectionActive(false);
    this.maskLayer.setSelectionModeActive(false);
    this.syncFocusSuppressed();

    const verificationMode = this.probeManualBoardVerification(
      rect,
      Boolean(meta?.fromDetectedBoard),
    );
    const epoch = this.navEpoch;
    await this.enqueuePresetMutation(async () => {
      if (epoch !== this.navEpoch) return;

      if (!this.adapter.isEmbed && scope === "channel" && this.currentChannel) {
        this.masks.setSessionManualBoardRect(null);
        const res = this.masks.buildPresetWithManualBoardRect(
          this.adapter.platform,
          this.currentChannel,
          rect,
        );
        if (res.ok && res.nextPreset) {
          const saved = await this.persistChannelPresetSerialized(res.nextPreset);
          if (epoch !== this.navEpoch) return;
          if (saved) {
            this.masks.setChannelPreset(saved);
            this.storageNotice = null;
          } else {
            this.masks.setSessionManualBoardRect(rect);
            this.storageNotice = "Sync storage full or busy. Saved board area for this video only.";
            if (!this.settings.streamerMode && this.host.isMounted() && !this.inPip) {
              this.toast.show(this.host.hostElement, this.storageNotice);
            }
          }
        } else if (!res.ok) {
          this.masks.setSessionManualBoardRect(rect);
          this.storageNotice = res.error;
          if (!this.settings.streamerMode && this.host.isMounted() && !this.inPip) {
            this.toast.show(this.host.hostElement, res.error);
          }
        } else {
          this.masks.setSessionManualBoardRect(rect);
        }
      } else {
        this.masks.setSessionManualBoardRect(rect);
      }

      const effectiveManual = this.masks.getEffectiveManualBoardRect();
      if (effectiveManual) {
        this.cvSession.setManualBoardVerification(effectiveManual, verificationMode);
      }

      this.recomputeActivation(false, "auto");
      this.syncFocusMaskLayer();
    });
  }

  async handleSelectionCommit(commit: SelectionCommit): Promise<void> {
    this.selectionTool.stop();
    this.host.setSelectionActive(false);
    this.maskLayer.setSelectionModeActive(false);
    this.syncFocusSuppressed();

    // Remember last-used + Add Mask HUD preferences strictly in memory for this tab session
    // (zero storage writes).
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
    const epoch = this.navEpoch;

    await this.enqueuePresetMutation(async () => {
      if (epoch !== this.navEpoch) return;

      const maskId = this.masks.allocateCompactMaskId();
      const newMask = createMaskDefinition(maskId, commit.rect, this.settings, commit.role, {
        style: commit.style,
        solidVariant: commit.solidVariant,
        verificationMode: probe.verificationMode,
        boardSide: probe.boardSide,
      });
      if (!newMask) {
        this.syncBoardFocusContextOnMaskLayer();
        this.syncQuickTogglePill();
        this.cvSession.syncLoopState();
        return;
      }

      if (probe.verificationMode === "verified") {
        this.cvSession.markManualMaskVerified(newMask.id);
      }

      if (!this.adapter.isEmbed && commit.scope === "channel" && this.currentChannel) {
        const built = this.masks.buildPresetWithAddedMask(
          this.adapter.platform,
          this.currentChannel,
          newMask,
        );
        if (!built.ok) {
          this.storageNotice = built.error;
          if (!this.settings.streamerMode && this.host.isMounted() && !this.inPip) {
            this.toast.show(this.host.hostElement, built.error);
          }
          this.syncBoardFocusContextOnMaskLayer();
          this.syncQuickTogglePill();
          this.cvSession.syncLoopState();
          return;
        }
        const saved = await this.persistChannelPresetSerialized(built.preset);
        if (epoch !== this.navEpoch) return;
        if (saved) {
          this.masks.setChannelPreset(saved);
          this.storageNotice = null;
        } else {
          this.masks.addSessionMask(newMask);
          this.storageNotice = "Sync storage full or busy. Saved mask for this video only.";
          if (!this.settings.streamerMode && this.host.isMounted() && !this.inPip) {
            this.toast.show(this.host.hostElement, this.storageNotice);
          }
        }
      } else {
        this.masks.addSessionMask(newMask);
      }

      this.recomputeActivation(true);
    });
  }

  async handlePopupMessage(message: PopupToContentMessage): Promise<ContentResponse> {
    switch (message.type) {
      case "KB_GET_STATUS":
        this.checkForVideoSwap();
        return { ok: true, status: this.buildStatus() };

      case "KB_RESCAN":
        if (
          this.activation.reason !== "tab_override_paused" &&
          (this.isAutoDetectEffective() || this.isBoardDetectEffective())
        ) {
          this.cvSession.rescan();
        }
        return { ok: true, status: this.buildStatus() };

      case "KB_TOGGLE_TAB_ACTIVE": {
        if (this.activation.active) {
          this.tabOverride = "paused";
        } else if (this.tabOverride === "paused") {
          const withoutOverride = evaluateActivation({
            settings: this.settings,
            context: this.buildMatchContext(),
            hasActiveMasks: this.masks.hasAnyStoredOrActiveMasks(),
            tabOverride: null,
          });
          this.tabOverride = withoutOverride.active ? null : "active";
        } else {
          this.tabOverride = "active";
        }
        this.recomputeActivation(true);
        return { ok: true, status: this.buildStatus() };
      }

      case "KB_SET_CHANNEL_RULE": {
        if (this.adapter.isEmbed || !this.currentChannel) {
          return { ok: false, error: "Channel rules require a recognized channel." };
        }
        const prevAutoEffective = this.isAutoDetectEffective();
        const prevBoardDetectEffective = this.isBoardDetectEffective();
        const nextRules = updateChannelRules(
          this.settings.channelRules,
          this.adapter.platform,
          this.currentChannel.channelId,
          message.rule,
        );
        // Clear any route-scoped session override so the chosen persistent rule takes effect immediately.
        this.tabOverride = null;
        this.settings = await saveSettings({ channelRules: nextRules });
        this.applySettingsChange(prevAutoEffective, prevBoardDetectEffective);
        return { ok: true, status: this.buildStatus() };
      }

      case "KB_UPDATE_SETTINGS": {
        // Popup persists once via saveSettings(); apply in-memory here to avoid double storage.sync writes.
        const prevAutoEffective = this.isAutoDetectEffective();
        const prevBoardDetectEffective = this.isBoardDetectEffective();
        const prevAutoSetting = this.settings.autoDetectEnabled;
        const prevQuickEnabled = this.settings.quickToggleEnabled;
        const prevQuickScope = this.settings.quickToggleScope;
        this.settings = normalizeUserSettings({ ...this.settings, ...message.patch });
        if (!prevAutoSetting && this.settings.autoDetectEnabled) {
          // Re-enabling Auto-Detect clears per-video dismissed/muted auto masks so detection starts fresh.
          this.masks.clearAutoSuppressionsAndMutes();
        }
        if (
          prevQuickEnabled !== this.settings.quickToggleEnabled ||
          prevQuickScope !== this.settings.quickToggleScope
        ) {
          this.quickToggleRevealed = false;
        }
        this.applySettingsChange(prevAutoEffective, prevBoardDetectEffective);
        return { ok: true, status: this.buildStatus() };
      }

      case "KB_START_SELECTION": {
        const status = this.buildStatus();
        if (
          status.state === "excluded_shorts" ||
          status.state === "no_video" ||
          status.state === "pip_paused"
        ) {
          return { ok: false, error: "Selection is unavailable on this page." };
        }

        if (!this.activation.active) {
          this.tabOverride = "active";
          this.recomputeActivation(false);
        }

        this.cvSession.stopTimers();
        this.ensureCanvasProbeRun();
        const video = this.adapter.getVideoElement();
        if (video) {
          this.ensureMountedForVideo(video);
          this.videoObserver.recomputeGeometry();
        }
        this.guessPicker.close();
        this.setPopupHoverHighlight(null);
        this.resetQuickToggleRevealed();
        this.peekController.reset();
        this.host.setSelectionActive(true);
        this.maskLayer.setSelectionModeActive(true);
        this.focusMaskLayer.setSuppressed(true);
        this.syncBoardFocusContextOnMaskLayer();

        const canvasDegraded = this.frameSampler.isDegraded();
        const remembered = this.lastSelectionHudPrefs;

        const role = remembered?.role ?? message.role ?? "eval";
        const requestedStyle = remembered?.style ?? message.style ?? this.settings.defaultMaskStyle;
        const solidVariant =
          remembered !== null
            ? (remembered.solidVariant ?? this.settings.defaultSolidVariant)
            : (message.solidVariant ?? this.settings.defaultSolidVariant);
        const preferredScope = remembered?.scope;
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
        });
        this.syncQuickTogglePill();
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
          customColor: message.customColor,
        });
        return { ok: true, status: this.buildStatus() };

      case "KB_SWITCH_LAYOUT":
        return await this.handleSwitchLayout(message.variantId);

      case "KB_CREATE_LAYOUT":
        return await this.handleCreateLayout(message.name);

      case "KB_RENAME_LAYOUT":
        return await this.handleRenameLayout(message.variantId, message.name);

      case "KB_DELETE_LAYOUT":
        return await this.handleDeleteLayout(message.variantId);

      case "KB_SET_BOARD_FOCUS": {
        const prevAuto = this.isAutoDetectEffective();
        const prevBoardDetect = this.isBoardDetectEffective();
        this.settings = await saveSettings({ boardFocusEnabled: Boolean(message.enabled) });
        this.applySettingsChange(prevAuto, prevBoardDetect);
        if (
          this.settings.boardFocusEnabled &&
          this.resolveEffectiveBoardRect() === null &&
          (this.isAutoDetectEffective() || this.isBoardDetectEffective())
        ) {
          this.cvSession.rescan();
        }
        this.syncFocusMaskLayer();
        return { ok: true, status: this.buildStatus() };
      }

      case "KB_START_BOARD_PICK": {
        const status = this.buildStatus();
        if (
          status.state === "excluded_shorts" ||
          status.state === "no_video" ||
          status.state === "pip_paused"
        ) {
          return { ok: false, error: "Board Focus selection is unavailable on this page." };
        }

        if (!this.activation.active) {
          this.tabOverride = "active";
          this.recomputeActivation(false);
        }

        this.cvSession.stopTimers();
        this.ensureCanvasProbeRun();
        const video = this.adapter.getVideoElement();
        if (video) {
          this.ensureMountedForVideo(video);
          this.videoObserver.recomputeGeometry();
        }
        this.guessPicker.close();
        this.setPopupHoverHighlight(null);
        this.resetQuickToggleRevealed();
        this.peekController.reset();
        this.host.setSelectionActive(true);
        this.maskLayer.setSelectionModeActive(true);
        this.focusMaskLayer.setSuppressed(true);
        this.syncBoardFocusContextOnMaskLayer();

        const canvasDegraded = this.frameSampler.isDegraded();
        let detectedBoards: NormalizedRect[] = [];
        if (!canvasDegraded) {
          const activeVideo = this.videoObserver.getVideo() ?? video;
          const frame = activeVideo ? this.captureCvVideoFrame(activeVideo) : null;
          if (frame) {
            detectedBoards = detectChessboards(frame).map((board) => board.rect);
          }
        }

        this.selectionTool.start({
          mode: "board",
          channelId: this.adapter.isEmbed ? null : (this.currentChannel?.channelId ?? null),
          canvasDegraded,
          scope: message.scope,
          forceVideoScope: Boolean(this.adapter.isEmbed),
          detectedBoards,
        });
        this.syncQuickTogglePill();
        return { ok: true };
      }

      case "KB_CLEAR_BOARD_RECT":
        return await this.handleClearBoardRect();

      case "KB_TOGGLE_MASK_HIDDEN":
        await this.handleToggleMaskHidden(message.maskId, message.scope, message.hidden);
        return { ok: true, status: this.buildStatus() };

      case "KB_HIGHLIGHT_MASK":
        if (!this.activation.active || this.activation.reason === "tab_override_paused") {
          this.setPopupHoverHighlight(null);
          return { ok: true };
        }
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

  private resolveMaskRectById(maskId: string): NormalizedRect | null {
    const manual = this.masks.findManualMask(maskId);
    if (manual) return manual.mask.rect;
    const auto = this.masks.getAutoMasks().find((m) => m.id === maskId);
    if (auto) return auto.rect;
    return null;
  }

  private setPopupHoverHighlight(maskId: string | null): void {
    const ghostRect = maskId !== null ? this.resolveMaskRectById(maskId) : null;
    this.maskLayer.setPopupHoverHighlight(maskId, ghostRect);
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

  private handleQuickTogglePointerMove = (): void => {
    this.quickTogglePill.notifyPointerActivity();
  };

  private attachQuickTogglePointerHost(host: HTMLElement | null): void {
    if (this.quickTogglePointerHost === host) return;
    if (this.quickTogglePointerHost) {
      this.quickTogglePointerHost.removeEventListener(
        "pointermove",
        this.handleQuickTogglePointerMove,
      );
    }
    this.quickTogglePointerHost = host;
    if (this.quickTogglePointerHost) {
      this.quickTogglePointerHost.addEventListener(
        "pointermove",
        this.handleQuickTogglePointerMove,
        { passive: true },
      );
    }
  }

  private enqueuePresetMutation<T>(fn: () => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => fn();
    const task = this.presetMutationQueue.then(run, run);
    this.presetMutationQueue = task.catch(() => {
      // Keep queue healthy if an unexpected error occurs.
    });
    return task;
  }

  private recordLocalPresetSave(key: string, preset: ChannelPreset | null): void {
    const normalized = preset ? normalizeChannelPreset(preset) : null;
    const json = JSON.stringify(normalized);
    const list = this.recentLocalPresetSaves.get(key) ?? [];
    list.push(json);
    if (list.length > 8) {
      list.shift();
    }
    this.recentLocalPresetSaves.set(key, list);
  }

  private consumeMatchingLocalPresetSave(key: string, nextJson: string): boolean {
    const list = this.recentLocalPresetSaves.get(key);
    if (!list || list.length === 0) return false;
    const idx = list.indexOf(nextJson);
    if (idx === -1) return false;
    list.splice(0, idx + 1);
    if (list.length === 0) {
      this.recentLocalPresetSaves.delete(key);
    }
    return true;
  }

  private async persistChannelPresetSerialized(
    preset: ChannelPreset,
  ): Promise<ChannelPreset | null> {
    const normalized = normalizeChannelPreset(preset);
    if (!normalized) return null;
    const key = createChannelPresetKey(normalized.platform, normalized.channelId);
    this.recordLocalPresetSave(key, normalized);
    const saved = await saveChannelPreset(normalized);
    if (!saved) {
      this.consumeMatchingLocalPresetSave(key, JSON.stringify(normalized));
      return null;
    }
    return saved;
  }

  private async deleteChannelPresetSerialized(
    platform: PlatformId,
    channelId: string,
  ): Promise<boolean> {
    const key = createChannelPresetKey(platform, channelId);
    this.recordLocalPresetSave(key, null);
    const removed = await deleteChannelPreset(platform, channelId);
    if (!removed) {
      this.consumeMatchingLocalPresetSave(key, "null");
      return false;
    }
    return true;
  }

  private isMaskEffectivelyPeeking(maskId: string): boolean {
    if (this.peekController.isMaskPeeking(maskId)) return true;
    return this.quickToggleRevealed && this.getQuickToggleTargetIds().includes(maskId);
  }

  private resetQuickToggleRevealed(): void {
    if (!this.quickToggleRevealed) return;
    this.quickToggleRevealed = false;
    this.syncEffectiveMaskPeeking();
    this.syncFocusSuppressed();
    this.syncBoardFocusContextOnMaskLayer();
  }

  private handleQuickToggleClick(): void {
    if (!this.activation.active || this.settings.streamerMode || this.selectionTool.isActive()) {
      return;
    }
    this.quickToggleRevealed = !this.quickToggleRevealed;
    if (this.quickToggleRevealed) {
      this.guessPicker.close();
    }
    this.syncEffectiveMaskPeeking();
    this.syncFocusSuppressed();
    this.syncBoardFocusContextOnMaskLayer();
    this.syncQuickTogglePill();
  }

  private getQuickToggleTargetIds(): string[] {
    const rendered = this.getRenderedMasks();
    const scope = this.settings.quickToggleScope;
    if (scope === "all") {
      return rendered.map((m) => m.id);
    }
    if (scope === "auto") {
      return rendered.filter((m) => m.id.startsWith("auto:")).map((m) => m.id);
    }
    return rendered.filter((m) => !m.id.startsWith("auto:")).map((m) => m.id);
  }

  private syncEffectiveMaskPeeking(): void {
    const effective = new Set<string>(this.lastPeekedMaskIds);
    if (this.quickToggleRevealed) {
      for (const id of this.getQuickToggleTargetIds()) {
        effective.add(id);
      }
    }
    this.maskLayer.setPeekingState(effective);
  }

  private syncFocusSuppressed(): void {
    const suppressed =
      this.selectionTool.isActive() ||
      (this.quickToggleRevealed && this.settings.quickToggleScope === "all");
    this.focusMaskLayer.setSuppressed(suppressed);
  }

  private getCurrentVideoAspectRatio(): number {
    const contentRect = this.videoObserver.getContentRect();
    const video = this.videoObserver.getVideo() ?? this.adapter.getVideoElement();
    if (video && video.videoWidth > 0 && video.videoHeight > 0) {
      return video.videoWidth / video.videoHeight;
    }
    if (contentRect && contentRect.width > 0 && contentRect.height > 0) {
      return contentRect.width / contentRect.height;
    }
    return 16 / 9;
  }

  private computeHiddenFocusEvalMaskIds(
    focusedBoardRect: NormalizedRect | null,
    videoAspectRatio = this.getCurrentVideoAspectRatio(),
  ): Set<string> {
    const hidden = new Set<string>();
    if (!focusedBoardRect || !this.focusMaskLayer.isVisible()) {
      return hidden;
    }
    const rendered = this.getRenderedMasks();
    const evalMasks = rendered.filter((m) => m.role === "eval");
    const totalEvalCount = evalMasks.length;

    for (const mask of evalMasks) {
      if (!isMaskSubsumedByBoardFocus(mask.rect, focusedBoardRect)) continue;
      const maskBoardRect = this.cvSession.getEvalMaskBoardRect(mask.id);
      const belongsToFocused = isEvalMaskBelongingToFocusedBoard(mask, focusedBoardRect, {
        maskBoardRect,
        videoAspectRatio,
        totalEvalCount,
      });
      if (!belongsToFocused) {
        hidden.add(mask.id);
      }
    }
    return hidden;
  }

  private syncBoardFocusContextOnMaskLayer(): void {
    const visible = this.focusMaskLayer.isVisible();
    const focusedBoardRect = visible ? this.resolveEffectiveBoardRect() : null;
    const hiddenEvalIds = this.computeHiddenFocusEvalMaskIds(focusedBoardRect);
    this.maskLayer.setBoardFocusContext(visible, focusedBoardRect, hiddenEvalIds);
    this.syncFocusEvalUnderlays();
  }

  private syncFocusEvalUnderlays(): void {
    const quickRevealedIds =
      this.quickToggleRevealed && this.settings.quickToggleScope !== "all"
        ? new Set(this.getQuickToggleTargetIds())
        : null;
    const evalRects: NormalizedRect[] = [];
    for (const mask of this.getRenderedMasks()) {
      if (mask.role !== "eval") continue;
      if (quickRevealedIds?.has(mask.id)) continue;
      evalRects.push(mask.rect);
    }
    this.focusMaskLayer.setEvalUnderlayRects(evalRects);
  }

  private syncQuickTogglePill(): void {
    const rendered = this.getRenderedMasks();
    const scope = this.settings.quickToggleScope;
    const targetCount =
      scope === "all"
        ? rendered.length + (this.focusMaskLayer.isActive() ? 1 : 0)
        : scope === "auto"
          ? rendered.filter((m) => m.id.startsWith("auto:")).length
          : rendered.filter((m) => !m.id.startsWith("auto:")).length;

    if (targetCount === 0 && this.quickToggleRevealed) {
      this.resetQuickToggleRevealed();
    }

    const activeMaskCssRects: PixelRect[] = [];
    for (const candidate of this.maskLayer.getMaskCandidates()) {
      if (candidate.cssRect) {
        activeMaskCssRects.push(candidate.cssRect);
      }
    }

    const visible =
      this.settings.quickToggleEnabled &&
      !this.settings.streamerMode &&
      !this.selectionTool.isActive() &&
      this.activation.active &&
      !this.isExcluded &&
      !this.inPip &&
      this.currentVideoId !== null &&
      targetCount > 0;

    this.quickTogglePill.update({
      enabled: this.settings.quickToggleEnabled,
      scope,
      revealed: this.quickToggleRevealed,
      visible,
      contentRect: this.videoObserver.getContentRect(),
      activeMaskCssRects,
    });
  }

  private handleVisibilityChange = (): void => {
    if (document.visibilityState !== "visible") {
      this.setPopupHoverHighlight(null);
      this.cvSession.stopTimers();
      return;
    }
    this.cvSession.syncLoopState("wake");
  };

  private handleCanvasDegraded(status: CanvasProbeStatus): void {
    this.cvSession.suspend();
    this.masks.clearAutoMasks();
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

  private getEffectiveChannelIdHint(): string | null {
    return this.currentChannel?.channelId ?? this.currentMetadata.embedChannelHint ?? null;
  }

  private isPausedSessionWithFrozenAuto(): boolean {
    return (
      this.activation.reason === "tab_override_paused" &&
      this.settings.enabled &&
      this.settings.autoDetectEnabled &&
      !this.isExcluded &&
      !this.inPip &&
      !this.frameSampler.isDegraded() &&
      this.currentVideoId !== null
    );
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

  private isBoardDetectEffective(): boolean {
    const modeAllowsAuto =
      this.settings.activationMode !== "manual_only" ||
      this.activation.reason === "channel_rule_allow";
    return (
      this.activation.active &&
      !this.activation.dormant &&
      this.settings.boardFocusEnabled &&
      modeAllowsAuto &&
      !this.isExcluded &&
      !this.inPip &&
      !this.frameSampler.isDegraded() &&
      this.currentVideoId !== null
    );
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

  private applySettingsChange(
    wasAutoDetectEffective = false,
    wasBoardDetectEffective = false,
  ): void {
    this.maskLayer.setSettings(this.settings);

    if (this.settings.streamerMode) {
      this.quickToggleRevealed = false;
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
    const modeAllowsDetection =
      currentRule !== "block" &&
      (this.settings.activationMode !== "manual_only" || currentRule === "allow");
    const allowEvalCv = this.settings.autoDetectEnabled && modeAllowsDetection;
    const allowBoardCv = this.settings.boardFocusEnabled && modeAllowsDetection;

    if (!allowEvalCv) {
      this.cvSession.resetAutoTracker();
      this.masks.clearAutoMasks();
    } else if (this.masks.getAutoMasks().length > 0) {
      this.masks.refreshAutoMaskStylesFromSettings(this.settings);
    }

    if (!allowBoardCv) {
      this.cvSession.resetStandaloneBoardTracker();
    }

    if (!allowEvalCv && !allowBoardCv) {
      this.cvSession.stopTimers();
    }

    const triggerCvWake =
      (!wasAutoDetectEffective && allowEvalCv) || (!wasBoardDetectEffective && allowBoardCv);
    this.recomputeActivation(true, triggerCvWake ? "wake" : "auto");
    this.syncEffectiveMaskPeeking();
    this.syncFocusMaskLayer();
  }

  private buildMatchContext(): PageMatchContext {
    const channelId = this.getEffectiveChannelIdHint();
    return {
      platform: this.adapter.platform,
      twitchCategory: this.currentMetadata.twitchCategory,
      title: this.currentMetadata.title,
      channelDisplayName: this.currentChannel?.displayName ?? null,
      channelId,
      hasSavedPreset: !this.adapter.isEmbed && this.masks.hasChannelPresetMasks(),
      hasBundledPreset:
        this.bundledPreset !== null || hasBundledChannelPreset(this.adapter.platform, channelId),
      hasCachedDetection: !this.adapter.isEmbed && (this.cachedChannelRois?.rois.length ?? 0) > 0,
    };
  }

  private recomputeActivation(
    forceResample = false,
    cvAction: CvActivationAction = "auto",
  ): void {
    const prevActive = this.activation.active;
    const prevReason = this.activation.reason;

    this.activation = evaluateActivation({
      settings: this.settings,
      context: this.buildMatchContext(),
      hasActiveMasks:
        this.masks.hasAnyStoredOrActiveMasks() || this.masks.getEffectiveManualBoardRect() !== null,
      tabOverride: this.tabOverride,
    });

    this.updateProgressBarShield();

    if (this.isExcluded || !this.currentVideoId) {
      this.cvSession.stopTimers();
      this.clearRebindTimer();
      if (prevActive || this.host.isMounted()) {
        this.suspendActiveOverlay();
      }
      void notifyBackgroundBadge(0);
      return;
    }

    if (!this.activation.active) {
      if (this.activation.reason === "tab_override_paused" && this.settings.enabled) {
        this.pauseOverlaySession();
        return;
      }
      // True teardown: !settings.enabled, dormant_non_chess, channel_rule_block, manual_only_dormant.
      this.cvSession.stopTimers();
      this.clearRebindTimer();
      if (prevActive || this.host.isMounted()) {
        this.suspendActiveOverlay();
      }
      void notifyBackgroundBadge(0);
      return;
    }

    const wakingFromPausedSession =
      !prevActive && prevReason === "tab_override_paused" && this.host.isMounted();

    // Active: mount overlay lazily (or recover from a swapped/detached <video>).
    const adapterVideo = this.adapter.getVideoElement();
    const observedVideo = this.videoObserver.getVideo();
    const video = adapterVideo && adapterVideo.isConnected ? adapterVideo : observedVideo;
    if (video && video.isConnected) {
      this.ensureMountedForVideo(video);
    }

    if (wakingFromPausedSession) {
      this.host.setVisible(!this.inPip);
      this.videoObserver.recomputeGeometry();
    }

    this.syncMasksToOverlay(forceResample || !prevActive, false);
    this.syncFocusMaskLayer();

    if (cvAction === "rescan") {
      this.cvSession.rescan();
    } else if (cvAction === "wake") {
      this.cvSession.syncLoopState("wake");
    } else if (cvAction === "auto") {
      this.cvSession.syncLoopState(!prevActive ? "wake" : undefined);
    } else {
      this.cvSession.syncLoopState();
    }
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

  /**
   * Non-destructive Pause: halt all CV timers (0% CPU), dismiss transient overlays,
   * clear badge, and visually hide the Shadow DOM host while preserving host mount,
   * videoObserver attachment, frozen autoMasks, and CV/manual trackers for frame-0 Wake.
   */
  private pauseOverlaySession(): void {
    this.cvSession.stopTimers();
    this.clearRebindTimer();
    this.clearResampleTimers();
    this.selectionTool.stop();
    this.guessPicker.close();
    this.guessPicker.clearGradeOutline();
    this.host.setElevated(false);
    this.setPopupHoverHighlight(null);
    this.maskLayer.setSelectionModeActive(false);
    this.quickToggleRevealed = false;
    this.quickTogglePill.hide();
    this.focusMaskLayer.setSuppressed(false);
    this.focusMaskLayer.setPeeking(false);
    this.syncBoardFocusContextOnMaskLayer();
    this.peekController.reset();
    this.toast.hide();
    this.host.setVisible(false);
    void notifyBackgroundBadge(0);
  }

  private suspendActiveOverlay(): void {
    this.cvSession.suspend();
    this.clearRebindTimer();
    this.clearResampleTimers();
    this.selectionTool.stop();
    this.guessPicker.close();
    this.guessPicker.clearGradeOutline();
    this.host.setElevated(false);
    this.setPopupHoverHighlight(null);
    this.maskLayer.setSelectionModeActive(false);
    this.quickToggleRevealed = false;
    this.quickTogglePill.hide();
    this.attachQuickTogglePointerHost(null);
    this.focusMaskLayer.setSuppressed(false);
    this.focusMaskLayer.setPeeking(false);
    this.focusMaskLayer.clear();
    this.maskLayer.setBoardFocusContext(false, null);
    this.peekController.reset();
    this.toast.hide();
    this.masks.clearAutoMasks();
    this.lastRenderedMasksSignature = "";
    this.maskLayer.setMasks([], { animateExit: false });
    this.maskLayer.invalidateFillCache();
    this.videoObserver.detach();
    this.maskLayer.attachProximityHost(null);
    this.host.unmount();
    this.inPip = false;
  }

  private handleVideoDetached(): void {
    this.cvSession.stopTimers();
    this.lastSampledRectSize = null;
    this.maskLayer.attachProximityHost(null);
    this.attachQuickTogglePointerHost(null);
    this.quickTogglePill.hide();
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
      this.cvSession.syncLoopState("wake");
    }
  }

  private schedulePlayerRebind(epoch: number, attempt: number): void {
    if (
      epoch !== this.navEpoch ||
      this.isExcluded ||
      !this.activation.active ||
      !this.currentVideoId
    ) {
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
        this.cvSession.syncLoopState("wake");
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
    this.quickToggleRevealed = false;
    this.quickTogglePill.hide();
    this.focusMaskLayer.setSuppressed(false);
    this.focusMaskLayer.setPeeking(false);
    this.focusMaskLayer.clear();
    this.maskLayer.setBoardFocusContext(false, null);
    this.peekController.reset();
    this.toast.hide();

    this.currentChannel = null;
    this.currentMetadata = {
      title: null,
      titleFromDom: false,
      twitchCategory: null,
      embedChannelHint: null,
    };
    this.cachedChannelRois = null;
    this.bundledPreset = null;
    this.tabOverride = null;
    this.pendingChannelLoad = false;
    this.storageNotice = null;
    this.recentLocalPresetSaves.clear();
    this.masks.resetRouteState();
    this.cvSession.resetRouteState();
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
    const initialLoad = this.pollForVideoAndMetadata(epoch, videoId, 0);
    if (initialLoad) {
      await initialLoad;
    }
  }

  private pollForVideoAndMetadata(
    epoch: number,
    videoId: string,
    attempt: number,
  ): Promise<void> | null {
    if (epoch !== this.navEpoch || this.isExcluded) return null;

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
    let channelLoadPromise: Promise<void> | null = null;
    if (channel && channel.channelId !== this.currentChannel?.channelId) {
      this.currentChannel = channel;
      this.bundledPreset = findBundledChannelPreset(this.adapter.platform, channel.channelId);
      channelChanged = true;
      this.pendingChannelLoad = true;
      channelLoadPromise = this.loadPresetAndCacheForChannel(epoch, channel.channelId);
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
      // Avoid firing a duplicate synchronous CV tick on attempt 0 or right before channel presets/cache load.
      const cvAction: CvActivationAction =
        channelLoadPromise !== null ? "none" : attempt === 0 ? "none" : "auto";
      this.recomputeActivation(false, cvAction);
    }

    const video = this.adapter.getVideoElement();
    if (video && video.isConnected && this.activation.active) {
      this.ensureMountedForVideo(video);
      if (channelLoadPromise === null) {
        this.cvSession.syncLoopState(attempt === 0 ? "load" : undefined);
      }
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
        void this.pollForVideoAndMetadata(epoch, videoId, attempt + 1);
      }, delayMs);
    }

    return channelLoadPromise;
  }

  private ensureMountedForVideo(video: HTMLVideoElement): void {
    if (!video.isConnected) return;
    const container = this.adapter.getOverlayContainer(video);
    if (!container || !container.isConnected) return;

    this.host.mount(container);
    this.host.setVisible(this.activation.active && !this.inPip);
    this.maskLayer.attachProximityHost(container);
    this.attachQuickTogglePointerHost(container);

    if (this.videoObserver.getVideo() !== video) {
      this.suppressAttachReadyCv = true;
      try {
        this.videoObserver.attach(video, container);
      } finally {
        this.suppressAttachReadyCv = false;
      }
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

    this.pendingChannelLoad = false;
    this.masks.setChannelPreset(preset);
    this.cachedChannelRois = cachedRois;
    this.recomputeActivation(true, "none");
    this.cvSession.syncLoopState("load");
  }

  private async persistLockedRois(
    bars: readonly TrackedEvalBar[],
    frameAspect: number,
  ): Promise<void> {
    if (this.adapter.isEmbed || !this.currentChannel || bars.length === 0) return;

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

  private resolveEffectiveBoardRect(): NormalizedRect | null {
    const manualBoard = this.masks.getEffectiveManualBoardRect();
    if (manualBoard) {
      if (
        (this.isAutoDetectEffective() || this.isBoardDetectEffective()) &&
        !this.cvSession.isManualBoardVisible(manualBoard)
      ) {
        return null;
      }
      return manualBoard;
    }
    return this.cvSession.getPrimaryBoardRect();
  }

  private syncFocusMaskLayer(): void {
    const effectiveEnabled =
      this.settings.boardFocusEnabled &&
      this.activation.active &&
      !this.isExcluded &&
      !this.inPip &&
      this.currentVideoId !== null;
    const effectiveBoardRect = effectiveEnabled ? this.resolveEffectiveBoardRect() : null;

    this.focusMaskLayer.setConfig({
      enabled: effectiveEnabled,
      style: this.settings.boardFocusStyle,
      color: this.settings.boardFocusColor,
    });
    this.focusMaskLayer.updateContentRect(this.videoObserver.getContentRect());
    this.focusMaskLayer.setBoardRect(effectiveBoardRect);
    this.syncFocusEvalUnderlays();
    this.syncFocusSuppressed();
    this.syncBoardFocusContextOnMaskLayer();
    this.syncQuickTogglePill();
  }

  private handleCvTickComplete(update: CvTickRenderUpdate): void {
    const { renderedMasks, frame, largeSceneChange } = update;
    const signature = this.masks.computeMasksSignature(renderedMasks);
    if (signature !== this.lastRenderedMasksSignature) {
      this.lastRenderedMasksSignature = signature;
      this.maskLayer.setMasks(renderedMasks, { animateExit: true });
      this.maskLayer.updateContentRect(this.videoObserver.getContentRect());
      this.syncEffectiveMaskPeeking();

      if (renderedMasks.length > 0 && !this.inPip) {
        this.maskLayer.refreshFills(
          () => this.captureCurrentVideoFrame(SNAP_FRAME_MAX_WIDTH, SNAP_FRAME_MAX_HEIGHT) ?? frame,
          false,
        );
        void this.maybeShowFirstRunToast();
      } else {
        this.clearResampleTimers();
        if (!this.focusMaskLayer.isActive()) {
          this.peekController.reset();
        }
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

    this.syncFocusMaskLayer();
  }

  private syncMasksToOverlay(forceResample: boolean, animateExit = false): void {
    if (!this.activation.active) {
      this.lastRenderedMasksSignature = "";
      this.maskLayer.setMasks([], { animateExit: false });
      this.syncQuickTogglePill();
      void notifyBackgroundBadge(0);
      return;
    }

    const masks = this.getRenderedMasks();
    this.lastRenderedMasksSignature = this.masks.computeMasksSignature(masks);
    this.maskLayer.setMasks(masks, { animateExit });
    this.maskLayer.updateContentRect(this.videoObserver.getContentRect());
    this.syncEffectiveMaskPeeking();
    this.syncBoardFocusContextOnMaskLayer();

    if (masks.length > 0 && !this.inPip) {
      if (masks.some((m) => m.style === "sampled")) {
        this.ensureCanvasProbeRun();
      }
      this.maskLayer.refreshFills(() => this.captureCurrentVideoFrame(), forceResample);
      this.scheduleSettleResample();
      void this.maybeShowFirstRunToast();
    } else {
      this.clearResampleTimers();
      if (!this.focusMaskLayer.isActive()) {
        this.peekController.reset();
      }
      this.guessPicker.close();
    }

    this.syncQuickTogglePill();
    void notifyBackgroundBadge(masks.length);
  }

  private handleMaskClick(mask: MaskDefinition, cssRect: PixelRect | null): void {
    if (!this.activation.active || this.settings.streamerMode) return;
    if (this.quickToggleRevealed && this.getQuickToggleTargetIds().includes(mask.id)) {
      return;
    }
    if (
      this.focusMaskLayer.isVisible() &&
      this.computeHiddenFocusEvalMaskIds(this.resolveEffectiveBoardRect()).has(mask.id)
    ) {
      return;
    }

    if (
      this.isGuessEvalEffective() &&
      mask.role === "eval" &&
      !this.isMaskEffectivelyPeeking(mask.id)
    ) {
      this.host.setElevated(true);
      this.maskLayer.setGuessHighlight(mask.id);
      this.guessPicker.open(mask.id, cssRect ?? this.maskLayer.getMaskCssRect(mask.id), {
        contentRect: this.videoObserver.getContentRect(),
      });
      return;
    }

    this.peekController.triggerTimedPeek(mask.id, undefined, {
      peekBoardFocus: this.focusMaskLayer.isActive(),
    });
  }

  private handleMaskHoverChange(mask: MaskDefinition, hovering: boolean): void {
    if (!this.activation.active || this.settings.streamerMode) {
      this.peekController.setHoveringMask(mask.id, false);
      return;
    }
    if (
      hovering &&
      this.focusMaskLayer.isVisible() &&
      this.computeHiddenFocusEvalMaskIds(this.resolveEffectiveBoardRect()).has(mask.id)
    ) {
      this.peekController.setHoveringMask(mask.id, false);
      return;
    }

    // Do not auto-reveal eval bars on hover when Guess-the-Eval is active (prevents accidental spoilers).
    if (hovering && this.isGuessEvalEffective() && mask.role === "eval") {
      return;
    }

    this.peekController.setHoveringMask(mask.id, hovering);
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
    this.guessPicker.open(maskId, cssRect, {
      anchorPoint: pointerHost,
      contentRect: this.videoObserver.getContentRect(),
    });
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
    this.peekController.triggerTimedPeek(maskId, result.revealDurationMs, {
      peekBoardFocus: this.focusMaskLayer.isActive(),
    });
  }

  private handleGeometryChange(contentRect: PixelRect | null): void {
    this.maskLayer.updateContentRect(contentRect);
    this.focusMaskLayer.updateContentRect(contentRect);
    this.selectionTool.updateLayout();
    this.syncBoardFocusContextOnMaskLayer();
    this.syncQuickTogglePill();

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
    if (!this.suppressAttachReadyCv && !this.pendingChannelLoad) {
      this.cvSession.syncLoopState("load");
    }
  }

  private handleVideoSeeked(): void {
    if (!this.activation.active || this.inPip) return;
    this.cvSession.syncLoopState("seek");
  }

  private handlePlaybackStateChange(playing: boolean): void {
    if (!this.activation.active || this.inPip) return;
    if (playing) {
      this.cvSession.syncLoopState("play");
    } else {
      this.cvSession.pausePlaybackTimers();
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
      this.cvSession.stopTimers();
      this.selectionTool.stop();
      this.guessPicker.close();
      this.guessPicker.clearGradeOutline();
      this.host.setElevated(false);
      this.setPopupHoverHighlight(null);
      this.maskLayer.setSelectionModeActive(false);
      this.quickTogglePill.hide();
      this.focusMaskLayer.setSuppressed(false);
      this.focusMaskLayer.setPeeking(false);
      this.syncBoardFocusContextOnMaskLayer();
      this.peekController.reset();
      this.toast.hide();
      this.host.setVisible(false);
    } else {
      this.host.setVisible(this.activation.active);
      this.videoObserver.scheduleGeometryUpdate();
      if (this.activation.active && this.getRenderedMasks().length > 0) {
        this.maskLayer.refreshFills(() => this.captureCurrentVideoFrame(), true);
      }
      this.syncFocusMaskLayer();
      this.cvSession.syncLoopState("wake");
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

  private probeManualBoardVerification(
    rect: NormalizedRect,
    fromDetectedBoard: boolean,
  ): "verified" | "static" {
    if (fromDetectedBoard) {
      return "verified";
    }
    if (this.frameSampler.isDegraded()) {
      return "static";
    }
    const video = this.videoObserver.getVideo() ?? this.adapter.getVideoElement();
    const frame = video ? this.captureCvVideoFrame(video) : null;
    if (!frame) {
      return "static";
    }
    return verifyChessboardAtOrInsideRoi(frame, rect) !== null ? "verified" : "static";
  }

  /**
   * Test a manually drawn eval mask once on the current frame:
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

  private async handleUpdateMask(
    maskId: string,
    scope: MaskScope,
    patch: MaskUpdatePatch,
  ): Promise<boolean> {
    if (scope === "auto") {
      const updated = this.masks.updateAutoMaskStyle(
        maskId,
        patch.style,
        patch.solidVariant,
        this.settings,
        patch.customColor,
      );
      if (updated) {
        this.syncMasksToOverlay(true, false);
      }
      return updated;
    }

    if (scope === "session") {
      const result = this.masks.updateSessionMask(
        maskId,
        (existing) => this.resolveMaskUpdatePatch(existing, patch),
        this.settings.defaultSolidVariant,
      );
      if (!result.changed) return false;
      if (result.shouldMarkVerified && result.updatedMask) {
        this.cvSession.markManualMaskVerified(result.updatedMask.id);
      }
      this.recomputeActivation(true, result.rescanRecommended ? "rescan" : "auto");
      return true;
    }

    const epoch = this.navEpoch;
    return this.enqueuePresetMutation(async () => {
      if (epoch !== this.navEpoch) return false;
      if (!this.adapter.isEmbed && this.currentChannel) {
        const result = this.masks.buildPresetWithUpdatedMask(
          maskId,
          (existing) => this.resolveMaskUpdatePatch(existing, patch),
          this.settings.defaultSolidVariant,
        );
        if (!result.changed || !result.nextPreset) {
          if (result.error) {
            this.storageNotice = result.error;
          }
          return false;
        }

        if (result.shouldMarkVerified) {
          this.cvSession.markManualMaskVerified(maskId);
        }

        const saved = await this.persistChannelPresetSerialized(result.nextPreset);
        if (epoch !== this.navEpoch) return false;
        if (saved) {
          this.masks.setChannelPreset(saved);
          this.storageNotice = null;
        } else {
          this.storageNotice = "Sync storage full or busy. Could not save mask changes.";
        }
        this.recomputeActivation(true, result.rescanRecommended ? "rescan" : "auto");
        return true;
      }

      return false;
    });
  }

  private resolveMaskUpdatePatch(
    existing: MaskDefinition,
    patch: MaskUpdatePatch,
  ): MaskUpdatePatch {
    const nextRole = patch.role ?? existing.role;
    if (nextRole !== "eval") {
      return { ...patch, verificationMode: "static", boardSide: null };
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
      this.masks.setAutoMaskMuted(maskId, hidden);
      this.syncMasksToOverlay(!hidden, hidden);
      return;
    }

    await this.handleUpdateMask(maskId, scope, { hidden });
  }

  private async handleDeleteMask(maskId: string, scope: "channel" | "session"): Promise<void> {
    const epoch = this.navEpoch;
    await this.enqueuePresetMutation(async () => {
      if (epoch !== this.navEpoch) return;
      let deleted = false;
      if (scope === "session") {
        deleted = this.masks.deleteSessionMask(maskId);
      } else if (!this.adapter.isEmbed && this.currentChannel) {
        const result = this.masks.buildPresetAfterDeleteMask(maskId);
        if (result.found) {
          deleted = true;
          if (result.shouldDeletePreset) {
            const removed = await this.deleteChannelPresetSerialized(
              this.adapter.platform,
              this.currentChannel.channelId,
            );
            if (epoch !== this.navEpoch) return;
            if (removed) {
              this.masks.setChannelPreset(null);
              this.storageNotice = null;
            } else {
              this.storageNotice = "Sync storage busy. Could not delete channel preset.";
            }
          } else if (result.nextPreset) {
            const saved = await this.persistChannelPresetSerialized(result.nextPreset);
            if (epoch !== this.navEpoch) return;
            if (saved) {
              this.masks.setChannelPreset(saved);
              this.storageNotice = null;
            } else {
              this.storageNotice = "Sync storage full or busy. Could not update channel preset.";
            }
          }
        }
      }

      this.recomputeActivation(false, deleted ? "rescan" : "auto");
    });
  }

  private async handleSwitchLayout(variantId: string): Promise<ContentResponse> {
    const epoch = this.navEpoch;
    return this.enqueuePresetMutation(async () => {
      if (epoch !== this.navEpoch || this.adapter.isEmbed || !this.currentChannel) {
        return { ok: false, error: "Layouts require a recognized channel." };
      }
      const res = this.masks.buildPresetWithSwitchedLayout(variantId);
      if (!res.ok) {
        return { ok: false, error: res.error };
      }
      if (res.changed) {
        const saved = await this.persistChannelPresetSerialized(res.preset);
        if (epoch !== this.navEpoch) {
          return { ok: true, status: this.buildStatus() };
        }
        if (!saved) {
          this.storageNotice = "Sync storage full or busy. Could not switch layout.";
          return { ok: false, error: this.storageNotice };
        }
        this.masks.setChannelPreset(saved);
        this.storageNotice = null;
        this.resetQuickToggleRevealed();
        this.cvSession.resetVerifiedManualTracker();
        this.cvSession.clearManualBoardVerification();
        this.recomputeActivation(true, "rescan");
        this.syncFocusMaskLayer();
      }
      return { ok: true, status: this.buildStatus() };
    });
  }

  private async handleCreateLayout(name: string): Promise<ContentResponse> {
    const epoch = this.navEpoch;
    return this.enqueuePresetMutation(async () => {
      if (epoch !== this.navEpoch || this.adapter.isEmbed || !this.currentChannel) {
        return { ok: false, error: "Layouts require a recognized channel." };
      }
      const res = this.masks.buildPresetWithCreatedLayout(
        this.adapter.platform,
        this.currentChannel,
        name,
      );
      if (!res.ok) {
        return { ok: false, error: res.error };
      }
      const saved = await this.persistChannelPresetSerialized(res.preset);
      if (epoch !== this.navEpoch) {
        return { ok: true, status: this.buildStatus() };
      }
      if (!saved) {
        this.storageNotice = "Sync storage full or busy. Could not create layout.";
        return { ok: false, error: this.storageNotice };
      }
      this.masks.setChannelPreset(saved);
      this.storageNotice = null;
      this.resetQuickToggleRevealed();
      this.cvSession.resetVerifiedManualTracker();
      this.recomputeActivation(true, "rescan");
      this.syncFocusMaskLayer();
      return { ok: true, status: this.buildStatus() };
    });
  }

  private async handleRenameLayout(variantId: string, name: string): Promise<ContentResponse> {
    const epoch = this.navEpoch;
    return this.enqueuePresetMutation(async () => {
      if (epoch !== this.navEpoch || this.adapter.isEmbed || !this.currentChannel) {
        return { ok: false, error: "Layouts require a recognized channel." };
      }
      const res = this.masks.buildPresetWithRenamedLayout(variantId, name);
      if (!res.ok) {
        return { ok: false, error: res.error };
      }
      const saved = await this.persistChannelPresetSerialized(res.preset);
      if (epoch !== this.navEpoch) {
        return { ok: true, status: this.buildStatus() };
      }
      if (!saved) {
        this.storageNotice = "Sync storage full or busy. Could not rename layout.";
        return { ok: false, error: this.storageNotice };
      }
      this.masks.setChannelPreset(saved);
      this.storageNotice = null;
      return { ok: true, status: this.buildStatus() };
    });
  }

  private async handleDeleteLayout(variantId: string): Promise<ContentResponse> {
    const epoch = this.navEpoch;
    return this.enqueuePresetMutation(async () => {
      if (epoch !== this.navEpoch || this.adapter.isEmbed || !this.currentChannel) {
        return { ok: false, error: "Layouts require a recognized channel." };
      }
      const res = this.masks.buildPresetAfterDeleteLayout(variantId);
      if (!res.ok) {
        return { ok: false, error: res.error };
      }
      if (res.shouldDeletePreset) {
        const removed = await this.deleteChannelPresetSerialized(
          this.adapter.platform,
          this.currentChannel.channelId,
        );
        if (epoch !== this.navEpoch) {
          return { ok: true, status: this.buildStatus() };
        }
        if (!removed) {
          this.storageNotice = "Sync storage busy. Could not delete layout.";
          return { ok: false, error: this.storageNotice };
        }
        this.masks.setChannelPreset(null);
        this.storageNotice = null;
      } else if (res.nextPreset) {
        const saved = await this.persistChannelPresetSerialized(res.nextPreset);
        if (epoch !== this.navEpoch) {
          return { ok: true, status: this.buildStatus() };
        }
        if (!saved) {
          this.storageNotice = "Sync storage full or busy. Could not delete layout.";
          return { ok: false, error: this.storageNotice };
        }
        this.masks.setChannelPreset(saved);
        this.storageNotice = null;
      }
      this.resetQuickToggleRevealed();
      this.cvSession.resetVerifiedManualTracker();
      this.cvSession.clearManualBoardVerification();
      this.recomputeActivation(true, "rescan");
      this.syncFocusMaskLayer();
      return { ok: true, status: this.buildStatus() };
    });
  }

  private async handleClearBoardRect(): Promise<ContentResponse> {
    const epoch = this.navEpoch;
    return this.enqueuePresetMutation(async () => {
      if (epoch !== this.navEpoch) {
        return { ok: true, status: this.buildStatus() };
      }
      this.masks.setSessionManualBoardRect(null);
      this.cvSession.clearManualBoardVerification();

      if (
        !this.adapter.isEmbed &&
        this.currentChannel &&
        this.masks.getActiveVariant()?.manualBoardRect
      ) {
        const res = this.masks.buildPresetWithManualBoardRect(
          this.adapter.platform,
          this.currentChannel,
          null,
        );
        if (res.ok) {
          if (res.shouldDeletePreset) {
            const removed = await this.deleteChannelPresetSerialized(
              this.adapter.platform,
              this.currentChannel.channelId,
            );
            if (epoch !== this.navEpoch) {
              return { ok: true, status: this.buildStatus() };
            }
            if (removed) {
              this.masks.setChannelPreset(null);
              this.storageNotice = null;
            } else {
              this.storageNotice = "Sync storage busy. Could not clear channel board area.";
            }
          } else if (res.nextPreset) {
            const saved = await this.persistChannelPresetSerialized(res.nextPreset);
            if (epoch !== this.navEpoch) {
              return { ok: true, status: this.buildStatus() };
            }
            if (saved) {
              this.masks.setChannelPreset(saved);
              this.storageNotice = null;
            } else {
              this.storageNotice = "Sync storage full or busy. Could not clear channel board area.";
            }
          }
        }
      }

      const shouldRescan =
        this.resolveEffectiveBoardRect() === null && this.isBoardDetectEffective();
      this.recomputeActivation(false, shouldRescan ? "rescan" : "auto");
      this.syncFocusMaskLayer();
      return { ok: true, status: this.buildStatus() };
    });
  }

  private async handleClearMasks(): Promise<number> {
    const epoch = this.navEpoch;
    return this.enqueuePresetMutation(async () => {
      if (epoch !== this.navEpoch) return 0;
      const clearRes = this.masks.buildPresetAfterClearActiveMasks();
      if (clearRes.clearedCount === 0) {
        this.resetQuickToggleRevealed();
        this.syncQuickTogglePill();
        return 0;
      }

      if (!this.adapter.isEmbed && this.currentChannel) {
        if (clearRes.shouldDeletePreset) {
          const deleted = await this.deleteChannelPresetSerialized(
            this.adapter.platform,
            this.currentChannel.channelId,
          );
          if (epoch !== this.navEpoch) return clearRes.clearedCount;
          if (deleted) {
            this.masks.setChannelPreset(null);
            this.storageNotice = null;
          } else {
            this.masks.setChannelPreset(null);
            this.storageNotice = "Sync storage busy. Cleared manual masks for this session.";
          }
        } else if (clearRes.nextPreset) {
          const saved = await this.persistChannelPresetSerialized(clearRes.nextPreset);
          if (epoch !== this.navEpoch) return clearRes.clearedCount;
          if (saved) {
            this.masks.setChannelPreset(saved);
            this.storageNotice = null;
          } else {
            this.masks.setChannelPreset(clearRes.nextPreset);
            this.storageNotice = "Sync storage busy. Cleared active layout masks for this session.";
          }
        }
      }

      this.resetQuickToggleRevealed();
      this.cvSession.resetVerifiedManualTracker();

      // Recompute activation and trigger an immediate rescan so any previously blocked
      // AUTO masks re-attach cleanly even when the video is paused.
      this.recomputeActivation(false, "rescan");
      this.syncFocusMaskLayer();
      return clearRes.clearedCount;
    });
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

    const autoDetectActive = this.isAutoDetectEffective();
    const preserveFrozenAuto = this.isPausedSessionWithFrozenAuto();
    const isVerifiedVisible = (id: string) => this.cvSession.isVerifiedManualVisible(id);
    const summaries = this.masks.buildMaskSummaries(autoDetectActive, isVerifiedVisible, {
      preserveFrozenAuto,
    });
    const autoMaskCount = summaries.filter((s) => s.scope === "auto").length;
    const sessionMaskCount = summaries.filter((s) => s.scope === "session").length;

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
      tabOverride: this.tabOverride,
      matchReason: this.activation.match.reason,
      masks: summaries,
      maskCount: summaries.length,
      sessionMaskCount,
      autoMaskCount,
      autoDetectActive,
      autoDetectPhase: autoDetectActive ? this.cvSession.getTrackerSnapshot().phase : "searching",
      suppressedAutoCount: this.masks.getSuppressedAutoRects().length,
      storageNotice: this.storageNotice,
      selecting: this.selectionTool.isActive(),
      canvasReadback: this.frameSampler.getStatus(),
      defaultMaskStyle: this.settings.defaultMaskStyle,
      defaultSolidVariant: this.settings.defaultSolidVariant,
      settings: this.settings,
      shareCode: this.masks.buildShareCodeForActiveMasks({
        platform: this.adapter.platform,
        channelId: this.currentChannel?.channelId ?? null,
        channelDisplayName: this.currentChannel?.displayName ?? null,
        autoDetectEffective: autoDetectActive,
        preserveFrozenAuto,
        isVerifiedVisible,
      }),
      activeVariantId: this.masks.getActiveVariantId(),
      layouts: this.masks.getLayoutsSummary(),
      boardFocusEnabled: this.settings.boardFocusEnabled,
      boardFocusActive: this.focusMaskLayer.isActive(),
      hasManualBoardRect: this.masks.getEffectiveManualBoardRect() !== null,
    };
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

  private clearAllTimers(): void {
    this.clearDomWaitTimer();
    this.clearRebindTimer();
    this.clearResampleTimers();
    this.cvSession.stopTimers();
  }
}
