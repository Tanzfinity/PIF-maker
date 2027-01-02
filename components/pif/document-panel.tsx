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
import { replacedIds } from '@/lib/pif/documents';
import type { DocumentRow } from '@/lib/pif/records';
import { formatDateTime } from '@/components/dashboard/format';
import { buttonClass, controlClass } from '@/components/ui/form';
import { useT } from '@/lib/i18n/client';
import { message } from './messages';
import { NoteList } from './note-list';
import type { Note } from './step-notes';

const SOURCES = [
  /* i18n */
  ['safety_assessor', 'Safety assessor'],
  ['manufacturer', 'Manufacturer'],
  ['supplier', 'Supplier'],
  ['laboratory', 'Laboratory'],
  ['customer', 'My business'],
  ['other', 'Other'],
] as const;

const REJECT_REASON: Record<string, string> = {
  /* i18n */
  malware: 'Rejected: the malware scan flagged this file. It has not been made available.',
  type_mismatch: 'Rejected: the file content does not match its type.',
  type_not_allowed: 'Rejected: this file type is not accepted.',
  too_large: 'Rejected: the file is larger than the upload limit.',
  empty: 'Rejected: the file is empty.',
  unscannable:
    'Rejected: this file could not be fully checked, for example because it is locked with a password. Upload a version that opens without a password.',
};

const ACCEPT = '.pdf,.png,.jpg,.jpeg,.csv,.docx,.xlsx';
const small = (variant: 'secondary' | 'primary' | 'danger' = 'secondary', extra = '') =>
  buttonClass(variant, `px-3! py-1.5! text-sm! ${extra}`);
const caption = 'text-[0.8125rem] font-normal text-muted';

const STATUS = {
  /* i18n */
  available: 'Available',
  withheld: 'Withheld: failed an integrity check',
  rejected: 'Rejected',
  quarantined: 'Held in quarantine: awaiting malware scanning (not yet available)',
  checking: 'Checking file…',
};

