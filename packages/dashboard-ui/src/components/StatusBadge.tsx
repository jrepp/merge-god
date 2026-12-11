import type { RepoSnapshot } from "../types";

const STATUS_META: Record<string, { glyph: string; cls: string }> = {
  running: {
    glyph: "✦",
    cls: "border-[var(--color-primary)]/50 bg-[var(--color-primary)]/12 text-[var(--color-primary-bright)]",
  },
  processing: {
    glyph: "⚔",
    cls: "border-[var(--color-amber)]/55 bg-[var(--color-amber)]/12 text-[var(--color-amber)]",
  },
  scanning: {
    glyph: "◈",
    cls: "border-[var(--color-cyan)]/45 bg-[var(--color-cyan)]/10 text-[var(--color-cyan)]",
  },
  starting: {
    glyph: "☉",
    cls: "border-[var(--color-pink)]/45 bg-[var(--color-pink)]/10 text-[var(--color-pink)]",
  },
  idle: {
    glyph: "◇",
    cls: "border-[var(--color-border)] bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)]",
  },
  disabled: {
    glyph: "—",
    cls: "border-[var(--color-border-subtle)] bg-[var(--color-bg)] text-[var(--color-text-subtle)]",
  },
  stopped: {
    glyph: "✕",
    cls: "border-[var(--color-red)]/40 bg-[var(--color-red)]/10 text-[var(--color-red)]",
  },
  crashed: {
    glyph: "☠",
    cls: "border-[var(--color-red)]/60 bg-[var(--color-red)]/15 text-[var(--color-red)]",
  },
  error: {
    glyph: "☠",
    cls: "border-[var(--color-red)]/60 bg-[var(--color-red)]/15 text-[var(--color-red)]",
  },
};

export function StatusBadge({ statusKey, label }: { statusKey: string; label?: string }) {
  const meta = STATUS_META[statusKey] ?? {
    glyph: "◇",
    cls: "border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-muted)]",
  };
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 border px-2 py-0.5 font-display text-xs font-semibold tracking-[0.08em] uppercase ${meta.cls}`}
    >
      <span aria-hidden="true">{meta.glyph}</span>
      {label ?? statusKey}
    </span>
  );
}

export function sectorTileClasses(repo: RepoSnapshot): string {
  if (repo.pending_confirmation) {
    return "border-[var(--color-amber)]/75 bg-gradient-to-b from-[#2b1f0e] to-[#171108] text-[var(--color-text)]";
  }
  if (repo.is_problem) {
    return "border-[var(--color-red)]/55 bg-gradient-to-b from-[#271312] to-[#160c0b] text-[var(--color-text)]";
  }
  if (repo.agent_running) {
    return "border-[var(--color-primary-bright)]/70 bg-gradient-to-b from-[#2a2112] to-[#17120a] text-[var(--color-text)]";
  }
  if (repo.status_key === "processing") {
    return "border-[var(--color-amber)]/55 bg-gradient-to-b from-[#241b0f] to-[#141009] text-[var(--color-text)]";
  }
  if (repo.status_key === "scanning") {
    return "border-[var(--color-cyan)]/40 bg-gradient-to-b from-[#161c1d] to-[#101211] text-[var(--color-text)]";
  }
  if (repo.status_key === "running") {
    return "border-[var(--color-primary)]/45 bg-gradient-to-b from-[#211a10] to-[#14100a] text-[var(--color-text)]";
  }
  return "border-[var(--color-border)] bg-gradient-to-b from-[#1a1610] to-[#120f0b] text-[var(--color-text-muted)]";
}
