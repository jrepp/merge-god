#!/usr/bin/env node
/**
 * PR Merge Loop — Automatically processes and merges PRs using the pi agent
 * (via the merge-god pi extension and coordination API).
 *
 * Ported from pr-loop.py. Continuously loops over open PRs, syncing the repo,
 * fixing conflicts, responding to reviews, and fixing CI.
 *
 * Usage: ./pr-loop.ts <repo_path> [--watch-issues] [--interactive]
 *
 * Label contract:
 *   - PRs labeled `for-review` get comprehensive review + improvements.
 *   - PRs labeled `for-landing` get basic processing toward a merge.
 *   - PRs labeled `duplicate` are held for evidence-based duplicate analysis.
 *   - Issues labeled `for-impl` get implemented (when --watch-issues is set).
 *   - No label = the PR is skipped.
 */

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as readline from "node:readline";
import YAML from "yaml";
import { runPiAgent, type AgentObservation, type PiAgentResult, type WorkItem } from "./coordination";
import { AppStore } from "./app_store";
import { registerAgentMetrics } from "./agent_metrics";
import { PI_TOOL_NAMES } from "./pi/tool_contract";
import {
  evidenceSummaryFromPrDetailsAndContext,
  renderPublishedReviewGateStatusComment,
  renderReviewGateStatusComment,
  type ReviewGateEvidenceSummary,
  type ReviewGateStatus,
} from "./evidence_comment";
import type { GitOpsObserver } from "./git_ops";
import { SyncStore } from "@merge-god/github-sync";
import type { DiffAvailability } from "./merge_pr_model";
import { parseMergeTreeConflicts } from "./merge_tree_conflict_model";
import { createSpawnCommandRunner } from "./command_runner";
import {
  enableDryRun,
  ExecutionPolicy,
  dryRunFromEnv,
  type OperationTrace,
} from "./execution_policy";
import {
  classifyDownstreamFailureSignals,
  externalCommandmentsPath,
  formatExternalCommandmentsForPrompt,
  loadOrDeriveExternalCommandments,
  MAX_GUIDANCE_CHARS,
  reviseExternalCommandments,
} from "./external_commandments";
import { validateGitRef } from "./git_ref";
import { analyzeCiStatus, gatherPrContextFromSource } from "./pr_context_gatherer";
import { GhCliPullRequestContextSource } from "./pr_context_source";
import {
  findOwnedReviewGateCacheComment as findOwnedReviewGateCacheCommentRecord,
  isReviewGateCommentUnchanged,
  planReviewGateCommentCommand,
} from "./review_gate_comment_model";
import {
  categorizeOpenPrs,
  planStackedPrMergeOrder,
  type CategorizedPRs,
} from "./pr_loop_model";
import {
  activePrStateLabel,
  DEFAULT_STALE_PROCESSING_MINUTES,
  isStaleProcessingLabel,
  isSystemicProviderErrorText,
  PR_STATE_LABELS,
  prStateLabel,
  stalePrStateLabelNames,
  type PrProcessingState,
} from "./pr_state";
import { prDetailsLabels, prDetailsNumber, prDetailsReviewDecision, prDetailsHeadSha } from "./pr_details_access_model";
import { prQueueInfoFromRecord } from "./pr_queue_display_model";
import {
  applyPrRetryBudget,
  buildPrAgentCompletionPlan,
  buildPrAgentExceptionPlan,
  buildPrAgentWorkItemPlan,
  buildPrContextGatherFailurePlan,
  buildPrProcessingStartNotification,
  classifyPrAgentResult,
  classifyPrFailureState,
  extractFailedCheckNames,
  normalizePrProcessingInput,
  prAgentResultStatus,
  piAgentFailureReason,
} from "./pr_processor_model";
import {
  buildIssuePrompt,
  buildPrPrompt,
  formatResumeCheckpointSection,
  resolveMergeStrategy,
  type RepoMergeStrategy,
} from "./pr_prompt";
import { reviewGateStatusesFromContext, finalReviewGateStatuses } from "./review_gate_status";
import { normalizeReviewDecision } from "./review_decision_model";
import { publishedSemanticReview, type SemanticReviewReceipt } from "./semantic_review";
import {
  REMEDIATION_MODE_LABELS,
  repositoryRemediationModeFromPolicy,
  resolveRemediationPolicy,
  remediationPolicySummary,
  type RemediationMode,
} from "./remediation_policy_model";
import {
  addTelemetryEvent,
  initializeTelemetry,
  recordPromptRendered,
  recordOperation,
  shutdownTelemetry,
  sanitizeSpanAttributes,
  withTelemetrySpan,
} from "./telemetry";
import { TrajectoryRuntime, type RuntimeStartResult } from "./trajectory_runtime";
import {
  MetricsRegistry,
  registerLoopMetrics,
  registerProcessMetrics,
  startMetricsServer,
  type LoopMetrics,
  type MetricsServer,
} from "./metrics_server";
import {
  parseRepositoryIdentity,
  repositoryIdentityMatches,
  type RepositoryIdentity,
} from "./repository_identity_model";

export { renderReviewGateStatusComment } from "./evidence_comment";
export { validateGitRef } from "./git_ref";
export { classifyPrFailureState, piAgentFailureReason } from "./pr_processor_model";
export { buildIssuePrompt, buildPrPrompt, buildReviewPrompt } from "./pr_prompt";
export type { PrProcessingState } from "./pr_state";

export interface ProcessingDependencies {
  executionPolicy?: ExecutionPolicy;
  runAgent?: typeof runPiAgent;
}

async function executeAgent(
  workItem: WorkItem,
  repoPath: string,
  options: Parameters<typeof runPiAgent>[2],
  dependencies: ProcessingDependencies,
) {
  const policy = dependencies.executionPolicy ?? currentExecutionPolicy();
  return policy.perform<PiAgentResult>(
    {
      kind: "agent",
      name: "run pi agent",
      effect: "mutation",
      target: workItem.kind === "pr" ? `pr:${workItem.pr_number}` : `issue:${workItem.issue_number}`,
      metadata: {
        work_item_kind: workItem.kind,
        pr_number: workItem.pr_number,
        issue_number: workItem.issue_number,
        mode: workItem.mode,
        prompt_size: workItem.prompt.length,
      },
    },
    () => (dependencies.runAgent ?? runPiAgent)(workItem, repoPath, options),
  );
}

// SyncStore persists PR context for offline agent runs.
const DB_AVAILABLE: boolean = true;
const MERGE_GOD_PACKAGE_ROOT = dirname(fileURLToPath(import.meta.url));

// --- Small unexported coercion helpers --------------------------------------

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function toNum(v: unknown, dflt = 0): number {
  return typeof v === "number" ? v : dflt;
}

function toStr(v: unknown, dflt = ""): string {
  return typeof v === "string" ? v : dflt;
}

function hasGuidanceValue(v: unknown): boolean {
  if (typeof v === "string") return v.trim().length > 0;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object" && v !== null) return Object.keys(v).length > 0;
  return v !== undefined && v !== null;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function sleep(ms: number): Promise<void> {
  return currentExecutionPolicy().perform(
    {
      kind: "delay",
      name: "sleep",
      effect: "mutation",
      target: `${ms}ms`,
      metadata: { duration_ms: ms },
    },
    () => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)),
  ).then(() => undefined);
}

// --- Logging ----------------------------------------------------------------

/** Emit structured JSON logs with timestamp. */
export function logJson(eventType: string, data: Record<string, unknown>): void {
  const enriched = { dry_run: dryRunFromEnv(), ...data };
  const entry = {
    timestamp: new Date().toISOString().replace("+00:00", "Z"),
    event: eventType,
    data: enriched,
  };
  addTelemetryEvent(`log.${eventType}`, logTelemetryAttributes(eventType, enriched));
  if (eventType === "operation_trace") recordOperation(enriched);
  console.log(JSON.stringify(entry));
}

function currentExecutionPolicy(): ExecutionPolicy {
  return new ExecutionPolicy({
    observer: (event: OperationTrace) => logJson("operation_trace", { ...event }),
  });
}

function logTelemetryAttributes(eventType: string, data: Record<string, unknown>): Record<string, unknown> {
  const attrs: Record<string, unknown> = { "merge_god.event_type": eventType };
  for (const key of [
    "action",
    "pr_number",
    "issue_number",
    "mode",
    "phase",
    "phase_name",
    "success",
    "returncode",
    "duration",
    "error",
  ]) {
    if (data[key] !== undefined) attrs[`merge_god.${key}`] = data[key];
  }
  return attrs;
}

function createGitOpsObserver(): GitOpsObserver {
  return {
    onEvent(event) {
      logJson("git_ops", event as unknown as Record<string, unknown>);
    },
    onMetric(metric) {
      logJson("metric", {
        name: metric.name,
        value: metric.value,
        tags: metric.tags ?? {},
      });
    },
  };
}

function createAgentObservationObserver(): (observation: AgentObservation) => void {
  return (observation) => {
    logJson("agent_observation", observation as unknown as Record<string, unknown>);
  };
}

/**
 * Request user confirmation for an action (interactive mode only).
 *
 * Polls stdin for a JSON response line of the form `{"approved": true|false}`.
 * Returns true if approved, false if declined, errored, or timed out.
 */
export type ConfirmationOutcome = "approved" | "declined" | "timed_out";
export type ApprovalPolicy = "all" | "landing_only" | "none";

/**
 * Determine whether interactive confirmation is required for a PR/issue mode.
 *
 * - `all` (default): require operator decree for all modes when interactive.
 * - `landing_only`: auto-approve `for-review` analysis/remediation; require
 *   operator decree only for `for-landing` merges.
 * - `none`: never pause for operator decrees.
 */
export function shouldRequireConfirmation(
  mode: string,
  interactive: boolean,
  policy: ApprovalPolicy | string | null | undefined = process.env["MERGE_GOD_APPROVAL_POLICY"],
): boolean {
  if (!interactive) return false;
  const normalized = (policy ?? "all").trim().toLowerCase();
  if (normalized === "none") return false;
  if (normalized === "landing_only") {
    return mode === "for-landing";
  }
  return true;
}

/**
 * Request interactive confirmation from the dashboard / operator via stdin.
 *
 * Returns `"approved"`, `"declined"`, or `"timed_out"`. Each request includes a
 * unique `request_id` so stale responses buffered in stdin for a timed-out
 * prompt can never accidentally approve a subsequent PR.
 */
export async function requestConfirmationOutcome(
  actionType: string,
  description: string,
  prNumber: string | null = null,
  details: Record<string, unknown> | null = null,
  timeout = 300,
): Promise<ConfirmationOutcome> {
  const requestId = randomUUID();
  logJson("request_confirmation", {
    request_id: requestId,
    action_type: actionType,
    description,
    pr_number: prNumber,
    details: details ?? {},
  });

  const execution = await currentExecutionPolicy().perform(
    {
      kind: "confirmation",
      name: actionType,
      effect: "mutation",
      target: prNumber === null ? undefined : `pr:${prNumber}`,
      metadata: { request_id: requestId, description, details: details ?? {}, timeout_seconds: timeout },
    },
    () => new Promise<ConfirmationOutcome>((resolve) => {
      let settled = false;
      const finish = (val: ConfirmationOutcome): void => {
        if (settled) return;
        settled = true;
        rl.close();
        process.stdin.unref?.();
        clearTimeout(timeoutHandle);
        resolve(val);
      };

      process.stdin.ref?.();
      const rl = readline.createInterface({ input: process.stdin, terminal: false });

      const timeoutHandle = setTimeout(() => {
        logJson("confirmation_timeout", { request_id: requestId, action_type: actionType, timeout_seconds: timeout });
        finish("timed_out");
      }, timeout * 1000);

      rl.on("line", (line: string) => {
        if (settled) return;
        const trimmed = line.trim();
        if (!trimmed) return;
        try {
          const response = JSON.parse(trimmed) as { approved?: boolean; request_id?: string };
          if (response.request_id && response.request_id !== requestId) {
            logJson("confirmation_stale_ignored", {
              expected_request_id: requestId,
              received_request_id: response.request_id,
              action_type: actionType,
            });
            return;
          }
          const approved = !!response.approved;
          logJson("confirmation_received", { request_id: requestId, action_type: actionType, approved });
          finish(approved ? "approved" : "declined");
        } catch (e) {
          logJson("confirmation_error", {
            request_id: requestId,
            action_type: actionType,
            error: `JSON decode error: ${errMsg(e)}`,
            line: trimmed.slice(0, 100),
          });
          finish("declined");
        }
      });

      rl.on("close", () => finish("declined"));
      rl.on("error", (e) => {
        logJson("confirmation_error", { request_id: requestId, action_type: actionType, error: errMsg(e) });
        finish("declined");
      });
    }),
    "approved" as ConfirmationOutcome,
  );
  return execution.value ?? "approved";
}

export async function requestConfirmation(
  actionType: string,
  description: string,
  prNumber: string | null = null,
  details: Record<string, unknown> | null = null,
  timeout = 300,
): Promise<boolean> {
  return (await requestConfirmationOutcome(actionType, description, prNumber, details, timeout)) === "approved";
}

/**
 * Send a notification to the ntfy.sh topic.
 *
 * Returns true if sent successfully, false otherwise.
 */
export function shouldCircuitBreakChronicPr(
  streak: { consecutive_failures: number; last_failed_at: string | null; last_error: string | null },
  maxConsecutiveFailures = 3,
  cooldownSeconds = 2 * 3600,
  nowMs = Date.now(),
): boolean {
  if (streak.consecutive_failures < Math.max(1, maxConsecutiveFailures)) return false;
  if (!streak.last_failed_at) return true;
  const lastMs = Date.parse(streak.last_failed_at);
  if (!Number.isFinite(lastMs)) return true;
  return (nowMs - lastMs) < cooldownSeconds * 1000;
}

function parseNotificationRef(text: string, pattern: RegExp): number | null {
  const m = text.match(pattern);
  if (!m?.[1]) return null;
  const n = Number.parseInt(m[1], 10);
  return Number.isFinite(n) ? n : null;
}

