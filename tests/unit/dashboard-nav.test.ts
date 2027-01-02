import { describe, expect, it } from 'vitest';
import { activeHref, NAV_ITEMS, NAV_SECTIONS } from '@/components/dashboard/nav-items';

describe('dashboard navigation', () => {
  it('maps each label to its route', () => {
    expect(Object.fromEntries(NAV_ITEMS.map((i) => [i.label, i.href]))).toEqual({
      Dashboard: '/dashboard',
      PIFs: '/dashboard/pifs',
      Products: '/dashboard/products',
      Documents: '/dashboard/documents',
      'Change history': '/dashboard/history',
      Organisation: '/dashboard/business',
      Users: '/dashboard/members',
      'Billing & Credits': '/dashboard/credits',
      Settings: '/dashboard/settings',
    });
  });

  it('keeps two groups in the order of the approved picture', () => {
    expect(NAV_SECTIONS.map((s) => s.map((i) => i.label))).toEqual([
      ['Dashboard', 'PIFs', 'Products', 'Documents', 'Change history'],
      ['Organisation', 'Users', 'Billing & Credits', 'Settings'],
    ]);
  });

  it('leaves "Create PIF" to the pages and no longer uses the earlier labels', () => {
    const labels = NAV_ITEMS.map((i) => i.label);
    for (const old of [
      'Create PIF',
      'Overview',
      'My Products',
      'My PIF Library',
      'Credits and Subscription',
      'My Business',
      'Members',
    ]) {
      expect(labels).not.toContain(old);
    }
  });

  it.each([
    ['/dashboard', '/dashboard'],
    ['/dashboard/pifs/new', '/dashboard/pifs'],
    ['/dashboard/pifs', '/dashboard/pifs'],
    ['/dashboard/pifs/0b6c6d2e-0000-4000-8000-000000000000/3', '/dashboard/pifs'],
    ['/dashboard/products/abc/formulations/def', '/dashboard/products'],
    ['/dashboard/documents', '/dashboard/documents'],
    ['/dashboard/history', '/dashboard/history'],
    ['/dashboard/business', '/dashboard/business'],
    ['/dashboard/members', '/dashboard/members'],
    ['/dashboard/credits', '/dashboard/credits'],
    ['/dashboard/settings/account', '/dashboard/settings'],
    ['/dashboard/organisation', null],
    ['/dashboard/productsx', null],
  ])('marks %s as %s', (path, expected) => {
    expect(activeHref(path)).toBe(expected);
  });
});
