/**
 * Architectural boundary test: enforces ZERO browser/DOM/WebExt references inside src/core/.
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, "..");
const coreDir = resolve(rootDir, "src", "core");

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = resolve(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      out.push(...listTsFiles(full));
    } else if (entry.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

const FORBIDDEN_GLOBALS = new Set([
  "chrome",
  "browser",
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLVideoElement",
  "HTMLCanvasElement",
  "OffscreenCanvas",
  "CanvasRenderingContext2D",
  "ImageData",
  "ResizeObserver",
  "MutationObserver",
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "sendBeacon",
  "eval",
]);

const FORBIDDEN_SPECIFIER_RE = /^(?:node:|fs$|path$|http$|https$|os$|child_process$|url$|crypto$)|(?:^|\/)(?:platforms|ui|entry|config)(?:\/|$)/;

function checkAstPurity(filePath: string, sourceText: string): string[] {
  const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.ES2022, true);
  const violations: string[] = [];

  function visit(node: ts.Node): void {
    // 1. Check static import/export module specifiers
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const spec = node.moduleSpecifier.text;
      if (FORBIDDEN_SPECIFIER_RE.test(spec)) {
        violations.push(`forbidden import/export "${spec}"`);
      }
    }

    // 2. Check dynamic import("...")
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      const spec = node.arguments[0].text;
      if (FORBIDDEN_SPECIFIER_RE.test(spec)) {
        violations.push(`forbidden dynamic import "${spec}"`);
      }
    }

    // 3. Check `new Function(...)`
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "Function"
    ) {
      violations.push('forbidden "new Function" expression');
    }

    // 4. Check identifier references to forbidden globals / DOM types
    if (ts.isIdentifier(node) && FORBIDDEN_GLOBALS.has(node.text)) {
      const parent = node.parent;
      const isPropertyName =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isPropertySignature(parent) && parent.name === node) ||
        (ts.isMethodDeclaration(parent) && parent.name === node);

      if (!isPropertyName) {
        const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        violations.push(`forbidden identifier "${node.text}" at line ${line + 1}`);
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return violations;
}

describe("src/core/ purity invariant", () => {
  const files = listTsFiles(coreDir);

  it("scans all pure core modules", () => {
    expect(files.length).toBeGreaterThanOrEqual(6);
  });

  for (const file of files) {
    const rel = relative(rootDir, file).replace(/\\/g, "/");

    it(`${rel} has zero browser/DOM/WebExt globals or upward imports`, () => {
      const raw = readFileSync(file, "utf8");
      const violations = checkAstPurity(rel, raw);
      expect(violations, `${rel} purity violations: ${violations.join(", ")}`).toEqual([]);
    });
  }
});
