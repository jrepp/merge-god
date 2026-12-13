#!/usr/bin/env node
/**
 * merge-god - Unified CLI for PR automation pipeline.
 *
 * Ported from merge-god.py. A unified interface to run and test all components
 * of the merge-god pipeline. Each subcommand shells out to a sibling .ts script
 * (process isolation is intentional, matching the Python design).
 *
 *   Process 1: PR/branch scanning and state management
 *   Process 2: PR context gathering and database caching
 *   Process 3: Agent invocation and PR processing
 */

import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { parseArgs } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import chalk from "chalk";
import { Command, CommanderError, Option } from "commander";
import YAML from "yaml";
import { dryRunFromEnv, enableDryRun, ExecutionPolicy } from "./execution_policy";
import { parseOperatorConfig } from "./schemas/config";
import { diagnoseFleet } from "./diagnose";
import {
  DEFAULT_EXTERNAL_COMMANDMENTS_DIR,
  externalCommandmentsPath,
  loadOrDeriveExternalCommandments,
  reviseExternalCommandments,
  type DownstreamFailureKind,
} from "./external_commandments";
import { auditFleetGuidance } from "./guidance_audit";
import { syncLabelsAcrossFleet } from "./labels_sync";

const REPO_ROOT = dirname(fileURLToPath(import.meta.url));
const TSX_LOADER = createRequire(import.meta.url).resolve("tsx");

function nowIso(): string {
  return new Date().toISOString();
}

function logJson(eventType: string, data: Record<string, unknown>): void {
  const entry = { timestamp: nowIso().replace("+00:00", "Z"), event: eventType, data };
  console.log(JSON.stringify(entry));
}

type LogLevel = "info" | "success" | "warning" | "error";

function logText(message: string, level: LogLevel = "info"): void {
  const colors: Record<LogLevel, (s: string) => string> = {
    info: chalk.cyan,
    success: chalk.green,
    warning: chalk.yellow,
    error: chalk.red,
  };
  const prefix: Record<LogLevel, string> = {
    info: "i",
    success: String.fromCharCode(0x2713),
    warning: String.fromCharCode(0x26a0),
    error: String.fromCharCode(0x2717),
  };
  console.error(colors[level](`${prefix[level]} ${message}`));
}

function projectMutation(g: GlobalArgs, kind: string, name: string, target: string): number | null {
  if (!g.dryRun) return null;
  logJson("operation_trace", {
    action: "would_execute",
    outcome: "would_execute",
    dry_run: true,
    kind,
    name,
    effect: "mutation",
    target,
  });
  return 0;
}

/** Run a sibling .ts script in a child process (process isolation). */
function runChild(script: string, args: string[]): number {
  try {
    const result = new ExecutionPolicy().runCommandSync(
      process.execPath,
      ["--import", TSX_LOADER, resolve(REPO_ROOT, script), ...args],
      { stdio: "inherit" },
    );
    return result.status ?? 1;
  } catch (e) {
    logText(`Failed to run ${script}: ${e instanceof Error ? e.message : String(e)}`, "error");
    return 1;
  }
}

function resolvePath(p: string | undefined, fallback: string): string {
  if (!p) return resolve(fallback);
  return isAbsolute(p) ? p : resolve(p);
}

function inferRepoName(repoPath: string | undefined): string {
  return basename(resolvePath(repoPath, "."));
}

interface GlobalArgs {
  config?: string;
  db?: string;
  dryRun: boolean;
  command: string | undefined;
  rest: string[];
}

function cmdAutoDeploy(g: GlobalArgs): number {
  const args = [...g.rest];
  const hasPositionalConfig = args.some((arg) => !arg.startsWith("-"));
  if (!hasPositionalConfig) args.unshift(resolvePath(g.config, "config.yaml"));
  if (g.dryRun && !args.includes("--dry-run")) args.push("--dry-run");
  return runChild("auto_deploy.ts", args);
}

function cmdEvalModels(g: GlobalArgs): number {
  const args = [...g.rest];
  const hasPositionalConfig = args.some((arg) => !arg.startsWith("-"));
  if (!hasPositionalConfig) args.unshift(resolvePath(g.config, "config.yaml"));
  if (g.db && !args.includes("--db")) args.push("--db", resolvePath(g.db, "merge-god-state.db"));
  if (g.dryRun && !args.includes("--dry-run")) args.push("--dry-run");
  return runChild("model_eval.ts", args);
}

function cmdAnalyze(g: GlobalArgs): number {
  const args = [...g.rest];
  if (g.db && !args.includes("--db")) args.push("--db", resolvePath(g.db, "merge-god-state.db"));
  return runChild("online_analysis.ts", args);
}

