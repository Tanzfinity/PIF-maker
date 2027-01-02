import { Suspense } from 'react';
import type { Metadata } from 'next';
import Form from 'next/form';
import Link from 'next/link';
import { PlanUsage } from '@/components/dashboard/places-note';
import { loadDashboardPifs, MAX_CHECKED } from '@/components/dashboard/next-step-data';
import {
  GenerationHistory,
  RecentActivity,
  type VersionPif,
  type VersionRow,
} from '@/components/dashboard/next-step-history';
import { NextStepPanel } from '@/components/dashboard/next-step-panel';
import { AssessorPanel, PifOverview } from '@/components/dashboard/next-step-pifs';
import { ButtonLink } from '@/components/ui/button-link';
import { buttonClass, controlClass, PageTitle } from '@/components/ui/form';
import { InfoIcon, PlusIcon, SearchIcon, SettingsIcon } from '@/components/ui/icons';
import { userClient } from '@/lib/database/server';
import { getT } from '@/lib/i18n/server';
import { currentOrg } from '@/lib/pif/context';
import { chooseNextStep } from '@/lib/pif/next-step';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('Dashboard') };
}

/**
 * Dashboard: what to do next (rule: lib/pif/next-step.ts). Everything is read through the RLS-scoped
 * user client for the explicitly selected organisation, and the completeness check runs when the page
 * opens, because stored results can be older than the data.
 */
export default async function DashboardPage() {
  const { org, user, canEdit } = await currentOrg();
  const db = await userClient();
  const t = await getT();
  const [loaded, { count: products, error: productsError }, { data: versionRows }, { data: activity }] =
    await Promise.all([
      loadDashboardPifs(db, org.organisationId),
      db
        .from('products')
        .select('id', { count: 'exact', head: true })
        .eq('organisation_id', org.organisationId)
        .is('archived_at', null),
      // Generation history: the newest PIF versions (members may read versions, RLS).
      db
        .from('pif_versions')
        .select('id, pif_record_id, major_no, minor_no, charge_type, generated_at')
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
    ]);
  const versions = (versionRows ?? []) as VersionRow[];
  // Product names for the versions listed (a second RLS read rather than a nested embed).
  const versionPifs = new Map<string, VersionPif>();
  if (versions.length) {
    const { data } = await db
      .from('pif_records')
      .select('id, market, products(name)')
      .eq('organisation_id', org.organisationId)
      .in('id', [...new Set(versions.map((v) => v.pif_record_id))]);
    for (const r of (data ?? []) as unknown as ({ id: string } & VersionPif)[]) versionPifs.set(r.id, r);
  }
  const pifs = loaded?.pifs ?? [];
  // A failed read is never shown as an empty account.
  const failed = !loaded || (pifs.length === 0 && productsError !== null);

  return (
    <div className="flex flex-col gap-6">
      <PageTitle
        actions={
          <>
            {pifs.length > 0 && (
              <Form action="/dashboard/pifs" role="search" className="relative max-sm:w-full">
                <SearchIcon className="pointer-events-none absolute top-1/2 left-3 h-4.5 w-4.5 -translate-y-1/2 text-muted" />
                <input
                  type="search"
                  name="q"
                  maxLength={100}
                  aria-label={t('Search PIFs')}
                  placeholder={t('Search PIFs')}
                  className={`${controlClass} w-full py-2! pl-9.5! text-sm! sm:w-60 2xl:w-76`}
                />
              </Form>
            )}
            <Link
              href="/dashboard/settings"
              aria-label={t('Settings')}
              title={t('Settings')}
              className={buttonClass('secondary', 'px-2.5!')}
            >
              <SettingsIcon />
            </Link>
            {canEdit && pifs.length > 0 && (
              <ButtonLink href="/dashboard/pifs/new">
                <PlusIcon className="h-4 w-4" />
                {t('Create PIF')}
              </ButtonLink>
            )}
          </>
        }
      >
        {t('What to do next')}
      </PageTitle>
      {failed ? (
        <p role="alert" className="text-red-700">
          {t('We could not load your PIFs. This does not mean that they are missing. Please try again.')}
        </p>
      ) : (
        <NextStepPanel step={chooseNextStep(pifs, (products ?? 0) > 0)} canEdit={canEdit} />
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_21.5rem]">
        <section aria-labelledby="your-pifs-title" className="card flex min-w-0 flex-col px-0!">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-5 pb-3 sm:px-6">
            <h2 id="your-pifs-title" className="text-lg">
              {t('Your PIFs')}
            </h2>
            {pifs.length > 0 && (
              <Link
                href="/dashboard/pifs"
                className="text-sm font-medium text-plum-700 underline-offset-4 hover:underline"
              >
                {t('View all PIFs')}
              </Link>
            )}
          </div>
          {pifs.length > 0 && <PifOverview pifs={pifs} canEdit={canEdit} />}
          <div className="flex flex-col gap-4 px-5 pt-5 sm:px-6">
            {loaded && pifs.length === 0 && <p className="text-muted">{t('No PIF has been started yet.')}</p>}
            {loaded && loaded.total > pifs.length && (
              <p data-testid="more-pifs">
                {t('This page checks the {shown} PIFs saved most recently. You have {total}.', {
                  shown: MAX_CHECKED,
                  total: loaded.total,
                })}
              </p>
            )}
            <p className="flex gap-2.5 rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-sm text-blue-950">
              <InfoIcon className="mt-px h-4.5 w-4.5 shrink-0 text-blue-700" />
              {t(
                'PIF Studio checks that items are present. It does not decide whether a product is safe or meets the law.',
              )}
            </p>
          </div>
        </section>
        <div className="grid content-start gap-6 md:grid-cols-2 xl:grid-cols-1">
          <AssessorPanel pifs={pifs} />
          <Suspense fallback={<div className="card h-44" />}>
            <PlanUsage organisationId={org.organisationId} userId={user.id} />
          </Suspense>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <GenerationHistory versions={versions} pifs={versionPifs} />
        <RecentActivity rows={(activity ?? []) as { id: string; action: string; created_at: string }[]} />
      </div>
    </div>
  );
}
