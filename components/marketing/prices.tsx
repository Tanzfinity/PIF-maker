'use client';

import { useState } from 'react';
import { ButtonLink } from '@/components/ui/button-link';
import { CheckIcon } from '@/components/ui/icons';
import { useT } from '@/lib/i18n/client';
import type { Translate } from '@/lib/i18n/translate';
import { formatPrice } from '@/lib/marketing/pricing';
import { planAmount, PLANS, SCENTS_PER_PRODUCT, type Plan, type PlanInterval } from '@/lib/plans/catalogue';

/** Our own suggestion for most small makers. It is not a statement about other customers. */
const RECOMMENDED = 'maker';

/** The four plans with a switch between the monthly and the yearly price (lib/plans/catalogue.ts). */
export function PlanCards({ title, lead }: { title: React.ReactNode; lead: React.ReactNode }) {
  const t = useT();
  const [interval, setInterval] = useState<PlanInterval>('month');
  return (
    <div data-testid="pricing-plans">
      <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-5">
        <div className="flex max-w-[62ch] flex-col gap-2">
          {title}
          {lead}
        </div>
        <fieldset className="flex rounded-[0.625rem] bg-[#e6e6eb] p-1 text-[0.9375rem]">
          <legend className="sr-only">{t('Show')}</legend>
          <IntervalOption value="month" now={interval} onChoose={setInterval}>
            {t('Monthly')}
          </IntervalOption>
          <IntervalOption value="year" now={interval} onChoose={setInterval}>
            {t('Yearly')}
          </IntervalOption>
        </fieldset>
      </div>
      <ul className="mt-9 grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
        {PLANS.map((p) => (
          <PlanCard key={p.key} t={t} plan={p} interval={interval} />
        ))}
      </ul>
    </div>
  );
}

function IntervalOption({
  value,
  now,
  onChoose,
  children,
}: {
  value: PlanInterval;
  now: PlanInterval;
  onChoose: (v: PlanInterval) => void;
  children: React.ReactNode;
}) {
  return (
    <label className="cursor-pointer rounded-md px-4 py-1.5 font-medium text-muted has-checked:bg-surface has-checked:text-plum-900 has-checked:shadow-card has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-plum-600">
      <input
        type="radio"
        name="price-interval"
        value={value}
        checked={now === value}
        onChange={() => onChoose(value)}
        autoComplete="off"
        className="sr-only"
      />
      {children}
    </label>
  );
}

function PlanCard({ t, plan, interval }: { t: Translate; plan: Plan; interval: PlanInterval }) {
  const free = plan.key === 'free';
  const recommended = plan.key === RECOMMENDED;
  const points = free
    ? [
        t('{count} finished PIFs in total', { count: plan.products }),
        t('{count} finished labels in total', { count: plan.products }),
        t('All features'),
      ]
    : [
        t('PIFs and labels for each product'),
        t('Up to {count} scents in one product', { count: SCENTS_PER_PRODUCT }),
        t('Later changes and downloads do not count again'),
        t('All features'),
      ];
  return (
    <li
      data-testid={`plan-card-${plan.key}`}
      className={`card flex flex-col ${recommended ? 'border-2 border-plum-700 bg-linear-to-b from-[#fbf8ff] to-[#f6f2fe]' : ''}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg">{free ? t('Free') : plan.name}</h3>
        {recommended && (
          <span className="rounded-full bg-plum-700 px-2.5 py-0.5 text-[0.8125rem] font-medium text-white">
            {t('Recommended')}
          </span>
        )}
      </div>
      <p className="mt-1 flex flex-wrap items-baseline gap-x-2" aria-live="polite">
        <span className="text-[2.5rem] leading-tight font-semibold tracking-tight text-plum-900">
          {formatPrice(planAmount(plan, interval), t.locale)}
        </span>
        <span className="text-muted">{interval === 'year' ? t('a year') : t('a month')}</span>
      </p>
      <p className="text-muted">
        {free ? t('To try PIF Studio') : t('{count} products at one time', { count: plan.products })}
      </p>
      <ul className="mt-5 mb-7 flex flex-col gap-3 border-t border-line pt-5 text-[0.9375rem]">
        {points.map((text) => (
          <li key={text} className="flex gap-2.5">
            <CheckIcon className="mt-0.5 h-4.5 w-4.5 shrink-0 text-sage-800" />
            <span className="min-w-0">{text}</span>
          </li>
        ))}
      </ul>
      <ButtonLink href="/register" variant={recommended ? 'primary' : 'secondary'} className="mt-auto w-full">
        {t('Get started free')}
        <span className="sr-only">: {free ? t('Free') : plan.name}</span>
      </ButtonLink>
    </li>
  );
}

/** Nothing can be bought yet: shown wherever prices are. */
export function PriceNote() {
  const t = useT();
  return (
    <p className="max-w-[80ch] text-sm text-muted">
      {t(
        'Prices are in pounds sterling. They are test prices for the preview and are not final. You cannot buy a plan yet, and final PDF generation is not yet switched on. Every account starts as a free account.',
      )}
    </p>
  );
}
