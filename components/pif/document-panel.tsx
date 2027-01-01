'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { ActionForm } from '@/components/forms/action-form';
import {
  beginUpload,
  cancelDocumentDeletion,
  completeUpload,
  correctDocumentSource,
  declareCpsr,
  downloadDocument,
  refreshCompleteness,
  requestDocumentDeletion,
} from '@/app/(dashboard)/dashboard/_actions/documents';
import { uploadToQuarantine } from '@/lib/storage/browser';
import type { DocumentRow } from '@/lib/pif/records';

const SOURCES = [
  ['safety_assessor', 'Safety assessor'],
  ['manufacturer', 'Manufacturer'],
  ['supplier', 'Supplier'],
  ['laboratory', 'Laboratory'],
  ['customer', 'My business'],
  ['other', 'Other'],
] as const;

const REJECT_REASON: Record<string, string> = {
  malware: 'Rejected: the malware scan flagged this file. It has not been made available.',
  type_mismatch: 'Rejected: the file content does not match its type.',
  type_not_allowed: 'Rejected: this file type is not accepted.',
  too_large: 'Rejected: the file is larger than the upload limit.',
  empty: 'Rejected: the file is empty.',
};

const ACCEPT = '.pdf,.png,.jpg,.jpeg,.csv,.docx,.xlsx';
const date = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/London' }).format(
    new Date(iso),
  );

export function statusLabel(d: DocumentRow, editable = true): string {
  if (d.status === 'available') return 'Available';
  if (d.status === 'integrity_failed') return 'Withheld: failed an integrity check';
  if (d.status === 'rejected') return REJECT_REASON[String(d.scan_result?.reason)] ?? 'Rejected';
  // D57: the scanner failed on every attempt; the file is kept unchanged and checked again daily.
  if (d.scan_result?.reason === 'scanner_error')
    return `Waiting for the security check: your file is stored unchanged and will be checked again (not yet available).${editable ? ' You can also upload it again.' : ''}`;
  return d.scan_result ? 'Held in quarantine: awaiting malware scanning (not yet available)' : 'Checking file…';
}

