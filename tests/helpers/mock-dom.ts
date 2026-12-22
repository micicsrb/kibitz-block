/**
 * Shared lightweight DOM, WebExtension storage/API, and synthetic canvas mocks for Vitest suites.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { vi } from "vitest";
import { DEFAULT_USER_SETTINGS } from "../../src/core/presets/schema.js";
import type { FrameBuffer, UserSettings } from "../../src/core/types.js";
import type { PlatformAdapter } from "../../src/platforms/adapter.js";
import type { CanvasBackendFactories } from "../../src/platforms/dom/canvas-backend.js";
import type { ExtensionApi, StorageAreaLike } from "../../src/platforms/webext/api.js";
import type { PageStatus } from "../../src/platforms/webext/messaging.js";

export type EventFn = (event: unknown) => void;

export class FakeClassList {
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

export class FakeElement {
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
  width = 0;
  height = 0;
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
  private canvasBacking = new Uint8ClampedArray(0);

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
    child.isConnected = this.isConnected;
    this.children.push(child);
    return child;
  }

  insertBefore(newNode: FakeElement, referenceNode: FakeElement | null): FakeElement {
    if (newNode.parentElement) {
      newNode.remove();
    }
    newNode.parentElement = this;
    newNode.isConnected = this.isConnected;
    if (!referenceNode) {
      this.children.push(newNode);
      return newNode;
    }
    const idx = this.children.indexOf(referenceNode);
    if (idx === -1) {
      this.children.push(newNode);
    } else {
      this.children.splice(idx, 0, newNode);
    }
    return newNode;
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
    this.isConnected = false;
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

  getContext(type: string): Record<string, unknown> | null {
    if (this.tagName !== "CANVAS" || type !== "2d") return null;
    const ensureBacking = (): void => {
      const len = Math.max(1, this.width) * Math.max(1, this.height) * 4;
      if (this.canvasBacking.length !== len) {
        this.canvasBacking = new Uint8ClampedArray(len);
      }
    };
    return {
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      }),
      putImageData: (img: { data: Uint8ClampedArray; width: number; height: number }) => {
        this.width = img.width;
        this.height = img.height;
        this.canvasBacking = new Uint8ClampedArray(img.data);
      },
      getImageData: (_x: number, _y: number, w: number, h: number) => {
        ensureBacking();
        const out = new Uint8ClampedArray(w * h * 4);
        out.set(this.canvasBacking.subarray(0, out.length));
        return { width: w, height: h, data: out };
      },
      drawImage: () => {
        ensureBacking();
      },
      clearRect: () => {},
    };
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
  blur(): void {}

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

export interface InstalledMockDom {
  elementsById: Map<string, FakeElement>;
  body: FakeElement;
  setHref: (href: string) => void;
  dispatchWindowEvent: (type: string, event?: Record<string, unknown>) => void;
  restore: () => void;
}

export function installMockDom(
  options: { withPopupIds?: boolean; href?: string } = {},
): InstalledMockDom {
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = {
    document: g.document,
    window: g.window,
    Node: g.Node,
    Element: g.Element,
    HTMLElement: g.HTMLElement,
    HTMLStyleElement: g.HTMLStyleElement,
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
    register("button", "kb-toggle-active");
    register("button", "kb-open-options");
    register("section", "kb-unsupported-card");
    register("button", "kb-unsupported-options");
    register("section", "kb-context-strip");
    register("span", "kb-platform-tag");
    register("span", "kb-channel-name");
    register("span", "kb-mode-tag");
    register("select", "kb-channel-rule", { value: "default" });
    register("div", "kb-context-subline");

    const banner = register("div", "kb-status-banner");
    const bannerIcon = register("svg", "kb-banner-icon");
    const bannerText = register("span", "kb-status-banner-text");
    banner.append(bannerIcon, bannerText);

    register("section", "kb-board-strip");
    register("svg", "kb-board-icon");
    register("span", "kb-board-badge");
    register("button", "kb-board-pick");
    register("button", "kb-board-clear");
    register("input", "kb-toggle-board-focus", { type: "checkbox" });

    register("section", "kb-masks-section");
    register("div", "kb-masks-bar");
    register("div", "kb-layout-controls");
    register("select", "kb-layout-select");
    register("button", "kb-layout-new");
    register("button", "kb-layout-edit");
    register("span", "kb-copy-feedback");
    register("button", "kb-rescan-masks");

    const layoutForm = register("div", "kb-layout-form", { hidden: true });
    const layoutInput = register("input", "kb-layout-input", { type: "text" });
    const layoutSave = register("button", "kb-layout-save");
    const layoutDelete = register("button", "kb-layout-delete");
    const layoutCancel = register("button", "kb-layout-cancel");
    layoutForm.append(layoutInput, layoutSave, layoutDelete, layoutCancel);

    register("ul", "kb-mask-list");
    register("button", "kb-add-mask");
    register("button", "kb-copy-code");
    register("button", "kb-clear-masks");

    register("section", "kb-toggles-section");
    register("label", "kb-autodetect-row");
    register("input", "kb-toggle-autodetect", { type: "checkbox" });
    register("label", "kb-guess-row");
    register("input", "kb-toggle-guess", { type: "checkbox" });
    register("input", "kb-toggle-streamer", { type: "checkbox" });
    register("label", "kb-progress-row");
    register("input", "kb-toggle-progress", { type: "checkbox" });

    register("a", "kb-link-github");
    register("span", "kb-peek-hint");
    register("kbd", "kb-peek-key-kbd");
    register("a", "kb-link-kofi");
  }

  g.Node = FakeElement;
  g.Element = FakeElement;
  g.HTMLElement = FakeElement;
  g.HTMLStyleElement = FakeElement;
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

  const winLocation = { href: options.href ?? "https://www.youtube.com/watch?v=abc12345678" };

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
    location: winLocation,
    innerWidth: 1280,
    innerHeight: 720,
    setTimeout: (...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
    clearTimeout: (...args: Parameters<typeof clearTimeout>) => globalThis.clearTimeout(...args),
    setInterval: (...args: Parameters<typeof setInterval>) => globalThis.setInterval(...args),
    clearInterval: (...args: Parameters<typeof clearInterval>) => globalThis.clearInterval(...args),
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
    setHref: (href: string) => {
      winLocation.href = href;
    },
    dispatchWindowEvent: (type: string, event: Record<string, unknown> = {}) => {
      for (const fn of winListeners.get(type) ?? []) {
        fn({ type, ...event });
      }
    },
    restore: () => {
      g.document = saved.document;
      g.window = saved.window;
      g.Node = saved.Node;
      g.Element = saved.Element;
      g.HTMLElement = saved.HTMLElement;
      g.HTMLStyleElement = saved.HTMLStyleElement;
      g.HTMLVideoElement = saved.HTMLVideoElement;
      g.ResizeObserver = saved.ResizeObserver;
      g.MutationObserver = saved.MutationObserver;
      g.browser = saved.browser;
    },
  };
}

export function createMockStorageArea(
  store: Map<string, unknown>,
  onSet?: () => void,
): StorageAreaLike {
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

export function installMockExtensionApi(ext: ExtensionApi): void {
  (globalThis as unknown as { browser: ExtensionApi }).browser = ext;
}

export function buildSamplePageStatus(overrides: Partial<PageStatus> = {}): PageStatus {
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
    activeVariantId: null,
    layouts: [],
    boardFocusEnabled: settings.boardFocusEnabled,
    boardFocusActive: false,
    hasManualBoardRect: false,
    ...overrides,
  };
}

export interface SyntheticCanvasBackendOptions {
  /** Return the RGBA video FrameBuffer drawn onto the sampling canvas, or null to simulate not-ready. */
  getFrame: () => FrameBuffer | null;
  /** Simulate privacy-shielded ("randomized") or CORS/DRM ("tainted") readback failures. */
  degradedMode?: "ok" | "tainted" | "randomized";
}

