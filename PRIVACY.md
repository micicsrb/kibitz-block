# Privacy Policy for KibitzBlock

**Effective Date:** Version 1.0.1

KibitzBlock is designed to protect your privacy by default. It runs 100% locally in your browser with zero telemetry, zero analytics, and zero remote network requests.

## 1. Data Collection & Network Requests

- **Zero data collection:** KibitzBlock does not collect, sell, share, or transmit personal information, browsing history, watch history, video titles, channel lists, or error telemetry.
- **Zero network calls:** KibitzBlock contains no analytics SDKs, no remote scripts, no remote fonts, and makes zero outbound network requests (`fetch`, `XMLHttpRequest`, `WebSocket`, or beacons are never used).
- **No developer servers:** The maintainers of KibitzBlock do not operate any backend servers and never receive any data from your installation.

## 2. Local Video Frame Analysis

To automatically detect vertical evaluation bars, match background rim colors, snap manual selections to edges, and grade optional Guess-the-Eval peeks, KibitzBlock samples downscaled frames from the active `<video>` element strictly in local memory using an in-memory canvas (`HTMLCanvasElement` / `OffscreenCanvas`).

- Sampled pixel buffers are processed entirely on your device and immediately discarded from memory.
- No video frames, screenshots, or pixel data are ever saved to disk or transmitted over the network.
- If your browser's privacy protections (such as Brave Strict Shields or Firefox `privacy.resistFingerprinting`) or a protected stream block canvas pixel readback, KibitzBlock pauses pixel analysis and falls back to manual `Slate` masks.

## 3. Browser Storage Breakdown

KibitzBlock uses standard browser extension storage strictly to save your preferences and masks:

### `storage.sync` (User Preferences & Manual Presets)

When browser sync is enabled in your browser profile, your browser vendor (Google or Mozilla) may sync these small settings records across your own signed-in devices:

- `settings:v1`: Global preferences (enabled state, activation mode, auto-detect toggle, default fill style, peek hotkey and durations, Guess-the-Eval toggle, Streamer Mode, YouTube progress-bar toggle, and per-channel `Always`/`Ignore` rules capped at 100 entries).
- `preset:v1:<platform>:<channelId>`: Manual or imported per-channel mask layouts (4-decimal normalized coordinates and mask style settings).

### `storage.local` (Device-Only Cache & Flags)

Stored strictly on the current device and never synced:

- `cache:v1:<platform>:<channelId>`: Bounded local cache (capped at 100 channels via least-recently-used eviction) of auto-detected evaluation bar coordinates to speed up repeat visits.
- `firstRunToastShown`: Boolean flag indicating whether the one-time first-run peek hint has already been shown.
- `lastCanvasProbe`: Local timestamp and result (`ok`, `randomized`, or `tainted`) of the canvas readback capability check.

### `storage.session` (Transient Tab State)

- `kbBadgeOwners:v1`: Temporary per-tab frame ownership map (falling back to `storage.local` only if `storage.session` is unavailable) used solely to keep the toolbar badge accurate across subframes, cleared as tabs close.

## 4. Deleting Your Data

You have complete control over all stored data at any time:

- **Clear cached detections:** Open KibitzBlock **Options -> Maintenance -> Clear Cached Detections**.
- **Reset preferences and channel rules:** Open KibitzBlock **Options -> Maintenance -> Reset Settings to Defaults**.
- **Delete saved channel presets:** Open KibitzBlock **Options -> Saved Channels** and delete individual entries.
- **Remove all data:** Uninstalling KibitzBlock from your browser deletes all extension storage associated with it.

## 5. Permissions Justification

KibitzBlock requests only the minimum permissions required to function:

- **`storage`:** Saves your settings, channel rules, manual presets (`storage.sync`), and bounded local detection cache (`storage.local`).
- **YouTube host permissions** (`https://www.youtube.com/*`, `https://youtube.com/*`, `https://m.youtube.com/*`): Injects the isolated mask overlay, detects evaluation bars locally, identifies the active channel handle for per-channel masks/rules, and optionally hides the YouTube progress bar (disabled on Shorts).
- **Twitch host permissions** (`https://www.twitch.tv/*`, `https://twitch.tv/*`, `https://m.twitch.tv/*`): Injects the isolated mask overlay, detects evaluation bars locally, checks whether a stream is in the Chess category for Smart Auto dormancy, and identifies the active channel login (disabled on Clips).
- **Embedded player host permissions** (`https://www.youtube-nocookie.com/embed/*`, `https://player.twitch.tv/*`, and YouTube `/embed/*` routes): Enables session-only masks and local detection inside embedded YouTube and Twitch players without requesting permission to access host websites.

KibitzBlock does **not** request `<all_urls>`, `tabs`, `history`, `cookies`, or `webRequest`.

## 6. Policy Updates & Contact

If KibitzBlock's privacy practices ever change, this document will be updated in the public repository alongside the corresponding release.

Questions or privacy concerns can be reported on [GitHub Issues](https://github.com/micicsrb/kibitz-block/issues).

---

GNU GPLv3 · © 2026 micicsrb and KibitzBlock contributors
