import type { Metadata } from 'next';
import Link from 'next/link';
import { ListSearch } from '@/components/dashboard/next-step-search';
import { CpsrNote, StatusBadges } from '@/components/pif/status-badges';
import { ButtonLink } from '@/components/ui/button-link';
import { Field, PageTitle, Select } from '@/components/ui/form';
import { PlusIcon } from '@/components/ui/icons';
import { DataTableCard, Table, Td, Th } from '@/components/ui/table';
import { userClient } from '@/lib/database/server';
import { intlLocale } from '@/lib/i18n/locales';
import { getT } from '@/lib/i18n/server';
import { currentOrg } from '@/lib/pif/context';
import { MARKET_LABEL, type Market } from '@/lib/pif/next-step';
import { containsFilter, searchText } from '@/lib/pif/search';
import type { CpsrStatus, DocumentationStatus, LifecycleStatus } from '@/lib/regulatory/status';

export const metadata: Metadata = { title: 'PIFs' };

type Row = {
  id: string;
  market: Market;
  lifecycle_status: LifecycleStatus;
  documentation_status: DocumentationStatus;
  cpsr_status: CpsrStatus;
  current_step: number;
  updated_at: string;
  products: { name: string; brand: string | null } | null;
};
const MARKETS = Object.keys(MARKET_LABEL) as Market[];

export default async function LibraryPage({ searchParams }: PageProps<'/dashboard/pifs'>) {
  const { org, canEdit } = await currentOrg();
  const t = await getT();
  const params = await searchParams;
  const q = searchText(params.q);
  const market = MARKETS.find((m) => m === params.market);
  const db = await userClient();
  let query = db
    .from('pif_records')
    .select(
      'id, market, lifecycle_status, documentation_status, cpsr_status, current_step, updated_at, products!inner(name, brand)',
    )
    .eq('organisation_id', org.organisationId);
  if (market) query = query.eq('market', market);
  if (q) query = query.or(containsFilter(['name', 'brand'], q), { referencedTable: 'products' });
  const { data, error } = await query.order('updated_at', { ascending: false });
  const rows = (data ?? []) as unknown as Row[];
  const filtered = Boolean(q || market);
  const dateFormat = new Intl.DateTimeFormat(intlLocale(t.locale), { dateStyle: 'medium', timeZone: 'Europe/London' });
  const day = (iso: string) => dateFormat.format(new Date(iso));

  const product = (r: Row) => (
    <span className="flex min-w-0 flex-col">
      <Link
        href={`/dashboard/pifs/${r.id}/${r.current_step || 1}`}
        className="font-semibold wrap-anywhere text-plum-900 underline-offset-4 hover:underline"
      >
        {r.products?.name ?? t('Product')}
      </Link>
      <span className="text-muted">{t(MARKET_LABEL[r.market])}</span>
    </span>
  );
  const status = (r: Row) => (
    <span className="flex flex-col items-start gap-1">
      <StatusBadges {...r} />
      <CpsrNote status={r.cpsr_status} />
    </span>
  );
  const versions = (r: Row) =>
    r.lifecycle_status === 'generated' ? (
      <Link
        className="font-medium text-plum-700 underline underline-offset-4"
        href={`/dashboard/pifs/${r.id}/versions`}
      >
        {t('Versions and downloads')}
      </Link>
    ) : (
      <span className="text-muted">{r.lifecycle_status === 'archived' ? t('Archived') : t('Draft')}</span>
    );

  return (
    <div className="flex flex-col gap-6">
      <PageTitle
        description={t('One PIF for each product and market.')}
        actions={
          canEdit && (
            <ButtonLink href="/dashboard/pifs/new">
              <PlusIcon className="h-4 w-4" />
              {t('Create PIF')}
            </ButtonLink>
          )
        }
      >
        PIFs
      </PageTitle>
      {(rows.length > 0 || filtered) && (
        <ListSearch action="/dashboard/pifs" label={t('Search by product or brand')} q={q} active={filtered}>
          <Field label={t('Market')}>
            <Select name="market" defaultValue={market ?? ''} key={market ?? ''}>
              <option value="">{t('All markets')}</option>
              {MARKETS.map((m) => (
                <option key={m} value={m}>
                  {t(MARKET_LABEL[m])}
                </option>
              ))}
            </Select>
          </Field>
        </ListSearch>
      )}
      {error ? (
        <p role="alert" className="text-red-700">
          {t('We could not load your PIFs. This does not mean that they are missing. Please try again.')}
        </p>
      ) : rows.length === 0 ? (
        <p className="text-muted">{filtered ? t('No PIF matches your search.') : t('No PIF has been started yet.')}</p>
      ) : (
        <>
          <DataTableCard className="hidden md:block">
            <Table flush data-testid="pif-library" label="PIFs">
              <thead>
                <tr>
                  <Th>{t('Product and market')}</Th>
                  <Th>{t('Status')}</Th>
                  <Th>{t('Last updated')}</Th>
                  <Th>{t('Versions')}</Th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <Td>{product(r)}</Td>
                    <Td>{status(r)}</Td>
                    <Td className="whitespace-nowrap text-muted">{day(r.updated_at)}</Td>
                    <Td>{versions(r)}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </DataTableCard>
          <ul className="card py-0! [&>li:last-child]:border-b-0 md:hidden" aria-label="PIFs">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-col gap-3 border-b border-line py-4">
                {product(r)}
                {status(r)}
                <span className="flex flex-wrap justify-between gap-x-4 gap-y-1">
                  <span className="text-muted">{t('Updated {date}', { date: day(r.updated_at) })}</span>
                  {versions(r)}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
