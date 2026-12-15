import { Suspense } from 'react';
import type { Metadata } from 'next';
import { CreditSummaryCard } from '@/components/dashboard/credit-summary';
import { formatGBP, loadPricing } from '@/lib/payments/pricing';

export const metadata: Metadata = { title: 'Credits and Subscription' };

export default function CreditsPage() {
  const prices = loadPricing();
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <h1 className="text-2xl font-semibold">Credits and Subscription</h1>
      <Suspense fallback={<div className="h-24 rounded-lg border border-ink/10 bg-white" />}>
        <CreditSummaryCard />
      </Suspense>
      <section className="rounded-lg border border-ink/10 bg-white p-6">
        <h2 className="mb-3 font-medium">Prices</h2>
        <ul className="grid gap-2 text-sm sm:grid-cols-2">
          {prices.map((p) => (
            <li key={p.key} className="flex justify-between border-b border-ink/5 py-1">
              <span>
                {p.kind === 'subscription'
                  ? `${p.interval === 'year' ? 'Annual' : 'Monthly'} plan (5 credits each month)`
                  : `${p.credits} PIF credit${p.credits > 1 ? 's' : ''}`}
              </span>
              <span className="font-medium">
                {formatGBP(p.amountMinor)}
                {p.interval ? `/${p.interval}` : ''}
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-ink/60">
          Checkout opens in a later release. Purchased credits do not expire while your account is active.
        </p>
      </section>
    </div>
  );
}