export async function sendNotification(
  message: string,
  title: string | null = null,
  priority = "default",
  tags: string[] | null = null,
): Promise<boolean> {
  const topicUrl = "https://ntfy.sh/merge-god-sez";
  const combined = `${title ?? ""}\n${message}`;
  const prNumber = parseNotificationRef(combined, /\bPR\s+#(\d+)\b/i);
  const issueNumber = parseNotificationRef(combined, /\bIssue\s+#(\d+)\b/i);
  const cleanTags = tags ?? [];

  try {
    const headers: Record<string, string> = {
      "Content-Type": "text/plain; charset=utf-8",
    };
    if (title) headers["Title"] = title;
    if (priority) headers["Priority"] = priority;
    if (tags) headers["Tags"] = tags.join(",");

    const execution = await currentExecutionPolicy().perform(
      {
        kind: "notification",
        name: "send ntfy notification",
        effect: "mutation",
        target: topicUrl,
        metadata: { title, priority, tags, message_length: message.length },
      },
      () => fetch(topicUrl, {
        method: "POST",
        headers,
        body: message,
        signal: AbortSignal.timeout(10_000),
      }),
    );
    if (execution.outcome === "would_execute") {
      logJson("notification", {
        action: "dry_run",
        title,
        message,
        priority,
        tags: cleanTags,
        pr_number: prNumber,
        issue_number: issueNumber,
        delivered: false,
        message_length: message.length,
      });
      return true;
    }
    const response = execution.value!;

    if (response.status === 200) {
      logJson("notification", {
        action: "sent",
        title,
        message,
        priority,
        tags: cleanTags,
        pr_number: prNumber,
        issue_number: issueNumber,
        delivered: true,
        status: response.status,
        message_length: message.length,
      });
      return true;
    }
    logJson("notification", {
      action: "failed",
      status: response.status,
      title,
      message,
      priority,
      tags: cleanTags,
      pr_number: prNumber,
      issue_number: issueNumber,
      delivered: false,
      message_length: message.length,
    });
    return false;
  } catch (e) {
    logJson("notification", {
      action: "error",
      error: errMsg(e),
      title,
      message,
      priority,
      tags: cleanTags,
      pr_number: prNumber,
      issue_number: issueNumber,
      delivered: false,
      message_length: message.length,
    });
    return false;
  }
}

// --- Command execution ------------------------------------------------------

/**
 * Run a command and return [returncode, stdout, stderr].
 *
 * Mirrors Python run_command: truncates oversized output and converts timeout /
 * not-found conditions into returncode -1 with a descriptive stderr string.
 */
export function runCommand(
  cmd: string[],
  cwd?: string,
  timeout = 300,
  maxOutputSize = 50 * 1024 * 1024,
): [number, string, string] {
  try {
    const result = currentExecutionPolicy().runCommandSync(cmd[0] ?? "", cmd.slice(1), {
      cwd,
      timeoutMs: timeout * 1000,
      maxBuffer: maxOutputSize + Math.max(1024 * 1024, Math.floor(maxOutputSize / 10)),
    });

    let stdout = result.stdout;
    let stderr = result.stderr;

    const stdoutSize = Buffer.byteLength(stdout, "utf8");
    const stderrSize = Buffer.byteLength(stderr, "utf8");

    if (stdoutSize > maxOutputSize) {
      logJson("command_warning", {
        warning: "stdout truncated",
        size: stdoutSize,
        max_size: maxOutputSize,
        command: cmd[0] ?? "unknown",
      });
      stdout = stdout.slice(0, Math.floor(maxOutputSize / 2)) + "\n... [truncated] ...";
    }

    if (stderrSize > maxOutputSize) {
      logJson("command_warning", {
        warning: "stderr truncated",
        size: stderrSize,
        max_size: maxOutputSize,
        command: cmd[0] ?? "unknown",
      });
      stderr = stderr.slice(0, Math.floor(maxOutputSize / 2)) + "\n... [truncated] ...";
    }

    return [result.status, stdout, stderr];
  } catch (e) {
    return [-1, "", `Command failed: ${errMsg(e)}`];
  }
}

function fetchPaginatedGhArray(endpoint: string, eventType: string, prNumber: number): Record<string, unknown>[] {
  const [returncode, stdout, stderr] = runCommand([
    "gh",
    "api",
    endpoint,
    "--paginate",
    "--jq",
    ".[]",
  ]);

  if (returncode !== 0) {
    logJson(eventType, { action: "error", pr_number: prNumber, stderr });
    return [];
  }

  let payload: unknown;
  try {
    const trimmed = stdout.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith("[")) {
      payload = JSON.parse(trimmed);
    } else {
      return trimmed
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    }
  } catch (e) {
    logJson(eventType, { action: "parse_error", pr_number: prNumber, error: errMsg(e) });
    return [];
  }

  return Array.isArray(payload) ? (payload as Record<string, unknown>[]) : [];
}

function createDefaultPrContextSource(): GhCliPullRequestContextSource {
  return new GhCliPullRequestContextSource(createSpawnCommandRunner(logJson), logJson);
}

// --- PR state labels ---------------------------------------------------------

const ensuredPrStateLabels = new Set<string>();
const ensuredRemediationModeLabels = new Set<string>();
let preloadedRepoLabels = false;
const inMemoryPrShaAttempts = new Map<string, { headSha: string | null; attempts: number }>();
let lastProviderFailureReason: string | null = null;

function isAlreadyExistsError(stderr: string): boolean {
  return /already exists|name already exists/i.test(stderr);
}

function preloadExistingRepoLabels(): void {
  if (preloadedRepoLabels) return;
  preloadedRepoLabels = true;
  const [returncode, stdout] = runCommand(["gh", "label", "list", "--json", "name", "--limit", "100"], undefined, 30);
  if (returncode !== 0 || !stdout.trim()) return;
  try {
    const parsed = JSON.parse(stdout) as unknown;
    if (!Array.isArray(parsed)) return;
    const knownStateLabels = new Set(Object.values(PR_STATE_LABELS).map((l) => l.name.toLowerCase()));
    const knownRemediationLabels = new Set(Object.values(REMEDIATION_MODE_LABELS).map((l) => l.name.toLowerCase()));
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rawName = (item as Record<string, unknown>)["name"];
      if (typeof rawName !== "string") continue;
      const lower = rawName.trim().toLowerCase();
      if (knownStateLabels.has(lower)) ensuredPrStateLabels.add(lower);
      if (knownRemediationLabels.has(lower)) ensuredRemediationModeLabels.add(lower);
    }
  } catch {
    // Fall back to per-label create on parse failure.
  }
}

export function ensureRemediationModeLabels(): boolean {
  preloadExistingRepoLabels();
  let ok = true;
  for (const mode of Object.keys(REMEDIATION_MODE_LABELS) as RemediationMode[]) {
    const label = REMEDIATION_MODE_LABELS[mode];
    if (ensuredRemediationModeLabels.has(label.name.toLowerCase())) continue;
    const [returncode, _stdout, stderr] = runCommand(
      [
        "gh",
        "label",
        "create",
        label.name,
        "--color",
        label.color,
        "--description",
        label.description,
      ],
      undefined,
      30,
    );
    if (returncode !== 0 && !isAlreadyExistsError(stderr)) {
      logJson("remediation_mode_label", {
        action: "ensure_failed",
        mode,
        label: label.name,
        stderr,
      });
      ok = false;
      continue;
    }
    ensuredRemediationModeLabels.add(label.name.toLowerCase());
  }
  return ok;
}

function ensurePrStateLabel(state: PrProcessingState): boolean {
  preloadExistingRepoLabels();
  const label = prStateLabel(state);
  if (ensuredPrStateLabels.has(label.name.toLowerCase())) return true;

  const [returncode, _stdout, stderr] = runCommand(
    [
      "gh",
      "label",
      "create",
      label.name,
      "--color",
      label.color,
      "--description",
      label.description,
    ],
    undefined,
    30,
  );

  if (returncode !== 0 && !isAlreadyExistsError(stderr)) {
    logJson("pr_state_label", {
      action: "ensure_failed",
      label: label.name,
      state,
      stderr,
    });
    return false;
  }

  ensuredPrStateLabels.add(label.name.toLowerCase());
  return true;
}

function readCurrentIssueLabelsLower(prNumber: number, knownLabels?: readonly string[]): Set<string> | null {
  if (knownLabels) {
    return new Set(knownLabels.map((l) => l.trim().toLowerCase()).filter(Boolean));
  }
  const [code, stdout] = runCommand(["gh", "issue", "view", String(prNumber), "--json", "labels"], undefined, 30);
  if (code !== 0 || !stdout.trim()) return null;
  try {
    const parsed = JSON.parse(stdout) as Record<string, unknown>;
    if (!Array.isArray(parsed["labels"])) return null;
    const set = new Set<string>();
    for (const item of parsed["labels"]) {
      if (typeof item === "string" && item.trim()) {
        set.add(item.trim().toLowerCase());
      } else if (item && typeof item === "object" && typeof (item as Record<string, unknown>)["name"] === "string") {
        set.add(String((item as Record<string, unknown>)["name"]).trim().toLowerCase());
      }
    }
    return set;
  } catch {
    return null;
  }
}

export function setPrStateLabel(
  prNumber: number,
  state: PrProcessingState,
  reason = "",
  knownLabels?: readonly string[],
): boolean {
  if (!ensurePrStateLabel(state)) return false;

  const targetLabel = prStateLabel(state).name;
  const targetLower = targetLabel.toLowerCase();
  const presentLower = readCurrentIssueLabelsLower(prNumber, knownLabels);
  const allStaleLabels = stalePrStateLabelNames(state);
  const staleLabels = presentLower
    ? allStaleLabels.filter((s) => presentLower.has(s.toLowerCase()))
    : allStaleLabels;
  const alreadyHasTarget = presentLower ? presentLower.has(targetLower) : false;

  if (alreadyHasTarget && staleLabels.length === 0) {
    logJson("pr_state_label", {
      action: "unchanged",
      pr_number: prNumber,
      state,
      label: targetLabel,
      reason: reason ? reason.slice(0, 240) : undefined,
    });
    return true;
  }

  if (!alreadyHasTarget) {
    const [returncode, _stdout, stderr] = runCommand(
      [
        "gh",
        "issue",
        "edit",
        String(prNumber),
        "--add-label",
        targetLabel,
      ],
      undefined,
      30,
    );

    if (returncode !== 0) {
      logJson("pr_state_label", {
        action: "update_failed",
        pr_number: prNumber,
        state,
        label: targetLabel,
        stderr,
      });
      return false;
    }
  }

  for (const staleLabel of staleLabels) {
    const [removeCode, _removeStdout, removeStderr] = runCommand(
      ["gh", "issue", "edit", String(prNumber), "--remove-label", staleLabel],
      undefined,
      30,
    );
    if (removeCode !== 0 && !/not found|does not exist|missing/i.test(removeStderr)) {
      logJson("pr_state_label", {
        action: "remove_stale_failed",
        pr_number: prNumber,
        state,
        label: staleLabel,
        stderr: removeStderr,
      });
    }
  }

  logJson("pr_state_label", {
    action: "updated",
    pr_number: prNumber,
    state,
    label: targetLabel,
    reason: reason ? reason.slice(0, 240) : undefined,
  });
  return true;
}

function ensureAgentAnnotationLabel(name: string): boolean {
  const spec = AGENT_ANNOTATION_LABELS[name];
  if (!spec) return false;
  const [viewCode] = runCommand(["gh", "label", "view", name], undefined, 30);
  if (viewCode === 0) return true;
  const [createCode, _stdout, stderr] = runCommand(
    [
      "gh",
      "label",
      "create",
      name,
      "--color",
      spec.color,
      "--description",
      spec.description,
    ],
    undefined,
    30,
  );
  if (createCode !== 0 && !isAlreadyExistsError(stderr)) {
    logJson("agent_annotation_label", {
      action: "ensure_failed",
      label: name,
      stderr,
    });
    return false;
  }
  return true;
}

export function applyAgentAnnotationLabels(prNumber: number, labels: string[]): boolean {
  const allowedLabels = [...new Set(labels)].filter((label) => label in AGENT_ANNOTATION_LABELS);
  if (allowedLabels.length === 0) return true;
  const ensuredLabels = allowedLabels.filter((label) => ensureAgentAnnotationLabel(label));
  if (ensuredLabels.length === 0) return false;
  const [returncode, _stdout, stderr] = runCommand(
    ["gh", "pr", "edit", String(prNumber), "--add-label", ensuredLabels.join(",")],
    undefined,
    30,
  );
  if (returncode !== 0) {
    logJson("agent_annotation_label", {
      action: "apply_failed",
      pr_number: prNumber,
      labels: ensuredLabels,
      stderr,
    });
    return false;
  }
  logJson("agent_annotation_label", {
    action: "applied",
    pr_number: prNumber,
    labels: ensuredLabels,
  });
  return true;
}

// --- Review gate status comment cache ----------------------------------------

export interface AgentTokenUsage {
  model?: string;
  merge_god_commit?: string;
  merge_god_release?: string;
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
  total_tokens?: number;
  estimated_cost?: number;
  cost_source?: string;
  source?: string;
}

export const AGENT_ANNOTATION_LABELS: Record<string, { description: string; color: string }> = {
  large: {
    description: "Agent annotation: broad PR with many files or substantial review surface",
    color: "7e22ce",
  },
  "too-large": {
    description: "Agent annotation: PR is too large to safely process as one landing unit",
    color: "881337",
  },
  unaligned: {
    description: "Agent annotation: implementation appears unaligned with design, requirements, or merge rules",
    color: "facc15",
  },
  "needs-split": {
    description: "Agent annotation: PR should be split into smaller or underlying PRs",
    color: "c2410c",
  },
  "needs-ci": {
    description: "Agent annotation: CI or validation failures need remediation",
    color: "be123c",
  },
  "needs-rebase": {
    description: "Agent annotation: PR needs to be updated from its base branch",
    color: "fcd34d",
  },
  "needs-conflict-resolution": {
    description: "Agent annotation: PR needs merge conflict resolution",
    color: "b43e0c",
  },
  "needs-review": {
    description: "Agent annotation: PR needs review feedback addressed or approval",
    color: "fdba74",
  },
  "needs-design": {
    description: "Agent annotation: design or requirements clarification is needed before landing",
    color: "a21caf",
  },
  "high-risk": {
    description: "Agent annotation: higher merge risk due to scope, architecture, or validation uncertainty",
    color: "9f1239",
  },
  "low-risk": {
    description: "Agent annotation: low-risk change with narrow scope",
    color: "5eead4",
  },
  "docs-only": {
    description: "Agent annotation: documentation-only change",
    color: "0369a1",
  },
  "test-only": {
    description: "Agent annotation: test-only change",
    color: "1d4ed8",
  },
  "embark-candidate": {
    description: "Agent annotation: candidate for grouped embark validation",
    color: "4f46e5",
  },
  "underlying-needed": {
    description: "Agent annotation: needs an underlying remediation PR or set before landing",
    color: "9a3412",
  },
};

export function agentAnnotationLabelsFromResult(result: unknown): string[] {
  const resultObj = asRecord(result);
  const annotations = asRecord(resultObj["annotations"]);
  const candidates = [
    ...asArray(resultObj["annotation_labels"]),
    ...asArray(annotations["labels"]),
  ];
  const labels = new Set<string>();
  for (const candidate of candidates) {
    const label = toStr(candidate).trim().toLowerCase().replace(/\s+/g, "-");
    if (label in AGENT_ANNOTATION_LABELS) labels.add(label);
  }
  return [...labels];
}