function cmdDashboard(g: GlobalArgs): number {
  logText("Starting merge-god web dashboard...");
  const configPath = resolvePath(g.config, "config.yaml");
  const args = ["dashboard.ts", configPath];
  const parsed = parseArgs({
    args: g.rest,
    options: {
      "log-file": { type: "string" },
      "db-path": { type: "string" },
      host: { type: "string" },
      port: { type: "string" },
      workers: { type: "string" },
      open: { type: "boolean", default: false },
    },
    allowPositionals: true,
  });
  if (parsed.values["log-file"]) args.push("--log-file", parsed.values["log-file"]);
  if (parsed.values["db-path"] ?? g.db) args.push("--db-path", (parsed.values["db-path"] ?? g.db)!);
  if (parsed.values.host) args.push("--host", parsed.values.host);
  if (parsed.values.port) args.push("--port", parsed.values.port);
  if (parsed.values.workers) args.push("--workers", parsed.values.workers);
  if (parsed.values.open) args.push("--open");
  if (g.dryRun) args.push("--dry-run");
  try {
    return runChild(args[0]!, args.slice(1));
  } catch (e) {
    if (isKeyboardInterrupt(e)) {
      logText("Dashboard interrupted by user", "warning");
      return 130;
    }
    logText(`Failed to start dashboard: ${errMsg(e)}`, "error");
    return 1;
  }
}

function hasCommand(command: string, args = ["--version"]): boolean {
  const result = new ExecutionPolicy().runCommandSync(command, args, { timeoutMs: 5000, stdio: "ignore" });
  return result.status === 0;
}

function hasGitHubAuth(): boolean {
  if (process.env.GITHUB_TOKEN || process.env.GH_TOKEN) return true;
  const result = new ExecutionPolicy().runCommandSync("gh", ["auth", "token"], { timeoutMs: 5000 });
  return result.status === 0 && result.stdout.trim().length > 0;
}

function isGitRepository(repoPath: string): boolean {
  if (!repoPath) return false;
  const result = new ExecutionPolicy().runCommandSync(
    "git",
    ["-C", repoPath, "rev-parse", "--is-inside-work-tree"],
    { timeoutMs: 5000, stdio: "ignore" },
  );
  return result.status === 0;
}

function discoverCurrentRepository(): { path: string; name: string; enabled: true }[] {
  const result = new ExecutionPolicy().runCommandSync("git", ["rev-parse", "--show-toplevel"], { timeoutMs: 5000 });
  const repoPath = result.status === 0 ? result.stdout.trim() : "";
  return repoPath ? [{ path: repoPath, name: basename(repoPath), enabled: true }] : [];
}

function cmdInit(g: GlobalArgs): number {
  const parsed = parseArgs({
    args: g.rest,
    options: {
      config: { type: "string" },
      repo: { type: "string", multiple: true },
      force: { type: "boolean", default: false },
    },
    allowPositionals: true,
  });
  const configPath = resolvePath(parsed.values.config ?? g.config, "config.yaml");
  if (existsSync(configPath) && !parsed.values.force) {
    logText(`Config already exists: ${configPath}`, "warning");
    logText("Use --force to overwrite it.");
    return 1;
  }
  const explicitRepos = parsed.values.repo ?? parsed.positionals;
  const repos = explicitRepos.length > 0
    ? explicitRepos.map((value) => {
        const repoPath = resolve(value);
        return { path: repoPath, name: basename(repoPath), enabled: true };
      })
    : discoverCurrentRepository();
  const config = {
    repos: repos.length > 0 ? repos : [{ path: "/absolute/path/to/repo", name: "my-repo", enabled: true }],
  };
  const projected = projectMutation(g, "filesystem", "write configuration", configPath);
  if (projected !== null) return projected;
  writeFileSync(
    configPath,
    "# merge-god configuration\n# Label PRs with for-landing or for-review. Unlabeled PRs are skipped.\n\n" +
      YAML.stringify(config),
  );
  logText(`Created ${configPath}`, "success");
  if (repos.length === 0) logText("Edit repos[0].path before running merge-god.", "warning");
  logText("Next: merge-god doctor");
  return 0;
}

