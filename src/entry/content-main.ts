/**
 * Main-frame YouTube content orchestrator (Stage 1 Vertical Slice).
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import {
  createMaskDefinition,
  createChannelPresetKey,
  DEFAULT_USER_SETTINGS,
  normalizeChannelPreset,
  normalizeUserSettings,
  sanitizeMaskStyle,
} from "../core/presets/schema.js";
import type {
  ChannelPreset,
  MaskDefinition,
  MaskFillStyle,
  PixelRect,
  SolidColorVariant,
  UserSettings,
} from "../core/types.js";
import type { ChannelInfo } from "../platforms/adapter.js";
import { FrameSampler } from "../platforms/dom/frame-sampler.js";
import { VideoObserver } from "../platforms/dom/video-observer.js";
import {
  type ContentResponse,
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
import { YouTubeAdapter } from "../platforms/youtube/youtube-adapter.js";
import { MaskLayer } from "../ui/overlay/mask-layer.js";
import { PeekController } from "../ui/overlay/peek-controller.js";
import { type SelectionCommit, SelectionTool } from "../ui/overlay/selection-tool.js";
import { ShadowOverlayHost } from "../ui/overlay/shadow-host.js";
import { FirstRunToast } from "../ui/overlay/toast.js";

interface WindowWithGuard extends Window {
  __KIBITZ_BLOCK_STAGE1_INIT__?: boolean;
}

class YouTubeController {
  private adapter = new YouTubeAdapter();
  private host = new ShadowOverlayHost();
  private frameSampler: FrameSampler;
  private videoObserver: VideoObserver;
  private maskLayer: MaskLayer;
  private selectionTool: SelectionTool;
  private peekController: PeekController;
  private toast: FirstRunToast;

  private settings: UserSettings = { ...DEFAULT_USER_SETTINGS };
  private currentVideoId: string | null = null;
  private currentChannel: ChannelInfo | null = null;
  private channelPreset: ChannelPreset | null = null;
  private sessionMasks: MaskDefinition[] = [];

  private navEpoch = 0;
  private isExcluded = false;
  private inPip = false;
  private domWaitTimer: number | null = null;
  private settleResampleTimer: number | null = null;
  private resizeResampleTimer: number | null = null;
  private lastSampledRectSize: { w: number; h: number } | null = null;
  private toastAttemptedForVideo = false;

  constructor() {
    this.frameSampler = new FrameSampler((status) => {
      this.maskLayer.setCanvasDegraded(true);
      this.maskLayer.refreshFills(() => null, true);
      void saveCanvasProbeDiagnostic(status);
    });

    this.maskLayer = new MaskLayer(this.host.maskContainer, {
      onMaskClick: (maskId) => {
        this.peekController.triggerClickPeek(maskId);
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
      isEligible: () =>
        !this.isExcluded &&
        !this.inPip &&
        !this.selectionTool.isActive() &&
        this.getActiveMasks().length > 0,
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
    const probeStatus = this.frameSampler.runStartupProbe();
    this.maskLayer.setCanvasDegraded(probeStatus !== "ok");
    void saveCanvasProbeDiagnostic(probeStatus);

    this.settings = await loadSettings();
    this.maskLayer.setSettings(this.settings);

    registerContentMessageHandler((msg) => this.handlePopupMessage(msg));

    onSyncStorageChanged((changes) => {
      if (changes[SETTINGS_STORAGE_KEY]) {
        this.settings = normalizeUserSettings(changes[SETTINGS_STORAGE_KEY].newValue);
        this.maskLayer.setSettings(this.settings);
        this.maskLayer.refreshFills(() => this.captureCurrentVideoFrame(), true);
      }

      if (this.currentChannel) {
        const key = createChannelPresetKey("youtube", this.currentChannel.channelId);
        if (changes[key]) {
          this.channelPreset = normalizeChannelPreset(changes[key].newValue);
          this.syncMasksToOverlay(true);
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

  private getActiveMasks(): MaskDefinition[] {
    const saved = this.channelPreset?.variants[0]?.masks ?? [];
    if (this.sessionMasks.length === 0) return saved;
    return [...saved, ...this.sessionMasks];
  }

  private captureCurrentVideoFrame() {
    const video = this.videoObserver.getVideo();
    if (!video) return null;
    return this.frameSampler.captureVideoFrame(video, 640);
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
    }
  }

  private clearRouteState(): void {
    this.clearTimers();
    this.selectionTool.stop();
    this.host.setSelectionActive(false);
    this.maskLayer.setSelectionModeActive(false);
    this.peekController.reset();
    this.toast.hide();

    this.currentChannel = null;
    this.channelPreset = null;
    this.sessionMasks = [];
    this.lastSampledRectSize = null;
    this.toastAttemptedForVideo = false;

    this.maskLayer.setMasks([]);
    this.maskLayer.invalidateFillCache();
    void notifyBackgroundBadge(0);
  }

  private teardownOverlay(): void {
    this.clearRouteState();
    this.videoObserver.detach();
    this.maskLayer.attachProximityHost(null);
    this.host.unmount();
    this.inPip = false;
  }

  private async syncCurrentRoute(): Promise<void> {
    const url = new URL(window.location.href);
    this.isExcluded = this.adapter.isExcludedUrl(url);

    if (this.isExcluded) {
      this.currentVideoId = null;
      this.teardownOverlay();
      return;
    }

    const videoId = this.adapter.getVideoId(url);
    if (!videoId) {
      this.currentVideoId = null;
      this.teardownOverlay();
      return;
    }

    const isNewVideo = videoId !== this.currentVideoId;
    if (isNewVideo) {
      this.navEpoch += 1;
      this.currentVideoId = videoId;
      this.clearRouteState();
    }

    const epoch = this.navEpoch;
    this.pollForVideoAndChannel(epoch, videoId, 0);
  }

  private pollForVideoAndChannel(epoch: number, videoId: string, attempt: number): void {
    if (epoch !== this.navEpoch || this.isExcluded) return;

    const video = this.adapter.getVideoElement();
    if (video) {
      this.ensureMountedForVideo(video);
    }

    const channel = this.adapter.getChannelInfo(videoId);
    if (channel && channel.channelId !== this.currentChannel?.channelId) {
      this.currentChannel = channel;
      void this.loadPresetForChannel(epoch, channel.channelId);
    }

    // Keep polling briefly until both <video> and live watch-page channel @handle settle.
    if ((!video || !this.currentChannel) && attempt < 40) {
      this.clearDomWaitTimer();
      const delayMs = attempt < 10 ? 150 : 300;
      this.domWaitTimer = window.setTimeout(() => {
        this.domWaitTimer = null;
        this.pollForVideoAndChannel(epoch, videoId, attempt + 1);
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
    const preset = await loadChannelPreset("youtube", channelId);
    if (epoch !== this.navEpoch) return;

    this.channelPreset = preset;
    this.syncMasksToOverlay(true);
  }

  private syncMasksToOverlay(forceResample: boolean): void {
    const masks = this.getActiveMasks();
    this.maskLayer.setMasks(masks);
    this.maskLayer.updateContentRect(this.videoObserver.getContentRect());

    if (masks.length > 0 && !this.inPip) {
      this.maskLayer.refreshFills(() => this.captureCurrentVideoFrame(), forceResample);
      this.scheduleSettleResample();
      void this.maybeShowFirstRunToast();
    } else {
      this.peekController.reset();
    }

    void notifyBackgroundBadge(masks.length);
  }

  private handleGeometryChange(contentRect: PixelRect | null): void {
    this.maskLayer.updateContentRect(contentRect);

    if (!contentRect || this.getActiveMasks().length === 0) {
      return;
    }

    // Lazily re-sample Auto fills after significant layout size transitions (Theater/Fullscreen/resize).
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
        if (!this.inPip && this.getActiveMasks().length > 0) {
          this.maskLayer.refreshFills(() => this.captureCurrentVideoFrame(), true);
        }
      }, 220);
    }
  }

  private handleVideoReady(): void {
    if (this.inPip || this.getActiveMasks().length === 0) return;
    this.maskLayer.refreshFills(() => this.captureCurrentVideoFrame(), true);
    this.scheduleSettleResample();
  }

  /**
   * One-shot delayed resample after video starts so videos that open on a black fade-in
   * frame pick up the real chessboard/studio backdrop once content appears.
   */
  private scheduleSettleResample(): void {
    if (this.settleResampleTimer !== null) {
      window.clearTimeout(this.settleResampleTimer);
    }
    const epoch = this.navEpoch;
    this.settleResampleTimer = window.setTimeout(() => {
      this.settleResampleTimer = null;
      if (epoch !== this.navEpoch || this.inPip || this.getActiveMasks().length === 0) return;
      this.maskLayer.refreshFills(() => this.captureCurrentVideoFrame(), true);
    }, 1200);
  }

  private handlePipChange(inPip: boolean): void {
    this.inPip = inPip;
    if (inPip) {
      this.selectionTool.stop();
      this.host.setSelectionActive(false);
      this.maskLayer.setSelectionModeActive(false);
      this.peekController.reset();
      this.toast.hide();
      this.host.setVisible(false);
    } else {
      this.host.setVisible(true);
      this.videoObserver.scheduleGeometryUpdate();
      if (this.getActiveMasks().length > 0) {
        this.maskLayer.refreshFills(() => this.captureCurrentVideoFrame(), true);
      }
    }
  }

  private async maybeShowFirstRunToast(): Promise<void> {
    if (this.toastAttemptedForVideo || this.inPip) return;
    if (!this.host.isMounted() || this.getActiveMasks().length === 0) return;

    this.toastAttemptedForVideo = true;
    const alreadyShown = await getFirstRunToastShown();
    if (alreadyShown) return;

    await markFirstRunToastShown();
    if (!this.host.isMounted() || this.inPip || this.getActiveMasks().length === 0) return;

    this.toast.show(this.host.hostElement);
  }

  private async handleSelectionCommit(commit: SelectionCommit): Promise<void> {
    this.host.setSelectionActive(false);
    this.maskLayer.setSelectionModeActive(false);

    const existingCount = this.getActiveMasks().length;
    const maskId = `m${existingCount + 1}_${Date.now().toString(36).slice(-4)}`;
    const newMask = createMaskDefinition(maskId, commit.rect, this.settings, "eval");
    if (!newMask) return;

    if (commit.scope === "channel" && this.currentChannel) {
      const existingMasks = this.channelPreset?.variants[0]?.masks ?? [];
      const nextPreset: ChannelPreset = {
        schemaVersion: 1,
        platform: "youtube",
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

    this.syncMasksToOverlay(true);
  }

  private async handleClearMasks(): Promise<number> {
    const total = this.getActiveMasks().length;
    if (this.currentChannel) {
      await deleteChannelPreset("youtube", this.currentChannel.channelId);
    }
    this.channelPreset = null;
    this.sessionMasks = [];
    this.syncMasksToOverlay(false);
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

    const applyStyleToMask = (mask: MaskDefinition): MaskDefinition => {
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

    if (this.channelPreset && this.currentChannel) {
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

    this.syncMasksToOverlay(true);
  }

  private buildStatus(): PageStatus {
    const url = new URL(window.location.href);
    const excluded = this.adapter.isExcludedUrl(url);
    const videoId = this.adapter.getVideoId(url);
    const video = this.videoObserver.getVideo() ?? this.adapter.getVideoElement();

    let state: PageStatus["state"] = "ready";
    if (excluded) {
      state = "excluded_shorts";
    } else if (!videoId || !video) {
      state = "no_video";
    } else if (this.inPip) {
      state = "pip_paused";
    }

    return {
      state,
      platform: "youtube",
      channelId: this.currentChannel?.channelId ?? null,
      channelDisplayName: this.currentChannel?.displayName ?? null,
      videoId,
      maskCount: this.getActiveMasks().length,
      sessionMaskCount: this.sessionMasks.length,
      selecting: this.selectionTool.isActive(),
      canvasReadback: this.frameSampler.getStatus(),
      defaultMaskStyle: this.settings.defaultMaskStyle,
      defaultSolidVariant: this.settings.defaultSolidVariant,
    };
  }

  private async handlePopupMessage(message: PopupToContentMessage): Promise<ContentResponse> {
    switch (message.type) {
      case "KB_GET_STATUS":
        return { ok: true, status: this.buildStatus() };

      case "KB_START_SELECTION": {
        const status = this.buildStatus();
        if (status.state !== "ready") {
          return { ok: false, error: "Selection is unavailable on this page." };
        }
        const video = this.adapter.getVideoElement();
        if (video) {
          this.ensureMountedForVideo(video);
          this.videoObserver.recomputeGeometry();
        }
        this.peekController.reset();
        this.host.setSelectionActive(true);
        this.maskLayer.setSelectionModeActive(true);
        this.selectionTool.start({
          channelId: this.currentChannel?.channelId ?? null,
          canvasDegraded: this.frameSampler.isDegraded(),
        });
        return { ok: true };
      }

      case "KB_CANCEL_SELECTION":
        this.selectionTool.cancel();
        return { ok: true };

      case "KB_CLEAR_CHANNEL_MASKS": {
        const clearedCount = await this.handleClearMasks();
        return { ok: true, clearedCount };
      }

      case "KB_SET_FILL_STYLE":
        await this.handleSetFillStyle(message.style, message.solidVariant);
        return { ok: true };
    }
  }

  private clearDomWaitTimer(): void {
    if (this.domWaitTimer !== null) {
      window.clearTimeout(this.domWaitTimer);
      this.domWaitTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearDomWaitTimer();
    if (this.settleResampleTimer !== null) {
      window.clearTimeout(this.settleResampleTimer);
      this.settleResampleTimer = null;
    }
    if (this.resizeResampleTimer !== null) {
      window.clearTimeout(this.resizeResampleTimer);
      this.resizeResampleTimer = null;
    }
  }
}

const win = window as WindowWithGuard;
if (!win.__KIBITZ_BLOCK_STAGE1_INIT__) {
  win.__KIBITZ_BLOCK_STAGE1_INIT__ = true;
  const controller = new YouTubeController();
  void controller.init();
}
