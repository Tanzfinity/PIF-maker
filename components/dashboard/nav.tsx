'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import {
  BoxIcon,
  BuildingIcon,
  CardIcon,
  DocumentIcon,
  HomeIcon,
  PlusIcon,
  SettingsIcon,
  UsersIcon,
} from '@/components/ui/icons';
import { useT } from '@/lib/i18n/client';
import { activeHref, NAV_SECTIONS, type NavIcon } from './nav-items';

export { activeHref } from './nav-items';

const ICON_CLASS = 'h-[1.125rem] w-[1.125rem] shrink-0';

const ICONS: Record<NavIcon, ReactNode> = {
  home: <HomeIcon className={ICON_CLASS} />,
  plus: <PlusIcon className={ICON_CLASS} />,
  document: <DocumentIcon className={ICON_CLASS} />,
  box: <BoxIcon className={ICON_CLASS} />,
  building: <BuildingIcon className={ICON_CLASS} />,
  users: <UsersIcon className={ICON_CLASS} />,
  card: <CardIcon className={ICON_CLASS} />,
  settings: <SettingsIcon className={ICON_CLASS} />,
};

/** Flat sidebar navigation (references R4.1, R5): groups separated by space, active item on lavender. */
export function DashboardNav({ onNavigate }: { onNavigate?: () => void }) {
  const t = useT();
  const current = activeHref(usePathname());
  return (
    <nav aria-label={t('Dashboard')} className="flex flex-col">
      {NAV_SECTIONS.map((section, n) => (
        <ul key={section[0].href} className={`flex flex-col gap-1 ${n > 0 ? 'mt-5' : ''}`}>
          {section.map((i) => {
            const active = current === i.href;
            return (
              <li key={i.href}>
                <Link
                  href={i.href}
                  onClick={onNavigate}
                  aria-current={active ? 'page' : undefined}
                  className={`flex items-center gap-3 rounded-lg px-3 py-2.5 transition-colors ${
                    active
                      ? 'bg-lavender-100 font-semibold text-plum-900'
                      : 'font-medium text-muted hover:bg-plum-50 hover:text-plum-900'
                  }`}
                >
                  {ICONS[i.icon]}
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
