import Link from 'next/link';

export type TabLink = { label: string; href: string; current?: boolean };

/**
 * Tab row in one rounded box. These are plain links, no client state and no
 * ARIA tab pattern (there are no tab panels to switch). Two uses:
 * - between existing routes: the page's own item is marked `current` (aria-current="page");
 * - to sections of one page ("#formulations"): no item is marked current, because nothing tracks
 *   which section is in view.
 * Scrolls sideways on small screens.
 */
export function TabLinks({ items, label }: { items: TabLink[]; label: string }) {
  return (
    <nav aria-label={label} className="relative -mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <ul className="flex w-max min-w-max gap-1 rounded-lg border border-line-mid bg-surface p-1 text-sm">
        {items.map((t) => (
          <li key={t.href}>
            <Link
              href={t.href}
              aria-current={t.current ? 'page' : undefined}
              className={`inline-block rounded-md px-3 py-1.5 whitespace-nowrap transition-colors ${
                t.current
                  ? 'bg-lavender-100 font-medium text-plum-800'
                  : 'text-muted hover:bg-plum-50 hover:text-plum-900'
              }`}
            >
              {t.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
