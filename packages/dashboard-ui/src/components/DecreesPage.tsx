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
        title="Decrees & Confirmations"
        subtitle="High-risk actions awaiting operator approval appear here in real time"
      >
        <p className="py-16 text-center font-display text-xs tracking-[0.16em] text-[var(--color-text-subtle)] uppercase">
          ✦ No decrees awaiting judgment — all vaults proceed unhindered
        </p>
      </OrnateFrame>
    );
  }

  return <ConfirmationBanner confirmations={confirmations} onConfirm={onConfirm} />;
}
