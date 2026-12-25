import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverEnv } from '@/lib/config';
import { userClient } from '@/lib/database/server';
import { serviceClient } from '@/lib/database/service';
import { currentOrg } from '@/lib/pif/context';
import { GENERATION_TEXT } from '@/lib/pif/generation-status';
import { activeDocuments, evaluateBundle, loadRecordBundle } from '@/lib/pif/records';
import { DOCUMENT_KIND_LABEL } from '@/lib/pif/steps';
import { assessNotification, notificationLabel, notificationNote } from '@/lib/regulatory/notification';
import { CPSR_DETAIL, PLATFORM_DISCLAIMER, PREVIEW_WATERMARK, recordStatuses } from '@/lib/regulatory/status';

// Never indexed or cached; generated per request and not stored.
export const metadata: Metadata = { title: 'Draft preview', robots: { index: false, follow: false } };

const MARKET = { GB: 'Great Britain', NI: 'Northern Ireland', EU: 'European Union' } as const;
const fmt = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/London' }).format(
    new Date(iso),
  );
const s = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null);

function Row({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="grid grid-cols-3 gap-4 border-b border-line py-1.5 text-sm">
      <dt className="text-muted">{label}</dt>
      <dd className="col-span-2 whitespace-pre-wrap">{s(value) ?? <em className="text-red-800">Not provided</em>}</dd>
    </div>
  );
}

