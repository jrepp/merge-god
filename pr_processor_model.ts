/**
 * Pure PR processor planning helpers.
 *
 * The long-running PR loop owns side effects; this module owns the small,
 * deterministic decisions needed before those effects start.
 */

import { validateGitRef } from "./git_ref";
import { isPublishedChangesRequest } from "./semantic_review";
import {
  prDetailsBaseBranch,
  prDetailsHeadBranch,
  prDetailsMergedAt,
  prDetailsNumber,
  prDetailsReviewDecision,
  prDetailsStateText,
  prDetailsTitle,
  prDetailsUrl,
} from "./pr_details_access_model";
import {
  isComplianceFailureText,
  isSecurityFailureText,
  isSystemicProviderErrorText,
  prStateFromAgentDecision,
  type PrProcessingState,
} from "./pr_state";
import { normalizeReviewDecision } from "./review_decision_model";
import { PI_TOOL_NAMES } from "./pi/tool_contract";
import type { ReviewGateStatus } from "./review_gate_model";
import type { RemediationPolicyDecision } from "./remediation_policy_model";

export type PrProcessingMode = "for-review" | "for-landing" | string;

export type PrProcessingFailureState = "blocked" | "changes_requested" | "failed" | "failed:compliance" | "failed:security";

export interface NormalizedPrProcessingInput {
  pr_number: number;
  head_branch: string;
  base_branch: string;
  url: string;
  title: string;
  mode: PrProcessingMode;
}

export interface PrProcessingValidationError {
  pr_number: number | null;
  field: "number" | "head_branch" | "base_branch" | "url";
  reason: string;
  state: PrProcessingFailureState | null;
}

export type PrProcessingInputResult =
  | { ok: true; value: NormalizedPrProcessingInput }
  | { ok: false; error: PrProcessingValidationError };

export interface PrAgentWorkItemPlan extends Record<string, unknown> {
  kind: "pr";
  repo?: string;
  repo_path: string;
  pr_number: number;
  mode: PrProcessingMode;
  title: string;
  url: string;
  head_branch: string;
  base_branch: string;
  prompt: string;
}

export interface PrProcessingNotificationPlan {
  message: string;
  title: string;
  priority: string;
  tags: string[];
}

export interface PrContextGatherFailurePlan {
  state: PrProcessingFailureState;
  gate: ReviewGateStatus;
  notification: PrProcessingNotificationPlan;
}

export interface PrAgentCompletionPlan {
  success: boolean;
  state: PrProcessingState;
  gate: ReviewGateStatus;
  notification: PrProcessingNotificationPlan;
}

export interface PrAgentExceptionPlan {
  state: PrProcessingFailureState;
  gate: ReviewGateStatus;
  notification: PrProcessingNotificationPlan;
}

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function conciseFailureText(v: unknown): string {
  if (typeof v !== "string") return "";
  return v.trim().replace(/\s+/g, " ");
}

function firstConciseText(...values: unknown[]): string {
  return values.map(conciseFailureText).find(Boolean) ?? "";
}

function normalizedToken(value: unknown): string {
  return conciseFailureText(value).toLowerCase().replace(/[\s-]+/g, "_");
}

export interface PrAgentResultLike {
  returncode: number;
  result: unknown;
  stderr: string;
  stdout: string;
}

export interface PrAgentResultDecision {
  success: boolean;
  failure_reason: string | null;
  failure_state: PrProcessingFailureState | null;
  gate_status: "pass" | "blocked" | "failed";
  gate_explanation: string;
  provider_failure?: boolean;
  retry_exhausted?: boolean;
}

export interface PrMergeVerification {
  available: boolean;
  merged: boolean;
  state: string;
  failure_reason: string | null;
}

export type PrAgentResultStatus = "success" | "failure" | "unknown";

function prAgentResultStatusText(result: unknown): string {
  const resultObj = asRecord(result);
  return firstConciseText(
    resultObj["status"],
    resultObj["state"],
    resultObj["outcome"],
    resultObj["conclusion"],
    resultObj["result_status"],
    resultObj["resultStatus"],
  );
}

export function prAgentResultStatus(result: unknown): PrAgentResultStatus {
  const status = prAgentResultStatusText(result);
  const token = normalizedToken(status);
  if (/^(?:success|succeeded|completed|complete|pass|passed|ok|merged|landed)$/.test(token)) return "success";
  if (/^(?:failure|failed|fail|error|errored|blocked|cancelled|canceled|timeout|timed_out)$/.test(token)) return "failure";
  return "unknown";
}