function cmdDoctor(g: GlobalArgs): number {
  const parsed = parseArgs({
    args: g.rest,
    options: { json: { type: "boolean", default: false } },
    allowPositionals: true,
  });
  const jsonMode = Boolean(parsed.values.json);
  const configPath = resolvePath(g.config, "config.yaml");
  let failures = 0;
  const checks: Array<{ ok: boolean; label: string; fix?: string }> = [];
  const check = (ok: boolean, label: string, fix?: string): void => {
    checks.push(fix ? { ok, label, fix } : { ok, label });
    if (!jsonMode) logText(label, ok ? "success" : "error");
    if (!ok) {
      failures++;
      if (!jsonMode && fix) logText(`  ${fix}`);
    }
  };
  check(Number(process.versions.node.split(".")[0] ?? 0) >= 22, `Node.js ${process.versions.node}`);
  check(hasCommand("git"), "git is available", "Install git and ensure it is on PATH.");
  check(hasCommand("gh"), "gh is available", "Install GitHub CLI: https://cli.github.com/");
  check(hasGitHubAuth(), "GitHub API auth is available", "Set GH_TOKEN or run gh auth login.");
  check(hasCommand("pi"), "pi is available", "Install pi and ensure it is on PATH.");
  if (!existsSync(configPath)) {
    check(false, `Config missing: ${configPath}`, "Run: merge-god init");
  } else {
    try {
      const config = parseOperatorConfig(YAML.parse(readFileSync(configPath, "utf8")));
      const repos = config.repos;
      check(repos.length > 0, `Configured repos: ${repos.length}`, "Add at least one repo to config.yaml.");
      for (const repo of repos.filter((item) => item.enabled ?? true)) {
        const repoPath = typeof repo.path === "string" ? resolve(dirname(configPath), repo.path) : "";
        check(isGitRepository(repoPath), `Repo path is a git repo: ${repo.path ?? "(missing path)"}`);
      }
    } catch (error) {
      check(false, `Could not parse ${configPath}: ${errMsg(error)}`);
    }
  }
  if (jsonMode) {
    console.log(JSON.stringify({ ok: failures === 0, failures, config_path: configPath, checks }, null, 2));
  } else if (failures === 0) {
    logText("Ready. Run: merge-god repo", "success");
  } else {
    logText(`${failures} check(s) failed.`, "error");
  }
  return failures === 0 ? 0 : 1;
}

function cmdDiagnose(g: GlobalArgs): number {
  const parsed = parseArgs({
    args: g.rest,
    options: {
      json: { type: "boolean", default: false },
      bundle: { type: "boolean", default: false },
      repo: { type: "string" },
    },
    allowPositionals: true,
  });
  const configPath = resolvePath(g.config, "config.yaml");
  const dbPath = resolvePath(g.db, "merge-god-state.db");
  const repoFilter = parsed.values.repo ?? parsed.positionals[0];
  const jsonMode = Boolean(parsed.values.json || parsed.values.bundle);

  if (!existsSync(configPath)) {
    if (jsonMode) {
      console.log(JSON.stringify({ ok: false, error: `Config not found: ${configPath}` }, null, 2));
    } else {
      logText(`Config not found: ${configPath}`, "error");
    }
    return 2;
  }

  try {
    const report = diagnoseFleet({
      configPath,
      dbPath,
      repoFilter,
      bundle: Boolean(parsed.values.bundle),
    });

    if (jsonMode) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      logText(
        `Fleet Diagnosis: ${report.summary.healthy}/${report.summary.enabled} healthy, ${report.summary.failing} failing`,
        report.summary.failing === 0 ? "success" : "warning",
      );
      for (const r of report.repos) {
        const level: LogLevel = r.healthy ? "success" : r.ownership === "merge_god_platform" ? "error" : "warning";
        logText(`  ${r.name} [${r.category} / ${r.ownership}]: ${r.summary}`, level);
        for (const cmd of r.recommended_commands.slice(0, 2)) {
          logText(`    -> ${cmd}`, "info");
        }
      }
      for (const action of report.next_actions) {
        logText(`Next: ${action}`, "info");
      }
    }
    return report.summary.failing === 0 ? 0 : 1;
  } catch (e) {
    if (jsonMode) {
      console.log(JSON.stringify({ ok: false, error: errMsg(e) }, null, 2));
    } else {
      logText(`Diagnosis failed: ${errMsg(e)}`, "error");
    }
    return 2;
  }
}

function cmdGuidance(g: GlobalArgs): number {
  const parsed = parseArgs({
    args: g.rest,
    options: {
      json: { type: "boolean", default: false },
      bundle: { type: "boolean", default: false },
      repo: { type: "string" },
    },
    allowPositionals: true,
  });
  const configPath = resolvePath(g.config, "config.yaml");
  const repoFilter = parsed.values.repo ?? parsed.positionals[0];
  const jsonMode = Boolean(parsed.values.json || parsed.values.bundle);

  if (!existsSync(configPath)) {
    if (jsonMode) console.log(JSON.stringify({ ok: false, error: `Config not found: ${configPath}` }, null, 2));
    else logText(`Config not found: ${configPath}`, "error");
    return 2;
  }

  const report = auditFleetGuidance({
    configPath,
    repoFilter,
    bundle: Boolean(parsed.values.bundle),
  });

  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    logText(
      `Merge Guidance Audit: ${report.summary.compliant}/${report.summary.enabled} compliant, ` +
        `${report.summary.with_canonical_commandments} canonical commandments.yaml, ` +
        `${report.summary.with_agents_md} AGENTS.md, ${report.summary.with_skills} with skills`,
      report.summary.drifted === 0 ? "success" : "warning",
    );
    for (const r of report.repos) {
      const level: LogLevel = r.compliant ? "success" : "warning";
      const rules = r.rules_file ?? "none";
      const skills = r.discovered_skills.length > 0 ? ` skills=${r.discovered_skills.length}` : "";
      const drift = r.drift.length > 0 ? ` drift=[${r.drift.join(", ")}]` : "";
      logText(`  ${r.name}: rules=${rules}${skills}${drift}`, level);
    }
  }
  return report.summary.drifted === 0 ? 0 : 1;
}

