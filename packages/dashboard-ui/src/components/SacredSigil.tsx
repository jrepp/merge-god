import type { ReactNode } from "react";

/** Hexagonal brass merge-trident sigil inspired by the Merge-God emblem. */
export function MergeTridentMark({ size = 38 }: { size?: number }) {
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
        <linearGradient id="mg-brass" x1="6" y1="4" x2="42" y2="44" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fff0bd" />
          <stop offset="45%" stopColor="#d3a960" />
          <stop offset="100%" stopColor="#8b6024" />
        </linearGradient>
        <radialGradient id="mg-ember" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#f3ce68" stopOpacity="0.32" />
          <stop offset="100%" stopColor="#0d0c0a" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx="24" cy="24" r="22" fill="url(#mg-ember)" />
      {/* Outer hexagonal shield */}
      <polygon
        points="24,3 42,13.5 42,34.5 24,45 6,34.5 6,13.5"
        fill="#14110b"
        stroke="url(#mg-brass)"
        strokeWidth="1.6"
      />
      <polygon
        points="24,6.5 39,15 39,33 24,41.5 9,33 9,15"
        fill="none"
        stroke="url(#mg-brass)"
        strokeOpacity="0.35"
        strokeWidth="0.9"
      />
      {/* Three-pronged merge trident */}
      <path
        d="M24 37V13M24 13L20.5 16.8M24 13L27.5 16.8"
        stroke="url(#mg-brass)"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M17 34V27.5L22 22.5L17 17.5M17 17.5H20.2M17 17.5V20.7"
        stroke="url(#mg-brass)"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M31 34V27.5L26 22.5L31 17.5M31 17.5H27.8M31 17.5V20.7"
        stroke="url(#mg-brass)"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Ornate gothic filigree corner bracket (rendered in all 4 corners of panels). */
function CornerFiligree({ position }: { position: "tl" | "tr" | "bl" | "br" }) {
  const transform = {
    tl: "top-0 left-0",
    tr: "top-0 right-0 -scale-x-100",
    bl: "bottom-0 left-0 -scale-y-100",
    br: "bottom-0 right-0 -scale-x-100 -scale-y-100",
  }[position];

  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 22 22"
      fill="none"
      className={`pointer-events-none absolute ${transform}`}
      aria-hidden="true"
    >
      <path d="M1 21V4L4 1H21" stroke="#d3a960" strokeOpacity="0.65" strokeWidth="1.2" />
      <path d="M4 14V6L6 4H14" stroke="#f3ce68" strokeOpacity="0.35" strokeWidth="0.9" />
      <polygon points="4,4 6.5,6.5 4,9 1.5,6.5" fill="#d3a960" fillOpacity="0.65" />
    </svg>
  );
}

/** Ornate horizontal arcane divider with central diamond sigil. */
export function ArcaneDivider({ className = "" }: { className?: string }) {
  return (
    <div className={`flex items-center gap-3 ${className}`} aria-hidden="true">
      <div className="h-px flex-1 bg-gradient-to-r from-transparent via-[var(--color-border)] to-[var(--color-primary-dim)]" />
      <svg width="18" height="12" viewBox="0 0 18 12" fill="none">
        <polygon points="9,1 16,6 9,11 2,6" stroke="#d3a960" strokeOpacity="0.7" strokeWidth="1" fill="#1a1610" />
        <polygon points="9,3.8 11.8,6 9,8.2 6.2,6" fill="#f3ce68" />
      </svg>
      <div className="h-px flex-1 bg-gradient-to-l from-transparent via-[var(--color-border)] to-[var(--color-primary-dim)]" />
    </div>
  );
}

/** Carved obsidian + brass frame with gothic corner filigree and optional gilded title bar. */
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
  const baseClass = variant === "crimson" ? "sanctum-panel-crimson" : "sanctum-panel";
  return (
    <section className={`${baseClass} p-5 ${className}`}>
      <CornerFiligree position="tl" />
      <CornerFiligree position="tr" />
      <CornerFiligree position="bl" />
      <CornerFiligree position="br" />
      {(title || right) && (
        <div className="mb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              {title && (
                <h2 className="font-display text-sm font-bold tracking-[0.14em] text-[var(--color-primary-bright)] uppercase">
                  {title}
                </h2>
              )}
              {subtitle && <p className="mt-0.5 text-xs text-[var(--color-text-muted)]">{subtitle}</p>}
            </div>
            {right}
          </div>
          <ArcaneDivider className="mt-3" />
        </div>
      )}
      {children}
    </section>
  );
}

