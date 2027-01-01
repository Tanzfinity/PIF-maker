import { Suspense } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { CreditSummaryCard } from '@/components/dashboard/credit-summary';
import { Card } from '@/components/ui/form';
import { WelcomeBanner } from '@/components/dashboard/welcome-banner';
import { ButtonLink } from '@/components/ui/button-link';
import { BotanicalSprig } from '@/components/ui/botanical';
import { AlertIcon, BoxIcon, CheckIcon, DocumentIcon, PlusIcon } from '@/components/ui/icons';
import { ProgressRing } from '@/components/ui/progress';
import { StatCard } from '@/components/ui/stat';
import { Table, Td, Th } from '@/components/ui/table';
import { StatusBadges } from '@/components/pif/status-badges';
import { ProductThumbnail } from '@/components/ui/prototype-image';
import { userClient } from '@/lib/database/server';
import { currentOrg } from '@/lib/pif/context';
import {
  SUPPLIED_EXPLANATION,
  type CpsrStatus,
  type DocumentationStatus,
  type LifecycleStatus,
} from '@/lib/regulatory/status';

export const metadata: Metadata = { title: 'Dashboard' };

const fmt = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/London' }).format(
    new Date(iso),
  );
const day = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Europe/London' }).format(new Date(iso));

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

// Same wording as the versions page (ADR 0003 charging rules).
const CHARGE: Record<string, string> = {
  credit: 'New major version (1 credit)',
  free_minor_revision: 'Minor revision (free)',
  free_correction: 'Correction (free)',
};

type RecentRecord = {
  id: string;
  market: string;
  lifecycle_status: LifecycleStatus;
  documentation_status: DocumentationStatus;
  cpsr_status: CpsrStatus;
  current_step: number;
  updated_at: string;
  products: { name: string } | null;
};
type Version = {
  id: string;
  pif_record_id: string;
  major_no: number;
  minor_no: number;
  charge_type: string;
  generated_at: string | null;
  created_at: string;
};

/**
 * Dashboard (references R5.1, R4.1, R1.1). Every figure is read through the RLS-scoped user client for the explicitly selected
 * organisation; nothing is estimated or invented. Counts that fail to load show as "—".
 */
