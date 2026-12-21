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

/** Flat sidebar navigation (references R4.1, R5): groups separated by thin dividers, active pill. */
export function DashboardNav({ onNavigate }: { onNavigate?: () => void }) {
  const current = activeHref(usePathname());
  return (
    <nav aria-label="Dashboard" className="flex flex-col text-sm">
      {NAV_SECTIONS.map((section, n) => (
        <ul
          key={section[0].href}
          className={`flex flex-col gap-1 ${n > 0 ? 'mt-4 border-t border-white/15 pt-4' : ''}`}
        >
          {section.map((i) => {
            const active = current === i.href;
            return (
              <li key={i.href}>
                <Link
                  href={i.href}
                  onClick={onNavigate}
                  aria-current={active ? 'page' : undefined}
                  className={`flex items-center gap-3 rounded-md px-3 py-2.5 transition-colors focus-visible:outline-lavender ${
                    active ? 'bg-white/15 font-medium text-white' : 'text-white/80 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  {ICONS[i.icon]}
                  {i.label}
                </Link>
              </li>
            );
          })}
        </ul>
      ))}
    </nav>
  );
}
