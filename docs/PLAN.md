# KibitzBlock — Architecture & Implementation Plan

> **Brand Name:** `KibitzBlock` (Store Title: `KibitzBlock for YouTube & Twitch`)
> **Package / Repo Slug:** `kibitz-block`
> **Firefox Gecko ID:** `kibitz-block@micicsrb.github.io`
> **License:** GNU GPLv3 (`Copyright (C) 2026 micicsrb and KibitzBlock contributors`)
> **Contract Status:** Stage 0 — Approved & Locked Architecture Contract

KibitzBlock is a free, open-source, cross-browser Manifest V3 web extension (Chrome, Edge, Brave, Firefox) that hides baked-in chess evaluation bars and optional engine spoilers on YouTube and Twitch videos — entirely locally, with zero telemetry and zero network calls.

---

## 1. Locked Product & Technical Decisions

### 1.1 Identity, Licensing & Privacy
- **Brand & Packaging:** `KibitzBlock` (`KibitzBlock for YouTube & Twitch`), slug `kibitz-block`, Firefox Gecko ID `kibitz-block@micicsrb.github.io`, licensed under **GNU GPLv3** (`Copyright (C) 2026 micicsrb and KibitzBlock contributors`).
- **Strict Local-Only Privacy:** Zero analytics, zero telemetry, zero remote network requests (`fetch`, `XMLHttpRequest`, `WebSocket`, remote fonts/scripts) in v1. All frame sampling, edge snapping, background fill computation, and computer-vision (CV) detection execute locally inside the user's browser.
- **Centralized External Links:** Every external URL (GitHub repository, Bug/Preset Issue tracker, Ko-fi, GitHub Sponsors, Privacy Policy) lives exclusively in `src/config/links.ts` using clean placeholder URLs until final wiring in Stage 5.

### 1.2 Stack, Cross-Browser Targets & Minimal Permissions
- **Toolchain:** Plain TypeScript (strict mode) + `esbuild` + `vitest` + `scripts/build.mjs` generating separate `dist/chrome` and `dist/firefox` bundles from a shared manifest template (`manifest.base.json`).
- **Zero Bloat:** Zero runtime npm dependencies. No React, Vue, Svelte, Tailwind, CSS frameworks, or heavy extension frameworks.
- **Browser Floor & Native API Shim:**
  - Chromium (Chrome / Edge / Brave): **116+** (`"minimum_chrome_version": "116"`).
  - Firefox: **140+** (`"strict_min_version": "140.0"`).
  - Native WebExtension wrapper (`src/platforms/webext/api.ts`): `const ext = globalThis.browser ?? globalThis.chrome` with **zero** third-party polyfill packages.
- **Manifest V3 Target Differences:**
  - **Chrome (`dist/chrome/manifest.json`):**
    - `"background": { "service_worker": "background.js", "type": "module" }`
    - `"minimum_chrome_version": "116"`
  - **Firefox (`dist/firefox/manifest.json`):**
    - `"background": { "scripts": ["background.js"], "type": "module" }`
    - `"browser_specific_settings": { "gecko": { "id": "kibitz-block@micicsrb.github.io", "strict_min_version": "140.0", "data_collection_permissions": { "required": ["none"] } } }`
- **Minimal Permissions:**
  - `"permissions": ["storage"]` (no `"tabs"`, no `"scripting"`, no `"webNavigation"` unless proven strictly unavoidable; popup communicates with the active tab via `tabs.query({ active: true, currentWindow: true })` + `tabs.sendMessage(tabId, ...)`).
  - `"host_permissions"` and `content_scripts.matches` restricted strictly to:
    - YouTube (Stage 1+): `https://www.youtube.com/*`, `https://youtube.com/*`, `https://m.youtube.com/*` (including `/embed/*`), plus `https://www.youtube-nocookie.com/embed/*` in Stage 2 embed evaluation.
    - Twitch (Stage 2+): `https://www.twitch.tv/*`, `https://twitch.tv/*`, `https://player.twitch.tv/*` (`clips.twitch.tv/*` is explicitly excluded to keep host permissions minimal).
    - **Never** use `<all_urls>` or `*://*/*`.
- **Explicit Scope Boundaries:**
  - **YouTube Shorts (`/shorts/*`):** Explicitly disabled. Navigating into `/shorts/*` tears down any active overlay and halts frame timers immediately.
  - **Picture-in-Picture (PiP):** Explicitly disabled while a `<video>` is in PiP (`enterpictureinpicture` / `leavepictureinpicture`), since DOM Shadow overlays cannot render inside OS-level PiP windows. Masks pause cleanly on PiP entry and restore automatically on exit.
  - **Embedded Players (`youtube.com/embed/*`, `www.youtube-nocookie.com/embed/*`, `player.twitch.tv/*`):** Scoped `all_frames: true` content-script entry dedicated to embed routes only (never injected into generic chat/ad iframes; `clips.twitch.tv/*` excluded). Supports auto-detection + session-only manual masks without fragile cross-frame channel scraping. *Escape hatch:* If iframe/CSP quirks introduce disproportionate complexity during Stage 2 evaluation, drop embed support cleanly rather than introducing brittle workarounds.

### 1.3 Core Rendering & Coordinate Architecture
- **Rendered Video Content Rect Invariant:** All mask coordinates `(x, y, w, h)` are normalized to `[0, 1]` (rounded to 4 decimal places) strictly relative to the **active rendered video content frame** (`videoWidth / videoHeight` fitted inside the `<video>` layout box), **never** relative to the raw `<video>` DOM box. Masks remain pixel-locked across letterboxing, pillarboxing, Theater Mode, Fullscreen, ultrawide monitors, window resizing, and SPA route transitions.
- **Shadow DOM UI Isolation:** All injected masks, Click-to-Snap hover previews, selection HUDs, peek hints, Guess-the-Eval pickers, and toasts mount inside an isolated Shadow DOM host (`attachShadow({ mode: "open" })` with `:host { all: initial; pointer-events: none; ... }`) anchored to the video player container so host-page CSS refactors or dark/light theme changes never affect KibitzBlock UI.
- **Silent First-Run UX:** Silent installation — never open an onboarding tab on install/update. On the user's very first masked video (`firstRunToastShown === false` in `storage.local`), show a single subtle, dismissible 3-second toast inside the Shadow DOM overlay:
  > `"Eval hidden — hold E or click bar to peek"`
- **Streamer / Coach Mode:** Boolean toggle (`streamerMode`) that suppresses all hover outlines, peek cursors/affordances, Guess-the-Eval prompts, and overlay badges so masks blend invisibly into the video layout during OBS capture or live coaching screen-shares.

