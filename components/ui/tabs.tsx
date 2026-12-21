import Link from 'next/link';

export type TabLink = { label: string; href: string; current?: boolean };

/**
 * Underlined tab row (references R1.3, R1.8, R3.9). These are plain links, no client state and no
 * ARIA tab pattern (there are no tab panels to switch). Two uses:
 * - between existing routes: the page's own item is marked `current` (aria-current="page");
 * - to sections of one page ("#formulations"): no item is marked current, because nothing tracks
 *   which section is in view.
 * Scrolls sideways on small screens.
 */
export function TabLinks({ items, label }: { items: TabLink[]; label: string }) {
  return (
    <nav aria-label={label} className="relative -mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <ul className="flex min-w-max gap-6 border-b border-line text-sm">
        {items.map((t) => (
          <li key={t.href}>
            <Link
              href={t.href}
              aria-current={t.current ? 'page' : undefined}
              className={`-mb-px inline-block border-b-2 px-0.5 py-2.5 whitespace-nowrap transition-colors ${
                t.current
                  ? 'border-plum-700 font-medium text-plum-900'
                  : 'border-transparent text-muted hover:border-line-strong hover:text-plum-900'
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
