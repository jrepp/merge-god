/**
 * Pure prompt rendering for PR and issue agent work.
 *
 * The long-running loop gathers data and runs agents; this module turns plain
 * records into deterministic prompts with no I/O.
 */

import { recordShapeItem } from "./collection_access_model";
import {
  changedFileAdditions,
  changedFileDeletions,
  changedFilePath,
  changedFileStatus,
} from "./changed_file_model";
import {
  commentAuthorLogin,
  commentBody,
  commentLine,
  commentPath,
} from "./comment_access_model";
import {
  ciCheckName,
  ciCheckStatusLabel,
  ciFailedChecks,
  normalizeCiCheckDetailsUrl,
  normalizeCiStatusCounts,
} from "./ci_status_model";
import {
  commitIdentifier,
  commitMessageHeadline,
} from "./commit_access_model";
import {
  hasActiveMergeConflicts,
  normalizeMergeConflictEvidence,
} from "./conflict_model";
import {
  diffAvailabilitySourceLabel,
  diffAvailabilityStatus,
  diffUnavailableReason,
} from "./diff_availability_model";
import {
  dedupeMergeBlockers,
  excludeRepeatedMergeBlockers,
  mergeBlockerKindLabel,
  mergeBlockerStatusLabel,
  mergeBlockerSummaryLabel,
} from "./merge_blocker_model";
import {
  prContextCiStatus,
  prContextComments,
  prContextCommits,
  prContextConflicts,
  prContextDiffAvailability,
  prContextFiles,
  prContextMergeBlockers,
  prContextReviewComments,
  prContextUrl,
} from "./pr_context_access_model";
import { topLevelPrMergeBlockersForGate } from "./pr_merge_blocker_model";
import {
  prDetailsAdditions,
  prDetailsAuthorLogin,
  prDetailsBaseBranch,
  prDetailsBody,
  prDetailsChangedFiles,
  prDetailsDeletions,
  prDetailsHeadBranch,
  prDetailsNumber,
  prDetailsReviewDecision,
  prDetailsTitle,
  prDetailsUrl,
} from "./pr_details_access_model";
import { mergeQueueContextFromPrDetailsAndContext } from "./merge_pr_model";
import {
  queueContextConstituentPrs,
  queueContextIsQueue,
  queueContextMergeCommits,
  queueContextStrategy,
  queueContextUnresolvedBlockers,
  queueContextValidationEvidence,
} from "./queue_context_access_model";
import {
  queueConstituentPrNumberSummary,
  queueStrategyLabel,
} from "./queue_context_summary_model";
import { isReviewGateCacheBody } from "./review_gate_cache";
import { normalizeReviewDecision } from "./review_decision_model";
import { SEMANTIC_GATE_IDS } from "./semantic_review";

function recordValue(value: unknown): Record<string, unknown> {
  return recordShapeItem(value) ?? {};
}

function fileStatusEmoji(status: string): string {
  return status === "added"
    ? "✨"
    : status === "removed"
      ? "🗑️"
      : status === "modified"
        ? "📝"
        : status === "renamed"
          ? "🔄"
          : "📝";
}

export type RepoMergeStrategy = "merge" | "squash" | "rebase";

export function resolveMergeStrategy(
  settings:
    | {
        mergeCommitAllowed?: boolean;
        squashMergeAllowed?: boolean;
        rebaseMergeAllowed?: boolean;
        allow_merge_commit?: boolean;
        allow_squash_merge?: boolean;
        allow_rebase_merge?: boolean;
      }
    | null
    | undefined,
): RepoMergeStrategy {
  if (!settings) return "merge";
  const allowMerge = settings.mergeCommitAllowed ?? settings.allow_merge_commit;
  const allowSquash = settings.squashMergeAllowed ?? settings.allow_squash_merge;
  const allowRebase = settings.rebaseMergeAllowed ?? settings.allow_rebase_merge;
  if (allowMerge === true) return "merge";
  if (allowMerge === false) {
    if (allowSquash !== false) return "squash";
    if (allowRebase !== false) return "rebase";
  }
  if (allowSquash === true) return "squash";
  if (allowRebase === true) return "rebase";
  return "merge";
}