function agentFailureText(result: unknown, failureReason: string | null = null): string {
  const resultObj = asRecord(result);
  const annotations = asRecord(resultObj["annotations"]);
  const statusValues = [
    resultObj["status"],
    resultObj["state"],
    resultObj["outcome"],
    resultObj["conclusion"],
  ];
  const statusIsFailure = statusValues.some((value) =>
    /^(?:blocked|error|failed|failure|timed[-\s]?out|timeout|cancelled)$/i.test(toStr(value).trim())
  );
  const explicitFailureValues = [
    resultObj["error"],
    resultObj["error_message"],
    resultObj["errorMessage"],
    resultObj["failure_reason"],
    resultObj["failureReason"],
    resultObj["required_action"],
    resultObj["requiredAction"],
    resultObj["next_action"],
    resultObj["nextAction"],
    ...asArray(resultObj["needs"]),
    ...asArray(resultObj["requirements"]),
  ];
  const includeNarrative = statusIsFailure || explicitFailureValues.some((value) => Boolean(toStr(value).trim()));
  return [
    failureReason,
    ...(statusIsFailure ? statusValues : []),
    ...explicitFailureValues,
    ...(includeNarrative
      ? [resultObj["summary"], resultObj["message"], resultObj["detail"], resultObj["details"]]
      : []),
    ...asArray(annotations["labels"]),
  ]
    .map((value) => toStr(value).trim())
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

function agentResultHasFailureSignal(result: unknown, failureReason: string | null = null): boolean {
  if (failureReason && failureReason.trim()) return true;

  const resultObj = asRecord(result);
  const statusText = [
    resultObj["status"],
    resultObj["state"],
    resultObj["outcome"],
    resultObj["conclusion"],
  ]
    .map((value) => toStr(value).trim().toLowerCase())
    .filter(Boolean);

  if (statusText.some((value) => /^(?:blocked|error|failed|failure|timed[-\s]?out|timeout|cancelled)$/i.test(value))) {
    return true;
  }

  return [
    resultObj["error"],
    resultObj["error_message"],
    resultObj["errorMessage"],
    resultObj["failure_reason"],
    resultObj["failureReason"],
    resultObj["required_action"],
    resultObj["requiredAction"],
    resultObj["next_action"],
    resultObj["nextAction"],
    ...asArray(resultObj["needs"]),
    ...asArray(resultObj["requirements"]),
  ].some((value) => Boolean(toStr(value).trim()));
}

export function inferredAgentAnnotationLabelsFromFailure(
  result: unknown,
  failureReason: string | null = null,
): string[] {
  const text = agentFailureText(result, failureReason);
  if (!text) return [];
  const labels = new Set<string>();
  if (/\b(?:too\s+large|oversized|large\s+diff|split|smaller\s+prs?|separate\s+prs?)\b/.test(text)) {
    labels.add("needs-split");
  }
  if (/\b(?:(?:ci|status\s+checks?|workflows?|actions?|build|tests?|lint|typecheck|validation)\s+(?:failed|failing|blocked|required|missing|pending|unknown|errored?)|(?:failed|failing|blocked|required|missing|pending|unknown|errored?)\s+(?:ci|status\s+checks?|workflows?|actions?|build|tests?|lint|typecheck|validation)|needs?\s+(?:ci|checks?|build|tests?|lint|typecheck|validation))\b/.test(text)) {
    labels.add("needs-ci");
  }
  if (/\b(?:rebase|behind|out[-\s]+of[-\s]+date|update(?:d)?\s+from\s+(?:base|main|master)|base\s+branch\s+(?:is\s+)?(?:behind|out[-\s]+of[-\s]+date|requires?\s+an?\s+update))\b/.test(text)) {
    labels.add("needs-rebase");
  }
  if (/\b(?:conflict|conflicts|merge\s+conflict|dirty|not\s+mergeable)\b/.test(text)) {
    labels.add("needs-conflict-resolution");
  }
  if (/\b(?:review|changes?\s+requested|approval|approve|approved|required\s+review)\b/.test(text)) {
    labels.add("needs-review");
  }
  if (/\b(?:design|requirements?|spec|architecture|clarification|unclear|unaligned)\b/.test(text)) {
    labels.add("needs-design");
  }
  if (/\b(?:underlying|dependency|dependencies|parent\s+pr|base\s+pr|stack\s+parent|remediation\s+pr)\b/.test(text)) {
    labels.add("underlying-needed");
  }
  return [...labels].filter((label) => label in AGENT_ANNOTATION_LABELS);
}

export function agentAnnotationLabelsForCompletion(
  result: unknown,
  failureReason: string | null = null,
): string[] {
  const inferredLabels = agentResultHasFailureSignal(result, failureReason)
    ? inferredAgentAnnotationLabelsFromFailure(result, failureReason)
    : [];
  return [
    ...new Set([
      ...agentAnnotationLabelsFromResult(result),
      ...inferredLabels,
    ]),
  ];
}

function nonNegativeInteger(value: unknown): number | undefined {
  return Number.isInteger(value) && (value as number) >= 0 ? (value as number) : undefined;
}

export function agentTokenUsageFromResult(result: unknown): AgentTokenUsage | null {
  const resultObj = asRecord(result);
  const telemetryObj = asRecord(resultObj["telemetry"]);
  const usageObj = asRecord(telemetryObj["usage"]);
  const legacyUsageObj = asRecord(resultObj["usage"]);
  const usage = Object.keys(usageObj).length > 0
    ? usageObj
    : Object.keys(legacyUsageObj).length > 0
      ? legacyUsageObj
      : resultObj;
  const inputTokens = nonNegativeInteger(usage["input_tokens"]);
  const outputTokens = nonNegativeInteger(usage["output_tokens"]);
  const cacheCreationInputTokens = nonNegativeInteger(usage["cache_creation_input_tokens"]);
  const cacheReadInputTokens = nonNegativeInteger(usage["cache_read_input_tokens"]);
  const explicitTotal = nonNegativeInteger(usage["total_tokens"]);
  const summedTotal =
    inputTokens !== undefined || outputTokens !== undefined
      ? (inputTokens ?? 0) + (outputTokens ?? 0)
      : undefined;
  const totalTokens = explicitTotal ?? summedTotal;
  const estimatedCost = [usage["cost_usd"], usage["estimated_cost"], telemetryObj["cost_usd"], telemetryObj["estimated_cost"]]
    .find((value): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0);

  if (
    modelValue(resultObj, telemetryObj, usage) === undefined &&
    inputTokens === undefined &&
    outputTokens === undefined &&
    cacheCreationInputTokens === undefined &&
    cacheReadInputTokens === undefined &&
    totalTokens === undefined
  ) {
    return null;
  }

  return {
    model: modelValue(resultObj, telemetryObj, usage),
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    cache_creation_input_tokens: cacheCreationInputTokens,
    cache_read_input_tokens: cacheReadInputTokens,
    total_tokens: totalTokens,
    source:
      typeof usage["source"] === "string" && usage["source"].trim()
        ? usage["source"].trim()
        : PI_TOOL_NAMES.complete,
    ...(estimatedCost === undefined ? {} : {
      estimated_cost: estimatedCost,
      cost_source: typeof usage["cost_source"] === "string" && usage["cost_source"].trim()
        ? usage["cost_source"].trim()
        : "provider-reported",
    }),
  };
}

function modelValue(
  resultObj: Record<string, unknown>,
  telemetry: Record<string, unknown>,
  usage: Record<string, unknown>,
): string | undefined {
  if (typeof usage["model"] === "string" && usage["model"].trim()) return usage["model"].trim();
  if (typeof telemetry["model"] === "string" && telemetry["model"].trim()) return telemetry["model"].trim();
  if (typeof resultObj["model"] === "string" && resultObj["model"].trim()) return resultObj["model"].trim();
  return undefined;
}

function packageVersionRelease(): string {
  try {
    const raw = readFileSync(resolve(MERGE_GOD_PACKAGE_ROOT, "package.json"), "utf8");
    const pkg = JSON.parse(raw) as Record<string, unknown>;
    const version = typeof pkg["version"] === "string" ? pkg["version"].trim() : "";
    return version ? `v${version}` : "unknown";
  } catch {
    return "unknown";
  }
}

export function mergeGodRuntimeTelemetry(): Pick<AgentTokenUsage, "merge_god_commit" | "merge_god_release"> {
  const [commitCode, commitStdout] = runCommand(
    ["git", "rev-parse", "--short=12", "HEAD"],
    MERGE_GOD_PACKAGE_ROOT,
    10,
  );
  const [tagCode, tagStdout] = runCommand(
    ["git", "describe", "--tags", "--exact-match", "HEAD"],
    MERGE_GOD_PACKAGE_ROOT,
    10,
  );
  return {
    merge_god_commit: commitCode === 0 && commitStdout.trim() ? commitStdout.trim() : "unknown",
    merge_god_release: tagCode === 0 && tagStdout.trim() ? tagStdout.trim() : packageVersionRelease(),
  };
}

let currentGhLogin: string | null | undefined;

function currentGitHubLogin(): string | null {
  if (currentGhLogin !== undefined) return currentGhLogin;
  const [returncode, stdout] = runCommand(["gh", "api", "user", "--jq", ".login"], undefined, 30);
  currentGhLogin = returncode === 0 ? stdout.trim() || null : null;
  return currentGhLogin;
}

async function currentGitHubLoginAsync(): Promise<string | null> {
  if (currentGhLogin !== undefined) return currentGhLogin;
  const [returncode, stdout] = await createSpawnCommandRunner(logJson).run(
    ["gh", "api", "user", "--jq", ".login"],
    undefined,
    30,
  );
  currentGhLogin = returncode === 0 ? stdout.trim() || null : null;
  return currentGhLogin;
}

function findOwnedReviewGateCacheComment(prNumber: number): { id: number; body: string } | null {
  const comments = getPrComments(prNumber);
  return findOwnedReviewGateCacheCommentRecord(comments, currentGitHubLogin());
}

async function findOwnedReviewGateCacheCommentAsync(prNumber: number): Promise<{ id: number; body: string } | null> {
  const [comments, login] = await Promise.all([
    getPrCommentsAsync(prNumber),
    currentGitHubLoginAsync(),
  ]);
  return findOwnedReviewGateCacheCommentRecord(comments, login);
}

export function updateReviewGateStatusComment(
  prNumber: number,
  gates: ReviewGateStatus[],
  opts: { updatedAt?: string; evidence?: ReviewGateEvidenceSummary | null; semanticReview?: SemanticReviewReceipt | null } = {},
): boolean {
  const body = renderPublishedReviewGateStatusComment(gates, opts.updatedAt, opts.evidence ?? null, opts.semanticReview ?? null);
  const existing = findOwnedReviewGateCacheComment(prNumber);
  if (existing && isReviewGateCommentUnchanged(existing.body, body)) {
    logJson("review_gate_comment", {
      action: "unchanged",
      pr_number: prNumber,
      gate_count: gates.length,
    });
    return true;
  }
  const plan = planReviewGateCommentCommand(prNumber, body, existing?.id ?? null);
  const [returncode, _stdout, stderr] = runCommand(plan.args, undefined, 30, 1024 * 1024);
  if (returncode !== 0) {
    logJson("review_gate_comment", {
      action: "update_failed",
      pr_number: prNumber,
      mode: plan.mode,
      stderr,
    });
    return false;
  }
  logJson("review_gate_comment", {
    action: "updated",
    pr_number: prNumber,
    mode: plan.mode,
    gate_count: gates.length,
  });
  return true;
}

export async function updateReviewGateStatusCommentAsync(
  prNumber: number,
  gates: ReviewGateStatus[],
  opts: { updatedAt?: string; evidence?: ReviewGateEvidenceSummary | null; semanticReview?: SemanticReviewReceipt | null } = {},
): Promise<boolean> {
  const body = renderPublishedReviewGateStatusComment(gates, opts.updatedAt, opts.evidence ?? null, opts.semanticReview ?? null);
  const existing = await findOwnedReviewGateCacheCommentAsync(prNumber);
  if (existing && isReviewGateCommentUnchanged(existing.body, body)) {
    logJson("review_gate_comment", {
      action: "unchanged",
      pr_number: prNumber,
      gate_count: gates.length,
    });
    return true;
  }
  const plan = planReviewGateCommentCommand(prNumber, body, existing?.id ?? null);
  const [returncode, _stdout, stderr] = await createSpawnCommandRunner(logJson).run(
    plan.args,
    undefined,
    30,
    1024 * 1024,
  );
  if (returncode !== 0) {
    logJson("review_gate_comment", {
      action: "update_failed",
      pr_number: prNumber,
      mode: plan.mode,
      stderr,
    });
    return false;
  }
  logJson("review_gate_comment", {
    action: "updated",
    pr_number: prNumber,
    mode: plan.mode,
    gate_count: gates.length,
  });
  return true;
}

// --- PR / issue discovery ---------------------------------------------------

/**
 * Fetch open PRs and categorize them by processing-mode labels.
 *
 * Returns PRs grouped into "for-review", "for-landing", and "untagged" buckets.
 * Drafts and WIP PRs are filtered out (and logged).
 */
export function getOpenPrs(): CategorizedPRs {
  logJson("fetch_prs", { action: "start" });

  const [returncode, stdout, stderr] = runCommand(
    [
      "gh",
      "pr",
      "list",
      "--json",
      "number,title,headRefName,baseRefName,isDraft,labels,url,author,createdAt,updatedAt",
      "--limit",
      "100",
    ],
    undefined,
    60,
  );

  if (returncode !== 0) {
    logJson("fetch_prs", { action: "error", stderr });
    return { "for-review": [], "for-landing": [], "untagged": [] };
  }

  if (!stdout || !stdout.trim()) {
    logJson("fetch_prs", { action: "empty_response" });
    return { "for-review": [], "for-landing": [], "untagged": [] };
  }

  let allPrs: unknown;
  try {
    allPrs = JSON.parse(stdout);
  } catch (e) {
    logJson("fetch_prs", { action: "parse_error", error: errMsg(e), stdout: stdout.slice(0, 200) });
    return { "for-review": [], "for-landing": [], "untagged": [] };
  }

  if (!Array.isArray(allPrs)) {
    logJson("fetch_prs", { action: "invalid_type", type: typeof allPrs });
    return { "for-review": [], "for-landing": [], "untagged": [] };
  }

  // Reclaim orphaned `merge:processing` labels left behind by crashed/restarted workers.
  const staleMinEnv = Number.parseFloat(process.env["MERGE_GOD_STALE_PROCESSING_MINUTES"] ?? "");
  const staleMinutes = Number.isFinite(staleMinEnv) && staleMinEnv > 0 ? staleMinEnv : DEFAULT_STALE_PROCESSING_MINUTES;
  const processingLabelName = prStateLabel("processing").name;
  for (const raw of allPrs) {
    if (!raw || typeof raw !== "object") continue;
    const rec = raw as Record<string, unknown>;
    const prNum = typeof rec["number"] === "number" ? rec["number"] : null;
    const labels = Array.isArray(rec["labels"]) ? rec["labels"] : [];
    const labelNames = labels
      .map((l) => (typeof l === "string" ? l : l && typeof l === "object" && typeof (l as Record<string, unknown>)["name"] === "string" ? String((l as Record<string, unknown>)["name"]) : ""))
      .filter(Boolean);
    const activeState = activePrStateLabel(labelNames);
    if (prNum && isStaleProcessingLabel(activeState, rec["updatedAt"], staleMinutes)) {
      const [rmCode] = runCommand(["gh", "pr", "edit", String(prNum), "--remove-label", processingLabelName], undefined, 30);
      if (rmCode === 0) {
        rec["labels"] = labels.filter((l) => {
          const name = typeof l === "string" ? l : l && typeof l === "object" ? String((l as Record<string, unknown>)["name"] ?? "") : "";
          return name.trim().toLowerCase() !== processingLabelName;
        });
        logJson("stale_processing_reclaimed", { pr_number: prNum, stale_minutes: staleMinutes });
      }
    }
  }

  const result = categorizeOpenPrs(allPrs);
  for (const event of result.events) {
    logJson("fetch_prs", event);
  }

  // Optional bounded queue replenishment when active for-review/for-landing queue is empty.
  const autoLimitRaw = Number.parseInt(process.env["MERGE_GOD_AUTO_TRIAGE_LIMIT"] ?? "", 10);
  const autoLimit = Number.isFinite(autoLimitRaw) && autoLimitRaw > 0 ? autoLimitRaw : 0;
  if (
    autoLimit > 0 &&
    result.categorized["for-review"].length === 0 &&
    result.categorized["for-landing"].length === 0 &&
    result.categorized["untagged"].length > 0
  ) {
    const promoted: Record<string, unknown>[] = [];
    const remainingUntagged: Record<string, unknown>[] = [];
    for (const pr of result.categorized["untagged"]) {
      const prNum = typeof pr["number"] === "number" ? pr["number"] : null;
      if (promoted.length < autoLimit && prNum) {
        const [addCode] = runCommand(["gh", "pr", "edit", String(prNum), "--add-label", "for-review"], undefined, 30);
        if (addCode === 0) {
          promoted.push(pr);
          logJson("auto_triage_promoted", { pr_number: prNum, label: "for-review", limit: autoLimit });
          continue;
        }
      }
      remainingUntagged.push(pr);
    }
    if (promoted.length > 0) {
      result.categorized["for-review"].push(...promoted);
      result.categorized["untagged"] = remainingUntagged;
    }
  }

  logJson("fetch_prs", result.summary);
  return result.categorized;
}

/** Fetch open issues labeled "for-impl" that should be implemented. */
export function getOpenIssues(): Record<string, unknown>[] {
  logJson("fetch_issues", { action: "start" });

  const [returncode, stdout, stderr] = runCommand(
    [
      "gh",
      "issue",
      "list",
      "--json",
      "number,title,body,labels,url,author,createdAt,updatedAt,state",
      "--label",
      "for-impl",
      "--state",
      "open",
      "--limit",
      "100",
    ],
    undefined,
    60,
  );

  if (returncode !== 0) {
    logJson("fetch_issues", { action: "error", stderr });
    return [];
  }

  if (!stdout || !stdout.trim()) {
    logJson("fetch_issues", { action: "empty_response" });
    return [];
  }

  let allIssues: unknown;
  try {
    allIssues = JSON.parse(stdout);
  } catch (e) {
    logJson("fetch_issues", { action: "parse_error", error: errMsg(e), stdout: stdout.slice(0, 200) });
    return [];
  }

  if (!Array.isArray(allIssues)) {
    logJson("fetch_issues", { action: "invalid_type", type: typeof allIssues });
    return [];
  }

  const validIssues: Record<string, unknown>[] = [];
  for (const issueRaw of allIssues) {
    if (typeof issueRaw !== "object" || issueRaw === null) continue;
    const issue = issueRaw as Record<string, unknown>;

    if (issue["number"] === undefined || issue["title"] === undefined || issue["url"] === undefined) {
      logJson("fetch_issues", { action: "invalid_issue", issue });
      continue;
    }

    const labels: string[] = [];
    for (const labelRaw of asArray(issue["labels"])) {
      const label = asRecord(labelRaw);
      if (label["name"] !== undefined) labels.push(toStr(label["name"]).toLowerCase());
    }

    if (labels.includes("for-impl")) {
      validIssues.push(issue);
    }
  }

  logJson("fetch_issues", {
    action: "complete",
    total: allIssues.length,
    for_impl: validIssues.length,
  });

  return validIssues;
}

// --- Git helpers ------------------------------------------------------------

let cachedMergeStrategy: RepoMergeStrategy | null = null;

/** Detect repository-allowed GitHub merge strategy (--merge, --squash, or --rebase). */
export function detectRepoMergeStrategy(): RepoMergeStrategy {
  if (cachedMergeStrategy) return cachedMergeStrategy;
  const [returncode, stdout] = runCommand(
    ["gh", "repo", "view", "--json", "mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed"],
    undefined,
    20,
  );
  if (returncode === 0 && stdout.trim()) {
    try {
      const parsed = JSON.parse(stdout) as {
        mergeCommitAllowed?: boolean;
        squashMergeAllowed?: boolean;
        rebaseMergeAllowed?: boolean;
      };
      cachedMergeStrategy = resolveMergeStrategy(parsed);
      logJson("repo_merge_strategy", { strategy: cachedMergeStrategy, ...parsed });
      return cachedMergeStrategy;
    } catch {
      // fall through to default
    }
  }
  cachedMergeStrategy = "merge";
  return cachedMergeStrategy;
}

/** Detect the default branch of the repository. */
export function detectDefaultBranch(): string {
  let [returncode, stdout, _stderr] = runCommand(
    ["git", "symbolic-ref", "refs/remotes/origin/HEAD"],
    undefined,
    10,
  );

  if (returncode === 0 && stdout) {
    const parts = stdout.trim().split("/");
    const branch = parts[parts.length - 1];
    if (branch) return branch;
  }

  for (const branch of ["main", "master", "develop"]) {
    const [rc] = runCommand(["git", "rev-parse", "--verify", `origin/${branch}`], undefined, 10);
    if (rc === 0) return branch;
  }

  logJson("branch_detection", { warning: "Could not detect default branch, using 'main'" });
  return "main";
}

/** Fetch comprehensive PR details from `gh pr view`. */
export const PR_VIEW_JSON_FIELDS = [
  "number",
  "url",
  "title",
  "body",
  "state",
  "headRefName",
  "headRefOid",
  "baseRefName",
  "baseRefOid",
  "isDraft",
  "mergeable",
  "mergeStateStatus",
  "author",
  "createdAt",
  "updatedAt",
  "closedAt",
  "mergedAt",
  "labels",
  "assignees",
  "reviewRequests",
  "latestReviews",
  "additions",
  "deletions",
  "changedFiles",
  "commits",
  "reviews",
  "reviewDecision",
  "statusCheckRollup",
] as const;

export function getPrDetails(prNumber: number): Record<string, unknown> {
  logJson("get_pr_details", { action: "start", pr_number: prNumber });

  const [returncode, stdout, stderr] = runCommand([
    "gh",
    "pr",
    "view",
    String(prNumber),
    "--json",
    PR_VIEW_JSON_FIELDS.join(","),
  ]);

  if (returncode !== 0) {
    logJson("get_pr_details", { action: "error", pr_number: prNumber, stderr });
    return {};
  }

  let details: Record<string, unknown>;
  try {
    details = JSON.parse(stdout) as Record<string, unknown>;
  } catch (e) {
    logJson("get_pr_details", { action: "parse_error", pr_number: prNumber, error: errMsg(e) });
    return {};
  }

  logJson("get_pr_details", { action: "complete", pr_number: prNumber });
  return details;
}

export async function getPrDetailsAsync(prNumber: number): Promise<Record<string, unknown>> {
  return createDefaultPrContextSource().getDetails(prNumber);
}

/** Fetch all PR discussion/issue comments. */
export function getPrComments(prNumber: number): Record<string, unknown>[] {
  logJson("get_pr_comments", { action: "start", pr_number: prNumber });

  const list = fetchPaginatedGhArray(`repos/{owner}/{repo}/issues/${prNumber}/comments`, "get_pr_comments", prNumber);
  logJson("get_pr_comments", {
    action: "complete",
    pr_number: prNumber,
    comment_count: list.length,
  });
  return list;
}

export async function getPrCommentsAsync(prNumber: number): Promise<Record<string, unknown>[]> {
  return createDefaultPrContextSource().getComments(prNumber);
}

/** Fetch all inline PR review comments. */
export function getPrReviewComments(prNumber: number): Record<string, unknown>[] {
  logJson("get_pr_review_comments", { action: "start", pr_number: prNumber });

  const list = fetchPaginatedGhArray(`repos/{owner}/{repo}/pulls/${prNumber}/comments`, "get_pr_review_comments", prNumber);
  logJson("get_pr_review_comments", {
    action: "complete",
    pr_number: prNumber,
    review_comment_count: list.length,
  });
  return list;
}

export async function getPrReviewCommentsAsync(prNumber: number): Promise<Record<string, unknown>[]> {
  return createDefaultPrContextSource().getReviewComments(prNumber);
}

/** Get the PR diff. */
export function getPrDiff(prNumber: number): string {
  return getPrDiffWithAvailability(prNumber).diff;
}

export function getPrDiffWithAvailability(prNumber: number): { diff: string; availability: DiffAvailability } {
  logJson("get_pr_diff", { action: "start", pr_number: prNumber });
  const [returncode, stdout, stderr] = runCommand(["gh", "pr", "diff", String(prNumber)]);

  if (returncode !== 0) {
    logJson("get_pr_diff", { action: "error", pr_number: prNumber, stderr });
    return {
      diff: "",
      availability: {
        available: false,
        source: "gh-pr-diff",
        size: 0,
        truncated: /too_large|maximum number of lines|exceeded/i.test(stderr),
        error: stderr || `gh pr diff exited ${returncode}`,
      },
    };
  }

  logJson("get_pr_diff", {
    action: "complete",
    pr_number: prNumber,
    diff_size: stdout.length,
  });
  return {
    diff: stdout,
    availability: {
      available: stdout.length > 0,
      source: "gh-pr-diff",
      size: stdout.length,
      truncated: false,
      error: null,
    },
  };
}

export async function getPrDiffWithAvailabilityAsync(
  prNumber: number,
  headBranch?: string,
  baseBranch?: string,
): Promise<{ diff: string; availability: DiffAvailability }> {
  return createDefaultPrContextSource().getDiff(prNumber, {
    head_branch: headBranch ?? "",
    base_branch: baseBranch ?? "",
  });
}

/** Check if a PR has merge conflicts with its base branch. */
export function checkMergeConflicts(
  prNumber: number,
  headBranch: string,
  baseBranch: string,
): Record<string, unknown> {
  logJson("check_merge_conflicts", {
    action: "start",
    pr_number: prNumber,
    head_branch: headBranch,
    base_branch: baseBranch,
  });

  if (!validateGitRef(headBranch)) {
    logJson("check_merge_conflicts", {
      action: "invalid_branch",
      pr_number: prNumber,
      branch: "head",
      value: headBranch,
    });
    return {
      has_conflicts: false,
      conflicting_files: [],
      conflict_count: 0,
      error: "Invalid head branch name",
    };
  }

  if (!validateGitRef(baseBranch)) {
    logJson("check_merge_conflicts", {
      action: "invalid_branch",
      pr_number: prNumber,
      branch: "base",
      value: baseBranch,
    });
    return {
      has_conflicts: false,
      conflicting_files: [],
      conflict_count: 0,
      error: "Invalid base branch name",
    };
  }

  let [returncode, stdout, stderr] = runCommand(
    ["git", "fetch", "origin", headBranch, baseBranch],
    undefined,
    120,
  );

  if (returncode !== 0) {
    logJson("check_merge_conflicts", {
      action: "fetch_error",
      pr_number: prNumber,
      stderr,
    });
    return {
      has_conflicts: false,
      conflicting_files: [],
      conflict_count: 0,
      error: "Failed to fetch branches",
    };
  }

  [returncode, stdout, stderr] = runCommand(
    ["git", "merge-tree", `origin/${baseBranch}`, `origin/${headBranch}`],
    undefined,
    120,
  );

  const result = parseMergeTreeConflicts(returncode, stdout);

  logJson("check_merge_conflicts", {
    action: "complete",
    pr_number: prNumber,
    ...result,
  });

  return result;
}

/** Get all commits in the PR. */
export function getPrCommits(prNumber: number): Record<string, unknown>[] {
  logJson("get_pr_commits", { action: "start", pr_number: prNumber });

  const list = fetchPaginatedGhArray(`repos/{owner}/{repo}/pulls/${prNumber}/commits`, "get_pr_commits", prNumber);
  logJson("get_pr_commits", {
    action: "complete",
    pr_number: prNumber,
    commit_count: list.length,
  });
  return list;
}

export async function getPrCommitsAsync(prNumber: number): Promise<Record<string, unknown>[]> {
  return createDefaultPrContextSource().getCommits(prNumber);
}

/** Get list of changed files in the PR. */
export function getPrFiles(prNumber: number): Record<string, unknown>[] {
  logJson("get_pr_files", { action: "start", pr_number: prNumber });

  const list = fetchPaginatedGhArray(`repos/{owner}/{repo}/pulls/${prNumber}/files`, "get_pr_files", prNumber);
  logJson("get_pr_files", {
    action: "complete",
    pr_number: prNumber,
    file_count: list.length,
  });
  return list;
}

export async function getPrFilesAsync(prNumber: number): Promise<Record<string, unknown>[]> {
  return createDefaultPrContextSource().getFiles(prNumber);
}

/** Sync the repository with origin. Returns true on success. */
export function syncRepo(defaultBranch = "main"): boolean {
  logJson("sync_repo", { action: "start", branch: defaultBranch });

  if (!validateGitRef(defaultBranch)) {
    logJson("sync_repo", {
      action: "error",
      step: "validation",
      error: `Invalid branch name: ${defaultBranch}`,
    });
    return false;
  }

  let [returncode, _stdout, stderr] = runCommand(["git", "fetch", "--all", "--prune"], undefined, 180);
  if (returncode !== 0) {
    logJson("sync_repo", { action: "error", step: "fetch", stderr });
    return false;
  }

  // When the operator's checkout has local WIP or dirty submodules, keep it untouched:
  // all PR scans use remote refs and all agent runs execute in isolated detached worktrees.
  const dirtyChanges = trackedWorktreeChanges(process.cwd());
  if (dirtyChanges.length > 0) {
    logJson("sync_repo", {
      action: "complete",
      mode: "fetch_only",
      dirty_files: dirtyChanges.length,
    });
    return true;
  }

  [returncode, _stdout, stderr] = runCommand(["git", "checkout", defaultBranch], undefined, 30);
  if (returncode !== 0) {
    logJson("sync_repo", {
      action: "complete",
      mode: "fetch_only",
      reason: "checkout_unavailable",
      branch: defaultBranch,
      stderr,
    });
    return true;
  }

  [returncode, _stdout, stderr] = runCommand(["git", "pull", "--ff-only", "origin", defaultBranch], undefined, 120);
  if (returncode !== 0) {
    logJson("sync_repo", {
      action: "complete",
      mode: "fetch_only",
      reason: "diverged_branch",
      branch: defaultBranch,
      stderr,
    });
    return true;
  }

  logJson("sync_repo", { action: "complete" });
  return true;
}

/** Check for PR guidelines in common locations. */
export function getPrGuidelines(): string {
  const guidelineFiles = [
    "CONTRIBUTING.md",
    ".github/CONTRIBUTING.md",
    ".github/PULL_REQUEST_TEMPLATE.md",
    "docs/CONTRIBUTING.md",
    "PULL_REQUEST_TEMPLATE.md",
  ];

  for (const filename of guidelineFiles) {
    const filepath = resolve(process.cwd(), filename);
    if (existsSync(filepath)) {
      try {
        return readFileSync(filepath, "utf8");
      } catch {
        continue;
      }
    }
  }

  return "";
}

/** Get recent commit messages from the default branch as style examples. */
export function getCommitHistoryExamples(defaultBranch = "main"): string {
  if (!validateGitRef(defaultBranch)) {
    logJson("commit_history", { warning: `Invalid branch name: ${defaultBranch}` });
    return "";
  }

  const [returncode, stdout, _stderr] = runCommand(
    ["git", "log", "--pretty=format:%s", "-n", "20", `origin/${defaultBranch}`],
    undefined,
    30,
  );

  if (returncode === 0 && stdout) {
    return stdout;
  }

  return "";
}

const MERGE_RULE_FILES = [
  "commandments.yaml",
  "commandments.yml",
  "merge-rules.yaml",
  "merge-rules.yml",
  ".commandments.yaml",
  ".commandments.yml",
  ".merge-rules.yaml",
  ".merge-rules.yml",
];

/** Load repo-local merge rules (explicit `--guidance` / `MERGE_GOD_GUIDANCE` first, then `commandments.yaml` aliases). */
export function getMergeRules(
  repoPath = process.cwd(),
  explicitGuidancePath = process.env["MERGE_GOD_GUIDANCE"],
  externalCommandmentsOpts?: {
    repoName?: string;
    explicitPath?: string;
    commandmentsDir?: string;
    deriveIfMissing?: boolean;
  },
): string {
  const candidates = explicitGuidancePath?.trim()
    ? [explicitGuidancePath.trim(), ...MERGE_RULE_FILES]
    : MERGE_RULE_FILES;

  for (const filename of candidates) {
    const filepath = resolve(repoPath, filename);
    if (!existsSync(filepath)) continue;

    try {
      const rawFull = readFileSync(filepath, "utf8").trim();
      if (!rawFull) return "";
      const raw = rawFull.length > MAX_GUIDANCE_CHARS
        ? `${rawFull.slice(0, MAX_GUIDANCE_CHARS)}\n\n...[truncated to ${MAX_GUIDANCE_CHARS} chars; use external commandments for compact derived rules]`
        : rawFull;

      const isYaml = /\.(ya?ml)$/i.test(filename);
      if (isYaml) {
        try {
          const parsed = YAML.parse(rawFull);
          if (!hasGuidanceValue(parsed)) {
            logJson("merge_rules", { action: "empty", file: filename });
            return "";
          }
        } catch (e) {
          logJson("merge_rules", {
            action: "parse_warning",
            file: filename,
            error: errMsg(e),
          });
        }
      }

      logJson("merge_rules", { action: "loaded", file: filename, size: raw.length, truncated: rawFull.length > MAX_GUIDANCE_CHARS });
      const fence = isYaml ? "yaml" : "markdown";
      return [
        `Source: \`${filename}\``,
        "",
        "This repo-local merge rule specification is authoritative for this repository.",
        "Gate definitions describe the evidence required before merge, push, or approval.",
        "Collect all feasible gate evidence before producing a final gate decision.",
        "Failed gates may trigger remediation when the configured mode allows it.",
        "Workflow-IR references define preferred executable gate workflows; run supported local refs and remote Git refs pinned to immutable commit hashes, and report unsupported or unpinned refs as skipped evidence.",
        "",
        `\`\`\`${fence}`,
        raw,
        "```",
      ].join("\n");
    } catch (e) {
      logJson("merge_rules", { action: "read_error", file: filename, error: errMsg(e) });
      return "";
    }
  }

  // Fall back to external commandments (for external repos without in-repo commandments.yaml)
  const extExplicit = externalCommandmentsOpts?.explicitPath ?? process.env["MERGE_GOD_EXTERNAL_COMMANDMENTS"];
  const extDir = externalCommandmentsOpts?.commandmentsDir ?? process.env["MERGE_GOD_COMMANDMENTS_DIR"];
  if (extExplicit || extDir || externalCommandmentsOpts?.deriveIfMissing) {
    const repoName = externalCommandmentsOpts?.repoName ?? process.env["MERGE_GOD_REPO_NAME"] ?? basename(repoPath);
    try {
      const { filePath, doc, created } = loadOrDeriveExternalCommandments({
        repoName,
        repoPath,
        explicitPath: extExplicit,
        commandmentsDir: extDir,
        persist: true,
      });
      logJson("merge_rules", {
        action: created ? "derived_external" : "loaded_external",
        file: filePath,
        revision: doc.revision,
        rules: doc.rules.length,
      });
      return formatExternalCommandmentsForPrompt(doc, basename(filePath));
    } catch (e) {
      logJson("merge_rules", { action: "external_error", error: errMsg(e) });
    }
  }

  return "";
}

// --- PR context gathering ---------------------------------------------------

/**
 * Gather comprehensive context about a PR before processing.
 *
 * Returns a tuple `[prDetails, prContext]`. Both elements are plain
 * `Record<string, unknown>` dictionaries. Other modules (e.g. sync_pr_context)
 * import this via the `gather_pr_context` snake_case alias.
 */
export async function gatherPrContext(
  prNumber: number,
  headBranch: string,
  baseBranch: string,
  url: string,
): Promise<[Record<string, unknown>, Record<string, unknown>]> {
  return withTelemetrySpan(
    "merge_god.gather_pr_context",
    {
      "merge_god.pr_number": prNumber,
      "merge_god.head_branch": headBranch,
      "merge_god.base_branch": baseBranch,
      "merge_god.url": url,
    },
    async (span) => {
      const result = await gatherPrContextFromSource(
        createDefaultPrContextSource(),
        prNumber,
        headBranch,
        baseBranch,
        url,
        logJson,
      );
      const contextSummary = asRecord(result[1]["context_summary"]);
      span.setAttributes(sanitizeSpanAttributes({
        "merge_god.context.comments": contextSummary["comments"],
        "merge_god.context.review_comments": contextSummary["review_comments"],
        "merge_god.context.files": contextSummary["files"],
        "merge_god.context.has_conflicts": contextSummary["has_conflicts"],
        "merge_god.context.ci_failed": contextSummary["ci_failed"],
        "merge_god.context.merge_blockers": contextSummary["merge_blockers"],
        "merge_god.context.is_queue": contextSummary["is_queue"],
      }));
      return result;
    },
  );
}

// snake_case alias for cross-module compatibility (sync_pr_context imports this).
export { gatherPrContext as gather_pr_context };

// --- PR / issue processing --------------------------------------------------

/**
 * Process a single PR using the pi agent through the coordination API.
 */
export async function processPr(
  pr: Record<string, unknown>,
  guidelines: string,
  commitExamples: string,
  defaultBranch = "main",
  mode = "for-landing",
  interactive = false,
  db: SyncStore | null = null,
  repoName: string | null = null,
  mergeRules = "",
  appStore: AppStore | null = null,
  dependencies: ProcessingDependencies = {},
): Promise<boolean> {
  const inputResult = normalizePrProcessingInput(pr, defaultBranch, mode);

  if (!inputResult.ok) {
    const error = inputResult.error;
    logJson("process_pr", {
      action: "validation_error",
      pr_number: error.pr_number ?? undefined,
      error: error.reason,
      field: error.field,
      pr: error.pr_number === null ? pr : undefined,
    });
    if (error.pr_number !== null && error.state !== null) {
      setPrStateLabel(error.pr_number, error.state, error.reason);
    }
    return false;
  }

  const {
    pr_number: prNumber,
    head_branch: headBranch,
    base_branch: baseBranch,
    url,
    title,
  } = inputResult.value;

  return withTelemetrySpan(
    "merge_god.process_pr",
    {
      "merge_god.operation": "process_pr",
      "merge_god.target": `pr:${prNumber}`,
      "merge_god.run_label": `${repoName ?? basename(process.cwd())} PR #${prNumber} ${mode}`,
      "merge_god.pr_number": prNumber,
      "merge_god.title": title,
      "merge_god.head_branch": headBranch,
      "merge_god.base_branch": baseBranch,
      "merge_god.mode": mode,
      "merge_god.repo_name": repoName ?? "",
      "merge_god.url": url,
    },
    async (span) => {
  if (shouldRequireConfirmation(mode, interactive)) {
    const outcome = await requestConfirmationOutcome(
      "process_pr",
      `Process PR #${prNumber}: ${title}`,
      String(prNumber),
      {
        title,
        mode,
        head_branch: headBranch,
        base_branch: baseBranch,
        url,
      },
    );

    if (outcome === "timed_out") {
      logJson("process_pr", { action: "confirmation_timed_out", pr_number: prNumber });
      return false;
    }
    if (outcome !== "approved") {
      logJson("process_pr", { action: "declined_by_user", pr_number: prNumber });
      setPrStateLabel(prNumber, "blocked", "Declined by user");
      return false;
    }
  }

  logJson("process_pr", {
    action: "start",
    pr_number: prNumber,
    title,
    head_branch: headBranch,
    base_branch: baseBranch,
    mode,
  });
  setPrStateLabel(prNumber, "processing", `Started ${mode}`, prDetailsLabels(pr));

  const startNotification = buildPrProcessingStartNotification(inputResult.value);
  await sendNotification(
    startNotification.message,
    startNotification.title,
    startNotification.priority,
    startNotification.tags,
  );

  logJson("process_pr", {
    action: "gathering_context",
    pr_number: prNumber,
    phase: "1/4",
    phase_name: "Context Gathering",
  });

  let prDetails: Record<string, unknown>;
  let prContextDict: Record<string, unknown>;
  let reviewGateStatuses: ReviewGateStatus[] = [];
  try {
    [prDetails, prContextDict] = await gatherPrContext(prNumber, headBranch, baseBranch, url);
    logJson("process_pr", {
      action: "context_gathered",
      pr_number: prNumber,
      phase: "1/4",
      phase_name: "Context Gathering Complete",
    });
  } catch (e) {
    const reason = errMsg(e);
    const failurePlan = buildPrContextGatherFailurePlan(inputResult.value, reason);
    logJson("process_pr", { action: "context_gather_error", pr_number: prNumber, error: reason });
    setPrStateLabel(prNumber, failurePlan.state, reason);
    await updateReviewGateStatusCommentAsync(prNumber, [failurePlan.gate]);
    await sendNotification(
      failurePlan.notification.message,
      failurePlan.notification.title,
      failurePlan.notification.priority,
      failurePlan.notification.tags,
    );
    return false;
  }

  if (Object.keys(prDetails).length === 0) {
    logJson("process_pr", {
      action: "empty_details",
      pr_number: prNumber,
      error: "Failed to fetch PR details",
    });
    setPrStateLabel(prNumber, "blocked", "Failed to fetch PR details");
    await updateReviewGateStatusCommentAsync(prNumber, [
      {
        rule: "context-gathered",
        status: "blocked",
        explanation: "Failed to fetch PR details.",
      },
    ]);
    return false;
  }

  const remediationPolicy = resolveRemediationPolicy({
    labels: prDetailsLabels(prDetails),
    repository_mode: repositoryRemediationModeFromPolicy(mergeRules),
  });
  prContextDict["remediation_policy"] = remediationPolicy;
  reviewGateStatuses = reviewGateStatusesFromContext(prDetails, prContextDict, mergeRules);
  const remediationRuntimeReason = remediationPolicy.blocked
    ? remediationPolicy.reasons.join(" ")
    : remediationPolicy.budget.mutating_allowed
      ? null
      : `${remediationPolicy.effective_mode} is read-only; the current one-shot PR agent requires mutation permission.`;
  if (remediationRuntimeReason) {
    reviewGateStatuses.push({
      rule: "remediation-runtime",
      status: "blocked",
      explanation: remediationRuntimeReason,
    });
  }
  const reviewGateEvidence = evidenceSummaryFromPrDetailsAndContext(prDetails, prContextDict);
  const existingChangesRequested = normalizeReviewDecision(prDetailsReviewDecision(prDetails)) === "CHANGES_REQUESTED";
  if (existingChangesRequested) {
    reviewGateStatuses.push({ rule: "changes-requested", status: "blocked", explanation: "Existing GitHub review requests changes. Address the published review comments and obtain re-review before resuming." });
    const gateCommentPublished = await updateReviewGateStatusCommentAsync(prNumber, reviewGateStatuses, { evidence: reviewGateEvidence });
    setPrStateLabel(prNumber, gateCommentPublished ? "changes_requested" : "blocked", gateCommentPublished
      ? "Existing blocking review comments require changes and re-review" : "Could not publish the blocking-review summary; no remediation or merge attempted");
    logJson("process_pr", { action: "changes_requested_park", pr_number: prNumber, blocking_comment_published: gateCommentPublished });
    return false;
  }

  prContextDict["guidelines"] = guidelines;
  prContextDict["commit_examples"] = commitExamples;
  prContextDict["merge_rules"] = mergeRules;

  if (db && repoName) {
    try {
      await db.savePrContext(repoName, prNumber, prDetails, prContextDict);
      logJson("process_pr", { action: "context_saved_to_db", pr_number: prNumber, db_enabled: true });
    } catch (e) {
      logJson("process_pr", {
        action: "context_save_warning",
        pr_number: prNumber,
        error: errMsg(e),
        hint: "PR processing will continue, but context won't be cached for replay",
      });
    }
  }

  if (remediationRuntimeReason) {
    await updateReviewGateStatusCommentAsync(prNumber, reviewGateStatuses, { evidence: reviewGateEvidence });
    logJson("process_pr", {
      action: "remediation_policy_blocked",
      pr_number: prNumber,
      remediation_mode: remediationPolicy.effective_mode,
      remediation_policy: remediationPolicySummary(remediationPolicy),
      reason: remediationRuntimeReason,
    });
    setPrStateLabel(prNumber, "blocked", remediationRuntimeReason);
    return false;
  }

  prContextDict["merge_strategy"] = detectRepoMergeStrategy();
  let prompt = buildPrPrompt(prDetails, prContextDict, guidelines, commitExamples, mergeRules);
  const currentHeadSha = prDetailsHeadSha(prDetails) || null;
  if (appStore && repoName) {
    try {
      const checkpoint = appStore.getLatestWorkCheckpoint(repoName, prNumber);
      if (checkpoint && (!checkpoint.head_sha || !currentHeadSha || checkpoint.head_sha === currentHeadSha)) {
        prompt += formatResumeCheckpointSection(checkpoint);
        logJson("process_pr", {
          action: "resume_checkpoint_loaded",
          pr_number: prNumber,
          attempt_number: checkpoint.attempt_number,
          previous_failure: checkpoint.failure_reason.slice(0, 120),
        });
      }
    } catch {
      // ignore checkpoint read error
    }
  }
  recordPromptRendered("pr_landing", prompt, {
    "merge_god.pr_number": prNumber,
    "merge_god.mode": mode,
    "merge_god.repo_name": repoName ?? "",
  });

  logJson("process_pr", {
    action: "prompt_generated",
    pr_number: prNumber,
    prompt_size: prompt.length,
  });
  span.setAttribute("merge_god.prompt_size", prompt.length);

  logJson("process_pr", {
    action: "agent_processing",
    pr_number: prNumber,
    phase: "3/3",
    phase_name: "Pi Agent Processing PR",
    mode,
  });

  const workItem: WorkItem = buildPrAgentWorkItemPlan(
    inputResult.value,
    prompt,
    process.cwd(),
    repoName,
    remediationPolicy,
  );
  let trajectoryRuntime: TrajectoryRuntime | null = null;
  let trajectoryStart: RuntimeStartResult | null = null;
  let trajectoryClosed = false;
  if (appStore && repoName) {
    trajectoryRuntime = new TrajectoryRuntime(appStore);
    trajectoryStart = trajectoryRuntime.startOrResumePrAgentWorkflow({
      repo_name: repoName,
      repo_path: process.cwd(),
      pr_number: prNumber,
      mode,
      title,
      url,
      labels: prDetailsLabels(prDetails),
      base_ref: baseBranch,
      head_ref: headBranch,
      disposition_setting: remediationPolicy.effective_mode,
      repository_remediation_mode: remediationPolicy.repository_mode,
      risk_remediation_ceiling: remediationPolicy.risk_ceiling,
      global_remediation_ceiling: remediationPolicy.global_ceiling,
    });
    workItem["trajectory_refs"] = trajectoryStart.ids;
    workItem["trajectory"] = trajectoryStart.state;
    workItem["resumed"] = trajectoryStart.resumed;
    span.setAttributes(sanitizeSpanAttributes({
      "merge_god.run_id": trajectoryStart.ids.run_id,
      "merge_god.workset_id": trajectoryStart.ids.workset_id,
      "merge_god.work_item_id": trajectoryStart.ids.work_item_id,
      "merge_god.activity_id": trajectoryStart.ids.activity_id,
      "merge_god.activity_session_id": trajectoryStart.ids.activity_session_id,
      "merge_god.trajectory_resumed": trajectoryStart.resumed,
    }));
  }

  try {
    const startedAt = Date.now();
    const agentExecution = await executeAgent(workItem, process.cwd(), {
      gitObserver: createGitOpsObserver(),
      agentObserver: createAgentObservationObserver(),
      progressObserver: (progress) => logJson("agent_progress", { pr_number: prNumber, ...progress }),
      startupObserver: (startup) => logJson("pi_startup", { pr_number: prNumber, ...startup }),
      trajectory: trajectoryRuntime && trajectoryStart
        ? trajectoryRuntime.bridgeForPiAgent(trajectoryStart.ids)
        : undefined,
    }, dependencies);
    if (agentExecution.outcome === "would_execute") {
      span.setAttributes({
        "merge_god.dry_run": true,
        "merge_god.result_status": "would_execute",
      });
      logJson("process_pr", {
        action: "would_execute_agent",
        pr_number: prNumber,
        mode,
        prompt_size: prompt.length,
      });
      return true;
    }
    const piResult = agentExecution.value!;
    const duration = (Date.now() - startedAt) / 1000;
    const agentUsage = {
      ...(agentTokenUsageFromResult(piResult.result) ?? {}),
      ...mergeGodRuntimeTelemetry(),
    };
    const failedCheckNames = extractFailedCheckNames(prContextDict);
    const prMode: "for-review" | "for-landing" = mode === "for-review" ? "for-review" : "for-landing";
    const preliminaryAgentDecision = classifyPrAgentResult(piResult, undefined, failedCheckNames, prMode);
    const prDetailsAfterCompletion = getPrDetails(prNumber);
    logJson("pr_delivery", {
      action: "github_state", pr_number: prNumber,
      state: prDetailsAfterCompletion["state"], merged_at: prDetailsAfterCompletion["mergedAt"],
      head_sha: prDetailsAfterCompletion["headRefOid"], previous_head_sha: prDetails["headRefOid"],
    });
    const rawAgentDecision = classifyPrAgentResult(piResult, prDetailsAfterCompletion, failedCheckNames, prMode);
    const preHeadSha = prDetailsHeadSha(prDetails) || null;
    const postHeadSha = prDetailsHeadSha(prDetailsAfterCompletion) || preHeadSha;
    const headAdvanced = Boolean(preHeadSha && postHeadSha && preHeadSha !== postHeadSha);

    if (rawAgentDecision.provider_failure) {
      lastProviderFailureReason = rawAgentDecision.failure_reason ?? "Systemic model provider failure";
      logJson("process_pr", {
        action: "complete",
        pr_number: prNumber,
        phase: "3/3",
        success: false,
        provider_failure: true,
        processing_state: "ready",
        duration,
        reason: rawAgentDecision.failure_reason,
        returncode: piResult.returncode,
        stdout_bytes: Buffer.byteLength(piResult.stdout, "utf8"),
        stderr_bytes: Buffer.byteLength(piResult.stderr, "utf8"),
        result: piResult.result,
        token_usage: agentUsage,
        annotation_labels: [],
        annotation_labels_applied: true,
        mode,
      });
      setPrStateLabel(
        prNumber,
        "ready",
        rawAgentDecision.failure_reason ?? "",
        prDetailsLabels(prDetailsAfterCompletion),
      );
      if (trajectoryRuntime && trajectoryStart) {
        const closeout = trajectoryRuntime.completePrAgentWorkflow(trajectoryStart.ids, {
          success: false,
          summary: rawAgentDecision.failure_reason,
          error_message: rawAgentDecision.failure_reason,
        });
        trajectoryClosed = true;
        logJson("trajectory_closeout", {
          pr_number: prNumber,
          run_id: trajectoryStart.ids.run_id,
          complete: closeout.complete,
          closeout,
        });
      }
      return false;
    }

    const attemptKey = `${repoName ?? process.cwd()}#${prNumber}`;
    let attemptNumber = 0;
    if (rawAgentDecision.success) {
      inMemoryPrShaAttempts.delete(attemptKey);
      if (appStore && repoName) {
        try {
          appStore.clearWorkCheckpoint(repoName, prNumber);
        } catch {
          // ignore checkpoint clear error
        }
      }
    } else {
      const prevMem = inMemoryPrShaAttempts.get(attemptKey);
      const memAttempts = prevMem && prevMem.headSha === postHeadSha ? prevMem.attempts + 1 : 1;
      inMemoryPrShaAttempts.set(attemptKey, { headSha: postHeadSha, attempts: memAttempts });
      attemptNumber = memAttempts;
      if (appStore && repoName) {
        try {
          const summarySoFar = typeof piResult.result?.["summary"] === "string"
            ? piResult.result["summary"]
            : null;
          const toolCallsUsed = typeof piResult.result?.["tool_calls_used"] === "number"
            ? piResult.result["tool_calls_used"]
            : (piResult.tooling?.calls?.length ?? 0);
          const saved = appStore.saveWorkCheckpoint({
            repo_name: repoName,
            pr_number: prNumber,
            mode,
            head_sha: postHeadSha,
            provider: process.env["PI_PROVIDER"] ?? null,
            model: process.env["PI_MODEL"] ?? null,
            failure_reason: rawAgentDecision.failure_reason ?? "PR processing failed",
            tool_calls_used: toolCallsUsed,
            summary_so_far: summarySoFar,
          });
          attemptNumber = saved.attempt_number;
        } catch {
          // ignore checkpoint write error
        }
      }
    }

    const maxAttempts = Math.max(1, remediationPolicy.budget.max_fix_attempts || 3);
    const agentDecision = applyPrRetryBudget(rawAgentDecision, {
      attemptNumber,
      maxAttempts,
      headAdvanced,
      headSha: postHeadSha,
    });
    const publishedReview = publishedSemanticReview(piResult.result?.["semantic_review"]);
    const finalReview = publishedReview ? { ...publishedReview,
      ...(prDetailsHeadSha(prDetailsAfterCompletion) ? { current_head_sha: prDetailsHeadSha(prDetailsAfterCompletion) } : {}),
    } : null;
    if (preliminaryAgentDecision.success) {
      logJson("verify_pr_merge", {
        action: agentDecision.success ? "verified" : "not_merged",
        pr_number: prNumber,
        success: agentDecision.success,
        state: prDetailsAfterCompletion?.["state"],
        merged_at: prDetailsAfterCompletion?.["mergedAt"],
        reason: agentDecision.failure_reason,
      });
    }
    const annotationLabels = agentAnnotationLabelsForCompletion(piResult.result, agentDecision.failure_reason);
    const completionPlan = buildPrAgentCompletionPlan(inputResult.value, agentDecision, piResult.returncode, duration);
    span.setAttributes(sanitizeSpanAttributes({
      "merge_god.success": agentDecision.success,
      "merge_god.duration_seconds": duration,
      "merge_god.returncode": piResult.returncode,
      "merge_god.failure_reason": agentDecision.failure_reason,
      "merge_god.final_state": completionPlan.state,
      "merge_god.result_status": agentDecision.success ? "success" : "failure",
      "merge_god.result_summary": completionPlan.success
        ? "Pi agent completed successfully"
        : agentDecision.failure_reason ?? "Pi agent failed",
    }));
    addTelemetryEvent("merge_god.run_result", {
      operation: "process_pr",
      target: `pr:${prNumber}`,
      mode,
      result_status: agentDecision.success ? "success" : "failure",
      result_summary: completionPlan.success
        ? "Pi agent completed successfully"
        : agentDecision.failure_reason ?? "Pi agent failed",
      duration_seconds: duration,
      returncode: piResult.returncode,
      final_state: completionPlan.state,
    });
    const finalCommentPublished = await updateReviewGateStatusCommentAsync(
      prNumber,
      [
        ...finalReviewGateStatuses(prDetailsAfterCompletion, prContextDict, mergeRules),
        completionPlan.gate,
      ],
      { evidence: evidenceSummaryFromPrDetailsAndContext(prDetailsAfterCompletion, {
        ci_status: analyzeCiStatus(Array.isArray(prDetailsAfterCompletion["statusCheckRollup"]) ? prDetailsAfterCompletion["statusCheckRollup"] as Record<string, unknown>[] : null),
        diff_availability: prContextDict["diff_availability"],
      }), semanticReview: finalReview },
    );
    const annotationLabelsApplied = applyAgentAnnotationLabels(prNumber, annotationLabels);

    logJson("process_pr", {
      action: "complete",
      pr_number: prNumber,
      phase: "3/3",
      success: agentDecision.success,
      processing_state: completionPlan.state,
      duration,
      reason: agentDecision.failure_reason,
      attempt_number: attemptNumber || undefined,
      retry_exhausted: agentDecision.retry_exhausted || undefined,
      returncode: piResult.returncode,
      stdout_bytes: Buffer.byteLength(piResult.stdout, "utf8"),
      stderr_bytes: Buffer.byteLength(piResult.stderr, "utf8"),
      result: piResult.result,
      token_usage: agentUsage,
      annotation_labels: annotationLabels,
      annotation_labels_applied: annotationLabelsApplied,
      mode,
    });

    setPrStateLabel(
      prNumber,
      completionPlan.state === "changes_requested" && !finalCommentPublished && !publishedReview?.parked ? "blocked" : completionPlan.state,
      completionPlan.success ? "Pi agent completed successfully" : agentDecision.failure_reason ?? "",
      prDetailsLabels(prDetailsAfterCompletion),
    );
    await sendNotification(
      completionPlan.notification.message,
      completionPlan.notification.title,
      completionPlan.notification.priority,
      completionPlan.notification.tags,
    );

    if (trajectoryRuntime && trajectoryStart) {
      const closeout = trajectoryRuntime.completePrAgentWorkflow(trajectoryStart.ids, {
        success: agentDecision.success,
        summary: completionPlan.success
          ? "Pi agent completed and GitHub merge evidence was verified"
          : agentDecision.failure_reason,
        error_message: agentDecision.failure_reason,
      });
      trajectoryClosed = true;
      logJson("trajectory_closeout", {
        pr_number: prNumber,
        run_id: trajectoryStart.ids.run_id,
        complete: closeout.complete,
        closeout,
      });
    }

    if (!agentDecision.success) {
      const extExplicit = process.env["MERGE_GOD_EXTERNAL_COMMANDMENTS"]?.trim();
      const extDir = process.env["MERGE_GOD_COMMANDMENTS_DIR"]?.trim();
      if (extExplicit || extDir) {
        try {
          const ciRaw = prContextDict["ci_status"];
          const ciStatus = ciRaw && typeof ciRaw === "object" && !Array.isArray(ciRaw)
            ? (ciRaw as Record<string, unknown>)
            : {};
          const rawFailed: unknown[] = Array.isArray(ciStatus["failed_checks"]) ? ciStatus["failed_checks"] : [];
          const failedChecks = rawFailed
            .filter((c): c is Record<string, unknown> => Boolean(c) && typeof c === "object")
            .map((c) => ({
              name: typeof c["name"] === "string" ? c["name"] : undefined,
              conclusion: typeof c["conclusion"] === "string" ? c["conclusion"] : undefined,
            }));
          const signals = classifyDownstreamFailureSignals({
            prNumber,
            failureReason: agentDecision.failure_reason,
            failedChecks,
          });
          if (signals.length > 0) {
            const effectiveRepoName = repoName ?? process.env["MERGE_GOD_REPO_NAME"] ?? basename(process.cwd());
            const targetPath = extExplicit
              ? resolve(extExplicit)
              : externalCommandmentsPath(effectiveRepoName, extDir);
            const revised = reviseExternalCommandments({
              filePath: targetPath,
              repoName: effectiveRepoName,
              repoPath: process.cwd(),
              failureSignals: signals,
            });
            if (revised.changed) {
              logJson("external_commandments_revised", {
                pr_number: prNumber,
                repo: effectiveRepoName,
                revision: revised.doc.revision,
                added_rules: revised.added_rules,
              });
            }
          }
        } catch (revErr) {
          logJson("external_commandments_revise_error", { pr_number: prNumber, error: errMsg(revErr) });
        }
      }
    }

    return agentDecision.success;
  } catch (e) {
    const reason = errMsg(e);
    if (trajectoryRuntime && trajectoryStart && !trajectoryClosed) {
      try {
        const closeout = trajectoryRuntime.completePrAgentWorkflow(trajectoryStart.ids, {
          success: false,
          summary: "PR processing failed before verified completion",
          error_message: reason,
        });
        trajectoryClosed = true;
        logJson("trajectory_closeout", {
          pr_number: prNumber,
          run_id: trajectoryStart.ids.run_id,
          complete: closeout.complete,
          closeout,
        });
      } catch (closeoutError) {
        logJson("trajectory_closeout", {
          pr_number: prNumber,
          run_id: trajectoryStart.ids.run_id,
          complete: false,
          error: errMsg(closeoutError),
        });
      }
    }
    const exceptionPlan = buildPrAgentExceptionPlan(inputResult.value, reason);
    logJson("process_pr", {
      action: "exception",
      pr_number: prNumber,
      error: reason,
      error_type: e instanceof Error ? e.name : typeof e,
    });
    setPrStateLabel(prNumber, exceptionPlan.state, reason);
    await updateReviewGateStatusCommentAsync(
      prNumber,
      [
        ...reviewGateStatuses,
        exceptionPlan.gate,
      ],
      { evidence: reviewGateEvidence },
    );

    await sendNotification(
      exceptionPlan.notification.message,
      exceptionPlan.notification.title,
      exceptionPlan.notification.priority,
      exceptionPlan.notification.tags,
    );

    return false;
  }
    },
  );
}

/**
 * Process a GitHub issue labeled "for-impl".
 *
 * Creates a branch, implements the feature/fix via the pi agent (through the
 * merge-god coordination API), and lets the agent create a linked PR. Returns
 * true on success.
 */
export async function processIssue(
  issue: Record<string, unknown>,
  guidelines: string,
  commitExamples: string,
  defaultBranch = "main",
  interactive = false,
  mergeRules = "",
  dependencies: ProcessingDependencies = {},
): Promise<boolean> {
  const issueNumber = issue["number"] as number | undefined;
  const title = (issue["title"] as string | undefined) ?? "Unknown";
  const body = (issue["body"] as string | undefined) ?? "";
  const url = issue["url"] as string | undefined;

  if (!issueNumber) {
    logJson("process_issue", { action: "validation_error", error: "Missing issue number", issue });
    return false;
  }

  if (!url) {
    logJson("process_issue", {
      action: "validation_error",
      issue_number: issueNumber,
      error: "Missing issue URL",
    });
    return false;
  }

  return withTelemetrySpan(
    "merge_god.process_issue",
    {
      "merge_god.operation": "process_issue",
      "merge_god.target": `issue:${issueNumber}`,
      "merge_god.run_label": `Issue #${issueNumber} for-impl`,
      "merge_god.issue_number": issueNumber,
      "merge_god.title": title,
      "merge_god.url": url,
    },
    async (span) => {
  if (interactive) {
    const approved = await requestConfirmation(
      "implement_issue",
      `Implement issue #${issueNumber}: ${title}`,
      null,
      { issue_number: issueNumber, title, url },
    );

    if (!approved) {
      logJson("process_issue", { action: "declined_by_user", issue_number: issueNumber });
      return false;
    }
  }

  logJson("process_issue", { action: "start", issue_number: issueNumber, title });

  await sendNotification(
    `Implementing issue #${issueNumber}: ${title}`,
    `Issue #${issueNumber} - Implementation Started`,
    "default",
    ["construction", "bulb"],
  );

  let sanitizedTitle = title.toLowerCase().replace(/ /g, "-").slice(0, 50);
  sanitizedTitle = Array.from(sanitizedTitle)
    .filter((c) => /[a-z0-9-]/.test(c))
    .join("");
  const branchName = `issue-${issueNumber}-${sanitizedTitle}`;

  if (!validateGitRef(branchName)) {
    logJson("process_issue", {
      action: "validation_error",
      issue_number: issueNumber,
      error: `Invalid branch name: ${branchName}`,
    });
    return false;
  }

  logJson("process_issue", {
    action: "prepare_isolated_worktree", issue_number: issueNumber,
    branch: branchName, base_branch: defaultBranch,
  });

  const prompt = buildIssuePrompt({
    issueNumber,
    title,
    url,
    body,
    branchName,
    defaultBranch,
    guidelines,
    commitExamples,
    mergeRules,
  });
  recordPromptRendered("issue_impl", prompt, {
    "merge_god.issue_number": issueNumber,
  });

  logJson("process_issue", {
    action: "prompt_generated",
    issue_number: issueNumber,
    prompt_size: prompt.length,
  });
  span.setAttribute("merge_god.prompt_size", prompt.length);

  logJson("process_issue", { action: "running_pi", issue_number: issueNumber });

  const workItem: WorkItem = {
    kind: "issue",
    issue_number: issueNumber,
    head_branch: branchName,
    base_branch: defaultBranch,
    mode: "for-impl",
    title,
    url,
    prompt,
    repo_path: process.cwd(),
  };

  const agentExecution = await executeAgent(workItem, process.cwd(), {
    gitObserver: createGitOpsObserver(),
    agentObserver: createAgentObservationObserver(),
    startupObserver: (startup) => logJson("pi_startup", { issue_number: issueNumber, ...startup }),
    progressObserver: (progress) => logJson("agent_progress", { issue_number: issueNumber, ...progress }),
  }, dependencies);
  if (agentExecution.outcome === "would_execute") {
    span.setAttributes({
      "merge_god.dry_run": true,
      "merge_god.result_status": "would_execute",
    });
    logJson("process_issue", {
      action: "would_execute_agent",
      issue_number: issueNumber,
      branch: branchName,
      prompt_size: prompt.length,
    });
    return true;
  }
  const piResult = agentExecution.value!;
  const { returncode: rc, stdout, stderr: piStderr, result: piResultObj } = piResult;

  logJson("process_issue", {
    action: "pi_complete",
    issue_number: issueNumber,
    returncode: rc,
    stdout,
    stderr: piStderr,
    result: piResultObj,
  });

  let success = rc === 0 && prAgentResultStatus(piResultObj) === "success" && piResultObj?.["auto_finalized"] !== true;
  let implementationPrUrl: string | null = null;
  if (success) {
    const [verifyCode, verifyOutput] = runCommand(["gh", "pr", "view", branchName, "--json", "url,state,headRefOid"]);
    try {
      const verified = asRecord(JSON.parse(verifyOutput));
      success = verifyCode === 0 && ["OPEN", "MERGED"].includes(toStr(verified["state"])) &&
        /^https:\/\//.test(toStr(verified["url"])) && /^[a-f0-9]{40,64}$/i.test(toStr(verified["headRefOid"]));
      if (success) {
        implementationPrUrl = toStr(verified["url"]);
        if (verified["state"] === "OPEN") {
          const [labelCode] = runCommand(["gh", "pr", "edit", branchName, "--add-label", "for-review"]);
          success = labelCode === 0;
        }
        if (success) {
          const [removeCode] = runCommand(["gh", "issue", "edit", String(issueNumber), "--remove-label", "for-impl"]);
          success = removeCode === 0;
        }
      }
    } catch {
      success = false;
    }
    logJson("process_issue", { action: success ? "pr_verified" : "verification_failed", issue_number: issueNumber, pr_url: implementationPrUrl });
  }
  span.setAttributes(sanitizeSpanAttributes({
    "merge_god.success": success,
    "merge_god.returncode": rc,
    "merge_god.result_status": success ? "success" : "failure",
    "merge_god.result_summary": success ? "Issue implementation completed" : "Issue implementation failed",
  }));
  addTelemetryEvent("merge_god.run_result", {
    operation: "process_issue",
    target: `issue:${issueNumber}`,
    result_status: success ? "success" : "failure",
    result_summary: success ? "Issue implementation completed" : "Issue implementation failed",
    returncode: rc,
  });

  if (success) {
    await sendNotification(
      `Issue #${issueNumber} implementation completed: ${title}\nCheck the created PR for details`,
      `Issue #${issueNumber} - Complete`,
      "default",
      ["white_check_mark", "bulb"],
    );
  } else {
    await sendNotification(
      `Issue #${issueNumber} implementation failed: ${title}\nCheck logs for details`,
      `Issue #${issueNumber} - Failed`,
      "high",
      ["x", "warning"],
    );
  }

  logJson("process_issue", { action: "complete", issue_number: issueNumber, success, pr_url: implementationPrUrl,
    reason: success ? null : prAgentResultStatus(piResultObj) === "success"
      ? "Implementation PR could not be verified or queued for review"
      : piAgentFailureReason(rc, piResultObj, piStderr, stdout),
  });

  return success;
    },
  );
}

// --- Repository validation --------------------------------------------------

export function inspectRepositoryIdentity(repoPath: string): RepositoryIdentity | null {
  const [returncode, stdout, stderr] = runCommand(
    ["gh", "repo", "view", "--json", "nameWithOwner,url"],
    repoPath,
    30,
  );
  if (returncode !== 0) {
    // Fall back to local `git remote get-url origin` so transient sleep/VPN/API blips
    // do not fail repository identity validation when the remote URL is already configured.
    const [gitCode, gitOut] = runCommand(["git", "remote", "get-url", "origin"], repoPath, 10);
    if (gitCode === 0 && gitOut.trim()) {
      const fallback = parseRepositoryIdentity(gitOut.trim());
      if (fallback) {
        logJson("validation_info", {
          action: "fallback_origin_remote",
          path: repoPath,
          repo: fallback.name_with_owner,
          gh_stderr: stderr.slice(0, 140),
        });
        return fallback;
      }
    }
    logJson("validation_error", {
      error: "Could not resolve the GitHub repository from the checkout remote.",
      path: repoPath,
      stderr,
    });
    return null;
  }
  try {
    const payload = JSON.parse(stdout) as { nameWithOwner?: unknown; url?: unknown };
    if (typeof payload.url !== "string" || typeof payload.nameWithOwner !== "string") return null;
    const identity = parseRepositoryIdentity(payload.url);
    if (!identity || identity.name_with_owner.toLowerCase() !== payload.nameWithOwner.toLowerCase()) return null;
    return identity;
  } catch (e) {
    logJson("validation_error", {
      error: "GitHub returned invalid repository identity JSON.",
      path: repoPath,
      detail: errMsg(e),
    });
    return null;
  }
}

/** Return tracked changes that would make branch synchronization unsafe. */
export function trackedWorktreeChanges(repoPath: string): string[] {
  const [returncode, stdout] = runCommand(
    ["git", "status", "--porcelain", "--untracked-files=no"],
    repoPath,
    10,
  );
  if (returncode !== 0) return ["<git status failed>"];
  return stdout.split("\n").map((line) => line.trimEnd()).filter(Boolean);
}

/** Validate that the path is the expected GitHub repository with host-correct auth. */
export function validateRepository(repoPath: string, expectedRepo?: string): boolean {
  if (!existsSync(repoPath)) {
    logJson("validation_error", { error: "Repository path does not exist", path: repoPath });
    return false;
  }

  let isDir = false;
  try {
    isDir = statSync(repoPath).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) {
    logJson("validation_error", { error: "Repository path is not a directory", path: repoPath });
    return false;
  }

  const gitDir = resolve(repoPath, ".git");
  if (!existsSync(gitDir)) {
    logJson("validation_error", {
      error: "Not a git repository (no .git directory)",
      path: repoPath,
    });
    return false;
  }

  const [returncode, _stdout, stderr] = runCommand(["git", "status"], repoPath);
  if (returncode !== 0) {
    logJson("validation_error", { error: "Git command failed", path: repoPath, stderr });
    return false;
  }

  const identity = inspectRepositoryIdentity(repoPath);
  if (!identity) return false;
  if (identity.host) process.env.GH_HOST = identity.host;

  if (expectedRepo) {
    const expectedIdentity = parseRepositoryIdentity(expectedRepo);
    if (!expectedIdentity) {
      logJson("validation_error", {
        error: "Invalid expected repository. Use a GitHub URL, HOST/OWNER/REPO, or OWNER/REPO.",
        expected_repo: expectedRepo,
      });
      return false;
    }
    if (!repositoryIdentityMatches(identity, expectedIdentity)) {
      logJson("validation_error", {
        error: "Checkout repository does not match the requested queue repository.",
        path: repoPath,
        actual_repo: `${identity.host}/${identity.name_with_owner}`,
        expected_repo: expectedRepo,
        hint: "Point repo_path at a checkout of the requested repository or correct the config repo field.",
      });
      return false;
    }
  }

  const hasTokenEnv = Boolean(process.env.GITHUB_TOKEN || process.env.GH_TOKEN);
  const authArgs = ["gh", "auth", "token"];
  if (identity.host) authArgs.push("--hostname", identity.host);
  const [ghRc, ghStdout, ghStderr] = runCommand(authArgs);
  if (!hasTokenEnv && (ghRc !== 0 || ghStdout.trim().length === 0)) {
    logJson("validation_error", {
      error: "GitHub API auth unavailable. Set GITHUB_TOKEN/GH_TOKEN or run 'gh auth login'.",
      stderr: ghStderr,
    });
    return false;
  }

  logJson("validation", {
    success: true,
    path: repoPath,
    repository: identity.name_with_owner,
    host: identity.host,
  });
  return true;
}

// --- CLI --------------------------------------------------------------------

interface CliArgs {
  repoPath: string;
  repo?: string;
  dbPath?: string;
  watchIssues: boolean;
  interactive: boolean;
  once: boolean;
  dryRun: boolean;
  maxIterations: number | null;
  idleSleepSeconds: number;
  syncFailureSleepSeconds: number;
  betweenItemsSleepSeconds: number;
  metricsPort: number | null;
  metricsHost: string;
}

function positiveIntegerOption(value: unknown, optionName: string): number | null {
  if (value === undefined) return null;
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) {
    throw new Error(`${optionName} must be a positive integer`);
  }
  return number;
}

