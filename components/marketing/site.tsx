import Link from 'next/link';
import type { ComponentProps, ReactNode } from 'react';
import { LanguageSwitcher } from '@/components/i18n/language-switcher';
import { ButtonLink } from '@/components/ui/button-link';
import { ArrowRightIcon } from '@/components/ui/icons';
import { Logo } from '@/components/ui/logo';
import { getT } from '@/lib/i18n/server';
import { MainNav, MobileMenu } from './site-nav';

/** The shared page frame: header, sections and footer line up on it. */
export const frameClass = 'mx-auto w-full max-w-[93rem] px-5 sm:px-8 lg:px-11';

// prettier-ignore
const FOOTER = [ /* i18n */
  {
    title: 'Product',
    links: [
      { label: 'How it works', href: '/how-it-works' },
      { label: 'Features', href: '/features' },
      { label: 'Pricing', href: '/pricing' },
      { label: 'UK PIF', href: '/uk-cosmetics-pif' },
      { label: 'EU PIF', href: '/eu-cosmetics-pif' },
      { label: 'FAQ', href: '/faq' },
    ],
  },
  {
    title: 'Company',
    links: [
      { label: 'About', href: '/about' },
      { label: 'Contact', href: '/contact' },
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

/** A white bar that floats on the page background. */
export async function SiteHeader() {
  const t = await getT();
  return (
    <header className="relative z-20 px-3 pt-3 sm:px-6 sm:pt-5">
      <div className="mx-auto flex w-full max-w-[90rem] items-center justify-between gap-x-5 rounded-xl border border-line bg-surface px-3.5 py-2.5 shadow-float sm:px-5">
        <Link href="/" className="shrink-0 rounded-sm">
          <Logo variant="compact" className="h-9 w-auto sm:h-10" priority />
        </Link>
        <MainNav />
        <div className="hidden items-center gap-2 xl:flex">
          <LanguageSwitcher />
          <ButtonLink href="/sign-in" variant="secondary">
            {t('Sign in')}
          </ButtonLink>
          <ButtonLink href="/register">
            {t('Get started free')}
            <ArrowRightIcon className="h-4 w-4 shrink-0" />
          </ButtonLink>
        </div>
        <MobileMenu />
      </div>
    </header>
  );
}

export async function SiteFooter() {
  const t = await getT();
  return (
    <footer className="on-dark mt-auto bg-grape text-grape-text">
      <div className={`${frameClass} grid gap-x-12 gap-y-10 py-12 lg:grid-cols-[5fr_8fr] lg:py-14`}>
        <div className="flex flex-col items-start gap-5">
          <Logo tone="reverse" variant="full" className="h-14 w-auto" />
          <p className="max-w-[52ch] text-sm leading-relaxed">
            {t(
              'PIF Studio helps you prepare and organise Product Information File documentation. It does not replace your Responsible Person or a qualified safety assessor, and it does not decide whether a product is safe or meets the law.',
            )}
          </p>
          <LanguageSwitcher look="footer" />
        </div>
        <nav aria-label={t('Footer')} className="grid grid-cols-2 gap-8 md:grid-cols-3">
          {FOOTER.map((group) => (
            <div key={group.title}>
              <h2 className="text-base tracking-normal text-white">{t(group.title)}</h2>
              <ul className="mt-2.5">
                {group.links.map((l) => (
                  <li key={l.href}>
                    <Link
                      href={l.href}
                      className="inline-block py-1.5 text-[0.9375rem] underline-offset-4 hover:text-white hover:underline"
                    >
                      {t(l.label)}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </div>
    </footer>
  );
}

/** Shown on every public page until the site is reviewed and published. */
export async function DraftBanner() {
  const t = await getT();
  return (
    <p role="note" className="bg-plum-100 px-5 py-2 text-center text-sm text-plum-900">
      {t(
        'Preview: this website is a draft and is not published. Its content awaits review, and some features described here are not yet switched on.',
      )}
    </p>
  );
}

/** A full-width stripe of a public page. Cream is the page itself; white stripes stand between. */
export function Band({
  tone = 'sand',
  children,
  className = '',
  ...props
}: ComponentProps<'section'> & { tone?: 'sand' | 'white' }) {
  return (
    <section {...props} className={tone === 'white' ? 'border-y border-line bg-surface' : ''}>
      <div className={`${frameClass} py-14 lg:py-20 ${className}`}>{children}</div>
    </section>
  );
}

export const bandTitle = 'text-[1.625rem] leading-tight sm:text-[1.875rem]';

/** A public page: the intro on cream, then its sections on white. */
export function MarketingPage({
  title,
  lead,
  actions,
  note,
  children,
}: {
  title: string;
  lead?: ReactNode;
  actions?: ReactNode;
  /** A review note that belongs to the whole page. */
  note?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <>
      <div className={`${frameClass} flex flex-col items-start gap-5 pt-12 pb-12 sm:pt-16 sm:pb-14`}>
        <h1 className="max-w-[28ch] text-[2.125rem] leading-[1.12] sm:text-[3rem]">{title}</h1>
        {lead && <p className="max-w-[62ch] text-lg text-muted">{lead}</p>}
        {actions}
        {note}
      </div>
      {children && (
        <div className="border-t border-line bg-surface">
          <div className={`${frameClass} pb-10 *:first:border-t-0`}>{children}</div>
        </div>
      )}
    </>
  );
}

/** Heading on the left, content on the right; stacked on small screens. */
export function Section({
  id,
  title,
  lead,
  children,
}: {
  id?: string;
  title: string;
  lead?: ReactNode;
  children: ReactNode;
}) {
  const headingId = id && `${id}-title`;
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      className="grid gap-x-16 gap-y-6 border-t border-line py-12 lg:grid-cols-[4fr_8fr] lg:py-16"
    >
      <div className="flex flex-col gap-3">
        <h2 id={headingId} className={`max-w-[22ch] ${bandTitle}`}>
          {title}
        </h2>
        {lead && <div className="max-w-[46ch] text-muted">{lead}</div>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

/** A note that content awaits professional or legal review (always visible, never hidden). */
export function ReviewNote({ children }: { children: ReactNode }) {
  return (
    <p role="note" className="max-w-[80ch] rounded-xl bg-amber-100/70 px-4 py-3 text-amber-900">
      {children}
    </p>
  );
}
