import type { RepoSnapshot } from "../types";

const STATUS_STYLES: Record<string, string> = {
  running: "bg-[var(--color-primary)]/15 text-[var(--color-primary-bright)] border-[var(--color-primary)]/35",
  processing: "bg-[var(--color-amber)]/15 text-[var(--color-amber)] border-[var(--color-amber)]/35",
  scanning: "bg-[var(--color-cyan)]/15 text-[var(--color-cyan)] border-[var(--color-cyan)]/35",
  starting: "bg-[var(--color-pink)]/15 text-[var(--color-pink)] border-[var(--color-pink)]/35",
  idle: "bg-[var(--color-surface-2)] text-[var(--color-text-muted)] border-[var(--color-border-subtle)]",
  disabled: "bg-[var(--color-bg-elevated)] text-[var(--color-text-subtle)] border-[var(--color-border-subtle)]",
  stopped: "bg-[var(--color-red)]/15 text-[var(--color-red)] border-[var(--color-red)]/35",
  crashed: "bg-[var(--color-red)]/25 text-[var(--color-red)] border-[var(--color-red)]/50",
  error: "bg-[var(--color-red)]/25 text-[var(--color-red)] border-[var(--color-red)]/50",
};

export function StatusBadge({ statusKey, label }: { statusKey: string; label?: string }) {
  const cls =
    STATUS_STYLES[statusKey] ??
    "bg-[var(--color-surface-2)] text-[var(--color-text-muted)] border-[var(--color-border-subtle)]";
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium capitalize ${cls}`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {label ?? statusKey}
    </span>
  );
}

export function sectorTileClasses(repo: RepoSnapshot): string {
  if (repo.pending_confirmation) {
    return "border-[var(--color-amber)]/70 bg-[var(--color-amber)]/15 text-[var(--color-text)] ring-1 ring-[var(--color-amber)]/30";
  }
  if (repo.is_problem) {
    return "border-[var(--color-red)]/60 bg-[var(--color-red)]/15 text-[var(--color-text)]";
  }
  if (repo.agent_running) {
    return "border-[var(--color-primary-bright)]/60 bg-[var(--color-primary)]/15 text-[var(--color-text)]";
  }
  if (repo.status_key === "processing") {
    return "border-[var(--color-amber)]/50 bg-[var(--color-amber)]/10 text-[var(--color-text)]";
  }
  if (repo.status_key === "scanning") {
    return "border-[var(--color-cyan)]/45 bg-[var(--color-cyan)]/10 text-[var(--color-text)]";
  }
  if (repo.status_key === "running") {
    return "border-[var(--color-primary)]/40 bg-[var(--color-surface)] text-[var(--color-text)]";
  }
  return "border-[var(--color-border-subtle)] bg-[var(--color-surface)]/80 text-[var(--color-text-muted)] hover:border-[var(--color-border)]";
}
