import type { PriorityWorkItem, SignalEntry } from "../types";
import { formatAge } from "../lib/format";
import { OrnateFrame } from "./SacredSigil";
import { StatusBadge } from "./StatusBadge";

interface LedgerPageProps {
  priorityWork: PriorityWorkItem[];
  recentSignals: SignalEntry[];
  nowMs: number;
  onSelectRepo: (repoName: string) => void;
}

export function LedgerPage({ priorityWork, recentSignals, nowMs, onSelectRepo }: LedgerPageProps) {
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      <OrnateFrame
        title="Queue by repository"
        subtitle="Approvals, errors, active runs and queue size determine priority."
        right={<span className="font-mono text-xs text-[var(--color-primary)]">{priorityWork.length} entries</span>}
        className="lg:col-span-8"
      >
        <QueueTable priorityWork={priorityWork} nowMs={nowMs} onSelectRepo={onSelectRepo} />
      </OrnateFrame>

      <OrnateFrame
        title="Recent activity"
        right={<span className="font-mono text-xs text-[var(--color-primary)]">{recentSignals.length} repositories</span>}
        className="lg:col-span-4"
      >
        {recentSignals.length === 0 ? (
          <p className="py-12 text-center text-sm text-[var(--color-text-subtle)]">
            Waiting for the first update.
          </p>
        ) : (
          <ul className="space-y-2">
            {recentSignals.map((sig) => (
              <li key={sig.repo_name}>
                <button
                  type="button"
                  onClick={() => onSelectRepo(sig.repo_name)}
                  className="sanctum-relic w-full p-3 text-left"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="flex items-center gap-2 font-mono font-semibold text-[var(--color-text)]">
                      {sig.is_problem && <span className="shrink-0 text-[var(--color-red)]">Error</span>}
                      {sig.repo_name}
                    </span>
                    <span className="whitespace-nowrap font-mono text-xs text-[var(--color-text-subtle)]">
                      {formatAge(sig.last_update, nowMs)}
                    </span>
                  </div>
                  <p className="mt-1 truncate font-mono text-xs text-[var(--color-text-muted)]">{sig.message}</p>
                </button>
              </li>
            ))}
          </ul>
        )}
      </OrnateFrame>
    </div>
  );
}

export function QueueTable({ priorityWork, nowMs, onSelectRepo }: Omit<LedgerPageProps, "recentSignals">) {
  return priorityWork.length === 0 ? (
    <p className="py-12 text-center text-sm text-[var(--color-text-subtle)]">
      No repositories in the queue.
    </p>
  ) : (
    <div className="@container">
      <table className="ledger block w-full text-left text-sm @2xl:table">
        <thead className="sr-only border-b @2xl:not-sr-only border-[var(--color-border)] font-display tracking-wide text-[var(--color-primary)]">
          <tr>
            <th className="pb-3 pr-3">Repository</th>
            <th className="pb-3 pr-3">State</th>
            <th className="pb-3 pr-3">Work</th>
            <th className="pb-3 pr-3">PR</th>
            <th className="pb-3 pr-3">Age</th>
            <th className="pb-3">Latest update</th>
          </tr>
        </thead>
        <tbody className="block @2xl:table-row-group divide-y divide-[var(--color-border-subtle)]">
          {priorityWork.map((item) => (
            <tr
              key={item.repo_name}
              onClick={() => onSelectRepo(item.repo_name)}
              data-problem={item.is_problem}
              className="grid cursor-pointer items-center gap-x-3 gap-y-2 py-3 transition @2xl:table-row hover:bg-[var(--color-surface-2)]/70"
            >
              <td className="col-span-2 min-w-0 @2xl:max-w-xs @2xl:py-3 @2xl:pr-3">
                <button type="button" className="text-left text-base font-semibold text-[var(--color-primary-bright)] hover:underline" onClick={(event) => {
                  event.stopPropagation();
                  onSelectRepo(item.repo_name);
                }}>
                  <RepositoryName name={item.repo_name} />
                </button>
              </td>
              <td className="whitespace-nowrap @2xl:py-3 @2xl:pr-3">
                <StatusBadge statusKey={item.status_key} />
              </td>
              <td className="@2xl:py-3 @2xl:pr-3 text-[var(--color-text-muted)]">{workLabel(item.work)}</td>
              <td className="whitespace-nowrap @2xl:py-3 @2xl:pr-3 text-[var(--color-primary-bright)]">{item.pr}</td>
              <td className="col-start-3 row-start-1 justify-self-end whitespace-nowrap font-mono text-xs @2xl:py-3 @2xl:pr-3 text-[var(--color-text-subtle)]">
                {formatAge(item.last_update, nowMs)}
              </td>
              <td className="col-span-full @2xl:max-w-xs @2xl:py-3 text-[var(--color-text-muted)]">
                <span className="line-clamp-2" title={item.signal}>{item.signal}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RepositoryName({ name }: { name: string }) {
  const split = name.lastIndexOf("/") + 1;
  return (
    <>
      <span className="font-normal text-[var(--color-text-muted)]">{name.slice(0, split)}</span>
      {name.slice(split)}
    </>
  );
}

function workLabel(work: string): string {
  if (work === "confirm") return "Approval required";
  if (work === "problem") return "Needs attention";
  if (work === "agent") return "Agent running";
  return work.replace(/^r(\d+)\/l(\d+)$/, "$1 review · $2 landing");
}