function mergeStrategyFromContext(prContext: Record<string, unknown>): RepoMergeStrategy {
  const raw = typeof prContext["merge_strategy"] === "string" ? prContext["merge_strategy"].trim().toLowerCase() : "";
  if (raw === "squash" || raw === "rebase" || raw === "merge") return raw;
  return "merge";
}

/** Build a comprehensive prompt for pi to process the PR with full context. */
export interface ResumeCheckpointLike {
  attempt_number: number;
  head_sha: string | null;
  provider: string | null;
  model: string | null;
  failure_reason: string;
  tool_calls_used: number;
  summary_so_far: string | null;
  updated_at: string;
}

/**
 * Format a compact resume brief from a prior failed/interrupted attempt so the
 * next worker continues from existing progress instead of restarting discovery.
 */
export function formatResumeCheckpointSection(checkpoint: ResumeCheckpointLike): string {
  const lines = [
    "",
    "---",
    "",
    `## Resume Context (Prior Attempt #${checkpoint.attempt_number})`,
    "",
    `- **Previous outcome:** ${checkpoint.failure_reason}`,
    checkpoint.provider || checkpoint.model
      ? `- **Previous model:** ${checkpoint.provider ?? "default"}/${checkpoint.model ?? "default"}`
      : "",
    checkpoint.tool_calls_used > 0 ? `- **Tool calls spent:** ${checkpoint.tool_calls_used}` : "",
    checkpoint.head_sha ? `- **Last observed HEAD SHA:** \`${checkpoint.head_sha}\`` : "",
    checkpoint.summary_so_far ? `- **Notes from prior attempt:** ${checkpoint.summary_so_far}` : "",
    "",
    "**Resume rules:**",
    "1. Do NOT repeat broad repository exploration from scratch; inspect `git log -n 3` and `git status` first to build on prior commits.",
    "2. Focus immediately on the remaining blocker/failure listed above using scoped verification commands.",
    "3. Reserve time to push incremental fixes and call `mg_complete` before hitting the time or tool-call budget.",
    "",
  ];
  return lines.filter((l, idx) => l !== "" || idx === 0 || idx === 2 || idx === 4 || idx === lines.length - 1).join("\n");
}

