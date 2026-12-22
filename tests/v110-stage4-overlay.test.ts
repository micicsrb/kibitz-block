/**
 * Stage 4 (v1.1.0) Shadow DOM Overlay UX Polish, Redraw Removal,
 * Board Focus Subsumed Masks, Hover Ghost Preview, and On-Screen Eye Pill tests.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { projectCssBoxToNormalizedRect } from "../src/core/geometry/content-rect.js";
import { DEFAULT_USER_SETTINGS } from "../src/core/presets/schema.js";
import type {
  FrameBuffer,
  MaskDefinition,
  NormalizedRect,
  PixelRect,
  QuickToggleScope,
  UserSettings,
} from "../src/core/types.js";
import { FAST_CONFIRM_INTERVAL_MS } from "../src/entry/cv-session.js";
import { PlayerController } from "../src/entry/player-controller.js";
import type { ExtensionApi } from "../src/platforms/webext/api.js";
import { SETTINGS_STORAGE_KEY } from "../src/platforms/webext/storage.js";
import { FocusMaskLayer } from "../src/ui/overlay/focus-mask.js";
import { GuessEvalPicker } from "../src/ui/overlay/guess-picker.js";
import { MaskLayer } from "../src/ui/overlay/mask-layer.js";
import { QuickTogglePill } from "../src/ui/overlay/quick-toggle.js";
import { type SelectionCommit, SelectionTool } from "../src/ui/overlay/selection-tool.js";
import { ShadowOverlayHost } from "../src/ui/overlay/shadow-host.js";
import {
  createFakeVideo,
  createMockStorageArea,
  createSyntheticCanvasFactories,
  createTestPlatformAdapter,
  FakeElement,
  findShadowOverlayRoot,
  type InstalledMockDom,
  installMockDom,
  installMockExtensionApi,
} from "./helpers/mock-dom.js";
import { createFrame, drawChessboard, drawEvalBar } from "./helpers/synthetic-chess.js";

function parsePx(value: string | undefined): number {
  return Number.parseFloat((value ?? "0").replace("px", ""));
}

function createMask(overrides: Partial<MaskDefinition> = {}): MaskDefinition {
  return {
    id: "m1",
    rect: { x: 0.05, y: 0.1, w: 0.03, h: 0.8 },
    role: "eval",
    style: "solid",
    solidVariant: "slate",
    ...overrides,
  };
}

describe("v1.1.0 Stage 4: Shadow DOM Overlay UX Polish & Quick Toggle Pill", () => {
  let dom: InstalledMockDom | null = null;

  afterEach(() => {
    dom?.restore();
    dom = null;
    vi.useRealTimers();
  });

  describe("1. ShadowOverlayHost tokens, container stacking & HUD/pill CSS", () => {
    it("exposes Section 2 design tokens, mounts containers in exact stacking order, and defines Stage 4 overlay CSS", () => {
      dom = installMockDom();
      const host = new ShadowOverlayHost();
      const parent = new FakeElement("DIV");
      host.mount(parent as unknown as HTMLElement);

      const shadow = host.shadowRoot as unknown as FakeElement;
      const focusIdx = shadow.children.indexOf(host.focusContainer as unknown as FakeElement);
      const maskIdx = shadow.children.indexOf(host.maskContainer as unknown as FakeElement);
      const quickIdx = shadow.children.indexOf(host.quickToggleContainer as unknown as FakeElement);
      const guessIdx = shadow.children.indexOf(host.guessContainer as unknown as FakeElement);
      const selIdx = shadow.children.indexOf(host.selectionContainer as unknown as FakeElement);
      const toastIdx = shadow.children.indexOf(host.toastContainer as unknown as FakeElement);

      expect(focusIdx).toBeGreaterThanOrEqual(0);
      expect(maskIdx).toBeGreaterThan(focusIdx);
      expect(quickIdx).toBeGreaterThan(maskIdx);
      expect(guessIdx).toBeGreaterThan(quickIdx);
      expect(selIdx).toBeGreaterThan(guessIdx);
      expect(toastIdx).toBeGreaterThan(selIdx);

      const quickContainer = host.quickToggleContainer as unknown as FakeElement;
      expect(quickContainer.classList.contains("kb-layer")).toBe(true);
      expect(quickContainer.style.pointerEvents).toBe("none");

      const styleEl = shadow.children.find((c) => c.tagName === "STYLE");
      expect(styleEl).toBeDefined();
      const css = styleEl!.textContent;

      // Section 2 canonical design tokens on :host
      for (const token of [
        "--kb-bg: #0f131b;",
        "--kb-surface: #151a24;",
        "--kb-surface-elevated: #1c2331;",
        "--kb-track: #0b0e15;",
        "--kb-border: rgba(148, 163, 184, 0.16);",
        "--kb-border-strong: rgba(148, 163, 184, 0.26);",
        "--kb-text: #eef2f7;",
        "--kb-text-secondary: #9aa6ba;",
        "--kb-text-muted: #69758a;",
        "--kb-accent: #3b82f6;",
        "--kb-accent-hover: #2563eb;",
        "--kb-focus: #60a5fa;",
        "--kb-hud-bg: rgba(15, 19, 27, 0.94);",
        "--kb-pill-bg: rgba(15, 19, 27, 0.80);",
        "--kb-hud-border: rgba(255, 255, 255, 0.14);",
        "--kb-hud-shadow: 0 8px 24px rgba(0, 0, 0, 0.52);",
        "--kb-radius-pill: 999px;",
      ]) {
        expect(css).toContain(token);
      }

      // Fixed single-row .kb-hud CSS (no width wrapping bug, opacity 1 at rest, inline grip, drag-only ghost)
      expect(css).toContain("width: max-content;");
      expect(css).toContain("max-width: calc(100% - 24px);");
      expect(css).toContain("flex-wrap: wrap;");
      expect(css).toContain("justify-content: center;");
      expect(css).toContain("background: var(--kb-hud-bg);");
      expect(css).toContain("backdrop-filter: blur(10px);");
      expect(css).toContain("border: 1px solid var(--kb-hud-border);");
      expect(css).toContain("box-shadow: var(--kb-hud-shadow);");
      expect(css).toMatch(/\.kb-hud\s*\{[^}]*opacity:\s*1;/);
      expect(css).toMatch(/\.kb-hud--ghost\s*\{[^}]*opacity:\s*0\.14;[^}]*pointer-events:\s*none;/);
      expect(css).toMatch(/\.kb-hud-grip\s*\{[^}]*flex-shrink:\s*0;/);
      expect(css).not.toContain(".kb-hud-tag");

      // Refined Guess Picker styling
      expect(css).toMatch(
        /\.kb-guess-picker\s*\{[^}]*background:\s*var\(--kb-hud-bg\);[^}]*border:\s*1px solid var\(--kb-hud-border\);[^}]*box-shadow:\s*var\(--kb-hud-shadow\);/,
      );

      // Board Focus seamless subsumed-mask (unified Solid + Frosted), unified Frosted backdrop,
      // Frosted underlay blocker & hover ghost preview
      expect(css).toMatch(
        /\.kb-focus-eval-underlay\s*\{[^}]*pointer-events:\s*none;[^}]*background:\s*#0e1117;/,
      );
      expect(css).toMatch(
        /\.kb-focus-frosted-backdrop\s*\{[^}]*pointer-events:\s*none;[^}]*backdrop-filter:\s*blur\(18px\);[^}]*transform:\s*translateZ\(0\);[^}]*mask-composite:\s*exclude;[^}]*-webkit-mask-composite:\s*xor;/,
      );
      expect(css).not.toContain(".kb-focus-panel--frosted");
      // .kb-focus-layer must NOT create a backdrop root via transform/will-change
      expect(css).not.toMatch(/\.kb-focus-layer\s*\{[^}]*(transform|will-change):/);
      expect(css).toMatch(
        /\.kb-mask--focus-subsumed\s*\{[^}]*background:\s*transparent !important;[^}]*backdrop-filter:\s*none !important;[^}]*pointer-events:\s*auto;/,
      );
      expect(css).toMatch(/\.kb-mask--focus-subsumed \.kb-mask-canvas\s*\{[^}]*visibility:\s*hidden;/);
      expect(css).not.toContain(".kb-mask--focus-frosted-eval");
      expect(css).toMatch(
        /\.kb-hud-seg-btn\[aria-pressed="true"\]\s*\{[^}]*background:\s*#2c3547;[^}]*color:\s*#eef2f7;[^}]*border:\s*1px solid rgba\(148, 163, 184, 0\.28\);/,
      );
      expect(css).toMatch(
        /\.kb-hud-collapse:hover\s*\{[^}]*background:\s*var\(--kb-surface-hover\);/,
      );
      expect(css).toMatch(
        /\.kb-hud-collapse svg\s*\{[^}]*display:\s*block;/,
      );
      expect(css).toMatch(
        /\.kb-mask-ghost\s*\{[^}]*pointer-events:\s*none;[^}]*border:\s*2px dashed rgba\(96, 165, 250, 0\.92\);[^}]*background:\s*rgba\(96, 165, 250, 0\.12\);/,
      );

      // On-Screen Eye Pill styles & reduced-motion inclusion
      expect(css).toContain(".kb-eye-pill {");
      expect(css).toContain(".kb-eye-pill--icon-only {");
      expect(css).toContain(".kb-eye-pill--revealed {");
      expect(css).toContain(".kb-eye-pill--idle {");
      expect(css).toContain(".kb-eye-pill:focus-visible {");
      expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.kb-eye-pill/);

      // Zero em-dashes in overlay stylesheet
      expect(css).not.toContain("\u2014");
    });

    it("keeps GuessEvalPicker neutral-open focus and 1-5 / Escape keyboard handling intact", () => {
      dom = installMockDom();
      const host = new ShadowOverlayHost();
      const onPick = vi.fn();
      const onClose = vi.fn();
      const picker = new GuessEvalPicker(host.guessContainer, { onPick, onClose });

      const pickerEl = (host.guessContainer as unknown as FakeElement).querySelector(
        ".kb-guess-picker",
      )!;
      const focusSpy = vi.spyOn(pickerEl, "focus");

      picker.open("m1", { x: 80, y: 40, width: 20, height: 300 });
      expect(picker.isOpen()).toBe(true);
      expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });

      dom.dispatchWindowEvent("keydown", {
        key: "3",
        ctrlKey: false,
        altKey: false,
        metaKey: false,
        target: dom.body,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
      });
      expect(onPick).toHaveBeenCalledWith("m1", "=");
      expect(picker.isOpen()).toBe(false);

      picker.dispose();
    });
  });

  describe("2. MaskLayer Board Focus subsumed masks & hover ghost preview", () => {
    const contentRect: PixelRect = { x: 100, y: 50, width: 600, height: 350 };
    const boardRect: NormalizedRect = { x: 0.2, y: 0.1, w: 0.5, h: 0.8 };

    it("applies .kb-mask--focus-subsumed outside boardRect and on 0.0009 flush-seam bars, preserves interior masks, and clears on disable", () => {
      dom = installMockDom();
      const host = new ShadowOverlayHost();
      const onMaskClick = vi.fn();
      const layer = new MaskLayer(host.maskContainer, { onMaskClick });
      layer.updateContentRect(contentRect);

      // 1. Mask completely outside boardRect (right side engine lines)
      const outsideMask = createMask({
        id: "m_outside",
        role: "lines",
        rect: { x: 0.74, y: 0.12, w: 0.22, h: 0.25 },
      });
      // 2. Flush CV eval bar with 0.0009 anti-chroma-bleed seam overlap into boardRect left edge (0.2)
      const flushSeamEvalMask = createMask({
        id: "m_flush_eval",
        role: "eval",
        rect: { x: 0.1809, y: 0.1, w: 0.02, h: 0.8 },
      });
      // 3. Mask substantially overlapping the interior of boardRect
      const interiorOverlapMask = createMask({
        id: "m_interior",
        role: "custom",
        rect: { x: 0.55, y: 0.15, w: 0.2, h: 0.2 },
      });
      // 4. Very thin mask wholly inside boardRect (ix <= 0.0035, but overlapRatio === 1.0 > 0.18)
      const thinInsideMask = createMask({
        id: "m_thin_inside",
        role: "custom",
        rect: { x: 0.4, y: 0.2, w: 0.003, h: 0.4 },
      });

      layer.setMasks([outsideMask, flushSeamEvalMask, interiorOverlapMask, thinInsideMask]);
      layer.setBoardFocusContext(true, boardRect);

      const maskHost = host.maskContainer as unknown as FakeElement;
      const byId = new Map(
        maskHost.querySelectorAll(".kb-mask").map((el) => [el.dataset.maskId, el]),
      );

      expect(byId.get("m_outside")!.classList.contains("kb-mask--focus-subsumed")).toBe(true);
      expect(byId.get("m_flush_eval")!.classList.contains("kb-mask--focus-subsumed")).toBe(true);
      expect(byId.get("m_interior")!.classList.contains("kb-mask--focus-subsumed")).toBe(false);
      expect(byId.get("m_thin_inside")!.classList.contains("kb-mask--focus-subsumed")).toBe(false);

      // Subsumed mask still accepts click-to-peek interaction
      byId.get("m_flush_eval")!.dispatch("click");
      expect(onMaskClick).toHaveBeenCalledTimes(1);
      expect(onMaskClick.mock.calls[0]![0].id).toBe("m_flush_eval");

      // Re-evaluates subsumed class when a new mask is added via setMasks()
      const newOutsideMask = createMask({
        id: "m_new_outside",
        rect: { x: 0.02, y: 0.1, w: 0.04, h: 0.7 },
      });
      layer.setMasks([outsideMask, flushSeamEvalMask, interiorOverlapMask, newOutsideMask]);
      const newEl = maskHost
        .querySelectorAll(".kb-mask")
        .find((el) => el.dataset.maskId === "m_new_outside")!;
      expect(newEl.classList.contains("kb-mask--focus-subsumed")).toBe(true);

      // Disabling Board Focus clears .kb-mask--focus-subsumed from all masks
      layer.setBoardFocusContext(false, boardRect);
      for (const el of maskHost.querySelectorAll(".kb-mask")) {
        expect(el.classList.contains("kb-mask--focus-subsumed")).toBe(false);
      }

      // Active with null boardRect must NOT subsume any mask
      layer.setBoardFocusContext(true, null);
      for (const el of maskHost.querySelectorAll(".kb-mask")) {
        expect(el.classList.contains("kb-mask--focus-subsumed")).toBe(false);
      }

      layer.dispose();
    });

    it("unifies .kb-mask--focus-subsumed across Solid and Frosted modes and renders #0e1117 .kb-focus-eval-underlay before unified .kb-focus-frosted-backdrop strictly in Frosted mode", () => {
      dom = installMockDom();
      const host = new ShadowOverlayHost();
      const onMaskClick = vi.fn();
      const layer = new MaskLayer(host.maskContainer, { onMaskClick });
      const focusLayer = new FocusMaskLayer(host.focusContainer);
      layer.updateContentRect(contentRect);
      focusLayer.updateContentRect(contentRect);
      focusLayer.setBoardRect(boardRect);

      const evalOutside = createMask({
        id: "m_eval_out",
        role: "eval",
        rect: { x: 0.1809, y: 0.1, w: 0.02, h: 0.8 },
      });
      const linesOutside = createMask({
        id: "m_lines_out",
        role: "lines",
        rect: { x: 0.74, y: 0.12, w: 0.22, h: 0.25 },
      });
      const evalInside = createMask({
        id: "m_eval_in",
        role: "eval",
        rect: { x: 0.35, y: 0.2, w: 0.03, h: 0.5 },
      });
      layer.setMasks([evalOutside, linesOutside, evalInside]);
      focusLayer.setEvalUnderlayRects([evalOutside.rect, evalInside.rect]);

      const maskHost = host.maskContainer as unknown as FakeElement;
      const focusRoot = (host.focusContainer as unknown as FakeElement).querySelector(
        ".kb-focus-layer",
      )!;
      const frostedBackdrop = focusRoot.querySelector(".kb-focus-frosted-backdrop")!;
      const solidPanels = focusRoot.querySelectorAll(".kb-focus-panel");
      const getEl = (id: string) =>
        maskHost.querySelectorAll(".kb-mask").find((el) => el.dataset.maskId === id)!;

      // Solid Board Focus: outside masks use transparent subsumption, 4 panels visible, frosted backdrop hidden, ZERO underlays
      focusLayer.setConfig({ enabled: true, style: "solid", color: "#12151c" });
      layer.setBoardFocusContext(true, boardRect);
      expect(getEl("m_eval_out").classList.contains("kb-mask--focus-subsumed")).toBe(true);
      expect(getEl("m_lines_out").classList.contains("kb-mask--focus-subsumed")).toBe(true);
      expect(getEl("m_eval_in").classList.contains("kb-mask--focus-subsumed")).toBe(false);
      expect(frostedBackdrop.style.display).toBe("none");
      for (const panel of solidPanels) {
        expect(panel.style.display).toBe("block");
      }
      expect(focusRoot.querySelectorAll(".kb-focus-eval-underlay")).toHaveLength(0);

      // Frosted Board Focus: outside eval mask STILL uses .kb-mask--focus-subsumed (pointer-events: auto),
      // while .kb-focus-layer hides the 4 panels and renders an opaque #0e1117 .kb-focus-eval-underlay
      // BEFORE the unified .kb-focus-frosted-backdrop, padded 2px away from boardRect and clamped strictly outside boardRect.
      focusLayer.setConfig({ enabled: true, style: "frosted", color: "#12151c" });
      expect(getEl("m_eval_out").classList.contains("kb-mask--focus-subsumed")).toBe(true);
      expect(getEl("m_lines_out").classList.contains("kb-mask--focus-subsumed")).toBe(true);
      expect(getEl("m_eval_in").classList.contains("kb-mask--focus-subsumed")).toBe(false);
      for (const panel of solidPanels) {
        expect(panel.style.display).toBe("none");
      }
      expect(frostedBackdrop.style.display).toBe("block");
      expect(frostedBackdrop.style.pointerEvents).toBe("none");
      expect(frostedBackdrop.style.left).toBe("100px");
      expect(frostedBackdrop.style.top).toBe("50px");
      expect(frostedBackdrop.style.width).toBe("600px");
      expect(frostedBackdrop.style.height).toBe("350px");
      // boardRect { x:0.2, y:0.1, w:0.5, h:0.8 } inside 600x350 -> local cutout 120,35 size 300x280
      expect(frostedBackdrop.style.maskPosition).toBe("0 0, 120px 35px");
      expect(frostedBackdrop.style.maskSize).toBe("100% 100%, 300px 280px");

      const underlays = focusRoot.querySelectorAll(".kb-focus-eval-underlay");
      expect(underlays).toHaveLength(1); // Only outside eval mask (not evalInside)
      const underlay = underlays[0]!;
      expect(focusRoot.children.indexOf(underlay)).toBeGreaterThanOrEqual(0);
      expect(focusRoot.children.indexOf(underlay)).toBeLessThan(
        focusRoot.children.indexOf(frostedBackdrop),
      );
      expect(underlay.style.pointerEvents).toBe("none");
      expect(underlay.style.display).toBe("block");

      // boardRect x=0.2 on contentRect { x:100, width:600 } -> bx = 220px
      // evalOutside x=0.1809, w=0.02 -> mx1 = 208.54, mx2 = 220.54 (0.54px flush seam overlap)
      // Underlay pads left/top/bottom by 2px and strictly clamps right <= bx (220px)
      const uLeft = parsePx(underlay.style.left);
      const uTop = parsePx(underlay.style.top);
      const uRight = uLeft + parsePx(underlay.style.width);
      const uBottom = uTop + parsePx(underlay.style.height);
      expect(uLeft).toBeCloseTo(100 + 0.1809 * 600 - 2, 2);
      expect(uRight).toBeLessThanOrEqual(220.001);
      expect(uRight).toBeCloseTo(220, 2);
      expect(uTop).toBeCloseTo(50 + 0.1 * 350 - 2, 2);
      expect(uBottom).toBeCloseTo(50 + 0.9 * 350 + 2, 2);

      // Subsumed outside eval mask still accepts click-to-peek interaction
      getEl("m_eval_out").dispatch("click");
      expect(onMaskClick).toHaveBeenCalledTimes(1);
      expect(onMaskClick.mock.calls[0]![0].id).toBe("m_eval_out");

      // Switching back to solid removes underlay and hides frosted backdrop cleanly
      focusLayer.setConfig({ enabled: true, style: "solid", color: "#12151c" });
      expect(focusRoot.querySelectorAll(".kb-focus-eval-underlay")).toHaveLength(0);
      expect(frostedBackdrop.style.display).toBe("none");

      // Turning Board Focus off clears subsumed class cleanly
      layer.setBoardFocusContext(false, boardRect);
      expect(getEl("m_eval_out").classList.contains("kb-mask--focus-subsumed")).toBe(false);

      focusLayer.dispose();
      layer.dispose();
    });

    it("shows .kb-mask-ghost for hidden mask hover, repositions on contentRect resize, and cleans up on visible/null/dispose", () => {
      vi.useFakeTimers();
      dom = installMockDom();
      const host = new ShadowOverlayHost();
      const layer = new MaskLayer(host.maskContainer, { onMaskClick: () => {} });
      layer.updateContentRect(contentRect);

      const visibleMask = createMask({
        id: "m_visible",
        rect: { x: 0.05, y: 0.1, w: 0.03, h: 0.8 },
      });
      const hiddenRect: NormalizedRect = { x: 0.75, y: 0.2, w: 0.2, h: 0.3 };
      layer.setMasks([visibleMask]);

      const maskHost = host.maskContainer as unknown as FakeElement;

      // Hovering a visible mask uses .kb-mask--popup-hover and does NOT show a ghost node
      layer.setPopupHoverHighlight("m_visible", visibleMask.rect);
      expect(maskHost.querySelector(".kb-mask")!.classList.contains("kb-mask--popup-hover")).toBe(
        true,
      );
      expect(maskHost.querySelector(".kb-mask-ghost")).toBeNull();

      // Hovering a hidden mask (not present in entries) shows single reusable .kb-mask-ghost
      layer.setPopupHoverHighlight("m_hidden", hiddenRect);
      const ghost = maskHost.querySelector(".kb-mask-ghost")!;
      expect(ghost).not.toBeNull();
      expect(ghost.style.pointerEvents).toBe("none");
      expect(ghost.style.display).toBe("block");
      // Projected onto { x: 100, y: 50, width: 600, height: 350 }
      expect(parsePx(ghost.style.left)).toBeCloseTo(100 + 0.75 * 600, 3);
      expect(parsePx(ghost.style.top)).toBeCloseTo(50 + 0.2 * 350, 3);
      expect(parsePx(ghost.style.width)).toBeCloseTo(0.2 * 600, 3);
      expect(parsePx(ghost.style.height)).toBeCloseTo(0.3 * 350, 3);

      // Resizing contentRect repositions the same reusable ghost node
      const nextContentRect: PixelRect = { x: 0, y: 0, width: 800, height: 450 };
      layer.updateContentRect(nextContentRect);
      expect(maskHost.querySelectorAll(".kb-mask-ghost")).toHaveLength(1);
      expect(parsePx(ghost.style.left)).toBeCloseTo(0.75 * 800, 3);
      expect(parsePx(ghost.style.top)).toBeCloseTo(0.2 * 450, 3);
      expect(parsePx(ghost.style.width)).toBeCloseTo(0.2 * 800, 3);
      expect(parsePx(ghost.style.height)).toBeCloseTo(0.3 * 450, 3);

      // If the hidden mask is unhidden via setMasks(), ghost automatically hides
      layer.setMasks([visibleMask, createMask({ id: "m_hidden", rect: hiddenRect })]);
      expect(ghost.style.display).toBe("none");

      // Hide mask again (animated exit) and hover -> ghost reappears on the same node
      layer.setMasks([visibleMask], { animateExit: true });
      layer.setPopupHoverHighlight("m_hidden", hiddenRect);
      expect(ghost.style.display).toBe("block");
      expect(maskHost.querySelectorAll(".kb-mask-ghost")).toHaveLength(1);

      // Clearing hover hides ghost
      layer.setPopupHoverHighlight(null);
      expect(ghost.style.display).toBe("none");

      // Re-show ghost and dispose -> removes ghost node and cancels closingTimers cleanly
      layer.setPopupHoverHighlight("m_hidden", hiddenRect);
      expect(ghost.style.display).toBe("block");
      layer.dispose();
      expect(maskHost.querySelector(".kb-mask-ghost")).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("3. SelectionTool Redraw removal, 3-button Style HUD & board pick mode", () => {
    function runDrag(
      backdrop: FakeElement,
      start: { x: number; y: number },
      end: { x: number; y: number },
    ): void {
      backdrop.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: start.x, clientY: start.y });
      backdrop.dispatch("pointermove", { button: 0, pointerId: 1, clientX: end.x, clientY: end.y });
      backdrop.dispatch("pointerup", { button: 0, pointerId: 1, clientX: end.x, clientY: end.y });
    }

    it("removes Redraw UI, provides 3-button Match | Solid | Blur style group, enforces Eval/degraded guards, and keeps board mode working", () => {
      dom = installMockDom();
      const host = new ShadowOverlayHost();
      const contentRect: PixelRect = { x: 0, y: 0, width: 800, height: 450 };
      const commits: SelectionCommit[] = [];
      const onBoardCommit = vi.fn();
      const tool = new SelectionTool(host.selectionContainer, {
        getContentRect: () => contentRect,
        captureFrame: () => null,
        onCommit: (commit) => commits.push(commit),
        onBoardCommit,
        onCancel: () => {},
      });

      const selectionHost = host.selectionContainer as unknown as FakeElement;
      const backdrop = selectionHost.querySelector(".kb-selection")!;
      const hud = selectionHost.querySelector(".kb-hud")!;

      // Zero Redraw tag node anywhere in the HUD
      expect(selectionHost.querySelector(".kb-hud-tag")).toBeNull();

      // Drag grip sits inline at the far left (first child of .kb-hud)
      expect(hud.children[0]!.classList.contains("kb-hud-grip")).toBe(true);
      expect(hud.children[0]!.textContent).toBe("⋮⋮");

      // Collapse/expand button uses crisp 12x12 inline SVG horizontal chevrons
      const collapseBtn = selectionHost.querySelector(".kb-hud-collapse")!;
      const collapseSvg = collapseBtn.querySelector("svg")!;
      expect(collapseSvg).not.toBeNull();
      expect(collapseSvg.getAttribute("width")).toBe("12");
      expect(collapseSvg.getAttribute("height")).toBe("12");
      expect(collapseSvg.getAttribute("data-icon")).toBe("chevron-left");
      expect(collapseBtn.title).toBe("Collapse toolbar");

      collapseBtn.dispatch("click");
      const expandSvg = collapseBtn.querySelector("svg")!;
      expect(expandSvg).not.toBeNull();
      expect(expandSvg.getAttribute("width")).toBe("12");
      expect(expandSvg.getAttribute("height")).toBe("12");
      expect(expandSvg.getAttribute("data-icon")).toBe("chevron-right");
      expect(collapseBtn.title).toBe("Expand toolbar");

      collapseBtn.dispatch("click");
      expect(collapseBtn.querySelector("svg")!.getAttribute("data-icon")).toBe("chevron-left");
      expect(collapseBtn.title).toBe("Collapse toolbar");

      const groups = selectionHost.querySelectorAll(".kb-hud-group");
      const roleGroup = groups.find((g) => g.getAttribute("aria-label") === "Mask role")!;
      const styleGroup = groups.find((g) => g.getAttribute("aria-label") === "Mask style")!;
      const scopeGroup = groups.find((g) => g.getAttribute("aria-label") === "Save scope")!;

      const styleBtns = styleGroup.querySelectorAll(".kb-hud-seg-btn");
      expect(styleBtns.map((b) => b.textContent)).toEqual(["Match", "Solid", "Blur"]);

      const [matchBtn, solidBtn, blurBtn] = styleBtns as [FakeElement, FakeElement, FakeElement];
      const [evalBtn, otherBtn] = roleGroup.querySelectorAll(".kb-hud-seg-btn") as [
        FakeElement,
        FakeElement,
      ];

      // 1. Start with Eval + Match: Blur is disabled
      tool.start({
        channelId: "@gothamchess",
        canvasDegraded: false,
        role: "eval",
        style: "sampled",
      });
      expect(matchBtn.getAttribute("aria-pressed")).toBe("true");
      expect(solidBtn.getAttribute("aria-pressed")).toBe("false");
      expect(blurBtn.disabled).toBe(true);
      expect(scopeGroup.hidden).toBe(false);

      // 2. Selecting Solid commits style: "solid", solidVariant: "slate" with no replaceMaskId/replaceScope
      solidBtn.dispatch("click");
      expect(solidBtn.getAttribute("aria-pressed")).toBe("true");
      runDrag(backdrop, { x: 80, y: 45 }, { x: 120, y: 405 });
      expect(commits).toHaveLength(1);
      expect(commits[0]).toEqual({
        rect: projectCssBoxToNormalizedRect(80, 45, 120, 405, contentRect),
        scope: "channel",
        role: "eval",
        style: "solid",
        solidVariant: "slate",
        autoCropDrag: false,
      });
      expect("replaceMaskId" in commits[0]!).toBe(false);
      expect("replaceScope" in commits[0]!).toBe(false);

      // 3. Switch to Other + Blur, then back to Eval -> Blur auto-falls back to Match
      tool.start({
        channelId: "@gothamchess",
        canvasDegraded: false,
        role: "lines",
        style: "blur",
      });
      expect(otherBtn.getAttribute("aria-pressed")).toBe("true");
      expect(blurBtn.disabled).toBe(false);
      expect(blurBtn.getAttribute("aria-pressed")).toBe("true");

      evalBtn.dispatch("click");
      expect(blurBtn.disabled).toBe(true);
      expect(matchBtn.getAttribute("aria-pressed")).toBe("true");

      // 4. Degraded canvas disables Match and auto-falls back to Solid (both on start and on Eval fallback)
      tool.setCanvasDegraded(true);
      expect(matchBtn.disabled).toBe(true);
      expect(solidBtn.getAttribute("aria-pressed")).toBe("true");

      otherBtn.dispatch("click");
      blurBtn.dispatch("click");
      expect(blurBtn.getAttribute("aria-pressed")).toBe("true");
      evalBtn.dispatch("click");
      expect(blurBtn.disabled).toBe(true);
      expect(solidBtn.getAttribute("aria-pressed")).toBe("true");
      tool.stop();

      // 5. Drag-only ghost fade activates during box drag and clears on pointerup
      tool.start({ channelId: "@gothamchess", canvasDegraded: false });
      expect(hud.classList.contains("kb-hud--ghost")).toBe(false);
      backdrop.dispatch("pointerdown", { button: 0, pointerId: 2, clientX: 100, clientY: 100 });
      backdrop.dispatch("pointermove", { button: 0, pointerId: 2, clientX: 200, clientY: 200 });
      expect(hud.classList.contains("kb-hud--ghost")).toBe(true);
      backdrop.dispatch("pointerup", { button: 0, pointerId: 2, clientX: 200, clientY: 200 });
      expect(hud.classList.contains("kb-hud--ghost")).toBe(false);

      // 6. Board pick mode remains intact
      tool.start({ mode: "board", channelId: "@gothamchess", canvasDegraded: false });
      expect(tool.getMode()).toBe("board");
      expect(roleGroup.hidden).toBe(true);
      expect(styleGroup.hidden).toBe(true);
      expect(scopeGroup.hidden).toBe(false);
      runDrag(backdrop, { x: 160, y: 45 }, { x: 560, y: 405 });
      expect(onBoardCommit).toHaveBeenCalledWith({ x: 0.2, y: 0.1, w: 0.5, h: 0.8 }, "channel");

      tool.dispose();
    });
  });

  describe("4. QuickTogglePill (On-Screen Eye Pill)", () => {
    const contentRect: PixelRect = { x: 100, y: 20, width: 640, height: 360 };

    it("renders Protected vs Revealed markup, labels, icons, and aria-pressed for all 3 scopes and isolates pointer/click events", () => {
      dom = installMockDom();
      const host = new ShadowOverlayHost();
      const onToggle = vi.fn();
      const pill = new QuickTogglePill(host.quickToggleContainer, { onToggle });

      const container = host.quickToggleContainer as unknown as FakeElement;
      const btn = container.querySelector(".kb-eye-pill")!;
      expect(btn).not.toBeNull();
      expect(btn.tagName).toBe("BUTTON");
      expect(btn.type).toBe("button");
      expect(btn.style.display).toBe("none");

      const scopeCases: Array<{
        scope: QuickToggleScope;
        protectedLabel: string;
        revealedText: string;
      }> = [
        { scope: "all", protectedLabel: "Show masked regions (All)", revealedText: "Shown" },
        {
          scope: "custom",
          protectedLabel: "Show masked regions (Custom)",
          revealedText: "Custom shown",
        },
        { scope: "auto", protectedLabel: "Show masked regions (Auto)", revealedText: "Auto shown" },
      ];

      for (const tc of scopeCases) {
        // Protected state: icon-only slashed eye
        pill.update({
          enabled: true,
          scope: tc.scope,
          revealed: false,
          visible: true,
          contentRect,
          activeMaskCssRects: [],
        });

        expect(btn.style.display).toBe("inline-flex");
        expect(btn.classList.contains("kb-eye-pill--icon-only")).toBe(true);
        expect(btn.classList.contains("kb-eye-pill--revealed")).toBe(false);
        expect(btn.getAttribute("aria-pressed")).toBe("false");
        expect(btn.getAttribute("aria-label")).toBe(tc.protectedLabel);
        expect(btn.title).toBe(tc.protectedLabel);
        expect(btn.querySelector("svg")?.getAttribute("data-icon")).toBe("eye-off");
        expect(btn.querySelector("span")).toBeNull();

        // Revealed state: open eye + scope label + Visor Blue class
        pill.update({
          enabled: true,
          scope: tc.scope,
          revealed: true,
          visible: true,
          contentRect,
          activeMaskCssRects: [],
        });

        expect(btn.classList.contains("kb-eye-pill--revealed")).toBe(true);
        expect(btn.classList.contains("kb-eye-pill--icon-only")).toBe(false);
        expect(btn.getAttribute("aria-pressed")).toBe("true");
        expect(btn.getAttribute("aria-label")).toBe("Hide masked regions again");
        expect(btn.title).toBe("Hide masked regions again");
        expect(btn.querySelector("svg")?.getAttribute("data-icon")).toBe("eye");
        expect(btn.querySelector(".kb-eye-pill-label")?.textContent).toBe(tc.revealedText);
      }

      // Event isolation: pointerdown, mousedown, mouseup, click all stop propagation
      for (const evtType of ["pointerdown", "mousedown", "mouseup"] as const) {
        const stopPropagation = vi.fn();
        btn.dispatch(evtType, { stopPropagation });
        expect(stopPropagation).toHaveBeenCalledTimes(1);
      }

      const clickStop = vi.fn();
      const clickPrevent = vi.fn();
      btn.dispatch("click", { stopPropagation: clickStop, preventDefault: clickPrevent });
      expect(clickStop).toHaveBeenCalledTimes(1);
      expect(clickPrevent).toHaveBeenCalledTimes(1);
      expect(onToggle).toHaveBeenCalledTimes(1);

      pill.dispose();
    });

    it("nudges horizontally around narrow right-edge bars while keeping wide right-side masks anchored at right: 14px", () => {
      dom = installMockDom();
      const host = new ShadowOverlayHost();
      const pill = new QuickTogglePill(host.quickToggleContainer, { onToggle: () => {} });
      const btn = (host.quickToggleContainer as unknown as FakeElement).querySelector(
        ".kb-eye-pill",
      )!;

      // Simulate unmeasured initial layout (offsetWidth = 0) -> uses estimated icon-only width 33px
      btn.offsetWidth = 0;

      // 1. Null contentRect falls back to top: 54px; right: 14px
      pill.update({
        enabled: true,
        scope: "all",
        revealed: false,
        visible: true,
        contentRect: null,
        activeMaskCssRects: [],
      });
      expect(btn.style.top).toBe("54px");
      expect(btn.style.right).toBe("14px");
      expect(btn.style.left).toBe("");

      // 2. Valid contentRect (width 640 -> 10% cap = 64px) with no masks: top = 20 + 54 = 74, left = 100 + 640 - 14 - 33 = 693
      pill.update({
        enabled: true,
        scope: "all",
        revealed: false,
        visible: true,
        contentRect,
        activeMaskCssRects: [],
      });
      expect(btn.style.top).toBe("74px");
      expect(btn.style.left).toBe("693px");
      expect(btn.style.right).toBe("");

      // 3. Narrow right-edge eval bar (width 40px <= 80px and <= 64px) at x=695..735 -> nudges left to 695 - 10 - 33 = 652
      pill.update({
        enabled: true,
        scope: "all",
        revealed: false,
        visible: true,
        contentRect,
        activeMaskCssRects: [{ x: 695, y: 40, width: 40, height: 220 }],
      });
      expect(btn.style.left).toBe("652px");

      // 4. Two adjacent narrow right-edge bars (40px each) -> chains leftward past both (695 -> 652 overlaps [640..680] -> 640 - 10 - 33 = 597)
      pill.update({
        enabled: true,
        scope: "all",
        revealed: false,
        visible: true,
        contentRect,
        activeMaskCssRects: [
          { x: 695, y: 40, width: 40, height: 220 },
          { x: 640, y: 40, width: 40, height: 220 },
        ],
      });
      expect(btn.style.left).toBe("597px");

      // 5. Wide right-side mask (webcam/banner, width 180px > 80px) -> does NOT nudge; stays anchored at right: 14px (left = 693)
      pill.update({
        enabled: true,
        scope: "all",
        revealed: false,
        visible: true,
        contentRect,
        activeMaskCssRects: [{ x: 550, y: 30, width: 180, height: 150 }],
      });
      expect(btn.style.left).toBe("693px");
      expect(btn.style.top).toBe("74px");

      // 6. Mask > 10% of contentRect.width (75px > 64px) -> does NOT nudge; stays anchored at right: 14px
      pill.update({
        enabled: true,
        scope: "all",
        revealed: false,
        visible: true,
        contentRect,
        activeMaskCssRects: [{ x: 660, y: 40, width: 75, height: 110 }],
      });
      expect(btn.style.left).toBe("693px");

      // 7. On a wide 1200px viewport (10% = 120px), a 90px mask (> 80px cap) STILL stays anchored at right: 14px
      const wideContentRect: PixelRect = { x: 0, y: 0, width: 1200, height: 675 };
      btn.offsetWidth = 74;
      pill.update({
        enabled: true,
        scope: "all",
        revealed: true,
        visible: true,
        contentRect: wideContentRect,
        activeMaskCssRects: [{ x: 1100, y: 30, width: 90, height: 180 }],
      });
      // Right edge stays at 1200 - 14 = 1186 -> left = 1186 - 74 = 1112 (no teleportation on Revealed)
      expect(btn.style.left).toBe("1112px");
      expect(btn.style.top).toBe("54px");

      // 8. Measured revealed width with no masks respects right: 14px anchor
      btn.offsetWidth = 120;
      pill.update({
        enabled: true,
        scope: "custom",
        revealed: true,
        visible: true,
        contentRect,
        activeMaskCssRects: [],
      });
      // left = 100 + 640 - 14 - 120 = 606
      expect(btn.style.left).toBe("606px");

      // 9. Very short contentRect clamps top within [contentRect.y, contentRect.y + height - 28]
      pill.update({
        enabled: true,
        scope: "all",
        revealed: false,
        visible: true,
        contentRect: { x: 10, y: 15, width: 300, height: 50 },
        activeMaskCssRects: [],
      });
      expect(btn.style.top).toBe("37px");

      pill.dispose();
    });

    it("fades after 2000ms idle, wakes on pointer activity/hover/focus, and cancels timers cleanly on hide/disable/dispose", () => {
      vi.useFakeTimers();
      dom = installMockDom();
      const host = new ShadowOverlayHost();
      const pill = new QuickTogglePill(host.quickToggleContainer, { onToggle: () => {} });
      const btn = (host.quickToggleContainer as unknown as FakeElement).querySelector(
        ".kb-eye-pill",
      )!;

      // Transition hidden -> visible wakes pill and schedules 2000ms idle fade
      pill.update({
        enabled: true,
        scope: "all",
        revealed: false,
        visible: true,
        contentRect,
        activeMaskCssRects: [],
      });
      expect(btn.classList.contains("kb-eye-pill--idle")).toBe(false);

      vi.advanceTimersByTime(1999);
      expect(btn.classList.contains("kb-eye-pill--idle")).toBe(false);

      vi.advanceTimersByTime(1);
      expect(btn.classList.contains("kb-eye-pill--idle")).toBe(true);

      // notifyPointerActivity() wakes pill and resets 2000ms fade timer
      pill.notifyPointerActivity();
      expect(btn.classList.contains("kb-eye-pill--idle")).toBe(false);

      vi.advanceTimersByTime(1500);
      pill.notifyPointerActivity();
      vi.advanceTimersByTime(1500);
      expect(btn.classList.contains("kb-eye-pill--idle")).toBe(false);

      vi.advanceTimersByTime(500);
      expect(btn.classList.contains("kb-eye-pill--idle")).toBe(true);

      // Hovering wakes pill and pauses idle fade until pointerleave
      btn.dispatch("pointerenter");
      expect(btn.classList.contains("kb-eye-pill--idle")).toBe(false);
      vi.advanceTimersByTime(10000);
      expect(btn.classList.contains("kb-eye-pill--idle")).toBe(false);

      // pointerActivity while hovered still does not re-arm timer
      pill.notifyPointerActivity();
      vi.advanceTimersByTime(5000);
      expect(btn.classList.contains("kb-eye-pill--idle")).toBe(false);

      btn.dispatch("pointerleave");
      vi.advanceTimersByTime(1999);
      expect(btn.classList.contains("kb-eye-pill--idle")).toBe(false);
      vi.advanceTimersByTime(1);
      expect(btn.classList.contains("kb-eye-pill--idle")).toBe(true);

      // Keyboard focus wakes pill and pauses idle fade until blur
      btn.dispatch("focus");
      expect(btn.classList.contains("kb-eye-pill--idle")).toBe(false);
      vi.advanceTimersByTime(10000);
      expect(btn.classList.contains("kb-eye-pill--idle")).toBe(false);

      btn.dispatch("blur");
      vi.advanceTimersByTime(2000);
      expect(btn.classList.contains("kb-eye-pill--idle")).toBe(true);

      // Disabled cancels pending idle timer and hides
      pill.notifyPointerActivity();
      expect(vi.getTimerCount()).toBe(1);
      pill.update({
        enabled: false,
        scope: "all",
        revealed: false,
        visible: true,
        contentRect,
        activeMaskCssRects: [],
      });
      expect(btn.style.display).toBe("none");
      expect(pill.isVisible()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);

      // Visible=false also hides and cancels timer
      pill.update({
        enabled: true,
        scope: "all",
        revealed: false,
        visible: true,
        contentRect,
        activeMaskCssRects: [],
      });
      expect(vi.getTimerCount()).toBe(1);
      pill.update({
        enabled: true,
        scope: "all",
        revealed: false,
        visible: false,
        contentRect,
        activeMaskCssRects: [],
      });
      expect(btn.style.display).toBe("none");
      expect(vi.getTimerCount()).toBe(0);

      // Dispose removes DOM element and leaves 0 dangling timers
      pill.update({
        enabled: true,
        scope: "all",
        revealed: false,
        visible: true,
        contentRect,
        activeMaskCssRects: [],
      });
      pill.dispose();
      expect((host.quickToggleContainer as unknown as FakeElement).children).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("5. PlayerController Phase 3 integration (QuickTogglePill, ghost previews & Board Focus subsumed masks)", () => {
    function createChessSceneFrame(): FrameBuffer {
      const width = 480;
      const height = 270;
      const barX = 42;
      const barW = 10;
      const boardY = 30;
      const boardSize = 208;
      const boardX = barX + barW + 2;

      const frame = createFrame(width, height, [26, 28, 34]);
      drawChessboard(frame, {
        x: boardX,
        y: boardY,
        size: boardSize,
        lightSquare: [238, 238, 210],
        darkSquare: [118, 150, 86],
        withPieces: true,
      });
      drawEvalBar(frame, {
        x: barX,
        y: boardY,
        width: barW,
        height: boardSize,
        topColor: [64, 61, 57],
        bottomColor: [248, 248, 248],
        splitFrac: 0.44,
        scoreTextAt: "bottom",
      });
      return frame;
    }

    async function setupPhase3Controller(options: {
      getFrame: () => FrameBuffer | null;
      settings?: Partial<UserSettings>;
      paused?: boolean;
    }) {
      dom = installMockDom({ href: "https://www.youtube.com/watch?v=stage4int01" });
      const syncStore = new Map<string, unknown>([
        [
          SETTINGS_STORAGE_KEY,
          {
            ...DEFAULT_USER_SETTINGS,
            autoDetectEnabled: true,
            activationMode: "smart_auto",
            ...(options.settings ?? {}),
          },
        ],
      ]);
      const localStore = new Map<string, unknown>([["firstRunToastShown", true]]);

      const mockExt: ExtensionApi = {
        storage: {
          sync: createMockStorageArea(syncStore),
          local: createMockStorageArea(localStore),
          onChanged: { addListener() {}, removeListener() {} },
        },
        runtime: {
          getURL: (p: string) => p,
          sendMessage: async () => undefined,
          onMessage: { addListener() {}, removeListener() {} },
        },
      };
      installMockExtensionApi(mockExt);

      const video = createFakeVideo({
        paused: options.paused ?? false,
        videoWidth: 480,
        videoHeight: 270,
      });
      const container = new FakeElement("DIV");
      container.appendChild(video);
      dom.body.appendChild(container);

      let triggerNav: ((reason: "start" | "update") => void) | null = null;
      const adapter = createTestPlatformAdapter({
        video,
        container,
        channelId: "@gothamchess",
        channelDisplayName: "GothamChess",
        title: "Chess Game Analysis",
        onRegisterNav: (cb) => {
          triggerNav = cb;
        },
      });

      const controller = new PlayerController(adapter, {
        frameSamplerOptions: {
          backendOrder: ["html-canvas"],
          factories: createSyntheticCanvasFactories({ getFrame: options.getFrame }),
        },
      });
      await controller.init();
      return {
        controller,
        container,
        video,
        triggerNav: (reason: "start" | "update") => triggerNav?.(reason),
      };
    }

    it("wires QuickTogglePill across all/custom/auto scopes, wakes on passive pointermove, and resets on Pause, settings change & route change", async () => {
      vi.useFakeTimers();
      const chessFrame = createChessSceneFrame();
      const { controller, container, triggerNav } = await setupPhase3Controller({
        getFrame: () => chessFrame,
        settings: {
          quickToggleEnabled: true,
          quickToggleScope: "all",
          boardFocusEnabled: true,
        },
      });

      // Lock auto:t1 and Board Focus
      vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);

      // Add a manual non-overlapping mask
      await controller.handleSelectionCommit({
        rect: { x: 0.72, y: 0.14, w: 0.2, h: 0.25 },
        scope: "video",
        role: "lines",
        style: "solid",
        solidVariant: "slate",
      });

      const shadow = findShadowOverlayRoot(container)!;
      const pillBtn = shadow.querySelector(".kb-eye-pill")!;
      const focusLayer = shadow.querySelector(".kb-focus-layer")!;
      const findMaskEl = (id: string) =>
        shadow.querySelectorAll(".kb-mask").find((el) => el.dataset.maskId === id)!;

      const autoId = controller.getRenderedMasks().find((m) => m.id.startsWith("auto:"))!.id;
      const manualId = controller.getRenderedMasks().find((m) => !m.id.startsWith("auto:"))!.id;

      // Board Focus active (solid default) -> both outside masks are transparently subsumed, 0 underlays!
      expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(true);
      expect(findMaskEl(autoId).classList.contains("kb-mask--focus-subsumed")).toBe(true);
      expect(findMaskEl(manualId).classList.contains("kb-mask--focus-subsumed")).toBe(true);
      expect(focusLayer.querySelectorAll(".kb-focus-eval-underlay")).toHaveLength(0);

      // Switching Board Focus to frosted renders opaque #0e1117 underlay inside .kb-focus-layer
      // BEFORE unified .kb-focus-frosted-backdrop while keeping both outside masks transparently subsumed
      await controller.handlePopupMessage({
        type: "KB_UPDATE_SETTINGS",
        patch: { boardFocusStyle: "frosted" },
      });
      expect(findMaskEl(autoId).classList.contains("kb-mask--focus-subsumed")).toBe(true);
      expect(findMaskEl(manualId).classList.contains("kb-mask--focus-subsumed")).toBe(true);
      const frostedBackdrop = focusLayer.querySelector(".kb-focus-frosted-backdrop")!;
      expect(frostedBackdrop.style.display).toBe("block");
      const frostedUnderlays = focusLayer.querySelectorAll(".kb-focus-eval-underlay");
      expect(frostedUnderlays).toHaveLength(1);
      expect(focusLayer.children.indexOf(frostedUnderlays[0]!)).toBeLessThan(
        focusLayer.children.indexOf(frostedBackdrop),
      );

      // Switch back to solid removes the frosted underlay cleanly
      await controller.handlePopupMessage({
        type: "KB_UPDATE_SETTINGS",
        patch: { boardFocusStyle: "solid" },
      });
      expect(findMaskEl(autoId).classList.contains("kb-mask--focus-subsumed")).toBe(true);
      expect(focusLayer.querySelectorAll(".kb-focus-eval-underlay")).toHaveLength(0);

      // Pill is visible and Protected
      expect(pillBtn.style.display).toBe("inline-flex");
      expect(pillBtn.classList.contains("kb-eye-pill--revealed")).toBe(false);

      // Idle 2000ms fades pill; passive pointermove on container wakes it!
      vi.advanceTimersByTime(2000);
      expect(pillBtn.classList.contains("kb-eye-pill--idle")).toBe(true);
      container.dispatch("pointermove");
      expect(pillBtn.classList.contains("kb-eye-pill--idle")).toBe(false);

      // 1) Scope "all": click pill -> lifts ALL masks AND temporarily suppresses Board Focus
      pillBtn.dispatch("click");
      expect(controller.isQuickToggleRevealed()).toBe(true);
      expect(pillBtn.classList.contains("kb-eye-pill--revealed")).toBe(true);
      expect(findMaskEl(autoId).classList.contains("kb-mask--peeking")).toBe(true);
      expect(findMaskEl(manualId).classList.contains("kb-mask--peeking")).toBe(true);
      expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(false);

      // Click again -> restores masks AND Board Focus cleanly
      pillBtn.dispatch("click");
      expect(controller.isQuickToggleRevealed()).toBe(false);
      expect(findMaskEl(autoId).classList.contains("kb-mask--peeking")).toBe(false);
      expect(findMaskEl(manualId).classList.contains("kb-mask--peeking")).toBe(false);
      expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(true);
      expect(findMaskEl(autoId).classList.contains("kb-mask--focus-subsumed")).toBe(true);

      // 2) Scope "custom": lifts ONLY manual mask; auto mask & Board Focus stay active
      await controller.handlePopupMessage({
        type: "KB_UPDATE_SETTINGS",
        patch: { quickToggleScope: "custom" },
      });
      pillBtn.dispatch("click");
      expect(findMaskEl(manualId).classList.contains("kb-mask--peeking")).toBe(true);
      expect(findMaskEl(autoId).classList.contains("kb-mask--peeking")).toBe(false);
      expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(true);

      // Changing quickToggleScope resets quickToggleRevealed cleanly
      await controller.handlePopupMessage({
        type: "KB_UPDATE_SETTINGS",
        patch: { quickToggleScope: "auto" },
      });
      expect(controller.isQuickToggleRevealed()).toBe(false);
      expect(findMaskEl(manualId).classList.contains("kb-mask--peeking")).toBe(false);

      // 3) Scope "auto": lifts ONLY auto mask; manual mask & Board Focus stay active
      pillBtn.dispatch("click");
      expect(findMaskEl(autoId).classList.contains("kb-mask--peeking")).toBe(true);
      expect(findMaskEl(manualId).classList.contains("kb-mask--peeking")).toBe(false);
      expect(focusLayer.classList.contains("kb-focus-layer--visible")).toBe(true);

      // 4) Pause resets quickToggleRevealed and hides pill cleanly
      await controller.handlePopupMessage({ type: "KB_TOGGLE_TAB_ACTIVE" });
      expect(controller.isQuickToggleRevealed()).toBe(false);
      expect(pillBtn.style.display).toBe("none");

      // Resume -> pill visible again in Protected state
      await controller.handlePopupMessage({ type: "KB_TOGGLE_TAB_ACTIVE" });
      expect(pillBtn.style.display).toBe("inline-flex");
      expect(pillBtn.classList.contains("kb-eye-pill--revealed")).toBe(false);

      // 5) Route change resets quickToggleRevealed
      pillBtn.dispatch("click");
      expect(controller.isQuickToggleRevealed()).toBe(true);
      dom!.setHref("https://www.youtube.com/watch?v=stage4int02");
      triggerNav("start");
      expect(controller.isQuickToggleRevealed()).toBe(false);

      // 6) Dispose cleans up with 0 dangling timers
      controller.dispose();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("passes ghostRect into MaskLayer.setPopupHoverHighlight for hidden manual and muted auto masks", async () => {
      vi.useFakeTimers();
      const chessFrame = createChessSceneFrame();
      const { controller, container } = await setupPhase3Controller({
        getFrame: () => chessFrame,
      });

      vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);
      await controller.handleSelectionCommit({
        rect: { x: 0.72, y: 0.14, w: 0.2, h: 0.25 },
        scope: "video",
        role: "lines",
        style: "solid",
        solidVariant: "slate",
      });

      const autoId = controller.getRenderedMasks().find((m) => m.id.startsWith("auto:"))!.id;
      const manualId = controller.getRenderedMasks().find((m) => !m.id.startsWith("auto:"))!.id;
      const shadow = findShadowOverlayRoot(container)!;

      // Hide manual mask, then send KB_HIGHLIGHT_MASK -> renders .kb-mask-ghost!
      await controller.handlePopupMessage({
        type: "KB_TOGGLE_MASK_HIDDEN",
        maskId: manualId,
        scope: "session",
        hidden: true,
      });
      await controller.handlePopupMessage({ type: "KB_HIGHLIGHT_MASK", maskId: manualId });
      const ghost = shadow.querySelector(".kb-mask-ghost")!;
      expect(ghost).not.toBeNull();
      expect(ghost.style.display).toBe("block");

      // Mute auto mask, then send KB_HIGHLIGHT_MASK -> renders .kb-mask-ghost for auto mask!
      await controller.handlePopupMessage({
        type: "KB_TOGGLE_MASK_HIDDEN",
        maskId: autoId,
        scope: "auto",
        hidden: true,
      });
      await controller.handlePopupMessage({ type: "KB_HIGHLIGHT_MASK", maskId: autoId });
      expect(shadow.querySelector(".kb-mask-ghost")!.style.display).toBe("block");

      // Clear highlight -> hides ghost
      await controller.handlePopupMessage({ type: "KB_HIGHLIGHT_MASK", maskId: null });
      expect(shadow.querySelector(".kb-mask-ghost")!.style.display).toBe("none");

      controller.dispose();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("resets quickToggleRevealed on 0 targets, Selection/Board Pick, Clear, and layout CRUD, and suppresses Guess-the-Eval while already revealed by Eye Pill", async () => {
      vi.useFakeTimers();
      const chessFrame = createChessSceneFrame();
      const { controller, container } = await setupPhase3Controller({
        getFrame: () => chessFrame,
        settings: {
          quickToggleEnabled: true,
          quickToggleScope: "all",
          guessEvalEnabled: true,
          boardFocusEnabled: true,
          autoDetectEnabled: true,
        },
      });

      // Lock auto:t1 and Board Focus
      vi.advanceTimersByTime(FAST_CONFIRM_INTERVAL_MS);

      const shadow = findShadowOverlayRoot(container)!;
      const pillBtn = shadow.querySelector(".kb-eye-pill")!;
      const autoMask = controller.getRenderedMasks().find((m) => m.id.startsWith("auto:"))!;
      expect(autoMask).toBeDefined();

      // 1) Reveal via Eye Pill -> Guess-the-Eval MUST NOT open via hotkey OR mask click!
      pillBtn.dispatch("click");
      expect(controller.isQuickToggleRevealed()).toBe(true);
      expect(controller.resolveCurrentHotkeyAction()).toEqual({ kind: "none" });
      controller.triggerMaskClick(autoMask, { x: 40, y: 30, width: 12, height: 200 });
      expect(controller.isGuessPickerOpen()).toBe(false);

      // Hide again -> Guess-the-Eval works normally!
      pillBtn.dispatch("click");
      expect(controller.isQuickToggleRevealed()).toBe(false);
      expect(controller.resolveCurrentHotkeyAction()).toEqual({
        kind: "guess",
        maskId: autoMask.id,
      });

      // 2) Starting Selection Mode resets quickToggleRevealed cleanly (even if cancelled).
      pillBtn.dispatch("click");
      expect(controller.isQuickToggleRevealed()).toBe(true);
      await controller.handlePopupMessage({ type: "KB_START_SELECTION" });
      expect(controller.isQuickToggleRevealed()).toBe(false);
      await controller.handlePopupMessage({ type: "KB_CANCEL_SELECTION" });
      expect(controller.isQuickToggleRevealed()).toBe(false);

      // 3) Starting Board Pick resets quickToggleRevealed cleanly.
      pillBtn.dispatch("click");
      expect(controller.isQuickToggleRevealed()).toBe(true);
      await controller.handlePopupMessage({ type: "KB_START_BOARD_PICK", scope: "channel" });
      expect(controller.isQuickToggleRevealed()).toBe(false);
      await controller.handlePopupMessage({ type: "KB_CANCEL_SELECTION" });

      // 4) Add a manual channel mask (m1) and test Layout Create / Switch / Delete reset.
      await controller.handleSelectionCommit({
        rect: { x: 0.72, y: 0.14, w: 0.2, h: 0.25 },
        scope: "channel",
        role: "lines",
        style: "solid",
        solidVariant: "slate",
      });
      // Also verify compact mask IDs m1..m8
      expect(controller.getMaskState().getActiveVariant()?.masks[0]?.id).toBe("m1");

      pillBtn.dispatch("click");
      expect(controller.isQuickToggleRevealed()).toBe(true);
      await controller.handlePopupMessage({ type: "KB_CREATE_LAYOUT", name: "Studio" });
      expect(controller.isQuickToggleRevealed()).toBe(false);

      pillBtn.dispatch("click");
      expect(controller.isQuickToggleRevealed()).toBe(true);
      await controller.handlePopupMessage({ type: "KB_SWITCH_LAYOUT", variantId: "v1" });
      expect(controller.isQuickToggleRevealed()).toBe(false);

      pillBtn.dispatch("click");
      expect(controller.isQuickToggleRevealed()).toBe(true);
      await controller.handlePopupMessage({ type: "KB_DELETE_LAYOUT", variantId: "v2" });
      expect(controller.isQuickToggleRevealed()).toBe(false);

      // 5) Clear resets quickToggleRevealed cleanly.
      pillBtn.dispatch("click");
      expect(controller.isQuickToggleRevealed()).toBe(true);
      await controller.handlePopupMessage({ type: "KB_CLEAR_CHANNEL_MASKS" });
      expect(controller.isQuickToggleRevealed()).toBe(false);

      // 6) 0-target reset: scope "custom" + reveal -> delete last custom mask -> resets quickToggleRevealed
      //    so adding a new custom mask starts PROTECTED (not leaked!).
      await controller.handlePopupMessage({
        type: "KB_UPDATE_SETTINGS",
        patch: { quickToggleScope: "custom" },
      });
      await controller.handleSelectionCommit({
        rect: { x: 0.72, y: 0.14, w: 0.2, h: 0.25 },
        scope: "video",
        role: "lines",
        style: "solid",
        solidVariant: "slate",
      });
      const customMaskId = controller.getRenderedMasks().find((m) => !m.id.startsWith("auto:"))!.id;
      pillBtn.dispatch("click");
      expect(controller.isQuickToggleRevealed()).toBe(true);

      await controller.handlePopupMessage({
        type: "KB_DELETE_MASK",
        maskId: customMaskId,
        scope: "session",
      });
      expect(controller.isQuickToggleRevealed()).toBe(false);

      await controller.handleSelectionCommit({
        rect: { x: 0.72, y: 0.14, w: 0.2, h: 0.25 },
        scope: "video",
        role: "lines",
        style: "solid",
        solidVariant: "slate",
      });
      const nextCustomId = controller.getRenderedMasks().find((m) => !m.id.startsWith("auto:"))!.id;
      const nextCustomEl = shadow
        .querySelectorAll(".kb-mask")
        .find((el) => el.dataset.maskId === nextCustomId)!;
      expect(controller.isQuickToggleRevealed()).toBe(false);
      expect(nextCustomEl.classList.contains("kb-mask--peeking")).toBe(false);

      controller.dispose();
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
