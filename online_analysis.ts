#!/usr/bin/env node
/**
 * Online failure-pattern analysis, validation pushback proposals, and
 * self-improving merge-queue recommendations.
 *
 * Analyzes `processing_history`, `model_attempts`, `model_eval_runs`, and
 * `notifications` from AppStore to:
 *   1. Classify recurring PR failures into actionable root-cause patterns.
 *   2. Rank chronic-failure repositories and repeatedly failing PRs.
 *   3. Suggest concrete validations and repo improvements to push back.
 *   4. Recommend self-improving merge-queue adjustments (commandment rules,
 *      preferred model provider, run pattern, and budget/timeout tuning).
 */

import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  AppStore,
  type ModelEvalRunRecord,
  type ModelProviderMetric,
  type NotificationRecord,
  type ProcessingHistorySummaryRow,
} from "./app_store";

import { isComplianceFailureText, isSecurityFailureText } from "./pr_state";

export type FailureCategory =
  | "process_terminated_sigterm"
  | "merge_strategy_mismatch"
  | "missing_human_approval"
  | "unmerged_after_success"
  | "security_failure"
  | "compliance_failure"
  | "missing_mg_complete"
  | "timeout_or_stall"
  | "ci_or_test_failure"
  | "merge_conflict"
  | "context_or_git_error"
  | "database_or_infra"
  | "unknown";

export interface FailurePatternSummary {
  category: FailureCategory;
  count: number;
  share_pct: number;
  sample_errors: string[];
}

export interface RepoPushbackProposal {
  repo_name: string;
  total_runs: number;
  failures: number;
  successes: number;
  failure_rate_pct: number;
  avg_duration_sec: number;
  dominant_category: FailureCategory;
  chronic_prs: Array<{ pr_number: number; failures: number; last_error: string | null }>;
  suggested_validations: string[];
  suggested_commandment_rules: string[];
  suggested_queue_tuning: string[];
  pushback_issue_title: string;
  pushback_issue_body: string;
}

export interface OnlineAnalysisReport {
  generated_at: string;
  window_runs: number;
  total_failures: number;
  total_successes: number;
  overall_success_rate_pct: number;
  recommended_model: { provider: string; model: string; reason: string } | null;
  failure_patterns: FailurePatternSummary[];
  repo_proposals: RepoPushbackProposal[];
  queue_self_improvements: string[];
}

export function classifyFailureCategory(errorMessage: string | null | undefined): FailureCategory {
  const msg = (errorMessage ?? "").toLowerCase();
  if (!msg.trim()) return "unknown";
  if (msg.includes("exited 143") || msg.includes("sigterm") || msg.includes("exited 137") || msg.includes("sigkill")) {
    return "process_terminated_sigterm";
  }
  if (
    msg.includes("allow_merge_commit=false") ||
    msg.includes("merge commits are not allowed") ||
    msg.includes("merge-commit strategy") ||
    msg.includes("squash merges are not allowed")
  ) {
    return "merge_strategy_mismatch";
  }
  if (
    msg.includes("review_required") ||
    msg.includes("cannot self-approve") ||
    msg.includes("code-owner approval") ||
    msg.includes("owner action required")
  ) {
    return "missing_human_approval";
  }
  if (msg.includes("pr is open and unmerged") || msg.includes("pr remains open")) {
    return "unmerged_after_success";
  }
  if (isSecurityFailureText(msg)) return "security_failure";
  if (isComplianceFailureText(msg)) return "compliance_failure";
  if (msg.includes("mg_complete") || msg.includes("without reporting")) return "missing_mg_complete";
  if (msg.includes("timeout") || msg.includes("timed out") || msg.includes("stall") || msg.includes("budget")) {
    return "timeout_or_stall";
  }
  if (msg.includes("conflict") || msg.includes("rebase") || msg.includes("mergeable")) return "merge_conflict";
  if (
    msg.includes("ci ") ||
    msg.includes("check") ||
    msg.includes("lint") ||
    msg.includes("test") ||
    msg.includes("build") ||
    msg.includes("compile")
  ) {
    return "ci_or_test_failure";
  }
  if (msg.includes("context") || msg.includes("git ") || msg.includes("fetch") || msg.includes("worktree")) {
    return "context_or_git_error";
  }
  if (msg.includes("database is locked") || msg.includes("sqlite") || msg.includes("econnrefused") || msg.includes("403") || msg.includes("401")) {
    return "database_or_infra";
  }
  return "unknown";
}

