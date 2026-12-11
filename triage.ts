/**
 * Agent-driven PR triage & transition to `for-review` (or `for-landing`).
 *
 * Uses merge-god's normalized PR metadata (`StateTracker` / `@merge-god/github-sync`,
 * `activePrStateLabel`, and `suggestProcessingLabel`) to identify untagged open
 * non-draft PRs eligible for review and optionally apply the target label in
 * bounded batches.
 */

import { existsSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import YAML from "yaml";

import { ExecutionPolicy } from "./execution_policy";
import { CIStatus, PRState, getBranchesWithPRs, getPRCiStatus, getProcessingMode, type PullRequest } from "./models";
import { activePrStateLabel } from "./pr_state";
import { parseOperatorConfig } from "./schemas/config";
import { StateTracker } from "./state_tracker";

const WIP_LABELS = new Set(["wip", "work-in-process", "work in process"]);

export type TriageTargetLabel = "for-review" | "for-landing";

export type TriageQueueBucket =
  | "eligible_clean"
  | "eligible_conflicted"
  | "eligible_ci_failing"
  | "eligible_changes_requested"
  | "already_queued"
  | "blocked_state"
  | "draft"
  | "wip"
  | "duplicate"
  | "closed";

export interface TriageCandidate {
  repo_name: string;
  number: number;
  title: string;
  head_branch: string;
  base_branch: string;
  current_labels: string[];
  target_label: TriageTargetLabel;
  has_conflicts: boolean;
  ci_status: string;
  ci_failing: boolean;
  review_decision: string | null;
  queue_bucket: TriageQueueBucket;
  eligible: boolean;
  skip_reason: string | null;
  applied: boolean;
  error: string | null;
}

export interface RepoTriageResult {
  repo_name: string;
  repo_path: string;
  total_open_prs: number;
  eligible_count: number;
  applied_count: number;
  conflicted_count: number;
  ci_failing_count: number;
  changes_requested_count: number;
  blocked_state_count: number;
  candidates: TriageCandidate[];
  error: string | null;
}

export interface FleetTriageReport {
  generated_at: string;
  target_label: TriageTargetLabel;
  apply: boolean;
  limit_per_repo: number;
  summary: {
    repos_scanned: number;
    total_open_prs: number;
    total_eligible: number;
    total_applied: number;
    conflicted: number;
    ci_failing: number;
    changes_requested: number;
    blocked_state: number;
    by_bucket: Record<string, number>;
    errors: number;
  };
  repos: RepoTriageResult[];
}

/** Pure eligibility and semantic health classifier for transitioning an open PR. */
export function evaluatePrForTriage(
  repoName: string,
  pr: PullRequest,
  targetLabel: TriageTargetLabel = "for-review",
): TriageCandidate {
  const labelsLower = new Set(pr.labels.map((l) => l.trim().toLowerCase()));
  const ciStatus = getPRCiStatus(pr);
  const ciFailing = ciStatus === CIStatus.FAILURE;
  const hasConflicts = Boolean(pr.has_conflicts || pr.mergeable === false);
  const reviewDecision = pr.review_decision ?? null;
  const activeState = activePrStateLabel(pr.labels);
  const existingMode = getProcessingMode(pr);

  let skipReason: string | null = null;
  let queueBucket: TriageQueueBucket;

  if (pr.state !== PRState.OPEN) {
    skipReason = `state:${pr.state}`;
    queueBucket = "closed";
  } else if (pr.draft) {
    skipReason = "draft";
    queueBucket = "draft";
  } else if (labelsLower.has("duplicate")) {
    skipReason = "duplicate";
    queueBucket = "duplicate";
  } else if ([...WIP_LABELS].some((w) => labelsLower.has(w))) {
    skipReason = "wip";
    queueBucket = "wip";
  } else if (activeState !== null) {
    skipReason = `active_state:${activeState}`;
    queueBucket = "blocked_state";
  } else if (existingMode !== null) {
    skipReason = `already_labeled:${existingMode}`;
    queueBucket = "already_queued";
  } else if (hasConflicts) {
    queueBucket = "eligible_conflicted";
  } else if (reviewDecision === "CHANGES_REQUESTED") {
    queueBucket = "eligible_changes_requested";
  } else if (ciFailing) {
    queueBucket = "eligible_ci_failing";
  } else {
    queueBucket = "eligible_clean";
  }

  return {
    repo_name: repoName,
    number: pr.number,
    title: pr.title,
    head_branch: pr.head_branch,
    base_branch: pr.base_branch,
    current_labels: [...pr.labels],
    target_label: targetLabel,
    has_conflicts: hasConflicts,
    ci_status: ciStatus,
    ci_failing: ciFailing,
    review_decision: reviewDecision,
    queue_bucket: queueBucket,
    eligible: skipReason === null,
    skip_reason: skipReason,
    applied: false,
    error: null,
  };
}

export interface RunFleetTriageOptions {
  configPath: string;
  repoFilter?: string;
  targetLabel?: TriageTargetLabel;
  apply?: boolean;
  dryRun?: boolean;
  limitPerRepo?: number;
  policy?: ExecutionPolicy;
}

export async function runFleetTriage(options: RunFleetTriageOptions): Promise<FleetTriageReport> {
  const rawYaml = YAML.parse(readFileSync(options.configPath, "utf8"));
  const config = parseOperatorConfig(rawYaml);
  const targetLabel: TriageTargetLabel = options.targetLabel ?? "for-review";
  const apply = Boolean(options.apply) && !options.dryRun;
  const limitPerRepo = options.limitPerRepo ?? 5;
  const policy = options.policy ?? new ExecutionPolicy();

  const repoResults: RepoTriageResult[] = [];
  const byBucket: Record<string, number> = {};
  let totalOpenPrs = 0;
  let totalEligible = 0;
  let totalApplied = 0;
  let totalConflicted = 0;
  let totalCiFailing = 0;
  let totalChangesRequested = 0;
  let totalBlockedState = 0;
  let errorCount = 0;

  for (const entry of config.repos) {
    if (entry.enabled === false) continue;
    const repoPath = typeof entry.path === "string" ? entry.path : "";
    const name = typeof entry.name === "string" && entry.name.trim() ? entry.name : basename(repoPath || "unknown");
    if (options.repoFilter && name !== options.repoFilter) continue;

    if (!repoPath || !existsSync(repoPath)) {
      errorCount += 1;
      repoResults.push({
        repo_name: name,
        repo_path: repoPath,
        total_open_prs: 0,
        eligible_count: 0,
        applied_count: 0,
        conflicted_count: 0,
        ci_failing_count: 0,
        changes_requested_count: 0,
        blocked_state_count: 0,
        candidates: [],
        error: `Path does not exist: ${repoPath}`,
      });
      continue;
    }

    try {
      const tracker = new StateTracker(resolve(repoPath));
      const state = await tracker.buildRepositoryState({ fetchFirst: false, includeClosedPRs: false });
      const openPrs = getBranchesWithPRs(state)
        .map((b) => b.pr)
        .filter((pr): pr is PullRequest => pr !== null && pr.state === PRState.OPEN);

      const byNum = new Map<number, PullRequest>();
      for (const pr of openPrs) byNum.set(pr.number, pr);
      const sortedPrs = [...byNum.values()].sort((a, b) => a.number - b.number);

      const candidates = sortedPrs.map((pr) => evaluatePrForTriage(name, pr, targetLabel));
      const eligible = candidates.filter((c) => c.eligible);
      const conflictedCount = candidates.filter((c) => c.has_conflicts).length;
      const ciFailingCount = candidates.filter((c) => c.ci_failing).length;
      const changesRequestedCount = candidates.filter((c) => c.review_decision === "CHANGES_REQUESTED").length;
      const blockedStateCount = candidates.filter((c) => c.queue_bucket === "blocked_state").length;

      totalOpenPrs += sortedPrs.length;
      totalEligible += eligible.length;
      totalConflicted += conflictedCount;
      totalCiFailing += ciFailingCount;
      totalChangesRequested += changesRequestedCount;
      totalBlockedState += blockedStateCount;
      for (const c of candidates) {
        byBucket[c.queue_bucket] = (byBucket[c.queue_bucket] ?? 0) + 1;
      }

      let appliedInRepo = 0;
      if (apply && eligible.length > 0) {
        policy.runCommandSync(
          "gh",
          [
            "label",
            "create",
            targetLabel,
            "--color",
            targetLabel === "for-review" ? "0E8A16" : "1D76DB",
            "--description",
            targetLabel === "for-review"
              ? "Automated review and targeted improvements by merge-god"
              : "Automated landing and merge by merge-god",
            "--force",
          ],
          { cwd: repoPath, timeoutMs: 15_000 },
        );

        for (const candidate of eligible.slice(0, limitPerRepo)) {
          const res = policy.runCommandSync(
            "gh",
            ["pr", "edit", String(candidate.number), "--add-label", targetLabel],
            { cwd: repoPath, timeoutMs: 15_000 },
          );
          if (res.status === 0) {
            candidate.applied = true;
            appliedInRepo += 1;
            totalApplied += 1;
          } else {
            candidate.error = (res.stderr || `gh pr edit exited ${res.status}`).trim();
            errorCount += 1;
          }
        }
      }

      repoResults.push({
        repo_name: name,
        repo_path: repoPath,
        total_open_prs: sortedPrs.length,
        eligible_count: eligible.length,
        applied_count: appliedInRepo,
        conflicted_count: conflictedCount,
        ci_failing_count: ciFailingCount,
        changes_requested_count: changesRequestedCount,
        blocked_state_count: blockedStateCount,
        candidates,
        error: null,
      });
    } catch (e) {
      errorCount += 1;
      repoResults.push({
        repo_name: name,
        repo_path: repoPath,
        total_open_prs: 0,
        eligible_count: 0,
        applied_count: 0,
        conflicted_count: 0,
        ci_failing_count: 0,
        changes_requested_count: 0,
        blocked_state_count: 0,
        candidates: [],
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  return {
    generated_at: new Date().toISOString(),
    target_label: targetLabel,
    apply,
    limit_per_repo: limitPerRepo,
    summary: {
      repos_scanned: repoResults.length,
      total_open_prs: totalOpenPrs,
      total_eligible: totalEligible,
      total_applied: totalApplied,
      conflicted: totalConflicted,
      ci_failing: totalCiFailing,
      changes_requested: totalChangesRequested,
      blocked_state: totalBlockedState,
      by_bucket: byBucket,
      errors: errorCount,
    },
    repos: repoResults,
  };
}