### 1.4 Masking, Background Matching & Selection UX
- **Mask Fill Styles:**
  1. **`Auto` (`style: "sampled"`, default):** Lazily samples a 2–4 px outer non-board rim outside the mask via `getImageData()` and computes the channel-wise median RGB (rejecting outlier arrows, text, or UI chrome).
     - **Low border variance:** Renders a crisp solid median RGB fill.
     - **High border variance** (gradient studio backdrop or webcam border overlap): Axis-aware 1D perpendicular border stretch from Stage 1 onward — vertical/square masks (`h >= w`) stretch an adjacent 2 px vertical border column horizontally across the mask width; horizontal masks (`w > h`) stretch an adjacent 2 px horizontal border row vertically across the mask height.
     - **Lazy re-sampling:** Runs only on video metadata load, post-camera-cut recovery, or significant border luminance delta — **never** on every animation frame.
  2. **`Flat Dark Slate` (`style: "solid"`, `solidVariant: "slate"` — `#1e222a`):** Clean neutral dark studio slate.
  3. **`Solid Black` (`style: "solid"`, `solidVariant: "black"` — `#000000`):** Pure black mask.
  4. **`Frosted Blur` (`style: "blur"` — `backdrop-filter: blur(...)`):** Reserved exclusively for non-eval masks (`role: "lines" | "custom"` such as Stockfish move lines), because Gaussian/backdrop blur leaks the white-vs-black area ratio of an evaluation bar.
- **Privacy-Shielded / Tainted Canvas Fallback:**
  - Runs a lightweight startup readback self-check (drawing a deterministic 4×4 pixel pattern to an offscreen scratch canvas to detect anti-fingerprinting randomization from Brave Strict Shields or Firefox `privacy.resistFingerprinting`) and guards all `<video>` `getImageData()` calls against `SecurityError` (CORS-tainted media).
  - When canvas readback throws or returns randomized noise, KibitzBlock transitions to degraded readback mode: disables pixel sampling, CV verification, and Guess-the-Eval grading, falls back cleanly to manual/saved masks with `Flat Dark Slate` fill, and surfaces a 1-line status note in the popup (`"Canvas readback blocked by browser privacy shields — using manual Slate masks"`).
- **Manual Selection Tool:**
  - **Selection Entrypoint (Stage 1 -> Stage 2):** Stage 1 ships a minimal stub popup (`New Mask (Click-to-Snap)`, `Clear Channel Masks`, and mask fill style selector — never `action.onClicked` without a popup) so popup-to-content messaging, deletion, and fill style switching are end-to-end verifiable in Stage 1 and expand cleanly into the full Popup/Options UI in Stage 2.
  - **Primary Gesture — Click-to-Snap:** Throttled hover preview (~10 fps / 100 ms) + single click runs 4-way directional Sobel/luminance contrast expansion from the clicked point on the captured video frame to snap tightly onto crisp rectangular eval bars or engine boxes, then applies 1–2 px outward compression-bleed padding.
  - **Fallback Gesture — Click-and-Drag:** Moving the pointer past a 5 px drag threshold switches seamlessly to freeform rectangular drag selection (with optional magnetic snapping to nearby high-contrast edges) for unboxed spoilers like floating engine text.
  - **Save Scope:** Saves to the current channel (`storage.sync`) by default, with a one-click `"This video only"` toggle in the floating selection HUD for ephemeral per-video masks.

### 1.5 Peek & Stateless 5-Step "Guess the Eval" Mode
- **Peek Triggers:**
  - **Hold Hotkey:** Default `E` (remappable). Strictly input-safe: suppressed whenever `ctrlKey`/`altKey`/`metaKey` are pressed or when focus (traversing `document.activeElement` and nested `shadowRoot.activeElement`) is inside `<input>`, `<textarea>`, `<select>`, `[contenteditable]`, `isContentEditable`, or ARIA `textbox`/`searchbox`/`combobox` elements (YouTube search/comments, Twitch chat).
  - **Click Masked Bar:** Reveals the bar and auto-re-hides after `3000 ms` (customizable via `peekDurationMs`).
  - **Hover-to-Peek:** **OFF** by default (`hoverPeekEnabled: false`); opt-in with customizable hover dwell delay (default `300 ms`).
- **Optional "Guess the Eval" Mode (`guessEvalEnabled`, strictly stateless):**
  - Triggering a peek displays a compact 5-step chess evaluation picker beside the masked bar: `+-`, `±`, `=`, `∓`, `-+` (supports click or number keys `1`–`5`, `Esc` to dismiss).
  - **Local Verification (Zero OCR):** Immediately before unmasking, measures the white-vs-dark pixel proportion $w \in [0, 1]$ inside the inner core of the masked eval strip:
    | Symbol | Meaning | White Pixel Proportion $w$ | Bucket Index |
    | :--- | :--- | :--- | :---: |
    | `+-` | White winning | $w \ge 0.72$ | `0` |
    | `±` | White better | $0.57 \le w < 0.72$ | `1` |
    | `=` | Equal / balanced | $0.43 < w < 0.57$ | `2` |
    | `∓` | Black better | $0.28 < w \le 0.43$ | `3` |
    | `-+` | Black winning | $w \le 0.28$ | `4` |
  - **Feedback & Reveal Timing:**
    - **Exact match (`|guess - actual| === 0`):** Brief green outline + `3.0 s` reveal, then re-hide.
    - **1 step off (`|guess - actual| === 1`):** Brief amber outline + `3.0 s` reveal, then re-hide.
    - **2+ steps off (`|guess - actual| >= 2`):** Brief muted red outline + `4.5 s` reveal, then re-hide.
    - **Low confidence** (non-standard colored bar where combined white+dark bimodal pixel coverage is below confidence threshold, or tainted/shielded canvas): Skip grading outline, reveal cleanly for `3.0 s`, then re-hide.

### 1.6 Activation Modes, Verified ROI Presets, Storage & Spoiler Extras
- **3 Activation Modes + 1-Click Toolbar Toggle:**
  - `Smart Auto` *(default)*: Chess-only dormancy. Stays completely idle (zero frame timers, zero canvas allocations) unless at least one signal matches:
    1. Twitch stream category is `"Chess"`.
    2. Video/stream title or channel metadata matches word-bounded chess keywords (e.g., `chess`, `GM`, `IM`, `FIDE`, `Titled Tuesday`, `Candidates`, `blitz`, `rapid`, `bullet`, `Stockfish`, or known chess creator/broadcast names).
    3. Current channel ID exists in user presets (`storage.sync`), bundled `presets.json`, or cached detections (`storage.local`).
  - `Always On`: Active on all eligible YouTube/Twitch video pages.
  - `Manual Only`: Never runs automatic detection; applies only user-saved or manually drawn masks.
  - Paired with a 1-click active-tab/channel pause/enable toggle in the toolbar popup.
- **Canonical Channel Identity:**
  - **YouTube:** Standardized on normalized lowercase `@handle` (e.g. `@gothamchess`) extracted directly from the live watch-page owner link (`ytd-video-owner-renderer` / owner anchor href), falling back to `/channel/UC...` (e.g. `channel/uc...` or `UC...`) only for handle-less channels. Never read stale SPA `<meta>` tags or isolated-world `window.ytInitialPlayerResponse` globals.
  - **Twitch:** Standardized on normalized lowercase channel login slug parsed from the live route / player container.
