# PROGRESS.md — KibitzBlock Stage Tracker

Tracks implementation progress across the locked 5-stage engineering roadmap defined in [`PLAN.md`](./PLAN.md).

## Stage Overview

| Stage | Milestone | Status | Gate Verification | Commit |
| :---: | :--- | :---: | :--- | :---: |
| **0** | Architecture & Contract (`PLAN.md`, `AGENTS.md`, `PROGRESS.md`, `LICENSE`, `.gitignore`) | `Completed` | Human-approved with 4 locked clarifications & repo-local Git identity | Initial commit on `main` |
| **1** | YouTube Manual + Click-to-Snap Vertical Slice | `Pending` | `typecheck` · `test` · `build` · 5-point Chrome/FF check | — |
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
