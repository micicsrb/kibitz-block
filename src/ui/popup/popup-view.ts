/**
 * Streamlined KibitzBlock Popup Controller: status header (YouTube/Twitch/Embeds),
 * recessed segmented channel Rule control (Auto / Always / Ignore), unified Masks section
 * (+ Add Mask, inline per-mask Role/Style/Redraw/Delete editing, Copy Code, ghost Clear),
 * 2x2 quick toggles, Options launcher, and sticky GitHub + Support footer from EXTERNAL_LINKS.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { EXTERNAL_LINKS } from "../../config/links.js";
import type {
  ChannelRule,
  MaskFillStyle,
  MaskRole,
  SolidColorVariant,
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

type FillChoice = "auto" | "slate" | "black" | "blur";

function toFillChoice(style: MaskFillStyle, solidVariant: SolidColorVariant): FillChoice {
  if (style === "blur") return "blur";
  if (style === "solid") return solidVariant === "black" ? "black" : "slate";
  return "auto";
}

function fromFillChoice(choice: FillChoice): {
  style: MaskFillStyle;
  solidVariant?: SolidColorVariant;
} {
  if (choice === "blur") return { style: "blur" };
  if (choice === "black") return { style: "solid", solidVariant: "black" };
  if (choice === "slate") return { style: "solid", solidVariant: "slate" };
  return { style: "sampled" };
}

function roleDisplayName(role: MaskRole): string {
  return role === "eval" ? "Eval" : "Other";
}

function toUiRoleValue(role: MaskRole): "eval" | "lines" {
  return role === "eval" ? "eval" : "lines";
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

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand below.
  }

  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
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

export async function initPopupView(): Promise<void> {
  const badgeEl = document.getElementById("kb-badge");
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
    !badgeEl ||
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

  // Wire all external footer URLs strictly from src/config/links.ts
  if (githubLink) githubLink.href = EXTERNAL_LINKS.githubRepo;
  if (kofiLink) kofiLink.href = EXTERNAL_LINKS.kofi;

  openOptionsHeaderBtn?.addEventListener("click", openExtensionOptions);
  unsupportedOptionsBtn?.addEventListener("click", openExtensionOptions);

  let currentStatus: PageStatus | null = null;
  let currentSettings: UserSettings = await loadSettings();
  let copyTimer: number | null = null;

  const syncTogglesFromSettings = (
    settings: UserSettings,
    showYtProgress: boolean,
    canvasDegraded = false,
  ): void => {
    autoDetectCheckbox.checked = settings.autoDetectEnabled;
    const autoTooltip = canvasDegraded
      ? "Auto-Detect paused: privacy shields blocked pixel readback"
      : settings.activationMode === "manual_only"
        ? "Auto-Detect off in Manual Only mode (enable in Options or set channel to Always)"
        : "Automatically detect vertical eval bars locally";
    if (autoDetectRow) {
      autoDetectRow.title = autoTooltip;
    }
    autoDetectCheckbox.setAttribute("aria-label", autoTooltip);
    guessCheckbox.checked = settings.guessEvalEnabled;
    streamerCheckbox.checked = settings.streamerMode;
    ytProgressCheckbox.checked = settings.hideYoutubeProgressBar;
    ytProgressRow.hidden = !showYtProgress;
    peekKeyKbd.textContent = settings.peekKey.toUpperCase();
  };

  const createMaskRow = (mask: MaskSummary, index: number, canRedraw: boolean): HTMLLIElement => {
    const li = document.createElement("li");
    li.className = "kb-mask-item";
    const isAuto = mask.scope === "auto";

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
    if (isAuto) {
      roleSelect.disabled = true;
      roleSelect.title = "Redraw to pin manually";
    }

    const styleSelect = document.createElement("select");
    styleSelect.className = "kb-mask-select kb-mask-select--style";
    styleSelect.setAttribute("aria-label", `Mask ${index + 1} style`);
    let blurOption: HTMLOptionElement | null = null;
    for (const opt of [
      { value: "auto", label: "Auto" },
      { value: "slate", label: "Slate" },
      { value: "black", label: "Black" },
      { value: "blur", label: "Blur" },
    ]) {
      const option = document.createElement("option");
      option.value = opt.value;
      option.textContent = opt.label;
      if (opt.value === "blur") blurOption = option;
      styleSelect.appendChild(option);
    }

    const maskSolidVariant = mask.solidVariant ?? currentSettings.defaultSolidVariant;
    const initialFill = toFillChoice(mask.style, maskSolidVariant);
    styleSelect.value = mask.role === "eval" && initialFill === "blur" ? "auto" : initialFill;
    if (blurOption) {
      blurOption.disabled = mask.role === "eval";
    }

    const sendMaskUpdate = async (nextRole: MaskRole, nextFill: FillChoice): Promise<void> => {
      const safeFill: FillChoice = nextRole === "eval" && nextFill === "blur" ? "auto" : nextFill;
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

    roleSelect.addEventListener("change", () => {
      const nextRole = roleSelect.value as MaskRole;
      const currentFill = styleSelect.value as FillChoice;
      const nextFill: FillChoice =
        nextRole === "eval" && currentFill === "blur" ? "auto" : currentFill;
      if (blurOption) {
        blurOption.disabled = nextRole === "eval";
      }
      styleSelect.value = nextFill;
      void sendMaskUpdate(nextRole, nextFill);
    });

    styleSelect.addEventListener("change", () => {
      const nextRole = roleSelect.value as MaskRole;
      const nextFill = styleSelect.value as FillChoice;
      void sendMaskUpdate(nextRole, nextFill);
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
      scopeEl.textContent = mask.scope === "session" ? "This video" : "Channel";
      scopeNode = scopeEl;
    }

    const redrawBtn = document.createElement("button");
    redrawBtn.type = "button";
    redrawBtn.className = "kb-mask-action kb-mask-action--redraw";
    redrawBtn.disabled = !canRedraw;
    redrawBtn.title = isAuto ? "Redraw and pin manually" : "Redraw";
    redrawBtn.setAttribute(
      "aria-label",
      isAuto
        ? `Redraw and pin auto-detected ${roleDisplayName(mask.role)} mask ${index + 1}`
        : `Redraw ${roleDisplayName(mask.role)} mask ${index + 1}`,
    );
    redrawBtn.appendChild(createRedrawIconSvg());
    redrawBtn.addEventListener("click", async () => {
      if (!canRedraw) return;
      const chosenRole = roleSelect.value as MaskRole;
      const chosenFill = styleSelect.value as FillChoice;
      const { style, solidVariant } = fromFillChoice(
        chosenRole === "eval" && chosenFill === "blur" ? "auto" : chosenFill,
      );
      const res = await sendMessageToActiveTab({
        type: "KB_START_SELECTION",
        role: chosenRole,
        style,
        solidVariant,
        replaceMaskId: mask.id,
        replaceScope: mask.scope,
      });
      if (res?.ok) {
        window.close();
      }
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "kb-mask-action kb-mask-action--del";
    delBtn.textContent = "×";
    delBtn.title = isAuto ? "Hide on this video" : "Remove";
    delBtn.setAttribute(
      "aria-label",
      isAuto
        ? `Hide auto-detected ${roleDisplayName(mask.role)} mask ${index + 1}`
        : `Remove ${roleDisplayName(mask.role)} mask ${index + 1}`,
    );
    delBtn.addEventListener("click", async () => {
      delBtn.disabled = true;
      await sendMessageToActiveTab({
        type: "KB_DELETE_MASK",
        maskId: mask.id,
        scope: mask.scope,
      });
      await refreshStatus();
    });

    li.append(roleSelect, styleSelect, scopeNode, redrawBtn, delBtn);
    return li;
  };

  const renderMaskList = (status: PageStatus, showList: boolean): void => {
    maskListEl.textContent = "";
    const hasMasks = showList && status.masks.length > 0;
    maskListEl.hidden = !hasMasks;
    copyShareBtn.hidden = !hasMasks;
    clearMasksBtn.hidden = !hasMasks;
    if (!hasMasks) return;

    const canRedraw = status.state !== "pip_paused" && status.state !== "excluded_shorts";
    status.masks.forEach((mask, index) => {
      maskListEl.appendChild(createMaskRow(mask, index, canRedraw));
    });

    copyShareBtn.disabled = !status.shareCode;
    clearMasksBtn.disabled = false;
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

  const renderStatus = (status: PageStatus | null): void => {
    currentStatus = status;

    if (!status) {
      badgeEl.textContent = "Standby";
      badgeEl.className = "kb-pill kb-pill--muted";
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
    peekHintEl.hidden = false;

    currentSettings = status.settings;
    syncChannelRuleControl(status);
    const canvasDegraded = status.canvasReadback !== "ok";
    syncTogglesFromSettings(
      status.settings,
      status.platform === "youtube" && !status.isEmbed,
      canvasDegraded,
    );
    warningEl.hidden = !canvasDegraded;
    if (status.canvasReadback === "randomized") {
      warningEl.textContent =
        "Privacy shields blocked pixel readback. Auto-detect paused; using manual Slate masks.";
    } else if (status.canvasReadback === "tainted") {
      warningEl.textContent =
        "Protected stream blocked pixel readback. Auto-detect paused; using manual Slate masks.";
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
      badgeEl.textContent = "Shorts";
      badgeEl.className = "kb-pill kb-pill--muted";
      channelEl.textContent = "YouTube Shorts";
      summaryEl.textContent = "Disabled on /shorts/*.";
      toggleActiveBtn.hidden = true;
      newMaskBtn.disabled = true;
      newMaskBtn.textContent = "+ Add Mask";
      renderMaskList(status, false);
      return;
    }

    if (status.state === "no_video") {
      badgeEl.textContent = "Standby";
      badgeEl.className = "kb-pill kb-pill--muted";
      channelEl.textContent = status.platform === "twitch" ? "No live player" : "No video player";
      summaryEl.textContent = "Open a video or stream to add masks.";
      toggleActiveBtn.hidden = true;
      newMaskBtn.disabled = true;
      newMaskBtn.textContent = "+ Add Mask";
      renderMaskList(status, false);
      return;
    }

    if (status.state === "pip_paused") {
      badgeEl.textContent = "PiP Paused";
      badgeEl.className = "kb-pill kb-pill--muted";
      channelEl.textContent = status.channelId ?? "Picture-in-Picture";
      summaryEl.textContent = "Masks pause during Picture-in-Picture.";
      toggleActiveBtn.hidden = true;
      newMaskBtn.disabled = true;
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
      if (status.activationReason === "channel_rule_block") {
        badgeEl.textContent = "Ignored";
        badgeEl.className = "kb-pill kb-pill--muted";
        summaryEl.textContent = "Ignored channel · Click Wake for this session";
      } else {
        badgeEl.textContent = "Dormant";
        badgeEl.className = "kb-pill kb-pill--dormant";
        summaryEl.textContent = status.isEmbed
          ? "Session-only · Click + Add Mask or Wake."
          : "Non-chess video · Smart Auto";
      }
      toggleActiveBtn.hidden = false;
      toggleActiveBtn.textContent = "Wake";
      toggleActiveBtn.setAttribute("aria-label", "Wake KibitzBlock on this video");
      newMaskBtn.disabled = false;
      newMaskBtn.textContent = "+ Add Mask";
      renderMaskList(status, false);
      return;
    }

    if (status.state === "paused") {
      badgeEl.textContent = "Paused";
      badgeEl.className = "kb-pill kb-pill--muted";
      summaryEl.textContent = status.settings.enabled
        ? "Paused on this channel."
        : "Disabled in Options.";
      toggleActiveBtn.hidden = false;
      toggleActiveBtn.textContent = "Wake";
      toggleActiveBtn.setAttribute("aria-label", "Resume KibitzBlock on this channel");
      newMaskBtn.disabled = false;
      newMaskBtn.textContent = "+ Add Mask";
      renderMaskList(status, true);
      return;
    }

    // Active ("ready")
    const totalMasks = status.maskCount;
    badgeEl.textContent = totalMasks > 0 ? `Active (${totalMasks})` : "Active";
    badgeEl.className = "kb-pill kb-pill--active";

    toggleActiveBtn.hidden = false;
    toggleActiveBtn.textContent = "Pause";
    toggleActiveBtn.setAttribute("aria-label", "Pause KibitzBlock on this channel");

    const modeHint =
      status.activationReason === "channel_rule_allow"
        ? "Always (Channel)"
        : status.twitchCategory && status.twitchCategory.toLowerCase() === "chess"
          ? "Twitch Chess"
          : status.activationMode === "always_on"
            ? "Always On"
            : status.activationMode === "manual_only"
              ? "Manual Only"
              : "Smart Auto";

    if (totalMasks === 0) {
      if (status.autoDetectActive) {
        summaryEl.textContent =
          status.autoDetectPhase === "hidden"
            ? `Camera cut · ${modeHint}`
            : `Scanning · ${modeHint}`;
      } else {
        summaryEl.textContent = `${modeHint} · No masks yet`;
      }
    } else if (status.autoMaskCount > 0 && status.autoMaskCount === totalMasks) {
      summaryEl.textContent = `${totalMasks} auto · ${modeHint}`;
    } else if (status.sessionMaskCount > 0 && status.sessionMaskCount === totalMasks) {
      summaryEl.textContent = `${totalMasks} this video · ${modeHint}`;
    } else {
      summaryEl.textContent = `${totalMasks} active · ${modeHint}`;
    }

    newMaskBtn.disabled = false;
    newMaskBtn.textContent = status.selecting ? "Cancel" : "+ Add Mask";
    newMaskBtn.setAttribute(
      "aria-label",
      status.selecting ? "Cancel mask selection" : "Add a new mask on the video",
    );

    renderMaskList(status, true);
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
    await sendMessageToActiveTab({ type: "KB_TOGGLE_TAB_ACTIVE" });
    toggleActiveBtn.disabled = false;
    await refreshStatus();
  });

  newMaskBtn.addEventListener("click", async () => {
    if (!currentStatus) return;
    if (currentStatus.selecting) {
      await sendMessageToActiveTab({ type: "KB_CANCEL_SELECTION" });
      await refreshStatus();
      return;
    }
    const res = await sendMessageToActiveTab({
      type: "KB_START_SELECTION",
      role: "eval",
      style: currentSettings.defaultMaskStyle,
      solidVariant: currentSettings.defaultSolidVariant,
    });
    if (res?.ok) {
      window.close();
    }
  });

  clearMasksBtn.addEventListener("click", async () => {
    clearMasksBtn.disabled = true;
    await sendMessageToActiveTab({ type: "KB_CLEAR_CHANNEL_MASKS" });
    await refreshStatus();
  });

  copyShareBtn.addEventListener("click", async () => {
    if (!currentStatus?.shareCode) return;
    const copied = await copyToClipboard(currentStatus.shareCode);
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
    currentSettings = await saveSettings(patch);
    if (currentStatus) {
      await sendMessageToActiveTab({ type: "KB_UPDATE_SETTINGS", patch });
      await refreshStatus();
    } else {
      syncTogglesFromSettings(currentSettings, false);
    }
  };

  autoDetectCheckbox.addEventListener("change", () => {
    void updateQuickToggle({ autoDetectEnabled: autoDetectCheckbox.checked });
  });

  guessCheckbox.addEventListener("change", () => {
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