function recommendationsForCategory(
  repoName: string,
  category: FailureCategory,
  avgDurationSec: number,
): {
  validations: string[];
  commandments: string[];
  queueTuning: string[];
} {
  switch (category) {
    case "process_terminated_sigterm":
      return {
        validations: [
          "Provide a fast scoped test/lint command for changed packages so agent validation completes well inside the 15-minute runtime budget instead of hitting SIGTERM.",
          "Split oversized dependency or refactor PRs into smaller independently verifiable PRs.",
        ],
        commandments: [
          "Run only package-scoped tests/linters matching touched files; never run full-monorepo builds unless explicitly required.",
          "Commit incremental progress early and call mg_complete before approaching the agent time budget.",
        ],
        queueTuning: [
          `Chronic-PR circuit breaker will automatically cool down ${repoName} PRs failing >=3 consecutive times; consider assigning the faster model provider for ${repoName}.`,
        ],
      };
    case "merge_strategy_mismatch":
      return {
        validations: [
          "Verify repository branch protection / merge settings (`allow_merge_commit`, `allow_squash_merge`, `allow_rebase_merge`) match documented landing guidelines.",
        ],
        commandments: [
          "Always use the repository's auto-detected merge strategy (`--squash`, `--rebase`, or `--merge`) rather than hardcoding `--merge`.",
        ],
        queueTuning: [
          `Auto-detected merge strategy is now active; re-run ${repoName} PRs once to clear legacy strategy failures.`,
        ],
      };
    case "missing_human_approval":
      return {
        validations: [
          "Configure CODEOWNERS and reviewer auto-assignment so PRs labeled `for-landing` receive timely human review before entering the landing queue.",
        ],
        commandments: [
          "When GitHub reports REVIEW_REQUIRED and the bot/author cannot self-approve, do not loop; label `merge:needs-human` and call mg_complete.",
        ],
        queueTuning: [
          `Keep PRs in \`for-review\` until human approval is granted, then promote to \`for-landing\`.`,
        ],
      };
    case "unmerged_after_success":
      return {
        validations: [
          "Ensure required status checks complete promptly and branch protection rules do not require manual post-CI steps.",
        ],
        commandments: [
          "In `for-landing` mode, verify `gh pr view --json state` is MERGED before reporting success in mg_complete; if blocked, report the exact blocker.",
        ],
        queueTuning: [
          `Inspect branch protection / required checks on ${repoName} to see why post-agent merge was rejected.`,
        ],
      };
    case "security_failure":
      return {
        validations: [
          "Expose a fast local security/SAST check command (e.g. gosec/trivy/secret-scan) so PRs failing security gates can be reproduced and fixed locally.",
        ],
        commandments: [
          "Never suppress or bypass security scanner findings without maintainer sign-off; label `failed:security` and report the exact CVE/finding in mg_complete.",
        ],
        queueTuning: [
          `PRs hitting security findings on ${repoName} are automatically labeled \`failed:security\` for prioritized security triage.`,
        ],
      };
    case "compliance_failure":
      return {
        validations: [
          "Document required SOX / compliance PR metadata (tracking ticket link, release labels, DCO sign-off, audit checks) in PR templates so compliance checks pass on first submission.",
        ],
        commandments: [
          "Do not fabricate Jira/tracking links or compliance attestations; label `failed:compliance` and name the missing compliance requirement in mg_complete.",
        ],
        queueTuning: [
          `PRs failing SOX/compliance gates on ${repoName} are automatically labeled \`failed:compliance\` to avoid wasteful retries.`,
        ],
      };
    case "missing_mg_complete":
      return {
        validations: [
          "Provide a fast single-package test/lint target (e.g. `just check-changed` or scoped test script) so automated agents finish well within budget and always reach finalization.",
          "Document the exact minimal verification command for changed files in AGENTS.md or CONTRIBUTING.md.",
        ],
        commandments: [
          "Run only targeted verification for changed packages before committing; reserve time to call mg_complete with a concise summary.",
          "When remaining budget is low or verification stalls, stop iterating and call mg_complete with partial progress and remaining blockers.",
        ],
        queueTuning: [
          avgDurationSec > 600
            ? `Average run duration on ${repoName} is ${Math.round(avgDurationSec)}s — prefer the faster model provider or increase max_agent_minutes.`
            : `Ensure auto-finalization fallback is active and add a Promptfoo regression scenario for ${repoName}'s verification workflow.`,
        ],
      };
    case "ci_or_test_failure":
      return {
        validations: [
          "Add a local pre-push validation script mirroring required CI checks (lint + typecheck + unit tests) so PR failures are caught before pushing.",
          "Group high-fanout CI matrix checks by package/domain and emit concise root-cause failure summaries in job logs.",
        ],
        commandments: [
          "Before pushing, run the repository's local lint/typecheck/unit-test gate matching the failing CI job.",
          "Group multiple failing CI checks by root cause and fix the highest-leverage break first.",
        ],
        queueTuning: [
          `Add an anonymized CI-failure test case for ${repoName} to evals/promptfoo/model-comparison.yaml.`,
        ],
      };
    case "merge_conflict":
      return {
        validations: [
          "Reduce shared generated-file churn (lockfiles, schema indices, barrel files) or add a deterministic regeneration script (`just generate`) runnable after rebase.",
          "Enable automatic rebase/update-branch checks on high-churn base files.",
        ],
        commandments: [
          "Rebase onto the latest base branch first and regenerate derived/generated files rather than hand-merging diffs.",
        ],
        queueTuning: [
          `Prioritize landing small PRs in ${repoName} before large refactors to reduce rebase conflict cascades.`,
        ],
      };
    case "timeout_or_stall":
      return {
        validations: [
          "Cache build/test artifacts and add a fast `--short` / scoped test target so PR validation finishes in <3 minutes.",
        ],
        commandments: [
          "Avoid full-repository rebuilds; run scoped verification on touched packages and cap individual commands to 3 minutes.",
        ],
        queueTuning: [
          `Consider switching ${repoName} to the lower-latency model provider and verifying shared Go/Rust/Node build caches.`,
        ],
      };
    case "context_or_git_error":
      return {
        validations: [
          "Keep default branch history clean and ensure PR diffs do not include large vendored/binary artifacts that exceed API diff limits.",
        ],
        commandments: [
          "Inspect changed files locally in the worktree when remote diff retrieval is truncated.",
        ],
        queueTuning: [
          `Use fetch-only sync fallback and verify git remote health for ${repoName}.`,
        ],
      };
    case "database_or_infra":
      return {
        validations: [
          "Add a CI preflight check that fails fast with a clear message when required secrets or external registries are unavailable.",
        ],
        commandments: [
          "Do not retry missing CI secrets or external 401/403 infrastructure failures; escalate cleanly via mg_complete.",
        ],
        queueTuning: [
          `Monitor /api/healthz write_queue retries and external API rate limits.`,
        ],
      };
    default:
      return {
        validations: [
          "Document standard build, test, and lint commands in AGENTS.md / README.md so automated PR remediation has an explicit contract.",
        ],
        commandments: [
          "Record clear root-cause diagnostics in mg_complete whenever a PR cannot be remediated automatically.",
        ],
        queueTuning: [
          `Inspect recent /alerts entries for ${repoName} and promote recurring errors into explicit failure classifiers.`,
        ],
      };
  }
}