export function buildPrPrompt(
  prDetails: Record<string, unknown>,
  prContext: Record<string, unknown>,
  guidelines: string,
  commitExamples: string,
  mergeRules = "",
): string {
  const prNumber = prDetailsNumber(prDetails) ?? "unknown";
  const title = prDetailsTitle(prDetails);
  const body = prDetailsBody(prDetails);
  const headBranch = prDetailsHeadBranch(prDetails);
  const baseBranch = prDetailsBaseBranch(prDetails);
  const url = prContextUrl(prContext, prDetailsUrl(prDetails));
  const prAuthor = prDetailsAuthorLogin(prDetails);

  const parts: string[] = [
    `# PR #${prNumber}: ${title}`,
    "",
    `**Author**: ${prAuthor}`,
    `**Branch**: ${headBranch} → ${baseBranch}`,
    `**URL**: ${url}`,
    "",
  ];

  if (body) {
    parts.push("## PR Description", "", body, "");
  }

  const additions = prDetailsAdditions(prDetails);
  const deletions = prDetailsDeletions(prDetails);
  const changedFiles = prDetailsChangedFiles(prDetails);

  parts.push(
    "## PR Statistics",
    "",
    `- **Files changed**: ${changedFiles}`,
    `- **Additions**: +${additions}`,
    `- **Deletions**: -${deletions}`,
    "",
  );

  const diffAvailability = prContextDiffAvailability(prContext);
  if (diffAvailabilityStatus(diffAvailability) === "blocked") {
    parts.push(
      "## Diff Availability",
      "",
      "- **Status**: unavailable during context gathering",
      `- **Source**: ${diffAvailabilitySourceLabel(diffAvailability)}`,
      `- **Reason**: ${diffUnavailableReason(diffAvailability, "unknown")}`,
      "",
      "Use local git history, paginated changed-file metadata, and targeted file inspection instead of assuming the full diff is present.",
      "",
    );
  }

  const mergeBlockers = topLevelPrMergeBlockersForGate(prDetails, prContext, prContextMergeBlockers(prContext));
  if (mergeBlockers.length > 0) {
    parts.push("## Merge Blockers", "");
    for (const blockerRaw of mergeBlockers) {
      parts.push(
        `- **${mergeBlockerKindLabel(blockerRaw)}** (${mergeBlockerStatusLabel(blockerRaw)}): ${mergeBlockerSummaryLabel(blockerRaw)}`,
      );
    }
    parts.push("");
  }

  const queueContext = mergeQueueContextFromPrDetailsAndContext(prDetails, prContext, mergeBlockers);
  if (queueContextIsQueue(queueContext)) {
    const constituentPrs = queueContextConstituentPrs(queueContext);
    const mergeCommits = queueContextMergeCommits(queueContext);
    const validationEvidence = queueContextValidationEvidence(queueContext);
    const unresolvedBlockers = dedupeMergeBlockers(
      excludeRepeatedMergeBlockers(queueContextUnresolvedBlockers(queueContext), mergeBlockers),
    );
    parts.push(
      "## Merge Queue Context",
      "",
      `- **Strategy**: ${queueStrategyLabel(queueContextStrategy(queueContext))}`,
      `- **Constituent PRs**: ${queueConstituentPrNumberSummary(constituentPrs)}`,
      `- **Merge commits found**: ${mergeCommits.length}`,
      `- **Validation evidence entries**: ${validationEvidence.length}`,
      `- **Unresolved queue blockers**: ${unresolvedBlockers.length}`,
      "",
      "Treat this PR as an aggregate integration branch. Preserve per-PR lineage, document conflict-resolution decisions, and validate the queue head plus affected constituent areas.",
      "",
    );
    if (unresolvedBlockers.length > 0) {
      parts.push("### Queue Blockers", "");
      for (const blockerRaw of unresolvedBlockers) {
        parts.push(
          `- **${mergeBlockerKindLabel(blockerRaw)}** (${mergeBlockerStatusLabel(blockerRaw)}): ${mergeBlockerSummaryLabel(blockerRaw)}`,
        );
      }
      parts.push("");
    }
  }

  const conflictInfo = prContextConflicts(prContext);
  if (hasActiveMergeConflicts(conflictInfo)) {
    const conflictingFiles = normalizeMergeConflictEvidence(conflictInfo).listed_files;
    parts.push(
      "## ⚠️ Merge Conflicts Detected",
      "",
      `This PR has merge conflicts with ${baseBranch}. You MUST resolve these conflicts:`,
      "",
    );
    for (const file of conflictingFiles) {
      parts.push(`- \`${file}\``);
    }
    parts.push("");
  }

  const ciStatus = prContextCiStatus(prContext);
  const ciCounts = normalizeCiStatusCounts(ciStatus);
  if (ciCounts.total > 0) {
    parts.push(
      "## CI/CD Status",
      "",
      `- **Total checks**: ${ciCounts.total}`,
      `- **Passed**: ✅ ${ciCounts.passed}`,
      `- **Failed**: ❌ ${ciCounts.failed}`,
      `- **Pending**: ⏳ ${ciCounts.pending}`,
      `- **Skipped**: ⏭️ ${ciCounts.skipped}`,
      "",
    );

    const failedChecks = ciFailedChecks(ciStatus);
    if (failedChecks.length > 0) {
      parts.push("### Failed Checks (MUST FIX)", "");
      for (const checkRaw of failedChecks) {
        const check = recordValue(checkRaw);
        parts.push(`- **${ciCheckName(checkRaw)}**: ${ciCheckStatusLabel(checkRaw)}`);
        const detailsUrl = normalizeCiCheckDetailsUrl(check);
        if (detailsUrl) {
          parts.push(`  - Details: ${detailsUrl}`);
        }
      }
      parts.push("");
    }
  }

  const reviewDecision = normalizeReviewDecision(prDetailsReviewDecision(prDetails));
  if (reviewDecision) {
    const emoji =
      reviewDecision === "APPROVED"
        ? "✅"
        : reviewDecision === "CHANGES_REQUESTED"
          ? "⚠️"
          : "⏳";
    parts.push("## Review Status", "", `${emoji} **${reviewDecision}**`, "");
  } else {
    parts.push("## Review Status", "", "Not supplied. Read live GitHub metadata before concluding approval or changes requested; missing status is not evidence of a hold.", "");
  }

  const reviewComments = prContextReviewComments(prContext);
  if (reviewComments.length > 0) {
    parts.push(
      reviewDecision === "CHANGES_REQUESTED" ? "## Published blocking review comments — reference while parked" : "## Code Review Comments (MUST ADDRESS)",
      "",
      reviewDecision === "CHANGES_REQUESTED" ? "Reference this existing feedback; do not silently repair over the review hold." : "Address these comments by fixing evidenced defects, answering questions, and distinguishing optional suggestions from blockers:",
      "",
    );
    let i = 1;
    for (const commentRaw of reviewComments.slice(0, 20)) {
      const commentAuthor = commentAuthorLogin(commentRaw);
      const body = commentBody(commentRaw);
      const path = commentPath(commentRaw);
      const line = commentLine(commentRaw);
      parts.push(
        `### Review Comment ${i}`,
        `**File**: \`${path}\` (line ${line})`,
        `**Author**: ${commentAuthor}`,
        "",
        body,
        "",
      );
      i++;
    }
  }

  const comments = prContextComments(prContext)
    .filter((commentRaw) => !isReviewGateCacheBody(commentBody(commentRaw)));
  if (comments.length > 0) {
    parts.push("## Discussion Comments", "");
    let i = 1;
    for (const commentRaw of comments.slice(-10)) {
      const commentAuthor = commentAuthorLogin(commentRaw);
      const body = commentBody(commentRaw);
      parts.push(`### Comment ${i}`, `**Author**: ${commentAuthor}`, "", body, "");
      i++;
    }
  }

  const changedFilesList = prContextFiles(prContext);
  if (changedFilesList.length > 0) {
    parts.push("## Changed Files", "");
    for (const fileRaw of changedFilesList.slice(0, 50)) {
      const filename = changedFilePath(fileRaw);
      const status = changedFileStatus(fileRaw);
      const fileAdditions = changedFileAdditions(fileRaw);
      const fileDeletions = changedFileDeletions(fileRaw);
      parts.push(`- ${fileStatusEmoji(status)} \`${filename}\` (+${fileAdditions}/-${fileDeletions})`);
    }
    parts.push("");
  }

  const commits = prContextCommits(prContext);
  if (commits.length > 0) {
    parts.push("## Commit History", "");
    for (const commitRaw of commits.slice(-10)) {
      const message = commitMessageHeadline(commitRaw);
      const sha = commitIdentifier(commitRaw);
      const shortSha = sha.length >= 7 ? sha.slice(0, 7) : sha ? sha : "unknown";
      parts.push(`- \`${shortSha}\` ${message}`);
    }
    parts.push("");
  }

  if (reviewDecision === "CHANGES_REQUESTED") {
    parts.push("## Explicit changes-requested park", "",
      "This PR already has a GitHub CHANGES_REQUESTED review. It is parked, not an eligible remediation or landing task.",
      "Reference its published blocking comments and identify the smallest owner action. Do not edit files, run remediation, push, or attempt a merge while this hold exists.",
      "The author must address the feedback and obtain explicit re-review/unpark. Do not represent another reviewer's certainty as your own assessment.",
      "If the coordinator already recorded the terminal park, stop. Otherwise report the existing review hold with mg_complete status=failure; do not invent a successful completion.", "");
    return parts.join("\n");
  }
  parts.push("---", "", "## Your Mission", "", `**Working on**: ${title}`, "");

  if (body) {
    const descriptionLines = body.trim().split("\n");
    const summary = descriptionLines[0] ?? body.slice(0, 500);
    parts.push(`**Purpose**: ${summary}`, "");
  }

  parts.push("Get this PR merged successfully by completing ALL of the following:", "");

  const tasks: string[] = [];
  if (hasActiveMergeConflicts(conflictInfo)) {
    tasks.push("1. **RESOLVE MERGE CONFLICTS** - This is CRITICAL and must be done first");
  }

  let taskNum = tasks.length + 1;
  tasks.push(`${taskNum}. Checkout the PR branch: \`${headBranch}\``);
  tasks.push(`${taskNum + 1}. Sync with \`${baseBranch}\` using a merge commit; do not rebase or force-push unless repository rules explicitly require history rewriting`);
  taskNum += 2;

  if (reviewComments.length > 0) {
    tasks.push(
      `${taskNum}. Address ALL ${reviewComments.length} code review comments: fix evidenced defects, answer questions, and treat optional suggestions as non-blocking`,
    );
    taskNum++;
  }

  if (ciCounts.failed > 0) {
    tasks.push(`${taskNum}. Fix ALL ${ciCounts.failed} failing CI checks`);
    taskNum++;
  }

  const mergeStrategy = mergeStrategyFromContext(prContext);
  const mergeFlag = `--${mergeStrategy}`;
  const mergeLabel =
    mergeStrategy === "squash"
      ? "squash strategy (`gh pr merge --squash`; this repository disallows merge commits)"
      : mergeStrategy === "rebase"
        ? "rebase strategy (`gh pr merge --rebase`; this repository requires rebase merges)"
        : "merge-commit strategy (`gh pr merge --merge`)";

  tasks.push(`${taskNum}. Run targeted tests and checks for the modified packages/files first (only run full-repo suites when required by repo rules)`);
  tasks.push(`${taskNum + 1}. Push changes back to \`${headBranch}\``);
  tasks.push(`${taskNum + 2}. Verify CI passes on GitHub after pushing`);
  tasks.push(`${taskNum + 3}. Publish the current-head semantic review and actionable inline findings with \`mg_activity action=review\`; unresolved blockers must request changes and park, not merge`);
  tasks.push(`${taskNum + 4}. Only after a current non-blocking semantic review and required CI/approvals, merge through GitHub using the ${mergeLabel}; prefer a remote-only gh invocation if local worktrees already have \`${baseBranch}\` checked out`);

  parts.push(...tasks);
  parts.push("");

  if (guidelines) {
    parts.push(
      "## Project Guidelines",
      "",
      "Follow these PR and contribution guidelines:",
      "",
      "```",
      guidelines,
      "```",
      "",
    );
  } else if (commitExamples) {
    parts.push(
      "## Commit Style Examples",
      "",
      "No explicit guidelines found. Follow the style of recent commits:",
      "",
      "```",
      commitExamples,
      "```",
      "",
    );
  }

  if (mergeRules) {
    parts.push("## Merge Rules", "", mergeRules, "");
  }

  parts.push(
    "## Critical Rules",
    "",
    "- ❌ **NO assistant branding** in commits, comments, or code",
    "- ✅ Write clear, professional commit messages matching project style",
    "- ✅ Make focused, minimal changes addressing specific issues only",
    "- ✅ Prefer merge commits over rebasing so original commit hashes and stack ordering are preserved",
    "- ❌ Do not force-push or otherwise rewrite existing collaborator commit history unless an explicit repository rule requires it",
    "- ✅ Test thoroughly before pushing; unset ambient `ZAI_API_KEY` for general repo validation unless the test explicitly checks pi runtime secret loading",
    `- ✅ Merge through GitHub with \`gh pr merge ${mergeFlag}\`; avoid local checkout side effects when another worktree owns the base branch`,
    "- ✅ **Execution & Budget Discipline:** Run targeted package/file tests first instead of looping full-repo test suites; do not re-run the same failing command more than twice without changing code or narrowing scope",
    "- ❌ **Avoid silent blocking CI waits:** Do not run unbounded `gh pr checks --watch` loops (silent waits trigger the stall watchdog); poll `gh pr checks` briefly with short bounded intervals, or in `for-review` mode push verified fixes and call `mg_complete` without waiting for slow CI matrices",
    "- ✅ **Always call `mg_complete`:** Report structured completion well before hitting time/tool budgets — if blocked by branch protection, missing secrets, or unresolvable external gates, call `mg_complete` with `status: \"failure\"` and a concise blocker summary instead of looping until timeout. Exception: a parked action=review already records terminal completion; do not complete again",
    "- ✅ Respond to review comments on GitHub when appropriate",
    "- ✅ If blocked, clearly document the issue and what's needed",
    "- ✅ Open a separate remediation PR only when there is concrete signal and project-doc grounding",
    "- ✅ For remediation PRs, cite signal refs such as CI logs, failing command output, review comments, issue text, stack traces, or repro artifacts",
    "- ✅ For remediation PRs, cite grounding refs from AGENTS.md, docs/, commandments.yaml, or referenced Workflow-IR",
    "",
    "## Execution",
    "",
    "Work autonomously through all tasks. Report progress and any blockers.",
    "",
  );

  parts.push(semanticReviewInstructions());
  return parts.join("\n");
}