- **Presets as Verified ROIs (`schemaVersion: 1`):**
  - Channels often switch layouts across live broadcasts, recaps, and older uploads. Each `ChannelPreset` stores an array of `LayoutVariant` candidates, each holding multi-mask `MaskDefinition[]` (`role: "eval" | "lines" | "custom"`, `style: "sampled" | "solid" | "blur"`).
  - **Structure Verification Before Masking:** Candidate ROIs are verified against live edge/bar/adjacent-board structure on the video frame before activating masks (preventing floating blind rectangles during full-screen commentator camera cuts), unless canvas readback is unavailable or the variant was explicitly pinned as manual static by the user.
  - **Bundled Presets & Share Codes:** Ships a curated `src/data/presets.json` (~15–20 major chess channels and tournament broadcasts in Stage 4) plus one-click copy/paste **Preset Share Codes** (`KB1:` prefixed URL-safe Base64 compact strings encoding `ShareCodePayload`).
- **Storage Quota Discipline:**
  - `storage.sync` (~100 KB total / 8 KB per key in Chromium): Stores **only** `settings:v1` (`UserSettings`) and individual per-channel keys `preset:v1:<platform>:<channelId>` (`ChannelPreset` created or edited by the user, with 4-decimal normalized coordinates). Splitting presets by channel key guarantees single-item 8 KB limits are never exceeded and supports 100+ user channel presets comfortably inside 100 KB.
  - `storage.local`: Stores auto-cached CV channel ROIs (`cache:v1:<platform>:<channelId>`), `firstRunToastShown` boolean, last canvas self-check diagnostic, and transient state.
- **Optional Spoiler Shield Extras:**
  - **YouTube Progress Bar & Duration Hider:** Optional setting (`hideYoutubeProgressBar`) that hides `.ytp-progress-bar-container`, `.ytp-time-duration`, `.ytp-time-separator`, and chapter scrub previews so video remaining time does not spoil sudden checkmates or resignations.
  - **Multi-Box Spoiler Masks:** Simultaneous masks per layout for Stockfish evaluation lines, top-move arrows/badges, or opening names (`role: "lines" | "custom"`).

### 1.7 Hybrid Auto-Detection & Offline Testing (Stages 3–4)
- **Pure CV Engine (`src/core/cv/` — strictly vertical eval bars in v1):** Operates on downscaled frame buffers (`320×180` or `480×270`) sampled at `1–2 fps` via `OffscreenCanvas` in the platform layer (horizontal bars are supported via manual Click-to-Snap + axis-aware `rim-fill.ts`, while automatic CV discovery stays strictly scoped to vertical bars):
  1. **Vertical Bimodal Split Detector:** Scans narrow vertical strip candidates ($w \in [0.8\%, 4.5\%]$ of frame width, $h \ge 45\%$ of frame height) for sharp left/right vertical edge boundaries and a high-contrast white/dark bimodal split along the vertical axis.
  2. **Adjacent 8-Square Chessboard Verifier:** Checks the region immediately left or right of the candidate strip for 7 evenly spaced internal horizontal rank transitions and alternating square polarity characteristic of an 8×8 chessboard edge.
  3. **100% Decisive Bar Fallback:** When a bar is 100% white (`+-` mate/crushing) or 100% dark (`-+`) and lacks an internal bimodal split, locks via crisp parallel strip edges paired with a high-confidence adjacent 8-square board match.
  4. **Temporal Locking & Camera-Cut Hysteresis:** Requires `2–3` consecutive confirming ticks before locking a newly discovered ROI; freezes mask geometry against sub-pixel compression noise while locked; fades/hides masks cleanly after a brief hysteresis window on full-screen camera cuts and restores instantly when the board + bar reappear.
- **Offline Fixture Harness & CI (Stage 3):**
  - `/fixtures` suite with 15–20 real chess broadcast/recap frames + ground-truth JSON annotations + hard negative frames (non-chess streams, code editors, chat sidebars, talking heads).
  - Node evaluation runner computing per-fixture IoU, recall, and false-positive rate (**target: 0 false positives on negatives**), emitting visual debug overlay PNGs (`fixtures/debug-out/`), enforced automatically on every push/PR by `.github/workflows/cv-test.yml`.

---

## 2. Proposed Repository Directory & File Tree

Strict unidirectional dependency rule:
`src/core/` **(pure TS, zero browser/DOM APIs)** $\leftarrow$ `src/platforms/` & `src/ui/` $\leftarrow$ `src/entry/`

