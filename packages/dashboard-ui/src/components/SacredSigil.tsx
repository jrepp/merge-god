import { useEffect, useRef, useState, type ReactNode } from "react";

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
            {title && <h2 className="font-display text-lg font-bold tracking-wide text-[var(--color-primary-bright)]">{title}</h2>}
            {subtitle && <p className="mt-1 text-sm text-[var(--color-text-muted)]">{subtitle}</p>}
          </div>
          {right}
        </div>
      )}
      {children}
    </section>
  );
}

export function SanctumAstrolabe({ readiness, active, successes, live }: {
  readiness: number | null;
  active: boolean;
  successes: number;
  live: boolean;
}) {
  const previous = useRef(successes);
  const [pulse, setPulse] = useState(0);
  useEffect(() => {
    if (live && successes > previous.current) setPulse((n) => n + 1);
    previous.current = successes;
  }, [live, successes]);

  return (
    <span className="astrolabe" data-active={active} aria-hidden="true">
      <svg viewBox="0 0 200 200" className="absolute inset-0 size-full" fill="none" aria-hidden="true">
        <g fill="var(--color-primary)">
          {[0, 90, 180, 270].map((quarter) => (
            <g key={quarter} transform={`rotate(${quarter} 100 100)`}>
              {[15, 45, 75].map((angle) => (
                <path key={angle} transform={`rotate(${angle} 100 100)`}
                  d="M98 41H102L100 50Z M89 43L90 43 91 47 90 47Z M110 43L111 43 110 47 109 47Z" />
              ))}
            </g>
          ))}
        </g>
        <circle cx="100" cy="100" r="46" stroke="var(--color-border)" strokeWidth="5" />
        <circle className="readiness-arc" cx="100" cy="100" r="46" pathLength="100" transform="rotate(-90 100 100)"
          stroke="var(--color-primary-bright)" strokeWidth="5" strokeDasharray={`${readiness ?? 0} 100`} />
        {pulse > 0 && (
          <g key={pulse} className="success-flare" stroke="var(--color-primary-bright)">
            <circle cx="100" cy="100" r="88" />
            <circle cx="100" cy="100" r="94" strokeWidth="8" strokeDasharray="1 8" />
          </g>
        )}
      </svg>
      <span className="relative text-center">
        <span className="block font-display text-2xl font-bold tabular-nums">{readiness === null ? "—" : `${readiness}%`}</span>
        <span className="block text-xs">Readiness</span>
      </span>
    </span>
  );
}
