<p align="center">
  <img src="assets/icons/icon-128.png" width="64" height="64" alt="KibitzBlock icon" />
</p>

<h1 align="center">KibitzBlock</h1>

<p align="center">
  Enjoy YouTube and Twitch chess broadcasts and sharpen your positional judgment without baked-in engine spoilers, 100% locally in your browser.
</p>

<p align="center">
  <a href="https://github.com/micicsrb/kibitz-block/actions/workflows/ci.yml"><img src="https://github.com/micicsrb/kibitz-block/actions/workflows/ci.yml/badge.svg" alt="CI status" /></a>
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
        <sub>Baked-in eval bar immediately gives away who is winning.</sub>
      </td>
      <td align="center">
        <img src="docs/screenshots/after.png" width="100%" alt="Same chess broadcast with KibitzBlock automatically masking the eval bar with a background-matched fill" />
        <br />
        <sub>Auto-detected and matched to the backdrop with zero board overlap.</sub>
      </td>
    </tr>
  </tbody>
</table>

<details>
  <summary>More screenshots (Guess the Eval &amp; Popup)</summary>
  <br />
  <table>
    <thead>
      <tr>
        <th align="center" width="52%">Guess the Eval (5-Step Trainer)</th>
        <th align="center" width="48%">Toolbar Popup</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td align="center" valign="top">
          <img src="docs/screenshots/guess-eval.png" width="100%" alt="Guess the Eval 5-step picker prompting +- to -+ before revealing the eval bar" />
          <br />
          <sub>Call the position (<code>1</code>-<code>5</code>) before the bar reveals.</sub>
        </td>
        <td align="center" valign="top">
          <img src="docs/screenshots/popup.png" width="320" alt="KibitzBlock toolbar popup showing Smart Auto status, channel rules, auto-detected mask controls, and quick toggles" />
          <br />
          <sub>Channel rules, mask styles, and quick toggles in one compact popup.</sub>
        </td>
      </tr>
    </tbody>
  </table>
</details>

## Features

- **Local Auto-Detection & Camera-Cut Fade-Out:** Detects vertical evaluation bars locally on downscaled frames (plus curated verified layouts for 20 major chess channels), fades masks out during commentator camera cuts, and restores them as soon as the board returns.
- **Guess the Eval (5-Step Trainer):** Optional stateless prompt (`+-`, `±`, `=`, `∓`, `-+`) before revealing an eval bar, graded locally from pixel proportions with accessible color + symbol feedback to train your own evaluation sense.
- **Multi-Board Cursor-Targeted Peek:** Hold `E` (remappable) or click a masked bar to peek briefly, targeting only the hovered board on dual-board broadcasts. Hotkeys stay input-safe while typing in chat, comments, or search, with opt-in hover-to-peek.
- **Click-to-Snap & Blurred Engine Lines:** Click once to snap tightly onto eval bars without encroaching on the chessboard, or drag custom multi-box masks. Choose background-matched `Match` fills, `Slate`, `Black`, or `Frosted Blur` (restricted to non-eval boxes like Stockfish lines so eval ratios never leak).
- **YouTube Progress-Bar Shield:** Optional toggle hiding the YouTube scrubber, chapters, and video duration so remaining time never spoils sudden checkmates or resignations.
- **Smart Auto Dormancy & Channel Rules:** Stays completely idle on non-chess videos by default, with per-channel `Default`, `Always`, and `Ignore` rules plus 1-click session `Pause`/`Wake`.
- **Streamer / Coach Mode:** Suppresses hover outlines, peek affordances, prompts, and toasts for clean OBS capture or live coaching screen shares.
- **Preset Share Codes (`KB1:`):** Export and import compact, schema-validated per-channel mask layouts.
- **Graceful Privacy-Shield Fallback:** Detects randomized or protected canvas readback (Brave Strict Shields, Firefox `privacy.resistFingerprinting`, or protected streams) and falls back cleanly to manual `Slate` masks.

**Supported Platforms:** YouTube (`youtube.com`, `m.youtube.com`), Twitch (`twitch.tv`, `m.twitch.tv`), and scoped session-only embeds (`youtube.com/embed/*`, `www.youtube-nocookie.com/embed/*`, `player.twitch.tv/*`). Disabled on YouTube Shorts (`/shorts/*`), Picture-in-Picture (PiP), and Twitch Clips (`clips.twitch.tv/*`).

## Privacy

KibitzBlock collects **zero** user data, runs **zero** telemetry or analytics, and makes **zero** outbound network requests. All frame sampling runs locally in memory and video pixels never leave your device.

See the full breakdown of storage and minimal permissions in [`PRIVACY.md`](./PRIVACY.md).

## Installation

### Browser Stores

<!-- Replace with live store links once Chrome Web Store and Firefox Add-ons listings are approved -->
- **Chrome Web Store:** Coming soon
- **Firefox Add-ons (AMO):** Coming soon

### Load Locally from Source

Requires **Node.js 22+**.

```bash
git clone https://github.com/micicsrb/kibitz-block.git
cd kibitz-block
npm ci
npm run build
```

- **Chrome / Edge / Brave:** Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `dist/chrome/`.
- **Firefox (140+):** Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on**, and select `dist/firefox/manifest.json`.

## Development

Built with strict TypeScript, `esbuild`, and `vitest` with zero runtime npm dependencies.

```bash
npm ci                 # Install devDependencies
npm run typecheck      # Strict TypeScript check
npm test               # Unit, core-purity, release-invariant, and synthetic CV tests
npm run build          # Build dist/chrome/ and dist/firefox/
npm run package        # Build and verify deterministic Chrome, Firefox, and AMO source zips in release/
```

For local offline CV annotation and benchmarking (`npm run label-fixtures`, `npm run cv:bench`), see [`fixtures/README.md`](./fixtures/README.md). To report bugs or contribute fixes, see [`CONTRIBUTING.md`](./CONTRIBUTING.md) or [GitHub Issues](https://github.com/micicsrb/kibitz-block/issues).

## Support

KibitzBlock is free and open source. Voluntary support is always welcome on [Ko-fi](https://ko-fi.com/micicsrb).

## License

[GNU GPLv3](./LICENSE) · © 2026 micicsrb and KibitzBlock contributors
