/**
 * Refined table styling (thin dividers, small uppercase-free headers). Plain elements with shared
 * classes, so pages keep full control over semantics (caption, scope, test ids).
 */
import type { ComponentProps } from 'react';

/** The scroll wrapper is focusable so keyboard users can scroll a wide table (axe scrollable-region-focusable). */
export function Table({ className = '', label, ...props }: ComponentProps<'table'> & { label?: string }) {
  return (
    <div
      className="-mx-5 overflow-x-auto px-5 sm:-mx-6 sm:px-6"
      tabIndex={0}
      role="region"
      aria-label={label ?? 'Table'}
    >
      <table {...props} className={`w-full border-collapse text-left text-sm ${className}`} />
    </div>
  );
}

export function Th({ className = '', ...props }: ComponentProps<'th'>) {
  return (
    <th
      scope="col"
      {...props}
      className={`border-b border-line py-2 pr-4 text-xs font-medium whitespace-nowrap text-muted ${className}`}
    />
  );
}

export function Td({ className = '', ...props }: ComponentProps<'td'>) {
  return <td {...props} className={`border-b border-line py-3 pr-4 align-top ${className}`} />;
}
