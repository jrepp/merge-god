import { useState } from "react";
import type { RepoSnapshot } from "../types";
import { formatAge, formatClock, formatElapsed } from "../lib/format";
import { OrnateFrame } from "./SacredSigil";
import { StatusMark } from "./StatusBadge";
import { LabelPill } from "./LabelPill";
import { DeliveryBoard } from "./DeliveryBoard";

interface AgentActivityViewProps {
  repos: RepoSnapshot[];
  live?: boolean;
  selectedRepoName: string | null;
  nowMs: number;
  onSelectRepo: (name: string) => void;
  onRestartRepo?: (name: string) => Promise<void>;
}

export function AgentActivityView({
  repos,
  live = true,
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
      <OrnateFrame title="Agents">
        <p className="py-8 text-center text-sm text-[var(--color-text-subtle)]">
          No repositories enabled.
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
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {enabledRepos.map((repo) => {
          const active = repo.name === activeRepo.name;
          return (
            <button
              key={repo.name}
              type="button"
              aria-pressed={active}
              title={repo.name}
              onClick={() => {
                onSelectRepo(repo.name);
                setExpandedIndex(null);
              }}
              className={`sanctum-btn shrink-0 px-3 py-1 text-xs ${active ? "sanctum-btn-gold" : ""}`}
            >
              {repo.agent_running && <span role="img" aria-label="Active"><StatusMark statusKey="processing" /></span>}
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

      <DeliveryBoard repos={[activeRepo]} nowMs={nowMs} live={live} onInspect={() => document.getElementById("agent-runtime")?.scrollIntoView()} />
      <div id="agent-runtime" />
      {/* Provider & Model Runtime + Active Session */}
      <OrnateFrame
        title={
          activeRepo.current_agent_invocation
            ? `Agent working on PR #${activeRepo.current_agent_invocation.pr_number ?? "N/A"}`
            : activeRepo.processing_pr
              ? `Processing — PR #${activeRepo.processing_pr.number}`
              : `${activeRepo.name} — Agent activity`
        }
        subtitle={
          activeRepo.current_agent_invocation
            ? `Mode: ${activeRepo.current_agent_invocation.mode} · Started ${formatClock(activeRepo.current_agent_invocation.timestamp)} · ${activeRepo.current_action ?? "Running"}`
            : activeRepo.current_action ?? "Waiting for the next PR"
        }
        right={
          <div className="flex flex-wrap items-center gap-3">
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
                className="sanctum-btn sanctum-btn-gold px-3 py-1 text-xs"
              >
                {restarting ? "Restarting…" : "Restart run"}
              </button>
            )}
          </div>
        }
      >
        <div className="space-y-4">
          {/* Provider & Model Runtime Grid */}
          <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3 lg:grid-cols-6">
            <TelemetryCell label="Provider" value={tel?.provider ?? "—"} accent="text-[var(--color-primary-bright)]" />
            <TelemetryCell
              label="Model"
              value={tel?.model_name ? `${tel.model_name} (${tel.model ?? ""})` : tel?.model ?? "—"}
            />
            <TelemetryCell label="API protocol" value={tel?.api ?? "—"} />
            <TelemetryCell
              label="Context window"
              value={tel?.context_window ? `${Math.round(tel.context_window / 1024)}k` : "—"}
            />
            <TelemetryCell label="Reasoning / pi" value={`${tel?.thinking_level ?? "—"} · v${tel?.pi_version ?? "?"}`} />
            <TelemetryCell
              label="Last activity"
              value={tel?.last_activity_at ? formatAge(tel.last_activity_at, nowMs) : "—"}
              accent={tel?.last_activity_at ? "text-[var(--color-cyan)]" : undefined}
            />
          </div>

          {/* High-Level Execution Trace Counters */}
          <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3 lg:grid-cols-6">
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
              label="Tool calls"
              value={`${tel?.tool_calls_total ?? 0}${tel?.tool_calls_failed ? ` (${tel.tool_calls_failed} err)` : ""}`}
              accent={tel?.tool_calls_failed ? "text-[var(--color-amber)]" : undefined}
            />
            <TelemetryCell
              label="Automatic restarts"
              value={String(tel?.restarts ?? 0)}
              accent={tel?.restarts ? "text-[var(--color-amber)]" : undefined}
            />
            <TelemetryCell
              label={
                activeRepo.current_agent_invocation && activeRepo.current_agent_invocation.prompt_size > 0
                  ? "Prompt length"
                  : "Estimated cost"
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
              <span className="text-sm text-[var(--color-text-subtle)]">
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
            <div className="space-y-2 border-t border-[var(--color-border-subtle)] pt-3">
              <div className="flex items-center justify-between">
                <span className="text-sm text-[var(--color-text-subtle)]">
                  Tool activity ({tel.recent_tools.length} recent events)
                </span>
                {tel.worktree_path && (
                  <span
                    className="font-mono text-xs text-[var(--color-text-subtle)]"
                    title={tel.worktree_path}
                  >
                    worktree: {shortWorktree(tel.worktree_path)}
                  </span>
                )}
              </div>
              <div className="max-h-48 space-y-1 overflow-y-auto border border-[var(--color-border-subtle)] bg-[var(--color-bg)]/70 p-3">
                {[...tel.recent_tools].reverse().map((entry, idx) => (
                  <div key={`${entry.timestamp}-${idx}`} className="flex items-center justify-between gap-3 font-mono text-xs">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 text-[var(--color-text-subtle)]">{formatClock(entry.timestamp)}</span>
                      <span
                        className={`shrink-0 rounded border px-2 py-0.5 text-xs ${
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
                    <span className="shrink-0 text-xs text-[var(--color-text-subtle)]">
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
        <MetricBox label="Runs" value={String(total)} />
        <MetricBox label="Reported passes · not merges" value={String(successes)} accent="text-[var(--color-primary-bright)]" />
        <MetricBox label="Failed" value={String(failures)} accent="text-[var(--color-red)]" />
        <MetricBox label="Average duration" value={avgDuration !== null ? `${avgDuration}s` : "—"} />
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <OrnateFrame title={`Observations (${observations.length})`}>
          {observations.length === 0 ? (
            <p className="py-8 text-center text-sm text-[var(--color-text-subtle)]">
              No observations yet.
            </p>
          ) : (
            <ul className="max-h-[28rem] space-y-3 overflow-y-auto">
              {observations.map((obs, idx) => (
                <li
                  key={`${obs.timestamp}-${idx}`}
                  className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-bg)]/70 p-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="border border-[var(--color-primary)]/40 bg-[var(--color-primary)]/10 px-2 py-0.5 font-mono text-xs text-[var(--color-primary-bright)]">
                      {obs.category}
                    </span>
                    <span className="font-mono text-xs text-[var(--color-text-subtle)]">
                      {formatClock(obs.timestamp)}
                    </span>
                  </div>
                  <p className="mt-2 font-medium text-[var(--color-text)]">{obs.summary}</p>
                  {obs.detail && <p className="mt-1 text-[var(--color-text-muted)]">{obs.detail}</p>}
                  {obs.needs.length > 0 && (
                    <p className="mt-1 text-[var(--color-amber)]">Needs: {obs.needs.join(", ")}</p>
                  )}
                  <div className="mt-2 flex flex-wrap gap-3 font-mono text-xs text-[var(--color-text-subtle)]">
                    <span>signals: {obs.signal_refs.length}</span>
                    <span>sources: {obs.grounding_refs.length}</span>
                    {obs.confidence !== null && <span>self-reported confidence: {obs.confidence} (uncalibrated)</span>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </OrnateFrame>

        <OrnateFrame title={`Run history (${history.length})`}>
          {history.length === 0 ? (
            <p className="py-8 text-center text-sm text-[var(--color-text-subtle)]">
              No runs recorded yet.
            </p>
          ) : (
            <ul className="max-h-[28rem] space-y-2 overflow-y-auto">
              {history.map((inv, idx) => {
                const expanded = expandedIndex === idx;
                return (
                  <li
                    key={`${inv.timestamp}-${idx}`}
                    className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-bg)]/70 text-xs"
                  >
                    <button
                      type="button"
                      aria-expanded={expanded}
                      onClick={() => setExpandedIndex(expanded ? null : idx)}
                      className="flex w-full flex-wrap items-center justify-between gap-2 p-3 text-left transition hover:bg-[var(--color-surface-2)]/60"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={inv.success === true ? "text-[var(--color-green)]" : inv.success === false ? "text-[var(--color-red)]" : "text-[var(--color-text-muted)]"}>
                          {inv.success === true ? "Run reported pass" : inv.success === false ? "Failed" : "Pending"}
                        </span>
                        <span className="font-mono font-semibold text-[var(--color-text)]">
                          PR #{inv.pr_number ?? "N/A"}
                        </span>
                        <LabelPill label={inv.mode} compact />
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
                            <pre className="max-h-40 overflow-auto border border-[var(--color-red)]/35 bg-[var(--color-danger-surface)] p-2 text-[var(--color-red)]">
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
    <div className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-bg)]/60 p-3">
      <div className="text-sm text-[var(--color-text-subtle)]">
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
    <div className="sanctum-panel p-4">
      <div className="text-xs text-[var(--color-text-muted)]">
        {label}
      </div>
      <div className={`mt-1 text-2xl font-bold ${accent}`}>{value}</div>
    </div>
  );
}
