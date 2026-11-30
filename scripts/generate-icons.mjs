/**
 * KibitzBlock deterministic PNG & SVG icon generator.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * Uses only Node built-ins (fs, path, zlib) to emit crisp 16, 32, 48, and 128 px
 * RGBA PNG icons and an SVG source under assets/icons/.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, "..");
const outDir = resolve(rootDir, "assets", "icons");

const SIZES = [16, 32, 48, 128];

// Precompute standard IEEE 802.3 CRC32 lookup table for PNG chunks.
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBytes = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBytes, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBytes, data, crc]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type 0 (None)
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", compressed),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

function insideRoundedRect(u, v, x0, y0, x1, y1, r) {
  if (u < x0 || u > x1 || v < y0 || v > y1) return false;
  const cx = u < x0 + r ? x0 + r : u > x1 - r ? x1 - r : u;
  const cy = v < y0 + r ? y0 + r : v > y1 - r ? y1 - r : v;
  const dx = u - cx;
  const dy = v - cy;
  return dx * dx + dy * dy <= r * r;
}

/**
 * Evaluate the KibitzBlock icon at normalized coordinates (u, v) in [0, 1]^2.
 * Design: dark slate rounded tile with a 2x2 chessboard block on the right
 * and a masked evaluation bar with a clean cobalt-blue shield accent on the left.
 */
function sampleIcon(u, v) {
  // Outer rounded tile
  if (!insideRoundedRect(u, v, 0.04, 0.04, 0.96, 0.96, 0.22)) {
    return [0, 0, 0, 0];
  }

  // Subtle rim border
  if (!insideRoundedRect(u, v, 0.085, 0.085, 0.915, 0.915, 0.18)) {
    return [48, 59, 78, 255];
  }

  // Base dark slate background (#181c24)
  let r = 24;
  let g = 28;
  let b = 36;

  // Left vertical eval-bar mask capsule (u in [0.19, 0.34], v in [0.20, 0.80])
  if (insideRoundedRect(u, v, 0.19, 0.20, 0.34, 0.80, 0.04)) {
    // Masked bar base in slate-blue (#3b82f6) with subtle horizontal hide hatch
    r = 68;
    g = 132;
    b = 245;
    if (insideRoundedRect(u, v, 0.22, 0.24, 0.31, 0.76, 0.02)) {
      // Inner hidden strip (#1e222a)
      r = 30;
      g = 34;
      b = 42;
      // Diagonal shield slash across the bar
      const diag = Math.abs((u - 0.265) * 2.1 + (v - 0.50) * 0.45);
      if (diag < 0.048) {
        r = 79;
        g = 148;
        b = 255;
      }
    }
    return [r, g, b, 255];
  }

  // Right 2x2 chessboard block (u in [0.42, 0.82], v in [0.20, 0.80])
  if (insideRoundedRect(u, v, 0.42, 0.20, 0.82, 0.80, 0.05)) {
    const col = u < 0.62 ? 0 : 1;
    const row = v < 0.40 ? 0 : v < 0.60 ? 1 : 2;
    const isLight = (col + row) % 2 === 0;
    if (isLight) {
      return [232, 237, 245, 255];
    }
    return [62, 72, 92, 255];
  }

  return [r, g, b, 255];
}

function renderIconPng(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const samples = 4; // 4x4 supersampling for crisp anti-aliased edges
  const total = samples * samples;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const u = (x + (sx + 0.5) / samples) / size;
          const v = (y + (sy + 0.5) / samples) / size;
          const [pr, pg, pb, pa] = sampleIcon(u, v);
          const alphaFrac = pa / 255;
          sr += pr * alphaFrac;
          sg += pg * alphaFrac;
          sb += pb * alphaFrac;
          sa += pa;
        }
      }

      const idx = (y * size + x) * 4;
      const outA = Math.round(sa / total);
      if (outA === 0) {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
      } else {
        const weight = sa / 255;
        rgba[idx] = Math.min(255, Math.round(sr / weight));
        rgba[idx + 1] = Math.min(255, Math.round(sg / weight));
        rgba[idx + 2] = Math.min(255, Math.round(sb / weight));
        rgba[idx + 3] = outA;
      }
    }
  }

  return encodePng(size, size, rgba);
}

const SVG_SOURCE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
  <rect x="5" y="5" width="118" height="118" rx="28" fill="#181c24" stroke="#303b4e" stroke-width="6"/>
  <rect x="24" y="26" width="20" height="76" rx="5" fill="#1e222a" stroke="#4484f5" stroke-width="4"/>
  <line x1="25" y1="84" x2="43" y2="44" stroke="#4f94ff" stroke-width="5" stroke-linecap="round"/>
  <clipPath id="board">
    <rect x="54" y="26" width="51" height="76" rx="6"/>
  </clipPath>
  <g clip-path="url(#board)">
    <rect x="54" y="26" width="26" height="25.5" fill="#e8edf5"/>
    <rect x="80" y="26" width="25" height="25.5" fill="#3e485c"/>
    <rect x="54" y="51.5" width="26" height="25.5" fill="#3e485c"/>
    <rect x="80" y="51.5" width="25" height="25.5" fill="#e8edf5"/>
    <rect x="54" y="77" width="26" height="25" fill="#e8edf5"/>
    <rect x="80" y="77" width="25" height="25" fill="#3e485c"/>
  </g>
</svg>
`;

mkdirSync(outDir, { recursive: true });
writeFileSync(resolve(outDir, "icon.svg"), SVG_SOURCE, "utf8");

for (const size of SIZES) {
  const png = renderIconPng(size);
  const target = resolve(outDir, `icon-${size}.png`);
  writeFileSync(target, png);
  console.log(`Generated ${target} (${size}x${size}, ${png.length} bytes)`);
}
