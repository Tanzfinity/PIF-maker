import { Suspense } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { CreditSummaryCard } from '@/components/dashboard/credit-summary';
import { Card } from '@/components/ui/form';
import { StatusBadges } from '@/components/pif/status-badges';
import { userClient } from '@/lib/database/server';
import { currentOrg } from '@/lib/pif/context';
import type { CpsrStatus, DocumentationStatus, LifecycleStatus } from '@/lib/regulatory/status';

export const metadata: Metadata = { title: 'Overview' };

const fmt = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/London' }).format(
    new Date(iso),
  );

const ACTIVITY: Record<string, string> = {
  'document.uploaded': 'Document uploaded',
  'document.promoted': 'Document checked and available',
  'document.rejected': 'Upload rejected',
  'document.downloaded': 'Document downloaded',
  'document.replacement_requested': 'Replacement started',
  'document.deletion_requested': 'Document deletion requested',
  'cpsr.declared': 'CPSR declaration confirmed',
  'data_export.requested': 'Data export requested',
  'data_export.downloaded': 'Data export downloaded',
  'account_closure.requested': 'Account closure requested',
};

export default async function OverviewPage() {
  const { org } = await currentOrg();
  const db = await userClient();
  const [{ data: records }, { count: products }, { data: activity }] = await Promise.all([
    db
      .from('pif_records')
      .select(
        'id, market, lifecycle_status, documentation_status, cpsr_status, current_step, updated_at, products(name)',
      )
      .eq('organisation_id', org.organisationId)
      .order('updated_at', { ascending: false })
      .limit(5),
    db
      .from('products')
      .select('id', { count: 'exact', head: true })
      .eq('organisation_id', org.organisationId)
      .is('archived_at', null),
    // Audit entries are visible to admins only (RLS); others simply see none.
    db
      .from('audit_logs')
      .select('id, action, created_at')
      .eq('organisation_id', org.organisationId)
      .order('created_at', { ascending: false })
      .limit(8),
  ]);
  const recent = (records ?? []) as unknown as {
    id: string;
    market: string;
    lifecycle_status: LifecycleStatus;
    documentation_status: DocumentationStatus;
    cpsr_status: CpsrStatus;
    current_step: number;
    updated_at: string;
    products: { name: string } | null;
  }[];
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <h1 className="text-2xl font-semibold">Overview</h1>
      <Suspense fallback={<div className="h-24 rounded-lg border border-ink/10 bg-white" />}>
        <CreditSummaryCard />
      </Suspense>
      <Card
        title="Recent PIFs"
        actions={
          <Link href="/dashboard/pifs/new" className="text-sm underline">
            Create PIF
          </Link>
        }
      >
        <ul className="flex flex-col divide-y divide-ink/5 text-sm" data-testid="recent-pifs">
          {recent.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <Link href={`/dashboard/pifs/${r.id}/${r.current_step || 1}`} className="font-medium hover:underline">
                {r.products?.name} · {r.market}
              </Link>
              <StatusBadges {...r} />
            </li>
          ))}
          {recent.length === 0 && (
            <li className="py-2 text-ink/60">
              {products ? 'No PIF started yet.' : 'Start by adding a product in My Products.'}
            </li>
          )}
        </ul>
      </Card>
      {(activity ?? []).length > 0 && (
        <Card title="Recent activity">
          <ul className="flex flex-col gap-1 text-sm" data-testid="recent-activity">
            {(activity ?? []).map((a) => (
              <li key={a.id} className="flex justify-between gap-4">
                <span>
                  {ACTIVITY[a.action as string] ?? String(a.action).replaceAll('.', ' ').replaceAll('_', ' ')}
                </span>
                <span className="text-ink/60">{fmt(a.created_at as string)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <p className="text-sm text-ink/70">
        PIF Studio helps you prepare and organise documentation. It does not replace your Responsible Person or safety
        assessor: a qualified safety assessor must complete and sign your CPSR.
      </p>
    </div>
  );
}
