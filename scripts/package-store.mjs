/**
 * Deterministic cross-platform store packager for Chrome Web Store, Mozilla AMO, and AMO source review.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * Uses pure Node built-ins (zlib + CRC32, zero external dependencies) to emit strictly POSIX-slash,
 * sorted, reproducible ZIP archives on Windows, macOS, and Linux, followed by a central-directory
 * and CRC32 integrity verification pass.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync, inflateRawSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, "..");
const releaseDir = resolve(rootDir, "release");

// Fixed deterministic DOS timestamp: 2026-01-01 00:00:00 UTC
const DETERMINISTIC_DOS_TIME = 0x0000;
const DETERMINISTIC_DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

const ZIP_FLAG_UTF8 = 0x0800;
const ZIP_VERSION_MADE_BY_UNIX = (3 << 8) | 20;
const ZIP_VERSION_NEEDED = 20;
const ZIP_EXTERNAL_ATTR_FILE_644 = (0o100644 << 16) >>> 0;

const SOURCE_ALLOWED_DIRS = ["src", "manifests", "assets", "scripts", "tests"];
const SOURCE_ALLOWED_FILES = [
  "fixtures/README.md",
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "vitest.config.ts",
  "README.md",
  "PRIVACY.md",
  "CONTRIBUTING.md",
  "LICENSE",
  "AGENTS.md",
  "docs/STORE_LISTING.md",
  "docs/PLAN.md",
  "docs/PROGRESS.md",
];

const IGNORED_FILE_NAMES = new Set([".DS_Store", "Thumbs.db", "Desktop.ini"]);

const FORBIDDEN_ZIP_PATTERNS = [
  /(?:^|\/)docs\/screenshots(?:\/|$)/,
  /(?:^|\/)docs\/DESIGN\.md$/,
  /(?:^|\/)\.design-baseline(?:\/|$)/,
  /(?:^|\/)artifacts(?:\/|$)/,
  /(?:^|\/)fixtures\/raw(?:\/|$)/,
  /(?:^|\/)fixtures\/debug(?:\/|$)/,
  /(?:^|\/)fixtures\/debug-out(?:\/|$)/,
  /(?:^|\/)fixtures\/ground-truth\.json$/,
  /(?:^|\/)\.git(?:\/|$)/,
  /(?:^|\/)node_modules(?:\/|$)/,
  /(?:^|\/)release(?:\/|$)/,
  /(?:^|\/)dist(?:\/|$)/,
  /(?:^|\/)(?:\.DS_Store|Thumbs\.db|Desktop\.ini)$/,
];

// Standard IEEE 802.3 CRC-32 lookup table
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function isClutterFile(filePath) {
  const name = basename(filePath);
  if (IGNORED_FILE_NAMES.has(name)) return true;
  if (name.endsWith(".swp") || name.endsWith(".swo") || name.endsWith("~")) return true;
  if (name.endsWith(".tmp") || name.endsWith(".log")) return true;
  if (name === ".env" || name.startsWith(".env.")) return true;
  return false;
}

function toPosixEntryName(baseDir, absPath) {
  const rel = relative(baseDir, absPath).split(/\\|\//).join("/");
  const normalized = posix.normalize(rel);
  if (
    !normalized ||
    normalized === "." ||
    normalized.startsWith("/") ||
    normalized.startsWith("../") ||
    normalized.includes("\\")
  ) {
    throw new Error(`Unsafe ZIP entry name derived from ${absPath}: "${normalized}"`);
  }
  return normalized;
}

function collectFilesRecursively(baseDir, targetDir, out) {
  const entries = readdirSync(targetDir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const name of entries) {
    const abs = resolve(targetDir, name);
    const stat = statSync(abs);
    if (stat.isDirectory()) {
      collectFilesRecursively(baseDir, abs, out);
    } else if (stat.isFile()) {
      if (isClutterFile(abs)) continue;
      out.push({
        name: toPosixEntryName(baseDir, abs),
        absPath: abs,
      });
    }
  }
}

function createDeterministicZipBuffer(entries) {
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const seen = new Set();

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of sorted) {
    if (entry.name.includes("\\")) {
      throw new Error(`Refusing to write backslash entry to ZIP: "${entry.name}"`);
    }
    if (seen.has(entry.name)) {
      throw new Error(`Duplicate ZIP entry: "${entry.name}"`);
    }
    seen.add(entry.name);

    const rawData = readFileSync(entry.absPath);
    const nameBuf = Buffer.from(entry.name, "utf8");
    const checksum = crc32(rawData);

    const deflated = deflateRawSync(rawData, { level: 9 });
    const useDeflate = deflated.length < rawData.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflated : rawData;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(ZIP_VERSION_NEEDED, 4);
    localHeader.writeUInt16LE(ZIP_FLAG_UTF8, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(DETERMINISTIC_DOS_TIME, 10);
    localHeader.writeUInt16LE(DETERMINISTIC_DOS_DATE, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(ZIP_VERSION_MADE_BY_UNIX, 4);
    centralHeader.writeUInt16LE(ZIP_VERSION_NEEDED, 6);
    centralHeader.writeUInt16LE(ZIP_FLAG_UTF8, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(DETERMINISTIC_DOS_TIME, 12);
    centralHeader.writeUInt16LE(DETERMINISTIC_DOS_DATE, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(ZIP_EXTERNAL_ATTR_FILE_644, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBuf, payload);
    centralParts.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(sorted.length, 8);
  eocd.writeUInt16LE(sorted.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

function parseAndVerifyZip(zipPath, { requireRootManifest, requiredEntries = [] }) {
  const buf = readFileSync(zipPath);
  if (buf.length < 22) {
    throw new Error(`Invalid ZIP (too short): ${zipPath}`);
  }

  // Locate End of Central Directory (EOCD) record
  const minEocdOffset = Math.max(0, buf.length - 22 - 65535);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minEocdOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error(`Missing EOCD signature in ${zipPath}`);
  }

  const entryCount = buf.readUInt16LE(eocdOffset + 10);
  const centralSize = buf.readUInt32LE(eocdOffset + 12);
  const centralOffset = buf.readUInt32LE(eocdOffset + 16);

  if (centralOffset + centralSize > eocdOffset) {
    throw new Error(`Central directory out of bounds in ${zipPath}`);
  }

  const parsedEntries = new Map();
  let cursor = centralOffset;

  for (let idx = 0; idx < entryCount; idx++) {
    if (buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error(`Corrupt central directory signature at index ${idx} in ${zipPath}`);
    }

    const method = buf.readUInt16LE(cursor + 10);
    const expectedCrc = buf.readUInt32LE(cursor + 16);
    const compSize = buf.readUInt32LE(cursor + 20);
    const uncompSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const name = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    cursor += 46 + nameLen + extraLen + commentLen;

    if (name.includes("\\")) {
      throw new Error(`ZIP verification failed: backslash in entry "${name}" (${zipPath})`);
    }
    if (name.startsWith("/") || name.includes("..")) {
      throw new Error(`ZIP verification failed: unsafe path "${name}" (${zipPath})`);
    }
    for (const pattern of FORBIDDEN_ZIP_PATTERNS) {
      if (pattern.test(name)) {
        throw new Error(`ZIP verification failed: forbidden entry "${name}" in ${zipPath}`);
      }
    }

    // Verify local file header and inflate + CRC32 check payload
    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Corrupt local header for "${name}" in ${zipPath}`);
    }
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compPayload = buf.subarray(dataStart, dataStart + compSize);
    const uncompressed = method === 8 ? inflateRawSync(compPayload) : compPayload;

    if (uncompressed.length !== uncompSize) {
      throw new Error(`Size mismatch for "${name}" in ${zipPath}`);
    }
    if (crc32(uncompressed) !== expectedCrc) {
      throw new Error(`CRC32 mismatch for "${name}" in ${zipPath}`);
    }

    parsedEntries.set(name, uncompressed);
  }

  if (parsedEntries.size !== entryCount) {
    throw new Error(`Entry count mismatch in ${zipPath}`);
  }

  if (requireRootManifest && !parsedEntries.has("manifest.json")) {
    throw new Error(`ZIP verification failed: missing root manifest.json in ${zipPath}`);
  }

  for (const req of requiredEntries) {
    if (!parsedEntries.has(req)) {
      throw new Error(`ZIP verification failed: missing required entry "${req}" in ${zipPath}`);
    }
  }

  const sha256 = createHash("sha256").update(buf).digest("hex").slice(0, 12);
  return {
    entries: parsedEntries,
    entryCount: parsedEntries.size,
    bytes: buf.length,
    sha256,
  };
}

function buildSourceEntryList() {
  const entries = [];

  for (const dirName of SOURCE_ALLOWED_DIRS) {
    const absDir = resolve(rootDir, dirName);
    if (!existsSync(absDir)) {
      throw new Error(`Missing required source directory: ${dirName}`);
    }
    collectFilesRecursively(rootDir, absDir, entries);
  }

  for (const relFile of SOURCE_ALLOWED_FILES) {
    const absFile = resolve(rootDir, relFile);
    if (!existsSync(absFile)) {
      throw new Error(`Missing required source file: ${relFile}`);
    }
    entries.push({
      name: toPosixEntryName(rootDir, absFile),
      absPath: absFile,
    });
  }

  return entries;
}

function main() {
  const pkg = JSON.parse(readFileSync(resolve(rootDir, "package.json"), "utf8"));
  const baseManifest = JSON.parse(
    readFileSync(resolve(rootDir, "manifests", "manifest.base.json"), "utf8"),
  );
  const version = pkg.version;

  if (!version || typeof version !== "string") {
    throw new Error("package.json is missing a valid version string.");
  }
  if (baseManifest.version !== version) {
    throw new Error(
      `Version mismatch: package.json=${version} vs manifests/manifest.base.json=${baseManifest.version}`,
    );
  }

  // 1. Run fresh production build for Chrome and Firefox
  execFileSync(process.execPath, [resolve(rootDir, "scripts", "build.mjs")], {
    cwd: rootDir,
    stdio: "inherit",
  });

  // 2. Prepare clean release/ output directory
  rmSync(releaseDir, { recursive: true, force: true });
  mkdirSync(releaseDir, { recursive: true });

  const chromeDir = resolve(rootDir, "dist", "chrome");
  const firefoxDir = resolve(rootDir, "dist", "firefox");

  const chromeEntries = [];
  collectFilesRecursively(chromeDir, chromeDir, chromeEntries);

  const firefoxEntries = [];
  collectFilesRecursively(firefoxDir, firefoxDir, firefoxEntries);

  const sourceEntries = buildSourceEntryList();

  const chromeZipPath = resolve(releaseDir, `kibitz-block-v${version}-chrome.zip`);
  const firefoxZipPath = resolve(releaseDir, `kibitz-block-v${version}-firefox.zip`);
  const sourceZipPath = resolve(releaseDir, `kibitz-block-v${version}-source.zip`);

  writeFileSync(chromeZipPath, createDeterministicZipBuffer(chromeEntries));
  writeFileSync(firefoxZipPath, createDeterministicZipBuffer(firefoxEntries));
  writeFileSync(sourceZipPath, createDeterministicZipBuffer(sourceEntries));

  // 3. Verify central directories, POSIX slashes, exclusions, manifest roots, and CRC32 integrity
  const chromeCheck = parseAndVerifyZip(chromeZipPath, {
    requireRootManifest: true,
    requiredEntries: [
      "manifest.json",
      "background.js",
      "content-main.js",
      "content-embed.js",
      "popup/popup.html",
      "options/options.html",
      "icons/icon-128.png",
    ],
  });
  const firefoxCheck = parseAndVerifyZip(firefoxZipPath, {
    requireRootManifest: true,
    requiredEntries: [
      "manifest.json",
      "background.js",
      "content-main.js",
      "content-embed.js",
      "popup/popup.html",
      "options/options.html",
      "icons/icon-128.png",
    ],
  });
  const sourceCheck = parseAndVerifyZip(sourceZipPath, {
    requireRootManifest: false,
    requiredEntries: [
      "package.json",
      "package-lock.json",
      "manifests/manifest.base.json",
      "scripts/build.mjs",
      "scripts/package-store.mjs",
      "fixtures/README.md",
      "README.md",
      "PRIVACY.md",
      "CONTRIBUTING.md",
      "docs/STORE_LISTING.md",
      "LICENSE",
    ],
  });

  // Assert target-specific manifest fields inside the packaged zips
  const chromeManifest = JSON.parse(chromeCheck.entries.get("manifest.json").toString("utf8"));
  if (chromeManifest.version !== version || chromeManifest.background?.service_worker !== "background.js") {
    throw new Error("Chrome zip manifest.json failed release invariants.");
  }

  const firefoxManifest = JSON.parse(firefoxCheck.entries.get("manifest.json").toString("utf8"));
  const gecko = firefoxManifest.browser_specific_settings?.gecko;
  if (
    firefoxManifest.version !== version ||
    !Array.isArray(firefoxManifest.background?.scripts) ||
    gecko?.id !== "kibitz-block@micicsrb.github.io" ||
    gecko?.strict_min_version !== "140.0" ||
    !Array.isArray(gecko?.data_collection_permissions?.required) ||
    gecko.data_collection_permissions.required[0] !== "none"
  ) {
    throw new Error("Firefox zip manifest.json failed release invariants.");
  }

  const summaries = [
    { label: `release/kibitz-block-v${version}-chrome.zip`, ...chromeCheck },
    { label: `release/kibitz-block-v${version}-firefox.zip`, ...firefoxCheck },
    { label: `release/kibitz-block-v${version}-source.zip`, ...sourceCheck },
  ];

  console.log("\nStore packaging complete (POSIX paths, CRC32 & exclusion checks passed):");
  for (const item of summaries) {
    const kb = (item.bytes / 1024).toFixed(1);
    console.log(
      `  - ${item.label} | ${item.entryCount} entries | ${item.bytes} bytes (${kb} KiB) | sha256:${item.sha256}`,
    );
  }
}

main();
