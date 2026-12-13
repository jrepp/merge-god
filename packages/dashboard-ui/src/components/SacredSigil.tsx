import { useId, type ReactNode } from "react";

/** Hexagonal brass merge-trident sigil inspired by the Merge-God emblem. */
export function MergeTridentMark({ size = 38 }: { size?: number }) {
  const id = useId();
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={id} x1="6" y1="4" x2="42" y2="44" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--color-text)" />
          <stop offset="45%" stopColor="var(--color-primary)" />
          <stop offset="100%" stopColor="var(--color-primary-dim)" />
        </linearGradient>
      </defs>
      {/* Outer hexagonal shield */}
      <polygon
        points="24,3 42,13.5 42,34.5 24,45 6,34.5 6,13.5"
        fill="var(--color-bg-elevated)"
        stroke={`url(#${id})`}
        strokeWidth="1.6"
      />
      <polygon
        points="24,6.5 39,15 39,33 24,41.5 9,33 9,15"
        fill="none"
        stroke={`url(#${id})`}
        strokeOpacity="0.35"
        strokeWidth="0.9"
      />
      {/* Three-pronged merge trident */}
      <path
        d="M24 37V13M24 13L20.5 16.8M24 13L27.5 16.8"
        stroke={`url(#${id})`}
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M17 34V27.5L22 22.5L17 17.5M17 17.5H20.2M17 17.5V20.7"
        stroke={`url(#${id})`}
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M31 34V27.5L26 22.5L31 17.5M31 17.5H27.8M31 17.5V20.7"
        stroke={`url(#${id})`}
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function OrnateFrame({
  title,
  subtitle,
  right,
  variant = "default",
  className = "",
  children,
}: {
  title?: string;
  subtitle?: string;
  right?: ReactNode;
  variant?: "default" | "crimson";
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`sanctum-panel min-w-0 p-4 sm:p-5 ${className}`} data-variant={variant}>
      {(title || right) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            {title && <h2 className="text-lg font-semibold tracking-tight">{title}</h2>}
            {subtitle && <p className="mt-1 text-sm text-[var(--color-text-muted)]">{subtitle}</p>}
          </div>
          {right}
        </div>
      )}
      {children}
    </section>
  );
}

export function ReadinessDial({ readiness }: { readiness: number | null }) {
  return (
    <div className="relative grid size-36 shrink-0 place-items-center" role="img"
      aria-label={readiness === null ? "Readiness unavailable" : `Repository readiness ${readiness}%`}>
      <svg viewBox="0 0 144 144" className="absolute inset-0 size-full" fill="none" aria-hidden="true">
        <circle cx="72" cy="72" r="68" pathLength="60" stroke="var(--color-primary)" strokeOpacity=".55" strokeWidth="5" strokeDasharray=".15 .85" />
        <circle cx="72" cy="72" r="58" stroke="var(--color-border)" strokeWidth="6" />
        <circle cx="72" cy="72" r="58" pathLength="100" transform="rotate(-90 72 72)"
          stroke="var(--color-primary-bright)" strokeWidth="6" strokeDasharray={`${readiness ?? 0} 100`} />
      </svg>
      <div className="text-center">
        <div className="text-2xl font-bold tabular-nums">{readiness === null ? "—" : `${readiness}%`}</div>
        <div className="text-xs text-[var(--color-text-muted)]">Readiness</div>
      </div>
    </div>
  );
}
