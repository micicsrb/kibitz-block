# KibitzBlock v1.0.1 Store Listing & Review Metadata

Ready-to-paste copy and reviewer metadata for the Chrome Web Store, Microsoft Edge Add-ons, and Mozilla Add-ons (AMO).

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
• Automatic Eval Bar Detection: Locally detects vertical chess evaluation bars on YouTube and Twitch videos (plus curated layouts for 20 popular chess channels) and fades masks out cleanly during commentator camera cuts.
• Click-to-Snap & Custom Masks: Click once on any eval bar or engine box to snap a mask cleanly to its edges, or drag to cover Stockfish move lines and other on-screen spoilers.
• Seamless Background Matching: Auto-sampled Match fills blend into studio backdrops, alongside Slate, Black, and Frosted Blur (restricted to non-eval boxes so evaluation ratios never leak).
• Quick Peek Controls: Hold E (customizable) or click any masked bar to peek briefly, with optional hover-to-peek. Hotkeys pause automatically whenever you type in chat, comments, or search boxes.
• Guess the Eval Trainer: Optionally pick from a 5-step scale (+-, ±, =, ∓, -+) before revealing the bar to sharpen your position evaluation skills locally.
• Streamer & Coach Mode: Hides hover outlines, peek cursors, and overlay UI for clean OBS recording or live coaching screen shares.
• YouTube Progress-Bar Shield: Optionally hides the YouTube scrubber, chapters, and video duration so remaining time never spoils sudden checkmates or resignations.
• Smart Auto Dormancy & Channel Rules: Stays completely idle on non-chess videos by default, with per-channel Default, Always, and Ignore rules plus one-click Pause/Wake.
• Preset Share Codes: Copy and import compact KB1: share codes to reuse or share custom channel layouts.

HOW TO USE
1. Open any chess video or stream on YouTube or Twitch.
2. KibitzBlock automatically detects and covers vertical evaluation bars in Smart Auto mode.
3. Hold E or click a masked bar to peek.
4. Click the KibitzBlock toolbar icon to add custom masks, change fill styles, set channel rules, or toggle Guess the Eval, Streamer Mode, and Hide Progress.

PRIVACY
KibitzBlock collects zero personal data, runs zero analytics, and makes zero remote network calls. Video frame analysis happens entirely locally in memory and pixels never leave your device.
Privacy Policy: https://github.com/micicsrb/kibitz-block/blob/main/PRIVACY.md

PERMISSIONS EXPLAINED
• Storage: Saves your settings, channel rules, and custom channel masks (synced only if your browser sync is enabled) plus a small local cache of detected bar positions.
• YouTube & Twitch site access: Required solely to render local masks over YouTube, Twitch, and embedded YouTube/Twitch players. KibitzBlock never runs on other websites and is disabled on YouTube Shorts, Twitch Clips, and Picture-in-Picture.

OPEN SOURCE & SUPPORT
Source code and issue tracker: https://github.com/micicsrb/kibitz-block
Report a bug: https://github.com/micicsrb/kibitz-block/issues

Version 1.0.1: Fixed Firefox content-script pixel readback on YouTube and Twitch, improved exact manual box drawing with optional Auto-crop, disabled pixel-dependent controls on protected/shielded streams without altering saved settings, refined manual-only Clear and in-memory HUD preferences, and prevented adjacent thin-slit duplicate auto masks.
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
- **Package:** `release/kibitz-block-v1.0.1-chrome.zip` (Chromium MV3 build, `minimum_chrome_version: "116"`).
- **Listing copy:** Uses the unified 122-character short description, plain-text detailed description, and Privacy Policy URL (`https://github.com/micicsrb/kibitz-block/blob/main/PRIVACY.md`) above.
- **Certification notes:** Local-only execution, zero telemetry, zero remote code, `storage` + YouTube/Twitch host permissions only.

---

## Mozilla Add-ons (AMO) Reviewer Build Instructions

KibitzBlock bundles TypeScript into readable, unminified JavaScript (`minify: false`) using `esbuild` with zero runtime dependencies.

### Prerequisites

- **Node.js:** `>= 22.0.0` (verified on Node.js 22 and Node.js 24)
- **npm:** bundled with Node.js (uses `package-lock.json`)
- **OS:** Linux, macOS, or Windows

### Exact Reproduction Steps

1. Extract `kibitz-block-v1.0.1-source.zip` into a clean directory.
2. Install locked devDependencies:
   ```bash
   npm ci
   ```
3. Build the extension bundles:
   ```bash
   npm run build
   ```
4. The Firefox extension bundle is emitted to `dist/firefox/` and matches the contents of the submitted `kibitz-block-v1.0.1-firefox.zip` file-for-file.
5. *(Optional)* Run `npm run typecheck`, `npm test`, or `npm run package` to verify types, automated tests, and deterministic `.zip` packaging (`release/kibitz-block-v1.0.1-firefox.zip`).

### Firefox Manifest Notes

- Gecko Add-on ID: `kibitz-block@micicsrb.github.io`
- Minimum Firefox Version: `140.0`
- `data_collection_permissions`: `{ "required": ["none"] }`
- Background script: MV3 `background.scripts: ["background.js"]` (`type: "module"`)

---

GNU GPLv3 · © 2026 micicsrb and KibitzBlock contributors
