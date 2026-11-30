/**
 * KibitzBlock Options Page Controller:
 * - Full UserSettings editor (activation mode, default fill, safe peek hotkey recorder,
 *   peek/hover timings, Guess-the-Eval, Streamer Mode, YouTube progress-bar shield)
 * - Saved Channel Presets manager (list, Copy Share Code, Import Share Code, Delete)
 * - Live storage.sync updates & centralized EXTERNAL_LINKS footer
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { EXTERNAL_LINKS } from "../../config/links.js";
import {
  normalizeRecordedPeekKey,
  normalizeUserSettings,
  parseChannelRuleKey,
  updateChannelRules,
} from "../../core/presets/schema.js";
import {
  channelPresetToSharePayload,
  decodeShareCode,
  encodeShareCode,
  sharePayloadToChannelPreset,
} from "../../core/presets/share-code.js";
import type {
  ActivationMode,
  ChannelPreset,
  MaskFillStyle,
  PlatformId,
  SolidColorVariant,
  UserSettings,
} from "../../core/types.js";
import {
  deleteChannelPreset,
  listAllChannelPresets,
  loadSettings,
  onSyncStorageChanged,
  PRESET_KEY_PREFIX,
  saveChannelPreset,
  saveSettings,
  SETTINGS_STORAGE_KEY,
} from "../../platforms/webext/storage.js";

type DefaultFillChoice = "auto" | "slate" | "black";

function toDefaultFillChoice(
  style: MaskFillStyle,
  solidVariant: SolidColorVariant,
): DefaultFillChoice {
  if (style === "solid") {
    return solidVariant === "black" ? "black" : "slate";
  }
  return "auto";
}

function fromDefaultFillChoice(choice: DefaultFillChoice): {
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

function formatDurationSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(ms % 1000 === 0 ? 1 : 2)} s`;
}

function summarizePresetMasks(preset: ChannelPreset): string {
  let evalCount = 0;
  let otherCount = 0;
  for (const variant of preset.variants) {
    for (const mask of variant.masks) {
      if (mask.role === "eval") evalCount += 1;
      else otherCount += 1;
    }
  }
  const parts: string[] = [];
  if (evalCount > 0) parts.push(`${evalCount} eval`);
  if (otherCount > 0) parts.push(`${otherCount} other`);
  return parts.join(", ") || "0 masks";
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }

  try {
    const el = document.createElement("textarea");
    el.value = text;
    el.setAttribute("readonly", "");
    el.style.position = "fixed";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    el.remove();
    return ok;
  } catch {
    return false;
  }
}

export async function initOptionsView(): Promise<void> {
  const saveStatusEl = document.getElementById("kb-save-status");
  const enabledInput = document.getElementById("opt-enabled") as HTMLInputElement | null;
  const autoDetectInput = document.getElementById("opt-auto-detect") as HTMLInputElement | null;
  const modeRadios = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[name="activationMode"]'),
  );
  const fillRadios = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[name="defaultFill"]'),
  );
  const peekKeyDisplay = document.getElementById("opt-peek-key-display");
  const peekRecordBtn = document.getElementById("opt-peek-record") as HTMLButtonElement | null;
  const peekResetBtn = document.getElementById("opt-peek-reset") as HTMLButtonElement | null;
  const hotkeyStatusEl = document.getElementById("opt-hotkey-status");
  const peekDurationInput = document.getElementById("opt-peek-duration") as HTMLInputElement | null;
  const peekDurationVal = document.getElementById("opt-peek-duration-val");
  const peekHoveredBoardInput = document.getElementById(
    "opt-peek-hovered-board",
  ) as HTMLInputElement | null;
  const hoverPeekInput = document.getElementById("opt-hover-peek") as HTMLInputElement | null;
  const hoverDelayInput = document.getElementById("opt-hover-delay") as HTMLInputElement | null;
  const hoverDelayVal = document.getElementById("opt-hover-delay-val");
  const guessEvalInput = document.getElementById("opt-guess-eval") as HTMLInputElement | null;
  const streamerModeInput = document.getElementById("opt-streamer-mode") as HTMLInputElement | null;
  const ytProgressInput = document.getElementById("opt-yt-progress") as HTMLInputElement | null;

  const rulesCountEl = document.getElementById("kb-rules-count");
  const rulesEmptyEl = document.getElementById("kb-rules-empty");
  const rulesListEl = document.getElementById("kb-rules-list");

  const importForm = document.getElementById("kb-import-form") as HTMLFormElement | null;
  const importCodeInput = document.getElementById("kb-import-code") as HTMLTextAreaElement | null;
  const importPlatformSelect = document.getElementById(
    "kb-import-platform",
  ) as HTMLSelectElement | null;
  const importChannelInput = document.getElementById(
    "kb-import-channel",
  ) as HTMLInputElement | null;
  const importStatusEl = document.getElementById("kb-import-status");
  const presetCountEl = document.getElementById("kb-preset-count");
  const presetsEmptyEl = document.getElementById("kb-presets-empty");
  const presetsListEl = document.getElementById("kb-presets-list");

  const githubLink = document.getElementById("opt-link-github") as HTMLAnchorElement | null;
  const issuesLink = document.getElementById("opt-link-issues") as HTMLAnchorElement | null;
  const kofiLink = document.getElementById("opt-link-kofi") as HTMLAnchorElement | null;
  const sponsorsLink = document.getElementById("opt-link-sponsors") as HTMLAnchorElement | null;

  if (
    !saveStatusEl ||
    !enabledInput ||
    !autoDetectInput ||
    !peekKeyDisplay ||
    !peekRecordBtn ||
    !peekResetBtn ||
    !hotkeyStatusEl ||
    !peekDurationInput ||
    !peekDurationVal ||
    !peekHoveredBoardInput ||
    !hoverPeekInput ||
    !hoverDelayInput ||
    !hoverDelayVal ||
    !guessEvalInput ||
    !streamerModeInput ||
    !ytProgressInput ||
    !rulesCountEl ||
    !rulesEmptyEl ||
    !rulesListEl ||
    !importForm ||
    !importCodeInput ||
    !importPlatformSelect ||
    !importChannelInput ||
    !importStatusEl ||
    !presetCountEl ||
    !presetsEmptyEl ||
    !presetsListEl
  ) {
    return;
  }

  // Wire all external URLs strictly from src/config/links.ts
  if (githubLink) githubLink.href = EXTERNAL_LINKS.githubRepo;
  if (issuesLink) issuesLink.href = EXTERNAL_LINKS.issues;
  if (kofiLink) kofiLink.href = EXTERNAL_LINKS.kofi;
  if (sponsorsLink) sponsorsLink.href = EXTERNAL_LINKS.githubSponsors;

  let settings: UserSettings = await loadSettings();
  let saveBannerTimer: number | null = null;
  let recordingHotkey = false;

  const flashSaved = (msg = "Saved"): void => {
    saveStatusEl.textContent = msg;
    if (saveBannerTimer !== null) {
      window.clearTimeout(saveBannerTimer);
    }
    saveBannerTimer = window.setTimeout(() => {
      saveStatusEl.textContent = "";
      saveBannerTimer = null;
    }, 1800);
  };

  const setHotkeyMessage = (text: string, isError = false): void => {
    hotkeyStatusEl.textContent = text;
    hotkeyStatusEl.className = text
      ? isError
        ? "kb-inline-msg kb-inline-msg--error"
        : "kb-inline-msg kb-inline-msg--ok"
      : "kb-inline-msg";
  };

  const setImportMessage = (text: string, isError = false): void => {
    importStatusEl.textContent = text;
    importStatusEl.className = text
      ? isError
        ? "kb-inline-msg kb-inline-msg--error"
        : "kb-inline-msg kb-inline-msg--ok"
      : "kb-inline-msg";
  };

  const renderSettings = (current: UserSettings): void => {
    enabledInput.checked = current.enabled;
    autoDetectInput.checked = current.autoDetectEnabled;

    for (const r of modeRadios) {
      r.checked = r.value === current.activationMode;
    }

    const fillChoice = toDefaultFillChoice(current.defaultMaskStyle, current.defaultSolidVariant);
    for (const r of fillRadios) {
      r.checked = r.value === fillChoice;
    }

    if (!recordingHotkey) {
      peekKeyDisplay.textContent = current.peekKey.toUpperCase();
      peekKeyDisplay.classList.remove("kb-kbd-lg--recording");
    }

    peekDurationInput.value = String(current.peekDurationMs);
    peekDurationVal.textContent = formatDurationSeconds(current.peekDurationMs);
    peekHoveredBoardInput.checked = current.peekHoveredBoardOnly;

    hoverPeekInput.checked = current.hoverPeekEnabled;
    hoverDelayInput.value = String(current.hoverPeekDelayMs);
    hoverDelayInput.disabled = !current.hoverPeekEnabled;
    hoverDelayVal.textContent = `${current.hoverPeekDelayMs} ms`;

    guessEvalInput.checked = current.guessEvalEnabled;
    streamerModeInput.checked = current.streamerMode;
    ytProgressInput.checked = current.hideYoutubeProgressBar;
    renderChannelRules(current);
  };

  const renderChannelRules = (current: UserSettings): void => {
    const entries = Object.entries(current.channelRules)
      .map(([rawKey, rule]) => {
        const parsed = parseChannelRuleKey(rawKey);
        return parsed ? { ...parsed, rule } : null;
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .reverse();

    rulesCountEl.textContent = `${entries.length} ${entries.length === 1 ? "rule" : "rules"}`;
    rulesEmptyEl.hidden = entries.length > 0;
    rulesListEl.textContent = "";

    for (const entry of entries) {
      const li = document.createElement("li");
      li.className = "kb-preset-item";

      const info = document.createElement("div");
      info.className = "kb-preset-info";

      const top = document.createElement("div");
      top.className = "kb-preset-top";

      const platformPill = document.createElement("span");
      platformPill.className =
        entry.platform === "twitch"
          ? "kb-platform-pill kb-platform-pill--twitch"
          : "kb-platform-pill";
      platformPill.textContent = entry.platform === "twitch" ? "Twitch" : "YouTube";

      const idEl = document.createElement("span");
      idEl.className = "kb-preset-id";
      idEl.textContent = entry.channelId;

      const rulePill = document.createElement("span");
      rulePill.className =
        entry.rule === "allow"
          ? "kb-rule-pill kb-rule-pill--allow"
          : "kb-rule-pill kb-rule-pill--block";
      rulePill.textContent = entry.rule === "allow" ? "Always" : "Ignore";

      top.append(platformPill, idEl, rulePill);
      info.appendChild(top);

      const actions = document.createElement("div");
      actions.className = "kb-preset-actions";

      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "kb-btn kb-btn--secondary";
      const nextRule = entry.rule === "allow" ? "block" : "allow";
      toggleBtn.textContent = nextRule === "allow" ? "Set Always" : "Set Ignore";
      toggleBtn.setAttribute(
        "aria-label",
        `Switch ${entry.channelId} rule to ${nextRule === "allow" ? "Always" : "Ignore"}`,
      );
      toggleBtn.addEventListener("click", () => {
        const nextRules = updateChannelRules(
          settings.channelRules,
          entry.platform,
          entry.channelId,
          nextRule,
        );
        void persistPatch({ channelRules: nextRules });
      });

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "kb-btn kb-btn--danger";
      removeBtn.textContent = "Remove";
      removeBtn.setAttribute("aria-label", `Remove channel rule for ${entry.channelId}`);
      removeBtn.addEventListener("click", () => {
        const nextRules = updateChannelRules(
          settings.channelRules,
          entry.platform,
          entry.channelId,
          null,
        );
        void persistPatch({ channelRules: nextRules });
      });

      actions.append(toggleBtn, removeBtn);
      li.append(info, actions);
      rulesListEl.appendChild(li);
    }
  };

  const persistPatch = async (patch: Partial<UserSettings>): Promise<void> => {
    settings = await saveSettings(patch);
    renderSettings(settings);
    flashSaved();
  };

  const renderPresets = async (): Promise<void> => {
    const presets = await listAllChannelPresets();
    presetCountEl.textContent = `${presets.length} saved`;
    presetsEmptyEl.hidden = presets.length > 0;
    presetsListEl.textContent = "";

    for (const preset of presets) {
      const li = document.createElement("li");
      li.className = "kb-preset-item";

      const info = document.createElement("div");
      info.className = "kb-preset-info";

      const top = document.createElement("div");
      top.className = "kb-preset-top";

      const platformPill = document.createElement("span");
      platformPill.className =
        preset.platform === "twitch"
          ? "kb-platform-pill kb-platform-pill--twitch"
          : "kb-platform-pill";
      platformPill.textContent = preset.platform === "twitch" ? "Twitch" : "YouTube";

      const nameEl = document.createElement("span");
      nameEl.className = "kb-preset-name";
      nameEl.textContent = preset.displayName ?? preset.channelId;

      top.append(platformPill, nameEl);

      if (preset.displayName && preset.displayName.toLowerCase() !== preset.channelId.toLowerCase()) {
        const idEl = document.createElement("span");
        idEl.className = "kb-preset-id";
        idEl.textContent = preset.channelId;
        top.appendChild(idEl);
      }

      const meta = document.createElement("div");
      meta.className = "kb-preset-meta";
      const updatedDate = new Date(preset.updatedAt).toLocaleDateString();
      meta.textContent = `${summarizePresetMasks(preset)} · Updated ${updatedDate}`;

      info.append(top, meta);

      const actions = document.createElement("div");
      actions.className = "kb-preset-actions";

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "kb-btn kb-btn--secondary";
      copyBtn.textContent = "Copy Code";
      copyBtn.setAttribute(
        "aria-label",
        `Copy Share Code for ${preset.displayName ?? preset.channelId}`,
      );
      copyBtn.addEventListener("click", async () => {
        try {
          const code = encodeShareCode(channelPresetToSharePayload(preset));
          const ok = await copyText(code);
          copyBtn.textContent = ok ? "Copied" : "Copy failed";
          window.setTimeout(() => {
            copyBtn.textContent = "Copy Code";
          }, 1600);
        } catch {
          copyBtn.textContent = "Export error";
        }
      });

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "kb-btn kb-btn--danger";
      deleteBtn.textContent = "Delete";
      deleteBtn.setAttribute(
        "aria-label",
        `Delete preset for ${preset.displayName ?? preset.channelId}`,
      );
      deleteBtn.addEventListener("click", async () => {
        deleteBtn.disabled = true;
        await deleteChannelPreset(preset.platform, preset.channelId);
        flashSaved("Preset deleted");
        await renderPresets();
      });

      actions.append(copyBtn, deleteBtn);
      li.append(info, actions);
      presetsListEl.appendChild(li);
    }
  };

  // Hotkey recorder
  const stopRecordingHotkey = (): void => {
    if (!recordingHotkey) return;
    recordingHotkey = false;
    peekRecordBtn.textContent = "Record Key";
    peekKeyDisplay.textContent = settings.peekKey.toUpperCase();
    peekKeyDisplay.classList.remove("kb-kbd-lg--recording");
    window.removeEventListener("keydown", handleRecordKeyDown, { capture: true });
  };

  const handleRecordKeyDown = (event: KeyboardEvent): void => {
    if (!recordingHotkey) return;
    event.preventDefault();
    event.stopPropagation();

    if (event.key === "Escape") {
      stopRecordingHotkey();
      setHotkeyMessage("Hotkey recording cancelled.");
      return;
    }

    if (event.ctrlKey || event.altKey || event.metaKey) {
      setHotkeyMessage("Modifier combinations (Ctrl/Alt/Meta) are not allowed.", true);
      return;
    }

    const normalized = normalizeRecordedPeekKey(event.key);
    if (!normalized) {
      setHotkeyMessage(
        `Key "${event.key}" cannot be used as a peek hotkey. Pick a single printable key (e.g. E, Q, V).`,
        true,
      );
      return;
    }

    stopRecordingHotkey();
    setHotkeyMessage(`Peek hotkey set to "${normalized.toUpperCase()}".`);
    void persistPatch({ peekKey: normalized });
  };

  peekRecordBtn.addEventListener("click", () => {
    if (recordingHotkey) {
      stopRecordingHotkey();
      setHotkeyMessage("");
      return;
    }
    recordingHotkey = true;
    peekRecordBtn.textContent = "Cancel";
    peekKeyDisplay.textContent = "…";
    peekKeyDisplay.classList.add("kb-kbd-lg--recording");
    setHotkeyMessage("Press any single printable key (Esc to cancel)…");
    window.addEventListener("keydown", handleRecordKeyDown, { capture: true });
  });

  peekResetBtn.addEventListener("click", () => {
    stopRecordingHotkey();
    setHotkeyMessage('Peek hotkey reset to "E".');
    void persistPatch({ peekKey: "e" });
  });

  // Settings bindings
  enabledInput.addEventListener("change", () => {
    void persistPatch({ enabled: enabledInput.checked });
  });

  autoDetectInput.addEventListener("change", () => {
    void persistPatch({ autoDetectEnabled: autoDetectInput.checked });
  });

  for (const r of modeRadios) {
    r.addEventListener("change", () => {
      if (!r.checked) return;
      void persistPatch({ activationMode: r.value as ActivationMode });
    });
  }

  for (const r of fillRadios) {
    r.addEventListener("change", () => {
      if (!r.checked) return;
      void persistPatch(fromDefaultFillChoice(r.value as DefaultFillChoice));
    });
  }

  peekDurationInput.addEventListener("input", () => {
    peekDurationVal.textContent = formatDurationSeconds(Number(peekDurationInput.value));
  });
  peekDurationInput.addEventListener("change", () => {
    void persistPatch({ peekDurationMs: Number(peekDurationInput.value) });
  });

  peekHoveredBoardInput.addEventListener("change", () => {
    void persistPatch({ peekHoveredBoardOnly: peekHoveredBoardInput.checked });
  });

  hoverPeekInput.addEventListener("change", () => {
    void persistPatch({ hoverPeekEnabled: hoverPeekInput.checked });
  });

  hoverDelayInput.addEventListener("input", () => {
    hoverDelayVal.textContent = `${hoverDelayInput.value} ms`;
  });
  hoverDelayInput.addEventListener("change", () => {
    void persistPatch({ hoverPeekDelayMs: Number(hoverDelayInput.value) });
  });

  guessEvalInput.addEventListener("change", () => {
    void persistPatch({ guessEvalEnabled: guessEvalInput.checked });
  });

  streamerModeInput.addEventListener("change", () => {
    void persistPatch({ streamerMode: streamerModeInput.checked });
  });

  ytProgressInput.addEventListener("change", () => {
    void persistPatch({ hideYoutubeProgressBar: ytProgressInput.checked });
  });

  // Clear invalid state when user edits import input
  importCodeInput.addEventListener("input", () => {
    importCodeInput.removeAttribute("aria-invalid");
    importChannelInput.removeAttribute("aria-invalid");
    if (importStatusEl.classList.contains("kb-inline-msg--error")) {
      setImportMessage("");
    }
  });

  // Share Code import form
  importForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const rawCode = importCodeInput.value;
    const decoded = decodeShareCode(rawCode);

    if (!decoded.ok) {
      importCodeInput.setAttribute("aria-invalid", "true");
      setImportMessage(decoded.error, true);
      importCodeInput.focus();
      return;
    }

    const platformOverride = (importPlatformSelect.value || undefined) as PlatformId | undefined;
    const channelOverride = importChannelInput.value.trim() || undefined;

    const preset = sharePayloadToChannelPreset(decoded.payload, {
      platform: platformOverride,
      channelId: channelOverride,
    });

    if (!preset) {
      importChannelInput.setAttribute("aria-invalid", "true");
      setImportMessage(
        "Share Code has no target channel. Enter a YouTube @handle or Twitch login above.",
        true,
      );
      importChannelInput.focus();
      return;
    }

    try {
      await saveChannelPreset(preset);
      importCodeInput.value = "";
      importChannelInput.value = "";
      importPlatformSelect.value = "";
      importCodeInput.removeAttribute("aria-invalid");
      importChannelInput.removeAttribute("aria-invalid");
      setImportMessage(
        `Imported preset for ${preset.platform === "twitch" ? "Twitch" : "YouTube"} (${preset.channelId}).`,
      );
      flashSaved("Preset imported");
      await renderPresets();
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Failed to save preset.";
      setImportMessage(msg, true);
    }
  });

  // Live sync when popup or another tab modifies settings/presets
  onSyncStorageChanged((changes) => {
    if (changes[SETTINGS_STORAGE_KEY]) {
      settings = normalizeUserSettings(changes[SETTINGS_STORAGE_KEY].newValue);
      renderSettings(settings);
    }

    const hasPresetChange = Object.keys(changes).some((k) => k.startsWith(PRESET_KEY_PREFIX));
    if (hasPresetChange) {
      void renderPresets();
    }
  });

  renderSettings(settings);
  await renderPresets();
}
