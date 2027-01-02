import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { downloadDocument } from '../../../_actions/documents';
import { downloadPackage, requestPackage, rerenderPif } from '../../../_actions/generation';
import { ActionForm } from '@/components/forms/action-form';
import { GenerationRefresh } from '@/components/pif/generation-refresh';
import { formatDateTime } from '@/components/dashboard/format';
import { Section } from '@/components/dashboard/section';
import { message } from '@/components/pif/messages';
import { Badge, Button, PageTitle, type BadgeTone } from '@/components/ui/form';
import { ButtonLink } from '@/components/ui/button-link';
import { userClient } from '@/lib/database/server';
import { getT } from '@/lib/i18n/server';
import { intlLocale } from '@/lib/i18n/locales';
import type { Translate } from '@/lib/i18n/translate';
import { currentOrg } from '@/lib/pif/context';
import { coveredByPlans, generationAvailable } from '@/lib/pif/generation';
import {
  listedFile,
  loadGeneratedFiles,
  type GeneratedFiles,
  type GeneratedPdf,
  type PifExport,
} from '@/lib/pif/generated-files';
import {
  attemptKey,
  attemptText,
  copyText,
  GENERATION_TEXT,
  PLAN_TEXT,
  isLong,
  loadAttempts,
  nextText,
  resultTexts,
  type VersionView,
  type Withheld,
} from '@/lib/pif/generation-status';
import { MARKET_LABEL, type Market } from '@/lib/pif/next-step';
import { loadDocuments } from '@/lib/pif/records';
import { withheldDocuments } from '@/lib/pif/snapshot';
import { PLATFORM_DISCLAIMER } from '@/lib/regulatory/status';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('Versions and downloads'), robots: { index: false, follow: false } };
}

const uuid = /^[0-9a-f-]{36}$/;
const size = (t: Translate, n: number) => {
  const mb = n >= 1024 * 1024;
  const value = mb ? n / 1048576 : Math.max(1, Math.round(n / 1024));
  const text = new Intl.NumberFormat(intlLocale(t.locale), {
    minimumFractionDigits: mb ? 1 : 0,
    maximumFractionDigits: mb ? 1 : 0,
  }).format(value);
  return `${text} ${mb ? 'MB' : 'KB'}`;
};
const CHARGE: Record<string, string> = {
  /* i18n */
  credit: 'New major version (1 credit)',
  plan: 'New major version (in your plan)',
  free_minor_revision: 'Minor revision (free)',
  free_correction: 'Correction (free)',
};
/** Why a stored PDF cannot be downloaded (pif_documents.status). */
const FILE_STATUS: Record<string, string> = {
  /* i18n */
  quarantined: 'Not available: waiting for the security check',
  rejected: 'Not available: rejected by the security check',
  integrity_failed: 'Not available: failed an integrity check',
};
const PACKAGE_ERROR: Record<string, string> = {
  /* i18n */
  INTEGRITY_FAILED:
    'The last export package could not be built: a stored file no longer matches its recorded fingerprint. Our team has been alerted.',
  EXPORT_TOO_LARGE: 'The last export package could not be built: the documents exceed the package size limit.',
  other: 'The last export package could not be built. You can try again.',
};

/** WP2: something could not be read. Never shown as "no versions" or as a failed generation. */
function Unreadable({
  t,
  recordId,
  texts = [GENERATION_TEXT.unreadable],
}: {
  t: Translate;
  recordId: string;
  texts?: string[];
}) {
  return (
    <div className="rounded-lg border border-red-700/30 bg-red-50 p-4 text-sm text-red-900">
      <div role="alert" className="flex flex-col gap-1" data-testid="versions-unreadable">
        {texts.map((text) => (
          <p key={text}>{t(text)}</p>
        ))}
      </div>
      {/* A plain link: a full reload, not a cached navigation. */}
      <a className="mt-2 inline-block text-sm underline" href={`/dashboard/pifs/${recordId}/versions`}>
        {t('Try again')}
      </a>
    </div>
  );
}

const stateText = (v: VersionView) =>
  v.state === 'running' && isLong(v.activeSince) ? GENERATION_TEXT.long(v.label) : attemptText(v);

/** What this person can do now. Nothing is offered that the server would refuse. */
type Can = { edit: boolean; retry: boolean; copy: boolean };
const newCopyText = (v: VersionView) => (v.byPlan ? PLAN_TEXT.newCopy : GENERATION_TEXT.newCopy);

