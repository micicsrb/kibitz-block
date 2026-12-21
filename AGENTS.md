# AGENTS.md — KibitzBlock Engineering Rules & Session Contract

Every human contributor and AI coding agent working in this repository MUST follow these rules without exception. Read `docs/PLAN.md` and `docs/PROGRESS.md` at the start of every session before writing or modifying files.

---

## 1. Pure Logic Rule (`src/core/` Isolation)

- **Zero Browser / DOM Dependencies in `src/core/`:**
  Files inside `src/core/` (rendered content rect math, preset schema & `KB1:` Share Code codec, CV detector, chessboard verifier, temporal tracker, rim background sampler math, Click-to-Snap edge expansion math, and Guess-the-Eval pixel-ratio grader) MUST NOT reference or import:
  - `chrome`, `browser`, or `src/platforms/*`
  - `window`, `document`, `navigator`, `HTMLElement`, `HTMLVideoElement`, `HTMLCanvasElement`, `OffscreenCanvas`, `CanvasRenderingContext2D`, `ImageData`, `ResizeObserver`, or `MutationObserver`
  - `src/ui/*` or `src/entry/*`
- **Plain Data Inputs:** All pixel-processing functions in `src/core/` accept plain TypeScript types (`FrameBuffer { data: Uint8ClampedArray; width: number; height: number }`, `NormalizedRect`, numeric primitives) so Vitest unit tests and Node offline `/fixtures` harnesses run natively in Node without DOM shims (`jsdom` / `happy-dom`).
- **Automated Enforcement:** `tests/core-purity.test.ts` (introduced in Stage 1) statically scans `src/core/**/*.ts` to fail CI immediately if forbidden globals or upward imports appear.

---

## 2. Dependency & Architecture Discipline

- **Approved Toolchain Only:** Plain TypeScript (`strict: true`), `esbuild`, and `vitest` (plus minimal Node-only dev tooling for Stage 3 PNG fixture decoding if needed).
- **Zero Runtime Dependencies:** Do NOT add React, Vue, Preact, Svelte, Lit, Tailwind, CSS frameworks, state libraries, or `webextension-polyfill` without explicit written user approval.
- **Native WebExtension Shim:** Always access extension APIs through `src/platforms/webext/api.ts` (`globalThis.browser ?? globalThis.chrome`).
- **Ephemeral Background Context:** `src/entry/background.ts` runs as an ephemeral MV3 Service Worker in Chromium and an event page in Firefox. Never rely on persistent module-level mutable variables across events; persist durable state in `storage.sync` or `storage.local`.
- **Shadow DOM Encapsulation:** Every DOM element injected into YouTube or Twitch pages (masks, hover previews, HUDs, toasts, Guess-the-Eval UI) must live inside our isolated Shadow DOM host (`src/ui/overlay/shadow-host.ts`) — except the optional YouTube progress-bar/duration CSS toggle, which uses a single scoped attribute/stylesheet cleanly removable on toggle-off.
- **Centralized External URLs:** Never hardcode GitHub, Issue, Ko-fi, Sponsor, or documentation URLs in UI or manifest files. Import them exclusively from `src/config/links.ts`.
- **UI Copy & Typography:** Avoid em-dashes (`—`) in UI copy and user-facing documentation; prefer short sentences, colons, parentheses, or middle dots (`·`). Keep visible labels concise while preserving descriptive `aria-label`s for accessibility.

---

## 3. Strict Stage Gating & Verification Protocol

- **Stay Inside the Active Stage:** Check `docs/PROGRESS.md` for the active stage. Never build or scaffold runtime features belonging to future stages.
- **Mandatory Stage Completion Checks:** Every implementation stage (Stages 1-5) MUST end by executing and passing all required commands with zero errors:
  1. `npm run typecheck`
  2. `npm test`
  3. `npm run build`
  4. `npm run cv:bench` (whenever CV or detection code is touched)
- **Intermediate Stage Verification (Stages 1-4):** Run autonomous live Chrome verification via `chrome-devtools-mcp` against `dist/chrome` covering all functional checks for the stage, confirming zero KibitzBlock console errors across the target page, Popup, and MV3 service worker, and capturing/inspecting screenshots. Report the verification results and screenshot observations concisely, then STOP and wait for human sign-off before running `git commit`.
- **Final Release Verification (Stage 5):** Run all automated checks (including `npm run package`), then present a crisp, concrete **5-point manual browser test checklist** covering both Chrome and Firefox release builds, and STOP awaiting user confirmation before committing or tagging.

---

## 4. Identity, Attribution, Git & `docs/PROGRESS.md` Discipline

- **Copyright & Author Privacy Invariant:**
  - Always use `Copyright (C) 2026 micicsrb and KibitzBlock contributors` (and `micicsrb and KibitzBlock contributors` for attribution notices).
  - Never write the author's legal name or personal email anywhere in code, comments, documentation, manifests, test fixtures, or commit messages.
  - Keep repository-local Git identity set to `user.name = "micicsrb"` and `user.email = "64493205+micicsrb@users.noreply.github.com"` (`--local` only; never modify `--global` Git config).
- **Update `docs/PROGRESS.md`:** Update stage status (`In Progress` -> `In Review` -> `Completed`) and deliverables in `docs/PROGRESS.md` at the end of each stage.
- **Human-Gated Commits Only:** NEVER run `git commit` until AFTER the user explicitly confirms that the current stage's review / manual gate passed.
- **Conventional Commits:** Use clean Conventional Commit messages (`chore:`, `feat:`, `fix:`, `test:`, `docs:`) scoped to the completed stage.
- **No Unsolicited Pushes:** NEVER run `git push`, create remote branches, or open pull requests unless explicitly instructed by the user.

---

## 5. Security, Permissions & Privacy Invariants

- **Zero Network Calls:** Never add `fetch()`, `XMLHttpRequest`, `WebSocket`, `navigator.sendBeacon()`, remote images, Google Fonts, or CDN assets anywhere in the extension.
- **Zero Telemetry:** Never collect, hash, or transmit browsing history, channel lists, watch durations, or error telemetry.
- **Strict Minimal Permissions:**
  - Host permissions must stay strictly scoped to YouTube (`youtube.com`, plus `www.youtube-nocookie.com/embed/*` in Stage 2) and Twitch (`twitch.tv` / `player.twitch.tv`, excluding `clips.twitch.tv/*`). **Never** request `<all_urls>` or `*://*/*`.
  - Never use `eval()`, `new Function()`, or inline `<script>` / `on*=""` attributes in HTML files.
- **Input-Safe Keyboard Handling:** Any keyboard shortcut listener (`E` peek or remapped key) MUST bail out immediately if modifier keys (`Ctrl`, `Alt`, `Meta`) are pressed or if the active element (including inside any `shadowRoot`) is an `<input>`, `<textarea>`, `<select>`, `contentEditable` node, or ARIA text input role.
- **Storage Quota Safety:** Store only compact user settings and user-created/edited per-channel presets (4-decimal normalized coordinates) in `storage.sync`. Keep auto-detected ROI caches, toast flags, and transient diagnostics strictly in `storage.local`.
