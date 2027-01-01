import type { Metadata } from 'next';
import Link from 'next/link';
import { PageTitle } from '@/components/ui/form';
import { ButtonLink } from '@/components/ui/button-link';
import { PlusIcon } from '@/components/ui/icons';
import { ProductThumbnail } from '@/components/ui/prototype-image';
import { DataTableCard, MobileCard, Table, Td, Th } from '@/components/ui/table';
import { StatusBadges } from '@/components/pif/status-badges';
import { userClient } from '@/lib/database/server';
import { currentOrg } from '@/lib/pif/context';
import type { CpsrStatus, DocumentationStatus, LifecycleStatus } from '@/lib/regulatory/status';

export const metadata: Metadata = { title: 'PIFs' };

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
  const day = (iso: string) =>
    new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Europe/London' }).format(new Date(iso));
  const versionsLink = (r: (typeof rows)[number]) =>
    r.lifecycle_status === 'generated' && (
      <Link className="text-sm text-plum-700 underline underline-offset-2" href={`/dashboard/pifs/${r.id}/versions`}>
        Versions and downloads
      </Link>
    );
  return (
    <div className="flex max-w-6xl flex-col gap-6">
      <PageTitle
        description="Every PIF you have started, by product and market, with its generated versions and downloads."
        actions={
          canEdit && (
            <ButtonLink href="/dashboard/pifs/new">
              <PlusIcon className="h-4 w-4" />
              Create PIF
            </ButtonLink>
          )
        }
      >
        PIFs
      </PageTitle>
      <DataTableCard className="hidden md:block">
        <Table flush data-testid="pif-library" label="PIFs">
          <thead>
            <tr>
              <Th>Product</Th>
              <Th>PIF status</Th>
              <Th>Last updated</Th>
              <Th>
                <span className="sr-only">Actions</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="hover:bg-canvas/50">
                <Td className="align-middle">
                  <div className="flex items-center gap-3">
                    <ProductThumbnail />
                    <div className="flex flex-col gap-0.5">
                      <Link
                        href={`/dashboard/pifs/${r.id}/${r.current_step || 1}`}
                        className="font-medium text-plum-900 hover:underline"
                      >
                        {r.products?.name ?? 'Product'} · {r.market}
                      </Link>
                      <span className="text-xs text-muted">Resume at step {r.current_step || 1}</span>
                    </div>
                  </div>
                </Td>
                <Td className="align-middle">
                  <StatusBadges {...r} />
                </Td>
                <Td className="align-middle whitespace-nowrap text-muted">{day(r.updated_at)}</Td>
                <Td className="text-right align-middle">{versionsLink(r)}</Td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={4} className="px-5 py-6 text-sm text-muted">
                  No PIFs yet.{' '}
                  {canEdit && (
                    <Link className="underline" href="/dashboard/pifs/new">
                      Create a PIF
                    </Link>
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </Table>
      </DataTableCard>
      <ul className="flex flex-col gap-3 md:hidden" aria-label="PIFs">
        {rows.map((r) => (
          <MobileCard key={r.id}>
            <div className="flex items-center gap-3">
              <ProductThumbnail />
              <div className="flex min-w-0 flex-col gap-0.5">
                <Link
                  href={`/dashboard/pifs/${r.id}/${r.current_step || 1}`}
                  className="font-medium text-plum-900 hover:underline"
                >
                  {r.products?.name ?? 'Product'} · {r.market}
                </Link>
                <span className="text-xs text-muted">
                  Updated {day(r.updated_at)} · resume at step {r.current_step || 1}
                </span>
              </div>
            </div>
            <StatusBadges {...r} />
            {versionsLink(r)}
          </MobileCard>
        ))}
        {rows.length === 0 && <li className="text-sm text-muted">No PIFs yet.</li>}
      </ul>
    </div>
  );
}
