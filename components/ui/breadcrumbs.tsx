'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { activeHref, NAV_ITEMS } from '@/components/dashboard/nav-items';
import { useT } from '@/lib/i18n/client';

export type Crumb = { label: string; href?: string };

/**
 * Breadcrumb trail above a page title. The last item is the current page (not a link). A page without
 * its own trail shows the section of the sidebar it belongs to.
 */
export function Breadcrumbs({ items }: { items?: Crumb[] }) {
  const t = useT();
  const href = activeHref(usePathname() ?? '');
  const section = NAV_ITEMS.find((i) => i.href === href);
  const trail = items?.length ? items : section ? [{ label: t(section.label), href: section.href }] : [];
  return (
    <nav aria-label={t('Breadcrumb')}>
      <ol className="flex flex-wrap items-center gap-2 text-[0.8125rem] text-muted">
        {[{ label: t('Workspace') }, ...trail].map((c: Crumb, i, all) => {
          const last = i === all.length - 1;
          return (
            <li key={`${c.label}-${i}`} className="flex items-center gap-2 wrap-anywhere">
              {c.href && !last ? (
                <Link href={c.href} className="hover:text-plum-700 hover:underline">
                  {c.label}
                </Link>
              ) : (
                <span aria-current={last ? 'page' : undefined}>{c.label}</span>
              )}
              {!last && <span aria-hidden="true">/</span>}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
