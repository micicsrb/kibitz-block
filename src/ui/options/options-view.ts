/**
 * KibitzBlock Options Page Controller:
 * - Full UserSettings editor (activation mode, default fill, Board Focus background/color,
 *   On-Screen Eye Toggle + scope, safe peek hotkey recorder, peek/hover timings,
 *   Guess-the-Eval, Streamer Mode, YouTube progress-bar shield)
 * - Saved Channel Presets manager with multi-layout summaries, Share Code import/export, and Delete
 * - Live storage.sync updates & centralized EXTERNAL_LINKS footer
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { EXTERNAL_LINKS } from "../../config/links.js";
import {
  countTotalPresetMasks,
  DEFAULT_BOARD_FOCUS_COLOR,
  estimateChannelPresetSyncBytes,
  MAX_TOTAL_MASKS_PER_CHANNEL,
  normalizeOpaqueHexColor,
  normalizeRecordedPeekKey,
  normalizeUserSettings,
  parseChannelRuleKey,
  PLAYER_SHORTCUT_WARNINGS,
  SYNC_QUOTA_BYTES_PER_ITEM,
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
  BoardFocusStyle,
  ChannelPreset,
  PlatformId,
  QuickToggleScope,
  UserSettings,
} from "../../core/types.js";
import { getExtApi } from "../../platforms/webext/api.js";
import {
  clearAllCachedChannelRois,
  deleteChannelPreset,
  listAllChannelPresets,
  loadChannelPreset,
  loadSettings,
  onSyncStorageChanged,
  PRESET_KEY_PREFIX,
  resetSettingsToDefaults,
  saveChannelPreset,
  saveSettings,
  SETTINGS_STORAGE_KEY,
} from "../../platforms/webext/storage.js";
import {
  bindExternalLink,
  bindTwoClickConfirm,
  copyTextToClipboard,
  type DefaultFillChoice,
  fromDefaultFillChoice,
  MATTE_DARK_SWATCHES,
  toDefaultFillChoice,
} from "../shared/ui-helpers.js";

const PARTIAL_HEX_RE = /^#?[0-9a-f]{0,6}$/i;

function formatDurationSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(ms % 1000 === 0 ? 1 : 2)} s`;
}

export function summarizePresetMeta(preset: ChannelPreset): string {
  const layoutCount = preset.variants.length;
  let evalCount = 0;
  let otherCount = 0;
  for (const variant of preset.variants) {
    for (const mask of variant.masks) {
      if (mask.role === "eval") evalCount += 1;
      else otherCount += 1;
    }
  }
  const totalMasks = evalCount + otherCount;

  if (layoutCount > 1) {
    return `${layoutCount} layouts · ${totalMasks} ${totalMasks === 1 ? "mask" : "masks"}`;
  }

  const parts: string[] = [];
  if (evalCount > 0) parts.push(`${evalCount} eval`);
  if (otherCount > 0) parts.push(`${otherCount} other`);
  return parts.join(", ") || "0 masks";
}

export async function initOptionsView(): Promise<void> {
  const versionBadgeEl = document.getElementById("kb-version-badge");
  const saveStatusEl = document.getElementById("kb-save-status");
  const headerGithubLink = document.getElementById("opt-header-github") as HTMLAnchorElement | null;
  const headerKofiLink = document.getElementById("opt-header-kofi") as HTMLAnchorElement | null;
  const enabledInput = document.getElementById("opt-enabled") as HTMLInputElement | null;
  const autoDetectRow = document.getElementById("opt-auto-detect-row");
  const autoDetectDesc = document.getElementById("opt-auto-detect-desc");
  const autoDetectInput = document.getElementById("opt-auto-detect") as HTMLInputElement | null;
  const modeRadios = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[name="activationMode"]'),
  );
  const fillRadios = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[name="defaultFill"]'),
  );

  // Board Focus & On-Screen Controls (optional in minimal test DOMs)
  const focusStyleRadios = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[name="boardFocusStyle"]'),
  );
  const focusColorRow = document.getElementById("opt-focus-color-row");
  const focusSwatchesEl = document.getElementById("opt-focus-swatches");
  const focusHexFieldEl = document.getElementById("opt-focus-hex-field");
  const focusColorDotEl = document.getElementById("opt-focus-color-dot");
  const focusColorInput = document.getElementById(
    "opt-focus-color-input",
  ) as HTMLInputElement | null;
  const focusColorStatusEl = document.getElementById("opt-focus-color-status");
  const quickToggleInput = document.getElementById(
    "opt-quick-toggle",
  ) as HTMLInputElement | null;
  const quickToggleScopeRow = document.getElementById("opt-quick-toggle-scope-row");
  const quickToggleScopeRadios = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[name="quickToggleScope"]'),
  );

  const peekKeyDisplay = document.getElementById("opt-peek-key-display");
  const peekRecordBtn = document.getElementById("opt-peek-record") as HTMLButtonElement | null;
  const peekResetBtn = document.getElementById("opt-peek-reset") as HTMLButtonElement | null;
  const hotkeyStatusEl = document.getElementById("opt-hotkey-status");
  const peekDurationInput = document.getElementById("opt-peek-duration") as HTMLInputElement | null;
  const peekDurationVal = document.getElementById("opt-peek-duration-val");
  const hoverPeekInput = document.getElementById("opt-hover-peek") as HTMLInputElement | null;
  const hoverDelayRow = document.getElementById("opt-hover-delay-row");
  const hoverDelayInput = document.getElementById("opt-hover-delay") as HTMLInputElement | null;
  const hoverDelayVal = document.getElementById("opt-hover-delay-val");
  const guessEvalInput = document.getElementById("opt-guess-eval") as HTMLInputElement | null;
  const streamerModeInput = document.getElementById("opt-streamer-mode") as HTMLInputElement | null;
  const ytProgressInput = document.getElementById("opt-yt-progress") as HTMLInputElement | null;

  const rulesCountEl = document.getElementById("kb-rules-count");
  const rulesEmptyEl = document.getElementById("kb-rules-empty");
  const rulesListEl = document.getElementById("kb-rules-list");

  const importForm = document.getElementById("kb-import-form") as HTMLFormElement | null;
  const importSubmitBtn = document.getElementById("kb-import-submit") as HTMLButtonElement | null;
  const importCodeInput = document.getElementById("kb-import-code") as HTMLTextAreaElement | null;
  const importOverrideDetails = document.getElementById(
    "kb-import-override-details",
  ) as HTMLDetailsElement | null;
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

  const clearCacheBtn = document.getElementById("opt-clear-cache") as HTMLButtonElement | null;
  const resetDefaultsBtn = document.getElementById("opt-reset-defaults") as HTMLButtonElement | null;
  const maintStatusEl = document.getElementById("opt-maint-status");

  const githubLink = document.getElementById("opt-link-github") as HTMLAnchorElement | null;
  const issuesLink = document.getElementById("opt-link-issues") as HTMLAnchorElement | null;
  const privacyLink = document.getElementById("opt-link-privacy") as HTMLAnchorElement | null;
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
    !hoverPeekInput ||
    !hoverDelayRow ||
    !hoverDelayInput ||
    !hoverDelayVal ||
    !guessEvalInput ||
    !streamerModeInput ||
    !ytProgressInput ||
    !rulesCountEl ||
    !rulesEmptyEl ||
    !rulesListEl ||
    !importForm ||
    !importSubmitBtn ||
    !importCodeInput ||
    !importPlatformSelect ||
    !importChannelInput ||
    !importStatusEl ||
    !presetCountEl ||
    !presetsEmptyEl ||
    !presetsListEl ||
    !clearCacheBtn ||
    !resetDefaultsBtn ||
    !maintStatusEl
  ) {
    return;
  }

  // Populate version badge dynamically from manifest.json (fallback to markup)
  if (versionBadgeEl) {
    try {
      const version = getExtApi().runtime.getManifest?.().version;
      if (version) {
        versionBadgeEl.textContent = `v${version}`;
      }
    } catch {
      // Retain static fallback version text if manifest API is unavailable.
    }
  }

  // Wire all external URLs strictly from src/config/links.ts (cleanly omitting any null links)
  bindExternalLink(headerGithubLink, EXTERNAL_LINKS.githubRepo);
  bindExternalLink(headerKofiLink, EXTERNAL_LINKS.kofi);
  bindExternalLink(githubLink, EXTERNAL_LINKS.githubRepo);
  bindExternalLink(issuesLink, EXTERNAL_LINKS.issues);
  bindExternalLink(privacyLink, EXTERNAL_LINKS.privacyPolicy);
  bindExternalLink(kofiLink, EXTERNAL_LINKS.kofi);
  bindExternalLink(sponsorsLink, EXTERNAL_LINKS.githubSponsors);

  let settings: UserSettings = await loadSettings();
  let saveBannerTimer: number | null = null;
  let recordingHotkey = false;
  let pendingOverwriteKey: string | null = null;
  let pendingOverwriteTimer: number | null = null;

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

  const setHotkeyMessage = (text: string, tone: "ok" | "warn" | "error" = "ok"): void => {
    hotkeyStatusEl.textContent = text;
    hotkeyStatusEl.className = text
      ? `kb-inline-msg kb-inline-msg--${tone}`
      : "kb-inline-msg";
  };

  const setFocusColorMessage = (text: string, tone: "ok" | "error" = "ok"): void => {
    if (!focusColorStatusEl) return;
    focusColorStatusEl.textContent = text;
    focusColorStatusEl.className = text
      ? `kb-inline-msg kb-inline-msg--${tone}`
      : "kb-inline-msg";
  };

  const setFocusHexInvalid = (invalid: boolean): void => {
    focusHexFieldEl?.classList.toggle("kb-hex-field--invalid", invalid);
    if (!focusColorInput) return;
    if (invalid) {
      focusColorInput.setAttribute("aria-invalid", "true");
    } else {
      focusColorInput.removeAttribute("aria-invalid");
    }
  };

  const setImportMessage = (text: string, tone: "ok" | "warn" | "error" = "ok"): void => {
    importStatusEl.textContent = text;
    importStatusEl.className = text
      ? `kb-inline-msg kb-inline-msg--${tone}`
      : "kb-inline-msg";
  };

  const setMaintMessage = (text: string, tone: "ok" | "error" = "ok"): void => {
    maintStatusEl.textContent = text;
    maintStatusEl.className = text
      ? `kb-inline-msg kb-inline-msg--${tone}`
      : "kb-inline-msg";
  };

  const clearPendingOverwrite = (): void => {
    pendingOverwriteKey = null;
    if (pendingOverwriteTimer !== null) {
      window.clearTimeout(pendingOverwriteTimer);
      pendingOverwriteTimer = null;
    }
    importSubmitBtn.textContent = "Import Preset";
    importSubmitBtn.className = "kb-btn kb-btn--primary";
  };

  // Build shared matte dark swatches for Board Focus Background
  const focusSwatchButtons: Array<{ hex: string; button: HTMLButtonElement }> = [];
  if (focusSwatchesEl) {
    focusSwatchesEl.textContent = "";
    for (const swatch of MATTE_DARK_SWATCHES) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "kb-swatch-btn";
      btn.dataset.swatchHex = swatch.hex;
      btn.setAttribute("data-swatch-hex", swatch.hex);
      btn.setAttribute("aria-pressed", "false");
      btn.setAttribute("aria-label", `${swatch.label} ${swatch.hex}`);
      btn.title = `${swatch.label} ${swatch.hex}`;

      const fill = document.createElement("span");
      fill.className = "kb-swatch-fill";
      fill.style.background = swatch.hex;
      btn.appendChild(fill);

      btn.addEventListener("click", () => {
        if (btn.disabled) return;
        setFocusHexInvalid(false);
        setFocusColorMessage("");
        void persistPatch({ boardFocusColor: swatch.hex });
      });

      focusSwatchesEl.appendChild(btn);
      focusSwatchButtons.push({ hex: swatch.hex, button: btn });
    }
  }

  const renderBoardFocusAndQuickToggle = (current: UserSettings): void => {
    for (const r of focusStyleRadios) {
      r.checked = r.value === current.boardFocusStyle;
    }

    const isSolid = current.boardFocusStyle === "solid";
    const activeColor =
      normalizeOpaqueHexColor(current.boardFocusColor) ?? DEFAULT_BOARD_FOCUS_COLOR;

    focusColorRow?.classList.toggle("kb-field-row--disabled", !isSolid);
    if (focusColorDotEl) {
      focusColorDotEl.style.background = activeColor;
    }
    if (focusColorInput) {
      focusColorInput.disabled = !isSolid;
      focusColorInput.value = activeColor;
      setFocusHexInvalid(false);
    }
    for (const entry of focusSwatchButtons) {
      const isActive = entry.hex === activeColor;
      entry.button.disabled = !isSolid;
      entry.button.classList.toggle("kb-swatch-btn--active", isActive);
      entry.button.setAttribute("aria-pressed", isActive ? "true" : "false");
    }
    if (!isSolid) {
      setFocusColorMessage("");
    }

    if (quickToggleInput) {
      quickToggleInput.checked = current.quickToggleEnabled;
    }
    const scopeEnabled = current.quickToggleEnabled;
    quickToggleScopeRow?.classList.toggle("kb-field-row--disabled", !scopeEnabled);
    for (const r of quickToggleScopeRadios) {
      r.checked = r.value === current.quickToggleScope;
      r.disabled = !scopeEnabled;
    }
  };

  const renderSettings = (current: UserSettings): void => {
    enabledInput.checked = current.enabled;

    const isManualOnly = current.activationMode === "manual_only";
    autoDetectInput.checked = current.autoDetectEnabled;
    autoDetectInput.disabled = isManualOnly;
    autoDetectRow?.classList.toggle("kb-check-row--disabled", isManualOnly);
    if (autoDetectDesc) {
      autoDetectDesc.textContent = isManualOnly
        ? "Disabled while Activation Mode is Manual Only (channels with an Always rule still auto-detect)"
        : "Find vertical eval bars locally and fade out on camera cuts";
    }

    for (const r of modeRadios) {
      r.checked = r.value === current.activationMode;
    }

    const fillChoice = toDefaultFillChoice(current.defaultMaskStyle, current.defaultSolidVariant);
    for (const r of fillRadios) {
      r.checked = r.value === fillChoice;
    }

    renderBoardFocusAndQuickToggle(current);

    if (!recordingHotkey) {
      peekKeyDisplay.textContent = current.peekKey.toUpperCase();
      peekKeyDisplay.classList.remove("kb-kbd-lg--recording");
    }

    peekDurationInput.value = String(current.peekDurationMs);
    peekDurationVal.textContent = formatDurationSeconds(current.peekDurationMs);

    hoverPeekInput.checked = current.hoverPeekEnabled;
    hoverDelayRow.hidden = !current.hoverPeekEnabled;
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
      meta.textContent = `${summarizePresetMeta(preset)} · Updated ${updatedDate}`;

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
          const ok = await copyTextToClipboard(code);
          copyBtn.textContent = ok ? "Copied" : "Copy failed";
          window.setTimeout(() => {
            copyBtn.textContent = "Copy Code";
          }, 1600);
        } catch {
          copyBtn.textContent = "Export error";
        }
      });

      const presetLabel = preset.displayName ?? preset.channelId;
      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "kb-btn kb-btn--danger";
      deleteBtn.textContent = "Delete";
      deleteBtn.setAttribute("aria-label", `Delete preset for ${presetLabel}`);
      bindTwoClickConfirm(deleteBtn, {
        defaultLabel: "Delete",
        confirmLabel: "Confirm?",
        defaultAriaLabel: `Delete preset for ${presetLabel}`,
        confirmAriaLabel: `Click again to confirm deleting preset for ${presetLabel}`,
        confirmClass: "kb-btn--confirm",
        timeoutMs: 2000,
        onConfirm: async () => {
          deleteBtn.disabled = true;
          const deleted = await deleteChannelPreset(preset.platform, preset.channelId);
          flashSaved(deleted ? "Preset deleted" : "Sync storage busy");
          await renderPresets();
        },
      });

      actions.append(copyBtn, deleteBtn);
      li.append(info, actions);
      presetsListEl.appendChild(li);
    }
  };

  // Board Focus style & matte color bindings
  for (const r of focusStyleRadios) {
    r.addEventListener("change", () => {
      if (!r.checked) return;
      void persistPatch({ boardFocusStyle: r.value as BoardFocusStyle });
    });
  }

  if (focusColorInput) {
    let committedFocusHex = false;

    const commitFocusHex = (): void => {
      if (committedFocusHex || focusColorInput.disabled) return;
      const normalized = normalizeOpaqueHexColor(focusColorInput.value);
      if (!normalized) {
        setFocusHexInvalid(true);
        setFocusColorMessage("Enter a valid 6-digit hex color such as #12151c.", "error");
        return;
      }
      setFocusHexInvalid(false);
      setFocusColorMessage("");
      focusColorInput.value = normalized;
      if (focusColorDotEl) {
        focusColorDotEl.style.background = normalized;
      }
      if (normalized === settings.boardFocusColor) return;
      committedFocusHex = true;
      void persistPatch({ boardFocusColor: normalized });
    };

    focusColorInput.addEventListener("input", () => {
      committedFocusHex = false;
      const raw = focusColorInput.value.trim();
      const normalized = normalizeOpaqueHexColor(raw);
      if (normalized) {
        if (focusColorDotEl) {
          focusColorDotEl.style.background = normalized;
        }
        setFocusHexInvalid(false);
        setFocusColorMessage("");
        return;
      }
      if (raw.length > 0 && !PARTIAL_HEX_RE.test(raw)) {
        setFocusHexInvalid(true);
      } else {
        setFocusHexInvalid(false);
      }
    });

    focusColorInput.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Enter") {
        event.preventDefault();
        commitFocusHex();
      }
    });

    focusColorInput.addEventListener("blur", () => {
      commitFocusHex();
    });
  }

  // On-Screen Eye Toggle bindings
  quickToggleInput?.addEventListener("change", () => {
    void persistPatch({ quickToggleEnabled: quickToggleInput.checked });
  });

  for (const r of quickToggleScopeRadios) {
    r.addEventListener("change", () => {
      if (!r.checked || r.disabled) return;
      void persistPatch({ quickToggleScope: r.value as QuickToggleScope });
    });
  }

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
      setHotkeyMessage("Modifier combinations (Ctrl/Alt/Meta) are not allowed.", "error");
      return;
    }

    const normalized = normalizeRecordedPeekKey(event.key);
    if (!normalized) {
      setHotkeyMessage(
        `Key "${event.key}" cannot be used as a peek hotkey. Pick a letter or symbol (digits 0-9 are reserved).`,
        "error",
      );
      return;
    }

    stopRecordingHotkey();
    const conflictNote = PLAYER_SHORTCUT_WARNINGS[normalized];
    if (conflictNote) {
      setHotkeyMessage(
        `Peek hotkey set to "${normalized.toUpperCase()}". Warning: overlaps with ${conflictNote}.`,
        "warn",
      );
    } else {
      setHotkeyMessage(`Peek hotkey set to "${normalized.toUpperCase()}".`, "ok");
    }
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
    peekKeyDisplay.textContent = "...";
    peekKeyDisplay.classList.add("kb-kbd-lg--recording");
    setHotkeyMessage("Press any single letter or symbol (Esc to cancel)...", "ok");
    window.addEventListener("keydown", handleRecordKeyDown, { capture: true });
  });

  peekResetBtn.addEventListener("click", () => {
    stopRecordingHotkey();
    setHotkeyMessage('Peek hotkey reset to "E".', "ok");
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

  // Maintenance controls with 2-second inline "Confirm?" second-click guards
  bindTwoClickConfirm(clearCacheBtn, {
    defaultLabel: "Clear Cached Detections",
    confirmLabel: "Confirm?",
    defaultAriaLabel: "Clear cached auto-detections",
    confirmAriaLabel: "Click again to confirm clearing all cached auto-detections",
    confirmClass: "kb-btn--confirm",
    timeoutMs: 2000,
    onConfirm: async () => {
      const removed = await clearAllCachedChannelRois();
      setMaintMessage(
        removed > 0
          ? `Cleared ${removed} cached channel ${removed === 1 ? "detection" : "detections"}.`
          : "No cached detections to clear.",
        "ok",
      );
      flashSaved("Cache cleared");
    },
  });

  bindTwoClickConfirm(resetDefaultsBtn, {
    defaultLabel: "Reset Settings to Defaults",
    confirmLabel: "Confirm?",
    defaultAriaLabel: "Reset settings to defaults",
    confirmAriaLabel: "Click again to confirm resetting settings to defaults",
    confirmClass: "kb-btn--confirm",
    timeoutMs: 2000,
    onConfirm: async () => {
      stopRecordingHotkey();
      settings = await resetSettingsToDefaults();
      renderSettings(settings);
      setHotkeyMessage("");
      setFocusColorMessage("");
      setMaintMessage("Settings and channel rules reset to defaults. Saved presets were kept.", "ok");
      flashSaved("Settings reset");
    },
  });

  // Clear invalid state and pending overwrite guard when user edits import inputs
  const handleImportInputChange = (): void => {
    clearPendingOverwrite();
    importCodeInput.removeAttribute("aria-invalid");
    importChannelInput.removeAttribute("aria-invalid");
    if (
      importStatusEl.classList.contains("kb-inline-msg--error") ||
      importStatusEl.classList.contains("kb-inline-msg--warn")
    ) {
      setImportMessage("");
    }
  };
  importCodeInput.addEventListener("input", handleImportInputChange);
  importPlatformSelect.addEventListener("change", handleImportInputChange);
  importChannelInput.addEventListener("input", handleImportInputChange);

  // Share Code import form
  importForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const rawCode = importCodeInput.value;
    const decoded = decodeShareCode(rawCode);

    if (!decoded.ok) {
      clearPendingOverwrite();
      importCodeInput.setAttribute("aria-invalid", "true");
      setImportMessage(decoded.error, "error");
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
      clearPendingOverwrite();
      if (importOverrideDetails) {
        importOverrideDetails.open = true;
      }
      importChannelInput.setAttribute("aria-invalid", "true");
      setImportMessage(
        "Share Code has no target channel. Enter a YouTube @handle or Twitch login above.",
        "error",
      );
      importChannelInput.focus();
      return;
    }

    if (countTotalPresetMasks(preset.variants) > MAX_TOTAL_MASKS_PER_CHANNEL) {
      clearPendingOverwrite();
      importCodeInput.setAttribute("aria-invalid", "true");
      setImportMessage(
        `Preset exceeds the maximum of ${MAX_TOTAL_MASKS_PER_CHANNEL} total masks per channel.`,
        "error",
      );
      importCodeInput.focus();
      return;
    }

    if (estimateChannelPresetSyncBytes(preset) >= SYNC_QUOTA_BYTES_PER_ITEM) {
      clearPendingOverwrite();
      importCodeInput.setAttribute("aria-invalid", "true");
      setImportMessage(
        "Preset exceeds the 8 KB per-channel sync storage limit. Reduce masks or shorten layout names.",
        "error",
      );
      importCodeInput.focus();
      return;
    }

    const overwriteKey = `${preset.platform}:${preset.channelId}:${rawCode.trim()}`;
    const existing = await loadChannelPreset(preset.platform, preset.channelId);
    if (existing && pendingOverwriteKey !== overwriteKey) {
      pendingOverwriteKey = overwriteKey;
      importSubmitBtn.textContent = "Overwrite Preset?";
      importSubmitBtn.className = "kb-btn kb-btn--warn";
      setImportMessage(
        `A preset already exists for ${preset.channelId}. Click "Overwrite Preset?" to replace it.`,
        "warn",
      );
      if (pendingOverwriteTimer !== null) {
        window.clearTimeout(pendingOverwriteTimer);
      }
      pendingOverwriteTimer = window.setTimeout(() => {
        clearPendingOverwrite();
      }, 6000);
      return;
    }

    clearPendingOverwrite();
    const saved = await saveChannelPreset(preset);
    if (!saved) {
      setImportMessage(
        "Sync storage full or busy. Delete unused presets and try importing again.",
        "error",
      );
      return;
    }

    importCodeInput.value = "";
    importChannelInput.value = "";
    importPlatformSelect.value = "";
    if (importOverrideDetails) {
      importOverrideDetails.open = false;
    }
    importCodeInput.removeAttribute("aria-invalid");
    importChannelInput.removeAttribute("aria-invalid");
    setImportMessage(
      `Imported preset for ${saved.platform === "twitch" ? "Twitch" : "YouTube"} (${saved.channelId}).`,
      "ok",
    );
    flashSaved("Preset imported");
    await renderPresets();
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
