/**
 * Unit tests for pure board-area proximity targeting and eval-only E-key hotkey protection.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { describe, expect, it } from "vitest";
import {
  type BoardProximityMaskCandidate,
  computeEvalBoardRegion,
  findHoveredBoardEvalMask,
  resolveHotkeyPeekAction,
} from "../src/core/geometry/board-proximity.js";

const AR_16_9 = 16 / 9;

describe("board-area proximity targeting & E-key scoping", () => {
  it("computes square adjacent chessboard bounding regions for left/right boardSide and aspect ratios", () => {
    // 16:9 stream: bar height 0.8 -> square board width = 0.8 / (16/9) = 0.45
    const rightRegion = computeEvalBoardRegion(
      { rect: { x: 0.03, y: 0.1, w: 0.02, h: 0.8 }, boardSide: "right" },
      AR_16_9,
    );
    expect(rightRegion).toEqual({ x: 0.03, y: 0.1, w: 0.47, h: 0.8 });

    // Lichess right-side bar (board to the left) on 16:9
    const leftRegion = computeEvalBoardRegion(
      { rect: { x: 0.55, y: 0.1, w: 0.02, h: 0.8 }, boardSide: "left" },
      AR_16_9,
    );
    expect(leftRegion).toEqual({ x: 0.1, y: 0.1, w: 0.47, h: 0.8 });

    // 4:3 stream: bar height 0.6 -> square board width = 0.6 / (4/3) = 0.45
    const ar43Region = computeEvalBoardRegion(
      { rect: { x: 0.05, y: 0.2, w: 0.02, h: 0.6 }, boardSide: "right" },
      4 / 3,
    );
    expect(ar43Region).toEqual({ x: 0.05, y: 0.2, w: 0.47, h: 0.6 });

    // Manual eval mask without boardSide uses a moderate expanded fallback hit rect around the bar.
    const fallback = computeEvalBoardRegion(
      { rect: { x: 0.5, y: 0.2, w: 0.02, h: 0.6 } },
      AR_16_9,
    );
    expect(fallback.x).toBeLessThan(0.5);
    expect(fallback.x + fallback.w).toBeGreaterThan(0.52);
    expect(fallback.w).toBeGreaterThan(0.08);
    expect(fallback.w).toBeLessThan(0.2);
  });

  it("finds the hovered board's eval bar on multi-board layouts and returns null outside all boards", () => {
    const mainBar: BoardProximityMaskCandidate = {
      id: "main",
      role: "eval",
      rect: { x: 0.03, y: 0.1, w: 0.02, h: 0.8 }, // board spans x=[0.03, 0.50], y=[0.1, 0.9]
      boardSide: "right",
    };
    const miniBar: BoardProximityMaskCandidate = {
      id: "mini",
      role: "eval",
      rect: { x: 0.72, y: 0.55, w: 0.01, h: 0.32 }, // board spans x=[0.72, 0.91], y=[0.55, 0.87]
      boardSide: "right",
    };
    const candidates = [mainBar, miniBar];

    // Pointer in center of main board (nowhere near the bar itself, well inside the 8x8 board).
    expect(findHoveredBoardEvalMask(candidates, { x: 0.32, y: 0.5 }, AR_16_9)?.id).toBe("main");

    // Pointer inside mini board area.
    expect(findHoveredBoardEvalMask(candidates, { x: 0.84, y: 0.7 }, AR_16_9)?.id).toBe("mini");

    // Pointer in webcam / chat area outside both boards.
    expect(findHoveredBoardEvalMask(candidates, { x: 0.62, y: 0.2 }, AR_16_9)).toBeNull();
    expect(findHoveredBoardEvalMask(candidates, null, AR_16_9)).toBeNull();
  });

  it("routes multi-board E-key peek and Guess-the-Eval according to peekHoveredBoardOnly and pointer location", () => {
    const mainBar: BoardProximityMaskCandidate = {
      id: "main",
      role: "eval",
      rect: { x: 0.03, y: 0.1, w: 0.02, h: 0.8 }, // area 0.016 (largest)
      boardSide: "right",
    };
    const miniBar: BoardProximityMaskCandidate = {
      id: "mini",
      role: "eval",
      rect: { x: 0.72, y: 0.55, w: 0.01, h: 0.32 }, // area 0.0032
      boardSide: "right",
    };
    const candidates = [miniBar, mainBar]; // Deliberately put smaller bar at index 0

    // 1. peekHoveredBoardOnly = true, pointer inside mini board -> targets ONLY miniBar (both hold-E & Guess).
    expect(
      resolveHotkeyPeekAction(candidates, { x: 0.82, y: 0.7 }, AR_16_9, {
        guessEvalEnabled: false,
        peekHoveredBoardOnly: true,
      }),
    ).toEqual({ kind: "peek", maskIds: ["mini"] });

    expect(
      resolveHotkeyPeekAction(candidates, { x: 0.82, y: 0.7 }, AR_16_9, {
        guessEvalEnabled: true,
        peekHoveredBoardOnly: true,
      }),
    ).toEqual({ kind: "guess", maskId: "mini" });

    // 2. Pointer outside all boards -> peeks all eval bars (Guess off) or largest eval bar (Guess on).
    expect(
      resolveHotkeyPeekAction(candidates, { x: 0.6, y: 0.2 }, AR_16_9, {
        guessEvalEnabled: false,
        peekHoveredBoardOnly: true,
      }),
    ).toEqual({ kind: "peek", maskIds: ["mini", "main"] });

    expect(
      resolveHotkeyPeekAction(candidates, { x: 0.6, y: 0.2 }, AR_16_9, {
        guessEvalEnabled: true,
        peekHoveredBoardOnly: true,
      }),
    ).toEqual({ kind: "guess", maskId: "main" });

    // 3. peekHoveredBoardOnly = false even when pointer is inside mini board -> peeks all / guesses largest.
    expect(
      resolveHotkeyPeekAction(candidates, { x: 0.82, y: 0.7 }, AR_16_9, {
        guessEvalEnabled: false,
        peekHoveredBoardOnly: false,
      }),
    ).toEqual({ kind: "peek", maskIds: ["mini", "main"] });

    expect(
      resolveHotkeyPeekAction(candidates, { x: 0.82, y: 0.7 }, AR_16_9, {
        guessEvalEnabled: true,
        peekHoveredBoardOnly: false,
      }),
    ).toEqual({ kind: "guess", maskId: "main" });

    // 4. Single eval mask -> always targets it regardless of pointer position.
    expect(
      resolveHotkeyPeekAction([miniBar], { x: 0.1, y: 0.1 }, AR_16_9, {
        guessEvalEnabled: false,
        peekHoveredBoardOnly: true,
      }),
    ).toEqual({ kind: "peek", maskIds: ["mini"] });
  });

  it("protects non-eval masks ('lines' and 'custom') on E-key when eval masks exist, and falls back when zero eval masks exist", () => {
    const evalBar: BoardProximityMaskCandidate = {
      id: "e1",
      role: "eval",
      rect: { x: 0.03, y: 0.1, w: 0.02, h: 0.8 },
      boardSide: "right",
    };
    const linesBox: BoardProximityMaskCandidate = {
      id: "l1",
      role: "lines",
      rect: { x: 0.68, y: 0.12, w: 0.26, h: 0.18 },
    };
    const customBox: BoardProximityMaskCandidate = {
      id: "c1",
      role: "custom",
      rect: { x: 0.68, y: 0.35, w: 0.26, h: 0.14 },
    };

    // Mixed eval + lines + custom -> E ONLY peeks the eval bar (never exposes Stockfish lines).
    expect(
      resolveHotkeyPeekAction([evalBar, linesBox, customBox], null, AR_16_9, {
        guessEvalEnabled: false,
        peekHoveredBoardOnly: true,
      }),
    ).toEqual({ kind: "peek", maskIds: ["e1"] });

    // Even with 2 eval bars + lines/custom and pointer outside all boards -> ONLY eval bars peek.
    const evalBar2: BoardProximityMaskCandidate = {
      id: "e2",
      role: "eval",
      rect: { x: 0.52, y: 0.55, w: 0.015, h: 0.35 },
      boardSide: "right",
    };
    expect(
      resolveHotkeyPeekAction([evalBar, evalBar2, linesBox, customBox], null, AR_16_9, {
        guessEvalEnabled: false,
        peekHoveredBoardOnly: true,
      }),
    ).toEqual({ kind: "peek", maskIds: ["e1", "e2"] });

    // Zero eval masks active -> E falls back to peeking active non-eval masks (and never triggers Guess).
    expect(
      resolveHotkeyPeekAction([linesBox, customBox], null, AR_16_9, {
        guessEvalEnabled: true,
        peekHoveredBoardOnly: true,
      }),
    ).toEqual({ kind: "peek", maskIds: ["l1", "c1"] });
  });
});
