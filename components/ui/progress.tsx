/**
 * Progress indicators in muted sage. Decorative only (aria-hidden): every use must show the same
 * figure as text, so the colour never carries information on its own (WCAG 1.4.1, 1.4.11).
 */
export function ProgressBar({ value, max }: { value: number; max: number }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return (
    <div aria-hidden="true" className="h-1.5 w-full overflow-hidden rounded-full bg-plum-100">
      <div className="h-full rounded-full bg-sage" style={{ width: `${pct}%` }} />
    </div>
  );
}

export function ProgressRing({ value, max, size = 112 }: { value: number; max: number; size?: number }) {
  const r = 44;
  const c = 2 * Math.PI * r;
  const pct = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 100 100" className="shrink-0 -rotate-90">
      <circle cx="50" cy="50" r={r} fill="none" stroke="var(--color-plum-100)" strokeWidth="8" />
      <circle
        cx="50"
        cy="50"
        r={r}
        fill="none"
        stroke="var(--color-sage)"
        strokeWidth="8"
        strokeLinecap="round"
        strokeDasharray={`${c * pct} ${c}`}
      />
    </svg>
  );
}
