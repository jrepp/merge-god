/**
 * Pure, JSON-serializable projections for the real-time web dashboard.
 *
 * Converts runtime RepoMonitor state and durable TrajectoryState records into
 * typed DTOs consumed by the HTTP API, SSE event stream, and React web UI.
 */

import type { DeliveryProgress } from "./delivery_progress";
import type { TrajectoryState } from "./trajectory";
import type { PrQueueDisplayInfo } from "./pr_queue_display_model";
import {
  practitionerActivityLabel,
  practitionerNextActionLabel,
  practitionerPhaseLabel,
  practitionerRunStatusLabel,
  practitionerWorkflowLabel,
} from "./practitioner_language_model";
import {
  getBranchesNeedingSync,
  getFailingCI,
  repositoryStateSummary,
  type RepositoryState,
} from "./models";

export const ACTIVE_RUN_STATUSES = new Set([
  "created",
  "surveying",
  "planning",
  "executing",
  "waiting",
]);

export const ACTIVE_WORK_ITEM_STATUSES = new Set([
  "queued",
  "ready",
  "syncing",
  "conflicted",
  "validating",
  "embarked",
  "running",
]);

export const ACTIVE_ACTIVITY_STATUSES = new Set(["ready", "claimed", "running"]);

export interface AgentInvocationSnapshot {
  pr_number: number | null;
  mode: string;
  prompt: string;
  prompt_size: number;
  timestamp: string;
  duration: number | null;
  success: boolean | null;
  returncode: number | null;
  stdout: string;
  stderr: string;
}

export interface AgentObservationSnapshot {
  timestamp: string;
  level: string;
  category: string;
  summary: string;
  detail: string;
  needs: string[];
  signal_refs: string[];
  grounding_refs: string[];
  confidence: number | null;
  suggested_next: string;
}

export interface ProcessingPrSnapshot {
  number: number | string;
  title: string;
  mode: string;
  head_branch: string;
  base_branch: string;
  started_at: string;
}

export interface RepoStatsSnapshot {
  prs_processed: number;
  successes: number;
  failures: number;
  iteration: number;
}

export interface PrQueueSnapshot {
  for_review: PrQueueDisplayInfo[];
  for_landing: PrQueueDisplayInfo[];
  untagged: PrQueueDisplayInfo[];
}

export interface WorkflowStateSnapshotDto {
  run_id: string;
  workflow_label: string;
  status: string;
  status_label: string;
  phase: string;
  phase_label: string;
  started_at: string;
  heartbeat_at: string | null;
  completed_at: string | null;
  work_item_count: number;
  active_activity_count: number;
  failed_activity_count: number;
  blocked_activity_count: number;
  blocker_count: number;
  active_pr_numbers: number[];
  current_work: string | null;
  next_action: string | null;
  latest_event: string | null;
  latest_event_actor: string | null;
  latest_event_at: string | null;
}

export interface PendingConfirmationSnapshot {
  request_id?: string | null;
  repo_name: string;
  action_type: string;
  description: string;
  pr_number: number | string | null;
  details: Record<string, unknown>;
  requested_at: string;
}

export interface OutOfSyncBranchSnapshot {
  branch_name: string;
  needs_push: boolean;
  needs_pull: boolean;
}

export interface RepoStateSummarySnapshot {
  total_branches: number;
  branches_with_prs: number;
  branches_needing_sync: number;
  failing_ci: number;
  failing_ci_branches: string[];
  out_of_sync_branches: OutOfSyncBranchSnapshot[];
}

export interface AgentToolTraceEntry {
  timestamp: string;
  action: string;
  tool: string;
  detail: string | null;
  success: boolean | null;
}

export interface AgentTelemetrySnapshot {
  model: string | null;
  model_name?: string | null;
  provider: string | null;
  api?: string | null;
  context_window?: number | null;
  thinking_level?: string | null;
  pi_version: string | null;
  worktree_path?: string | null;
  turns_total?: number;
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  cost_usd?: number | null;
  tool_calls_total: number;
  tool_calls_failed: number;
  tool_breakdown?: Record<string, { count: number; failed: number }>;
  restarts: number;
  last_tool: string | null;
  last_tool_detail: string | null;
  last_activity_at: string | null;
  recent_tools: AgentToolTraceEntry[];
}

