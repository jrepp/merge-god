import { useState } from "react";
import { Bot, CheckCircle2, ChevronDown, ChevronRight, Clock, XCircle } from "lucide-react";
import type { RepoSnapshot } from "../types";
import { formatClock, formatElapsed } from "../lib/format";

interface AgentActivityViewProps {
  repos: RepoSnapshot[];
  selectedRepoName: string | null;
  nowMs: number;
  onSelectRepo: (name: string) => void;
}

export function AgentActivityView({
  repos,
  selectedRepoName,
  nowMs,
  onSelectRepo,
}: AgentActivityViewProps) {
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);
  const enabledRepos = repos.filter((r) => r.enabled);
  const activeRepo =
    enabledRepos.find((r) => r.name === selectedRepoName) ?? enabledRepos[0] ?? null;

  if (!activeRepo) {
    return (
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-8 text-center text-sm text-slate-400">
        No enabled repositories.
      </div>
    );
  }

  const history = [...activeRepo.agent_history].reverse();
  const observations = [...activeRepo.agent_observations].reverse();
  const total = history.length;
  const successes = history.filter((h) => h.success === true).length;
  const failures = history.filter((h) => h.success === false).length;
  const durations = history.map((h) => h.duration).filter((d): d is number => d !== null);
  const avgDuration =
    durations.length > 0 ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : null;

  return (
    <div className="space-y-5">
      {/* Repo switcher pills */}
      <div className="flex flex-wrap items-center gap-2">
        {enabledRepos.map((repo) => {
          const active = repo.name === activeRepo.name;
          return (
            <button
              key={repo.name}
              type="button"
              onClick={() => {
                onSelectRepo(repo.name);
                setExpandedIndex(null);
              }}
              className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                active
                  ? "border-fuchsia-500/60 bg-fuchsia-500/15 text-fuchsia-200"
                  : "border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700"
              }`}
            >
              {repo.agent_running && <span className="h-2 w-2 animate-pulse rounded-full bg-fuchsia-400" />}
              {repo.name}
              <span className="font-mono text-[11px] opacity-75">({repo.agent_history.length})</span>
            </button>
          );
        })}
      </div>

      {/* Currently running agent */}
      {activeRepo.current_agent_invocation && (
        <section className="rounded-xl border border-fuchsia-500/40 bg-fuchsia-500/10 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-fuchsia-200">
              <Bot className="h-4 w-4 animate-pulse" />
              Running Agent — PR #{activeRepo.current_agent_invocation.pr_number ?? "N/A"} (
              {activeRepo.current_agent_invocation.mode})
            </div>
            <span className="inline-flex items-center gap-1 font-mono text-xs text-fuchsia-300">
              <Clock className="h-3.5 w-3.5" />
              {formatElapsed(activeRepo.current_agent_invocation.timestamp, nowMs)}
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-300">
            Prompt size: {activeRepo.current_agent_invocation.prompt_size} chars · Started at{" "}
            {formatClock(activeRepo.current_agent_invocation.timestamp)}
          </p>
        </section>
      )}

      {/* Stats */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <MetricBox label="Total Invocations" value={String(total)} />
        <MetricBox label="Successful" value={String(successes)} accent="text-emerald-300" />
        <MetricBox label="Failed" value={String(failures)} accent="text-rose-300" />
        <MetricBox label="Avg Duration" value={avgDuration !== null ? `${avgDuration}s` : "--"} />
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Live Observations */}
        <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-300">
            Live Observations ({observations.length})
          </h3>
          {observations.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-500">No agent observations recorded yet.</p>
          ) : (
            <ul className="max-h-[28rem] space-y-2.5 overflow-y-auto">
              {observations.map((obs, idx) => (
                <li
                  key={`${obs.timestamp}-${idx}`}
                  className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded bg-cyan-500/15 px-2 py-0.5 font-mono text-[11px] text-cyan-300">
                      {obs.category}
                    </span>
                    <span className="font-mono text-[11px] text-slate-500">
                      {formatClock(obs.timestamp)}
                    </span>
                  </div>
                  <p className="mt-1.5 font-medium text-slate-100">{obs.summary}</p>
                  {obs.detail && <p className="mt-1 text-slate-400">{obs.detail}</p>}
                  {obs.needs.length > 0 && (
                    <p className="mt-1 text-amber-300">Needs: {obs.needs.join(", ")}</p>
                  )}
                  <div className="mt-1.5 flex flex-wrap gap-3 font-mono text-[11px] text-slate-500">
                    <span>signals: {obs.signal_refs.length}</span>
                    <span>grounding: {obs.grounding_refs.length}</span>
                    {obs.confidence !== null && <span>confidence: {Math.round(obs.confidence * 100)}%</span>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Invocation History */}
        <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-300">
            Invocation History ({history.length})
          </h3>
          {history.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-500">No agent invocations yet.</p>
          ) : (
            <ul className="max-h-[28rem] space-y-2 overflow-y-auto">
              {history.map((inv, idx) => {
                const expanded = expandedIndex === idx;
                return (
                  <li
                    key={`${inv.timestamp}-${idx}`}
                    className="rounded-lg border border-slate-800 bg-slate-950/70 text-xs"
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedIndex(expanded ? null : idx)}
                      className="flex w-full items-center justify-between gap-2 p-3 text-left transition hover:bg-slate-900/70"
                    >
                      <div className="flex items-center gap-2">
                        {expanded ? (
                          <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                        )}
                        {inv.success === true ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                        ) : (
                          <XCircle className="h-4 w-4 text-rose-400" />
                        )}
                        <span className="font-mono font-semibold text-slate-100">
                          PR #{inv.pr_number ?? "N/A"}
                        </span>
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-cyan-300">
                          {inv.mode}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 font-mono text-[11px] text-slate-400">
                        {inv.duration !== null && <span>{Math.round(inv.duration)}s</span>}
                        <span>{formatClock(inv.timestamp)}</span>
                      </div>
                    </button>
                    {expanded && (
                      <div className="space-y-2 border-t border-slate-800 p-3 font-mono text-[11px]">
                        <div className="text-slate-400">
                          exit code: <span className="text-slate-200">{inv.returncode ?? "--"}</span>
                        </div>
                        {inv.stdout && (
                          <div>
                            <div className="mb-1 text-slate-400">stdout</div>
                            <pre className="max-h-40 overflow-auto rounded bg-slate-900 p-2 text-slate-200">
                              {inv.stdout}
                            </pre>
                          </div>
                        )}
                        {inv.stderr && (
                          <div>
                            <div className="mb-1 text-rose-400">stderr</div>
                            <pre className="max-h-40 overflow-auto rounded bg-rose-950/40 p-2 text-rose-200">
                              {inv.stderr}
                            </pre>
                          </div>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function MetricBox({
  label,
  value,
  accent = "text-slate-100",
}: {
  label: string;
  value: string;
  accent?: string;
}) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3">
      <div className="text-[11px] text-slate-400">{label}</div>
      <div className={`mt-1 text-xl font-bold ${accent}`}>{value}</div>
    </div>
  );
}