/** What happened to the version, when there is something to say: an attempt or a copy that is running or failed. */
function VersionStatus({
  t,
  v,
  recordId,
  can,
  withheld,
}: {
  t: Translate;
  v: VersionView;
  recordId: string;
  can: Can;
  withheld: Withheld;
}) {
  if (v.state === 'completed') {
    return (
      <>
        {v.file !== 'available' && (
          <p className="mb-3 text-sm text-red-800" data-testid="file-status">
            {message(t, attemptText(v))}
            {v.file === 'unavailable' && !v.copy && can.copy && ` ${t(newCopyText(v))}`}
          </p>
        )}
        {v.copy && (
          <p className={`mb-3 text-sm ${v.copy === 'running' ? '' : 'text-red-800'}`} data-testid="copy-status">
            {message(t, copyText({ ...v, copy: v.copy }))}
            {v.copy === 'failed' && can.copy && ` ${t(newCopyText(v))}`}
          </p>
        )}
      </>
    );
  }
  const retryable = v.state === 'technical' || v.state === 'cancelled';
  const next = nextText(v, withheld);
  return (
    <div className={`mb-3 text-sm ${v.state === 'running' ? '' : 'text-red-800'}`} data-testid="generation-status">
      <p>
        {message(t, stateText(v))}
        {next && can.edit && ` ${message(t, next)}`}
      </p>
      {retryable && can.retry && (
        <p className="mt-1">
          <Link className="underline" href={`/dashboard/pifs/${recordId}/7`}>
            {t(GENERATION_TEXT.reviewStep)}
          </Link>
        </p>
      )}
    </div>
  );
}