/** In English; the panel translates it (components/pif/messages.ts). */
export function statusLabel(d: DocumentRow, editable = true): string {
  if (d.status === 'available') return STATUS.available;
  if (d.status === 'integrity_failed') return STATUS.withheld;
  if (d.status === 'rejected') return REJECT_REASON[String(d.scan_result?.reason)] ?? STATUS.rejected;
  // D57: the scanner failed on every attempt; the file is kept unchanged and checked again daily.
  if (d.scan_result?.reason === 'scanner_error')
    return `Waiting for the security check: your file is stored unchanged and will be checked again (not yet available).${editable ? ' You can also upload it again.' : ''}`;
  return d.scan_result ? STATUS.quarantined : STATUS.checking;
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
  const t = useT();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  function submit(form: FormData) {
    const file = fileRef.current?.files?.[0];
    if (!file) return setError(t('Choose a file first.'));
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
      if (!intent.ok) return setError(message(t, intent.error));
      if (!(await uploadToQuarantine(intent.path, intent.token, file))) {
        return setError(t('The upload did not finish. Please try again.'));
      }
      const fin = await completeUpload(intent.documentId);
      if (!fin.ok) return setError(fin.error ? message(t, fin.error) : t('The upload did not finish.'));
      if (fileRef.current) fileRef.current.value = '';
      setDone(t('Uploaded. The file is being checked before it becomes available.'));
      router.refresh();
    });
  }

  return (
    <form action={submit} className="flex flex-wrap items-end gap-x-4 gap-y-3 text-sm" aria-label={label}>
      <label className="flex min-w-0 flex-col gap-1.5">
        <span className={caption}>{t('File (PDF, PNG, JPEG, CSV, DOCX or XLSX)')}</span>
        <input
          ref={fileRef}
          type="file"
          name="file"
          accept={ACCEPT}
          required
          aria-label={t('{action}: file', { action: label })}
          className={`${controlClass} max-w-full`}
        />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={caption}>{t('Source')}</span>
        <select name="source_type" defaultValue={defaultSource} className={controlClass}>
          {SOURCES.map(([v, l]) => (
            <option key={v} value={v}>
              {t(l)}
            </option>
          ))}
        </select>
      </label>
      <label className="flex min-w-40 flex-1 flex-col gap-1.5">
        <span className={caption}>{t('Source name (optional)')}</span>
        <input name="source_name" maxLength={200} className={controlClass} />
      </label>
      <button type="submit" disabled={pending} className={buttonClass('secondary')}>
        {pending ? t('Uploading…') : label}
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
  formula,
  editable,
  uploads = true,
  textIssues = {},
  notes = [],
}: {
  recordId: string;
  kind: string;
  label: string;
  documents: DocumentRow[];
  currentCpsrId: string | null;
  /** The formula on this page (formulaShown): a declaration is refused if it has changed since. */
  formula: string;
  editable: boolean;
  /** False while uploads are switched off (D87): the page says so once, and no upload is offered. */
  uploads?: boolean;
  /** D44 / S3-U4: per document, saved details a PIF cannot print (blocks final generation). */
  textIssues?: Record<string, string[]>;
  /** What the completeness check still asks for here. */
  notes?: Note[];
}) {
  const t = useT();
  const router = useRouter();
  const checking = documents.some((d) => d.status === 'quarantined' && !d.scan_result);
  // While a scan is running, refresh a few times so the result appears without a reload.
  useEffect(() => {
    if (!checking) return;
    let n = 0;
    const timer = setInterval(async () => {
      if (++n > 20) return clearInterval(timer);
      await refreshCompleteness(recordId);
      router.refresh();
    }, 3000);
    return () => clearInterval(timer);
  }, [checking, recordId, router]);

  const isCpsr = kind === 'cpsr';
  const declared = (d: DocumentRow) => {
    const vars = {
      date: d.cpsr_declared_at ? formatDateTime(t.locale, d.cpsr_declared_at) : t('an unknown date'),
      name: d.cpsr_assessor_name ?? '',
    };
    return editable
      ? t('Declared by you on {date} as a complete assessment signed by {name}.', vars)
      : t('Declared on {date} as a complete assessment signed by {name}.', vars);
  };
  const supersededIds = replacedIds(documents);
  // Of several CPSRs only the current one counts; an earlier one never comes back by itself.
  if (isCpsr) {
    for (const d of documents) if (d.status === 'available' && d.id !== currentCpsrId) supersededIds.add(d.id);
  }
  const pendingReplacement = new Set(
    documents.filter((d) => d.supersedes_id && d.status === 'quarantined').map((d) => d.supersedes_id),
  );
  // A withheld CPSR is kept and stays in the list, but no longer blocks a new upload (WP2, decision 1).
  const activeCpsr =
    isCpsr && (currentCpsrId !== null || documents.some((d) => d.status === 'quarantined' && !d.deletion_requested_at));
  const withheld = isCpsr ? documents.filter((d) => d.status === 'integrity_failed' && !d.deletion_requested_at) : [];

  return (
    <section
      className="grid gap-x-10 gap-y-4 border-t border-line py-6 lg:grid-cols-[17rem_minmax(0,1fr)]"
      aria-label={label}
      data-testid={`documents-${kind}`}
    >
      <div className="flex flex-col gap-1.5">
        <h3 className="text-base font-semibold">{label}</h3>
        <NoteList notes={notes} />
        {documents.length === 0 && notes.length === 0 && <p className="text-sm text-muted">{t('Nothing uploaded.')}</p>}
      </div>
      <div className="flex min-w-0 flex-col gap-4">
        {documents.length > 0 && (
          <ul className="flex flex-col divide-y divide-line">
            {documents.map((d) => (
              <li key={d.id} className="flex flex-col gap-2 py-4 text-sm first:pt-0 last:pb-0" data-testid="document">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <span className="font-semibold break-all">{d.original_filename}</span>
                  <span className={caption}>
                    {t('Uploaded {date}', { date: formatDateTime(t.locale, d.uploaded_at) })}
                  </span>
                </div>
                <p data-testid="document-status">{message(t, statusLabel(d, editable))}</p>
                {supersededIds.has(d.id) && (
                  <p className="text-muted">{t('Replaced by a newer upload (this original is kept unchanged)')}</p>
                )}
                {d.deletion_requested_at && (
                  <p className="text-muted">{t('Deletion requested: {reason}', { reason: d.deletion_reason ?? '' })}</p>
                )}
                {d.sha256 && d.status === 'available' && (
                  <p className="text-[0.8125rem] wrap-anywhere text-muted">SHA-256 {d.sha256}</p>
                )}
                {d.signature_present && (
                  <p className="max-w-[75ch] text-muted">
                    {t(
                      'Contains a digital signature. PIF Studio keeps the file byte-for-byte; it has not validated the signature.',
                    )}
                  </p>
                )}
                {isCpsr && d.cpsr_signed_declaration && <p className="max-w-[75ch] text-muted">{declared(d)}</p>}
                {textIssues[d.id] && (
                  <div className="flex flex-col gap-3" data-testid="document-text-issues">
                    <ul role="alert" className="list-disc pl-5 text-red-700">
                      {textIssues[d.id].map((m) => (
                        <li key={m}>{message(t, m)}</li>
                      ))}
                    </ul>
                    {editable && (
                      <ActionForm action={correctDocumentSource} className="flex flex-wrap items-end gap-x-4 gap-y-3">
                        <input type="hidden" name="document_id" value={d.id} />
                        <input type="hidden" name="record_id" value={recordId} />
                        <label className="flex flex-col gap-1.5">
                          <span className={caption}>{t('Source name')}</span>
                          <input
                            name="source_name"
                            maxLength={200}
                            defaultValue={d.source_name ?? ''}
                            className={controlClass}
                          />
                        </label>
                        <label className="flex flex-col gap-1.5">
                          <span className={caption}>{t('Source reference')}</span>
                          <input
                            name="source_reference"
                            maxLength={200}
                            defaultValue={d.source_reference ?? ''}
                            className={controlClass}
                          />
                        </label>
                        <button type="submit" className={buttonClass('secondary')}>
                          {t('Correct source details')}
                        </button>
                      </ActionForm>
                    )}
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  {d.status === 'available' && (
                    <ActionForm action={downloadDocument} className="contents">
                      <input type="hidden" name="document_id" value={d.id} />
                      <button type="submit" className={small()}>
                        {t('Download original')}
                      </button>
                    </ActionForm>
                  )}
                  {editable && d.deletion_requested_at && (
                    <ActionForm action={cancelDocumentDeletion} className="contents">
                      <input type="hidden" name="document_id" value={d.id} />
                      <input type="hidden" name="record_id" value={recordId} />
                      <button type="submit" className={small()}>
                        {t('Cancel deletion request')}
                      </button>
                    </ActionForm>
                  )}
                </div>
                {editable &&
                  isCpsr &&
                  d.id === currentCpsrId &&
                  d.status === 'available' &&
                  !d.cpsr_signed_declaration && (
                    <ActionForm
                      action={declareCpsr}
                      className="mt-2 flex flex-col gap-4 rounded-xl bg-plum-50 p-5"
                      testId="cpsr-declaration"
                    >
                      <input type="hidden" name="document_id" value={d.id} />
                      <input type="hidden" name="record_id" value={recordId} />
                      <input type="hidden" name="formula" value={formula} />
                      {/* The name stays on the document when a declaration is cleared (migration 3980). */}
                      {d.cpsr_assessor_name && (
                        <p className="max-w-[75ch] font-medium" data-testid="cpsr-confirm-again">
                          {t(
                            'The formula was changed after this CPSR was declared. Check that the CPSR covers the current formula, then confirm again. If it does not, upload the right CPSR.',
                          )}
                        </p>
                      )}
                      <label className="flex max-w-md flex-col gap-1.5 font-medium">
                        {t('Safety assessor’s name (as shown in the report)')}
                        <input
                          name="assessor_name"
                          required
                          minLength={2}
                          maxLength={200}
                          defaultValue={d.cpsr_assessor_name ?? ''}
                          className={controlClass}
                        />
                      </label>
                      <label className="flex max-w-[75ch] items-start gap-2.5">
                        <input type="checkbox" name="confirm" required className="mt-0.5" />
                        <span>
                          {t(
                            'I declare that this file is a complete Cosmetic Product Safety Report (Parts A and B) for this product, completed and signed by a suitably qualified safety assessor. I understand that PIF Studio does not review or validate its content.',
                          )}
                        </span>
                      </label>
                      <button type="submit" className={buttonClass('primary', 'self-start')}>
                        {t('Confirm declaration')}
                      </button>
                    </ActionForm>
                  )}
                {editable && !d.deletion_requested_at && d.status !== 'quarantined' && (
                  <details>
                    <summary className="w-fit cursor-pointer text-plum-700">{t('More actions')}</summary>
                    <div className="mt-3 flex flex-col gap-6">
                      {uploads &&
                        d.status === 'available' &&
                        !supersededIds.has(d.id) &&
                        !pendingReplacement.has(d.id) && (
                          <div className="flex flex-col gap-3">
                            <p className="text-muted">
                              {t('Replace with a new file. The original is kept unchanged in the document history.')}
                              {isCpsr && ` ${t('A new CPSR needs a new declaration.')}`}
                            </p>
                            <UploadControl
                              recordId={recordId}
                              kind={kind}
                              supersedesId={d.id}
                              label={t('Upload replacement')}
                              defaultSource={d.source_type}
                            />
                          </div>
                        )}
                      <div className="flex flex-col gap-3">
                        <ActionForm
                          action={requestDocumentDeletion}
                          className="flex flex-wrap items-end gap-x-4 gap-y-3"
                        >
                          <input type="hidden" name="document_id" value={d.id} />
                          <input type="hidden" name="record_id" value={recordId} />
                          <label className="flex min-w-48 flex-1 flex-col gap-1.5">
                            <span className={caption}>{t('Reason for deletion request')}</span>
                            <input name="reason" required minLength={3} maxLength={500} className={controlClass} />
                          </label>
                          <button type="submit" className={buttonClass('danger')}>
                            {t('Request deletion')}
                          </button>
                        </ActionForm>
                        <p className="max-w-[75ch] text-muted">
                          {t(
                            'A deletion request removes the file from this PIF straight away. The stored original is kept until the retention policy has been decided (documents may have to be kept for ten years).',
                          )}
                        </p>
                      </div>
                    </div>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
        {editable && uploads && !activeCpsr && (
          <div className="flex flex-col gap-3">
            {withheld.length > 0 && (
              <p className="max-w-[75ch] text-sm" data-testid="cpsr-withheld">
                {t(
                  'The stored CPSR no longer matches the file you uploaded, so it is withheld and kept unchanged. Upload the original CPSR file again. It is checked like any other upload and needs a new declaration.',
                )}
              </p>
            )}
            <UploadControl
              recordId={recordId}
              kind={kind}
              label={isCpsr ? t('Upload CPSR') : t('Upload')}
              defaultSource={isCpsr ? 'safety_assessor' : 'customer'}
            />
          </div>
        )}
      </div>
    </section>
  );
}