export function prAgentResultFailureDetail(result: unknown): string {
  const resultObj = asRecord(result);
  return firstConciseText(
    resultObj["error"],
    resultObj["error_message"],
    resultObj["errorMessage"],
    resultObj["failure_reason"],
    resultObj["failureReason"],
    resultObj["summary"],
    resultObj["message"],
    resultObj["detail"],
    resultObj["details"],
  );
}

export function verifyPrMergeCompletion(prDetails: unknown): PrMergeVerification {
  const details = asRecord(prDetails);
  const state = normalizedToken(prDetailsStateText(details)).toUpperCase();
  const mergedAt = prDetailsMergedAt(details);
  const merged = state === "MERGED" || mergedAt === true ||
    (typeof mergedAt === "string" && mergedAt.trim().length > 0);

  if (merged) {
    return { available: true, merged: true, state: state || "MERGED", failure_reason: null };
  }
  if (Object.keys(details).length === 0 || !state) {
    return {
      available: false,
      merged: false,
      state,
      failure_reason: "pi reported success, but merge-god could not verify the PR merge state on GitHub",
    };
  }
  return {
    available: true,
    merged: false,
    state,
    failure_reason: state === "CLOSED"
      ? "pi reported success, but GitHub reports the PR is CLOSED without a merge"
      : `pi reported success, but GitHub reports the PR is ${state} and unmerged`,
  };
}

function prAgentResultNeeds(result: unknown): string[] {
  const resultObj = asRecord(result);
  return [
    ...asArray(resultObj["needs"]),
    ...asArray(resultObj["requirements"]),
    resultObj["next_action"],
    resultObj["nextAction"],
    resultObj["required_action"],
    resultObj["requiredAction"],
  ]
    .map(conciseFailureText)
    .filter((item) => item.length > 0);
}

export function extractBudgetTerminationReason(text: string): string | null {
  if (!text) return null;
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (/^pi (?:tool-call budget exceeded|process timed out|watchdog:|runtime error:)/i.test(line)) {
      return line;
    }
  }
  return null;
}

function assistantMessageHasSubstance(msg: Record<string, unknown>): boolean {
  const usage = asRecord(msg["usage"]);
  const totalTokens = typeof usage["totalTokens"] === "number" ? usage["totalTokens"] : 0;
  const inputTokens = typeof usage["input"] === "number" ? usage["input"] : 0;
  const outputTokens = typeof usage["output"] === "number" ? usage["output"] : 0;
  if (totalTokens > 0 || inputTokens > 0 || outputTokens > 0) return true;

  const content = msg["content"];
  if (typeof content === "string" && content.trim().length > 0) return true;
  if (Array.isArray(content)) {
    for (const item of content) {
      const block = asRecord(item);
      const blockType = typeof block["type"] === "string" ? block["type"] : "";
      if (blockType === "toolCall" || blockType === "tool_use") return true;
      if (typeof block["text"] === "string" && block["text"].trim().length > 0) return true;
    }
  }
  return false;
}

function classifyAssistantTurnError(msg: Record<string, unknown>): string | null {
  const stopReason = conciseFailureText(msg["stopReason"]);
  const errorMessage = conciseFailureText(msg["errorMessage"]);
  if (stopReason === "error" || errorMessage.length > 0) {
    return errorMessage || "assistant turn ended with stopReason=error";
  }
  if (stopReason === "length") {
    return "assistant turn truncated: reached output/context token limit (stopReason=length)";
  }
  if (stopReason === "aborted") {
    return errorMessage || "assistant turn aborted";
  }
  if ("usage" in msg && !assistantMessageHasSubstance(msg)) {
    return "provider returned zero-token empty response (possible expired session or gateway error)";
  }
  return null;
}

/**
 * Update the rolling unrecovered assistant/runtime error state across pi's
 * `--mode json` event stream. Clears transient turn errors if a subsequent
 * assistant turn completes normally with non-empty substance.
 */
