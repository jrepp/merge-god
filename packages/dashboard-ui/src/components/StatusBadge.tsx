import type { RepoSnapshot } from "../types";

const statusColors: Record<string, string> = {
  running: "text-[var(--color-green)]",
  processing: "text-[var(--color-primary-bright)]",
  scanning: "text-[var(--color-cyan)]",
  starting: "text-[var(--color-cyan)]",
  stopped: "text-[var(--color-amber)]",
  crashed: "text-[var(--color-red)]",
  error: "text-[var(--color-red)]",
};

export function StatusBadge({ statusKey, label }: { statusKey: string; label?: string }) {
  const color = statusColors[statusKey] ?? "text-[var(--color-text-muted)]";
  return (
    <span className={`inline-flex shrink-0 items-center gap-2 text-xs font-medium ${color}`}>
      <span className="size-2 rounded-full bg-current" aria-hidden="true" />
      {label ?? statusKey.charAt(0).toUpperCase() + statusKey.slice(1)}
    </span>
  );
}

export function sectorTileClasses(repo: RepoSnapshot): string {
  if (repo.pending_confirmation) return "border-[var(--color-amber)]/60";
  if (repo.is_problem || repo.state_load_error) return "border-[var(--color-red)]/60";
  if (repo.agent_running || repo.status_key === "processing") return "border-[var(--color-primary)]/60";
  return "";
}