```text
kibitz-block/
├── .github/
│   ├── FUNDING.yml                       # Stage 5: GitHub Sponsors / Ko-fi metadata
│   └── workflows/
│       └── cv-test.yml                   # Stage 3: Typecheck + Vitest + CV fixture CI
├── assets/
│   └── icons/                            # Extension icons (16, 32, 48, 128 px PNGs + SVG source)
├── fixtures/                             # Stage 3: Offline CV benchmark dataset
│   ├── README.md                         # Fixture capture & annotation specification
│   ├── manifest.json                     # Ground-truth ROIs + negative-frame metadata
│   ├── positive/                         # 15–20 real chess broadcast/recap PNGs
│   ├── negative/                         # Non-chess / camera-cut / sidebar negative PNGs
│   └── debug-out/                        # Gitignored visual IoU & edge debug renders
├── manifests/
│   └── manifest.base.json                # Shared MV3 fields merged by scripts/build.mjs
├── scripts/
│   ├── build.mjs                         # esbuild bundler -> dist/chrome & dist/firefox
│   ├── eval-fixtures.mjs                 # Stage 3: Offline CV IoU & debug PNG generator
│   └── package-store.mjs                 # Stage 5: Reproducible Chrome & Firefox .zip packager
├── src/
│   ├── config/
│   │   └── links.ts                      # Single source of truth for external URLs (placeholders until Stage 5)
│   ├── data/
│   │   └── presets.json                  # Stage 4: Curated verified ROIs for ~15–20 chess channels
│   ├── core/                             # PURE LOGIC ONLY — ZERO chrome.*/browser.* or DOM imports
│   │   ├── types.ts                      # Canonical schemas, rect types, settings & state contracts
│   │   ├── geometry/
│   │   │   └── content-rect.ts           # Rendered video content rect forward/inverse math & clamping
│   │   ├── presets/
│   │   │   ├── schema.ts                 # Schema v1 validation, normalization & defaults
│   │   │   ├── matcher.ts                # Chess keyword dormancy classifier & channel variant selector
│   │   │   └── share-code.ts             # Compact KB1: Base64URL ShareCodePayload encoder/decoder
│   │   ├── sampling/
│   │   │   ├── rim-fill.ts               # 2–4 px outer rim median RGB, variance & axis-aware 1D stretch math
│   │   │   ├── snap-expand.ts            # Click-to-Snap 4-way edge expansion & magnetic drag snap math
│   │   │   ├── eval-grader.ts            # Stateless 5-step (w proportion) Guess-the-Eval grader
│   │   │   └── canvas-probe.ts           # Deterministic pixel verification for anti-fingerprinting check
│   │   └── cv/
│   │       ├── features.ts               # Grayscale, vertical Sobel gradients & bimodal histogram helpers
│   │       ├── chessboard.ts             # Adjacent 8-square alternating rank/edge verifier
│   │       ├── eval-detector.ts          # Hybrid vertical bimodal + uniform-bar fallback ROI detector
│   │       └── temporal.ts               # 2–3 tick lock-in & camera-cut hysteresis state machine
│   ├── platforms/                        # Browser APIs, DOM adapters, Canvas & Host-site integrations
│   │   ├── webext/
│   │   │   ├── api.ts                    # Tiny native wrapper: globalThis.browser ?? globalThis.chrome
│   │   │   ├── messaging.ts              # Typed popup <-> background <-> content message bus
│   │   │   └── storage.ts                # Quota-safe storage.sync (user) & storage.local (cache) adapter
│   │   ├── dom/
│   │   │   ├── video-observer.ts         # ResizeObserver, fullscreen, PiP & SPA <video> lifecycle tracker
│   │   │   ├── frame-sampler.ts          # OffscreenCanvas downscaler, readback self-check & taint guard
│   │   │   └── input-guard.ts            # Input/textarea/contentEditable/Shadow focus hotkey safety check
│   │   ├── adapter.ts                    # PlatformAdapter interface (getVideo, getChannelId, isExcluded, etc.)
│   │   ├── youtube/
│   │   │   ├── youtube-adapter.ts        # Live owner-link @handle (fallback /channel/UC...), SPA nav, /shorts/* block
│   │   │   └── progress-shield.ts        # Optional YouTube scrubber & duration spoiler CSS controller
│   │   ├── twitch/
│   │   │   └── twitch-adapter.ts         # Live/VOD player binding, channel slug & "Chess" category reader
│   │   └── embeds/
│   │       └── embed-adapter.ts          # Stage 2: youtube.com/embed/*, youtube-nocookie.com/embed/* & player.twitch.tv/*
│   ├── ui/                               # Zero-framework Shadow DOM & Extension Popup/Options UI
│   │   ├── overlay/
│   │   │   ├── shadow-host.ts            # Isolated ShadowRoot lifecycle & CSS stylesheet injection
│   │   │   ├── mask-layer.ts             # Mask DOM/canvas elements (sampled solid/axis-aware 1D-stretch, slate, black, blur)
│   │   │   ├── selection-tool.ts         # Click-to-Snap 10 fps hover preview, drag fallback & save-scope HUD
│   │   │   ├── peek-controller.ts        # Hold-E, click-to-peek, opt-in hover peek & Streamer Mode suppression
│   │   │   ├── guess-picker.ts           # Compact [+- ± = ∓ -+] picker & green/amber/red outline feedback
│   │   │   └── toast.ts                  # Subtle 3-second first-run dismissible toast
│   │   ├── popup/
│   │   │   ├── popup.html                # Toolbar popup markup (Stage 1 stub -> Stage 2 full UI; no inline scripts)
│   │   │   ├── popup.css                 # Compact native dark UI styles
│   │   │   └── popup-view.ts             # Stage 1: New Mask, Clear Masks & fill style; Stage 2: modes, Share Code & shield note
│   │   └── options/
│   │       ├── options.html              # Stage 2: Preset manager & settings page markup
│   │       ├── options.css               # Stage 2: Options page styles
│   │       └── options-view.ts           # Stage 2: Saved channel presets CRUD, Share Code import/export, hotkey & timing prefs
│   └── entry/                            # esbuild bundle entrypoints
│       ├── background.ts                 # Ephemeral MV3 service worker / background script (badge & command relay)
│       ├── content-main.ts               # Main-frame YouTube & Twitch orchestrator
│       ├── content-embed.ts              # Stage 2: Scoped embed-frame orchestrator
│       ├── popup.ts                      # Popup entrypoint (Stage 1 stub -> Stage 2 full popup)
│       └── options.ts                    # Stage 2: Options entrypoint
├── tests/                                # Vitest unit & architectural boundary tests
│   ├── core-purity.test.ts               # Enforces ZERO browser/DOM imports inside src/core/
│   ├── content-rect.test.ts              # Letterbox, pillarbox, ultrawide & rounding math tests
│   ├── share-code.test.ts                # Schema v1 validation & round-trip Share Code codec tests
│   ├── rim-fill.test.ts                  # Median RGB outlier rejection, variance & axis-aware 1D stretch tests
│   ├── eval-grader.test.ts               # 5-step w-proportion threshold & step-distance tests
│   └── cv-fixtures.test.ts               # Stage 3: Automated IoU & zero-false-positive fixture suite
├── .gitignore
├── AGENTS.md
├── LICENSE
├── PLAN.md
├── PROGRESS.md
├── package.json                          # Created in Stage 1
├── tsconfig.json                         # Created in Stage 1
└── vitest.config.ts                      # Created in Stage 1
```

---

## 3. Canonical TypeScript Interfaces (`src/core/types.ts`)

All coordinates in persistent schemas and runtime geometry use 4-decimal normalized coordinates (`[0, 1]`) relative to the **Rendered Video Content Rect**.

