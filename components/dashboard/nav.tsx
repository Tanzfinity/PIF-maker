'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useT } from '@/lib/i18n/client';
import { activeHref, NAV_SECTIONS } from './nav-items';

/** Flat sidebar navigation: groups separated by space, the active item on lavender. */
export function DashboardNav() {
  const t = useT();
  const current = activeHref(usePathname());
  return (
    <nav aria-label={t('Dashboard')} className="flex flex-col gap-5">
      {NAV_SECTIONS.map((section) => (
        <ul key={section[0].href} className="flex flex-col gap-0.5">
          {section.map((i) => {
            const active = current === i.href;
            return (
              <li key={i.href}>
                <Link
                  href={i.href}
                  aria-current={active ? 'page' : undefined}
                  className={`block rounded-lg px-3 py-2.5 transition-colors ${
                    active
                      ? 'bg-lavender-100 font-semibold text-plum-900'
                      : 'font-medium text-muted hover:bg-plum-50 hover:text-plum-900'
                  }`}
                >
                  {t(i.label)}
                </Link>
              </li>
            );
          })}
        </ul>
      ))}
    </nav>
  );
}
