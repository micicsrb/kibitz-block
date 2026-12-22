/**
 * Pure board-area proximity geometry for multi-board E-key peek and Guess-the-Eval targeting.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * ZERO browser, WebExtension, DOM, or Node imports permitted in src/core/.
 */

import type { MaskDefinition, MaskRole, NormalizedRect } from "../types.js";
import { clamp, round4 } from "./content-rect.js";

export interface BoardProximityMaskCandidate {
  readonly id: string;
  readonly role: MaskRole;
  readonly rect: NormalizedRect;
  readonly boardSide?: "left" | "right";
  readonly hovered?: boolean;
  readonly peeking?: boolean;
}

export interface HotkeyPeekOptions {
  readonly guessEvalEnabled: boolean;
  readonly peekHoveredBoardOnly: boolean;
  readonly boardFocusActive?: boolean;
}

export type HotkeyPeekAction =
  | { readonly kind: "peek"; readonly maskIds: readonly string[]; readonly peekBoardFocus?: boolean }
  | { readonly kind: "guess"; readonly maskId: string }
  | { readonly kind: "none" };

const DEFAULT_ASPECT_RATIO = 16 / 9;
const FALLBACK_PAD_X_MIN = 0.035;
const FALLBACK_PAD_X_MULT = 2.5;
const FALLBACK_PAD_Y = 0.015;
const FOCUSED_BOARD_IOU_THRESHOLD = 0.35;
const FOCUSED_BOARD_CONTAINMENT_THRESHOLD = 0.50;

export interface FocusedBoardEvalMatchOptions {
  readonly maskBoardRect?: NormalizedRect | null;
  readonly videoAspectRatio?: number;
  readonly totalEvalCount?: number;
}

function pointInsideRect(pt: { x: number; y: number }, rect: NormalizedRect): boolean {
  return (
    pt.x >= rect.x &&
    pt.x <= rect.x + rect.w &&
    pt.y >= rect.y &&
    pt.y <= rect.y + rect.h
  );
}

function computeRectOverlapStats(
  a: NormalizedRect,
  b: NormalizedRect,
): { iou: number; interOverA: number; interOverMin: number } {
  const ix1 = Math.max(a.x, b.x);
  const iy1 = Math.max(a.y, b.y);
  const ix2 = Math.min(a.x + a.w, b.x + b.w);
  const iy2 = Math.min(a.y + a.h, b.y + b.h);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) {
    return { iou: 0, interOverA: 0, interOverMin: 0 };
  }
  const areaA = Math.max(1e-9, a.w * a.h);
  const areaB = Math.max(1e-9, b.w * b.h);
  const union = areaA + areaB - inter;
  return {
    iou: union > 0 ? inter / union : 0,
    interOverA: inter / areaA,
    interOverMin: inter / Math.min(areaA, areaB),
  };
}

/**
 * Determine whether an `eval` mask belongs to the currently focused board (`focusedBoardRect`)
 * rather than a different (hidden) board covered by Board Focus.
 * - When a CV/verified `maskBoardRect` is available, matches by board overlap (IoU >= 0.35, or
 *   `maskBoardRect` center inside `focusedBoardRect` with >= 0.50 containment).
 * - Otherwise (manual/static eval mask), checks adjacency/proximity to `focusedBoardRect`.
 */
