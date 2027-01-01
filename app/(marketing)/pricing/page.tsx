import type { Metadata } from 'next';
import Link from 'next/link';
import { PageIntro } from '@/components/marketing/site';
import { buttonClass } from '@/components/ui/form';
import { CheckIcon } from '@/components/ui/icons';
import { advertisedPricing } from '@/lib/marketing/pricing';
import { formatGBP } from '@/lib/payments/pricing';

export const metadata: Metadata = { title: 'Pricing' };

const FREE_ACTIONS = [
  'Drafts and saving incomplete records',
  'Editing and minor revisions',
  'Uploads, including your CPSR',
  'Completeness checks and draft previews',
  'Downloads of documents you have generated',
];

/**
 * Plans and packs come from the central pricing configuration (lib/marketing/pricing.ts). The
 * free signup credits (D63) are not mentioned: the `signup_credits` switch is off.
 */
export default function PricingPage() {
  const { plans, packs } = advertisedPricing();
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-14 px-6 py-16">
      <PageIntro
        eyebrow="Pricing"
        title="Simple pricing, monthly"
        lead="Every plan has the same features. Plans differ only in the number of PIF credits included each month. Prices are in pounds sterling."
      />

      <section aria-labelledby="plans" className="flex flex-col gap-6">
        <h2 id="plans" className="text-2xl">
          Plans
        </h2>
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5" data-testid="pricing-plans">
          <li className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-6">
            <h3 className="font-semibold tracking-tight text-xl text-plum-900">Free</h3>
            <p className="font-semibold tracking-tight text-3xl text-plum-900">£0</p>
            <p className="text-sm text-muted">
              Register, create product drafts, store documents and download what you have saved. No monthly credits: buy
              a credit pack when you need a final PDF.
            </p>
          </li>
          {plans.map((p) => (
            <li key={p.key} className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-6">
              <h3 className="font-semibold tracking-tight text-xl text-plum-900">{p.name}</h3>
              <p className="font-semibold tracking-tight text-3xl text-plum-900">
                {formatGBP(p.amountMinor)}
                <span className="font-sans text-sm text-muted"> / month</span>
              </p>
              <p className="text-sm text-muted">{p.credits} PIF credits included each month.</p>
            </li>
          ))}
        </ul>
        <p className="text-sm text-muted">Monthly billing only. Annual plans are not offered.</p>
      </section>

      <section aria-labelledby="packs" className="flex flex-col gap-6">
        <h2 id="packs" className="text-2xl">
          Credit packs
        </h2>
        <p className="max-w-3xl text-muted">
          One-time purchases, with or without a subscription. Purchased credits are kept separately from included
          monthly credits and remain available if a subscription ends.
        </p>
        <div className="overflow-x-auto rounded-lg border border-line bg-surface">
          <table className="w-full text-left text-sm" data-testid="pricing-packs">
            <caption className="sr-only">Credit pack prices</caption>
            <thead>
              <tr className="border-b border-line text-xs text-muted">
                <th scope="col" className="px-6 py-3 font-medium">
                  Pack
                </th>
                <th scope="col" className="px-6 py-3 font-medium">
                  Price
                </th>
              </tr>
            </thead>
            <tbody>
              {packs.map((p) => (
                <tr key={p.key} className="border-b border-line last:border-0">
                  <td className="px-6 py-3">
                    {p.credits} PIF credit{p.credits === 1 ? '' : 's'}
                  </td>
                  <td className="px-6 py-3 font-medium text-plum-900">{formatGBP(p.amountMinor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="credit-use" className="grid gap-8 lg:grid-cols-2">
        <div className="flex flex-col gap-3">
          <h2 id="credit-use" className="text-2xl">
            When a credit is used
          </h2>
          <p className="text-muted">
            Only generating the final PDF of a new major version of a PIF uses one credit. A new major version is needed
            when the product or its regulatory identity actually changes, for example its ingredients and
            concentrations, its manufacturer, its Responsible Person or its claims. You see an itemised review and
            confirm before any credit is used. Corrections of spelling and data-entry mistakes are free.
          </p>
        </div>
        <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-6">
          <h3 className="font-medium text-plum-900">Always free</h3>
          <ul className="flex flex-col gap-2 text-sm">
            {FREE_ACTIONS.map((a) => (
              <li key={a} className="flex items-start gap-2">
                <CheckIcon className="mt-0.5 h-4 w-4 shrink-0 text-sage-800" />
                {a}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <p className="text-sm text-muted">
        Prices are test prices for the preview and are not final. Payment terms, cancellation and refund details will be
        published with the terms of service.
      </p>
      <div>
        <Link href="/register" className={buttonClass('primary', 'px-5 py-2.5')}>
          Register for free
        </Link>
      </div>
    </div>
  );
}
