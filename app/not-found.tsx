import type { Metadata } from 'next';
import { ButtonLink } from '@/components/ui/button-link';
import { Logo } from '@/components/ui/logo';
import { getT } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('Page not found'), robots: { index: false, follow: false } };
}

export default async function NotFound() {
  const t = await getT();
  return (
    <main id="main-content" className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center gap-5 px-5 py-20">
      <Logo className="mb-6 h-11 w-auto self-start" />
      <h1 className="text-[2rem] leading-tight sm:text-4xl">{t('Page not found')}</h1>
      <p className="text-muted">
        {t('We could not find this page. The link may be out of date, or the item may belong to another organisation.')}
      </p>
      <div className="flex flex-wrap gap-3">
        <ButtonLink href="/dashboard">{t('Go to the dashboard')}</ButtonLink>
        <ButtonLink href="/" variant="secondary">
          {t('Home page')}
        </ButtonLink>
      </div>
    </main>
  );
}
