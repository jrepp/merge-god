import { useState } from "react";
import type { RepoSnapshot } from "../types";
import { formatAge } from "../lib/format";
import { OrnateFrame } from "./SacredSigil";
import { sectorTileClasses, StatusBadge } from "./StatusBadge";

type SectorFilter = "all" | "faulted" | "active" | "queued" | "idle";

interface SectorsPageProps {
  repos: RepoSnapshot[];
  nowMs: number;
  onSelectRepo: (repoName: string) => void;
}

export function SectorsPage({ repos, nowMs, onSelectRepo }: SectorsPageProps) {
  const [filter, setFilter] = useState<SectorFilter>("all");
  const [query, setQuery] = useState("");
  const enabledRepos = repos.filter((r) => r.enabled);

  const filtered = enabledRepos.filter((repo) => {
    if (query.trim() && !repo.name.toLowerCase().includes(query.trim().toLowerCase())) return false;
    const queued = repo.pr_queue.for_review.length + repo.pr_queue.for_landing.length;
    if (filter === "faulted") return repo.is_problem || Boolean(repo.state_load_error);
    if (filter === "active") return ["processing", "scanning", "starting"].includes(repo.status_key) || repo.agent_running;
    if (filter === "queued") return queued > 0;
    if (filter === "idle") return repo.status_key === "idle" && !repo.is_problem && queued === 0;
    return true;
  });

  return (
    <OrnateFrame
      title={`Repository Sectors (${filtered.length}/${enabledRepos.length})`}
      subtitle="Filter vaults by health or activity — click any vault to inspect queues and logs"
      right={
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center border border-[var(--color-border)] bg-[var(--color-bg)] p-0.5">
            {(["all", "faulted", "active", "queued", "idle"] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFilter(f)}
                className={`px-2.5 py-1 font-display text-xs font-semibold tracking-wider uppercase transition ${
                  filter === f
                    ? "bg-[var(--color-surface-2)] text-[var(--color-primary-bright)]"
                    : "text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
                }`}
              >
                {f}
              </button>
            ))}
          </div>
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search vaults..."
            className="border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-1 font-mono text-xs text-[var(--color-text)] placeholder:text-[var(--color-text-subtle)] focus:border-[var(--color-primary)] focus:outline-none"
          />
        </div>
      }
    >
      {filtered.length === 0 ? (
        <p className="py-12 text-center font-display text-xs tracking-widest text-[var(--color-text-subtle)] uppercase">
          No vaults match this filter
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {filtered.map((repo) => {
            const queued = repo.pr_queue.for_review.length + repo.pr_queue.for_landing.length;
            return (
              <button
                key={repo.name}
                type="button"
                onClick={() => onSelectRepo(repo.name)}
                className={`sanctum-relic flex flex-col gap-2.5 p-3.5 text-left ${sectorTileClasses(repo)}`}
              >
                <span className="break-all font-mono text-xs font-semibold text-[var(--color-text)]">
                  {repo.name}
                </span>
                <div className="flex items-center justify-between gap-2">
                  <StatusBadge statusKey={repo.status_key} />
                  <span className="font-mono text-xs text-[var(--color-text-subtle)]">
                    {formatAge(repo.last_update, nowMs)}
                  </span>
                </div>
                <div className="truncate border-t border-[var(--color-border-subtle)] pt-2 font-mono text-xs text-[var(--color-text-muted)]">
                  {repo.processing_pr
                    ? `PR #${repo.processing_pr.number} · ${repo.processing_pr.mode}`
                    : queued > 0
                      ? `Queue: R:${repo.pr_queue.for_review.length} / L:${repo.pr_queue.for_landing.length}`
                      : repo.state_load_error
                        ? repo.state_load_error
                        : repo.current_action ?? "Awaiting tribute"}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </OrnateFrame>
  );
}