/** Parse command line arguments. */
export function parseCliArgs(argv = process.argv.slice(2)): CliArgs {
  const parsed = parseArgs({
    args: argv,
    options: {
      "watch-issues": { type: "boolean", default: false },
      interactive: { type: "boolean", default: false },
      once: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      "max-iterations": { type: "string" },
      "idle-sleep-seconds": { type: "string" },
      "sync-failure-sleep-seconds": { type: "string" },
      "between-items-sleep-seconds": { type: "string" },
      "metrics-port": { type: "string" },
      "metrics-host": { type: "string" },
      repo: { type: "string" },
      db: { type: "string" },
    },
    allowPositionals: true,
  });

  const repoPath = parsed.positionals[0];
  if (!repoPath) {
    throw new Error("repo_path is required");
  }

  const explicitMaxIterations = positiveIntegerOption(parsed.values["max-iterations"], "--max-iterations");
  const once = !!parsed.values.once;
  return {
    repoPath,
    ...(parsed.values.repo ? { repo: parsed.values.repo } : {}),
    ...(parsed.values.db ? { dbPath: parsed.values.db } : {}),
    watchIssues: !!parsed.values["watch-issues"],
    interactive: !!parsed.values.interactive,
    once,
    dryRun: !!parsed.values["dry-run"] || dryRunFromEnv(),
    maxIterations: once ? 1 : explicitMaxIterations,
    idleSleepSeconds: positiveIntegerOption(parsed.values["idle-sleep-seconds"], "--idle-sleep-seconds") ?? 300,
    syncFailureSleepSeconds: positiveIntegerOption(parsed.values["sync-failure-sleep-seconds"], "--sync-failure-sleep-seconds") ?? 60,
    betweenItemsSleepSeconds: positiveIntegerOption(parsed.values["between-items-sleep-seconds"], "--between-items-sleep-seconds") ?? 10,
    metricsPort: positiveIntegerOption(parsed.values["metrics-port"], "--metrics-port") ?? metricsPortFromEnv(),
    metricsHost: typeof parsed.values["metrics-host"] === "string" && parsed.values["metrics-host"].trim().length > 0
      ? parsed.values["metrics-host"].trim()
      : "127.0.0.1",
  };
}

