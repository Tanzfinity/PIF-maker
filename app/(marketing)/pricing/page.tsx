import type { Metadata } from 'next';
import Link from 'next/link';
import { PageIntro } from '@/components/marketing/site';
import { FreeAccountBand, PackCards, PlanCards, SharedFeatures, TestPriceNotice } from '@/components/marketing/pricing';
import { Section } from '@/components/marketing/sections';
import { buttonClass } from '@/components/ui/form';
import { CheckIcon } from '@/components/ui/icons';

export const metadata: Metadata = { title: 'Pricing' };

const FREE_ACTIONS = [
  'Drafts and saving incomplete records',
  'Editing and minor revisions',
  'Uploads, including your CPSR',
  'Completeness checks and draft previews',
  'Downloads of documents you have generated',
];

/**
 * Plans and packs come from the central pricing configuration (lib/marketing/pricing.ts). Nothing
 * here can be bought: there are no checkout links. The free signup credits (D63) are not mentioned:
 * the `signup_credits` switch is off.
 */
export default function PricingPage() {
  return (
    <>
      <section aria-labelledby="pricing-intro" className="border-b border-line">
        <div className="mx-auto flex max-w-7xl flex-col gap-8 px-6 py-16 sm:py-20">
          <PageIntro
            id="pricing-intro"
            eyebrow="Pricing"
            title="Simple monthly pricing"
            lead="Every plan has the same features. Plans differ only in the number of PIF credits included each month. Prices are in pounds sterling."
          />
          <TestPriceNotice className="max-w-3xl" />
        </div>
      </section>

      <Section labelledBy="plans">
        <div className="flex flex-col gap-8">
          <div className="flex flex-col gap-2">
            <h2 id="plans" className="text-3xl">
              Plans
            </h2>
            <p className="text-muted">Monthly billing only. Annual plans are not offered.</p>
          </div>
          <PlanCards />
          <FreeAccountBand />
          <SharedFeatures />
        </div>
      </Section>

      <Section labelledBy="packs" tone="surface">
        <div className="flex flex-col gap-8">
          <div className="flex max-w-3xl flex-col gap-3">
            <h2 id="packs" className="text-3xl">
              Credit packs
            </h2>
            <p className="text-muted">
              One-time packs, kept separately from included monthly credits. Purchased credits would remain available if
              a subscription ends. Packs cannot be bought yet.
            </p>
          </div>
          <PackCards />
        </div>
      </Section>

      <Section labelledBy="credit-use">
        <div className="grid gap-10 lg:grid-cols-2">
          <div className="flex flex-col gap-3">
            <h2 id="credit-use" className="text-3xl">
              When a credit is used
            </h2>
            <p className="leading-relaxed text-muted">
              Only generating the final PDF of a new major version of a PIF uses one credit. A new major version is
              needed when the product or its regulatory identity actually changes, for example its ingredients and
              concentrations, its manufacturer, its Responsible Person or its claims. You see an itemised review and
              confirm before any credit is used. Corrections of spelling and data-entry mistakes are free. Final PDF
              generation is not yet switched on.
            </p>
            <p className="text-sm text-muted">
              Payment terms, cancellation and refund details will be published with the terms of service.
            </p>
          </div>
          <div className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-6 sm:p-7">
            <h3 className="font-medium text-plum-900">Always free</h3>
            <ul className="flex flex-col gap-2.5 text-sm">
              {FREE_ACTIONS.map((a) => (
                <li key={a} className="flex items-start gap-2.5">
                  <CheckIcon className="mt-0.5 h-4 w-4 shrink-0 text-sage-800" />
                  {a}
                </li>
              ))}
            </ul>
          </div>
        </div>
        <div className="mt-12">
          <Link href="/register" className={buttonClass('primary', 'px-6 py-3')}>
            Create a free account
          </Link>
        </div>
      </Section>
    </>
  );
}