export function isEvalMaskBelongingToFocusedBoard(
  mask: Pick<MaskDefinition, "rect" | "boardSide">,
  focusedBoardRect: NormalizedRect,
  options: FocusedBoardEvalMatchOptions = {},
): boolean {
  const maskBoard = options.maskBoardRect ?? null;
  if (maskBoard && maskBoard.w > 0 && maskBoard.h > 0) {
    const stats = computeRectOverlapStats(maskBoard, focusedBoardRect);
    if (stats.iou >= FOCUSED_BOARD_IOU_THRESHOLD) {
      return true;
    }
    const maskCenter = {
      x: maskBoard.x + maskBoard.w * 0.5,
      y: maskBoard.y + maskBoard.h * 0.5,
    };
    if (
      pointInsideRect(maskCenter, focusedBoardRect) &&
      stats.interOverMin >= FOCUSED_BOARD_CONTAINMENT_THRESHOLD
    ) {
      return true;
    }
    return false;
  }

  const m = mask.rect;
  const b = focusedBoardRect;

  const directOverlap = computeRectOverlapStats(m, b);
  if (directOverlap.interOverA > 0.25) {
    return true;
  }

  if (mask.boardSide === "left" || mask.boardSide === "right") {
    const inferredRegion = computeEvalBoardRegion(
      mask,
      options.videoAspectRatio ?? DEFAULT_ASPECT_RATIO,
    );
    const regionStats = computeRectOverlapStats(inferredRegion, b);
    if (regionStats.iou >= FOCUSED_BOARD_IOU_THRESHOLD) {
      return true;
    }
  }

  const isSingleEval = (options.totalEvalCount ?? 0) === 1;
  const maxGapFloor = isSingleEval ? 0.08 : 0.06;
  const minAlignRatio = isSingleEval ? 0.45 : 0.50;

  if (m.h >= m.w) {
    const yOverlap = Math.max(0, Math.min(m.y + m.h, b.y + b.h) - Math.max(m.y, b.y));
    const vRatio = yOverlap / Math.max(1e-6, Math.min(m.h, b.h));
    if (vRatio < minAlignRatio) {
      return false;
    }

    const maxGapX = Math.max(maxGapFloor, m.w * 3.5, b.w * 0.14);
    const barCenterX = m.x + m.w * 0.5;
    const boardCenterX = b.x + b.w * 0.5;

    if (mask.boardSide === "right" && barCenterX > boardCenterX) {
      return false;
    }
    if (mask.boardSide === "left" && barCenterX < boardCenterX) {
      return false;
    }

    const gapX = Math.max(0, b.x - (m.x + m.w), m.x - (b.x + b.w));
    return gapX <= maxGapX;
  }

  const xOverlap = Math.max(0, Math.min(m.x + m.w, b.x + b.w) - Math.max(m.x, b.x));
  const hRatio = xOverlap / Math.max(1e-6, Math.min(m.w, b.w));
  if (hRatio < minAlignRatio) {
    return false;
  }
  const maxGapY = Math.max(maxGapFloor, m.h * 3.5, b.h * 0.14);
  const gapY = Math.max(0, b.y - (m.y + m.h), m.y - (b.y + b.h));
  return gapY <= maxGapY;
}

/**
 * Compute the normalized bounding region covering an `eval` bar and its adjacent 8x8 square
 * chessboard using pure video aspect ratio math (zero extra CV):
 * - With `boardSide` ("left" | "right"): `boardW = rect.h / videoAspectRatio` placed adjacent
 *   to the bar and unioned with `rect`.
 * - Without `boardSide` (manual mask): moderate expanded fallback hit region around `rect`.
 */
export function computeEvalBoardRegion(
  mask: Pick<MaskDefinition, "rect" | "boardSide">,
  videoAspectRatio: number,
): NormalizedRect {
  const ar =
    Number.isFinite(videoAspectRatio) && videoAspectRatio > 0.2
      ? videoAspectRatio
      : DEFAULT_ASPECT_RATIO;

  const { rect, boardSide } = mask;

  if (boardSide === "right") {
    const boardW = rect.h / ar;
    const x1 = clamp(rect.x, 0, 1);
    const x2 = clamp(rect.x + rect.w + boardW, x1, 1);
    const y1 = clamp(rect.y, 0, 1);
    const y2 = clamp(rect.y + rect.h, y1, 1);
    return {
      x: round4(x1),
      y: round4(y1),
      w: round4(x2 - x1),
      h: round4(y2 - y1),
    };
  }

  if (boardSide === "left") {
    const boardW = rect.h / ar;
    const x2 = clamp(rect.x + rect.w, 0, 1);
    const x1 = clamp(rect.x - boardW, 0, x2);
    const y1 = clamp(rect.y, 0, 1);
    const y2 = clamp(rect.y + rect.h, y1, 1);
    return {
      x: round4(x1),
      y: round4(y1),
      w: round4(x2 - x1),
      h: round4(y2 - y1),
    };
  }

  const padX = Math.max(FALLBACK_PAD_X_MIN, rect.w * FALLBACK_PAD_X_MULT);
  const x1 = clamp(rect.x - padX, 0, 1);
  const x2 = clamp(rect.x + rect.w + padX, x1, 1);
  const y1 = clamp(rect.y - FALLBACK_PAD_Y, 0, 1);
  const y2 = clamp(rect.y + rect.h + FALLBACK_PAD_Y, y1, 1);
  return {
    x: round4(x1),
    y: round4(y1),
    w: round4(x2 - x1),
    h: round4(y2 - y1),
  };
}

/**
 * Find the active `eval` mask whose bar or adjacent 8x8 chessboard region contains `pointerNorm`.
 * Returns `null` when `pointerNorm` is null or falls outside all eval board regions.
 */
