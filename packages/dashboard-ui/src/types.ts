import type { DeliveryProgress } from "../../../delivery_progress";
export type { DeliveryProgress, DeliveryPhase } from "../../../delivery_progress";

export interface PrQueueDisplayInfo {
  number: number;
  title: string;
  head_branch: string;
  base_branch: string;
  ci_status: string;
  ci_failing: boolean;
  state_label?: string | null;
}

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

export interface WorkerPoolSnapshot {
  state?: "running" | "paused" | "parked";
  parked_reason?: string | null;
  target_workers: number;
  active_workers: number;
  max_workers: number;
  run_pattern?: WorkerRunPattern;
  retry_limit?: number;
  profiles?: WorkerProfileSnapshot[];
  metrics?: ModelProviderMetricSnapshot[];
  eval_runs?: ModelEvalRunSnapshot[];
}

export interface NotificationEntry {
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
  notifications?: NotificationEntry[];
  repos: RepoSnapshot[];
  priority_work: PriorityWorkItem[];
  recent_signals: SignalEntry[];
  pending_confirmations: PendingConfirmationSnapshot[];
}
