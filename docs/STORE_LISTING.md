# KibitzBlock v1.1.0 Store Listing & Review Metadata

Ready-to-paste copy and reviewer metadata for the Chrome Web Store, Microsoft Edge Add-ons, and Mozilla Add-ons (AMO). Zero new permissions were added in v1.1.0.

---

## What's New in v1.1.0 (Store Release Notes)

```text
What's New in v1.1.0 (zero new permissions):
• Board Focus Mode: Frame the detected chessboard with Solid Matte (custom dark colors) or Frosted Dark surround panels (even on videos with no eval bar), plus 1-click detected board selection or drag-to-frame and automatic scene-cut drop.
• Layouts Per Channel: Save, rename, delete, and switch between multiple layouts per channel right from the toolbar popup, with compact KB1: share codes.
• Custom Mask Colors: Pick from 6 matte dark swatches or enter any opaque #RRGGBB hex color in the inline Style & Color drawer.
• On-Screen Eye Toggle: Optional compact top-right eye pill on the video player to reveal or re-hide All, Custom, or Auto masks with idle fade.
• Redesigned Compact Popup & Options UI: Cleaner single-scroll popup with Rescan button, compact Channel Rule menu, and non-destructive Pause/Resume that keeps masks ready for instant restore.
• Improved Detection Reliability: Faster scene-cut drops, reliable auto-mask re-attachment after reloads or manual edits, and zero-flash live style/color updates.
```

---

## Chrome Web Store Metadata

### Extension Name

`KibitzBlock`

### Short Description (122 / 132 characters)

```text
Hide chess evaluation bars on YouTube and Twitch. Hold to peek, guess the eval, or hide video progress. Runs 100% locally.
```

### Detailed Description (Plain Text)

```text
Hide chess evaluation bars on YouTube and Twitch. Hold to peek, guess the eval, or hide video progress. Runs 100% locally with zero telemetry and zero network calls.

KEY FEATURES
• Automatic Eval Bar Detection: Locally detects vertical chess evaluation bars on YouTube and Twitch videos (plus curated layouts for 20 popular chess channels), drops masks cleanly on scene cuts, and restores them automatically when the board returns.
• Board Focus Mode: Frames the detected chessboard with Solid Matte (custom dark colors) or Frosted Dark surround panels to block surrounding distractions (works even on no-eval-bar speedruns and coaching videos), with 1-click board selection or drag-to-frame and automatic scene-cut fail-safe.
• Layouts Per Channel & Share Codes: Switch between saved layouts per channel (e.g., Recap vs Studio) in the toolbar popup, and export/import compact KB1: share codes.
• Drag-to-Draw Masks & Custom Colors: Drag exact boxes over eval bars, Stockfish move lines, or clocks (with an optional Auto-crop toggle to fit high-contrast edges). Choose background-matched Match fills, 6 matte dark swatches or any opaque #RRGGBB color, or Frosted Blur (non-eval boxes only so eval ratios never leak).
• Quick Peek & Optional On-Screen Eye Toggle: Hold E (customizable), click any masked bar, enable hover-to-peek, or turn on the compact on-screen eye pill to toggle All, Custom, or Auto masks. Hotkeys pause automatically while typing in chat, comments, or search.
• Guess the Eval Trainer: Optionally pick from a 5-step scale (+-, ±, =, ∓, -+) before revealing the bar to sharpen your position evaluation skills locally.
• Streamer & Coach Mode: Hides hover outlines, peek cursors, on-screen eye pill, and overlay UI for clean OBS recording or live coaching screen shares.
• YouTube Progress-Bar Shield: Optionally hides the YouTube scrubber, chapters, and video duration so remaining time never spoils sudden checkmates or resignations.
• Smart Auto Dormancy, Channel Rules & Non-Destructive Pause: Stays completely idle on non-chess videos by default, with per-channel Default, Always, and Ignore rules plus one-click Pause/Resume for the current video.

HOW TO USE
1. Open any chess video or stream on YouTube or Twitch.
2. KibitzBlock automatically detects and covers vertical evaluation bars in Smart Auto mode.
3. Hold E or click a masked bar to peek.
4. Click the KibitzBlock toolbar icon to toggle Board Focus, switch layouts, add custom masks, pick colors, set channel rules, or toggle Guess the Eval, Streamer Mode, and Hide Progress.

PRIVACY
KibitzBlock collects zero personal data, runs zero analytics, and makes zero remote network calls. Video frame analysis happens entirely locally in memory and pixels never leave your device.
Privacy Policy: https://github.com/micicsrb/kibitz-block/blob/main/PRIVACY.md

PERMISSIONS EXPLAINED
• Storage: Saves your settings, channel rules, and custom channel masks (synced only if your browser sync is enabled) plus a small local cache of detected bar positions.
• YouTube & Twitch site access: Required solely to render local masks over YouTube, Twitch, and embedded YouTube/Twitch players. KibitzBlock never runs on other websites and is disabled on YouTube Shorts, Twitch Clips, and Picture-in-Picture.
• Zero new permissions were added in v1.1.0.

OPEN SOURCE & SUPPORT
Source code and issue tracker: https://github.com/micicsrb/kibitz-block
Report a bug: https://github.com/micicsrb/kibitz-block/issues

Version 1.1.0: Added Board Focus Mode (Solid Matte + Frosted Dark + standalone board detection + 1-click or drag board pick), per-channel Layouts, custom opaque #RRGGBB mask colors, optional On-Screen Eye Toggle, redesigned compact Popup and Options UI, non-destructive Pause/Resume, and improved reload and scene-cut auto-detection reliability. Zero new permissions added.
```

