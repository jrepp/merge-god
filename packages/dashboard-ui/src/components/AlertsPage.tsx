import { useMemo, useState } from "react";
import type { NotificationEntry } from "../types";
import { OrnateFrame } from "./SacredSigil";

interface AlertsPageProps {
  notifications: NotificationEntry[];
  nowMs: number;
  onSelectRepo: (repoName: string) => void;
}

type PriorityFilter = "all" | "problems" | "default" | "low";

export function isProblemPriority(priority: string): boolean {
  const p = priority.toLowerCase();
  return p === "high" || p === "urgent" || p === "max";
}

function formatAge(iso: string, nowMs: number): string {
  const ms = nowMs - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "just now";
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hrs = Math.floor(min / 60);
  if (hrs < 24) return `${hrs}h ${min % 60}m ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function priorityStyle(priority: string): string {
  const p = priority.toLowerCase();
  if (p === "urgent" || p === "max" || p === "high") {
    return "border-[var(--color-red)]/60 bg-[var(--color-red)]/14 text-[var(--color-red)]";
  }
  if (p === "low" || p === "min") {
    return "border-[var(--color-border)] bg-[var(--color-bg)] text-[var(--color-text-muted)]";
  }
  return "border-[var(--color-primary)]/45 bg-[var(--color-primary)]/12 text-[var(--color-primary-bright)]";
}

export function AlertsPage({ notifications, nowMs, onSelectRepo }: AlertsPageProps) {
  const [priorityFilter, setPriorityFilter] = useState<PriorityFilter>("all");
  const [repoFilter, setRepoFilter] = useState<string>("all");
  const [query, setQuery] = useState("");

  const repos = useMemo(() => {
    const set = new Set<string>();
    for (const n of notifications) {
      if (n.repo_name) set.add(n.repo_name);
    }
    return [...set].sort();
  }, [notifications]);

  const problemCount = useMemo(
    () => notifications.filter((n) => isProblemPriority(n.priority)).length,
    [notifications],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return notifications.filter((n) => {
      if (priorityFilter === "problems" && !isProblemPriority(n.priority)) return false;
      if (priorityFilter === "default" && n.priority.toLowerCase() !== "default") return false;
      if (priorityFilter === "low" && n.priority.toLowerCase() !== "low" && n.priority.toLowerCase() !== "min") {
        return false;
      }
      if (repoFilter !== "all" && n.repo_name !== repoFilter) return false;
      if (q) {
        const hay = `${n.title ?? ""} ${n.message} ${n.repo_name ?? ""} ${n.tags.join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [notifications, priorityFilter, repoFilter, query]);

  return (
    <div className="space-y-5">
      <OrnateFrame
        title="Heralds & Alerts"
        subtitle="In-app mirror of all ntfy notifications emitted by merge-god workers — persisted across restarts"
        variant={problemCount > 0 ? "crimson" : "default"}
        right={
          <div className="flex items-center gap-3 font-mono text-xs">
            <span className="text-[var(--color-text-muted)]">
              TOTAL <strong className="text-[var(--color-primary-bright)]">{notifications.length}</strong>
            </span>
            <span className="text-[var(--color-border)]">◆</span>
            <span className={problemCount > 0 ? "text-[var(--color-red)]" : "text-[var(--color-text-muted)]"}>
              PROBLEMS <strong>{problemCount}</strong>
            </span>
          </div>
        }
      >
        {/* Filter bar */}
        <div className="mb-4 flex flex-wrap items-center gap-2 border-b border-[var(--color-border)] pb-3">
          {(
            [
              ["all", `All (${notifications.length})`],
              ["problems", `Problems (${problemCount})`],
              ["default", "Default"],
              ["low", "Low"],
            ] as [PriorityFilter, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setPriorityFilter(id)}
              className={`border px-2.5 py-1 font-mono text-xs uppercase transition ${
                priorityFilter === id
                  ? id === "problems"
                    ? "border-[var(--color-red)] bg-[var(--color-red)]/18 text-[var(--color-red)]"
                    : "border-[var(--color-primary)] bg-[var(--color-primary)]/16 text-[var(--color-primary-bright)]"
                  : "border-[var(--color-border)] bg-[var(--color-bg)] text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
              }`}
            >
              {label}
            </button>
          ))}

          {repos.length > 0 && (
            <select
              value={repoFilter}
              onChange={(e) => setRepoFilter(e.target.value)}
              aria-label="Filter notifications by repository"
              className="border border-[var(--color-border)] bg-[var(--color-bg)] px-2.5 py-1 font-mono text-xs text-[var(--color-text)]"
            >
              <option value="all">All vaults ({repos.length})</option>
              {repos.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          )}

          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search title, error, or tag..."
            className="ml-auto min-w-[210px] border border-[var(--color-border)] bg-[var(--color-bg)] px-2.5 py-1 font-mono text-xs text-[var(--color-text)] placeholder:text-[var(--color-text-subtle)]"
          />
        </div>

        {/* Feed */}
        {filtered.length === 0 ? (
          <div className="py-10 text-center font-mono text-xs text-[var(--color-text-muted)]">
            {notifications.length === 0
              ? "No notifications recorded yet. Alerts emitted to ntfy will appear here in real time."
              : "No notifications match the current filters."}
          </div>
        ) : (
          <div className="space-y-2.5">
            {filtered.map((n) => {
              const problem = isProblemPriority(n.priority);
              return (
                <article
                  key={`${n.id}-${n.created_at}`}
                  className={`border p-3.5 transition ${
                    problem
                      ? "border-[var(--color-red)]/45 bg-[var(--color-red)]/[0.05]"
                      : "border-[var(--color-border)] bg-[var(--color-bg)]/70"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`border px-1.5 py-0.5 font-mono text-[10px] font-semibold tracking-wider uppercase ${priorityStyle(n.priority)}`}
                      >
                        {n.priority}
                      </span>
                      <h3 className="font-display text-sm font-semibold text-[var(--color-text)]">
                        {n.title || "Notification"}
                      </h3>
                      {n.repo_name && (
                        <button
                          type="button"
                          onClick={() => onSelectRepo(n.repo_name!)}
                          className="border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-2 py-0.5 font-mono text-[11px] text-[var(--color-primary-bright)] hover:border-[var(--color-primary)]"
                        >
                          {n.repo_name}
                        </button>
                      )}
                      {n.pr_number !== null && (
                        <span className="border border-[var(--color-cyan)]/40 bg-[var(--color-cyan)]/10 px-1.5 py-0.5 font-mono text-[11px] text-[var(--color-cyan)]">
                          PR #{n.pr_number}
                        </span>
                      )}
                      {n.issue_number !== null && (
                        <span className="border border-[var(--color-amber)]/40 bg-[var(--color-amber)]/10 px-1.5 py-0.5 font-mono text-[11px] text-[var(--color-amber)]">
                          Issue #{n.issue_number}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2 font-mono text-[11px] text-[var(--color-text-subtle)]">
                      <span
                        className={
                          n.delivered
                            ? "text-[var(--color-green)]"
                            : n.error_message
                              ? "text-[var(--color-red)]"
                              : "text-[var(--color-text-muted)]"
                        }
                        title={n.error_message ?? (n.delivered ? "Delivered to ntfy" : "Not delivered to ntfy")}
                      >
                        {n.channel} {n.delivered ? "✓" : n.error_message ? "✗" : "·"}
                      </span>
                      <span title={n.created_at}>{formatAge(n.created_at, nowMs)}</span>
                    </div>
                  </div>

                  <p className="mt-2 whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-[var(--color-text-muted)]">
                    {n.message}
                  </p>

                  {(n.tags.length > 0 || n.error_message) && (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {n.tags.map((tag) => (
                        <span
                          key={tag}
                          className="border border-[var(--color-border)]/70 bg-[var(--color-bg-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--color-text-subtle)]"
                        >
                          #{tag}
                        </span>
                      ))}
                      {n.error_message && (
                        <span className="font-mono text-[10px] text-[var(--color-red)]">
                          ntfy error: {n.error_message}
                        </span>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </OrnateFrame>
    </div>
  );
}