function cmdTriage(g: GlobalArgs): number {
  const configPath = resolvePath(g.config, "config.yaml");
  const args = ["--config", configPath, ...g.rest];
  if (g.dryRun && !args.includes("--dry-run")) args.push("--dry-run");
  return runChild("triage_cli.ts", args);
}

function cmdAssist(g: GlobalArgs): number {
  const configPath = resolvePath(g.config, "config.yaml");
  const dbPath = resolvePath(g.db, "merge-god-state.db");
  const args = ["--config", configPath, "--db", dbPath, ...g.rest];
  return runChild("assist_cli.ts", args);
}

function cmdLabels(g: GlobalArgs): number {
  const { values, positionals } = parseArgs({
    args: g.rest,
    options: {
      repo: { type: "string" },
      json: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
    },
    allowPositionals: true,
    strict: false,
  });
  const action = (positionals[0] ?? "sync").toLowerCase();
  if (action !== "sync") {
    logText(`Unknown labels subcommand: ${action} (expected sync)`, "error");
    return 2;
  }
  const configPath = resolvePath(g.config, "config.yaml");
  if (!existsSync(configPath)) {
    logText(`Config file not found: ${configPath}`, "error");
    return 2;
  }
  const report = syncLabelsAcrossFleet({
    configPath,
    repoFilter: typeof values.repo === "string" ? values.repo : undefined,
    dryRun: g.dryRun || values["dry-run"] === true,
  });
  if (values.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } else {
    console.log(
      `Label Sync (${report.dry_run ? "DRY-RUN" : "APPLIED"}): ${report.total_synced} synced, ${report.total_failed} failed across ${report.repos_total} repos (${report.label_count} canonical labels)`,
    );
    for (const r of report.repos) {
      console.log(`  ${r.repo_name}: synced=${r.synced} failed=${r.failed}`);
      for (const err of r.errors.slice(0, 3)) console.log(`    ! ${err}`);
    }
  }
  return report.total_failed > 0 ? 1 : 0;
}

function cmdScan(g: GlobalArgs): number {
  logText("Scanning and caching PR context...");
  const parsed = parseArgs({
    args: g.rest,
    options: {
      config: { type: "string" },
      db: { type: "string" },
      repo: { type: "string" },
      "repo-path": { type: "string" },
      pr: { type: "string" },
    },
    allowPositionals: true,
  });
  const args = ["sync_pr_context.ts"];
  const config = parsed.values.config ?? g.config;
  const db = parsed.values.db ?? g.db;
  if (config) args.push("--config", config);
  if (db) args.push("--db", db);
  if (parsed.values.repo) args.push("--repo", parsed.values.repo);
  if (parsed.values["repo-path"]) {
    args.push("--repo-path", parsed.values["repo-path"]);
    if (!parsed.values.repo) args.push("--repo", inferRepoName(parsed.values["repo-path"]));
  }
  if (parsed.values.pr) args.push("--pr", parsed.values.pr);
  const projected = projectMutation(g, "command", "sync PR context", args.join(" "));
  if (projected !== null) return projected;
  const rc = runChild(args[0]!, args.slice(1));
  if (rc === 0) logText("PR context synced successfully", "success");
  else logText(`Sync failed with exit code ${rc}`, "error");
  return rc;
}

function cmdAgent(g: GlobalArgs): number {
  const parsed = parseArgs({
    args: g.rest,
    options: {
      repo: { type: "string" },
      pr: { type: "string" },
      mode: { type: "string" },
      runtime: { type: "string" },
      timeout: { type: "string" },
      resume: { type: "string" },
      db: { type: "string" },
      "repo-path": { type: "string" },
    },
    allowPositionals: true,
  });
  const repo = parsed.values.repo ?? inferRepoName(parsed.values["repo-path"]);
  const pr = parsed.values.pr;
  if (!pr) {
    logText("--pr is required for agent command", "error");
    return 1;
  }
  logText(`Running agent for ${repo} PR #${pr}...`);
  const args = ["run_agent_from_db.ts", repo, pr, "--mode", parsed.values.mode ?? "for-landing"];
  if (parsed.values.runtime) args.push("--runtime", parsed.values.runtime);
  if (parsed.values.timeout) args.push("--timeout", parsed.values.timeout);
  if (parsed.values.resume) args.push("--resume", parsed.values.resume);
  const db = parsed.values.db ?? g.db;
  if (db) args.push("--db", db);
  if (parsed.values["repo-path"]) args.push("--repo-path", parsed.values["repo-path"]);
  const projected = projectMutation(g, "agent", "run cached PR agent", `${repo}#${pr}`);
  if (projected !== null) return projected;
  const rc = runChild(args[0]!, args.slice(1));
  if (rc === 0) logText("Agent completed successfully", "success");
  else logText(`Agent failed with exit code ${rc}`, "error");
  return rc;
}

