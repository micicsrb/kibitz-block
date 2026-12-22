/**
 * Stateful manual/auto mask layout coordinator extracted from PlayerController.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * Owns channel presets (scoped to activeVariantId), per-channel layout CRUD builders,
 * ephemeral session masks, session/channel manual board rects, auto-detected masks,
 * style/color overrides, auto mute slots, suppressed auto rects, visible-only overlap
 * deduplication, and backward-compatible Share Code export payload assembly.
 */

import type { TrackedEvalBar } from "../core/cv/temporal.js";
import { normalizeRect } from "../core/geometry/content-rect.js";
import {
  filterOverlappingAutoMasks,
  rectsOverlapForMaskDedupe,
  resolveMaskVerificationMode,
} from "../core/presets/mask-merge.js";
import {
  countTotalPresetMasks,
  estimateChannelPresetSyncBytes,
  MAX_MASKS_PER_USER_LAYOUT,
  MAX_TOTAL_MASKS_PER_CHANNEL,
  MAX_USER_LAYOUTS_PER_CHANNEL,
  normalizeChannelPreset,
  normalizeOpaqueHexColor,
  sanitizeMaskStyle,
  SYNC_QUOTA_BYTES_PER_ITEM,
  updateMaskDefinition,
} from "../core/presets/schema.js";
import { encodeShareCode } from "../core/presets/share-code.js";
import type {
  ChannelPreset,
  LayoutSummary,
  LayoutVariant,
  MaskDefinition,
  MaskFillStyle,
  MaskRole,
  NormalizedRect,
  PlatformId,
  SolidColorVariant,
  UserSettings,
} from "../core/types.js";
import type { ChannelInfo } from "../platforms/adapter.js";
import type { MaskSummary } from "../platforms/webext/messaging.js";

const MAX_LAYOUT_NAME_LENGTH = 64;

export interface TaggedManualMask {
  mask: MaskDefinition;
  rawMaskId: string;
  variantIndex?: number;
  variantId?: string;
  scope: "channel" | "session";
  verificationMode: "verified" | "static";
}

export interface AutoMaskStyleOverride {
  id: string;
  rect: NormalizedRect;
  style: MaskFillStyle;
  solidVariant?: SolidColorVariant;
  customColor?: string | null;
}

export interface AutoSlotRef {
  id: string;
  rect: NormalizedRect;
}

export interface MaskUpdatePatch {
  role?: MaskRole;
  style?: MaskFillStyle;
  solidVariant?: SolidColorVariant;
  customColor?: string | null;
  rect?: NormalizedRect;
  verificationMode?: "verified" | "static";
  boardSide?: "left" | "right" | null;
  hidden?: boolean;
}

export interface ManualMaskUpdateResult {
  changed: boolean;
  updatedMask: MaskDefinition | null;
  nextPreset: ChannelPreset | null;
  rescanRecommended: boolean;
  shouldMarkVerified: boolean;
  error?: string;
}

export interface ManualMaskDeleteResult {
  found: boolean;
  nextPreset: ChannelPreset | null;
  shouldDeletePreset: boolean;
}

export interface ActiveMasksClearResult {
  clearedCount: number;
  nextPreset: ChannelPreset | null;
  shouldDeletePreset: boolean;
}

export type PresetBuildResult =
  | { ok: true; preset: ChannelPreset }
  | { ok: false; error: string };

export type LayoutSwitchResult =
  | { ok: true; preset: ChannelPreset; changed: boolean }
  | { ok: false; error: string };

export type LayoutCreateResult =
  | { ok: true; preset: ChannelPreset; createdVariantId: string }
  | { ok: false; error: string };

export type PresetUpdateOrDeleteResult =
  | { ok: true; nextPreset: ChannelPreset | null; shouldDeletePreset: boolean }
  | { ok: false; error: string };

export interface ShareCodeExportOptions {
  platform: PlatformId;
  channelId: string | null;
  channelDisplayName: string | null;
  autoDetectEffective: boolean;
  preserveFrozenAuto?: boolean;
  isVerifiedVisible: (maskId: string) => boolean;
}

