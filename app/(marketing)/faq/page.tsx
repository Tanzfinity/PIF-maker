import type { Metadata } from 'next';
import { QuestionList, questionGroups } from '@/components/marketing/questions';
import { MarketingPage, Section } from '@/components/marketing/site';
import { getT } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('FAQ') };
}

export default async function FaqPage() {
  const t = await getT();
  return (
    <MarketingPage title={t('Frequently asked questions')}>
      {questionGroups(t).map((g) => (
        <Section key={g.title} title={g.title}>
          <QuestionList items={g.items} />
        </Section>
      ))}
    </MarketingPage>
  );
}