export function semanticReviewInstructions(): string {
  return [
    "## Required semantic review and inline feedback",
    "This is a trusted-team delivery workflow: review against the PR owner's intent and project contracts, repair bounded defects, and aim to land. Do not invent process requirements or block on personal style preferences.",
    "Review changed lines with their surrounding code, callers, contracts, and relevant tests. Publish actionable findings inline, not just a generic completion comment. No findings is a valid result; do not manufacture a comment on every line.",
    "Before attempting a merge, call mg_activity with action=review and a review object. This publishes the review and the same canonical semantic gates in the Merge God status comment.",
    "Conditional policy, not a claim about this PR: only current GitHub metadata or an actual published review can establish CHANGES_REQUESTED. Do not infer a review hold from these instructions or missing review data. If that state is explicitly present, reference its blocking comments and wait for changes, re-review, and explicit unpark; do not silently repair and merge over it or represent another reviewer's certainty as your own.",
    `Report these gate IDs exactly once: ${SEMANTIC_GATE_IDS.join(", ")}. Each row needs status (pass/blocked/unknown/skipped), explanation, confidence (high/medium/low), confidence_reason, and evidence_refs. A pass requires evidence; unknown is not a pass. Explain why a skipped gate does not apply. Non-blocking questions do not by themselves make an otherwise evidence-supported gate unknown; reserve unknown for material gaps in the gate assessment, not optional polish.`,
    "Include head_sha (the exact current GitHub PR head), summary, verdict (approve/comment/changes_requested), coverage (complete/partial), reviewed_paths, and findings. Complete coverage must account for every changed file; be honest about unreviewed scope.",
    "Each finding needs a stable id, gate, kind (blocking/suggestion/question), severity (critical/major/minor), confidence, confidence_reason, title, explanation, requested_change, and evidence_refs. Use repository-relative path, actual diff line, and side (RIGHT for new/context code, LEFT for removed code) when locatable. Do not guess anchors or quote secret values; unanchorable findings remain in the summary.",
    "High confidence means concrete code-path/contract evidence or a demonstrated repro. Medium means a plausible concern with assumptions still to verify. Low means a question or hypothesis. These are qualitative assessments, not calibrated probabilities; state what is known, what is assumed, and what would settle the uncertainty. Severity and confidence are independent. If a low-confidence blocker is rejected, do not relabel it high just to satisfy the schema: investigate for new evidence or make it a non-blocking question.",
    "Only unresolved material defects or demonstrated owner-intent/contract violations may be blocking, and they require high confidence plus concrete evidence. Questions and optional improvements must be explicitly non-blocking. An environmental CI outage, missing approval, or inability to reproduce is not by itself a code defect or a reason to request changes.",
    "For a concrete improvement, include an optional suggestion containing only the proposed code, and explain its assumptions. Never auto-apply a speculative change just to clear a review concern.",
    "If unresolved blocking findings remain, verdict must be changes_requested and their gates must be blocked. The review tool publishes comments first, then applies merge:changes-requested and ends the run. Stop immediately; do not merge, keep editing, clear the park, or call mg_complete again. A new commit does not automatically unpark the PR; changes and explicit re-review/unpark are required.",
    "If reviewing your own PR, the tool uses a clearly labeled COMMENT review instead of claiming GitHub approval or REQUEST_CHANGES; published blockers still produce the explicit park state. Never impersonate an independent reviewer.",
    "A review applies only to its head_sha. If edits are pushed after publication, re-review the new head before merging. Do not use manual labels, prose, or direct review commands as substitutes for the structured publication receipt. Required CI, independent approvals, and repository rules still apply after a non-blocking semantic review.",
    "If the PR was already merged by another actor, report that fact without claiming you submitted a pre-merge review or cleared unresolved findings. Record any newly discovered material defect as an explicit follow-up.",
    "",
  ].join("\n\n");
}