```typescript
/** Supported host platforms. */
export type PlatformId = "youtube" | "twitch";

/** Purpose of an individual mask region. */
export type MaskRole = "eval" | "lines" | "custom";

/**
 * Visual fill strategy stored in presets (Schema v1).
 * - "sampled": Auto outer-rim median RGB or axis-aware 1D perpendicular border stretch
 *   (h >= w stretches a 2 px vertical column horizontally; w > h stretches a 2 px horizontal row vertically).
 * - "solid": Flat solid color ("slate" | "black").
 * - "blur": Frosted backdrop blur (disallowed when role === "eval").
 */
export type MaskFillStyle = "sampled" | "solid" | "blur";

/** User-selectable solid color palette variants when style === "solid" (or fallback). */
export type SolidColorVariant = "slate" | "black";

/** Global extension activation behavior. */
export type ActivationMode = "smart_auto" | "always_on" | "manual_only";

/** 5-step chess evaluation symbols ordered from White winning (0) to Black winning (4). */
export type EvalSymbol = "+-" | "±" | "=" | "∓" | "-+";

/**
 * Normalized rectangle strictly relative to the active Rendered Video Content Rect
 * (fitted videoWidth/videoHeight stream area, excluding DOM letterbox/pillarbox bars).
 * All values are clamped to [0, 1] and rounded to 4 decimal places (0.0001 precision).
 */
export interface NormalizedRect {
  /** Left offset in [0, 1] from the left edge of the rendered video frame. */
  x: number;
  /** Top offset in [0, 1] from the top edge of the rendered video frame. */
  y: number;
  /** Width in (0, 1] as a fraction of the rendered video frame width. */
  w: number;
  /** Height in (0, 1] as a fraction of the rendered video frame height. */
  h: number;
}

/**
 * Single spoiler mask region within a layout variant.
 */
export interface MaskDefinition {
  /** Compact unique identifier within the variant (e.g. "m1", "m2"). */
  id: string;
  /** Normalized coordinates relative to the rendered video content rect. */
  rect: NormalizedRect;
  /** Semantic role; "blur" style is rejected/coerced to "sampled" if role === "eval". */
  role: MaskRole;
  /** Fill mode ("sampled" = Auto, "solid" = Slate/Black, "blur" = Frosted Blur). */
  style: MaskFillStyle;
  /** Optional explicit solid shade when style === "solid"; defaults to UserSettings.defaultSolidVariant. */
  solidVariant?: SolidColorVariant;
  /** Optional short human-readable label (e.g. "Eval Bar", "Engine Lines"). */
  label?: string;
}

/**
 * A candidate broadcast/video layout for a channel (e.g., "Live Broadcast", "Recap", "Legacy").
 * Before rendering masks, candidate ROIs with role === "eval" are verified against live frame
 * bar/board structure unless verificationMode === "static".
 */
export interface LayoutVariant {
  /** Compact variant ID unique within the ChannelPreset (e.g. "v1", "live", "recap"). */
  id: string;
  /** Human-readable layout name (e.g. "Main Recap", "Titled Tuesday Live"). */
  name: string;
  /** One or more masks applied together when this layout variant is active. */
  masks: MaskDefinition[];
  /**
    * Expected video stream aspect ratio (e.g. 1.7778 for 16:9) used to prioritize candidate
    * matching; omitted if aspect-agnostic.
    */
  aspectRatio?: number;
  /**
    * Side of the eval bar where the 8x8 chessboard sits ("left" | "right"), assisting fast ROI
    * verification on candidate presets.
    */
  boardSide?: "left" | "right";
  /**
    * "verified" (default for bundled/auto presets): confirm bar/board edges before covering so
    * camera cuts stay clean.
    * "static": apply unconditionally (used for degraded/shielded canvas or user-forced static masks).
    */
  verificationMode?: "verified" | "static";
}

/**
 * Per-channel preset record (Schema v1), stored per channel key in storage.sync (user-saved)
 * or bundled in src/data/presets.json.
 */
export interface ChannelPreset {
  /** Schema version discriminator; strictly 1 in v1. */
  schemaVersion: 1;
  /** Host platform identifier. */
  platform: PlatformId;
  /**
   * Canonical channel identifier:
   * - YouTube: normalized lowercase "@handle" from live watch-page owner link
   *   (falling back to "/channel/UC..." for handle-less channels).
   * - Twitch: normalized lowercase channel login slug.
   */
  channelId: string;
  /** Human-friendly channel display name (e.g. "GothamChess", "STLChessClub"). */
  displayName?: string;
  /** Ordered list of layout variants evaluated for this channel. */
  variants: LayoutVariant[];
  /** Epoch milliseconds of last user create/edit. */
  updatedAt: number;
}

/**
 * Compact payload encoded into copy/paste Preset Share Codes ("KB1:<base64url>").
 */
export interface ShareCodePayload {
  /** Schema version discriminator; strictly 1 in v1. */
  schemaVersion: 1;
  /** Optional target platform hint. */
  platform?: PlatformId;
  /** Optional channel slug/handle hint so recipients can import with 1 click. */
  channelId?: string;
  /** Optional human-readable channel/layout label. */
  displayName?: string;
  /** Exported layout variants (1 or more) with 4-decimal normalized rects. */
  variants: LayoutVariant[];
}

/**
 * Global user preferences persisted under "settings:v1" in storage.sync.
 */
export interface UserSettings {
  /** Schema version discriminator; strictly 1 in v1. */
  schemaVersion: 1;
  /** Master extension enabled toggle. */
  enabled: boolean;
  /** Dormancy / detection policy ("smart_auto" by default). */
  activationMode: ActivationMode;
  /** Default mask fill style for newly created or auto-detected eval masks ("sampled" = Auto). */
  defaultMaskStyle: MaskFillStyle;
  /** Preferred solid shade when style is "solid" or when canvas readback degrades ("slate" default). */
  defaultSolidVariant: SolidColorVariant;
  /** KeyboardEvent.key or code string for hold-to-peek (default "e", case-insensitive). */
  peekKey: string;
  /** Click-to-peek reveal duration in milliseconds (default 3000). */
  peekDurationMs: number;
  /** Opt-in hover-to-peek toggle (default false). */
  hoverPeekEnabled: boolean;
  /** Hover dwell delay in milliseconds before peeking when hoverPeekEnabled is true (default 300). */
  hoverPeekDelayMs: number;
  /** Stateless 5-step [+- ± = ∓ -+] Guess-the-Eval prompt on peek (default false). */
  guessEvalEnabled: boolean;
  /** Suppresses all hover outlines, peek affordances, and overlay chrome for OBS/coaching (default false). */
  streamerMode: boolean;
  /** Hides YouTube scrubber progress bar, chapter markers, and video duration (default false). */
  hideYoutubeProgressBar: boolean;
}
```

### Pure Frame Buffer Contract (`src/core/types.ts`)
To guarantee `src/core/` stays 100% free of browser globals (`ImageData`, `HTMLCanvasElement`, `OffscreenCanvas`), all sampling and CV functions consume a plain interface:

```typescript
export interface FrameBuffer {
  /** Raw RGBA pixel bytes (length === width * height * 4). */
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
}
```

---

## 4. Exact Rendered Video Content Rect Math (`src/core/geometry/content-rect.ts`)

HTML5 `<video>` elements on YouTube and Twitch render decoded frames using `object-fit: contain` inside a layout box that frequently differs in aspect ratio from the stream itself (Theater Mode pillarboxing, ultrawide monitors, non-16:9 streams, Fullscreen letterboxing).

### 4.1 Inputs
Let:
- $(B_x, B_y, B_w, B_h)$ be the `<video>` element's CSS layout box relative to the Shadow DOM overlay container:
  $$B_x = R_{\text{video}}.\text{left} - R_{\text{host}}.\text{left}, \quad B_y = R_{\text{video}}.\text{top} - R_{\text{host}}.\text{top}$$
  $$B_w = R_{\text{video}}.\text{width}, \quad B_h = R_{\text{video}}.\text{height}$$
- $(V_w, V_h) = (\text{video.videoWidth}, \text{video.videoHeight})$ be the intrinsic decoded stream dimensions in pixels.

