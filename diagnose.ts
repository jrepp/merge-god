/**
 * Fleet diagnostics and Admin Remediation CLI support (PRD-013 UJ-3).
 *
 * Inspects configured repositories, local git worktree cleanliness, SQLite
 * processing history, and optional live dashboard snapshot to classify faults
 * into target-repo vs. operator-env vs. merge-god-platform ownership.
 */

import { existsSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import YAML from "yaml";

import { AppStore } from "./app_store";
import { ExecutionPolicy } from "./execution_policy";
import { redactReviewerText } from "./reviewer_privacy_model";
import { parseOperatorConfig } from "./schemas/config";

export type FaultCategory =
  | "healthy"
  | "disabled"
  | "missing_path"
  | "not_git_repo"
  | "dirty_worktree"
  | "auth"
  | "github_api"
  | "git"
  | "agent"
  | "platform";

export type FaultOwnership = "none" | "target_repo" | "operator_env" | "merge_god_platform";

export interface RepoDiagnostic {
  name: string;
  path: string;
  enabled: boolean;
  healthy: boolean;
  category: FaultCategory;
  ownership: FaultOwnership;
  summary: string;
  dirty_files: string[];
  last_dashboard_status: string | null;
  last_error: string | null;
  recommended_commands: string[];
}

export interface FleetDiagnosticReport {
  generated_at: string;
  config_path: string;
  db_path: string;
  bundle_redacted: boolean;
  summary: {
    total: number;
    enabled: number;
    healthy: number;
    failing: number;
    by_category: Record<string, number>;
    by_ownership: Record<string, number>;
  };
  repos: RepoDiagnostic[];
  next_actions: string[];
}

export interface ClassifyFaultResult {
  category: FaultCategory;
  ownership: FaultOwnership;
}

/** Pure error classifier distinguishing target-repo, operator-env, and merge-god platform faults. */
export function classifyDiagnosticError(errorText: string): ClassifyFaultResult {
  const lower = errorText.toLowerCase();
  if (
    lower.includes("field must have selections") ||
    lower.includes("typeerror") ||
    lower.includes("referenceerror") ||
    lower.includes("syntaxerror") ||
    lower.includes("zoderror")
  ) {
    return { category: "platform", ownership: "merge_god_platform" };
  }
  if (
    lower.includes("401") ||
    lower.includes("403") ||
    lower.includes("bad credentials") ||
    lower.includes("not authenticated") ||
    lower.includes("gh auth")
  ) {
    return { category: "auth", ownership: "operator_env" };
  }
  if (lower.includes("graphql") || lower.includes("octokit") || lower.includes("rate limit")) {
    return { category: "github_api", ownership: "operator_env" };
  }
  if (
    lower.includes("tracked worktree changes") ||
    lower.includes("would be overwritten by checkout")
  ) {
    return { category: "dirty_worktree", ownership: "target_repo" };
  }
  if (
    lower.includes("git fetch") ||
    lower.includes("git checkout") ||
    lower.includes("timed out") ||
    lower.includes("merge conflict")
  ) {
    return { category: "git", ownership: "target_repo" };
  }
  if (lower.includes("pi exited") || lower.includes("agent")) {
    return { category: "agent", ownership: "merge_god_platform" };
  }
  return { category: "platform", ownership: "merge_god_platform" };
}

export function trackedDirtyFiles(porcelainOutput: string): string[] {
  return porcelainOutput
    .split("\n")
    .filter((line) => line.length >= 3 && !line.startsWith("??"))
    .map((line) => line.trim());
}

export interface LiveRepoHint {
  status?: string;
  state_load_error?: string | null;
  workflow_state_error?: string | null;
  current_action?: string | null;
}

export interface DiagnoseFleetOptions {
  configPath: string;
  dbPath: string;
  repoFilter?: string;
  bundle?: boolean;
  liveHints?: Record<string, LiveRepoHint>;
  policy?: ExecutionPolicy;
}

export function diagnoseFleet(options: DiagnoseFleetOptions): FleetDiagnosticReport {
  const policy = options.policy ?? new ExecutionPolicy();
  const bundle = Boolean(options.bundle);
  const rawYaml = YAML.parse(readFileSync(options.configPath, "utf8"));
  const config = parseOperatorConfig(rawYaml);

  let appStore: AppStore | null = null;
  if (existsSync(options.dbPath)) {
    try {
      appStore = new AppStore(options.dbPath);
    } catch {
      appStore = null;
    }
  }

  const sanitize = (text: string): string => (bundle ? redactReviewerText(text) : text);

  const repos: RepoDiagnostic[] = [];
  for (const entry of config.repos) {
    const repoPath = typeof entry.path === "string" ? entry.path : "";
    const name = typeof entry.name === "string" && entry.name.trim() ? entry.name : basename(repoPath || "unknown");
    if (options.repoFilter && name !== options.repoFilter) continue;

    const enabled = entry.enabled !== false;
    const displayPath = bundle ? `<repo:${name}>` : repoPath;

    if (!enabled) {
      repos.push({
        name,
        path: displayPath,
        enabled: false,
        healthy: true,
        category: "disabled",
        ownership: "none",
        summary: "Repository is disabled in config.yaml.",
        dirty_files: [],
        last_dashboard_status: "disabled",
        last_error: null,
        recommended_commands: [],
      });
      continue;
    }

    const live = options.liveHints?.[name];
    let lastStatus: string | null = live?.status ?? null;
    let lastError: string | null = live?.state_load_error ?? live?.workflow_state_error ?? null;

    if (appStore) {
      try {
        const dashState = appStore.getDashboardState(name);
        if (!lastStatus && dashState && typeof dashState["status"] === "string") {
          lastStatus = dashState["status"];
        }
        const history = appStore.getProcessingHistory(name, null, 1);
        const latest = history[0];
        if (!lastError && latest && latest["completed_at"] && !latest["success"] && typeof latest["error_message"] === "string") {
          lastError = latest["error_message"];
        }
      } catch {
        // non-fatal DB read
      }
    }

    if (!repoPath || !existsSync(repoPath)) {
      repos.push({
        name,
        path: displayPath,
        enabled: true,
        healthy: false,
        category: "missing_path",
        ownership: "operator_env",
        summary: `Configured repository path does not exist: ${displayPath}`,
        dirty_files: [],
        last_dashboard_status: lastStatus,
        last_error: lastError ? sanitize(lastError) : null,
        recommended_commands: [`Update repos[].path for ${name} in config.yaml`],
      });
      continue;
    }

    const gitCheck = policy.runCommandSync("git", ["-C", repoPath, "rev-parse", "--is-inside-work-tree"], {
      timeoutMs: 5000,
    });
    if (gitCheck.status !== 0) {
      repos.push({
        name,
        path: displayPath,
        enabled: true,
        healthy: false,
        category: "not_git_repo",
        ownership: "operator_env",
        summary: `Path is not a git worktree: ${displayPath}`,
        dirty_files: [],
        last_dashboard_status: lastStatus,
        last_error: lastError ? sanitize(lastError) : null,
        recommended_commands: [`Verify git checkout at ${displayPath}`],
      });
      continue;
    }

    const statusRes = policy.runCommandSync("git", ["-C", repoPath, "status", "--porcelain"], {
      timeoutMs: 5000,
    });
    const dirtyFiles = statusRes.status === 0 ? trackedDirtyFiles(statusRes.stdout) : [];

    // Prioritize platform/API errors if present, then dirty worktrees, then crashed status
    if (lastError) {
      const classified = classifyDiagnosticError(lastError);
      const recs =
        classified.ownership === "merge_god_platform"
          ? [
              `Inspect failing code path in merge-god and add a regression test`,
              `npx tsx merge-god.ts --dry-run run ${name}`,
            ]
          : classified.category === "auth"
            ? [`gh auth status`, `gh auth login`]
            : [`npx tsx pr-loop.ts ${displayPath} --max-iterations 1 --dry-run`];
      if (dirtyFiles.length > 0) {
        recs.push(`git -C ${displayPath} status -s && git -C ${displayPath} stash push -m "merge-god-admin-remediation"`);
      }
      repos.push({
        name,
        path: displayPath,
        enabled: true,
        healthy: false,
        category: classified.category,
        ownership: classified.ownership,
        summary: sanitize(lastError.replace(/\s+/g, " ").slice(0, 180)),
        dirty_files: dirtyFiles.slice(0, 20),
        last_dashboard_status: lastStatus,
        last_error: sanitize(lastError),
        recommended_commands: recs,
      });
      continue;
    }

    if (dirtyFiles.length > 0) {
      repos.push({
        name,
        path: displayPath,
        enabled: true,
        healthy: false,
        category: "dirty_worktree",
        ownership: "target_repo",
        summary: `${dirtyFiles.length} tracked dirty file(s) block queue synchronization.`,
        dirty_files: dirtyFiles.slice(0, 20),
        last_dashboard_status: lastStatus,
        last_error: null,
        recommended_commands: [
          `git -C ${displayPath} status -s`,
          `git -C ${displayPath} stash push -m "merge-god-admin-remediation"`,
          `npx tsx pr-loop.ts ${displayPath} --max-iterations 1 --dry-run`,
        ],
      });
      continue;
    }

    if (lastStatus === "crashed" || (lastStatus && lastStatus.startsWith("error:"))) {
      const detail = lastStatus.startsWith("error:") ? lastStatus.slice(6).trim() : "Monitor process crashed";
      const classified = classifyDiagnosticError(detail);
      repos.push({
        name,
        path: displayPath,
        enabled: true,
        healthy: false,
        category: classified.category,
        ownership: classified.ownership,
        summary: sanitize(detail),
        dirty_files: [],
        last_dashboard_status: lastStatus,
        last_error: sanitize(detail),
        recommended_commands: [`npx tsx pr-loop.ts ${displayPath} --max-iterations 1 --dry-run`],
      });
      continue;
    }

    repos.push({
      name,
      path: displayPath,
      enabled: true,
      healthy: true,
      category: "healthy",
      ownership: "none",
      summary: "Worktree clean and no recorded failures.",
      dirty_files: [],
      last_dashboard_status: lastStatus,
      last_error: null,
      recommended_commands: [],
    });
  }

  const byCategory: Record<string, number> = {};
  const byOwnership: Record<string, number> = {};
  let enabledCount = 0;
  let healthyCount = 0;
  let failingCount = 0;

  for (const r of repos) {
    byCategory[r.category] = (byCategory[r.category] ?? 0) + 1;
    if (r.enabled) {
      enabledCount += 1;
      byOwnership[r.ownership] = (byOwnership[r.ownership] ?? 0) + 1;
      if (r.healthy) healthyCount += 1;
      else failingCount += 1;
    }
  }

  const nextActions: string[] = [];
  if ((byOwnership["merge_god_platform"] ?? 0) > 0) {
    nextActions.push("Platform faults detected in merge-god: inspect last_error, add a regression test, and ship a fix PR.");
  }
  if ((byCategory["dirty_worktree"] ?? 0) > 0) {
    nextActions.push("Dirty worktrees detected: commit, stash, or move tracked changes in failing target repos before re-running.");
  }
  if ((byCategory["auth"] ?? 0) > 0) {
    nextActions.push("Authentication faults detected: verify `gh auth status` and token scopes.");
  }

  return {
    generated_at: new Date().toISOString(),
    config_path: bundle ? "<config.yaml>" : resolve(options.configPath),
    db_path: bundle ? "<merge-god-state.db>" : resolve(options.dbPath),
    bundle_redacted: bundle,
    summary: {
      total: repos.length,
      enabled: enabledCount,
      healthy: healthyCount,
      failing: failingCount,
      by_category: byCategory,
      by_ownership: byOwnership,
    },
    repos,
    next_actions: nextActions,
  };
}