export function updatePiStreamErrorState(
  currentError: string | null,
  eventValue: unknown,
): string | null {
  if (typeof eventValue !== "object" || eventValue === null) return currentError;
  const event = eventValue as Record<string, unknown>;
  const type = typeof event["type"] === "string" ? event["type"] : "";

  if (type === "error") {
    const errObj = asRecord(event["error"]);
    const detail = firstConciseText(
      event["errorMessage"],
      event["message"],
      typeof event["error"] === "string" ? event["error"] : "",
      errObj["message"],
      errObj["error"],
    );
    return detail || "unknown pi stream error";
  }

  if (type === "auto_retry_end" && event["success"] === false) {
    return (
      firstConciseText(event["finalError"], event["errorMessage"], event["error"]) ||
      "provider auto-retry exhausted"
    );
  }

  if (type === "message_end" || type === "turn_end") {
    const msg = asRecord(event["message"]);
    if (Object.keys(msg).length === 0) return currentError;
    if (msg["role"] !== "assistant") {
      const err = classifyAssistantTurnError(msg);
      return err ?? currentError;
    }
    const turnErr = classifyAssistantTurnError(msg);
    if (turnErr) {
      if (currentError && turnErr.startsWith("provider returned zero-token empty response")) {
        return currentError;
      }
      return turnErr;
    }
    return null;
  }

  if (type === "agent_end" && Array.isArray(event["messages"])) {
    for (let i = event["messages"].length - 1; i >= 0; i--) {
      const msg = asRecord(event["messages"][i]);
      if (msg["role"] !== "assistant") continue;
      const turnErr = classifyAssistantTurnError(msg);
      if (turnErr) {
        if (currentError && turnErr.startsWith("provider returned zero-token empty response")) {
          return currentError;
        }
        return turnErr;
      }
      return null;
    }
  }

  return currentError;
}

export function extractPiRuntimeErrorFromJsonStream(stdout: string): string | null {
  if (!stdout) return null;
  let state: string | null = null;
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) continue;
    try {
      state = updatePiStreamErrorState(state, JSON.parse(line));
    } catch {
      // Ignore non-JSON or truncated diagnostic lines.
    }
  }
  return state;
}

function nonJsonStreamStdout(stdout: string): string {
  if (!stdout) return "";
  const kept: string[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        if (typeof parsed["type"] === "string") continue;
      } catch {
        // Keep malformed non-event text.
      }
    }
    kept.push(trimmed);
  }
  return kept.join(" ");
}

export function piAgentFailureReason(
  returncode: number,
  result: unknown,
  stderr: string,
  stdout: string,
): string {
  const status = prAgentResultStatus(result);
  const budgetReason = extractBudgetTerminationReason(stderr);
  const streamError = extractPiRuntimeErrorFromJsonStream(stdout);
  const runtimeReason = budgetReason ?? (streamError ? `pi runtime error: ${streamError}` : null);
  const candidates = [
    prAgentResultFailureDetail(result),
    runtimeReason ?? "",
    stderr,
    nonJsonStreamStdout(stdout),
  ];
  const detail = candidates.map(conciseFailureText).find(Boolean);
  if (runtimeReason && !prAgentResultFailureDetail(result)) return runtimeReason;
  if (returncode !== 0 && detail) return `pi exited ${returncode}: ${detail}`;
  if (returncode !== 0) return `pi exited ${returncode}`;
  if (result === null || result === undefined) return `pi agent exited without reporting ${PI_TOOL_NAMES.complete} result`;
  if (status === "unknown") {
    return detail
      ? `pi agent reported completion without successful status: ${detail}`
      : "pi agent reported completion without successful status";
  }
  return detail || "pi agent reported failure";
}

export function extractFailedCheckNames(prContext: unknown): string[] {
  if (!prContext || typeof prContext !== "object" || Array.isArray(prContext)) return [];
  const ci = (prContext as Record<string, unknown>)["ci_status"];
  if (!ci || typeof ci !== "object" || Array.isArray(ci)) return [];
  const failed = (ci as Record<string, unknown>)["failed_checks"];
  if (!Array.isArray(failed)) return [];
  const names: string[] = [];
  for (const item of failed) {
    if (typeof item === "string" && item.trim()) {
      names.push(item.trim());
    } else if (item && typeof item === "object" && !Array.isArray(item)) {
      const name = (item as Record<string, unknown>)["name"];
      if (typeof name === "string" && name.trim()) names.push(name.trim());
    }
  }
  return names;
}

export function classifyPrFailureState(
  reason: string,
  result: unknown = null,
  failedCheckNames: readonly string[] = [],
): PrProcessingFailureState {
  // Worker-side LLM provider auth / reachability failures are systemic infrastructure
  // issues, not PR-level blockers — keep the PR retryable rather than marking merge:blocked.
  if ((result === null || result === undefined) && isSystemicProviderErrorText(reason)) {
    return "failed";
  }

  const text = [
    reason,
    prAgentResultStatusText(result),
    prAgentResultFailureDetail(result),
    ...prAgentResultNeeds(result),
    ...failedCheckNames,
  ]
    .map(conciseFailureText)
    .join(" ")
    .toLowerCase();

  if (isSecurityFailureText(text)) {
    return "failed:security";
  }

  if (isComplianceFailureText(text)) {
    return "failed:compliance";
  }

  if (
    /\b(blocked|need|needs|needed|requires?|manual|human|maintainer|operator|approval|authorize|authorization|permission|permissions|credential|credentials|auth|authentication|rate limit|branch protection|ruleset|not allowed on this repository)\b/.test(
      text,
    )
  ) {
    return "blocked";
  }

  return "failed";
}

