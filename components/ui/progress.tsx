import { CheckIcon } from './icons';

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

/** One small square for each required item, filled when it is present. */
export function ItemSquares({ items }: { items: boolean[] }) {
  return (
    <span aria-hidden="true" className="flex flex-wrap gap-[3px]">
      {items.map((present, i) => (
        <span
          key={i}
          className={`h-3.5 w-3.5 rounded-[4px] border-[1.5px] ${present ? 'border-sage bg-sage' : 'border-line-strong/80'}`}
        />
      ))}
    </span>
  );
}

/** The same squares, large and with ticks, for the plum panel. They share the width they are given. */
export function ItemTicks({ items }: { items: boolean[] }) {
  return (
    <span aria-hidden="true" className="grid w-full auto-cols-fr grid-flow-col gap-1 sm:gap-1.5">
      {items.map((present, i) => (
        <span
          key={i}
          className={`flex h-9 items-center justify-center rounded-md border-[1.5px] sm:h-11 sm:rounded-lg ${
            present ? 'border-sage-100 bg-sage-100 text-sage-800' : 'border-lavender'
          }`}
        >
          {present && <CheckIcon className="h-4 w-4 stroke-[2.5]" />}
        </span>
      ))}
    </span>
  );
}