/** Build a code review prompt for targeted improvements (second agent pass). */
export function buildReviewPrompt(
  prNumber: number,
  title: string,
  headBranch: string,
  url: string,
  diff: string,
  changedFiles: Record<string, unknown>[],
  mergeRules = "",
): string {
  const parts: string[] = [
    `# Code Review: PR #${prNumber} - ${title}`,
    "",
    `**Branch**: ${headBranch}`,
    "**Existing GitHub review state:** not supplied in this review-only input. Verify live metadata; do not invent an existing change request from policy text.",
    `**URL**: ${url}`,
    "",
    "## Your Mission: Code Review and Targeted Improvements",
    "",
    "You are conducting a thorough code review of this PR. Your goal is to:",
    "",
    "1. **Review all code changes** for quality, correctness, and best practices",
    "2. **Identify issues** such as:",
    "   - Bugs or logical errors",
    "   - Security vulnerabilities",
    "   - Performance issues",
    "   - Code duplication",
    "   - Poor error handling",
    "   - Missing edge case handling",
    "   - Inconsistent coding style",
    "   - Missing or inadequate tests",
    "   - Unclear or missing documentation",
    "3. **Make targeted improvements** to fix identified issues",
    "4. **Commit your improvements** with clear, descriptive messages",
    "",
    "## Changed Files",
    "",
  ];

  for (const file of changedFiles.slice(0, 50)) {
    const filename = changedFilePath(file);
    const additions = changedFileAdditions(file);
    const deletions = changedFileDeletions(file);
    const status = changedFileStatus(file);
    parts.push(`- ${fileStatusEmoji(status)} \`${filename}\` (+${additions}/-${deletions})`);
  }

  const truncatedDiff = diff.length > 100000 ? diff.slice(0, 100000) : diff;

  parts.push(
    "",
    "## Full Diff",
    "",
    "Below is the complete diff of all changes in this PR. Review each change carefully:",
    "",
    "```diff",
    truncatedDiff,
    "```",
    "",
    "## Review Guidelines",
    "",
    "### Code Quality Checks",
    "- ✅ **Correctness**: Does the code do what it's supposed to do?",
    "- ✅ **Error Handling**: Are errors handled gracefully?",
    "- ✅ **Edge Cases**: Are boundary conditions and edge cases handled?",
    "- ✅ **Resource Management**: Are resources (files, connections, etc.) properly managed?",
    "- ✅ **Type Safety**: Are types used correctly? Any type errors?",
    "",
    "### Security Checks",
    "- 🔒 **Input Validation**: Is user input properly validated?",
    "- 🔒 **SQL Injection**: Are queries parameterized?",
    "- 🔒 **XSS**: Is output properly escaped?",
    "- 🔒 **Authentication/Authorization**: Are permissions checked?",
    "- 🔒 **Secrets**: Are there any hardcoded secrets or credentials?",
    "",
    "### Performance Checks",
    "- ⚡ **Algorithmic Efficiency**: Are algorithms efficient?",
    "- ⚡ **Database Queries**: Are queries optimized? N+1 queries?",
    "- ⚡ **Memory Usage**: Any memory leaks or excessive allocations?",
    "- ⚡ **Caching**: Should results be cached?",
    "",
    "### Best Practices",
    "- 📚 **DRY**: Is code duplicated? Can it be refactored?",
    "- 📚 **SOLID**: Does code follow SOLID principles?",
    "- 📚 **Naming**: Are variables and functions clearly named?",
    "- 📚 **Comments**: Are complex sections documented?",
    "- 📚 **Tests**: Are tests adequate? Missing test cases?",
    "",
    "## Making Improvements",
    "",
    "For each issue you identify:",
    "",
    "1. **Fix it directly** - Make the code changes",
    "2. **Write clear commits** - Explain what you fixed and why",
    "3. **Run tests** - Ensure your changes don't break anything",
    "4. **Be surgical** - Make focused, minimal changes",
    "",
    "### Commit Message Format",
    "",
    "Use clear, descriptive commit messages:",
    "",
    "```",
    "Fix: [brief description]",
    "",
    "[Detailed explanation of what was wrong and how you fixed it]",
    "```",
    "",
    "Examples:",
    "- `Fix: Add input validation to prevent SQL injection in user search`",
    "- `Refactor: Extract duplicate error handling into helper function`",
    "- `Performance: Add caching to reduce redundant API calls`",
    "- `Security: Remove hardcoded API key, use environment variable`",
    "",
    "## Critical Rules",
    "",
    "- ❌ **NO assistant branding** in commits or comments",
    "- ✅ **Be thorough** but don't over-engineer",
    "- ✅ **Preserve intent** - don't change functionality unless it's wrong",
    "- ✅ **Test your changes** before committing",
    "- ✅ **If unsure**, skip that change and document why",
    "",
    "## Execution",
    "",
    "Review the diff systematically. For each file:",
    "1. Understand what the code does",
    "2. Look for issues based on guidelines above",
    "3. Make improvements where needed",
    "4. Commit with clear messages",
    "",
    "Focus on high-impact improvements. Don't waste time on trivial style issues.",
    "",
  );

  if (mergeRules) {
    parts.push("## Merge Rules", "", mergeRules, "");
  }

  parts.push(semanticReviewInstructions());
  return parts.join("\n");
}

