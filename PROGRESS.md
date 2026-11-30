# PROGRESS.md — KibitzBlock Stage Tracker

Tracks implementation progress across the locked 5-stage engineering roadmap defined in [`PLAN.md`](./PLAN.md).

## Stage Overview

| Stage | Milestone | Status | Gate Verification | Commit |
| :---: | :--- | :---: | :--- | :---: |
| **0** | Architecture & Contract (`PLAN.md`, `AGENTS.md`, `PROGRESS.md`, `LICENSE`, `.gitignore`) | `Completed` | Human-approved with 4 locked clarifications & repo-local Git identity | Initial commit on `main` |
| **1** | YouTube Manual + Click-to-Snap Vertical Slice | `Completed` | `typecheck` · `test` (40/40) · `build` · 5-point Chrome check | Stage 1 commit on `main` |
| **2** | Twitch, Multi-Box, Share Codes, UX Modes & Popup/Options UI | `Pending` | `typecheck` · `test` · `build` · 5-point Chrome/FF check | — |
| **3** | Offline `/fixtures` CV Harness, Hybrid Eval Detector & CI | `Pending` | `typecheck` · `test` · `eval-fixtures` (0 FP) · CI workflow | — |
| **4** | Live Auto-Detection, Curated `presets.json` & Canvas Fallback | `Pending` | `typecheck` · `test` · `build` · 5-point live CV check | — |
| **5** | Permissions Audit, Public Docs, Links & Store `.zip` Packaging | `Pending` | `typecheck` · `test` · `build` · `package-store` · 5-point check | — |

---

## Stage Log

### Stage 0 — Architecture & Contract (`Completed`)
- [x] Verified local toolchain (`Node v26.13.0`, `npm 10.8.3`, `git 2.56.0.windows.4`).
- [x] Initialized Git repository on branch `main` with repository-local Git author (`micicsrb` / GitHub `noreply` email).
- [x] Created `.gitignore` covering Node, `dist/`, `.zip`/`.xpi` store artifacts, debug outputs, and editor/OS clutter.
- [x] Created GNU GPLv3 `LICENSE` (`Copyright (C) 2026 micicsrb and KibitzBlock contributors`).
- [x] Authored `PLAN.md` with all locked product/technical decisions, strict `src/core/` directory architecture, canonical TypeScript schemas, exact rendered video content rect math, and 5-stage exit gates.
- [x] Locked the 4 Stage 0 architectural clarifications into `PLAN.md`:
  1. YouTube `channelId` standardized on normalized lowercase `@handle` from the live watch-page owner link (fallback `/channel/UC...` for handle-less channels).
  2. Stage 1 uses a minimal stub popup (`New Mask (Click-to-Snap)`, `Clear Channel Masks`, fill style selector) rather than `action.onClicked`.
  3. Axis-aware `rim-fill.ts` perpendicular high-variance border stretch from Stage 1 (`h >= w` stretches 2 px column horizontally; `w > h` stretches 2 px row vertically), while Stage 3–4 CV stays strictly vertical.
  4. Stage 2 embed evaluation includes `https://www.youtube-nocookie.com/embed/*` alongside `youtube.com` and `twitch.tv` (`www`, `m`, `player`), excluding `clips.twitch.tv/*`.
- [x] Authored `AGENTS.md` enforcing `src/core/` purity, zero-bloat dependency rules, stage gating, attribution/author-privacy rules, conventional commit rules, and local-only privacy invariants.
- [x] Human approval of Stage 0 contract & initial commit.

### Stage 1 — YouTube Manual + Click-to-Snap Vertical Slice (`Completed`)
- [x] Created `package.json`, `tsconfig.json`, `vitest.config.ts`, `manifests/manifest.base.json`, `scripts/generate-icons.mjs` (16/32/48/128 px deterministic PNGs + SVG), and `scripts/build.mjs` emitting MV3 `dist/chrome/` (`background.service_worker`, `minimum_chrome_version: "116"`) and `dist/firefox/` (`background.scripts`, `gecko.id: "kibitz-block@micicsrb.github.io"`, `strict_min_version: "140.0"`, `data_collection_permissions: { required: ["none"] }`) with zero runtime dependencies.
- [x] Implemented pure `src/core/` modules (`types.ts`, `geometry/content-rect.ts`, `sampling/snap-expand.ts`, `sampling/rim-fill.ts`, `sampling/canvas-probe.ts`, `presets/schema.ts`) with automated TypeScript AST enforcement (`tests/core-purity.test.ts`) guaranteeing zero browser/DOM/WebExt globals or upward imports.
- [x] Refined `src/core/sampling/snap-expand.ts` with asymmetric, board-aware, resolution-normalized outward bleed (strictly `0` bleed on chessboard-facing edges to prevent encroachment on flush Chess.com broadcasts, `0.0007` normalized bleed on outer backdrop edges, and `0.0004` minimal bleed on non-major ends) plus flush light-square wall boundary detection.
- [x] Added 40 Vitest unit tests across 6 suites covering `content-rect`, `snap-expand` (including flush-board left/right/horizontal checkerboard zero-encroachment tests, Chess.com dark-theme subtle contrast, score text bridging, and magnetic drag snap), `rim-fill` (non-board side selection, median outlier rejection, and axis-aware 1D perpendicular border stretch), `canvas-probe`, `schema`, and `core-purity`.
- [x] Implemented `src/config/links.ts`, native `globalThis.browser ?? globalThis.chrome` shim (`src/platforms/webext/`), quota-safe `storage.sync` (`preset:v1:youtube:<channelId>` + `settings:v1`) & `storage.local` (`firstRunToastShown` + probe diagnostics), `<video>` tracker (`ResizeObserver`, Theater/Fullscreen reparenting, PiP pause/resume), downscaled `OffscreenCanvas` sampler with taint/privacy-shield fallback, shadow-aware input-safe `E` hotkey guard, and YouTube adapter (SPA navigation, `/shorts/*` & Stage 1 `/embed/*` exclusion, live owner-link `@handle` with `/channel/UC...` fallback).
- [x] Built isolated Shadow DOM overlay (masks, lazy `Auto` rim fill / `Flat Dark Slate` / `Solid Black`, proximity fade-in outline, 10 fps Click-to-Snap preview + 5 px drag fallback + `"Save to channel"` / `"This video only"` HUD, hold-`E` & 3s click-to-peek, 3s dismissible first-run toast) and minimal stub popup (`New Mask (Click-to-Snap)`, `Clear Channel Masks`, fill style selector, status & privacy-shield warning).
- [x] Passed 5-point Chrome manual browser verification gate + post-refinement `typecheck`, `test`, and `build` checks.
