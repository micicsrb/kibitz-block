/**
 * Shared UI helpers for Popup, Options, and Shadow DOM Selection HUD:
 * fill-style mappings, clipboard copy, and 2-second inline two-click confirmation guards.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import type { MaskFillStyle, MaskRole, SolidColorVariant } from "../../core/types.js";

export type UiRole = "eval" | "lines";
export type FillChoice = "auto" | "slate" | "black" | "blur";
export type DefaultFillChoice = "auto" | "slate" | "black";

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
    button.textContent = options.defaultLabel;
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