function cmdPrWorkflow(g: GlobalArgs, action: "pr" | "resume"): number {
  const args = [action, ...g.rest];
  if (g.config) args.push("--config", g.config);
  if (g.db) args.push("--db", g.db);
  return runChild("pr_workflow_cli.ts", args);
}

function cmdNewPr(g: GlobalArgs): number {
  return runChild("new_pr_cli.ts", g.rest);
}

function cmdCurrentRepo(g: GlobalArgs): number {
  if (prLoopChildArgs(g.rest)) return cmdPrLoop(g);
  const result = new ExecutionPolicy().runCommandSync("git", ["rev-parse", "--show-toplevel"], { timeoutMs: 10_000 });
  const repoPath = result.status === 0 ? result.stdout.trim() : "";
  if (!repoPath) {
    logText("Not inside a git checkout; pass a checkout path or use 'merge-god run' with config.yaml", "error");
    return 1;
  }
  return cmdPrLoop({ ...g, rest: [repoPath, ...g.rest] });
}

const PR_LOOP_VALUE_OPTIONS = new Set([
  "--repo",
  "--db",
  "--max-iterations",
  "--idle-sleep-seconds",
  "--sync-failure-sleep-seconds",
  "--between-items-sleep-seconds",
]);

export function prLoopChildArgs(rest: string[]): string[] | null {
  let repoPathIndex = -1;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg.startsWith("-")) {
      const optionName = arg.split("=", 1)[0]!;
      if (!arg.includes("=") && PR_LOOP_VALUE_OPTIONS.has(optionName) && i + 1 < rest.length) i++;
      continue;
    }
    repoPathIndex = i;
    break;
  }
  if (repoPathIndex < 0) return null;
  return [rest[repoPathIndex]!, ...rest.slice(0, repoPathIndex), ...rest.slice(repoPathIndex + 1)];
}

function hasCliOption(rest: string[], name: string): boolean {
  return rest.some((arg) => arg === name || arg.startsWith(`${name}=`));
}

/** Resolve a single configured repository when the operator omits repo_path. */
export function configuredPrLoopChildArgs(rest: string[], configPath: string): string[] {
  const explicit = prLoopChildArgs(rest);
  if (explicit) return explicit;
  if (!existsSync(configPath)) {
    throw new Error(`repo_path was omitted and config was not found at ${configPath}`);
  }
  const parsed = parseOperatorConfig(YAML.parse(readFileSync(configPath, "utf8")));
  const repos = parsed.repos.filter((repo) => repo.enabled ?? true);
  if (repos.length !== 1) {
    throw new Error(
      `repo_path was omitted, but ${repos.length} enabled repositories are configured; pass a checkout path explicitly`,
    );
  }
  const selected = repos[0]!;
  if (typeof selected.path !== "string" || !selected.path.trim()) {
    throw new Error("the enabled repository is missing repos[].path");
  }
  const args = [selected.path, ...rest];
  if (typeof selected.repo === "string" && selected.repo.trim() && !hasCliOption(rest, "--repo")) {
    args.push("--repo", selected.repo);
  }
  return args;
}

