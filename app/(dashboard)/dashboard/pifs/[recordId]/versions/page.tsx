import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { downloadDocument } from '../../../_actions/documents';
import { downloadPackage, requestPackage, rerenderPif } from '../../../_actions/generation';
import { ActionForm } from '@/components/forms/action-form';
import { Badge, Button, Card, PageTitle } from '@/components/ui/form';
import { ButtonLink } from '@/components/ui/button-link';
import { ProductThumbnail } from '@/components/ui/prototype-image';
import { userClient } from '@/lib/database/server';
import { currentOrg } from '@/lib/pif/context';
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

type Version = {
  id: string;
  major_no: number;
  minor_no: number;
  charge_type: string;
  generated_at: string | null;
  created_at: string;
};
type Job = {
  id: string;
  pif_version_id: string;
  kind: string;
  status: string;
  error_code: string | null;
  created_at: string;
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

export default async function VersionsPage({ params, searchParams }: PageProps<'/dashboard/pifs/[recordId]/versions'>) {
  const { recordId } = await params;
  const started = (await searchParams).started === '1';
  if (!uuid.test(recordId)) notFound();
  const { org, canEdit } = await currentOrg();
  const db = await userClient();
  const { data: rec } = await db
    .from('pif_records')
    .select('id, market, products(name)')
    .eq('id', recordId)
    .eq('organisation_id', org.organisationId)
    .maybeSingle();
  if (!rec) notFound();
  const record = rec as unknown as { id: string; market: keyof typeof MARKET; products: { name: string } | null };

  const versions = ((
    await db
      .from('pif_versions')
      .select('id, major_no, minor_no, charge_type, generated_at, created_at')
      .eq('pif_record_id', recordId)
      .eq('organisation_id', org.organisationId)
      .order('major_no', { ascending: false })
      .order('minor_no', { ascending: false })
  ).data ?? []) as Version[];
  const ids = versions.map((v) => v.id);
  const jobs = ids.length
    ? (((
        await db
          .from('generation_jobs')
          .select('id, pif_version_id, kind, status, error_code, created_at')
          .in('pif_version_id', ids)
          .order('created_at', { ascending: false })
      ).data ?? []) as Job[])
    : [];
  const docs = ids.length
    ? (((
        await db
          .from('pif_documents')
          .select('id, pif_version_id, rendition_no, size_bytes, sha256, status, created_at')
          .eq('pif_record_id', recordId)
          .eq('kind', 'generated_pif')
          .order('rendition_no', { ascending: false })
      ).data ?? []) as Doc[])
    : [];
  const exports = docs.length
    ? (((
        await db
          .from('pif_exports')
          .select('id, document_id, status, size_bytes, file_count, error_code, created_at')
          .in(
            'document_id',
            docs.map((d) => d.id),
          )
          .order('created_at', { ascending: false })
      ).data ?? []) as Export[])
    : [];
  const active = jobs.filter((j) => j.status === 'queued' || j.status === 'running');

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

      {(started || active.length > 0) && (
        <Card>
          <p className="text-sm" role="status" data-testid="generation-in-progress">
            {active.length > 0
              ? 'Your PIF is being generated. This usually takes a few seconds; refresh this page to see it.'
              : 'Generation finished.'}{' '}
            If generation fails for a technical reason, any credit reserved for it is returned automatically.
          </p>
        </Card>
      )}

      {versions.length === 0 && (
        <Card>
          <p className="text-sm text-muted">No versions have been generated yet.</p>
        </Card>
      )}

      {versions.map((v) => {
        const vJobs = jobs.filter((j) => j.pif_version_id === v.id);
        const vDocs = docs.filter((d) => d.pif_version_id === v.id);
        const failed = vJobs.find((j) => j.status === 'dead' || j.status === 'failed');
        const running = vJobs.some((j) => j.status === 'queued' || j.status === 'running');
        return (
          <Card
            key={v.id}
            title={`Version ${v.major_no}.${v.minor_no}`}
            actions={
              v.generated_at ? (
                <Badge tone="info">Generated</Badge>
              ) : running ? (
                <Badge>Generating…</Badge>
              ) : (
                <Badge tone="warning">Not generated</Badge>
              )
            }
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
            {!v.generated_at && failed && !running && (
              <p className="mb-3 text-sm text-red-800" data-testid="generation-failed">
                Generation failed because of a technical problem. Any credit reserved for it has been returned. You can
                start generation again from the review step without being charged twice.
              </p>
            )}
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
