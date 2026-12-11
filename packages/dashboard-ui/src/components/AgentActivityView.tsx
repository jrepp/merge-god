import { useState } from "react";
import type { RepoSnapshot } from "../types";
import { formatAge, formatClock, formatElapsed } from "../lib/format";
import { OrnateFrame } from "./SacredSigil";

interface AgentActivityViewProps {
  repos: RepoSnapshot[];
  selectedRepoName: string | null;
  nowMs: number;
  onSelectRepo: (name: string) => void;
  onRestartRepo?: (name: string) => Promise<void>;
}

export function AgentActivityView({
  repos,
  selectedRepoName,
  nowMs,
  onSelectRepo,
  onRestartRepo,
}: AgentActivityViewProps) {
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);
  const [restarting, setRestarting] = useState(false);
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
  const tel = activeRepo.agent_telemetry ?? null;
  const toolBreakdownEntries = tel?.tool_breakdown
    ? Object.entries(tel.tool_breakdown).sort((a, b) => b[1].count - a[1].count)
    : [];
  const ctxPct =
    tel?.context_window && tel.total_tokens
      ? Math.min(100, Math.round((tel.total_tokens / tel.context_window) * 100))
      : null;

  const handleRestart = async () => {
    if (!onRestartRepo) return;
    setRestarting(true);
    try {
      await onRestartRepo(activeRepo.name);
    } finally {
      setRestarting(false);
    }
  };

  const shortName = (name: string) => (name.includes("/") ? name.split("/").slice(1).join("/") : name);
  const shortWorktree = (wt: string | null | undefined) => {
    if (!wt) return null;
    const match = wt.match(/merge-god-pi-[^/]+/);
    return match ? match[0] : wt.split("/").slice(-2).join("/");
  };

  return (
    <div className="space-y-4">
      {/* Compact single-row scrollable vault selector */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {enabledRepos.map((repo) => {
          const active = repo.name === activeRepo.name;
          return (
            <button
              key={repo.name}
              type="button"
              title={repo.name}
              onClick={() => {
                onSelectRepo(repo.name);
                setExpandedIndex(null);
              }}
              className={`sanctum-btn shrink-0 px-2.5 py-1 text-[11px] ${active ? "sanctum-btn-gold" : ""}`}
            >
              {repo.agent_running && <span className="mr-1 text-[var(--color-primary-bright)]">✦</span>}
              {shortName(repo.name)}
              {repo.processing_pr
                ? ` #${repo.processing_pr.number}`
                : repo.agent_history.length > 0
                  ? ` (${repo.agent_history.length})`
                  : ""}
            </button>
          );
        })}
      </div>

      {/* Provider & Model Runtime + Active Session */}
      <OrnateFrame
        title={
          activeRepo.current_agent_invocation
            ? `Summoned Acolyte — PR #${activeRepo.current_agent_invocation.pr_number ?? "N/A"}`
            : activeRepo.processing_pr
              ? `Processing — PR #${activeRepo.processing_pr.number}`
              : `${activeRepo.name} — Acolyte Telemetry`
        }
        subtitle={
          activeRepo.current_agent_invocation
            ? `Mode: ${activeRepo.current_agent_invocation.mode} · Started ${formatClock(activeRepo.current_agent_invocation.timestamp)} · ${activeRepo.current_action ?? "Running"}`
            : activeRepo.current_action ?? "Idle — awaiting next PR in queue"
        }
        right={
          <div className="flex items-center gap-3">
            {activeRepo.current_agent_invocation && (
              <span className="font-mono text-xs text-[var(--color-primary-bright)]">
                Elapsed {formatElapsed(activeRepo.current_agent_invocation.timestamp, nowMs)}
              </span>
            )}
            {onRestartRepo && (
              <button
                type="button"
                disabled={restarting}
                onClick={() => void handleRestart()}
                className="sanctum-btn sanctum-btn-gold px-2.5 py-1 text-xs"
              >
                {restarting ? "Re-firing..." : "⟳ Re-fire"}
              </button>
            )}
          </div>
        }
      >
        <div className="space-y-4">
          {/* Provider & Model Runtime Grid */}
          <div className="grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-3 lg:grid-cols-6">
            <TelemetryCell label="Provider" value={tel?.provider ?? "—"} accent="text-[var(--color-primary-bright)]" />
            <TelemetryCell
              label="Model"
              value={tel?.model_name ? `${tel.model_name} (${tel.model ?? ""})` : tel?.model ?? "—"}
            />
            <TelemetryCell label="API Protocol" value={tel?.api ?? "—"} />
            <TelemetryCell
              label="Context Window"
              value={tel?.context_window ? `${Math.round(tel.context_window / 1024)}k` : "—"}
            />
            <TelemetryCell label="Thinking / Pi" value={`${tel?.thinking_level ?? "—"} · v${tel?.pi_version ?? "?"}`} />
            <TelemetryCell
              label="Heartbeat"
              value={tel?.last_activity_at ? formatAge(tel.last_activity_at, nowMs) : "—"}
              accent={tel?.last_activity_at ? "text-[var(--color-cyan)]" : undefined}
            />
          </div>

          {/* High-Level Execution Trace Counters */}
          <div className="grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-3 lg:grid-cols-6">
            <TelemetryCell label="Turns" value={String(tel?.turns_total ?? 0)} />
            <TelemetryCell
              label="Tokens"
              value={
                tel?.total_tokens
                  ? `${tel.total_tokens.toLocaleString()}${ctxPct !== null ? ` (${ctxPct}%)` : ""}`
                  : "0"
              }
            />
            <TelemetryCell
              label="In / Out"
              value={`${(tel?.input_tokens ?? 0).toLocaleString()} / ${(tel?.output_tokens ?? 0).toLocaleString()}`}
            />
            <TelemetryCell
              label="Tool Calls"
              value={`${tel?.tool_calls_total ?? 0}${tel?.tool_calls_failed ? ` (${tel.tool_calls_failed} err)` : ""}`}
              accent={tel?.tool_calls_failed ? "text-[var(--color-amber)]" : undefined}
            />
            <TelemetryCell
              label="Watchdog Restarts"
              value={String(tel?.restarts ?? 0)}
              accent={tel?.restarts ? "text-[var(--color-amber)]" : undefined}
            />
            <TelemetryCell
              label={
                activeRepo.current_agent_invocation && activeRepo.current_agent_invocation.prompt_size > 0
                  ? "Prompt Scroll"
                  : "Est. Cost"
              }
              value={
                activeRepo.current_agent_invocation && activeRepo.current_agent_invocation.prompt_size > 0
                  ? `${activeRepo.current_agent_invocation.prompt_size.toLocaleString()} ch`
                  : tel?.cost_usd !== null && tel?.cost_usd !== undefined
                    ? `$${tel.cost_usd.toFixed(4)}`
                    : "$0.00"
              }
            />
          </div>

          {/* Per-Tool Breakdown Pills */}
          {toolBreakdownEntries.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 border-t border-[var(--color-border-subtle)] pt-3">
              <span className="font-display text-[11px] tracking-wider text-[var(--color-text-subtle)] uppercase">
                Tools:
              </span>
              {toolBreakdownEntries.map(([toolName, stats]) => (
                <span
                  key={toolName}
                  className={`border px-2 py-0.5 font-mono text-xs ${
                    stats.failed > 0
                      ? "border-[var(--color-amber)]/50 bg-[var(--color-amber)]/10 text-[var(--color-amber)]"
                      : "border-[var(--color-border)] bg-[var(--color-bg)] text-[var(--color-text)]"
                  }`}
                >
                  {toolName} ×{stats.count}
                  {stats.failed > 0 ? ` (${stats.failed} err)` : ""}
                </span>
              ))}
            </div>
          )}

          {/* High-Level Execution Trace Timeline */}
          {tel && tel.recent_tools.length > 0 && (
            <div className="space-y-1.5 border-t border-[var(--color-border-subtle)] pt-3">
              <div className="flex items-center justify-between">
                <span className="font-display text-[11px] tracking-wider text-[var(--color-text-subtle)] uppercase">
                  High-Level Execution Trace ({tel.recent_tools.length} recent events)
                </span>
                {tel.worktree_path && (
                  <span
                    className="font-mono text-[11px] text-[var(--color-text-subtle)]"
                    title={tel.worktree_path}
                  >
                    worktree: {shortWorktree(tel.worktree_path)}
                  </span>
                )}
              </div>
              <div className="max-h-48 space-y-1 overflow-y-auto border border-[var(--color-border-subtle)] bg-[var(--color-bg)]/70 p-2.5">
                {[...tel.recent_tools].reverse().map((entry, idx) => (
                  <div key={`${entry.timestamp}-${idx}`} className="flex items-center justify-between gap-3 font-mono text-xs">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 text-[var(--color-text-subtle)]">{formatClock(entry.timestamp)}</span>
                      <span
                        className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] ${
                          entry.action === "watchdog_restart" || entry.success === false
                            ? "border-[var(--color-red)]/45 bg-[var(--color-red)]/10 text-[var(--color-red)]"
                            : entry.action === "turn_started" || entry.action === "assistant_turn"
                              ? "border-[var(--color-cyan)]/45 bg-[var(--color-cyan)]/10 text-[var(--color-cyan)]"
                              : "border-[var(--color-primary)]/40 bg-[var(--color-primary)]/10 text-[var(--color-primary-bright)]"
                        }`}
                      >
                        {entry.tool}
                      </span>
                      <span className="truncate text-[var(--color-text-muted)]">
                        {entry.detail ?? entry.action}
                      </span>
                    </div>
                    <span className="shrink-0 text-[11px] text-[var(--color-text-subtle)]">
                      {entry.success === true ? "✓" : entry.success === false ? "✗" : "…"}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </OrnateFrame>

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

function TelemetryCell({
  label,
  value,
  accent = "text-[var(--color-text)]",
}: {
  label: string;
  value: string;
  accent?: string;
}) {
  return (
    <div className="border border-[var(--color-border-subtle)] bg-[var(--color-bg)]/60 p-2.5">
      <div className="font-display text-[10px] tracking-wider text-[var(--color-text-subtle)] uppercase">
        {label}
      </div>
      <div className={`mt-1 truncate font-mono text-xs font-semibold ${accent}`} title={value}>
        {value}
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
