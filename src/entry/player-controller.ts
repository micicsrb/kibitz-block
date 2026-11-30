/**
 * Unified content orchestrator shared by YouTube, Twitch, and Scoped Embed adapters.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * Enforces Smart Auto chess-only dormancy (zero canvas/timers/overlay while dormant),
 * multi-box layouts, remappable/hover peek, stateless 5-step Guess-the-Eval,
 * Streamer Mode, and YouTube Progress-Bar Spoiler Shield.
 */

import {
  type ActivationDecision,
  evaluateActivation,
  type PageMatchContext,
} from "../core/presets/matcher.js";
import {
  createChannelPresetKey,
  createMaskDefinition,
  DEFAULT_USER_SETTINGS,
  normalizeChannelPreset,
  normalizeUserSettings,
  sanitizeMaskStyle,
  updateMaskDefinition,
} from "../core/presets/schema.js";
import { encodeShareCode } from "../core/presets/share-code.js";
import { gradeEvalGuess } from "../core/sampling/eval-grader.js";
import type {
  ChannelPreset,
  EvalSymbol,
  MaskDefinition,
  MaskFillStyle,
  MaskRole,
  PixelRect,
  SolidColorVariant,
  UserSettings,
} from "../core/types.js";
import type { ChannelInfo, PageMetadata, PlatformAdapter } from "../platforms/adapter.js";
import { FrameSampler } from "../platforms/dom/frame-sampler.js";
import { VideoObserver } from "../platforms/dom/video-observer.js";
import {
  type ContentResponse,
  type MaskSummary,
  notifyBackgroundBadge,
  type PageStatus,
  type PopupToContentMessage,
  registerContentMessageHandler,
} from "../platforms/webext/messaging.js";
import {
  deleteChannelPreset,
  getFirstRunToastShown,
  loadChannelPreset,
  loadSettings,
  markFirstRunToastShown,
  onSyncStorageChanged,
  saveCanvasProbeDiagnostic,
  saveChannelPreset,
  saveSettings,
  SETTINGS_STORAGE_KEY,
} from "../platforms/webext/storage.js";
import { YouTubeProgressBarShield } from "../platforms/youtube/progress-bar.js";
import { GuessEvalPicker } from "../ui/overlay/guess-picker.js";
import { MaskLayer } from "../ui/overlay/mask-layer.js";
import { PeekController } from "../ui/overlay/peek-controller.js";
import { type SelectionCommit, SelectionTool } from "../ui/overlay/selection-tool.js";
import { ShadowOverlayHost } from "../ui/overlay/shadow-host.js";
import { FirstRunToast } from "../ui/overlay/toast.js";

export class PlayerController {
  private adapter: PlatformAdapter;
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
  private currentMetadata: PageMetadata = { title: null, twitchCategory: null };
  private channelPreset: ChannelPreset | null = null;
  private sessionMasks: MaskDefinition[] = [];
  private tabOverrides = new Map<string, "active" | "paused">();
  private activation: ActivationDecision;

  private navEpoch = 0;
  private isExcluded = false;
  private exclusionReason: "shorts" | "embed" | "unsupported" | null = null;
  private inPip = false;
  private domWaitTimer: number | null = null;
  private settleResampleTimer: number | null = null;
  private resizeResampleTimer: number | null = null;
  private lastSampledRectSize: { w: number; h: number } | null = null;
  private toastAttemptedForVideo = false;

