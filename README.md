<p align="center">
  <img src="assets/icons/icon-128.png" width="64" height="64" alt="KibitzBlock icon" />
</p>

<h1 align="center">KibitzBlock</h1>

<p align="center">
  Hide chess evaluation bars on YouTube and Twitch. Hold to peek, guess the eval, or hide video progress. Runs 100% locally.
</p>

<p align="center">
  <a href="https://addons.mozilla.org/en-US/firefox/addon/kibitzblock/"><img src="https://img.shields.io/amo/v/kibitzblock?style=flat-square&label=Firefox%20Add-ons&logo=firefox-browser&logoColor=white&color=ff7139" alt="Install on Firefox Add-ons" /></a>
  <a href="https://microsoftedge.microsoft.com/addons/detail/kibitzblock/djheklcoeeegbfaiggjahjolhdklanej"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fmicrosoftedge.microsoft.com%2Faddons%2Fgetproductdetailsbycrxid%2Fdjheklcoeeegbfaiggjahjolhdklanej&query=%24.version&prefix=v&style=flat-square&label=Edge%20Add-ons&color=0078d7" alt="Install on Microsoft Edge Add-ons" /></a>
  <a href="https://github.com/micicsrb/kibitz-block/releases/latest"><img src="https://img.shields.io/github/v/release/micicsrb/kibitz-block?style=flat-square&label=Release&color=10b981" alt="Latest release" /></a>
  <a href="https://github.com/micicsrb/kibitz-block/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/micicsrb/kibitz-block/ci.yml?branch=main&style=flat-square&label=CI" alt="CI status" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-GPLv3-3b82f6?style=flat-square" alt="License: GNU GPLv3" /></a>
  <a href="https://ko-fi.com/micicsrb"><img src="https://img.shields.io/badge/support-Ko--fi-f59e0b?style=flat-square" alt="Support on Ko-fi" /></a>
</p>

<table>
  <thead>
    <tr>
      <th align="center" width="50%">Before (Spoiler)</th>
      <th align="center" width="50%">After (KibitzBlock)</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td align="center">
        <img src="docs/screenshots/before.png" width="100%" alt="Chess broadcast with a visible evaluation bar spoiling the position" />
        <br />
        <sub>Exposed eval bar immediately gives away who is winning.</sub>
      </td>
      <td align="center">
        <img src="docs/screenshots/after.png" width="100%" alt="Same chess broadcast with KibitzBlock automatically masking the eval bar with a background-matched fill" />
        <br />
        <sub>Eval bar auto-detected and matched to the backdrop.</sub>
      </td>
    </tr>
  </tbody>
</table>

<details>
  <summary>More screenshots &amp; demo (Wake/Pause, Guess the Eval &amp; Popup)</summary>
  <br />
  <table>
    <thead>
      <tr>
        <th align="center">1-Click Wake / Pause</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td align="center">
          <img src="docs/screenshots/wake-pause.gif" width="100%" alt="Toggling Wake and Pause in the KibitzBlock popup to instantly mask and unmask the evaluation bar" />
          <br />
          <sub>Toggle masking on or off for the current video without changing your saved channel rule.</sub>
        </td>
      </tr>
    </tbody>
  </table>
  <table>
    <thead>
      <tr>
        <th align="center" width="48%">Toolbar Popup</th>
        <th align="center" width="52%">Guess the Eval</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td align="center" valign="top">
          <img src="docs/screenshots/popup.png" width="320" alt="KibitzBlock toolbar popup showing Smart Auto status, channel rules, auto-detected mask controls, and quick toggles" />
          <br />
          <sub>Channel rules, mask styles, and quick toggles in one compact popup.</sub>
        </td>
        <td align="center" valign="top">
          <img src="docs/screenshots/guess-eval.png" width="100%" alt="Guess the Eval 5-step picker prompting +- to -+ before revealing the eval bar" />
          <br />
          <sub>Call the position (<code>1</code>-<code>5</code>) before the bar reveals.</sub>
        </td>
      </tr>
    </tbody>
  </table>
</details>

## Installation

### Firefox (140+) & Microsoft Edge (116+)