**Readiness Guard:** If $B_w \le 0 \lor B_h \le 0 \lor V_w \le 0 \lor V_h \le 0$, the video content rect is `null` (do not render masks until `loadedmetadata` / `resize` provides positive dimensions).

### 4.2 Active Rendered Video Content Box $(O_x, O_y, C_w, C_h)$
Under uniform aspect-preserving fit (`object-fit: contain`), the uniform scale factor $s$ and rendered content box $(O_x, O_y, C_w, C_h)$ inside the overlay host are:

$$s = \min\!\left(\frac{B_w}{V_w},\; \frac{B_h}{V_h}\right)$$

$$C_w = V_w \cdot s, \qquad C_h = V_h \cdot s$$

$$O_x = B_x + \frac{B_w - C_w}{2}, \qquad O_y = B_y + \frac{B_h - C_h}{2}$$

Equivalently by aspect ratio comparison ($R_v = V_w / V_h$ vs. $R_b = B_w / B_h$):
- **Letterboxed ($R_v > R_b$, horizontal bars top & bottom):** $C_w = B_w$, $C_h = B_w / R_v$, $O_x = B_x$, $O_y = B_y + (B_h - C_h)/2$.
- **Pillarboxed ($R_v < R_b$, vertical bars left & right):** $C_h = B_h$, $C_w = B_h \cdot R_v$, $O_x = B_x + (B_w - C_w)/2$, $O_y = B_y$.
- **Exact Fit ($R_v = R_b$):** $(O_x, O_y, C_w, C_h) = (B_x, B_y, B_w, B_h)$.

*(Note: If a host platform ever applies `object-fit: cover` on a non-Shorts standard player, $s_{\text{cover}} = \max(B_w / V_w, B_h / V_h)$ is supported by passing `fitMode: "contain" | "cover"`, defaulting to `"contain"`.)*

### 4.3 Forward Projection (`NormalizedRect` $\to$ Overlay CSS Pixels)
Given a `NormalizedRect` $(x, y, w, h) \in [0, 1]^4$:

$$\text{cssLeft} = O_x + x \cdot C_w$$
$$\text{cssTop} = O_y + y \cdot C_h$$
$$\text{cssWidth} = w \cdot C_w$$
$$\text{cssHeight} = h \cdot C_h$$

### 4.4 Inverse Projection (Pointer Selection CSS Box $\to$ 4-Decimal `NormalizedRect`)
Given raw pointer coordinates $(p_{x1}, p_{y1})$ and $(p_{x2}, p_{y2})$ relative to the overlay host:
1. Clamp both endpoints strictly to the active video content bounds $[O_x, O_x + C_w] \times [O_y, O_y + C_h]$ so user selections never spill into black letterbox/pillarbox bars:
   $$x_{\min} = \text{clamp}(\min(p_{x1}, p_{x2}),\; O_x,\; O_x + C_w), \quad x_{\max} = \text{clamp}(\max(p_{x1}, p_{x2}),\; O_x,\; O_x + C_w)$$
   $$y_{\min} = \text{clamp}(\min(p_{y1}, p_{y2}),\; O_y,\; O_y + C_h), \quad y_{\max} = \text{clamp}(\max(p_{y1}, p_{y2}),\; O_y,\; O_y + C_h)$$
2. Normalize and round to 4 decimal places ($\text{round}_4(u) = \operatorname{ Math.round }(u \times 10000) / 10000$):
   $$x = \text{round}_4\!\left(\frac{x_{\min} - O_x}{C_w}\right), \quad y = \text{round}_4\!\left(\frac{y_{\min} - O_y}{C_h}\right)$$
   $$w = \text{round}_4\!\left(\frac{x_{\max} - x_{\min}}{C_w}\right), \quad h = \text{round}_4\!\left(\frac{y_{\max} - y_{\min}}{C_h}\right)$$

### 4.5 OffscreenCanvas Frame-Buffer Isomorphism
Because `offscreenCtx.drawImage(video, 0, 0, F_w, F_h)` copies **only** the intrinsic decoded video frame $(V_w \times V_h)$ without DOM letterbox/pillarbox bars, any `NormalizedRect` $(x, y, w, h)$ maps directly to `FrameBuffer` pixel indices $(F_w \times F_h)$ with zero offset distortion:

$$f_x = \operatorname{clamp}(\lfloor x \cdot F_w \rfloor,\; 0,\; F_w - 1), \qquad f_y = \operatorname{clamp}(\lfloor y \cdot F_h \rfloor,\; 0,\; F_h - 1)$$
$$f_w = \operatorname{clamp}(\lceil w \cdot F_w \rceil,\; 1,\; F_w - f_x), \qquad f_h = \operatorname{clamp}(\lceil h \cdot F_h \rceil,\; 1,\; F_h - f_y)$$

---

## 5. Five-Stage Implementation Roadmap & Exit Gates

