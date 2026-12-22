/**
 * Stage 3 (v1.1.0) Board Focus Mode, Custom Mask Color, Peek Coordination & Board Pick tests.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type BoardProximityMaskCandidate,
  resolveHotkeyPeekAction,
} from "../src/core/geometry/board-proximity.js";
import { DEFAULT_SOLID_COLORS } from "../src/core/presets/schema.js";
import type { MaskDefinition, NormalizedRect, PixelRect } from "../src/core/types.js";
import { FocusMaskLayer } from "../src/ui/overlay/focus-mask.js";
import { MaskLayer } from "../src/ui/overlay/mask-layer.js";
import { PeekController } from "../src/ui/overlay/peek-controller.js";
import { SelectionTool } from "../src/ui/overlay/selection-tool.js";
import { ShadowOverlayHost } from "../src/ui/overlay/shadow-host.js";
import {
  FakeElement,
  type InstalledMockDom,
  installMockDom,
} from "./helpers/mock-dom.js";

function parsePx(value: string | undefined): number {
  return Number.parseFloat((value ?? "0").replace("px", ""));
}

interface BoxRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function readBox(el: FakeElement): BoxRect {
  return {
    x: parsePx(el.style.left),
    y: parsePx(el.style.top),
    w: parsePx(el.style.width),
    h: parsePx(el.style.height),
  };
}

function intersectionArea(a: BoxRect, b: BoxRect): number {
  const xOverlap = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const yOverlap = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return xOverlap * yOverlap;
}

describe("v1.1.0 Stage 3: Board Focus Mode, Custom Colors, Peek & Board Pick", () => {
  let dom: InstalledMockDom | null = null;

  afterEach(() => {
    dom?.restore();
    dom = null;
    vi.useRealTimers();
  });

  describe("ShadowOverlayHost & FocusMaskLayer", () => {
    it("mounts focusContainer before maskContainer in Shadow DOM and hides both on Pause setVisible(false)", () => {
      dom = installMockDom();
      const host = new ShadowOverlayHost();
      const parent = new FakeElement("DIV");
      host.mount(parent as unknown as HTMLElement);

      const shadow = host.shadowRoot as unknown as FakeElement;
      const focusEl = host.focusContainer as unknown as FakeElement;
      const maskEl = host.maskContainer as unknown as FakeElement;

      expect(focusEl.classList.contains("kb-layer")).toBe(true);
      expect(focusEl.classList.contains("kb-focus-host")).toBe(true);

      const focusIdx = shadow.children.indexOf(focusEl);
      const maskIdx = shadow.children.indexOf(maskEl);
      expect(focusIdx).toBeGreaterThanOrEqual(0);
      expect(maskIdx).toBeGreaterThan(focusIdx);

      const styleEl = shadow.children.find((c) => c.tagName === "STYLE");
      expect(styleEl?.textContent).toContain(".kb-focus-layer");
      expect(styleEl?.textContent).toContain(".kb-focus-frosted-backdrop");
      expect(styleEl?.textContent).toContain("prefers-reduced-motion: reduce");
      expect((host.hostElement as unknown as FakeElement).style.zIndex).toBe("26");
      host.setElevated(true);
      expect((host.hostElement as unknown as FakeElement).style.zIndex).toBe("100");
      host.setElevated(false);
      expect((host.hostElement as unknown as FakeElement).style.zIndex).toBe("26");

      // Pause hides the entire Shadow DOM host, hiding focusContainer + maskContainer together.
      host.setVisible(false);
      expect(host.isVisible()).toBe(false);
      expect((host.hostElement as unknown as FakeElement).style.display).toBe("none");

      host.setVisible(true);
      expect(host.isVisible()).toBe(true);
      expect((host.hostElement as unknown as FakeElement).style.display).toBe("block");
    });

    it("renders 4 non-overlapping click-through panels framing boardRect inside exact and letterboxed contentRects", () => {
      dom = installMockDom();
      const host = new ShadowOverlayHost();
      const focusLayer = new FocusMaskLayer(host.focusContainer);

      const contentRect: PixelRect = { x: 100, y: 50, width: 600, height: 350 };
      const boardRect: NormalizedRect = { x: 0.1, y: 0.1, w: 0.5, h: 0.8 };

      focusLayer.setConfig({ enabled: true, style: "solid", color: "#12151c" });
      focusLayer.updateContentRect(contentRect);
      focusLayer.setBoardRect(boardRect);

      expect(focusLayer.isActive()).toBe(true);
      expect(focusLayer.isVisible()).toBe(true);

      const focusHost = host.focusContainer as unknown as FakeElement;
      const root = focusHost.querySelector(".kb-focus-layer")!;
      expect(root).not.toBeNull();
      expect(root.classList.contains("kb-focus-layer--visible")).toBe(true);
      expect(root.style.pointerEvents).toBe("none");
      expect(root.style.display).toBe("block");

      const panels = root.querySelectorAll(".kb-focus-panel");
      expect(panels).toHaveLength(4);

      const bySide = new Map<string, FakeElement>();
      for (const panel of panels) {
        expect(panel.style.pointerEvents).toBe("none");
        expect(panel.style.display).toBe("block");
        const side = panel.getAttribute("data-focus-panel");
        expect(side).toBe(panel.dataset.focusPanel);
        bySide.set(side!, panel);
      }

      const topBox = readBox(bySide.get("top")!);
      const bottomBox = readBox(bySide.get("bottom")!);
      const leftBox = readBox(bySide.get("left")!);
      const rightBox = readBox(bySide.get("right")!);

      // Projected board cutout: x=100+60=160, y=50+35=85, w=300, h=280 (right=460, bottom=365)
      expect(topBox).toEqual({ x: 100, y: 50, w: 600, h: 35 });
      expect(bottomBox).toEqual({ x: 100, y: 365, w: 600, h: 35 });
      expect(leftBox).toEqual({ x: 100, y: 85, w: 60, h: 280 });
      expect(rightBox).toEqual({ x: 460, y: 85, w: 240, h: 280 });

      const frameEl = root.querySelector(".kb-focus-frame")!;
      expect(frameEl).not.toBeNull();
      expect(frameEl.style.pointerEvents).toBe("none");
      expect(frameEl.style.display).toBe("block");
      expect(readBox(frameEl)).toEqual({ x: 160, y: 85, w: 300, h: 280 });

      // Strictly zero pairwise overlap across all 4 panels (prevents double-darkening in frosted mode).
      const panelBoxes = [topBox, bottomBox, leftBox, rightBox];
      for (let i = 0; i < panelBoxes.length; i++) {
        for (let j = i + 1; j < panelBoxes.length; j++) {
          expect(intersectionArea(panelBoxes[i]!, panelBoxes[j]!)).toBe(0);
        }
        // Strictly within contentRect bounds.
        const p = panelBoxes[i]!;
        expect(p.x).toBeGreaterThanOrEqual(contentRect.x);
        expect(p.y).toBeGreaterThanOrEqual(contentRect.y);
        expect(p.x + p.w).toBeLessThanOrEqual(contentRect.x + contentRect.width);
        expect(p.y + p.h).toBeLessThanOrEqual(contentRect.y + contentRect.height);
      }

      // Union of 4 panels + board cutout equals full contentRect area.
      const totalPanelArea = panelBoxes.reduce((sum, p) => sum + p.w * p.h, 0);
      const boardArea = 300 * 280;
      expect(totalPanelArea + boardArea).toBeCloseTo(contentRect.width * contentRect.height, 4);

      // Exact-fit contentRect (0, 0, 800, 450) updates positions cleanly.
      focusLayer.updateContentRect({ x: 0, y: 0, width: 800, height: 450 });
      expect(readBox(bySide.get("top")!)).toEqual({ x: 0, y: 0, w: 800, h: 45 });
      expect(readBox(bySide.get("bottom")!)).toEqual({ x: 0, y: 405, w: 800, h: 45 });
      expect(readBox(bySide.get("left")!)).toEqual({ x: 0, y: 45, w: 80, h: 360 });
      expect(readBox(bySide.get("right")!)).toEqual({ x: 480, y: 45, w: 320, h: 360 });

      focusLayer.dispose();
    });

    it("applies solid opaque hex (with fallback) on 4 panels vs unified CSS-masked frosted backdrop cleanly", () => {
      dom = installMockDom();
      const host = new ShadowOverlayHost();
      const focusLayer = new FocusMaskLayer(host.focusContainer);

      focusLayer.updateContentRect({ x: 0.4, y: 0.2, width: 800.4, height: 450.2 });
      focusLayer.setBoardRect({ x: 0.1, y: 0.1, w: 0.5, h: 0.8 });

      const root = (host.focusContainer as unknown as FakeElement).querySelector(".kb-focus-layer")!;
      const panels = root.querySelectorAll(".kb-focus-panel");
      const frostedBackdrop = root.querySelector(".kb-focus-frosted-backdrop")!;
      expect(frostedBackdrop).not.toBeNull();

      // Solid default fallback when invalid hex provided
      focusLayer.setConfig({ enabled: true, style: "solid", color: "rgba(0,0,0,0.5)" });
      expect(frostedBackdrop.style.display).toBe("none");
      for (const panel of panels) {
        expect(panel.style.display).toBe("block");
        expect(panel.style.backgroundColor).toBe("#12151c");
      }

      // Solid custom hex (trimmed and lowercased)
      focusLayer.setConfig({ enabled: true, style: "solid", color: " #1A2B3C " });
      expect(frostedBackdrop.style.display).toBe("none");
      for (const panel of panels) {
        expect(panel.style.display).toBe("block");
        expect(panel.style.backgroundColor).toBe("#1a2b3c");
      }

      // Frosted mode hides 4 panels and renders unified integer-rounded frosted backdrop with cutout mask
      focusLayer.setConfig({ enabled: true, style: "frosted", color: "#1a2b3c" });
      for (const panel of panels) {
        expect(panel.style.display).toBe("none");
        expect(panel.style.backgroundColor).toBe("");
      }
      expect(frostedBackdrop.style.display).toBe("block");
      expect(frostedBackdrop.style.pointerEvents).toBe("none");
      expect(frostedBackdrop.style.left).toBe("0px");
      expect(frostedBackdrop.style.top).toBe("0px");
      expect(frostedBackdrop.style.width).toBe("801px");
      expect(frostedBackdrop.style.height).toBe("450px");
      expect(frostedBackdrop.style.maskPosition).toBe("0 0, 80px 45px");
      expect(frostedBackdrop.style.maskSize).toBe("100% 100%, 401px 360px");

      // Switching back to solid hides frosted backdrop and restores 4 solid panels
      focusLayer.setConfig({ enabled: true, style: "solid", color: "#000000" });
      expect(frostedBackdrop.style.display).toBe("none");
      expect(frostedBackdrop.style.maskPosition).toBe("");
      expect(frostedBackdrop.style.maskSize).toBe("");
      for (const panel of panels) {
        expect(panel.style.display).toBe("block");
        expect(panel.style.backgroundColor).toBe("#000000");
      }

      focusLayer.dispose();
    });

    it("fades out immediately on scene-cut boardRect=null without full-screen blackout, supports suppression/peeking, and cleans up timers on dispose", () => {
      vi.useFakeTimers();
      dom = installMockDom();
      const host = new ShadowOverlayHost();
      const focusLayer = new FocusMaskLayer(host.focusContainer);

      focusLayer.setConfig({ enabled: true, style: "solid", color: "#12151c" });
      focusLayer.updateContentRect({ x: 0, y: 0, width: 800, height: 450 });
      focusLayer.setBoardRect({ x: 0.1, y: 0.1, w: 0.5, h: 0.8 });

      const root = (host.focusContainer as unknown as FakeElement).querySelector(".kb-focus-layer")!;
      const topPanel = root.querySelectorAll(".kb-focus-panel")[0]!;
      expect(topPanel.style.height).toBe("45px");

      // Scene cut: boardRect becomes null -> immediately removes visible class (opacity: 0), keeps previous cutout boxes during fade.
      focusLayer.setBoardRect(null);
      expect(focusLayer.isActive()).toBe(false);
      expect(focusLayer.isVisible()).toBe(false);
      expect(root.classList.contains("kb-focus-layer--visible")).toBe(false);
      expect(topPanel.style.height).toBe("45px"); // Never expands to full screen!
      expect(root.style.display).toBe("block");

      // After 200ms fade timeout, root and panels switch to display: none.
      vi.advanceTimersByTime(200);
      expect(root.style.display).toBe("none");
      expect(topPanel.style.display).toBe("none");

      // Cut back to board -> shows immediately.
      focusLayer.setBoardRect({ x: 0.1, y: 0.1, w: 0.5, h: 0.8 });
      expect(focusLayer.isVisible()).toBe(true);
      expect(root.classList.contains("kb-focus-layer--visible")).toBe(true);
      expect(root.style.display).toBe("block");

      // Suppression (SelectionTool active): isActive stays true, isVisible false, cancels hide timer if un-suppressed before 200ms.
      focusLayer.setSuppressed(true);
      expect(focusLayer.isActive()).toBe(true);
      expect(focusLayer.isVisible()).toBe(false);
      expect(root.classList.contains("kb-focus-layer--visible")).toBe(false);

      vi.advanceTimersByTime(100);
      focusLayer.setSuppressed(false);
      expect(focusLayer.isVisible()).toBe(true);
      expect(root.classList.contains("kb-focus-layer--visible")).toBe(true);

      // Even after another 200ms, the canceled hide timer MUST NOT hide the re-shown layer!
      vi.advanceTimersByTime(250);
      expect(root.style.display).toBe("block");
      expect(root.classList.contains("kb-focus-layer--visible")).toBe(true);

      // Peeking hides and restores cleanly.
      focusLayer.setPeeking(true);
      expect(focusLayer.isActive()).toBe(true);
      expect(focusLayer.isVisible()).toBe(false);
      expect(root.classList.contains("kb-focus-layer--visible")).toBe(false);
      vi.advanceTimersByTime(200);
      expect(root.style.display).toBe("none");

      focusLayer.setPeeking(false);
      expect(focusLayer.isVisible()).toBe(true);
      expect(root.style.display).toBe("block");

      // Immediate hide when contentRect becomes null.
      focusLayer.updateContentRect(null);
      expect(focusLayer.isActive()).toBe(false);
      expect(root.style.display).toBe("none");

      // Re-activate, start fade, then dispose before timer fires: clean removal & 0 dangling timers.
      focusLayer.updateContentRect({ x: 0, y: 0, width: 800, height: 450 });
      focusLayer.setBoardRect(null);
      focusLayer.dispose();
      expect(vi.getTimerCount()).toBe(0);
      expect((host.focusContainer as unknown as FakeElement).children).toHaveLength(0);
    });
  });

  describe("MaskLayer custom color rendering", () => {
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

    it("renders valid #RRGGBB customColor, busts fill cache on change/clear, and rejects invalid/alpha hex", () => {
      dom = installMockDom();
      const host = new ShadowOverlayHost();
      const layer = new MaskLayer(host.maskContainer, { onMaskClick: () => {} });
      layer.updateContentRect({ x: 0, y: 0, width: 800, height: 450 });

      // 1. Valid customColor (trimmed & normalized to lowercase)
      layer.setMasks([createMask({ customColor: " #2A4F6E " })]);
      layer.refreshFills(() => null, false);
      const maskEl = (host.maskContainer as unknown as FakeElement).querySelector(".kb-mask")!;
      expect(maskEl.style.backgroundColor).toBe("#2a4f6e");

      // 2. Updating customColor busts fill cache even with forceResample=false
      layer.setMasks([createMask({ customColor: "#0e1117" })]);
      layer.refreshFills(() => null, false);
      expect(maskEl.style.backgroundColor).toBe("#0e1117");

      // 3. Clearing customColor busts fill cache back to solidVariant ("slate" -> #1e222a)
      layer.setMasks([createMask({ customColor: undefined, solidVariant: "slate" })]);
      layer.refreshFills(() => null, false);
      expect(maskEl.style.backgroundColor).toBe(DEFAULT_SOLID_COLORS.slate);

      // 4. Rejects 3-digit hex, 8-digit alpha hex, CSS names, and rgb()
      for (const invalid of ["#fff", "#12345680", "#1234", "red", "rgb(10, 20, 30)"]) {
        layer.setMasks([createMask({ customColor: invalid, solidVariant: "black" })]);
        layer.refreshFills(() => null, false);
        expect(maskEl.style.backgroundColor).toBe(DEFAULT_SOLID_COLORS.black);
      }

      // 5. Non-eval blur mask ignores customColor
      layer.setMasks([
        createMask({ role: "lines", style: "blur", customColor: "#ff0000" }),
      ]);
      layer.refreshFills(() => null, false);
      expect(maskEl.classList.contains("kb-mask--blur")).toBe(true);
      expect(maskEl.style.backgroundColor).toBe("");

      layer.dispose();
    });
  });

  describe("board-proximity.ts & PeekController Board Focus coordination", () => {
    const evalMask: BoardProximityMaskCandidate = {
      id: "e1",
      role: "eval",
      rect: { x: 0.04, y: 0.1, w: 0.02, h: 0.8 },
      boardSide: "right",
    };
    const linesMask: BoardProximityMaskCandidate = {
      id: "l1",
      role: "lines",
      rect: { x: 0.7, y: 0.1, w: 0.25, h: 0.2 },
    };

    function dispatchKey(type: "keydown" | "keyup", key = "e", code = "KeyE"): void {
      dom!.dispatchWindowEvent(type, {
        key,
        code,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
        shiftKey: false,
        isComposing: false,
        target: dom!.body,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
      });
    }

    it("resolves Board Focus peek rules cleanly in pure resolveHotkeyPeekAction", () => {
      // Board Focus active + Guess OFF -> peeks ALL masks (eval + lines) AND fades Board Focus.
      expect(
        resolveHotkeyPeekAction([evalMask, linesMask], null, 16 / 9, {
          guessEvalEnabled: false,
          peekHoveredBoardOnly: true,
          boardFocusActive: true,
        }),
      ).toEqual({ kind: "peek", maskIds: ["e1", "l1"], peekBoardFocus: true });

      // Board Focus active + 0 masks -> still fades Board Focus (works on eval-bar-less streams).
      expect(
        resolveHotkeyPeekAction([], null, 16 / 9, {
          guessEvalEnabled: true,
          peekHoveredBoardOnly: true,
          boardFocusActive: true,
        }),
      ).toEqual({ kind: "peek", maskIds: [], peekBoardFocus: true });

      // Board Focus active + Guess ON + eval mask -> opens Guess Picker FIRST.
      expect(
        resolveHotkeyPeekAction([evalMask, linesMask], null, 16 / 9, {
          guessEvalEnabled: true,
          peekHoveredBoardOnly: true,
          boardFocusActive: true,
        }),
      ).toEqual({ kind: "guess", maskId: "e1" });

      // Board Focus inactive -> existing eval-only behavior untouched (no peekBoardFocus field).
      expect(
        resolveHotkeyPeekAction([evalMask, linesMask], null, 16 / 9, {
          guessEvalEnabled: false,
          peekHoveredBoardOnly: true,
          boardFocusActive: false,
        }),
      ).toEqual({ kind: "peek", maskIds: ["e1"] });
    });

    it("coordinates hold-E for masks + Board Focus (including 0-mask case) and Guess-first timed reveal", () => {
      vi.useFakeTimers();
      dom = installMockDom();

      const host = new ShadowOverlayHost();
      const focusLayer = new FocusMaskLayer(host.focusContainer);
      focusLayer.setConfig({ enabled: true, style: "solid", color: "#12151c" });
      focusLayer.updateContentRect({ x: 0, y: 0, width: 800, height: 450 });
      focusLayer.setBoardRect({ x: 0.1, y: 0.1, w: 0.5, h: 0.8 });

      let guessEnabled = false;
      let candidates: BoardProximityMaskCandidate[] = [evalMask, linesMask];
      const peekSnapshots: string[][] = [];
      const focusChanges: boolean[] = [];
      const guessCalls: string[] = [];

      const peek = new PeekController({
        getPeekKey: () => "e",
        getPeekDurationMs: () => 3000,
        getHoverPeekEnabled: () => false,
        getHoverPeekDelayMs: () => 300,
        isEligible: () => true,
        resolveHotkeyAction: () =>
          resolveHotkeyPeekAction(candidates, null, 16 / 9, {
            guessEvalEnabled: guessEnabled,
            peekHoveredBoardOnly: true,
            boardFocusActive: focusLayer.isActive(),
          }),
        onGuessHotkey: (maskId) => {
          guessCalls.push(maskId);
        },
        onPeekStateChange: (ids) => {
          peekSnapshots.push(Array.from(ids));
        },
        onFocusPeekChange: (peeking) => {
          focusChanges.push(peeking);
          focusLayer.setPeeking(peeking);
        },
      });

      // 1. Hold E with Board Focus active & Guess OFF -> peeks all masks AND fades Board Focus.
      dispatchKey("keydown");
      expect(peek.isMaskPeeking("e1")).toBe(true);
      expect(peek.isMaskPeeking("l1")).toBe(true);
      expect(peek.isFocusPeeking()).toBe(true);
      expect(focusLayer.isVisible()).toBe(false);
      expect(peekSnapshots.at(-1)).toEqual(["e1", "l1"]);
      expect(focusChanges).toEqual([true]);

      dispatchKey("keyup");
      expect(peek.isMaskPeeking("e1")).toBe(false);
      expect(peek.isFocusPeeking()).toBe(false);
      expect(focusLayer.isVisible()).toBe(true);
      expect(focusChanges).toEqual([true, false]);

      // 2. Hold E with Board Focus active & 0 masks -> still fades and restores Board Focus.
      candidates = [];
      dispatchKey("keydown");
      expect(peek.isFocusPeeking()).toBe(true);
      expect(focusLayer.isVisible()).toBe(false);
      dispatchKey("keyup");
      expect(peek.isFocusPeeking()).toBe(false);
      expect(focusLayer.isVisible()).toBe(true);

      // 3. Guess ON + eval mask: E triggers Guess FIRST without fading Board Focus yet.
      candidates = [evalMask, linesMask];
      guessEnabled = true;
      dispatchKey("keydown");
      expect(guessCalls).toEqual(["e1"]);
      expect(peek.isFocusPeeking()).toBe(false);
      expect(peek.isMaskPeeking("e1")).toBe(false);
      expect(focusLayer.isVisible()).toBe(true);
      dispatchKey("keyup");

      // After picking a guess, triggerTimedPeek(..., { peekBoardFocus: true }) fades BOTH and restores BOTH.
      peek.triggerTimedPeek("e1", 3000, { peekBoardFocus: true });
      expect(peek.isMaskPeeking("e1")).toBe(true);
      expect(peek.isFocusPeeking()).toBe(true);
      expect(focusLayer.isVisible()).toBe(false);

      vi.advanceTimersByTime(2999);
      expect(peek.isMaskPeeking("e1")).toBe(true);
      expect(peek.isFocusPeeking()).toBe(true);

      vi.advanceTimersByTime(1);
      expect(peek.isMaskPeeking("e1")).toBe(false);
      expect(peek.isFocusPeeking()).toBe(false);
      expect(focusLayer.isVisible()).toBe(true);

      // 4. triggerTimedFocusPeek + reset cleans up timers and restores state.
      peek.triggerTimedFocusPeek(2000);
      expect(peek.isFocusPeeking()).toBe(true);
      peek.reset();
      expect(peek.isFocusPeeking()).toBe(false);
      expect(focusLayer.isVisible()).toBe(true);

      peek.dispose();
      focusLayer.dispose();
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("SelectionTool manual board pick mode", () => {
    it("hides mask controls, shows exact board-pick hint, ignores single clicks/micro-drags, and commits dragged rect with scope", () => {
      dom = installMockDom();
      const host = new ShadowOverlayHost();
      const contentRect: PixelRect = { x: 100, y: 50, width: 600, height: 350 };
      const captureFrame = vi.fn(() => null);
      const onCommit = vi.fn();
      const onBoardCommit = vi.fn();
      const onCancel = vi.fn();

      const tool = new SelectionTool(host.selectionContainer, {
        getContentRect: () => contentRect,
        captureFrame,
        onCommit,
        onBoardCommit,
        onCancel,
      });

      tool.start({
        mode: "board",
        channelId: "@gothamchess",
        canvasDegraded: false,
      });

      expect(tool.isActive()).toBe(true);
      expect(tool.getMode()).toBe("board");

      const selectionHost = host.selectionContainer as unknown as FakeElement;
      const backdrop = selectionHost.querySelector(".kb-selection")!;
      const chip = selectionHost.querySelector(".kb-hud-chip")!;
      const hint = selectionHost.querySelector(".kb-hud-hint")!;
      const autoCropBtn = selectionHost.querySelector(".kb-hud-toggle-btn")!;
      const cancelBtn = selectionHost.querySelector(".kb-hud-cancel")!;
      const groups = selectionHost.querySelectorAll(".kb-hud-group");
      const roleGroup = groups.find((g) => g.getAttribute("aria-label") === "Mask role")!;
      const styleGroup = groups.find((g) => g.getAttribute("aria-label") === "Mask style")!;
      const scopeGroup = groups.find((g) => g.getAttribute("aria-label") === "Save scope")!;

      expect(roleGroup.hidden).toBe(true);
      expect(styleGroup.hidden).toBe(true);
      expect(autoCropBtn.hidden).toBe(true);
      expect(selectionHost.querySelector(".kb-hud-tag")).toBeNull();
      expect(scopeGroup.hidden).toBe(false);
      expect(chip.hidden).toBe(false);
      expect(chip.textContent).toBe("Board Focus");
      expect(cancelBtn.hidden).toBe(false);
      expect(hint.textContent).toBe("Drag across a board · Esc to cancel");

      // Entering board mode captures at most 1 frame; idle hover must NOT capture extra frames.
      expect(captureFrame).toHaveBeenCalledTimes(1);
      backdrop.dispatch("pointermove", { button: 0, pointerId: 1, clientX: 250, clientY: 200 });
      expect(captureFrame).toHaveBeenCalledTimes(1);

      // Single click without detected boards must NOT commit.
      backdrop.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: 250, clientY: 200 });
      backdrop.dispatch("pointerup", { button: 0, pointerId: 1, clientX: 251, clientY: 201 });
      expect(captureFrame).toHaveBeenCalledTimes(1);
      expect(onCommit).not.toHaveBeenCalled();
      expect(onBoardCommit).not.toHaveBeenCalled();
      expect(tool.isActive()).toBe(true);

      // Tiny micro-drag (< 0.04 normalized width/height) is rejected with helpful hint.
      backdrop.dispatch("pointerdown", { button: 0, pointerId: 2, clientX: 250, clientY: 200 });
      backdrop.dispatch("pointermove", { button: 0, pointerId: 2, clientX: 262, clientY: 210 });
      backdrop.dispatch("pointerup", { button: 0, pointerId: 2, clientX: 262, clientY: 210 });
      expect(onBoardCommit).not.toHaveBeenCalled();
      expect(tool.isActive()).toBe(true);

      // Valid freeform drag (spanning outside left letterbox edge -> clamped cleanly to contentRect).
      backdrop.dispatch("pointerdown", { button: 0, pointerId: 3, clientX: 50, clientY: 85 });
      backdrop.dispatch("pointermove", { button: 0, pointerId: 3, clientX: 400, clientY: 365 });
      backdrop.dispatch("pointerup", { button: 0, pointerId: 3, clientX: 400, clientY: 365 });

      expect(captureFrame).toHaveBeenCalledTimes(1);
      expect(onCommit).not.toHaveBeenCalled();
      expect(tool.isActive()).toBe(false);
      expect(onBoardCommit).toHaveBeenCalledTimes(1);
      expect(onBoardCommit).toHaveBeenCalledWith(
        { x: 0, y: 0.1, w: 0.5, h: 0.8 },
        "channel",
      );

      // Starting board mode with forceVideoScope commits with "video" scope and preserves hint when canvasDegraded.
      tool.start({
        mode: "board",
        channelId: null,
        canvasDegraded: true,
        forceVideoScope: true,
      });
      expect(captureFrame).toHaveBeenCalledTimes(1);
      expect(hint.textContent).toBe("Drag across a board · Esc to cancel");

      backdrop.dispatch("pointerdown", { button: 0, pointerId: 4, clientX: 160, clientY: 85 });
      backdrop.dispatch("pointermove", { button: 0, pointerId: 4, clientX: 460, clientY: 365 });
      backdrop.dispatch("pointerup", { button: 0, pointerId: 4, clientX: 460, clientY: 365 });

      expect(onBoardCommit).toHaveBeenCalledTimes(2);
      expect(onBoardCommit).toHaveBeenLastCalledWith(
        { x: 0.1, y: 0.1, w: 0.5, h: 0.8 },
        "video",
      );

      // Starting normal "mask" mode afterward restores all mask controls cleanly.
      tool.start({
        channelId: "@gothamchess",
        canvasDegraded: false,
      });
      expect(tool.getMode()).toBe("mask");
      expect(roleGroup.hidden).toBe(false);
      expect(styleGroup.hidden).toBe(false);
      expect(autoCropBtn.hidden).toBe(false);
      expect(hint.textContent).toBe("Drag to draw a mask · Esc to cancel");

      tool.dispose();
    });
  });
});
