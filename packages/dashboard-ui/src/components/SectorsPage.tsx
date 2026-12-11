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
  const fleetOutstanding = enabledRepos.reduce(
    (sum, r) => sum + r.pr_queue.for_review.length + r.pr_queue.for_landing.length + r.pr_queue.untagged.length,
    0,
  );
  const fleetReview = enabledRepos.reduce((sum, r) => sum + r.pr_queue.for_review.length, 0);
  const fleetLanding = enabledRepos.reduce((sum, r) => sum + r.pr_queue.for_landing.length, 0);
  const fleetUntagged = enabledRepos.reduce((sum, r) => sum + r.pr_queue.untagged.length, 0);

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
      subtitle={`${fleetOutstanding} outstanding PRs across ${enabledRepos.length} vaults — ${fleetReview} for-review · ${fleetLanding} for-landing · ${fleetUntagged} untagged`}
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
            const reviewCount = repo.pr_queue.for_review.length;
            const landingCount = repo.pr_queue.for_landing.length;
            const untaggedCount = repo.pr_queue.untagged.length;
            const queued = reviewCount + landingCount;
            const outstanding = queued + untaggedCount;
            const failingCi = repo.repo_state_summary?.failing_ci ?? 0;
            return (
              <button
                key={repo.name}
                type="button"
                onClick={() => onSelectRepo(repo.name)}
                className={`sanctum-relic flex flex-col gap-2.5 p-3.5 text-left ${sectorTileClasses(repo)}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="break-all font-mono text-xs font-semibold text-[var(--color-text)]">
                    {repo.name}
                  </span>
                  <span
                    className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[11px] font-semibold ${
                      outstanding > 0
                        ? "border-[var(--color-primary)]/45 bg-[var(--color-primary)]/10 text-[var(--color-primary-bright)]"
                        : "border-[var(--color-border-subtle)] text-[var(--color-text-subtle)]"
                    }`}
                  >
                    {outstanding} {outstanding === 1 ? "PR" : "PRs"}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <StatusBadge statusKey={repo.status_key} />
                  <span className="font-mono text-xs text-[var(--color-text-subtle)]">
                    {formatAge(repo.last_update, nowMs)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-[var(--color-text-muted)]">
                  <span className={reviewCount > 0 ? "text-[var(--color-primary-bright)]" : ""}>R:{reviewCount}</span>
                  <span className={landingCount > 0 ? "text-[var(--color-cyan)]" : ""}>L:{landingCount}</span>
                  <span>U:{untaggedCount}</span>
                  {failingCi > 0 && <span className="text-[var(--color-red)]">CI✗:{failingCi}</span>}
                </div>
                <div className="truncate border-t border-[var(--color-border-subtle)] pt-2 font-mono text-xs text-[var(--color-text-muted)]">
                  {repo.processing_pr
                    ? `PR #${repo.processing_pr.number} · ${repo.processing_pr.mode}`
                    : queued > 0
                      ? `Queued: ${reviewCount} review / ${landingCount} landing`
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