export interface RepoSnapshot {
  delivery?: DeliveryProgress | null;
  delivery_history?: DeliveryProgress[];
  name: string;
  path: string;
  repo: string | null;
  enabled: boolean;
  watch_issues: boolean;
  interactive: boolean;
  status: string;
  status_key: string;
  is_problem: boolean;
  current_pr: string | null;
  current_action: string | null;
  last_update: string | null;
  stats: RepoStatsSnapshot;
  pr_queue: PrQueueSnapshot;
  processing_pr: ProcessingPrSnapshot | null;
  processing_issue?: { number: number; title: string; started_at: string } | null;
  agent_running: boolean;
  current_agent_invocation: AgentInvocationSnapshot | null;
  agent_history: AgentInvocationSnapshot[];
  agent_observations: AgentObservationSnapshot[];
  agent_telemetry?: AgentTelemetrySnapshot | null;
  workflow_snapshot: WorkflowStateSnapshotDto | null;
  workflow_state_error: string | null;
  repo_state_summary: RepoStateSummarySnapshot | null;
  state_loading: boolean;
  state_loaded: boolean;
  state_load_error: string | null;
  pending_confirmation: PendingConfirmationSnapshot | null;
  logs: string[];
}

export interface PriorityWorkItem {
  repo_name: string;
  status_key: string;
  work: string;
  pr: string;
  last_update: string | null;
  signal: string;
  score: number;
  is_problem: boolean;
  queued: number;
}

export interface SignalEntry {
  repo_name: string;
  last_update: string | null;
  message: string;
  is_problem: boolean;
}

export interface FleetOverviewSnapshot {
  total_repos: number;
  active_repos: number;
  active_agents: number;
  active_workflows: number;
  loaded_states: number;
  loading_states: number;
  review_queue: number;
  landing_queue: number;
  skipped_queue: number;
  problems: number;
  confirmations: number;
  failing_ci: number;
  sync_debt: number;
  workflow_blocked: number;
  workflow_failed: number;
  workflow_blockers: number;
  branches_with_prs: number;
  prs_processed: number;
  successes: number;
  failures: number;
  success_rate: number | null;
  readiness: number;
  status_counts: Record<string, number>;
}

export interface WorkerProfileSnapshot {
  name: string;
  provider: string;
  model: string;
}

export interface ModelProviderMetricSnapshot {
  provider: string;
  model: string;
  runs: number;
  successes: number;
  failures: number;
  success_rate: number;
  avg_duration_ms: number;
  last_success_at: string | null;
  last_failure_at: string | null;
  last_error: string | null;
}

export interface ModelEvalRunSnapshot {
  id: number;
  provider: string;
  model: string;
  eval_suite: string;
  total_tests: number;
  passed_tests: number;
  failed_tests: number;
  pass_rate: number;
  avg_latency_ms: number;
  total_tokens: number;
  created_at: string;
}

export type WorkerRunPattern = "failover" | "retry" | "side_by_side";
export type WorkerPoolState = "running" | "paused" | "parked";

export interface WorkerPoolSnapshot {
  target_workers: number;
  active_workers: number;
  max_workers: number;
  state?: WorkerPoolState;
  parked_reason?: string | null;
  parked_cause?: string | null;
  parked_at?: string | null;
  resume_workers?: number | null;
  provider_auth_runbook?: string | null;
  park_events?: Record<string, number>;
  run_pattern?: WorkerRunPattern;
  retry_limit?: number;
  profiles?: WorkerProfileSnapshot[];
  metrics?: ModelProviderMetricSnapshot[];
  eval_runs?: ModelEvalRunSnapshot[];
}

export interface NotificationSnapshot {
  id: number;
  repo_name: string | null;
  pr_number: number | null;
  issue_number: number | null;
  title: string | null;
  message: string;
  priority: string;
  tags: string[];
  channel: string;
  delivered: boolean;
  status_code: number | null;
  error_message: string | null;
  created_at: string;
}

export interface DashboardSnapshot {
  started_at: string;
  generated_at: string;
  uptime_ms: number;
  fleet: FleetOverviewSnapshot;
  worker_pool?: WorkerPoolSnapshot;
  notifications?: NotificationSnapshot[];
  repos: RepoSnapshot[];
  priority_work: PriorityWorkItem[];
  recent_signals: SignalEntry[];
  pending_confirmations: PendingConfirmationSnapshot[];
}

function toNum(v: unknown, dflt = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : dflt;
}

