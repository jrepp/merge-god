/**
 * Expert PR Remediation Handoff (`merge-god assist`).
 *
 * Surfaces stuck/tricky PRs (`merge:failed`, `merge:blocked`, conflicted, or
 * CI-failing), compiles self-contained remediation briefs for external expert
 * agents (Claude Code, OpenCode, Codex, specialist pi sessions), and optionally
 * prepares an isolated detached worktree on the PR head ref.
 */

import { existsSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { basename, resolve } from "node:path";
import YAML from "yaml";
import { parseOperatorConfig } from "./schemas/config";
import { StateTracker } from "./state_tracker";
import { getBranchesWithPRs, type PullRequest } from "./models";
import { activePrStateLabel } from "./pr_state";
import {
  DEFAULT_EXTERNAL_COMMANDMENTS_DIR,
  loadOrDeriveExternalCommandments,
} from "./external_commandments";
import { discoverRepoSkills } from "./guidance_audit";
import { GitOps } from "./git_ops";

export type TrickyPrReason =
  | "merge_failed"
  | "merge_blocked"
  | "stale_processing"
  | "conflicted"
  | "ci_failing"
  | "changes_requested";

export interface TrickyPrItem {
  repo_name: string;
  repo_path: string;
  pr_number: number;
  title: string;
  url: string;
  head_branch: string;
  base_branch: string;
  state_label: string | null;
  reasons: TrickyPrReason[];
  priority_score: number;
  failed_checks: string[];
  updated_at: string | null;
}

export interface PriorAttemptSummary {
  id: number;
  action_type: string;
  success: boolean;
  error_message: string | null;
  started_at: string | null;
  completed_at: string | null;
  duration_seconds: number | null;
}

export interface ExpertRemediationBrief {
  generated_at: string;
  repo_name: string;
  repo_path: string;
  pr: {
    number: number;
    title: string;
    url: string;
    head_branch: string;
    base_branch: string;
    author: string | null;
    state_label: string | null;
    labels: string[];
    has_conflicts: boolean;
    review_decision: string | null;
    failed_checks: Array<{ name: string; conclusion: string | null; details_url: string | null }>;
  };
  reasons: TrickyPrReason[];
  prior_attempts: PriorAttemptSummary[];
  commandments: {
    source: string;
    revision: number;
    verification_commands: string[];
    rules: string[];
  };
  discovered_skills: string[];
  worktree_path: string | null;
  handback_commands: string[];
}

export function classifyTrickyPr(pr: PullRequest): { reasons: TrickyPrReason[]; priorityScore: number } {
  const reasons: TrickyPrReason[] = [];
  let score = 0;
  const stateLabel = activePrStateLabel(pr.labels ?? []);
  const failedChecks = pr.ci_checks.filter((c) => c.status === "failure");

  if (stateLabel === "merge:failed") {
    reasons.push("merge_failed");
    score += 100;
  } else if (stateLabel === "merge:blocked") {
    reasons.push("merge_blocked");
    score += 90;
  } else if (stateLabel === "merge:processing") {
    reasons.push("stale_processing");
    score += 70;
  }

  if (pr.has_conflicts || pr.mergeable === false) {
    reasons.push("conflicted");
    score += 50;
  }
  if (failedChecks.length > 0) {
    reasons.push("ci_failing");
    score += 40 + Math.min(20, failedChecks.length * 5);
  }
  if (pr.review_decision === "CHANGES_REQUESTED") {
    reasons.push("changes_requested");
    score += 25;
  }

  return { reasons, priorityScore: score };
}

export function loadPriorAttemptsFromDb(
  dbPath: string,
  repoName: string,
  prNumber: number,
  limit = 5,
): PriorAttemptSummary[] {
  if (!existsSync(dbPath)) return [];
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        `SELECT id, action_type, success, error_message, started_at, completed_at, duration_seconds
         FROM processing_history
         WHERE repo_name = ? AND pr_number = ?
         ORDER BY id DESC
         LIMIT ?`,
      )
      .all(repoName, prNumber, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: Number(r["id"] ?? 0),
      action_type: String(r["action_type"] ?? "unknown"),
      success: Number(r["success"] ?? 0) === 1,
      error_message: typeof r["error_message"] === "string" ? r["error_message"] : null,
      started_at: typeof r["started_at"] === "string" ? r["started_at"] : null,
      completed_at: typeof r["completed_at"] === "string" ? r["completed_at"] : null,
      duration_seconds: typeof r["duration_seconds"] === "number" ? r["duration_seconds"] : null,
    }));
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}

