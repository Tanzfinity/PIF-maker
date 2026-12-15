import type { Metadata } from 'next';
import Link from 'next/link';
import { Card, PageTitle } from '@/components/ui/form';
import { StatusBadges } from '@/components/pif/status-badges';
import { userClient } from '@/lib/database/server';
import { currentOrg } from '@/lib/pif/context';
import type { CpsrStatus, DocumentationStatus, LifecycleStatus } from '@/lib/regulatory/status';

export const metadata: Metadata = { title: 'My PIF Library' };

export default async function LibraryPage() {
  const { org, canEdit } = await currentOrg();
  const db = await userClient();
  const { data } = await db
    .from('pif_records')
    .select(
      'id, market, lifecycle_status, documentation_status, cpsr_status, current_step, updated_at, products(name, brand)',
    )
    .eq('organisation_id', org.organisationId)
    .order('updated_at', { ascending: false });
  const rows = (data ?? []) as unknown as {
    id: string;
    market: string;
    lifecycle_status: LifecycleStatus;
    documentation_status: DocumentationStatus;
    cpsr_status: CpsrStatus;
    current_step: number;
    updated_at: string;
    products: { name: string; brand: string | null } | null;
  }[];
  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <PageTitle description="Every PIF you have started, by product and market, with its generated versions and downloads.">
        My PIF Library
      </PageTitle>
      <Card>
        <ul className="flex flex-col divide-y divide-ink/5" data-testid="pif-library">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div>
                <Link href={`/dashboard/pifs/${r.id}/${r.current_step || 1}`} className="font-medium hover:underline">
                  {r.products?.name ?? 'Product'} · {r.market}
                </Link>
                <p className="text-xs text-ink/60">
                  Updated{' '}
                  {new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Europe/London' }).format(
                    new Date(r.updated_at),
                  )}{' '}
                  · resume at step {r.current_step || 1}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <StatusBadges {...r} />
                {r.lifecycle_status === 'generated' && (
                  <Link className="text-sm underline" href={`/dashboard/pifs/${r.id}/versions`}>
                    Versions and downloads
                  </Link>
                )}
              </div>
            </li>
          ))}
          {rows.length === 0 && (
            <li className="py-3 text-sm text-ink/60">
              No PIFs yet.{' '}
              {canEdit && (
                <Link className="underline" href="/dashboard/pifs/new">
                  Create a PIF
                </Link>
              )}
            </li>
          )}
        </ul>
      </Card>
    </div>
  );
}
