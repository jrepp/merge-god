export function Logo({ size = 30, className = "" }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="mg-logo-ui" x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
          <stop stopColor="#94692f" />
          <stop offset="0.5" stopColor="#d3a960" />
          <stop offset="1" stopColor="#f3ce68" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill="url(#mg-logo-ui)" fillOpacity="0.15" />
      <rect width="32" height="32" rx="8" stroke="url(#mg-logo-ui)" strokeOpacity="0.5" strokeWidth="1.5" />
      <path
        d="M9 8v6.5a4 4 0 0 0 4 4h6a4 4 0 0 1 4 4V24"
        stroke="url(#mg-logo-ui)"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <path d="M9 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z" fill="url(#mg-logo-ui)" />
      <path d="M23 27a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z" fill="url(#mg-logo-ui)" />
    </svg>
  );
}