export function buildIssuePrompt(input: {
  issueNumber: number;
  title: string;
  url: string;
  body: string;
  branchName: string;
  defaultBranch: string;
  guidelines: string;
  commitExamples: string;
  mergeRules: string;
}): string {
  const description = input.body ? input.body : "No description provided";
  const guidelinesText = input.guidelines ? input.guidelines : "No specific guidelines available";
  const examplesText = input.commitExamples ? input.commitExamples : "No examples available";
  const mergeRulesText = input.mergeRules ? input.mergeRules : "No repo-local merge rules found";

  return [
    "# Issue Implementation Task",
    "",
    "You are tasked with implementing a GitHub issue in this repository.",
    "",
    "## Issue Details",
    "",
    `**Issue Number:** #${input.issueNumber}`,
    `**Title:** ${input.title}`,
    `**URL:** ${input.url}`,
    "",
    "**Description:**",
    description,
    "",
    "## Your Task",
    "",
    "1. **Implement the feature or fix described in the issue**",
    "   - Read and understand the issue requirements carefully",
    "   - Implement the solution following best practices",
    "   - Ensure code quality, security, and performance",
    "",
    "2. **Write tests for your implementation**",
    "   - Add appropriate unit tests",
    "   - Ensure existing tests still pass",
    "",
    "3. **Commit your changes**",
    "   - Make focused, logical commits",
    "   - Write clear commit messages following project conventions",
    `   - Reference the issue in commits (e.g., "Fixes #${input.issueNumber}")`,
    "",
    "4. **Create a pull request**",
    `   - Use: \`gh pr create --fill --head ${input.branchName} --base ${input.defaultBranch}\``,
    `   - Link to the issue in PR description (use "Closes #${input.issueNumber}")`,
    "   - Request any necessary reviews",
    "",
    "## Project Guidelines",
    "",
    guidelinesText,
    "",
    "## Merge Rules",
    "",
    mergeRulesText,
    "",
    "## Commit Message Examples",
    "",
    examplesText,
    "",
    "## Important Notes",
    "",
    `- You are in an isolated worktree based on freshly fetched origin/\`${input.defaultBranch}\`, or preserved work from the same starting head`,
    `- Work only in this worktree. If detached, create branch \`${input.branchName}\`; on recovery, inspect the existing branch, index, and any merge before continuing`,
    "- Never checkout, pull into, reset, or clean the source checkout",
    `- Publish tested commits without rewriting history: \`git push -u origin HEAD:refs/heads/${input.branchName}\``,
    "- Add for-review to the created PR so the review and landing queue can continue the work",
    "- Verify the PR exists on GitHub, then explicitly call mg_complete with its URL and created commits; exiting or a final narrative is not completion",
    `- Base branch: \`${input.defaultBranch}\``,
    `- This implementation should close issue #${input.issueNumber}`,
    "- Focus on completing the requirements in the issue",
    "- Open a separate remediation PR only when there is concrete signal and project-doc grounding",
    "- For remediation PRs, cite signal refs such as CI logs, failing command output, review comments, issue text, stack traces, or repro artifacts",
    "- For remediation PRs, cite grounding refs from AGENTS.md, docs/, commandments.yaml, or referenced Workflow-IR",
    "- Ask questions if requirements are unclear",
    "- Test thoroughly before creating the PR",
    "",
    "Begin implementing the issue now.",
    "",
  ].join("\n");
}