function UploadControl({
  recordId,
  kind,
  supersedesId,
  label,
  defaultSource,
}: {
  recordId: string;
  kind: string;
  supersedesId?: string;
  label: string;
  defaultSource: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  function submit(form: FormData) {
    const file = fileRef.current?.files?.[0];
    if (!file) return setError('Choose a file first.');
    setError(null);
    setDone(null);
    start(async () => {
      const intent = await beginUpload({
        recordId,
        kind,
        filename: file.name,
        mimeType: file.type || 'application/octet-stream',
        size: file.size,
        sourceType: String(form.get('source_type')),
        sourceName: String(form.get('source_name') ?? '') || undefined,
        sourceReference: String(form.get('source_reference') ?? '') || undefined,
        supersedesId,
      });
      if (!intent.ok) return setError(intent.error);
      if (!(await uploadToQuarantine(intent.path, intent.token, file))) {
        return setError('The upload did not finish. Please try again.');
      }
      const fin = await completeUpload(intent.documentId);
      if (!fin.ok) return setError(fin.error ?? 'The upload did not finish.');
      if (fileRef.current) fileRef.current.value = '';
      setDone('Uploaded. The file is being checked before it becomes available.');
      router.refresh();
    });
  }

  return (
    <form action={submit} className="flex flex-wrap items-end gap-2 text-sm" aria-label={label}>
      <label className="flex flex-col gap-1">
        <span className="text-xs text-muted">File (PDF, PNG, JPEG, CSV, DOCX or XLSX)</span>
        <input
          ref={fileRef}
          type="file"
          name="file"
          accept={ACCEPT}
          required
          aria-label={`${label}: file`}
          className="text-sm"
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs text-muted">Source</span>
        <select
          name="source_type"
          defaultValue={defaultSource}
          className="rounded border border-line-strong bg-white px-2 py-1"
        >
          {SOURCES.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs text-muted">Source name (optional)</span>
        <input name="source_name" maxLength={200} className="rounded border border-line-strong bg-white px-2 py-1" />
      </label>
      <button
        type="submit"
        disabled={pending}
        className="rounded-md bg-plum-700 px-3 py-1.5 text-white disabled:opacity-60"
      >
        {pending ? 'Uploading…' : label}
      </button>
      {error && (
        <p role="alert" className="w-full text-red-700">
          {error}
        </p>
      )}
      {done && (
        <p role="status" className="w-full text-sage-800">
          {done}
        </p>
      )}
    </form>
  );
}

export function DocumentPanel({
  recordId,
  kind,
  label,
  documents,
  currentCpsrId,
  editable,
  textIssues = {},
}: {
  recordId: string;
  kind: string;
  label: string;
  documents: DocumentRow[];
  currentCpsrId: string | null;
  editable: boolean;
  /** D44 / S3-U4: per document, saved details a PIF cannot print (blocks final generation). */
  textIssues?: Record<string, string[]>;
}) {
  const router = useRouter();
  const checking = documents.some((d) => d.status === 'quarantined' && !d.scan_result);
  // While a scan is running, refresh a few times so the result appears without a reload.
  useEffect(() => {
    if (!checking) return;
    let n = 0;
    const t = setInterval(async () => {
      if (++n > 20) return clearInterval(t);
      await refreshCompleteness(recordId);
      router.refresh();
    }, 3000);
    return () => clearInterval(t);
  }, [checking, recordId, router]);

  const isCpsr = kind === 'cpsr';
  const supersededIds = new Set(
    documents
      .filter((d) => d.supersedes_id && d.status === 'available' && !d.deletion_requested_at)
      .map((d) => d.supersedes_id),
  );
  const pendingReplacement = new Set(
    documents.filter((d) => d.supersedes_id && d.status === 'quarantined').map((d) => d.supersedes_id),
  );
  // A withheld CPSR is kept and stays in the list, but no longer blocks a new upload (WP2, decision 1).
  const activeCpsr =
    isCpsr &&
    documents.some(
      (d) =>
        d.status !== 'rejected' &&
        d.status !== 'integrity_failed' &&
        !d.deletion_requested_at &&
        !supersededIds.has(d.id),
    );
  const withheld = isCpsr ? documents.filter((d) => d.status === 'integrity_failed' && !d.deletion_requested_at) : [];
  // A later CPSR is withheld: the database uses the earlier one again, so say so.
  const current = documents.find((d) => d.id === currentCpsrId);
  const earlierCpsrInUse =
    current !== undefined && withheld.some((d) => Date.parse(d.uploaded_at) > Date.parse(current.uploaded_at));

  return (
    <section className="rounded-md border border-line p-4" aria-label={label} data-testid={`documents-${kind}`}>
      <h3 className="mb-2 text-sm font-medium">{label}</h3>
      {documents.length === 0 && <p className="text-sm text-muted">Nothing uploaded.</p>}
      {earlierCpsrInUse && (
        <p role="alert" className="mb-3 text-sm text-red-800" data-testid="cpsr-earlier-in-use">
          The newer CPSR no longer matches the file you uploaded, so it is withheld and kept unchanged. The earlier CPSR
          is used for this PIF again.
          {editable && ' If it is not the right one, use Replace to upload the correct CPSR file.'}
        </p>
      )}
      <ul className="flex flex-col gap-3">
        {documents.map((d) => (
          <li key={d.id} className="rounded border border-line bg-canvas p-3 text-sm" data-testid="document">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="font-medium break-all">{d.original_filename}</span>
              <span className="text-xs text-muted">Uploaded {date(d.uploaded_at)}</span>
            </div>
            <p className="text-xs" data-testid="document-status">
              {statusLabel(d, editable)}
              {supersededIds.has(d.id) && ' · Replaced by a newer upload (this original is kept unchanged)'}
              {d.deletion_requested_at && ` · Deletion requested: ${d.deletion_reason ?? ''}`}
            </p>
            {d.sha256 && d.status === 'available' && (
              <p className="font-mono text-[11px] wrap-anywhere text-muted">SHA-256 {d.sha256}</p>
            )}
            {d.signature_present && (
              <p className="text-xs text-muted">
                Contains a digital signature. PIF Studio keeps the file byte-for-byte; it has not validated the
                signature.
              </p>
            )}
            {isCpsr && d.cpsr_signed_declaration && (
              <p className="text-xs text-muted">
                Declared {editable && 'by you '}on {d.cpsr_declared_at ? date(d.cpsr_declared_at) : '—'} as a complete
                assessment signed by {d.cpsr_assessor_name}.
              </p>
            )}
            {textIssues[d.id] && (
              <div className="mt-2 flex flex-col gap-2" data-testid="document-text-issues">
                <ul role="alert" className="list-disc pl-5 text-xs text-red-700">
                  {textIssues[d.id].map((m) => (
                    <li key={m}>{m}</li>
                  ))}
                </ul>
                {editable && (
                  <ActionForm action={correctDocumentSource} className="flex flex-wrap items-end gap-2 text-xs">
                    <input type="hidden" name="document_id" value={d.id} />
                    <input type="hidden" name="record_id" value={recordId} />
                    <label className="flex flex-col gap-1">
                      <span className="text-muted">Source name</span>
                      <input
                        name="source_name"
                        maxLength={200}
                        defaultValue={d.source_name ?? ''}
                        className="rounded border border-line-strong bg-white px-2 py-1"
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-muted">Source reference</span>
                      <input
                        name="source_reference"
                        maxLength={200}
                        defaultValue={d.source_reference ?? ''}
                        className="rounded border border-line-strong bg-white px-2 py-1"
                      />
                    </label>
                    <button
                      type="submit"
                      className="rounded border border-line-strong bg-white px-2 py-1 hover:bg-plum-50"
                    >
                      Correct source details
                    </button>
                  </ActionForm>
                )}
              </div>
            )}
            <div className="mt-2 flex flex-wrap gap-2">
              {d.status === 'available' && (
                <ActionForm action={downloadDocument} className="contents">
                  <input type="hidden" name="document_id" value={d.id} />
                  <button
                    type="submit"
                    className="rounded border border-line-strong bg-white px-2 py-1 text-xs hover:bg-plum-50"
                  >
                    Download original
                  </button>
                </ActionForm>
              )}
              {editable && d.deletion_requested_at && (
                <ActionForm action={cancelDocumentDeletion} className="contents">
                  <input type="hidden" name="document_id" value={d.id} />
                  <input type="hidden" name="record_id" value={recordId} />
                  <button
                    type="submit"
                    className="rounded border border-line-strong bg-white px-2 py-1 text-xs hover:bg-plum-50"
                  >
                    Cancel deletion request
                  </button>
                </ActionForm>
              )}
            </div>
            {editable && isCpsr && d.id === currentCpsrId && d.status === 'available' && !d.cpsr_signed_declaration && (
              <ActionForm
                action={declareCpsr}
                className="mt-3 flex flex-col gap-2 rounded border border-sage bg-plum-50 p-3"
                testId="cpsr-declaration"
              >
                <input type="hidden" name="document_id" value={d.id} />
                <input type="hidden" name="record_id" value={recordId} />
                <label className="flex flex-col gap-1 text-xs font-medium">
                  Safety assessor’s name (as shown in the report)
                  <input
                    name="assessor_name"
                    required
                    minLength={2}
                    maxLength={200}
                    className="rounded border border-line-strong bg-white px-2 py-1 text-sm font-normal"
                  />
                </label>
                <label className="flex items-start gap-2 text-xs">
                  <input type="checkbox" name="confirm" required className="mt-0.5" />
                  <span>
                    I declare that this file is a complete Cosmetic Product Safety Report (Parts A and B) for this
                    product, completed and signed by a suitably qualified safety assessor. I understand that PIF Studio
                    does not review or validate its content.
                  </span>
                </label>
                <button type="submit" className="self-start rounded-md bg-plum-700 px-3 py-1.5 text-xs text-white">
                  Confirm declaration
                </button>
              </ActionForm>
            )}
            {editable && !d.deletion_requested_at && d.status !== 'quarantined' && (
              <details className="mt-2 text-xs">
                <summary className="cursor-pointer text-muted">More actions</summary>
                <div className="mt-2 flex flex-col gap-3">
                  {d.status === 'available' && !supersededIds.has(d.id) && !pendingReplacement.has(d.id) && (
                    <div>
                      <p className="mb-1 text-muted">
                        Replace with a new file. The original is kept unchanged in the document history.
                        {isCpsr && ' A new CPSR needs a new declaration.'}
                      </p>
                      <UploadControl
                        recordId={recordId}
                        kind={kind}
                        supersedesId={d.id}
                        label="Upload replacement"
                        defaultSource={d.source_type}
                      />
                    </div>
                  )}
                  <ActionForm action={requestDocumentDeletion} className="flex flex-wrap items-end gap-2">
                    <input type="hidden" name="document_id" value={d.id} />
                    <input type="hidden" name="record_id" value={recordId} />
                    <label className="flex flex-col gap-1">
                      Reason for deletion request
                      <input
                        name="reason"
                        required
                        minLength={3}
                        maxLength={500}
                        className="rounded border border-line-strong bg-white px-2 py-1"
                      />
                    </label>
                    <button type="submit" className="rounded border border-red-700/40 bg-white px-2 py-1 text-red-800">
                      Request deletion
                    </button>
                  </ActionForm>
                  <p className="text-muted">
                    A deletion request removes the file from this PIF straight away. The stored original is kept until
                    the retention policy has been decided (documents may have to be kept for ten years).
                  </p>
                </div>
              </details>
            )}
          </li>
        ))}
      </ul>
      {editable && !activeCpsr && (
        <div className="mt-3">
          {withheld.length > 0 && (
            <p className="mb-2 text-sm" data-testid="cpsr-withheld">
              The stored CPSR no longer matches the file you uploaded, so it is withheld and kept unchanged. Upload the
              original CPSR file again. It is checked like any other upload and needs a new declaration.
            </p>
          )}
          <UploadControl
            recordId={recordId}
            kind={kind}
            label={isCpsr ? 'Upload CPSR' : 'Upload'}
            defaultSource={isCpsr ? 'safety_assessor' : 'customer'}
          />
        </div>
      )}
    </section>
  );
}
