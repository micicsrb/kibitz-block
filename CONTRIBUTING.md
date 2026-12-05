# Contributing to KibitzBlock

Thanks for helping improve KibitzBlock! Bug reports, layout fixes, computer-vision improvements, and documentation updates are welcome.

## Reporting Bugs or Layout Issues

Open an issue on [GitHub Issues](https://github.com/micicsrb/kibitz-block/issues) and include:

- Browser and version (for example, Chrome 134 or Firefox 140)
- Platform (`YouTube`, `Twitch`, or embedded player) and video layout (Theater, Fullscreen, dual-board broadcast, etc.)
- Steps to reproduce, plus a `KB1:` Share Code if reporting a mask alignment or preset issue

## Architecture Rules

Before writing code, please read [`AGENTS.md`](./AGENTS.md) and [`docs/PLAN.md`](./docs/PLAN.md). Key invariants enforced in CI:

1. **Pure `src/core/` Isolation:** Every file under `src/core/` must stay 100% pure TypeScript with zero browser, DOM, WebExtension (`chrome`/`browser`), or Node built-in imports. Pixel functions accept plain `FrameBuffer` structs so tests run natively in Node without DOM shims. This is enforced automatically by `tests/core-purity.test.ts`.
2. **Zero Runtime Dependencies:** Keep `dependencies` empty in `package.json`. Use plain strict TypeScript, native WebExtension APIs via `src/platforms/webext/api.ts`, and Shadow DOM encapsulation for injected UI.
3. **Zero Network Calls & Minimal Permissions:** Never introduce `fetch()`, `XMLHttpRequest`, `WebSocket`, remote assets, or broadened host permissions.
4. **UI Copy Style:** Keep UI copy and docs concise and free of em-dashes.

## Local Development & Testing

Requires **Node.js 22+**.

```bash
npm ci
npm run typecheck
npm test
npm run build
npm run package
```

### Offline CV Fixture Testing

Real third-party broadcast screenshots stay strictly local and gitignored (`fixtures/raw/`, `fixtures/ground-truth.json`, `fixtures/debug/`).

- See [`fixtures/README.md`](./fixtures/README.md) for capturing local screenshots, annotating with `npm run label-fixtures`, and benchmarking IoU / false positives with `npm run cv:bench`.
- When fixing a CV detector edge case in a pull request, add a deterministic synthetic regression test under `tests/cv-*.test.ts` so CI verifies it without committing third-party screenshots.

## Pull Request Checklist

- All checks pass with zero errors: `npm run typecheck && npm test && npm run build && npm run package`
- No changes widen manifest permissions or introduce runtime network calls
- No local fixture captures or build/release artifacts are committed
- Changes follow the project's GNU GPLv3 license

---

GNU GPLv3 · © 2026 micicsrb and KibitzBlock contributors