export default async function DashboardPage() {
  const { org, user } = await currentOrg();
  const db = await userClient();
  const countRecords = () =>
    db.from('pif_records').select('id', { count: 'exact', head: true }).eq('organisation_id', org.organisationId);
  const [
    { data: records },
    { count: products },
    { count: pifs },
    { count: supplied },
    { count: incomplete },
    { count: cpsrMissing },
    { data: versionRows },
    { data: activity },
    { data: profile },
  ] = await Promise.all([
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
    countRecords(),
    countRecords().eq('documentation_status', 'documentation_supplied'),
    countRecords().eq('documentation_status', 'incomplete'),
    countRecords().neq('cpsr_status', 'uploaded_declared_signed'),
    // Generation history: the newest PIF versions (members may read versions, RLS).
    db
      .from('pif_versions')
      .select('id, pif_record_id, major_no, minor_no, charge_type, generated_at, created_at')
      .eq('organisation_id', org.organisationId)
      .order('created_at', { ascending: false })
      .limit(5),
    // Audit entries are visible to admins only (RLS); others simply see none.
    db
      .from('audit_logs')
      .select('id, action, created_at')
      .eq('organisation_id', org.organisationId)
      .order('created_at', { ascending: false })
      .limit(6),
    db.from('profiles').select('full_name').eq('id', user.id).maybeSingle(),
  ]);
  const recent = (records ?? []) as unknown as RecentRecord[];
  const versions = (versionRows ?? []) as Version[];
  // Product names for the versions listed (a second RLS read rather than a nested embed).
  const versionRecordIds = [...new Set(versions.map((v) => v.pif_record_id))];
  const names = new Map<string, string>();
  if (versionRecordIds.length) {
    const { data } = await db
      .from('pif_records')
      .select('id, market, products(name)')
      .eq('organisation_id', org.organisationId)
      .in('id', versionRecordIds);
    for (const r of (data ?? []) as unknown as { id: string; market: string; products: { name: string } | null }[]) {
      names.set(r.id, `${r.products?.name ?? 'PIF'} · ${r.market}`);
    }
  }
  const firstName = ((profile?.full_name as string | null | undefined) ?? '').trim().split(/\s+/)[0];
  const n = (v: number | null) => (v === null ? '—' : v);

  return (
    <div className="flex max-w-6xl flex-col gap-8">
      <WelcomeBanner
        title={firstName ? `Welcome back, ${firstName}` : 'Dashboard'}
        subtitle={`Your PIF documentation workspace for ${org.organisationName}.`}
        actions={
          <ButtonLink href="/dashboard/pifs/new">
            <PlusIcon className="h-4 w-4" />
            New PIF
          </ButtonLink>
        }
      />

      <section aria-label="Summary" className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard icon={<BoxIcon />} value={n(products)} label="Products" testId="stat-products" />
        <StatCard icon={<DocumentIcon />} value={n(pifs)} label="PIF records" testId="stat-pifs" />
        <StatCard
          icon={<CheckIcon />}
          value={n(supplied)}
          label="All required documentation supplied"
          hint="Presence only, not a determination"
          testId="stat-supplied"
        />
        <StatCard
          icon={<AlertIcon />}
          value={n(cpsrMissing)}
          label="Professional CPSR missing"
          hint="CPSR not uploaded or not yet declared signed"
          testId="stat-cpsr-missing"
        />
      </section>

      <div className="grid gap-6 lg:grid-cols-5">
        <Card title="PIF completeness" className="lg:col-span-2">
          {pifs ? (
            <div className="flex items-center gap-6">
              <div className="relative">
                <ProgressRing value={supplied ?? 0} max={pifs} />
                <span className="absolute inset-0 flex items-center justify-center font-semibold tracking-tight text-2xl text-plum-900">
                  {Math.round(((supplied ?? 0) / pifs) * 100)}%
                </span>
              </div>
              <ul className="flex flex-col gap-2 text-sm">
                <li className="flex items-center gap-2">
                  <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-sage" />
                  {n(supplied)} of {pifs} with all required documentation supplied
                </li>
                <li className="flex items-center gap-2">
                  <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-plum-100" />
                  {n(incomplete)} Incomplete PIF{incomplete === 1 ? '' : 's'}
                </li>
              </ul>
            </div>
          ) : (
            <p className="text-sm text-muted">No PIF records yet. Progress appears here once you start a PIF.</p>
          )}
          <p className="mt-4 text-xs text-muted">{SUPPLIED_EXPLANATION}</p>
        </Card>

        <Card
          title="Recent PIFs"
          className="lg:col-span-3"
          actions={
            <Link href="/dashboard/pifs" className="text-sm text-plum-700 underline underline-offset-2">
              View all PIFs
            </Link>
          }
        >
          <ul className="flex flex-col divide-y divide-line text-sm" data-testid="recent-pifs">
            {recent.map((r) => (
              <li key={r.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                <ProductThumbnail />
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <Link
                      href={`/dashboard/pifs/${r.id}/${r.current_step || 1}`}
                      className="font-medium text-plum-900 hover:underline"
                    >
                      {r.products?.name} · {r.market}
                    </Link>
                    <span className="text-xs text-muted">Updated {day(r.updated_at)}</span>
                  </div>
                  <StatusBadges {...r} />
                </div>
              </li>
            ))}
            {recent.length === 0 && (
              <li className="py-2 text-muted">
                {products ? 'No PIF started yet.' : 'Start by adding a product in Products.'}
              </li>
            )}
          </ul>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card
          title="Subscription & credits"
          actions={
            <Link href="/dashboard/credits" className="text-sm text-plum-700 underline underline-offset-2">
              Manage
            </Link>
          }
        >
          <Suspense fallback={<div className="h-24" />}>
            <CreditSummaryCard bare />
          </Suspense>
          <p className="mt-4 text-xs text-muted">
            Only generating the final PDF of a new major version uses a credit. Drafts, edits, uploads, completeness
            checks, previews and downloads are free.
          </p>
        </Card>

        <Card title="Generation history">
          {versions.length > 0 ? (
            <Table data-testid="generation-history" label="Generation history">
              <thead>
                <tr>
                  <Th>PIF</Th>
                  <Th>Version</Th>
                  <Th>Type</Th>
                  <Th>Generated</Th>
                </tr>
              </thead>
              <tbody>
                {versions.map((v) => (
                  <tr key={v.id}>
                    <Td>
                      <Link
                        href={`/dashboard/pifs/${v.pif_record_id}/versions`}
                        className="text-plum-900 hover:underline"
                      >
                        {names.get(v.pif_record_id) ?? 'PIF'}
                      </Link>
                    </Td>
                    <Td className="whitespace-nowrap">
                      v{v.major_no}.{v.minor_no}
                    </Td>
                    <Td>{CHARGE[v.charge_type] ?? v.charge_type}</Td>
                    <Td className="whitespace-nowrap text-muted">
                      {v.generated_at ? day(v.generated_at) : 'Not generated'}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          ) : (
            <p data-testid="generation-history-empty" className="text-sm text-muted">
              No PIF version has been generated yet. Generated PDFs and their versions will be listed here.
            </p>
          )}
        </Card>
      </div>

      {(activity ?? []).length > 0 && (
        <Card title="Recent activity">
          <ul className="flex flex-col divide-y divide-line text-sm" data-testid="recent-activity">
            {(activity ?? []).map((a) => (
              <li key={a.id} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2 first:pt-0 last:pb-0">
                <span>
                  {ACTIVITY[a.action as string] ?? String(a.action).replaceAll('.', ' ').replaceAll('_', ' ')}
                </span>
                <span className="text-muted">{fmt(a.created_at as string)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <div className="relative overflow-hidden rounded-lg border border-line bg-plum-50 px-6 py-5">
        <BotanicalSprig className="pointer-events-none absolute -right-4 -bottom-10 hidden h-40 w-32 sm:block" />
        <p className="max-w-2xl text-sm text-ink sm:pr-28">
          PIF Studio helps you prepare and organise documentation. It does not replace your Responsible Person or safety
          assessor: a qualified safety assessor must complete and sign your CPSR.
        </p>
      </div>
    </div>
  );
}
