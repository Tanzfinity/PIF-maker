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

type Item = { label: string; href: string; icon: ReactNode; exact?: boolean };

// Dashboard navigation (CLAUDE.md §5): the seven customer sections, plus Members under the
// organisation group. Labels are stable (tests and help text refer to them).
export const NAV_GROUPS: { heading: string; items: Item[] }[] = [
  {
    heading: 'Workspace',
    items: [
      { label: 'Overview', href: '/dashboard', icon: <HomeIcon />, exact: true },
      { label: 'Create PIF', href: '/dashboard/pifs/new', icon: <PlusIcon />, exact: true },
      { label: 'My PIF Library', href: '/dashboard/pifs', icon: <DocumentIcon /> },
      { label: 'My Products', href: '/dashboard/products', icon: <BoxIcon /> },
    ],
  },
  {
    heading: 'Organisation',
    items: [
      { label: 'My Business', href: '/dashboard/business', icon: <BuildingIcon /> },
      { label: 'Members', href: '/dashboard/members', icon: <UsersIcon /> },
      { label: 'Credits and Subscription', href: '/dashboard/credits', icon: <CardIcon /> },
    ],
  },
  {
    heading: 'Account',
    items: [{ label: 'Settings', href: '/dashboard/settings', icon: <SettingsIcon /> }],
  },
];

/** The item for a path: an exact match, otherwise the longest matching section prefix. */
export function activeHref(pathname: string): string | null {
  let best: string | null = null;
  for (const item of NAV_GROUPS.flatMap((g) => g.items)) {
    const hit = item.exact ? pathname === item.href : pathname === item.href || pathname.startsWith(`${item.href}/`);
    if (hit && (!best || item.href.length > best.length)) best = item.href;
  }
  // "Create PIF" owns /dashboard/pifs/new only; the library owns every other PIF page.
  return best;
}

export function DashboardNav({ onNavigate }: { onNavigate?: () => void }) {
  const current = activeHref(usePathname());
  return (
    <nav aria-label="Dashboard" className="flex flex-col gap-6 text-sm">
      {NAV_GROUPS.map((g) => (
        <div key={g.heading} className="flex flex-col gap-1">
          <p className="px-3 pb-1 text-[0.6875rem] font-medium tracking-[0.12em] text-lavender uppercase">
            {g.heading}
          </p>
          <ul className="flex flex-col gap-0.5">
            {g.items.map((i) => {
              const active = current === i.href;
              return (
                <li key={i.href}>
                  <Link
                    href={i.href}
                    onClick={onNavigate}
                    aria-current={active ? 'page' : undefined}
                    className={`relative flex items-center gap-3 rounded-md px-3 py-2 transition-colors focus-visible:outline-lavender ${
                      active
                        ? 'bg-lavender/20 text-white before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full before:bg-lavender'
                        : 'text-white/80 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    {i.icon}
                    {i.label}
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
