/**
 * Shadow-aware, input-safe keyboard guard and hold-to-peek hotkey listener.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * Strictly ignores any keystroke when modifiers (Ctrl/Alt/Meta) are pressed or
 * when focus (including inside any ShadowRoot) is inside text/form inputs.
 */

const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
const EDITABLE_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);

export function isEditableElement(node: EventTarget | null): boolean {
  if (!(node instanceof Element)) {
    return false;
  }

  if (EDITABLE_TAGS.has(node.tagName)) {
    return true;
  }

  if (node instanceof HTMLElement && node.isContentEditable) {
    return true;
  }

  const contentEditable = node.getAttribute("contenteditable");
  if (contentEditable !== null && contentEditable.toLowerCase() !== "false") {
    return true;
  }

  const role = node.getAttribute("role");
  if (role && EDITABLE_ROLES.has(role.toLowerCase())) {
    return true;
  }

  return false;
}

/**
 * Traverse nested ShadowRoots to find the true focused element.
 */
export function getDeepActiveElement(root: Document | ShadowRoot = document): Element | null {
  let active = root.activeElement;
  while (active && active.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return active;
}

/**
 * Return true if the keyboard event MUST NOT trigger a KibitzBlock shortcut.
 */
export function shouldIgnoreKeyboardEvent(event: KeyboardEvent): boolean {
  if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) {
    return true;
  }

  const deepActive = getDeepActiveElement(document);
  if (isEditableElement(deepActive)) {
    return true;
  }

  if (typeof event.composedPath === "function") {
    for (const target of event.composedPath()) {
      if (isEditableElement(target)) {
        return true;
      }
      // Stop climbing once we reach the document body.
      if (target === document.body) {
        break;
      }
    }
  } else if (isEditableElement(event.target)) {
    return true;
  }

  return false;
}

export interface HoldHotkeyOptions {
  /** Returns the configured hotkey (e.g. "e", matched case-insensitively against event.key or event.code). */
  getKey: () => string;
  /** Returns true only when masks are currently active and eligible for peeking. */
  isActive: () => boolean;
  /** Return false if no KibitzBlock peek/guess action actually fired so host shortcuts pass through. */
  onHoldStart: () => boolean | void;
  onHoldEnd: () => void;
}

export function matchesConfiguredKey(event: KeyboardEvent, configured: string): boolean {
  const expected = configured.trim().toLowerCase();
  if (!expected) return false;

  const isLetter = expected.length === 1 && /^[a-z]$/.test(expected);
  // Bail out on Shift+Letter so Shift+N / Shift+P / etc. host player shortcuts pass through untouched.
  if (isLetter && event.shiftKey) {
    return false;
  }

  if (event.key.toLowerCase() === expected) return true;
  if (event.code.toLowerCase() === expected) return true;
  if (isLetter) {
    return event.code === `Key${expected.toUpperCase()}`;
  }
  return false;
}

/**
 * Attach an input-safe hold-to-peek hotkey listener that cleanly releases on keyup,
 * window blur, or tab visibility change, and suppresses host player propagation when active.
 */
export function createHoldHotkeyListener(options: HoldHotkeyOptions): () => void {
  let holding = false;

  const endHold = (): void => {
    if (!holding) return;
    holding = false;
    options.onHoldEnd();
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!options.isActive()) return;
    if (shouldIgnoreKeyboardEvent(event)) return;
    if (!matchesConfiguredKey(event, options.getKey())) return;

    if (!holding) {
      const handled = options.onHoldStart();
      if (handled === false) {
        return;
      }
      holding = true;
    }

    event.preventDefault();
    event.stopPropagation();
  };

  const onKeyUp = (event: KeyboardEvent): void => {
    if (!holding) return;
    const matchedConfigured = matchesConfiguredKey(event, options.getKey());
    if (matchedConfigured || event.key === "Escape") {
      if (matchedConfigured) {
        event.preventDefault();
        event.stopPropagation();
      }
      endHold();
    }
  };

  const onVisibilityChange = (): void => {
    if (document.hidden) {
      endHold();
    }
  };

  window.addEventListener("keydown", onKeyDown, { capture: true });
  window.addEventListener("keyup", onKeyUp, { capture: true });
  window.addEventListener("blur", endHold);
  document.addEventListener("visibilitychange", onVisibilityChange);

  return () => {
    endHold();
    window.removeEventListener("keydown", onKeyDown, { capture: true });
    window.removeEventListener("keyup", onKeyUp, { capture: true });
    window.removeEventListener("blur", endHold);
    document.removeEventListener("visibilitychange", onVisibilityChange);
  };
}
