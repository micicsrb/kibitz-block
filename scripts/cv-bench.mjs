/**
 * KibitzBlock Offline CV Benchmark & Visual Debug Overlay Harness (Stage 3B).
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 *
 * Reads local gitignored fixtures/ground-truth.json + fixtures/raw/*.png,
 * downscales to runtime analysis resolution (max 480x270), runs detectEvalBars
 * and verifyEvalRoi, reports IoU / recall / FP / per-tag metrics / latency,
 * and writes annotated debug overlays to fixtures/debug/.
 */

import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { build } from "esbuild";
import { PNG } from "pngjs";

const MAX_ANALYSIS_WIDTH = 480;
const MAX_ANALYSIS_HEIGHT = 270;
const MATCH_IOU_THRESHOLD = 0.5;

const rootDir = import.meta.dirname
  ? path.resolve(import.meta.dirname, "..")
  : process.cwd();
const fixturesDir = path.resolve(rootDir, "fixtures");
const rawDir = path.resolve(fixturesDir, "raw");
const debugDir = path.resolve(fixturesDir, "debug");
const groundTruthPath = path.resolve(fixturesDir, "ground-truth.json");

/**
 * Compile src/core/cv/eval-detector.ts in-memory with esbuild so this plain Node ESM script
 * executes the exact TypeScript core module with zero temporary files.
 */
async function loadCvModule() {
  const entry = path.resolve(rootDir, "src", "core", "cv", "eval-detector.ts");
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    write: false,
  });
  const code = result.outputFiles[0]?.text;
  if (!code) {
    throw new Error("esbuild produced no output for src/core/cv/eval-detector.ts");
  }
  const encoded = Buffer.from(code, "utf8").toString("base64");
  return import(`data:text/javascript;base64,${encoded}`);
}

/**
 * High-quality area-averaging downscale of an RGBA buffer to fit inside maxW x maxH
 * while preserving exact aspect ratio (matches browser Canvas 2D downscaling).
 */
function downscaleFrame(srcData, srcW, srcH, maxW, maxH) {
  const scale = Math.min(1, maxW / srcW, maxH / srcH);
  const dstW = Math.max(1, Math.round(srcW * scale));
  const dstH = Math.max(1, Math.round(srcH * scale));

  if (dstW === srcW && dstH === srcH) {
    return {
      data: new Uint8ClampedArray(srcData),
      width: srcW,
      height: srcH,
    };
  }

  const dst = new Uint8ClampedArray(dstW * dstH * 4);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;

  for (let dy = 0; dy < dstH; dy++) {
    const sy0 = dy * scaleY;
    const sy1 = (dy + 1) * scaleY;
    const yStart = Math.floor(sy0);
    const yEnd = Math.min(srcH - 1, Math.ceil(sy1) - 1);

    for (let dx = 0; dx < dstW; dx++) {
      const sx0 = dx * scaleX;
      const sx1 = (dx + 1) * scaleX;
      const xStart = Math.floor(sx0);
      const xEnd = Math.min(srcW - 1, Math.ceil(sx1) - 1);

      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;
      let wSum = 0;

      for (let sy = yStart; sy <= yEnd; sy++) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        const rowOff = sy * srcW;
        for (let sx = xStart; sx <= xEnd; sx++) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          const weight = wx * wy;
          const p = (rowOff + sx) * 4;
          rSum += srcData[p] * weight;
          gSum += srcData[p + 1] * weight;
          bSum += srcData[p + 2] * weight;
          aSum += srcData[p + 3] * weight;
          wSum += weight;
        }
      }

      const outIdx = (dy * dstW + dx) * 4;
      const inv = wSum > 0 ? 1 / wSum : 1;
      dst[outIdx] = Math.round(rSum * inv);
      dst[outIdx + 1] = Math.round(gSum * inv);
      dst[outIdx + 2] = Math.round(bSum * inv);
      dst[outIdx + 3] = Math.round(aSum * inv);
    }
  }

  return { data: dst, width: dstW, height: dstH };
}

/**
 * Draw a crisp hollow rectangle outline onto an RGBA PNG buffer.
 */
