import { useState } from "react";
import {
  AlertTriangle,
  GitBranch,
  Play,
  RefreshCw,
  Search,
  Square,
  Terminal,
  Workflow,
} from "lucide-react";
import type { PrQueueDisplayInfo, RepoSnapshot } from "../types";
import { formatAge, formatElapsed } from "../lib/format";
import { StatusBadge } from "./StatusBadge";

interface RepoDetailViewProps {
  repos: RepoSnapshot[];
  selectedRepoName: string | null;
  nowMs: number;
  onSelectRepo: (name: string) => void;
  onRefreshRepo: (name: string) => Promise<void>;
  onStartRepo: (name: string) => Promise<void>;
  onStopRepo: (name: string) => Promise<void>;
}

export function RepoDetailView({
  repos,
  selectedRepoName,
  nowMs,
  onSelectRepo,
  onRefreshRepo,
  onStartRepo,
  onStopRepo,
}: RepoDetailViewProps) {
  const [logFilter, setLogFilter] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const activeRepo =
    repos.find((r) => r.name === selectedRepoName) ?? repos.find((r) => r.enabled) ?? repos[0] ?? null;

  if (!activeRepo) {
    return (
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-8 text-center text-sm text-slate-400">
        No repositories configured.
      </div>
    );
  }

  const runAction = async (label: string, fn: () => Promise<void>) => {
    setBusyAction(label);
    try {
      await fn();
    } finally {
      setBusyAction(null);
    }
  };

  const filteredLogs = logFilter.trim()
    ? activeRepo.logs.filter((line) => line.toLowerCase().includes(logFilter.trim().toLowerCase()))
    : activeRepo.logs;

  const processingNum = activeRepo.processing_pr?.number ?? null;
  const forReview = activeRepo.pr_queue.for_review.filter((p) => p.number !== processingNum);
  const forLanding = activeRepo.pr_queue.for_landing.filter((p) => p.number !== processingNum);
  const untagged = activeRepo.pr_queue.untagged;

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Sidebar repo selector */}
      <aside className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 lg:col-span-3">
        <h2 className="mb-2 px-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
          Repositories ({repos.length})
        </h2>
        <ul className="space-y-1">
          {repos.map((repo) => {
            const selected = repo.name === activeRepo.name;
            const queued = repo.pr_queue.for_review.length + repo.pr_queue.for_landing.length;
            return (
              <li key={repo.name}>
                <button
                  type="button"
                  onClick={() => onSelectRepo(repo.name)}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition ${
                    selected
                      ? "bg-cyan-500/15 text-cyan-200 ring-1 ring-cyan-500/40"
                      : "text-slate-300 hover:bg-slate-800/70"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium">{repo.name}</div>
                    <div className="text-[11px] text-slate-400">
                      {queued > 0 ? `${queued} queued` : repo.status_key}
                    </div>
                  </div>
                  <StatusBadge statusKey={repo.status_key} />
                </button>
              </li>
            );
          })}
        </ul>
      </aside>

      {/* Main repo detail */}
      <div className="space-y-5 lg:col-span-9">
        {/* Repo Header & Actions */}
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="text-lg font-semibold text-slate-100">{activeRepo.name}</h2>
                <StatusBadge statusKey={activeRepo.status_key} label={activeRepo.status} />
                {activeRepo.agent_running && (
                  <span className="rounded-full bg-fuchsia-500/20 px-2.5 py-0.5 text-xs font-medium text-fuchsia-300">
                    Agent Running
                  </span>
                )}
              </div>
              <p className="mt-1 font-mono text-xs text-slate-400">{activeRepo.path}</p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void runAction("refresh", () => onRefreshRepo(activeRepo.name))}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${busyAction === "refresh" ? "animate-spin" : ""}`} />
                Refresh
              </button>
              {activeRepo.status_key === "stopped" || activeRepo.status_key === "crashed" ? (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void runAction("start", () => onStartRepo(activeRepo.name))}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/20 px-3 py-1.5 text-xs font-medium text-emerald-300 ring-1 ring-emerald-500/40 transition hover:bg-emerald-500/30 disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" />
                  Start
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void runAction("stop", () => onStopRepo(activeRepo.name))}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-300 ring-1 ring-rose-500/30 transition hover:bg-rose-500/25 disabled:opacity-50"
                >
                  <Square className="h-3.5 w-3.5" />
                  Stop
                </button>
              )}
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-800 pt-3 text-xs sm:grid-cols-4">
            <StatItem label="Processed" value={`${activeRepo.stats.prs_processed} (${activeRepo.stats.successes}✓ / ${activeRepo.stats.failures}✗)`} />
            <StatItem label="Iteration" value={String(activeRepo.stats.iteration)} />
            <StatItem label="Last Update" value={formatAge(activeRepo.last_update, nowMs)} />
            <StatItem label="Action" value={activeRepo.current_action ?? "Idle"} />
          </div>
        </div>

        {/* Currently Processing PR */}
        {activeRepo.processing_pr && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-amber-200">
                <span>Currently Processing PR #{activeRepo.processing_pr.number}</span>
                <span className="rounded bg-amber-500/20 px-2 py-0.5 font-mono text-xs">
                  {activeRepo.processing_pr.mode}
                </span>
              </div>
              <span className="font-mono text-xs text-amber-300">
                Elapsed: {formatElapsed(activeRepo.processing_pr.started_at, nowMs)}
              </span>
            </div>
            <p className="mt-1 text-sm text-slate-100">{activeRepo.processing_pr.title}</p>
            <p className="mt-1 font-mono text-xs text-cyan-300">
              {activeRepo.processing_pr.head_branch} → {activeRepo.processing_pr.base_branch}
            </p>
          </div>
        )}

        {/* Branch Sync & Workflow State */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="mb-2.5 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
              <GitBranch className="h-4 w-4 text-cyan-400" />
              Branch & CI Sync
            </div>
            {activeRepo.state_loading ? (
              <p className="text-xs text-cyan-300">Loading branch/PR state...</p>
            ) : activeRepo.state_load_error ? (
              <p className="flex items-center gap-1.5 text-xs text-rose-300">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                {activeRepo.state_load_error}
              </p>
            ) : activeRepo.repo_state_summary ? (
              <div className="space-y-2 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-400">Branches</span>
                  <span className="font-mono text-slate-100">
                    {activeRepo.repo_state_summary.total_branches} ({activeRepo.repo_state_summary.branches_with_prs} with PRs)
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Needs Sync</span>
                  <span className={`font-mono ${activeRepo.repo_state_summary.branches_needing_sync > 0 ? "text-amber-300" : "text-emerald-300"}`}>
                    {activeRepo.repo_state_summary.branches_needing_sync}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Failing CI</span>
                  <span className={`font-mono ${activeRepo.repo_state_summary.failing_ci > 0 ? "text-rose-300" : "text-emerald-300"}`}>
                    {activeRepo.repo_state_summary.failing_ci}
                  </span>
                </div>
                {activeRepo.repo_state_summary.failing_ci_branches.length > 0 && (
                  <div className="pt-1 font-mono text-[11px] text-rose-300">
                    Failing: {activeRepo.repo_state_summary.failing_ci_branches.join(", ")}
                  </div>
                )}
                {activeRepo.repo_state_summary.out_of_sync_branches.length > 0 && (
                  <div className="pt-1 font-mono text-[11px] text-amber-300">
                    Out of sync:{" "}
                    {activeRepo.repo_state_summary.out_of_sync_branches
                      .map((b) => `${b.branch_name} (${b.needs_push ? "↑" : ""}${b.needs_pull ? "↓" : ""})`)
                      .join(", ")}
                  </div>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-500">State not yet loaded.</p>
            )}
          </section>

          <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="mb-2.5 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
              <Workflow className="h-4 w-4 text-fuchsia-400" />
              Durable Workflow State
            </div>
            {activeRepo.workflow_state_error ? (
              <p className="text-xs text-rose-300">{activeRepo.workflow_state_error}</p>
            ) : activeRepo.workflow_snapshot ? (
              <div className="space-y-1.5 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-400">Run</span>
                  <span className="font-mono text-slate-100">
                    {activeRepo.workflow_snapshot.workflow_label} ({activeRepo.workflow_snapshot.run_id.slice(0, 8)})
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Status / Phase</span>
                  <span className="text-slate-200">
                    {activeRepo.workflow_snapshot.status_label} · {activeRepo.workflow_snapshot.phase_label}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Work / Blockers</span>
                  <span className="font-mono text-slate-200">
                    {activeRepo.workflow_snapshot.work_item_count} items · {activeRepo.workflow_snapshot.blocker_count} blockers
                  </span>
                </div>
                {activeRepo.workflow_snapshot.current_work && (
                  <div className="truncate text-slate-300">
                    Current: {activeRepo.workflow_snapshot.current_work}
                  </div>
                )}
                {activeRepo.workflow_snapshot.next_action && (
                  <div className="text-cyan-300">Next: {activeRepo.workflow_snapshot.next_action}</div>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-500">No recorded workflow run yet.</p>
            )}
          </section>
        </div>

        {/* PR Queues */}
        <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-300">
            PR Processing Queues
          </h3>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <QueueColumn title="for-review" accent="text-emerald-300" items={forReview} />
            <QueueColumn title="for-landing" accent="text-cyan-300" items={forLanding} />
            <QueueColumn title="untagged / skipped" accent="text-slate-400" items={untagged} />
          </div>
        </section>

        {/* Live Logs */}
        <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
              <Terminal className="h-4 w-4 text-slate-400" />
              Live Logs ({filteredLogs.length})
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
              <input
                type="text"
                value={logFilter}
                onChange={(e) => setLogFilter(e.target.value)}
                placeholder="Filter logs..."
                className="rounded-lg border border-slate-700 bg-slate-950 py-1.5 pl-8 pr-3 text-xs text-slate-200 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
              />
            </div>
          </div>
          <div className="max-h-72 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-300">
            {filteredLogs.length === 0 ? (
              <span className="text-slate-500">No log entries yet.</span>
            ) : (
              filteredLogs.map((line, i) => (
                <div key={`${i}-${line.slice(0, 16)}`} className="whitespace-pre-wrap break-words py-0.5">
                  {line}
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

function StatItem({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[11px] text-slate-400">{label}</div>
      <div className="mt-0.5 truncate font-medium text-slate-100">{value}</div>
    </div>
  );
}

function QueueColumn({
  title,
  accent,
  items,
}: {
  title: string;
  accent: string;
  items: PrQueueDisplayInfo[];
}) {
  return (
    <div className="rounded-lg border border-slate-800/80 bg-slate-950/60 p-3">
      <div className={`mb-2 flex items-center justify-between text-xs font-semibold ${accent}`}>
        <span>{title}</span>
        <span className="font-mono">{items.length}</span>
      </div>
      {items.length === 0 ? (
        <p className="text-xs text-slate-500">Empty</p>
      ) : (
        <ul className="max-h-56 space-y-1.5 overflow-y-auto text-xs">
          {items.map((pr) => (
            <li key={pr.number} className="rounded border border-slate-800/80 bg-slate-900/60 p-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-medium text-slate-200">#{pr.number}</span>
                <div className="flex items-center gap-1">
                  {pr.ci_failing && (
                    <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] text-rose-300">
                      CI fail
                    </span>
                  )}
                  {!pr.ci_failing && pr.ci_status && (
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                      {pr.ci_status}
                    </span>
                  )}
                </div>
              </div>
              <p className="mt-0.5 line-clamp-2 text-[11px] text-slate-300">{pr.title}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
