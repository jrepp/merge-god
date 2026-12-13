import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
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
  "--color-cyan",
  "--color-green",
  "--color-amber",
  "--color-red",
  "--gradient-brand",
  "--gradient-brand-soft",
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

  test("shared text colors maintain readable contrast on each dashboard and site surface", () => {
    const tokens = parseRootCssTokens(readFileSync(path.join(REPO_ROOT, "packages/dashboard-ui/src/index.css"), "utf8"));
    const luminance = (name: string) => {
      const color = tokens.get(`--color-${name}`);
      assert.ok(color && /^#[0-9a-f]{6}$/i.test(color), `Expected a hex color for ${name}`);
      const channel = (offset: number) => {
        const value = Number.parseInt(color.slice(offset, offset + 2), 16) / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
    };
    const inks = ["text", "text-muted", "text-subtle", "primary", "primary-bright", "green", "amber", "cyan", "red"];
    for (const surface of ["bg", "bg-elevated", "surface", "surface-2"]) {
      for (const ink of inks) {
        const contrast = (luminance(ink) + 0.05) / (luminance(surface) + 0.05);
        assert.ok(contrast >= 4.5, `${ink} on ${surface} has only ${contrast.toFixed(2)}:1 contrast`);
      }
    }
  });

  test("overtruss-web enforces the web design scales and checks every token prefix", () => {
    const cfg = JSON.parse(readFileSync(path.join(REPO_ROOT, "overtruss-web.json"), "utf8"));
    assert.deepEqual(cfg["font-sizes"], ["0.75rem", "0.875rem", "1rem", "1.125rem", "1.25rem", "1.5rem", "2rem", "2.5rem", "4rem"]);
    assert.deepEqual(cfg["font-weights"], [400, 500, 600, 700]);
    assert.equal(cfg["spacing-unit"], "0.25rem");
    assert.deepEqual(cfg["spacing-allow"], ["1px", "2px"]);
    assert.deepEqual(cfg["color-palette"], []);
    assert.deepEqual(cfg["border-radii"], ["0px", "4px", "8px", "12px", "18px", "999px", "50%"]);
    assert.deepEqual(cfg["grid-ratios"], [1, 2]);
    assert.equal(cfg["token-prefixes"], undefined);
    assert.deepEqual(cfg.exclude, ["site/dist", "site/.astro", "packages/dashboard-ui/dist"]);
  });

  test("dashboard utilities use named typography, token colors and grid spacing", () => {
    const files = walkFiles(path.join(REPO_ROOT, "packages/dashboard-ui/src"), new Set([".tsx"]));
    const offScale = [
      /\btext-\[(?!var\()/,
      /\bfont-(?:\[|thin\b|extralight\b|light\b|extrabold\b|black\b)/,
      /\b(?:bg|text|border|from|via|to)-\[(?:#|rgba?\(|hsla?\()/,
      /\b(?:rounded|grid-cols|grid-rows)-\[/,
      /\b(?:[pm][xytrbl]?|gap(?:-[xy])?|space-[xy])-(?:\[|[1-9]\d*\.\d+)/,
    ];
    for (const file of files) {
      const source = readFileSync(path.join(REPO_ROOT, file), "utf8");
      for (const pattern of offScale) {
        const match = source.match(pattern);
        assert.ok(!match, `${file} contains an off-scale utility: ${match?.[0]}`);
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
