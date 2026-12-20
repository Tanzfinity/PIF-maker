import type { ReactNode } from 'react';

/** A headline figure (reference layout: icon, number, label). Shows real values only. */
export function StatCard({
  label,
  value,
  hint,
  icon,
  testId,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  testId?: string;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-5">
      {icon && <span className="text-plum-700">{icon}</span>}
      <span data-testid={testId} className="font-serif text-3xl text-plum-900">
        {value}
      </span>
      <span className="text-sm text-ink">{label}</span>
      {hint && <span className="text-xs text-muted">{hint}</span>}
    </div>
  );
}