export default async function PreviewPage({ params }: PageProps<'/dashboard/pifs/[recordId]/preview'>) {
  const { recordId } = await params;
  if (!/^[0-9a-f-]{36}$/.test(recordId)) notFound();
  const { org } = await currentOrg();
  const { data: allowed } = await serviceClient().rpc('consume_rate_limit', {
    p_key: `preview:${org.organisationId}`,
    p_window_seconds: 3600,
    p_max: serverEnv().PREVIEWS_PER_HOUR,
  });
  if (allowed !== true) {
    return <p role="alert">Too many previews in the last hour. Please wait a little and try again.</p>;
  }
  let b;
  try {
    b = await loadRecordBundle(await userClient(), org.organisationId, recordId);
  } catch {
    notFound();
  }
  const ev = evaluateBundle(b);
  const sec = Object.fromEntries(b.sections.map((x) => [x.step, x.data])) as Record<number, Record<string, unknown>>;
  const docs = activeDocuments(b.documents);
  const now = new Date().toISOString();

  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <Link href={`/dashboard/pifs/${recordId}/7`} className="text-sm text-muted hover:underline">
        ← Back to review
      </Link>
      {!b.documentsComplete && (
        <p role="alert" className="text-sm text-red-800" data-testid="documents-incomplete">
          {GENERATION_TEXT.documentsIncomplete}
        </p>
      )}
      <article
        data-testid="draft-preview"
        className="relative overflow-hidden rounded-lg border-2 border-dashed border-red-800/40 bg-white p-10"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 flex select-none flex-col items-center justify-around"
        >
          {Array.from({ length: 6 }).map((_, i) => (
            <span key={i} className="-rotate-30 whitespace-nowrap text-4xl font-bold text-red-800/10">
              {PREVIEW_WATERMARK}
            </span>
          ))}
        </div>
        <div className="relative flex flex-col gap-6">
          <header className="border-b-2 border-red-800/40 pb-4">
            <p className="text-sm font-bold tracking-wide text-red-800" data-testid="watermark">
              {PREVIEW_WATERMARK}
            </p>
            <h1 className="mt-2 text-2xl font-semibold">{s(sec[1]?.name) ?? b.product.name}</h1>
            <p className="text-sm text-muted">
              Draft preview for {MARKET[b.record.market]} · regulatory profile {b.profile.name} (status:{' '}
              {b.profile.status}) · produced {fmt(now)} · not stored
            </p>
            <ul className="mt-2 flex flex-wrap gap-2 text-xs">
              {recordStatuses(b.record).map((x) => (
                <li key={x.label} className="rounded-full border border-line-strong px-2 py-0.5">
                  {x.label}
                </li>
              ))}
            </ul>
          </header>

          {ev.blockingMissing.length > 0 && (
            <section className="rounded border border-red-800/30 bg-red-50 p-4 text-sm" data-testid="preview-missing">
              <h2 className="font-semibold text-red-900">Required information or documents missing</h2>
              <ul className="mt-1 list-disc pl-5">
                {ev.blockingMissing.map((m) => (
                  <li key={m.code}>{m.message}</li>
                ))}
              </ul>
            </section>
          )}

          <section>
            <h2 className="mb-2 font-semibold">1. Product identification and description</h2>
            <dl>
              <Row label="Product name" value={sec[1]?.name} />
              <Row label="Brand" value={sec[1]?.brand} />
              <Row label="Category" value={sec[1]?.category} />
              <Row label="Product type" value={sec[1]?.product_type} />
              <Row label="Intended purpose" value={sec[1]?.intended_purpose} />
              <Row label="Description" value={sec[1]?.description} />
            </dl>
          </section>

          <section>
            <h2 className="mb-2 font-semibold">2. Responsible Person and manufacturer</h2>
            <dl>
              <Row label="Responsible Person" value={b.responsiblePerson?.name} />
              <Row
                label="Address"
                value={
                  b.responsiblePerson
                    ? `${b.responsiblePerson.address ?? ''}\n${b.responsiblePerson.country ?? ''}`
                    : null
                }
              />
              <Row label="Manufacturer" value={sec[2]?.manufacturer_name} />
              <Row label="Manufacturer address" value={sec[2]?.manufacturer_address} />
              {(() => {
                const a = assessNotification(
                  b.record.market,
                  sec[2]?.notification_reference as string | undefined,
                  sec[2]?.notification_system as string | undefined,
                );
                return (
                  <Row
                    label={notificationLabel(a)}
                    value={a.reference ? `${a.reference}\n${notificationNote(b.record.market, a)}` : null}
                  />
                );
              })()}
            </dl>
          </section>

          <section>
            <h2 className="mb-2 font-semibold">3. Formula</h2>
            {b.ingredients && b.ingredients.length > 0 ? (
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-muted">
                  <tr>
                    <th>INCI name</th>
                    <th>CAS no.</th>
                    <th>Concentration</th>
                    <th>Function</th>
                  </tr>
                </thead>
                <tbody>
                  {b.ingredients.map((i) => (
                    <tr key={i.id} className="border-t border-line">
                      <td>{i.inci_name ?? '—'}</td>
                      <td>{i.cas_no ?? '—'}</td>
                      <td>
                        {i.concentration_original ??
                          (i.concentration_value != null
                            ? `${i.concentration_value}${i.concentration_unit ?? '%'}`
                            : '—')}
                      </td>
                      <td>{i.function ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="text-sm text-red-800">No formulation selected or no ingredients entered.</p>
            )}
          </section>

          <section>
            <h2 className="mb-2 font-semibold">4. Manufacturing and GMP</h2>
            <dl>
              <Row label="Method of manufacture" value={sec[4]?.method} />
              <Row label="Manufacturing site" value={sec[4]?.manufacturing_site} />
              <Row label="GMP statement" value={sec[4]?.gmp_statement} />
              <Row label="GMP standard" value={sec[4]?.gmp_standard} />
            </dl>
          </section>

          <section>
            <h2 className="mb-2 font-semibold">5. Cosmetic Product Safety Report</h2>
            <p className="text-sm">{CPSR_DETAIL[b.record.cpsr_status]}</p>
            <p className="mt-1 text-xs text-muted">
              The CPSR is attached to the final PIF exactly as uploaded. This preview does not reproduce it.
            </p>
          </section>

          <section>
            <h2 className="mb-2 font-semibold">6. Claims and animal testing</h2>
            <dl>
              <Row label="Claims" value={sec[6]?.claims} />
              <Row label="Animal testing information" value={sec[6]?.animal_testing_statement} />
            </dl>
          </section>

          <section>
            <h2 className="mb-2 font-semibold">Supporting document index</h2>
            {docs.length ? (
              <table className="w-full text-left text-xs">
                <thead className="text-muted">
                  <tr>
                    <th>Type</th>
                    <th>File</th>
                    <th>Uploaded</th>
                    <th>SHA-256</th>
                  </tr>
                </thead>
                <tbody>
                  {docs.map((d) => (
                    <tr key={d.id} className="border-t border-line align-top">
                      <td>{DOCUMENT_KIND_LABEL[d.kind] ?? d.kind}</td>
                      <td className="break-all">{d.original_filename}</td>
                      <td>{fmt(d.uploaded_at)}</td>
                      <td className="font-mono break-all">{d.sha256}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="text-sm text-red-800">No documents available yet.</p>
            )}
          </section>

          <footer className="border-t border-line pt-3 text-xs text-muted">{PLATFORM_DISCLAIMER}</footer>
        </div>
      </article>
    </div>
  );
}