export async function discoverTrickyPrs(options: {
  configPath: string;
  repoFilter?: string;
  limit?: number;
}): Promise<TrickyPrItem[]> {
  const cfg = parseOperatorConfig(YAML.parse(readFileSync(options.configPath, "utf8")));
  const items: TrickyPrItem[] = [];

  for (const entry of cfg.repos) {
    if (entry.enabled === false || !entry.path || !existsSync(entry.path)) continue;
    const repoName = entry.name ?? basename(entry.path);
    if (options.repoFilter && repoName !== options.repoFilter) continue;

    try {
      const tracker = new StateTracker(entry.path);
      const state = await tracker.buildRepositoryState({ fetchFirst: false, includeClosedPRs: false });
      for (const b of getBranchesWithPRs(state)) {
        const pr = b.pr;
        if (!pr || pr.state !== "open" || pr.draft) continue;
        const { reasons, priorityScore } = classifyTrickyPr(pr);
        if (reasons.length === 0) continue;
        items.push({
          repo_name: repoName,
          repo_path: entry.path,
          pr_number: pr.number,
          title: pr.title,
          url: pr.url,
          head_branch: pr.head_branch,
          base_branch: pr.base_branch,
          state_label: activePrStateLabel(pr.labels ?? []),
          reasons,
          priority_score: priorityScore,
          failed_checks: pr.ci_checks.filter((c) => c.status === "failure").map((c) => c.name),
          updated_at: pr.updated_at ? pr.updated_at.toISOString() : null,
        });
      }
    } catch {
      // skip unreachable repo during fleet assist scan
    }
  }

  items.sort((a, b) => b.priority_score - a.priority_score || a.pr_number - b.pr_number);
  return typeof options.limit === "number" && options.limit > 0 ? items.slice(0, options.limit) : items;
}

export async function buildExpertRemediationBrief(options: {
  configPath: string;
  dbPath: string;
  repoName: string;
  prNumber: number;
  prepareWorktree?: boolean;
}): Promise<ExpertRemediationBrief> {
  const cfg = parseOperatorConfig(YAML.parse(readFileSync(options.configPath, "utf8")));
  const entry = cfg.repos.find((r) => (r.name ?? basename(r.path ?? "")) === options.repoName);
  if (!entry || !entry.path) {
    throw new Error(`Repository not found in config: ${options.repoName}`);
  }

  const tracker = new StateTracker(entry.path);
  const state = await tracker.buildRepositoryState({ fetchFirst: false, includeClosedPRs: false });
  const match = getBranchesWithPRs(state).find((b) => b.pr?.number === options.prNumber)?.pr;
  if (!match) {
    throw new Error(`Open PR #${options.prNumber} not found in ${options.repoName}`);
  }

  const { reasons } = classifyTrickyPr(match);
  const stateLabel = activePrStateLabel(match.labels ?? []);
  const priorAttempts = loadPriorAttemptsFromDb(options.dbPath, options.repoName, options.prNumber);
  const cmdDir = cfg.commandments_dir ?? DEFAULT_EXTERNAL_COMMANDMENTS_DIR;
  const loadedCmd = loadOrDeriveExternalCommandments({
    repoName: options.repoName,
    repoPath: entry.path,
    explicitPath: entry.external_commandments,
    commandmentsDir: cmdDir,
    persist: false,
  });
  const { skills } = discoverRepoSkills(entry.path);

  let worktreePath: string | null = null;
  if (options.prepareWorktree) {
    const gitOps = new GitOps(entry.path);
    const ref = `refs/merge-god/assist-pr-${options.prNumber}`;
    gitOps.runGit(["fetch", "origin", `+refs/pull/${options.prNumber}/head:${ref}`], { timeout: 120 });
    const wt = gitOps.createDetachedWorktree(ref);
    worktreePath = wt.path;
  }

  const handbackCommands: string[] = [
    `git push origin HEAD:refs/heads/${match.head_branch}`,
  ];
  if (stateLabel) {
    handbackCommands.push(`gh pr edit ${match.number} --remove-label "${stateLabel}"`);
  }
  handbackCommands.push(
    `npx tsx merge-god.ts commandments revise --repo "${options.repoName}" --kind ci_failure --summary "<root cause learned>"`,
    `curl -X POST "http://127.0.0.1:4173/api/repos/${encodeURIComponent(options.repoName)}/restart"`,
  );

  return {
    generated_at: new Date().toISOString(),
    repo_name: options.repoName,
    repo_path: resolve(entry.path),
    pr: {
      number: match.number,
      title: match.title,
      url: match.url,
      head_branch: match.head_branch,
      base_branch: match.base_branch,
      author: match.author ?? null,
      state_label: stateLabel,
      labels: [...(match.labels ?? [])],
      has_conflicts: Boolean(match.has_conflicts || match.mergeable === false),
      review_decision: match.review_decision ?? null,
      failed_checks: match.ci_checks
        .filter((c) => c.status === "failure")
        .map((c) => ({ name: c.name, conclusion: c.conclusion ?? null, details_url: c.details_url ?? null })),
    },
    reasons,
    prior_attempts: priorAttempts,
    commandments: {
      source: loadedCmd.filePath,
      revision: loadedCmd.doc.revision,
      verification_commands: loadedCmd.doc.verification_commands,
      rules: loadedCmd.doc.rules,
    },
    discovered_skills: skills,
    worktree_path: worktreePath,
    handback_commands: handbackCommands,
  };
}

