import type { Metadata } from 'next';
import { PackTable, PlanTable, PriceNote } from '@/components/marketing/prices';
import { RowList } from '@/components/marketing/row-list';
import { MarketingPage, Section } from '@/components/marketing/site';
import { ButtonLink } from '@/components/ui/button-link';
import { getT } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('Pricing') };
}

/**
 * Plans and packs come from the central pricing configuration (lib/marketing/pricing.ts). The
 * free signup credits (D63) are not mentioned: the `signup_credits` switch is off.
 */
export default async function PricingPage() {
  const t = await getT();
  return (
    <MarketingPage
      title={t('Simple pricing, monthly')}
      lead={t(
        'Every plan has the same features. Plans differ only in the number of PIF credits included each month. Prices are in pounds sterling.',
      )}
      actions={<ButtonLink href="/register">{t('Register for free')}</ButtonLink>}
      note={<PriceNote />}
    >
      <Section id="plans" title={t('Plans')} lead={t('Monthly billing only. Annual plans are not offered.')}>
        <PlanTable />
        <p className="mt-4 max-w-[70ch] text-sm text-muted">
          {t(
            'A free account lets you create product drafts and come back to saved work. It has no monthly credits: you would buy a credit pack when you need a final PDF.',
          )}
        </p>
      </Section>

      <Section
        id="packs"
        title={t('Credit packs')}
        lead={t(
          'One-time purchases, with or without a subscription. Purchased credits are kept separately from included monthly credits and remain available if a subscription ends.',
        )}
      >
        <PackTable />
      </Section>

      <Section id="credit-use" title={t('When a credit is used')}>
        <div className="flex max-w-[70ch] flex-col gap-3">
          <p>{t('Only generating the final PDF of a new major version of a PIF uses one credit.')}</p>
          <p>
            {t(
              'A new major version is needed when the product or its regulatory identity actually changes, for example its ingredients and concentrations, its manufacturer, its Responsible Person or its claims.',
            )}
          </p>
          <p>
            {t(
              'You see an itemised review and confirm before any credit is used. Corrections of spelling and data-entry mistakes are free.',
            )}
          </p>
        </div>
      </Section>

      <Section id="free" title={t('Always free')}>
        <RowList
          items={[
            t('Drafts and saving incomplete records'),
            t('Editing and minor revisions'),
            t('Uploads, including your CPSR, when document upload opens'),
            t('Completeness checks and draft previews'),
            t('Downloads of documents you have generated'),
          ]}
        />
        <p className="mt-4 max-w-[70ch] text-sm text-muted">
          {t('Payment terms, cancellation and refund details will be published with the terms of service.')}
        </p>
      </Section>
    </MarketingPage>
  );
}
