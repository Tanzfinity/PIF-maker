import { Suspense } from 'react';
import type { Metadata } from 'next';
import { CreditSummaryCard } from '@/components/dashboard/credit-summary';

export const metadata: Metadata = { title: 'Overview' };

export default function OverviewPage() {
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <h1 className="text-2xl font-semibold">Overview</h1>
      <Suspense fallback={<div className="h-24 rounded-lg border border-ink/10 bg-white" />}>
        <CreditSummaryCard />
      </Suspense>
      <p className="text-sm text-ink/70">
        Product records, the PIF wizard and document uploads arrive in the next release. Every PIF you prepare is
        documentation support only: a qualified safety assessor must complete and sign your CPSR.
      </p>
    </div>
  );
}
