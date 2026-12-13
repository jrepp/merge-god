import { useState } from "react";
import type { DashboardSnapshot } from "../types";
import type { PageId } from "../hooks/useRoute";
import { OrnateFrame, SanctumAstrolabe } from "./SacredSigil";
import { LabelPill } from "./LabelPill";

interface SanctumOverviewPageProps {
  snapshot: DashboardSnapshot;
  onNavigate: (page: PageId, repoName?: string | null) => void;
  onRestartRepo?: (repoName: string) => Promise<void>;
}

function formatAge(startedAt: string | null | undefined): string {
  if (!startedAt) return "just started";
  const ms = Date.now() - Date.parse(startedAt);
  if (!Number.isFinite(ms) || ms < 0) return "just started";
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  return `${min}m ${sec % 60}s`;
}

export function SanctumOverviewPage({ snapshot, onNavigate, onRestartRepo }: SanctumOverviewPageProps) {
  const { fleet, priority_work, pending_confirmations, repos } = snapshot;
  const [restartingRepo, setRestartingRepo] = useState<string | null>(null);
  const [runningEval, setRunningEval] = useState(false);
  const ritualActive = fleet.active_repos > 0 || fleet.active_agents > 0 || fleet.active_workflows > 0;
  const hasRisk = fleet.problems > 0 || fleet.failing_ci > 0 || fleet.workflow_failed > 0;
  const queuedTotal = fleet.review_queue + fleet.landing_queue;
  const activeRuns = repos.filter((r) => r.processing_pr !== null || r.agent_running);
  const workerProfiles = snapshot.worker_pool?.profiles ?? [];
  const modelMetrics = snapshot.worker_pool?.metrics ?? [];
  const modelEvals = snapshot.worker_pool?.eval_runs ?? [];
  const activeRunPattern = snapshot.worker_pool?.run_pattern ?? "failover";

  const handleSetRunPattern = async (pattern: "failover" | "retry" | "side_by_side") => {
    await fetch("/api/workers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ run_pattern: pattern }),
    });
  };

  const handleRunEval = async () => {
    setRunningEval(true);
    try {
      await fetch("/api/model-evals/run", { method: "POST" });
    } finally {
      setTimeout(() => setRunningEval(false), 3000);
    }
  };
  const recentProblemAlerts = (snapshot.notifications ?? [])
    .filter((n) => ["high", "urgent", "max"].includes(n.priority.toLowerCase()))
    .slice(0, 3);

  const handleRestart = async (repoName: string) => {
    if (!onRestartRepo) return;
    setRestartingRepo(repoName);
    try {
      await onRestartRepo(repoName);
    } finally {
      setRestartingRepo(null);
    }
  };

  return (
    <div className="space-y-6">
      {recentProblemAlerts.length > 0 && (
        <OrnateFrame
          title="Recent Problem Alerts"
          subtitle="High-priority notifications mirrored from ntfy"
          variant="crimson"
          right={
            <button
              type="button"
              onClick={() => onNavigate("alerts")}
              className="border border-[var(--color-red)]/60 bg-[var(--color-red)]/15 px-2.5 py-1 font-mono text-xs text-[var(--color-red)] hover:bg-[var(--color-red)]/25"
            >
              View all alerts →
            </button>
          }
        >
          <div className="space-y-2">
            {recentProblemAlerts.map((n) => (
              <div
                key={`${n.id}-${n.created_at}`}
                className="flex flex-wrap items-start justify-between gap-2 border border-[var(--color-red)]/35 bg-[var(--color-bg)]/70 px-3 py-2 font-mono text-xs"
              >
                <div className="min-w-0 flex-1">
                  <span className="font-semibold text-[var(--color-red)]">
                    [{n.priority.toUpperCase()}] {n.title || "Alert"}
                  </span>
                  {n.repo_name && (
                    <button
                      type="button"
                      onClick={() => onNavigate("vaults", n.repo_name)}
                      className="ml-2 text-[var(--color-primary-bright)] underline-offset-2 hover:underline"
                    >
                      {n.repo_name}
                    </button>
                  )}
                  <p className="mt-0.5 truncate text-[var(--color-text-muted)]">{n.message}</p>
                </div>
              </div>
            ))}
          </div>
        </OrnateFrame>
      )}

      {/* At-a-Glance Sanctum Altar */}
      {(workerProfiles.length > 0 || modelMetrics.length > 0 || modelEvals.length > 0) && (
        <OrnateFrame
          title="Model Provider Pool & Comparison"
          subtitle="Side-by-side live PR telemetry + Promptfoo benchmark scores (auto-failover enabled)"
          right={
            <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
              <div className="flex items-center border border-[var(--color-border)] bg-[var(--color-bg)] p-0.5" role="group" aria-label="Online run pattern">
                {(
                  [
                    ["failover", "Failover"],
                    ["retry", "Retry"],
                    ["side_by_side", "Side-by-Side"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => void handleSetRunPattern(id)}
                    className={`px-2 py-0.5 text-[10px] uppercase transition ${
                      activeRunPattern === id
                        ? "bg-[var(--color-primary)]/20 text-[var(--color-primary-bright)]"
                        : "text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {workerProfiles.length > 0 && (
                <button
                  type="button"
                  disabled={runningEval}
                  onClick={() => void handleRunEval()}
                  className="border border-[var(--color-primary)]/60 bg-[var(--color-primary)]/15 px-2 py-0.5 text-[11px] text-[var(--color-primary-bright)] hover:bg-[var(--color-primary)]/25 disabled:opacity-40"
                >
                  {runningEval ? "Eval queued..." : "Run Promptfoo Eval"}
                </button>
              )}
            </div>
          }
        >
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            {workerProfiles.map((p, idx) => {
              const m = modelMetrics.find((x) => x.provider === p.provider && x.model === p.model);
              const ev = modelEvals.find((x) => x.provider === p.provider && x.model === p.model);
              return (
                <div
                  key={`${p.provider}/${p.model}/${idx}`}
                  className="border border-[var(--color-border)] bg-[var(--color-bg)]/75 p-3 font-mono text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[var(--color-primary-bright)]">
                      Worker #{idx + 1}: {p.name}
                    </span>
                    <span className="border border-[var(--color-cyan)]/40 bg-[var(--color-cyan)]/10 px-1.5 py-0.5 text-[10px] text-[var(--color-cyan)]">
                      {p.provider}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-[var(--color-text-muted)]">{p.model}</p>
                  {m ? (
                    <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px]">
                      <span className="text-[var(--color-text-subtle)] uppercase">Live:</span>
                      <span>Runs: <strong>{m.runs}</strong></span>
                      <span className="text-[var(--color-green)]">OK: <strong>{m.successes}</strong></span>
                      <span className={m.failures > 0 ? "text-[var(--color-red)]" : "text-[var(--color-text-muted)]"}>
                        Fail: <strong>{m.failures}</strong>
                      </span>
                      <span>Rate: <strong>{m.success_rate}%</strong></span>
                      <span>Avg: <strong>{(m.avg_duration_ms / 1000).toFixed(1)}s</strong></span>
                    </div>
                  ) : (
                    <p className="mt-2 text-[11px] text-[var(--color-text-subtle)]">Live: no completed runs yet</p>
                  )}
                  {ev ? (
                    <div className="mt-1.5 flex flex-wrap items-center gap-3 border-t border-[var(--color-border)]/60 pt-1.5 text-[11px]">
                      <span className="text-[var(--color-text-subtle)] uppercase">Eval:</span>
                      <span className={ev.pass_rate >= 75 ? "text-[var(--color-green)]" : "text-[var(--color-amber)]"}>
                        Pass: <strong>{ev.pass_rate}%</strong> ({ev.passed_tests}/{ev.total_tests})
                      </span>
                      <span>Lat: <strong>{(ev.avg_latency_ms / 1000).toFixed(1)}s</strong></span>
                      <span>Tok: <strong>{ev.total_tokens}</strong></span>
                    </div>
                  ) : (
                    <p className="mt-1.5 border-t border-[var(--color-border)]/60 pt-1.5 text-[11px] text-[var(--color-text-subtle)]">
                      Eval: click &ldquo;Run Promptfoo Eval&rdquo; to benchmark
                    </p>
                  )}
                  {m?.last_error && (
                    <p className="mt-1 truncate text-[10px] text-[var(--color-red)]" title={m.last_error}>
                      Last error: {m.last_error}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </OrnateFrame>
      )}
      <OrnateFrame
        title="Sanctum of the Merge"
        subtitle="At-a-glance state of the fleet — choose a stage below to drill in"
        variant={hasRisk && fleet.readiness === 0 ? "crimson" : "default"}
      >
        <div className="grid grid-cols-1 items-center gap-6 lg:grid-cols-12">
          <div className="space-y-3 lg:col-span-4">
            <PillarSection title="Covenant Fleet">
              <AltarRow label="Enabled Vaults" value={String(fleet.total_repos)} />
              <AltarRow label="Active Rites" value={String(fleet.active_repos)} accent="gold" />
              <AltarRow label="States Sealed" value={`${fleet.loaded_states} / ${fleet.total_repos}`} />
              <AltarRow label="Bound Agents" value={String(fleet.active_agents)} accent={fleet.active_agents > 0 ? "gold" : "muted"} />
            </PillarSection>

            <PillarSection title="Tribute Queues">
              <AltarRow label="for-review" value={String(fleet.review_queue)} accent={fleet.review_queue > 0 ? "gold" : "muted"} />
              <AltarRow label="for-landing" value={String(fleet.landing_queue)} accent={fleet.landing_queue > 0 ? "cyan" : "muted"} />
              <AltarRow label="untagged / skipped" value={String(fleet.skipped_queue)} accent="muted" />
            </PillarSection>
          </div>

          <div className="flex flex-col items-center justify-center lg:col-span-4">
            <SanctumAstrolabe readiness={fleet.readiness} active={ritualActive} hasRisk={hasRisk} />
            <div className="mt-3 flex items-center gap-4 font-mono text-xs text-[var(--color-text-muted)]">
              <span>
                ACTIVE{" "}
                <strong className="text-[var(--color-primary-bright)]">
                  {fleet.active_repos}/{fleet.total_repos}
                </strong>
              </span>
              <span className="text-[var(--color-border)]">◆</span>
              <span>
                QUEUED <strong className="text-[var(--color-primary-bright)]">{queuedTotal}</strong>
              </span>
            </div>
          </div>

          <div className="space-y-3 lg:col-span-4">
            <PillarSection title="Omens & Afflictions">
              <AltarRow label="Faulted Vaults" value={String(fleet.problems)} accent={fleet.problems > 0 ? "red" : "muted"} />
              <AltarRow label="Decrees Pending" value={String(fleet.confirmations)} accent={fleet.confirmations > 0 ? "amber" : "muted"} />
              <AltarRow label="Failing CI" value={String(fleet.failing_ci)} accent={fleet.failing_ci > 0 ? "red" : "muted"} />
              <AltarRow label="Sync Debt" value={String(fleet.sync_debt)} accent={fleet.sync_debt > 0 ? "amber" : "muted"} />
            </PillarSection>

            <PillarSection title="Completed Rites">
              <AltarRow label="PRs Processed" value={String(fleet.prs_processed)} />
              <AltarRow label="Succeeded / Failed" value={`${fleet.successes} / ${fleet.failures}`} />
              <AltarRow
                label="Success Rate"
                value={
                  fleet.success_rate !== null
                    ? `${fleet.success_rate}%`
                    : activeRuns.length > 0
                      ? `In progress (${activeRuns.length})`
                      : "No runs yet"
                }
                accent={
                  fleet.success_rate !== null && fleet.success_rate >= 80
                    ? "gold"
                    : activeRuns.length > 0
                      ? "cyan"
                      : "muted"
                }
              />
            </PillarSection>
          </div>
        </div>
      </OrnateFrame>

      {/* Active In-Flight Runs — check in or re-fire directly from Overview */}
      {activeRuns.length > 0 && (
        <OrnateFrame
          title={`Active Acolytes (${activeRuns.length} in flight)`}
          subtitle="Live PR processing runs — inspect tool progress or re-fire a stalled run"
        >
          <div className="divide-y divide-[var(--color-border)]/50">
            {activeRuns.map((repo) => (
              <div
                key={repo.name}
                className="flex flex-wrap items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-[var(--color-primary-bright)]">
                      {repo.name}
                    </span>
                    {repo.processing_pr && (
                      <LabelPill
                        label={repo.processing_pr.mode}
                        text={`PR #${repo.processing_pr.number} · ${repo.processing_pr.mode}`}
                      />
                    )}
                    {repo.agent_telemetry?.model && (
                      <span className="rounded border border-[var(--color-border)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--color-text-muted)]">
                        {repo.agent_telemetry.model}
                      </span>
                    )}
                    <span className="font-mono text-[11px] text-[var(--color-text-muted)]">
                      elapsed {formatAge(repo.processing_pr?.started_at ?? repo.current_agent_invocation?.timestamp)}
                    </span>
                    {repo.agent_telemetry?.last_activity_at && (
                      <span className="font-mono text-[11px] text-[var(--color-text-muted)]">
                        · heartbeat {formatAge(repo.agent_telemetry.last_activity_at)} ago
                      </span>
                    )}
                    {repo.agent_telemetry && repo.agent_telemetry.tool_calls_total > 0 && (
                      <span className="font-mono text-[11px] text-[var(--color-text-muted)]">
                        · {repo.agent_telemetry.tool_calls_total} tools
                        {repo.agent_telemetry.tool_calls_failed > 0 ? ` (${repo.agent_telemetry.tool_calls_failed} err)` : ""}
                        {repo.agent_telemetry.restarts > 0 ? ` · ${repo.agent_telemetry.restarts} restart` : ""}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 truncate font-mono text-xs text-[var(--color-text-muted)]">
                    {repo.current_action ?? repo.processing_pr?.title ?? "Running..."}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onNavigate("acolytes", repo.name)}
                    className="sanctum-btn px-2.5 py-1 text-xs"
                  >
                    Inspect
                  </button>
                  {onRestartRepo && (
                    <button
                      type="button"
                      disabled={restartingRepo === repo.name}
                      onClick={() => void handleRestart(repo.name)}
                      className="sanctum-btn sanctum-btn-gold px-2.5 py-1 text-xs"
                    >
                      {restartingRepo === repo.name ? "Re-firing..." : "Re-fire"}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </OrnateFrame>
      )}

      {/* User Journey Stage Cards — jump straight to where things are at */}
      <OrnateFrame
        title="Operational User Journeys"
        subtitle="Each stage of the PR landing lifecycle has its own dedicated page"
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <JourneyCard
            step="I"
            title="Fleet & Sectors"
            metric={`${fleet.total_repos} vaults`}
            statusText={fleet.problems > 0 ? `${fleet.problems} faulted` : `${fleet.active_repos} active`}
            alert={fleet.problems > 0}
            description="Scan every repository's live health, filter faults, and pick a vault."
            onClick={() => onNavigate("sectors")}
          />
          <JourneyCard
            step="II"
            title="Priority Ledger"
            metric={`${priority_work.length} items`}
            statusText={`${queuedTotal} PRs queued`}
            alert={false}
            description="See what demands attention first alongside the real-time chronicle."
            onClick={() => onNavigate("ledger")}
          />
          <JourneyCard
            step="III"
            title="Agent Execution"
            metric={`${fleet.active_agents} live`}
            statusText={`${fleet.prs_processed} completed`}
            alert={false}
            description="Inspect summoned pi agents, live observations, and invocation grimoire."
            onClick={() => onNavigate("acolytes")}
          />
          <JourneyCard
            step="IV"
            title="Pending Decrees"
            metric={`${pending_confirmations.length} waiting`}
            statusText={pending_confirmations.length > 0 ? "Action required" : "All clear"}
            alert={pending_confirmations.length > 0}
            description="Sanction or banish gated high-risk actions without blocking the fleet."
            onClick={() => onNavigate("decrees")}
          />
        </div>
      </OrnateFrame>
    </div>
  );
}

function JourneyCard({
  step,
  title,
  metric,
  statusText,
  alert,
  description,
  onClick,
}: {
  step: string;
  title: string;
  metric: string;
  statusText: string;
  alert: boolean;
  description: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`sanctum-relic flex flex-col justify-between gap-3 p-4 text-left ${
        alert ? "border-[var(--color-red)]/60" : ""
      }`}
    >
      <div>
        <div className="flex items-center justify-between gap-2">
          <span className="font-display text-xs font-bold tracking-[0.16em] text-[var(--color-primary)] uppercase">
            Stage {step}
          </span>
          <span
            className={`font-mono text-xs ${
              alert ? "text-[var(--color-red)]" : "text-[var(--color-text-muted)]"
            }`}
          >
            {statusText}
          </span>
        </div>
        <h3 className="font-display mt-1.5 text-sm font-bold tracking-wide text-[var(--color-text)] uppercase">
          {title}
        </h3>
        <div className="font-display mt-1 text-2xl font-extrabold text-[var(--color-primary-bright)]">
          {metric}
        </div>
        <p className="mt-2 text-xs leading-relaxed text-[var(--color-text-muted)]">{description}</p>
      </div>
      <div className="border-t border-[var(--color-border-subtle)] pt-2 font-display text-xs font-semibold tracking-[0.12em] text-[var(--color-primary)] uppercase">
        Open Page →
      </div>
    </button>
  );
}

function PillarSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="border border-[var(--color-border-subtle)] bg-[var(--color-bg)]/70 p-3.5">
      <h3 className="mb-2 border-b border-[var(--color-border-subtle)] pb-1.5 font-display text-xs font-bold tracking-[0.16em] text-[var(--color-primary)] uppercase">
        {title}
      </h3>
      <div className="space-y-1.5">{children}</div>
    </div>
  );
}

function AltarRow({
  label,
  value,
  accent = "default",
}: {
  label: string;
  value: string;
  accent?: "default" | "gold" | "red" | "amber" | "cyan" | "muted";
}) {
  const valCls = {
    default: "text-[var(--color-text)]",
    gold: "text-[var(--color-primary-bright)]",
    red: "text-[var(--color-red)]",
    amber: "text-[var(--color-amber)]",
    cyan: "text-[var(--color-cyan)]",
    muted: "text-[var(--color-text-muted)]",
  }[accent];

  return (
    <div className="flex items-center justify-between gap-2 text-xs">
      <span className="text-[var(--color-text-muted)]">{label}</span>
      <span className={`font-mono font-semibold ${valCls}`}>{value}</span>
    </div>
  );
}