function toStr(v: unknown, dflt = ""): string {
  return typeof v === "string" ? v : dflt;
}

function truncate(s: string, len: number): string {
  return s.length <= len ? s : s.slice(0, len);
}

function toIso(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "string") {
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return new Date(0).toISOString();
}

export function statusKeyOf(status: string): string {
  return status.split(":")[0] ?? status;
}

export function isProblemRepoSnapshot(repo: {
  status_key: string;
  pending_confirmation: PendingConfirmationSnapshot | null;
  state_load_error: string | null;
  delivery?: DeliveryProgress | null;
  delivery_history?: DeliveryProgress[];
}): boolean {
  const latest = new Map<number, DeliveryProgress>();
  for (const entry of [...(repo.delivery_history ?? []), ...(repo.delivery ? [repo.delivery] : [])]) {
    const previous = latest.get(entry.pr_number);
    if (!previous || previous.updated_at <= entry.updated_at) latest.set(entry.pr_number, entry);
  }
  return (
    [...latest.values()].some((entry) => entry.phase === "changes_requested") ||
    ["crashed", "error", "stopped"].includes(repo.status_key) ||
    repo.pending_confirmation !== null ||
    repo.state_load_error !== null
  );
}

export function isWorkflowProblem(repo: {
  workflow_state_error: string | null;
  workflow_snapshot: WorkflowStateSnapshotDto | null;
}): boolean {
  const workflow = repo.workflow_snapshot;
  return (
    Boolean(repo.workflow_state_error) ||
    workflow?.status === "failed" ||
    workflow?.status === "blocked" ||
    Boolean(workflow && (workflow.failed_activity_count > 0 || workflow.blocker_count > 0))
  );
}

function workflowLabel(state: TrajectoryState): string {
  const metadata = state.run.metadata;
  const runtimePath = toStr(metadata["runtime_path"]);
  if (runtimePath) return practitionerWorkflowLabel(runtimePath);
  const workset = state.worksets.find((candidate) =>
    ["embark_cohort", "pr_queue", "review_batch", "issue_batch", "salvage_candidate_set"].includes(
      candidate.kind,
    ),
  );
  return practitionerWorkflowLabel(workset?.kind ?? state.run.strategy_version);
}

export function buildWorkflowSnapshotDto(state: TrajectoryState): WorkflowStateSnapshotDto {
  const activeActivities = state.activities.filter((activity) =>
    ACTIVE_ACTIVITY_STATUSES.has(activity.status),
  );
  const failedActivities = state.activities.filter((activity) => activity.status === "failed");
  const blockedActivities = state.activities.filter((activity) => activity.status === "blocked");
  const activeWorkItems = state.work_items.filter((item) =>
    ACTIVE_WORK_ITEM_STATUSES.has(item.status),
  );
  const blockerCount = state.work_items.reduce((count, item) => count + item.blockers.length, 0);
  const activePrNumbers = activeWorkItems
    .filter((item) => item.source_kind === "pull_request")
    .map((item) => item.number)
    .filter((number) => Number.isInteger(number) && number > 0);
  const currentItem =
    activeWorkItems.find((item) => item.status === "running") ??
    activeWorkItems.find((item) => item.status === "validating") ??
    activeWorkItems[0] ??
    null;
  const currentActivity =
    activeActivities.find((activity) => activity.status === "running") ??
    activeActivities.find((activity) => activity.status === "claimed") ??
    activeActivities[0] ??
    null;
  const latestEvent = state.events[state.events.length - 1] ?? null;

  return {
    run_id: state.run.run_id,
    workflow_label: workflowLabel(state),
    status: state.run.status,
    status_label: practitionerRunStatusLabel(state.run.status),
    phase: state.run.current_phase,
    phase_label: practitionerPhaseLabel(state.run.current_phase),
    started_at: toIso(state.run.started_at),
    heartbeat_at: state.run.heartbeat_at ? toIso(state.run.heartbeat_at) : null,
    completed_at: state.run.completed_at ? toIso(state.run.completed_at) : null,
    work_item_count: state.work_items.length,
    active_activity_count: activeActivities.length,
    failed_activity_count: failedActivities.length,
    blocked_activity_count: blockedActivities.length,
    blocker_count: blockerCount,
    active_pr_numbers: activePrNumbers,
    current_work: currentItem
      ? `#${currentItem.number} ${truncate(currentItem.title.replace(/\s+/g, " "), 64)}`
      : currentActivity
        ? practitionerActivityLabel(currentActivity.type)
        : null,
    next_action: practitionerNextActionLabel(currentItem?.next_action),
    latest_event: latestEvent?.event_type ?? null,
    latest_event_actor: latestEvent?.actor ?? null,
    latest_event_at: latestEvent ? toIso(latestEvent.created_at) : null,
  };
}

