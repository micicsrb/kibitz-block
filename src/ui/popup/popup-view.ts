/**
 * Minimal stub popup controller (Stage 1).
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import type { MaskFillStyle, SolidColorVariant, UserSettings } from "../../core/types.js";
import {
  type ContentResponse,
  type PageStatus,
  sendMessageToActiveTab,
} from "../../platforms/webext/messaging.js";
import { loadSettings, saveSettings } from "../../platforms/webext/storage.js";

type FillChoice = "auto" | "slate" | "black";

function toFillChoice(style: MaskFillStyle, solidVariant: SolidColorVariant): FillChoice {
  if (style === "solid") {
    return solidVariant === "black" ? "black" : "slate";
  }
  return "auto";
}

function fromFillChoice(choice: FillChoice): {
  defaultMaskStyle: MaskFillStyle;
  defaultSolidVariant: SolidColorVariant;
} {
  if (choice === "black") {
    return { defaultMaskStyle: "solid", defaultSolidVariant: "black" };
  }
  if (choice === "slate") {
    return { defaultMaskStyle: "solid", defaultSolidVariant: "slate" };
  }
  return { defaultMaskStyle: "sampled", defaultSolidVariant: "slate" };
}

export async function initPopupView(): Promise<void> {
  const badgeEl = document.getElementById("kb-badge");
  const channelEl = document.getElementById("kb-channel");
  const summaryEl = document.getElementById("kb-summary");
  const warningEl = document.getElementById("kb-canvas-warning");
  const newMaskBtn = document.getElementById("kb-new-mask") as HTMLButtonElement | null;
  const clearMasksBtn = document.getElementById("kb-clear-masks") as HTMLButtonElement | null;
  const radios = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[name="fill-style"]'),
  );

  if (!badgeEl || !channelEl || !summaryEl || !warningEl || !newMaskBtn || !clearMasksBtn) {
    return;
  }

  let currentStatus: PageStatus | null = null;
  let currentSettings: UserSettings = await loadSettings();

  const syncFillRadios = (style: MaskFillStyle, solidVariant: SolidColorVariant): void => {
    const selected = toFillChoice(style, solidVariant);
    for (const radio of radios) {
      radio.checked = radio.value === selected;
    }
  };

  const renderStatus = (status: PageStatus | null): void => {
    currentStatus = status;

    if (!status) {
      badgeEl.textContent = "Inactive";
      badgeEl.className = "kb-pill kb-pill--muted";
      channelEl.textContent = "Not on a YouTube watch page";
      summaryEl.textContent = "Open a YouTube video to hide eval bars.";
      warningEl.hidden = true;
      newMaskBtn.disabled = true;
      clearMasksBtn.disabled = true;
      syncFillRadios(currentSettings.defaultMaskStyle, currentSettings.defaultSolidVariant);
      return;
    }

    syncFillRadios(status.defaultMaskStyle, status.defaultSolidVariant);
    warningEl.hidden = status.canvasReadback === "ok";

    if (status.state === "excluded_shorts") {
      badgeEl.textContent = "Disabled";
      badgeEl.className = "kb-pill kb-pill--muted";
      channelEl.textContent = "YouTube Shorts";
      summaryEl.textContent = "KibitzBlock is disabled on /shorts/*.";
      newMaskBtn.disabled = true;
      clearMasksBtn.disabled = true;
      return;
    }

    if (status.state === "no_video") {
      badgeEl.textContent = "Standby";
      badgeEl.className = "kb-pill kb-pill--muted";
      channelEl.textContent = "No active video player";
      summaryEl.textContent = "Open a YouTube watch video to create masks.";
      newMaskBtn.disabled = true;
      clearMasksBtn.disabled = true;
      return;
    }

    if (status.state === "pip_paused") {
      badgeEl.textContent = "PiP Paused";
      badgeEl.className = "kb-pill kb-pill--muted";
      channelEl.textContent = status.channelId ?? "YouTube video";
      summaryEl.textContent = "Masks pause cleanly during Picture-in-Picture.";
      newMaskBtn.disabled = true;
      clearMasksBtn.disabled = status.maskCount === 0;
      return;
    }

    // Active watch video ("ready")
    const totalMasks = status.maskCount;
    badgeEl.textContent = totalMasks > 0 ? `${totalMasks} active` : "Ready";
    badgeEl.className = totalMasks > 0 ? "kb-pill kb-pill--active" : "kb-pill kb-pill--muted";

    if (status.channelId) {
      channelEl.textContent = status.channelDisplayName
        ? `${status.channelDisplayName} (${status.channelId})`
        : status.channelId;
    } else {
      channelEl.textContent = "YouTube video (detecting channel…)";
    }

    if (totalMasks === 0) {
      summaryEl.textContent = "No masks yet — click below to snap an eval bar.";
    } else if (status.sessionMaskCount > 0 && status.sessionMaskCount === totalMasks) {
      summaryEl.textContent = `${totalMasks} mask${totalMasks === 1 ? "" : "s"} (this video only)`;
    } else if (status.sessionMaskCount > 0) {
      summaryEl.textContent = `${totalMasks} masks (${status.sessionMaskCount} this video only)`;
    } else {
      summaryEl.textContent = `${totalMasks} saved channel mask${totalMasks === 1 ? "" : "s"}`;
    }

    newMaskBtn.disabled = false;
    newMaskBtn.textContent = status.selecting
      ? "Cancel Selection"
      : "New Mask (Click-to-Snap)";
    clearMasksBtn.disabled = totalMasks === 0;
  };

  const refreshStatus = async (): Promise<void> => {
    const response = await sendMessageToActiveTab<ContentResponse>({ type: "KB_GET_STATUS" });
    if (response && response.ok && "status" in response) {
      renderStatus(response.status);
    } else {
      renderStatus(null);
    }
  };

  newMaskBtn.addEventListener("click", async () => {
    if (!currentStatus || currentStatus.state !== "ready") return;
    if (currentStatus.selecting) {
      await sendMessageToActiveTab({ type: "KB_CANCEL_SELECTION" });
      await refreshStatus();
      return;
    }
    const res = await sendMessageToActiveTab({ type: "KB_START_SELECTION" });
    if (res?.ok) {
      window.close();
    }
  });

  clearMasksBtn.addEventListener("click", async () => {
    clearMasksBtn.disabled = true;
    await sendMessageToActiveTab({ type: "KB_CLEAR_CHANNEL_MASKS" });
    await refreshStatus();
  });

  for (const radio of radios) {
    radio.addEventListener("change", async () => {
      if (!radio.checked) return;
      const choice = radio.value as FillChoice;
      const patch = fromFillChoice(choice);
      currentSettings = await saveSettings(patch);
      await sendMessageToActiveTab({
        type: "KB_SET_FILL_STYLE",
        style: patch.defaultMaskStyle,
        solidVariant: patch.defaultSolidVariant,
      });
      await refreshStatus();
    });
  }

  syncFillRadios(currentSettings.defaultMaskStyle, currentSettings.defaultSolidVariant);
  await refreshStatus();
}
