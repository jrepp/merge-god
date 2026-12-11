import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function parseRootCssTokens(cssText: string): Map<string, string> {
  const tokens = new Map<string, string>();
  const rootMatch = cssText.match(/:root\s*\{([\s\S]*?)\}/);
  if (!rootMatch?.[1]) return tokens;
  const declRe = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  let m: RegExpExecArray | null;
  while ((m = declRe.exec(rootMatch[1])) !== null) {
    tokens.set(m[1]!, m[2]!.trim());
  }
  return tokens;
}

const CANONICAL_MERGE_GOD_TOKENS = [
  "--color-bg",
  "--color-bg-elevated",
  "--color-surface",
  "--color-surface-2",
  "--color-border",
  "--color-border-subtle",
  "--color-text",
  "--color-text-muted",
  "--color-text-subtle",
  "--color-primary",
  "--color-primary-bright",
  "--color-primary-dim",
  "--gradient-brand",
  "--font-sans",
  "--font-mono",
  "--radius-sm",
  "--radius",
  "--radius-lg",
  "--radius-pill",
] as const;

interface RestrictedNamedImportPolicy {
  files: string[];
  except: string[];
  module: string;
  name: string;
  reason: string;
}

function walkFiles(dir: string, exts: Set<string>, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, exts, out);
    } else if (exts.has(path.extname(entry.name))) {
      out.push(path.relative(REPO_ROOT, full).replace(/\\/g, "/"));
    }
  }
  return out;
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\{([^}]+)\}/g, (_m, inner: string) => `(${inner.split(",").join("|")})`)
    .replace(/\*\*\//g, "(?:.*/)?")
    .replace(/\*/g, "[^/]*");
  return new RegExp(`^${escaped}$`);
}

describe("overtruss-web & TypeScript architecture controls", () => {
  test("site and dashboard UI share identical canonical merge-god design tokens", () => {
    const siteCss = readFileSync(path.join(REPO_ROOT, "site", "src", "styles", "global.css"), "utf8");
    const uiCss = readFileSync(path.join(REPO_ROOT, "packages", "dashboard-ui", "src", "index.css"), "utf8");

    const siteTokens = parseRootCssTokens(siteCss);
    const uiTokens = parseRootCssTokens(uiCss);

    for (const token of CANONICAL_MERGE_GOD_TOKENS) {
      const siteVal = siteTokens.get(token);
      const uiVal = uiTokens.get(token);
      assert.ok(siteVal, `site/src/styles/global.css is missing canonical token ${token}`);
      assert.ok(uiVal, `packages/dashboard-ui/src/index.css is missing canonical token ${token}`);
      assert.equal(uiVal, siteVal, `Design token ${token} drifted between site and dashboard UI`);
    }
  });

  test("overtruss-web.json declares merge-god type scale, weights, and token prefixes", () => {
    const raw = readFileSync(path.join(REPO_ROOT, "overtruss-web.json"), "utf8");
    const cfg = JSON.parse(raw) as {
      "font-sizes": string[];
      "font-weights": number[];
      "token-prefixes": string[];
      exclude: string[];
    };
    assert.ok(Array.isArray(cfg["font-sizes"]) && cfg["font-sizes"].length > 0);
    assert.ok(Array.isArray(cfg["font-weights"]) && cfg["font-weights"].includes(400));
    assert.ok(Array.isArray(cfg["token-prefixes"]) && cfg["token-prefixes"].includes("--color-"));
    assert.ok(cfg.exclude.includes("site/dist"));
    assert.ok(cfg.exclude.includes("packages/dashboard-ui/dist"));

    // Run native overtruss-web binary when installed on PATH
    const probe = spawnSync("overtruss-web", ["version"], { encoding: "utf8" });
    if (probe.status === 0) {
      for (const code of [
        "css.design.type-scale",
        "css.design.type-weight-set",
        "css.design.tokens-defined",
      ]) {
        const res = spawnSync("overtruss-web", ["check", code, REPO_ROOT], { encoding: "utf8" });
        assert.equal(
          res.status,
          0,
          `overtruss-web check ${code} failed:\n${res.stdout}\n${res.stderr}`,
        );
      }
    }
  });

  test("TypeScript restricted-named-import policies in truss/typescript/ are enforced", () => {
    const policyDir = path.join(REPO_ROOT, "truss", "typescript");
    const policyFiles = readdirSync(policyDir).filter((f) => f.endsWith(".json")).sort();
    assert.ok(policyFiles.length >= 3, "Expected at least 3 TypeScript architecture policies");

    const allTsFiles = walkFiles(REPO_ROOT, new Set([".ts", ".tsx"]));

    for (const policyFile of policyFiles) {
      const policy = JSON.parse(
        readFileSync(path.join(policyDir, policyFile), "utf8"),
      ) as RestrictedNamedImportPolicy;
      const includeRes = policy.files.map(globToRegExp);
      const exceptRes = policy.except.map(globToRegExp);
      const importPattern = new RegExp(
        `import\\s+(?:type\\s+)?\\{[^}]*\\b${policy.name}\\b[^}]*\\}\\s+from\\s+["']${policy.module}["']`,
      );

      const violations: string[] = [];
      for (const relPath of allTsFiles) {
        if (!includeRes.some((re) => re.test(relPath))) continue;
        if (exceptRes.some((re) => re.test(relPath))) continue;
        const source = readFileSync(path.join(REPO_ROOT, relPath), "utf8");
        if (importPattern.test(source)) {
          violations.push(`${relPath}: restricted import { ${policy.name} } from "${policy.module}" (${policy.reason})`);
        }
      }

      assert.deepEqual(
        violations,
        [],
        `Policy truss/typescript/${policyFile} failed:\n${violations.join("\n")}`,
      );
    }
  });
});
