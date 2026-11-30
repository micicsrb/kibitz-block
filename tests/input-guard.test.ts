/**
 * Unit tests for shadow-aware, input-safe hotkey handling and Shift/propagation guards.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createHoldHotkeyListener,
  matchesConfiguredKey,
  shouldIgnoreKeyboardEvent,
} from "../src/platforms/dom/input-guard.js";

class MockElement {
  public tagName: string;
  public shadowRoot: { activeElement: MockElement | null } | null = null;
  private readonly attrs: Record<string, string>;

  constructor(tagName: string, attrs: Record<string, string> = {}) {
    this.tagName = tagName.toUpperCase();
    this.attrs = attrs;
  }

  public getAttribute(name: string): string | null {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? (this.attrs[name] ?? null) : null;
  }
}

class MockHTMLElement extends MockElement {
  public isContentEditable = false;
}

type Listener = (event: unknown) => void;

interface MockDomEnv {
  activeElement: MockElement | null;
  hidden: boolean;
  body: MockElement;
  dispatchWindow(type: string, event: Record<string, unknown>): void;
  dispatchDocument(type: string, event: Record<string, unknown>): void;
}

function createKeyEvent(overrides: Partial<{
  key: string;
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  isComposing: boolean;
  target: unknown;
  composedPath: () => unknown[];
}> = {}) {
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  const event = {
    key: overrides.key ?? "e",
    code: overrides.code ?? "KeyE",
    ctrlKey: overrides.ctrlKey ?? false,
    altKey: overrides.altKey ?? false,
    metaKey: overrides.metaKey ?? false,
    shiftKey: overrides.shiftKey ?? false,
    isComposing: overrides.isComposing ?? false,
    target: overrides.target ?? null,
    composedPath: overrides.composedPath ?? (() => []),
    preventDefault,
    stopPropagation,
  };
  return { event: event as unknown as KeyboardEvent, preventDefault, stopPropagation };
}

describe("input-guard", () => {
  const g = globalThis as unknown as Record<string, unknown>;
  let savedElement: unknown;
  let savedHTMLElement: unknown;
  let savedDocument: unknown;
  let savedWindow: unknown;
  let env: MockDomEnv;

  beforeEach(() => {
    savedElement = g.Element;
    savedHTMLElement = g.HTMLElement;
    savedDocument = g.document;
    savedWindow = g.window;

    const winListeners = new Map<string, Set<Listener>>();
    const docListeners = new Map<string, Set<Listener>>();
    const body = new MockElement("BODY");

    env = {
      activeElement: body,
      hidden: false,
      body,
      dispatchWindow(type, event) {
        for (const fn of winListeners.get(type) ?? []) {
          fn(event);
        }
      },
      dispatchDocument(type, event) {
        for (const fn of docListeners.get(type) ?? []) {
          fn(event);
        }
      },
    };

    g.Element = MockElement;
    g.HTMLElement = MockHTMLElement;
    g.document = {
      get activeElement() {
        return env.activeElement;
      },
      get hidden() {
        return env.hidden;
      },
      body,
      addEventListener(type: string, fn: Listener) {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type)!.add(fn);
      },
      removeEventListener(type: string, fn: Listener) {
        docListeners.get(type)?.delete(fn);
      },
    };
    g.window = {
      addEventListener(type: string, fn: Listener) {
        if (!winListeners.has(type)) winListeners.set(type, new Set());
        winListeners.get(type)!.add(fn);
      },
      removeEventListener(type: string, fn: Listener) {
        winListeners.get(type)?.delete(fn);
      },
    };
  });

  afterEach(() => {
    g.Element = savedElement;
    g.HTMLElement = savedHTMLElement;
    g.document = savedDocument;
    g.window = savedWindow;
  });

  it("matches letter hotkeys without Shift and bails out when Shift is held on letters", () => {
    expect(matchesConfiguredKey(createKeyEvent({ key: "e", code: "KeyE" }).event, "e")).toBe(true);
    expect(
      matchesConfiguredKey(createKeyEvent({ key: "E", code: "KeyE", shiftKey: true }).event, "e"),
    ).toBe(false);
    expect(
      matchesConfiguredKey(createKeyEvent({ key: "N", code: "KeyN", shiftKey: true }).event, "n"),
    ).toBe(false);
    // Non-letter punctuation that requires Shift on US keyboards still matches.
    expect(
      matchesConfiguredKey(createKeyEvent({ key: "?", code: "Slash", shiftKey: true }).event, "?"),
    ).toBe(true);
  });

  it("ignores modifiers, IME composition, editable tags, ARIA text roles, and nested shadow inputs", () => {
    expect(shouldIgnoreKeyboardEvent(createKeyEvent({ ctrlKey: true }).event)).toBe(true);
    expect(shouldIgnoreKeyboardEvent(createKeyEvent({ altKey: true }).event)).toBe(true);
    expect(shouldIgnoreKeyboardEvent(createKeyEvent({ metaKey: true }).event)).toBe(true);
    expect(shouldIgnoreKeyboardEvent(createKeyEvent({ isComposing: true }).event)).toBe(true);

    env.activeElement = new MockElement("INPUT");
    expect(shouldIgnoreKeyboardEvent(createKeyEvent().event)).toBe(true);

    env.activeElement = new MockElement("DIV", { role: "textbox" });
    expect(shouldIgnoreKeyboardEvent(createKeyEvent().event)).toBe(true);

    const editable = new MockHTMLElement("DIV");
    editable.isContentEditable = true;
    env.activeElement = editable;
    expect(shouldIgnoreKeyboardEvent(createKeyEvent().event)).toBe(true);

    // Nested ShadowRoot focus inside a custom YouTube/Twitch comment host
    const host = new MockElement("YTD-COMMENTBOX");
    const innerInput = new MockElement("TEXTAREA");
    host.shadowRoot = { activeElement: innerInput };
    env.activeElement = host;
    expect(shouldIgnoreKeyboardEvent(createKeyEvent().event)).toBe(true);

    env.activeElement = env.body;
    expect(shouldIgnoreKeyboardEvent(createKeyEvent().event)).toBe(false);
  });

  it("calls preventDefault and stopPropagation only when KibitzBlock actually handles the key", () => {
    let allowAction = true;
    const onHoldStart = vi.fn(() => allowAction);
    const onHoldEnd = vi.fn();

    const cleanup = createHoldHotkeyListener({
      getKey: () => "e",
      isActive: () => true,
      onHoldStart,
      onHoldEnd,
    });

    // Shift+E passes through untouched so host shortcuts never break.
    const shiftEvt = createKeyEvent({ key: "E", code: "KeyE", shiftKey: true });
    env.dispatchWindow("keydown", shiftEvt.event as unknown as Record<string, unknown>);
    expect(onHoldStart).not.toHaveBeenCalled();
    expect(shiftEvt.preventDefault).not.toHaveBeenCalled();
    expect(shiftEvt.stopPropagation).not.toHaveBeenCalled();

    // If onHoldStart declines (returns false), event passes through untouched.
    allowAction = false;
    const declined = createKeyEvent({ key: "e", code: "KeyE" });
    env.dispatchWindow("keydown", declined.event as unknown as Record<string, unknown>);
    expect(onHoldStart).toHaveBeenCalledTimes(1);
    expect(declined.preventDefault).not.toHaveBeenCalled();
    expect(declined.stopPropagation).not.toHaveBeenCalled();

    // When onHoldStart fires, keydown & keyup suppress host propagation cleanly.
    allowAction = true;
    const activeDown = createKeyEvent({ key: "e", code: "KeyE" });
    env.dispatchWindow("keydown", activeDown.event as unknown as Record<string, unknown>);
    expect(onHoldStart).toHaveBeenCalledTimes(2);
    expect(activeDown.preventDefault).toHaveBeenCalledTimes(1);
    expect(activeDown.stopPropagation).toHaveBeenCalledTimes(1);

    const activeUp = createKeyEvent({ key: "e", code: "KeyE" });
    env.dispatchWindow("keyup", activeUp.event as unknown as Record<string, unknown>);
    expect(onHoldEnd).toHaveBeenCalledTimes(1);
    expect(activeUp.preventDefault).toHaveBeenCalledTimes(1);
    expect(activeUp.stopPropagation).toHaveBeenCalledTimes(1);

    // Visibility change releases an active hold cleanly.
    const hold2 = createKeyEvent({ key: "e", code: "KeyE" });
    env.dispatchWindow("keydown", hold2.event as unknown as Record<string, unknown>);
    env.hidden = true;
    env.dispatchDocument("visibilitychange", {});
    expect(onHoldEnd).toHaveBeenCalledTimes(2);

    cleanup();
  });
});
