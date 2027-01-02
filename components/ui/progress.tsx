import { CheckIcon } from './icons';

/**
 * Progress displays. Decorative only (aria-hidden): every use must show the same figure as text, so the
 * colour never carries information on its own (WCAG 1.4.1, 1.4.11). Counts, never percentages.
 */
const share = (value: number, max: number) => (max > 0 ? Math.min(1, Math.max(0, value / max)) : 0);

export function ProgressBar({ value, max }: { value: number; max: number }) {
  return (
    <div aria-hidden="true" className="h-1.5 w-full overflow-hidden rounded-full bg-line">
      <div className="h-full rounded-full bg-plum-600" style={{ width: `${share(value, max) * 100}%` }} />
    </div>
  );
}

/** A ring that fills clockwise. `label` is drawn in the middle. */
export function ProgressRing({
  value,
  max,
  label,
  tone = 'light',
  stroke = 9,
  className = 'h-28 w-28',
}: {
  value: number;
  max: number;
  label?: React.ReactNode;
  tone?: 'light' | 'dark';
  stroke?: number;
  className?: string;
}) {
  const r = 50 - stroke / 2;
  const length = 2 * Math.PI * r;
  const part = share(value, max);
  return (
    <span aria-hidden="true" className={`relative inline-flex shrink-0 items-center justify-center ${className}`}>
      <svg viewBox="0 0 100 100" className="absolute inset-0 h-full w-full -rotate-90" fill="none" strokeWidth={stroke}>
        <circle cx="50" cy="50" r={r} stroke={tone === 'dark' ? 'rgb(255 255 255 / 0.16)' : 'var(--color-line)'} />
        {part > 0 && (
          <circle
            cx="50"
            cy="50"
            r={r}
            stroke={tone === 'dark' ? '#b47cfb' : 'var(--color-plum-600)'}
            strokeLinecap="round"
            strokeDasharray={`${part * length} ${length}`}
            className="transition-[stroke-dasharray] duration-300"
          />
        )}
      </svg>
      {label && <span className="relative">{label}</span>}
    </span>
  );
}

/** One dot for each required item: green when all are present, amber while some are missing. */
export function ItemDots({ items }: { items: boolean[] }) {
  const all = items.every(Boolean);
  return (
    <span aria-hidden="true" className="grid auto-cols-[minmax(0,0.625rem)] grid-flow-col gap-[3px]">
      {items.map((present, i) => (
        <span
          key={i}
          className={`aspect-square w-full rounded-full ${present ? (all ? 'bg-sage' : 'bg-honey') : 'bg-line-mid/70'}`}
        />
      ))}
    </span>
  );
}

/** The same items as ticked boxes, for the dark panel. They share the width they are given. */
export function ItemTicks({ items }: { items: boolean[] }) {
  return (
    <span aria-hidden="true" className="grid w-full auto-cols-fr grid-flow-col gap-1 sm:gap-1.5">
      {items.map((present, i) => (
        <span
          key={i}
          className={`flex aspect-square max-h-9 w-full items-center justify-center rounded-md border ${
            present ? 'border-sage-100 bg-sage-100 text-sage-800' : 'border-white/25 bg-white/8'
          }`}
        >
          {present && <CheckIcon className="h-3/5 w-3/5 stroke-2" />}
        </span>
      ))}
    </span>
  );
}
