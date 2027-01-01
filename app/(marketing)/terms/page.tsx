import type { Metadata } from 'next';
import { LegalPlaceholder } from '@/components/marketing/legal-placeholder';
import { getT } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('Terms of service'), robots: { index: false, follow: false } };
}

export default async function TermsPage() {
  const t = await getT();
  return (
    <LegalPlaceholder
      href="/terms"
      title={t('Terms of service')}
      lead={t(
        'This page will set out the agreement between you and PIF Studio, including payment, cancellation and refunds.',
      )}
    />
  );
}