| Stage | Name | Core Deliverables | Out of Scope (Deferred) | Pass / Fail Exit Gate |
| :---: | :--- | :--- | :--- | :--- |
| **0** | **Architecture & Contract** | `.gitignore`, GPLv3 `LICENSE`, `PLAN.md`, `AGENTS.md`, `PROGRESS.md`, Git `main` init & repo-local author config. | `package.json`, `npm install`, any files in `src/` or `scripts/`. | Human sign-off on `PLAN.md` & `AGENTS.md`; clean Stage 0 commit on `main`. |
| **1** | **YouTube Manual + Click-to-Snap Vertical Slice** | `package.json`, `tsconfig.json`, `vitest.config.ts`, `scripts/build.mjs` (`dist/chrome` & `dist/firefox`), `src/config/links.ts`, rendered content rect math, Shadow DOM overlay, minimal stub popup (`New Mask (Click-to-Snap)`, `Clear Channel Masks`, fill style selector), Click-to-Snap (10 fps preview + 4-way edge snap + 1–2 px pad) + drag fallback, `Auto` sampled background fill (median RGB + axis-aware 1D perpendicular border stretch) + Slate/Black, hold-`E` (input-safe) & click-to-peek, first-run 3s toast, live owner-link `@handle` (`fallback /channel/UC...`) per-channel (`storage.sync`) + `"This video only"` save, `/shorts/*` & PiP exclusions. | Twitch adapter, multi-box UI, Share Codes, Guess-the-Eval, Streamer Mode, progress-bar toggle, Options page, CV auto-detector, bundled `presets.json`. | `typecheck` + `vitest` + `build` green; unpacks cleanly in Chrome & Firefox; passes 5-point YouTube manual checklist (stub popup actions, Theater/Fullscreen/resize, SPA nav, input-safe `E`). |
| **2** | **Twitch, Multi-Box, UX Modes, Share Codes & Full UI** | Twitch live/VOD adapter, multi-box masks (`eval`/`lines`/`custom` + `Frosted Blur` for non-eval), `KB1:` Preset Share Codes, 3 Activation Modes (`Smart Auto`, `Always On`, `Manual Only`) + 1-click toolbar toggle, stateless 5-step `Guess the Eval` (`+-`, `±`, `=`, `∓`, `-+`), `Streamer / Coach Mode`, YouTube progress-bar/duration shield, full Popup & Options UI, `youtube.com/embed/*`, `www.youtube-nocookie.com/embed/*` & `player.twitch.tv/*` evaluation (`clips.twitch.tv/*` excluded; ship or cleanly drop). | Automatic CV eval-bar discovery (`src/core/cv/`), offline `/fixtures` harness, curated `presets.json`. | `typecheck` + `vitest` + `build` green; Share Code round-trip unit tests pass; passes 5-point Chrome/Firefox checklist across Twitch, Guess-the-Eval, Streamer Mode, multi-box, and Popup/Options. |
| **3** | **Offline `/fixtures` CV Harness, Detector & CI** | Pure `src/core/cv/` hybrid vertical-bar detector (vertical bimodal split + adjacent 8-square chessboard check + uniform 100% bar fallback + temporal state machine), `/fixtures` dataset (15–20 real chess frames + ground-truth JSON + hard negatives), `scripts/eval-fixtures.mjs` (IoU report + debug PNG overlays), `.github/workflows/cv-test.yml`. | Wiring live 1–2 fps CV loop into content scripts (deferred to Stage 4). | `typecheck` + `vitest` + `eval-fixtures` green; mean IoU meets target ($\ge 0.80$ on positives) and **0 false positives** on negative fixtures; debug overlay PNGs inspected. |
| **4** | **Live Auto-Detection, Bundled ROIs & Resilience** | Wire 1–2 fps `OffscreenCanvas` downscaled loop into YouTube/Twitch under `Smart Auto` / `Always On`; curated `src/data/presets.json` (~15–20 top chess channels with verified multi-variant ROIs); 2–3 tick temporal lock-in; camera-cut fade-out hysteresis & lazy rim re-sampling; startup anti-fingerprinting / tainted-canvas self-check + graceful `Flat Dark Slate` fallback & 1-line popup status note. | Store `.zip` packaging, final funding/repo URLs, public contributor docs. | `typecheck` + `vitest` + `build` green; passes 5-point live test covering instant zero-config masking, camera-cut disappearance/recovery, dormancy on non-chess videos, and Brave/RFP canvas shield fallback. |
| **5** | **Permissions Audit, Docs & Store Release Packaging** | Strict manifest permissions & CSP audit, wire real URLs in `src/config/links.ts`, author `README.md`, `PRIVACY.md`, `CONTRIBUTING.md`, `.github/FUNDING.yml`, and `scripts/package-store.mjs` producing deterministic `dist/kibitz-block-chrome-v*.zip` and `dist/kibitz-block-firefox-v*.zip`. | Post-v1 features. | `typecheck` + `vitest` + `build` + `package-store` green; zero extraneous files or permissions in `.zip` archives; passes final 5-point release verification checklist in Chrome & Firefox. |

---

## 6. v1.1.0 Architectural Addendum & Five-Stage Roadmap

Following the `v1.0.0` release and `v1.0.1` stabilization update, `v1.1.0` deepens detection reliability, decomposes the content orchestrator into testable collaborators, adds per-channel multi-layout switching, custom opaque mask colors, Board Focus Mode, and streamlines the Popup and Overlay UX while preserving every core invariant (zero runtime dependencies, `src/core/` purity, strict `storage.sync` quota safety, zero network calls, zero telemetry, and minimal YouTube/Twitch permissions).

### 6.1 Included in v1.1.0

- **Stage 1 (Core Refactor & Detection Reliability):**
  - Extract `MaskLayoutState` (`src/entry/mask-layout-state.ts`) and `CvRuntimeSession` (`src/entry/cv-session.ts`) out of `src/entry/player-controller.ts`, keeping `PlayerController` as a lean orchestrator.
  - Decouple `tests/v101-ux-fixes.test.ts` by moving shared DOM mocks to `tests/helpers/mock-dom.ts` and driving tests via public controller APIs and typed collaborator accessors rather than private-field casts.
  - Fix all three root causes of the auto-mask reload bug and unverified manual mask suppression: visible-only overlap deduplication (ignoring `hidden: true` and currently unverified `visible === false` manual masks across ROI batching, fast-path hits, full-frame detections, rendering, and summaries), wake-on-mutation `cvSession.rescan()` (even while `video.paused === true`), and `scheduleFollowUpScanRefresh()` post-mutation polling in `popup-view.ts` even when `status.maskCount > 0`.
  - Wire the `KB_RESCAN` message contract and controller handler (UI button deferred to Stage 4).
  - Fix the skipped-tick `lastSceneSignature` clobber during empty-scan throttling so gradual crossfades still exceed `SCENE_CHANGE_WAKE_DELTA` and wake discovery.
  - Add 1-tick hard scene-cut drop (`immediateHide: isSeek || largeSceneChange`) while keeping 2-tick low-delta glitch hysteresis, plus a one-shot `200 ms` fast-confirm timer (`FAST_CONFIRM_INTERVAL_MS = 200`) for `hits === 1` candidates and `missedTicks === 1` locked tracks without altering steady-state `600 ms` polling.
- **Stage 2 (Non-Destructive Pause/Wake & Sub-Pixel `boardRect` Exposure):**
  - Redesign Pause/Wake via `pauseOverlaySession()` so pausing preserves frozen dimmed/disabled manual and auto rows in the Popup, wakes cleanly on frame 0 with immediate verification, scopes Pause strictly to the current video/stream, and resets cleanly on `clearRouteState()`.
  - Expose sub-pixel verified `boardRect` geometry from `src/core/cv/chessboard.ts` -> `src/core/cv/eval-detector.ts` -> `src/core/cv/temporal.ts` for Stage 3 Board Focus framing while keeping `cv:bench` metrics and zero false positives intact.
- **Stage 3 (Per-Channel Layouts, Custom Mask Colors & Board Focus Mode):**
  - **Layouts per Channel:** Repurpose `ChannelPreset.variants` and optional `activeVariantId` on `schemaVersion: 1` (100% backward-compatible). Allow empty stored variants locally while stripping empty variants during `KB1:` Share Code export. Enforce a hard cap of `6` layouts x `8` masks per channel so every per-channel key stays comfortably inside Chromium's 8,192-byte `storage.sync` per-item quota.
  - **Custom Mask Color Picker:** Optional opaque `/^#[0-9a-f]{6}$/i` `customColor` stored alongside `style: "solid", solidVariant: "slate"` for backward compatibility, edited via inline swatches and a `#RRGGBB` input (never a native `<input type="color">` popup that can dismiss extension popups).
  - **Board Focus Mode:** Renders 4 `pointer-events: none` surround panels framing the largest verified `boardRect` with area hysteresis, immediate drop on scene cuts, and a manual 1-drag board fallback for eval-bar-less streams. Supports solid dark matte (`#12151c` default) plus inline swatches / `#RRGGBB`, and an opt-in Frosted Dark backdrop (`rgba(14,17,23,0.90)` with `18px` blur and `1px` subtle inner border). Holding `E` reveals the full frame, or opens the Guess Picker first when Guess-the-Eval is active and then fades surround panels and the eval mask together.