function drawRectOutline(data, width, height, rect, rgb, thickness = 3, dashed = false) {
  const x0 = Math.max(0, Math.min(width - 1, Math.round(rect.x * width)));
  const y0 = Math.max(0, Math.min(height - 1, Math.round(rect.y * height)));
  const x1 = Math.max(x0, Math.min(width - 1, Math.round((rect.x + rect.w) * width) - 1));
  const y1 = Math.max(y0, Math.min(height - 1, Math.round((rect.y + rect.h) * height) - 1));

  const setPixel = (px, py) => {
    if (px < 0 || px >= width || py < 0 || py >= height) return;
    const p = (py * width + px) * 4;
    data[p] = rgb[0];
    data[p + 1] = rgb[1];
    data[p + 2] = rgb[2];
    data[p + 3] = 255;
  };

  for (let t = 0; t < thickness; t++) {
    const lx = x0 + t;
    const rx = x1 - t;
    const ty = y0 + t;
    const by = y1 - t;
    for (let x = x0; x <= x1; x++) {
      if (dashed && Math.floor(x / 6) % 2 === 1) continue;
      setPixel(x, ty);
      setPixel(x, by);
    }
    for (let y = y0; y <= y1; y++) {
      if (dashed && Math.floor(y / 6) % 2 === 1) continue;
      setPixel(lx, y);
      setPixel(rx, y);
    }
  }
}

/**
 * Compute vertical cap undershoot % (max uncovered top or bottom cap as % of GT height).
 * Positive values indicate exposed top/bottom score digits (e.g. "-M1", "+3.48", "0.4").
 */
function computeVerticalUndershootPct(gtBox, predBox) {
  if (!gtBox || gtBox.h <= 0) return 0;
  const topUncovered = Math.max(0, (predBox.y - gtBox.y) / gtBox.h);
  const botUncovered = Math.max(0, (gtBox.y + gtBox.h - (predBox.y + predBox.h)) / gtBox.h);
  return Math.max(topUncovered, botUncovered) * 100;
}

/**
 * Greedy maximum-IoU one-to-one matching between GT boxes and predicted detections.
 */
function matchBoxes(gtBoxes, detections, computeRectIou) {
  const pairs = [];
  for (let gi = 0; gi < gtBoxes.length; gi++) {
    for (let pi = 0; pi < detections.length; pi++) {
      const iou = computeRectIou(gtBoxes[gi], detections[pi].rect);
      if (iou > 0) {
        pairs.push({ gi, pi, iou });
      }
    }
  }
  pairs.sort((a, b) => b.iou - a.iou);

  const matchedGt = new Set();
  const matchedPred = new Set();
  const matches = [];

  for (const pair of pairs) {
    if (matchedGt.has(pair.gi) || matchedPred.has(pair.pi)) continue;
    if (pair.iou < MATCH_IOU_THRESHOLD) continue;
    matchedGt.add(pair.gi);
    matchedPred.add(pair.pi);
    matches.push(pair);
  }

  return { matches, matchedGt, matchedPred };
}

function padRight(str, len) {
  const s = String(str);
  return s.length >= len ? s : s + " ".repeat(len - s.length);
}

function padLeft(str, len) {
  const s = String(str);
  return s.length >= len ? s : " ".repeat(len - s.length) + s;
}

function formatPct(num, denom) {
  if (denom <= 0) return "n/a";
  return `${((num / denom) * 100).toFixed(1)}%`;
}