/** The generated PDFs of one version, or (without a label) of versions whose status could not be loaded. */
function Copies({
  t,
  label,
  pdfs,
  exports,
}: {
  t: Translate;
  label?: string;
  pdfs: GeneratedPdf[];
  exports: GeneratedFiles['exports'];
}) {
  return (
    <ul
      className="flex flex-col divide-y divide-line border-t border-line"
      data-testid={`renditions-${label ?? 'other'}`}
    >
      {pdfs.map((d) => {
        const own = (exports?.rows ?? []).filter((e) => e.document_id === d.id);
        const ex: PifExport | undefined = own.find((e) => e.status !== 'failed');
        const exFailed = !ex && own.find((e) => e.status === 'failed');
        return (
          <li key={d.id} className="flex flex-col gap-2 py-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="font-semibold">
                  {t('PIF v{version} — copy {number}', {
                    version: `${d.pif_versions.major_no}.${d.pif_versions.minor_no}`,
                    number: d.rendition_no ?? '',
                  })}
                </p>
                <p className="text-muted">
                  {formatDateTime(t.locale, d.created_at)}, {size(t, Number(d.size_bytes))}
                </p>
                <p className="text-[0.8125rem] break-all text-muted">SHA-256 {d.sha256}</p>
              </div>
              {d.status === 'available' ? (
                <div className="flex flex-wrap gap-2">
                  <ActionForm action={downloadDocument} className="flex" testId={`download-pdf-${d.id}`}>
                    <input type="hidden" name="document_id" value={d.id} />
                    <Button variant="secondary">{t('Download PDF')}</Button>
                  </ActionForm>
                  {ex?.status === 'ready' ? (
                    <ActionForm action={downloadPackage} className="flex" testId={`download-package-${d.id}`}>
                      <input type="hidden" name="export_id" value={ex.id} />
                      <Button variant="secondary">
                        {t.n(
                          Number(ex.file_count),
                          'Download export package ({count} file, {size})',
                          'Download export package ({count} files, {size})',
                          { size: size(t, Number(ex.size_bytes)) },
                        )}
                      </Button>
                    </ActionForm>
                  ) : ex?.status === 'queued' ? (
                    <Badge>{t('Export package being prepared…')}</Badge>
                  ) : !exports?.complete ? (
                    <Badge>{t('Export package details not available')}</Badge>
                  ) : (
                    <ActionForm action={requestPackage} className="flex" testId={`request-package-${d.id}`}>
                      <input type="hidden" name="document_id" value={d.id} />
                      <Button variant="secondary">{t('Prepare export package')}</Button>
                    </ActionForm>
                  )}
                </div>
              ) : (
                <Badge tone="alert">{t(FILE_STATUS[d.status] ?? 'Not available')}</Badge>
              )}
            </div>
            {exFailed && (
              <p className="text-red-800">{t(PACKAGE_ERROR[exFailed.error_code ?? ''] ?? PACKAGE_ERROR.other)}</p>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const BADGE: Record<VersionView['state'], { tone?: BadgeTone; text: string }> = {
  /* i18n */
  completed: { tone: 'info', text: 'Generated' },
  running: { text: 'Generating…' },
  cancelled: { tone: 'warning', text: 'Cancelled' },
  integrity: { tone: 'warning', text: 'Not generated' },
  document_changed: { tone: 'warning', text: 'Not generated' },
  technical: { tone: 'warning', text: 'Not generated' },
  unknown: { tone: 'warning', text: 'Status not known' },
};

export default async function VersionsPage({ params, searchParams }: PageProps<'/dashboard/pifs/[recordId]/versions'>) {
  const { recordId } = await params;
  const started = (await searchParams).started === '1';
  if (!uuid.test(recordId)) notFound();
  const { org, canEdit } = await currentOrg();
  const t = await getT();
  const db = await userClient();
  const { data: rec, error: recError } = await db
    .from('pif_records')
    .select('id, market, lifecycle_status, products(name)')
    .eq('id', recordId)
    .eq('organisation_id', org.organisationId)
    .maybeSingle();
  if (recError) return <Unreadable t={t} recordId={recordId} />;
  if (!rec) notFound();
  const record = rec as unknown as {
    id: string;
    market: Market;
    lifecycle_status: string;
    products: { name: string } | null;
  };

  // While the product plans are switched on, nothing here speaks of credits, except what an old attempt held.
  const byPlan = await coveredByPlans(org.organisationId);
  const attempts = await loadAttempts(db, org.organisationId, recordId, byPlan);
  // Read after the attempts, so that a version shown as generated also lists its PDF.
  const files = await loadGeneratedFiles(db, org.organisationId, recordId);
  const pdfs = files.pdfs?.rows ?? [];
  const versions = (attempts?.versions ?? []).map((v) => ({ ...v, file: listedFile(v, files.pdfs) }));
  const unlisted = pdfs.filter((d) => !versions.some((v) => v.id === d.pif_version_id));
  const problems = [
    !attempts && GENERATION_TEXT.unreadable,
    attempts?.complete === false && GENERATION_TEXT.incomplete,
    !files.pdfs?.complete && GENERATION_TEXT.filesUnreadable,
    !files.exports?.complete && GENERATION_TEXT.exportsUnreadable,
  ].filter((text) => text !== false);
  // Asked only where something could be offered.
  const available = canEdit && versions.length > 0 ? await generationAvailable(org.organisationId, recordId) : null;
  const edit = canEdit && record.lifecycle_status !== 'archived';
  const can: Can = {
    edit,
    retry: edit && available === true && attempts?.complete === true,
    copy: edit && available === true,
  };
  // Whether an old document problem still needs attention: read only where it is said.
  let withheld: Withheld = null;
  if (edit && versions.some((v) => v.state === 'integrity')) {
    const docs = await loadDocuments(db, org.organisationId, recordId);
    withheld = docs && { ids: withheldDocuments(docs.rows).map((d) => d.id), complete: docs.complete };
  }
  const active = versions.filter((v) => v.state === 'running' || v.copy === 'running');
  // Just started from step 7: the result of that attempt is announced at the top.
  const result = started && !active.length ? versions.find((v) => v.id === attempts?.latest?.id) : undefined;

  return (
    <div className="flex flex-col gap-6">
      <PageTitle
        breadcrumbs={[
          { label: t('PIFs'), href: '/dashboard/pifs' },
          {
            label: record.products?.name ?? t('Product'),
            href: `/dashboard/pifs/${recordId}/7`,
          },
          { label: t('Versions and downloads') },
        ]}
        actions={
          <ButtonLink variant="secondary" href={`/dashboard/pifs/${recordId}/7`}>
            {t('Back to {step}', { step: t('Review') })}
          </ButtonLink>
        }
        description={
          <>
            {record.products?.name ?? t('Product')}, {t(MARKET_LABEL[record.market])}.{' '}
            {t('Downloading and exporting are always free.')}
          </>
        }
      >
        {t('Versions and downloads')}
      </PageTitle>

      {problems.length > 0 && <Unreadable t={t} recordId={recordId} texts={problems} />}

      {(active.length > 0 || result) && (
        <div
          data-testid="generation-in-progress"
          className="flex flex-col gap-1 rounded-lg border border-lavender bg-plum-50 p-4"
        >
          {active.map((v) => (
            <p key={v.id}>{message(t, v.copy === 'running' ? copyText({ ...v, copy: v.copy }) : stateText(v))}</p>
          ))}
          {result && <p>{message(t, attemptText(result))}</p>}
        </div>
      )}

      <GenerationRefresh active={attempts?.complete ? active.map(attemptKey) : null} results={resultTexts(versions)} />

      {canEdit && versions.length > 0 && available !== true && (
        <p className="text-sm" data-testid="generation-switch">
          {available === false ? t(GENERATION_TEXT.switchedOff) : t(GENERATION_TEXT.switchUnknown)}
        </p>
      )}

      {attempts?.complete && versions.length === 0 && (
        <p className="text-muted">{t('No versions have been generated yet.')}</p>
      )}

      {versions.map((v) => {
        return (
          <Section
            key={v.id}
            title={t('Version {number}', { number: `${v.major_no}.${v.minor_no}` })}
            actions={<Badge tone={BADGE[v.state].tone}>{t(BADGE[v.state].text)}</Badge>}
          >
            <dl className="mb-4 flex flex-wrap gap-x-12 gap-y-3 text-sm">
              <div>
                <dt className="text-muted">{t('Created')}</dt>
                <dd className="font-medium">{formatDateTime(t.locale, v.created_at)}</dd>
              </div>
              <div>
                <dt className="text-muted">{t('Generated')}</dt>
                <dd className="font-medium">
                  {v.generated_at ? formatDateTime(t.locale, v.generated_at) : t('Not generated')}
                </dd>
              </div>
              <div>
                <dt className="text-muted">{t('Kind of version')}</dt>
                <dd className="font-medium">
                  {byPlan && v.charge_type === 'credit'
                    ? t('New major version')
                    : CHARGE[v.charge_type]
                      ? t(CHARGE[v.charge_type])
                      : t('Not known')}
                </dd>
              </div>
            </dl>
            <VersionStatus
              t={t}
              v={v}
              recordId={recordId}
              // A failed version that another decision has followed is history: only the last attempt is reviewed again.
              can={{ ...can, retry: can.retry && v.id === attempts?.latest?.id }}
              withheld={withheld}
            />
            <Copies
              t={t}
              label={v.label}
              pdfs={pdfs.filter((d) => d.pif_version_id === v.id)}
              exports={files.exports}
            />
            {v.generated_at && can.copy && (
              <ActionForm
                action={rerenderPif}
                className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2"
                testId={`rerender-${v.id}`}
              >
                <input type="hidden" name="version_id" value={v.id} />
                <Button variant="secondary">{t('Make a new copy of this version (free)')}</Button>
                <span className="max-w-[60ch] text-sm text-muted">
                  {t(
                    'Makes the PDF of the same version again, for example after a display problem. Previous copies are kept.',
                  )}
                </span>
              </ActionForm>
            )}
          </Section>
        );
      })}

      {unlisted.length > 0 && (
        <Section title={t('Generated copies')} description={t(GENERATION_TEXT.unlisted)}>
          <Copies t={t} pdfs={unlisted} exports={files.exports} />
        </Section>
      )}

      <Section title={t('About the export package')}>
        <div className="flex max-w-[85ch] flex-col gap-3 text-sm text-muted">
          <p>
            {t(
              'The export package is a ZIP file with the PIF PDF, every referenced original document exactly as uploaded (the signed CPSR is a separate file), a document index, and version and generation details.',
            )}{' '}
            {t(
              'A SHA-256 list (the file SHA256SUMS) lets anyone check that each file is unchanged. Every original is checked against its recorded fingerprint before it is packaged.',
            )}
          </p>
          <p>
            {t(
              'Keep the PIF available at the address of the Responsible Person for at least 10 years after the last batch is placed on the market.',
            )}
          </p>
          <p>{t(PLATFORM_DISCLAIMER)}</p>
        </div>
      </Section>
    </div>
  );
}
