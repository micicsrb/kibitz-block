/**
 * Native WebExtension API shim (`globalThis.browser ?? globalThis.chrome`), zero polyfill deps.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

export interface StorageAreaLike {
  get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

export interface StorageChange {
  oldValue?: unknown;
  newValue?: unknown;
}

export interface MessageSenderLike {
  tab?: { id?: number };
  frameId?: number;
}

export type RuntimeMessageListener = (
  message: unknown,
  sender: MessageSenderLike,
  sendResponse: (response?: unknown) => void,
) => boolean | void | Promise<unknown>;

export interface TabLike {
  id?: number;
  active?: boolean;
  windowId?: number;
}

export interface ExtensionApi {
  storage: {
    sync: StorageAreaLike;
    local: StorageAreaLike;
    session?: StorageAreaLike;
    onChanged: {
      addListener(
        callback: (changes: Record<string, StorageChange>, areaName: string) => void,
      ): void;
      removeListener(
        callback: (changes: Record<string, StorageChange>, areaName: string) => void,
      ): void;
    };
  };
  runtime: {
    id?: string;
    getURL(path: string): string;
    getManifest?: () => { version?: string; name?: string };
    openOptionsPage?: () => Promise<void> | void;
    sendMessage(message: unknown): Promise<unknown>;
    onMessage: {
      addListener(listener: RuntimeMessageListener): void;
      removeListener(listener: RuntimeMessageListener): void;
    };
    onInstalled?: {
      addListener(callback: (details: { reason: string }) => void): void;
    };
  };
  tabs?: {
    query(queryInfo: { active?: boolean; currentWindow?: boolean }): Promise<TabLike[]>;
    sendMessage(
      tabId: number,
      message: unknown,
      options?: { frameId?: number },
    ): Promise<unknown>;
    onRemoved?: {
      addListener(callback: (tabId: number) => void): void;
      removeListener(callback: (tabId: number) => void): void;
    };
  };
  action?: {
    setBadgeText(details: { text: string; tabId?: number }): Promise<void>;
    setBadgeBackgroundColor(details: { color: string; tabId?: number }): Promise<void>;
  };
}

interface ExtensionGlobal {
  browser?: ExtensionApi;
  chrome?: ExtensionApi;
}

/**
 * Resolve the native WebExtension namespace (Firefox `browser` or Chromium `chrome`).
 */
export function getExtApi(): ExtensionApi {
  const g = globalThis as unknown as ExtensionGlobal;
  const api = g.browser ?? g.chrome;
  if (!api) {
    throw new Error("KibitzBlock: WebExtension API is unavailable in this context.");
  }
  return api;
}
