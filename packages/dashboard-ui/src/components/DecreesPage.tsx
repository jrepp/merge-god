import type { PendingConfirmationSnapshot } from "../types";
import { ConfirmationBanner } from "./ConfirmationBanner";
import { OrnateFrame } from "./SacredSigil";

interface DecreesPageProps {
  confirmations: PendingConfirmationSnapshot[];
  onConfirm: (repoName: string, approved: boolean) => Promise<void>;
}

export function DecreesPage({ confirmations, onConfirm }: DecreesPageProps) {
  if (confirmations.length === 0) {
    return (
      <OrnateFrame
        title="Approvals"
        subtitle="Review requests before workers continue."
      >
        <p className="py-16 text-center text-sm text-[var(--color-text-subtle)]">
          No requests are waiting for approval.
        </p>
      </OrnateFrame>
    );
  }

  return <ConfirmationBanner confirmations={confirmations} onConfirm={onConfirm} />;
}
