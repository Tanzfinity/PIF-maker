import type { Metadata } from 'next';
import { ActionForm } from '@/components/forms/action-form';
import { formatDate } from '@/components/dashboard/format';
import { Badge, Button, Field, Input, PageTitle, Select, type BadgeTone } from '@/components/ui/form';
import { ButtonLink } from '@/components/ui/button-link';
import { Table, Td, Th } from '@/components/ui/table';
import { TextLink } from '@/components/ui/text-link';
import { serverEnv } from '@/lib/config';
import { readAll } from '@/lib/database/read-all';
import { userClient } from '@/lib/database/server';
import { intlLocale } from '@/lib/i18n/locales';
import { getT } from '@/lib/i18n/server';
import type { Translate } from '@/lib/i18n/translate';
import { MARKET_NAME } from '@/lib/pif/change-log-fields';
import { currentOrg } from '@/lib/pif/context';
import {
  documentsHref,
  KIND_LABEL,
  loadDocumentPage,
  managedAt,
  PAGE_SIZE,
  parseDocumentFilters,
  STATUS_LABEL,
  statusDetail,
  statusKey,
  type CentreRow,
  type StatusKey,
} from '@/lib/pif/document-centre';
import { downloadDocument } from '../_actions/documents';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('Documents'), robots: { index: false, follow: false } };
}

const TONE: Record<StatusKey, BadgeTone> = {
  checking: 'neutral',
  available: 'info',
  rejected: 'alert',
  withheld: 'alert',
};

const kindText = (kind: string, t: Translate) => (kind in KIND_LABEL ? t(KIND_LABEL[kind]) : t('Document'));

function fileSize(bytes: number, t: Translate) {
  const mb = bytes >= 1024 * 1024;
  return new Intl.NumberFormat(intlLocale(t.locale), {
    style: 'unit',
    unit: mb ? 'megabyte' : 'kilobyte',
    maximumFractionDigits: mb ? 1 : 0,
  }).format(mb ? bytes / 1048576 : Math.max(1, Math.round(bytes / 1024)));
}

function Status({ d, replaced, t }: { d: CentreRow; replaced: boolean; t: Translate }) {
  const key = statusKey(d.status);
  const detail = statusDetail(d, t);
  return (
    <div className="flex flex-col items-start gap-1">
      <span data-testid="document-status">
        <Badge tone={TONE[key]}>{t(STATUS_LABEL[key])}</Badge>
      </span>
      {detail && <span className="text-sm text-muted">{detail}</span>}
      {replaced && <span className="text-sm text-muted">{t('Replaced by a newer upload')}</span>}
      {d.deletion_requested_at && <span className="text-sm text-muted">{t('Deletion requested')}</span>}
    </div>
  );
}

/** Where the document belongs. The link opens the page where it is managed. */
function Place({ d, t }: { d: CentreRow; t: Translate }) {
  const href = managedAt(d);
  if (!d.pif_records || !href) return <span className="text-muted">{t('Not linked to a PIF')}</span>;
  return (
    <div className="flex flex-col">
      <TextLink href={href} className="break-words">
        {d.pif_records.products?.name ?? t('Product')}
      </TextLink>
      <span className="text-sm text-muted">{t(MARKET_NAME[d.pif_records.market])}</span>
    </div>
  );
}

/** Offered only for the status the download action accepts; the action checks everything again. */
function Download({ d, t }: { d: CentreRow; t: Translate }) {
  if (d.status !== 'available') return null;
  return (
    <ActionForm action={downloadDocument} className="flex flex-col items-start gap-2">
      <input type="hidden" name="document_id" value={d.id} />
      <Button variant="secondary" className="py-2" aria-label={t('Download {file}', { file: d.original_filename })}>
        {t('Download')}
      </Button>
    </ActionForm>
  );
}

