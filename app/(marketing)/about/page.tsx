import type { Metadata } from 'next';
import { RowList } from '@/components/marketing/row-list';
import { MarketingPage, ReviewNote, Section } from '@/components/marketing/site';
import { getT } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('About') };
}

export default async function AboutPage() {
  const t = await getT();
  return (
    <MarketingPage
      title={t('Documentation tools for independent cosmetics businesses')}
      lead={t(
        'The aim is simple, affordable software that keeps product records, formulations, supporting documents and PIF versions organised in one place, with clear sight of what is still missing.',
      )}
    >
      <Section
        title={t('Who it is for')}
        lead={t(
          'Businesses that prepare Product Information Files for Great Britain, Northern Ireland and the European Union.',
        )}
      >
        <RowList
          items={[
            t('Independent brands'),
            t('Handmade producers'),
            t('Skincare businesses'),
            t('Manufacturers'),
            t('Private-label businesses'),
          ]}
        />
      </Section>
      <Section title={t('Who is behind it')}>
        <ReviewNote>
          {t('Company details, team and contact information are to be confirmed before publication.')}
        </ReviewNote>
      </Section>
    </MarketingPage>
  );
}