export function formatExpertRemediationPrompt(brief: ExpertRemediationBrief): string {
  const lines: string[] = [
    `# Expert PR Remediation Handoff — ${brief.repo_name} #${brief.pr.number}`,
    "",
    `- **Title:** ${brief.pr.title}`,
    `- **URL:** ${brief.pr.url}`,
    `- **Branch:** \`${brief.pr.head_branch}\` → \`${brief.pr.base_branch}\``,
    `- **State Label:** ${brief.pr.state_label ?? "none"}`,
    `- **Escalation Reasons:** ${brief.reasons.join(", ") || "manual_escalation"}`,
    `- **Conflicts:** ${brief.pr.has_conflicts ? "YES — resolve against base branch first" : "none detected"}`,
    `- **Worktree:** ${brief.worktree_path ? `\`${brief.worktree_path}\`` : `\`${brief.repo_path}\` (use an isolated worktree)`}`,
    "",
  ];

  if (brief.pr.failed_checks.length > 0) {
    lines.push("## Failing CI Checks");
    for (const c of brief.pr.failed_checks) {
      lines.push(`- \`${c.name}\` (${c.conclusion ?? "failure"})${c.details_url ? ` — ${c.details_url}` : ""}`);
    }
    lines.push("");
  }

  if (brief.prior_attempts.length > 0) {
    lines.push("## Prior merge-god Attempts");
    for (const a of brief.prior_attempts) {
      lines.push(
        `- [${a.success ? "SUCCESS" : "FAILED"}] ${a.action_type} (${a.started_at ?? "?"})${a.error_message ? `: ${a.error_message}` : ""}`,
      );
    }
    lines.push("");
  }

  lines.push(`## Repo Commandments (rev ${brief.commandments.revision})`);
  if (brief.commandments.verification_commands.length > 0) {
    lines.push(`- **Verify with:** ${brief.commandments.verification_commands.map((c) => `\`${c}\``).join(", ")}`);
  }
  for (const r of brief.commandments.rules.slice(0, 12)) {
    lines.push(`- ${r}`);
  }
  lines.push("");

  lines.push("## Handback to merge-god When Fixed");
  lines.push("```bash");
  for (const cmd of brief.handback_commands) {
    lines.push(cmd);
  }
  lines.push("```");
  return lines.join("\n");
}
