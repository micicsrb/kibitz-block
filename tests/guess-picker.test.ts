/**
 * Unit tests for GuessEvalPicker mirrored minus-plus glyph rendering and accessibility.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { GuessEvalPicker } from "../src/ui/overlay/guess-picker.js";
import { ShadowOverlayHost } from "../src/ui/overlay/shadow-host.js";

type EventFn = (event: unknown) => void;

class FakeClassList {
  private set = new Set<string>();
  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t);
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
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
  type = "";
  title = "";
  hidden = false;
  tabIndex = 0;
  offsetWidth = 248;
  offsetHeight = 90;
  style: Record<string, string> = {};
  classList = new FakeClassList();
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  shadowRoot: FakeElement | null = null;
  isConnected = true;
  private attrs = new Map<string, string>();
  private listeners = new Map<string, Set<EventFn>>();
  private _textContent = "";

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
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
      composedPath: () => [this],
      ...event,
    };
    for (const fn of this.listeners.get(type) ?? []) {
      fn(payload);
    }
  }

  attachShadow(): FakeElement {
    this.shadowRoot = new FakeElement("SHADOW-ROOT");
    return this.shadowRoot;
  }

  getBoundingClientRect(): DOMRect {
    return {
      left: 0,
      top: 0,
      right: 800,
      bottom: 450,
      width: 800,
      height: 450,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect;
  }

  focus(): void {}

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (el: FakeElement): void => {
      for (const child of el.children) {
        if (
          (selector.startsWith(".") && child.classList.contains(selector.slice(1))) ||
          child.tagName === selector.toUpperCase()
        ) {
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

const originalDocument = globalThis.document;
const originalWindow = globalThis.window;
const originalHTMLElement = globalThis.HTMLElement;

function installFakeDom(): void {
  const winListeners = new Map<string, Set<EventFn>>();
  const fakeWindow = {
    addEventListener(type: string, fn: EventFn): void {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: EventFn): void {
      winListeners.get(type)?.delete(fn);
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };

  const fakeDocument = {
    activeElement: null,
    createElement(tag: string): FakeElement {
      return new FakeElement(tag);
    },
  };

  Object.defineProperty(globalThis, "window", { value: fakeWindow, configurable: true });
  Object.defineProperty(globalThis, "document", { value: fakeDocument, configurable: true });
  Object.defineProperty(globalThis, "HTMLElement", { value: FakeElement, configurable: true });
}

afterEach(() => {
  Object.defineProperty(globalThis, "document", { value: originalDocument, configurable: true });
  Object.defineProperty(globalThis, "window", { value: originalWindow, configurable: true });
  Object.defineProperty(globalThis, "HTMLElement", {
    value: originalHTMLElement,
    configurable: true,
  });
});

describe("GuessEvalPicker mirrored minus-plus glyph", () => {
  it("renders button 4 with a mirrored ± span while preserving accessible labels and ∓ submission", () => {
    installFakeDom();
    const container = document.createElement("div") as unknown as FakeElement;
    const onPick = vi.fn();
    const picker = new GuessEvalPicker(container as unknown as HTMLDivElement, {
      onPick,
      onClose: vi.fn(),
    });

    const header = container.querySelector(".kb-guess-header")!;
    expect(header.querySelector("span")?.textContent).toBe("Guess the eval");

    const buttons = container.querySelectorAll(".kb-guess-btn");
    expect(buttons).toHaveLength(5);

    // Clean White/Black descriptive title and aria-label tooltips on all 5 picker buttons
    const expectedLabels = [
      "White winning",
      "White better",
      "Equal",
      "Black better",
      "Black winning",
    ];
    buttons.forEach((btn, idx) => {
      expect(btn.getAttribute("aria-label")).toBe(expectedLabels[idx]);
      expect(btn.title).toBe(expectedLabels[idx]);
    });

    // Button 2 renders raw ± directly
    const btn2 = buttons[1]!;
    expect(btn2.querySelector(".kb-guess-sym")?.textContent).toBe("±");
    expect(btn2.querySelector(".kb-glyph-flip")).toBeNull();

    // Button 4 visually mirrors ± via .kb-glyph-flip while retaining accessible ∓ label
    const btn4 = buttons[3]!;
    const sym4 = btn4.querySelector(".kb-guess-sym")!;
    expect(sym4.textContent).not.toContain("∓");
    const flip4 = sym4.querySelector(".kb-glyph-flip")!;
    expect(flip4).not.toBeNull();
    expect(flip4.textContent).toBe("±");
    expect(flip4.getAttribute("aria-hidden")).toBe("true");

    // Clicking button 4 still submits canonical "∓" EvalSymbol
    picker.open("mask-1", { x: 100, y: 50, width: 20, height: 300 });
    btn4.dispatch("click");
    expect(onPick).toHaveBeenCalledWith("mask-1", "∓");

    picker.dispose();
  });

  it("flashes a bold 3px graded ring directly on the eval bar with zero floating .kb-grade-badge", () => {
    installFakeDom();
    const container = document.createElement("div") as unknown as FakeElement;
    const picker = new GuessEvalPicker(container as unknown as HTMLDivElement, {
      onPick: vi.fn(),
      onClose: vi.fn(),
    });

    expect(container.querySelector(".kb-grade-badge")).toBeNull();

    picker.flashGradeOutline({ x: 100, y: 50, width: 20, height: 300 }, "green", 1200, "∓");
    const ring = container.querySelector(".kb-grade-ring")!;
    expect(ring).not.toBeNull();
    expect(ring.classList.contains("kb-grade-ring--green")).toBe(true);
    expect(ring.classList.contains("kb-grade-ring--visible")).toBe(true);
    expect(ring.classList.contains("kb-grade-ring--thin")).toBe(false);
    expect(ring.getAttribute("aria-label")).toBe("Exact match: ∓");
    expect(container.querySelector(".kb-grade-badge")).toBeNull();

    // Ultra-thin < 10px bar applies .kb-grade-ring--thin
    picker.flashGradeOutline({ x: 100, y: 50, width: 8, height: 300 }, "amber", 1200, "±");
    expect(ring.classList.contains("kb-grade-ring--amber")).toBe(true);
    expect(ring.classList.contains("kb-grade-ring--thin")).toBe(true);
    expect(ring.getAttribute("aria-label")).toBe("Close guess: ±");

    picker.dispose();
  });

  it("clamps the 248x90px dialog cleanly inside contentRect on narrow < 400px embedded players", () => {
    installFakeDom();
    const container = document.createElement("div") as unknown as FakeElement;
    const picker = new GuessEvalPicker(container as unknown as HTMLDivElement, {
      onPick: vi.fn(),
      onClose: vi.fn(),
    });

    const narrowContent = { x: 24, y: 16, width: 320, height: 180 };
    // Anchor near the far right edge of the narrow embed
    picker.open(
      "mask-narrow",
      { x: 326, y: 20, width: 14, height: 160 },
      { contentRect: narrowContent },
    );

    const pickerEl = container.querySelector(".kb-guess-picker")!;
    const left = Number.parseFloat(pickerEl.style.left ?? "0");
    const top = Number.parseFloat(pickerEl.style.top ?? "0");
    expect(left).toBeGreaterThanOrEqual(narrowContent.x);
    expect(left + 248).toBeLessThanOrEqual(narrowContent.x + narrowContent.width);
    expect(top).toBeGreaterThanOrEqual(narrowContent.y);
    expect(top + 90).toBeLessThanOrEqual(narrowContent.y + narrowContent.height);

    // Cursor-anchored near bottom-right corner also clamps cleanly inside contentRect
    picker.open(
      "mask-narrow-cursor",
      { x: 326, y: 20, width: 14, height: 160 },
      { anchorPoint: { x: 340, y: 190 }, contentRect: narrowContent },
    );
    const left2 = Number.parseFloat(pickerEl.style.left ?? "0");
    const top2 = Number.parseFloat(pickerEl.style.top ?? "0");
    expect(left2).toBeGreaterThanOrEqual(narrowContent.x);
    expect(left2 + 248).toBeLessThanOrEqual(narrowContent.x + narrowContent.width);
    expect(top2).toBeGreaterThanOrEqual(narrowContent.y);
    expect(top2 + 90).toBeLessThanOrEqual(narrowContent.y + narrowContent.height);

    picker.dispose();
  });

  it("defines polished picker sizing, .kb-glyph-flip, and 3px .kb-grade-ring glow styles without .kb-grade-badge in ShadowOverlayHost", () => {
    installFakeDom();
    const host = new ShadowOverlayHost();
    const styleEl = (host.shadowRoot as unknown as FakeElement).querySelector("style")!;
    expect(styleEl.textContent).toContain("width: 248px;");
    expect(styleEl.textContent).toContain("max-width: calc(100% - 16px);");
    expect(styleEl.textContent).toContain("min-height: 42px;");
    expect(styleEl.textContent).toContain("font-size: 15px;");
    expect(styleEl.textContent).toContain("font-family: ui-monospace, SFMono-Regular, Menlo, monospace;");
    expect(styleEl.textContent).toContain(".kb-glyph-flip");
    expect(styleEl.textContent).toContain("scaleY(-1)");
    expect(styleEl.textContent).toContain("display: inline-block;");
    expect(styleEl.textContent).toContain("line-height: 1;");
    expect(styleEl.textContent).toContain("--kb-grade-width: 3px;");
    expect(styleEl.textContent).not.toContain(".kb-grade-badge");
  });
});
