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
        title="Priority Ledger"
        subtitle="Ranked by pending decrees, afflictions, active rites, and queue depth"
        right={<span className="font-mono text-xs text-[var(--color-primary)]">{priorityWork.length} entries</span>}
        className="lg:col-span-8"
      >
        {priorityWork.length === 0 ? (
          <p className="py-12 text-center font-display text-xs tracking-widest text-[var(--color-text-subtle)] uppercase">
            The queues lie quiet
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--color-border)] font-display text-xs tracking-[0.12em] text-[var(--color-primary)] uppercase">
                <tr>
                  <th className="pb-2.5 pr-3">Vault</th>
                  <th className="pb-2.5 pr-3">State</th>
                  <th className="pb-2.5 pr-3">Rite</th>
                  <th className="pb-2.5 pr-3">PR</th>
                  <th className="pb-2.5 pr-3">Age</th>
                  <th className="pb-2.5">Omen / Signal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-border-subtle)]">
                {priorityWork.map((item) => (
                  <tr
                    key={item.repo_name}
                    onClick={() => onSelectRepo(item.repo_name)}
                    className="cursor-pointer transition hover:bg-[var(--color-surface-2)]/70"
                  >
                    <td className="py-2.5 pr-3 font-mono font-medium text-[var(--color-text)]">
                      {item.repo_name}
                    </td>
                    <td className="py-2.5 pr-3">
                      <StatusBadge statusKey={item.status_key} />
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-[var(--color-text-muted)]">{item.work}</td>
                    <td className="py-2.5 pr-3 font-mono text-[var(--color-primary-bright)]">{item.pr}</td>
                    <td className="py-2.5 pr-3 font-mono text-[var(--color-text-subtle)]">
                      {formatAge(item.last_update, nowMs)}
                    </td>
                    <td className="max-w-xs truncate py-2.5 font-mono text-[var(--color-text-muted)]">
                      {item.signal}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </OrnateFrame>

      <OrnateFrame
        title="Live Chronicle"
        subtitle="Most recent whispers across vaults"
        right={<span className="font-mono text-xs text-[var(--color-primary)]">{recentSignals.length} vaults</span>}
        className="lg:col-span-4"
      >
        {recentSignals.length === 0 ? (
          <p className="py-12 text-center font-display text-xs tracking-widest text-[var(--color-text-subtle)] uppercase">
            Awaiting first omen...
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
                    <span className="flex items-center gap-1.5 font-mono font-semibold text-[var(--color-text)]">
                      {sig.is_problem && <span className="text-[var(--color-red)]">☠</span>}
                      {sig.repo_name}
                    </span>
                    <span className="font-mono text-xs text-[var(--color-text-subtle)]">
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
