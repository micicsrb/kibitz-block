/**
 * Shared UI helpers for Popup, Options, and Shadow DOM Selection HUD:
 * fill-style mappings, curated matte dark swatches, color formatting,
 * clipboard copy, and 2-second inline two-click confirmation guards.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { DEFAULT_SOLID_COLORS, normalizeOpaqueHexColor } from "../../core/presets/schema.js";
import type { MaskFillStyle, MaskRole, SolidColorVariant } from "../../core/types.js";

export type UiRole = "eval" | "lines";
export type FillChoice = "auto" | "slate" | "black" | "blur";
export type DefaultFillChoice = "auto" | "slate" | "black";

export interface MatteDarkSwatch {
  readonly id: "slate" | "black" | "midnight" | "charcoal" | "chesscom" | "lichess";
  readonly label: string;
  readonly hex: string;
  readonly solidVariant: SolidColorVariant;
  /** Value passed as customColor for mask updates (null clears customColor for built-in Slate/Black). */
  readonly maskCustomColor: string | null;
}

export const MATTE_DARK_SWATCHES: readonly MatteDarkSwatch[] = [
  { id: "slate", label: "Slate", hex: "#1e222a", solidVariant: "slate", maskCustomColor: null },
  { id: "black", label: "Black", hex: "#000000", solidVariant: "black", maskCustomColor: null },
  {
    id: "midnight",
    label: "Midnight",
    hex: "#12151c",
    solidVariant: "slate",
    maskCustomColor: "#12151c",
  },
  {
    id: "charcoal",
    label: "Charcoal",
    hex: "#27272a",
    solidVariant: "slate",
    maskCustomColor: "#27272a",
  },
  {
    id: "chesscom",
    label: "Chess.com Dark",
    hex: "#262421",
    solidVariant: "slate",
    maskCustomColor: "#262421",
  },
  {
    id: "lichess",
    label: "Lichess Dark",
    hex: "#161512",
    solidVariant: "slate",
    maskCustomColor: "#161512",
  },
] as const;

export const SOLID_COLOR_PRESET_LABELS: Readonly<Record<string, string>> = {
  "#1e222a": "Slate",
  "#000000": "Black",
  "#12151c": "Midnight",
  "#27272a": "Charcoal",
  "#262421": "Chess.com",
  "#161512": "Lichess",
};

export interface MaskStyleDisplay {
  mode: MaskFillStyle;
  label: string;
  isHex: boolean;
  colorHex: string | null;
}

export function resolveSolidColorHex(
  solidVariant: SolidColorVariant | undefined,
  customColor?: string | null,
): string {
  const normalizedCustom = normalizeOpaqueHexColor(customColor);
  if (normalizedCustom) return normalizedCustom;
  return solidVariant === "black" ? DEFAULT_SOLID_COLORS.black : DEFAULT_SOLID_COLORS.slate;
}

export function findMatteDarkSwatch(hex: string | null | undefined): MatteDarkSwatch | null {
  const normalized = normalizeOpaqueHexColor(hex);
  if (!normalized) return null;
  return MATTE_DARK_SWATCHES.find((swatch) => swatch.hex === normalized) ?? null;
}

export function toMaskSolidColorPatch(hex: string): {
  style: "solid";
  solidVariant: SolidColorVariant;
  customColor: string | null;
} | null {
  const normalized = normalizeOpaqueHexColor(hex);
  if (!normalized) return null;
  if (normalized === DEFAULT_SOLID_COLORS.slate) {
    return { style: "solid", solidVariant: "slate", customColor: null };
  }
  if (normalized === DEFAULT_SOLID_COLORS.black) {
    return { style: "solid", solidVariant: "black", customColor: null };
  }
  return { style: "solid", solidVariant: "slate", customColor: normalized };
}

export function formatMaskStyleDisplay(
  style: MaskFillStyle,
  solidVariant: SolidColorVariant | undefined,
  customColor: string | null | undefined,
  canvasDegraded = false,
): MaskStyleDisplay {
  if (style === "blur") {
    return { mode: "blur", label: "Blur", isHex: false, colorHex: null };
  }
  if (style === "sampled" && !canvasDegraded) {
    return { mode: "sampled", label: "Match", isHex: false, colorHex: null };
  }

  const colorHex =
    style === "sampled" && canvasDegraded
      ? DEFAULT_SOLID_COLORS.slate
      : resolveSolidColorHex(solidVariant, customColor);
  const presetLabel = SOLID_COLOR_PRESET_LABELS[colorHex];
  if (presetLabel) {
    return { mode: "solid", label: presetLabel, isHex: false, colorHex };
  }
  return { mode: "solid", label: colorHex, isHex: true, colorHex };
}

