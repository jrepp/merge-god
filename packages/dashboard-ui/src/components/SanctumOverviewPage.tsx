import { ArrowUpRight } from "lucide-react";
import { QueueTable } from "./LedgerPage";
import { formatAge, formatElapsed } from "../lib/format";
import { isProblemPriority } from "./AlertsPage";
import { useState } from "react";
import type { DashboardSnapshot } from "../types";
import type { PageId } from "../hooks/useRoute";
import { OrnateFrame, SanctumAstrolabe } from "./SacredSigil";
import { LabelPill } from "./LabelPill";
import { DeliveryBoard, deliveryEntries } from "./DeliveryBoard";

interface SanctumOverviewPageProps {
  snapshot: DashboardSnapshot;
  live?: boolean;
  nowMs: number;
  onNavigate: (page: PageId, repoName?: string | null) => void;
  onRestartRepo?: (repoName: string) => Promise<void>;
}

export function SanctumOverviewPage({ live = true, snapshot, nowMs, onNavigate, onRestartRepo }: SanctumOverviewPageProps) {
  const { fleet, repos } = snapshot;
  const [restartingRepo, setRestartingRepo] = useState<string | null>(null);
  const [runningEval, setRunningEval] = useState(false);
  const active = fleet.active_repos > 0 || fleet.active_agents > 0 || fleet.active_workflows > 0;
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
    .filter((n) => isProblemPriority(n.priority))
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
    <div className="space-y-5">
      <DeliveryBoard repos={repos} nowMs={nowMs} live={live} workers={snapshot.worker_pool} onInspect={(name) => onNavigate("acolytes", name)} />
      <section className="sanctum-panel overview" aria-label="Sanctum of the Merge">
        <div className="altar">
          <button
            type="button"
            className="altar-center"
            onClick={() => onNavigate("sectors")}
            aria-label={fleet.total_repos ? `Inspect repositories · Readiness ${fleet.readiness}%` : "Inspect repositories · Readiness unavailable"}
          >
            <SanctumAstrolabe
              readiness={fleet.total_repos ? fleet.readiness : null}
              active={live && active}
              successes={deliveryEntries(repos).filter(({ entry }) => entry.merge_verified).length}
              live={live}
            />
            <span className="ritual-state">
              {live ? active ? "Ritual active" : "Sanctum still" : "Awaiting updates"}
            </span>
            <span className="inspect">Inspect repositories →</span>
          </button>
          <div className="altar-wing lg:order-first">
            <h2>Covenant fleet</h2>
            <AltarRow label="Repositories" value={fleet.total_repos} onClick={() => onNavigate("sectors")} />
            <AltarRow label="Active / loaded" value={`${fleet.active_repos} / ${fleet.loaded_states}`} />
            <AltarRow label="Active agents" value={fleet.active_agents} onClick={() => onNavigate("acolytes", activeRuns.find((repo) => repo.agent_running)?.name)} />
            <AltarRow label="Active workflows" value={fleet.active_workflows} />
            <h2>Tribute queues</h2>
            <AltarRow label="Queued PRs" value={queuedTotal} onClick={() => onNavigate("ledger")} />
            <AltarRow label="for-review" value={fleet.review_queue} />
            <AltarRow label="for-landing" value={fleet.landing_queue} />
            <AltarRow label="Untagged PRs skipped" value={fleet.skipped_queue} />
          </div>
          <div className="altar-wing">
            <h2>Omens &amp; afflictions</h2>
            <AltarRow label="Needs attention" value={fleet.problems} warn onClick={() => onNavigate("sectors")} />
            <AltarRow label="Failing CI" value={fleet.failing_ci} warn />
            <AltarRow label="Blocked workflows" value={fleet.workflow_blocked} warn />
            <AltarRow label="Branches out of sync" value={fleet.sync_debt} warn />
            <AltarRow label="Approvals" value={fleet.confirmations} warn onClick={() => onNavigate("decrees")} />
            <h2>Historical run reports</h2>
            <AltarRow label="PR runs processed" value={fleet.prs_processed} />
            <AltarRow label="Reported pass / fail" value={`${fleet.successes} / ${fleet.failures}`} />
            <AltarRow label="Reported pass rate" value={fleet.success_rate === null ? "—" : `${fleet.success_rate}%`} onClick={() => onNavigate("analysis")} />
            <p className="text-xs text-[var(--color-text-muted)]">Legacy run reports are not verified landings.</p>
            {!fleet.prs_processed && <p className="text-xs text-[var(--color-text-muted)]">No completed runs yet</p>}
          </div>
        </div>
      </section>

      {recentProblemAlerts.length > 0 && (
        <OrnateFrame
          title="High-priority alerts"
          variant="crimson"
          right={
            <button
              type="button"
              onClick={() => onNavigate("alerts")}
              className="border border-[var(--color-red)]/60 bg-[var(--color-red)]/15 px-3 py-1 font-mono text-xs text-[var(--color-red)] hover:bg-[var(--color-red)]/25"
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
                <div className="min-w-0 flex-1 basis-64">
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

      {activeRuns.length > 0 && (
        <OrnateFrame
          title={`Acolyte runtime (${activeRuns.length})`}
          subtitle="Tool calls show activity, not delivered changes. See the forge above for PR evidence."
        >
          <div className="divide-y divide-[var(--color-border)]/50">
            {activeRuns.map((repo) => {
              const startedAt = repo.processing_pr?.started_at ?? repo.current_agent_invocation?.timestamp;
              return (
                <div
                  key={repo.name}
                  className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <span className="relic-icon hidden sm:block" data-page="acolytes" aria-hidden="true" />
                  <div className="min-w-0 flex-1 basis-64">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-[var(--color-primary-bright)]">
                        {repo.name}
                      </span>
                      {repo.processing_pr && (
                        <LabelPill
                          label={repo.processing_pr.mode}
                          text={`PR #${repo.processing_pr.number} · ${repo.processing_pr.mode}`}
                        />
                      )}
                      {repo.agent_telemetry?.model && (
                        <span className="rounded border border-[var(--color-border)] px-2 py-0.5 font-mono text-xs text-[var(--color-text-muted)]">
                          {repo.agent_telemetry.model}
                        </span>
                      )}
                      <span className="font-mono text-xs text-[var(--color-text-muted)]">
                        {startedAt && `${formatElapsed(startedAt, nowMs)} elapsed`}
                      </span>
                      {repo.agent_telemetry?.last_activity_at && (
                        <span className="font-mono text-xs text-[var(--color-text-muted)]">
                          · last activity {formatAge(repo.agent_telemetry.last_activity_at, nowMs)}
                        </span>
                      )}
                      {repo.agent_telemetry && repo.agent_telemetry.tool_calls_total > 0 && (
                        <span className="font-mono text-xs text-[var(--color-text-muted)]">
                          · {repo.agent_telemetry.tool_calls_total} tool calls
                          {repo.agent_telemetry.tool_calls_failed > 0 ? ` (${repo.agent_telemetry.tool_calls_failed} err)` : ""}
                          {repo.agent_telemetry.restarts > 0 ? ` · ${repo.agent_telemetry.restarts} restart` : ""}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 truncate font-mono text-xs text-[var(--color-text-muted)]">
                      {repo.current_action ?? repo.processing_pr?.title ?? "Running…"}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onNavigate("acolytes", repo.name)}
                      className="sanctum-btn px-3 py-1 text-xs"
                    >
                      View activity
                    </button>
                    {onRestartRepo && (
                      <button
                        type="button"
                        disabled={restartingRepo === repo.name}
                        onClick={() => void handleRestart(repo.name)}
                        className="sanctum-btn px-3 py-1 text-xs"
                      >
                        {restartingRepo === repo.name ? "Restarting…" : "Restart run"}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </OrnateFrame>
      )}

      <OrnateFrame
        title="Priority ledger"
        right={
          <button type="button" onClick={() => onNavigate("ledger")} className="sanctum-btn px-3 text-xs">
            View full queue <ArrowUpRight size={14} />
          </button>
        }
      >
        {snapshot.priority_work.length ? (
          <QueueTable
            priorityWork={snapshot.priority_work.slice(0, 5)}
            nowMs={nowMs}
            onSelectRepo={(name) => onNavigate("vaults", name)}
          />
        ) : (
          <p className="py-6 text-center text-sm text-[var(--color-text-muted)]">
            {fleet.total_repos
              ? "The queue is empty. Add for-review or for-landing to a PR to queue it."
              : "Enable a repository in config.yaml to start monitoring pull requests."}
          </p>
        )}
      </OrnateFrame>

      {(workerProfiles.length > 0 || modelMetrics.length > 0 || modelEvals.length > 0) && (
        <OrnateFrame
          title="Worker models"
          subtitle="Compare PR runs with the latest Promptfoo results for each model."
          right={
            <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
              <div className="flex flex-wrap items-center rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] p-0.5" role="group" aria-label="Worker run strategy">
                {(
                  [
                    ["failover", "Failover"],
                    ["retry", "Retry"],
                    ["side_by_side", "Side by side"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    aria-pressed={activeRunPattern === id}
                    type="button"
                    onClick={() => void handleSetRunPattern(id)}
                    className={`px-3 py-2 text-xs transition ${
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
                  className="sanctum-btn px-3 text-xs"
                >
                  {runningEval ? "Starting…" : "Run benchmark"}
                </button>
              )}
            </div>
          }
        >
          {workerProfiles.length === 0 && <p className="text-sm text-[var(--color-text-muted)]">No worker profiles configured.</p>}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            {workerProfiles.map((p, idx) => {
              const m = modelMetrics.find((x) => x.provider === p.provider && x.model === p.model);
              const ev = modelEvals.find((x) => x.provider === p.provider && x.model === p.model);
              return (
                <div
                  key={`${p.provider}/${p.model}/${idx}`}
                  className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)]/75 p-3 font-mono text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[var(--color-primary-bright)]">
                      {p.name}
                    </span>
                    <span className="border border-[var(--color-cyan)]/40 bg-[var(--color-cyan)]/10 px-2 py-0.5 text-xs text-[var(--color-cyan)]">
                      {p.provider}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-[var(--color-text-muted)]">{p.model}</p>
                  {m ? (
                    <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
                      <span className="text-[var(--color-text-subtle)]">PRs</span>
                      <span>Runs <strong>{m.runs}</strong></span>
                      <span className="text-[var(--color-green)]">Passed <strong>{m.successes}</strong></span>
                      <span className={m.failures > 0 ? "text-[var(--color-red)]" : "text-[var(--color-text-muted)]"}>
                        Failed <strong>{m.failures}</strong>
                      </span>
                      <span>Success <strong>{m.success_rate}%</strong></span>
                      <span>Average <strong>{(m.avg_duration_ms / 1000).toFixed(1)}s</strong></span>
                    </div>
                  ) : (
                    <p className="mt-2 text-xs text-[var(--color-text-subtle)]">No completed PR runs yet.</p>
                  )}
                  {ev ? (
                    <div className="mt-2 flex flex-wrap items-center gap-3 border-t border-[var(--color-border)]/60 pt-2 text-xs">
                      <span className="text-[var(--color-text-subtle)]">Benchmark</span>
                      <span className={ev.pass_rate >= 75 ? "text-[var(--color-green)]" : "text-[var(--color-amber)]"}>
                        Passed <strong>{ev.pass_rate}%</strong> ({ev.passed_tests}/{ev.total_tests})
                      </span>
                      <span>Latency <strong>{(ev.avg_latency_ms / 1000).toFixed(1)}s</strong></span>
                      <span>Tokens <strong>{ev.total_tokens}</strong></span>
                    </div>
                  ) : (
                    <p className="mt-2 border-t border-[var(--color-border)]/60 pt-2 text-xs text-[var(--color-text-subtle)]">
                      No benchmark results yet.
                    </p>
                  )}
                  {m?.last_error && (
                    <p className="mt-1 truncate text-xs text-[var(--color-red)]" title={m.last_error}>
                      Last error: {m.last_error}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </OrnateFrame>
      )}
    </div>
  );
}

function AltarRow({ label, value, warn, onClick }: {
  label: string;
  value: number | string;
  warn?: boolean;
  onClick?: () => void;
}) {
  const contents = (
    <>
      {label}
      {onClick && <ArrowUpRight size={14} aria-hidden="true" />}
      <strong className={warn && value ? "ml-auto text-[var(--color-red)]" : "ml-auto"}>{value}</strong>
    </>
  );
  return onClick
    ? <button type="button" onClick={onClick} className="altar-row">{contents}</button>
    : <div className="altar-row">{contents}</div>;
}