---

## Chrome Web Store Privacy Practices Tab

### Single-Purpose Statement

```text
KibitzBlock hides chess evaluation bars and engine spoilers on YouTube and Twitch video players entirely locally in the browser.
```

### Permission Justifications

- **`storage`:** Stores user preferences (activation mode, fill style, hotkey, peek timing, feature toggles, channel rules) and user-created per-channel mask coordinates in `storage.sync`, plus a bounded local cache of auto-detected evaluation bar positions and a one-time first-run toast flag in `storage.local`.
- **Host permissions (`https://www.youtube.com/*`, `https://youtube.com/*`, `https://m.youtube.com/*`):** Required to attach the isolated overlay to YouTube video players, sample downscaled video frames locally to detect evaluation bars and match backdrop colors, read the active channel handle for per-channel presets/rules, and optionally hide the YouTube progress bar and duration.
- **Host permissions (`https://www.twitch.tv/*`, `https://twitch.tv/*`, `https://m.twitch.tv/*`):** Required to attach the isolated overlay to Twitch live and VOD players, sample downscaled video frames locally, read the live stream category (`Chess`) for Smart Auto dormancy, and identify the active channel login for per-channel presets/rules.
- **Host permissions (`https://www.youtube-nocookie.com/embed/*`, `https://player.twitch.tv/*`, and YouTube `/embed/*`):** Required to support session-only masks and local detection inside embedded YouTube and Twitch video frames without requesting permissions for third-party host websites.

### Remote Code Certification

- **Are you using remote code?** **No, I am not using remote code.**
- All JavaScript, CSS, HTML, and icon assets are statically bundled inside the extension package. Zero `eval()`, zero `new Function()`, zero remote scripts, and zero outbound network calls exist anywhere in the extension.

### Data Use Disclosure Notes

- KibitzBlock does **not** collect or transmit any personal or user data to the developer or any third party.
- User preferences and manual per-channel mask coordinates are stored via the browser's `chrome.storage.sync` API (which Chrome may sync through the user's own Google account when Chrome Sync is enabled). Auto-detected ROI caches and local flags remain strictly in `chrome.storage.local`.

---

## Microsoft Edge Add-ons Status & Checklist

- **Status:** **Live** ([Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/kibitzblock/djheklcoeeegbfaiggjahjolhdklanej)). Firefox Add-ons is also live; Chrome Web Store listing is planned next.
- **Listing URL:** `https://microsoftedge.microsoft.com/addons/detail/kibitzblock/djheklcoeeegbfaiggjahjolhdklanej`
- **Package:** `release/kibitz-block-v1.1.0-chrome.zip` (Chromium MV3 build, `minimum_chrome_version: "116"`).
- **Listing copy:** Uses the unified 122-character short description, plain-text detailed description, What's New in v1.1.0 release notes, and Privacy Policy URL (`https://github.com/micicsrb/kibitz-block/blob/main/PRIVACY.md`) above.
- **Certification notes:** Local-only execution, zero telemetry, zero remote code, `storage` + YouTube/Twitch host permissions only (zero new permissions in v1.1.0).

---

## Mozilla Add-ons (AMO) Reviewer Build Instructions

KibitzBlock bundles TypeScript into readable, unminified JavaScript (`minify: false`) using `esbuild` with zero runtime dependencies.

### Prerequisites

- **Node.js:** `>= 22.0.0` (verified on Node.js 22 and Node.js 24)
- **npm:** bundled with Node.js (uses `package-lock.json`)
- **OS:** Linux, macOS, or Windows

### Exact Reproduction Steps

1. Extract `kibitz-block-v1.1.0-source.zip` into a clean directory.
2. Install locked devDependencies:
   ```bash
   npm ci
   ```
3. Build the extension bundles:
   ```bash
   npm run build
   ```
4. The Firefox extension bundle is emitted to `dist/firefox/` and matches the contents of the submitted `kibitz-block-v1.1.0-firefox.zip` file-for-file.
5. *(Optional)* Run `npm run typecheck`, `npm test`, or `npm run package` to verify types, automated tests, and deterministic `.zip` packaging (`release/kibitz-block-v1.1.0-firefox.zip`).

### Firefox Manifest Notes

- Gecko Add-on ID: `kibitz-block@micicsrb.github.io`
- Minimum Firefox Version: `140.0`
- `data_collection_permissions`: `{ "required": ["none"] }`
- Background script: MV3 `background.scripts: ["background.js"]` (`type: "module"`)

---

GNU GPLv3 · © 2026 micicsrb and KibitzBlock contributors