function cmdCommandments(g: GlobalArgs): number {
  const { values, positionals } = parseArgs({
    args: g.rest,
    options: {
      repo: { type: "string" },
      dir: { type: "string" },
      kind: { type: "string" },
      summary: { type: "string" },
      check: { type: "string" },
      pr: { type: "string" },
      json: { type: "boolean", default: false },
    },
    allowPositionals: true,
    strict: false,
  });

  const action = (positionals[0] ?? "derive").toLowerCase();
  const configPath = resolvePath(g.config, "config.yaml");
  if (!existsSync(configPath)) {
    logText(`Config file not found: ${configPath}`, "error");
    return 2;
  }

  const parsed = parseOperatorConfig(YAML.parse(readFileSync(configPath, "utf8")));
  const commandmentsDir = typeof values.dir === "string"
    ? values.dir
    : parsed.commandments_dir ?? DEFAULT_EXTERNAL_COMMANDMENTS_DIR;
  const repoFilter = typeof values.repo === "string" ? values.repo : undefined;

  if (action === "revise") {
    const summary = typeof values.summary === "string" ? values.summary.trim() : "";
    if (!repoFilter || !summary) {
      logText("Usage: merge-god commandments revise --repo <name> --summary <failure summary> [--kind ci_failure|lint_failure|test_failure|conflict_failure|review_rejection|security_finding|worktree_dirty] [--check <name>] [--pr <n>]", "error");
      return 2;
    }
    const target = parsed.repos.find((r) => (r.name ?? basename(r.path ?? "")) === repoFilter);
    const filePath = target?.external_commandments
      ? resolve(target.external_commandments)
      : externalCommandmentsPath(repoFilter, commandmentsDir);
    const kind = (typeof values.kind === "string" ? values.kind : "ci_failure") as DownstreamFailureKind;
    const prNum = typeof values.pr === "string" ? Number.parseInt(values.pr, 10) : undefined;
    const res = reviseExternalCommandments({
      filePath,
      repoName: repoFilter,
      repoPath: target?.path,
      failureSignals: [
        {
          kind,
          summary,
          ...(typeof values.check === "string" ? { check_name: values.check } : {}),
          ...(prNum && Number.isFinite(prNum) ? { pr_number: prNum } : {}),
        },
      ],
    });
    if (values.json) {
      process.stdout.write(JSON.stringify({ file: filePath, ...res }, null, 2) + "\n");
    } else {
      console.log(
        `Revised external commandments for ${repoFilter} (rev ${res.doc.revision}, added=${res.added_rules.length}): ${filePath}`,
      );
      for (const rule of res.added_rules) console.log(`  + ${rule}`);
    }
    return 0;
  }

  if (action === "derive" || action === "show") {
    const results: Array<{
      repo: string;
      file: string;
      created: boolean;
      revision: number;
      rules: number;
      commands: number;
      derived_from: string[];
    }> = [];
    for (const entry of parsed.repos) {
      if (entry.enabled === false || !entry.path) continue;
      const repoName = entry.name ?? basename(entry.path);
      if (repoFilter && repoName !== repoFilter) continue;
      const loaded = loadOrDeriveExternalCommandments({
        repoName,
        repoPath: entry.path,
        explicitPath: entry.external_commandments,
        commandmentsDir,
        persist: action === "derive",
      });
      results.push({
        repo: repoName,
        file: loaded.filePath,
        created: loaded.created,
        revision: loaded.doc.revision,
        rules: loaded.doc.rules.length,
        commands: loaded.doc.verification_commands.length,
        derived_from: loaded.doc.derived_from,
      });
    }
    if (values.json) {
      process.stdout.write(JSON.stringify({ dir: resolve(commandmentsDir), repos: results }, null, 2) + "\n");
    } else {
      console.log(`External Commandments (${action}, ${results.length} repos, dir=${commandmentsDir}):`);
      for (const r of results) {
        console.log(
          `  ${r.repo}: rev=${r.revision} rules=${r.rules} cmds=${r.commands} [${r.created ? "derived" : "loaded"}] (${r.derived_from.slice(0, 3).join(", ")})`,
        );
      }
    }
    return 0;
  }

  logText(`Unknown commandments subcommand: ${action} (expected derive | revise | show)`, "error");
  return 2;
}

function cmdPrLoop(g: GlobalArgs): number {
  let args: string[];
  try {
    args = configuredPrLoopChildArgs(g.rest, resolvePath(g.config, "config.yaml"));
  } catch (e) {
    logText(errMsg(e), "error");
    return 1;
  }
  if (!prLoopChildArgs(g.rest)) logText(`Using configured repository: ${args[0]}`, "info");
  if (!hasCliOption(args, "--db")) args.push("--db", resolvePath(g.db, "merge-god-state.db"));
  return runChild("pr-loop.ts", args);
}

function cmdWorkers(g: GlobalArgs): number {
  const args = [...g.rest];
  if (!hasCliOption(args, "--config") && !args.some((arg) => arg.startsWith("--config="))) {
    args.push("--config", resolvePath(g.config, "config.yaml"));
  }
  if (!hasCliOption(args, "--db") && !args.some((arg) => arg.startsWith("--db="))) {
    args.push("--db", resolvePath(g.db, "merge-god-state.db"));
  }
  return runChild("worker_pool.ts", args);
}

function cmdDuplicates(g: GlobalArgs): number {
  let args: string[];
  try {
    args = configuredPrLoopChildArgs(g.rest, resolvePath(g.config, "config.yaml"));
  } catch (e) {
    logText(errMsg(e), "error");
    return 1;
  }
  if (!prLoopChildArgs(g.rest)) logText(`Using configured repository: ${args[0]}`, "info");
  const projected = projectMutation(g, "command", "analyze duplicate PR resolutions", args.join(" "));
  if (projected !== null) return projected;
  return runChild("analyze_duplicates.ts", args);
}

function cmdProfile(g: GlobalArgs): number {
  const parsed = parseArgs({
    args: g.rest,
    options: {
      input: { type: "string" },
      repo: { type: "string" },
      limit: { type: "string" },
      "deepening-limit": { type: "string" },
      "sample-limit": { type: "string" },
      now: { type: "string" },
    },
    allowPositionals: true,
  });
  const args = ["profile_operations.ts"];
  for (const option of ["input", "repo", "limit", "deepening-limit", "sample-limit", "now"] as const) {
    const value = parsed.values[option];
    if (value) args.push(`--${option}`, value);
  }
  return runChild(args[0]!, args.slice(1));
}

