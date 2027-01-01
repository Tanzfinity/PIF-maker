import type { Metadata } from 'next';
import { LegalPlaceholder } from '@/components/marketing/legal-placeholder';
import { getT } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('Cookie policy'), robots: { index: false, follow: false } };
}

export default async function CookiesPage() {
  const t = await getT();
  return (
    <LegalPlaceholder
      href="/cookies"
      title={t('Cookie policy')}
      lead={t('This page will list the cookies PIF Studio uses and explain why.')}
    />
  );
}
