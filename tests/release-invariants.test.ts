/**
 * Release & store-readiness invariant tests:
 * - Centralized external links have zero placeholders
 * - Zero runtime dependencies & version parity between package.json and manifest.base.json
 * - Minimal permissions & strict host scope
 * - Zero em-dashes in UI markup, manifests, and public docs
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EXTERNAL_LINKS } from "../src/config/links.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, "..");

describe("release & store-readiness invariants", () => {
  it("wires real HTTPS URLs (or explicit null) in EXTERNAL_LINKS with zero placeholders", () => {
    for (const [key, value] of Object.entries(EXTERNAL_LINKS)) {
      if (value === null) continue;
      expect(value, `EXTERNAL_LINKS.${key}`).toMatch(/^https:\/\//);
      expect(value.toLowerCase(), `EXTERNAL_LINKS.${key}`).not.toContain("placeholder");
      expect(value.toLowerCase(), `EXTERNAL_LINKS.${key}`).not.toContain("example.com");
    }

    expect(EXTERNAL_LINKS.githubRepo).toBe("https://github.com/micicsrb/kibitz-block");
    expect(EXTERNAL_LINKS.issues).toBe("https://github.com/micicsrb/kibitz-block/issues");
    expect(EXTERNAL_LINKS.privacyPolicy).toBe(
      "https://github.com/micicsrb/kibitz-block/blob/main/PRIVACY.md",
    );
    expect(EXTERNAL_LINKS.kofi).toBe("https://ko-fi.com/micicsrb");
    expect(EXTERNAL_LINKS.githubSponsors).toBeNull();
  });

  it("keeps zero runtime dependencies and matching 1.0.1 version across manifests", () => {
    const pkg = JSON.parse(readFileSync(resolve(rootDir, "package.json"), "utf8")) as {
      version: string;
      dependencies?: Record<string, string>;
    };
    const lock = JSON.parse(readFileSync(resolve(rootDir, "package-lock.json"), "utf8")) as {
      version: string;
      packages?: { ""?: { version?: string } };
    };
    const baseManifest = JSON.parse(
      readFileSync(resolve(rootDir, "manifests", "manifest.base.json"), "utf8"),
    ) as {
      version: string;
      description: string;
      permissions: string[];
      host_permissions: string[];
    };

    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.version).toBe("1.0.1");
    expect(lock.version).toBe(pkg.version);
    expect(lock.packages?.[""]?.version).toBe(pkg.version);
    expect(baseManifest.version).toBe(pkg.version);
    expect(baseManifest.description.length).toBeLessThanOrEqual(132);
    expect(baseManifest.permissions).toEqual(["storage"]);

    for (const host of baseManifest.host_permissions) {
      expect(host).not.toContain("<all_urls>");
      expect(host).not.toContain("*://*/*");
      expect(host).not.toContain("clips.twitch.tv");
    }
  });

  it("keeps public docs, manifests, and UI markup free of em-dashes and placeholder URLs", () => {
    const filesToCheck = [
      "manifests/manifest.base.json",
      "src/ui/popup/popup.html",
      "src/ui/options/options.html",
      "README.md",
      "PRIVACY.md",
      "CONTRIBUTING.md",
      "docs/STORE_LISTING.md",
      ".github/FUNDING.yml",
    ];

    for (const rel of filesToCheck) {
      const content = readFileSync(resolve(rootDir, rel), "utf8");
      expect(content, `${rel} contains em-dash`).not.toContain("\u2014");
      expect(content.toLowerCase(), `${rel} contains placeholder URL`).not.toContain(
        "kibitzblock-placeholder",
      );
      expect(content.toLowerCase(), `${rel} contains example.com`).not.toContain("example.com");
    }
  });
});