function cmdHistory(g: GlobalArgs): number {
  const args = [...g.rest];
  if (g.db) args.push("--db", g.db);
  return runChild("trajectory_history.ts", args);
}

function cmdCohort(g: GlobalArgs): number {
  const args = ["embark_cohort.ts", ...g.rest];
  if (g.db) args.push("--db", g.db);
  const projected = projectMutation(g, "command", "run cohort operation", args.join(" "));
  if (projected !== null) return projected;
  return runChild(args[0]!, args.slice(1));
}

function cmdSendApproval(g: GlobalArgs): number {
  const projected = projectMutation(g, "command", "send interactive approval", "send_approval.ts");
  if (projected !== null) return projected;
  return runChild("send_approval.ts", []);
}

function cmdStatus(g: GlobalArgs): number {
  const parsed = parseArgs({
    args: g.rest,
    options: { json: { type: "boolean", default: false } },
    allowPositionals: true,
  });
  const jsonMode = Boolean(parsed.values.json);
  const dbPath = resolvePath(g.db, "merge-god-state.db");
  const configPath = resolvePath(g.config, "config.yaml");

  const payload: Record<string, unknown> = {
    database: { path: dbPath, exists: existsSync(dbPath) },
    config: { path: configPath, exists: existsSync(configPath) },
  };

  if (!jsonMode) logText("System Status", "info");

  if (existsSync(dbPath)) {
    const sizeKb = statSync(dbPath).size / 1024;
    if (!jsonMode) logText(`Database: ${dbPath} (${sizeKb.toFixed(1)} KB)`, "success");
    try {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const prCount = countRows(db, "pr_context");
        const sessionCount = countRows(db, "agent_sessions");
        const runCount = countRows(db, "orchestration_runs");
        const actionCount = countRows(db, "agent_actions");
        payload["database"] = {
          path: dbPath,
          exists: true,
          size_kb: Number(sizeKb.toFixed(1)),
          cached_prs: prCount,
          agent_sessions: sessionCount,
          orchestration_runs: runCount,
          total_actions: actionCount,
        };
        if (!jsonMode) {
          logText(`  Cached PRs: ${prCount}`, "info");
          logText(`  Agent sessions: ${sessionCount}`, "info");
          logText(`  Orchestration runs: ${runCount}`, "info");
          logText(`  Total actions: ${actionCount}`, "info");
        }
      } finally {
        db.close();
      }
    } catch (e) {
      if (!jsonMode) logText(`  Warning: Could not read database: ${errMsg(e)}`, "warning");
    }
  } else if (!jsonMode) {
    logText(`Database: Not found at ${dbPath}`, "warning");
  }

  if (existsSync(configPath)) {
    if (!jsonMode) logText(`Config: ${configPath}`, "success");
    try {
      const config = parseOperatorConfig(YAML.parse(readFileSync(configPath, "utf8")));
      const repos = config.repos;
      const enabledCount = repos.filter((r) => r.enabled ?? true).length;
      payload["config"] = { path: configPath, exists: true, total_repos: repos.length, enabled_repos: enabledCount };
      if (!jsonMode) logText(`  Repositories: ${enabledCount}/${repos.length} enabled`, "info");
    } catch (e) {
      if (!jsonMode) logText(`  Warning: Could not parse config: ${errMsg(e)}`, "warning");
    }
  } else if (!jsonMode) {
    logText(`Config: Not found at ${configPath}`, "warning");
  }

  if (jsonMode) {
    console.log(JSON.stringify(payload, null, 2));
    return 0;
  }

  const scripts: [string, string][] = [
    ["dashboard.ts", "Web Dashboard"],
    ["run_agent_from_db.ts", "Agent Runner"],
    ["sync_pr_context.ts", "PR Sync"],
  ];
  logText("Scripts:", "info");
  for (const [script, desc] of scripts) {
    if (existsSync(resolve(REPO_ROOT, script))) logText(`  ${String.fromCharCode(0x2713)} ${desc}: ${script}`, "success");
    else logText(`  ${String.fromCharCode(0x2717)} ${desc}: ${script} (missing)`, "error");
  }

  return 0;
}

function countRows(db: DatabaseSync, table: string): number {
  try {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number } | undefined;
    return row?.count ?? 0;
  } catch {
    return 0;
  }
}