export function buildOnlineAnalysisReport(input: {
  history: ProcessingHistorySummaryRow[];
  modelMetrics: ModelProviderMetric[];
  evalRuns: ModelEvalRunRecord[];
  notifications?: NotificationRecord[];
}): OnlineAnalysisReport {
  const completed = input.history.filter((h) => h.completed_at !== null);
  const totalRuns = completed.length;
  const totalSuccesses = completed.filter((h) => h.success).length;
  const totalFailures = totalRuns - totalSuccesses;

  // Global failure pattern breakdown
  const patternMap = new Map<FailureCategory, { count: number; samples: string[] }>();
  for (const row of completed) {
    if (row.success) continue;
    const cat = classifyFailureCategory(row.error_message);
    const entry = patternMap.get(cat) ?? { count: 0, samples: [] };
    entry.count += 1;
    if (row.error_message && entry.samples.length < 3 && !entry.samples.includes(row.error_message)) {
      entry.samples.push(row.error_message.slice(0, 160));
    }
    patternMap.set(cat, entry);
  }

  const failurePatterns: FailurePatternSummary[] = [...patternMap.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .map(([category, v]) => ({
      category,
      count: v.count,
      share_pct: totalFailures > 0 ? Math.round((v.count / totalFailures) * 1000) / 10 : 0,
      sample_errors: v.samples,
    }));

  // Per-repo breakdown & pushback proposals
  const repoMap = new Map<string, ProcessingHistorySummaryRow[]>();
  for (const row of completed) {
    const list = repoMap.get(row.repo_name) ?? [];
    list.push(row);
    repoMap.set(row.repo_name, list);
  }

  const repoProposals: RepoPushbackProposal[] = [];
  for (const [repoName, rows] of repoMap.entries()) {
    const failures = rows.filter((r) => !r.success);
    if (failures.length === 0) continue;
    const successes = rows.length - failures.length;
    const failureRate = Math.round((failures.length / rows.length) * 1000) / 10;
    const durations = rows.map((r) => r.duration_seconds).filter((d): d is number => typeof d === "number" && Number.isFinite(d));
    const avgDurationSec = durations.length > 0
      ? Math.round((durations.reduce((a, b) => a + b, 0) / durations.length) * 10) / 10
      : 0;

    const catCounts = new Map<FailureCategory, number>();
    const prFails = new Map<number, { count: number; lastError: string | null }>();
    for (const f of failures) {
      const cat = classifyFailureCategory(f.error_message);
      catCounts.set(cat, (catCounts.get(cat) ?? 0) + 1);
      const prEntry = prFails.get(f.pr_number) ?? { count: 0, lastError: null };
      prEntry.count += 1;
      if (!prEntry.lastError && f.error_message) prEntry.lastError = f.error_message.slice(0, 160);
      prFails.set(f.pr_number, prEntry);
    }

    const dominantCategory = [...catCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "unknown";
    const chronicPrs = [...prFails.entries()]
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 5)
      .map(([pr_number, v]) => ({ pr_number, failures: v.count, last_error: v.lastError }));

    const recs = recommendationsForCategory(repoName, dominantCategory, avgDurationSec);
    const issueTitle = `chore(ci): reduce recurring automated PR failures (${dominantCategory.replace(/_/g, " ")})`;
    const issueBody = [
      `## Automated PR Queue Analysis for \`${repoName}\``,
      "",
      `- **Recent completed runs:** ${rows.length} (${failures.length} failed, ${failureRate}% failure rate, avg ${avgDurationSec}s)`,
      `- **Dominant failure pattern:** \`${dominantCategory}\``,
      chronicPrs.length > 0
        ? `- **Most affected PRs:** ${chronicPrs.map((p) => `#${p.pr_number} (${p.failures}x)`).join(", ")}`
        : "",
      "",
      "## Suggested Repository Validations & Improvements",
      ...recs.validations.map((v) => `- [ ] ${v}`),
      "",
      "## Suggested Queue / Agent Commandments",
      ...recs.commandments.map((c) => `- ${c}`),
    ]
      .filter((line) => line !== "")
      .join("\n");

    repoProposals.push({
      repo_name: repoName,
      total_runs: rows.length,
      failures: failures.length,
      successes,
      failure_rate_pct: failureRate,
      avg_duration_sec: avgDurationSec,
      dominant_category: dominantCategory,
      chronic_prs: chronicPrs,
      suggested_validations: recs.validations,
      suggested_commandment_rules: recs.commandments,
      suggested_queue_tuning: recs.queueTuning,
      pushback_issue_title: issueTitle,
      pushback_issue_body: issueBody,
    });
  }

  repoProposals.sort((a, b) => b.failures - a.failures || b.failure_rate_pct - a.failure_rate_pct);

  // Recommend best model combining Promptfoo eval pass rate + live PR success rate
  let recommendedModel: { provider: string; model: string; reason: string } | null = null;
  const candidateKeys = new Set<string>();
  for (const m of input.modelMetrics) candidateKeys.add(`${m.provider}/${m.model}`);
  for (const e of input.evalRuns) candidateKeys.add(`${e.provider}/${e.model}`);

  let bestScore = -1;
  for (const key of candidateKeys) {
    const slash = key.indexOf("/");
    const provider = key.slice(0, slash);
    const model = key.slice(slash + 1);
    const live = input.modelMetrics.find((m) => m.provider === provider && m.model === model);
    const ev = input.evalRuns.find((e) => e.provider === provider && e.model === model);
    const liveScore = live && live.runs > 0 ? live.success_rate : null;
    const evalScore = ev ? ev.pass_rate : null;
    const combined =
      liveScore !== null && evalScore !== null
        ? liveScore * 0.6 + evalScore * 0.4
        : liveScore ?? evalScore ?? 0;
    if (combined > bestScore) {
      bestScore = combined;
      const parts: string[] = [];
      if (evalScore !== null) parts.push(`Promptfoo ${evalScore}% (${(ev!.avg_latency_ms / 1000).toFixed(1)}s)`);
      if (liveScore !== null) parts.push(`Live ${liveScore}% (${live!.successes}/${live!.runs})`);
      recommendedModel = { provider, model, reason: parts.join(" · ") || "configured default" };
    }
  }

  const queueSelfImprovements: string[] = [];
  const topPattern = failurePatterns[0];
  if (topPattern && topPattern.count >= 2) {
    queueSelfImprovements.push(
      `Top queue failure mode is '${topPattern.category}' (${topPattern.count} runs, ${topPattern.share_pct}% of failures).`,
    );
  }
  if (recommendedModel) {
    queueSelfImprovements.push(
      `Best-performing model profile: ${recommendedModel.provider}/${recommendedModel.model} (${recommendedModel.reason}).`,
    );
  }
  if (repoProposals[0]) {
    queueSelfImprovements.push(
      `Highest-leverage repo for validation pushback: ${repoProposals[0].repo_name} (${repoProposals[0].failures} failures, ${repoProposals[0].failure_rate_pct}% failure rate).`,
    );
  }

  return {
    generated_at: new Date().toISOString(),
    window_runs: totalRuns,
    total_failures: totalFailures,
    total_successes: totalSuccesses,
    overall_success_rate_pct: totalRuns > 0 ? Math.round((totalSuccesses / totalRuns) * 1000) / 10 : 0,
    recommended_model: recommendedModel,
    failure_patterns: failurePatterns,
    repo_proposals: repoProposals,
    queue_self_improvements: queueSelfImprovements,
  };
}

export function analyzeStore(dbPath: string, limit = 200): OnlineAnalysisReport {
  const store = new AppStore(dbPath);
  try {
    return buildOnlineAnalysisReport({
      history: store.listRecentProcessingHistory(limit),
      modelMetrics: store.listModelProviderMetrics(),
      evalRuns: store.listLatestModelEvalRuns(),
      notifications: store.listNotifications({ limit: 100 }),
    });
  } finally {
    store.close();
  }
}

const isEntry =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntry) {
  const args = process.argv.slice(2);
  let dbPath = "merge-god-state.db";
  let repoFilter: string | null = null;
  let limit = 200;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--db" && args[i + 1]) dbPath = args[++i]!;
    else if (arg === "--repo" && args[i + 1]) repoFilter = args[++i]!;
    else if (arg === "--limit" && args[i + 1]) {
      const n = Number.parseInt(args[++i]!, 10);
      if (Number.isFinite(n) && n > 0) limit = n;
    }
  }
  const report = analyzeStore(path.resolve(dbPath), limit);
  if (repoFilter) {
    report.repo_proposals = report.repo_proposals.filter((p) => p.repo_name === repoFilter);
  }
  console.log(JSON.stringify(report, null, 2));
}
