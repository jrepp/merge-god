/**
 * Canonical Pass 1C (Alchemist's Brass & Enamel) label pills shared between
 * GitHub (`schemas/labels.json`) and the Sanctum Web UI.
 */

export const CANONICAL_LABEL_COLORS: Record<string, string> = {
  "for-landing": "0f766e",
  "for-review": "f5c451",
  "for-impl": "2563eb",
  duplicate: "cbc5b9",
  "merge:ready": "0d6e6e",
  "merge:processing": "026aa2",
  "merge:embarked": "6b21a8",
  "merge:blocked": "c2410c",
  "merge:failed": "be123c",
  "merge:complete": "115e59",
  "remediation:observe-only": "57534e",
  "remediation:validate-only": "0e7490",
  "remediation:mechanical-fixes": "f9d67a",
  "remediation:bounded-fixes": "1d4ed8",
  "remediation:maintainer-approved": "7e22ce",
  large: "7e22ce",
  "too-large": "881337",
  unaligned: "facc15",
  "needs-split": "c2410c",
  "needs-ci": "be123c",
  "needs-rebase": "fcd34d",
  "needs-conflict-resolution": "b43e0c",
  "needs-review": "fdba74",
  "needs-design": "a21caf",
  "high-risk": "9f1239",
  "low-risk": "5eead4",
  "docs-only": "0369a1",
  "test-only": "1d4ed8",
  "embark-candidate": "4f46e5",
  "underlying-needed": "9a3412",
};

function hexToRgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const a = [r, g, b].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * a[0]! + 0.7152 * a[1]! + 0.0722 * a[2]!;
}

export function darkPillColors(hex: string): { background: string; color: string; borderColor: string } {
  const [r, g, b] = hexToRgb(hex);
  const lum = relativeLuminance([r, g, b]);
  const lift = lum < 0.18 ? 0.58 : lum < 0.35 ? 0.44 : 0.25;
  const fr = Math.min(255, Math.round(r + (255 - r) * lift));
  const fg = Math.min(255, Math.round(g + (255 - g) * lift));
  const fb = Math.min(255, Math.round(b + (255 - b) * lift));
  return {
    background: `rgba(${r}, ${g}, ${b}, 0.20)`,
    color: `rgb(${fr}, ${fg}, ${fb})`,
    borderColor: `rgba(${r}, ${g}, ${b}, 0.55)`,
  };
}

export function LabelPill({
  label,
  text,
  compact = false,
}: {
  label: string;
  text?: string;
  compact?: boolean;
}) {
  const hex = CANONICAL_LABEL_COLORS[label.trim().toLowerCase()] ?? "57534e";
  const style = darkPillColors(hex);
  return (
    <span
      style={style}
      className={`inline-flex items-center rounded-full border font-mono font-semibold whitespace-nowrap ${
        compact ? "px-1.5 py-0.5 text-[10px] leading-tight" : "px-2 py-0.5 text-[11px] leading-tight"
      }`}
    >
      {text ?? label}
    </span>
  );
}