function isKeyboardInterrupt(e: unknown): boolean {
  return e instanceof Error && e.name === "KeyboardInterrupt";
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

interface CommanderGlobals {
  config?: string;
  db?: string;
  dryRun?: boolean;
}

type CommandHandler = (args: GlobalArgs) => number;

const COMMANDS: ReadonlyArray<readonly [string, string, CommandHandler]> = [
  ["init", "Create config.yaml for the current checkout", cmdInit],
  ["doctor", "Check prerequisites and configured repository paths", cmdDoctor],
  ["diagnose", "Diagnose fleet health and classify failing repositories", cmdDiagnose],
  ["guidance", "Audit merge guidance consistency across repositories", cmdGuidance],
  ["commandments", "Derive or revise external commandments for onboarded repositories", cmdCommandments],
  ["triage", "Inspect PR queue health and transition eligible PRs to for-review", cmdTriage],
  ["assist", "Escalate tricky PRs and generate expert-agent remediation briefs/worktrees", cmdAssist],
  ["labels", "Sync canonical WCAG-verified merge-god label colors across repositories", cmdLabels],
  ["status", "Show system status and statistics", cmdStatus],
  ["history", "Show trajectory timing and cost history", cmdHistory],
  ["repo", "Process the current repository queue", cmdCurrentRepo],
  ["pr", "Sync and process one pull request", (g) => cmdPrWorkflow(g, "pr")],
  ["resume", "Resume interrupted pull-request work", (g) => cmdPrWorkflow(g, "resume")],
  ["new-pr", "Prepare a branch or worktree and open a tagged draft PR", cmdNewPr],
  ["dashboard", "Run the real-time web dashboard", cmdDashboard],
  ["auto-deploy", "Supervise dashboard worker with automatic git pull, UI rebuild, and rolling restart", cmdAutoDeploy],
  ["eval-models", "Run Promptfoo multi-model comparison benchmark and persist results to AppStore", cmdEvalModels],
  ["analyze", "Analyze recurring PR failures and suggest repo validations & queue self-improvements", cmdAnalyze],
  ["duplicates", "Analyze duplicate pull requests", cmdDuplicates],
  ["run", "Run the configured repository queue", cmdPrLoop],
  ["workers", "Run the striped multi-repo worker pool", cmdWorkers],
  ["scan", "Scan PRs and sync their context", cmdScan],
  ["agent", "Run the agent on cached PR data", cmdAgent],
  ["pr-loop", "Run the bounded or continuous PR loop", cmdPrLoop],
  ["profile", "Profile a shallow PR inventory", cmdProfile],
  ["cohort", "Inspect or operate on an embark cohort", cmdCohort],
  ["send-approval", "Approve a waiting interactive loop", cmdSendApproval],
];

function globalArgs(command: Command, name: string, rest: string[]): GlobalArgs {
  const local = command.opts<CommanderGlobals>();
  const root = command.parent?.opts<CommanderGlobals>() ?? {};
  return {
    config: local.config ?? root.config,
    db: local.db ?? root.db,
    dryRun: local.dryRun === true || root.dryRun === true || dryRunFromEnv(),
    command: name,
    rest,
  };
}

function invoke(handler: CommandHandler, args: GlobalArgs): number {
  if (args.dryRun) enableDryRun();
  try {
    return handler(args);
  } catch (e) {
    if (isKeyboardInterrupt(e)) {
      logText("Interrupted by user", "warning");
      return 130;
    }
    logText(`Command failed: ${errMsg(e)}`, "error");
    return 1;
  }
}

function buildProgram(onResult: (status: number) => void): Command {
  const program = new Command()
    .name("merge-god")
    .description("Automated pull-request review and landing")
    .enablePositionalOptions()
    .showHelpAfterError()
    .option("--config <path>", "operator configuration file")
    .option("--db <path>", "state database file")
    .option("--dry-run", "trace reads and projected mutations without changing state", dryRunFromEnv())
    .addHelpText("after", `
Common workflows:
  merge-god --dry-run repo --once
  merge-god doctor
  merge-god pr 14
  merge-god new-pr feat/my-change --worktree ../my-change
  merge-god resume
  merge-god history --profile`);

  for (const [name, description, handler] of COMMANDS) {
    const command = program
      .command(name)
      .description(description)
      .allowUnknownOption(true)
      .allowExcessArguments(true)
      .argument("[args...]");
    for (const option of [
      new Option("--config <path>").hideHelp(),
      new Option("--db <path>").hideHelp(),
      new Option("--dry-run").hideHelp(),
    ]) command.addOption(option);
    command.action((rest: string[]) => {
      onResult(invoke(handler, globalArgs(command, name, rest)));
    });
  }
  return program;
}

export function main(argv = process.argv.slice(2)): number {
  if (argv.length === 0) {
    return invoke(cmdDashboard, {
      dryRun: dryRunFromEnv(),
      command: "dashboard",
      rest: [],
    });
  }
  let status = 0;
  const program = buildProgram((result) => {
    status = result;
  });
  program.exitOverride();
  try {
    program.parse(argv, { from: "user" });
  } catch (error) {
    if (error instanceof CommanderError) {
      return error.code === "commander.helpDisplayed" || error.code === "commander.help" ? 0 : 1;
    }
    throw error;
  }
  return status;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit(main());
}