- **Stage 4 (Popup & Overlay UX Polish):**
  - Remove `Redraw` / `replaceMaskId` flows in favor of fast delete + redraw/layout workflows.
  - Split `src/ui/popup/popup-view.ts` into clean sub-views strictly within the `580px` height budget, adding the Layout Switcher bar, Rescan button, Board Focus toggle, and inline color swatches / `#RRGGBB` controls.
  - Fix hover-highlight rebuild/eye edge cases and add dashed `.kb-mask-ghost` preview outlines for hidden masks.
  - Add an opt-in / configurable On-Screen Eye Pill at `top: 54px; right: 14px` with collision nudge and `2 s` idle fade configured in Options.
- **Stage 5 (v1.1.0 Release Packaging & Verification):**
  - Bump version `1.0.1` -> `1.1.0` across `package.json`, `package-lock.json`, `manifests/manifest.base.json`, and `tests/release-invariants.test.ts`.
  - Update `README.md` (architecture & benchmark notes), `docs/STORE_LISTING.md`, and `docs/PROGRESS.md`.
  - Run `npm run package` and complete full Chrome + Firefox manual release verification.

### 6.2 Rejected / Out of Scope

- **Live Chat & Closed Captions (CC) CSS Shield:** Native 1-click toggles already exist in both YouTube and Twitch players; injecting brittle host-page CSS shields adds maintenance risk without clear user value.
- **Image URLs / Uploads or Rim-Sampling for Board Focus Background:** Avoids network calls, large storage payloads, and visually distracting stretched textures around large surround panels.
- **Audio Speech-to-Text (STT) Filtering:** Out of scope for a zero-dependency, low-CPU local video overlay extension.
- **PWA / Native Android Overlay:** Browser WebExtension APIs and Shadow DOM player mounts target desktop Chromium and Firefox.

### 6.3 Deferred to v1.2.0 Backlog

- Inline on-video Move/Resize handles for custom masks.
- Firefox for Android support.
- On-demand `activeTab` support for Kick and generic third-party embeds.
- Opt-in static preset catalog updates.

### 6.4 v1.1.0 Five-Stage Roadmap & Exit Gates

| Stage | Name | Core Deliverables | Out of Scope (Deferred) | Pass / Fail Exit Gate |
| :---: | :--- | :--- | :--- | :--- |
| **1** | **Core Refactor & Detection Reliability** | Extract `MaskLayoutState` (`src/entry/mask-layout-state.ts`) and `CvRuntimeSession` (`src/entry/cv-session.ts`) from `player-controller.ts`; move mock DOM to `tests/helpers/mock-dom.ts` and decouple `tests/v101-ux-fixes.test.ts`; visible-only overlap dedupe (ignoring hidden & unverified manual masks); wake-on-mutation `rescan()`; `popup-view.ts` post-mutation follow-up polling fix; `KB_RESCAN` message & handler; fix skipped-tick `lastSceneSignature` clobber; 1-tick `immediateHide` scene-cut drop + `200 ms` fast-confirm timer. | Pause/Wake redesign, `boardRect` CV exposure, multi-layout UI, custom colors, Board Focus, Eye Pill, Redraw removal, Popup Rescan button, version bump. | `typecheck`, `test`, `build`, and `cv:bench` green; all 8 Stage 1 break-test cases proven with unit tests; `player-controller.ts` line count reduced cleanly; 5-point Chrome & Firefox manual checklist passed. |
| **2** | **Non-Destructive Pause/Wake & Sub-Pixel `boardRect`** | Implement `pauseOverlaySession()` preserving frozen dimmed/disabled manual + auto rows in popup, frame-0 Wake + verify, per-video Pause scoping reset on `clearRouteState()`; plumb sub-pixel verified `boardRect` from `chessboard.ts` -> `eval-detector.ts` -> `temporal.ts`. | Multi-layout UI, custom mask color picker, Board Focus panels/UI, Popup refactor, Eye Pill, version bump. | `typecheck`, `test`, `build`, and `cv:bench` green (zero regression in IoU/VLeak/FP); Pause/Wake and `boardRect` unit tests pass; 5-point Chrome & Firefox manual checklist passed. |
| **3** | **Layouts, Custom Colors & Board Focus Core** | Schema v1 `variants` + `activeVariantId` multi-layout support (empty stored variants allowed, stripped on `KB1:` export, hard cap 6 layouts x 8 masks per channel); optional opaque `#RRGGBB` `customColor` alongside `solid`/`slate`; Board Focus 4-panel `pointer-events: none` surround engine framing largest verified `boardRect` with area hysteresis, scene-cut drop, 1-drag manual board fallback, `#12151c`/swatches/Frosted Dark backdrop, and `E`/Guess peek coordination. | Final Popup sub-view split & controls, Redraw removal, On-Screen Eye Pill, version bump & store packaging. | `typecheck`, `test`, `build`, and `cv:bench` green; quota-cap, Share Code, color validation, and Board Focus unit tests pass; 5-point Chrome & Firefox manual checklist passed. |
| **4** | **Popup & Overlay UX Polish** | Remove `Redraw` / `replaceMaskId`; split `popup-view.ts` sub-views within `580px` height budget; wire Layout Switcher bar, Rescan button, Board Focus toggle, inline color swatches/`#RRGGBB`; fix hover-highlight rebuild/eye edge cases + dashed `.kb-mask-ghost`; ship configurable On-Screen Eye Pill (`top: 54px; right: 14px`, collision nudge, `2 s` idle fade) in Options. | Version bump `1.0.1` -> `1.1.0`, final README/STORE_LISTING updates, release ZIP packaging. | `typecheck`, `test`, `build`, and `cv:bench` green; zero em-dashes in UI/docs; popup fits `<= 580px`; 5-point Chrome & Firefox manual checklist passed. |
| **5** | **v1.1.0 Release Polish & Store Packaging** | Bump version `1.0.1` -> `1.1.0` (`package.json`, `package-lock.json`, `manifests/manifest.base.json`, `tests/release-invariants.test.ts`); update `README.md`, `docs/STORE_LISTING.md`, and `docs/PROGRESS.md`; run `npm run package` for Chrome, Firefox, and AMO source ZIPs. | v1.2.0 backlog items (inline move/resize handles, Firefox Android, Kick `activeTab`, static preset updates). | `typecheck`, `test`, `build`, `cv:bench`, and `package` green; release invariant tests pass; final 5-point Chrome & Firefox release verification passed. |
