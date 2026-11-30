/**
 * KibitzBlock Local Fixture Labeling Tool (Stage 3A).
 * Zero-dependency localhost server for pixel-accurate eval-bar bounding-box annotation.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const HOST = "127.0.0.1";
const PORT = 4173;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

const rootDir = import.meta.dirname
  ? path.resolve(import.meta.dirname, "..")
  : process.cwd();
const fixturesDir = path.resolve(rootDir, "fixtures");
const rawDir = path.resolve(fixturesDir, "raw");
const groundTruthPath = path.resolve(fixturesDir, "ground-truth.json");

const MIME_BY_EXT = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
]);

const EDGE_CASE_TAGS = [
  "chesscom",
  "lichess",
  "flush",
  "solid-mate",
  "quad",
  "low-bitrate",
  "webcam-near",
  "board-no-eval",
  "camera-cut",
];

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function round4(value) {
  return Math.round(value * 10000) / 10000;
}

function compareAlpha(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isSafeFilename(name) {
  if (typeof name !== "string" || name.length === 0) return false;
  if (name === "." || name === "..") return false;
  if (name.includes("/") || name.includes("\\") || name.includes("\0")) return false;
  return path.basename(name) === name;
}

function scanRawFiles() {
  if (!fs.existsSync(rawDir)) {
    return [];
  }
  const entries = fs.readdirSync(rawDir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!MIME_BY_EXT.has(ext)) continue;
    files.push(entry.name);
  }
  files.sort(compareAlpha);
  return files;
}

function normalizeBox(rawBox) {
  if (!rawBox || typeof rawBox !== "object") return null;
  const rawX = Number(rawBox.x);
  const rawY = Number(rawBox.y);
  const rawW = Number(rawBox.w);
  const rawH = Number(rawBox.h);
  if (
    !Number.isFinite(rawX) ||
    !Number.isFinite(rawY) ||
    !Number.isFinite(rawW) ||
    !Number.isFinite(rawH)
  ) {
    return null;
  }

  const x = round4(clamp01(rawX));
  const y = round4(clamp01(rawY));
  let w = round4(clamp01(rawW));
  let h = round4(clamp01(rawH));

  if (x + w > 1) w = round4(Math.max(0, 1 - x));
  if (y + h > 1) h = round4(Math.max(0, 1 - y));

  if (w <= 0 || h <= 0) return null;
  return { x, y, w, h };
}

function normalizeTags(rawTags) {
  if (!Array.isArray(rawTags)) return [];
  const seen = new Set();
  const clean = [];
  for (const item of rawTags) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    clean.push(trimmed);
  }
  const order = new Map(EDGE_CASE_TAGS.map((tag, idx) => [tag, idx]));
  clean.sort((a, b) => {
    const ai = order.has(a) ? order.get(a) : Number.MAX_SAFE_INTEGER;
    const bi = order.has(b) ? order.get(b) : Number.MAX_SAFE_INTEGER;
    if (ai !== bi) return ai - bi;
    return compareAlpha(a, b);
  });
  return clean;
}

function normalizeFrameRecord(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (!isSafeFilename(raw.file)) return null;

  const kind = raw.kind === "negative" ? "negative" : raw.kind === "positive" ? "positive" : null;
  if (!kind) return null;

  const width = Math.max(0, Math.round(Number(raw.width) || 0));
  const height = Math.max(0, Math.round(Number(raw.height) || 0));
  const tags = normalizeTags(raw.tags);

  if (kind === "negative") {
    return {
      file: raw.file,
      width,
      height,
      kind: "negative",
      tags,
      boxes: [],
    };
  }

  const rawBoxes = Array.isArray(raw.boxes) ? raw.boxes : [];
  const boxes = [];
  for (const rawBox of rawBoxes) {
    const normalized = normalizeBox(rawBox);
    if (normalized) boxes.push(normalized);
  }
  if (boxes.length === 0) return null;

  return {
    file: raw.file,
    width,
    height,
    kind: "positive",
    tags,
    boxes,
  };
}

function loadExistingGroundTruth() {
  if (!fs.existsSync(groundTruthPath)) {
    return { exists: false, frames: [] };
  }
  const rawText = fs.readFileSync(groundTruthPath, "utf8");
  const parsed = JSON.parse(rawText);
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.frames)) {
    throw new Error(`Invalid schema in ${groundTruthPath}: expected { schemaVersion: 1, frames: [] }`);
  }
  const byFile = new Map();
  for (const item of parsed.frames) {
    const clean = normalizeFrameRecord(item);
    if (clean) byFile.set(clean.file, clean);
  }
  const frames = [...byFile.values()].sort((a, b) => compareAlpha(a.file, b.file));
  return { exists: true, frames };
}

function writeGroundTruthFile(frames) {
  fs.mkdirSync(fixturesDir, { recursive: true });
  const payload = {
    schemaVersion: 1,
    frames,
  };
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  const tmpPath = `${groundTruthPath}.tmp`;
  fs.writeFileSync(tmpPath, serialized, "utf8");
  try {
    fs.renameSync(tmpPath, groundTruthPath);
  } catch {
    fs.writeFileSync(groundTruthPath, serialized, "utf8");
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore temporary file cleanup error.
    }
  }
}

function resolveRawFilePath(encodedSegment, allowedSet) {
  let decoded;
  try {
    decoded = decodeURIComponent(encodedSegment);
  } catch {
    return { status: 400, error: "Malformed filename encoding" };
  }

  if (!isSafeFilename(decoded)) {
    return { status: 400, error: "Invalid filename" };
  }

  if (!allowedSet.has(decoded)) {
    return { status: 404, error: "Fixture image not found" };
  }

  const fullPath = path.resolve(rawDir, decoded);
  const rel = path.relative(rawDir, fullPath);
  if (rel !== decoded || rel.startsWith("..") || path.isAbsolute(rel)) {
    return { status: 403, error: "Forbidden path" };
  }

  const ext = path.extname(decoded).toLowerCase();
  const mime = MIME_BY_EXT.get(ext);
  if (!mime) {
    return { status: 403, error: "Unsupported file type" };
  }

  let stat;
  try {
    stat = fs.lstatSync(fullPath);
  } catch {
    return { status: 404, error: "Fixture image not found" };
  }
  if (!stat.isFile()) {
    return { status: 403, error: "Not a regular file" };
  }

  return { status: 200, fullPath, mime, size: stat.size };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;

    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("Request body too large"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        const parsed = JSON.parse(text);
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error("Invalid JSON body"), { statusCode: 400 }));
      }
    });

    req.on("error", (err) => {
      reject(Object.assign(err, { statusCode: 400 }));
    });
  });
}

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(payload);
}

function sendText(res, statusCode, contentType, text) {
  res.writeHead(statusCode, {
    "Content-Type": `${contentType}; charset=utf-8`,
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(text);
}

const INDEX_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="dark">
  <title>KibitzBlock Fixture Labeler</title>
  <link rel="stylesheet" href="/styles.css">
  <script src="/app.js" defer></script>
</head>
<body>
  <header class="topbar">
    <div class="topbar-group topbar-brand">
      <h1 class="app-title">KibitzBlock Fixture Labeler</h1>
      <span id="frame-counter" class="pill pill-counter">0 / 0</span>
      <span id="progress-summary" class="pill pill-progress">0 labeled</span>
    </div>

    <div class="topbar-group topbar-file">
      <code id="file-name" class="file-name">Loading...</code>
      <span id="file-dims" class="meta-text">0 x 0 px</span>
      <span id="frame-status" class="status-badge status-unlabeled">Unlabeled</span>
    </div>

    <nav class="topbar-group topbar-nav" aria-label="Frame navigation">
      <button id="btn-prev" type="button" class="btn btn-secondary" aria-label="Previous frame (Left Arrow)">Prev</button>
      <button id="btn-next" type="button" class="btn btn-primary" aria-label="Next frame (Right Arrow or Enter)">Next</button>
      <button id="btn-next-unlabeled" type="button" class="btn btn-secondary" aria-label="Jump to next unlabeled frame">Next Unlabeled</button>
      <span id="save-status" class="save-status" role="status" aria-live="polite">Ready</span>
    </nav>
  </header>

  <div class="workspace">
    <main class="stage-area" id="stage-area">
      <div id="empty-state" class="empty-state" hidden>
        <p>No image files found in <code>fixtures/raw/</code>.</p>
        <p>Add <code>.png</code>, <code>.jpg</code>, <code>.jpeg</code>, or <code>.webp</code> screenshots and reload.</p>
      </div>

      <div id="canvas-wrap" class="canvas-wrap" hidden>
        <img id="frame-img" class="frame-img" alt="Fixture frame for evaluation bar labeling" draggable="false">
        <canvas id="overlay-canvas" class="overlay-canvas"></canvas>
        <div id="negative-banner" class="negative-banner" hidden>Negative: No Eval Bar</div>
      </div>

      <div id="loupe" class="loupe" aria-hidden="true" hidden>
        <canvas id="loupe-canvas" class="loupe-canvas"></canvas>
        <div id="loupe-readout" class="loupe-readout">6x · 0, 0</div>
      </div>
    </main>

    <aside class="sidebar" aria-label="Annotation controls">
      <section class="panel">
        <h2 class="panel-title">Frame Actions</h2>
        <div class="action-grid">
          <button id="btn-negative" type="button" class="btn btn-negative" aria-pressed="false" aria-label="Mark frame negative with no eval bar (D)">
            Negative (No Eval Bar) <kbd>D</kbd>
          </button>
          <div class="action-row">
            <button id="btn-undo" type="button" class="btn btn-secondary" aria-label="Undo last bounding box (Z)">
              Undo Box <kbd>Z</kbd>
            </button>
            <button id="btn-clear" type="button" class="btn btn-danger" aria-label="Clear current frame annotations (Backspace)">
              Clear <kbd>Bksp</kbd>
            </button>
          </div>
        </div>
        <p id="tag-hint" class="helper-text" hidden>Draw a box or press D (Negative) to save this frame.</p>
      </section>

      <section class="panel">
        <h2 class="panel-title">Edge-Case Tags</h2>
        <div id="tag-chips" class="tag-grid" role="group" aria-label="Edge-case tags"></div>
      </section>

      <section class="panel">
        <div class="panel-header">
          <h2 class="panel-title" id="boxes-heading">Boxes (0)</h2>
          <span class="meta-text">4-dec normalized</span>
        </div>
        <p id="boxes-empty" class="helper-text">Click and drag on the image to box one or more eval bars.</p>
        <ul id="boxes-list" class="boxes-list"></ul>
      </section>

      <section class="panel panel-frames">
        <div class="panel-header">
          <h2 class="panel-title">Frames</h2>
          <span id="frames-tally" class="meta-text">0 pos · 0 neg</span>
        </div>
        <ul id="frame-list" class="frame-list"></ul>
      </section>

      <section class="panel panel-shortcuts">
        <h2 class="panel-title">Shortcuts</h2>
        <dl class="shortcuts-grid">
          <div><dt><kbd>Drag</kbd></dt><dd>Draw box</dd></div>
          <div><dt><kbd>→</kbd> / <kbd>Enter</kbd></dt><dd>Next frame</dd></div>
          <div><dt><kbd>←</kbd></dt><dd>Prev frame</dd></div>
          <div><dt><kbd>D</kbd></dt><dd>Mark Negative</dd></div>
          <div><dt><kbd>Z</kbd></dt><dd>Undo last box</dd></div>
          <div><dt><kbd>Backspace</kbd></dt><dd>Clear frame</dd></div>
          <div><dt><kbd>Esc</kbd></dt><dd>Cancel drag</dd></div>
        </dl>
      </section>
    </aside>
  </div>
</body>
</html>
`;

const STYLES_CSS = `/*
 * KibitzBlock Local Fixture Labeling Tool Styles (Stage 3A).
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

:root {
  color-scheme: dark;
  --bg: #0f131b;
  --surface: #171d29;
  --surface-2: #1f2737;
  --surface-3: #283348;
  --border: rgba(148, 163, 184, 0.24);
  --text: #f1f5f9;
  --muted: #94a3b8;
  --accent: #3b82f6;
  --accent-hover: #2563eb;
  --positive: #34d399;
  --positive-bg: rgba(52, 211, 153, 0.14);
  --positive-border: rgba(52, 211, 153, 0.42);
  --negative: #fbbf24;
  --negative-bg: rgba(251, 191, 36, 0.14);
  --negative-border: rgba(251, 191, 36, 0.45);
  --danger: #fca5a5;
  --danger-bg: rgba(239, 68, 68, 0.14);
  --danger-border: rgba(239, 68, 68, 0.38);
  --scrollbar-track: #111622;
  --scrollbar-thumb: #64748b;
  accent-color: var(--accent);
  scrollbar-color: var(--scrollbar-thumb) var(--scrollbar-track);
}

*, *::before, *::after {
  box-sizing: border-box;
}

html, body {
  margin: 0;
  padding: 0;
  height: 100%;
  background: var(--bg);
  color: var(--text);
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 13px;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
}

body {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  overflow: hidden;
}

.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 9px 14px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}

.topbar-group {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.app-title {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
  letter-spacing: -0.01em;
}

.pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  border: 1px solid var(--border);
  background: var(--bg);
}

.pill-counter {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: var(--text);
}

.pill-progress {
  color: var(--muted);
}

.file-name {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--bg);
  border: 1px solid var(--border);
  color: var(--text);
}

.meta-text {
  font-size: 12px;
  color: var(--muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.status-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 700;
  border: 1px solid var(--border);
}

.status-unlabeled {
  background: var(--surface-2);
  color: var(--muted);
}

.status-positive {
  background: var(--positive-bg);
  border-color: var(--positive-border);
  color: var(--positive);
}

.status-negative {
  background: var(--negative-bg);
  border-color: var(--negative-border);
  color: var(--negative);
}

.save-status {
  min-width: 72px;
  text-align: right;
  font-size: 12px;
  font-weight: 600;
  color: var(--positive);
}

.save-status.is-saving {
  color: var(--muted);
}

.save-status.is-error {
  color: var(--danger);
}

.workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 332px;
  min-height: 0;
  overflow: hidden;
}

.stage-area {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 14px;
  background: #090c12;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.empty-state {
  text-align: center;
  color: var(--muted);
  padding: 28px;
  border: 1px dashed var(--border);
  border-radius: 10px;
  background: var(--surface);
}

.empty-state[hidden],
.canvas-wrap[hidden],
.loupe[hidden],
.negative-banner[hidden],
.helper-text[hidden] {
  display: none;
}

.canvas-wrap {
  position: relative;
  display: inline-block;
  line-height: 0;
  max-width: 100%;
  max-height: 100%;
  box-shadow: 0 0 0 1px rgba(148, 163, 184, 0.3), 0 14px 36px rgba(0, 0, 0, 0.55);
  user-select: none;
}

.frame-img {
  display: block;
  max-width: calc(100vw - 364px);
  max-height: calc(100vh - 84px);
  width: auto;
  height: auto;
  pointer-events: none;
  user-select: none;
}

.overlay-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  cursor: crosshair;
  touch-action: none;
}

.negative-banner {
  position: absolute;
  top: 10px;
  left: 10px;
  padding: 5px 10px;
  border-radius: 7px;
  background: rgba(20, 15, 5, 0.88);
  border: 1px solid var(--negative-border);
  color: var(--negative);
  font-size: 12px;
  font-weight: 700;
  line-height: 1.2;
  pointer-events: none;
}

.loupe {
  position: fixed;
  top: 0;
  left: 0;
  z-index: 40;
  pointer-events: none;
  border-radius: 10px;
  overflow: hidden;
  border: 2px solid rgba(241, 245, 249, 0.85);
  background: #090c12;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.72);
}

.loupe-canvas {
  display: block;
  width: 192px;
  height: 192px;
  image-rendering: pixelated;
}

.loupe-readout {
  padding: 4px 7px;
  background: rgba(15, 19, 27, 0.96);
  border-top: 1px solid var(--border);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  color: var(--text);
  white-space: nowrap;
}

.sidebar {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  background: var(--surface);
  border-left: 1px solid var(--border);
  overflow-y: auto;
  min-height: 0;
}

.panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 11px;
  border-radius: 9px;
  background: var(--bg);
  border: 1px solid var(--border);
}

.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.panel-title {
  margin: 0;
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--muted);
}

.action-grid {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.action-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 7px;
}

.btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-block-size: 32px;
  min-inline-size: 32px;
  padding: 5px 10px;
  border-radius: 7px;
  border: 1px solid transparent;
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}

.btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.btn-primary {
  background: var(--accent);
  color: #ffffff;
}

.btn-primary:hover:not(:disabled) {
  background: var(--accent-hover);
}

.btn-secondary {
  background: var(--surface-2);
  border-color: var(--border);
  color: var(--text);
}

.btn-secondary:hover:not(:disabled) {
  background: var(--surface-3);
}

.btn-negative {
  background: var(--surface-2);
  border-color: var(--negative-border);
  color: var(--negative);
}

.btn-negative:hover:not(:disabled) {
  background: var(--negative-bg);
}

.btn-negative[aria-pressed="true"] {
  background: rgba(251, 191, 36, 0.24);
  border-color: var(--negative);
  color: #fef3c7;
}

.btn-danger {
  background: var(--danger-bg);
  border-color: var(--danger-border);
  color: var(--danger);
}

.btn-danger:hover:not(:disabled) {
  background: rgba(239, 68, 68, 0.24);
}

kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: rgba(15, 19, 27, 0.72);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10.5px;
  font-weight: 700;
  color: var(--text);
}

.tag-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.tag-chip {
  appearance: none;
  display: inline-flex;
  align-items: center;
  min-block-size: 28px;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--muted);
  font: inherit;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}

.tag-chip:hover {
  background: var(--surface-3);
  color: var(--text);
}

.tag-chip[aria-pressed="true"] {
  background: rgba(59, 130, 246, 0.24);
  border-color: #60a5fa;
  color: #dbeafe;
}

.helper-text {
  margin: 0;
  font-size: 12px;
  color: var(--muted);
}

.boxes-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.box-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 8px;
  border-radius: 7px;
  background: var(--surface);
  border: 1px solid var(--border);
}

.box-item.is-hovered {
  border-color: #facc15;
  background: rgba(250, 204, 21, 0.08);
}

.box-details {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.box-header {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 700;
  color: #67e8f9;
}

.box-px {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  font-weight: 500;
  color: var(--muted);
}

.box-coords {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  color: var(--text);
  word-break: break-word;
}

.btn-remove-box {
  min-block-size: 26px;
  min-inline-size: 26px;
  padding: 2px 7px;
  font-size: 11.5px;
  flex-shrink: 0;
}

.frame-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
  max-height: 220px;
  overflow-y: auto;
}

.frame-list-btn {
  appearance: none;
  width: 100%;
  display: flex;
  align-items: center;
  gap: 7px;
  min-block-size: 28px;
  padding: 4px 7px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--muted);
  font: inherit;
  font-size: 11.5px;
  text-align: left;
  cursor: pointer;
}

.frame-list-btn:hover {
  background: var(--surface-2);
  color: var(--text);
}

.frame-list-btn[aria-current="true"] {
  background: rgba(59, 130, 246, 0.18);
  border-color: rgba(96, 165, 250, 0.55);
  color: var(--text);
  font-weight: 600;
}

.frame-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
  background: transparent;
  border: 1.5px solid var(--muted);
}

.frame-dot-positive {
  background: var(--positive);
  border-color: var(--positive);
}

.frame-dot-negative {
  background: var(--negative);
  border-color: var(--negative);
}

.frame-list-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.frame-list-count {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10.5px;
  color: var(--muted);
  flex-shrink: 0;
}

.shortcuts-grid {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 5px 8px;
  font-size: 11.5px;
}

.shortcuts-grid > div {
  display: flex;
  align-items: center;
  gap: 5px;
}

.shortcuts-grid dt {
  margin: 0;
  flex-shrink: 0;
}

.shortcuts-grid dd {
  margin: 0;
  color: var(--muted);
}

:is(button, a, input, select, textarea):focus-visible {
  outline: 2px solid #60a5fa;
  outline-offset: 2px;
}

@media (max-width: 960px) {
  body {
    overflow: auto;
    grid-template-rows: auto auto;
  }

  .workspace {
    grid-template-columns: 1fr;
    overflow: visible;
  }

  .frame-img {
    max-width: calc(100vw - 28px);
    max-height: 62vh;
  }

  .sidebar {
    border-left: 0;
    border-top: 1px solid var(--border);
  }
}

@media (prefers-reduced-motion: reduce) {
  .btn,
  .tag-chip {
    transition: none;
  }
}

@supports not (scrollbar-color: auto) {
  .sidebar::-webkit-scrollbar,
  .frame-list::-webkit-scrollbar {
    width: 10px;
  }
  .sidebar::-webkit-scrollbar-thumb,
  .frame-list::-webkit-scrollbar-thumb {
    background: var(--scrollbar-thumb);
  }
  .sidebar::-webkit-scrollbar-track,
  .frame-list::-webkit-scrollbar-track {
    background: var(--scrollbar-track);
  }
}
`;

const APP_JS = `/*
 * KibitzBlock Local Fixture Labeling UI (Stage 3A).
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */
(() => {
  "use strict";

  const LOUPE_CSS_SIZE = 192;
  const LOUPE_ZOOM = 6;
  const MIN_BOX_NATURAL_PX = 2;

  const state = {
    files: [],
    availableTags: [],
    annotations: new Map(),
    currentIndex: 0,
    hoveredBoxIndex: -1,
    cursor: null,
    dragging: false,
    dragStart: null,
    dragCurrent: null,
    activePointerId: null,
    dirty: false,
    saveQueue: Promise.resolve(),
    pendingSaves: 0,
  };

  const el = {
    frameCounter: document.getElementById("frame-counter"),
    progressSummary: document.getElementById("progress-summary"),
    fileName: document.getElementById("file-name"),
    fileDims: document.getElementById("file-dims"),
    frameStatus: document.getElementById("frame-status"),
    btnPrev: document.getElementById("btn-prev"),
    btnNext: document.getElementById("btn-next"),
    btnNextUnlabeled: document.getElementById("btn-next-unlabeled"),
    saveStatus: document.getElementById("save-status"),
    emptyState: document.getElementById("empty-state"),
    canvasWrap: document.getElementById("canvas-wrap"),
    frameImg: document.getElementById("frame-img"),
    overlayCanvas: document.getElementById("overlay-canvas"),
    negativeBanner: document.getElementById("negative-banner"),
    loupe: document.getElementById("loupe"),
    loupeCanvas: document.getElementById("loupe-canvas"),
    loupeReadout: document.getElementById("loupe-readout"),
    btnNegative: document.getElementById("btn-negative"),
    btnUndo: document.getElementById("btn-undo"),
    btnClear: document.getElementById("btn-clear"),
    tagHint: document.getElementById("tag-hint"),
    tagChips: document.getElementById("tag-chips"),
    boxesHeading: document.getElementById("boxes-heading"),
    boxesEmpty: document.getElementById("boxes-empty"),
    boxesList: document.getElementById("boxes-list"),
    framesTally: document.getElementById("frames-tally"),
    frameList: document.getElementById("frame-list"),
  };

  const overlayCtx = el.overlayCanvas.getContext("2d");
  const loupeCtx = el.loupeCanvas.getContext("2d");

  function clamp01(value) {
    if (!Number.isFinite(value)) return 0;
    if (value <= 0) return 0;
    if (value >= 1) return 1;
    return value;
  }

  function round4(value) {
    return Math.round(value * 10000) / 10000;
  }

  function format4(value) {
    return value.toFixed(4);
  }

  function createEmptyAnnotation(file) {
    return {
      file,
      width: 0,
      height: 0,
      kind: null,
      tags: [],
      boxes: [],
    };
  }

  function getCurrentFile() {
    if (state.files.length === 0) return null;
    return state.files[state.currentIndex] ?? null;
  }

  function getAnnotation(file) {
    let record = state.annotations.get(file);
    if (!record) {
      record = createEmptyAnnotation(file);
      state.annotations.set(file, record);
    }
    return record;
  }

  function getCurrentAnnotation() {
    const file = getCurrentFile();
    return file ? getAnnotation(file) : null;
  }

  function buildSavePayload() {
    const frames = [];
    for (const file of state.files) {
      const rec = state.annotations.get(file);
      if (!rec) continue;
      if (rec.kind === "negative") {
        frames.push({
          file: rec.file,
          width: rec.width,
          height: rec.height,
          kind: "negative",
          tags: [...rec.tags],
          boxes: [],
        });
      } else if (rec.kind === "positive" && rec.boxes.length > 0) {
        frames.push({
          file: rec.file,
          width: rec.width,
          height: rec.height,
          kind: "positive",
          tags: [...rec.tags],
          boxes: rec.boxes.map((b) => ({ x: b.x, y: b.y, w: b.w, h: b.h })),
        });
      }
    }
    return { schemaVersion: 1, frames };
  }

  function setSaveStatus(text, mode) {
    el.saveStatus.textContent = text;
    el.saveStatus.classList.remove("is-saving", "is-error");
    if (mode === "saving") el.saveStatus.classList.add("is-saving");
    if (mode === "error") el.saveStatus.classList.add("is-error");
  }

  function persistNow() {
    const payload = buildSavePayload();
    state.dirty = false;
    state.pendingSaves += 1;
    setSaveStatus("Saving...", "saving");

    state.saveQueue = state.saveQueue
      .then(async () => {
        const response = await fetch("/api/save", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!response.ok) {
          throw new Error("HTTP " + response.status);
        }
        return response.json();
      })
      .then(() => {
        state.pendingSaves = Math.max(0, state.pendingSaves - 1);
        if (state.pendingSaves === 0) {
          setSaveStatus("Saved", "ok");
        }
      })
      .catch((err) => {
        state.pendingSaves = Math.max(0, state.pendingSaves - 1);
        setSaveStatus("Save failed: " + err.message, "error");
      });

    return state.saveQueue;
  }

  function blurOnPointerClick(event, button) {
    if (event.detail > 0) {
      button.blur();
    }
  }

  function isTextInputElement(target) {
    if (!(target instanceof Element)) return false;
    const tag = target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    if (target.isContentEditable) return true;
    const role = target.getAttribute("role");
    return role === "textbox" || role === "searchbox" || role === "combobox";
  }

  function isInteractiveControl(target) {
    if (!(target instanceof Element)) return false;
    return Boolean(target.closest("button, a, input, select, textarea"));
  }

  function pointerToNorm(clientX, clientY) {
    const rect = el.frameImg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return { x: 0, y: 0 };
    }
    return {
      x: clamp01((clientX - rect.left) / rect.width),
      y: clamp01((clientY - rect.top) / rect.height),
    };
  }

  function makeBoxFromPoints(a, b) {
    const x1 = clamp01(Math.min(a.x, b.x));
    const y1 = clamp01(Math.min(a.y, b.y));
    const x2 = clamp01(Math.max(a.x, b.x));
    const y2 = clamp01(Math.max(a.y, b.y));

    const x = round4(x1);
    const y = round4(y1);
    let w = round4(x2 - x1);
    let h = round4(y2 - y1);

    if (x + w > 1) w = round4(Math.max(0, 1 - x));
    if (y + h > 1) h = round4(Math.max(0, 1 - y));

    return { x, y, w, h };
  }

  function syncOverlayCanvasSize() {
    const rect = el.frameImg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.max(1, Math.round(rect.width * dpr));
    const targetH = Math.max(1, Math.round(rect.height * dpr));
    if (el.overlayCanvas.width !== targetW || el.overlayCanvas.height !== targetH) {
      el.overlayCanvas.width = targetW;
      el.overlayCanvas.height = targetH;
    }
  }

  function drawOverlay() {
    syncOverlayCanvasSize();
    const rect = el.frameImg.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const width = rect.width;
    const height = rect.height;
    if (width <= 0 || height <= 0) return;

    overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    overlayCtx.clearRect(0, 0, width, height);

    const annotation = getCurrentAnnotation();
    if (!annotation) return;

    // Guide crosshairs across the frame while hovering or dragging.
    if (state.cursor) {
      const cx = state.cursor.norm.x * width;
      const cy = state.cursor.norm.y * height;
      overlayCtx.save();
      overlayCtx.setLineDash([4, 4]);
      overlayCtx.lineWidth = 1;
      overlayCtx.strokeStyle = "rgba(255, 255, 255, 0.34)";
      overlayCtx.beginPath();
      overlayCtx.moveTo(Math.round(cx) + 0.5, 0);
      overlayCtx.lineTo(Math.round(cx) + 0.5, height);
      overlayCtx.moveTo(0, Math.round(cy) + 0.5);
      overlayCtx.lineTo(width, Math.round(cy) + 0.5);
      overlayCtx.stroke();
      overlayCtx.restore();
    }

    // Existing saved boxes.
    annotation.boxes.forEach((box, idx) => {
      const isHovered = idx === state.hoveredBoxIndex;
      const bx = box.x * width;
      const by = box.y * height;
      const bw = box.w * width;
      const bh = box.h * height;

      overlayCtx.save();
      overlayCtx.fillStyle = isHovered
        ? "rgba(250, 204, 21, 0.22)"
        : "rgba(34, 211, 238, 0.14)";
      overlayCtx.strokeStyle = isHovered ? "#facc15" : "#22d3ee";
      overlayCtx.lineWidth = isHovered ? 2.5 : 1.75;
      overlayCtx.fillRect(bx, by, bw, bh);
      overlayCtx.strokeRect(bx + 0.5, by + 0.5, Math.max(0, bw - 1), Math.max(0, bh - 1));

      const label = "#" + (idx + 1);
      overlayCtx.font = "700 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
      const textW = overlayCtx.measureText(label).width;
      const tagW = textW + 8;
      const tagH = 16;
      const tagX = Math.min(Math.max(2, bx), Math.max(2, width - tagW - 2));
      const tagY = by >= tagH + 3 ? by - tagH - 2 : Math.min(height - tagH - 2, by + 2);

      overlayCtx.fillStyle = isHovered ? "#facc15" : "#083344";
      overlayCtx.fillRect(tagX, tagY, tagW, tagH);
      overlayCtx.strokeStyle = isHovered ? "#facc15" : "#22d3ee";
      overlayCtx.lineWidth = 1;
      overlayCtx.strokeRect(tagX + 0.5, tagY + 0.5, tagW - 1, tagH - 1);
      overlayCtx.fillStyle = isHovered ? "#090c12" : "#ecfeff";
      overlayCtx.textBaseline = "middle";
      overlayCtx.fillText(label, tagX + 4, tagY + tagH / 2 + 0.5);
      overlayCtx.restore();
    });

    // Active drag preview rectangle.
    if (state.dragging && state.dragStart && state.dragCurrent) {
      const preview = makeBoxFromPoints(state.dragStart, state.dragCurrent);
      const bx = preview.x * width;
      const by = preview.y * height;
      const bw = preview.w * width;
      const bh = preview.h * height;

      overlayCtx.save();
      overlayCtx.fillStyle = "rgba(74, 222, 128, 0.16)";
      overlayCtx.strokeStyle = "#4ade80";
      overlayCtx.lineWidth = 1.75;
      overlayCtx.setLineDash([5, 3]);
      overlayCtx.fillRect(bx, by, bw, bh);
      overlayCtx.strokeRect(bx + 0.5, by + 0.5, Math.max(0, bw - 1), Math.max(0, bh - 1));
      overlayCtx.restore();
    }
  }

  function positionLoupe(clientX, clientY) {
    const pad = 22;
    const margin = 8;
    const loupeW = el.loupe.offsetWidth || LOUPE_CSS_SIZE + 4;
    const loupeH = el.loupe.offsetHeight || LOUPE_CSS_SIZE + 28;

    let left = clientX + pad;
    let top = clientY + pad;

    if (left + loupeW + margin > window.innerWidth) {
      left = clientX - loupeW - pad;
    }
    if (top + loupeH + margin > window.innerHeight) {
      top = clientY - loupeH - pad;
    }

    left = Math.max(margin, Math.min(window.innerWidth - loupeW - margin, left));
    top = Math.max(margin, Math.min(window.innerHeight - loupeH - margin, top));

    el.loupe.style.transform = "translate(" + Math.round(left) + "px, " + Math.round(top) + "px)";
  }

  function drawLoupe() {
    if (!state.cursor || !el.frameImg.complete || el.frameImg.naturalWidth <= 0) {
      el.loupe.hidden = true;
      return;
    }

    el.loupe.hidden = false;
    positionLoupe(state.cursor.clientX, state.cursor.clientY);

    const dpr = window.devicePixelRatio || 1;
    const targetPx = Math.round(LOUPE_CSS_SIZE * dpr);
    if (el.loupeCanvas.width !== targetPx || el.loupeCanvas.height !== targetPx) {
      el.loupeCanvas.width = targetPx;
      el.loupeCanvas.height = targetPx;
    }

    const natW = el.frameImg.naturalWidth;
    const natH = el.frameImg.naturalHeight;
    const natX = state.cursor.norm.x * natW;
    const natY = state.cursor.norm.y * natH;

    const halfSrc = LOUPE_CSS_SIZE / (2 * LOUPE_ZOOM);
    const viewLeft = natX - halfSrc;
    const viewTop = natY - halfSrc;
    const viewSize = halfSrc * 2;

    loupeCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    loupeCtx.imageSmoothingEnabled = false;

    // Dark checkerboard backdrop for out-of-frame border regions.
    loupeCtx.fillStyle = "#0b0f17";
    loupeCtx.fillRect(0, 0, LOUPE_CSS_SIZE, LOUPE_CSS_SIZE);
    loupeCtx.fillStyle = "#141b27";
    const cell = 12;
    for (let y = 0; y < LOUPE_CSS_SIZE; y += cell) {
      for (let x = 0; x < LOUPE_CSS_SIZE; x += cell) {
        if (((x / cell) + (y / cell)) % 2 === 0) {
          loupeCtx.fillRect(x, y, cell, cell);
        }
      }
    }

    const srcX = Math.max(0, viewLeft);
    const srcY = Math.max(0, viewTop);
    const srcRight = Math.min(natW, viewLeft + viewSize);
    const srcBottom = Math.min(natH, viewTop + viewSize);
    const srcW = srcRight - srcX;
    const srcH = srcBottom - srcY;

    if (srcW > 0 && srcH > 0) {
      const dstX = (srcX - viewLeft) * LOUPE_ZOOM;
      const dstY = (srcY - viewTop) * LOUPE_ZOOM;
      const dstW = srcW * LOUPE_ZOOM;
      const dstH = srcH * LOUPE_ZOOM;
      loupeCtx.drawImage(el.frameImg, srcX, srcY, srcW, srcH, dstX, dstY, dstW, dstH);

      // Subtle frame edge boundary line when cursor is near image edge.
      loupeCtx.strokeStyle = "rgba(148, 163, 184, 0.65)";
      loupeCtx.lineWidth = 1;
      loupeCtx.strokeRect(dstX + 0.5, dstY + 0.5, dstW - 1, dstH - 1);
    }

    // Draw saved boxes and active drag box inside the loupe for pixel-accurate alignment.
    const annotation = getCurrentAnnotation();
    if (annotation) {
      for (let i = 0; i < annotation.boxes.length; i += 1) {
        const box = annotation.boxes[i];
        const bx = (box.x * natW - viewLeft) * LOUPE_ZOOM;
        const by = (box.y * natH - viewTop) * LOUPE_ZOOM;
        const bw = box.w * natW * LOUPE_ZOOM;
        const bh = box.h * natH * LOUPE_ZOOM;
        loupeCtx.strokeStyle = i === state.hoveredBoxIndex ? "#facc15" : "#22d3ee";
        loupeCtx.lineWidth = 1.5;
        loupeCtx.strokeRect(bx, by, bw, bh);
      }
    }

    if (state.dragging && state.dragStart && state.dragCurrent) {
      const preview = makeBoxFromPoints(state.dragStart, state.dragCurrent);
      const bx = (preview.x * natW - viewLeft) * LOUPE_ZOOM;
      const by = (preview.y * natH - viewTop) * LOUPE_ZOOM;
      const bw = preview.w * natW * LOUPE_ZOOM;
      const bh = preview.h * natH * LOUPE_ZOOM;
      loupeCtx.strokeStyle = "#4ade80";
      loupeCtx.lineWidth = 1.5;
      loupeCtx.strokeRect(bx, by, bw, bh);
    }

    // Dual-tone center crosshair with open reticle around the target pixel.
    const mid = LOUPE_CSS_SIZE / 2;
    const gap = Math.max(4, Math.round(LOUPE_ZOOM / 2));

    loupeCtx.lineWidth = 3;
    loupeCtx.strokeStyle = "rgba(0, 0, 0, 0.72)";
    loupeCtx.beginPath();
    loupeCtx.moveTo(mid, 0);
    loupeCtx.lineTo(mid, mid - gap);
    loupeCtx.moveTo(mid, mid + gap);
    loupeCtx.lineTo(mid, LOUPE_CSS_SIZE);
    loupeCtx.moveTo(0, mid);
    loupeCtx.lineTo(mid - gap, mid);
    loupeCtx.moveTo(mid + gap, mid);
    loupeCtx.lineTo(LOUPE_CSS_SIZE, mid);
    loupeCtx.stroke();

    loupeCtx.lineWidth = 1;
    loupeCtx.strokeStyle = "#f43f5e";
    loupeCtx.beginPath();
    loupeCtx.moveTo(mid, 0);
    loupeCtx.lineTo(mid, mid - gap);
    loupeCtx.moveTo(mid, mid + gap);
    loupeCtx.lineTo(mid, LOUPE_CSS_SIZE);
    loupeCtx.moveTo(0, mid);
    loupeCtx.lineTo(mid - gap, mid);
    loupeCtx.moveTo(mid + gap, mid);
    loupeCtx.lineTo(LOUPE_CSS_SIZE, mid);
    loupeCtx.stroke();

    loupeCtx.strokeStyle = "rgba(255, 255, 255, 0.9)";
    loupeCtx.strokeRect(mid - gap, mid - gap, gap * 2, gap * 2);

    const pxX = Math.min(natW, Math.max(0, Math.round(natX)));
    const pxY = Math.min(natH, Math.max(0, Math.round(natY)));
    if (state.dragging && state.dragStart && state.dragCurrent) {
      const preview = makeBoxFromPoints(state.dragStart, state.dragCurrent);
      const pw = Math.round(preview.w * natW);
      const ph = Math.round(preview.h * natH);
      el.loupeReadout.textContent =
        LOUPE_ZOOM + "x · " + pxX + "," + pxY + " · " + pw + "x" + ph + " px";
    } else {
      el.loupeReadout.textContent =
        LOUPE_ZOOM +
        "x · " +
        pxX +
        "," +
        pxY +
        " · " +
        format4(state.cursor.norm.x) +
        "," +
        format4(state.cursor.norm.y);
    }
  }

  function renderCounts() {
    const total = state.files.length;
    let posCount = 0;
    let negCount = 0;
    for (const file of state.files) {
      const rec = state.annotations.get(file);
      if (!rec) continue;
      if (rec.kind === "positive" && rec.boxes.length > 0) posCount += 1;
      else if (rec.kind === "negative") negCount += 1;
    }
    const labeled = posCount + negCount;
    el.frameCounter.textContent = total > 0 ? state.currentIndex + 1 + " / " + total : "0 / 0";
    el.progressSummary.textContent = labeled + " / " + total + " labeled";
    el.framesTally.textContent = posCount + " pos · " + negCount + " neg";
  }

  function renderTags(annotation) {
    const activeSet = new Set(annotation ? annotation.tags : []);
    const buttons = el.tagChips.querySelectorAll("button[data-tag]");
    for (const btn of buttons) {
      const tag = btn.getAttribute("data-tag");
      btn.setAttribute("aria-pressed", activeSet.has(tag) ? "true" : "false");
    }
    el.tagHint.hidden = !annotation || annotation.kind !== null || annotation.tags.length === 0;
  }

  function renderBoxesList(annotation) {
    const boxes = annotation ? annotation.boxes : [];
    const natW = annotation && annotation.width > 0 ? annotation.width : el.frameImg.naturalWidth || 0;
    const natH = annotation && annotation.height > 0 ? annotation.height : el.frameImg.naturalHeight || 0;

    el.boxesHeading.textContent = "Boxes (" + boxes.length + ")";
    el.boxesEmpty.hidden = boxes.length > 0;
    el.btnUndo.disabled = boxes.length === 0;
    el.boxesList.textContent = "";

    boxes.forEach((box, idx) => {
      const li = document.createElement("li");
      li.className = "box-item" + (idx === state.hoveredBoxIndex ? " is-hovered" : "");

      const details = document.createElement("div");
      details.className = "box-details";

      const header = document.createElement("div");
      header.className = "box-header";
      const numSpan = document.createElement("span");
      numSpan.textContent = "#" + (idx + 1);
      header.appendChild(numSpan);

      if (natW > 0 && natH > 0) {
        const pxSpan = document.createElement("span");
        pxSpan.className = "box-px";
        pxSpan.textContent =
          Math.round(box.w * natW) + " x " + Math.round(box.h * natH) + " px";
        header.appendChild(pxSpan);
      }

      const coords = document.createElement("div");
      coords.className = "box-coords";
      coords.textContent =
        "x:" +
        format4(box.x) +
        " y:" +
        format4(box.y) +
        " w:" +
        format4(box.w) +
        " h:" +
        format4(box.h);

      details.append(header, coords);

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "btn btn-danger btn-remove-box";
      removeBtn.textContent = "Remove";
      removeBtn.setAttribute("aria-label", "Remove box " + (idx + 1));
      removeBtn.addEventListener("click", (event) => {
        blurOnPointerClick(event, removeBtn);
        removeBoxAt(idx);
      });

      li.addEventListener("pointerenter", () => {
        state.hoveredBoxIndex = idx;
        li.classList.add("is-hovered");
        drawOverlay();
      });
      li.addEventListener("pointerleave", () => {
        if (state.hoveredBoxIndex === idx) {
          state.hoveredBoxIndex = -1;
          li.classList.remove("is-hovered");
          drawOverlay();
        }
      });

      li.append(details, removeBtn);
      el.boxesList.appendChild(li);
    });
  }

  function renderFrameList() {
    el.frameList.textContent = "";
    state.files.forEach((file, idx) => {
      const rec = state.annotations.get(file);
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "frame-list-btn";
      if (idx === state.currentIndex) {
        btn.setAttribute("aria-current", "true");
      }

      const dot = document.createElement("span");
      dot.className = "frame-dot";
      let countLabel = "";
      if (rec && rec.kind === "positive" && rec.boxes.length > 0) {
        dot.classList.add("frame-dot-positive");
        countLabel = rec.boxes.length + "b";
      } else if (rec && rec.kind === "negative") {
        dot.classList.add("frame-dot-negative");
        countLabel = "neg";
      }

      const nameSpan = document.createElement("span");
      nameSpan.className = "frame-list-name";
      nameSpan.textContent = idx + 1 + ". " + file;

      const countSpan = document.createElement("span");
      countSpan.className = "frame-list-count";
      countSpan.textContent = countLabel;

      btn.append(dot, nameSpan, countSpan);
      btn.addEventListener("click", (event) => {
        blurOnPointerClick(event, btn);
        goToIndex(idx);
      });

      li.appendChild(btn);
      el.frameList.appendChild(li);
    });

    const activeBtn = el.frameList.querySelector('[aria-current="true"]');
    if (activeBtn) {
      activeBtn.scrollIntoView({ block: "nearest" });
    }
  }

  function renderCurrentFrameUi() {
    renderCounts();

    const file = getCurrentFile();
    if (!file) {
      el.emptyState.hidden = false;
      el.canvasWrap.hidden = true;
      el.fileName.textContent = "None";
      el.fileDims.textContent = "0 x 0 px";
      el.btnPrev.disabled = true;
      el.btnNext.disabled = true;
      el.btnNextUnlabeled.disabled = true;
      el.btnNegative.disabled = true;
      el.btnUndo.disabled = true;
      el.btnClear.disabled = true;
      return;
    }

    el.emptyState.hidden = true;
    el.canvasWrap.hidden = false;
    el.btnPrev.disabled = state.currentIndex <= 0;
    el.btnNext.disabled = state.currentIndex >= state.files.length - 1;
    el.btnNextUnlabeled.disabled = state.files.length === 0;
    el.btnNegative.disabled = false;
    el.btnClear.disabled = false;

    const annotation = getAnnotation(file);
    el.fileName.textContent = file;
    document.title = "(" + (state.currentIndex + 1) + "/" + state.files.length + ") " + file + " | KibitzBlock Labeler";

    if (annotation.width > 0 && annotation.height > 0) {
      el.fileDims.textContent = annotation.width + " x " + annotation.height + " px";
    } else {
      el.fileDims.textContent = "Loading...";
    }

    el.frameStatus.classList.remove("status-unlabeled", "status-positive", "status-negative");
    if (annotation.kind === "positive" && annotation.boxes.length > 0) {
      const boxWord = annotation.boxes.length === 1 ? "box" : "boxes";
      el.frameStatus.textContent = "Labeled · " + annotation.boxes.length + " " + boxWord;
      el.frameStatus.classList.add("status-positive");
      el.negativeBanner.hidden = true;
      el.btnNegative.setAttribute("aria-pressed", "false");
    } else if (annotation.kind === "negative") {
      el.frameStatus.textContent = "Labeled · Negative";
      el.frameStatus.classList.add("status-negative");
      el.negativeBanner.hidden = false;
      el.btnNegative.setAttribute("aria-pressed", "true");
    } else {
      el.frameStatus.textContent = "Unlabeled";
      el.frameStatus.classList.add("status-unlabeled");
      el.negativeBanner.hidden = true;
      el.btnNegative.setAttribute("aria-pressed", "false");
    }

    renderTags(annotation);
    renderBoxesList(annotation);
    renderFrameList();
    drawOverlay();
    drawLoupe();
  }

  function loadCurrentImage() {
    const file = getCurrentFile();
    if (!file) {
      renderCurrentFrameUi();
      return;
    }
    state.hoveredBoxIndex = -1;
    state.dragging = false;
    state.dragStart = null;
    state.dragCurrent = null;
    state.activePointerId = null;

    el.frameImg.src = "/raw/" + encodeURIComponent(file);
    renderCurrentFrameUi();
  }

  function goToIndex(nextIndex) {
    if (state.files.length === 0) return;
    const clamped = Math.max(0, Math.min(state.files.length - 1, nextIndex));
    if (clamped === state.currentIndex) return;

    // Auto-save on navigation.
    persistNow();

    state.currentIndex = clamped;
    loadCurrentImage();
  }

  function jumpToNextUnlabeled() {
    if (state.files.length === 0) return;
    for (let offset = 1; offset <= state.files.length; offset += 1) {
      const idx = (state.currentIndex + offset) % state.files.length;
      const rec = state.annotations.get(state.files[idx]);
      const isLabeled = rec && (rec.kind === "negative" || (rec.kind === "positive" && rec.boxes.length > 0));
      if (!isLabeled) {
        goToIndex(idx);
        return;
      }
    }
    setSaveStatus("All frames labeled", "ok");
  }

  function markNegative() {
    const annotation = getCurrentAnnotation();
    if (!annotation) return;
    annotation.boxes = [];
    annotation.kind = "negative";
    state.hoveredBoxIndex = -1;
    state.dirty = true;
    renderCurrentFrameUi();
    persistNow();
  }

  function undoLastBox() {
    const annotation = getCurrentAnnotation();
    if (!annotation || annotation.boxes.length === 0) return;
    annotation.boxes.pop();
    if (annotation.boxes.length === 0) {
      annotation.kind = null;
    }
    state.hoveredBoxIndex = -1;
    state.dirty = true;
    renderCurrentFrameUi();
    persistNow();
  }

  function removeBoxAt(index) {
    const annotation = getCurrentAnnotation();
    if (!annotation || index < 0 || index >= annotation.boxes.length) return;
    annotation.boxes.splice(index, 1);
    if (annotation.boxes.length === 0) {
      annotation.kind = null;
    }
    state.hoveredBoxIndex = -1;
    state.dirty = true;
    renderCurrentFrameUi();
    persistNow();
  }

  function clearCurrentFrame() {
    const annotation = getCurrentAnnotation();
    if (!annotation) return;
    annotation.boxes = [];
    annotation.tags = [];
    annotation.kind = null;
    state.hoveredBoxIndex = -1;
    state.dirty = true;
    renderCurrentFrameUi();
    persistNow();
  }

  function toggleTag(tag) {
    const annotation = getCurrentAnnotation();
    if (!annotation) return;
    const idx = annotation.tags.indexOf(tag);
    if (idx >= 0) {
      annotation.tags.splice(idx, 1);
    } else {
      annotation.tags.push(tag);
    }
    state.dirty = true;
    renderCurrentFrameUi();
    if (annotation.kind !== null) {
      persistNow();
    }
  }

  function buildTagChips() {
    el.tagChips.textContent = "";
    for (const tag of state.availableTags) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tag-chip";
      btn.setAttribute("data-tag", tag);
      btn.setAttribute("aria-pressed", "false");
      btn.textContent = tag;
      btn.addEventListener("click", (event) => {
        blurOnPointerClick(event, btn);
        toggleTag(tag);
      });
      el.tagChips.appendChild(btn);
    }
  }

  // Image load & resize synchronization.
  el.frameImg.addEventListener("load", () => {
    const annotation = getCurrentAnnotation();
    if (annotation && el.frameImg.naturalWidth > 0 && el.frameImg.naturalHeight > 0) {
      const dimsChanged =
        annotation.width !== el.frameImg.naturalWidth ||
        annotation.height !== el.frameImg.naturalHeight;
      annotation.width = el.frameImg.naturalWidth;
      annotation.height = el.frameImg.naturalHeight;
      el.fileDims.textContent = annotation.width + " x " + annotation.height + " px";
      if (dimsChanged && annotation.kind !== null) {
        persistNow();
      }
      renderBoxesList(annotation);
    }
    drawOverlay();
    drawLoupe();
  });

  el.frameImg.addEventListener("error", () => {
    setSaveStatus("Failed to load image", "error");
    el.fileDims.textContent = "Error";
  });

  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => {
      drawOverlay();
    });
    ro.observe(el.frameImg);
  }
  window.addEventListener("resize", () => {
    drawOverlay();
    if (state.cursor) drawLoupe();
  });

  // Pointer drawing & magnifier loupe events.
  el.overlayCanvas.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    if (!el.frameImg.complete || el.frameImg.naturalWidth <= 0) return;
    event.preventDefault();

    const norm = pointerToNorm(event.clientX, event.clientY);
    state.dragging = true;
    state.dragStart = norm;
    state.dragCurrent = norm;
    state.activePointerId = event.pointerId;
    state.cursor = { clientX: event.clientX, clientY: event.clientY, norm };

    try {
      el.overlayCanvas.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture may fail in synthetic events.
    }

    drawOverlay();
    drawLoupe();
  });

  el.overlayCanvas.addEventListener("pointermove", (event) => {
    const norm = pointerToNorm(event.clientX, event.clientY);
    state.cursor = { clientX: event.clientX, clientY: event.clientY, norm };
    if (state.dragging && state.activePointerId === event.pointerId) {
      state.dragCurrent = norm;
    }
    drawOverlay();
    drawLoupe();
  });

  function finishDrag(event, cancelled) {
    if (!state.dragging || state.activePointerId !== event.pointerId) return;
    const start = state.dragStart;
    const end = cancelled ? start : pointerToNorm(event.clientX, event.clientY);

    state.dragging = false;
    state.dragStart = null;
    state.dragCurrent = null;
    state.activePointerId = null;

    try {
      if (el.overlayCanvas.hasPointerCapture(event.pointerId)) {
        el.overlayCanvas.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore release errors.
    }

    const imgRect = el.frameImg.getBoundingClientRect();
    const insideImage =
      event.clientX >= imgRect.left &&
      event.clientX <= imgRect.right &&
      event.clientY >= imgRect.top &&
      event.clientY <= imgRect.bottom;
    if (!insideImage) {
      state.cursor = null;
      el.loupe.hidden = true;
    }

    if (!cancelled && start && end) {
      const box = makeBoxFromPoints(start, end);
      const natW = el.frameImg.naturalWidth || 0;
      const natH = el.frameImg.naturalHeight || 0;
      const pxW = box.w * natW;
      const pxH = box.h * natH;

      if (box.w > 0 && box.h > 0 && pxW >= MIN_BOX_NATURAL_PX && pxH >= MIN_BOX_NATURAL_PX) {
        const annotation = getCurrentAnnotation();
        if (annotation) {
          annotation.width = natW;
          annotation.height = natH;
          annotation.kind = "positive";
          annotation.boxes.push(box);
          state.dirty = true;
          renderCurrentFrameUi();
          persistNow();
          return;
        }
      }
    }

    drawOverlay();
    drawLoupe();
  }

  el.overlayCanvas.addEventListener("pointerup", (event) => finishDrag(event, false));
  el.overlayCanvas.addEventListener("pointercancel", (event) => finishDrag(event, true));
  el.overlayCanvas.addEventListener("pointerleave", () => {
    if (!state.dragging) {
      state.cursor = null;
      el.loupe.hidden = true;
      drawOverlay();
    }
  });

  // Button bindings.
  el.btnPrev.addEventListener("click", (event) => {
    blurOnPointerClick(event, el.btnPrev);
    goToIndex(state.currentIndex - 1);
  });
  el.btnNext.addEventListener("click", (event) => {
    blurOnPointerClick(event, el.btnNext);
    goToIndex(state.currentIndex + 1);
  });
  el.btnNextUnlabeled.addEventListener("click", (event) => {
    blurOnPointerClick(event, el.btnNextUnlabeled);
    jumpToNextUnlabeled();
  });
  el.btnNegative.addEventListener("click", (event) => {
    blurOnPointerClick(event, el.btnNegative);
    markNegative();
  });
  el.btnUndo.addEventListener("click", (event) => {
    blurOnPointerClick(event, el.btnUndo);
    undoLastBox();
  });
  el.btnClear.addEventListener("click", (event) => {
    blurOnPointerClick(event, el.btnClear);
    clearCurrentFrame();
  });

  // Keyboard shortcuts.
  window.addEventListener("keydown", (event) => {
    if (isTextInputElement(event.target)) return;

    const key = event.key;
    const lower = key.toLowerCase();

    if (key === "Escape" && state.dragging) {
      event.preventDefault();
      state.dragging = false;
      state.dragStart = null;
      state.dragCurrent = null;
      state.activePointerId = null;
      drawOverlay();
      drawLoupe();
      return;
    }

    // Support Ctrl/Cmd+Z in addition to bare Z.
    if ((event.ctrlKey || event.metaKey) && !event.altKey && lower === "z") {
      event.preventDefault();
      undoLastBox();
      return;
    }

    if (event.ctrlKey || event.altKey || event.metaKey) return;

    if (key === "ArrowRight") {
      event.preventDefault();
      goToIndex(state.currentIndex + 1);
      return;
    }

    if (key === "Enter") {
      if (isInteractiveControl(event.target)) return;
      event.preventDefault();
      goToIndex(state.currentIndex + 1);
      return;
    }

    if (key === "ArrowLeft") {
      event.preventDefault();
      goToIndex(state.currentIndex - 1);
      return;
    }

    if (lower === "d") {
      event.preventDefault();
      markNegative();
      return;
    }

    if (lower === "z") {
      event.preventDefault();
      undoLastBox();
      return;
    }

    if (key === "Backspace") {
      event.preventDefault();
      clearCurrentFrame();
    }
  });

  async function init() {
    try {
      const response = await fetch("/api/state", { cache: "no-store" });
      if (!response.ok) {
        throw new Error("HTTP " + response.status);
      }
      const data = await response.json();
      state.files = Array.isArray(data.files) ? data.files : [];
      state.availableTags = Array.isArray(data.tags) ? data.tags : [];

      for (const file of state.files) {
        state.annotations.set(file, createEmptyAnnotation(file));
      }

      if (Array.isArray(data.frames)) {
        for (const frame of data.frames) {
          if (!state.annotations.has(frame.file)) continue;
          state.annotations.set(frame.file, {
            file: frame.file,
            width: Number(frame.width) || 0,
            height: Number(frame.height) || 0,
            kind: frame.kind === "negative" ? "negative" : "positive",
            tags: Array.isArray(frame.tags) ? [...frame.tags] : [],
            boxes: Array.isArray(frame.boxes) ? frame.boxes.map((b) => ({ ...b })) : [],
          });
        }
      }

      buildTagChips();

      // Resume at the first unlabeled frame if some frames are already labeled.
      const firstUnlabeled = state.files.findIndex((file) => {
        const rec = state.annotations.get(file);
        return !rec || rec.kind === null;
      });
      state.currentIndex = firstUnlabeled >= 0 ? firstUnlabeled : 0;

      setSaveStatus("Ready", "ok");
      loadCurrentImage();
    } catch (err) {
      setSaveStatus("Load failed: " + err.message, "error");
    }
  }

  init();
})();
`;

function main() {
  const listOnly = process.argv.includes("--list");
  let rawFiles = scanRawFiles();
  let allowedFiles = new Set(rawFiles);

  console.log(`Found ${rawFiles.length} fixture image(s) in fixtures/raw/:`);
  rawFiles.forEach((file, index) => {
    console.log(`  ${String(index + 1).padStart(2, " ")}. ${file}`);
  });

  if (listOnly) {
    return;
  }

  const loaded = loadExistingGroundTruth();
  let storedFrames = loaded.frames;
  const extraFramesByFile = new Map();
  for (const frame of storedFrames) {
    if (!allowedFiles.has(frame.file)) {
      extraFramesByFile.set(frame.file, frame);
    }
  }

  if (loaded.exists) {
    console.log(
      `Loaded ${storedFrames.length} labeled frame(s) from fixtures/ground-truth.json`,
    );
  } else {
    console.log(
      "No existing fixtures/ground-truth.json found (will create on first save).",
    );
  }

  const server = http.createServer(async (req, res) => {
    const method = req.method || "GET";
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || "/", `http://${HOST}:${PORT}`);
    } catch {
      sendJson(res, 400, { error: "Malformed request URL" });
      return;
    }

    const pathname = parsedUrl.pathname;

    if (method === "GET" && pathname === "/") {
      sendText(res, 200, "text/html", INDEX_HTML);
      return;
    }

    if (method === "GET" && pathname === "/styles.css") {
      sendText(res, 200, "text/css", STYLES_CSS);
      return;
    }

    if (method === "GET" && pathname === "/app.js") {
      sendText(res, 200, "text/javascript", APP_JS);
      return;
    }

    if (method === "GET" && pathname === "/api/state") {
      rawFiles = scanRawFiles();
      allowedFiles = new Set(rawFiles);
      for (const file of rawFiles) {
        extraFramesByFile.delete(file);
      }
      const framesForRaw = storedFrames.filter((frame) => allowedFiles.has(frame.file));
      sendJson(res, 200, {
        schemaVersion: 1,
        files: rawFiles,
        tags: EDGE_CASE_TAGS,
        frames: framesForRaw,
      });
      return;
    }

    if (method === "POST" && pathname === "/api/save") {
      try {
        const body = await readJsonBody(req);
        if (!body || typeof body !== "object" || !Array.isArray(body.frames)) {
          sendJson(res, 400, { error: "Expected { schemaVersion: 1, frames: [...] }" });
          return;
        }

        const merged = new Map(extraFramesByFile);
        for (const item of body.frames) {
          const clean = normalizeFrameRecord(item);
          if (!clean) continue;
          if (!allowedFiles.has(clean.file)) continue;
          merged.set(clean.file, clean);
        }

        storedFrames = [...merged.values()].sort((a, b) => compareAlpha(a.file, b.file));
        writeGroundTruthFile(storedFrames);

        sendJson(res, 200, {
          ok: true,
          savedCount: storedFrames.length,
        });
      } catch (err) {
        const status = err && typeof err.statusCode === "number" ? err.statusCode : 500;
        sendJson(res, status, { error: err instanceof Error ? err.message : "Save failed" });
      }
      return;
    }

    if (method === "GET" && pathname.startsWith("/raw/")) {
      const encodedName = pathname.slice("/raw/".length);
      const resolved = resolveRawFilePath(encodedName, allowedFiles);
      if (resolved.status !== 200) {
        sendJson(res, resolved.status, { error: resolved.error });
        return;
      }

      res.writeHead(200, {
        "Content-Type": resolved.mime,
        "Content-Length": resolved.size,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      const stream = fs.createReadStream(resolved.fullPath);
      stream.on("error", () => {
        if (!res.headersSent) {
          sendJson(res, 500, { error: "Failed to read fixture image" });
        } else {
          res.destroy();
        }
      });
      stream.pipe(res);
      return;
    }

    if (method !== "GET" && method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  });

  server.listen(PORT, HOST, () => {
    console.log(`Fixture labeler listening at http://${HOST}:${PORT}`);
    console.log("Press Ctrl+C to stop.");
  });

  const shutdown = () => {
    server.close(() => {
      process.exit(0);
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main();
