import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";

import { classifyDiagnosticError, diagnoseFleet, trackedDirtyFiles } from "../diagnose";
import { RepoMonitor } from "../dashboard_runtime";
import {
  resolveGitHubApiBaseUrl,
  resolveGitHubGraphqlBaseUrl,
} from "../packages/github-sync/src/forge/github";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function makeGitRepo(dir: string, dirty = false): string {
  execFileSync("git", ["init", "--quiet"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  writeFileSync(path.join(dir, "README.md"), "hello\n");
  execFileSync("git", ["add", "README.md"], { cwd: dir });
  execFileSync("git", ["commit", "-m", "init", "--quiet"], { cwd: dir });
  if (dirty) {
    writeFileSync(path.join(dir, "README.md"), "dirty change\n");
  }
  return dir;
}

describe("PRD-013 admin remediation journey & platform regression checks", () => {
  test("github.ts GraphQL PR_FIELDS selects commits { totalCount } instead of bare commits", () => {
    const src = readFileSync(
      path.join(REPO_ROOT, "packages", "github-sync", "src", "forge", "github.ts"),
      "utf8",
    );
    assert.match(src, /commits\s*\{\s*totalCount\s*\}/);
    assert.doesNotMatch(src, /^\s+commits\s*$/m);
  });

  test("GitHub Enterprise hosts resolve /api/v3 for REST and /api for GraphQL", () => {
    assert.equal(resolveGitHubApiBaseUrl("github.com"), "https://api.github.com");
    assert.equal(resolveGitHubGraphqlBaseUrl("github.com"), undefined);
    assert.equal(resolveGitHubApiBaseUrl("ghe.example.com"), "https://ghe.example.com/api/v3");
    assert.equal(resolveGitHubGraphqlBaseUrl("ghe.example.com"), "https://ghe.example.com/api");
  });

  test("classifyDiagnosticError separates platform, operator_env, and target_repo faults", () => {
    assert.deepEqual(
      classifyDiagnosticError("graphql: Field must have selections (field 'commits')"),
      { category: "platform", ownership: "merge_god_platform" },
    );
    assert.deepEqual(
      classifyDiagnosticError("Tracked worktree changes would make queue synchronization unsafe."),
      { category: "dirty_worktree", ownership: "target_repo" },
    );
    assert.deepEqual(
      classifyDiagnosticError("401 Bad credentials"),
      { category: "auth", ownership: "operator_env" },
    );
    assert.deepEqual(
      classifyDiagnosticError("Command timed out: git fetch origin --prune"),
      { category: "git", ownership: "target_repo" },
    );
  });

  test("trackedDirtyFiles ignores untracked ?? entries and keeps tracked modifications", () => {
    const output = " M src/app.ts\n?? untracked.txt\nA  added.ts\n";
    assert.deepEqual(trackedDirtyFiles(output), ["M src/app.ts", "A  added.ts"]);
  });

  test("diagnoseFleet classifies clean, dirty, and live-faulted repos and redacts --bundle output", () => {
    const root = mkdtempSync(path.join(tmpdir(), "mg-diag-"));
    try {
      const cleanDir = makeGitRepo(mkdtempSync(path.join(root, "clean-")), false);
      const dirtyDir = makeGitRepo(mkdtempSync(path.join(root, "dirty-")), true);
      const configPath = path.join(root, "config.yaml");
      writeFileSync(
        configPath,
        [
          "repos:",
          `  - name: org/clean-repo`,
          `    path: ${cleanDir}`,
          `    enabled: true`,
          `  - name: org/dirty-repo`,
          `    path: ${dirtyDir}`,
          `    enabled: true`,
        ].join("\n") + "\n",
      );

      const report = diagnoseFleet({
        configPath,
        dbPath: path.join(root, "missing.db"),
      });
      assert.equal(report.summary.total, 2);
      assert.equal(report.summary.healthy, 1);
      assert.equal(report.summary.failing, 1);
      assert.equal(report.summary.by_category["dirty_worktree"], 1);
      const dirtyDiag = report.repos.find((r) => r.name === "org/dirty-repo");
      assert.equal(dirtyDiag?.ownership, "target_repo");
      assert.deepEqual(dirtyDiag?.dirty_files, ["M README.md"]);

      const bundle = diagnoseFleet({
        configPath,
        dbPath: path.join(root, "missing.db"),
        bundle: true,
        liveHints: {
          "org/clean-repo": {
            state_load_error: "graphql: Field must have selections (field 'commits')",
          },
        },
      });
      assert.equal(bundle.bundle_redacted, true);
      assert.equal(bundle.config_path, "<config.yaml>");
      assert.equal(bundle.repos[0]?.path, "<repo:org/clean-repo>");
      assert.equal(bundle.repos[0]?.ownership, "merge_god_platform");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("RepoMonitor surfaces validation_error and sync_repo error details", () => {
    const monitor = new RepoMonitor({
      repoConfig: { name: "org/dirty", path: "/tmp/dirty", enabled: true },
      scriptPath: "/tmp/pr-loop.ts",
    });
    monitor.processEvent({
      event: "validation_error",
      data: {
        error: "Tracked worktree changes would make queue synchronization unsafe.",
        changes: [" M file.ts"],
        hint: "Stash changes",
      },
    });
    assert.match(monitor.status, /^error: Tracked worktree changes/);
    assert.ok(monitor.logs.toArray().some((l) => l.includes("Dirty files (1)")));

    monitor.processEvent({
      event: "sync_repo",
      data: { action: "error", step: "checkout", stderr: "would be overwritten by checkout" },
    });
    assert.match(monitor.current_action ?? "", /Sync error \(checkout\)/);
  });

  test("CLI diagnose --json, status --json, and exit code 2 on missing config", () => {
    const missing = spawnSync(
      process.execPath,
      ["--import", "tsx", path.join(REPO_ROOT, "merge-god.ts"), "--config", "/tmp/no-such-mg-config.yaml", "diagnose", "--json"],
      { encoding: "utf8" },
    );
    assert.equal(missing.status, 2);
    const parsedMissing = JSON.parse(missing.stdout) as { ok: boolean; error: string };
    assert.equal(parsedMissing.ok, false);

    const statusRes = spawnSync(
      process.execPath,
      ["--import", "tsx", path.join(REPO_ROOT, "merge-god.ts"), "--config", "/tmp/no-such-mg-config.yaml", "status", "--json"],
      { encoding: "utf8" },
    );
    assert.equal(statusRes.status, 0);
    const parsedStatus = JSON.parse(statusRes.stdout) as { config: { exists: boolean } };
    assert.equal(parsedStatus.config.exists, false);
  });
});
