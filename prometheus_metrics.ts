/**
 * Standard Prometheus v0.0.4 text exposition formatter for merge-god dashboard.
 *
 * Exposes worker-pool parked state, park event counters, per-model live &
 * Promptfoo metrics, fleet queue depths, and SQLite write-queue health at
 * `GET /metrics` for Prometheus scraping and Alertmanager alerting.
 */

import type { DashboardSnapshot } from "./dashboard_projections";
import type { WriteQueueStats } from "./sqlite_write_queue";

function escapeLabelValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
}

function formatLabels(labels: Record<string, string>): string {
  const entries = Object.entries(labels);
  if (entries.length === 0) return "";
  return `{${entries.map(([k, v]) => `${k}="${escapeLabelValue(v)}"`).join(",")}}`;
}

function pushMetric(
  lines: string[],
  name: string,
  help: string,
  type: "gauge" | "counter",
  samples: Array<{ labels?: Record<string, string>; value: number }>,
): void {
  lines.push(`# HELP ${name} ${help}`);
  lines.push(`# TYPE ${name} ${type}`);
  for (const s of samples) {
    const val = Number.isFinite(s.value) ? s.value : 0;
    lines.push(`${name}${s.labels ? formatLabels(s.labels) : ""} ${val}`);
  }
}

export function renderDashboardPrometheusMetrics(
  snapshot: DashboardSnapshot,
  writeQueue: WriteQueueStats | null,
  nowMs = Date.now(),
): string {
  const lines: string[] = [];
  const pool = snapshot.worker_pool;
  const poolState = pool?.state ?? (pool && pool.target_workers > 0 ? "running" : "paused");
  const isParked = poolState === "parked" ? 1 : 0;
  const parkedDurationSec =
    isParked && pool?.parked_at
      ? Math.max(0, Math.round((nowMs - Date.parse(pool.parked_at)) / 1000))
      : 0;

  pushMetric(lines, "merge_god_up", "Whether the merge-god dashboard server is up", "gauge", [{ value: 1 }]);
  pushMetric(lines, "merge_god_uptime_seconds", "Dashboard uptime in seconds", "gauge", [
    { value: Math.round((snapshot.uptime_ms / 1000) * 10) / 10 },
  ]);

  // Worker pool & parked alerting metrics
  pushMetric(
    lines,
    "merge_god_worker_pool_parked",
    "1 when the worker pool is parked due to operator action or systemic provider/auth failure, 0 otherwise",
    "gauge",
    [{ value: isParked }],
  );
  pushMetric(
    lines,
    "merge_god_worker_pool_state",
    "Current worker pool lifecycle state (1 for active state, 0 otherwise)",
    "gauge",
    (["running", "paused", "parked"] as const).map((s) => ({
      labels: { state: s },
      value: poolState === s ? 1 : 0,
    })),
  );
  pushMetric(
    lines,
    "merge_god_worker_pool_target_workers",
    "Configured target concurrent workers",
    "gauge",
    [{ value: pool?.target_workers ?? 0 }],
  );
  pushMetric(
    lines,
    "merge_god_worker_pool_active_workers",
    "Currently active concurrent worker loops",
    "gauge",
    [{ value: pool?.active_workers ?? 0 }],
  );
  pushMetric(
    lines,
    "merge_god_worker_pool_resume_workers",
    "Saved worker count that will be restored when unparking",
    "gauge",
    [{ value: pool?.resume_workers ?? pool?.target_workers ?? 0 }],
  );
  pushMetric(
    lines,
    "merge_god_worker_pool_parked_duration_seconds",
    "Seconds the worker pool has remained in parked state",
    "gauge",
    [{ value: parkedDurationSec }],
  );

  const parkEvents = pool?.park_events ?? {};
  const parkSamples = Object.entries(parkEvents).map(([cause, count]) => ({
    labels: { cause },
    value: count,
  }));
  if (parkSamples.length > 0) {
    pushMetric(
      lines,
      "merge_god_worker_pool_park_events_total",
      "Total worker pool park transitions by cause",
      "counter",
      parkSamples,
    );
  }

  // Per-model live metrics
  const modelMetrics = pool?.metrics ?? [];
  if (modelMetrics.length > 0) {
    const runSamples: Array<{ labels: Record<string, string>; value: number }> = [];
    const rateSamples: Array<{ labels: Record<string, string>; value: number }> = [];
    for (const m of modelMetrics) {
      runSamples.push({ labels: { provider: m.provider, model: m.model, outcome: "success" }, value: m.successes });
      runSamples.push({ labels: { provider: m.provider, model: m.model, outcome: "failure" }, value: m.failures });
      rateSamples.push({ labels: { provider: m.provider, model: m.model }, value: m.success_rate });
    }
    pushMetric(lines, "merge_god_model_runs_total", "Completed PR worker passes by model provider and outcome", "counter", runSamples);
    pushMetric(lines, "merge_god_model_success_rate", "Live PR pass success rate percentage by model provider", "gauge", rateSamples);
  }

  // Promptfoo eval metrics
  const evalRuns = pool?.eval_runs ?? [];
  if (evalRuns.length > 0) {
    pushMetric(
      lines,
      "merge_god_model_eval_pass_rate",
      "Latest Promptfoo benchmark pass rate percentage by model provider",
      "gauge",
      evalRuns.map((ev) => ({
        labels: { provider: ev.provider, model: ev.model, suite: ev.eval_suite },
        value: ev.pass_rate,
      })),
    );
  }

  // Fleet queue & repo status metrics
  const statusSamples = Object.entries(snapshot.fleet.status_counts ?? {}).map(([status, count]) => ({
    labels: { status },
    value: count,
  }));
  if (statusSamples.length > 0) {
    pushMetric(lines, "merge_god_fleet_repos_total", "Monitored repositories by status", "gauge", statusSamples);
  }
  pushMetric(lines, "merge_god_fleet_queue_prs", "Open PRs by queue label", "gauge", [
    { labels: { queue: "review" }, value: snapshot.fleet.review_queue },
    { labels: { queue: "landing" }, value: snapshot.fleet.landing_queue },
    { labels: { queue: "skipped" }, value: snapshot.fleet.skipped_queue },
  ]);
  pushMetric(
    lines,
    "merge_god_fleet_pending_confirmations",
    "Pending operator confirmation decrees",
    "gauge",
    [{ value: snapshot.pending_confirmations.length }],
  );

  // SQLite transactional write queue metrics
  if (writeQueue) {
    pushMetric(lines, "merge_god_db_write_queue_queued", "Current SQLite write queue depth", "gauge", [
      { value: writeQueue.queued },
    ]);
    pushMetric(lines, "merge_god_db_write_queue_completed_total", "Total completed SQLite write queue transactions", "counter", [
      { value: writeQueue.completed },
    ]);
    pushMetric(lines, "merge_god_db_write_queue_retries_total", "Total SQLITE_BUSY retries performed by the write queue", "counter", [
      { value: writeQueue.retries },
    ]);
    pushMetric(lines, "merge_god_db_write_queue_failed_total", "Total failed SQLite write queue transactions", "counter", [
      { value: writeQueue.failed },
    ]);
  }

  lines.push("");
  return lines.join("\n");
}
