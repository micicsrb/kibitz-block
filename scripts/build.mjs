/**
 * KibitzBlock dual-target MV3 build script (dist/chrome & dist/firefox).
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, "..");

const ICON_SIZES = [16, 32, 48, 128];
const baseManifestPath = resolve(rootDir, "manifests", "manifest.base.json");
const baseManifest = JSON.parse(readFileSync(baseManifestPath, "utf8"));

const TARGETS = [
  {
    name: "chrome",
    outDir: resolve(rootDir, "dist", "chrome"),
    esbuildTarget: "chrome116",
    manifestPatch: {
      minimum_chrome_version: "116",
      background: {
        service_worker: "background.js",
        type: "module",
      },
    },
  },
  {
    name: "firefox",
    outDir: resolve(rootDir, "dist", "firefox"),
    esbuildTarget: "firefox140",
    manifestPatch: {
      background: {
        scripts: ["background.js"],
        type: "module",
      },
      browser_specific_settings: {
        gecko: {
          id: "kibitz-block@micicsrb.github.io",
          strict_min_version: "140.0",
          data_collection_permissions: {
            required: ["none"],
          },
        },
      },
    },
  },
];

function copyStaticAssets(outDir) {
  const iconsDest = resolve(outDir, "icons");
  const popupDest = resolve(outDir, "popup");
  const optionsDest = resolve(outDir, "options");
  mkdirSync(iconsDest, { recursive: true });
  mkdirSync(popupDest, { recursive: true });
  mkdirSync(optionsDest, { recursive: true });

  for (const size of ICON_SIZES) {
    const src = resolve(rootDir, "assets", "icons", `icon-${size}.png`);
    if (!existsSync(src)) {
      throw new Error(
        `Missing static icon asset: ${src}. Ensure assets/icons/icon-{16,32,48,128}.png exist.`,
      );
    }
    copyFileSync(src, resolve(iconsDest, `icon-${size}.png`));
  }

  copyFileSync(
    resolve(rootDir, "src", "ui", "popup", "popup.html"),
    resolve(popupDest, "popup.html"),
  );
  copyFileSync(
    resolve(rootDir, "src", "ui", "popup", "popup.css"),
    resolve(popupDest, "popup.css"),
  );

  copyFileSync(
    resolve(rootDir, "src", "ui", "options", "options.html"),
    resolve(optionsDest, "options.html"),
  );
  copyFileSync(
    resolve(rootDir, "src", "ui", "options", "options.css"),
    resolve(optionsDest, "options.css"),
  );
}

async function buildTarget(target) {
  rmSync(target.outDir, { recursive: true, force: true });
  mkdirSync(target.outDir, { recursive: true });

  const common = {
    bundle: true,
    minify: false,
    sourcemap: false,
    platform: "browser",
    target: target.esbuildTarget,
    legalComments: "none",
    define: {
      __KB_TARGET__: JSON.stringify(target.name),
    },
  };

  await Promise.all([
    build({
      ...common,
      entryPoints: [resolve(rootDir, "src", "entry", "background.ts")],
      outfile: resolve(target.outDir, "background.js"),
      format: "esm",
    }),
    build({
      ...common,
      entryPoints: [resolve(rootDir, "src", "entry", "content-main.ts")],
      outfile: resolve(target.outDir, "content-main.js"),
      format: "iife",
    }),
    build({
      ...common,
      entryPoints: [resolve(rootDir, "src", "entry", "content-embed.ts")],
      outfile: resolve(target.outDir, "content-embed.js"),
      format: "iife",
    }),
    build({
      ...common,
      entryPoints: [resolve(rootDir, "src", "entry", "popup.ts")],
      outfile: resolve(target.outDir, "popup", "popup.js"),
      format: "iife",
    }),
    build({
      ...common,
      entryPoints: [resolve(rootDir, "src", "entry", "options.ts")],
      outfile: resolve(target.outDir, "options", "options.js"),
      format: "iife",
    }),
  ]);

  copyStaticAssets(target.outDir);

  const mergedManifest = {
    ...baseManifest,
    ...target.manifestPatch,
  };
  writeFileSync(
    resolve(target.outDir, "manifest.json"),
    `${JSON.stringify(mergedManifest, null, 2)}\n`,
    "utf8",
  );

  console.log(`Built ${target.name} bundle -> ${target.outDir}`);
}

for (const target of TARGETS) {
  await buildTarget(target);
}
