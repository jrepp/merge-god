import type { RepoSnapshot } from "../types";

const marks = {
  processing: {
    color: "text-[var(--color-primary-bright)]",
    shape: "M10 1Q21 6 17 14L21 10Q26 19 14 23Q17 19 12 14Q12 18 9 19L10 23Q0 20 4 8L7 13Q12 8 10 1Z",
    light: "M10 1Q16 10 7 16L4 8L7 13Q12 8 10 1ZM21 10L16 17L17 14Z",
  },
  scanning: {
    color: "text-[var(--color-cyan)]",
    shape: "M0 12Q12 -3 24 12Q12 27 0 12ZM3 12Q12 21 21 12Q12 4 3 12ZM12 8L16 12L12 17L8 12ZM12 0L14 4H10ZM12 24L10 20H14Z",
    light: "M0 12Q11 -2 20 8Q13 4 0 12ZM12 8V14L9 12Z",
  },
  running: {
    color: "text-[var(--color-green)]",
    shape: "M10 2L21 0L14 9L22 8L5 24L10 14L2 16Z",
    light: "M10 2L21 0L12 5L2 16ZM10 14L22 8L12 15L5 24Z",
  },
  error: {
    color: "text-[var(--color-red)]",
    shape: "M12 0L23 6L21 17L12 24L3 17L1 6ZM9 6L11 14H13L15 6ZM12 15L10 17L12 19L14 17Z",
    light: "M12 0L4 7L3 17L1 6ZM12 0L23 6L18 6Z",
  },
  idle: {
    color: "text-[var(--color-text-muted)]",
    shape: "M14 2A10 10 0 1 0 22 15Q6 20 14 2ZM19 1L20 6L24 7L20 8L19 12L18 8L14 7L18 6Z",
    light: "M14 2A10 10 0 0 0 4 18Q3 7 14 2Z",
  },
  starting: {
    color: "text-[var(--color-cyan)]",
    shape: "M12 0L15 8L22 4L18 11L24 13L16 15L12 23L8 15L0 13L6 11L2 4L9 8Z",
    light: "M12 0V13L9 8ZM0 13H12L8 15Z",
  },
  crashed: {
    color: "text-[var(--color-red)]",
    shape: "M1 5L12 0L8 11L12 12L7 21L3 17ZM23 6L14 2L12 9L17 10L9 23L21 17Z",
    light: "M1 5L12 0L4 7L3 17ZM14 2L12 9L17 10L14 8Z",
  },
  stopped: {
    color: "text-[var(--color-amber)]",
    shape: "M7 2H17L22 7V17L17 22H7L2 17V7ZM7 10V14H17V10Z",
    light: "M7 2H17L8 4L4 8L2 17V7Z",
  },
  disabled: {
    color: "text-[var(--color-text-muted)]",
    shape: "M2 7L8 3H15L12 6H8L5 9V15L2 18ZM22 17L16 21H9L12 18H16L19 15V9L22 6ZM1 23L18 1H23L6 23Z",
    light: "M1 23L18 1H23L18 4Z",
  },
  unknown: {
    color: "text-[var(--color-text-muted)]",
    shape: "M12 0L22 12L12 24L2 12ZM12 6L7 12L12 18L17 12Z",
    light: "M12 0L2 12L7 12Z",
  },
};

export function StatusMark({ statusKey }: { statusKey: keyof typeof marks }) {
  const { shape, light } = marks[statusKey];
  return (
    <svg className="status-mark" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d={shape} fillRule="evenodd" />
      <path d={light} fill="var(--color-text)" />
    </svg>
  );
}

export function StatusBadge({ statusKey, label }: { statusKey: string; label?: string }) {
  const key = Object.hasOwn(marks, statusKey) ? statusKey as keyof typeof marks : "unknown";
  return (
    <span className={`inline-flex max-w-full items-center gap-2 text-sm font-semibold ${marks[key].color}`}>
      <StatusMark statusKey={key} />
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