function rectsEqual(a: NormalizedRect, b: NormalizedRect): boolean {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

function isDefaultLayoutName(name: string): boolean {
  return name === "Manual" || name === "Default";
}

function sanitizeRawLayoutName(rawName: string): string {
  return rawName.trim().replace(/\s+/g, " ").slice(0, MAX_LAYOUT_NAME_LENGTH);
}

function deduplicateLayoutName(baseName: string, takenNames: readonly string[]): string {
  const takenLower = new Set(takenNames.map((n) => n.trim().toLowerCase()));
  const cleanBase = baseName.slice(0, MAX_LAYOUT_NAME_LENGTH);
  if (!takenLower.has(cleanBase.toLowerCase())) {
    return cleanBase;
  }

  let suffixNum = 2;
  while (suffixNum < 1000) {
    const suffix = ` (${suffixNum})`;
    const truncated = cleanBase.slice(0, Math.max(1, MAX_LAYOUT_NAME_LENGTH - suffix.length)).trimEnd();
    const candidate = `${truncated}${suffix}`;
    if (!takenLower.has(candidate.toLowerCase())) {
      return candidate;
    }
    suffixNum += 1;
  }

  return `${cleanBase.slice(0, MAX_LAYOUT_NAME_LENGTH - 5)} (${Date.now() % 1000})`;
}

export class MaskLayoutState {
  private channelPreset: ChannelPreset | null = null;
  private sessionMasks: MaskDefinition[] = [];
  private sessionManualBoardRect: NormalizedRect | null = null;
  private autoMasks: MaskDefinition[] = [];
  private autoMaskStyleOverrides: AutoMaskStyleOverride[] = [];
  private mutedAutoSlots: AutoSlotRef[] = [];
  private suppressedAutoRects: NormalizedRect[] = [];

  resetRouteState(): void {
    this.channelPreset = null;
    this.sessionMasks = [];
    this.sessionManualBoardRect = null;
    this.autoMasks = [];
    this.autoMaskStyleOverrides = [];
    this.mutedAutoSlots = [];
    this.suppressedAutoRects = [];
  }

  getChannelPreset(): ChannelPreset | null {
    return this.channelPreset;
  }

  setChannelPreset(preset: ChannelPreset | null): void {
    this.channelPreset = preset;
  }

  getActiveVariant(): LayoutVariant | null {
    const idx = this.resolveActiveVariantIndex();
    if (idx < 0 || !this.channelPreset) return null;
    return this.channelPreset.variants[idx] ?? null;
  }

  getActiveVariantId(): string | null {
    return this.getActiveVariant()?.id ?? null;
  }

  getLayoutsSummary(): LayoutSummary[] {
    if (!this.channelPreset || this.channelPreset.variants.length === 0) {
      return [];
    }
    const activeIdx = this.resolveActiveVariantIndex();
    return this.channelPreset.variants.map((variant, idx) => ({
      id: variant.id,
      name: variant.name,
      maskCount: variant.masks.length,
      active: idx === activeIdx,
      hasManualBoardRect: Boolean(variant.manualBoardRect),
    }));
  }

  getSessionMasks(): readonly MaskDefinition[] {
    return this.sessionMasks;
  }

  addSessionMask(mask: MaskDefinition): void {
    this.sessionMasks = [...this.sessionMasks, mask];
  }

  getSessionManualBoardRect(): NormalizedRect | null {
    return this.sessionManualBoardRect;
  }

  setSessionManualBoardRect(rect: NormalizedRect | null): void {
    this.sessionManualBoardRect = rect ? normalizeRect(rect) : null;
  }

  getEffectiveManualBoardRect(): NormalizedRect | null {
    return this.sessionManualBoardRect ?? this.getActiveVariant()?.manualBoardRect ?? null;
  }

  getAutoMasks(): readonly MaskDefinition[] {
    return this.autoMasks;
  }

  setAutoMasks(masks: MaskDefinition[]): void {
    this.autoMasks = masks.slice();
  }

  clearAutoMasks(): void {
    this.autoMasks = [];
  }

  getSuppressedAutoRects(): readonly NormalizedRect[] {
    return this.suppressedAutoRects;
  }

  clearSuppressedAutoRects(): void {
    this.suppressedAutoRects = [];
  }

  clearAutoSuppressionsAndMutes(): void {
    this.suppressedAutoRects = [];
    this.mutedAutoSlots = [];
  }

  hasAutoMaskId(maskId: string): boolean {
    return this.autoMasks.some((mask) => mask.id === maskId);
  }

  /**
   * Returns true if ANY saved variant in channelPreset contains masks or a manualBoardRect,
   * so switching to an empty layout on a saved channel never drops Smart Auto recognition.
   */
  hasChannelPresetMasks(): boolean {
    if (!this.channelPreset) return false;
    return this.channelPreset.variants.some(
      (variant) => variant.masks.length > 0 || Boolean(variant.manualBoardRect),
    );
  }

  hasAnyStoredOrActiveMasks(): boolean {
    if (this.hasChannelPresetMasks()) return true;
    if (this.sessionMasks.length > 0) return true;
    if (this.sessionManualBoardRect !== null) return true;
    return this.autoMasks.length > 0;
  }

  private resolveActiveVariantIndex(): number {
    if (!this.channelPreset || this.channelPreset.variants.length === 0) {
      return -1;
    }
    const activeId = this.channelPreset.activeVariantId;
    if (typeof activeId === "string" && activeId.length > 0) {
      const idx = this.channelPreset.variants.findIndex((variant) => variant.id === activeId);
      if (idx !== -1) return idx;
    }
    return 0;
  }

  private shouldDeleteSingleEmptyVariant(
    variants: readonly LayoutVariant[],
    variant: LayoutVariant,
  ): boolean {
    return (
      variants.length === 1 &&
      variant.masks.length === 0 &&
      !variant.manualBoardRect &&
      isDefaultLayoutName(variant.name)
    );
  }

  computeVariantVerificationMode(masks: readonly MaskDefinition[]): "verified" | undefined {
    const evalMasks = masks.filter((m) => m.role === "eval");
    if (evalMasks.length === 0) return undefined;
    return evalMasks.every((m) => m.verificationMode === "verified") ? "verified" : undefined;
  }

  private withComputedVerificationMode(
    variant: LayoutVariant,
    masks: readonly MaskDefinition[],
  ): LayoutVariant {
    const mode = this.computeVariantVerificationMode(masks);
    const next: LayoutVariant = { ...variant, masks: [...masks] };
    if (mode === "verified") {
      next.verificationMode = "verified";
    } else {
      delete next.verificationMode;
    }
    return next;
  }

  private validatePresetWithinSyncQuota(preset: ChannelPreset): PresetBuildResult {
    const normalized = normalizeChannelPreset(preset);
    if (!normalized) {
      return { ok: false, error: "Invalid channel preset." };
    }
    if (countTotalPresetMasks(normalized.variants) > MAX_TOTAL_MASKS_PER_CHANNEL) {
      return {
        ok: false,
        error: `Maximum of ${MAX_TOTAL_MASKS_PER_CHANNEL} total masks per channel reached.`,
      };
    }
    if (estimateChannelPresetSyncBytes(normalized) >= SYNC_QUOTA_BYTES_PER_ITEM) {
      return {
        ok: false,
        error:
          "Channel preset exceeds the 8 KB sync storage limit. Delete unused masks or shorten layout names.",
      };
    }
    return { ok: true, preset: normalized };
  }

  /**
   * Allocate the lowest unused compact mask ID (`m1`, `m2`, ...) not colliding with
   * the active layout's masks or current session masks.
   */
  allocateCompactMaskId(): string {
    const usedIds = new Set<string>();
    const activeVariant = this.getActiveVariant();
    if (activeVariant) {
      for (const mask of activeVariant.masks) {
        usedIds.add(mask.id);
      }
    }
    for (const mask of this.sessionMasks) {
      usedIds.add(mask.id);
    }
    let idx = 1;
    while (usedIds.has(`m${idx}`)) {
      idx += 1;
    }
    return `m${idx}`;
  }

  /**
   * Return manual masks strictly scoped to the active layout variant plus ephemeral sessionMasks.
   * Assigns variantIndex: 0 for active-variant channel entries so downstream static-blocking
   * checks remain scoped to the active layout without cross-layout bleed.
   */
  getAllManualMasks(): TaggedManualMask[] {
    const out: TaggedManualMask[] = [];
    const activeVariant = this.getActiveVariant();

    if (activeVariant) {
      const usedIds = new Set<string>();
      for (const mask of activeVariant.masks) {
        let runtimeId = mask.id;
        let suffix = 2;
        while (usedIds.has(runtimeId)) {
          runtimeId = `${activeVariant.id}::${mask.id}_${suffix++}`;
        }
        usedIds.add(runtimeId);
        const runtimeMask = runtimeId === mask.id ? mask : { ...mask, id: runtimeId };
        out.push({
          mask: runtimeMask,
          rawMaskId: mask.id,
          variantIndex: 0,
          variantId: activeVariant.id,
          scope: "channel",
          verificationMode: resolveMaskVerificationMode(mask, activeVariant),
        });
      }
    }

    for (const mask of this.sessionMasks) {
      out.push({
        mask,
        rawMaskId: mask.id,
        scope: "session",
        verificationMode: resolveMaskVerificationMode(mask, null),
      });
    }

    return out;
  }

  findManualMask(maskId: string, scope?: "channel" | "session"): TaggedManualMask | undefined {
    return this.getAllManualMasks().find(
      (entry) => entry.mask.id === maskId && (scope === undefined || entry.scope === scope),
    );
  }

  selectVisibleManualMasks(
    manual: readonly TaggedManualMask[],
    autoDetectEffective: boolean,
    isVerifiedVisible: (maskId: string) => boolean,
  ): MaskDefinition[] {
    if (!autoDetectEffective) {
      return manual.filter((entry) => !entry.mask.hidden).map((entry) => entry.mask);
    }

    const visible: MaskDefinition[] = [];
    for (const entry of manual) {
      if (entry.mask.hidden) continue;
      if (entry.verificationMode === "verified") {
        if (isVerifiedVisible(entry.mask.id)) {
          visible.push(entry.mask);
        }
      } else {
        visible.push(entry.mask);
      }
    }
    return visible;
  }

  getVisibleManualMasks(
    autoDetectEffective: boolean,
    isVerifiedVisible: (maskId: string) => boolean,
  ): MaskDefinition[] {
    return this.selectVisibleManualMasks(
      this.getAllManualMasks(),
      autoDetectEffective,
      isVerifiedVisible,
    );
  }

  /**
   * Deduplicate tracked auto masks strictly against currently active, visible manual masks
   * (never against hidden manual masks or unverified manual eval masks).
   * Preserves frozen auto masks during a non-destructive Pause when `preserveFrozenAuto` is true.
   */
  getTrackedAutoMasks(
    visibleManualMasks: readonly MaskDefinition[],
    autoDetectEffective: boolean,
    options?: { preserveFrozenAuto?: boolean },
  ): MaskDefinition[] {
    const allowAuto = autoDetectEffective || Boolean(options?.preserveFrozenAuto);
    if (!allowAuto || this.autoMasks.length === 0) {
      return [];
    }
    return filterOverlappingAutoMasks(
      visibleManualMasks,
      this.autoMasks,
      this.suppressedAutoRects,
    );
  }

  getVisibleAutoMasks(
    visibleManualMasks: readonly MaskDefinition[],
    autoDetectEffective: boolean,
    options?: { preserveFrozenAuto?: boolean },
  ): MaskDefinition[] {
    return this.getTrackedAutoMasks(visibleManualMasks, autoDetectEffective, options).filter(
      (mask) => !this.isAutoMaskMuted(mask),
    );
  }

  getRenderedMasks(
    autoDetectEffective: boolean,
    isVerifiedVisible: (maskId: string) => boolean,
  ): MaskDefinition[] {
    const manualEntries = this.getAllManualMasks();
    const visibleManual = this.selectVisibleManualMasks(
      manualEntries,
      autoDetectEffective,
      isVerifiedVisible,
    );
    const visibleAuto = this.getVisibleAutoMasks(visibleManual, autoDetectEffective);
    if (visibleAuto.length === 0) return visibleManual;
    return [...visibleManual, ...visibleAuto];
  }

  buildMaskSummaries(
    autoDetectEffective: boolean,
    isVerifiedVisible: (maskId: string) => boolean,
    options?: { preserveFrozenAuto?: boolean },
  ): MaskSummary[] {
    const preserveFrozenAuto = Boolean(options?.preserveFrozenAuto);
    const summaries: MaskSummary[] = [];
    const manual = this.getAllManualMasks();
    for (const item of manual) {
      const customColor =
        item.mask.style === "solid" ? normalizeOpaqueHexColor(item.mask.customColor) : undefined;
      summaries.push({
        id: item.mask.id,
        role: item.mask.role,
        style: item.mask.style,
        solidVariant: item.mask.solidVariant,
        ...(customColor ? { customColor } : {}),
        scope: item.scope,
        verificationMode: item.verificationMode,
        label: item.mask.label,
        hidden: Boolean(item.mask.hidden),
      });
    }

    const visibleManual = this.selectVisibleManualMasks(
      manual,
      autoDetectEffective || preserveFrozenAuto,
      isVerifiedVisible,
    );
    const trackedAuto = this.getTrackedAutoMasks(visibleManual, autoDetectEffective, {
      preserveFrozenAuto,
    });
    for (const mask of trackedAuto) {
      const customColor =
        mask.style === "solid" ? normalizeOpaqueHexColor(mask.customColor) : undefined;
      summaries.push({
        id: mask.id,
        role: mask.role,
        style: mask.style,
        solidVariant: mask.solidVariant,
        ...(customColor ? { customColor } : {}),
        scope: "auto",
        verificationMode: "verified",
        label: mask.label,
        hidden: this.isAutoMaskMuted(mask),
      });
    }

    return summaries;
  }

  findAutoMaskStyleOverride(
    mask: Pick<MaskDefinition, "id" | "rect">,
  ): AutoMaskStyleOverride | undefined {
    return this.autoMaskStyleOverrides.find(
      (slot) => slot.id === mask.id || rectsOverlapForMaskDedupe(mask.rect, slot.rect),
    );
  }

  upsertAutoMaskStyleOverride(
    mask: Pick<MaskDefinition, "id" | "rect">,
    style: MaskFillStyle,
    solidVariant?: SolidColorVariant,
    customColor?: string | null,
  ): void {
    const safeStyle = sanitizeMaskStyle("eval", style);
    const normalizedColor =
      safeStyle === "solid" ? normalizeOpaqueHexColor(customColor) : undefined;
    const effectiveSolidVariant: SolidColorVariant | undefined =
      safeStyle === "solid"
        ? (solidVariant ?? (normalizedColor ? "slate" : undefined))
        : undefined;
    const nextSlot: AutoMaskStyleOverride = {
      id: mask.id,
      rect: mask.rect,
      style: safeStyle,
      ...(effectiveSolidVariant ? { solidVariant: effectiveSolidVariant } : {}),
      ...(normalizedColor ? { customColor: normalizedColor } : {}),
    };
    this.autoMaskStyleOverrides = [
      ...this.autoMaskStyleOverrides.filter(
        (slot) => slot.id !== mask.id && !rectsOverlapForMaskDedupe(mask.rect, slot.rect),
      ),
      nextSlot,
    ];
  }

  isAutoMaskMuted(mask: Pick<MaskDefinition, "id" | "rect">): boolean {
    return this.mutedAutoSlots.some(
      (slot) => slot.id === mask.id || rectsOverlapForMaskDedupe(mask.rect, slot.rect),
    );
  }

  setAutoMaskMuted(maskId: string, hidden: boolean): boolean {
    const target = this.autoMasks.find((m) => m.id === maskId);
    if (hidden) {
      if (target && !this.isAutoMaskMuted(target)) {
        this.mutedAutoSlots.push({ id: target.id, rect: target.rect });
        return true;
      }
      return false;
    }

    const prevLen = this.mutedAutoSlots.length;
    this.mutedAutoSlots = this.mutedAutoSlots.filter((slot) => {
      if (slot.id === maskId) return false;
      if (target && rectsOverlapForMaskDedupe(slot.rect, target.rect)) return false;
      return true;
    });
    return this.mutedAutoSlots.length !== prevLen;
  }

  updateAutoMaskStyle(
    maskId: string,
    style: MaskFillStyle | undefined,
    solidVariant: SolidColorVariant | undefined,
    settings: UserSettings,
    customColor?: string | null,
  ): boolean {
    const existing = this.autoMasks.find((m) => m.id === maskId);
    if (!existing) return false;

    const prevOverride = this.findAutoMaskStyleOverride(existing);
    const safeStyle = sanitizeMaskStyle("eval", style ?? existing.style);

    let nextSolidVariant: SolidColorVariant | undefined;
    let nextCustomColor: string | null | undefined;
    if (safeStyle === "solid") {
      if (customColor === null) {
        nextCustomColor = null;
      } else if (customColor !== undefined) {
        const normalized = normalizeOpaqueHexColor(customColor);
        nextCustomColor =
          normalized ?? normalizeOpaqueHexColor(prevOverride?.customColor ?? existing.customColor);
      } else {
        nextCustomColor = normalizeOpaqueHexColor(
          prevOverride?.customColor ?? existing.customColor,
        );
      }
      nextSolidVariant =
        solidVariant ??
        prevOverride?.solidVariant ??
        existing.solidVariant ??
        (nextCustomColor ? "slate" : settings.defaultSolidVariant);
    } else {
      nextSolidVariant = undefined;
      nextCustomColor = null;
    }

    this.upsertAutoMaskStyleOverride(existing, safeStyle, nextSolidVariant, nextCustomColor);
    this.refreshAutoMaskStylesFromSettings(settings);
    return true;
  }

  refreshAutoMaskStylesFromSettings(settings: UserSettings): void {
    const defaultStyle = sanitizeMaskStyle("eval", settings.defaultMaskStyle);
    this.autoMasks = this.autoMasks.map((mask) => {
      const override = this.findAutoMaskStyleOverride(mask);
      const style = sanitizeMaskStyle("eval", override?.style ?? defaultStyle);
      const next: MaskDefinition = {
        ...mask,
        style,
      };
      if (style === "solid") {
        const customColor = normalizeOpaqueHexColor(override?.customColor);
        next.solidVariant =
          override?.solidVariant ?? (customColor ? "slate" : settings.defaultSolidVariant);
        if (customColor) {
          next.customColor = customColor;
        } else {
          delete next.customColor;
        }
      } else {
        delete next.solidVariant;
        delete next.customColor;
      }
      return next;
    });
  }

  materializeAutoMasks(bars: readonly TrackedEvalBar[], settings: UserSettings): MaskDefinition[] {
    const defaultStyle = sanitizeMaskStyle("eval", settings.defaultMaskStyle);
    return bars.map((bar) => {
      const id = `auto:${bar.id}`;
      const override = this.findAutoMaskStyleOverride({ id, rect: bar.rect });
      const style = sanitizeMaskStyle("eval", override?.style ?? defaultStyle);
      const mask: MaskDefinition = {
        id,
        rect: bar.rect,
        role: "eval",
        style,
        boardSide: bar.boardSide,
        verificationMode: "verified",
      };
      if (style === "solid") {
        const customColor = normalizeOpaqueHexColor(override?.customColor);
        mask.solidVariant =
          override?.solidVariant ?? (customColor ? "slate" : settings.defaultSolidVariant);
        if (customColor) {
          mask.customColor = customColor;
        }
      }
      return mask;
    });
  }

  /**
   * Apply latest locked CV bars against strictly visible manual masks and return
   * the non-muted auto masks ready for overlay rendering.
   */
  applyAutoBars(
    bars: readonly TrackedEvalBar[],
    visibleManualMasks: readonly MaskDefinition[],
    settings: UserSettings,
  ): MaskDefinition[] {
    const nextAutoMasks = this.materializeAutoMasks(bars, settings);
    this.autoMasks = filterOverlappingAutoMasks(
      visibleManualMasks,
      nextAutoMasks,
      this.suppressedAutoRects,
    );
    return this.autoMasks.filter((mask) => !this.isAutoMaskMuted(mask));
  }

  buildPresetWithAddedMask(
    platform: PlatformId,
    channel: ChannelInfo,
    newMask: MaskDefinition,
  ): PresetBuildResult {
    const displayName = channel.displayName ?? this.channelPreset?.displayName;

    if (!this.channelPreset || this.channelPreset.variants.length === 0) {
      const initialVariant = this.withComputedVerificationMode(
        {
          id: "v1",
          name: "Default",
          masks: [newMask],
        },
        [newMask],
      );
      return this.validatePresetWithinSyncQuota({
        schemaVersion: 1,
        platform,
        channelId: channel.channelId,
        ...(displayName ? { displayName } : {}),
        variants: [initialVariant],
        activeVariantId: initialVariant.id,
        updatedAt: Date.now(),
      });
    }

    const activeIdx = this.resolveActiveVariantIndex();
    const activeVariant = this.channelPreset.variants[activeIdx]!;
    if (activeVariant.masks.length >= MAX_MASKS_PER_USER_LAYOUT) {
      return {
        ok: false,
        error: `Maximum of ${MAX_MASKS_PER_USER_LAYOUT} masks per layout reached.`,
      };
    }

    if (countTotalPresetMasks(this.channelPreset.variants) >= MAX_TOTAL_MASKS_PER_CHANNEL) {
      return {
        ok: false,
        error: `Maximum of ${MAX_TOTAL_MASKS_PER_CHANNEL} total masks per channel reached.`,
      };
    }

    const combined = [...activeVariant.masks, newMask];
    const updatedActiveVariant = this.withComputedVerificationMode(activeVariant, combined);
    const nextVariants = this.channelPreset.variants.map((variant, idx) =>
      idx === activeIdx ? updatedActiveVariant : variant,
    );

    return this.validatePresetWithinSyncQuota({
      schemaVersion: 1,
      platform,
      channelId: channel.channelId,
      ...(displayName ? { displayName } : {}),
      variants: nextVariants,
      activeVariantId: activeVariant.id,
      updatedAt: Date.now(),
    });
  }

  buildPresetWithSwitchedLayout(variantId: string): LayoutSwitchResult {
    if (!this.channelPreset || this.channelPreset.variants.length === 0) {
      return { ok: false, error: "No saved layouts for this channel." };
    }
    const target = this.channelPreset.variants.find((variant) => variant.id === variantId);
    if (!target) {
      return { ok: false, error: `Layout "${variantId}" not found.` };
    }
    const currentActiveId = this.getActiveVariantId();
    const changed = currentActiveId !== target.id;
    return {
      ok: true,
      changed,
      preset: {
        ...this.channelPreset,
        activeVariantId: target.id,
        updatedAt: changed ? Date.now() : this.channelPreset.updatedAt,
      },
    };
  }

  buildPresetWithCreatedLayout(
    platform: PlatformId,
    channel: ChannelInfo,
    rawName: string,
  ): LayoutCreateResult {
    const displayName = channel.displayName ?? this.channelPreset?.displayName;

    if (!this.channelPreset || this.channelPreset.variants.length === 0) {
      const defaultVariant: LayoutVariant = {
        id: "v1",
        name: "Default",
        masks: [],
      };
      const cleaned = sanitizeRawLayoutName(rawName);
      const baseName = cleaned.length > 0 ? cleaned : "Layout 2";
      const createdName = deduplicateLayoutName(baseName, [defaultVariant.name]);
      const createdVariant: LayoutVariant = {
        id: "v2",
        name: createdName,
        masks: [],
      };
      const validated = this.validatePresetWithinSyncQuota({
        schemaVersion: 1,
        platform,
        channelId: channel.channelId,
        ...(displayName ? { displayName } : {}),
        variants: [defaultVariant, createdVariant],
        activeVariantId: createdVariant.id,
        updatedAt: Date.now(),
      });
      if (!validated.ok) return validated;
      return {
        ok: true,
        createdVariantId: createdVariant.id,
        preset: validated.preset,
      };
    }

    if (this.channelPreset.variants.length >= MAX_USER_LAYOUTS_PER_CHANNEL) {
      return {
        ok: false,
        error: `Maximum of ${MAX_USER_LAYOUTS_PER_CHANNEL} layouts per channel reached.`,
      };
    }

    const existingIds = new Set(this.channelPreset.variants.map((v) => v.id));
    let nextIdNum = 1;
    while (existingIds.has(`v${nextIdNum}`)) {
      nextIdNum += 1;
    }
    const createdVariantId = `v${nextIdNum}`;

    const existingNames = this.channelPreset.variants.map((v) => v.name);
    const cleaned = sanitizeRawLayoutName(rawName);
    const baseName = cleaned.length > 0 ? cleaned : `Layout ${this.channelPreset.variants.length + 1}`;
    const createdName = deduplicateLayoutName(baseName, existingNames);

    const createdVariant: LayoutVariant = {
      id: createdVariantId,
      name: createdName,
      masks: [],
    };

    const validated = this.validatePresetWithinSyncQuota({
      schemaVersion: 1,
      platform,
      channelId: channel.channelId,
      ...(displayName ? { displayName } : {}),
      variants: [...this.channelPreset.variants, createdVariant],
      activeVariantId: createdVariantId,
      updatedAt: Date.now(),
    });
    if (!validated.ok) return validated;
    return {
      ok: true,
      createdVariantId,
      preset: validated.preset,
    };
  }

  buildPresetWithRenamedLayout(variantId: string, rawName: string): PresetBuildResult {
    if (!this.channelPreset || this.channelPreset.variants.length === 0) {
      return { ok: false, error: "No saved layouts for this channel." };
    }
    const targetIdx = this.channelPreset.variants.findIndex((variant) => variant.id === variantId);
    if (targetIdx === -1) {
      return { ok: false, error: `Layout "${variantId}" not found.` };
    }

    const cleaned = sanitizeRawLayoutName(rawName);
    if (cleaned.length === 0) {
      return { ok: false, error: "Layout name cannot be empty." };
    }

    const otherNames = this.channelPreset.variants
      .filter((_, idx) => idx !== targetIdx)
      .map((v) => v.name);
    const nextName = deduplicateLayoutName(cleaned, otherNames);

    const nextVariants = this.channelPreset.variants.map((variant, idx) =>
      idx === targetIdx ? { ...variant, name: nextName } : variant,
    );
    const activeId = this.getActiveVariantId() ?? nextVariants[0]!.id;

    return this.validatePresetWithinSyncQuota({
      ...this.channelPreset,
      variants: nextVariants,
      activeVariantId: activeId,
      updatedAt: Date.now(),
    });
  }

  buildPresetAfterDeleteLayout(variantId: string): PresetUpdateOrDeleteResult {
    if (!this.channelPreset || this.channelPreset.variants.length === 0) {
      return { ok: false, error: "No saved layouts for this channel." };
    }
    const targetIdx = this.channelPreset.variants.findIndex((variant) => variant.id === variantId);
    if (targetIdx === -1) {
      return { ok: false, error: `Layout "${variantId}" not found.` };
    }

    const remaining = this.channelPreset.variants.filter((_, idx) => idx !== targetIdx);
    if (remaining.length === 0) {
      return {
        ok: true,
        nextPreset: null,
        shouldDeletePreset: true,
      };
    }

    const currentActiveId = this.getActiveVariantId();
    const nextActiveId =
      currentActiveId &&
      currentActiveId !== variantId &&
      remaining.some((v) => v.id === currentActiveId)
        ? currentActiveId
        : remaining[0]!.id;

    return {
      ok: true,
      nextPreset: {
        ...this.channelPreset,
        variants: remaining,
        activeVariantId: nextActiveId,
        updatedAt: Date.now(),
      },
      shouldDeletePreset: false,
    };
  }

  buildPresetWithManualBoardRect(
    platform: PlatformId,
    channel: ChannelInfo,
    rect: NormalizedRect | null,
  ): PresetUpdateOrDeleteResult {
    const displayName = channel.displayName ?? this.channelPreset?.displayName;

    if (rect !== null) {
      const normalized = normalizeRect(rect);
      if (!normalized) {
        return { ok: false, error: "Invalid manual board rectangle." };
      }

      if (!this.channelPreset || this.channelPreset.variants.length === 0) {
        const defaultVariant: LayoutVariant = {
          id: "v1",
          name: "Default",
          masks: [],
          manualBoardRect: normalized,
        };
        const validated = this.validatePresetWithinSyncQuota({
          schemaVersion: 1,
          platform,
          channelId: channel.channelId,
          ...(displayName ? { displayName } : {}),
          variants: [defaultVariant],
          activeVariantId: defaultVariant.id,
          updatedAt: Date.now(),
        });
        if (!validated.ok) return validated;
        return {
          ok: true,
          nextPreset: validated.preset,
          shouldDeletePreset: false,
        };
      }

      const activeIdx = this.resolveActiveVariantIndex();
      const activeVariant = this.channelPreset.variants[activeIdx]!;
      const updatedVariant: LayoutVariant = {
        ...activeVariant,
        manualBoardRect: normalized,
      };
      const nextVariants = this.channelPreset.variants.map((variant, idx) =>
        idx === activeIdx ? updatedVariant : variant,
      );

      const validated = this.validatePresetWithinSyncQuota({
        schemaVersion: 1,
        platform,
        channelId: channel.channelId,
        ...(displayName ? { displayName } : {}),
        variants: nextVariants,
        activeVariantId: activeVariant.id,
        updatedAt: Date.now(),
      });
      if (!validated.ok) return validated;
      return {
        ok: true,
        nextPreset: validated.preset,
        shouldDeletePreset: false,
      };
    }

    // Clearing manualBoardRect on the active variant.
    if (!this.channelPreset || this.channelPreset.variants.length === 0) {
      return { ok: true, nextPreset: null, shouldDeletePreset: false };
    }

    const activeIdx = this.resolveActiveVariantIndex();
    const activeVariant = this.channelPreset.variants[activeIdx]!;
    const updatedVariant: LayoutVariant = { ...activeVariant };
    delete updatedVariant.manualBoardRect;

    if (this.shouldDeleteSingleEmptyVariant(this.channelPreset.variants, updatedVariant)) {
      return { ok: true, nextPreset: null, shouldDeletePreset: true };
    }

    const nextVariants = this.channelPreset.variants.map((variant, idx) =>
      idx === activeIdx ? updatedVariant : variant,
    );

    return {
      ok: true,
      nextPreset: {
        ...this.channelPreset,
        variants: nextVariants,
        activeVariantId: activeVariant.id,
        updatedAt: Date.now(),
      },
      shouldDeletePreset: false,
    };
  }

  updateSessionMask(
    maskId: string,
    resolvePatch: (existing: MaskDefinition) => MaskUpdatePatch,
    defaultSolidVariant: SolidColorVariant,
  ): ManualMaskUpdateResult {
    let changed = false;
    let updatedMask: MaskDefinition | null = null;
    let rescanRecommended = false;
    let shouldMarkVerified = false;

    this.sessionMasks = this.sessionMasks.map((mask) => {
      if (mask.id !== maskId) return mask;
      const effectivePatch = resolvePatch(mask);
      const next = updateMaskDefinition(mask, effectivePatch, defaultSolidVariant);
      if (!next) return mask;
      changed = true;
      updatedMask = next;
      const analysis = this.analyzeManualMaskMutation(mask, next, effectivePatch);
      rescanRecommended = analysis.rescanRecommended;
      shouldMarkVerified = analysis.shouldMarkVerified;
      return next;
    });

    return {
      changed,
      updatedMask,
      nextPreset: null,
      rescanRecommended,
      shouldMarkVerified,
    };
  }

  buildPresetWithUpdatedMask(
    maskId: string,
    resolvePatch: (existing: MaskDefinition) => MaskUpdatePatch,
    defaultSolidVariant: SolidColorVariant,
  ): ManualMaskUpdateResult {
    if (!this.channelPreset || this.channelPreset.variants.length === 0) {
      return {
        changed: false,
        updatedMask: null,
        nextPreset: null,
        rescanRecommended: false,
        shouldMarkVerified: false,
      };
    }

    const activeIdx = this.resolveActiveVariantIndex();
    const variant = this.channelPreset.variants[activeIdx];
    const tagged = this.findManualMask(maskId, "channel");
    if (!variant || !tagged) {
      return {
        changed: false,
        updatedMask: null,
        nextPreset: null,
        rescanRecommended: false,
        shouldMarkVerified: false,
      };
    }

    const targetRawMaskId = tagged.rawMaskId;
    let changed = false;
    let updatedMask: MaskDefinition | null = null;
    let rescanRecommended = false;
    let shouldMarkVerified = false;

    const nextMasks = variant.masks.map((mask) => {
      if (mask.id !== targetRawMaskId) return mask;
      const effectivePatch = resolvePatch(mask);
      const next = updateMaskDefinition(mask, effectivePatch, defaultSolidVariant);
      if (!next) return mask;
      changed = true;
      updatedMask = next;
      const analysis = this.analyzeManualMaskMutation(mask, next, effectivePatch);
      rescanRecommended = analysis.rescanRecommended;
      shouldMarkVerified = analysis.shouldMarkVerified;
      return next;
    });

    if (!changed) {
      return {
        changed: false,
        updatedMask: null,
        nextPreset: null,
        rescanRecommended: false,
        shouldMarkVerified: false,
      };
    }

    const nextVariants = this.channelPreset.variants.map((v, idx) =>
      idx === activeIdx ? this.withComputedVerificationMode(v, nextMasks) : v,
    );

    const validated = this.validatePresetWithinSyncQuota({
      ...this.channelPreset,
      variants: nextVariants,
      activeVariantId: variant.id,
      updatedAt: Date.now(),
    });
    if (!validated.ok) {
      return {
        changed: false,
        updatedMask: null,
        nextPreset: null,
        rescanRecommended: false,
        shouldMarkVerified: false,
        error: validated.error,
      };
    }

    return {
      changed: true,
      updatedMask,
      nextPreset: validated.preset,
      rescanRecommended,
      shouldMarkVerified,
    };
  }

  deleteSessionMask(maskId: string): boolean {
    const prevLen = this.sessionMasks.length;
    this.sessionMasks = this.sessionMasks.filter((mask) => mask.id !== maskId);
    return this.sessionMasks.length !== prevLen;
  }

  buildPresetAfterDeleteMask(maskId: string): ManualMaskDeleteResult {
    if (!this.channelPreset || this.channelPreset.variants.length === 0) {
      return { found: false, nextPreset: null, shouldDeletePreset: false };
    }

    const activeIdx = this.resolveActiveVariantIndex();
    const variant = this.channelPreset.variants[activeIdx];
    const tagged = this.findManualMask(maskId, "channel");
    if (!variant || !tagged) {
      return { found: false, nextPreset: null, shouldDeletePreset: false };
    }

    const remaining = variant.masks.filter((m) => m.id !== tagged.rawMaskId);
    if (remaining.length === variant.masks.length) {
      return { found: false, nextPreset: null, shouldDeletePreset: false };
    }

    const updatedVariant: LayoutVariant =
      remaining.length === 0
        ? (() => {
            const copy: LayoutVariant = { ...variant, masks: [] };
            delete copy.verificationMode;
            return copy;
          })()
        : this.withComputedVerificationMode(variant, remaining);

    if (this.shouldDeleteSingleEmptyVariant(this.channelPreset.variants, updatedVariant)) {
      return { found: true, nextPreset: null, shouldDeletePreset: true };
    }

    const nextVariants = this.channelPreset.variants.map((v, idx) =>
      idx === activeIdx ? updatedVariant : v,
    );

    return {
      found: true,
      nextPreset: {
        ...this.channelPreset,
        variants: nextVariants,
        activeVariantId: variant.id,
        updatedAt: Date.now(),
      },
      shouldDeletePreset: false,
    };
  }

  /**
   * Clear all manual masks in the active layout variant plus ephemeral sessionMasks
   * and suppressedAutoRects. Preserves other layout variants, explicit user-named empty
   * layouts, and layouts holding a manualBoardRect.
   */
  buildPresetAfterClearActiveMasks(): ActiveMasksClearResult {
    const activeIdx = this.resolveActiveVariantIndex();
    const activeVariant =
      activeIdx >= 0 && this.channelPreset ? this.channelPreset.variants[activeIdx]! : null;
    const activeMaskCount = activeVariant?.masks.length ?? 0;
    const sessionMaskCount = this.sessionMasks.length;
    const clearedCount = activeMaskCount + sessionMaskCount;

    this.sessionMasks = [];
    this.suppressedAutoRects = [];

    if (!this.channelPreset || !activeVariant || activeMaskCount === 0) {
      return {
        clearedCount,
        nextPreset: this.channelPreset,
        shouldDeletePreset: false,
      };
    }

    const clearedVariant: LayoutVariant = { ...activeVariant, masks: [] };
    delete clearedVariant.verificationMode;

    if (this.shouldDeleteSingleEmptyVariant(this.channelPreset.variants, clearedVariant)) {
      return {
        clearedCount,
        nextPreset: null,
        shouldDeletePreset: true,
      };
    }

    const nextVariants = this.channelPreset.variants.map((v, idx) =>
      idx === activeIdx ? clearedVariant : v,
    );

    return {
      clearedCount,
      nextPreset: {
        ...this.channelPreset,
        variants: nextVariants,
        activeVariantId: activeVariant.id,
        updatedAt: Date.now(),
      },
      shouldDeletePreset: false,
    };
  }

  clearAllManualMasks(): number {
    const clearedCount = this.getAllManualMasks().length;
    if (clearedCount === 0) return 0;
    this.channelPreset = null;
    this.sessionMasks = [];
    this.suppressedAutoRects = [];
    return clearedCount;
  }

  computeMasksSignature(masks: readonly MaskDefinition[]): string {
    return masks
      .map(
        (m) =>
          `${m.id}:${m.role}:${m.style}:${m.solidVariant ?? ""}:${m.customColor ?? ""}:${m.boardSide ?? ""}:${m.rect.x},${m.rect.y},${m.rect.w},${m.rect.h}`,
      )
      .join(";");
  }

  buildShareCodeForActiveMasks(options: ShareCodeExportOptions): string | null {
    const preserveFrozenAuto = Boolean(options.preserveFrozenAuto);
    const manualEntries = this.getAllManualMasks();
    const visibleManual = this.selectVisibleManualMasks(
      manualEntries,
      options.autoDetectEffective || preserveFrozenAuto,
      options.isVerifiedVisible,
    );
    const activeAutoMasks = this.getVisibleAutoMasks(visibleManual, options.autoDetectEffective, {
      preserveFrozenAuto,
    });

    const buildVariant = (
      base: Partial<LayoutVariant>,
      rawMasks: readonly MaskDefinition[],
      fallbackId: string,
      fallbackName: string,
      boardRectOverride?: NormalizedRect | null,
    ): LayoutVariant => {
      const exportMasks = this.cleanMasksForExport(rawMasks);
      const variantMode = this.computeVariantVerificationMode(exportMasks);
      const variant: LayoutVariant = {
        id: base.id ?? fallbackId,
        name: base.name ?? fallbackName,
        masks: exportMasks,
        ...(variantMode === "verified" ? { verificationMode: "verified" } : {}),
      };
      if (base.aspectRatio !== undefined) {
        variant.aspectRatio = base.aspectRatio;
      }
      const evalSides = new Set(
        exportMasks
          .filter((m) => m.role === "eval" && m.boardSide)
          .map((m) => m.boardSide!),
      );
      if (evalSides.size === 1) {
        variant.boardSide = Array.from(evalSides)[0];
      } else if (base.boardSide) {
        variant.boardSide = base.boardSide;
      }
      const effectiveBoardRect = boardRectOverride ?? base.manualBoardRect;
      if (effectiveBoardRect) {
        const normalizedBoard = normalizeRect(effectiveBoardRect);
        if (normalizedBoard) {
          variant.manualBoardRect = normalizedBoard;
        }
      }
      return variant;
    };

    const variants: LayoutVariant[] = [];
    if (this.channelPreset && this.channelPreset.variants.length > 0) {
      const activeIdx = this.resolveActiveVariantIndex();
      for (let i = 0; i < this.channelPreset.variants.length; i++) {
        const variant = this.channelPreset.variants[i]!;
        if (i === activeIdx) {
          const activeCombined = [...variant.masks, ...this.sessionMasks, ...activeAutoMasks];
          if (activeCombined.length > 0) {
            variants.push(
              buildVariant(
                variant,
                activeCombined,
                `v${i + 1}`,
                variant.name || "Default",
                this.sessionManualBoardRect ?? variant.manualBoardRect ?? null,
              ),
            );
          }
        } else if (variant.masks.length > 0) {
          variants.push(
            buildVariant(variant, variant.masks, `v${i + 1}`, variant.name || `Layout ${i + 1}`),
          );
        }
      }
    } else {
      const combined = [...this.sessionMasks, ...activeAutoMasks];
      if (combined.length > 0) {
        variants.push(
          buildVariant({}, combined, "v1", "Active Layout", this.sessionManualBoardRect),
        );
      }
    }

    if (variants.length === 0) return null;

    try {
      return encodeShareCode({
        schemaVersion: 1,
        platform: options.platform,
        channelId: options.channelId ?? undefined,
        displayName: options.channelDisplayName ?? this.channelPreset?.displayName,
        variants,
      });
    } catch {
      return null;
    }
  }

  private analyzeManualMaskMutation(
    existing: MaskDefinition,
    next: MaskDefinition,
    patch: MaskUpdatePatch,
  ): { rescanRecommended: boolean; shouldMarkVerified: boolean } {
    const roleChanged = next.role !== existing.role;
    const verificationChanged = next.verificationMode !== existing.verificationMode;
    const rectChanged = !rectsEqual(next.rect, existing.rect);
    const hiddenChanged = Boolean(next.hidden) !== Boolean(existing.hidden);

    const rescanRecommended =
      roleChanged ||
      verificationChanged ||
      rectChanged ||
      (hiddenChanged && (Boolean(next.hidden) || next.verificationMode === "verified"));

    const shouldMarkVerified =
      !next.hidden &&
      next.role === "eval" &&
      next.verificationMode === "verified" &&
      (patch.rect !== undefined ||
        patch.verificationMode === "verified" ||
        (existing.role !== "eval" && next.role === "eval"));

    return { rescanRecommended, shouldMarkVerified };
  }

  private cleanMasksForExport(masks: readonly MaskDefinition[]): MaskDefinition[] {
    return masks.map((mask, index) => {
      const style = sanitizeMaskStyle(mask.role, mask.style);
      const clean: MaskDefinition = {
        id: `m${index + 1}`,
        rect: mask.rect,
        role: mask.role,
        style,
      };
      if (style === "solid") {
        const customColor = normalizeOpaqueHexColor(mask.customColor);
        if (customColor) {
          clean.customColor = customColor;
          clean.solidVariant = mask.solidVariant ?? "slate";
        } else if (mask.solidVariant) {
          clean.solidVariant = mask.solidVariant;
        }
      }
      if (mask.label) {
        clean.label = mask.label;
      }
      if (clean.role === "eval") {
        if (mask.verificationMode === "verified") {
          clean.verificationMode = "verified";
        }
        if (mask.boardSide) {
          clean.boardSide = mask.boardSide;
        }
      }
      if (mask.hidden) {
        clean.hidden = true;
      }
      return clean;
    });
  }
}
