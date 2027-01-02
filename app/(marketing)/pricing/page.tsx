import type { Metadata } from 'next';
import { PlanCards, PriceNote } from '@/components/marketing/prices';
import { QuestionList, questionGroups } from '@/components/marketing/questions';
import { RowList } from '@/components/marketing/row-list';
import { frameClass, Section } from '@/components/marketing/site';
import { getT } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('Pricing') };
}

/** Every price and number comes from lib/plans/catalogue.ts (docs/architecture/product-places.md). */
export default async function PricingPage() {
  const t = await getT();
  const plans = questionGroups(t)[2];
  return (
    <>
      <div className={`${frameClass} pt-12 pb-14 sm:pt-16 lg:pb-20`}>
        <PlanCards
          title={
            <h1 className="text-[2.125rem] leading-[1.12] sm:text-[3rem]">{t('Pay for the products you keep')}</h1>
          }
          lead={
            <p className="text-lg text-muted">
              {t(
                'All plans have the same features. Only the number of products is different. A year costs the same as 10 months.',
              )}
            </p>
          }
        />
        <div className="mt-7">
          <PriceNote />
        </div>
      </div>
      <div className="border-t border-line bg-surface">
        <div className={`${frameClass} pb-10 *:first:border-t-0`}>
          <Section id="counting" title={plans.title}>
            <QuestionList items={plans.items} />
          </Section>
          <Section id="free" title={t('What never counts')}>
            <RowList
              items={[
                t('Drafts and saving incomplete records'),
                t('Editing, and new versions of a product that already counts'),
                t('Uploads, including your CPSR, when document upload opens'),
                t('Completeness checks and draft previews'),
                t('Downloads of documents you have generated'),
              ]}
            />
            <p className="mt-4 max-w-[70ch] text-sm text-muted">
              {t('Payment terms, cancellation and refund details will be published with the terms of service.')}
            </p>
          </Section>
        </div>
      </div>
    </>
  );
}