function shouldStopLoop(iteration: number, args: CliArgs): boolean {
  return args.maxIterations !== null && iteration >= args.maxIterations;
}

function metricsPortFromEnv(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = env["MERGE_GOD_METRICS_PORT"];
  if (raw === undefined || raw.trim().length === 0) return null;
  const number = Number(raw);
  if (!Number.isInteger(number) || number <= 0 || number > 65535) {
    throw new Error("MERGE_GOD_METRICS_PORT must be an integer between 1 and 65535");
  }
  return number;
}

/** Main loop — process PRs (and optionally issues) forever. */
export async function main(): Promise<void> {
  let metrics: MetricsServer | null = null;
  process.on("SIGINT", () => {
    logJson("shutdown", { reason: "keyboard_interrupt" });
    void metrics?.stop().catch(() => {});
    void shutdownTelemetry().finally(() => process.exit(0));
  });

  let args: CliArgs;
  try {
    args = parseCliArgs();
  } catch (e) {
    console.error(`Error: ${errMsg(e)}`);
    console.error(
      "Usage: pr-loop <repo_path> [--watch-issues] [--interactive] [--once|--max-iterations N] [--dry-run] [--metrics-port N] [--metrics-host HOST]",
    );
    process.exit(2);
  }
  if (args.dryRun) enableDryRun();
  initializeTelemetry(undefined, logJson);
  let loopMetrics: LoopMetrics | null = null;
  let metricsRegistry: MetricsRegistry | null = null;
  if (args.metricsPort !== null) {
    const registry = new MetricsRegistry();
    metricsRegistry = registry;
    registerProcessMetrics(registry);
    loopMetrics = registerLoopMetrics(registry, { repo: args.repo });
    try {
      metrics = await startMetricsServer({
        registry,
        host: args.metricsHost,
        port: args.metricsPort,
        serviceName: "merge-god-pr-loop",
        eventsProvider: (limit) => loopMetrics?.events(limit) ?? [],
      });
      logJson("startup", {
        metrics_endpoint: `http://${metrics.host}:${metrics.port}/metrics`,
        health_endpoint: `http://${metrics.host}:${metrics.port}/healthz`,
      });
    } catch (e) {
      logJson("startup", {
        metrics_error: errMsg(e),
        warning: "Continuing without the observability endpoint",
      });
      metrics = null;
      loopMetrics = null;
    }
  }
  const processingDependencies: ProcessingDependencies = {
    executionPolicy: currentExecutionPolicy(),
  };
  const repoPath = resolve(args.repoPath);
  const requestedDbPath = args.dbPath ? resolve(args.dbPath) : null;

  if (!validateRepository(repoPath, args.repo)) {
    process.exit(1);
  }

  if (!args.dryRun) {
    const changes = trackedWorktreeChanges(repoPath);
    if (changes.length > 0) {
      logJson("startup", {
        worktree_mode: "fetch_only",
        dirty_files: changes.length,
        message: "Local checkout has tracked changes; using fetch-only sync and isolated agent worktrees.",
      });
    }
  }

  process.chdir(repoPath);

  if (!ensureRemediationModeLabels()) {
    logJson("startup", {
      warning: "One or more remediation mode labels could not be ensured",
    });
  }

  logJson("startup", {
    repo_path: repoPath,
    cwd: process.cwd(),
    node_version: process.version,
    once: args.once,
    dry_run: args.dryRun,
    max_iterations: args.maxIterations,
    idle_sleep_seconds: args.idleSleepSeconds,
    sync_failure_sleep_seconds: args.syncFailureSleepSeconds,
    between_items_sleep_seconds: args.betweenItemsSleepSeconds,
  });

  let db: SyncStore | null = null;
  let appStore: AppStore | null = null;
  let repoName: string | null = null;
  if (DB_AVAILABLE && !args.dryRun) {
    try {
      const dbPath = requestedDbPath ?? resolve("merge-god-state.db");
      db = new SyncStore(dbPath);
      await db.initialize();
      appStore = new AppStore(dbPath);
      repoName = process.env["MERGE_GOD_REPO_NAME"]?.trim() || basename(repoPath);
      if (metricsRegistry) {
        registerAgentMetrics(metricsRegistry, { dbPath, repo: args.repo, repoName });
      }
      logJson("startup", { database_enabled: true, db_path: dbPath, repo_name: repoName });
    } catch (e) {
      logJson("startup", {
        database_error: errMsg(e),
        warning: "Continuing without database persistence",
      });
      db = null;
      appStore = null;
    }
  } else {
    logJson("startup", {
      database_enabled: false,
      ...(args.dryRun
        ? { reason: "dry_run", message: "Dry-run does not open or create repository state." }
        : { warning: "Database operations module not available" }),
    });
  }

  const defaultBranch = detectDefaultBranch();
  logJson("startup", { default_branch: defaultBranch });

  const guidelines = getPrGuidelines();
  const mergeRules = getMergeRules();
  const commitExamples = !guidelines ? getCommitHistoryExamples(defaultBranch) : "";

  logJson("startup", {
    has_guidelines: !!guidelines,
    has_merge_rules: !!mergeRules,
    has_commit_examples: !!commitExamples,
  });

  let iteration = 0;
  const processingPrs = new Set<number>();
  const processingIssues = new Set<number>();

  for (;;) {
    iteration++;
    loopMetrics?.iterations();
    loopMetrics?.phase("syncing");
    logJson("iteration", { number: iteration, action: "start" });

    if (!syncRepo(defaultBranch)) {
      loopMetrics?.syncFailure();
      loopMetrics?.active(processingPrs.size, processingIssues.size);
      logJson("iteration", { number: iteration, action: "sync_failed", sleep_seconds: args.syncFailureSleepSeconds });
      if (shouldStopLoop(iteration, args)) {
        logJson("iteration", { number: iteration, action: "stop", reason: "max_iterations_reached" });
        break;
      }
      await sleep(args.syncFailureSleepSeconds * 1000);
      continue;
    }

    let issuesProcessed = 0;
    if (args.watchIssues) {
      const openIssues = getOpenIssues();

      if (openIssues.length > 0) {
        logJson("iteration", {
          number: iteration,
          action: "issues_found",
          count: openIssues.length,
        });

        for (const issue of openIssues) {
          const issueNumber = issue["number"] as number | undefined;

          if (issueNumber && processingIssues.has(issueNumber)) {
            loopMetrics?.issueProcessed("skipped");
            logJson("process_issue", { action: "skip_duplicate", issue_number: issueNumber });
            continue;
          }

          if (issueNumber) processingIssues.add(issueNumber);
          loopMetrics?.active(processingPrs.size, processingIssues.size);

          try {
            const success = await processIssue(
              issue,
              guidelines,
              commitExamples,
              defaultBranch,
              args.interactive,
              mergeRules,
              processingDependencies,
            );
            loopMetrics?.issueProcessed(success ? "success" : "failure");
            if (success && issueNumber) processingIssues.delete(issueNumber);
            issuesProcessed++;
          } catch (e) {
            loopMetrics?.issueProcessed("failure");
            logJson("process_issue", {
              action: "exception",
              issue_number: issueNumber,
              error: errMsg(e),
            });
            if (issueNumber) processingIssues.delete(issueNumber);
          }

          await sleep(args.betweenItemsSleepSeconds * 1000);
        }
      } else {
        logJson("iteration", { number: iteration, action: "no_issues_found" });
      }
    }
    processingIssues.clear();

    const categorizedPrs = getOpenPrs();

    loopMetrics?.queueSize("for-review", categorizedPrs["for-review"].length);
    loopMetrics?.queueSize("for-landing", categorizedPrs["for-landing"].length);
    loopMetrics?.queueSize("untagged", categorizedPrs["untagged"].length);

    const totalProcessable = categorizedPrs["for-review"].length + categorizedPrs["for-landing"].length;

    if (totalProcessable === 0) {
      logJson("iteration", {
        number: iteration,
        action: "no_processable_prs",
        untagged_count: categorizedPrs["untagged"].length,
        sleep_seconds: args.idleSleepSeconds,
      });
      loopMetrics?.phase("idle");
      processingPrs.clear();
      if (shouldStopLoop(iteration, args)) {
        logJson("iteration", { number: iteration, action: "stop", reason: "max_iterations_reached" });
        break;
      }
      await sleep(args.idleSleepSeconds * 1000);
      continue;
    }

    const stackMergeOrderPlan = planStackedPrMergeOrder(categorizedPrs);
    const prDetails = {
      for_review: categorizedPrs["for-review"].map((pr) => prQueueInfoFromRecord(pr, { titleMaxLength: 50 })),
      for_landing: categorizedPrs["for-landing"].map((pr) => prQueueInfoFromRecord(pr, { titleMaxLength: 50 })),
      untagged: categorizedPrs["untagged"].map((pr) => prQueueInfoFromRecord(pr, { titleMaxLength: 50 })),
      processing_order: stackMergeOrderPlan.ordered.map((item) => ({
        ...prQueueInfoFromRecord(item.pr, { titleMaxLength: 50 }),
        mode: item.mode,
        stack_dependencies: item.stack_dependency_numbers,
        stack_dependents: item.stack_dependent_numbers,
      })),
    };

    logJson("iteration", {
      number: iteration,
      action: "prs_categorized",
      for_review: categorizedPrs["for-review"].length,
      for_landing: categorizedPrs["for-landing"].length,
      untagged: categorizedPrs["untagged"].length,
      pr_details: prDetails,
      stack_merge_order: {
        strategy: "branch-ref-topological-order",
        stacks: stackMergeOrderPlan.stacks,
        blocked: stackMergeOrderPlan.blocked,
      },
    });

    let totalProcessed = 0;
    if (args.dryRun) {
      logJson("iteration", {
        number: iteration,
        action: "dry_run_plan",
        planned_prs: stackMergeOrderPlan.ordered.map((item) => ({
          pr_number: prDetailsNumber(item.pr),
          mode: item.mode,
          stack_dependencies: item.stack_dependency_numbers,
          stack_dependents: item.stack_dependent_numbers,
        })),
      });
    }
    for (let plannedIdx = 0; plannedIdx < stackMergeOrderPlan.ordered.length; plannedIdx++) {
      const planned = stackMergeOrderPlan.ordered[plannedIdx]!;
      const pr = planned.pr;
      const mode = planned.mode;
      const prNumber = prDetailsNumber(pr) ?? undefined;

      if (prNumber && processingPrs.has(prNumber)) {
        loopMetrics?.prProcessed("skipped");
        if (prNumber) loopMetrics?.prEvent(prNumber, "skipped", "skipped");
        logJson("process_pr", { action: "skip_duplicate", pr_number: prNumber, mode });
        continue;
      }

      if (prNumber && appStore && repoName && !args.dryRun) {
        const maxConsecutiveRaw = Number.parseInt(process.env["MERGE_GOD_MAX_CONSECUTIVE_PR_FAILURES"] ?? "3", 10);
        const maxConsecutive = Number.isFinite(maxConsecutiveRaw) && maxConsecutiveRaw >= 1 ? maxConsecutiveRaw : 3;
        const streak = appStore.getConsecutivePrFailures(repoName, prNumber, 6 * 3600);
        if (shouldCircuitBreakChronicPr(streak, maxConsecutive)) {
          loopMetrics?.prProcessed("skipped");
          loopMetrics?.prEvent(prNumber, "skipped", "skipped");
          logJson("process_pr", {
            action: "circuit_breaker_skip",
            pr_number: prNumber,
            mode,
            consecutive_failures: streak.consecutive_failures,
            last_error: streak.last_error,
          });
          setPrStateLabel(
            prNumber,
            "failed",
            `Circuit breaker: ${streak.consecutive_failures} consecutive failures (${(streak.last_error ?? "unknown").slice(0, 100)})`,
            prDetailsLabels(pr),
          );
          continue;
        }
      }

      if (prNumber) processingPrs.add(prNumber);
      loopMetrics?.active(processingPrs.size, processingIssues.size);
      loopMetrics?.phase("processing", prNumber);
      const prStartedAt = Date.now();
      lastProviderFailureReason = null;
      const standaloneRecordHistory = Boolean(appStore && repoName && prNumber && !args.dryRun && !process.env["MERGE_GOD_REPO_NAME"]);
      let standaloneProcessingId: number | null = null;
      if (standaloneRecordHistory && appStore && repoName && prNumber) {
        try {
          standaloneProcessingId = appStore.recordProcessingStart(repoName, prNumber, mode, {
            title: pr["title"],
            head_branch: pr["headRefName"],
            base_branch: pr["baseRefName"],
          });
        } catch {
          standaloneProcessingId = null;
        }
      }

      try {
        const success = await processPr(
          pr,
          guidelines,
          commitExamples,
          defaultBranch,
          mode,
          args.interactive,
          db,
          repoName,
          mergeRules,
          appStore,
          processingDependencies,
        );
        if (standaloneProcessingId !== null && appStore) {
          try {
            const latestErr = !success && repoName && prNumber
              ? (lastProviderFailureReason ?? appStore.getLatestWorkCheckpoint(repoName, prNumber)?.failure_reason ?? "PR processing failed")
              : null;
            appStore.recordProcessingComplete(standaloneProcessingId, success, latestErr);
          } catch {
            // ignore standalone history error
          }
        }
        loopMetrics?.prProcessed(success ? "success" : "failure");
        if (prNumber) {
          loopMetrics?.prEvent(
            prNumber,
            "completed",
            success ? "success" : "failure",
            (Date.now() - prStartedAt) / 1000,
          );
        }
        if (success && prNumber) processingPrs.delete(prNumber);
        totalProcessed++;
        if (lastProviderFailureReason) {
          logJson("iteration", {
            number: iteration,
            action: "abort_provider_failure",
            pr_number: prNumber,
            reason: lastProviderFailureReason,
          });
          break;
        }
      } catch (e) {
        const reason = errMsg(e);
        if (standaloneProcessingId !== null && appStore) {
          try {
            appStore.recordProcessingComplete(standaloneProcessingId, false, reason);
          } catch {
            // ignore standalone history error
          }
        }
        loopMetrics?.prProcessed("failure");
        if (prNumber) {
          loopMetrics?.prEvent(prNumber, "completed", "failure", (Date.now() - prStartedAt) / 1000);
        }
        logJson("process_pr", {
          action: "exception",
          pr_number: prNumber,
          mode,
          error: reason,
        });
        if (prNumber) {
          const nextState = isSystemicProviderErrorText(reason) ? "ready" : classifyPrFailureState(reason);
          setPrStateLabel(prNumber, nextState, reason, prDetailsLabels(pr));
        }
        if (prNumber) processingPrs.delete(prNumber);
        if (isSystemicProviderErrorText(reason)) {
          logJson("iteration", {
            number: iteration,
            action: "abort_provider_failure",
            pr_number: prNumber,
            reason,
          });
          break;
        }
      }
      if (plannedIdx + 1 < stackMergeOrderPlan.ordered.length) {
        await sleep(args.betweenItemsSleepSeconds * 1000);
      }
    }
    processingPrs.clear();
    loopMetrics?.phase("idle");

    logJson("iteration", {
      number: iteration,
      action: "complete",
      issues_processed: issuesProcessed,
      prs_processed: totalProcessed,
      sleep_seconds: args.idleSleepSeconds,
    });

    if (shouldStopLoop(iteration, args)) {
      logJson("iteration", { number: iteration, action: "stop", reason: "max_iterations_reached" });
      break;
    }

    await sleep(args.idleSleepSeconds * 1000);
  }
  await metrics?.stop().catch(() => {});
  await shutdownTelemetry();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  void main().catch((e) => {
    logJson("fatal_error", { error: errMsg(e) });
    void shutdownTelemetry().finally(() => process.exit(1));
  });
}
