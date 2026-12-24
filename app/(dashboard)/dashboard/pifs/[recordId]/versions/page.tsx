import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { downloadDocument } from '../../../_actions/documents';
import { downloadPackage, requestPackage, rerenderPif } from '../../../_actions/generation';
import { ActionForm } from '@/components/forms/action-form';
import { GenerationRefresh } from '@/components/pif/generation-refresh';
import { Badge, Button, Card, PageTitle } from '@/components/ui/form';
import { ButtonLink } from '@/components/ui/button-link';
import { ProductThumbnail } from '@/components/ui/prototype-image';
import { userClient } from '@/lib/database/server';
import { currentOrg } from '@/lib/pif/context';
import {
  attemptText,
  COPY_TEXT,
  GENERATION_TEXT,
  isLong,
  loadAttempts,
  type VersionView,
} from '@/lib/pif/generation-status';
import { PLATFORM_DISCLAIMER } from '@/lib/regulatory/status';

export const metadata: Metadata = { title: 'PIF versions and downloads', robots: { index: false, follow: false } };

const uuid = /^[0-9a-f-]{36}$/;
const MARKET = { GB: 'Great Britain', NI: 'Northern Ireland', EU: 'European Union' } as const;
const fmt = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/London' }).format(
    new Date(iso),
  );