/**
 * Sacred-geometry Sanctum Astrolabe centerpiece.
 * Renders concentric arcane rings, rotating hexagram geometry, a live readiness
 * arc, and the central hexagonal Merge-Trident emblem.
 */
export function SanctumAstrolabe({
  readiness,
  active,
  hasRisk,
}: {
  readiness: number;
  active: boolean;
  hasRisk: boolean;
}) {
  const radius = 84;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, readiness));
  const dashOffset = circumference * (1 - clamped / 100);
  const arcColor = hasRisk ? "#f87171" : clamped >= 80 ? "#f3ce68" : "#fbbf24";

  return (
    <div className="flex flex-col items-center">
      <div className="relative mx-auto flex h-60 w-60 items-center justify-center">
        <svg viewBox="0 0 220 220" className="h-full w-full" aria-label={`Sanctum readiness ${clamped}%`}>
          <defs>
            <radialGradient id="altar-halo" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor={hasRisk ? "#f87171" : "#f3ce68"} stopOpacity="0.22" />
              <stop offset="55%" stopColor="#94692f" stopOpacity="0.08" />
              <stop offset="100%" stopColor="#0d0c0a" stopOpacity="0" />
            </radialGradient>
            <linearGradient id="altar-gold" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#fff0bd" />
              <stop offset="50%" stopColor="#d3a960" />
              <stop offset="100%" stopColor="#8c6224" />
            </linearGradient>
          </defs>

          {/* Ambient torchlight halo */}
          <circle cx="110" cy="110" r="106" fill="url(#altar-halo)" />

          {/* Outer rotating degree ring & cardinal diamonds */}
          <g className={active ? "animate-arcane-spin" : ""}>
            <circle
              cx="110"
              cy="110"
              r="100"
              fill="none"
              stroke="#d3a960"
              strokeOpacity="0.28"
              strokeWidth="1"
              strokeDasharray="3 5"
            />
            {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
              <g key={deg} transform={`rotate(${deg} 110 110)`}>
                <line x1="110" y1="6" x2="110" y2="15" stroke="#d3a960" strokeOpacity="0.55" strokeWidth="1.1" />
                <polygon points="110,16 112.5,19 110,22 107.5,19" fill="#f3ce68" fillOpacity="0.5" />
              </g>
            ))}
          </g>

          {/* Counter-rotating sacred hexagram (two interlocking triangles) */}
          <g className={active ? "animate-arcane-spin-reverse" : ""} opacity="0.28">
            <polygon
              points="110,32 178,149 42,149"
              fill="none"
              stroke="#d3a960"
              strokeWidth="1"
            />
            <polygon
              points="110,188 42,71 178,71"
              fill="none"
              stroke="#d3a960"
              strokeWidth="1"
            />
          </g>

          {/* Readiness gauge track */}
          <circle
            cx="110"
            cy="110"
            r={radius}
            fill="none"
            stroke="#2b2316"
            strokeWidth="6"
          />
          <circle
            cx="110"
            cy="110"
            r={radius}
            fill="none"
            stroke={arcColor}
            strokeWidth="6"
            strokeLinecap="butt"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            transform="rotate(-90 110 110)"
            style={{ transition: "stroke-dashoffset 600ms ease, stroke 300ms ease" }}
          />

          {/* Inner ornate hexagonal sanctum seal — generously sized for crisp interior text */}
          <polygon
            points="110,48 164,79 164,141 110,172 56,141 56,79"
            fill="#120f0a"
            stroke="url(#altar-gold)"
            strokeWidth="1.6"
          />
          <polygon
            points="110,55 158,82.5 158,137.5 110,165 62,137.5 62,82.5"
            fill="none"
            stroke="#d3a960"
            strokeOpacity="0.3"
            strokeWidth="1"
          />
        </svg>

        {/* Center readout cleanly inset inside the hexagonal seal */}
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-12 text-center">
          <span className="font-display text-xs font-semibold tracking-[0.12em] text-[var(--color-text-muted)] uppercase">
            Readiness
          </span>
          <span
            className={`font-display mt-0.5 text-3xl font-extrabold leading-none tracking-tight ${
              hasRisk ? "text-[var(--color-red)]" : "mg-chiseled-gold"
            }`}
          >
            {clamped}%
          </span>
        </div>
      </div>

      {/* Ritual state banner cleanly below the astrolabe ring */}
      <div className="mt-2 border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-3 py-0.5 font-display text-xs font-semibold tracking-[0.18em] text-[var(--color-primary)] uppercase">
        {active ? "✦ Ritual Active" : "◇ Sanctum Still"}
      </div>
    </div>
  );
}
