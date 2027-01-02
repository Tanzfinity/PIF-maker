'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactElement } from 'react';
import {
  BoxIcon,
  BuildingIcon,
  CardIcon,
  DocumentIcon,
  FolderIcon,
  HistoryIcon,
  HomeIcon,
  SettingsIcon,
  UsersIcon,
} from '@/components/ui/icons';
import { useT } from '@/lib/i18n/client';
import { activeHref, NAV_SECTIONS } from './nav-items';

const ICON: Record<string, (p: { className?: string }) => ReactElement> = {
  '/dashboard': HomeIcon,
  '/dashboard/pifs': FolderIcon,
  '/dashboard/products': BoxIcon,
  '/dashboard/documents': DocumentIcon,
  '/dashboard/history': HistoryIcon,
  '/dashboard/business': BuildingIcon,
  '/dashboard/members': UsersIcon,
  '/dashboard/credits': CardIcon,
  '/dashboard/settings': SettingsIcon,
};

/** Sidebar navigation on the dark surface: an icon and a label for each page, the active one raised. */
export function DashboardNav() {
  const t = useT();
  const current = activeHref(usePathname());
  return (
    <nav aria-label={t('Dashboard')} className="flex flex-col gap-4">
      {NAV_SECTIONS.map((section, group) => (
        <div key={section[0].href}>
          {group === 1 && <p className="px-2.5 pb-1.5 text-[0.8125rem] text-night-muted">{t('Account')}</p>}
          <ul className="flex flex-col gap-0.5">
            {section.map((i) => {
              const active = current === i.href;
              const Icon = ICON[i.href];
              return (
                <li key={i.href}>
                  <Link
                    href={i.href}
                    aria-current={active ? 'page' : undefined}
                    className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[0.9375rem] leading-snug transition-colors ${
                      active
                        ? 'bg-night-raised font-medium text-white'
                        : 'text-night-text hover:bg-night-raised hover:text-white'
                    }`}
                  >
                    <Icon className={`h-5 w-5 shrink-0 ${active ? 'text-lavender' : 'text-night-muted'}`} />
                    <span className="min-w-0 wrap-break-word">{t(i.label)}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}
