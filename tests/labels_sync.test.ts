import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";

import { loadCanonicalLabels, syncLabelsAcrossFleet } from "../labels_sync";
import { parseOperatorConfig } from "../schemas/config";

function hexToRgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function luminance([r, g, b]: [number, number, number]): number {
  const a = [r, g, b].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * a[0]! + 0.7152 * a[1]! + 0.0722 * a[2]!;
}

function contrastRatio(c1: [number, number, number], c2: [number, number, number]): number {
  const l1 = luminance(c1);
  const l2 = luminance(c2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe("canonical WCAG label palette, sync, and auto_triage_limit", () => {
  test("every label in schemas/labels.json achieves >= 4.5:1 WCAG AA contrast in GitHub Light and Dark modes", () => {
    const labels = loadCanonicalLabels();
    assert.equal(labels.length, 33);

    for (const label of labels) {
      const bg = hexToRgb(label.color);
      const perceived = (bg[0] * 0.299 + bg[1] * 0.587 + bg[2] * 0.114) / 255;
      const lightFg: [number, number, number] = perceived > 0.54 ? [31, 35, 40] : [255, 255, 255];
      const lightRatio = contrastRatio(bg, lightFg);
      assert.ok(
        lightRatio >= 4.5,
        `Label ${label.name} (#${label.color}) failed Light mode AA contrast: ${lightRatio.toFixed(2)}:1`,
      );

      const darkPillBg: [number, number, number] = [
        bg[0] * 0.2 + 13 * 0.8,
        bg[1] * 0.2 + 17 * 0.8,
        bg[2] * 0.2 + 23 * 0.8,
      ];
      const lift = luminance(bg) < 0.18 ? 0.58 : luminance(bg) < 0.35 ? 0.44 : 0.25;
      const darkFg: [number, number, number] = [
        bg[0] + (255 - bg[0]) * lift,
        bg[1] + (255 - bg[1]) * lift,
        bg[2] + (255 - bg[2]) * lift,
      ];
      const darkRatio = contrastRatio(darkFg, darkPillBg);
      assert.ok(
        darkRatio >= 4.5,
        `Label ${label.name} (#${label.color}) failed Dark mode AA contrast: ${darkRatio.toFixed(2)}:1`,
      );
    }
  });

  test("syncLabelsAcrossFleet dry-run plans the full catalog per configured repo", () => {
    const root = mkdtempSync(path.join(tmpdir(), "mg-lbl-sync-"));
    const repoDir = path.join(root, "repo-a");
    mkdirSync(repoDir, { recursive: true });
    const cfgPath = path.join(root, "config.yaml");
    writeFileSync(cfgPath, `auto_triage_limit: 2\nrepos:\n  - name: org/repo-a\n    path: ${repoDir}\n    enabled: true\n`);
    try {
      const report = syncLabelsAcrossFleet({ configPath: cfgPath, dryRun: true });
      assert.equal(report.dry_run, true);
      assert.equal(report.repos_total, 1);
      assert.equal(report.total_synced, 33);
      assert.equal(report.total_failed, 0);

      const cfg = parseOperatorConfig({ auto_triage_limit: 2, repos: [{ name: "org/a", path: repoDir, auto_triage_limit: 3 }] });
      assert.equal(cfg.auto_triage_limit, 2);
      assert.equal(cfg.repos[0]?.auto_triage_limit, 3);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
