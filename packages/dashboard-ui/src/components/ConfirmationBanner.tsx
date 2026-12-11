import { useState } from "react";
import { AlertTriangle, Check, X } from "lucide-react";
import type { PendingConfirmationSnapshot } from "../types";

interface ConfirmationBannerProps {
  confirmations: PendingConfirmationSnapshot[];
  onConfirm: (repoName: string, approved: boolean) => Promise<void>;
}

export function ConfirmationBanner({ confirmations, onConfirm }: ConfirmationBannerProps) {
  const [busyRepo, setBusyRepo] = useState<string | null>(null);

  if (confirmations.length === 0) return null;

  const handleDecision = async (repoName: string, approved: boolean) => {
    setBusyRepo(repoName);
    try {
      await onConfirm(repoName, approved);
    } finally {
      setBusyRepo(null);
    }
  };

  return (
    <section className="space-y-2.5">
      {confirmations.map((item) => {
        const busy = busyRepo === item.repo_name;
        return (
          <div
            key={`${item.repo_name}-${item.requested_at}`}
            className="flex flex-col gap-3 rounded-xl border border-amber-400/40 bg-amber-500/10 p-4 shadow-lg shadow-amber-950/30 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex items-start gap-3">
              <div className="mt-0.5 rounded-lg bg-amber-500/20 p-2 text-amber-300">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-amber-200">
                    Confirmation Required — {item.repo_name}
                  </span>
                  <span className="rounded bg-amber-500/20 px-2 py-0.5 font-mono text-xs text-amber-200">
                    {item.action_type}
                  </span>
                  {item.pr_number !== null && (
                    <span className="font-mono text-xs text-amber-300">PR #{item.pr_number}</span>
                  )}
                </div>
                <p className="text-sm text-slate-200">{item.description}</p>
                {Object.keys(item.details).length > 0 && (
                  <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1 text-xs text-slate-400">
                    {Object.entries(item.details).map(([k, v]) => (
                      <span key={k}>
                        <span className="font-medium text-slate-300">{k}:</span> {String(v)}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDecision(item.repo_name, true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
              >
                <Check className="h-4 w-4" />
                Approve
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDecision(item.repo_name, false)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3.5 py-2 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/25 disabled:opacity-50"
              >
                <X className="h-4 w-4" />
                Decline
              </button>
            </div>
          </div>
        );
      })}
    </section>
  );
}
