import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";

import {
  classifyDownstreamFailureSignals,
  DEFAULT_MERGE_POLICY_RULES,
  deriveExternalCommandments,
  externalCommandmentsPath,
  loadOrDeriveExternalCommandments,
  reviseExternalCommandments,
} from "../external_commandments";
import { getMergeRules } from "../pr-loop";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

describe("external commandments derivation and downstream failure revision", () => {
  test("derives default merge policies for an external repo with zero local rules", () => {
    const root = mkdtempSync(path.join(tmpdir(), "mg-ext-empty-"));
    try {
      const doc = deriveExternalCommandments({ repoName: "external/clean-repo", repoPath: root });
      assert.equal(doc.repo, "external/clean-repo");
      assert.equal(doc.source, "derived");
      assert.equal(doc.revision, 1);
      assert.deepEqual(doc.derived_from, ["merge-god:default-merge-policy"]);
      assert.equal(doc.rules.length, DEFAULT_MERGE_POLICY_RULES.length);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("distills compact bounded commandments from huge AGENTS.md and detects build/test commands", () => {
    const root = mkdtempSync(path.join(tmpdir(), "mg-ext-rich-"));
    try {
      // Simulate a 40KB AGENTS.md with imperative rules + filler
      const filler = "Background architecture prose that should not bloat the prompt. ".repeat(650);
      writeFileSync(
        path.join(root, "AGENTS.md"),
        [
          "# AGENTS",
          "- Always run npm run typecheck and unit tests before pushing.",
          "- Never commit hardcoded tokens or environment-specific hostnames.",
          "- Require strict TypeScript without suppressing type errors.",
          filler,
        ].join("\n"),
      );
      writeFileSync(
        path.join(root, "package.json"),
        JSON.stringify({ name: "sample", scripts: { typecheck: "tsc --noEmit", test: "node --test", lint: "eslint ." } }),
      );
      writeFileSync(path.join(root, "go.mod"), "module example.com/sample\n");

      const doc = deriveExternalCommandments({ repoName: "external/polyglot", repoPath: root });
      assert.ok(doc.derived_from.includes("AGENTS.md"));
      assert.ok(doc.ecosystems.includes("node"));
      assert.ok(doc.ecosystems.includes("go"));
      assert.ok(doc.verification_commands.includes("npm run typecheck"));
      assert.ok(doc.verification_commands.includes("go test ./..."));
      assert.ok(doc.rules.some((r) => r.includes("Always run npm run typecheck")));
      assert.ok(JSON.stringify(doc).length < 4096);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("revises external commandments from downstream failures with deduplication and provenance", () => {
    const root = mkdtempSync(path.join(tmpdir(), "mg-ext-revise-"));
    const cmdDir = path.join(root, "commandments");
    const repoDir = path.join(root, "repo");
    mkdirSync(repoDir, { recursive: true });
    try {
      const filePath = externalCommandmentsPath("external/service", cmdDir);
      const first = reviseExternalCommandments({
        filePath,
        repoName: "external/service",
        repoPath: repoDir,
        failureSignals: [
          { kind: "lint_failure", check_name: "golangci-lint", summary: "unused error return in pkg/api", pr_number: 42 },
          { kind: "security_finding", summary: "missing path confinement check", pr_number: 42 },
        ],
      });
      assert.equal(first.changed, true);
      assert.equal(first.doc.source, "revised");
      assert.equal(first.doc.revision, 2);
      assert.equal(first.added_rules.length, 2);
      assert.equal(existsSync(filePath), true);
      assert.ok(first.doc.rules[0]?.includes("golangci-lint"));

      // Re-applying identical failure signal is a no-op (deduplicated)
      const second = reviseExternalCommandments({
        filePath,
        repoName: "external/service",
        repoPath: repoDir,
        failureSignals: [
          { kind: "lint_failure", check_name: "golangci-lint", summary: "unused error return in pkg/api", pr_number: 43 },
        ],
      });
      assert.equal(second.changed, false);
      assert.equal(second.doc.revision, 2);

      // getMergeRules falls back to external commandments when repo lacks commandments.yaml
      const promptRules = getMergeRules(repoDir, undefined, {
        repoName: "external/service",
        commandmentsDir: cmdDir,
      });
      assert.match(promptRules, /external commandments, rev 2/);
      assert.match(promptRules, /golangci-lint/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("CLI merge-god commandments derive and revise work end-to-end", () => {
    const root = mkdtempSync(path.join(tmpdir(), "mg-ext-cli-"));
    const repoDir = path.join(root, "ext-repo");
    const cmdDir = path.join(root, "ext-commandments");
    mkdirSync(repoDir, { recursive: true });
    const cfgPath = path.join(root, "config.yaml");
    writeFileSync(
      cfgPath,
      `commandments_dir: ${cmdDir}\nrepos:\n  - name: external/demo\n    path: ${repoDir}\n    enabled: true\n`,
    );
    try {
      const deriveRes = spawnSync(
        process.execPath,
        ["--import", "tsx", path.join(REPO_ROOT, "merge-god.ts"), "--config", cfgPath, "commandments", "derive", "--json"],
        { encoding: "utf8" },
      );
      assert.equal(deriveRes.status, 0, deriveRes.stderr);
      const derived = JSON.parse(deriveRes.stdout) as { repos: Array<{ repo: string; created: boolean; revision: number }> };
      assert.equal(derived.repos[0]?.repo, "external/demo");
      assert.equal(derived.repos[0]?.created, true);
      assert.equal(derived.repos[0]?.revision, 1);

      const reviseRes = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          path.join(REPO_ROOT, "merge-god.ts"),
          "--config",
          cfgPath,
          "commandments",
          "revise",
          "--repo",
          "external/demo",
          "--kind",
          "test_failure",
          "--check",
          "vitest",
          "--summary",
          "snapshot mismatch in DataTable",
          "--json",
        ],
        { encoding: "utf8" },
      );
      assert.equal(reviseRes.status, 0, reviseRes.stderr);
      const revised = JSON.parse(reviseRes.stdout) as { changed: boolean; doc: { revision: number } };
      assert.equal(revised.changed, true);
      assert.equal(revised.doc.revision, 2);

      // Verify loadOrDeriveExternalCommandments sees rev 2
      const reloaded = loadOrDeriveExternalCommandments({
        repoName: "external/demo",
        repoPath: repoDir,
        commandmentsDir: cmdDir,
      });
      assert.equal(reloaded.created, false);
      assert.equal(reloaded.doc.revision, 2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("classifyDownstreamFailureSignals maps CI checks and failure text into typed signals", () => {
    const fromChecks = classifyDownstreamFailureSignals({
      prNumber: 99,
      failedChecks: [
        { name: "pr-checks / Cancelled Job", conclusion: "CANCELLED" },
        { name: "pr-checks / Skipped Job", conclusion: "SKIPPED" },
        { name: "golangci-lint", conclusion: "failure" },
        { name: "unit-tests / vitest", conclusion: "failure" },
        { name: "codeql-security", conclusion: "failure" },
      ],
    });
    assert.deepEqual(
      fromChecks.map((s) => s.kind),
      ["lint_failure", "test_failure", "security_finding"],
    );

    const fromReason = classifyDownstreamFailureSignals({
      prNumber: 100,
      failureReason: "Merge conflict detected in src/router.ts",
    });
    assert.equal(fromReason.length, 1);
    assert.equal(fromReason[0]?.kind, "conflict_failure");
  });
});