  constructor(adapter: PlatformAdapter) {
    this.adapter = adapter;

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
      this.maskLayer.setCanvasDegraded(true);
      this.maskLayer.refreshFills(() => null, true);
      void saveCanvasProbeDiagnostic(status);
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
        if (!this.selectionTool.isActive()) {
          this.host.setElevated(false);
        }
      },
    });

    this.selectionTool = new SelectionTool(this.host.selectionContainer, {
      getContentRect: () => this.videoObserver.getContentRect(),
      captureFrame: () => this.captureCurrentVideoFrame(),
      onCommit: (commit) => {
        void this.handleSelectionCommit(commit);
      },
      onCancel: () => {
        this.host.setSelectionActive(false);
        this.maskLayer.setSelectionModeActive(false);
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
        this.getActiveMasks().length > 0,
      shouldInterceptHotkeyForGuess: () => this.shouldOpenGuessOnHotkey(),
      onGuessHotkey: () => {
        this.openGuessPickerForFirstEvalMask();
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
      onPipChange: (inPip) => {
        this.handlePipChange(inPip);
      },
      onContainerReparentNeeded: (video) => {
        this.ensureMountedForVideo(video);
      },
    });
  }

  async init(): Promise<void> {
    this.settings = await loadSettings();
    this.maskLayer.setSettings(this.settings);

    registerContentMessageHandler((msg) => this.handlePopupMessage(msg));

    onSyncStorageChanged((changes) => {
      if (changes[SETTINGS_STORAGE_KEY]) {
        this.settings = normalizeUserSettings(changes[SETTINGS_STORAGE_KEY].newValue);
        this.applySettingsChange();
      }

      if (!this.adapter.isEmbed && this.currentChannel) {
        const key = createChannelPresetKey(this.adapter.platform, this.currentChannel.channelId);
        if (changes[key]) {
          this.channelPreset = normalizeChannelPreset(changes[key].newValue);
          this.recomputeActivation(true);
        }
      }
    });

    this.adapter.observeNavigation((reason) => {
      if (reason === "start") {
        this.handleNavigationStart();
      } else {
        void this.syncCurrentRoute();
      }
    });

    await this.syncCurrentRoute();
  }

  private ensureCanvasProbeRun(): void {
    if (this.probeCompleted) return;
    this.probeCompleted = true;
    const probeStatus = this.frameSampler.runStartupProbe();
    this.maskLayer.setCanvasDegraded(probeStatus !== "ok");
    void saveCanvasProbeDiagnostic(probeStatus);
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

  private getActiveMasks(): MaskDefinition[] {
    const saved = this.channelPreset?.variants[0]?.masks ?? [];
    if (this.sessionMasks.length === 0) return saved;
    return [...saved, ...this.sessionMasks];
  }

  private buildMaskSummaries(): MaskSummary[] {
    const summaries: MaskSummary[] = [];
    const saved = this.channelPreset?.variants[0]?.masks ?? [];
    for (const mask of saved) {
      summaries.push({
        id: mask.id,
        role: mask.role,
        style: mask.style,
        solidVariant: mask.solidVariant,
        scope: "channel",
        label: mask.label,
      });
    }
    for (const mask of this.sessionMasks) {
      summaries.push({
        id: mask.id,
        role: mask.role,
        style: mask.style,
        solidVariant: mask.solidVariant,
        scope: "session",
        label: mask.label,
      });
    }
    return summaries;
  }

  private captureCurrentVideoFrame() {
    this.ensureCanvasProbeRun();
    const video = this.videoObserver.getVideo();
    if (!video) return null;
    return this.frameSampler.captureVideoFrame(video, 640);
  }

  private applySettingsChange(): void {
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

    this.recomputeActivation(true);
  }

  private buildMatchContext(): PageMatchContext {
    return {
      platform: this.adapter.platform,
      twitchCategory: this.currentMetadata.twitchCategory,
      title: this.currentMetadata.title,
      channelDisplayName: this.currentChannel?.displayName ?? null,
      channelId: this.currentChannel?.channelId ?? null,
      hasSavedPreset: (this.channelPreset?.variants[0]?.masks.length ?? 0) > 0,
    };
  }

  private recomputeActivation(forceResample = false): void {
    const prevActive = this.activation.active;

    if (this.adapter.isEmbed) {
      // Stage 2 embeds stay strictly idle until the user creates a session mask or wakes the embed.
      const override = this.getCurrentTabOverride();
      const hasMasks = this.sessionMasks.length > 0;
      const shouldActivate =
        this.settings.enabled && override !== "paused" && (hasMasks || override === "active");
      this.activation = {
        active: shouldActivate,
        dormant: !shouldActivate && override !== "paused" && this.settings.enabled,
        reason: shouldActivate
          ? "tab_override_active"
          : override === "paused"
            ? "tab_override_paused"
            : !this.settings.enabled
              ? "disabled_global"
              : "smart_auto_dormant",
        match: { isChess: false, reason: "none" },
      };
    } else {
      this.activation = evaluateActivation({
        settings: this.settings,
        context: this.buildMatchContext(),
        hasActiveMasks: this.getActiveMasks().length > 0,
        tabOverride: this.getCurrentTabOverride(),
      });
    }

    this.updateProgressBarShield();

    if (!this.activation.active || this.isExcluded || !this.currentVideoId) {
      // Dormant or paused: tear down overlay, timers, and canvas resources cleanly.
      if (prevActive || this.host.isMounted()) {
        this.suspendActiveOverlay();
      }
      void notifyBackgroundBadge(0);
      return;
    }

    // Active: mount overlay lazily if video is available.
    const video = this.videoObserver.getVideo() ?? this.adapter.getVideoElement();
    if (video) {
      this.ensureMountedForVideo(video);
    }

    this.syncMasksToOverlay(forceResample || !prevActive);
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
    this.clearResampleTimers();
    this.selectionTool.stop();
    this.guessPicker.close();
    this.guessPicker.clearGradeOutline();
    this.host.setElevated(false);
    this.maskLayer.setSelectionModeActive(false);
    this.peekController.reset();
    this.toast.hide();
    this.maskLayer.setMasks([]);
    this.maskLayer.invalidateFillCache();
    this.videoObserver.detach();
    this.maskLayer.attachProximityHost(null);
    this.host.unmount();
    this.inPip = false;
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
    this.maskLayer.setSelectionModeActive(false);
    this.peekController.reset();
    this.toast.hide();

    this.currentChannel = null;
    this.currentMetadata = { title: null, twitchCategory: null };
    this.channelPreset = null;
    this.sessionMasks = [];
    this.lastSampledRectSize = null;
    this.toastAttemptedForVideo = false;

    this.maskLayer.setMasks([]);
    this.maskLayer.invalidateFillCache();
    this.ytProgressShield?.setEnabled(false);
    void notifyBackgroundBadge(0);
  }

  private async syncCurrentRoute(): Promise<void> {
    const url = new URL(window.location.href);
    this.isExcluded = this.adapter.isExcludedUrl(url);
    this.exclusionReason = this.adapter.getExclusionReason?.(url) ?? (this.isExcluded ? "unsupported" : null);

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
      metadata.twitchCategory !== this.currentMetadata.twitchCategory
    ) {
      this.currentMetadata = metadata;
      metadataChanged = true;
    }

    const channel = this.adapter.isEmbed ? null : this.adapter.getChannelInfo(videoId);
    let channelChanged = false;
    if (channel && channel.channelId !== this.currentChannel?.channelId) {
      this.currentChannel = channel;
      channelChanged = true;
      void this.loadPresetForChannel(epoch, channel.channelId);
    } else if (
      channel &&
      this.currentChannel &&
      channel.displayName &&
      !this.currentChannel.displayName
    ) {
      this.currentChannel = channel;
      metadataChanged = true;
    }

    if (metadataChanged || (attempt === 0 && !channelChanged)) {
      this.recomputeActivation(false);
    }

    const video = this.adapter.getVideoElement();
    if (video && this.activation.active) {
      this.ensureMountedForVideo(video);
    }

    const needsChannel = !this.adapter.isEmbed && !this.currentChannel;
    const needsTwitchCategory =
      !this.adapter.isEmbed &&
      this.adapter.platform === "twitch" &&
      !this.currentMetadata.twitchCategory;
    const needsTitle = !this.adapter.isEmbed && !this.currentMetadata.title;

    const maxAttempts = this.adapter.isEmbed ? 10 : 35;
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
    const container = this.adapter.getOverlayContainer(video);
    if (!container) return;

    this.host.mount(container);
    this.host.setVisible(!this.inPip);
    this.maskLayer.attachProximityHost(container);

    if (this.videoObserver.getVideo() !== video) {
      this.videoObserver.attach(video, container);
    } else if (this.videoObserver.getContainer() !== container) {
      this.videoObserver.updateContainer(container);
    }
  }

  private async loadPresetForChannel(epoch: number, channelId: string): Promise<void> {
    const preset = await loadChannelPreset(this.adapter.platform, channelId);
    if (epoch !== this.navEpoch) return;

    this.channelPreset = preset;
    this.recomputeActivation(true);
  }

  private syncMasksToOverlay(forceResample: boolean): void {
    if (!this.activation.active) {
      this.maskLayer.setMasks([]);
      void notifyBackgroundBadge(0);
      return;
    }

    const masks = this.getActiveMasks();
    this.maskLayer.setMasks(masks);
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

    if (this.settings.guessEvalEnabled && mask.role === "eval" && !this.peekController.isMaskPeeking(mask.id)) {
      this.host.setElevated(true);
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
    if (hovering && this.settings.guessEvalEnabled && mask.role === "eval") {
      return;
    }

    this.peekController.setHoveringMask(mask.id, hovering);
  }

  private shouldOpenGuessOnHotkey(): boolean {
    if (!this.settings.guessEvalEnabled || this.settings.streamerMode) return false;
    if (this.guessPicker.isOpen()) return true;
    const firstEval = this.maskLayer.getFirstEvalMask();
    if (!firstEval) return false;
    return !this.peekController.isMaskPeeking(firstEval.mask.id);
  }

  private openGuessPickerForFirstEvalMask(): void {
    if (this.guessPicker.isOpen()) return;
    const firstEval = this.maskLayer.getFirstEvalMask();
    if (!firstEval) return;
    this.host.setElevated(true);
    this.guessPicker.open(firstEval.mask.id, firstEval.cssRect);
  }

  private handleGuessPick(maskId: string, guess: EvalSymbol): void {
    if (!this.selectionTool.isActive()) {
      this.host.setElevated(false);
    }

    const mask = this.getActiveMasks().find((m) => m.id === maskId);
    if (!mask) return;

    // Sample video pixels immediately BEFORE unmasking to grade the guess locally.
    const frame = this.captureCurrentVideoFrame();
    const result = gradeEvalGuess(frame, mask.rect, guess, this.settings.peekDurationMs);

    const cssRect = this.maskLayer.getMaskCssRect(maskId);
    this.guessPicker.flashGradeOutline(cssRect, result.outlineTone, result.revealDurationMs);
    this.peekController.triggerTimedPeek(maskId, result.revealDurationMs);
  }

  private handleGeometryChange(contentRect: PixelRect | null): void {
    this.maskLayer.updateContentRect(contentRect);

    if (!contentRect || !this.activation.active || this.getActiveMasks().length === 0) {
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
        if (this.activation.active && !this.inPip && this.getActiveMasks().length > 0) {
          this.maskLayer.refreshFills(() => this.captureCurrentVideoFrame(), true);
        }
      }, 220);
    }
  }

  private handleVideoReady(): void {
    if (!this.activation.active || this.inPip || this.getActiveMasks().length === 0) return;
    this.maskLayer.refreshFills(() => this.captureCurrentVideoFrame(), true);
    this.scheduleSettleResample();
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
        this.getActiveMasks().length === 0
      ) {
        return;
      }
      this.maskLayer.refreshFills(() => this.captureCurrentVideoFrame(), true);
    }, 1200);
  }

  private handlePipChange(inPip: boolean): void {
    this.inPip = inPip;
    if (inPip) {
      this.selectionTool.stop();
      this.guessPicker.close();
      this.guessPicker.clearGradeOutline();
      this.host.setElevated(false);
      this.maskLayer.setSelectionModeActive(false);
      this.peekController.reset();
      this.toast.hide();
      this.host.setVisible(false);
    } else {
      this.host.setVisible(true);
      this.videoObserver.scheduleGeometryUpdate();
      if (this.activation.active && this.getActiveMasks().length > 0) {
        this.maskLayer.refreshFills(() => this.captureCurrentVideoFrame(), true);
      }
    }
  }

  private async maybeShowFirstRunToast(): Promise<void> {
    if (this.settings.streamerMode || this.toastAttemptedForVideo || this.inPip) return;
    if (!this.host.isMounted() || this.getActiveMasks().length === 0) return;

    this.toastAttemptedForVideo = true;
    const alreadyShown = await getFirstRunToastShown();
    if (alreadyShown) return;

    await markFirstRunToastShown();
    if (
      this.settings.streamerMode ||
      !this.host.isMounted() ||
      this.inPip ||
      this.getActiveMasks().length === 0
    ) {
      return;
    }

    const keyLabel = this.settings.peekKey.toUpperCase();
    this.toast.show(
      this.host.hostElement,
      `Eval hidden. Hold ${keyLabel} or click to peek.`,
    );
  }

  private async handleSelectionCommit(commit: SelectionCommit): Promise<void> {
    this.host.setSelectionActive(false);
    this.maskLayer.setSelectionModeActive(false);

    // In-place Redraw: replace only the targeted mask's bounds (and role/style if adjusted in HUD).
    if (commit.replaceMaskId) {
      const targetScope = commit.replaceScope ?? (commit.scope === "channel" ? "channel" : "session");
      await this.handleUpdateMask(commit.replaceMaskId, targetScope, {
        role: commit.role,
        style: commit.style,
        solidVariant: commit.solidVariant,
        rect: commit.rect,
      });
      return;
    }

    const existingCount = this.getActiveMasks().length;
    const maskId = `m${existingCount + 1}_${Date.now().toString(36).slice(-4)}`;
    const newMask = createMaskDefinition(maskId, commit.rect, this.settings, commit.role, {
      style: commit.style,
      solidVariant: commit.solidVariant,
    });
    if (!newMask) return;

    if (!this.adapter.isEmbed && commit.scope === "channel" && this.currentChannel) {
      const existingMasks = this.channelPreset?.variants[0]?.masks ?? [];
      const nextPreset: ChannelPreset = {
        schemaVersion: 1,
        platform: this.adapter.platform,
        channelId: this.currentChannel.channelId,
        displayName: this.currentChannel.displayName ?? this.channelPreset?.displayName,
        variants: [
          {
            id: this.channelPreset?.variants[0]?.id ?? "v1",
            name: this.channelPreset?.variants[0]?.name ?? "Manual",
            masks: [...existingMasks, newMask],
            verificationMode: "static",
          },
        ],
        updatedAt: Date.now(),
      };

      this.channelPreset = await saveChannelPreset(nextPreset);
    } else {
      this.sessionMasks = [...this.sessionMasks, newMask];
    }

    this.recomputeActivation(true);
  }

  private async handleUpdateMask(
    maskId: string,
    scope: "channel" | "session",
    patch: {
      role?: MaskRole;
      style?: MaskFillStyle;
      solidVariant?: SolidColorVariant;
      rect?: MaskDefinition["rect"];
    },
  ): Promise<void> {
    if (scope === "session") {
      let changed = false;
      this.sessionMasks = this.sessionMasks.map((mask) => {
        if (mask.id !== maskId) return mask;
        const next = updateMaskDefinition(mask, patch, this.settings.defaultSolidVariant);
        if (!next) return mask;
        changed = true;
        return next;
      });
      if (changed) {
        this.recomputeActivation(true);
      }
      return;
    }

    if (!this.adapter.isEmbed && this.channelPreset && this.currentChannel) {
      const variant = this.channelPreset.variants[0];
      if (!variant) return;

      let changed = false;
      const nextMasks = variant.masks.map((mask) => {
        if (mask.id !== maskId) return mask;
        const next = updateMaskDefinition(mask, patch, this.settings.defaultSolidVariant);
        if (!next) return mask;
        changed = true;
        return next;
      });

      if (!changed) return;

      const nextPreset: ChannelPreset = {
        ...this.channelPreset,
        variants: [
          { ...variant, masks: nextMasks },
          ...this.channelPreset.variants.slice(1),
        ],
        updatedAt: Date.now(),
      };
      this.channelPreset = await saveChannelPreset(nextPreset);
      this.recomputeActivation(true);
    }
  }

  private async handleDeleteMask(maskId: string, scope: "channel" | "session"): Promise<void> {
    if (scope === "session") {
      this.sessionMasks = this.sessionMasks.filter((m) => m.id !== maskId);
    } else if (!this.adapter.isEmbed && this.channelPreset && this.currentChannel) {
      const variant = this.channelPreset.variants[0];
      if (variant) {
        const remaining = variant.masks.filter((m) => m.id !== maskId);
        if (remaining.length === 0) {
          await deleteChannelPreset(this.adapter.platform, this.currentChannel.channelId);
          this.channelPreset = null;
        } else {
          const nextPreset: ChannelPreset = {
            ...this.channelPreset,
            variants: [
              { ...variant, masks: remaining },
              ...this.channelPreset.variants.slice(1),
            ],
            updatedAt: Date.now(),
          };
          this.channelPreset = await saveChannelPreset(nextPreset);
        }
      }
    }

    this.recomputeActivation(false);
  }

  private async handleClearMasks(): Promise<number> {
    const total = this.getActiveMasks().length;
    if (!this.adapter.isEmbed && this.currentChannel) {
      await deleteChannelPreset(this.adapter.platform, this.currentChannel.channelId);
    }
    this.channelPreset = null;
    this.sessionMasks = [];
    this.recomputeActivation(false);
    return total;
  }

  private async handleSetFillStyle(
    style: MaskFillStyle,
    solidVariant?: SolidColorVariant,
  ): Promise<void> {
    const safeStyle = sanitizeMaskStyle("eval", style);
    const nextSolidVariant = solidVariant ?? this.settings.defaultSolidVariant;

    this.settings = await saveSettings({
      defaultMaskStyle: safeStyle,
      defaultSolidVariant: nextSolidVariant,
    });
    this.maskLayer.setSettings(this.settings);

    // Update non-blur masks to match the newly chosen default style while preserving
    // any non-eval masks explicitly styled with Frosted Blur.
    const applyStyleToMask = (mask: MaskDefinition): MaskDefinition => {
      if (mask.role !== "eval" && mask.style === "blur") {
        return mask;
      }
      const effectiveStyle = sanitizeMaskStyle(mask.role, safeStyle);
      const updated: MaskDefinition = {
        ...mask,
        style: effectiveStyle,
      };
      if (effectiveStyle === "solid") {
        updated.solidVariant = nextSolidVariant;
      } else {
        delete updated.solidVariant;
      }
      return updated;
    };

    if (this.sessionMasks.length > 0) {
      this.sessionMasks = this.sessionMasks.map(applyStyleToMask);
    }

    if (!this.adapter.isEmbed && this.channelPreset && this.currentChannel) {
      const updatedPreset: ChannelPreset = {
        ...this.channelPreset,
        variants: this.channelPreset.variants.map((variant) => ({
          ...variant,
          masks: variant.masks.map(applyStyleToMask),
        })),
        updatedAt: Date.now(),
      };
      this.channelPreset = await saveChannelPreset(updatedPreset);
    }

    if (this.activation.active) {
      this.syncMasksToOverlay(true);
    }
  }

  private buildShareCodeForActiveMasks(): string | null {
    const masks = this.getActiveMasks();
    if (masks.length === 0) return null;

    try {
      return encodeShareCode({
        schemaVersion: 1,
        platform: this.adapter.platform,
        channelId: this.currentChannel?.channelId ?? undefined,
        displayName: this.currentChannel?.displayName ?? this.channelPreset?.displayName,
        variants: [
          {
            id: this.channelPreset?.variants[0]?.id ?? "v1",
            name: this.channelPreset?.variants[0]?.name ?? "Manual",
            masks,
            verificationMode: "static",
          },
        ],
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
      tabOverride: this.getCurrentTabOverride(),
      matchReason: this.activation.match.reason,
      masks: summaries,
      maskCount: summaries.length,
      sessionMaskCount: this.sessionMasks.length,
      selecting: this.selectionTool.isActive(),
      canvasReadback: this.frameSampler.getStatus(),
      defaultMaskStyle: this.settings.defaultMaskStyle,
      defaultSolidVariant: this.settings.defaultSolidVariant,
      settings: this.settings,
      shareCode: this.buildShareCodeForActiveMasks(),
    };
  }

  private async handlePopupMessage(message: PopupToContentMessage): Promise<ContentResponse> {
    // In embed frames with multiple iframes on a third-party page, yield slightly if this
    // iframe has no <video> so an active video embed iframe responds first.
    if (this.adapter.isEmbed && message.type === "KB_GET_STATUS" && !this.adapter.getVideoElement()) {
      await new Promise((resolve) => window.setTimeout(resolve, 40));
    }

    switch (message.type) {
      case "KB_GET_STATUS":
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

      case "KB_UPDATE_SETTINGS": {
        this.settings = await saveSettings(message.patch);
        this.applySettingsChange();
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

        // Automatically wake a dormant/paused page when the user explicitly starts drawing a mask.
        if (!this.activation.active) {
          this.tabOverrides.set(this.getTabOverrideKey(), "active");
          this.recomputeActivation(false);
        }

        this.ensureCanvasProbeRun();
        const video = this.adapter.getVideoElement();
        if (video) {
          this.ensureMountedForVideo(video);
          this.videoObserver.recomputeGeometry();
        }
        this.guessPicker.close();
        this.peekController.reset();
        this.host.setSelectionActive(true);
        this.maskLayer.setSelectionModeActive(true);

        const role = message.role ?? "eval";
        const requestedStyle = message.style ?? this.settings.defaultMaskStyle;
        this.selectionTool.start({
          channelId: this.adapter.isEmbed ? null : (this.currentChannel?.channelId ?? null),
          canvasDegraded: this.frameSampler.isDegraded(),
          role,
          style: sanitizeMaskStyle(role, requestedStyle),
          solidVariant: message.solidVariant ?? this.settings.defaultSolidVariant,
          forceVideoScope: Boolean(this.adapter.isEmbed),
          replaceMaskId: message.replaceMaskId,
          replaceScope: message.replaceScope,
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

      case "KB_DELETE_MASK":
        await this.handleDeleteMask(message.maskId, message.scope);
        return { ok: true, status: this.buildStatus() };

      case "KB_CLEAR_CHANNEL_MASKS": {
        const clearedCount = await this.handleClearMasks();
        return { ok: true, clearedCount };
      }

      case "KB_SET_FILL_STYLE":
        await this.handleSetFillStyle(message.style, message.solidVariant);
        return { ok: true, status: this.buildStatus() };
    }
  }

  private clearDomWaitTimer(): void {
    if (this.domWaitTimer !== null) {
      window.clearTimeout(this.domWaitTimer);
      this.domWaitTimer = null;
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
    this.clearResampleTimers();
  }
}