export default async function DocumentsPage({ searchParams }: PageProps<'/dashboard/documents'>) {
  const [{ org, canEdit }, t, params] = await Promise.all([currentOrg(), getT(), searchParams]);
  const db = await userClient();
  const filters = parseDocumentFilters(params);
  const [list, products] = await Promise.all([
    loadDocumentPage(db, org.organisationId, filters),
    readAll<{ id: string; name: string }>((from, to) =>
      db
        .from('products')
        .select('id, name', { count: 'exact' })
        .eq('organisation_id', org.organisationId)
        .order('name')
        .order('id')
        .range(from, to),
    ),
  ]);
  const filtered = Boolean(filters.q || filters.kind || filters.status || filters.product);
  const checkOff = serverEnv().MALWARE_SCANNER === 'none';
  const pages = list ? Math.max(1, Math.ceil(list.total / PAGE_SIZE)) : 1;

  return (
    <div className="flex flex-col gap-8">
      <PageTitle
        description={t(
          'Every file this organisation holds, across all PIFs. Files are added and managed inside each PIF.',
        )}
      >
        {t('Documents')}
      </PageTitle>

      <form
        method="get"
        action="/dashboard/documents"
        role="search"
        aria-label={t('Filter documents')}
        className="grid items-end gap-4 sm:grid-cols-2 xl:grid-cols-[minmax(12rem,1.4fr)_repeat(3,minmax(10rem,1fr))_auto]"
      >
        <Field label={t('File name')}>
          <Input type="search" name="q" maxLength={100} defaultValue={filters.q ?? ''} />
        </Field>
        <Field label={t('Type')}>
          <Select name="type" defaultValue={filters.kind ?? ''} key={`type-${filters.kind}`}>
            <option value="">{t('All types')}</option>
            {Object.keys(KIND_LABEL).map((k) => (
              <option key={k} value={k}>
                {t(KIND_LABEL[k])}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('Status')}>
          <Select name="status" defaultValue={filters.status ?? ''} key={`status-${filters.status}`}>
            <option value="">{t('All statuses')}</option>
            {(Object.keys(STATUS_LABEL) as StatusKey[]).map((k) => (
              <option key={k} value={k}>
                {t(STATUS_LABEL[k])}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('Product')}>
          <Select name="product" defaultValue={filters.product ?? ''} key={`product-${filters.product}`}>
            <option value="">{t('All products')}</option>
            {products?.rows.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        <div className="flex flex-wrap items-center gap-4">
          <Button variant="secondary">{t('Apply filters')}</Button>
          {filtered && <TextLink href="/dashboard/documents">{t('Clear filters')}</TextLink>}
        </div>
      </form>

      {!list ? (
        <p role="alert" className="max-w-[70ch] text-red-800">
          {t('We could not load the documents. This does not mean that any are missing. Please try again.')}
        </p>
      ) : list.total === 0 ? (
        <div className="flex max-w-[70ch] flex-col items-start gap-3" data-testid="no-documents">
          {filtered ? (
            <>
              <h2 className="text-xl">{t('No documents match these filters')}</h2>
              <TextLink href="/dashboard/documents">{t('Show all documents')}</TextLink>
            </>
          ) : (
            <>
              <h2 className="text-xl">{t('No documents yet')}</h2>
              <p>
                {t(
                  'You add documents inside a PIF, in the steps Formulation, Manufacturing, Safety documentation, and Claims and declarations.',
                )}
              </p>
              <p className="text-muted">
                {t(
                  'An uploaded file is held until it has passed a security check. Until then it cannot be downloaded and does not count towards a PIF.',
                )}
              </p>
              <ButtonLink href="/dashboard/pifs">{canEdit ? t('Open a PIF') : t('View PIFs')}</ButtonLink>
            </>
          )}
        </div>
      ) : (
        <section aria-label={t('Documents')} className="flex flex-col gap-4">
          <p className="text-muted" data-testid="document-count">
            {t.n(list.total, '{count} document', '{count} documents')}
          </p>
          <div className="hidden xl:block">
            <Table flush label={t('Documents')} className="[&_td:first-child]:pl-0! [&_th:first-child]:pl-0!">
              <thead>
                <tr>
                  <Th>{t('File name')}</Th>
                  <Th>{t('Type')}</Th>
                  <Th>{t('Product and market')}</Th>
                  <Th>{t('Status')}</Th>
                  <Th>{t('Added')}</Th>
                  <Th>{t('Size')}</Th>
                  <Th>
                    <span className="sr-only">{t('Download')}</span>
                  </Th>
                </tr>
              </thead>
              <tbody>
                {list.rows.map((d) => (
                  <tr key={d.id} data-testid="document-row">
                    <Td className="max-w-80 min-w-44 font-medium wrap-anywhere text-plum-900">{d.original_filename}</Td>
                    <Td className="max-w-56">{kindText(d.kind, t)}</Td>
                    <Td className="max-w-72">
                      <Place d={d} t={t} />
                    </Td>
                    <Td className="max-w-64">
                      <Status d={d} replaced={list.replaced.has(d.id)} t={t} />
                    </Td>
                    <Td className="whitespace-nowrap text-muted">{formatDate(t.locale, d.uploaded_at)}</Td>
                    <Td className="whitespace-nowrap text-muted">{fileSize(d.size_bytes, t)}</Td>
                    <Td className="w-px pr-0">
                      <Download d={d} t={t} />
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
          <ul className="flex flex-col border-t border-line-strong xl:hidden" aria-label={t('Documents')}>
            {list.rows.map((d) => (
              <li
                key={d.id}
                className="grid items-start gap-x-6 gap-y-3 border-b border-line py-4 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_8rem]"
              >
                <div>
                  <p className="font-medium wrap-anywhere text-plum-900">{d.original_filename}</p>
                  <p>{kindText(d.kind, t)}</p>
                  <p className="text-sm text-muted">
                    {t('Added {date}, {size}', {
                      date: formatDate(t.locale, d.uploaded_at),
                      size: fileSize(d.size_bytes, t),
                    })}
                  </p>
                </div>
                <Place d={d} t={t} />
                <Status d={d} replaced={list.replaced.has(d.id)} t={t} />
                <Download d={d} t={t} />
              </li>
            ))}
          </ul>
          {(pages > 1 || filters.page > 1) && (
            <nav aria-label={t('Pages')} className="flex flex-wrap items-center gap-x-6 gap-y-2">
              {filters.page > 1 && (
                <TextLink href={documentsHref({ ...filters, page: Math.min(filters.page - 1, pages) })}>
                  {t('Previous page')}
                </TextLink>
              )}
              <span className="text-muted">
                {t('Page {page} of {pages}', { page: Math.min(filters.page, pages), pages })}
              </span>
              {filters.page < pages && (
                <TextLink href={documentsHref({ ...filters, page: filters.page + 1 })}>{t('Next page')}</TextLink>
              )}
            </nav>
          )}
        </section>
      )}

      {checkOff && (
        <p role="note" className="max-w-[70ch] text-muted" data-testid="security-check-off">
          {t(
            'The security check for new files is switched off at the moment. New uploads are held and stay unavailable.',
          )}
        </p>
      )}
    </div>
  );
}
