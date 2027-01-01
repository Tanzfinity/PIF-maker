import type { ReactNode } from 'react';

/** Plain rows with a thin rule between them; the first row lines up with the section heading. */
export function RowList({ items, className = '' }: { items: ReactNode[]; className?: string }) {
  return (
    <ul className={`divide-y divide-line ${className}`}>
      {items.map((item, i) => (
        <li key={i} className="py-3.5 first:pt-0">
          {item}
        </li>
      ))}
    </ul>
  );
}
