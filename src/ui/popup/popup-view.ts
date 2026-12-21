/**
 * KibitzBlock Popup Controller (v1.1.0 redesign):
 * - Header Pause / Resume / Activate / Enable power action + semantic status dot
 * - Full-bleed Context Strip with platform tag, truncated channel, mode tag, and 3-way Rule pill
 * - Conditional slim status/warning banner
 * - Board Focus strip (toggle, Auto/Custom badge, Set board, clear manual board rect)
 * - Masks & Layout bar (layout switcher, inline Create/Rename/Delete bar, Rescan button)
 * - Delegated Mask List + single-open Style/Color drawer via mask-list-view.ts
 * - Single-primary-CTA discipline, 2x2 CSS switches, and contextual footer peek hint
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { EXTERNAL_LINKS } from "../../config/links.js";
import { MAX_USER_LAYOUTS_PER_CHANNEL } from "../../core/presets/schema.js";
import type {
  ActivationMode,
  CanvasProbeStatus,
  ChannelRule,
  UserSettings,
} from "../../core/types.js";
import { getExtApi } from "../../platforms/webext/api.js";
import {
  type ContentResponse,
  type MaskSummary,
  type PageStatus,
  sendMessageToActiveTab,
} from "../../platforms/webext/messaging.js";
import { loadSettings, saveSettings } from "../../platforms/webext/storage.js";
import {
  bindExternalLink,
  bindTwoClickConfirm,
  copyTextToClipboard,
  type TwoClickConfirmController,
} from "../shared/ui-helpers.js";
import { createMaskListController, type MaskUpdateRequest } from "./mask-list-view.js";

type StatusDotTone = "active" | "paused" | "dormant";
type LayoutFormMode = "create" | "rename" | null;

const SVG_NS = "http://www.w3.org/2000/svg";
const MUTATION_SCAN_REFRESH_DELAY_MS = 350;
const DEFAULT_SCAN_REFRESH_DELAY_MS = 750;
const MAX_SCAN_REFRESH_ATTEMPTS = 5;
const RESCAN_SPIN_MS = 500;

function computeMaskSummarySignature(masks: readonly MaskSummary[]): string {
  return masks
    .map(
      (mask) =>
        `${mask.id}:${mask.scope}:${mask.role}:${mask.style}:${mask.solidVariant ?? ""}:${mask.customColor ?? ""}:${mask.hidden ? "1" : "0"}`,
    )
    .join("|");
}

function getDegradedReadbackReason(canvasReadback: CanvasProbeStatus): string | null {
  if (canvasReadback === "randomized") {
    return "Unavailable: browser privacy shield blocked pixel readback";
  }
  if (canvasReadback === "tainted") {
    return "Unavailable: pixel readback blocked on this stream";
  }
  return null;
}

function formatActivationModeLabel(mode: ActivationMode): string {
  if (mode === "always_on") return "Always On";
  if (mode === "manual_only") return "Manual";
  return "Smart Auto";
}

function formatChannelRuleLabel(rule: ChannelRule | null): string {
  if (rule === "allow") return "Always";
  if (rule === "block") return "Ignore";
  return "Default";
}

function openExtensionOptions(): void {
  const ext = getExtApi();
  if (typeof ext.runtime.openOptionsPage === "function") {
    void ext.runtime.openOptionsPage();
    window.close();
    return;
  }
  const url = ext.runtime.getURL("options/options.html");
  window.open(url, "_blank", "noopener,noreferrer");
  window.close();
}

function createTrashIconSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.4");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "M2.8 4.2h10.4M6 4.2V2.8h4v1.4M4.4 4.2l.6 8.8h6l.6-8.8");
  svg.appendChild(path);
  return svg;
}

function setAddMaskButtonStyle(button: HTMLButtonElement, primary: boolean): void {
  button.classList.toggle("kb-btn--primary", primary);
  button.classList.toggle("kb-btn--muted-disabled", !primary);
}

export async function initPopupView(): Promise<void> {
  const statusDotEl = document.getElementById("kb-status-dot");
  const unsupportedCard = document.getElementById("kb-unsupported-card");
  const unsupportedOptionsBtn = document.getElementById("kb-unsupported-options");
  const contextStripEl =
    document.getElementById("kb-context-strip") ?? document.getElementById("kb-status-card");
  const togglesSection = document.getElementById("kb-toggles-section");
  const peekHintEl = document.getElementById("kb-peek-hint");
  const platformTagEl = document.getElementById("kb-platform-tag");
  const channelNameEl =
    document.getElementById("kb-channel-name") ?? document.getElementById("kb-channel");
  const modeTagEl = document.getElementById("kb-mode-tag");
  const ruleToggleBtn = document.getElementById("kb-rule-toggle") as HTMLButtonElement | null;
  const contextSublineEl =
    document.getElementById("kb-context-subline") ?? document.getElementById("kb-summary");
  const toggleActiveBtn = document.getElementById("kb-toggle-active") as HTMLButtonElement | null;
  const channelRuleRow = document.getElementById("kb-channel-rule-row");
  const statusBannerEl =
    document.getElementById("kb-status-banner") ?? document.getElementById("kb-canvas-warning");
  const statusBannerTextEl = document.getElementById("kb-status-banner-text");
  const bannerIconEl = document.getElementById("kb-banner-icon");

  // Board Focus strip (optional in minimal test DOMs)
  const boardStripEl = document.getElementById("kb-board-strip");
  const boardIconEl = document.getElementById("kb-board-icon");
  const boardBadgeEl = document.getElementById("kb-board-badge");
  const boardPickBtn = document.getElementById("kb-board-pick") as HTMLButtonElement | null;
  const boardClearBtn = document.getElementById("kb-board-clear") as HTMLButtonElement | null;
  const boardFocusToggle = document.getElementById(
    "kb-toggle-board-focus",
  ) as HTMLInputElement | null;

  // Masks & Layout controls (layout controls optional in minimal test DOMs)
  const masksSection = document.getElementById("kb-masks-section");
  const masksBarEl = document.getElementById("kb-masks-bar");
  const layoutControlsEl = document.getElementById("kb-layout-controls");
  const layoutSelectEl = document.getElementById("kb-layout-select") as HTMLSelectElement | null;
  const layoutNewBtn = document.getElementById("kb-layout-new") as HTMLButtonElement | null;
  const layoutEditBtn = document.getElementById("kb-layout-edit") as HTMLButtonElement | null;
  const rescanBtn = document.getElementById("kb-rescan-masks") as HTMLButtonElement | null;
  const layoutFormEl = document.getElementById("kb-layout-form");
  const layoutInputEl = document.getElementById("kb-layout-input") as HTMLInputElement | null;
  const layoutSaveBtn = document.getElementById("kb-layout-save") as HTMLButtonElement | null;
  const layoutDeleteBtn = document.getElementById("kb-layout-delete") as HTMLButtonElement | null;
  const layoutCancelBtn = document.getElementById("kb-layout-cancel") as HTMLButtonElement | null;

  const maskListEl = document.getElementById("kb-mask-list");
  const addMaskBtn = (document.getElementById("kb-add-mask") ??
    document.getElementById("kb-new-mask")) as HTMLButtonElement | null;
  const copyCodeBtn = (document.getElementById("kb-copy-code") ??
    document.getElementById("kb-copy-share")) as HTMLButtonElement | null;
  const copyFeedbackEl = document.getElementById("kb-copy-feedback");
  const clearMasksBtn = document.getElementById("kb-clear-masks") as HTMLButtonElement | null;

  const autoDetectRow = document.getElementById("kb-autodetect-row");
  const autoDetectCheckbox = document.getElementById(
    "kb-toggle-autodetect",
  ) as HTMLInputElement | null;
  const guessRow = document.getElementById("kb-guess-row");
  const guessCheckbox = document.getElementById("kb-toggle-guess") as HTMLInputElement | null;
  const streamerCheckbox = document.getElementById("kb-toggle-streamer") as HTMLInputElement | null;
  const progressRow =
    document.getElementById("kb-progress-row") ?? document.getElementById("kb-yt-progress-row");
  const progressCheckbox = (document.getElementById("kb-toggle-progress") ??
    document.getElementById("kb-toggle-yt-progress")) as HTMLInputElement | null;
  const peekKeyKbd = document.getElementById("kb-peek-key-kbd");
  const openOptionsHeaderBtn = document.getElementById("kb-open-options");
  const githubLink = document.getElementById("kb-link-github") as HTMLAnchorElement | null;
  const kofiLink = document.getElementById("kb-link-kofi") as HTMLAnchorElement | null;

  const channelRuleRadios = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[name="channel-rule"]'),
  );

  if (
    !statusDotEl ||
    !unsupportedCard ||
    !contextStripEl ||
    !togglesSection ||
    !peekHintEl ||
    !platformTagEl ||
    !channelNameEl ||
    !toggleActiveBtn ||
    !channelRuleRow ||
    !masksSection ||
    !maskListEl ||
    !addMaskBtn ||
    !copyCodeBtn ||
    !clearMasksBtn ||
    !autoDetectCheckbox ||
    !guessCheckbox ||
    !streamerCheckbox ||
    !progressRow ||
    !progressCheckbox ||
    !peekKeyKbd
  ) {
    return;
  }

  // Wire all external footer URLs strictly from src/config/links.ts (omitting any null links)
  bindExternalLink(githubLink, EXTERNAL_LINKS.githubRepo);
  bindExternalLink(kofiLink, EXTERNAL_LINKS.kofi);

  openOptionsHeaderBtn?.addEventListener("click", openExtensionOptions);
  unsupportedOptionsBtn?.addEventListener("click", openExtensionOptions);

  let currentStatus: PageStatus | null = null;
  let currentSettings: UserSettings = await loadSettings();
  let feedbackTimer: number | null = null;
  let rescanSpinTimer: number | null = null;
  let scanRefreshTimer: number | null = null;
  let scanRefreshAttempts = 0;
  let pendingMutationFollowUp = false;
  let preMutationAutoMaskCount = 0;
  let mutationPollBaseline: { maskSignature: string; autoMaskCount: number } | null = null;
  let lastHighlightedMaskId: string | null = null;
  let ruleDisclosureOpen = false;
  let layoutFormMode: LayoutFormMode = null;
  let layoutFormTargetVariantId: string | null = null;

  const clearScanRefreshTimer = (): void => {
    if (scanRefreshTimer !== null) {
      window.clearTimeout(scanRefreshTimer);
      scanRefreshTimer = null;
    }
  };

  const resetMutationFollowUp = (): void => {
    pendingMutationFollowUp = false;
    mutationPollBaseline = null;
  };

  const armMutationFollowUp = (): void => {
    clearScanRefreshTimer();
    scanRefreshAttempts = 0;
    preMutationAutoMaskCount = currentStatus?.autoMaskCount ?? 0;
    pendingMutationFollowUp = true;
    mutationPollBaseline = null;
  };

  const showInlineFeedback = (message: string, isError = false): void => {
    if (!copyFeedbackEl) return;
    copyFeedbackEl.textContent = message;
    copyFeedbackEl.classList.toggle("kb-inline-status--error", isError);
    if (feedbackTimer !== null) {
      window.clearTimeout(feedbackTimer);
    }
    feedbackTimer = window.setTimeout(() => {
      copyFeedbackEl.textContent = "";
      copyFeedbackEl.classList.remove("kb-inline-status--error");
      feedbackTimer = null;
    }, 1800);
  };

  const setStatusDot = (tone: StatusDotTone, label: string): void => {
    statusDotEl.className = `kb-status-dot kb-status-dot--${tone}`;
    statusDotEl.setAttribute("aria-label", `Status: ${label}`);
    statusDotEl.title = label;
  };

  const setStatusBanner = (
    text: string | null,
    tone: "warn" | "neutral" = "warn",
    showPauseIcon = false,
  ): void => {
    if (!statusBannerEl) return;
    if (!text) {
      statusBannerEl.hidden = true;
      if (statusBannerTextEl) {
        statusBannerTextEl.textContent = "";
      } else {
        statusBannerEl.textContent = "";
      }
      return;
    }
    statusBannerEl.hidden = false;
    statusBannerEl.className = `kb-status-banner kb-status-banner--${tone}`;
    if (bannerIconEl) {
      bannerIconEl.hidden = !showPauseIcon;
    }
    if (statusBannerTextEl) {
      statusBannerTextEl.textContent = text;
    } else {
      statusBannerEl.textContent = text;
    }
  };

  const setSubline = (text: string | null, dormant = false): void => {
    if (!contextSublineEl) return;
    if (!text) {
      contextSublineEl.hidden = true;
      contextSublineEl.textContent = "";
      contextSublineEl.classList.remove("kb-context-subline--dormant");
      return;
    }
    contextSublineEl.hidden = false;
    contextSublineEl.textContent = text;
    contextSublineEl.classList.toggle("kb-context-subline--dormant", dormant);
  };

  const setHoveredMaskHighlight = (maskId: string | null, force = false): void => {
    if (!force && lastHighlightedMaskId === maskId) return;
    lastHighlightedMaskId = maskId;
    if (!currentStatus) return;
    void sendMessageToActiveTab({
      type: "KB_HIGHLIGHT_MASK",
      maskId,
    });
  };

  const renderDeleteLayoutDefaultIcon = (button: HTMLButtonElement): void => {
    button.textContent = "";
    button.appendChild(createTrashIconSvg());
  };

  let layoutDeleteConfirm: TwoClickConfirmController | null = null;
  if (layoutDeleteBtn) {
    renderDeleteLayoutDefaultIcon(layoutDeleteBtn);
    layoutDeleteConfirm = bindTwoClickConfirm(layoutDeleteBtn, {
      defaultLabel: "Delete",
      confirmLabel: "Confirm?",
      defaultAriaLabel: "Delete active layout",
      confirmAriaLabel: "Click again to confirm deleting active layout",
      confirmClass: "kb-btn--confirm-danger",
      timeoutMs: 2000,
      renderDefault: renderDeleteLayoutDefaultIcon,
      onConfirm: async () => {
        const targetId = layoutFormTargetVariantId ?? currentStatus?.activeVariantId ?? null;
        if (!targetId) return;
        closeLayoutForm();
        armMutationFollowUp();
        maskListController.clearHover();
        const res = await sendMessageToActiveTab<ContentResponse>({
          type: "KB_DELETE_LAYOUT",
          variantId: targetId,
        });
        if (res && res.ok && "status" in res) {
          renderStatus(res.status);
        } else if (res && !res.ok) {
          showInlineFeedback(res.error, true);
          await refreshStatus();
        } else {
          await refreshStatus();
        }
      },
    });
  }

  const closeLayoutForm = (): void => {
    layoutFormMode = null;
    layoutFormTargetVariantId = null;
    layoutDeleteConfirm?.reset();
    if (layoutFormEl) {
      layoutFormEl.hidden = true;
    }
    if (layoutInputEl) {
      layoutInputEl.value = "";
      layoutInputEl.removeAttribute("aria-invalid");
    }
    if (layoutDeleteBtn) {
      layoutDeleteBtn.hidden = true;
    }
    layoutNewBtn?.classList.remove("kb-mini-btn--active");
    layoutEditBtn?.classList.remove("kb-mini-btn--active");
  };

  const openLayoutForm = (mode: "create" | "rename"): void => {
    if (!layoutFormEl || !layoutInputEl || !currentStatus) return;
    if (
      currentStatus.state === "paused" ||
      currentStatus.state === "dormant_non_chess" ||
      currentStatus.isEmbed ||
      !currentStatus.channelId
    ) {
      return;
    }

    layoutDeleteConfirm?.reset();
    layoutFormMode = mode;
    layoutInputEl.removeAttribute("aria-invalid");

    if (mode === "create") {
      layoutFormTargetVariantId = null;
      layoutFormEl.setAttribute("aria-label", "Create layout");
      layoutInputEl.placeholder = "New layout name";
      layoutInputEl.value = "";
      if (layoutDeleteBtn) {
        layoutDeleteBtn.hidden = true;
      }
      layoutNewBtn?.classList.add("kb-mini-btn--active");
      layoutEditBtn?.classList.remove("kb-mini-btn--active");
    } else {
      const activeLayout =
        currentStatus.layouts.find((l) => l.id === currentStatus?.activeVariantId) ??
        currentStatus.layouts.find((l) => l.active) ??
        currentStatus.layouts[0] ??
        null;
      if (!activeLayout) {
        closeLayoutForm();
        return;
      }
      layoutFormTargetVariantId = activeLayout.id;
      layoutFormEl.setAttribute("aria-label", "Rename or delete layout");
      layoutInputEl.placeholder = "Layout name";
      layoutInputEl.value = activeLayout.name;
      if (layoutDeleteBtn) {
        layoutDeleteBtn.hidden = false;
        layoutDeleteBtn.disabled = false;
      }
      layoutNewBtn?.classList.remove("kb-mini-btn--active");
      layoutEditBtn?.classList.add("kb-mini-btn--active");
    }

    layoutFormEl.hidden = false;
    layoutInputEl.focus();
    if (typeof layoutInputEl.select === "function") {
      layoutInputEl.select();
    }
  };

  const submitLayoutForm = async (): Promise<void> => {
    if (!layoutInputEl || !layoutFormMode || !currentStatus) return;
    const trimmed = layoutInputEl.value.trim();

    if (layoutFormMode === "rename") {
      if (trimmed.length === 0) {
        layoutInputEl.setAttribute("aria-invalid", "true");
        layoutInputEl.focus();
        return;
      }
      const targetId = layoutFormTargetVariantId ?? currentStatus.activeVariantId;
      if (!targetId) {
        closeLayoutForm();
        return;
      }
      closeLayoutForm();
      const res = await sendMessageToActiveTab<ContentResponse>({
        type: "KB_RENAME_LAYOUT",
        variantId: targetId,
        name: trimmed,
      });
      if (res && res.ok && "status" in res) {
        renderStatus(res.status);
      } else if (res && !res.ok) {
        showInlineFeedback(res.error, true);
        await refreshStatus();
      } else {
        await refreshStatus();
      }
      return;
    }

    // Create mode
    const nameToCreate = trimmed || `Layout ${currentStatus.layouts.length + 1}`;
    closeLayoutForm();
    armMutationFollowUp();
    maskListController.clearHover();
    const res = await sendMessageToActiveTab<ContentResponse>({
      type: "KB_CREATE_LAYOUT",
      name: nameToCreate,
    });
    if (res && res.ok && "status" in res) {
      renderStatus(res.status);
    } else if (res && !res.ok) {
      showInlineFeedback(res.error, true);
      await refreshStatus();
    } else {
      await refreshStatus();
    }
  };

  const maskListController = createMaskListController(maskListEl, {
    onUpdateMask: async (req: MaskUpdateRequest, armFollowUp: boolean) => {
      if (armFollowUp) {
        armMutationFollowUp();
      }
      const res = await sendMessageToActiveTab<ContentResponse>({
        type: "KB_UPDATE_MASK",
        maskId: req.maskId,
        scope: req.scope,
        role: req.role,
        style: req.style,
        solidVariant: req.solidVariant,
        customColor: req.customColor,
      });
      if (res && res.ok && "status" in res) {
        renderStatus(res.status);
      } else {
        await refreshStatus();
      }
    },
    onToggleMaskHidden: async (mask: MaskSummary, hidden: boolean) => {
      if (mask.scope !== "auto" && hidden) {
        armMutationFollowUp();
      }
      const res = await sendMessageToActiveTab<ContentResponse>({
        type: "KB_TOGGLE_MASK_HIDDEN",
        maskId: mask.id,
        scope: mask.scope,
        hidden,
      });
      if (res && res.ok && "status" in res) {
        renderStatus(res.status);
      } else {
        await refreshStatus();
      }
    },
    onDeleteMask: async (mask: MaskSummary) => {
      const manualScope: "channel" | "session" =
        mask.scope === "session" ? "session" : "channel";
      armMutationFollowUp();
      const res = await sendMessageToActiveTab<ContentResponse>({
        type: "KB_DELETE_MASK",
        maskId: mask.id,
        scope: manualScope,
      });
      if (res && res.ok && "status" in res) {
        renderStatus(res.status);
      } else {
        await refreshStatus();
      }
    },
    onHighlightMask: (maskId: string | null, force = false) => {
      setHoveredMaskHighlight(maskId, force);
    },
  });

  const clearConfirm = bindTwoClickConfirm(clearMasksBtn, {
    defaultLabel: "Clear",
    confirmLabel: "Confirm?",
    defaultAriaLabel: "Clear manual masks",
    confirmAriaLabel: "Click again to confirm clearing manual masks",
    confirmClass: "kb-btn--confirm-danger",
    timeoutMs: 2000,
    onConfirm: async () => {
      clearMasksBtn.disabled = true;
      armMutationFollowUp();
      maskListController.clearHover();
      await sendMessageToActiveTab({ type: "KB_CLEAR_CHANNEL_MASKS" });
      await refreshStatus();
    },
  });

  const handleDocumentKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && layoutFormMode !== null) {
      event.preventDefault();
      event.stopPropagation();
      closeLayoutForm();
    }
  };

  const handlePageHide = (): void => {
    clearScanRefreshTimer();
    resetMutationFollowUp();
    if (rescanSpinTimer !== null) {
      window.clearTimeout(rescanSpinTimer);
      rescanSpinTimer = null;
    }
    document.removeEventListener("keydown", handleDocumentKeyDown);
    maskListController.clearHover();
    maskListController.dispose();
  };

  const handleWindowBlur = (): void => {
    if (document.activeElement?.tagName !== "SELECT") {
      maskListController.clearHover();
    }
  };

  document.addEventListener("keydown", handleDocumentKeyDown);
  window.addEventListener("pagehide", handlePageHide);
  window.addEventListener("blur", handleWindowBlur);

  const syncTogglesFromSettings = (
    settings: UserSettings,
    showYtProgress: boolean,
    canvasReadback: CanvasProbeStatus = "ok",
    channelRule: ChannelRule | null = null,
  ): void => {
    const degradedReason = getDegradedReadbackReason(canvasReadback);
    const canvasDegraded = degradedReason !== null;

    const autoDetectBlocked =
      canvasDegraded || (settings.activationMode === "manual_only" && channelRule !== "allow");
    autoDetectCheckbox.checked = settings.autoDetectEnabled;
    autoDetectCheckbox.disabled = autoDetectBlocked;
    const autoTooltip = degradedReason
      ? degradedReason
      : settings.activationMode === "manual_only" && channelRule !== "allow"
        ? "Auto-Detect disabled in Manual Only mode (change mode in Options or set channel Rule to Always)"
        : "Automatically detect vertical eval bars locally";
    if (autoDetectRow) {
      autoDetectRow.title = autoTooltip;
      autoDetectRow.classList.toggle("kb-toggle-cell--disabled", autoDetectBlocked);
    }
    autoDetectCheckbox.setAttribute("aria-label", autoTooltip);

    const guessBlocked = canvasDegraded || settings.streamerMode;
    guessCheckbox.checked = settings.guessEvalEnabled;
    guessCheckbox.disabled = guessBlocked;
    const guessTooltip = degradedReason
      ? degradedReason
      : settings.streamerMode
        ? "Guess the Eval is paused while Streamer Mode is active"
        : "Show 5-step Guess-the-Eval picker before revealing eval bars";
    if (guessRow) {
      guessRow.title = guessTooltip;
      guessRow.classList.toggle("kb-toggle-cell--disabled", guessBlocked);
    }
    guessCheckbox.setAttribute("aria-label", guessTooltip);

    streamerCheckbox.checked = settings.streamerMode;
    progressCheckbox.checked = settings.hideYoutubeProgressBar;
    progressRow.hidden = !showYtProgress;
    peekKeyKbd.textContent = settings.peekKey.toUpperCase();
  };

  const syncFooterPeekHint = (status: PageStatus | null): void => {
    if (!status) {
      peekHintEl.hidden = true;
      return;
    }
    const shouldShow =
      (status.maskCount > 0 || status.boardFocusActive) &&
      !status.settings.streamerMode &&
      status.state === "ready";
    peekHintEl.hidden = !shouldShow;
  };

  const syncBoardFocusStrip = (status: PageStatus): void => {
    if (!boardStripEl) return;
    const isUnsupportedRoute =
      status.state === "excluded_shorts" ||
      status.state === "no_video" ||
      status.state === "pip_paused";
    const isPaused = status.state === "paused";
    const isDormant = status.state === "dormant_non_chess";
    const disabled = isPaused || isDormant || isUnsupportedRoute;

    boardStripEl.hidden = false;
    boardStripEl.classList.toggle("kb-board-strip--disabled", disabled);

    if (boardIconEl) {
      boardIconEl.classList.toggle("kb-board-icon--active", status.boardFocusActive && !disabled);
    }

    if (boardBadgeEl) {
      boardBadgeEl.hidden = !status.boardFocusActive;
      if (status.boardFocusActive) {
        boardBadgeEl.textContent = status.hasManualBoardRect ? "Custom" : "Auto";
        boardBadgeEl.classList.toggle("kb-micro-pill--muted", disabled);
      }
    }

    if (boardPickBtn) {
      boardPickBtn.hidden = !status.boardFocusEnabled;
      boardPickBtn.disabled = disabled;
      boardPickBtn.title = isPaused
        ? "Resume KibitzBlock to set board area"
        : isDormant
          ? "Activate KibitzBlock to set board area"
          : "Drag to set custom board area";
    }

    if (boardClearBtn) {
      boardClearBtn.hidden = !(status.boardFocusEnabled && status.hasManualBoardRect);
      boardClearBtn.disabled = disabled;
    }

    if (boardFocusToggle) {
      boardFocusToggle.checked = status.boardFocusEnabled;
      boardFocusToggle.disabled = disabled;
      boardFocusToggle.setAttribute(
        "aria-label",
        isPaused
          ? "Board Focus disabled while paused"
          : isDormant
            ? "Board Focus disabled while dormant"
            : "Toggle Board Focus",
      );
    }
  };

  const syncLayoutAndRescanControls = (status: PageStatus): void => {
    const isUnsupportedRoute =
      status.state === "excluded_shorts" ||
      status.state === "no_video" ||
      status.state === "pip_paused";
    const isPaused = status.state === "paused";
    const isDormant = status.state === "dormant_non_chess";
    const layoutDisabled = isPaused || isDormant;
    const hasChannelContext = !status.isEmbed && status.channelId !== null && !isUnsupportedRoute;
    const canvasDegraded = getDegradedReadbackReason(status.canvasReadback) !== null;

    if (layoutControlsEl) {
      layoutControlsEl.hidden = !hasChannelContext;
    }

    if (layoutSelectEl && hasChannelContext) {
      layoutSelectEl.textContent = "";
      if (status.layouts.length > 0) {
        for (const layout of status.layouts) {
          const opt = document.createElement("option");
          opt.value = layout.id;
          opt.textContent = layout.name;
          layoutSelectEl.appendChild(opt);
        }
        const activeId =
          status.activeVariantId ??
          status.layouts.find((l) => l.active)?.id ??
          status.layouts[0]!.id;
        layoutSelectEl.value = activeId;
      } else {
        const opt = document.createElement("option");
        opt.value = "";
        opt.textContent = "Default";
        layoutSelectEl.appendChild(opt);
        layoutSelectEl.value = "";
      }
      layoutSelectEl.disabled = layoutDisabled;
    }

    if (layoutNewBtn) {
      const atCap = status.layouts.length >= MAX_USER_LAYOUTS_PER_CHANNEL;
      layoutNewBtn.disabled = !hasChannelContext || layoutDisabled || atCap;
      layoutNewBtn.title = atCap
        ? `Maximum of ${MAX_USER_LAYOUTS_PER_CHANNEL} layouts per channel reached`
        : isPaused
          ? "Resume KibitzBlock to create a layout"
          : isDormant
            ? "Activate KibitzBlock to create a layout"
            : "New layout";
    }

    if (layoutEditBtn) {
      const hasLayouts = status.layouts.length > 0;
      layoutEditBtn.hidden = !hasChannelContext || !hasLayouts;
      layoutEditBtn.disabled = !hasChannelContext || !hasLayouts || layoutDisabled;
      layoutEditBtn.setAttribute("aria-label", "Rename or delete layout");
      layoutEditBtn.title = isPaused
        ? "Resume KibitzBlock to edit layout"
        : isDormant
          ? "Activate KibitzBlock to edit layout"
          : "Rename or delete layout";
    }

    if (
      layoutFormMode !== null &&
      (!hasChannelContext ||
        layoutDisabled ||
        (layoutFormMode === "rename" &&
          (status.layouts.length === 0 ||
            (layoutFormTargetVariantId !== null &&
              !status.layouts.some((l) => l.id === layoutFormTargetVariantId)))))
    ) {
      closeLayoutForm();
    }

    if (rescanBtn) {
      const autoModeBlocked =
        status.settings.activationMode === "manual_only" && status.channelRule !== "allow";
      const rescanDisabled =
        isPaused ||
        isDormant ||
        isUnsupportedRoute ||
        canvasDegraded ||
        !status.settings.autoDetectEnabled ||
        autoModeBlocked;
      rescanBtn.disabled = rescanDisabled;
      rescanBtn.title = isPaused
        ? "Resume KibitzBlock to rescan"
        : isDormant
          ? "Activate KibitzBlock to rescan"
          : canvasDegraded
            ? "Pixel readback unavailable"
            : !status.settings.autoDetectEnabled || autoModeBlocked
              ? "Enable Auto-Detect to rescan"
              : "Rescan eval bars";
    }
  };

  const renderMaskListAndActions = (status: PageStatus, showList: boolean): void => {
    clearConfirm.reset();
    const isPaused = status.state === "paused";
    const hasMasks = showList && status.masks.length > 0;
    const manualMaskCount = showList
      ? status.masks.filter((mask) => mask.scope !== "auto").length
      : 0;

    maskListController.render({
      masks: status.masks,
      showList,
      isPaused,
      canvasReadback: status.canvasReadback,
      defaultSolidVariant: status.defaultSolidVariant,
    });

    copyCodeBtn.hidden = !hasMasks;
    clearMasksBtn.hidden = !hasMasks;

    if (!hasMasks) {
      clearMasksBtn.disabled = true;
      clearMasksBtn.title = "No manual masks to clear";
      clearMasksBtn.setAttribute("aria-label", "No manual masks to clear");
      return;
    }

    copyCodeBtn.disabled = !status.shareCode;
    const hasManualMasks = manualMaskCount > 0;
    if (isPaused) {
      clearMasksBtn.disabled = true;
      clearMasksBtn.title = "Resume KibitzBlock to clear masks";
      clearMasksBtn.setAttribute("aria-label", "Clear manual masks (disabled while paused)");
    } else {
      clearMasksBtn.disabled = !hasManualMasks;
      clearMasksBtn.title = hasManualMasks ? "Clear manual masks" : "No manual masks to clear";
      clearMasksBtn.setAttribute(
        "aria-label",
        hasManualMasks ? "Clear manual masks" : "No manual masks to clear",
      );
    }
  };

  const syncChannelRuleControl = (status: PageStatus | null): void => {
    const canSetRule =
      status !== null &&
      !status.isEmbed &&
      status.channelId !== null &&
      status.state !== "excluded_shorts" &&
      status.state !== "no_video";

    if (ruleToggleBtn) {
      ruleToggleBtn.hidden = !canSetRule;
      if (!canSetRule || !status) {
        ruleDisclosureOpen = false;
        channelRuleRow.hidden = true;
        ruleToggleBtn.setAttribute("aria-expanded", "false");
        ruleToggleBtn.classList.remove(
          "kb-rule-chip--open",
          "kb-rule-chip--allow",
          "kb-rule-chip--block",
        );
        return;
      }

      if (status.state === "paused") {
        ruleDisclosureOpen = false;
      }

      const ruleLabel = formatChannelRuleLabel(status.channelRule);
      ruleToggleBtn.textContent = `Rule: ${ruleLabel} ▾`;
      ruleToggleBtn.setAttribute("aria-label", `Channel rule: ${ruleLabel}`);
      ruleToggleBtn.title = `Channel activation rule (Default uses ${formatActivationModeLabel(status.activationMode)})`;
      ruleToggleBtn.setAttribute("aria-expanded", ruleDisclosureOpen ? "true" : "false");
      ruleToggleBtn.classList.toggle("kb-rule-chip--open", ruleDisclosureOpen);
      ruleToggleBtn.classList.toggle("kb-rule-chip--allow", status.channelRule === "allow");
      ruleToggleBtn.classList.toggle("kb-rule-chip--block", status.channelRule === "block");
      channelRuleRow.hidden = !ruleDisclosureOpen;
    } else {
      channelRuleRow.hidden = !canSetRule;
      if (!canSetRule || !status) return;
    }

    const currentVal = status.channelRule ?? "auto";
    for (const radio of channelRuleRadios) {
      radio.checked =
        radio.value === currentVal || (currentVal === "auto" && radio.value === "default");
    }
  };

  const syncPausedVisualRestraint = (isPaused: boolean, isDormant = false): void => {
    ruleToggleBtn?.classList.toggle("kb-paused-muted", isPaused);
    layoutControlsEl?.classList.toggle("kb-paused-muted", isPaused || isDormant);
    masksBarEl?.classList.toggle("kb-paused-muted", isPaused);
    copyCodeBtn.classList.toggle("kb-paused-muted", isPaused);
    togglesSection.classList.toggle("kb-paused-muted", isPaused);
  };

  const scheduleFollowUpScanRefresh = (status: PageStatus): void => {
    if (
      status.state !== "ready" ||
      !status.autoDetectActive ||
      status.suppressedAutoCount > 0
    ) {
      resetMutationFollowUp();
      clearScanRefreshTimer();
      return;
    }

    if (mutationPollBaseline !== null) {
      const currentSignature = computeMaskSummarySignature(status.masks);
      if (
        currentSignature !== mutationPollBaseline.maskSignature ||
        status.autoMaskCount !== mutationPollBaseline.autoMaskCount
      ) {
        mutationPollBaseline = null;
      }
    }

    const isMutationPolling = mutationPollBaseline !== null;
    const shouldPollEmptyScan =
      status.maskCount === 0 &&
      (status.autoDetectPhase === "candidate" || status.autoDetectPhase === "searching");

    if (
      (!isMutationPolling && !shouldPollEmptyScan) ||
      scanRefreshAttempts >= MAX_SCAN_REFRESH_ATTEMPTS
    ) {
      if (scanRefreshAttempts >= MAX_SCAN_REFRESH_ATTEMPTS) {
        mutationPollBaseline = null;
      }
      clearScanRefreshTimer();
      return;
    }

    if (scanRefreshTimer !== null) return;
    const delayMs =
      isMutationPolling || status.autoDetectPhase === "candidate"
        ? MUTATION_SCAN_REFRESH_DELAY_MS
        : DEFAULT_SCAN_REFRESH_DELAY_MS;
    scanRefreshTimer = window.setTimeout(() => {
      scanRefreshTimer = null;
      scanRefreshAttempts += 1;
      void refreshStatus();
    }, delayMs);
  };

  const resolveConditionalBanner = (
    status: PageStatus,
  ): { text: string; tone: "warn" | "neutral"; showPauseIcon: boolean } | null => {
    if (status.state === "paused") {
      if (!status.settings.enabled) {
        return {
          text: "KibitzBlock is disabled globally",
          tone: "neutral",
          showPauseIcon: false,
        };
      }
      return {
        text: "Paused for this video",
        tone: "warn",
        showPauseIcon: true,
      };
    }
    if (status.canvasReadback === "randomized") {
      return {
        text: "Privacy shields blocked pixel readback. Auto-detect paused; using manual Slate masks.",
        tone: "warn",
        showPauseIcon: false,
      };
    }
    if (status.canvasReadback === "tainted") {
      return {
        text: "Protected stream blocked pixel readback. Auto-detect paused; using manual Slate masks.",
        tone: "warn",
        showPauseIcon: false,
      };
    }
    if (status.storageNotice) {
      return {
        text: status.storageNotice,
        tone: "warn",
        showPauseIcon: false,
      };
    }
    return null;
  };

  const renderStatus = (status: PageStatus | null): void => {
    currentStatus = status;

    if (!status) {
      clearScanRefreshTimer();
      resetMutationFollowUp();
      closeLayoutForm();
      syncChannelRuleControl(null);
      syncPausedVisualRestraint(false);
      setStatusDot("dormant", "Standby");
      toggleActiveBtn.hidden = true;
      unsupportedCard.hidden = false;
      contextStripEl.hidden = true;
      setStatusBanner(null);
      if (boardStripEl) boardStripEl.hidden = true;
      masksSection.hidden = true;
      togglesSection.hidden = true;
      syncFooterPeekHint(null);
      return;
    }

    unsupportedCard.hidden = true;
    contextStripEl.hidden = false;
    masksSection.hidden = false;
    togglesSection.hidden = false;

    currentSettings = status.settings;
    syncChannelRuleControl(status);
    syncPausedVisualRestraint(
      status.state === "paused",
      status.state === "dormant_non_chess",
    );
    syncTogglesFromSettings(
      status.settings,
      status.platform === "youtube" && !status.isEmbed,
      status.canvasReadback,
      status.channelRule,
    );
    syncBoardFocusStrip(status);
    syncLayoutAndRescanControls(status);
    syncFooterPeekHint(status);

    const banner = resolveConditionalBanner(status);
    if (banner) {
      setStatusBanner(banner.text, banner.tone, banner.showPauseIcon);
    } else {
      setStatusBanner(null);
    }

    platformTagEl.hidden = false;
    platformTagEl.textContent = status.isEmbed
      ? status.platform === "twitch"
        ? "Twitch Embed"
        : "YT Embed"
      : status.platform === "twitch"
        ? "Twitch"
        : "YouTube";
    platformTagEl.className =
      status.platform === "twitch"
        ? "kb-platform-tag kb-platform-tag--twitch"
        : "kb-platform-tag";

    if (modeTagEl) {
      modeTagEl.textContent = formatActivationModeLabel(status.activationMode);
      modeTagEl.hidden = Boolean(ruleToggleBtn && !ruleToggleBtn.hidden);
    }

    if (status.state === "excluded_shorts") {
      clearScanRefreshTimer();
      resetMutationFollowUp();
      closeLayoutForm();
      setStatusDot("dormant", "Disabled on YouTube Shorts");
      channelNameEl.textContent = "YouTube Shorts";
      setSubline("Masks are disabled on Shorts.", true);
      toggleActiveBtn.hidden = true;
      addMaskBtn.disabled = true;
      setAddMaskButtonStyle(addMaskBtn, false);
      addMaskBtn.title = "";
      addMaskBtn.textContent = "+ Add Mask";
      renderMaskListAndActions(status, false);
      return;
    }

    if (status.state === "no_video") {
      clearScanRefreshTimer();
      resetMutationFollowUp();
      closeLayoutForm();
      setStatusDot("dormant", "Standby");
      channelNameEl.textContent =
        status.platform === "twitch" ? "No live player" : "No video player";
      setSubline("Open a video or stream to add masks.", true);
      toggleActiveBtn.hidden = true;
      addMaskBtn.disabled = true;
      setAddMaskButtonStyle(addMaskBtn, false);
      addMaskBtn.title = "";
      addMaskBtn.textContent = "+ Add Mask";
      renderMaskListAndActions(status, false);
      return;
    }

    if (status.state === "pip_paused") {
      clearScanRefreshTimer();
      resetMutationFollowUp();
      closeLayoutForm();
      setStatusDot("paused", "Paused in Picture-in-Picture");
      channelNameEl.textContent = status.channelId ?? "Picture-in-Picture";
      setSubline("Masks pause during Picture-in-Picture.");
      toggleActiveBtn.hidden = true;
      addMaskBtn.disabled = true;
      setAddMaskButtonStyle(addMaskBtn, false);
      addMaskBtn.title = "";
      addMaskBtn.textContent = "+ Add Mask";
      renderMaskListAndActions(status, true);
      return;
    }

    if (status.isEmbed) {
      channelNameEl.textContent = "Embedded player";
    } else if (status.channelId) {
      channelNameEl.textContent = status.channelDisplayName
        ? `${status.channelDisplayName} (${status.channelId})`
        : status.channelId;
    } else {
      channelNameEl.textContent =
        status.platform === "twitch" ? "Twitch (detecting...)" : "YouTube (detecting...)";
    }

    if (status.state === "dormant_non_chess") {
      clearScanRefreshTimer();
      resetMutationFollowUp();
      closeLayoutForm();
      setStatusDot("dormant", "Dormant");
      if (status.activationReason === "channel_rule_block") {
        setSubline("Dormant · Ignored channel", true);
      } else if (status.activationReason === "manual_only_dormant") {
        setSubline("Dormant · Manual mode", true);
      } else if (status.isEmbed) {
        setSubline("Dormant · Session-only embed", true);
      } else {
        setSubline("Dormant · Non-chess video", true);
      }

      toggleActiveBtn.hidden = false;
      toggleActiveBtn.disabled = false;
      toggleActiveBtn.className = "kb-header-btn kb-header-btn--ghost";
      toggleActiveBtn.textContent = "Activate";
      toggleActiveBtn.setAttribute("aria-label", "Activate KibitzBlock on this video");

      addMaskBtn.disabled = false;
      setAddMaskButtonStyle(addMaskBtn, true);
      addMaskBtn.title = "";
      addMaskBtn.textContent = "+ Add Mask";
      addMaskBtn.setAttribute("aria-label", "Add a new mask on the video");
      renderMaskListAndActions(status, false);
      return;
    }

    if (status.state === "paused") {
      clearScanRefreshTimer();
      resetMutationFollowUp();
      closeLayoutForm();
      const globallyDisabled = !status.settings.enabled;
      setStatusDot(
        globallyDisabled ? "dormant" : "paused",
        globallyDisabled ? "Disabled" : "Paused",
      );
      setSubline(globallyDisabled ? "Disabled in Options" : null, globallyDisabled);

      toggleActiveBtn.hidden = false;
      toggleActiveBtn.disabled = false;
      toggleActiveBtn.className = "kb-header-btn kb-header-btn--primary";
      toggleActiveBtn.textContent = globallyDisabled ? "Enable" : "Resume";
      toggleActiveBtn.setAttribute(
        "aria-label",
        globallyDisabled
          ? "Enable KibitzBlock"
          : status.platform === "twitch"
            ? "Resume KibitzBlock for this stream"
            : "Resume KibitzBlock for this video",
      );

      addMaskBtn.disabled = true;
      setAddMaskButtonStyle(addMaskBtn, false);
      addMaskBtn.title = globallyDisabled
        ? "Enable KibitzBlock to add masks"
        : "Resume KibitzBlock to add masks";
      addMaskBtn.textContent = "+ Add Mask";
      renderMaskListAndActions(status, !globallyDisabled);
      return;
    }

    // Active ("ready")
    setStatusDot("active", "Active");

    toggleActiveBtn.hidden = false;
    toggleActiveBtn.disabled = false;
    toggleActiveBtn.className = "kb-header-btn kb-header-btn--ghost";
    toggleActiveBtn.textContent = "Pause";
    toggleActiveBtn.setAttribute(
      "aria-label",
      status.platform === "twitch"
        ? "Pause KibitzBlock for this stream"
        : "Pause KibitzBlock for this video",
    );

    const sublineParts: string[] = [];
    if (status.tabOverride === "active" && status.channelRule === "block") {
      sublineParts.push("Session wake");
    } else if (status.activationReason === "channel_rule_allow") {
      sublineParts.push("Always (Channel)");
    } else if (status.twitchCategory && status.twitchCategory.toLowerCase() === "chess") {
      sublineParts.push("Twitch Chess");
    }

    if (status.maskCount === 0) {
      if (status.suppressedAutoCount > 0) {
        sublineParts.unshift("Cleared for this video");
      } else if (status.autoDetectActive) {
        sublineParts.unshift(status.autoDetectPhase === "hidden" ? "Camera cut" : "Scanning");
      } else if (sublineParts.length === 0) {
        sublineParts.push("No masks yet");
      }
    }

    setSubline(sublineParts.length > 0 ? sublineParts.join(" · ") : null, false);

    addMaskBtn.disabled = false;
    setAddMaskButtonStyle(addMaskBtn, true);
    addMaskBtn.title = "";
    addMaskBtn.textContent = status.selecting ? "Cancel" : "+ Add Mask";
    addMaskBtn.setAttribute(
      "aria-label",
      status.selecting ? "Cancel mask selection" : "Add a new mask on the video",
    );

    renderMaskListAndActions(status, true);
    if (pendingMutationFollowUp) {
      pendingMutationFollowUp = false;
      if (status.autoDetectActive && status.suppressedAutoCount === 0) {
        const autoAlreadyIncreased = status.autoMaskCount > preMutationAutoMaskCount;
        if (!autoAlreadyIncreased || status.autoDetectPhase === "candidate") {
          mutationPollBaseline = {
            maskSignature: computeMaskSummarySignature(status.masks),
            autoMaskCount: status.autoMaskCount,
          };
        } else {
          mutationPollBaseline = null;
        }
      } else {
        mutationPollBaseline = null;
      }
    }
    scheduleFollowUpScanRefresh(status);
  };

  const refreshStatus = async (): Promise<void> => {
    const response = await sendMessageToActiveTab<ContentResponse>({ type: "KB_GET_STATUS" });
    if (response && response.ok && "status" in response) {
      renderStatus(response.status);
    } else {
      renderStatus(null);
    }
  };

  const updateQuickToggle = async (patch: Partial<UserSettings>): Promise<void> => {
    scanRefreshAttempts = 0;
    resetMutationFollowUp();
    currentSettings = await saveSettings(patch);
    if (currentStatus) {
      const res = await sendMessageToActiveTab<ContentResponse>({
        type: "KB_UPDATE_SETTINGS",
        patch,
      });
      if (res && res.ok && "status" in res) {
        renderStatus(res.status);
      } else {
        await refreshStatus();
      }
    } else {
      syncTogglesFromSettings(currentSettings, false);
    }
  };

  // Header Pause / Resume / Activate / Enable
  toggleActiveBtn.addEventListener("click", async () => {
    toggleActiveBtn.disabled = true;
    scanRefreshAttempts = 0;
    resetMutationFollowUp();
    closeLayoutForm();
    maskListController.clearHover();

    if (currentStatus && currentStatus.state === "paused" && !currentStatus.settings.enabled) {
      await updateQuickToggle({ enabled: true });
      toggleActiveBtn.disabled = false;
      return;
    }

    const res = await sendMessageToActiveTab<ContentResponse>({ type: "KB_TOGGLE_TAB_ACTIVE" });
    toggleActiveBtn.disabled = false;
    if (res && res.ok && "status" in res) {
      renderStatus(res.status);
    } else {
      await refreshStatus();
    }
  });

  // Board Focus controls
  boardFocusToggle?.addEventListener("change", async () => {
    if (!currentStatus || boardFocusToggle.disabled) return;
    const enabled = boardFocusToggle.checked;
    if (enabled) {
      armMutationFollowUp();
    }
    const res = await sendMessageToActiveTab<ContentResponse>({
      type: "KB_SET_BOARD_FOCUS",
      enabled,
    });
    if (res && res.ok && "status" in res) {
      renderStatus(res.status);
    } else {
      await refreshStatus();
    }
  });

  boardPickBtn?.addEventListener("click", async () => {
    if (!currentStatus || boardPickBtn.disabled) return;
    maskListController.clearHover();
    const scope = currentStatus.isEmbed || !currentStatus.channelId ? "video" : "channel";
    const res = await sendMessageToActiveTab({
      type: "KB_START_BOARD_PICK",
      scope,
    });
    if (res?.ok) {
      window.close();
    }
  });

  boardClearBtn?.addEventListener("click", async () => {
    if (!currentStatus || boardClearBtn.disabled) return;
    const res = await sendMessageToActiveTab<ContentResponse>({
      type: "KB_CLEAR_BOARD_RECT",
    });
    if (res && res.ok && "status" in res) {
      renderStatus(res.status);
    } else {
      await refreshStatus();
    }
  });

  // Layout switcher & inline create/rename/delete bar
  layoutSelectEl?.addEventListener("change", async () => {
    if (!currentStatus || layoutSelectEl.disabled) return;
    const variantId = layoutSelectEl.value;
    if (!variantId || !currentStatus.layouts.some((l) => l.id === variantId)) return;
    closeLayoutForm();
    armMutationFollowUp();
    maskListController.clearHover();
    const res = await sendMessageToActiveTab<ContentResponse>({
      type: "KB_SWITCH_LAYOUT",
      variantId,
    });
    if (res && res.ok && "status" in res) {
      renderStatus(res.status);
    } else {
      await refreshStatus();
    }
  });

  layoutNewBtn?.addEventListener("click", () => {
    if (layoutNewBtn.disabled) return;
    if (layoutFormMode === "create") {
      closeLayoutForm();
    } else {
      openLayoutForm("create");
    }
  });

  layoutEditBtn?.addEventListener("click", () => {
    if (layoutEditBtn.disabled) return;
    if (layoutFormMode === "rename") {
      closeLayoutForm();
    } else {
      openLayoutForm("rename");
    }
  });

  layoutSaveBtn?.addEventListener("click", () => {
    void submitLayoutForm();
  });

  layoutCancelBtn?.addEventListener("click", () => {
    closeLayoutForm();
  });

  layoutInputEl?.addEventListener("input", () => {
    layoutInputEl.removeAttribute("aria-invalid");
  });

  layoutInputEl?.addEventListener("keydown", (event: KeyboardEvent) => {
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      void submitLayoutForm();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeLayoutForm();
    }
  });

  layoutFormEl?.addEventListener("keydown", (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeLayoutForm();
    }
  });

  // Rescan button
  rescanBtn?.addEventListener("click", async () => {
    if (!currentStatus || rescanBtn.disabled) return;
    rescanBtn.classList.remove("kb-rescan-spinning");
    if (rescanSpinTimer !== null) {
      window.clearTimeout(rescanSpinTimer);
    }
    rescanBtn.classList.add("kb-rescan-spinning");
    rescanSpinTimer = window.setTimeout(() => {
      rescanBtn.classList.remove("kb-rescan-spinning");
      rescanSpinTimer = null;
    }, RESCAN_SPIN_MS);

    armMutationFollowUp();
    const res = await sendMessageToActiveTab<ContentResponse>({ type: "KB_RESCAN" });
    if (res && res.ok && "status" in res) {
      renderStatus(res.status);
    } else {
      await refreshStatus();
    }
  });

  // Mask actions row
  addMaskBtn.addEventListener("click", async () => {
    if (!currentStatus || addMaskBtn.disabled) return;
    maskListController.clearHover();
    if (currentStatus.selecting) {
      await sendMessageToActiveTab({ type: "KB_CANCEL_SELECTION" });
      await refreshStatus();
      return;
    }
    const res = await sendMessageToActiveTab({
      type: "KB_START_SELECTION",
    });
    if (res?.ok) {
      window.close();
    }
  });

  copyCodeBtn.addEventListener("click", async () => {
    if (!currentStatus?.shareCode) return;
    const copied = await copyTextToClipboard(currentStatus.shareCode);
    showInlineFeedback(copied ? "Copied" : "Copy failed", !copied);
  });

  // Channel rule disclosure chip & radio pill
  ruleToggleBtn?.addEventListener("click", () => {
    if (!currentStatus || ruleToggleBtn.hidden) return;
    ruleDisclosureOpen = !ruleDisclosureOpen;
    syncChannelRuleControl(currentStatus);
  });

  for (const radio of channelRuleRadios) {
    radio.addEventListener("change", async () => {
      if (!radio.checked || !currentStatus) return;
      scanRefreshAttempts = 0;
      resetMutationFollowUp();
      closeLayoutForm();
      maskListController.clearHover();
      const rule: ChannelRule | null =
        radio.value === "allow" ? "allow" : radio.value === "block" ? "block" : null;
      const res = await sendMessageToActiveTab<ContentResponse>({
        type: "KB_SET_CHANNEL_RULE",
        rule,
      });
      if (res && res.ok && "status" in res) {
        renderStatus(res.status);
      } else {
        await refreshStatus();
      }
    });
  }

  // 2x2 Quick Toggles
  autoDetectCheckbox.addEventListener("change", () => {
    if (autoDetectCheckbox.disabled) return;
    void updateQuickToggle({ autoDetectEnabled: autoDetectCheckbox.checked });
  });

  guessCheckbox.addEventListener("change", () => {
    if (guessCheckbox.disabled) return;
    void updateQuickToggle({ guessEvalEnabled: guessCheckbox.checked });
  });

  streamerCheckbox.addEventListener("change", () => {
    void updateQuickToggle({ streamerMode: streamerCheckbox.checked });
  });

  progressCheckbox.addEventListener("change", () => {
    void updateQuickToggle({ hideYoutubeProgressBar: progressCheckbox.checked });
  });

  closeLayoutForm();
  syncTogglesFromSettings(currentSettings, false);
  await refreshStatus();
}