export function buildRepoStateSummary(repoState: RepositoryState): RepoStateSummarySnapshot {
  const summary = repositoryStateSummary(repoState);
  const failing = getFailingCI(repoState).map((s) => s.branch_name);
  const outOfSync = getBranchesNeedingSync(repoState).map((s) => ({
    branch_name: s.branch_name,
    needs_push: s.needs_push,
    needs_pull: s.needs_pull,
  }));
  return {
    total_branches: toNum(summary["total_branches"]),
    branches_with_prs: toNum(summary["branches_with_prs"]),
    branches_needing_sync: toNum(summary["branches_needing_sync"]),
    failing_ci: toNum(summary["failing_ci"]),
    failing_ci_branches: failing,
    out_of_sync_branches: outOfSync,
  };
}

export function buildFleetOverview(repos: RepoSnapshot[]): FleetOverviewSnapshot {
  const enabled = repos.filter((r) => r.enabled);
  const total = enabled.length;
  const statusCounts: Record<string, number> = {};
  let review = 0;
  let landing = 0;
  let skipped = 0;
  let processed = 0;
  let successes = 0;
  let failures = 0;
  let activeAgents = 0;
  let confirmations = 0;
  let problems = 0;
  let loadedStates = 0;
  let loadingStates = 0;
  let failingCi = 0;
  let needsSync = 0;
  let branchesWithPrs = 0;
  let workflowActive = 0;
  let workflowBlocked = 0;
  let workflowFailed = 0;
  let workflowBlockers = 0;

  for (const repo of enabled) {
    statusCounts[repo.status_key] = (statusCounts[repo.status_key] ?? 0) + 1;
    review += repo.pr_queue.for_review.length;
    landing += repo.pr_queue.for_landing.length;
    skipped += repo.pr_queue.untagged.length;
    processed += repo.stats.prs_processed;
    successes += repo.stats.successes;
    failures += repo.stats.failures;
    if (repo.agent_running) activeAgents += 1;
    if (repo.pending_confirmation) confirmations += 1;
    if (repo.is_problem) problems += 1;
    if (repo.state_loading) loadingStates += 1;
    if (repo.repo_state_summary) {
      loadedStates += 1;
      failingCi += repo.repo_state_summary.failing_ci;
      needsSync += repo.repo_state_summary.branches_needing_sync;
      branchesWithPrs += repo.repo_state_summary.branches_with_prs;
    } else {
      failingCi += repo.pr_queue.for_review
        .concat(repo.pr_queue.for_landing)
        .filter((p) => p.ci_failing).length;
    }
    const workflow = repo.workflow_snapshot;
    if (workflow) {
      if (ACTIVE_RUN_STATUSES.has(workflow.status)) workflowActive += 1;
      if (workflow.status === "blocked" || workflow.blocker_count > 0) workflowBlocked += 1;
      if (workflow.status === "failed" || workflow.failed_activity_count > 0) workflowFailed += 1;
      workflowBlockers += workflow.blocker_count;
    } else if (repo.workflow_state_error) {
      workflowFailed += 1;
    }
  }

  const active =
    (statusCounts["processing"] ?? 0) +
    (statusCounts["scanning"] ?? 0) +
    (statusCounts["starting"] ?? 0);
  const successRate = processed > 0 ? Math.round((successes / processed) * 100) : null;
  const unhealthyRepos = enabled.filter(
    (repo) =>
      repo.is_problem ||
      repo.pending_confirmation !== null ||
      isWorkflowProblem(repo) ||
      (repo.repo_state_summary?.failing_ci ?? 0) > 0,
  ).length;
  const readiness =
    total === 0
      ? 100
      : Math.max(0, Math.min(100, Math.round(((total - unhealthyRepos) / total) * 100)));

  return {
    total_repos: total,
    active_repos: active,
    active_agents: activeAgents,
    active_workflows: workflowActive,
    loaded_states: loadedStates,
    loading_states: loadingStates,
    review_queue: review,
    landing_queue: landing,
    skipped_queue: skipped,
    problems,
    confirmations,
    failing_ci: failingCi,
    sync_debt: needsSync,
    workflow_blocked: workflowBlocked,
    workflow_failed: workflowFailed,
    workflow_blockers: workflowBlockers,
    branches_with_prs: branchesWithPrs,
    prs_processed: processed,
    successes,
    failures,
    success_rate: successRate,
    readiness,
    status_counts: statusCounts,
  };
}

