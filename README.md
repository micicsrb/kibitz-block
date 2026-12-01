# KibitzBlock

Hide baked-in chess evaluation bars and engine spoilers on YouTube and Twitch, 100% locally in your browser with zero telemetry and zero network calls.

## Supported Platforms

- **YouTube:** Watch pages on `youtube.com`, `www.youtube.com`, and `m.youtube.com`
- **Twitch:** Live streams and VODs on `twitch.tv`, `www.twitch.tv`, and `m.twitch.tv`
- **Embedded Players:** Scoped session-only support on `youtube.com/embed/*`, `www.youtube-nocookie.com/embed/*`, and `player.twitch.tv/*`
- **Explicitly Disabled:** YouTube Shorts (`/shorts/*`), Picture-in-Picture (PiP), and Twitch Clips (`clips.twitch.tv/*`)

## Key Features

- **Local Auto-Detection & Camera-Cut Fade-Out:** Automatically detects vertical evaluation bars on downscaled video frames locally (plus curated verified layouts for 20 major chess channels), fades masks out cleanly during commentator camera cuts, and restores them as soon as the board returns.
- **Click-to-Snap + Drag Fallback:** Click once on any evaluation bar or engine panel to snap tightly onto its edges without encroaching on the chessboard, or drag to draw custom multi-box masks for engine lines and move spoilers.
- **Background-Matched Fills:** `Match` fill samples the surrounding non-board rim (solid median RGB or axis-aware border stretch) to blend into broadcast backdrops, alongside `Slate`, `Black`, and `Frosted Blur` (restricted to non-eval boxes so evaluation ratios never leak).
- **Input-Safe Peek Controls:** Hold `E` (remappable in Options) or click a masked bar to peek briefly, with opt-in hover-to-peek. Hotkeys are automatically ignored while typing in chat, comments, or search inputs.
- **Guess the Eval (5-Step Local Trainer):** Optional stateless prompt (`+-`, `±`, `=`, `∓`, `-+`) before revealing an eval bar, graded locally from pixel proportions with accessible color + symbol feedback.
- **Streamer / Coach Mode:** Suppresses hover outlines, peek affordances, Guess-the-Eval prompts, and overlay toasts for clean OBS capture or live coaching screen shares.
- **YouTube Progress-Bar Shield:** Optional toggle that hides the YouTube scrubber bar, chapter previews, and video duration so remaining video length never spoils sudden checkmates or resignations.
- **Preset Share Codes (`KB1:`):** Export and import compact per-channel mask layouts with strict schema validation.
- **Smart Auto Dormancy & Channel Rules:** Stays completely idle on non-chess videos by default, with per-channel `Default`, `Always`, and `Ignore` rules plus 1-click session `Pause`/`Wake`.
- **Privacy-Shield Fallback:** Detects randomized or protected canvas readback (such as Brave Strict Shields or Firefox `privacy.resistFingerprinting`) and falls back gracefully to manual `Slate` masks with a clear status note.

## Privacy Guarantee

KibitzBlock collects **zero** user data, runs **zero** analytics or telemetry, and makes **zero** remote network calls. All frame analysis happens strictly in memory inside your browser and video pixels never leave your device.

Read the full privacy policy in [`PRIVACY.md`](./PRIVACY.md).

## Installation

### Browser Stores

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

## Development, Testing & Packaging

KibitzBlock uses strict TypeScript, `esbuild`, and `vitest` with zero runtime npm dependencies.

```bash
npm ci                 # Install devDependencies
npm run typecheck      # Strict TypeScript type checking
npm test               # Unit, architectural purity, and synthetic CV suites
npm run build          # Build dist/chrome/ and dist/firefox/
npm run package        # Build and package deterministic Chrome, Firefox, and source zips in release/
```

For offline real-frame computer-vision annotation and benchmarking (`npm run label-fixtures` and `npm run cv:bench`), see [`fixtures/README.md`](./fixtures/README.md).

Want to report a bug or contribute a fix? See [`CONTRIBUTING.md`](./CONTRIBUTING.md) or open an issue on [GitHub Issues](https://github.com/micicsrb/kibitz-block/issues).

## Support

KibitzBlock is free and open source. If it makes watching chess broadcasts more enjoyable, voluntary support is welcome on [Ko-fi](https://ko-fi.com/micicsrb).

## License

Licensed under the [GNU General Public License v3.0 or later](./LICENSE).

© 2026 micicsrb and KibitzBlock contributors
