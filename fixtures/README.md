# Local CV Fixture Dataset

This folder holds the local offline benchmark workflow for KibitzBlock's pure computer-vision eval-bar detector (`src/core/cv/`).

## Privacy & Git Policy

Third-party chess broadcast screenshots are kept strictly local and are excluded from Git via `.gitignore`:

- `fixtures/raw/` (local `.png`, `.jpg`, `.jpeg`, `.webp` screenshots)
- `fixtures/ground-truth.json` (normalized bounding-box annotations)
- `fixtures/debug/` (annotated visual debug overlays)

Public CI validates the CV engine using deterministic synthetic regression fixtures under `tests/cv-*.test.ts`.

## Local Workflow

1. Save real YouTube or Twitch chess screenshots (both positive boards and negative camera-cut or board-without-eval frames) into `fixtures/raw/`.
2. Launch the local annotation tool:

   ```bash
   npm run label-fixtures
   ```

   Open `http://127.0.0.1:4173` in your browser to draw eval-bar bounding boxes, mark negative frames (`D`), and apply edge-case tags. Annotations auto-save to `fixtures/ground-truth.json`.
3. Run the offline CV benchmark and generate visual debug overlays in `fixtures/debug/`:

   ```bash
   npm run cv:bench
   ```

   Overlay colors: green = matched ground truth, cyan = matched prediction, red dashed = missed ground truth, red solid = false positive.
   If `fixtures/raw/` is absent, `npm run cv:bench` exits cleanly with status 0.

---

Copyright (C) 2026 micicsrb and KibitzBlock contributors
