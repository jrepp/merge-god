import {
  Activity,
  AlertCircle,
  Bot,
  CheckCircle2,
  GitPullRequest,
  Layers,
  ShieldAlert,
} from "lucide-react";
import type { DashboardSnapshot } from "../types";
import { formatAge } from "../lib/format";
import { sectorTileClasses, StatusBadge } from "./StatusBadge";

interface FleetOverviewProps {
  snapshot: DashboardSnapshot;
  nowMs: number;
  onSelectRepo: (repoName: string) => void;
}

export function FleetOverview({ snapshot, nowMs, onSelectRepo }: FleetOverviewProps) {
  const { fleet, repos, priority_work, recent_signals } = snapshot;
  const enabledRepos = repos.filter((r) => r.enabled);
  const readinessColor =
    fleet.readiness >= 80
      ? "text-emerald-300"
      : fleet.readiness >= 50
        ? "text-amber-300"
        : "text-rose-300";

  return (
    <div className="space-y-6">
      {/* KPI strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <KpiCard
          label="Readiness"
          value={`${fleet.readiness}%`}
          sub={`${fleet.loaded_states}/${fleet.total_repos} loaded`}
          icon={<CheckCircle2 className="h-4 w-4 text-emerald-400" />}
          valueClass={readinessColor}
        />
        <KpiCard
          label="Active Repos"
          value={String(fleet.active_repos)}
          sub={`${fleet.total_repos} enabled`}
          icon={<Activity className="h-4 w-4 text-cyan-400" />}
        />
        <KpiCard
          label="Live Agents"
          value={String(fleet.active_agents)}
          sub={`${fleet.active_workflows} active workflows`}
          icon={<Bot className="h-4 w-4 text-fuchsia-400" />}
        />
        <KpiCard
          label="PR Queues"
          value={String(fleet.review_queue + fleet.landing_queue)}
          sub={`R:${fleet.review_queue} · L:${fleet.landing_queue} · S:${fleet.skipped_queue}`}
          icon={<GitPullRequest className="h-4 w-4 text-sky-400" />}
        />
        <KpiCard
          label="Risk Signals"
          value={String(fleet.problems + fleet.failing_ci)}
          sub={`${fleet.failing_ci} CI fail · ${fleet.sync_debt} sync debt`}
          icon={<ShieldAlert className="h-4 w-4 text-rose-400" />}
          valueClass={fleet.problems + fleet.failing_ci > 0 ? "text-rose-300" : "text-slate-100"}
        />
        <KpiCard
          label="Throughput"
          value={fleet.success_rate !== null ? `${fleet.success_rate}%` : "--"}
          sub={`${fleet.prs_processed} runs (${fleet.successes}✓ / ${fleet.failures}✗)`}
          icon={<Layers className="h-4 w-4 text-amber-400" />}
        />
      </div>

      {/* Repository Sector Map */}
      <section className="mg-card p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[var(--color-text)]">Repository Sectors</h2>
            <p className="text-xs text-[var(--color-text-muted)]">
              Click any repository to inspect PR queues, branch sync, and live logs
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--color-text-muted)]">
            <LegendDot color="bg-[var(--color-red)]" label="Problem" />
            <LegendDot color="bg-[var(--color-amber)]" label="Processing / Confirm" />
            <LegendDot color="bg-[var(--color-primary-bright)]" label="Agent" />
            <LegendDot color="bg-[var(--color-cyan)]" label="Scanning" />
            <LegendDot color="bg-[var(--color-primary)]" label="Running" />
            <LegendDot color="bg-[var(--color-text-subtle)]" label="Idle" />
          </div>
        </div>

        {enabledRepos.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-500">No enabled repositories configured.</p>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {enabledRepos.map((repo) => {
              const queued = repo.pr_queue.for_review.length + repo.pr_queue.for_landing.length;
              return (
                <button
                  key={repo.name}
                  type="button"
                  onClick={() => onSelectRepo(repo.name)}
                  className={`group flex flex-col gap-1.5 rounded-lg border p-3 text-left transition ${sectorTileClasses(repo)}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-semibold">{repo.name}</span>
                    <StatusBadge statusKey={repo.status_key} />
                  </div>
                  <div className="flex items-center justify-between text-xs opacity-85">
                    <span>
                      {repo.processing_pr
                        ? `PR #${repo.processing_pr.number} (${repo.processing_pr.mode})`
                        : queued > 0
                          ? `${queued} queued (R:${repo.pr_queue.for_review.length}/L:${repo.pr_queue.for_landing.length})`
                          : repo.current_action ?? "Idle"}
                    </span>
                    <span className="font-mono text-[11px] opacity-75">
                      {formatAge(repo.last_update, nowMs)}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Priority Work & Live Signals */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 lg:col-span-2">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">Priority Work</h2>
            <span className="text-xs text-slate-400">{priority_work.length} active items</span>
          </div>

          {priority_work.length === 0 ? (
            <p className="py-8 text-center text-sm text-slate-500">No active or queued work right now.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="pb-2 pr-3">Repo</th>
                    <th className="pb-2 pr-3">State</th>
                    <th className="pb-2 pr-3">Work</th>
                    <th className="pb-2 pr-3">PR</th>
                    <th className="pb-2 pr-3">Age</th>
                    <th className="pb-2">Signal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {priority_work.map((item) => (
                    <tr
                      key={item.repo_name}
                      onClick={() => onSelectRepo(item.repo_name)}
                      className="cursor-pointer transition hover:bg-slate-800/50"
                    >
                      <td className="py-2.5 pr-3 font-medium text-slate-100">{item.repo_name}</td>
                      <td className="py-2.5 pr-3">
                        <StatusBadge statusKey={item.status_key} />
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-slate-300">{item.work}</td>
                      <td className="py-2.5 pr-3 font-mono text-cyan-300">{item.pr}</td>
                      <td className="py-2.5 pr-3 font-mono text-slate-400">
                        {formatAge(item.last_update, nowMs)}
                      </td>
                      <td className="max-w-xs truncate py-2.5 text-slate-300">{item.signal}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">Live Signal Feed</h2>
            <span className="text-xs text-slate-400">{recent_signals.length} repos</span>
          </div>
          {recent_signals.length === 0 ? (
            <p className="py-8 text-center text-sm text-slate-500">Waiting for repository events...</p>
          ) : (
            <ul className="space-y-2">
              {recent_signals.map((sig) => (
                <li key={sig.repo_name}>
                  <button
                    type="button"
                    onClick={() => onSelectRepo(sig.repo_name)}
                    className="w-full rounded-lg border border-slate-800/80 bg-slate-950/60 p-2.5 text-left transition hover:border-slate-700"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="flex items-center gap-1.5 font-medium text-slate-200">
                        {sig.is_problem && <AlertCircle className="h-3.5 w-3.5 text-rose-400" />}
                        {sig.repo_name}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">
                        {formatAge(sig.last_update, nowMs)}
                      </span>
                    </div>
                    <p className="mt-1 truncate font-mono text-[11px] text-slate-400">{sig.message}</p>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function KpiCard({
  label,
  value,
  sub,
  icon,
  valueClass = "text-slate-100",
}: {
  label: string;
  value: string;
  sub: string;
  icon: React.ReactNode;
  valueClass?: string;
}) {
  return (
    <div className="mg-card p-3.5">
      <div className="flex items-center justify-between text-xs text-[var(--color-text-muted)]">
        <span>{label}</span>
        {icon}
      </div>
      <div className={`mt-1.5 text-2xl font-bold tracking-tight ${valueClass}`}>{value}</div>
      <div className="mt-1 truncate text-xs text-[var(--color-text-subtle)]">{sub}</div>
    </div>
  );
}

function LegendDot({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span className={`h-2 w-2 rounded-full ${color}`} />
      {label}
    </span>
  );
}
