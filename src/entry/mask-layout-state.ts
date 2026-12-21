/**
 * Stateful manual/auto mask layout coordinator extracted from PlayerController.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * Owns channel presets, ephemeral session masks, auto-detected masks, style overrides,
 * auto mute slots, suppressed auto rects, visible-only overlap deduplication, manual
 * mask CRUD state builders, and Share Code export payload assembly.
 */

import type { TrackedEvalBar } from "../core/cv/temporal.js";
import {
  filterOverlappingAutoMasks,
  rectsOverlapForMaskDedupe,
  resolveMaskVerificationMode,
} from "../core/presets/mask-merge.js";
import { sanitizeMaskStyle, updateMaskDefinition } from "../core/presets/schema.js";
import { encodeShareCode } from "../core/presets/share-code.js";
import type {
  ChannelPreset,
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

export interface TaggedManualMask {
  mask: MaskDefinition;
  rawMaskId: string;
  variantIndex?: number;
  scope: "channel" | "session";
  verificationMode: "verified" | "static";
}

export interface AutoMaskStyleOverride {
  id: string;
  rect: NormalizedRect;
  style: MaskFillStyle;
  solidVariant?: SolidColorVariant;
}

export interface AutoSlotRef {
  id: string;
  rect: NormalizedRect;
}

export interface MaskUpdatePatch {
  role?: MaskRole;
  style?: MaskFillStyle;
  solidVariant?: SolidColorVariant;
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
}

export interface ManualMaskDeleteResult {
  found: boolean;
  nextPreset: ChannelPreset | null;
  shouldDeletePreset: boolean;
}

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

export class MaskLayoutState {
  private channelPreset: ChannelPreset | null = null;
  private sessionMasks: MaskDefinition[] = [];
  private autoMasks: MaskDefinition[] = [];
  private autoMaskStyleOverrides: AutoMaskStyleOverride[] = [];
  private mutedAutoSlots: AutoSlotRef[] = [];
  private suppressedAutoRects: NormalizedRect[] = [];

  resetRouteState(): void {
    this.channelPreset = null;
    this.sessionMasks = [];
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

  getSessionMasks(): readonly MaskDefinition[] {
    return this.sessionMasks;
  }

  addSessionMask(mask: MaskDefinition): void {
    this.sessionMasks = [...this.sessionMasks, mask];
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

  hasChannelPresetMasks(): boolean {
    return Boolean(this.getActiveVariants().some((variant) => variant.masks.length > 0));
  }

  hasAnyStoredOrActiveMasks(): boolean {
    if (this.hasChannelPresetMasks()) return true;
    if (this.sessionMasks.length > 0) return true;
    return this.autoMasks.length > 0;
  }

  /**
   * Internal layout accessor kept isolated so Stage 3 can introduce activeVariantId
   * switching without restructuring downstream callers.
   */
  private getActiveVariants(): readonly LayoutVariant[] {
    return this.channelPreset?.variants ?? [];
  }

  computeVariantVerificationMode(masks: readonly MaskDefinition[]): "verified" | "static" {
    const evalMasks = masks.filter((m) => m.role === "eval");
    if (evalMasks.length === 0) return "static";
    return evalMasks.every((m) => m.verificationMode === "verified") ? "verified" : "static";
  }

  getAllManualMasks(): TaggedManualMask[] {
    const out: TaggedManualMask[] = [];
    const usedIds = new Set<string>();
    const variants = this.getActiveVariants();

    for (let vIdx = 0; vIdx < variants.length; vIdx++) {
      const variant = variants[vIdx]!;
      for (const mask of variant.masks) {
        let runtimeId = mask.id;
        if (vIdx > 0 && usedIds.has(runtimeId)) {
          runtimeId = `${variant.id}::${mask.id}`;
        }
        let suffix = 2;
        while (usedIds.has(runtimeId)) {
          runtimeId = `${variant.id}::${mask.id}_${suffix++}`;
        }
        usedIds.add(runtimeId);
        const runtimeMask = runtimeId === mask.id ? mask : { ...mask, id: runtimeId };
        out.push({
          mask: runtimeMask,
          rawMaskId: mask.id,
          variantIndex: vIdx,
          scope: "channel",
          verificationMode: resolveMaskVerificationMode(mask, variant),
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
      // Degraded canvas, Auto-Detect off, or Manual Only: render non-hidden session & primary-variant masks.
      const hasPrimaryChannelMasks = manual.some(
        (entry) => entry.scope === "channel" && entry.variantIndex === 0,
      );
      return manual
        .filter((entry) => {
          if (entry.mask.hidden) return false;
          if (entry.scope === "session") return true;
          if (entry.variantIndex === 0) return true;
          return !hasPrimaryChannelMasks;
        })
        .map((entry) => entry.mask);
    }

    const activeVariantIndices = new Set<number>();
    for (const entry of manual) {
      if (
        entry.verificationMode === "verified" &&
        !entry.mask.hidden &&
        entry.variantIndex !== undefined &&
        isVerifiedVisible(entry.mask.id)
      ) {
        activeVariantIndices.add(entry.variantIndex);
      }
    }

    const visible: MaskDefinition[] = [];
    for (const entry of manual) {
      if (entry.mask.hidden) continue;
      if (entry.verificationMode === "verified") {
        if (isVerifiedVisible(entry.mask.id)) {
          visible.push(entry.mask);
        }
      } else if (
        entry.scope === "session" ||
        entry.variantIndex === 0 ||
        (entry.variantIndex !== undefined && activeVariantIndices.has(entry.variantIndex))
      ) {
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
      summaries.push({
        id: item.mask.id,
        role: item.mask.role,
        style: item.mask.style,
        solidVariant: item.mask.solidVariant,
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
      summaries.push({
        id: mask.id,
        role: mask.role,
        style: mask.style,
        solidVariant: mask.solidVariant,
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
  ): void {
    const nextSlot: AutoMaskStyleOverride = {
      id: mask.id,
      rect: mask.rect,
      style,
      ...(style === "solid" && solidVariant ? { solidVariant } : {}),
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
  ): boolean {
    const existing = this.autoMasks.find((m) => m.id === maskId);
    if (!existing) return false;
    const safeStyle = sanitizeMaskStyle("eval", style ?? existing.style);
    const nextSolidVariant =
      safeStyle === "solid" ? (solidVariant ?? settings.defaultSolidVariant) : undefined;
    this.upsertAutoMaskStyleOverride(existing, safeStyle, nextSolidVariant);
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
        next.solidVariant = override?.solidVariant ?? settings.defaultSolidVariant;
      } else {
        delete next.solidVariant;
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
        mask.solidVariant = override?.solidVariant ?? settings.defaultSolidVariant;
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
  ): ChannelPreset {
    const firstVariant = this.channelPreset?.variants[0];
    const existingMasks = firstVariant?.masks ?? [];
    const combined = [...existingMasks, newMask];
    const updatedFirstVariant: LayoutVariant = {
      ...(firstVariant ?? { id: "v1", name: "Manual", masks: [] }),
      masks: combined,
      verificationMode: this.computeVariantVerificationMode(combined),
    };
    return {
      schemaVersion: 1,
      platform,
      channelId: channel.channelId,
      displayName: channel.displayName ?? this.channelPreset?.displayName,
      variants: [updatedFirstVariant, ...(this.channelPreset?.variants.slice(1) ?? [])],
      updatedAt: Date.now(),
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
    if (!this.channelPreset) {
      return {
        changed: false,
        updatedMask: null,
        nextPreset: null,
        rescanRecommended: false,
        shouldMarkVerified: false,
      };
    }

    const tagged = this.findManualMask(maskId, "channel");
    const targetVariantIndex = tagged?.variantIndex ?? 0;
    const targetRawMaskId = tagged?.rawMaskId ?? maskId;
    const variant = this.channelPreset.variants[targetVariantIndex];
    if (!variant) {
      return {
        changed: false,
        updatedMask: null,
        nextPreset: null,
        rescanRecommended: false,
        shouldMarkVerified: false,
      };
    }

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
      idx === targetVariantIndex
        ? {
            ...v,
            masks: nextMasks,
            verificationMode: this.computeVariantVerificationMode(nextMasks),
          }
        : v,
    );

    const nextPreset: ChannelPreset = {
      ...this.channelPreset,
      variants: nextVariants,
      updatedAt: Date.now(),
    };

    return {
      changed: true,
      updatedMask,
      nextPreset,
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
    if (!this.channelPreset) {
      return { found: false, nextPreset: null, shouldDeletePreset: false };
    }

    const tagged = this.findManualMask(maskId, "channel");
    const targetVariantIndex = tagged?.variantIndex ?? 0;
    const targetRawMaskId = tagged?.rawMaskId ?? maskId;
    const variant = this.channelPreset.variants[targetVariantIndex];
    if (!variant) {
      return { found: false, nextPreset: null, shouldDeletePreset: false };
    }

    const remaining = variant.masks.filter((m) => m.id !== targetRawMaskId);
    if (remaining.length === variant.masks.length) {
      return { found: false, nextPreset: null, shouldDeletePreset: false };
    }

    const nextVariants =
      remaining.length === 0
        ? this.channelPreset.variants.filter((_, idx) => idx !== targetVariantIndex)
        : this.channelPreset.variants.map((v, idx) =>
            idx === targetVariantIndex
              ? {
                  ...v,
                  masks: remaining,
                  verificationMode: this.computeVariantVerificationMode(remaining),
                }
              : v,
          );

    if (nextVariants.length === 0) {
      return { found: true, nextPreset: null, shouldDeletePreset: true };
    }

    return {
      found: true,
      nextPreset: {
        ...this.channelPreset,
        variants: nextVariants,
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
          `${m.id}:${m.role}:${m.style}:${m.solidVariant ?? ""}:${m.boardSide ?? ""}:${m.rect.x},${m.rect.y},${m.rect.w},${m.rect.h}`,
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

    if (manualEntries.length === 0 && activeAutoMasks.length === 0) {
      return null;
    }

    const buildVariant = (
      base: Partial<LayoutVariant>,
      rawMasks: readonly MaskDefinition[],
      fallbackId: string,
      fallbackName: string,
    ): LayoutVariant => {
      const exportMasks = this.cleanMasksForExport(rawMasks);
      const variant: LayoutVariant = {
        id: base.id ?? fallbackId,
        name: base.name ?? fallbackName,
        masks: exportMasks,
        verificationMode: this.computeVariantVerificationMode(exportMasks),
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
      return variant;
    };

    const variants: LayoutVariant[] = [];
    if (this.channelPreset && this.channelPreset.variants.length > 0) {
      const firstVariant = this.channelPreset.variants[0]!;
      const primaryCombined = [...firstVariant.masks, ...this.sessionMasks, ...activeAutoMasks];
      if (primaryCombined.length > 0) {
        variants.push(buildVariant(firstVariant, primaryCombined, "v1", "Manual"));
      }
      for (let i = 1; i < this.channelPreset.variants.length; i++) {
        const extra = this.channelPreset.variants[i]!;
        if (extra.masks.length > 0) {
          variants.push(buildVariant(extra, extra.masks, `v${i + 1}`, `Layout ${i + 1}`));
        }
      }
    } else {
      const combined = [...this.sessionMasks, ...activeAutoMasks];
      if (combined.length > 0) {
        variants.push(buildVariant({}, combined, "v1", "Active Layout"));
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
      const clean: MaskDefinition = {
        id: `m${index + 1}`,
        rect: mask.rect,
        role: mask.role,
        style: sanitizeMaskStyle(mask.role, mask.style),
      };
      if (clean.style === "solid" && mask.solidVariant) {
        clean.solidVariant = mask.solidVariant;
      }
      if (mask.label) {
        clean.label = mask.label;
      }
      if (clean.role === "eval") {
        if (mask.verificationMode) {
          clean.verificationMode = mask.verificationMode;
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
