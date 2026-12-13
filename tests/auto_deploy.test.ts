import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";

import { checkAndPullUpdates, getHeadSha, parseAutoDeployArgs, shouldRebuildDashboardUi } from "../auto_deploy";

describe("auto-deploy worker supervisor", () => {
  test("parseAutoDeployArgs parses config, workers, interval, branch, and flags", () => {
    const opts = parseAutoDeployArgs([
      "my-config.yaml",
      "--workers",
      "2",
      "--interval",
      "30",
      "--branch",
      "main",
      "--port",
      "4200",
      "--once",
      "--dry-run",
    ]);
    assert.equal(opts.configPath, "my-config.yaml");
    assert.equal(opts.workers, 2);
    assert.equal(opts.intervalSeconds, 30);
    assert.equal(opts.branch, "main");
    assert.equal(opts.port, 4200);
    assert.equal(opts.once, true);
    assert.equal(opts.dryRun, true);
  });

  test("shouldRebuildDashboardUi triggers on dashboard-ui or lockfile changes", () => {
    assert.equal(shouldRebuildDashboardUi(["packages/dashboard-ui/src/App.tsx"]), true);
    assert.equal(shouldRebuildDashboardUi(["package-lock.json"]), true);
    assert.equal(shouldRebuildDashboardUi(["pr-loop.ts", "coordination.ts"]), false);
  });

  test("checkAndPullUpdates detects when main was fast-forwarded externally since deployedSha", () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "mg-autodeploy-"));
    const remoteDir = path.join(tmp, "remote.git");
    const workDir = path.join(tmp, "work");
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    try {
      git(tmp, "init", "--bare", remoteDir);
      git(tmp, "clone", remoteDir, workDir);
      git(workDir, "config", "user.email", "test@example.com");
      git(workDir, "config", "user.name", "Test");
      git(workDir, "checkout", "-b", "main");
      writeFileSync(path.join(workDir, "a.txt"), "v1\n");
      git(workDir, "add", "a.txt");
      git(workDir, "commit", "-m", "v1");
      git(workDir, "push", "-u", "origin", "main");
      const sha1 = getHeadSha({ repoRoot: workDir, dryRun: false });
      assert.ok(sha1);

      writeFileSync(path.join(workDir, "a.txt"), "v2\n");
      git(workDir, "add", "a.txt");
      git(workDir, "commit", "-m", "v2");
      git(workDir, "push", "origin", "main");
      const sha2 = getHeadSha({ repoRoot: workDir, dryRun: false });
      assert.ok(sha2 && sha2 !== sha1);

      const opts = parseAutoDeployArgs(["--branch", "main", "--dry-run"], workDir);
      // Local HEAD already equals origin/main, but deployedSha is still sha1
      const drift = checkAndPullUpdates(opts, sha1);
      assert.equal(drift.updated, true);
      assert.equal(drift.fromSha, sha1);
      assert.equal(drift.toSha, sha2);

      // Once deployedSha catches up to sha2, no update is triggered
      const steady = checkAndPullUpdates(opts, sha2);
      assert.equal(steady.updated, false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
