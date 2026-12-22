import Link from 'next/link';
import { Logo } from '@/components/ui/logo';
import type { ReactNode } from 'react';
import { buttonClass } from '@/components/ui/form';
import { MenuIcon } from '@/components/ui/icons';

const NAV = [
  { label: 'How it works', href: '/how-it-works' },
  { label: 'Features', href: '/features' },
  { label: 'Pricing', href: '/pricing' },
  { label: 'UK PIF', href: '/uk-cosmetics-pif' },
  { label: 'EU PIF', href: '/eu-cosmetics-pif' },
  { label: 'FAQ', href: '/faq' },
];

const FOOTER_GROUPS = [
  {
    title: 'Product',
    links: [
      { label: 'How it works', href: '/how-it-works' },
      { label: 'Features', href: '/features' },
      { label: 'Pricing', href: '/pricing' },
      { label: 'FAQ', href: '/faq' },
    ],
  },
  {
    title: 'Markets',
    links: [
      { label: 'UK Cosmetics PIF', href: '/uk-cosmetics-pif' },
      { label: 'EU Cosmetics PIF', href: '/eu-cosmetics-pif' },
    ],
  },
  {
    title: 'Company',
    links: [
      { label: 'About', href: '/about' },
      { label: 'Contact', href: '/contact' },
      { label: 'Sign in', href: '/sign-in' },
      { label: 'Register', href: '/register' },
    ],
  },
  {
    title: 'Legal',
    links: [
      { label: 'Terms', href: '/terms' },
      { label: 'Privacy', href: '/privacy' },
      { label: 'Cookies', href: '/cookies' },
      { label: 'Regulatory disclaimer', href: '/regulatory-disclaimer' },
    ],
  },
];

/** Public site header. The small-screen menu is a native disclosure (keyboard and screen-reader ready). */
export function SiteHeader() {
  return (
    <header className="border-b border-line bg-ivory">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-6 px-6 py-4">
        <Link href="/" className="shrink-0 rounded-sm">
          <Logo priority className="h-11 w-auto sm:h-12" />
        </Link>
        <nav aria-label="Main" className="hidden lg:block">
          <ul className="flex items-center gap-6 text-sm">
            {NAV.map((n) => (
              <li key={n.href}>
                <Link href={n.href} className="text-ink hover:text-plum-700 hover:underline underline-offset-4">
                  {n.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="hidden items-center gap-3 lg:flex">
          <Link href="/sign-in" className="text-sm text-plum-900 hover:underline underline-offset-4">
            Sign in
          </Link>
          <Link href="/register" className={buttonClass('primary')}>
            Register
          </Link>
        </div>
        <details className="relative lg:hidden">
          <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md p-2 text-plum-900 hover:bg-plum-50 [&::-webkit-details-marker]:hidden">
            <MenuIcon />
            <span className="text-sm">Menu</span>
          </summary>
          <nav
            aria-label="Main (small screens)"
            className="absolute right-0 z-20 mt-2 w-64 rounded-lg border border-line bg-surface p-3 shadow-lg"
          >
            <ul className="flex flex-col text-sm">
              {[...NAV, { label: 'Sign in', href: '/sign-in' }, { label: 'Register', href: '/register' }].map((n) => (
                <li key={n.href}>
                  <Link href={n.href} className="block rounded-md px-3 py-2 hover:bg-plum-50">
                    {n.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        </details>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="mt-auto bg-plum-900 text-white">
      <div className="mx-auto flex max-w-7xl flex-col gap-12 px-6 py-14 sm:py-16">
        <div className="grid gap-10 lg:grid-cols-[1.3fr_3fr]">
          <div className="flex flex-col gap-3">
            <Logo tone="reverse" variant="full" className="h-auto w-64 sm:w-72" />
            <p className="max-w-xs text-sm text-white/75">
              Product Information File documentation for Great Britain, Northern Ireland and the European Union.
            </p>
          </div>
          <nav aria-label="Footer" className="grid grid-cols-2 gap-8 sm:grid-cols-4">
            {FOOTER_GROUPS.map((g) => (
              <div key={g.title} className="flex flex-col gap-3">
                <h2 className="font-sans text-xs font-medium tracking-[0.16em] text-lavender uppercase">{g.title}</h2>
                <ul className="flex flex-col gap-2 text-sm">
                  {g.links.map((f) => (
                    <li key={f.href}>
                      <Link
                        href={f.href}
                        className="text-white/80 hover:text-white hover:underline focus-visible:outline-lavender"
                      >
                        {f.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>
        <div className="border-t border-white/15 pt-6">
          <p className="max-w-3xl text-xs leading-relaxed text-white/75">
            PIF Studio helps you prepare and organise Product Information File documentation. It does not replace your
            Responsible Person or a qualified safety assessor, and it does not decide whether a product is safe or meets
            the law.
          </p>
        </div>
      </div>
    </footer>
  );
}

/** Shown on every public page until the site is reviewed and published. */
export function DraftBanner() {
  return (
    <p role="note" className="bg-lavender-100 px-6 py-2 text-center text-xs text-plum-800">
      Preview: this website is a draft and is not published. Its content awaits review, and some features described here
      are not yet switched on.
    </p>
  );
}

/** Page intro for public pages: serif title and lead paragraph. */
export function PageIntro({
  eyebrow,
  title,
  lead,
  id,
}: {
  eyebrow?: string;
  title: string;
  lead?: ReactNode;
  id?: string;
}) {
  return (
    <div className="motion-rise flex max-w-3xl flex-col gap-4">
      {eyebrow && <p className="text-xs font-medium tracking-[0.16em] text-plum-700 uppercase">{eyebrow}</p>}
      <h1 id={id} className="text-4xl leading-[1.1] sm:text-[3.4rem]">
        {title}
      </h1>
      {lead && <p className="text-lg leading-relaxed text-muted">{lead}</p>}
    </div>
  );
}

/** A note that content awaits professional or legal review (always visible, never hidden). */
export function ReviewNote({ children }: { children: ReactNode }) {
  return (
    <p role="note" className="rounded-lg border border-amber-700/30 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      {children}
    </p>
  );
}