export function classifyPrAgentResult(
  result: PrAgentResultLike,
  prDetailsAfterCompletion?: unknown,
  failedCheckNames: readonly string[] = [],
  _mode: "for-landing" | "for-review" = "for-landing",
): PrAgentResultDecision {
  const status = prAgentResultStatus(result.result);
  const changesRequested = isPublishedChangesRequest(asRecord(result.result)["semantic_review"]);
  const inferredCompletion = asRecord(result.result)["auto_finalized"] === true;
  const agentSucceeded = result.returncode === 0 && status === "success" && !inferredCompletion;
  const mergeVerification = prDetailsAfterCompletion === undefined
    ? null
    : verifyPrMergeCompletion(prDetailsAfterCompletion);
  const verifiedMergedOnGithub = mergeVerification?.merged === true;
  const success = verifiedMergedOnGithub || (agentSucceeded && (mergeVerification?.merged ?? true));
  if (success) {
    return {
      success: true,
      failure_reason: null,
      failure_state: null,
      gate_status: "pass",
      gate_explanation: agentSucceeded
        ? "Pi agent completed successfully."
        : "PR verified MERGED on GitHub after agent exited non-zero.",
    };
  }

  if (changesRequested || normalizeReviewDecision(prDetailsReviewDecision(prDetailsAfterCompletion)) === "CHANGES_REQUESTED") {
    const reason = "Changes requested: blocking comments published; parked until changes, re-review, and explicit unpark";
    return { success: false, failure_reason: reason, failure_state: "changes_requested", gate_status: "blocked", gate_explanation: reason };
  }
  const failureReason = inferredCompletion
    ? "pi agent stopped without explicit mg_complete; automatic completion is not evidence of success"
    : agentSucceeded && mergeVerification?.failure_reason
      ? mergeVerification.failure_reason
      : piAgentFailureReason(result.returncode, result.result, result.stderr, result.stdout);
  const providerFailure =
    (result.result === null || result.result === undefined) &&
    isSystemicProviderErrorText(failureReason);
  const failureState = classifyPrFailureState(failureReason, result.result, failedCheckNames);
  const gateStatus: "blocked" | "failed" = failureState === "blocked" ? "blocked" : "failed";
  return {
    success: false,
    failure_reason: failureReason,
    failure_state: failureState,
    gate_status: gateStatus,
    gate_explanation: failureReason,
    ...(providerFailure ? { provider_failure: true } : {}),
  };
}

export function applyPrRetryBudget(
  decision: PrAgentResultDecision,
  opts: {
    attemptNumber: number;
    maxAttempts: number;
    headAdvanced: boolean;
    headSha?: string | null;
  },
): PrAgentResultDecision {
  const maxAttempts = Math.max(1, opts.maxAttempts);
  if (
    decision.success ||
    decision.provider_failure ||
    opts.headAdvanced ||
    (decision.failure_state !== "failed" && decision.failure_state !== null) ||
    opts.attemptNumber < maxAttempts
  ) {
    return decision;
  }
  const shaNote = opts.headSha ? ` on ${opts.headSha.slice(0, 7)}` : "";
  const exhaustionNote = `Retry budget exhausted (${opts.attemptNumber}/${maxAttempts} attempts${shaNote}); marking merge:failed.`;
  return {
    ...decision,
    failure_state: "failed",
    gate_status: "failed",
    retry_exhausted: true,
    gate_explanation: `${decision.gate_explanation} — ${exhaustionNote}`,
  };
}

export function buildPrProcessingStartNotification(
  input: NormalizedPrProcessingInput,
): PrProcessingNotificationPlan {
  return {
    message: `Processing PR #${input.pr_number}: ${input.title}\nMode: ${input.mode}`,
    title: `PR #${input.pr_number} - Processing Started`,
    priority: "default",
    tags: ["robot", "arrows_clockwise"],
  };
}

export function buildPrContextGatherFailurePlan(
  input: NormalizedPrProcessingInput,
  reason: string,
): PrContextGatherFailurePlan {
  return {
    state: classifyPrFailureState(reason),
    gate: {
      rule: "context-gathered",
      status: "blocked",
      explanation: reason,
    },
    notification: {
      message: `PR #${input.pr_number} failed: ${input.title}\nError gathering context: ${reason.slice(0, 100)}`,
      title: `PR #${input.pr_number} - Error`,
      priority: "high",
      tags: ["x", "warning"],
    },
  };
}