function resampleFrameNearest(src: FrameBuffer, dstW: number, dstH: number): Uint8ClampedArray<ArrayBuffer> {
  if (src.width === dstW && src.height === dstH) {
    const out = new Uint8ClampedArray(src.data.length);
    out.set(src.data);
    return out;
  }
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(src.height - 1, Math.floor((y * src.height) / dstH));
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(src.width - 1, Math.floor((x * src.width) / dstW));
      const sp = (sy * src.width + sx) * 4;
      const dp = (y * dstW + x) * 4;
      out[dp] = src.data[sp] ?? 0;
      out[dp + 1] = src.data[sp + 1] ?? 0;
      out[dp + 2] = src.data[sp + 2] ?? 0;
      out[dp + 3] = src.data[sp + 3] ?? 255;
    }
  }
  return out;
}

/**
 * Create a deterministic in-memory HTMLCanvasElement factory for FrameSampler so
 * PlayerController + CvRuntimeSession tests run real pixel readback & CV detection in Node.
 */
export function createSyntheticCanvasFactories(
  options: SyntheticCanvasBackendOptions,
): CanvasBackendFactories {
  return {
    createHtmlCanvas: () => {
      let width = 1;
      let height = 1;
      let pixels: Uint8ClampedArray<ArrayBuffer> = new Uint8ClampedArray(4);
      let drawnVideo = false;

      const ctx = {
        createImageData(w: number, h: number) {
          return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
        },
        putImageData(img: { width: number; height: number; data: Uint8ClampedArray }) {
          width = img.width;
          height = img.height;
          pixels = new Uint8ClampedArray(img.data.length);
          pixels.set(img.data);
          drawnVideo = false;
        },
        drawImage(_video: unknown, _dx: number, _dy: number, dw: number, dh: number) {
          const frame = options.getFrame();
          if (!frame) {
            const err = new Error("Video frame not ready");
            err.name = "InvalidStateError";
            throw err;
          }
          width = Math.max(1, Math.floor(dw));
          height = Math.max(1, Math.floor(dh));
          pixels = resampleFrameNearest(frame, width, height);
          drawnVideo = true;
        },
        getImageData(_sx: number, _sy: number, sw: number, sh: number) {
          if (options.degradedMode === "tainted") {
            const err = new Error("Tainted canvases may not be exported");
            err.name = "SecurityError";
            throw err;
          }
          const copy = new Uint8ClampedArray(sw * sh * 4);
          copy.set(pixels.subarray(0, copy.length));
          if (options.degradedMode === "randomized" && !drawnVideo && copy.length > 0) {
            copy[0] = (copy[0]! + 7) & 255;
          }
          return { width: sw, height: sh, data: copy };
        },
      };

      const canvas = {
        get width() {
          return width;
        },
        set width(next: number) {
          width = Math.max(1, Math.floor(next));
          pixels = new Uint8ClampedArray(width * height * 4);
        },
        get height() {
          return height;
        },
        set height(next: number) {
          height = Math.max(1, Math.floor(next));
          pixels = new Uint8ClampedArray(width * height * 4);
        },
        getContext(kind: string) {
          return kind === "2d" ? ctx : null;
        },
      };

      return canvas as unknown as HTMLCanvasElement;
    },
  };
}

