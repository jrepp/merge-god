import { useState } from "react";
import type { RepoSnapshot } from "../types";
import { formatClock, formatElapsed } from "../lib/format";
import { OrnateFrame } from "./SacredSigil";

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
      <OrnateFrame title="Acolytes">
        <p className="py-8 text-center font-display text-xs tracking-widest text-[var(--color-text-subtle)] uppercase">
          No enabled vaults.
        </p>
      </OrnateFrame>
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
      {/* Vault selector bar */}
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
              className={`sanctum-btn px-3 py-1.5 text-xs ${active ? "sanctum-btn-gold" : ""}`}
            >
              {repo.agent_running && <span>✦</span>}
              {repo.name} ({repo.agent_history.length})
            </button>
          );
        })}
      </div>

      {/* Currently running agent */}
      {activeRepo.current_agent_invocation && (
        <OrnateFrame
          title={`Summoned Acolyte — PR #${activeRepo.current_agent_invocation.pr_number ?? "N/A"}`}
          subtitle={`Mode: ${activeRepo.current_agent_invocation.mode} · Started ${formatClock(activeRepo.current_agent_invocation.timestamp)}`}
          right={
            <span className="font-mono text-xs text-[var(--color-primary-bright)]">
              Elapsed {formatElapsed(activeRepo.current_agent_invocation.timestamp, nowMs)}
            </span>
          }
        >
          <p className="font-mono text-xs text-[var(--color-text-muted)]">
            Prompt scroll: {activeRepo.current_agent_invocation.prompt_size} chars
            {activeRepo.agent_telemetry?.model ? ` · Model: ${activeRepo.agent_telemetry.model}` : ""}
            {activeRepo.agent_telemetry ? ` · Tools: ${activeRepo.agent_telemetry.tool_calls_total} (${activeRepo.agent_telemetry.tool_calls_failed} err)` : ""}
            {activeRepo.agent_telemetry && activeRepo.agent_telemetry.restarts > 0 ? ` · Restarts: ${activeRepo.agent_telemetry.restarts}` : ""}
          </p>
          {activeRepo.agent_telemetry && activeRepo.agent_telemetry.recent_tools.length > 0 && (
            <div className="mt-3 space-y-1 border-t border-[var(--color-border)]/50 pt-2">
              <p className="font-mono text-[11px] uppercase tracking-wider text-[var(--color-text-subtle)]">
                Live Tool Trace
              </p>
              {[...activeRepo.agent_telemetry.recent_tools].reverse().map((entry, idx) => (
                <div key={`${entry.timestamp}-${idx}`} className="flex items-center gap-2 font-mono text-xs">
                  <span className="text-[var(--color-text-subtle)]">{formatClock(entry.timestamp)}</span>
                  <span className={entry.success === false ? "text-[var(--color-red)]" : "text-[var(--color-primary-bright)]"}>
                    {entry.tool}
                  </span>
                  <span className="truncate text-[var(--color-text-muted)]">
                    {entry.detail ?? entry.action}
                  </span>
                </div>
              ))}
            </div>
          )}
        </OrnateFrame>
      )}

      {/* Summary metrics */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <MetricBox label="Invocations" value={String(total)} />
        <MetricBox label="Succeeded" value={String(successes)} accent="text-[var(--color-primary-bright)]" />
        <MetricBox label="Failed" value={String(failures)} accent="text-[var(--color-red)]" />
        <MetricBox label="Avg Duration" value={avgDuration !== null ? `${avgDuration}s` : "—"} />
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <OrnateFrame title={`Live Observations (${observations.length})`}>
          {observations.length === 0 ? (
            <p className="py-8 text-center font-display text-xs tracking-widest text-[var(--color-text-subtle)] uppercase">
              No observations inscribed yet
            </p>
          ) : (
            <ul className="max-h-[28rem] space-y-2.5 overflow-y-auto">
              {observations.map((obs, idx) => (
                <li
                  key={`${obs.timestamp}-${idx}`}
                  className="border border-[var(--color-border-subtle)] bg-[var(--color-bg)]/70 p-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="border border-[var(--color-primary)]/40 bg-[var(--color-primary)]/10 px-2 py-0.5 font-mono text-xs text-[var(--color-primary-bright)]">
                      {obs.category}
                    </span>
                    <span className="font-mono text-xs text-[var(--color-text-subtle)]">
                      {formatClock(obs.timestamp)}
                    </span>
                  </div>
                  <p className="mt-1.5 font-medium text-[var(--color-text)]">{obs.summary}</p>
                  {obs.detail && <p className="mt-1 text-[var(--color-text-muted)]">{obs.detail}</p>}
                  {obs.needs.length > 0 && (
                    <p className="mt-1 text-[var(--color-amber)]">Needs: {obs.needs.join(", ")}</p>
                  )}
                  <div className="mt-1.5 flex flex-wrap gap-3 font-mono text-xs text-[var(--color-text-subtle)]">
                    <span>signals: {obs.signal_refs.length}</span>
                    <span>grounding: {obs.grounding_refs.length}</span>
                    {obs.confidence !== null && <span>confidence: {Math.round(obs.confidence * 100)}%</span>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </OrnateFrame>

        <OrnateFrame title={`Invocation Grimoire (${history.length})`}>
          {history.length === 0 ? (
            <p className="py-8 text-center font-display text-xs tracking-widest text-[var(--color-text-subtle)] uppercase">
              No invocations recorded yet
            </p>
          ) : (
            <ul className="max-h-[28rem] space-y-2 overflow-y-auto">
              {history.map((inv, idx) => {
                const expanded = expandedIndex === idx;
                return (
                  <li
                    key={`${inv.timestamp}-${idx}`}
                    className="border border-[var(--color-border-subtle)] bg-[var(--color-bg)]/70 text-xs"
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedIndex(expanded ? null : idx)}
                      className="flex w-full items-center justify-between gap-2 p-3 text-left transition hover:bg-[var(--color-surface-2)]/60"
                    >
                      <div className="flex items-center gap-2">
                        <span className={inv.success === true ? "text-[var(--color-primary-bright)]" : "text-[var(--color-red)]"}>
                          {inv.success === true ? "✦" : "☠"}
                        </span>
                        <span className="font-mono font-semibold text-[var(--color-text)]">
                          PR #{inv.pr_number ?? "N/A"}
                        </span>
                        <span className="border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-0.5 font-mono text-xs text-[var(--color-primary)]">
                          {inv.mode}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 font-mono text-xs text-[var(--color-text-subtle)]">
                        {inv.duration !== null && <span>{Math.round(inv.duration)}s</span>}
                        <span>{formatClock(inv.timestamp)}</span>
                      </div>
                    </button>
                    {expanded && (
                      <div className="space-y-2 border-t border-[var(--color-border-subtle)] p-3 font-mono text-xs">
                        <div className="text-[var(--color-text-muted)]">
                          exit code: <span className="text-[var(--color-text)]">{inv.returncode ?? "—"}</span>
                        </div>
                        {inv.stdout && (
                          <div>
                            <div className="mb-1 text-[var(--color-primary)]">stdout</div>
                            <pre className="max-h-40 overflow-auto border border-[var(--color-border-subtle)] bg-[var(--color-surface)] p-2 text-[var(--color-text)]">
                              {inv.stdout}
                            </pre>
                          </div>
                        )}
                        {inv.stderr && (
                          <div>
                            <div className="mb-1 text-[var(--color-red)]">stderr</div>
                            <pre className="max-h-40 overflow-auto border border-[var(--color-red)]/35 bg-[#1d0e0e] p-2 text-[var(--color-red)]">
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
        </OrnateFrame>
      </div>
    </div>
  );
}

function MetricBox({
  label,
  value,
  accent = "text-[var(--color-text)]",
}: {
  label: string;
  value: string;
  accent?: string;
}) {
  return (
    <div className="sanctum-panel p-3.5">
      <div className="font-display text-xs tracking-[0.14em] text-[var(--color-text-muted)] uppercase">
        {label}
      </div>
      <div className={`font-display mt-1 text-2xl font-bold ${accent}`}>{value}</div>
    </div>
  );
}
