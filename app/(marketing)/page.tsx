import { Checklist } from '@/components/marketing/checklist';
import { FeatureCards } from '@/components/marketing/feature-cards';
import { Markets } from '@/components/marketing/markets';
import { PlanCards, PriceNote } from '@/components/marketing/prices';
import { QuestionList, questionGroups } from '@/components/marketing/questions';
import { Band, bandTitle, frameClass } from '@/components/marketing/site';
import { ButtonLink } from '@/components/ui/button-link';
import { ArrowRightIcon, ListIcon, CheckRingIcon } from '@/components/ui/icons';
import { TextLink } from '@/components/ui/text-link';
import { getT } from '@/lib/i18n/server';

export default async function Home() {
  const t = await getT();
  const [documentation, documents] = questionGroups(t);
  // One sentence, so that each language keeps its own word order; <b> marks the coloured words.
  const [before, marked, after] = t('How much of your <b>Product Information File</b> do you already have?').split(
    /<\/?b>/,
  );

  return (
    <>
      <div
        className={`${frameClass} grid items-center gap-x-16 gap-y-12 pt-12 pb-14 *:min-w-0 lg:grid-cols-[6fr_7fr] lg:pt-16 lg:pb-20`}
      >
        <div className="flex flex-col items-start gap-6">
          <h1 className="text-[2.375rem] leading-[1.1] text-pretty sm:text-[3.25rem] xl:text-[3.5rem]">
            {before}
            <span className="violet-text">{marked}</span>
            {after}
          </h1>
          <p className="max-w-[46ch] text-lg text-muted">
            {t(
              'UK and EU cosmetics rules ask for a Product Information File (PIF) for each cosmetic product. Tick what you already have, and see what is missing.',
            )}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <ButtonLink href="/register" className="px-5! py-2.5!">
              {t('Create a free account')}
              <ArrowRightIcon className="h-4.5 w-4.5 shrink-0" />
            </ButtonLink>
            <ButtonLink href="/how-it-works" variant="secondary" className="px-5! py-2.5!">
              <ListIcon className="h-5 w-5 shrink-0" />
              {t('See how it works')}
            </ButtonLink>
          </div>
          <p className="flex gap-2.5 text-[0.9375rem] text-muted">
            <CheckRingIcon className="mt-0.5 h-4.5 w-4.5 shrink-0 text-sage-800" />
            {t('Preparing a PIF is free')}
          </p>
        </div>
        <Checklist />
      </div>

      <Band id="who" aria-labelledby="who-title" className="pt-4! lg:pt-6!">
        <h2 id="who-title" className={bandTitle}>
          {t('What PIF Studio does, and what stays with people')}
        </h2>
        <p className="mt-2 mb-9 max-w-[70ch] text-muted">
          {t('PIF Studio keeps the file in order. People stay responsible for what is in it.')}
        </p>
        <FeatureCards />
      </Band>

      <Band id="markets" aria-labelledby="markets-title" tone="white">
        <div className="grid gap-x-16 gap-y-8 lg:grid-cols-[4fr_9fr]">
          <div className="flex flex-col gap-3">
            <h2 id="markets-title" className={bandTitle}>
              {t('One product, a separate file for each market')}
            </h2>
            <p className="max-w-[46ch] text-muted">
              {t('Each market has its own list, so you can see what is missing for each one.')}
            </p>
          </div>
          <Markets />
        </div>
      </Band>

      <Band id="pricing" aria-labelledby="pricing-title">
        <PlanCards
          title={
            <h2 id="pricing-title" className={bandTitle}>
              {t('Plans that grow with your products')}
            </h2>
          }
          lead={
            <p className="text-muted">
              {t(
                'All plans have the same features. Only the number of products is different. A year costs the same as 10 months.',
              )}
            </p>
          }
        />
        <div className="mt-7 flex flex-col items-start gap-2">
          <PriceNote />
          <TextLink href="/pricing">{t('What counts as a product?')}</TextLink>
        </div>
      </Band>

      <Band id="questions" aria-labelledby="questions-title" tone="white">
        <div className="grid gap-x-16 gap-y-8 lg:grid-cols-[4fr_9fr]">
          <div className="flex flex-col items-start gap-3">
            <h2 id="questions-title" className={bandTitle}>
              {t('Questions people ask first')}
            </h2>
            <TextLink href="/faq">{t('All questions and answers')}</TextLink>
          </div>
          <QuestionList items={[...documentation.items, documents.items[0]]} />
        </div>
      </Band>
    </>
  );
}
