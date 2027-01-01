/**
 * Dashboard navigation data (CLAUDE.md §5). "Create PIF" is a page action, not a section, so it is
 * not listed here. Kept free of JSX so the mapping is unit-tested (tests/unit/dashboard-nav.test.ts).
 */
export type NavItem = { label: string; href: string; exact?: boolean };

/** Flat navigation in three groups, separated by space in the sidebar. */
export const NAV_SECTIONS: NavItem[][] = [
  /* i18n */
  [
    { label: 'Dashboard', href: '/dashboard', exact: true },
    { label: 'PIFs', href: '/dashboard/pifs' },
    { label: 'Products', href: '/dashboard/products' },
    { label: 'Documents', href: '/dashboard/documents' },
    { label: 'Change history', href: '/dashboard/history' },
  ],
  [
    { label: 'Organisation', href: '/dashboard/business' },
    { label: 'Users', href: '/dashboard/members' },
    { label: 'Billing & Credits', href: '/dashboard/credits' },
  ],
  [{ label: 'Settings', href: '/dashboard/settings' }],
];

export const NAV_ITEMS: NavItem[] = NAV_SECTIONS.flat();

/** The item for a path: an exact match or the section the path belongs to. */
export function activeHref(pathname: string): string | null {
  const item = NAV_ITEMS.find((i) => pathname === i.href || (!i.exact && pathname.startsWith(`${i.href}/`)));
  return item?.href ?? null;
}