export interface FakeVideoElement extends FakeElement {
  readyState: number;
  videoWidth: number;
  videoHeight: number;
  paused: boolean;
  ended: boolean;
  currentTime: number;
}

export function createFakeVideo(
  overrides: Partial<
    Pick<FakeVideoElement, "readyState" | "videoWidth" | "videoHeight" | "paused" | "ended" | "currentTime">
  > = {},
): FakeVideoElement {
  const video = new FakeElement("VIDEO") as FakeVideoElement;
  video.readyState = overrides.readyState ?? 4;
  video.videoWidth = overrides.videoWidth ?? 1280;
  video.videoHeight = overrides.videoHeight ?? 720;
  video.paused = overrides.paused ?? false;
  video.ended = overrides.ended ?? false;
  video.currentTime = overrides.currentTime ?? 10;
  return video;
}

export function findShadowOverlayRoot(container: FakeElement): FakeElement | null {
  for (const child of container.children) {
    if (child.shadowRoot) {
      return child.shadowRoot;
    }
  }
  return null;
}

export function createTestPlatformAdapter(options: {
  video: FakeVideoElement;
  container: FakeElement;
  platform?: "youtube" | "twitch";
  isEmbed?: boolean;
  videoId?: string | null;
  channelId?: string | null;
  channelDisplayName?: string;
  title?: string | null;
  twitchCategory?: string | null;
  onRegisterNav?: (cb: (reason: "start" | "update") => void) => void;
}): PlatformAdapter {
  let navCb: ((reason: "start" | "update") => void) | null = null;
  return {
    platform: options.platform ?? "youtube",
    isEmbed: options.isEmbed ?? false,
    isExcludedUrl: () => false,
    getVideoId: (url) => {
      if (options.videoId !== undefined) return options.videoId;
      return url.searchParams.get("v");
    },
    getChannelInfo: () =>
      options.channelId === null
        ? null
        : {
            channelId: options.channelId ?? "@gothamchess",
            displayName: options.channelDisplayName ?? "GothamChess",
          },
    getPageMetadata: () => ({
      title: options.title !== undefined ? options.title : "Chess Game Recap",
      titleFromDom: true,
      twitchCategory: options.twitchCategory ?? null,
      embedChannelHint: null,
    }),
    getVideoElement: () => options.video as unknown as HTMLVideoElement,
    getOverlayContainer: () => options.container as unknown as HTMLElement,
    observeNavigation: (cb) => {
      navCb = cb;
      options.onRegisterNav?.(cb);
      return () => {
        if (navCb === cb) navCb = null;
      };
    },
  };
}
