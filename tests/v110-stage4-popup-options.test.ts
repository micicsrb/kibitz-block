/**
 * Stage 4 (v1.1.0) Popup & Options Redesign Unit Tests:
 * 1. Popup Header power states (Pause / Resume / Activate / Enable), single-primary-CTA discipline,
 *    Context Strip (mode tag, subline, 3-way Rule pill), and conditional Paused amber banner.
 * 2. Board Focus strip (toggle, Auto/Custom pill, Set board, Clear manual board rect, disabled when paused).
 * 3. Layout switcher, inline Create/Rename/2-click Delete bar (zero prompt/confirm, Esc cancel),
 *    6-layout cap, and Rescan button with follow-up scan polling.
 * 4. Mask rows (zero Redraw), hidden vs paused contrast, single-open inline Style & Color drawer
 *    (Match | Solid | Blur, Blur disabled on Eval, Match disabled when degraded, 6 matte swatches
 *    with active ring & canonical mapping, #RRGGBB validation & commit).
 * 5. Hover-highlight all 3 fixes (hidden row + Eye hover, preserved across DOM rebuild,
 *    focusout while hovering keeps highlight, suppressed while paused).
 * 6. Footer contextual "Hold E to peek" visibility rule & dynamic peekKey.
 * 7. Options page Board Focus & On-Screen Controls persistence + Saved Channels multi-layout summary.
 * 8. Static invariants: zero em-dashes, zero native color inputs, zero prompt/confirm, zero Redraw.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createChannelPresetKey,
  DEFAULT_BOARD_FOCUS_COLOR,
  DEFAULT_USER_SETTINGS,
  MAX_USER_LAYOUTS_PER_CHANNEL,
} from "../src/core/presets/schema.js";
import type { ChannelPreset, LayoutSummary, UserSettings } from "../src/core/types.js";
import type { ExtensionApi } from "../src/platforms/webext/api.js";
import type {
  ContentResponse,
  MaskSummary,
  PageStatus,
  PopupToContentMessage,
} from "../src/platforms/webext/messaging.js";
import { SETTINGS_STORAGE_KEY } from "../src/platforms/webext/storage.js";
import { initOptionsView, summarizePresetMeta } from "../src/ui/options/options-view.js";
import { initPopupView } from "../src/ui/popup/popup-view.js";
import {
  formatMaskStyleDisplay,
  MATTE_DARK_SWATCHES,
  SOLID_COLOR_PRESET_LABELS,
} from "../src/ui/shared/ui-helpers.js";
import {
  buildSamplePageStatus,
  createMockStorageArea,
  FakeElement,
  type InstalledMockDom,
  installMockDom,
  installMockExtensionApi,
} from "./helpers/mock-dom.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, "..");

function registerPopupDomV110(dom: InstalledMockDom): void {
  const register = (tag: string, id: string, extra?: Partial<FakeElement>): FakeElement => {
    const el = new FakeElement(tag, id);
    if (extra) Object.assign(el, extra);
    dom.elementsById.set(id, el);
    dom.body.appendChild(el);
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
  register("label", "kb-rule-label");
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

function registerOptionsDomV110(dom: InstalledMockDom): void {
  const register = (tag: string, id: string, extra?: Partial<FakeElement>): FakeElement => {
    const el = new FakeElement(tag, id);
    if (extra) Object.assign(el, extra);
    dom.elementsById.set(id, el);
    dom.body.appendChild(el);
    return el;
  };

  register("span", "kb-version-badge");
  register("span", "kb-save-status");
  register("a", "opt-header-github");
  register("a", "opt-header-kofi");

  register("input", "opt-enabled", { type: "checkbox" });
  register("div", "opt-auto-detect-row");
  register("span", "opt-auto-detect-desc");
  register("input", "opt-auto-detect", { type: "checkbox" });

  register("input", "opt-mode-smart", { type: "radio", name: "activationMode", value: "smart_auto" });
  register("input", "opt-mode-always", { type: "radio", name: "activationMode", value: "always_on" });
  register("input", "opt-mode-manual", { type: "radio", name: "activationMode", value: "manual_only" });

  register("input", "opt-fill-auto", { type: "radio", name: "defaultFill", value: "auto" });
  register("input", "opt-fill-slate", { type: "radio", name: "defaultFill", value: "slate" });
  register("input", "opt-fill-black", { type: "radio", name: "defaultFill", value: "black" });

  // Board Focus & On-Screen Controls card
  register("input", "opt-focus-style-solid", { type: "radio", name: "boardFocusStyle", value: "solid" });
  register("input", "opt-focus-style-frosted", { type: "radio", name: "boardFocusStyle", value: "frosted" });
  register("div", "opt-focus-color-row");
  register("div", "opt-focus-swatches");
  register("div", "opt-focus-hex-field");
  register("span", "opt-focus-color-dot");
  register("input", "opt-focus-color-input", { type: "text" });
  register("p", "opt-focus-color-status");

  register("input", "opt-quick-toggle", { type: "checkbox" });
  register("div", "opt-quick-toggle-scope-row");
  register("input", "opt-quick-scope-all", { type: "radio", name: "quickToggleScope", value: "all" });
  register("input", "opt-quick-scope-custom", { type: "radio", name: "quickToggleScope", value: "custom" });
  register("input", "opt-quick-scope-auto", { type: "radio", name: "quickToggleScope", value: "auto" });

  register("kbd", "opt-peek-key-display");
  register("button", "opt-peek-record");
  register("button", "opt-peek-reset");
  register("p", "opt-hotkey-status");
  register("input", "opt-peek-duration", { type: "range" });
  register("output", "opt-peek-duration-val");
  register("input", "opt-hover-peek", { type: "checkbox" });
  register("div", "opt-hover-delay-row");
  register("input", "opt-hover-delay", { type: "range" });
  register("output", "opt-hover-delay-val");
  register("input", "opt-guess-eval", { type: "checkbox" });
  register("input", "opt-streamer-mode", { type: "checkbox" });
  register("input", "opt-yt-progress", { type: "checkbox" });

  register("span", "kb-rules-count");
  register("p", "kb-rules-empty");
  register("ul", "kb-rules-list");

  register("form", "kb-import-form");
  register("button", "kb-import-submit");
  register("textarea", "kb-import-code");
  register("details", "kb-import-override-details");
  register("select", "kb-import-platform");
  register("input", "kb-import-channel");
  register("p", "kb-import-status");
  register("span", "kb-preset-count");
  register("p", "kb-presets-empty");
  register("ul", "kb-presets-list");

  register("button", "opt-clear-cache");
  register("button", "opt-reset-defaults");
  register("p", "opt-maint-status");

  register("a", "opt-link-github");
  register("a", "opt-link-issues");
  register("a", "opt-link-privacy");
  register("a", "opt-link-kofi");
  register("a", "opt-link-sponsors");
}

function mountPopupHarness(options: {
  initialStatus: PageStatus | null;
  onMessage?: (
    msg: PopupToContentMessage,
    getStatus: () => PageStatus | null,
    setStatus: (next: PageStatus | null) => void,
  ) => ContentResponse | null | undefined;
}) {
  const dom = installMockDom();
  registerPopupDomV110(dom);

  let currentStatus = options.initialStatus;
  const syncStore = new Map<string, unknown>([
    [
      SETTINGS_STORAGE_KEY,
      currentStatus ? { ...currentStatus.settings } : { ...DEFAULT_USER_SETTINGS },
    ],
  ]);
  const sentMessages: PopupToContentMessage[] = [];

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
      sendMessage: async (_tabId: number, raw: unknown): Promise<ContentResponse | undefined> => {
        const msg = raw as PopupToContentMessage;
        sentMessages.push(msg);
        if (options.onMessage) {
          const custom = options.onMessage(
            msg,
            () => currentStatus,
            (next) => {
              currentStatus = next;
            },
          );
          if (custom !== undefined) {
            return custom ?? undefined;
          }
        }
        if (!currentStatus) return undefined;
        return { ok: true, status: currentStatus };
      },
    },
  };
  installMockExtensionApi(mockExt);

  return {
    dom,
    syncStore,
    sentMessages,
    getStatus: () => currentStatus,
    setStatus: (next: PageStatus | null) => {
      currentStatus = next;
    },
  };
}

describe("v1.1.0 Stage 4: Popup & Options Redesign", () => {
  let activeDom: InstalledMockDom | null = null;

  afterEach(() => {
    activeDom?.dispatchWindowEvent("pagehide");
    activeDom?.restore();
    activeDom = null;
    vi.useRealTimers();
  });

  describe("1. Header Pause/Resume/Activate/Enable states, single-primary-CTA rule & paused banner", () => {
    it("renders Ready, Paused, Dormant, and Globally-Off states with strictly one Visor Blue primary button", async () => {
      const sampleMask: MaskSummary = {
        id: "auto:t1",
        role: "eval",
        style: "sampled",
        scope: "auto",
        hidden: false,
      };
      const harness = mountPopupHarness({
        initialStatus: buildSamplePageStatus({
          state: "ready",
          masks: [sampleMask],
          maskCount: 1,
          autoMaskCount: 1,
          activationMode: "smart_auto",
        }),
        onMessage: (msg, getStatus, setStatus) => {
          const cur = getStatus();
          if (!cur) return undefined;
          if (msg.type === "KB_TOGGLE_TAB_ACTIVE") {
            if (cur.state === "ready") {
              setStatus({ ...cur, state: "paused", activationReason: "tab_override_paused", tabOverride: "paused" });
            } else {
              setStatus({ ...cur, state: "ready", activationReason: "smart_auto_matched", tabOverride: null });
            }
            return { ok: true, status: getStatus()! };
          }
          if (msg.type === "KB_UPDATE_SETTINGS") {
            const nextSettings = { ...cur.settings, ...msg.patch };
            setStatus({
              ...cur,
              settings: nextSettings,
              state: nextSettings.enabled ? "ready" : "paused",
            });
            return { ok: true, status: getStatus()! };
          }
          return undefined;
        },
      });
      activeDom = harness.dom;

      await initPopupView();

      const dot = activeDom.elementsById.get("kb-status-dot")!;
      const headerBtn = activeDom.elementsById.get("kb-toggle-active")!;
      const addBtn = activeDom.elementsById.get("kb-add-mask")!;
      const banner = activeDom.elementsById.get("kb-status-banner")!;
      const bannerText = activeDom.elementsById.get("kb-status-banner-text")!;
      const modeTag = activeDom.elementsById.get("kb-mode-tag")!;

      // Ready state: emerald dot, ghost Pause, primary blue + Add Mask, no banner.
      expect(dot.classList.contains("kb-status-dot--active")).toBe(true);
      expect(headerBtn.textContent).toBe("Pause");
      expect(headerBtn.classList.contains("kb-header-btn--ghost")).toBe(true);
      expect(headerBtn.classList.contains("kb-header-btn--primary")).toBe(false);
      expect(addBtn.classList.contains("kb-btn--primary")).toBe(true);
      expect(addBtn.disabled).toBe(false);
      expect(banner.hidden).toBe(true);
      expect(modeTag.textContent).toBe("Smart Auto");

      // Context Strip renders clean display name without clipped (@handle), preserving full tooltip in title.
      const channelName = activeDom.elementsById.get("kb-channel-name")!;
      expect(channelName.textContent).toBe("GothamChess");
      expect(channelName.title).toBe("GothamChess (@gothamchess)");

      // Click Pause -> Paused state: amber dot, primary blue Resume, muted disabled + Add Mask, amber banner.
      headerBtn.dispatch("click");
      await vi.waitFor(() => {
        expect(headerBtn.textContent).toBe("Resume");
      });

      expect(dot.classList.contains("kb-status-dot--paused")).toBe(true);
      expect(headerBtn.classList.contains("kb-header-btn--primary")).toBe(true);
      expect(addBtn.classList.contains("kb-btn--primary")).toBe(false);
      expect(addBtn.classList.contains("kb-btn--muted-disabled")).toBe(true);
      expect(addBtn.disabled).toBe(true);
      expect(banner.hidden).toBe(false);
      expect(banner.classList.contains("kb-status-banner--warn")).toBe(true);
      expect(bannerText.textContent).toBe("Paused for this video");

      // Paused visual restraint: secondary workspace sections muted to opacity 0.56 via .kb-paused-muted
      expect(activeDom.elementsById.get("kb-channel-rule")!.classList.contains("kb-paused-muted")).toBe(true);
      expect(activeDom.elementsById.get("kb-layout-controls")!.classList.contains("kb-paused-muted")).toBe(true);
      expect(activeDom.elementsById.get("kb-masks-bar")!.classList.contains("kb-paused-muted")).toBe(true);
      expect(activeDom.elementsById.get("kb-copy-code")!.classList.contains("kb-paused-muted")).toBe(true);
      expect(activeDom.elementsById.get("kb-toggles-section")!.classList.contains("kb-paused-muted")).toBe(true);

      // Click Resume -> back to Ready and clears muted classes.
      headerBtn.dispatch("click");
      await vi.waitFor(() => {
        expect(headerBtn.textContent).toBe("Pause");
      });
      expect(banner.hidden).toBe(true);
      expect(addBtn.classList.contains("kb-btn--primary")).toBe(true);
      expect(addBtn.disabled).toBe(false);
      expect(activeDom.elementsById.get("kb-channel-rule")!.classList.contains("kb-paused-muted")).toBe(false);
      expect(activeDom.elementsById.get("kb-toggles-section")!.classList.contains("kb-paused-muted")).toBe(false);

      // Dormant non-chess state: muted slate dot, ghost Activate, primary blue + Add Mask, subline text.
      activeDom.dispatchWindowEvent("pagehide");
      activeDom.restore();
      const dormantHarness = mountPopupHarness({
        initialStatus: buildSamplePageStatus({
          state: "dormant_non_chess",
          activationReason: "smart_auto_dormant",
          channelId: "@handleonly",
          channelDisplayName: null,
          masks: [],
          maskCount: 0,
          autoDetectActive: false,
        }),
      });
      activeDom = dormantHarness.dom;
      await initPopupView();

      const dDot = activeDom.elementsById.get("kb-status-dot")!;
      const dHeaderBtn = activeDom.elementsById.get("kb-toggle-active")!;
      const dAddBtn = activeDom.elementsById.get("kb-add-mask")!;
      const dSubline = activeDom.elementsById.get("kb-context-subline")!;
      const dChannelName = activeDom.elementsById.get("kb-channel-name")!;

      expect(dChannelName.textContent).toBe("@handleonly");
      expect(dChannelName.title).toBe("@handleonly");

      expect(dDot.classList.contains("kb-status-dot--dormant")).toBe(true);
      expect(dHeaderBtn.textContent).toBe("Activate");
      expect(dHeaderBtn.classList.contains("kb-header-btn--ghost")).toBe(true);
      expect(dAddBtn.classList.contains("kb-btn--primary")).toBe(true);
      expect(dAddBtn.disabled).toBe(false);
      expect(dSubline.hidden).toBe(false);
      expect(dSubline.textContent).toBe("Dormant · Non-chess");

      // Globally disabled state: muted dot, Enable primary button -> sends KB_UPDATE_SETTINGS({ enabled: true }).
      activeDom.dispatchWindowEvent("pagehide");
      activeDom.restore();
      const offHarness = mountPopupHarness({
        initialStatus: buildSamplePageStatus({
          state: "paused",
          activationReason: "disabled_global",
          settings: { ...DEFAULT_USER_SETTINGS, enabled: false },
          masks: [],
          maskCount: 0,
        }),
        onMessage: (msg, getStatus, setStatus) => {
          const cur = getStatus()!;
          if (msg.type === "KB_UPDATE_SETTINGS" && msg.patch.enabled === true) {
            setStatus({ ...cur, state: "ready", settings: { ...cur.settings, enabled: true } });
            return { ok: true, status: getStatus()! };
          }
          return undefined;
        },
      });
      activeDom = offHarness.dom;
      await initPopupView();

      const offBtn = activeDom.elementsById.get("kb-toggle-active")!;
      const offAdd = activeDom.elementsById.get("kb-add-mask")!;
      expect(offBtn.textContent).toBe("Enable");
      expect(offBtn.classList.contains("kb-header-btn--primary")).toBe(true);
      expect(offAdd.classList.contains("kb-btn--muted-disabled")).toBe(true);
      expect(offAdd.disabled).toBe(true);

      offBtn.dispatch("click");
      await vi.waitFor(() => {
        expect(offBtn.textContent).toBe("Pause");
      });
      expect(
        offHarness.sentMessages.some(
          (m) => m.type === "KB_UPDATE_SETTINGS" && m.patch.enabled === true,
        ),
      ).toBe(true);
    });

    it("renders channel Rule as a compact native <select> (#kb-channel-rule) that switches Default/Always/Ignore cleanly", async () => {
      const harness = mountPopupHarness({
        initialStatus: buildSamplePageStatus({
          channelRule: null,
          masks: [{ id: "auto:t1", role: "eval", style: "sampled", scope: "auto" }],
          maskCount: 1,
          autoMaskCount: 1,
        }),
        onMessage: (msg, getStatus, setStatus) => {
          const cur = getStatus()!;
          if (msg.type === "KB_SET_CHANNEL_RULE") {
            const next: PageStatus = { ...cur, channelRule: msg.rule };
            setStatus(next);
            return { ok: true, status: next };
          }
          return undefined;
        },
      });
      activeDom = harness.dom;

      await initPopupView();

      const ruleLabel = activeDom.elementsById.get("kb-rule-label")!;
      const ruleSelect = activeDom.elementsById.get("kb-channel-rule")!;
      const subline = activeDom.elementsById.get("kb-context-subline")!;

      // Default state: Rule label & compact select visible, concise tooltip, subline hidden.
      expect(ruleLabel.hidden).toBe(false);
      expect(ruleSelect.hidden).toBe(false);
      expect(ruleSelect.value).toBe("default");
      expect(ruleSelect.title).toBe("Channel activation rule");
      expect(ruleSelect.classList.contains("kb-rule-select--allow")).toBe(false);
      expect(ruleSelect.classList.contains("kb-rule-select--block")).toBe(false);
      expect(subline.hidden).toBe(true);

      // Select Always via mouse pointer -> sends KB_SET_CHANNEL_RULE("allow"), blurs cleanly, keeps subline hidden (zero height shift).
      const blurSpy = vi.spyOn(ruleSelect, "blur");
      ruleSelect.dispatch("pointerdown");
      ruleSelect.value = "allow";
      ruleSelect.dispatch("change");
      await vi.waitFor(() => {
        expect(ruleSelect.classList.contains("kb-rule-select--allow")).toBe(true);
      });
      expect(blurSpy).toHaveBeenCalledTimes(1);
      expect(subline.hidden).toBe(true);
      expect(
        harness.sentMessages.some((m) => m.type === "KB_SET_CHANNEL_RULE" && m.rule === "allow"),
      ).toBe(true);

      // Keyboard selection (no pointerdown) preserves focus without calling blur().
      ruleSelect.dispatch("keydown", { key: "ArrowDown" });
      ruleSelect.value = "block";
      ruleSelect.dispatch("change");
      await vi.waitFor(() => {
        expect(ruleSelect.classList.contains("kb-rule-select--block")).toBe(true);
      });
      expect(blurSpy).toHaveBeenCalledTimes(1);
      expect(ruleSelect.classList.contains("kb-rule-select--allow")).toBe(false);

      // Select Default via pointer -> sends KB_SET_CHANNEL_RULE(null), blurs cleanly, clears semantic classes.
      ruleSelect.dispatch("pointerdown");
      ruleSelect.value = "default";
      ruleSelect.dispatch("change");
      await vi.waitFor(() => {
        expect(ruleSelect.classList.contains("kb-rule-select--block")).toBe(false);
      });
      expect(blurSpy).toHaveBeenCalledTimes(2);
      expect(
        harness.sentMessages.some((m) => m.type === "KB_SET_CHANNEL_RULE" && m.rule === null),
      ).toBe(true);

      // Verify subline copy for Always (hidden), Dormant + Ignore ("Dormant · Ignored"),
      // and session wake on Ignore ("Active for this video").
      activeDom.dispatchWindowEvent("pagehide");
      activeDom.restore();
      const alwaysHarness = mountPopupHarness({
        initialStatus: buildSamplePageStatus({
          state: "ready",
          channelRule: "allow",
          activationReason: "channel_rule_allow",
          masks: [{ id: "auto:t1", role: "eval", style: "sampled", scope: "auto" }],
          maskCount: 1,
          autoMaskCount: 1,
        }),
      });
      activeDom = alwaysHarness.dom;
      await initPopupView();
      expect(activeDom.elementsById.get("kb-context-subline")!.hidden).toBe(true);

      activeDom.dispatchWindowEvent("pagehide");
      activeDom.restore();
      const ignoreHarness = mountPopupHarness({
        initialStatus: buildSamplePageStatus({
          state: "dormant_non_chess",
          channelRule: "block",
          activationReason: "channel_rule_block",
          masks: [],
          maskCount: 0,
          autoDetectActive: false,
        }),
        onMessage: (msg, getStatus, setStatus) => {
          const cur = getStatus()!;
          if (msg.type === "KB_TOGGLE_TAB_ACTIVE") {
            const next: PageStatus = {
              ...cur,
              state: "ready",
              channelRule: "block",
              tabOverride: "active",
              activationReason: "tab_override_active",
              masks: [{ id: "auto:t1", role: "eval", style: "sampled", scope: "auto" }],
              maskCount: 1,
              autoMaskCount: 1,
            };
            setStatus(next);
            return { ok: true, status: next };
          }
          return undefined;
        },
      });
      activeDom = ignoreHarness.dom;
      await initPopupView();
      expect(activeDom.elementsById.get("kb-context-subline")!.hidden).toBe(false);
      expect(activeDom.elementsById.get("kb-context-subline")!.textContent).toBe("Dormant · Ignored");

      activeDom.elementsById.get("kb-toggle-active")!.dispatch("click");
      await vi.waitFor(() => {
        expect(activeDom!.elementsById.get("kb-context-subline")!.textContent).toBe(
          "Active for this video",
        );
      });
      expect(activeDom.elementsById.get("kb-channel-rule")!.value).toBe("block");
    });

    it("mutes and disables Board Focus and Layout controls in Dormant while keeping Activate, Rule select, and + Add Mask live, and restores full contrast in Active Empty", async () => {
      const sampleLayouts: LayoutSummary[] = [
        { id: "v1", name: "Default", maskCount: 0, active: true, hasManualBoardRect: false },
      ];
      const harness = mountPopupHarness({
        initialStatus: buildSamplePageStatus({
          state: "dormant_non_chess",
          activationReason: "smart_auto_dormant",
          masks: [],
          maskCount: 0,
          autoDetectActive: false,
          boardFocusEnabled: true,
          boardFocusActive: false,
          hasManualBoardRect: true,
          activeVariantId: "v1",
          layouts: sampleLayouts,
        }),
        onMessage: (msg, getStatus, setStatus) => {
          const cur = getStatus()!;
          if (msg.type === "KB_TOGGLE_TAB_ACTIVE") {
            const next: PageStatus = {
              ...cur,
              state: "ready",
              activationReason: "tab_override_active",
              tabOverride: "active",
              autoDetectActive: true,
              autoDetectPhase: "searching",
            };
            setStatus(next);
            return { ok: true, status: next };
          }
          return undefined;
        },
      });
      activeDom = harness.dom;

      await initPopupView();

      const activateBtn = activeDom.elementsById.get("kb-toggle-active")!;
      const ruleSelect = activeDom.elementsById.get("kb-channel-rule")!;
      const addBtn = activeDom.elementsById.get("kb-add-mask")!;
      const togglesSection = activeDom.elementsById.get("kb-toggles-section")!;
      const boardStrip = activeDom.elementsById.get("kb-board-strip")!;
      const boardToggle = activeDom.elementsById.get("kb-toggle-board-focus")!;
      const boardPick = activeDom.elementsById.get("kb-board-pick")!;
      const boardClear = activeDom.elementsById.get("kb-board-clear")!;
      const layoutStrip = activeDom.elementsById.get("kb-layout-controls")!;
      const layoutSelect = activeDom.elementsById.get("kb-layout-select")!;
      const layoutNew = activeDom.elementsById.get("kb-layout-new")!;
      const layoutEdit = activeDom.elementsById.get("kb-layout-edit")!;
      const layoutForm = activeDom.elementsById.get("kb-layout-form")!;
      const rescanBtn = activeDom.elementsById.get("kb-rescan-masks")!;

      // Dormant: Activate, Rule select, + Add Mask, and Quick Toggles stay live at full contrast.
      expect(activateBtn.textContent).toBe("Activate");
      expect(activateBtn.disabled).toBe(false);
      expect(ruleSelect.hidden).toBe(false);
      expect(ruleSelect.disabled).toBe(false);
      expect(ruleSelect.classList.contains("kb-paused-muted")).toBe(false);
      expect(addBtn.disabled).toBe(false);
      expect(addBtn.classList.contains("kb-btn--primary")).toBe(true);
      expect(togglesSection.classList.contains("kb-paused-muted")).toBe(false);

      // Dormant: Board Focus strip, Layout strip, and Rescan are muted and disabled.
      expect(boardStrip.classList.contains("kb-board-strip--disabled")).toBe(true);
      expect(boardToggle.disabled).toBe(true);
      expect(boardPick.disabled).toBe(true);
      expect(boardClear.disabled).toBe(true);

      expect(layoutStrip.classList.contains("kb-paused-muted")).toBe(true);
      expect(layoutSelect.disabled).toBe(true);
      expect(layoutNew.disabled).toBe(true);
      expect(layoutEdit.disabled).toBe(true);
      expect(layoutForm.hidden).toBe(true);
      expect(rescanBtn.disabled).toBe(true);

      // Clicking Activate -> Active Empty (ready with 0 masks) immediately restores full contrast and interactivity.
      activateBtn.dispatch("click");
      await vi.waitFor(() => {
        expect(activateBtn.textContent).toBe("Pause");
      });

      expect(boardStrip.classList.contains("kb-board-strip--disabled")).toBe(false);
      expect(boardToggle.disabled).toBe(false);
      expect(boardPick.disabled).toBe(false);
      expect(boardClear.disabled).toBe(false);

      expect(layoutStrip.classList.contains("kb-paused-muted")).toBe(false);
      expect(layoutSelect.disabled).toBe(false);
      expect(layoutNew.disabled).toBe(false);
      expect(layoutEdit.disabled).toBe(false);
      expect(rescanBtn.disabled).toBe(false);
    });
  });

  describe("2. Board Focus strip", () => {
    it("toggles Board Focus, shows Auto/Custom badge, picks board, clears manual board rect, and disables while paused", async () => {
      const harness = mountPopupHarness({
        initialStatus: buildSamplePageStatus({
          boardFocusEnabled: false,
          boardFocusActive: false,
          hasManualBoardRect: false,
        }),
        onMessage: (msg, getStatus, setStatus) => {
          const cur = getStatus()!;
          if (msg.type === "KB_SET_BOARD_FOCUS") {
            setStatus({
              ...cur,
              boardFocusEnabled: msg.enabled,
              boardFocusActive: msg.enabled,
            });
            return { ok: true, status: getStatus()! };
          }
          if (msg.type === "KB_START_BOARD_PICK") {
            return { ok: true };
          }
          if (msg.type === "KB_CLEAR_BOARD_RECT") {
            setStatus({
              ...cur,
              hasManualBoardRect: false,
              boardFocusActive: cur.boardFocusEnabled,
            });
            return { ok: true, status: getStatus()! };
          }
          return undefined;
        },
      });
      activeDom = harness.dom;

      await initPopupView();

      const strip = activeDom.elementsById.get("kb-board-strip")!;
      const badge = activeDom.elementsById.get("kb-board-badge")!;
      const pickBtn = activeDom.elementsById.get("kb-board-pick")!;
      const clearBtn = activeDom.elementsById.get("kb-board-clear")!;
      const toggle = activeDom.elementsById.get("kb-toggle-board-focus")!;

      expect(toggle.checked).toBe(false);
      expect(badge.hidden).toBe(true);
      expect(pickBtn.hidden).toBe(true);
      expect(clearBtn.hidden).toBe(true);

      // Enable Board Focus -> sends KB_SET_BOARD_FOCUS(true), shows Auto badge & Set board button.
      toggle.checked = true;
      toggle.dispatch("change");
      await vi.waitFor(() => {
        expect(badge.hidden).toBe(false);
      });
      expect(badge.textContent).toBe("Auto");
      expect(pickBtn.hidden).toBe(false);
      expect(clearBtn.hidden).toBe(true);
      expect(
        harness.sentMessages.some((m) => m.type === "KB_SET_BOARD_FOCUS" && m.enabled === true),
      ).toBe(true);

      // Click Set board -> sends KB_START_BOARD_PICK({ scope: "channel" }) and closes popup.
      pickBtn.dispatch("click");
      await vi.waitFor(() => {
        expect(
          harness.sentMessages.some(
            (m) => m.type === "KB_START_BOARD_PICK" && m.scope === "channel",
          ),
        ).toBe(true);
      });
      expect((window.close as ReturnType<typeof vi.fn>)).toHaveBeenCalled();

      // With manual board rect -> badge says "Custom" and Clear button appears; clicking sends KB_CLEAR_BOARD_RECT.
      activeDom.dispatchWindowEvent("pagehide");
      activeDom.restore();
      const customHarness = mountPopupHarness({
        initialStatus: buildSamplePageStatus({
          boardFocusEnabled: true,
          boardFocusActive: true,
          hasManualBoardRect: true,
        }),
        onMessage: (msg, getStatus, setStatus) => {
          const cur = getStatus()!;
          if (msg.type === "KB_CLEAR_BOARD_RECT") {
            setStatus({ ...cur, hasManualBoardRect: false });
            return { ok: true, status: getStatus()! };
          }
          return undefined;
        },
      });
      activeDom = customHarness.dom;
      await initPopupView();

      const cBadge = activeDom.elementsById.get("kb-board-badge")!;
      const cClear = activeDom.elementsById.get("kb-board-clear")!;
      expect(cBadge.textContent).toBe("Custom");
      expect(cClear.hidden).toBe(false);

      cClear.dispatch("click");
      await vi.waitFor(() => {
        expect(cClear.hidden).toBe(true);
      });
      expect(cBadge.textContent).toBe("Auto");
      expect(customHarness.sentMessages.some((m) => m.type === "KB_CLEAR_BOARD_RECT")).toBe(true);

      // Paused state disables all Board Focus controls cleanly.
      activeDom.dispatchWindowEvent("pagehide");
      activeDom.restore();
      const pausedHarness = mountPopupHarness({
        initialStatus: buildSamplePageStatus({
          state: "paused",
          boardFocusEnabled: true,
          boardFocusActive: true,
          hasManualBoardRect: true,
        }),
      });
      activeDom = pausedHarness.dom;
      await initPopupView();

      expect(activeDom.elementsById.get("kb-board-strip")!.classList.contains("kb-board-strip--disabled")).toBe(true);
      expect(activeDom.elementsById.get("kb-toggle-board-focus")!.disabled).toBe(true);
      expect(activeDom.elementsById.get("kb-board-pick")!.disabled).toBe(true);
      expect(activeDom.elementsById.get("kb-board-clear")!.disabled).toBe(true);
      expect(strip).toBeDefined();
    });
  });

  describe("3. Layout switcher, inline Create/Rename/Delete bar, 6-layout cap & Rescan", () => {
    it("switches, creates, renames, 2-click deletes layouts inline, handles Esc without prompt/confirm, enforces 6-layout cap, and runs Rescan polling", async () => {
      vi.useFakeTimers();

      let layouts: LayoutSummary[] = [
        { id: "v1", name: "Default", maskCount: 1, active: true, hasManualBoardRect: false },
        { id: "v2", name: "Studio", maskCount: 0, active: false, hasManualBoardRect: false },
      ];
      let activeVariantId = "v1";
      let rescanPolls = 0;
      let rescanTriggered = false;

      const buildLayoutsStatus = (extra: Partial<PageStatus> = {}): PageStatus =>
        buildSamplePageStatus({
          activeVariantId,
          layouts: layouts.map((l) => ({ ...l, active: l.id === activeVariantId })),
          masks: rescanPolls >= 1
            ? [{ id: "auto:t1", role: "eval", style: "sampled", scope: "auto", hidden: false }]
            : [],
          maskCount: rescanPolls >= 1 ? 1 : 0,
          autoMaskCount: rescanPolls >= 1 ? 1 : 0,
          autoDetectPhase: rescanPolls >= 1 ? "locked" : "candidate",
          ...extra,
        });

      const harness = mountPopupHarness({
        initialStatus: buildLayoutsStatus(),
        onMessage: (msg, _get, setStatus) => {
          if (msg.type === "KB_SWITCH_LAYOUT") {
            activeVariantId = msg.variantId;
            const next = buildLayoutsStatus();
            setStatus(next);
            return { ok: true, status: next };
          }
          if (msg.type === "KB_CREATE_LAYOUT") {
            const newId = `v${layouts.length + 1}`;
            layouts = [
              ...layouts,
              { id: newId, name: msg.name, maskCount: 0, active: true, hasManualBoardRect: false },
            ];
            activeVariantId = newId;
            const next = buildLayoutsStatus();
            setStatus(next);
            return { ok: true, status: next };
          }
          if (msg.type === "KB_RENAME_LAYOUT") {
            layouts = layouts.map((l) => (l.id === msg.variantId ? { ...l, name: msg.name } : l));
            const next = buildLayoutsStatus();
            setStatus(next);
            return { ok: true, status: next };
          }
          if (msg.type === "KB_DELETE_LAYOUT") {
            layouts = layouts.filter((l) => l.id !== msg.variantId);
            activeVariantId = layouts[0]?.id ?? "";
            const next = buildLayoutsStatus();
            setStatus(next);
            return { ok: true, status: next };
          }
          if (msg.type === "KB_RESCAN") {
            rescanTriggered = true;
            const next = buildLayoutsStatus();
            setStatus(next);
            return { ok: true, status: next };
          }
          if (msg.type === "KB_GET_STATUS") {
            if (rescanTriggered) rescanPolls += 1;
            const next = buildLayoutsStatus();
            setStatus(next);
            return { ok: true, status: next };
          }
          return undefined;
        },
      });
      activeDom = harness.dom;

      await initPopupView();

      const select = activeDom.elementsById.get("kb-layout-select")!;
      const newBtn = activeDom.elementsById.get("kb-layout-new")!;
      const editBtn = activeDom.elementsById.get("kb-layout-edit")!;
      const form = activeDom.elementsById.get("kb-layout-form")!;
      const input = activeDom.elementsById.get("kb-layout-input")!;
      const saveBtn = activeDom.elementsById.get("kb-layout-save")!;
      const deleteBtn = activeDom.elementsById.get("kb-layout-delete")!;
      const rescanBtn = activeDom.elementsById.get("kb-rescan-masks")!;

      expect(select.children.map((o) => o.textContent)).toEqual(["Default", "Studio"]);
      expect(select.value).toBe("v1");
      expect(form.hidden).toBe(true);

      // 1) Switch layout via pointer-triggered select -> sends KB_SWITCH_LAYOUT and blurs cleanly
      const layoutBlurSpy = vi.spyOn(select, "blur");
      select.dispatch("pointerdown");
      select.value = "v2";
      select.dispatch("change");
      await vi.advanceTimersByTimeAsync(0);
      expect(layoutBlurSpy).toHaveBeenCalledTimes(1);
      expect(
        harness.sentMessages.some((m) => m.type === "KB_SWITCH_LAYOUT" && m.variantId === "v2"),
      ).toBe(true);
      expect(select.value).toBe("v2");

      // 2) Open Create form -> press Escape -> closes cleanly & calls preventDefault + stopPropagation
      newBtn.dispatch("click");
      expect(form.hidden).toBe(false);
      expect(deleteBtn.hidden).toBe(true);
      const escPrevent = vi.fn();
      const escStop = vi.fn();
      input.dispatch("keydown", { key: "Escape", preventDefault: escPrevent, stopPropagation: escStop });
      expect(form.hidden).toBe(true);
      expect(escPrevent).toHaveBeenCalledTimes(1);
      expect(escStop).toHaveBeenCalledTimes(1);

      // 3) Create layout via inline input + Enter
      newBtn.dispatch("click");
      input.value = "Recap";
      input.dispatch("keydown", { key: "Enter" });
      await vi.advanceTimersByTimeAsync(0);
      expect(form.hidden).toBe(true);
      expect(
        harness.sentMessages.some((m) => m.type === "KB_CREATE_LAYOUT" && m.name === "Recap"),
      ).toBe(true);
      expect(select.children.map((o) => o.textContent)).toEqual(["Default", "Studio", "Recap"]);

      // 4) Edit active layout -> Rename via Save button
      editBtn.dispatch("click");
      expect(form.hidden).toBe(false);
      expect(input.value).toBe("Recap");
      expect(deleteBtn.hidden).toBe(false);
      input.value = "Blitz Stream";
      saveBtn.dispatch("click");
      await vi.advanceTimersByTimeAsync(0);
      expect(
        harness.sentMessages.some(
          (m) => m.type === "KB_RENAME_LAYOUT" && m.variantId === "v3" && m.name === "Blitz Stream",
        ),
      ).toBe(true);
      expect(select.children.map((o) => o.textContent)).toContain("Blitz Stream");

      // 5) 2-click Delete layout inside Edit bar (first click arms "Confirm?", second sends KB_DELETE_LAYOUT)
      editBtn.dispatch("click");
      expect(deleteBtn.hidden).toBe(false);
      deleteBtn.dispatch("click");
      expect(deleteBtn.textContent).toBe("Confirm?");
      expect(harness.sentMessages.some((m) => m.type === "KB_DELETE_LAYOUT")).toBe(false);

      deleteBtn.dispatch("click");
      await vi.advanceTimersByTimeAsync(0);
      expect(
        harness.sentMessages.some((m) => m.type === "KB_DELETE_LAYOUT" && m.variantId === "v3"),
      ).toBe(true);
      expect(select.children).toHaveLength(2);

      // 6) Rescan triggers KB_RESCAN + spin class + follow-up scan polling until auto mask locks
      rescanBtn.dispatch("click");
      expect(rescanBtn.classList.contains("kb-rescan-spinning")).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(harness.sentMessages.some((m) => m.type === "KB_RESCAN")).toBe(true);

      await vi.advanceTimersByTimeAsync(400);
      expect(rescanPolls).toBe(1);
      expect(activeDom.elementsById.get("kb-mask-list")!.children).toHaveLength(1);

      // 7) 6-layout cap disables "+" button
      activeDom.dispatchWindowEvent("pagehide");
      activeDom.restore();
      const fullLayouts: LayoutSummary[] = Array.from(
        { length: MAX_USER_LAYOUTS_PER_CHANNEL },
        (_, i) => ({
          id: `v${i + 1}`,
          name: `Layout ${i + 1}`,
          maskCount: 0,
          active: i === 0,
          hasManualBoardRect: false,
        }),
      );
      const capHarness = mountPopupHarness({
        initialStatus: buildSamplePageStatus({
          activeVariantId: "v1",
          layouts: fullLayouts,
        }),
      });
      activeDom = capHarness.dom;
      await initPopupView();
      expect(activeDom.elementsById.get("kb-layout-new")!.disabled).toBe(true);
    });
  });

  describe("4. Mask rows, zero Redraw & single-open inline Style/Color drawer", () => {
    it("renders zero Redraw buttons, preserves hidden row eye contrast, enforces single-open drawer, mode constraints, 6 matte swatches, and #RRGGBB validation", async () => {
      let masks: MaskSummary[] = [
        {
          id: "m1_eval",
          role: "eval",
          style: "sampled",
          scope: "channel",
          hidden: false,
        },
        {
          id: "m2_other",
          role: "lines",
          style: "solid",
          solidVariant: "slate",
          customColor: "#12151c",
          scope: "channel",
          hidden: true,
        },
        {
          id: "auto:t1",
          role: "eval",
          style: "sampled",
          scope: "auto",
          hidden: false,
        },
      ];

      const harness = mountPopupHarness({
        initialStatus: buildSamplePageStatus({
          masks,
          maskCount: masks.length,
          autoMaskCount: 1,
        }),
        onMessage: (msg, getStatus, setStatus) => {
          const cur = getStatus()!;
          if (msg.type === "KB_UPDATE_MASK") {
            masks = masks.map((m) => {
              if (m.id !== msg.maskId) return m;
              const next: MaskSummary = {
                ...m,
                role: msg.role ?? m.role,
                style: msg.style ?? m.style,
                solidVariant: msg.solidVariant ?? m.solidVariant,
              };
              if (msg.customColor === null) {
                delete next.customColor;
              } else if (typeof msg.customColor === "string") {
                next.customColor = msg.customColor;
              }
              return next;
            });
            const nextStatus = { ...cur, masks };
            setStatus(nextStatus);
            return { ok: true, status: nextStatus };
          }
          return undefined;
        },
      });
      activeDom = harness.dom;

      await initPopupView();

      const listEl = activeDom.elementsById.get("kb-mask-list")!;
      expect(listEl.children).toHaveLength(3);

      // Zero Redraw buttons anywhere in the list!
      expect(listEl.querySelector(".kb-mask-action--redraw")).toBeNull();

      // Pointer-triggered role select blurs on change; keyboard change preserves focus.
      const roleSelect0 = listEl.children[0]!.querySelector(".kb-role-select")!;
      const roleBlurSpy = vi.spyOn(roleSelect0, "blur");
      roleSelect0.dispatch("keydown", { key: "ArrowDown" });
      roleSelect0.value = "lines";
      roleSelect0.dispatch("change");
      expect(roleBlurSpy).not.toHaveBeenCalled();
      await vi.waitFor(() => {
        expect(listEl.children[0]!.querySelector(".kb-role-select")!.value).toBe("lines");
      });
      const roleSelect0After = listEl.children[0]!.querySelector(".kb-role-select")!;
      const roleBlurSpy2 = vi.spyOn(roleSelect0After, "blur");
      roleSelect0After.dispatch("pointerdown");
      roleSelect0After.value = "eval";
      roleSelect0After.dispatch("change");
      expect(roleBlurSpy2).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => {
        expect(listEl.children[0]!.querySelector(".kb-role-select")!.value).toBe("eval");
      });

      // Preset color label map: #12151c displays "Midnight" (not raw hex), while #2b1e3a displays "#2b1e3a"
      expect(SOLID_COLOR_PRESET_LABELS).toEqual({
        "#1e222a": "Slate",
        "#000000": "Black",
        "#12151c": "Midnight",
        "#27272a": "Charcoal",
        "#262421": "Chess.com",
        "#161512": "Lichess",
      });
      expect(formatMaskStyleDisplay("solid", "slate", "#12151c").label).toBe("Midnight");
      expect(formatMaskStyleDisplay("solid", "slate", "#12151c").isHex).toBe(false);
      expect(formatMaskStyleDisplay("solid", "slate", "#2b1e3a").label).toBe("#2b1e3a");
      expect(formatMaskStyleDisplay("solid", "slate", "#2b1e3a").isHex).toBe(true);

      // Hidden row (m2_other, #12151c) displays "Midnight" preset label, enabled slashed Eye, and Delete button.
      const hiddenRow = listEl.children[1]!;
      expect(hiddenRow.classList.contains("kb-mask-item--hidden")).toBe(true);
      expect(hiddenRow.querySelector(".kb-style-trigger-label")!.textContent).toBe("Midnight");
      expect(hiddenRow.querySelector(".kb-style-trigger-hex")).toBeNull();
      const hiddenEye = hiddenRow.querySelector(".kb-row-btn--eye")!;
      expect(hiddenEye.disabled).toBe(false);
      expect(hiddenEye.getAttribute("aria-pressed")).toBe("true");

      // AUTO row renders plain read-only Eval label (no dropdown chevron) and trailing 24px spacer to align Eye rail.
      const autoRow = listEl.children[2]!;
      expect(autoRow.querySelector(".kb-role-select")).toBeNull();
      expect(autoRow.querySelector(".kb-role-label")!.textContent).toBe("Eval");
      expect(autoRow.querySelector(".kb-row-btn--eye")).not.toBeNull();
      expect(autoRow.querySelector(".kb-row-btn--del")).toBeNull();
      expect(autoRow.querySelector(".kb-row-btn-spacer")).not.toBeNull();

      // Open drawer on Row 0 (Eval + Match)
      const trigger0 = listEl.children[0]!.querySelector(".kb-style-trigger")!;
      trigger0.dispatch("click");

      const drawer0 = listEl.children[0]!.querySelector(".kb-style-drawer")!;
      expect(drawer0).not.toBeNull();
      // Blur disabled on Eval; Match enabled when canvas is ok; colors row hidden in Match mode.
      const modes0 = drawer0.querySelectorAll(".kb-drawer-mode-btn");
      expect(modes0.find((b) => b.textContent === "Match")!.disabled).toBe(false);
      expect(modes0.find((b) => b.textContent === "Solid")!.disabled).toBe(false);
      expect(modes0.find((b) => b.textContent === "Blur")!.disabled).toBe(true);
      expect(drawer0.querySelector(".kb-drawer-colors")).toBeNull();

      // Click Solid -> drawer STAYS OPEN across renderMaskList() refresh and shows 6 matte swatches!
      modes0.find((b) => b.textContent === "Solid")!.dispatch("click");
      await vi.waitFor(() => {
        expect(listEl.children[0]!.querySelector(".kb-drawer-colors")).not.toBeNull();
      });

      const swatches0 = listEl.children[0]!.querySelectorAll(".kb-swatch-btn");
      expect(swatches0).toHaveLength(MATTE_DARK_SWATCHES.length);
      expect(swatches0[0]!.classList.contains("kb-swatch-btn--active")).toBe(true);

      // Click Black (#000000) -> sends solidVariant: "black", customColor: null
      swatches0[1]!.dispatch("click");
      await vi.waitFor(() => {
        expect(
          harness.sentMessages.some(
            (m) =>
              m.type === "KB_UPDATE_MASK" &&
              m.maskId === "m1_eval" &&
              m.style === "solid" &&
              m.solidVariant === "black" &&
              m.customColor === null,
          ),
        ).toBe(true);
      });
      expect(listEl.children[0]!.querySelectorAll(".kb-swatch-btn")[1]!.classList.contains("kb-swatch-btn--active")).toBe(true);

      // Click Midnight (#12151c) -> sends solidVariant: "slate", customColor: "#12151c" and displays "Midnight"
      listEl.children[0]!.querySelectorAll(".kb-swatch-btn")[2]!.dispatch("click");
      await vi.waitFor(() => {
        expect(
          harness.sentMessages.some(
            (m) =>
              m.type === "KB_UPDATE_MASK" &&
              m.maskId === "m1_eval" &&
              m.style === "solid" &&
              m.solidVariant === "slate" &&
              m.customColor === "#12151c",
          ),
        ).toBe(true);
      });
      expect(listEl.children[0]!.querySelector(".kb-style-trigger-label")?.textContent).toBe("Midnight");

      // Open Row 1 (Other) -> closes Row 0 (single-open invariant) and enables Blur!
      const trigger1 = listEl.children[1]!.querySelector(".kb-style-trigger")!;
      trigger1.dispatch("click");
      expect(listEl.children[0]!.querySelector(".kb-style-drawer")).toBeNull();
      const drawer1 = listEl.children[1]!.querySelector(".kb-style-drawer")!;
      expect(drawer1).not.toBeNull();
      expect(
        drawer1.querySelectorAll(".kb-drawer-mode-btn").find((b) => b.textContent === "Blur")!.disabled,
      ).toBe(false);

      // Invalid hex input marks .kb-hex-field--invalid & aria-invalid="true" without sending KB_UPDATE_MASK
      const updateCountBeforeInvalid = harness.sentMessages.filter(
        (m) => m.type === "KB_UPDATE_MASK",
      ).length;
      const hexField = drawer1.querySelector(".kb-hex-field")!;
      const hexInput = drawer1.querySelector(".kb-hex-input")!;
      hexInput.value = "#1234";
      hexInput.dispatch("keydown", { key: "Enter" });
      expect(hexField.classList.contains("kb-hex-field--invalid")).toBe(true);
      expect(hexInput.getAttribute("aria-invalid")).toBe("true");
      expect(harness.sentMessages.filter((m) => m.type === "KB_UPDATE_MASK")).toHaveLength(
        updateCountBeforeInvalid,
      );

      // Valid custom hex commits on Enter and updates trigger label to #2b1e3a
      hexInput.value = "#2B1E3A";
      hexInput.dispatch("input");
      expect(hexField.classList.contains("kb-hex-field--invalid")).toBe(false);
      hexInput.dispatch("keydown", { key: "Enter" });
      await vi.waitFor(() => {
        expect(
          harness.sentMessages.some(
            (m) =>
              m.type === "KB_UPDATE_MASK" &&
              m.maskId === "m2_other" &&
              m.style === "solid" &&
              m.customColor === "#2b1e3a",
          ),
        ).toBe(true);
      });
      expect(listEl.children[1]!.querySelector(".kb-style-trigger-hex")?.textContent).toBe("#2b1e3a");

      // Escape closes drawer with preventDefault + stopPropagation without closing popup
      const escPrev = vi.fn();
      const escStop = vi.fn();
      listEl.children[1]!.querySelector(".kb-style-drawer")!.dispatch("keydown", {
        key: "Escape",
        preventDefault: escPrev,
        stopPropagation: escStop,
      });
      expect(listEl.children[1]!.querySelector(".kb-style-drawer")).toBeNull();
      expect(escPrev).toHaveBeenCalledTimes(1);
      expect(escStop).toHaveBeenCalledTimes(1);
    });

    it("disables Match mode in the drawer when canvasReadback is degraded", async () => {
      const harness = mountPopupHarness({
        initialStatus: buildSamplePageStatus({
          canvasReadback: "randomized",
          autoDetectActive: false,
          masks: [
            { id: "m1", role: "eval", style: "sampled", scope: "channel", hidden: false },
          ],
          maskCount: 1,
        }),
      });
      activeDom = harness.dom;

      await initPopupView();

      const listEl = activeDom.elementsById.get("kb-mask-list")!;
      listEl.children[0]!.querySelector(".kb-style-trigger")!.dispatch("click");
      const drawer = listEl.children[0]!.querySelector(".kb-style-drawer")!;
      const modes = drawer.querySelectorAll(".kb-drawer-mode-btn");
      expect(modes.find((b) => b.textContent === "Match")!.disabled).toBe(true);
      expect(modes.find((b) => b.textContent === "Solid")!.getAttribute("aria-pressed")).toBe("true");
      expect(modes.find((b) => b.textContent === "Blur")!.disabled).toBe(true);
    });
  });

  describe("5. Hover-highlight all 3 fixes", () => {
    it("highlights hidden rows & Eye button hover, preserves across DOM rebuild, retains on focusout while hovering, and suppresses while paused", async () => {
      let masks: MaskSummary[] = [
        { id: "m_visible", role: "eval", style: "solid", solidVariant: "slate", scope: "channel", hidden: false },
        { id: "m_hidden", role: "lines", style: "blur", scope: "channel", hidden: true },
      ];

      const harness = mountPopupHarness({
        initialStatus: buildSamplePageStatus({
          masks,
          maskCount: masks.length,
        }),
        onMessage: (msg, getStatus, setStatus) => {
          const cur = getStatus()!;
          if (msg.type === "KB_TOGGLE_MASK_HIDDEN") {
            masks = masks.map((m) => (m.id === msg.maskId ? { ...m, hidden: msg.hidden } : m));
            const nextStatus = { ...cur, masks };
            setStatus(nextStatus);
            return { ok: true, status: nextStatus };
          }
          return undefined;
        },
      });
      activeDom = harness.dom;

      await initPopupView();

      const listEl = activeDom.elementsById.get("kb-mask-list")!;
      const highlightEvents = () =>
        harness.sentMessages
          .filter((m): m is { type: "KB_HIGHLIGHT_MASK"; maskId: string | null } => m.type === "KB_HIGHLIGHT_MASK")
          .map((m) => m.maskId);

      // Fix 1: Hovering hidden row AND hovering directly on its Eye button sends KB_HIGHLIGHT_MASK("m_hidden")
      const hiddenRow = listEl.children[1]!;
      hiddenRow.dispatch("mouseenter");
      await vi.waitFor(() => {
        expect(highlightEvents().at(-1)).toBe("m_hidden");
      });

      listEl.dispatch("mouseleave");
      await vi.waitFor(() => {
        expect(highlightEvents().at(-1)).toBeNull();
      });

      hiddenRow.querySelector(".kb-row-btn--eye")!.dispatch("mouseenter");
      await vi.waitFor(() => {
        expect(highlightEvents().at(-1)).toBe("m_hidden");
      });

      // Fix 2: Clicking Eye rebuilds the DOM via renderMaskList() -> hover highlight is preserved & re-emitted!
      const countBeforeClick = highlightEvents().length;
      hiddenRow.querySelector(".kb-row-btn--eye")!.dispatch("click");
      await vi.waitFor(() => {
        expect(highlightEvents().length).toBeGreaterThan(countBeforeClick);
      });
      expect(highlightEvents().at(-1)).toBe("m_hidden");

      // Fix 3a: focusout while pointer is still hovering a mask <li> does NOT clear highlight!
      const countBeforeFocusOut = highlightEvents().length;
      listEl.dispatch("focusout", { relatedTarget: null });
      await Promise.resolve();
      await Promise.resolve();
      const afterFocusOut = highlightEvents().slice(countBeforeFocusOut);
      expect(afterFocusOut.includes(null)).toBe(false);

      // Fix 3b: focusout when CSS :hover matches li[data-mask-id]:hover also keeps highlight intact!
      listEl.dispatch("mouseleave");
      await vi.waitFor(() => {
        expect(highlightEvents().at(-1)).toBeNull();
      });
      const rebuiltHiddenRow = listEl.children[1]!;
      const origQuerySelector = listEl.querySelector.bind(listEl);
      listEl.querySelector = (selector: string) =>
        selector === "li[data-mask-id]:hover" ? rebuiltHiddenRow : origQuerySelector(selector);
      listEl.dispatch("focusout", { relatedTarget: null });
      await vi.waitFor(() => {
        expect(highlightEvents().at(-1)).toBe("m_hidden");
      });
      listEl.querySelector = origQuerySelector;

      // Leaving list when not hovered clears highlight cleanly.
      listEl.dispatch("mouseleave");
      await vi.waitFor(() => {
        expect(highlightEvents().at(-1)).toBeNull();
      });

      // Suppressed while paused: hovering paused row never emits non-null KB_HIGHLIGHT_MASK.
      activeDom.dispatchWindowEvent("pagehide");
      activeDom.restore();
      const pausedHarness = mountPopupHarness({
        initialStatus: buildSamplePageStatus({
          state: "paused",
          masks,
          maskCount: masks.length,
        }),
      });
      activeDom = pausedHarness.dom;
      await initPopupView();
      pausedHarness.sentMessages.length = 0;

      const pausedRow = activeDom.elementsById.get("kb-mask-list")!.children[0]!;
      pausedRow.dispatch("mouseenter");
      pausedRow.querySelector(".kb-row-btn--eye")!.dispatch("mouseenter");
      await Promise.resolve();
      await Promise.resolve();
      expect(
        pausedHarness.sentMessages.some(
          (m) => m.type === "KB_HIGHLIGHT_MASK" && m.maskId !== null,
        ),
      ).toBe(false);
    });
  });

  describe("6. Footer Hold E to peek contextual visibility", () => {
    it("shows Hold <key> to peek only when ready, not streamerMode, and masks or Board Focus are active", async () => {
      const cases: Array<{
        label: string;
        status: PageStatus;
        expectedVisible: boolean;
        expectedKey?: string;
      }> = [
        {
          label: "ready + masks + normal",
          status: buildSamplePageStatus({
            state: "ready",
            maskCount: 1,
            masks: [{ id: "m1", role: "eval", style: "sampled", scope: "channel" }],
            settings: { ...DEFAULT_USER_SETTINGS, peekKey: "q", streamerMode: false },
          }),
          expectedVisible: true,
          expectedKey: "Q",
        },
        {
          label: "ready + 0 masks + boardFocusActive",
          status: buildSamplePageStatus({
            state: "ready",
            maskCount: 0,
            masks: [],
            boardFocusEnabled: true,
            boardFocusActive: true,
          }),
          expectedVisible: true,
          expectedKey: "E",
        },
        {
          label: "ready + 0 masks + boardFocusInactive",
          status: buildSamplePageStatus({
            state: "ready",
            maskCount: 0,
            masks: [],
            boardFocusEnabled: false,
            boardFocusActive: false,
          }),
          expectedVisible: false,
        },
        {
          label: "ready + streamerMode",
          status: buildSamplePageStatus({
            state: "ready",
            maskCount: 1,
            masks: [{ id: "m1", role: "eval", style: "sampled", scope: "channel" }],
            settings: { ...DEFAULT_USER_SETTINGS, streamerMode: true },
          }),
          expectedVisible: false,
        },
        {
          label: "paused + frozen masks",
          status: buildSamplePageStatus({
            state: "paused",
            maskCount: 1,
            masks: [{ id: "m1", role: "eval", style: "sampled", scope: "channel" }],
          }),
          expectedVisible: false,
        },
        {
          label: "dormant",
          status: buildSamplePageStatus({
            state: "dormant_non_chess",
            maskCount: 0,
            masks: [],
          }),
          expectedVisible: false,
        },
      ];

      for (const tc of cases) {
        activeDom?.dispatchWindowEvent("pagehide");
        activeDom?.restore();
        const harness = mountPopupHarness({ initialStatus: tc.status });
        activeDom = harness.dom;
        await initPopupView();

        const hint = activeDom.elementsById.get("kb-peek-hint")!;
        const kbd = activeDom.elementsById.get("kb-peek-key-kbd")!;
        expect(hint.hidden, tc.label).toBe(!tc.expectedVisible);
        if (tc.expectedKey) {
          expect(kbd.textContent, tc.label).toBe(tc.expectedKey);
        }
      }
    });
  });

  describe("7. Options: Board Focus & On-Screen Controls persistence & Saved Channels multi-layout summary", () => {
    it("persists boardFocusStyle, boardFocusColor (swatches + validated hex), quickToggleEnabled, and quickToggleScope, and summarizes multi-layout presets", async () => {
      activeDom = installMockDom();
      registerOptionsDomV110(activeDom);

      const multiLayoutPreset: ChannelPreset = {
        schemaVersion: 1,
        platform: "youtube",
        channelId: "@gothamchess",
        displayName: "GothamChess",
        updatedAt: 1735689600000,
        activeVariantId: "v1",
        variants: [
          {
            id: "v1",
            name: "Default",
            masks: [
              { id: "m1", rect: { x: 0.1, y: 0.1, w: 0.03, h: 0.8 }, role: "eval", style: "sampled" },
              { id: "m2", rect: { x: 0.7, y: 0.1, w: 0.2, h: 0.2 }, role: "lines", style: "blur" },
            ],
          },
          {
            id: "v2",
            name: "Studio",
            masks: [
              { id: "m3", rect: { x: 0.05, y: 0.1, w: 0.03, h: 0.8 }, role: "eval", style: "solid", solidVariant: "slate" },
            ],
          },
        ],
      };

      const singleLayoutPreset: ChannelPreset = {
        schemaVersion: 1,
        platform: "twitch",
        channelId: "gmhikaru",
        displayName: "GMHikaru",
        updatedAt: 1735689600000,
        variants: [
          {
            id: "v1",
            name: "Default",
            masks: [
              { id: "m1", rect: { x: 0.1, y: 0.1, w: 0.03, h: 0.8 }, role: "eval", style: "sampled" },
              { id: "m2", rect: { x: 0.7, y: 0.1, w: 0.2, h: 0.2 }, role: "lines", style: "blur" },
            ],
          },
        ],
      };

      const syncStore = new Map<string, unknown>([
        [SETTINGS_STORAGE_KEY, { ...DEFAULT_USER_SETTINGS }],
        [createChannelPresetKey("youtube", "@gothamchess"), multiLayoutPreset],
        [createChannelPresetKey("twitch", "gmhikaru"), singleLayoutPreset],
      ]);

      const mockExt: ExtensionApi = {
        storage: {
          sync: createMockStorageArea(syncStore),
          local: createMockStorageArea(new Map()),
          onChanged: { addListener() {}, removeListener() {} },
        },
        runtime: {
          getURL: (p: string) => p,
          getManifest: () => ({ version: "1.1.0" }),
          sendMessage: async () => undefined,
          onMessage: { addListener() {}, removeListener() {} },
        },
      };
      installMockExtensionApi(mockExt);

      await initOptionsView();

      const solidRadio = activeDom.elementsById.get("opt-focus-style-solid")!;
      const frostedRadio = activeDom.elementsById.get("opt-focus-style-frosted")!;
      const colorRow = activeDom.elementsById.get("opt-focus-color-row")!;
      const swatchesWrap = activeDom.elementsById.get("opt-focus-swatches")!;
      const hexField = activeDom.elementsById.get("opt-focus-hex-field")!;
      const colorInput = activeDom.elementsById.get("opt-focus-color-input")!;
      const quickToggle = activeDom.elementsById.get("opt-quick-toggle")!;
      const scopeRow = activeDom.elementsById.get("opt-quick-toggle-scope-row")!;
      const scopeAll = activeDom.elementsById.get("opt-quick-scope-all")!;
      const scopeCustom = activeDom.elementsById.get("opt-quick-scope-custom")!;
      const scopeAuto = activeDom.elementsById.get("opt-quick-scope-auto")!;

      // Initial defaults: solid Matte, #12151c Midnight swatch active, quickToggle off & scope radios disabled.
      expect(solidRadio.checked).toBe(true);
      expect(colorInput.value).toBe(DEFAULT_BOARD_FOCUS_COLOR);
      expect(swatchesWrap.children).toHaveLength(6);
      expect(swatchesWrap.children[2]!.classList.contains("kb-swatch-btn--active")).toBe(true);
      expect(quickToggle.checked).toBe(false);
      expect(scopeRow.classList.contains("kb-field-row--disabled")).toBe(true);
      expect(scopeAll.disabled).toBe(true);
      expect(scopeCustom.disabled).toBe(true);
      expect(scopeAuto.disabled).toBe(true);

      // Click Lichess Dark swatch (#161512) -> persists boardFocusColor
      swatchesWrap.children[5]!.dispatch("click");
      await vi.waitFor(() => {
        const stored = syncStore.get(SETTINGS_STORAGE_KEY) as UserSettings;
        expect(stored.boardFocusColor).toBe("#161512");
      });
      expect(swatchesWrap.children[5]!.classList.contains("kb-swatch-btn--active")).toBe(true);
      expect(colorInput.value).toBe("#161512");

      // Invalid hex input shows error without mutating stored color
      colorInput.value = "not-a-hex";
      colorInput.dispatch("blur");
      expect(hexField.classList.contains("kb-hex-field--invalid")).toBe(true);
      expect(colorInput.getAttribute("aria-invalid")).toBe("true");
      expect((syncStore.get(SETTINGS_STORAGE_KEY) as UserSettings).boardFocusColor).toBe("#161512");

      // Valid custom hex commits on Enter
      colorInput.value = "#1B2230";
      colorInput.dispatch("input");
      colorInput.dispatch("keydown", { key: "Enter" });
      await vi.waitFor(() => {
        expect((syncStore.get(SETTINGS_STORAGE_KEY) as UserSettings).boardFocusColor).toBe("#1b2230");
      });

      // Switch to Frosted Dark -> disables color swatches & hex input cleanly
      solidRadio.checked = false;
      frostedRadio.checked = true;
      frostedRadio.dispatch("change");
      await vi.waitFor(() => {
        expect((syncStore.get(SETTINGS_STORAGE_KEY) as UserSettings).boardFocusStyle).toBe("frosted");
      });
      expect(colorRow.classList.contains("kb-field-row--disabled")).toBe(true);
      expect(colorInput.disabled).toBe(true);
      expect(swatchesWrap.children.every((btn) => btn.disabled)).toBe(true);

      // Enable On-Screen Eye Toggle -> enables scope radios & persists quickToggleScope
      quickToggle.checked = true;
      quickToggle.dispatch("change");
      await vi.waitFor(() => {
        expect((syncStore.get(SETTINGS_STORAGE_KEY) as UserSettings).quickToggleEnabled).toBe(true);
      });
      expect(scopeCustom.disabled).toBe(false);

      scopeAll.checked = false;
      scopeCustom.checked = true;
      scopeCustom.dispatch("change");
      await vi.waitFor(() => {
        expect((syncStore.get(SETTINGS_STORAGE_KEY) as UserSettings).quickToggleScope).toBe("custom");
      });

      // Saved Channels summary formats multi-layout vs single-layout concisely
      expect(summarizePresetMeta(multiLayoutPreset)).toBe("2 layouts · 3 masks");
      expect(summarizePresetMeta(singleLayoutPreset)).toBe("1 eval, 1 other");

      const presetsList = activeDom.elementsById.get("kb-presets-list")!;
      expect(presetsList.children).toHaveLength(2);
      const metaTexts = presetsList.children.map(
        (li) => li.querySelector(".kb-preset-meta")?.textContent ?? "",
      );
      expect(metaTexts.some((t) => t.startsWith("2 layouts · 3 masks · Updated "))).toBe(true);
      expect(metaTexts.some((t) => t.startsWith("1 eval, 1 other · Updated "))).toBe(true);
    });
  });

  describe("8. Static anti-pattern & DESIGN.md compliance checks", () => {
    it("has zero em-dashes, zero native color inputs, zero prompt/confirm, zero Redraw controls, and proper CSS scroll containment", () => {
      const ownedFiles = [
        "src/ui/popup/popup.html",
        "src/ui/popup/popup.css",
        "src/ui/popup/popup-view.ts",
        "src/ui/popup/mask-list-view.ts",
        "src/ui/options/options.html",
        "src/ui/options/options.css",
        "src/ui/options/options-view.ts",
        "src/ui/shared/ui-helpers.ts",
      ];

      for (const rel of ownedFiles) {
        const content = readFileSync(resolve(rootDir, rel), "utf8");
        expect(content, `${rel} contains Unicode em-dash`).not.toContain("\u2014");
        expect(content, `${rel} uses native color input`).not.toContain('type="color"');
        expect(content, `${rel} calls window.prompt`).not.toMatch(/\bwindow\.prompt\s*\(/);
        expect(content, `${rel} calls window.confirm`).not.toMatch(/\bwindow\.confirm\s*\(/);
        expect(content, `${rel} still references Redraw action`).not.toContain("kb-mask-action--redraw");
      }

      const popupHtml = readFileSync(resolve(rootDir, "src/ui/popup/popup.html"), "utf8");
      expect(popupHtml).toContain('<label id="kb-rule-label" for="kb-channel-rule" class="kb-rule-label" hidden>Rule</label>');
      expect(popupHtml).toContain('<option value="default">Default</option>');
      expect(popupHtml).toContain('<option value="allow">Always</option>');
      expect(popupHtml).toContain('<option value="block">Ignore</option>');
      expect(popupHtml).not.toContain("Rule: Default");
      expect(popupHtml).not.toContain("Rule: Always");
      expect(popupHtml).not.toContain("Rule: Ignore");

      const popupCss = readFileSync(resolve(rootDir, "src/ui/popup/popup.css"), "utf8");
      expect(popupCss).toContain("width: 360px;");
      expect(popupCss).toContain("max-height: 580px;");
      expect(popupCss).toContain("overflow: hidden;");
      expect(popupCss).toContain("overflow-y: auto;");
      expect(popupCss).toMatch(/\.kb-rule-select\s*\{[^}]*width:\s*82px;/);
      expect(popupCss).toMatch(/\.kb-context-subline\s*\{[^}]*color:\s*var\(--kb-text-muted\);/);
      expect(popupCss).toContain("border-color: var(--kb-accent);");
      expect(popupCss).toContain("box-shadow: 0 0 0 2px rgba(96, 165, 250, 0.2);");

      const optionsHtml = readFileSync(resolve(rootDir, "src/ui/options/options.html"), "utf8");
      const activationIdx = optionsHtml.indexOf("Activation &amp; Mask Appearance");
      const boardControlsIdx = optionsHtml.indexOf("Board Focus &amp; On-Screen Controls");
      const peekIdx = optionsHtml.indexOf("Peek, Guess the Eval &amp; Spoiler Shield");
      expect(activationIdx).toBeGreaterThan(-1);
      expect(boardControlsIdx).toBeGreaterThan(activationIdx);
      expect(peekIdx).toBeGreaterThan(boardControlsIdx);
      expect(optionsHtml).toContain('id="opt-quick-toggle"');
      expect(optionsHtml).toContain('role="switch"');
    });
  });
});
