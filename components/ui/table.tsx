/**
 * Refined table styling (thin dividers, small uppercase-free headers). Plain elements with shared
 * classes, so pages keep full control over semantics (caption, scope, test ids).
 */
import type { ComponentProps, ReactNode } from 'react';

/**
 * The scroll wrapper is focusable so keyboard users can scroll a wide table (axe scrollable-region-focusable).
 * It is `relative` so visually hidden (absolutely positioned) text inside stays within it and cannot
 * widen the page on small screens.
 */
export function Table({
  className = '',
  label,
  flush = false,
  ...props
}: ComponentProps<'table'> & { label?: string; flush?: boolean }) {
  return (
    <div
      className={flush ? 'relative overflow-x-auto' : 'relative -mx-5 overflow-x-auto px-5 sm:-mx-6 sm:px-6'}
      tabIndex={0}
      role="region"
      aria-label={label ?? 'Table'}
    >
      <table
        {...props}
        className={`w-full border-collapse text-left text-sm ${
          flush
            ? '[&_td:first-child]:pl-5 [&_th]:bg-ivory/60 [&_th:first-child]:pl-5 [&_tr:last-child>td]:border-b-0'
            : ''
        } ${className}`}
      />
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

/**
 * Data table container (references R4.2, R2.2): a bordered white card holding a flush <Table>,
 * with an optional heading row. On small screens pages render a card list instead (`md:hidden`).
 */
export function DataTableCard({
  title,
  actions,
  children,
  className = '',
}: {
  title?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`overflow-hidden rounded-lg border border-line bg-surface ${className}`}>
      {(title || actions) && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
          {title && <h2 className="text-xl">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

/** One row of a small-screen card list: a white bordered block. */
export function MobileCard({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <li data-testid={testId} className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4">
      {children}
    </li>
  );
}
