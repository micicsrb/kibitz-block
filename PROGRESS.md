# PROGRESS.md — KibitzBlock Stage Tracker

Tracks implementation progress across the locked 5-stage engineering roadmap defined in [`PLAN.md`](./PLAN.md).

## Stage Overview

| Stage | Milestone | Status | Gate Verification | Commit |
| :---: | :--- | :---: | :--- | :---: |
| **0** | Architecture & Contract (`PLAN.md`, `AGENTS.md`, `PROGRESS.md`, `LICENSE`, `.gitignore`) | `Completed` | Human-approved with 4 locked clarifications & repo-local Git identity | Initial commit on `main` |
| **1** | YouTube Manual + Click-to-Snap Vertical Slice | `Completed` | `typecheck` · `test` (40/40) · `build` · 5-point Chrome check | Stage 1 commit on `main` |
| **2** | Twitch, Multi-Box, Share Codes, UX Modes & Popup/Options UI | `Completed` | `typecheck` · `test` (59/59) · `build` · 5-point Chrome/FF check | Stage 2 commit on `main` |
| **3** | Offline `/fixtures` CV Harness, Hybrid Eval Detector & CI | `Completed` | `typecheck` · `test` (89/89) · `build` · `cv:bench` (18/18, 0.8989 IoU, 0.11% VLeak, 0 FP, 12.32 ms) · Option A CI | Stage 3 commit on `main` |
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

### Stage 2: Twitch, Multi-Box, Share Codes, UX Modes & Full Popup/Options UI (`Completed`)
- [x] Implemented pure `src/core/` additions (zero DOM/WebExt imports, verified by `tests/core-purity.test.ts`):
  - `src/core/presets/matcher.ts`: Smart Auto chess-only dormancy classifier (Twitch `"Chess"` category, saved presets, word-bounded chess/creator title & channel signals) and activation/tab-override evaluator.
  - `src/core/presets/share-code.ts`: Compact `KB1:<base64url>` encoder and strict Schema v1 validator/decoder rejecting out-of-bounds rects, bad schema versions, and `style === "blur"` on `role === "eval"` masks.
  - `src/core/sampling/eval-grader.ts`: Stateless 5-step pixel-ratio Guess-the-Eval grader (`+-`, `±`, `=`, `∓`, `-+`) with low-confidence/colored-bar/tainted `"ungraded"` fallback and graded reaction durations (`peekDurationMs` / `peekDurationMs + 1500`).
  - Extended `src/core/presets/schema.ts` with canonical Twitch login parser (`canonicalizeTwitchChannelId`), safe peek hotkey validator (`normalizeRecordedPeekKey`), and in-place mask updater (`updateMaskDefinition` enforcing `Blur` -> `Auto` fallback when switching to `Eval`).
- [x] Added Vitest unit tests (`tests/matcher.test.ts`, `tests/share-code.test.ts`, `tests/eval-grader.test.ts`, plus extended `tests/schema.test.ts`; 59/59 tests passing).
- [x] Implemented `src/platforms/twitch/twitch-adapter.ts` (Live streams & VODs on `www.twitch.tv` / `m.twitch.tv`, canonical lowercase login, live `"Chess"` category reader, SPA route & category tracking, Theater/Fullscreen/resize/PiP mounting) and `src/platforms/youtube/progress-bar.ts` (removable scoped Spoiler Shield hiding scrubber, previews, chapters, and duration while preserving playback controls).
- [x] Evaluated and shipped scoped embedded player support cleanly (`src/platforms/embeds/embed-adapter.ts` & `src/entry/content-embed.ts`) on `youtube.com/embed/*`, `www.youtube-nocookie.com/embed/*`, and `player.twitch.tv/*` (`clips.twitch.tv/*` excluded) for session-only manual masks with zero brittle cross-frame channel scrapers and zero idle overhead.
- [x] Upgraded Shadow DOM overlay (`shadow-host.ts`, `mask-layer.ts`, `selection-tool.ts`, `peek-controller.ts`, `guess-picker.ts`) and unified `src/entry/player-controller.ts` for multi-box masks (`eval`, `lines`, `custom` + `Frosted Blur` strictly for non-eval), remappable input-safe `peekKey`, opt-in `hoverPeekEnabled` + `hoverPeekDelayMs`, 5-step Guess-the-Eval picker (`1`–`5` / click / `Esc` + green/amber/red outline flash), Streamer / Coach Mode, and a compact single-row (`~34px`) pointer auto-dodging Selection HUD with in-place Redraw support.
- [x] Built full Popup UI (`src/ui/popup/`, including inline per-mask Role/Style editing, Redraw action, and concise em-dash-free labels) and Options page (`src/ui/options/`, `src/entry/options.ts`) wired to `options_ui` and `src/config/links.ts`, updated `manifests/manifest.base.json` and `scripts/build.mjs` for dual-target `dist/chrome` and `dist/firefox` builds, and added UI copy guidelines to `AGENTS.md`.
- [x] Passed 5-point Chrome & Firefox manual verification gate and committed Stage 2 on `main`.

