/**
 * Unit tests for v1.0.1 UX & logic fixes:
 * 1. AUTO masks omit Redraw in Popup & controller rejects auto-mask redraw without duplicates.
 * 2. Manual drag draws the exact dragged box by default; opt-in Auto-crop HUD pill fits edges.
 * 3. Degraded (tainted / randomized) readback disables pixel-dependent controls without
 *    mutating storage.sync and gracefully falls back Guess-the-Eval peeks to plain peek.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { projectCssBoxToNormalizedRect } from "../src/core/geometry/content-rect.js";
import {
  DEFAULT_USER_SETTINGS,
  createCachedRoiKey,
  createChannelPresetKey,
} from "../src/core/presets/schema.js";
import { snapDragRectToEdges } from "../src/core/sampling/snap-expand.js";
import type {
  CanvasProbeStatus,
  ChannelPreset,
  MaskDefinition,
  PixelRect,
  UserSettings,
} from "../src/core/types.js";
import { PlayerController } from "../src/entry/player-controller.js";
import type { PlatformAdapter } from "../src/platforms/adapter.js";
import type { ExtensionApi, StorageAreaLike } from "../src/platforms/webext/api.js";
import type {
  ContentResponse,
  MaskSummary,
  PageStatus,
  PopupToContentMessage,
} from "../src/platforms/webext/messaging.js";
import { SETTINGS_STORAGE_KEY } from "../src/platforms/webext/storage.js";
import { type SelectionCommit, SelectionTool } from "../src/ui/overlay/selection-tool.js";
import { initPopupView } from "../src/ui/popup/popup-view.js";
import { createFrame, drawChessboard, drawEvalBar } from "./helpers/synthetic-chess.js";

type EventFn = (event: unknown) => void;

class FakeClassList {
  private set = new Set<string>();
  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t);
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
  }
  toggle(token: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.set.has(token)) {
        this.set.delete(token);
        return false;
      }
      this.set.add(token);
      return true;
    }
    if (force) {
      this.set.add(token);
      return true;
    }
    this.set.delete(token);
    return false;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
  setFromString(val: string): void {
    this.set = new Set(val.split(/\s+/).filter(Boolean));
  }
  toString(): string {
    return Array.from(this.set).join(" ");
  }
}

class FakeElement {
  tagName: string;
  id = "";
  type = "";
  name = "";
  value = "";
  href = "";
  title = "";
  hidden = false;
  disabled = false;
  checked = false;
  tabIndex = 0;
  clientWidth = 800;
  clientHeight = 450;
  offsetWidth = 240;
  offsetHeight = 34;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  classList = new FakeClassList();
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  shadowRoot: FakeElement | null = null;
  isConnected = true;
  private attrs = new Map<string, string>();
  private listeners = new Map<string, Set<EventFn>>();
  private _textContent = "";

  constructor(tagName: string, id = "") {
    this.tagName = tagName.toUpperCase();
    this.id = id;
  }

  get className(): string {
    return this.classList.toString();
  }
  set className(val: string) {
    this.classList.setFromString(val);
  }

  get textContent(): string {
    return this._textContent;
  }
  set textContent(val: string) {
    this._textContent = val;
    if (val === "") {
      this.children = [];
    }
  }

  appendChild(child: FakeElement): FakeElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  remove(): void {
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
      this.parentElement = null;
    }
  }

  contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    if (name === "id") this.id = value;
  }

  getAttribute(name: string): string | null {
    return this.attrs.has(name) ? (this.attrs.get(name) ?? null) : null;
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  addEventListener(type: string, fn: EventFn): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }

  removeEventListener(type: string, fn: EventFn): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatch(type: string, event: Record<string, unknown> = {}): void {
    const payload = {
      type,
      target: this,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      composedPath: () => this.buildPath(),
      ...event,
    };
    for (const fn of this.listeners.get(type) ?? []) {
      fn(payload);
    }
  }

  private buildPath(): FakeElement[] {
    const path: FakeElement[] = [];
    let cur: FakeElement | null = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentElement;
    }
    return path;
  }

  attachShadow(): FakeElement {
    this.shadowRoot = new FakeElement("SHADOW-ROOT");
    return this.shadowRoot;
  }

  getBoundingClientRect(): DOMRect {
    return {
      left: 0,
      top: 0,
      right: this.clientWidth,
      bottom: this.clientHeight,
      width: this.clientWidth,
      height: this.clientHeight,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect;
  }

  setPointerCapture(): void {}
  releasePointerCapture(): void {}
  getAnimations(): unknown[] {
    return [];
  }
  focus(): void {}

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (el: FakeElement): void => {
      for (const child of el.children) {
        if (matchesSimpleSelector(child, selector)) {
          out.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function matchesSimpleSelector(el: FakeElement, selector: string): boolean {
  if (selector.startsWith(".")) {
    return el.classList.contains(selector.slice(1));
  }
  const attrMatch = /^([a-z]+)\[name="([^"]+)"\]$/i.exec(selector);
  if (attrMatch) {
    return el.tagName === attrMatch[1]!.toUpperCase() && el.name === attrMatch[2];
  }
  return el.tagName === selector.toUpperCase();
}

interface InstalledMockDom {
  elementsById: Map<string, FakeElement>;
  body: FakeElement;
  restore: () => void;
}

function installMockDom(options: { withPopupIds?: boolean; href?: string } = {}): InstalledMockDom {
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = {
    document: g.document,
    window: g.window,
    Node: g.Node,
    Element: g.Element,
    HTMLElement: g.HTMLElement,
    HTMLVideoElement: g.HTMLVideoElement,
    ResizeObserver: g.ResizeObserver,
    MutationObserver: g.MutationObserver,
    browser: g.browser,
  };

  const elementsById = new Map<string, FakeElement>();
  const body = new FakeElement("BODY");
  const docListeners = new Map<string, Set<EventFn>>();
  const winListeners = new Map<string, Set<EventFn>>();

  if (options.withPopupIds) {
    const register = (tag: string, id: string, extra?: Partial<FakeElement>): FakeElement => {
      const el = new FakeElement(tag, id);
      if (extra) Object.assign(el, extra);
      elementsById.set(id, el);
      body.appendChild(el);
      return el;
    };

    register("span", "kb-status-dot");
    register("section", "kb-unsupported-card");
    register("button", "kb-unsupported-options");
    register("section", "kb-status-card");
    register("section", "kb-toggles-section");
    register("div", "kb-peek-hint");
    register("span", "kb-platform-tag");
    register("div", "kb-channel");
    register("div", "kb-summary");
    register("button", "kb-toggle-active");
    register("div", "kb-channel-rule-row");
    register("p", "kb-canvas-warning");
    register("section", "kb-masks-section");
    register("ul", "kb-mask-list");
    register("button", "kb-new-mask");
    register("button", "kb-copy-share");
    register("span", "kb-copy-feedback");
    register("button", "kb-clear-masks");
    register("label", "kb-autodetect-row");
    register("input", "kb-toggle-autodetect", { type: "checkbox" });
    register("label", "kb-guess-row");
    register("input", "kb-toggle-guess", { type: "checkbox" });
    register("input", "kb-toggle-streamer", { type: "checkbox" });
    register("label", "kb-yt-progress-row");
    register("input", "kb-toggle-yt-progress", { type: "checkbox" });
    register("kbd", "kb-peek-key-kbd");
    register("button", "kb-open-options");
    register("a", "kb-link-github");
    register("a", "kb-link-kofi");

    for (const val of ["auto", "allow", "block"]) {
      register("input", `kb-rule-${val}`, { type: "radio", name: "channel-rule", value: val });
    }
  }

  g.Node = FakeElement;
  g.Element = FakeElement;
  g.HTMLElement = FakeElement;
  g.HTMLVideoElement = FakeElement;
  g.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  g.MutationObserver = class {
    observe(): void {}
    disconnect(): void {}
  };

  g.document = {
    body,
    documentElement: body,
    visibilityState: "visible",
    hidden: false,
    activeElement: body,
    pictureInPictureElement: null,
    createElement(tag: string) {
      return new FakeElement(tag);
    },
    createElementNS(_ns: string, tag: string) {
      return new FakeElement(tag);
    },
    getElementById(id: string) {
      return elementsById.get(id) ?? null;
    },
    querySelectorAll(selector: string) {
      return body.querySelectorAll(selector);
    },
    addEventListener(type: string, fn: EventFn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: EventFn) {
      docListeners.get(type)?.delete(fn);
    },
  };

  g.window = {
    location: { href: options.href ?? "https://www.youtube.com/watch?v=abc12345678" },
    innerWidth: 1280,
    innerHeight: 720,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
    getComputedStyle: () => ({ objectFit: "contain" }),
    close: vi.fn(),
    open: vi.fn(),
    addEventListener(type: string, fn: EventFn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: EventFn) {
      winListeners.get(type)?.delete(fn);
    },
  };

  return {
    elementsById,
    body,
    restore: () => {
      g.document = saved.document;
      g.window = saved.window;
      g.Node = saved.Node;
      g.Element = saved.Element;
      g.HTMLElement = saved.HTMLElement;
      g.HTMLVideoElement = saved.HTMLVideoElement;
      g.ResizeObserver = saved.ResizeObserver;
      g.MutationObserver = saved.MutationObserver;
      g.browser = saved.browser;
    },
  };
}

function createMockStorageArea(store: Map<string, unknown>, onSet?: () => void): StorageAreaLike {
  return {
    async get(keys?: string | string[] | Record<string, unknown> | null) {
      if (keys === null || keys === undefined) return Object.fromEntries(store.entries());
      if (typeof keys === "string") {
        return store.has(keys) ? { [keys]: structuredClone(store.get(keys)) } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) if (store.has(k)) out[k] = structuredClone(store.get(k));
        return out;
      }
      const out: Record<string, unknown> = {};
      for (const [k, def] of Object.entries(keys)) {
        out[k] = store.has(k) ? structuredClone(store.get(k)) : def;
      }
      return out;
    },
    async set(items: Record<string, unknown>) {
      onSet?.();
      for (const [k, v] of Object.entries(items)) {
        store.set(k, structuredClone(v));
      }
    },
    async remove(keys: string | string[]) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) store.delete(k);
    },
  };
}

function buildSamplePageStatus(overrides: Partial<PageStatus> = {}): PageStatus {
  const settings: UserSettings = {
    ...DEFAULT_USER_SETTINGS,
    autoDetectEnabled: true,
    guessEvalEnabled: true,
    defaultMaskStyle: "sampled",
    ...(overrides.settings ?? {}),
  };
  return {
    state: "ready",
    platform: "youtube",
    isEmbed: false,
    channelId: "@gothamchess",
    channelDisplayName: "GothamChess",
    videoId: "abc12345678",
    videoTitle: "Chess Recap",
    twitchCategory: null,
    activationMode: settings.activationMode,
    activationReason: "smart_auto_matched",
    channelRule: null,
    tabOverride: null,
    matchReason: "keyword_title",
    masks: [],
    maskCount: 0,
    sessionMaskCount: 0,
    autoMaskCount: 0,
    autoDetectActive: true,
    autoDetectPhase: "locked",
    suppressedAutoCount: 0,
    storageNotice: null,
    selecting: false,
    canvasReadback: "ok",
    defaultMaskStyle: settings.defaultMaskStyle,
    defaultSolidVariant: settings.defaultSolidVariant,
    settings,
    shareCode: "KB1:testcode",
    ...overrides,
  };
}

describe("v1.0.1 UX & logic fixes", () => {
  let activeDom: InstalledMockDom | null = null;

  afterEach(() => {
    activeDom?.restore();
    activeDom = null;
  });

  describe("1. Popup AUTO mask rows & degraded readback controls", () => {
    it("omits Redraw button on AUTO mask rows while keeping Eye toggle and manual Redraw/Delete", async () => {
      activeDom = installMockDom({ withPopupIds: true });
      const syncStore = new Map<string, unknown>([
        [SETTINGS_STORAGE_KEY, { ...DEFAULT_USER_SETTINGS }],
      ]);
      const masks: MaskSummary[] = [
        { id: "auto:slot_1", role: "eval", style: "sampled", scope: "auto", hidden: false },
        { id: "m1_abc", role: "eval", style: "sampled", scope: "channel", hidden: false },
        { id: "m2_def", role: "lines", style: "blur", scope: "session", hidden: false },
      ];
      const status = buildSamplePageStatus({
        masks,
        maskCount: masks.length,
        autoMaskCount: 1,
        sessionMaskCount: 1,
      });

      const mockExt: ExtensionApi = {
        storage: {
          sync: createMockStorageArea(syncStore),
          local: createMockStorageArea(new Map()),
          onChanged: { addListener() {}, removeListener() {} },
        },
        runtime: {
          getURL: (p: string) => p,
          sendMessage: async () => undefined,
          onMessage: { addListener() {}, removeListener() {} },
        },
        tabs: {
          query: async () => [{ id: 1 }],
          sendMessage: async (): Promise<ContentResponse> => ({ ok: true, status }),
        },
      };
      (globalThis as unknown as { browser: ExtensionApi }).browser = mockExt;

      await initPopupView();

      const listEl = activeDom.elementsById.get("kb-mask-list")!;
      expect(listEl.children).toHaveLength(3);

      // Row 0: AUTO mask -> has Eye toggle, NO Redraw, NO Delete.
      const autoRow = listEl.children[0]!;
      expect(autoRow.querySelector(".kb-mask-badge--auto")).not.toBeNull();
      expect(autoRow.querySelector(".kb-mask-action--eye")).not.toBeNull();
      expect(autoRow.querySelector(".kb-mask-action--redraw")).toBeNull();
      expect(autoRow.querySelector(".kb-mask-action--del")).toBeNull();

      // Row 1 & Row 2: Manual masks -> keep Eye, Redraw, and Delete.
      const channelRow = listEl.children[1]!;
      expect(channelRow.querySelector(".kb-mask-action--eye")).not.toBeNull();
      expect(channelRow.querySelector(".kb-mask-action--redraw")).not.toBeNull();
      expect(channelRow.querySelector(".kb-mask-action--del")).not.toBeNull();

      const sessionRow = listEl.children[2]!;
      expect(sessionRow.querySelector(".kb-mask-action--redraw")).not.toBeNull();
      expect(sessionRow.querySelector(".kb-mask-action--del")).not.toBeNull();
    });

    it.each<CanvasProbeStatus>(["tainted", "randomized"])(
      "disables Auto-Detect, Guess the Eval, and Match style option when canvasReadback is %s without overwriting storage.sync",
      async (degradedState) => {
        activeDom = installMockDom({ withPopupIds: true });
        const savedSettings: UserSettings = {
          ...DEFAULT_USER_SETTINGS,
          autoDetectEnabled: true,
          guessEvalEnabled: true,
          defaultMaskStyle: "sampled",
          streamerMode: false,
          hideYoutubeProgressBar: false,
        };
        const syncStore = new Map<string, unknown>([[SETTINGS_STORAGE_KEY, savedSettings]]);
        const syncSetSpy = vi.fn();

        const masks: MaskSummary[] = [
          { id: "m1", role: "eval", style: "sampled", scope: "channel", hidden: false },
          { id: "m2", role: "lines", style: "blur", scope: "session", hidden: false },
        ];
        let currentTabStatus = buildSamplePageStatus({
          canvasReadback: degradedState,
          autoDetectActive: false,
          masks,
          maskCount: masks.length,
          sessionMaskCount: 1,
          settings: savedSettings,
        });

        const mockExt: ExtensionApi = {
          storage: {
            sync: createMockStorageArea(syncStore, syncSetSpy),
            local: createMockStorageArea(new Map()),
            onChanged: { addListener() {}, removeListener() {} },
          },
          runtime: {
            getURL: (p: string) => p,
            sendMessage: async () => undefined,
            onMessage: { addListener() {}, removeListener() {} },
          },
          tabs: {
            query: async () => [{ id: 1 }],
            sendMessage: async (): Promise<ContentResponse> => ({
              ok: true,
              status: currentTabStatus,
            }),
          },
        };
        (globalThis as unknown as { browser: ExtensionApi }).browser = mockExt;

        await initPopupView();

        const autoCheckbox = activeDom.elementsById.get("kb-toggle-autodetect")!;
        const autoRow = activeDom.elementsById.get("kb-autodetect-row")!;
        const guessCheckbox = activeDom.elementsById.get("kb-toggle-guess")!;
        const guessRow = activeDom.elementsById.get("kb-guess-row")!;
        const streamerCheckbox = activeDom.elementsById.get("kb-toggle-streamer")!;
        const ytProgressCheckbox = activeDom.elementsById.get("kb-toggle-yt-progress")!;
        const newMaskBtn = activeDom.elementsById.get("kb-new-mask")!;
        const copyShareBtn = activeDom.elementsById.get("kb-copy-share")!;
        const clearMasksBtn = activeDom.elementsById.get("kb-clear-masks")!;
        const listEl = activeDom.elementsById.get("kb-mask-list")!;

        // Auto-Detect & Guess the Eval are visually and functionally disabled with clear tooltips.
        expect(autoCheckbox.disabled).toBe(true);
        expect(autoRow.classList.contains("kb-toggle-cell--disabled")).toBe(true);
        expect(guessCheckbox.disabled).toBe(true);
        expect(guessRow.classList.contains("kb-toggle-cell--disabled")).toBe(true);
        if (degradedState === "tainted") {
          expect(autoRow.title).toContain("pixel readback blocked on this stream");
          expect(guessRow.title).toContain("pixel readback blocked on this stream");
        } else {
          expect(autoRow.title).toContain("browser privacy shield blocked pixel readback");
          expect(guessRow.title).toContain("browser privacy shield blocked pixel readback");
        }
        expect(autoRow.title).not.toContain("\u2014");
        expect(guessRow.title).not.toContain("\u2014");

        // Each mask row disables Match while allowing Slate, Black, and Blur (for Other role).
        const evalStyleSelect = listEl.children[0]!.querySelector(".kb-mask-select--style")!;
        const evalOptions = evalStyleSelect.children;
        expect(evalOptions.find((o) => o.value === "auto")?.disabled).toBe(true);
        expect(evalOptions.find((o) => o.value === "slate")?.disabled).toBe(false);
        expect(evalOptions.find((o) => o.value === "black")?.disabled).toBe(false);
        expect(evalOptions.find((o) => o.value === "blur")?.disabled).toBe(true);
        // Stored "sampled" displays as Slate fallback while degraded without overwriting storage.
        expect(evalStyleSelect.value).toBe("slate");

        const otherStyleSelect = listEl.children[1]!.querySelector(".kb-mask-select--style")!;
        expect(otherStyleSelect.children.find((o) => o.value === "auto")?.disabled).toBe(true);
        expect(otherStyleSelect.children.find((o) => o.value === "slate")?.disabled).toBe(false);
        expect(otherStyleSelect.children.find((o) => o.value === "black")?.disabled).toBe(false);
        expect(otherStyleSelect.children.find((o) => o.value === "blur")?.disabled).toBe(false);

        // Manual masking controls remain fully enabled.
        expect(newMaskBtn.disabled).toBe(false);
        expect(copyShareBtn.disabled).toBe(false);
        expect(clearMasksBtn.disabled).toBe(false);
        expect(streamerCheckbox.disabled).toBe(false);
        expect(ytProgressCheckbox.disabled).toBe(false);
        for (const id of ["kb-rule-auto", "kb-rule-allow", "kb-rule-block"]) {
          expect(activeDom.elementsById.get(id)!.disabled).toBe(false);
        }

        // CRITICAL: Persisted storage.sync preferences were NEVER overwritten!
        expect(syncSetSpy).not.toHaveBeenCalled();
        const persisted = syncStore.get(SETTINGS_STORAGE_KEY) as UserSettings;
        expect(persisted.autoDetectEnabled).toBe(true);
        expect(persisted.guessEvalEnabled).toBe(true);
        expect(persisted.defaultMaskStyle).toBe("sampled");

        // Switching to a readable tab restores all saved settings and enables Match untouched.
        currentTabStatus = buildSamplePageStatus({
          canvasReadback: "ok",
          autoDetectActive: true,
          masks,
          maskCount: masks.length,
          sessionMaskCount: 1,
          settings: persisted,
        });
        await initPopupView();
        expect(autoCheckbox.disabled).toBe(false);
        expect(autoCheckbox.checked).toBe(true);
        expect(guessCheckbox.disabled).toBe(false);
        expect(guessCheckbox.checked).toBe(true);
        const restoredEvalStyle = listEl.children[0]!.querySelector(".kb-mask-select--style")!;
        expect(restoredEvalStyle.children.find((o) => o.value === "auto")?.disabled).toBe(false);
        expect(restoredEvalStyle.value).toBe("auto");
      },
    );
  });

  describe("2. SelectionTool exact drag by default vs opt-in Auto-crop & degraded mode", () => {
    function runDragGesture(
      backdrop: FakeElement,
      start: { x: number; y: number },
      end: { x: number; y: number },
    ): void {
      backdrop.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: start.x, clientY: start.y });
      backdrop.dispatch("pointermove", { button: 0, pointerId: 1, clientX: end.x, clientY: end.y });
      backdrop.dispatch("pointerup", { button: 0, pointerId: 1, clientX: end.x, clientY: end.y });
    }

    it("draws the exact dragged rectangle by default and snaps only when Auto-crop is toggled on", () => {
      activeDom = installMockDom();
      const container = new FakeElement("DIV");
      const contentRect: PixelRect = { x: 0, y: 0, width: 640, height: 360 };
      const frame = createFrame(640, 360, [26, 28, 34]);
      drawChessboard(frame, {
        x: 108,
        y: 36,
        size: 288,
        lightSquare: [238, 238, 210],
        darkSquare: [118, 150, 86],
        withPieces: true,
      });
      drawEvalBar(frame, {
        x: 90,
        y: 36,
        width: 16,
        height: 288,
        topColor: [64, 61, 57],
        bottomColor: [245, 245, 245],
        splitFrac: 0.35,
      });

      const captureFrame = vi.fn(() => frame);
      const commits: SelectionCommit[] = [];
      const tool = new SelectionTool(container as unknown as HTMLDivElement, {
        getContentRect: () => contentRect,
        captureFrame,
        onCommit: (commit) => commits.push(commit),
        onCancel: () => {},
      });

      const backdrop = container.children[0]!;
      const autoCropBtn = backdrop.querySelector(".kb-hud-toggle-btn")!;
      const hintEl = backdrop.querySelector(".kb-hud-hint")!;

      // Drag a rough rectangle 4 px wider than the actual bar (86..110 vs bar 90..106).
      const dragStart = { x: 86, y: 32 };
      const dragEnd = { x: 110, y: 328 };
      const expectedExactRect = projectCssBoxToNormalizedRect(
        dragStart.x,
        dragStart.y,
        dragEnd.x,
        dragEnd.y,
        contentRect,
      )!;
      const expectedSnappedRect = snapDragRectToEdges(frame, expectedExactRect);
      expect(expectedSnappedRect).not.toEqual(expectedExactRect);

      // 1) Default drag (Auto-crop OFF): commits the exact dragged box without calling captureFrame.
      tool.start({
        channelId: "@gothamchess",
        canvasDegraded: false,
        role: "eval",
        style: "sampled",
      });
      expect(autoCropBtn.disabled).toBe(false);
      expect(autoCropBtn.getAttribute("aria-pressed")).toBe("false");
      expect(hintEl.textContent).toBe("Drag for exact box · Click to snap");

      runDragGesture(backdrop, dragStart, dragEnd);
      expect(commits).toHaveLength(1);
      expect(commits[0]!.rect).toEqual(expectedExactRect);
      expect(captureFrame).not.toHaveBeenCalled();

      // 2) Opt-in Auto-crop ON: fits the rough dragged box to the high-contrast bar edges.
      tool.start({
        channelId: "@gothamchess",
        canvasDegraded: false,
        role: "eval",
        style: "sampled",
      });
      autoCropBtn.dispatch("click");
      expect(autoCropBtn.getAttribute("aria-pressed")).toBe("true");

      runDragGesture(backdrop, dragStart, dragEnd);
      expect(commits).toHaveLength(2);
      expect(commits[1]!.rect).toEqual(expectedSnappedRect);
      expect(captureFrame).toHaveBeenCalledTimes(1);

      // 3) Single click continues to trigger Click-to-Snap when pixel readback is available.
      tool.start({
        channelId: "@gothamchess",
        canvasDegraded: false,
        role: "eval",
        style: "sampled",
      });
      const clickPt = { x: 98, y: 180 };
      backdrop.dispatch("pointerdown", { button: 0, pointerId: 2, clientX: clickPt.x, clientY: clickPt.y });
      backdrop.dispatch("pointerup", { button: 0, pointerId: 2, clientX: clickPt.x, clientY: clickPt.y });
      expect(commits).toHaveLength(3);
      expect(commits[2]!.rect.w).toBeGreaterThan(0.015);
      expect(commits[2]!.rect.w).toBeLessThan(0.05);
    });

    it("disables Auto-crop, Match style, and Click-to-Snap while degraded and keeps exact manual drag working", () => {
      activeDom = installMockDom();
      const container = new FakeElement("DIV");
      const contentRect: PixelRect = { x: 0, y: 0, width: 640, height: 360 };
      const captureFrame = vi.fn(() => null);
      const commits: SelectionCommit[] = [];

      const tool = new SelectionTool(container as unknown as HTMLDivElement, {
        getContentRect: () => contentRect,
        captureFrame,
        onCommit: (commit) => commits.push(commit),
        onCancel: () => {},
      });

      const backdrop = container.children[0]!;
      const autoCropBtn = backdrop.querySelector(".kb-hud-toggle-btn")!;
      const hintEl = backdrop.querySelector(".kb-hud-hint")!;
      const matchBtn = backdrop
        .querySelectorAll(".kb-hud-seg-btn")
        .find((b) => b.textContent === "Match")!;

      tool.start({
        channelId: "@gothamchess",
        canvasDegraded: true,
        role: "eval",
        style: "sampled",
      });

      expect(autoCropBtn.disabled).toBe(true);
      expect(autoCropBtn.getAttribute("aria-pressed")).toBe("false");
      expect(matchBtn.disabled).toBe(true);
      expect(hintEl.textContent).toBe("Drag to draw box (snap unavailable)");

      // Clicking Auto-crop while disabled does nothing.
      autoCropBtn.dispatch("click");
      expect(autoCropBtn.getAttribute("aria-pressed")).toBe("false");

      // Single click does not snap or call captureFrame.
      backdrop.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
      backdrop.dispatch("pointerup", { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
      expect(commits).toHaveLength(0);
      expect(captureFrame).not.toHaveBeenCalled();

      // Exact manual drag still works seamlessly and uses Slate fallback fill.
      runDragGesture(backdrop, { x: 80, y: 40 }, { x: 112, y: 320 });
      expect(commits).toHaveLength(1);
      expect(commits[0]!.rect).toEqual(projectCssBoxToNormalizedRect(80, 40, 112, 320, contentRect));
      expect(commits[0]!.style).toBe("solid");
      expect(commits[0]!.solidVariant).toBe("slate");
    });
  });

  describe("3. PlayerController auto-mask redraw guard & degraded Guess-the-Eval plain-peek fallback", () => {
    function createTestController(settingsOverrides: Partial<UserSettings> = {}) {
      activeDom = installMockDom({ href: "https://www.youtube.com/watch?v=testvid1234" });
      const syncStore = new Map<string, unknown>([
        [SETTINGS_STORAGE_KEY, { ...DEFAULT_USER_SETTINGS, ...settingsOverrides }],
      ]);
      const localStore = new Map<string, unknown>();
      const syncSetSpy = vi.fn();
      const localSetSpy = vi.fn();

      const mockExt: ExtensionApi = {
        storage: {
          sync: createMockStorageArea(syncStore, syncSetSpy),
          local: createMockStorageArea(localStore, localSetSpy),
          onChanged: { addListener() {}, removeListener() {} },
        },
        runtime: {
          getURL: (p: string) => p,
          sendMessage: async () => undefined,
          onMessage: { addListener() {}, removeListener() {} },
        },
      };
      (globalThis as unknown as { browser: ExtensionApi }).browser = mockExt;

      const video = new FakeElement("VIDEO");
      Object.assign(video, { readyState: 4, videoWidth: 1280, videoHeight: 720, paused: false });
      const container = new FakeElement("DIV");
      container.appendChild(video);
      activeDom.body.appendChild(container);

      const adapter: PlatformAdapter = {
        platform: "youtube",
        isEmbed: false,
        isExcludedUrl: () => false,
        getVideoId: () => "testvid1234",
        getChannelInfo: () => ({ channelId: "@gothamchess", displayName: "GothamChess" }),
        getPageMetadata: () => ({
          title: "Chess Game Recap",
          titleFromDom: true,
          twitchCategory: null,
          embedChannelHint: null,
        }),
        getVideoElement: () => video as unknown as HTMLVideoElement,
        getOverlayContainer: () => container as unknown as HTMLElement,
        observeNavigation: () => () => {},
      };

      const controller = new PlayerController(adapter);
      return { controller, syncStore, localStore, syncSetSpy, localSetSpy };
    }

    it("rejects redraw requests targeting AUTO masks without spawning duplicates and suppresses overlapping auto masks on new manual masks", async () => {
      const { controller } = createTestController({ autoDetectEnabled: true });
      const internal = controller as unknown as {
        currentVideoId: string | null;
        currentChannel: { channelId: string; displayName?: string } | null;
        activation: { active: boolean; dormant: boolean; reason: string; match: { matched: boolean; reason: string } };
        autoMasks: MaskDefinition[];
        sessionMasks: MaskDefinition[];
        selectionTool: { isActive: () => boolean };
        handlePopupMessage: (msg: PopupToContentMessage) => Promise<ContentResponse>;
        handleSelectionCommit: (commit: SelectionCommit) => Promise<void>;
        getRenderedMasks: () => MaskDefinition[];
      };

      internal.currentVideoId = "testvid1234";
      internal.currentChannel = { channelId: "@gothamchess", displayName: "GothamChess" };
      internal.activation = {
        active: true,
        dormant: false,
        reason: "smart_auto_match",
        match: { matched: true, reason: "title_keyword" },
      };
      const autoEvalMask: MaskDefinition = {
        id: "auto:slot_1",
        rect: { x: 0.14, y: 0.1, w: 0.025, h: 0.8 },
        role: "eval",
        style: "sampled",
        verificationMode: "verified",
      };
      internal.autoMasks = [autoEvalMask];

      // 1) Popup redraw message targeting AUTO mask is cleanly rejected.
      const res = await internal.handlePopupMessage({
        type: "KB_START_SELECTION",
        role: "eval",
        style: "sampled",
        replaceMaskId: "auto:slot_1",
        replaceScope: "auto",
      });
      expect(res.ok).toBe(false);
      expect(internal.selectionTool.isActive()).toBe(false);
      expect(internal.sessionMasks).toHaveLength(0);

      // 2) Even a direct selection commit carrying an auto mask ID is ignored without creating duplicates.
      await internal.handleSelectionCommit({
        rect: { x: 0.14, y: 0.1, w: 0.025, h: 0.8 },
        scope: "video",
        role: "eval",
        style: "solid",
        solidVariant: "slate",
        replaceMaskId: "auto:slot_1",
        replaceScope: "channel",
      });
      expect(internal.sessionMasks).toHaveLength(0);

      // 3) Adding a fresh manual mask via + Add Mask suppresses the overlapping AUTO mask cleanly.
      await internal.handleSelectionCommit({
        rect: { x: 0.14, y: 0.1, w: 0.025, h: 0.8 },
        scope: "video",
        role: "eval",
        style: "solid",
        solidVariant: "slate",
      });
      expect(internal.sessionMasks).toHaveLength(1);
      const rendered = internal.getRenderedMasks();
      expect(rendered).toHaveLength(1);
      expect(rendered[0]!.id).toBe(internal.sessionMasks[0]!.id);
    });

    it("falls back Guess-the-Eval hotkey and mask click to plain peek when pixel readback is degraded without changing saved settings", () => {
      const { controller, syncStore, syncSetSpy } = createTestController({
        guessEvalEnabled: true,
        autoDetectEnabled: true,
      });

      const internal = controller as unknown as {
        settings: UserSettings;
        probeCompleted: boolean;
        activation: { active: boolean; dormant: boolean; reason: string; match: { matched: boolean; reason: string } };
        sessionMasks: MaskDefinition[];
        frameSampler: { isDegraded: () => boolean };
        maskLayer: { setMasks: (masks: MaskDefinition[]) => void };
        guessPicker: { isOpen: () => boolean };
        peekController: { isMaskPeeking: (id: string) => boolean };
        resolveCurrentHotkeyAction: () => { kind: string; maskIds?: readonly string[]; maskId?: string };
        handleMaskClick: (mask: MaskDefinition, cssRect: PixelRect | null) => void;
      };

      internal.settings = {
        ...DEFAULT_USER_SETTINGS,
        guessEvalEnabled: true,
        autoDetectEnabled: true,
      };
      internal.probeCompleted = true;
      internal.activation = {
        active: true,
        dormant: false,
        reason: "always_on",
        match: { matched: true, reason: "always_on" },
      };

      const evalMask: MaskDefinition = {
        id: "m1",
        rect: { x: 0.14, y: 0.1, w: 0.025, h: 0.8 },
        role: "eval",
        style: "solid",
        solidVariant: "slate",
      };
      internal.sessionMasks = [evalMask];
      internal.maskLayer.setMasks([evalMask]);

      // Simulate degraded pixel readback (tainted / randomized).
      vi.spyOn(internal.frameSampler, "isDegraded").mockReturnValue(true);

      // Pressing E resolves plain peek instead of opening the 1-5 Guess picker.
      expect(internal.resolveCurrentHotkeyAction()).toEqual({
        kind: "peek",
        maskIds: ["m1"],
      });

      // Clicking the eval mask triggers plain timed peek instead of opening the Guess picker.
      internal.handleMaskClick(evalMask, { x: 100, y: 40, width: 20, height: 280 });
      expect(internal.guessPicker.isOpen()).toBe(false);
      expect(internal.peekController.isMaskPeeking("m1")).toBe(true);

      // Saved storage.sync preference remains untouched.
      expect(syncSetSpy).not.toHaveBeenCalled();
      expect((syncStore.get(SETTINGS_STORAGE_KEY) as UserSettings).guessEvalEnabled).toBe(true);
    });

    it("disables Clear in Popup when 0 manual masks exist even if AUTO masks are present", async () => {
      activeDom = installMockDom({ withPopupIds: true });
      const syncStore = new Map<string, unknown>([
        [SETTINGS_STORAGE_KEY, { ...DEFAULT_USER_SETTINGS }],
      ]);
      const autoOnlyMasks: MaskSummary[] = [
        { id: "auto:slot_1", role: "eval", style: "sampled", scope: "auto", hidden: false },
      ];
      let status = buildSamplePageStatus({
        masks: autoOnlyMasks,
        maskCount: 1,
        autoMaskCount: 1,
      });

      const mockExt: ExtensionApi = {
        storage: {
          sync: createMockStorageArea(syncStore),
          local: createMockStorageArea(new Map()),
          onChanged: { addListener() {}, removeListener() {} },
        },
        runtime: {
          getURL: (p: string) => p,
          sendMessage: async () => undefined,
          onMessage: { addListener() {}, removeListener() {} },
        },
        tabs: {
          query: async () => [{ id: 1 }],
          sendMessage: async (): Promise<ContentResponse> => ({ ok: true, status }),
        },
      };
      (globalThis as unknown as { browser: ExtensionApi }).browser = mockExt;

      await initPopupView();

      const clearBtn = activeDom.elementsById.get("kb-clear-masks")!;
      expect(clearBtn.hidden).toBe(false);
      expect(clearBtn.disabled).toBe(true);
      expect(clearBtn.title).toBe("No manual masks to clear");

      // Once a manual mask exists alongside AUTO, Clear becomes enabled.
      status = buildSamplePageStatus({
        masks: [
          { id: "m1", role: "lines", style: "blur", scope: "session", hidden: false },
          ...autoOnlyMasks,
        ],
        maskCount: 2,
        autoMaskCount: 1,
        sessionMaskCount: 1,
      });
      await initPopupView();
      expect(clearBtn.disabled).toBe(false);
      expect(clearBtn.title).toBe("Clear manual masks");
    });

    it("Clear removes manual masks only, preserves cached/AUTO masks, and triggers an immediate CV wake check", async () => {
      const { controller, syncStore, localStore } = createTestController({
        autoDetectEnabled: true,
        activationMode: "smart_auto",
      });

      const presetKey = createChannelPresetKey("youtube", "@gothamchess");
      const cacheKey = createCachedRoiKey("youtube", "@gothamchess");
      const channelPreset: ChannelPreset = {
        schemaVersion: 1,
        platform: "youtube",
        channelId: "@gothamchess",
        displayName: "GothamChess",
        updatedAt: 1700000000000,
        variants: [
          {
            id: "v1",
            name: "Manual",
            masks: [
              {
                id: "m_channel_eval",
                rect: { x: 0.14, y: 0.1, w: 0.025, h: 0.8 },
                role: "eval",
                style: "solid",
                solidVariant: "slate",
              },
            ],
          },
        ],
      };
      syncStore.set(presetKey, channelPreset);
      localStore.set(cacheKey, {
        schemaVersion: 1,
        platform: "youtube",
        channelId: "@gothamchess",
        rois: [
          {
            rect: { x: 0.14, y: 0.1, w: 0.025, h: 0.8 },
            boardSide: "right",
            lastVerifiedAt: 1700000000000,
          },
        ],
        lastAccessedAt: 1700000000000,
      });

      const internal = controller as unknown as {
        currentVideoId: string | null;
        currentChannel: { channelId: string; displayName?: string } | null;
        currentMetadata: { title: string | null; titleFromDom: boolean; twitchCategory: string | null; embedChannelHint: string | null };
        channelPreset: ChannelPreset | null;
        sessionMasks: MaskDefinition[];
        autoMasks: MaskDefinition[];
        suppressedAutoRects: unknown[];
        probeCompleted: boolean;
        activation: { active: boolean; dormant: boolean; reason: string; match: { matched: boolean; reason: string } };
        handlePopupMessage: (msg: PopupToContentMessage) => Promise<ContentResponse>;
        getRenderedMasks: () => MaskDefinition[];
        captureCurrentVideoFrame: () => null;
        runCvTick: (reason: string) => void;
      };

      internal.probeCompleted = true;
      vi.spyOn(internal, "captureCurrentVideoFrame").mockReturnValue(null);
      internal.currentVideoId = "testvid1234";
      internal.currentChannel = { channelId: "@gothamchess", displayName: "GothamChess" };
      internal.currentMetadata = {
        title: "Chess Game Recap",
        titleFromDom: true,
        twitchCategory: null,
        embedChannelHint: null,
      };
      internal.channelPreset = channelPreset;
      internal.sessionMasks = [
        {
          id: "m_session_lines",
          rect: { x: 0.65, y: 0.12, w: 0.25, h: 0.2 },
          role: "lines",
          style: "blur",
        },
      ];
      const overlappingAutoMask: MaskDefinition = {
        id: "auto:slot_1",
        rect: { x: 0.14, y: 0.1, w: 0.025, h: 0.8 },
        role: "eval",
        style: "sampled",
        verificationMode: "verified",
      };
      internal.autoMasks = [overlappingAutoMask];
      internal.activation = {
        active: true,
        dormant: false,
        reason: "smart_auto_matched",
        match: { matched: true, reason: "keyword_title" },
      };

      // Before Clear: manual eval mask suppresses the overlapping AUTO mask.
      expect(internal.getRenderedMasks().map((m) => m.id)).toEqual([
        "m_channel_eval",
        "m_session_lines",
      ]);

      const runCvTickSpy = vi.spyOn(internal, "runCvTick").mockImplementation(() => {});

      const clearRes = await internal.handlePopupMessage({ type: "KB_CLEAR_CHANNEL_MASKS" });
      expect(clearRes).toEqual({ ok: true, clearedCount: 2 });

      // Manual masks removed from state & sync storage; cached ROIs & AUTO masks preserved.
      expect(internal.channelPreset).toBeNull();
      expect(internal.sessionMasks).toEqual([]);
      expect(syncStore.has(presetKey)).toBe(false);
      expect(localStore.has(cacheKey)).toBe(true);
      expect(internal.suppressedAutoRects).toEqual([]);

      // Overlapping AUTO mask immediately re-attaches and fresh CV wake check fires.
      expect(internal.getRenderedMasks().map((m) => m.id)).toEqual(["auto:slot_1"]);
      expect(runCvTickSpy).toHaveBeenCalledWith("wake");

      // Calling Clear again with 0 manual masks is a safe no-op that never removes AUTO masks.
      const secondClear = await internal.handlePopupMessage({ type: "KB_CLEAR_CHANNEL_MASKS" });
      expect(secondClear).toEqual({ ok: true, clearedCount: 0 });
      expect(internal.getRenderedMasks().map((m) => m.id)).toEqual(["auto:slot_1"]);
    });

    it("remembers Selection HUD preferences in memory per tab without storage writes, preserves them across Redraw, and clamps when degraded", async () => {
      const { controller, localStore, syncSetSpy, localSetSpy } = createTestController({
        autoDetectEnabled: true,
        defaultMaskStyle: "sampled",
        defaultSolidVariant: "slate",
      });
      // Pre-mark first-run toast so unrelated one-time toast persistence does not fire.
      localStore.set("firstRunToastShown", true);

      const internal = controller as unknown as {
        currentVideoId: string | null;
        currentChannel: { channelId: string; displayName?: string } | null;
        currentMetadata: { title: string | null; titleFromDom: boolean; twitchCategory: string | null; embedChannelHint: string | null };
        probeCompleted: boolean;
        activation: { active: boolean; dormant: boolean; reason: string; match: { matched: boolean; reason: string } };
        sessionMasks: MaskDefinition[];
        frameSampler: { isDegraded: () => boolean };
        selectionTool: SelectionTool;
        captureCurrentVideoFrame: () => null;
        captureCvVideoFrameWithStatus: () => { status: "not-ready"; buffer: null; reason: "video-not-ready" };
        handlePopupMessage: (msg: PopupToContentMessage) => Promise<ContentResponse>;
        handleSelectionCommit: (commit: SelectionCommit) => Promise<void>;
      };

      internal.probeCompleted = true;
      vi.spyOn(internal, "captureCurrentVideoFrame").mockReturnValue(null);
      vi.spyOn(internal, "captureCvVideoFrameWithStatus").mockReturnValue({
        status: "not-ready",
        buffer: null,
        reason: "video-not-ready",
      });
      internal.currentVideoId = "testvid1234";
      internal.currentChannel = { channelId: "@gothamchess", displayName: "GothamChess" };
      internal.currentMetadata = {
        title: "Chess Game Recap",
        titleFromDom: true,
        twitchCategory: null,
        embedChannelHint: null,
      };
      internal.activation = {
        active: true,
        dormant: false,
        reason: "smart_auto_matched",
        match: { matched: true, reason: "keyword_title" },
      };

      const startSpy = vi.spyOn(internal.selectionTool, "start");

      // 1) User adds a video-only "Other" Blur mask with Auto-crop ON (no channel preset write).
      await internal.handleSelectionCommit({
        rect: { x: 0.6, y: 0.2, w: 0.2, h: 0.25 },
        scope: "video",
        role: "lines",
        style: "blur",
        autoCropDrag: true,
      });
      // Zero storage writes for HUD preference memory!
      expect(syncSetSpy).not.toHaveBeenCalled();
      expect(localSetSpy).not.toHaveBeenCalled();

      // 2) Next + Add Mask pre-populates remembered role, fillStyle, scope, and autoCropDrag.
      const addRes = await internal.handlePopupMessage({ type: "KB_START_SELECTION" });
      expect(addRes.ok).toBe(true);
      expect(startSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          role: "lines",
          style: "blur",
          scope: "video",
          autoCropDrag: true,
          canvasDegraded: false,
          replaceMaskId: undefined,
        }),
      );
      internal.selectionTool.stop();

      // 3) Add a channel Eval/Black mask manually into sessionMasks to test Redraw isolation.
      const existingEvalMask: MaskDefinition = {
        id: "m_eval_target",
        rect: { x: 0.14, y: 0.1, w: 0.025, h: 0.8 },
        role: "eval",
        style: "solid",
        solidVariant: "black",
      };
      internal.sessionMasks.push(existingEvalMask);

      const redrawStart = await internal.handlePopupMessage({
        type: "KB_START_SELECTION",
        replaceMaskId: "m_eval_target",
        replaceScope: "session",
      });
      expect(redrawStart.ok).toBe(true);
      // Redraw pre-populates the target mask's own role/fill/scope while keeping autoCropDrag.
      expect(startSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          role: "eval",
          style: "solid",
          solidVariant: "black",
          autoCropDrag: true,
          replaceMaskId: "m_eval_target",
          replaceScope: "session",
        }),
      );

      // Committing the Redraw with Slate and autoCropDrag=false MUST NOT clobber + Add Mask defaults.
      await internal.handleSelectionCommit({
        rect: { x: 0.15, y: 0.1, w: 0.024, h: 0.8 },
        scope: "video",
        role: "eval",
        style: "solid",
        solidVariant: "slate",
        autoCropDrag: false,
        replaceMaskId: "m_eval_target",
        replaceScope: "session",
      });

      await internal.handlePopupMessage({ type: "KB_START_SELECTION" });
      expect(startSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          role: "lines",
          style: "blur",
          scope: "video",
          autoCropDrag: true,
          replaceMaskId: undefined,
        }),
      );
      internal.selectionTool.stop();

      // 4) Remember Eval + Match + Auto-crop ON, then simulate degraded readback -> HUD clamps to Slate + autoCropDrag=false.
      await internal.handleSelectionCommit({
        rect: { x: 0.2, y: 0.1, w: 0.025, h: 0.8 },
        scope: "video",
        role: "eval",
        style: "sampled",
        autoCropDrag: true,
      });

      vi.spyOn(internal.frameSampler, "isDegraded").mockReturnValue(true);
      await internal.handlePopupMessage({ type: "KB_START_SELECTION" });
      expect(startSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          role: "eval",
          style: "sampled",
          scope: "video",
          autoCropDrag: false,
          canvasDegraded: true,
        }),
      );

      // Verify SelectionTool's live HUD actually clamped Match -> Slate and disabled Auto-crop.
      const toolInternal = internal.selectionTool as unknown as {
        selectedFill: string;
        autoCropDrag: boolean;
        autoCropBtn: { disabled: boolean };
        fillButtons: { auto: { disabled: boolean }; slate: { getAttribute: (n: string) => string | null } };
      };
      expect(toolInternal.selectedFill).toBe("slate");
      expect(toolInternal.fillButtons.auto.disabled).toBe(true);
      expect(toolInternal.fillButtons.slate.getAttribute("aria-pressed")).toBe("true");
      expect(toolInternal.autoCropDrag).toBe(false);
      expect(toolInternal.autoCropBtn.disabled).toBe(true);

      expect(syncSetSpy).not.toHaveBeenCalled();
      expect(localSetSpy).not.toHaveBeenCalled();
    });
  });
});
