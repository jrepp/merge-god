/**
 * Pure review-gate status projection from gathered PR context.
 */

import type { ReviewGateStatus, ReviewGateStatusValue } from "./review_gate_model";
import {
  ciStatusReviewGateExplanation,
  ciStatusReviewGateStatus,
  normalizeCiStatusCounts,
  analyzeCiStatus,
} from "./ci_status_model";
import { hasActiveMergeConflicts, mergeConflictSummary } from "./conflict_model";
import {
  aggregateMergeBlockerStatus,
  dedupeMergeBlockers,
  mergeBlockerExplanation,
} from "./merge_blocker_model";
import {
  topLevelPrMergeBlockersForGate,
} from "./pr_merge_blocker_model";
import { mergeQueueContextFromPrDetailsAndContext } from "./merge_pr_model";
import {
  normalizeReviewDecision,
  reviewDecisionGateStatus,
  reviewDecisionSummary,
} from "./review_decision_model";
import {
  queueContextIsQueue,
  queueContextUnresolvedBlockers,
} from "./queue_context_access_model";
import {
  prContextCiStatus,
  prContextConflicts,
  prContextMergeBlockers,
} from "./pr_context_access_model";
import { prDetailsHasMetadata, prDetailsReviewDecision, prDetailsStateText } from "./pr_details_access_model";
import {
  remediationPolicyDecisionFromValue,
  remediationPolicySummary,
} from "./remediation_policy_model";

export function finalReviewGateStatuses(
  details: Record<string, unknown>, initialContext: Record<string, unknown>, mergeRules: string,
): ReviewGateStatus[] {
  const merged = prDetailsStateText(details).toUpperCase() === "MERGED";
  const mergeState = String(details["mergeStateStatus"] ?? "").toUpperCase();
  const mergeable = String(details["mergeable"] ?? "").toUpperCase();
  const checksAvailable = Array.isArray(details["statusCheckRollup"]);
  const checks = checksAvailable ? (details["statusCheckRollup"] as unknown[]).filter((value): value is Record<string, unknown> => typeof value === "object" && value !== null) : [];
  const gates = reviewGateStatusesFromContext(details, {
    ci_status: analyzeCiStatus(checks), conflicts: { has_conflicts: !merged && (mergeState === "DIRTY" || mergeable === "CONFLICTING") },
    merge_blockers: [], remediation_policy: initialContext["remediation_policy"],
  }, mergeRules);
  return [
    ...gates.map((gate): ReviewGateStatus => {
      if (gate.rule === "ci-status" && !checksAvailable) return { ...gate, status: "unknown", explanation: "Current-head checks were unavailable; the initial CI snapshot is not reused as a current verdict." };
      if (merged && ["modeled-blockers", "merge-conflicts", "repo-merge-rules"].includes(gate.rule)) return { ...gate, status: "skipped", explanation: "PR is already merged. Initial landing blockers are historical, not instructions to rerun landing." };
      if (!merged && gate.rule === "merge-conflicts" && !["MERGEABLE", "CONFLICTING", "TRUE", "FALSE"].includes(mergeable) && !["CLEAN", "DIRTY"].includes(mergeState)) return { ...gate, status: "unknown", explanation: "Current mergeability is unknown; no conflict result is inferred from the initial snapshot." };
      return gate;
    }),
    ...(!merged && normalizeReviewDecision(prDetailsReviewDecision(details)) === "CHANGES_REQUESTED"
      ? [{ rule: "changes-requested", status: "blocked", explanation: "Published GitHub review comments request changes. Address them and obtain re-review before explicit unpark." }]
      : []),
    { rule: "merge-outcome", status: merged ? "pass" : "pending", explanation: merged ? "GitHub confirms the PR is MERGED. This does not imply all post-merge checks passed." : "GitHub has not confirmed a merge." },
  ];
}

function modeledBlockerStatus(blockers: unknown[]): ReviewGateStatusValue {
  return aggregateMergeBlockerStatus(blockers);
}

function hasRepoMergeRules(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

export function reviewGateStatusesFromContext(
  prDetails: Record<string, unknown>,
  prContext: Record<string, unknown>,
  mergeRules: string,
): ReviewGateStatus[] {
  const conflicts = prContextConflicts(prContext);
  const ciStatus = prContextCiStatus(prContext);
  const topLevelBlockers = topLevelPrMergeBlockersForGate(prDetails, prContext, prContextMergeBlockers(prContext));
  const queueContext = mergeQueueContextFromPrDetailsAndContext(prDetails, prContext, topLevelBlockers);
  const queueBlockers = queueContextIsQueue(queueContext)
    ? queueContextUnresolvedBlockers(queueContext)
    : [];
  const blockers = [
    ...topLevelBlockers,
    ...queueBlockers,
  ];
  const uniqueBlockers = dedupeMergeBlockers(blockers);
  const reviewDecision = normalizeReviewDecision(prDetailsReviewDecision(prDetails, "UNKNOWN"), "UNKNOWN");
  const ciCounts = normalizeCiStatusCounts(ciStatus);
  const hasConflicts = hasActiveMergeConflicts(conflicts);
  const mergeRulesLoaded = hasRepoMergeRules(mergeRules);
  const detailsLoaded = prDetailsHasMetadata(prDetails);
  const remediationPolicy = remediationPolicyDecisionFromValue(prContext["remediation_policy"]);
  const gates: ReviewGateStatus[] = [
    {
      rule: "context-gathered",
      status: detailsLoaded ? "pass" : "blocked",
      explanation: detailsLoaded
        ? "PR metadata, comments, commits, files, diff, conflicts, and CI state were gathered."
        : "PR details could not be loaded.",
    },
    {
      rule: "modeled-blockers",
      status: modeledBlockerStatus(uniqueBlockers),
      explanation: mergeBlockerExplanation(uniqueBlockers),
    },
    {
      rule: "merge-conflicts",
      status: hasConflicts ? "blocked" : "pass",
      explanation: hasConflicts
        ? mergeConflictSummary(conflicts)
        : "No merge conflicts were detected against the base branch.",
    },
    {
      rule: "ci-status",
      status: ciStatusReviewGateStatus(ciCounts),
      explanation: ciStatusReviewGateExplanation(ciCounts),
    },
    {
      rule: "review-decision",
      status: reviewDecisionGateStatus(reviewDecision),
      explanation: reviewDecisionSummary(reviewDecision),
    },
    {
      rule: "repo-merge-rules",
      status: mergeRulesLoaded ? "pending" : "skipped",
      explanation: mergeRulesLoaded
        ? "Repository merge rules were loaded and still require final gate evaluation."
        : "No repository merge rules were loaded.",
    },
  ];
  if (remediationPolicy) {
    gates.push({
      rule: "remediation-policy",
      status: remediationPolicy.blocked ? "blocked" : "pass",
      explanation: remediationPolicySummary(remediationPolicy),
    });
  }
  return gates;
}
