'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { LanguageSwitcher } from '@/components/i18n/language-switcher';
import { MenuIcon } from '@/components/ui/icons';
import { useT } from '@/lib/i18n/client';

// prettier-ignore
const NAV = [ /* i18n */
  { label: 'Features', href: '/features' },
  { label: 'How it works', href: '/how-it-works' },
  { label: 'Pricing', href: '/pricing' },
  { label: 'UK PIF', href: '/uk-cosmetics-pif' },
  { label: 'EU PIF', href: '/eu-cosmetics-pif' },
  { label: 'FAQ', href: '/faq' },
];
// prettier-ignore
const ACCOUNT = [ /* i18n */
  { label: 'Sign in', href: '/sign-in' },
  { label: 'Get started free', href: '/register' },
];

/** Wide screens: one row of links, the current page marked. */
export function MainNav() {
  const t = useT();
  const path = usePathname();
  return (
    <nav aria-label={t('Main')} className="hidden xl:block">
      <ul className="flex flex-wrap items-center justify-center gap-x-0.5">
        {NAV.map((n) => (
          <li key={n.href}>
            <Link
              href={n.href}
              aria-current={path === n.href ? 'page' : undefined}
              className="block rounded-lg px-3 py-2 text-[0.9375rem] font-medium whitespace-nowrap text-plum-900 hover:bg-plum-50 aria-[current=page]:bg-lavender-100 aria-[current=page]:text-plum-800"
            >
              {t(n.label)}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Small screens: a native disclosure. Following a link or pressing Escape closes it. */
export function MobileMenu() {
  const t = useT();
  const path = usePathname();
  const menu = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    if (menu.current) menu.current.open = false;
  }, [path]);

  return (
    <details
      ref={menu}
      className="group xl:hidden"
      onKeyDown={(e) => {
        // Escape inside the language dialog closes only the dialog.
        if (e.key !== 'Escape' || !menu.current?.open || menu.current.querySelector(':popover-open')) return;
        menu.current.open = false;
        menu.current.querySelector('summary')?.focus();
      }}
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2 font-medium text-plum-900 group-open:bg-lavender-100 hover:bg-plum-50 [&::-webkit-details-marker]:hidden">
        <MenuIcon />
        {t('Menu')}
      </summary>
      <nav
        aria-label={t('Main (small screens)')}
        className="absolute inset-x-3 top-full z-20 mt-2 rounded-xl border border-line bg-surface px-5 pt-2 pb-5 shadow-float sm:inset-x-6"
      >
        <ul className="flex flex-col">
          {[...NAV, ...ACCOUNT].map((n) => (
            <li key={n.href} className="border-b border-line">
              <Link
                href={n.href}
                aria-current={path === n.href ? 'page' : undefined}
                className="block py-3 hover:text-plum-700 aria-[current=page]:font-semibold aria-[current=page]:text-plum-900"
              >
                {t(n.label)}
              </Link>
            </li>
          ))}
        </ul>
        <div className="mt-4">
          <LanguageSwitcher />
        </div>
      </nav>
    </details>
  );
}