export function buildPriorityWork(repos: RepoSnapshot[]): PriorityWorkItem[] {
  const enabled = repos.filter((r) => r.enabled);
  return enabled
    .map((repo) => {
      const review = repo.pr_queue.for_review.length;
      const landing = repo.pr_queue.for_landing.length;
      const queued = review + landing;
      const workflow = repo.workflow_snapshot;
      const workflowActive = Boolean(workflow && ACTIVE_RUN_STATUSES.has(workflow.status));
      const wfProblem = isWorkflowProblem(repo);
      const score =
        (repo.pending_confirmation ? 1000 : 0) +
        (repo.is_problem || wfProblem ? 900 : 0) +
        (repo.status_key === "processing" ? 800 : 0) +
        (repo.agent_running ? 700 : 0) +
        (workflowActive ? 650 : 0) +
        (repo.status_key === "scanning" ? 500 : 0) +
        (repo.status_key === "starting" ? 300 : 0) +
        queued * 10 +
        repo.stats.failures * 5;
      const workflowSignal = workflow ? `${workflow.status}/${workflow.phase}` : "";
      const work = repo.pending_confirmation
        ? "confirm"
        : repo.is_problem || wfProblem
          ? "problem"
          : repo.agent_running
            ? "agent"
            : workflowActive && workflow
              ? workflow.workflow_label
              : queued > 0
                ? `r${review}/l${landing}`
                : repo.status_key;
      const pr = repo.processing_pr
        ? `#${repo.processing_pr.number}`
        : repo.current_pr ??
          (workflow && workflow.active_pr_numbers.length > 0
            ? workflow.active_pr_numbers.slice(0, 2).map((n) => `#${n}`).join(",")
            : queued > 0
              ? `${queued} queued`
              : "--");
      const lastLog = repo.logs.length > 0 ? repo.logs[repo.logs.length - 1] : "";
      const signal =
        repo.workflow_state_error ??
        ([workflowSignal, repo.state_load_error, repo.current_action, lastLog].find(Boolean) ?? "");
      return {
        repo_name: repo.name,
        status_key: repo.status_key,
        work,
        pr,
        last_update: repo.last_update,
        signal,
        score,
        is_problem: repo.is_problem || wfProblem,
        queued,
      };
    })
    .filter((item) => item.score > 0 || item.queued > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.queued - a.queued ||
        a.repo_name.localeCompare(b.repo_name),
    );
}

export function buildRecentSignals(repos: RepoSnapshot[], limit = 25): SignalEntry[] {
  return repos
    .filter((r) => r.enabled && r.logs.length > 0)
    .sort((a, b) => {
      const aProblem = a.is_problem ? 1 : 0;
      const bProblem = b.is_problem ? 1 : 0;
      if (aProblem !== bProblem) return bProblem - aProblem;
      const aTime = a.last_update ? Date.parse(a.last_update) : 0;
      const bTime = b.last_update ? Date.parse(b.last_update) : 0;
      return bTime - aTime;
    })
    .slice(0, limit)
    .map((repo) => ({
      repo_name: repo.name,
      last_update: repo.last_update,
      message: repo.logs[repo.logs.length - 1] ?? "",
      is_problem: repo.is_problem,
    }));
}

export function buildDashboardSnapshot(
  startedAt: Date,
  repos: RepoSnapshot[],
  now = new Date(),
): DashboardSnapshot {
  const pendingConfirmations = repos
    .map((r) => r.pending_confirmation)
    .filter((c): c is PendingConfirmationSnapshot => c !== null);

  return {
    started_at: startedAt.toISOString(),
    generated_at: now.toISOString(),
    uptime_ms: Math.max(0, now.getTime() - startedAt.getTime()),
    fleet: buildFleetOverview(repos),
    repos,
    priority_work: buildPriorityWork(repos),
    recent_signals: buildRecentSignals(repos),
    pending_confirmations: pendingConfirmations,
  };
}