### Stage 3: Offline `/fixtures` CV Harness, Hybrid Eval Detector & CI (`Completed`)
- [x] **Stage 3A:** Created zero-dependency localhost fixture labeling tool (`scripts/label-fixtures.mjs`, bound to `127.0.0.1:4173` using Node built-ins `http`, `fs`, `path` only) with path-traversal protection, resumable `fixtures/ground-truth.json` persistence, multi-box drawing, 6x pixel-accurate magnifier loupe with crosshair, Negative toggle (`D`), edge-case tag chips, and keyboard shortcuts (`ArrowRight`/`Enter`, `ArrowLeft`, `D`, `Z`, `Backspace`).
- [x] **Stage 3A:** Added `"label-fixtures": "node scripts/label-fixtures.mjs"` to `package.json` and added `fixtures/debug/` to `.gitignore`.
- [x] **Stage 3B:** Implemented 100% pure `src/core/cv/` engine (zero DOM, WebExt, or Node imports; verified by `tests/core-purity.test.ts`):
  - `src/core/cv/features.ts`: Single-pass Rec. 601 luminance & saturation extraction, O(1) horizontal flat-run widths, edge-preserving 5-tap vertical median filter, bevel-trimmed core strip analysis, optimal O(n) bimodal split fitting, and interior rank-glyph rejection for uniform bars.
  - `src/core/cv/chessboard.ts`: Fast adjacent 8x8 2D checkerboard verifier with adjacent-file early exit, 4-corner bare-square median sampling around pieces, parity & 2D rank/file alternation checks, coarse cap-extension fallback, and sub-pixel 7-rank / 7-file Theil-Sen consensus edge refinement across all 8 files/ranks.
  - `src/core/cv/eval-detector.ts`: Full-frame multi-board `detectEvalBars` (bimodal + 100% uniform mate bars, merged header/footer cap trimming, bounded outer-wall filtering, board-anchored sub-pixel vertical cap locking covering `-M1`/`+3.48`/`0.4` without upward overshoot, peak-gradient snapping, and zero-board-bleed asymmetric padding) plus targeted `verifyEvalRoi` for Stage 4 presets and camera-cut suppression.
  - `src/core/cv/temporal.ts`: Deterministic `TemporalEvalTracker` with 2-3 tick lock-in, deadband/EMA jitter smoothing, multi-tick camera-cut fade-out hysteresis, fast re-lock, and independent multi-board slot tracking.
- [x] **Stage 3B:** Added `pngjs` to `devDependencies` (zero runtime dependencies) and created `scripts/cv-bench.mjs` (`npm run cv:bench`) computing per-frame IoU, vertical cap undershoot (`VLeak%`), recall, negative FP count, per-tag accuracy, ROI verification, latency, and visual debug PNGs in `fixtures/debug/` (graceful exit 0 when local fixtures are absent).
- [x] **Stage 3B:** Applied Option A public CI policy: updated `.gitignore` to ignore `fixtures/raw/`, `fixtures/ground-truth.json`, and `fixtures/debug/`, created `fixtures/README.md`, added deterministic synthetic CV regression suites (`tests/cv-detector.test.ts`, `tests/cv-roi-verify.test.ts`, `tests/cv-temporal.test.ts`; 89/89 total Vitest tests passing), strengthened `tests/core-purity.test.ts` to also block Node built-in imports in `src/core/`, and created `.github/workflows/ci.yml` (Node 22/24).
- [x] **Stage 3 Gate:** Passed local benchmark (18/18 recall, 0.8989 Mean IoU, 0.11% mean VLeak, 0 FP on negatives/positives, 18/18 ROI verify, 12.32 ms/frame avg), visual re-inspection of `fixtures/debug/`, and `typecheck` / `test` / `build` verification; committed Stage 3 on `main`.
