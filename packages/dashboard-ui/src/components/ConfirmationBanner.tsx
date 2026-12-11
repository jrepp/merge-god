import { useState } from "react";
import type { PendingConfirmationSnapshot } from "../types";
import { OrnateFrame } from "./SacredSigil";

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
    <div className="space-y-3">
      {confirmations.map((item) => {
        const busy = busyRepo === item.repo_name;
        return (
          <OrnateFrame
            key={`${item.repo_name}-${item.requested_at}`}
            variant="crimson"
            title={`Decree Required — ${item.repo_name}`}
            subtitle={`Action: ${item.action_type}${item.pr_number !== null ? ` · PR #${item.pr_number}` : ""}`}
            right={
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleDecision(item.repo_name, true)}
                  className="sanctum-btn sanctum-btn-gold px-4 py-1.5 text-xs"
                >
                  ✦ Sanction
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleDecision(item.repo_name, false)}
                  className="sanctum-btn border-[var(--color-red)]/50 px-4 py-1.5 text-xs text-[var(--color-red)]"
                >
                  ✕ Banish
                </button>
              </div>
            }
          >
            <p className="text-sm text-[var(--color-text)]">{item.description}</p>
            {Object.keys(item.details).length > 0 && (
              <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 font-mono text-xs text-[var(--color-text-muted)]">
                {Object.entries(item.details).map(([k, v]) => (
                  <span key={k}>
                    <span className="text-[var(--color-primary)]">{k}:</span> {String(v)}
                  </span>
                ))}
              </div>
            )}
          </OrnateFrame>
        );
      })}
    </div>
  );
}
