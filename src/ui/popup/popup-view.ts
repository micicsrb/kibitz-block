/**
 * Streamlined KibitzBlock Popup Controller: header status dot, recessed channel Rule track
 * (Default / Always / Ignore), unified Masks section with per-mask Eye Hide/Show toggle,
 * Match/Slate/Black/Blur editing, row hover-to-highlight, 2x2 quick toggles, and sticky footer.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { EXTERNAL_LINKS } from "../../config/links.js";
import type {
  CanvasProbeStatus,
  ChannelRule,
  MaskRole,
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
  type FillChoice,
  fromFillChoice,
  roleDisplayName,
  toFillChoice,
  toUiRoleValue,
} from "../shared/ui-helpers.js";

type StatusDotTone = "active" | "paused" | "disabled";

const MUTATION_SCAN_REFRESH_DELAY_MS = 350;
const DEFAULT_SCAN_REFRESH_DELAY_MS = 750;
const MAX_SCAN_REFRESH_ATTEMPTS = 5;

function computeMaskSummarySignature(masks: readonly MaskSummary[]): string {
  return masks
    .map(
      (mask) =>
        `${mask.id}:${mask.scope}:${mask.role}:${mask.style}:${mask.solidVariant ?? ""}:${mask.hidden ? "1" : "0"}`,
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

function createRedrawIconSvg(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", "M2.5 5V2.5H5M11 2.5h2.5V5M13.5 11v2.5H11M5 13.5H2.5V11");
  svg.appendChild(path);
  return svg;
}

function createEyeIconSvg(hidden: boolean): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  if (hidden) {
    const p1 = document.createElementNS(ns, "path");
    p1.setAttribute("d", "M2.5 2.5l11 11");
    const p2 = document.createElementNS(ns, "path");
    p2.setAttribute(
      "d",
      "M6.6 4.2A6.5 6.5 0 018 4c3.3 0 5.7 2.2 6.5 4-.4.9-1.1 1.9-2.1 2.7M4.1 5.7C2.9 6.5 2 7.3 1.5 8c.8 1.8 3.2 4 6.5 4 1 0 1.9-.2 2.7-.5",
    );
    svg.append(p1, p2);
  } else {
    const outer = document.createElementNS(ns, "path");
    outer.setAttribute(
      "d",
      "M1.5 8C2.3 6.2 4.7 4 8 4s5.7 2.2 6.5 4c-.8 1.8-3.2 4-6.5 4S2.3 9.8 1.5 8z",
    );
    const pupil = document.createElementNS(ns, "circle");
    pupil.setAttribute("cx", "8");
    pupil.setAttribute("cy", "8");
    pupil.setAttribute("r", "2");
    svg.append(outer, pupil);
  }

  return svg;
}

export async function initPopupView(): Promise<void> {
  const statusDotEl = document.getElementById("kb-status-dot");
  const unsupportedCard = document.getElementById("kb-unsupported-card");
  const unsupportedOptionsBtn = document.getElementById("kb-unsupported-options");
  const statusCard = document.getElementById("kb-status-card");
  const togglesSection = document.getElementById("kb-toggles-section");
  const peekHintEl = document.getElementById("kb-peek-hint");
  const platformTagEl = document.getElementById("kb-platform-tag");
  const channelEl = document.getElementById("kb-channel");
  const summaryEl = document.getElementById("kb-summary");
  const toggleActiveBtn = document.getElementById("kb-toggle-active") as HTMLButtonElement | null;
  const channelRuleRow = document.getElementById("kb-channel-rule-row");
  const warningEl = document.getElementById("kb-canvas-warning");
  const masksSection = document.getElementById("kb-masks-section");
  const maskListEl = document.getElementById("kb-mask-list");
  const newMaskBtn = document.getElementById("kb-new-mask") as HTMLButtonElement | null;
  const copyShareBtn = document.getElementById("kb-copy-share") as HTMLButtonElement | null;
  const copyFeedbackEl = document.getElementById("kb-copy-feedback");
  const clearMasksBtn = document.getElementById("kb-clear-masks") as HTMLButtonElement | null;
  const autoDetectRow = document.getElementById("kb-autodetect-row");
  const autoDetectCheckbox = document.getElementById(
    "kb-toggle-autodetect",
  ) as HTMLInputElement | null;
  const guessRow = document.getElementById("kb-guess-row");
  const guessCheckbox = document.getElementById("kb-toggle-guess") as HTMLInputElement | null;
  const streamerCheckbox = document.getElementById("kb-toggle-streamer") as HTMLInputElement | null;
  const ytProgressRow = document.getElementById("kb-yt-progress-row");
  const ytProgressCheckbox = document.getElementById(
    "kb-toggle-yt-progress",
  ) as HTMLInputElement | null;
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
    !statusCard ||
    !togglesSection ||
    !peekHintEl ||
    !platformTagEl ||
    !channelEl ||
    !summaryEl ||
    !toggleActiveBtn ||
    !channelRuleRow ||
    !warningEl ||
    !masksSection ||
    !maskListEl ||
    !newMaskBtn ||
    !copyShareBtn ||
    !copyFeedbackEl ||
    !clearMasksBtn ||
    !autoDetectCheckbox ||
    !guessCheckbox ||
    !streamerCheckbox ||
    !ytProgressRow ||
    !ytProgressCheckbox ||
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
  let copyTimer: number | null = null;
  let scanRefreshTimer: number | null = null;
  let scanRefreshAttempts = 0;
  let pendingMutationFollowUp = false;
  let preMutationAutoMaskCount = 0;
  let mutationPollBaseline: { maskSignature: string; autoMaskCount: number } | null = null;
  let lastHighlightedMaskId: string | null = null;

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

  const setStatusDot = (tone: StatusDotTone, label: string): void => {
    statusDotEl.className = `kb-status-dot kb-status-dot--${tone}`;
    statusDotEl.setAttribute("aria-label", `Status: ${label}`);
    statusDotEl.title = label;
  };

  const setHoveredMaskHighlight = (maskId: string | null): void => {
    if (lastHighlightedMaskId === maskId) return;
    lastHighlightedMaskId = maskId;
    if (!currentStatus) return;
    void sendMessageToActiveTab({
      type: "KB_HIGHLIGHT_MASK",
      maskId,
    });
  };

  maskListEl.addEventListener("mouseleave", () => {
    setHoveredMaskHighlight(null);
  });
  maskListEl.addEventListener("focusout", (event) => {
    const nextTarget = event.relatedTarget;
    if (!(nextTarget instanceof Node) || !maskListEl.contains(nextTarget)) {
      setHoveredMaskHighlight(null);
    }
  });
  window.addEventListener("pagehide", () => {
    clearScanRefreshTimer();
    resetMutationFollowUp();
    setHoveredMaskHighlight(null);
  });
  window.addEventListener("blur", () => {
    if (document.activeElement?.tagName !== "SELECT") {
      setHoveredMaskHighlight(null);
    }
  });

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
    ytProgressCheckbox.checked = settings.hideYoutubeProgressBar;
    ytProgressRow.hidden = !showYtProgress;
    peekKeyKbd.textContent = settings.peekKey.toUpperCase();
    if (currentStatus) {
      peekHintEl.hidden = settings.streamerMode;
    }
  };

  const createMaskRow = (
    mask: MaskSummary,
    index: number,
    canRedraw: boolean,
    canvasReadback: CanvasProbeStatus,
    isPaused: boolean,
  ): HTMLLIElement => {
    const li = document.createElement("li");
    const isAuto = mask.scope === "auto";
    const isHidden = Boolean(mask.hidden);
    const degradedReason = getDegradedReadbackReason(canvasReadback);
    const canvasDegraded = degradedReason !== null;
    const itemClasses = ["kb-mask-item"];
    if (isHidden) itemClasses.push("kb-mask-item--hidden");
    if (isPaused) itemClasses.push("kb-mask-item--paused");
    li.className = itemClasses.join(" ");

    li.addEventListener("mouseenter", () => {
      setHoveredMaskHighlight(isHidden || isPaused ? null : mask.id);
    });
    li.addEventListener("focusin", () => {
      setHoveredMaskHighlight(isHidden || isPaused ? null : mask.id);
    });

    const roleSelect = document.createElement("select");
    roleSelect.className = "kb-mask-select kb-mask-select--role";
    roleSelect.setAttribute("aria-label", `Mask ${index + 1} role`);
    for (const opt of [
      { value: "eval", label: "Eval" },
      { value: "lines", label: "Other" },
    ]) {
      const option = document.createElement("option");
      option.value = opt.value;
      option.textContent = opt.label;
      roleSelect.appendChild(option);
    }
    roleSelect.value = toUiRoleValue(mask.role);
    if (isAuto || isPaused) {
      roleSelect.disabled = true;
      roleSelect.title = isPaused ? "Paused for this video" : "Auto-detected eval mask";
    }

    const styleSelect = document.createElement("select");
    styleSelect.className = "kb-mask-select kb-mask-select--style";
    styleSelect.setAttribute("aria-label", `Mask ${index + 1} style`);
    let matchOption: HTMLOptionElement | null = null;
    let blurOption: HTMLOptionElement | null = null;
    for (const opt of [
      { value: "auto", label: canvasDegraded ? "Match (off)" : "Match" },
      { value: "slate", label: "Slate" },
      { value: "black", label: "Black" },
      { value: "blur", label: "Blur" },
    ]) {
      const option = document.createElement("option");
      option.value = opt.value;
      option.textContent = opt.label;
      if (opt.value === "auto") matchOption = option;
      if (opt.value === "blur") blurOption = option;
      styleSelect.appendChild(option);
    }

    const maskSolidVariant = mask.solidVariant ?? currentSettings.defaultSolidVariant;
    const rawInitialFill = toFillChoice(mask.style, maskSolidVariant);
    const savedInitialFill: FillChoice =
      mask.role === "eval" && rawInitialFill === "blur" ? "auto" : rawInitialFill;
    const displayedFill: FillChoice =
      canvasDegraded && savedInitialFill === "auto" ? "slate" : savedInitialFill;

    styleSelect.value = displayedFill;
    if (matchOption) {
      matchOption.disabled = canvasDegraded;
      if (degradedReason) {
        matchOption.title = degradedReason;
      }
    }
    if (isPaused) {
      styleSelect.disabled = true;
      styleSelect.title = "Paused for this video";
    } else if (degradedReason) {
      styleSelect.title = `Match ${degradedReason.toLowerCase()}`;
    }
    if (blurOption) {
      blurOption.disabled = mask.role === "eval";
    }

    const sendMaskUpdate = async (nextRole: MaskRole, nextFill: FillChoice): Promise<void> => {
      const safeFill: FillChoice =
        nextRole === "eval" && nextFill === "blur"
          ? canvasDegraded
            ? "slate"
            : "auto"
          : nextFill;
      const { style, solidVariant } = fromFillChoice(safeFill);
      const res = await sendMessageToActiveTab<ContentResponse>({
        type: "KB_UPDATE_MASK",
        maskId: mask.id,
        scope: mask.scope,
        role: nextRole,
        style,
        solidVariant,
      });
      if (res && res.ok && "status" in res) {
        renderStatus(res.status);
      } else {
        await refreshStatus();
      }
    };

    let activeRole: MaskRole = mask.role;
    let persistedFill: FillChoice = savedInitialFill;

    roleSelect.addEventListener("change", () => {
      if (isPaused) return;
      const nextRole = roleSelect.value as MaskRole;
      activeRole = nextRole;
      const nextFill: FillChoice =
        nextRole === "eval" && persistedFill === "blur"
          ? canvasDegraded
            ? "slate"
            : "auto"
          : persistedFill;
      persistedFill = nextFill;
      if (blurOption) {
        blurOption.disabled = nextRole === "eval";
      }
      styleSelect.value = canvasDegraded && nextFill === "auto" ? "slate" : nextFill;
      if (!isAuto) {
        armMutationFollowUp();
      }
      void sendMaskUpdate(nextRole, nextFill);
    });

    styleSelect.addEventListener("change", () => {
      if (isPaused) return;
      // Preserve legacy role: "custom" when only changing fill style.
      const nextFill = styleSelect.value as FillChoice;
      if (canvasDegraded && nextFill === "auto") {
        styleSelect.value = "slate";
        return;
      }
      persistedFill = nextFill;
      void sendMaskUpdate(activeRole, nextFill);
    });

    let scopeNode: HTMLElement;
    if (isAuto) {
      const wrap = document.createElement("span");
      wrap.className = "kb-mask-badge-wrap";
      const badge = document.createElement("span");
      badge.className = "kb-mask-badge kb-mask-badge--auto";
      badge.textContent = "Auto";
      badge.title = "Auto-detected eval bar";
      wrap.appendChild(badge);
      scopeNode = wrap;
    } else {
      const scopeEl = document.createElement("span");
      scopeEl.className = "kb-mask-scope";
      scopeEl.textContent = mask.scope === "session" ? "Video" : "Channel";
      scopeNode = scopeEl;
    }

    const eyeBtn = document.createElement("button");
    eyeBtn.type = "button";
    eyeBtn.className = "kb-mask-action kb-mask-action--eye";
    eyeBtn.disabled = isPaused;
    eyeBtn.setAttribute("aria-pressed", isHidden ? "true" : "false");
    eyeBtn.title = isPaused ? "Resume KibitzBlock to toggle mask" : isHidden ? "Show mask" : "Hide mask";
    eyeBtn.setAttribute(
      "aria-label",
      isHidden
        ? `Show ${roleDisplayName(mask.role)} mask ${index + 1}`
        : `Hide ${roleDisplayName(mask.role)} mask ${index + 1}`,
    );
    eyeBtn.appendChild(createEyeIconSvg(isHidden));
    eyeBtn.addEventListener("click", async () => {
      if (isPaused) return;
      eyeBtn.disabled = true;
      const nextHidden = !isHidden;
      if (nextHidden) {
        setHoveredMaskHighlight(null);
      }
      if (!isAuto && nextHidden) {
        armMutationFollowUp();
      }
      const res = await sendMessageToActiveTab<ContentResponse>({
        type: "KB_TOGGLE_MASK_HIDDEN",
        maskId: mask.id,
        scope: mask.scope,
        hidden: nextHidden,
      });
      if (res && res.ok && "status" in res) {
        renderStatus(res.status);
      } else {
        await refreshStatus();
      }
    });

    // AUTO masks intentionally expose only the visibility eye toggle (no Redraw).
    if (isAuto) {
      li.append(roleSelect, styleSelect, scopeNode, eyeBtn);
      return li;
    }

    const manualScope: "channel" | "session" = mask.scope === "session" ? "session" : "channel";

    const redrawBtn = document.createElement("button");
    redrawBtn.type = "button";
    redrawBtn.className = "kb-mask-action kb-mask-action--redraw";
    redrawBtn.disabled = !canRedraw || isPaused;
    redrawBtn.title = isPaused ? "Resume KibitzBlock to redraw mask" : "Redraw";
    redrawBtn.setAttribute(
      "aria-label",
      `Redraw ${roleDisplayName(mask.role)} mask ${index + 1}`,
    );
    redrawBtn.appendChild(createRedrawIconSvg());
    redrawBtn.addEventListener("click", async () => {
      if (!canRedraw || isPaused) return;
      setHoveredMaskHighlight(null);
      const chosenRole = activeRole;
      const chosenFill = styleSelect.value as FillChoice;
      const safeChoice: FillChoice =
        chosenRole === "eval" && chosenFill === "blur"
          ? canvasDegraded
            ? "slate"
            : "auto"
          : chosenFill;
      const { style, solidVariant } = fromFillChoice(safeChoice);
      const res = await sendMessageToActiveTab({
        type: "KB_START_SELECTION",
        role: chosenRole,
        style,
        solidVariant,
        replaceMaskId: mask.id,
        replaceScope: manualScope,
      });
      if (res?.ok) {
        window.close();
      }
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "kb-mask-action kb-mask-action--del";
    delBtn.disabled = isPaused;
    delBtn.textContent = "×";
    delBtn.title = isPaused ? "Resume KibitzBlock to delete mask" : "Delete mask";
    delBtn.setAttribute("aria-label", `Delete ${roleDisplayName(mask.role)} mask ${index + 1}`);
    delBtn.addEventListener("click", async () => {
      if (isPaused) return;
      delBtn.disabled = true;
      setHoveredMaskHighlight(null);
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
    });

    li.append(roleSelect, styleSelect, scopeNode, eyeBtn, redrawBtn, delBtn);
    return li;
  };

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
      setHoveredMaskHighlight(null);
      await sendMessageToActiveTab({ type: "KB_CLEAR_CHANNEL_MASKS" });
      await refreshStatus();
    },
  });

  const renderMaskList = (status: PageStatus, showList: boolean): void => {
    clearConfirm.reset();
    maskListEl.textContent = "";
    const isPaused = status.state === "paused";
    const hasMasks = showList && status.masks.length > 0;
    const manualMaskCount = showList
      ? status.masks.filter((mask) => mask.scope !== "auto").length
      : 0;
    maskListEl.hidden = !hasMasks;
    copyShareBtn.hidden = !hasMasks;
    clearMasksBtn.hidden = !hasMasks;
    if (!hasMasks) {
      clearMasksBtn.disabled = true;
      clearMasksBtn.title = "No manual masks to clear";
      clearMasksBtn.setAttribute("aria-label", "No manual masks to clear");
      setHoveredMaskHighlight(null);
      return;
    }

    if (isPaused) {
      setHoveredMaskHighlight(null);
    }

    const canRedraw =
      !isPaused && status.state !== "pip_paused" && status.state !== "excluded_shorts";
    status.masks.forEach((mask, index) => {
      maskListEl.appendChild(
        createMaskRow(mask, index, canRedraw, status.canvasReadback, isPaused),
      );
    });

    copyShareBtn.disabled = !status.shareCode;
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
    channelRuleRow.hidden = !canSetRule;
    if (!canSetRule || !status) return;

    const currentVal = status.channelRule ?? "auto";
    for (const radio of channelRuleRadios) {
      radio.checked = radio.value === currentVal;
    }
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

    if ((!isMutationPolling && !shouldPollEmptyScan) || scanRefreshAttempts >= MAX_SCAN_REFRESH_ATTEMPTS) {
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

  const renderStatus = (status: PageStatus | null): void => {
    currentStatus = status;

    if (!status) {
      clearScanRefreshTimer();
      resetMutationFollowUp();
      setStatusDot("disabled", "Standby");
      unsupportedCard.hidden = false;
      statusCard.hidden = true;
      warningEl.hidden = true;
      masksSection.hidden = true;
      togglesSection.hidden = true;
      peekHintEl.hidden = true;
      return;
    }

    unsupportedCard.hidden = true;
    statusCard.hidden = false;
    masksSection.hidden = false;
    togglesSection.hidden = false;
    peekHintEl.hidden = status.settings.streamerMode;

    currentSettings = status.settings;
    syncChannelRuleControl(status);
    syncTogglesFromSettings(
      status.settings,
      status.platform === "youtube" && !status.isEmbed,
      status.canvasReadback,
      status.channelRule,
    );

    if (status.canvasReadback === "randomized") {
      warningEl.textContent =
        "Privacy shields blocked pixel readback. Auto-detect paused; using manual Slate masks.";
      warningEl.hidden = false;
    } else if (status.canvasReadback === "tainted") {
      warningEl.textContent =
        "Protected stream blocked pixel readback. Auto-detect paused; using manual Slate masks.";
      warningEl.hidden = false;
    } else if (status.storageNotice) {
      warningEl.textContent = status.storageNotice;
      warningEl.hidden = false;
    } else {
      warningEl.hidden = true;
    }

    platformTagEl.hidden = false;
    platformTagEl.textContent = status.isEmbed
      ? status.platform === "twitch"
        ? "Twitch Embed"
        : "YT Embed"
      : status.platform === "twitch"
        ? "Twitch"
        : "YouTube";
    platformTagEl.className = status.platform === "twitch" ? "kb-tag kb-tag--twitch" : "kb-tag";

    if (status.state === "excluded_shorts") {
      clearScanRefreshTimer();
      resetMutationFollowUp();
      setStatusDot("disabled", "Disabled on YouTube Shorts");
      channelEl.textContent = "YouTube Shorts";
      summaryEl.textContent = "Masks are disabled on Shorts.";
      toggleActiveBtn.hidden = true;
      toggleActiveBtn.classList.remove("kb-btn--wake");
      newMaskBtn.disabled = true;
      newMaskBtn.title = "";
      newMaskBtn.textContent = "+ Add Mask";
      renderMaskList(status, false);
      return;
    }

    if (status.state === "no_video") {
      clearScanRefreshTimer();
      resetMutationFollowUp();
      setStatusDot("disabled", "Standby");
      channelEl.textContent = status.platform === "twitch" ? "No live player" : "No video player";
      summaryEl.textContent = "Open a video or stream to add masks.";
      toggleActiveBtn.hidden = true;
      toggleActiveBtn.classList.remove("kb-btn--wake");
      newMaskBtn.disabled = true;
      newMaskBtn.title = "";
      newMaskBtn.textContent = "+ Add Mask";
      renderMaskList(status, false);
      return;
    }

    if (status.state === "pip_paused") {
      clearScanRefreshTimer();
      resetMutationFollowUp();
      setStatusDot("paused", "Paused in Picture-in-Picture");
      channelEl.textContent = status.channelId ?? "Picture-in-Picture";
      summaryEl.textContent = "Masks pause during Picture-in-Picture.";
      toggleActiveBtn.hidden = true;
      toggleActiveBtn.classList.remove("kb-btn--wake");
      newMaskBtn.disabled = true;
      newMaskBtn.title = "";
      newMaskBtn.textContent = "+ Add Mask";
      renderMaskList(status, true);
      return;
    }

    if (status.isEmbed) {
      channelEl.textContent = "Embedded player";
    } else if (status.channelId) {
      channelEl.textContent = status.channelDisplayName
        ? `${status.channelDisplayName} (${status.channelId})`
        : status.channelId;
    } else {
      channelEl.textContent =
        status.platform === "twitch" ? "Twitch (detecting...)" : "YouTube (detecting...)";
    }

    if (status.state === "dormant_non_chess") {
      clearScanRefreshTimer();
      resetMutationFollowUp();
      if (status.activationReason === "channel_rule_block") {
        setStatusDot("disabled", "Ignored channel");
        summaryEl.textContent = "Ignored channel · Click Wake for this session";
      } else if (status.activationReason === "manual_only_dormant") {
        setStatusDot("disabled", "Manual Only");
        summaryEl.textContent = "Manual Only · Click + Add Mask";
      } else {
        setStatusDot("paused", "Dormant");
        summaryEl.textContent = status.isEmbed
          ? "Session-only · Click + Add Mask or Wake."
          : "Non-chess video · Smart Auto";
      }
      toggleActiveBtn.hidden = false;
      toggleActiveBtn.disabled = false;
      toggleActiveBtn.classList.add("kb-btn--wake");
      toggleActiveBtn.textContent = "Wake";
      toggleActiveBtn.setAttribute("aria-label", "Wake KibitzBlock on this video");
      newMaskBtn.disabled = false;
      newMaskBtn.title = "";
      newMaskBtn.textContent = "+ Add Mask";
      renderMaskList(status, false);
      return;
    }

    if (status.state === "paused") {
      clearScanRefreshTimer();
      resetMutationFollowUp();
      setStatusDot(
        status.settings.enabled ? "paused" : "disabled",
        status.settings.enabled ? "Paused" : "Disabled",
      );
      summaryEl.textContent = status.settings.enabled
        ? status.platform === "twitch"
          ? "Paused for this stream."
          : "Paused for this video."
        : "Disabled in Options.";
      toggleActiveBtn.hidden = false;
      toggleActiveBtn.disabled = false;
      toggleActiveBtn.classList.add("kb-btn--wake");
      toggleActiveBtn.textContent = "Wake";
      toggleActiveBtn.setAttribute(
        "aria-label",
        status.platform === "twitch"
          ? "Resume KibitzBlock for this stream"
          : "Resume KibitzBlock for this video",
      );
      newMaskBtn.disabled = true;
      newMaskBtn.title = status.settings.enabled
        ? "Resume KibitzBlock to add masks"
        : "Enable KibitzBlock to add masks";
      newMaskBtn.textContent = "+ Add Mask";
      renderMaskList(status, true);
      return;
    }

    // Active ("ready")
    const totalMasks = status.maskCount;
    setStatusDot("active", "Active");

    toggleActiveBtn.hidden = false;
    toggleActiveBtn.disabled = false;
    toggleActiveBtn.classList.remove("kb-btn--wake");
    toggleActiveBtn.textContent = "Pause";
    toggleActiveBtn.setAttribute(
      "aria-label",
      status.platform === "twitch"
        ? "Pause KibitzBlock for this stream"
        : "Pause KibitzBlock for this video",
    );

    const modeHint =
      status.tabOverride === "active" && status.channelRule === "block"
        ? "Session wake"
        : status.activationReason === "channel_rule_allow"
          ? "Always (Channel)"
          : status.twitchCategory && status.twitchCategory.toLowerCase() === "chess"
            ? "Twitch Chess"
            : status.activationMode === "always_on"
              ? "Always On"
              : status.activationMode === "manual_only"
                ? "Manual Only"
                : "Smart Auto";

    if (totalMasks === 0) {
      if (status.suppressedAutoCount > 0) {
        summaryEl.textContent = `Cleared for this video · ${modeHint}`;
      } else if (status.autoDetectActive) {
        summaryEl.textContent =
          status.autoDetectPhase === "hidden"
            ? `Camera cut · ${modeHint}`
            : `Scanning · ${modeHint}`;
      } else {
        summaryEl.textContent = `${modeHint} · No masks yet`;
      }
    } else {
      summaryEl.textContent = modeHint;
    }

    newMaskBtn.disabled = false;
    newMaskBtn.title = "";
    newMaskBtn.textContent = status.selecting ? "Cancel" : "+ Add Mask";
    newMaskBtn.setAttribute(
      "aria-label",
      status.selecting ? "Cancel mask selection" : "Add a new mask on the video",
    );

    renderMaskList(status, true);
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

  toggleActiveBtn.addEventListener("click", async () => {
    toggleActiveBtn.disabled = true;
    scanRefreshAttempts = 0;
    resetMutationFollowUp();
    setHoveredMaskHighlight(null);
    const res = await sendMessageToActiveTab<ContentResponse>({ type: "KB_TOGGLE_TAB_ACTIVE" });
    toggleActiveBtn.disabled = false;
    if (res && res.ok && "status" in res) {
      renderStatus(res.status);
    } else {
      await refreshStatus();
    }
  });

  newMaskBtn.addEventListener("click", async () => {
    if (!currentStatus || newMaskBtn.disabled) return;
    setHoveredMaskHighlight(null);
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

  copyShareBtn.addEventListener("click", async () => {
    if (!currentStatus?.shareCode) return;
    const copied = await copyTextToClipboard(currentStatus.shareCode);
    copyFeedbackEl.textContent = copied ? "Copied" : "Copy failed";
    if (copyTimer !== null) {
      window.clearTimeout(copyTimer);
    }
    copyTimer = window.setTimeout(() => {
      copyFeedbackEl.textContent = "";
      copyTimer = null;
    }, 1800);
  });

  for (const radio of channelRuleRadios) {
    radio.addEventListener("change", async () => {
      if (!radio.checked || !currentStatus) return;
      scanRefreshAttempts = 0;
      resetMutationFollowUp();
      setHoveredMaskHighlight(null);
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

  ytProgressCheckbox.addEventListener("change", () => {
    void updateQuickToggle({ hideYoutubeProgressBar: ytProgressCheckbox.checked });
  });

  syncTogglesFromSettings(currentSettings, false);
  await refreshStatus();
}
