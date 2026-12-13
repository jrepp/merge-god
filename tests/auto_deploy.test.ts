import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";

import {
  checkAndPullUpdates,
  drainWorkersBeforeRestart,
  getHeadSha,
  parseAutoDeployArgs,
  shouldRebuildDashboardUi,
} from "../auto_deploy";

describe("auto-deploy worker supervisor", () => {
  test("parseAutoDeployArgs parses config, workers, interval, branch, and flags", () => {
    const opts = parseAutoDeployArgs([
      "my-config.yaml",
      "--workers",
      "2",
      "--interval",
      "30",
      "--drain-timeout",
      "900",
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
    assert.equal(opts.drainTimeoutSeconds, 900);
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

  test("drainWorkersBeforeRestart parks workers and waits until active runs reach zero", async () => {
    let parkedReason: string | null = null;
    const activeSequence = [2, 1, 0];
    let activeCalls = 0;
    const server = http.createServer((req, res) => {
      if (req.method === "POST" && req.url === "/api/workers/park") {
        let body = "";
        req.on("data", (c) => {
          body += c;
        });
        req.on("end", () => {
          const parsed = JSON.parse(body || "{}") as { reason?: string };
          parkedReason = parsed.reason ?? null;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, state: "parked" }));
        });
        return;
      }
      if (req.method === "GET" && req.url === "/api/active") {
        const count = activeSequence[Math.min(activeCalls++, activeSequence.length - 1)] ?? 0;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ runs: Array.from({ length: count }, (_, i) => ({ id: i })) }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const progressCounts: number[] = [];
    try {
      const result = await drainWorkersBeforeRestart({
        baseUrl: `http://127.0.0.1:${port}`,
        reason: "upgrade to abc1234",
        timeoutMs: 5000,
        pollIntervalMs: 50,
        onProgress: (n) => progressCounts.push(n),
      });
      assert.equal(parkedReason, "upgrade to abc1234");
      assert.equal(result.drained, true);
      assert.equal(result.parked, true);
      assert.equal(result.remainingActive, 0);
      assert.equal(result.skippedReason, null);
      assert.deepEqual(progressCounts, [2, 1]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test("drainWorkersBeforeRestart returns drain_timeout when active runs do not finish in time", async () => {
    const server = http.createServer((req, res) => {
      if (req.method === "POST" && req.url === "/api/workers/park") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === "GET" && req.url === "/api/active") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ runs: [{ id: 1 }] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const result = await drainWorkersBeforeRestart({
        baseUrl: `http://127.0.0.1:${port}`,
        reason: "upgrade timeout test",
        timeoutMs: 120,
        pollIntervalMs: 50,
      });
      assert.equal(result.drained, false);
      assert.equal(result.parked, true);
      assert.equal(result.remainingActive, 1);
      assert.equal(result.skippedReason, "drain_timeout");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
