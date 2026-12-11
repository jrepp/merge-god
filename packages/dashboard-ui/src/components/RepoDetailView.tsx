import { useState } from "react";
import type { PrQueueDisplayInfo, RepoSnapshot } from "../types";
import { formatAge, formatElapsed } from "../lib/format";
import { OrnateFrame } from "./SacredSigil";
import { StatusBadge } from "./StatusBadge";

interface RepoDetailViewProps {
  repos: RepoSnapshot[];
  selectedRepoName: string | null;
  nowMs: number;
  onSelectRepo: (name: string) => void;
  onRefreshRepo: (name: string) => Promise<void>;
  onStartRepo: (name: string) => Promise<void>;
  onStopRepo: (name: string) => Promise<void>;
  onRestartRepo?: (name: string) => Promise<void>;
}

export function RepoDetailView({
  repos,
  selectedRepoName,
  nowMs,
  onSelectRepo,
  onRefreshRepo,
  onStartRepo,
  onStopRepo,
  onRestartRepo,
}: RepoDetailViewProps) {
  const [logFilter, setLogFilter] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const activeRepo =
    repos.find((r) => r.name === selectedRepoName) ?? repos.find((r) => r.enabled) ?? repos[0] ?? null;

  if (!activeRepo) {
    return (
      <OrnateFrame title="Vaults">
        <p className="py-8 text-center font-display text-xs tracking-widest text-[var(--color-text-subtle)] uppercase">
          No vaults configured.
        </p>
      </OrnateFrame>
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
  const allOpenPrs = [
    ...activeRepo.pr_queue.for_review,
    ...activeRepo.pr_queue.for_landing,
    ...activeRepo.pr_queue.untagged,
  ];
  const totalOutstanding = allOpenPrs.length;
  const ciFailingPrs = allOpenPrs.filter((p) => p.ci_failing).length;
  const blockedPrs = allOpenPrs.filter((p) => p.state_label === "merge:blocked").length;
  const readyPrs = allOpenPrs.filter((p) => p.state_label === "merge:ready").length;
  const activeCount = activeRepo.processing_pr ? 1 : 0;

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Sidebar Vault Selector */}
      <OrnateFrame title={`Vaults (${repos.length})`} className="lg:col-span-3">
        <ul className="space-y-1.5">
          {repos.map((repo) => {
            const selected = repo.name === activeRepo.name;
            const queued = repo.pr_queue.for_review.length + repo.pr_queue.for_landing.length;
            const totalPrs = queued + repo.pr_queue.untagged.length;
            return (
              <li key={repo.name}>
                <button
                  type="button"
                  onClick={() => onSelectRepo(repo.name)}
                  className={`flex w-full items-center justify-between gap-2 border px-3 py-2 text-left text-xs transition ${
                    selected
                      ? "border-[var(--color-primary)] bg-[var(--color-surface-2)] text-[var(--color-primary-bright)]"
                      : "border-[var(--color-border-subtle)] bg-[var(--color-bg)]/60 text-[var(--color-text-muted)] hover:border-[var(--color-border)] hover:text-[var(--color-text)]"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="truncate font-mono font-medium">{repo.name}</div>
                    <div className="text-xs text-[var(--color-text-subtle)]">
                      {totalPrs} PRs{queued > 0 ? ` · ${queued} queued` : ""}
                    </div>
                  </div>
                  <StatusBadge statusKey={repo.status_key} />
                </button>
              </li>
            );
          })}
        </ul>
      </OrnateFrame>

      {/* Main Vault Sanctum */}
      <div className="space-y-5 lg:col-span-9">
        <OrnateFrame
          title={activeRepo.name}
          subtitle={activeRepo.path}
          variant={activeRepo.is_problem ? "crimson" : "default"}
          right={
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge statusKey={activeRepo.status_key} label={activeRepo.status} />
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void runAction("refresh", () => onRefreshRepo(activeRepo.name))}
                className="sanctum-btn px-3 py-1.5 text-xs"
              >
                ↻ Refresh
              </button>
              {onRestartRepo && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void runAction("restart", () => onRestartRepo(activeRepo.name))}
                  className="sanctum-btn sanctum-btn-gold px-3 py-1.5 text-xs"
                >
                  {busyAction === "restart" ? "Re-firing..." : "⟳ Re-fire"}
                </button>
              )}
              {activeRepo.status_key === "stopped" || activeRepo.status_key === "crashed" ? (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void runAction("start", () => onStartRepo(activeRepo.name))}
                  className="sanctum-btn sanctum-btn-gold px-3 py-1.5 text-xs"
                >
                  ▶ Awaken
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void runAction("stop", () => onStopRepo(activeRepo.name))}
                  className="sanctum-btn border-[var(--color-red)]/45 px-3 py-1.5 text-xs text-[var(--color-red)]"
                >
                  ■ Halt
                </button>
              )}
            </div>
          }
        >
          <div className="grid grid-cols-2 gap-4 text-xs sm:grid-cols-4">
            <StatItem
              label="Processed"
              value={`${activeRepo.stats.prs_processed} (${activeRepo.stats.successes}✓ / ${activeRepo.stats.failures}✗)`}
            />
            <StatItem label="Cycle" value={String(activeRepo.stats.iteration)} />
            <StatItem label="Last Omen" value={formatAge(activeRepo.last_update, nowMs)} />
            <StatItem label="Current Rite" value={activeRepo.current_action ?? "Still"} />
          </div>
        </OrnateFrame>

        {activeRepo.processing_pr && (
          <OrnateFrame
            title={`Active Ritual — PR #${activeRepo.processing_pr.number}`}
            subtitle={`${activeRepo.processing_pr.head_branch} → ${activeRepo.processing_pr.base_branch}`}
            right={
              <span className="font-mono text-xs text-[var(--color-primary-bright)]">
                {activeRepo.processing_pr.mode} · {formatElapsed(activeRepo.processing_pr.started_at, nowMs)}
              </span>
            }
          >
            <p className="text-sm text-[var(--color-text)]">{activeRepo.processing_pr.title}</p>
          </OrnateFrame>
        )}

        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          <OrnateFrame title="Branch & CI Wards">
            {activeRepo.state_loading ? (
              <p className="font-mono text-xs text-[var(--color-primary-bright)]">Reading branch wards...</p>
            ) : activeRepo.state_load_error ? (
              <p className="font-mono text-xs text-[var(--color-red)]">☠ {activeRepo.state_load_error}</p>
            ) : activeRepo.repo_state_summary ? (
              <div className="space-y-2 text-xs">
                <div className="flex justify-between">
                  <span className="text-[var(--color-text-muted)]">Branches</span>
                  <span className="font-mono text-[var(--color-text)]">
                    {activeRepo.repo_state_summary.total_branches} ({activeRepo.repo_state_summary.branches_with_prs} with PRs)
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--color-text-muted)]">Sync Debt</span>
                  <span
                    className={`font-mono ${
                      activeRepo.repo_state_summary.branches_needing_sync > 0
                        ? "text-[var(--color-amber)]"
                        : "text-[var(--color-primary-bright)]"
                    }`}
                  >
                    {activeRepo.repo_state_summary.branches_needing_sync}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--color-text-muted)]">Failing CI</span>
                  <span
                    className={`font-mono ${
                      activeRepo.repo_state_summary.failing_ci > 0
                        ? "text-[var(--color-red)]"
                        : "text-[var(--color-primary-bright)]"
                    }`}
                  >
                    {activeRepo.repo_state_summary.failing_ci}
                  </span>
                </div>
                {activeRepo.repo_state_summary.failing_ci_branches.length > 0 && (
                  <p className="pt-1 font-mono text-xs text-[var(--color-red)]">
                    Failing: {activeRepo.repo_state_summary.failing_ci_branches.join(", ")}
                  </p>
                )}
                {activeRepo.repo_state_summary.out_of_sync_branches.length > 0 && (
                  <p className="pt-1 font-mono text-xs text-[var(--color-amber)]">
                    Out of sync:{" "}
                    {activeRepo.repo_state_summary.out_of_sync_branches
                      .map((b) => `${b.branch_name} (${b.needs_push ? "↑" : ""}${b.needs_pull ? "↓" : ""})`)
                      .join(", ")}
                  </p>
                )}
              </div>
            ) : (
              <p className="text-xs text-[var(--color-text-subtle)]">State not yet sealed.</p>
            )}
          </OrnateFrame>

          <OrnateFrame title="Durable Workflow Chronicle">
            {activeRepo.workflow_state_error ? (
              <p className="font-mono text-xs text-[var(--color-red)]">{activeRepo.workflow_state_error}</p>
            ) : activeRepo.workflow_snapshot ? (
              <div className="space-y-1.5 text-xs">
                <div className="flex justify-between">
                  <span className="text-[var(--color-text-muted)]">Run</span>
                  <span className="font-mono text-[var(--color-text)]">
                    {activeRepo.workflow_snapshot.workflow_label} ({activeRepo.workflow_snapshot.run_id.slice(0, 8)})
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--color-text-muted)]">Status / Phase</span>
                  <span className="text-[var(--color-primary-bright)]">
                    {activeRepo.workflow_snapshot.status_label} · {activeRepo.workflow_snapshot.phase_label}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--color-text-muted)]">Work / Blockers</span>
                  <span className="font-mono text-[var(--color-text)]">
                    {activeRepo.workflow_snapshot.work_item_count} items · {activeRepo.workflow_snapshot.blocker_count} blockers
                  </span>
                </div>
                {activeRepo.workflow_snapshot.current_work && (
                  <p className="truncate text-[var(--color-text-muted)]">
                    Current: {activeRepo.workflow_snapshot.current_work}
                  </p>
                )}
                {activeRepo.workflow_snapshot.next_action && (
                  <p className="text-[var(--color-primary)]">Next: {activeRepo.workflow_snapshot.next_action}</p>
                )}
              </div>
            ) : (
              <p className="text-xs text-[var(--color-text-subtle)]">No recorded workflow run yet.</p>
            )}
          </OrnateFrame>
        </div>

        <OrnateFrame
          title={`PR State Management (${totalOutstanding} outstanding)`}
          subtitle="Lifecycle distribution across active processing, review/landing queues, blocked/CI states, and untagged PRs"
        >
          <div className="space-y-3">
            {totalOutstanding > 0 && (
              <div className="flex h-2.5 w-full overflow-hidden border border-[var(--color-border)] bg-[var(--color-bg)]">
                {activeCount > 0 && (
                  <div
                    style={{ width: `${(activeCount / totalOutstanding) * 100}%` }}
                    className="bg-[var(--color-primary-bright)]"
                    title={`Active: ${activeCount}`}
                  />
                )}
                {forReview.length > 0 && (
                  <div
                    style={{ width: `${(forReview.length / totalOutstanding) * 100}%` }}
                    className="bg-[var(--color-primary)]"
                    title={`for-review: ${forReview.length}`}
                  />
                )}
                {forLanding.length > 0 && (
                  <div
                    style={{ width: `${(forLanding.length / totalOutstanding) * 100}%` }}
                    className="bg-[var(--color-cyan)]"
                    title={`for-landing: ${forLanding.length}`}
                  />
                )}
                {untagged.length > 0 && (
                  <div
                    style={{ width: `${(untagged.length / totalOutstanding) * 100}%` }}
                    className="bg-[var(--color-border)]"
                    title={`untagged: ${untagged.length}`}
                  />
                )}
              </div>
            )}
            <div className="grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-3 lg:grid-cols-6">
              <StatItem label="Outstanding" value={String(totalOutstanding)} />
              <StatItem label="Active Now" value={String(activeCount)} />
              <StatItem label="for-review" value={String(activeRepo.pr_queue.for_review.length)} />
              <StatItem label="for-landing" value={String(activeRepo.pr_queue.for_landing.length)} />
              <StatItem label="CI Failing" value={String(ciFailingPrs)} />
              <StatItem label="Blocked / Ready" value={`${blockedPrs} / ${readyPrs}`} />
            </div>
          </div>
        </OrnateFrame>

        <OrnateFrame title="Tribute Queues">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <QueueColumn title="for-review" accent="text-[var(--color-primary-bright)]" items={forReview} />
            <QueueColumn title="for-landing" accent="text-[var(--color-cyan)]" items={forLanding} />
            <QueueColumn title="untagged / skipped" accent="text-[var(--color-text-muted)]" items={untagged} />
          </div>
        </OrnateFrame>

        <OrnateFrame
          title={`Grimoire Logs (${filteredLogs.length})`}
          right={
            <input
              type="text"
              value={logFilter}
              onChange={(e) => setLogFilter(e.target.value)}
              placeholder="Filter inscriptions..."
              className="border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-1 font-mono text-xs text-[var(--color-text)] placeholder:text-[var(--color-text-subtle)] focus:border-[var(--color-primary)] focus:outline-none"
            />
          }
        >
          <div className="max-h-72 overflow-y-auto border border-[var(--color-border-subtle)] bg-[var(--color-bg)] p-3 font-mono text-xs leading-relaxed text-[var(--color-text-muted)]">
            {filteredLogs.length === 0 ? (
              <span className="text-[var(--color-text-subtle)]">No inscriptions recorded yet.</span>
            ) : (
              filteredLogs.map((line, i) => (
                <div key={`${i}-${line.slice(0, 16)}`} className="whitespace-pre-wrap break-words py-0.5">
                  {line}
                </div>
              ))
            )}
          </div>
        </OrnateFrame>
      </div>
    </div>
  );
}

function StatItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="border border-[var(--color-border-subtle)] bg-[var(--color-bg)]/60 p-2.5">
      <div className="font-display text-xs tracking-wider text-[var(--color-text-subtle)] uppercase">
        {label}
      </div>
      <div className="mt-1 truncate font-mono font-semibold text-[var(--color-text)]">{value}</div>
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
    <div className="border border-[var(--color-border-subtle)] bg-[var(--color-bg)]/60 p-3">
      <div className={`mb-2 flex items-center justify-between font-display text-xs font-bold tracking-wider uppercase ${accent}`}>
        <span>{title}</span>
        <span className="font-mono">{items.length}</span>
      </div>
      {items.length === 0 ? (
        <p className="text-xs text-[var(--color-text-subtle)]">Empty</p>
      ) : (
        <ul className="max-h-56 space-y-1.5 overflow-y-auto text-xs">
          {items.map((pr) => (
            <li key={pr.number} className="border border-[var(--color-border-subtle)] bg-[var(--color-surface)] p-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="font-mono font-semibold text-[var(--color-primary-bright)]">#{pr.number}</span>
                  {pr.state_label && (
                    <span className="border border-[var(--color-border)] px-1 py-0.5 font-mono text-[10px] text-[var(--color-text-muted)]">
                      {pr.state_label}
                    </span>
                  )}
                </div>
                {pr.ci_failing ? (
                  <span className="border border-[var(--color-red)]/50 bg-[var(--color-red)]/15 px-1.5 py-0.5 font-mono text-xs text-[var(--color-red)]">
                    CI fail
                  </span>
                ) : pr.ci_status ? (
                  <span className="font-mono text-xs text-[var(--color-text-subtle)]">{pr.ci_status}</span>
                ) : null}
              </div>
              <p className="mt-1 line-clamp-2 text-xs text-[var(--color-text-muted)]">{pr.title}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