async function main() {
  if (!fs.existsSync(rawDir) || !fs.existsSync(groundTruthPath)) {
    console.log(
      "Skipping local CV benchmark: fixtures/raw/ or fixtures/ground-truth.json is not present.",
    );
    console.log(
      "See fixtures/README.md to add local screenshots, label them, and run npm run cv:bench.",
    );
    process.exit(0);
  }

  const gtData = JSON.parse(fs.readFileSync(groundTruthPath, "utf8"));
  const frames = Array.isArray(gtData.frames) ? gtData.frames : [];
  if (frames.length === 0) {
    console.log("No labeled frames found in fixtures/ground-truth.json.");
    process.exit(0);
  }

  const { detectEvalBars, verifyEvalRoi, computeRectIou } = await loadCvModule();
  fs.mkdirSync(debugDir, { recursive: true });

  const verbose = process.argv.includes("--verbose");

  // Warm up V8 JIT across a few frames so steady-state runtime latency isn't skewed by cold compiles.
  for (let w = 0; w < Math.min(3, frames.length); w++) {
    const warmPath = path.resolve(rawDir, frames[w].file);
    if (fs.existsSync(warmPath)) {
      const png = PNG.sync.read(fs.readFileSync(warmPath));
      const warmFrame = downscaleFrame(
        png.data,
        png.width,
        png.height,
        MAX_ANALYSIS_WIDTH,
        MAX_ANALYSIS_HEIGHT,
      );
      detectEvalBars(warmFrame);
    }
  }

  const frameRows = [];
  const tagStats = new Map();

  let totalPositiveFrames = 0;
  let totalNegativeFrames = 0;
  let totalGtBoxes = 0;
  let totalMatchedBoxes = 0;
  let totalMatchedIouSum = 0;
  let totalAllGtIouSum = 0;
  let totalUndershootSum = 0;
  let maxUndershootPct = 0;
  let maxUndershootFrame = "";
  let totalPositiveFp = 0;
  let totalNegativeFp = 0;
  let totalRoiPosChecks = 0;
  let totalRoiPosPass = 0;
  let totalRoiNegChecks = 0;
  let totalRoiNegFp = 0;
  let totalDetectMs = 0;
  let maxDetectMs = 0;

  // Standard ROI probes tested against negative frames to verify verifyEvalRoi stays quiet on camera cuts.
  const negativeProbeRois = [
    { x: 0.03, y: 0.11, w: 0.02, h: 0.75 },
    { x: 0.28, y: 0.13, w: 0.015, h: 0.75 },
    { x: 0.46, y: 0.07, w: 0.02, h: 0.85 },
  ];

  for (const entry of frames) {
    const imgPath = path.resolve(rawDir, entry.file);
    if (!fs.existsSync(imgPath)) {
      console.warn(`Warning: missing fixture image ${imgPath}, skipping.`);
      continue;
    }

    const png = PNG.sync.read(fs.readFileSync(imgPath));
    const frame = downscaleFrame(
      png.data,
      png.width,
      png.height,
      MAX_ANALYSIS_WIDTH,
      MAX_ANALYSIS_HEIGHT,
    );

    const t0 = performance.now();
    const detections = detectEvalBars(frame);
    const detectMs = performance.now() - t0;

    totalDetectMs += detectMs;
    if (detectMs > maxDetectMs) maxDetectMs = detectMs;

    const gtBoxes = entry.kind === "positive" && Array.isArray(entry.boxes) ? entry.boxes : [];
    const { matches, matchedGt, matchedPred } = matchBoxes(gtBoxes, detections, computeRectIou);

    const matchedCount = matches.length;
    const fpCount = detections.length - matchedPred.size;
    const frameIouSum = matches.reduce((acc, m) => acc + m.iou, 0);
    const frameMeanIou = gtBoxes.length > 0 ? frameIouSum / gtBoxes.length : null;

    let frameMaxUndershoot = null;
    if (gtBoxes.length > 0) {
      frameMaxUndershoot = 0;
      for (let gi = 0; gi < gtBoxes.length; gi++) {
        const m = matches.find((pair) => pair.gi === gi);
        const pct = m ? computeVerticalUndershootPct(gtBoxes[gi], detections[m.pi].rect) : 100;
        if (pct > frameMaxUndershoot) frameMaxUndershoot = pct;
        if (m) {
          totalUndershootSum += pct;
          if (pct > maxUndershootPct) {
            maxUndershootPct = pct;
            maxUndershootFrame = entry.file;
          }
        }
      }
    }

    let roiPass = 0;
    let roiTotal = 0;
    if (entry.kind === "positive") {
      totalPositiveFrames += 1;
      totalGtBoxes += gtBoxes.length;
      totalMatchedBoxes += matchedCount;
      totalMatchedIouSum += frameIouSum;
      totalAllGtIouSum += frameIouSum;
      totalPositiveFp += fpCount;

      for (const gtBox of gtBoxes) {
        roiTotal += 1;
        totalRoiPosChecks += 1;
        const res = verifyEvalRoi(frame, gtBox);
        if (res.present) {
          roiPass += 1;
          totalRoiPosPass += 1;
        }
      }
    } else {
      totalNegativeFrames += 1;
      totalNegativeFp += fpCount;
      for (const probe of negativeProbeRois) {
        roiTotal += 1;
        totalRoiNegChecks += 1;
        const res = verifyEvalRoi(frame, probe);
        if (!res.present) {
          roiPass += 1;
        } else {
          totalRoiNegFp += 1;
        }
      }
    }

    // Aggregate per-tag breakdown.
    const tags = Array.isArray(entry.tags) && entry.tags.length > 0 ? entry.tags : ["untagged"];
    for (const tag of tags) {
      let bucket = tagStats.get(tag);
      if (!bucket) {
        bucket = {
          tag,
          frames: 0,
          gtBoxes: 0,
          matched: 0,
          iouSum: 0,
          maxUndershootPct: 0,
          fp: 0,
        };
        tagStats.set(tag, bucket);
      }
      bucket.frames += 1;
      bucket.gtBoxes += gtBoxes.length;
      bucket.matched += matchedCount;
      bucket.iouSum += frameIouSum;
      if (frameMaxUndershoot !== null && frameMaxUndershoot > bucket.maxUndershootPct) {
        bucket.maxUndershootPct = frameMaxUndershoot;
      }
      bucket.fp += fpCount;
    }

    // Render annotated debug PNG:
    // Green = matched GT, Red (dashed) = missed GT, Cyan = matched prediction, Red (solid) = false positive.
    const debugPng = new PNG({ width: png.width, height: png.height });
    png.data.copy(debugPng.data);

    gtBoxes.forEach((box, gi) => {
      const isMatched = matchedGt.has(gi);
      if (isMatched) {
        drawRectOutline(debugPng.data, png.width, png.height, box, [34, 197, 94], 3, false);
      } else {
        drawRectOutline(debugPng.data, png.width, png.height, box, [239, 68, 68], 4, true);
      }
    });

    detections.forEach((det, pi) => {
      const isMatched = matchedPred.has(pi);
      if (isMatched) {
        drawRectOutline(debugPng.data, png.width, png.height, det.rect, [6, 182, 212], 2, false);
      } else {
        drawRectOutline(debugPng.data, png.width, png.height, det.rect, [239, 68, 68], 4, false);
      }
    });

    const outPath = path.resolve(debugDir, entry.file);
    fs.writeFileSync(outPath, PNG.sync.write(debugPng));

    frameRows.push({
      file: entry.file,
      kind: entry.kind,
      tags: (entry.tags || []).join(","),
      gt: gtBoxes.length,
      pred: detections.length,
      matched: matchedCount,
      fp: fpCount,
      meanIou: frameMeanIou,
      maxUndershoot: frameMaxUndershoot,
      roiStr: `${roiPass}/${roiTotal}`,
      detectMs,
      gtBoxes,
      detections,
      matches,
    });
  }

  // Print Per-Frame Metrics Table
  console.log("");
  console.log(
    `KibitzBlock CV Benchmark (${frameRows.length} frames, analysis max ${MAX_ANALYSIS_WIDTH}x${MAX_ANALYSIS_HEIGHT})`,
  );
  console.log("=".repeat(128));
  console.log(
    [
      padRight("Frame", 28),
      padRight("Kind", 8),
      padLeft("GT", 3),
      padLeft("Pred", 4),
      padLeft("Hit", 3),
      padLeft("FP", 3),
      padLeft("Mean IoU", 9),
      padLeft("VLeak%", 7),
      padLeft("ROI", 5),
      padLeft("Time(ms)", 9),
      "  Tags",
    ].join(" "),
  );
  console.log("-".repeat(128));

  for (const row of frameRows) {
    const iouText = row.meanIou === null ? "   n/a   " : padLeft(row.meanIou.toFixed(4), 9);
    const vLeakText =
      row.maxUndershoot === null ? "  n/a  " : padLeft(`${row.maxUndershoot.toFixed(2)}%`, 7);
    console.log(
      [
        padRight(row.file, 28),
        padRight(row.kind, 8),
        padLeft(row.gt, 3),
        padLeft(row.pred, 4),
        padLeft(row.matched, 3),
        padLeft(row.fp, 3),
        iouText,
        vLeakText,
        padLeft(row.roiStr, 5),
        padLeft(row.detectMs.toFixed(2), 9),
        `  ${row.tags}`,
      ].join(" "),
    );

    if (verbose || row.matched < row.gt || row.fp > 0) {
      for (const b of row.gtBoxes) {
        console.log(
          `    GT   x=${b.x.toFixed(4)} y=${b.y.toFixed(4)} w=${b.w.toFixed(4)} h=${b.h.toFixed(4)}`,
        );
      }
      for (const d of row.detections) {
        console.log(
          `    PRED x=${d.rect.x.toFixed(4)} y=${d.rect.y.toFixed(4)} w=${d.rect.w.toFixed(4)} h=${d.rect.h.toFixed(4)} conf=${d.confidence.toFixed(3)} side=${d.boardSide} kind=${d.kind}`,
        );
      }
    }
  }

  console.log("-".repeat(128));

  const avgMs = frameRows.length > 0 ? totalDetectMs / frameRows.length : 0;
  const meanMatchedIou = totalMatchedBoxes > 0 ? totalMatchedIouSum / totalMatchedBoxes : 0;
  const meanAllGtIou = totalGtBoxes > 0 ? totalAllGtIouSum / totalGtBoxes : 0;
  const meanUndershootPct = totalMatchedBoxes > 0 ? totalUndershootSum / totalMatchedBoxes : 0;

  console.log("");
  console.log("Summary");
  console.log(`  Positive frames:       ${totalPositiveFrames} (${totalGtBoxes} GT boxes)`);
  console.log(`  Negative frames:       ${totalNegativeFrames}`);
  console.log(
    `  Box recall (IoU>=0.5): ${totalMatchedBoxes}/${totalGtBoxes} (${formatPct(totalMatchedBoxes, totalGtBoxes)})`,
  );
  console.log(`  Mean IoU (matched):    ${meanMatchedIou.toFixed(4)}`);
  console.log(`  Mean IoU (all GT):     ${meanAllGtIou.toFixed(4)}`);
  console.log(
    `  Vertical undershoot:   mean ${meanUndershootPct.toFixed(2)}% (max ${maxUndershootPct.toFixed(2)}% on ${maxUndershootFrame || "n/a"})`,
  );
  console.log(`  False positives (neg): ${totalNegativeFp}`);
  console.log(`  False positives (pos): ${totalPositiveFp}`);
  console.log(
    `  ROI verify (pos):      ${totalRoiPosPass}/${totalRoiPosChecks} (${formatPct(totalRoiPosPass, totalRoiPosChecks)})`,
  );
  console.log(`  ROI verify FP (neg):   ${totalRoiNegFp}/${totalRoiNegChecks}`);
  console.log(
    `  Avg inference time:    ${avgMs.toFixed(2)} ms/frame (max ${maxDetectMs.toFixed(2)} ms)`,
  );
  console.log(`  Debug overlays:        ${debugDir}`);

  // Per-Tag Breakdown Table
  console.log("");
  console.log("Per-Tag Breakdown");
  console.log("-".repeat(82));
  console.log(
    [
      padRight("Tag", 18),
      padLeft("Frames", 6),
      padLeft("GT", 4),
      padLeft("Hit", 4),
      padLeft("Recall", 8),
      padLeft("Mean IoU", 10),
      padLeft("MaxVLeak", 9),
      padLeft("FP", 4),
    ].join(" "),
  );
  console.log("-".repeat(82));

  const sortedTags = [...tagStats.values()].sort((a, b) => a.tag.localeCompare(b.tag));
  for (const t of sortedTags) {
    const iouStr = t.gtBoxes > 0 ? (t.iouSum / t.gtBoxes).toFixed(4) : "n/a";
    const leakStr = t.gtBoxes > 0 ? `${t.maxUndershootPct.toFixed(2)}%` : "n/a";
    console.log(
      [
        padRight(t.tag, 18),
        padLeft(t.frames, 6),
        padLeft(t.gtBoxes, 4),
        padLeft(t.matched, 4),
        padLeft(formatPct(t.matched, t.gtBoxes), 8),
        padLeft(iouStr, 10),
        padLeft(leakStr, 9),
        padLeft(t.fp, 4),
      ].join(" "),
    );
  }
  console.log("");

  if (totalNegativeFp > 0) {
    console.error(`FAIL: ${totalNegativeFp} false positive(s) on negative frames.`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
