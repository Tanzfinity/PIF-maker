import type { Metadata } from 'next';
import { LegalPlaceholder } from '@/components/marketing/legal-placeholder';
import { getT } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('Regulatory disclaimer'), robots: { index: false, follow: false } };
}

export default async function RegulatoryDisclaimerPage() {
  const t = await getT();
  return (
    <LegalPlaceholder
      href="/regulatory-disclaimer"
      title={t('Regulatory disclaimer')}
      lead={t('This page will explain what PIF Studio checks, what it does not check and who stays responsible.')}
    />
  );
}