const size = (n: number) =>
  n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`;
const CHARGE: Record<string, string> = {
  credit: 'New major version (1 credit)',
  free_minor_revision: 'Minor revision (free)',
  free_correction: 'Correction (free)',
};

type Doc = {
  id: string;
  pif_version_id: string;
  rendition_no: number;
  size_bytes: number;
  sha256: string;
  status: string;
  created_at: string;
};
type Export = {
  id: string;
  document_id: string;
  status: string;
  size_bytes: number | null;
  file_count: number | null;
  error_code: string | null;
  created_at: string;
};

/** WP2: the page could not be read. Never shown as "no versions" or as a failed generation. */
function Unreadable({ recordId }: { recordId: string }) {
  return (
    <Card>
      <p role="alert" className="text-sm" data-testid="versions-unreadable">
        {GENERATION_TEXT.unreadable}
      </p>
      {/* A plain link: a full reload, not a cached navigation. */}
      <a className="mt-2 inline-block text-sm underline" href={`/dashboard/pifs/${recordId}/versions`}>
        Try again
      </a>
    </Card>
  );
}

const stateText = (v: VersionView) =>
  v.state === 'running' && isLong(v.activeSince) ? GENERATION_TEXT.long(v.label) : attemptText(v);

/** What happened to the version, when there is something to say: an attempt or a copy that is running or failed. */
function VersionStatus({ v, recordId, canEdit }: { v: VersionView; recordId: string; canEdit: boolean }) {
  if (v.state === 'completed') {
    if (!v.copy) return null;
    return (
      <p
        className={`mb-3 text-sm ${v.copy === 'running' ? '' : 'text-red-800'}`}

        data-testid="copy-status"
      >
        {COPY_TEXT[v.copy](v.label)}
      </p>
    );
  }
  const retryable = v.state === 'technical' || v.state === 'cancelled';
  return (
    <div className={`mb-3 text-sm ${v.state === 'running' ? '' : 'text-red-800'}`} data-testid="generation-status">
      <p>{stateText(v)}</p>
      {retryable &&
        (canEdit ? (
          <p className="mt-1">
            <Link className="underline" href={`/dashboard/pifs/${recordId}/7`}>
              {GENERATION_TEXT.reviewStep}
            </Link>
          </p>
        ) : (
          <p className="mt-1">{GENERATION_TEXT.viewer}</p>
        ))}
    </div>
  );
}

const BADGE: Record<VersionView['state'], { tone?: 'info' | 'warning'; text: string }> = {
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
  const db = await userClient();
  const { data: rec, error: recError } = await db
    .from('pif_records')
    .select('id, market, products(name)')
    .eq('id', recordId)
    .eq('organisation_id', org.organisationId)
    .maybeSingle();
  if (recError) return <Unreadable recordId={recordId} />;
  if (!rec) notFound();
  const record = rec as unknown as { id: string; market: keyof typeof MARKET; products: { name: string } | null };

  const attempts = await loadAttempts(db, org.organisationId, recordId);
  // Read after the attempts, so that a version shown as generated also lists its PDF.
  const docRows = await db
    .from('pif_documents')
    .select('id, pif_version_id, rendition_no, size_bytes, sha256, status, created_at')
    .eq('organisation_id', org.organisationId)
    .eq('pif_record_id', recordId)
    .eq('kind', 'generated_pif')
    .order('rendition_no', { ascending: false });
  const docs = (docRows.data ?? []) as Doc[];
  const exportRows = docs.length
    ? await db
        .from('pif_exports')
        .select('id, document_id, status, size_bytes, file_count, error_code, created_at')
        .eq('organisation_id', org.organisationId)
        .in(
          'document_id',
          docs.map((d) => d.id),
        )
        .order('created_at', { ascending: false })
    : { data: [], error: null };
  const exports = (exportRows.data ?? []) as Export[];
  const readable = attempts !== null && !docRows.error && !exportRows.error;
  const versions = readable ? attempts.versions : [];
  const active = versions.filter((v) => v.state === 'running' || v.copy === 'running');
  // Just started from step 7: the result of that attempt is announced at the top.
  const result = started && !active.length ? attempts?.latest : undefined;

  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <PageTitle
        breadcrumbs={[
          { label: 'PIFs', href: '/dashboard/pifs' },
          {
            label: `${record.products?.name ?? 'Product'} · ${MARKET[record.market]} PIF`,
            href: `/dashboard/pifs/${recordId}/7`,
          },
          { label: 'Versions' },
        ]}
        leading={<ProductThumbnail size="md" />}
        actions={
          <ButtonLink variant="secondary" href={`/dashboard/pifs/${recordId}/7`}>
            ← Review and generate
          </ButtonLink>
        }
        description={`Every generated version of this ${MARKET[record.market]} PIF. Downloading and exporting are always free.`}
      >
        {record.products?.name ?? 'Product'} · versions and downloads
      </PageTitle>

      {!readable && <Unreadable recordId={recordId} />}

      {readable && (active.length > 0 || result) && (
        <Card>
          <div data-testid="generation-in-progress" className="flex flex-col gap-1 text-sm">
            {active.map((v) => (
              <p key={v.id}>{v.copy === 'running' ? COPY_TEXT.running(v.label) : stateText(v)}</p>
            ))}
            {result && <p>{attemptText(result)}</p>}
          </div>
        </Card>
      )}

      {readable && (
        <GenerationRefresh
          active={active.length > 0}
          result={
            attempts.latest
              ? attempts.latest.copy
                ? COPY_TEXT[attempts.latest.copy](attempts.latest.label)
                : attemptText(attempts.latest)
              : ''
          }
        />
      )}

      {readable && versions.length === 0 && (
        <Card>
          <p className="text-sm text-muted">No versions have been generated yet.</p>
        </Card>
      )}

      {versions.map((v) => {
        const vDocs = docs.filter((d) => d.pif_version_id === v.id);
        return (
          <Card
            key={v.id}
            title={`Version ${v.major_no}.${v.minor_no}`}
            actions={<Badge tone={BADGE[v.state].tone}>{BADGE[v.state].text}</Badge>}
          >
            <dl className="mb-4 grid grid-cols-2 gap-x-6 gap-y-3 rounded-md bg-ivory px-4 py-3 text-sm sm:grid-cols-4">
              <div>
                <dt className="text-xs text-muted">Version</dt>
                <dd className="font-medium text-plum-900">
                  v{v.major_no}.{v.minor_no}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Created</dt>
                <dd>{fmt(v.created_at)}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Generated</dt>
                <dd>{v.generated_at ? fmt(v.generated_at) : '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Notes</dt>
                <dd>{CHARGE[v.charge_type] ?? v.charge_type}</dd>
              </div>
            </dl>
            <VersionStatus v={v} recordId={recordId} canEdit={canEdit} />
            <ul
              className="flex flex-col divide-y divide-line border-t border-line"
              data-testid={`renditions-${v.major_no}.${v.minor_no}`}
            >
              {vDocs.map((d) => {
                const ex = exports.find((e) => e.document_id === d.id && e.status !== 'failed');
                const exFailed = !ex && exports.find((e) => e.document_id === d.id && e.status === 'failed');
                return (
                  <li key={d.id} className="flex flex-col gap-2 py-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <p className="font-medium">
                          PIF v{v.major_no}.{v.minor_no} — copy {d.rendition_no}
                        </p>
                        <p className="text-xs text-muted">
                          {fmt(d.created_at)} · {size(Number(d.size_bytes))} · SHA-256{' '}
                          <code className="break-all">{d.sha256}</code>
                        </p>
                      </div>
                      {d.status === 'available' ? (
                        <div className="flex flex-wrap gap-2">
                          <ActionForm action={downloadDocument} className="flex" testId={`download-pdf-${d.id}`}>
                            <input type="hidden" name="document_id" value={d.id} />
                            <Button variant="secondary">Download PDF</Button>
                          </ActionForm>
                          {ex?.status === 'ready' ? (
                            <ActionForm action={downloadPackage} className="flex" testId={`download-package-${d.id}`}>
                              <input type="hidden" name="export_id" value={ex.id} />
                              <Button variant="secondary">
                                Download export package ({ex.file_count} files, {size(Number(ex.size_bytes))})
                              </Button>
                            </ActionForm>
                          ) : ex?.status === 'queued' ? (
                            <Badge>Export package being prepared…</Badge>
                          ) : (
                            <ActionForm action={requestPackage} className="flex" testId={`request-package-${d.id}`}>
                              <input type="hidden" name="document_id" value={d.id} />
                              <Button variant="secondary">Prepare export package</Button>
                            </ActionForm>
                          )}
                        </div>
                      ) : (
                        <Badge tone="alert">Not available ({d.status.replaceAll('_', ' ')})</Badge>
                      )}
                    </div>
                    {exFailed && (
                      <p className="text-xs text-red-800">
                        The last export package could not be built
                        {exFailed.error_code === 'INTEGRITY_FAILED'
                          ? ': a stored file no longer matches its recorded fingerprint. Our team has been alerted.'
                          : exFailed.error_code === 'EXPORT_TOO_LARGE'
                            ? ': the documents exceed the package size limit.'
                            : '. You can try again.'}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
            {v.generated_at && canEdit && (
              <ActionForm action={rerenderPif} className="mt-3 flex items-center gap-3" testId={`rerender-${v.id}`}>
                <input type="hidden" name="version_id" value={v.id} />
                <Button variant="secondary">Make a new copy of this version (free)</Button>
                <span className="text-xs text-muted">
                  Renders the same version again, for example after a display problem. Previous copies are kept.
                </span>
              </ActionForm>
            )}
          </Card>
        );
      })}

      <Card title="About the export package">
        <p className="text-sm text-muted">
          The export package is a ZIP file containing the PIF PDF, every referenced original document exactly as
          uploaded (including the signed CPSR as a separate file), a document index, version and generation metadata,
          and a SHA-256 manifest (<code>SHA256SUMS</code>) so anyone can check that each file is unchanged. Every
          original is checked against its recorded fingerprint before it is packaged. Keep the PIF available at the
          Responsible Person&apos;s address for at least 10 years after the last batch is placed on the market.
        </p>
        <p className="mt-2 text-xs text-muted">{PLATFORM_DISCLAIMER}</p>
      </Card>
    </div>
  );
}
