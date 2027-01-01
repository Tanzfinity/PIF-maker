import type { Metadata } from 'next';
import { MarketPage } from '@/components/marketing/market-page';
import { getT } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('UK cosmetics PIF') };
}

export default async function UkPage() {
  const t = await getT();
  return (
    <MarketPage
      title={t('Product Information Files in the UK')}
      lead={t(
        'PIF Studio keeps separate regulatory profiles for Great Britain and Northern Ireland: their requirements are not assumed to be identical.',
      )}
      law={[
        t('In Great Britain, cosmetic products are governed by the UK Cosmetics Regulation.'),
        t('In Northern Ireland, Regulation (EC) No 1223/2009 applies under the Windsor Framework.'),
        t('PIF Studio’s market profiles are drafts until reviewed by a qualified professional.'),
      ]}
      notification={[
        t(
          'Notification references are kept separate by market: an SCPN reference (Submit Cosmetic Product Notification) for Great Britain, and a CPNP reference (Cosmetic Products Notification Portal) for Northern Ireland.',
        ),
      ]}
    />
  );
}