export function toUiRoleValue(role: MaskRole | undefined): UiRole {
  return role === "eval" || role === undefined ? "eval" : "lines";
}

export function roleDisplayName(role: MaskRole): string {
  return role === "eval" ? "Eval" : "Other";
}

export function toFillChoice(style: MaskFillStyle, solidVariant: SolidColorVariant): FillChoice {
  if (style === "blur") return "blur";
  if (style === "solid") return solidVariant === "black" ? "black" : "slate";
  return "auto";
}

export function fromFillChoice(choice: FillChoice): {
  style: MaskFillStyle;
  solidVariant?: SolidColorVariant;
} {
  if (choice === "blur") return { style: "blur" };
  if (choice === "black") return { style: "solid", solidVariant: "black" };
  if (choice === "slate") return { style: "solid", solidVariant: "slate" };
  return { style: "sampled" };
}

export function toDefaultFillChoice(
  style: MaskFillStyle,
  solidVariant: SolidColorVariant,
): DefaultFillChoice {
  if (style === "solid") {
    return solidVariant === "black" ? "black" : "slate";
  }
  return "auto";
}

export function fromDefaultFillChoice(choice: DefaultFillChoice): {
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

export async function copyTextToClipboard(text: string): Promise<boolean> {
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

export interface TwoClickConfirmOptions {
  defaultLabel: string;
  confirmLabel?: string;
  defaultAriaLabel?: string;
  confirmAriaLabel?: string;
  confirmClass?: string;
  timeoutMs?: number;
  renderDefault?: (button: HTMLButtonElement) => void;
  onConfirm: () => void | Promise<void>;
}

export interface TwoClickConfirmController {
  reset: () => void;
  isArmed: () => boolean;
}

/**
 * Attach a 2-second inline "Confirm?" second-click guard to a destructive button.
 */
export function bindTwoClickConfirm(
  button: HTMLButtonElement,
  options: TwoClickConfirmOptions,
): TwoClickConfirmController {
  const confirmLabel = options.confirmLabel ?? "Confirm?";
  const timeoutMs = options.timeoutMs ?? 2000;
  let armed = false;
  let timer: number | null = null;

  const reset = (): void => {
    armed = false;
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
    if (options.renderDefault) {
      options.renderDefault(button);
    } else {
      button.textContent = options.defaultLabel;
    }
    if (options.confirmClass) {
      button.classList.remove(options.confirmClass);
    }
    if (options.defaultAriaLabel) {
      button.setAttribute("aria-label", options.defaultAriaLabel);
    }
  };

  button.addEventListener("click", () => {
    if (button.disabled) return;
    if (!armed) {
      armed = true;
      button.textContent = confirmLabel;
      if (options.confirmClass) {
        button.classList.add(options.confirmClass);
      }
      if (options.confirmAriaLabel) {
        button.setAttribute("aria-label", options.confirmAriaLabel);
      }
      if (timer !== null) {
        window.clearTimeout(timer);
      }
      timer = window.setTimeout(reset, timeoutMs);
      return;
    }

    reset();
    void options.onConfirm();
  });

  return {
    reset,
    isArmed: () => armed,
  };
}

/**
 * Blur a native <select> after a pointer-triggered change so it does not keep
 * a lingering focus highlight after mouse selection, while preserving full keyboard
 * Tab + Arrow navigation.
 */
export function bindSelectPointerBlur(select: HTMLSelectElement): void {
  let pointerTriggered = false;
  select.addEventListener("pointerdown", () => {
    pointerTriggered = true;
  });
  select.addEventListener("keydown", () => {
    pointerTriggered = false;
  });
  select.addEventListener("blur", () => {
    pointerTriggered = false;
  });
  select.addEventListener("change", () => {
    if (pointerTriggered) {
      pointerTriggered = false;
      if (typeof select.blur === "function") {
        select.blur();
      }
    }
  });
}

/**
 * Bind an external link element from EXTERNAL_LINKS, or cleanly remove it when url is null.
 */
export function bindExternalLink(el: HTMLAnchorElement | null, url: string | null): void {
  if (!el) return;
  if (url) {
    el.href = url;
    el.hidden = false;
  } else {
    el.removeAttribute("href");
    el.hidden = true;
    el.remove();
  }
}