export function buildPrAgentCompletionPlan(
  input: NormalizedPrProcessingInput,
  decision: PrAgentResultDecision,
  returncode: number,
  durationSeconds: number,
): PrAgentCompletionPlan {
  const state = prStateFromAgentDecision(decision);
  return {
    success: decision.success,
    state,
    gate: {
      rule: "pi-agent",
      status: decision.gate_status,
      explanation: decision.gate_explanation,
    },
    notification: decision.failure_state === "changes_requested"
      ? { message: `PR #${input.pr_number} parked: ${input.title}\nChanges requested. Address published blocking findings, obtain re-review, and explicitly unpark.`,
          title: `PR #${input.pr_number} - Changes Requested`, priority: "high", tags: ["pause_button", "eyes"] }
      : decision.success
      ? {
          message: `PR #${input.pr_number} completed: ${input.title}\n` +
            `Mode: ${input.mode}\n` +
            `Duration: ${durationSeconds.toFixed(1)}s`,
          title: `PR #${input.pr_number} - Complete`,
          priority: "default",
          tags: ["white_check_mark", "rocket"],
        }
      : {
          message: `PR #${input.pr_number} failed: ${input.title}\n` +
            `Return code: ${returncode}\n` +
            `Duration: ${durationSeconds.toFixed(1)}s`,
          title: `PR #${input.pr_number} - Failed`,
          priority: "high",
          tags: ["x", "warning"],
        },
  };
}

export function buildPrAgentExceptionPlan(
  input: NormalizedPrProcessingInput,
  reason: string,
): PrAgentExceptionPlan {
  const state = classifyPrFailureState(reason);
  return {
    state,
    gate: {
      rule: "pi-agent",
      status: state,
      explanation: reason,
    },
    notification: {
      message: `PR #${input.pr_number} exception: ${reason.slice(0, 100)}`,
      title: `PR #${input.pr_number} - Error`,
      priority: "urgent",
      tags: ["x", "warning"],
    },
  };
}

export function normalizePrProcessingInput(
  pr: Record<string, unknown>,
  defaultBranch = "main",
  mode: PrProcessingMode = "for-landing",
): PrProcessingInputResult {
  const prNumber = prDetailsNumber(pr);
  const headBranch = prDetailsHeadBranch(pr);
  const baseBranch = prDetailsBaseBranch(pr, defaultBranch);
  const url = prDetailsUrl(pr);
  const title = prDetailsTitle(pr, "Unknown");

  if (prNumber === null) {
    return {
      ok: false,
      error: {
        pr_number: null,
        field: "number",
        reason: "Missing PR number",
        state: null,
      },
    };
  }

  if (!headBranch) {
    return {
      ok: false,
      error: {
        pr_number: prNumber,
        field: "head_branch",
        reason: "Missing head branch",
        state: "blocked",
      },
    };
  }

  if (!url) {
    return {
      ok: false,
      error: {
        pr_number: prNumber,
        field: "url",
        reason: "Missing PR URL",
        state: "blocked",
      },
    };
  }

  if (!validateGitRef(headBranch)) {
    return {
      ok: false,
      error: {
        pr_number: prNumber,
        field: "head_branch",
        reason: `Invalid head branch name: ${headBranch}`,
        state: "failed",
      },
    };
  }

  if (!validateGitRef(baseBranch)) {
    return {
      ok: false,
      error: {
        pr_number: prNumber,
        field: "base_branch",
        reason: `Invalid base branch name: ${baseBranch}`,
        state: "failed",
      },
    };
  }

  return {
    ok: true,
    value: {
      pr_number: prNumber,
      head_branch: headBranch,
      base_branch: baseBranch,
      url,
      title,
      mode,
    },
  };
}

export function buildPrAgentWorkItemPlan(
  input: NormalizedPrProcessingInput,
  prompt: string,
  repoPath: string,
  repoName: string | null = null,
  remediationPolicy: RemediationPolicyDecision | null = null,
): PrAgentWorkItemPlan {
  return {
    kind: "pr",
    repo: repoName ?? undefined,
    repo_path: repoPath,
    pr_number: input.pr_number,
    mode: input.mode,
    title: input.title,
    url: input.url,
    head_branch: input.head_branch,
    base_branch: input.base_branch,
    prompt,
    ...(remediationPolicy
      ? {
          disposition_setting: remediationPolicy.effective_mode,
          remediation_policy: remediationPolicy,
        }
      : {}),
  };
}
