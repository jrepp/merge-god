#!/usr/bin/env node
/**
 * Auto-deploy supervisor for the merge-god dashboard & worker runtime.
 *
 * Manages a `dashboard.ts` child process, polls `origin/<branch>` on an
 * interval, fast-forwards clean checkouts when new commits land, rebuilds
 * `packages/dashboard-ui` whenever UI files change, and performs a graceful
 * restart of the managed worker process. Also auto-restarts on unexpected
 * crashes.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ExecutionPolicy } from "./execution_policy";

export interface AutoDeployOptions {
  configPath: string;
  branch: string;
  remote: string;
  intervalSeconds: number;
  workers: number;
  port: number | null;
  once: boolean;
  dryRun: boolean;
  repoRoot: string;
}

const DEFAULT_REPO_ROOT = path.dirname(fileURLToPath(import.meta.url));

export function parseAutoDeployArgs(argv: string[], repoRoot = DEFAULT_REPO_ROOT): AutoDeployOptions {
  let configPath = "config.yaml";
  let branch = "main";
  let remote = "origin";
  let intervalSeconds = 60;
  let workers = 1;
  let port: number | null = null;
  let once = false;
  let dryRun = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--branch" && argv[i + 1]) {
      branch = argv[++i]!;
    } else if (arg === "--remote" && argv[i + 1]) {
      remote = argv[++i]!;
    } else if (arg === "--interval" && argv[i + 1]) {
      const n = Number.parseInt(argv[++i]!, 10);
      if (Number.isFinite(n) && n >= 5) intervalSeconds = n;
    } else if (arg === "--workers" && argv[i + 1]) {
      const n = Number.parseInt(argv[++i]!, 10);
      if (Number.isFinite(n) && n >= 0) workers = n;
    } else if (arg === "--port" && argv[i + 1]) {
      const n = Number.parseInt(argv[++i]!, 10);
      if (Number.isFinite(n) && n > 0) port = n;
    } else if (arg === "--config" && argv[i + 1]) {
      configPath = argv[++i]!;
    } else if (arg === "--once") {
      once = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (!arg.startsWith("-")) {
      configPath = arg;
    }
  }

  return { configPath, branch, remote, intervalSeconds, workers, port, once, dryRun, repoRoot };
}

export function shouldRebuildDashboardUi(changedFiles: string[], repoRoot = DEFAULT_REPO_ROOT): boolean {
  if (!existsSync(path.join(repoRoot, "packages", "dashboard-ui", "dist", "index.html"))) {
    return true;
  }
  return changedFiles.some(
    (f) => f.startsWith("packages/dashboard-ui/") || f === "package-lock.json",
  );
}

export interface DeployCheckResult {
  updated: boolean;
  rebuiltUi: boolean;
  fromSha: string | null;
  toSha: string | null;
  skippedReason: string | null;
}

export function getHeadSha(opts: Pick<AutoDeployOptions, "repoRoot" | "dryRun">): string | null {
  const policy = new ExecutionPolicy({ dryRun: opts.dryRun });
  const res = policy.runCommandSync("git", ["rev-parse", "HEAD"], { cwd: opts.repoRoot, timeoutMs: 15_000 });
  if (res.status !== 0) return null;
  return res.stdout.trim() || null;
}

export function checkAndPullUpdates(
  opts: AutoDeployOptions,
  deployedSha: string | null = null,
): DeployCheckResult {
  const policy = new ExecutionPolicy({ dryRun: opts.dryRun });
  const run = (cmd: string, args: string[], timeoutMs = 60_000) =>
    policy.runCommandSync(cmd, args, { cwd: opts.repoRoot, timeoutMs });

  const branchRes = run("git", ["rev-parse", "--abbrev-ref", "HEAD"], 15_000);
  const currentBranch = branchRes.stdout.trim();
  if (branchRes.status !== 0 || currentBranch !== opts.branch) {
    return {
      updated: false,
      rebuiltUi: false,
      fromSha: null,
      toSha: null,
      skippedReason: `on branch '${currentBranch || "unknown"}' (expected '${opts.branch}')`,
    };
  }

  const statusRes = run("git", ["status", "--porcelain", "--untracked-files=no"], 15_000);
  if (statusRes.status !== 0 || statusRes.stdout.trim().length > 0) {
    return {
      updated: false,
      rebuiltUi: false,
      fromSha: null,
      toSha: null,
      skippedReason: "working tree has tracked local changes",
    };
  }

  const fetchRes = run("git", ["fetch", opts.remote, opts.branch], 60_000);
  if (fetchRes.status !== 0) {
    return {
      updated: false,
      rebuiltUi: false,
      fromSha: null,
      toSha: null,
      skippedReason: `git fetch failed: ${(fetchRes.stderr || fetchRes.stdout).trim().slice(0, 120)}`,
    };
  }

  const localSha = run("git", ["rev-parse", "HEAD"], 15_000).stdout.trim();
  const remoteSha = run("git", ["rev-parse", `${opts.remote}/${opts.branch}`], 15_000).stdout.trim();
  if (!localSha || !remoteSha) {
    return { updated: false, rebuiltUi: false, fromSha: localSha || null, toSha: remoteSha || null, skippedReason: null };
  }

  const needsPull = localSha !== remoteSha;
  const externallyAdvanced = !needsPull && deployedSha !== null && deployedSha !== localSha;
  if (!needsPull && !externallyAdvanced) {
    return { updated: false, rebuiltUi: false, fromSha: localSha, toSha: remoteSha, skippedReason: null };
  }

  const diffBase = deployedSha ?? localSha;
  const diffRes = run("git", ["diff", "--name-only", `${diffBase}..${remoteSha}`], 15_000);
  const changedFiles = diffRes.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (opts.dryRun) {
    return {
      updated: true,
      rebuiltUi: shouldRebuildDashboardUi(changedFiles, opts.repoRoot),
      fromSha: diffBase,
      toSha: remoteSha,
      skippedReason: "dry_run",
    };
  }

  if (needsPull) {
    const pullRes = run("git", ["pull", "--ff-only", opts.remote, opts.branch], 60_000);
    if (pullRes.status !== 0) {
      return {
        updated: false,
        rebuiltUi: false,
        fromSha: localSha,
        toSha: remoteSha,
        skippedReason: `git pull --ff-only failed: ${(pullRes.stderr || pullRes.stdout).trim().slice(0, 120)}`,
      };
    }
  }

  let rebuiltUi = false;
  if (shouldRebuildDashboardUi(changedFiles, opts.repoRoot)) {
    const buildRes = run("npm", ["--prefix", "packages/dashboard-ui", "run", "build"], 120_000);
    rebuiltUi = buildRes.status === 0;
    if (!rebuiltUi) {
      console.error(`[auto-deploy] UI build failed: ${(buildRes.stderr || buildRes.stdout).trim().slice(0, 200)}`);
    }
  }

  return { updated: true, rebuiltUi, fromSha: diffBase, toSha: remoteSha, skippedReason: null };
}

async function stopChildGracefully(child: ChildProcess | null, graceMs = 8000): Promise<void> {
  if (!child || child.exitCode !== null || child.killed) return;
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      clearTimeout(killTimer);
      resolve();
    };
    child.once("exit", finish);
    try {
      child.kill("SIGTERM");
    } catch {
      finish();
      return;
    }
    const killTimer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish();
    }, graceMs);
  });
}

async function runSupervisor(opts: AutoDeployOptions): Promise<void> {
  if (opts.once) {
    const check = checkAndPullUpdates(opts);
    console.log(JSON.stringify({ event: "auto_deploy_check", ...check }));
    return;
  }

  let shuttingDown = false;
  let restarting = false;
  let child: ChildProcess | null = null;
  let deployedSha: string | null = null;

  const spawnDashboard = (): void => {
    deployedSha = getHeadSha(opts);
    const args = ["--import", "tsx", path.join(opts.repoRoot, "dashboard.ts"), opts.configPath, "--workers", String(opts.workers)];
    if (opts.port !== null) args.push("--port", String(opts.port));
    console.log(
      `[auto-deploy] Starting dashboard worker (workers=${opts.workers}, config=${opts.configPath}, sha=${deployedSha?.slice(0, 7) ?? "unknown"})`,
    );
    child = spawn(process.execPath, args, {
      cwd: opts.repoRoot,
      stdio: "inherit",
    });
    child.on("exit", (code, signal) => {
      if (shuttingDown || restarting) return;
      console.error(`[auto-deploy] Dashboard exited unexpectedly (code=${code}, signal=${signal}); restarting in 5s...`);
      setTimeout(() => {
        if (!shuttingDown && !restarting) spawnDashboard();
      }, 5000);
    });
  };

  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log("[auto-deploy] Shutting down managed dashboard worker...");
    await stopChildGracefully(child);
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  // Initial sync check before spawning
  const initial = checkAndPullUpdates(opts);
  if (initial.updated) {
    console.log(`[auto-deploy] Pulled ${initial.fromSha?.slice(0, 7)}..${initial.toSha?.slice(0, 7)} (rebuiltUi=${initial.rebuiltUi})`);
  }
  spawnDashboard();

  setInterval(() => {
    if (shuttingDown || restarting) return;
    const result = checkAndPullUpdates(opts, deployedSha);
    if (!result.updated || opts.dryRun) return;
    console.log(
      `[auto-deploy] New commit on ${opts.remote}/${opts.branch}: ${result.fromSha?.slice(0, 7)}..${result.toSha?.slice(0, 7)} (rebuiltUi=${result.rebuiltUi}). Restarting worker...`,
    );
    restarting = true;
    void stopChildGracefully(child).finally(() => {
      restarting = false;
      if (!shuttingDown) spawnDashboard();
    });
  }, opts.intervalSeconds * 1000);
}

const isEntry =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntry) {
  const opts = parseAutoDeployArgs(process.argv.slice(2));
  runSupervisor(opts).catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
