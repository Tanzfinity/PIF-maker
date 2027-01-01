import type { Metadata } from 'next';
import { MarketPage } from '@/components/marketing/market-page';
import { getT } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('EU cosmetics PIF') };
}

export default async function EuPage() {
  const t = await getT();
  return (
    <MarketPage
      title={t('Product Information Files in the EU')}
      lead={t('PIF Studio keeps a separate regulatory profile for the European Union.')}
      law={[
        t('In the European Union, cosmetic products are governed by Regulation (EC) No 1223/2009.'),
        t('PIF Studio’s EU profile is a draft until reviewed by a qualified professional.'),
      ]}
      notification={[
        t(
          'For the European Union, the notification reference is a CPNP reference (Cosmetic Products Notification Portal).',
        ),
      ]}
    />
  );
}