<p>
  <a href="https://addons.mozilla.org/en-US/firefox/addon/kibitzblock/">
    <img src="https://img.shields.io/badge/Get_it_for_Firefox-FF7139?style=for-the-badge&logo=firefox-browser&logoColor=white" alt="Get KibitzBlock for Firefox" />
  </a>
  <a href="https://microsoftedge.microsoft.com/addons/detail/kibitzblock/djheklcoeeegbfaiggjahjolhdklanej">
    <img src="https://img.shields.io/badge/Get_it_for_Microsoft_Edge-0078D7?style=for-the-badge" alt="Get KibitzBlock for Microsoft Edge" />
  </a>
</p>

- **Firefox:** 1-click install from [**Firefox Add-ons**](https://addons.mozilla.org/en-US/firefox/addon/kibitzblock/).
- **Microsoft Edge:** 1-click install from [**Microsoft Edge Add-ons**](https://microsoftedge.microsoft.com/addons/detail/kibitzblock/djheklcoeeegbfaiggjahjolhdklanej).

After installing, pin KibitzBlock to your toolbar and refresh any open YouTube or Twitch tab.

### Chrome, Brave, Vivaldi, Opera & Other Chromium Browsers (116+)

*Chrome Web Store listing is planned next (which will bring 1-click installs to all Chromium browsers).* Until it is live, you can install the pre-built package in ~30 seconds (or follow the [**visual step-by-step guide with screenshots**](https://ko-fi.com/post/How-to-Install-KibitzBlock-Chrome-Edge-Brave-J3E82BN4FJ)):

1. Download `kibitz-block-...-chrome.zip` from the [**latest GitHub Release**](https://github.com/micicsrb/kibitz-block/releases/latest).
2. Unzip it to a permanent folder (e.g., `Documents/KibitzBlock`); do not move or delete this folder after installing.
3. Open `chrome://extensions` (or `brave://extensions`, `vivaldi://extensions`, `opera://extensions`), turn on **Developer mode**, click **Load unpacked**, and select the unzipped folder.
4. Pin KibitzBlock to your toolbar and refresh any open YouTube or Twitch tab.

> **Brave note:** If Brave's strict fingerprinting shield pauses local Auto-Detect, click the Shields icon on YouTube/Twitch and relax **Block fingerprinting** for that site (manual masks work either way).

## Quick Start

1. **Watch normally:** On chess videos and streams, KibitzBlock detects and hides the evaluation bar automatically (and stays idle on non-chess content).
2. **Peek anytime:** Hold `E` or click a mask to reveal it briefly. On multi-board streams, only the board under your cursor reveals.
3. **Customize:** Click the toolbar icon to set channel rules (`Default`, `Always`, `Ignore`), turn on **Guess the Eval**, or draw manual masks over engine lines.

## Features

- **Auto-Detection & Camera Cuts:** Finds vertical evaluation bars on the fly with fast confirmation, drops masks cleanly on scene cuts, and restores them automatically when the board returns (including reliable re-attachment on reloads and after deleting or hiding manual masks).
- **Board Focus Mode:** Frames the detected chessboard with 4 surround panels (`Solid Matte` with custom dark colors, or opt-in `Frosted Dark`) to block everything around the board, working automatically even on videos with no eval bar. Includes 1-click detected board selection or drag-to-frame in `Set board`, automatic scene-cut drop, and full-frame peek with `E`.
- **Layouts Per Channel:** Save and switch between multiple layouts per channel (up to 6 layouts and 24 masks per channel, e.g., Recap vs Studio) right from the toolbar popup, with compact `KB1:` share codes for exporting and importing setups.
- **Drag-to-Draw Masks & Custom Colors:** Drag exact boxes over eval bars, Stockfish lines, or clocks (with an optional `Auto-crop` toggle in the selection HUD to snap dragged edges). Choose background-matched `Match`, `Solid` with 6 curated matte dark swatches or any opaque `#RRGGBB` color, or `Blur` (non-eval boxes only, so eval ratios never bleed through).
- **On-Screen Eye Toggle:** Optional compact eye pill in the top-right corner of the video player to toggle masks on or off without opening the popup, configurable for `All`, `Custom only`, or `Auto only` masks with idle fade and edge-collision nudging.
- **Guess the Eval:** Optional prompt (`+-`, `±`, `=`, `∓`, `-+`) before revealing the bar, graded locally from the video frame so you can practice judging positions yourself.
- **Instant Peek & Multi-Board Support:** Hold `E` (remappable) or click a mask to peek (or enable hover-to-peek). Targets only the hovered board on dual-board broadcasts, lifts Board Focus cleanly during peeks, and never fires while typing in chat, comments, or search.
- **YouTube Progress-Bar Shield:** Optionally hides the timeline scrubber, chapters, and video duration so remaining time doesn't spoil checkmates or resignations.
- **Smart Auto, Channel Rules & Non-Destructive Pause:** Stays idle on non-chess videos by default. Override any channel with `Default`, `Always`, or `Ignore`, or use one-click `Pause`/`Resume` for the current video without losing active masks or needing a reload.
- **Redesigned Compact Popup & Options UI:** Single-scroll toolbar popup with inline Style/Color drawer, layout switcher, Rescan button, Board Focus strip, and matching Options page.
- **Streamer / Coach Mode:** Hides hover outlines, peek prompts, on-screen eye pill, and notifications for clean OBS capture or live coaching screen shares.
- **Privacy-Shield Fallback:** If strict anti-fingerprinting settings (Brave Strict Shields, Firefox `privacy.resistFingerprinting`) or protected streams block video pixel access, KibitzBlock switches cleanly to manual `Slate` masks.

*Auto-Detect missed a broadcast layout?* [Open an issue with a screenshot](https://github.com/micicsrb/kibitz-block/issues) so I can improve it.

**Supported Platforms:** Desktop browsers on YouTube (`youtube.com`, `m.youtube.com`), Twitch (`twitch.tv`, `m.twitch.tv`), and embedded players (`youtube.com/embed/*`, `www.youtube-nocookie.com/embed/*`, `player.twitch.tv/*`, session-only). Disabled on YouTube Shorts, Picture-in-Picture (PiP), and Twitch Clips.

## Privacy

KibitzBlock collects **zero** user data, runs **zero** analytics or telemetry, and makes **zero** network requests. Detection runs entirely in memory using lightweight pixel heuristics (no bundled ML models), so video frames never leave your browser.

See [`PRIVACY.md`](./PRIVACY.md) for the full breakdown of local storage and permissions.

## Development

Written in strict TypeScript with `esbuild` and `vitest`, zero runtime dependencies, and no bundled ML weights. Requires **Node.js 22+**.

```bash
git clone https://github.com/micicsrb/kibitz-block.git
cd kibitz-block
npm ci                 # Install devDependencies
npm run typecheck      # Type-check with strict TypeScript
npm test               # Run unit, packaging, and synthetic detection tests
npm run build          # Build dist/chrome/ and dist/firefox/
npm run package        # Build release zips for Chrome, Firefox, and AMO source review
```

### Architecture & Benchmark

Pure geometry, schema/Share Code serialization, rim sampling, Guess-the-Eval grading, and CV detection live in `src/core/` with zero browser or DOM imports (enforced by `tests/core-purity.test.ts`). On content pages, `PlayerController` delegates layout/mask state and quota-safe preset building to `MaskLayoutState` (`src/entry/mask-layout-state.ts`) and live detection, verification, and scene-cut hysteresis to `CvRuntimeSession` (`src/entry/cv-session.ts`). Offline CV accuracy is measured via `npm run cv:bench` (see [`fixtures/README.md`](./fixtures/README.md) for fixture labeling with `npm run label-fixtures`).

### Load a Local Build

- **Chrome / Edge / Brave / Vivaldi / Opera:** Open `chrome://extensions` (or your browser's extensions page), enable **Developer mode**, click **Load unpacked**, and select `dist/chrome/`.
- **Firefox (140+):** Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on**, and select `dist/firefox/manifest.json`.

To report bugs or contribute fixes, see [`CONTRIBUTING.md`](./CONTRIBUTING.md) or [GitHub Issues](https://github.com/micicsrb/kibitz-block/issues).

## Support

KibitzBlock is free and open source. If you find it useful, voluntary tips are always welcome.

<p>
  <a href="https://ko-fi.com/micicsrb">
    <img src="https://img.shields.io/badge/Support_on_Ko--fi-F59E0B?style=for-the-badge&logo=ko-fi&logoColor=white" alt="Support KibitzBlock on Ko-fi" />
  </a>
</p>

## License

[GNU GPLv3](./LICENSE) · © 2026 micicsrb and KibitzBlock contributors
