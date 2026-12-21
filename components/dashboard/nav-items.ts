/**
 * Dashboard navigation data (CLAUDE.md §5, Batch 2B). Labels follow the reference layouts; the
 * route paths are unchanged. Kept free of JSX so the mapping is unit-tested
 * (tests/unit/dashboard-nav.test.ts).
 */
export type NavIcon = 'home' | 'plus' | 'document' | 'box' | 'building' | 'users' | 'card' | 'settings';

export type NavItem = { label: string; href: string; icon: NavIcon; exact?: boolean };

/** Flat navigation in three groups, separated by dividers in the sidebar. */
export const NAV_SECTIONS: NavItem[][] = [
  [
    { label: 'Dashboard', href: '/dashboard', icon: 'home', exact: true },
    { label: 'Create PIF', href: '/dashboard/pifs/new', icon: 'plus', exact: true },
    { label: 'PIFs', href: '/dashboard/pifs', icon: 'document' },
    { label: 'Products', href: '/dashboard/products', icon: 'box' },
  ],
  [
    { label: 'Organisation', href: '/dashboard/business', icon: 'building' },
    { label: 'Users', href: '/dashboard/members', icon: 'users' },
    { label: 'Billing & Credits', href: '/dashboard/credits', icon: 'card' },
  ],
  [{ label: 'Settings', href: '/dashboard/settings', icon: 'settings' }],
];

export const NAV_ITEMS: NavItem[] = NAV_SECTIONS.flat();

/** The item for a path: an exact match, otherwise the longest matching section prefix. */
export function activeHref(pathname: string): string | null {
  let best: string | null = null;
  for (const item of NAV_ITEMS) {
    const hit = item.exact ? pathname === item.href : pathname === item.href || pathname.startsWith(`${item.href}/`);
    if (hit && (!best || item.href.length > best.length)) best = item.href;
  }
  // "Create PIF" owns /dashboard/pifs/new only; "PIFs" owns every other PIF page.
  return best;
}