export function findHoveredBoardEvalMask<T extends BoardProximityMaskCandidate>(
  candidates: readonly T[],
  pointerNorm: { x: number; y: number } | null,
  videoAspectRatio: number,
): T | null {
  if (!pointerNorm || !Number.isFinite(pointerNorm.x) || !Number.isFinite(pointerNorm.y)) {
    return null;
  }

  const evals = candidates.filter((c) => c.role === "eval");
  if (evals.length === 0) return null;

  // 1. Direct pointer hit on an eval bar itself takes highest priority.
  const directHits = evals.filter(
    (c) => c.hovered === true || pointInsideRect(pointerNorm, c.rect),
  );
  if (directHits.length > 0) {
    directHits.sort((a, b) => a.rect.w * a.rect.h - b.rect.w * b.rect.h);
    return directHits[0]!;
  }

  // 2. Pointer inside any eval bar's computed board region.
  const regionHits: Array<{ cand: T; hasBoardSide: boolean; regionArea: number; barDist: number }> =
    [];
  for (const cand of evals) {
    const region = computeEvalBoardRegion(cand, videoAspectRatio);
    if (!pointInsideRect(pointerNorm, region)) continue;

    const barCx = cand.rect.x + cand.rect.w * 0.5;
    const barCy = cand.rect.y + cand.rect.h * 0.5;
    regionHits.push({
      cand,
      hasBoardSide: cand.boardSide === "left" || cand.boardSide === "right",
      regionArea: region.w * region.h,
      barDist: Math.hypot(pointerNorm.x - barCx, pointerNorm.y - barCy),
    });
  }

  if (regionHits.length === 0) {
    return null;
  }

  regionHits.sort((a, b) => {
    if (a.hasBoardSide !== b.hasBoardSide) {
      return a.hasBoardSide ? -1 : 1;
    }
    if (Math.abs(a.regionArea - b.regionArea) > 1e-4) {
      return a.regionArea - b.regionArea;
    }
    return a.barDist - b.barDist;
  });

  return regionHits[0]!.cand;
}

/**
 * Resolve the exact masks targeted by a hold-`E` / Guess-the-Eval hotkey press:
 * - When `boardFocusActive` is true:
 *   - If `guessEvalEnabled` AND 1+ `eval` masks are active -> keeps Guess-the-Eval resolution so
 *     the Guess Picker opens FIRST before fading Board Focus.
 *   - Otherwise -> fades Board Focus AND peeks all active masks together (even with 0 masks).
 * - When `boardFocusActive` is false/omitted:
 *   - Zero `eval` masks active -> falls back to peeking active non-eval masks.
 *   - 1+ `eval` masks active -> targets `eval` masks ONLY (never exposes masked lines/custom boxes).
 *   - 1 `eval` mask -> always targets it regardless of pointer position.
 *   - 2+ `eval` masks + `peekHoveredBoardOnly` + pointer in one board region -> targets only that bar.
 *   - Pointer outside all boards (or `peekHoveredBoardOnly` false) -> peeks all `eval` masks (Guess off)
 *     or opens Guess-the-Eval on the largest unpeeked `eval` mask by area (Guess on).
 */
export function resolveHotkeyPeekAction(
  candidates: readonly BoardProximityMaskCandidate[],
  pointerNorm: { x: number; y: number } | null,
  videoAspectRatio: number,
  options: HotkeyPeekOptions,
): HotkeyPeekAction {
  const evalMasks = candidates.filter((c) => c.role === "eval");

  if (options.boardFocusActive === true) {
    if (!options.guessEvalEnabled || evalMasks.length === 0) {
      return {
        kind: "peek",
        maskIds: candidates.map((c) => c.id),
        peekBoardFocus: true,
      };
    }
  }

  if (evalMasks.length === 0) {
    const nonEvalIds = candidates.filter((c) => c.role !== "eval").map((c) => c.id);
    return nonEvalIds.length > 0 ? { kind: "peek", maskIds: nonEvalIds } : { kind: "none" };
  }

  if (evalMasks.length === 1) {
    const single = evalMasks[0]!;
    if (options.guessEvalEnabled) {
      return single.peeking ? { kind: "none" } : { kind: "guess", maskId: single.id };
    }
    return { kind: "peek", maskIds: [single.id] };
  }

  // 2+ eval masks active
  if (options.peekHoveredBoardOnly) {
    const hoveredBoard = findHoveredBoardEvalMask(evalMasks, pointerNorm, videoAspectRatio);
    if (hoveredBoard) {
      if (options.guessEvalEnabled) {
        return hoveredBoard.peeking ? { kind: "none" } : { kind: "guess", maskId: hoveredBoard.id };
      }
      return { kind: "peek", maskIds: [hoveredBoard.id] };
    }
  }

  // Outside all boards (or peekHoveredBoardOnly === false)
  if (options.guessEvalEnabled) {
    const unpeeked = evalMasks.filter((c) => !c.peeking);
    if (unpeeked.length === 0) return { kind: "none" };
    let largest = unpeeked[0]!;
    let largestArea = largest.rect.w * largest.rect.h;
    for (let i = 1; i < unpeeked.length; i++) {
      const cand = unpeeked[i]!;
      const area = cand.rect.w * cand.rect.h;
      if (area > largestArea) {
        largestArea = area;
        largest = cand;
      }
    }
    return { kind: "guess", maskId: largest.id };
  }

  return { kind: "peek", maskIds: evalMasks.map((c) => c.id) };
}
