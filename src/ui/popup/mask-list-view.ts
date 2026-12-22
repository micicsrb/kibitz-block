/**
 * Popup Mask List & Single-Open Inline Style/Color Drawer renderer.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * Responsibilities:
 * - Render mask rows (Role, Style swatch trigger, Scope/AUTO pill, Eye toggle, manual Delete)
 * - Zero Redraw controls
 * - Single-open inline Style/Color drawer (Match | Solid | Blur, 6 matte swatches + #RRGGBB input)
 * - Hover-highlight fidelity across hidden rows, Eye button hover, DOM rebuilds, and focusout
 */

import { normalizeOpaqueHexColor } from "../../core/presets/schema.js";
import type {
  CanvasProbeStatus,
  MaskFillStyle,
  MaskRole,
  SolidColorVariant,
} from "../../core/types.js";
import type { MaskSummary } from "../../platforms/webext/messaging.js";
import {
  bindSelectPointerBlur,
  formatMaskStyleDisplay,
  MATTE_DARK_SWATCHES,
  resolveSolidColorHex,
  roleDisplayName,
  toMaskSolidColorPatch,
  toUiRoleValue,
} from "../shared/ui-helpers.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const PARTIAL_HEX_RE = /^#?[0-9a-f]{0,6}$/i;

export interface MaskUpdateRequest {
  maskId: string;
  scope: MaskSummary["scope"];
  role: MaskRole;
  style: MaskFillStyle;
  solidVariant?: SolidColorVariant;
  customColor?: string | null;
}

export interface MaskListCallbacks {
  onUpdateMask: (req: MaskUpdateRequest, armFollowUp: boolean) => void | Promise<void>;
  onToggleMaskHidden: (mask: MaskSummary, hidden: boolean) => void | Promise<void>;
  onDeleteMask: (mask: MaskSummary) => void | Promise<void>;
  onHighlightMask: (maskId: string | null, force?: boolean) => void;
}

export interface MaskListRenderState {
  masks: readonly MaskSummary[];
  showList: boolean;
  isPaused: boolean;
  canvasReadback: CanvasProbeStatus;
  defaultSolidVariant: SolidColorVariant;
}

export interface MaskListController {
  render: (state: MaskListRenderState) => void;
  closeDrawer: () => void;
  getOpenDrawerMaskId: () => string | null;
  clearHover: () => void;
  dispose: () => void;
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

function createEyeIconSvg(hidden: boolean): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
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
    const p1 = document.createElementNS(SVG_NS, "path");
    p1.setAttribute("d", "M2.5 2.5l11 11");
    const p2 = document.createElementNS(SVG_NS, "path");
    p2.setAttribute(
      "d",
      "M6.6 4.2A6.5 6.5 0 0 1 8 4c3.3 0 5.7 2.2 6.5 4-.4.9-1.1 1.9-2.1 2.7M4.1 5.7C2.9 6.5 2 7.3 1.5 8c.8 1.8 3.2 4 6.5 4 1 0 1.9-.2 2.7-.5",
    );
    svg.append(p1, p2);
  } else {
    const outer = document.createElementNS(SVG_NS, "path");
    outer.setAttribute(
      "d",
      "M1.5 8C2.3 6.2 4.7 4 8 4s5.7 2.2 6.5 4c-.8 1.8-3.2 4-6.5 4S2.3 9.8 1.5 8z",
    );
    const pupil = document.createElementNS(SVG_NS, "circle");
    pupil.setAttribute("cx", "8");
    pupil.setAttribute("cy", "8");
    pupil.setAttribute("r", "2");
    svg.append(outer, pupil);
  }

  return svg;
}

function createCloseIconSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "11");
  svg.setAttribute("height", "11");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("aria-hidden", "true");

  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6");
  svg.appendChild(path);
  return svg;
}

function createCaretIconSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "kb-style-caret");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("width", "9");
  svg.setAttribute("height", "9");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "M3 4.5L6 7.5L9 4.5");
  svg.appendChild(path);
  return svg;
}

function createMatchIconSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "kb-swatch-icon");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("aria-hidden", "true");

  const circle = document.createElementNS(SVG_NS, "circle");
  circle.setAttribute("cx", "6");
  circle.setAttribute("cy", "6");
  circle.setAttribute("r", "5");
  circle.setAttribute("fill", "#1e293b");
  circle.setAttribute("stroke", "rgba(255,255,255,0.28)");
  circle.setAttribute("stroke-width", "1");

  const half = document.createElementNS(SVG_NS, "path");
  half.setAttribute("d", "M6 1a5 5 0 0 1 0 10z");
  half.setAttribute("fill", "#cbd5e1");

  svg.append(circle, half);
  return svg;
}

function findHoveredMaskIdFromCss(listEl: HTMLElement): string | null {
  try {
    const hovered = listEl.querySelector("li[data-mask-id]:hover");
    if (hovered && typeof hovered.getAttribute === "function") {
      return hovered.getAttribute("data-mask-id");
    }
  } catch {
    // Selector engines without :hover support safely fall back to pointer state.
  }
  return null;
}

function isInteractiveControlInRow(target: EventTarget | null, rowEl: HTMLLIElement): boolean {
  if (!target || typeof target !== "object") return false;
  if (!rowEl.contains(target as Node)) return false;
  let cur = target as HTMLElement | null;
  while (cur && cur !== rowEl) {
    const tag = cur.tagName?.toUpperCase();
    if (tag === "BUTTON" || tag === "SELECT") {
      return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

export function createMaskListController(
  maskListEl: HTMLElement,
  callbacks: MaskListCallbacks,
): MaskListController {
  let openDrawerMaskId: string | null = null;
  let pointerHoveredMaskId: string | null = null;
  let lastState: MaskListRenderState | null = null;
  let renderedMaskIds = new Set<string>();

  const emitHighlight = (maskId: string | null, force = false): void => {
    if (lastState?.isPaused) {
      callbacks.onHighlightMask(null, false);
      return;
    }
    callbacks.onHighlightMask(maskId, force);
  };

  const handleRowHoverEnter = (maskId: string): void => {
    pointerHoveredMaskId = maskId;
    if (lastState?.isPaused) {
      callbacks.onHighlightMask(null, false);
      return;
    }
    emitHighlight(maskId);
  };

  const handleRowFocusIn = (maskId: string): void => {
    if (lastState?.isPaused) {
      callbacks.onHighlightMask(null, false);
      return;
    }
    emitHighlight(maskId);
  };

  const handleListMouseLeave = (): void => {
    pointerHoveredMaskId = null;
    callbacks.onHighlightMask(null, false);
  };

  const handleListFocusOut = (event: FocusEvent): void => {
    const nextTarget = event.relatedTarget;
    if (nextTarget instanceof Node && maskListEl.contains(nextTarget)) {
      return;
    }
    const cssHoveredId = findHoveredMaskIdFromCss(maskListEl);
    const activeHoveredId = cssHoveredId ?? pointerHoveredMaskId;
    if (
      !lastState?.isPaused &&
      activeHoveredId !== null &&
      renderedMaskIds.has(activeHoveredId)
    ) {
      emitHighlight(activeHoveredId);
      return;
    }
    callbacks.onHighlightMask(null, false);
  };

  const closeDrawerAndFocusTrigger = (maskIdToFocus: string | null): void => {
    if (openDrawerMaskId === null) return;
    openDrawerMaskId = null;
    if (lastState) {
      render(lastState);
    }
    if (maskIdToFocus) {
      const targetRow = Array.from(maskListEl.children).find(
        (child) => child.getAttribute("data-mask-id") === maskIdToFocus,
      );
      const trigger = targetRow?.querySelector(".kb-style-trigger") as HTMLButtonElement | null;
      trigger?.focus();
    }
  };

  const handleDocumentKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || openDrawerMaskId === null) return;
    event.preventDefault();
    event.stopPropagation();
    closeDrawerAndFocusTrigger(openDrawerMaskId);
  };

  maskListEl.addEventListener("mouseleave", handleListMouseLeave);
  maskListEl.addEventListener("focusout", handleListFocusOut);
  document.addEventListener("keydown", handleDocumentKeyDown);

  const buildStyleDrawer = (
    li: HTMLLIElement,
    mask: MaskSummary,
    index: number,
    canvasReadback: CanvasProbeStatus,
    defaultSolidVariant: SolidColorVariant,
  ): HTMLDivElement => {
    const degradedReason = getDegradedReadbackReason(canvasReadback);
    const canvasDegraded = degradedReason !== null;
    const display = formatMaskStyleDisplay(
      mask.style,
      mask.solidVariant ?? defaultSolidVariant,
      mask.customColor,
      canvasDegraded,
    );
    const effectiveMode = display.mode;

    const drawer = document.createElement("div");
    drawer.id = `kb-style-drawer-${mask.id}`;
    drawer.className = "kb-style-drawer";
    drawer.setAttribute("role", "region");
    drawer.setAttribute("aria-label", `Mask ${index + 1} style and color picker`);
    drawer.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeDrawerAndFocusTrigger(mask.id);
      }
    });

    // Top row: Match | Solid | Blur
    const modesRow = document.createElement("div");
    modesRow.className = "kb-drawer-modes";
    modesRow.setAttribute("role", "group");
    modesRow.setAttribute("aria-label", "Fill mode");

    const modeDefs: Array<{
      mode: MaskFillStyle;
      label: string;
      disabled: boolean;
      title: string;
    }> = [
      {
        mode: "sampled",
        label: "Match",
        disabled: canvasDegraded,
        title: degradedReason ?? "Match surrounding background",
      },
      {
        mode: "solid",
        label: "Solid",
        disabled: false,
        title: "Solid matte color fill",
      },
      {
        mode: "blur",
        label: "Blur",
        disabled: mask.role === "eval",
        title: mask.role === "eval" ? "Disabled on Eval masks" : "Frosted glass blur",
      },
    ];

    for (const def of modeDefs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "kb-drawer-mode-btn";
      btn.dataset.mode = def.mode;
      btn.setAttribute("data-mode", def.mode);
      btn.textContent = def.label;
      btn.disabled = def.disabled;
      btn.title = def.title;
      btn.setAttribute("aria-pressed", effectiveMode === def.mode ? "true" : "false");
      btn.addEventListener("click", () => {
        if (btn.disabled) return;
        if (def.mode === "sampled") {
          void callbacks.onUpdateMask(
            {
              maskId: mask.id,
              scope: mask.scope,
              role: mask.role,
              style: "sampled",
              customColor: null,
            },
            false,
          );
          return;
        }
        if (def.mode === "blur") {
          void callbacks.onUpdateMask(
            {
              maskId: mask.id,
              scope: mask.scope,
              role: mask.role,
              style: "blur",
              customColor: null,
            },
            false,
          );
          return;
        }

        // Solid mode
        const solidVariant = mask.solidVariant ?? defaultSolidVariant;
        const existingCustom = normalizeOpaqueHexColor(mask.customColor) ?? null;
        void callbacks.onUpdateMask(
          {
            maskId: mask.id,
            scope: mask.scope,
            role: mask.role,
            style: "solid",
            solidVariant,
            customColor: existingCustom,
          },
          false,
        );
      });
      modesRow.appendChild(btn);
    }

    drawer.appendChild(modesRow);

    // Bottom row: 6 matte dark swatches + compact #RRGGBB input (shown when Solid is active)
    if (effectiveMode === "solid") {
      const activeHex =
        display.colorHex ??
        resolveSolidColorHex(mask.solidVariant ?? defaultSolidVariant, mask.customColor);

      const colorsRow = document.createElement("div");
      colorsRow.className = "kb-drawer-colors";

      const swatchRow = document.createElement("div");
      swatchRow.className = "kb-swatch-row";
      swatchRow.setAttribute("role", "group");
      swatchRow.setAttribute("aria-label", "Matte dark swatches");

      for (const swatch of MATTE_DARK_SWATCHES) {
        const isActive = activeHex === swatch.hex;
        const swatchBtn = document.createElement("button");
        swatchBtn.type = "button";
        swatchBtn.className = isActive
          ? "kb-swatch-btn kb-swatch-btn--active"
          : "kb-swatch-btn";
        swatchBtn.dataset.swatchHex = swatch.hex;
        swatchBtn.setAttribute("data-swatch-hex", swatch.hex);
        swatchBtn.setAttribute("aria-pressed", isActive ? "true" : "false");
        swatchBtn.setAttribute("aria-label", `${swatch.label} ${swatch.hex}`);
        swatchBtn.title = `${swatch.label} ${swatch.hex}`;

        const fill = document.createElement("span");
        fill.className = "kb-swatch-fill";
        fill.style.background = swatch.hex;
        swatchBtn.appendChild(fill);

        swatchBtn.addEventListener("click", () => {
          void callbacks.onUpdateMask(
            {
              maskId: mask.id,
              scope: mask.scope,
              role: mask.role,
              style: "solid",
              solidVariant: swatch.solidVariant,
              customColor: swatch.maskCustomColor,
            },
            false,
          );
        });

        swatchRow.appendChild(swatchBtn);
      }

      const hexField = document.createElement("div");
      hexField.className = "kb-hex-field";

      const previewDot = document.createElement("span");
      previewDot.className = "kb-swatch-dot kb-hex-preview";
      previewDot.style.background = activeHex;

      const hexInput = document.createElement("input");
      hexInput.type = "text";
      hexInput.className = "kb-hex-input";
      hexInput.value = activeHex;
      hexInput.maxLength = 7;
      hexInput.setAttribute("maxlength", "7");
      hexInput.setAttribute("spellcheck", "false");
      hexInput.setAttribute("autocomplete", "off");
      hexInput.setAttribute("aria-label", `Mask ${index + 1} custom hex color`);

      let committedThisTurn = false;

      const setHexInvalid = (invalid: boolean): void => {
        hexField.classList.toggle("kb-hex-field--invalid", invalid);
        if (invalid) {
          hexInput.setAttribute("aria-invalid", "true");
        } else {
          hexInput.removeAttribute("aria-invalid");
        }
      };

      const commitHex = (): void => {
        if (committedThisTurn) return;
        const normalized = normalizeOpaqueHexColor(hexInput.value);
        if (!normalized) {
          setHexInvalid(true);
          return;
        }
        setHexInvalid(false);
        hexInput.value = normalized;
        previewDot.style.background = normalized;
        if (normalized === activeHex && mask.style === "solid") {
          return;
        }
        const patch = toMaskSolidColorPatch(normalized);
        if (!patch) return;
        committedThisTurn = true;
        void callbacks.onUpdateMask(
          {
            maskId: mask.id,
            scope: mask.scope,
            role: mask.role,
            style: patch.style,
            solidVariant: patch.solidVariant,
            customColor: patch.customColor,
          },
          false,
        );
      };

      hexInput.addEventListener("input", () => {
        committedThisTurn = false;
        const raw = hexInput.value.trim();
        const normalized = normalizeOpaqueHexColor(raw);
        if (normalized) {
          previewDot.style.background = normalized;
          setHexInvalid(false);
          return;
        }
        if (raw.length > 0 && !PARTIAL_HEX_RE.test(raw)) {
          setHexInvalid(true);
        } else {
          setHexInvalid(false);
        }
      });

      hexInput.addEventListener("keydown", (event: KeyboardEvent) => {
        if (event.key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          commitHex();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          closeDrawerAndFocusTrigger(mask.id);
        }
      });

      hexInput.addEventListener("blur", (event: FocusEvent) => {
        if (isInteractiveControlInRow(event.relatedTarget, li)) {
          return;
        }
        commitHex();
      });

      hexField.append(previewDot, hexInput);
      colorsRow.append(swatchRow, hexField);
      drawer.appendChild(colorsRow);
    }

    return drawer;
  };

  const createMaskRowItem = (
    mask: MaskSummary,
    index: number,
    canvasReadback: CanvasProbeStatus,
    defaultSolidVariant: SolidColorVariant,
    isPaused: boolean,
  ): HTMLLIElement => {
    const li = document.createElement("li");
    const isAuto = mask.scope === "auto";
    const isHidden = Boolean(mask.hidden);
    const isDrawerOpen = !isPaused && openDrawerMaskId === mask.id;
    const degradedReason = getDegradedReadbackReason(canvasReadback);
    const canvasDegraded = degradedReason !== null;

    const itemClasses = ["kb-mask-item"];
    if (isHidden) itemClasses.push("kb-mask-item--hidden");
    if (isPaused) itemClasses.push("kb-mask-item--paused");
    if (isDrawerOpen) itemClasses.push("kb-mask-item--drawer-open");
    li.className = itemClasses.join(" ");
    li.dataset.maskId = mask.id;
    li.setAttribute("data-mask-id", mask.id);

    li.addEventListener("mouseenter", () => {
      handleRowHoverEnter(mask.id);
    });
    li.addEventListener("mouseleave", () => {
      if (pointerHoveredMaskId === mask.id) {
        pointerHoveredMaskId = null;
      }
    });
    li.addEventListener("focusin", () => {
      handleRowFocusIn(mask.id);
    });

    const row = document.createElement("div");
    row.className = "kb-mask-row";

    // 1. Role (plain read-only label on AUTO rows; <select> on manual rows)
    let roleNode: HTMLElement;
    if (isAuto) {
      const roleLabel = document.createElement("span");
      roleLabel.className = "kb-role-label";
      roleLabel.textContent = "Eval";
      roleLabel.title = isPaused ? "Paused for this video" : "Auto-detected eval mask";
      roleNode = roleLabel;
    } else {
      const roleSelect = document.createElement("select");
      roleSelect.className = "kb-role-select";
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
      if (isPaused) {
        roleSelect.disabled = true;
        roleSelect.title = "Paused for this video";
      }
      bindSelectPointerBlur(roleSelect);
      roleSelect.addEventListener("change", () => {
        if (isPaused) return;
        const nextRole = roleSelect.value as MaskRole;
        let nextStyle: MaskFillStyle = mask.style;
        let nextSolidVariant: SolidColorVariant | undefined = mask.solidVariant;
        let nextCustomColor: string | null | undefined = mask.customColor ?? null;

        if (nextRole === "eval" && nextStyle === "blur") {
          if (canvasDegraded) {
            nextStyle = "solid";
            nextSolidVariant = "slate";
            nextCustomColor = null;
          } else {
            nextStyle = "sampled";
            nextSolidVariant = undefined;
            nextCustomColor = null;
          }
        }

        void callbacks.onUpdateMask(
          {
            maskId: mask.id,
            scope: mask.scope,
            role: nextRole,
            style: nextStyle,
            solidVariant: nextSolidVariant,
            customColor: nextCustomColor,
          },
          true,
        );
      });
      roleNode = roleSelect;
    }

    // 2. Style swatch trigger button
    const styleDisplay = formatMaskStyleDisplay(
      mask.style,
      mask.solidVariant ?? defaultSolidVariant,
      mask.customColor,
      canvasDegraded,
    );
    const styleTrigger = document.createElement("button");
    styleTrigger.type = "button";
    styleTrigger.className = isDrawerOpen
      ? "kb-style-trigger kb-style-trigger--open"
      : "kb-style-trigger";
    styleTrigger.disabled = isPaused;
    styleTrigger.setAttribute("aria-expanded", isDrawerOpen ? "true" : "false");
    styleTrigger.setAttribute("aria-controls", `kb-style-drawer-${mask.id}`);
    styleTrigger.setAttribute("aria-label", `Mask ${index + 1} fill style: ${styleDisplay.label}`);
    styleTrigger.title = isPaused
      ? "Paused for this video"
      : `Fill style: ${styleDisplay.label}`;

    if (styleDisplay.mode === "sampled") {
      styleTrigger.appendChild(createMatchIconSvg());
    } else if (styleDisplay.mode === "blur") {
      const dot = document.createElement("span");
      dot.className = "kb-swatch-dot kb-swatch-dot--blur";
      styleTrigger.appendChild(dot);
    } else {
      const dot = document.createElement("span");
      dot.className = "kb-swatch-dot";
      dot.style.background = styleDisplay.colorHex ?? "#1e222a";
      styleTrigger.appendChild(dot);
    }

    const styleLabel = document.createElement("span");
    styleLabel.className = styleDisplay.isHex
      ? "kb-style-trigger-label kb-style-trigger-hex"
      : "kb-style-trigger-label";
    styleLabel.textContent = styleDisplay.label;
    styleTrigger.append(styleLabel, createCaretIconSvg());

    styleTrigger.addEventListener("click", () => {
      if (isPaused) return;
      openDrawerMaskId = openDrawerMaskId === mask.id ? null : mask.id;
      if (lastState) {
        render(lastState);
      }
    });

    // 3. Scope or AUTO pill
    let scopeNode: HTMLElement;
    if (isAuto) {
      const wrap = document.createElement("span");
      wrap.className = "kb-mask-auto-wrap";
      const pill = document.createElement("span");
      pill.className = "kb-auto-pill";
      pill.textContent = "Auto";
      pill.title = "Auto-detected eval bar";
      wrap.appendChild(pill);
      scopeNode = wrap;
    } else {
      const scopeEl = document.createElement("span");
      scopeEl.className = "kb-mask-scope";
      scopeEl.textContent = mask.scope === "session" ? "Video" : "Channel";
      scopeNode = scopeEl;
    }

    // 4. Actions (Eye + manual Delete; ZERO Redraw)
    const actionsWrap = document.createElement("div");
    actionsWrap.className = "kb-row-actions";

    const eyeBtn = document.createElement("button");
    eyeBtn.type = "button";
    eyeBtn.className = "kb-row-btn kb-row-btn--eye";
    eyeBtn.disabled = isPaused;
    eyeBtn.setAttribute("aria-pressed", isHidden ? "true" : "false");
    eyeBtn.title = isPaused
      ? "Resume to toggle mask"
      : isHidden
        ? "Show mask"
        : "Hide mask";
    eyeBtn.setAttribute(
      "aria-label",
      isHidden
        ? `Show ${roleDisplayName(mask.role)} mask ${index + 1}`
        : `Hide ${roleDisplayName(mask.role)} mask ${index + 1}`,
    );
    eyeBtn.appendChild(createEyeIconSvg(isHidden));
    eyeBtn.addEventListener("mouseenter", () => {
      handleRowHoverEnter(mask.id);
    });
    eyeBtn.addEventListener("click", () => {
      if (isPaused) return;
      eyeBtn.disabled = true;
      // Preserve pointerHoveredMaskId so ghost preview or highlight stays active while hovered.
      pointerHoveredMaskId = mask.id;
      void callbacks.onToggleMaskHidden(mask, !isHidden);
    });
    actionsWrap.appendChild(eyeBtn);

    if (isAuto) {
      // Fixed 24px trailing spacer keeps AUTO Eye buttons strictly aligned with manual rows.
      const spacer = document.createElement("span");
      spacer.className = "kb-row-btn-spacer";
      spacer.setAttribute("aria-hidden", "true");
      actionsWrap.appendChild(spacer);
    } else {
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "kb-row-btn kb-row-btn--del";
      delBtn.disabled = isPaused;
      delBtn.title = isPaused ? "Resume to delete mask" : "Delete mask";
      delBtn.setAttribute(
        "aria-label",
        `Delete ${roleDisplayName(mask.role)} mask ${index + 1}`,
      );
      delBtn.appendChild(createCloseIconSvg());
      delBtn.addEventListener("click", () => {
        if (isPaused) return;
        delBtn.disabled = true;
        if (openDrawerMaskId === mask.id) {
          openDrawerMaskId = null;
        }
        if (pointerHoveredMaskId === mask.id) {
          pointerHoveredMaskId = null;
        }
        callbacks.onHighlightMask(null, false);
        void callbacks.onDeleteMask(mask);
      });
      actionsWrap.appendChild(delBtn);
    }

    row.append(roleNode, styleTrigger, scopeNode, actionsWrap);
    li.appendChild(row);

    if (isDrawerOpen) {
      li.appendChild(buildStyleDrawer(li, mask, index, canvasReadback, defaultSolidVariant));
    }

    return li;
  };

  const render = (state: MaskListRenderState): void => {
    const prevHoveredBeforeRebuild =
      findHoveredMaskIdFromCss(maskListEl) ?? pointerHoveredMaskId;
    lastState = state;
    maskListEl.textContent = "";

    const hasMasks = state.showList && state.masks.length > 0;
    maskListEl.hidden = !hasMasks;

    if (!hasMasks) {
      openDrawerMaskId = null;
      pointerHoveredMaskId = null;
      renderedMaskIds = new Set();
      callbacks.onHighlightMask(null, false);
      return;
    }

    renderedMaskIds = new Set(state.masks.map((mask) => mask.id));

    if (state.isPaused || (openDrawerMaskId !== null && !renderedMaskIds.has(openDrawerMaskId))) {
      openDrawerMaskId = null;
    }

    state.masks.forEach((mask, index) => {
      maskListEl.appendChild(
        createMaskRowItem(
          mask,
          index,
          state.canvasReadback,
          state.defaultSolidVariant,
          state.isPaused,
        ),
      );
    });

    if (state.isPaused) {
      pointerHoveredMaskId = null;
      callbacks.onHighlightMask(null, false);
      return;
    }

    // Re-query :hover after DOM rebuild and fall back to stationary hovered maskId
    // so toggling Eye or changing Style keeps the overlay outline / ghost preview active.
    const hoveredAfterRebuild =
      findHoveredMaskIdFromCss(maskListEl) ??
      (prevHoveredBeforeRebuild !== null && renderedMaskIds.has(prevHoveredBeforeRebuild)
        ? prevHoveredBeforeRebuild
        : null);

    if (hoveredAfterRebuild !== null && renderedMaskIds.has(hoveredAfterRebuild)) {
      pointerHoveredMaskId = hoveredAfterRebuild;
      callbacks.onHighlightMask(hoveredAfterRebuild, true);
    } else if (prevHoveredBeforeRebuild !== null) {
      pointerHoveredMaskId = null;
      callbacks.onHighlightMask(null, false);
    }
  };

  const closeDrawer = (): void => {
    if (openDrawerMaskId === null) return;
    openDrawerMaskId = null;
    if (lastState) {
      render(lastState);
    }
  };

  const clearHover = (): void => {
    pointerHoveredMaskId = null;
    callbacks.onHighlightMask(null, false);
  };

  const dispose = (): void => {
    maskListEl.removeEventListener("mouseleave", handleListMouseLeave);
    maskListEl.removeEventListener("focusout", handleListFocusOut);
    document.removeEventListener("keydown", handleDocumentKeyDown);
    openDrawerMaskId = null;
    pointerHoveredMaskId = null;
    renderedMaskIds = new Set();
  };

  return {
    render,
    closeDrawer,
    getOpenDrawerMaskId: () => openDrawerMaskId,
    clearHover,
    dispose,
  };
}
