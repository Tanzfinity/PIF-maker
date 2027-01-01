import type { Metadata } from 'next';
import { LegalPlaceholder } from '@/components/marketing/legal-placeholder';
import { getT } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('Privacy notice'), robots: { index: false, follow: false } };
}

export default async function PrivacyPage() {
  const t = await getT();
  return (
    <LegalPlaceholder
      href="/privacy"
      title={t('Privacy notice')}
      lead={t('This page will explain which personal data PIF Studio holds, why it holds it and what your rights are.')}
    />
  );
}
