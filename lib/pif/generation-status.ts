/**
 * What happened to a generation attempt and to its credit (WP2, docs/specifications/reliable-
 * autosave-and-generation-retry-specification.md §4.2, §4.3, §5.2, §5.3). One place decides, for
 * step 7 and for the versions page. Everything is read from stored facts through the customer's own
 * access (RLS) and the organisation filter. A fact that cannot be read is "not known": never a
 * failure, and never "nothing was charged". Presentation only: the database decides eligibility,
 * duplicates and charges.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export type AttemptState =
  'running' | 'completed' | 'cancelled' | 'integrity' | 'document_changed' | 'technical' | 'unknown';
export type CopyState = 'running' | 'failed' | 'failed_document';
export type CreditOutcome = 'none' | 'returned' | 'not_returned' | 'unknown';

export type VersionRow = {
  id: string;
  major_no: number;
  minor_no: number;
  charge_type: string;
  generated_at: string | null;
  created_at: string;
};
export type JobRow = {
  id: string;
  pif_version_id: string;
  kind: string;
  status: string;
  error_code: string | null;
  reservation_id: string | null;
  created_at: string;
};
export type VersionView = VersionRow & {
  label: string;
  state: AttemptState;
  /** The latest new copy of a generated version, while it runs or after it failed. */
  copy: CopyState | null;
  credit: CreditOutcome;
  /** When the active attempt was requested. */
  activeSince: string | null;
};
/** Versions in page order (highest number first); `latest` is the one most recently attempted. */
export type Attempts = { versions: VersionView[]; latest: VersionView | undefined };

/**
 * Every error code that can end a generation: lib/pdf, the job runner, and the codes set in the
 * database. A unit test compares this list with the TypeScript sources and the known SQL codes. A code missing at run time counts as technical.
 */
export const GENERATION_ERROR_STATES: Record<string, 'cancelled' | 'integrity' | 'document_changed' | 'technical'> = {
  INTEGRITY_FAILED: 'integrity',
  DOCUMENT_CHANGED: 'document_changed',
  NOT_ELIGIBLE: 'document_changed',
  CANCELLED: 'cancelled',
  LOAD_FAILED: 'technical',
  NOT_FOUND: 'technical',
  SNAPSHOT_UNSUPPORTED: 'technical',
  STORAGE_FAILED: 'technical',
  BAD_PAYLOAD: 'technical',
  RENDER_FAILED: 'technical',
  STALE_LEASE: 'technical',
  LEASE_EXPIRED: 'technical',
  COMMIT_FAILED: 'technical',
  PDF_INVALID: 'technical',
  DEADLINE_EXCEEDED: 'technical',
  UNEXPECTED: 'technical',
  NO_HANDLER: 'technical',
  RECOVERY_FAILED: 'technical',
  RESERVATION_EXPIRED: 'technical',
};
const errorState = (j: JobRow) => (j.error_code && GENERATION_ERROR_STATES[j.error_code]) || 'technical';
const isActive = (j: JobRow) => j.status === 'queued' || j.status === 'running';

/** `jobs`: the version's jobs, newest first. */
export function versionState(
  version: Pick<VersionRow, 'generated_at'>,
  jobs: JobRow[],
): { state: AttemptState; copy: CopyState | null; job: JobRow | undefined } {
  const attempts = jobs.filter((j) => j.kind === 'version');
  // A succeeded attempt set generated_at in the same transaction; it may have been read a moment later.
  if (version.generated_at || attempts.some((j) => j.status === 'succeeded')) {
    const job = jobs.find((j) => j.kind === 'rerender');
    if (!job || job.status === 'succeeded') return { state: 'completed', copy: null, job: undefined };
    const copy = isActive(job)
      ? 'running'
      : ['integrity', 'document_changed'].includes(errorState(job))
        ? 'failed_document'
        : 'failed';
    return { state: 'completed', copy, job };
  }
  const active = attempts.find(isActive);
  if (active) return { state: 'running', copy: null, job: active };
  const job = attempts[0];
  if (!job) return { state: 'unknown', copy: null, job };
  return { state: job.status === 'cancelled' ? 'cancelled' : errorState(job), copy: null, job };
}

/**
 * The credit of an attempt that ended without a PDF, from its own reservation. `lost` holds the
 * reservations with an expiry entry in the ledger: the credit was not returned. That entry does not
 * prove an expiry (a refund of the allowance writes the same one), so no cause is named. Null means
 * the facts could not be read.
 */
export function creditOutcome(
  chargeType: string,
  job: JobRow | undefined,
  reservations: ReadonlyMap<string, string> | null,
  lost: ReadonlySet<string> | null,
): CreditOutcome {
  if (!job) return 'unknown';
  if (!job.reservation_id) return chargeType === 'credit' ? 'unknown' : 'none';
  if (!lost || reservations?.get(job.reservation_id) !== 'released') return 'unknown';
  return lost.has(job.reservation_id) ? 'not_returned' : 'returned';
}

/** All versions of a record with their state, or null when they could not be read. */
export async function loadAttempts(db: SupabaseClient, orgId: string, recordId: string): Promise<Attempts | null> {
  const v = await db
    .from('pif_versions')
    .select('id, major_no, minor_no, charge_type, generated_at, created_at')
    .eq('organisation_id', orgId)
    .eq('pif_record_id', recordId)
    .order('major_no', { ascending: false })
    .order('minor_no', { ascending: false });
  if (v.error) return null;
  const rows = v.data as VersionRow[];
  if (!rows.length) return { versions: [], latest: undefined };
  const j = await db
    .from('generation_jobs')
    .select(
      'id, pif_version_id, kind, status, error_code, reservation_id, created_at, pif_versions!inner(pif_record_id)',
    )
    .eq('organisation_id', orgId)
    .eq('pif_versions.pif_record_id', recordId)
    .order('created_at', { ascending: false });
  if (j.error) return null;
  const jobs = j.data as unknown as JobRow[];
  const states = rows.map((row) => ({
    row,
    ...versionState(
      row,
      jobs.filter((x) => x.pif_version_id === row.id),
    ),
  }));

  const held = states.flatMap(({ state, job }) => (state !== 'completed' && job?.reservation_id) || []);
  let reservations: Map<string, string> | null = new Map();
  let lost: Set<string> | null = new Set();
  if (held.length) {
    const [r, l] = await Promise.all([
      db.from('credit_reservations').select('id, status').eq('organisation_id', orgId).in('id', held),
      db
        .from('credit_transactions')
        .select('reservation_id')
        .eq('organisation_id', orgId)
        .in('type', ['subscription_expiry', 'grant_expiry'])
        .in('reservation_id', held),
    ]);
    reservations = r.error ? null : new Map(r.data.map((x) => [x.id as string, x.status as string]));
    lost = l.error ? null : new Set(l.data.map((x) => x.reservation_id as string));
  }

  const versions = states.map(({ row, state, copy, job }): VersionView => ({
    ...row,
    label: `${row.major_no}.${row.minor_no}`,
    state,
    copy,
    credit: state === 'completed' ? 'none' : creditOutcome(row.charge_type, job, reservations, lost),
    activeSince: job && isActive(job) ? job.created_at : null,
  }));
  const newest = jobs.find((x) => x.kind === 'version')?.pif_version_id;
  return { versions, latest: versions.find((x) => x.id === newest) };
}

const LONG_MS = 5 * 60_000;
export const isLong = (activeSince: string | null, now = Date.now()) =>
  activeSince !== null && now - Date.parse(activeSince) > LONG_MS;

// ---------------------------------------------------------------------------
// Texts (§5.2, §5.3). Fixed strings; no error code, job ID or path. `not_returned` describes a lost
// credit and needs legal review (D30) before customers can see it.
// ---------------------------------------------------------------------------
export const CREDIT_TEXT: Record<CreditOutcome, string> = {
  none: 'No credit was used.',
  returned: 'The credit held for this attempt has been returned.',
  not_returned:
    'No PDF was produced. The credit held for this attempt could no longer be used when the attempt ended, so it was not returned to your balance.',
  unknown:
    'We cannot confirm here what happened to the credit for this attempt. Your credit balance shows what is available now.',
};

export function attemptText({ label, state, credit }: Pick<VersionView, 'label' | 'state' | 'credit'>): string {
  const c = CREDIT_TEXT[credit];
  switch (state) {
    case 'running':
      return `Version ${label} is being generated.`;
    case 'completed':
      return `Version ${label} has been generated. You can download it below.`;
    case 'cancelled':
      return `Generation of version ${label} was cancelled before a PDF was produced. Your PIF and documents are unchanged. ${c}`;
    case 'integrity':
      return `Version ${label} was not generated. A stored document no longer matches the file you uploaded, so we stopped and withheld that document. ${c} Open the documents of this PIF and upload the original file again.`;
    case 'document_changed':
      return `Version ${label} was not generated, because a document it refers to was changed, replaced or withdrawn. ${c} Check the documents, then review the PIF again.`;
    case 'technical':
      return `Version ${label} was not generated because of a technical problem on our side. Your PIF and documents are unchanged. ${c}`;
    case 'unknown':
      return `We cannot show what happened to version ${label}. ${CREDIT_TEXT.unknown}`;
  }
}

export const COPY_TEXT: Record<CopyState, (label: string) => string> = {
  running: (v) => `A new copy of version ${v} is being prepared. No credit is used.`,
  failed: (v) =>
    `The new copy of version ${v} could not be made. Existing copies are unchanged. No credit was used. You can request a new copy again.`,
  failed_document: (v) =>
    `The new copy of version ${v} could not be made, because a stored document did not pass its check. Existing copies are unchanged. No credit was used.`,
};

export const GENERATION_TEXT = {
  long: (v: string) =>
    `Version ${v} is taking longer than usual. You can leave this page and check again later. The result will be shown here.`,
  unreadable: 'We could not load the versions of this PIF. Nothing has been lost. Please try again.',
  reviewStep: 'Open the review step to see whether you can try again.',
  viewer: 'An owner, administrator or editor can check whether it can be tried again.',
  retryCredit: (v: string) =>
    `Version ${v} has not been generated yet. Trying again uses 1 PIF credit, and only if the PDF is generated successfully.`,
  retryFree: (v: string) => `Version ${v} has not been generated yet. Trying again does not use a credit.`,
  confirmRetry: (v: string) =>
    `I confirm that generating version ${v} uses 1 PIF credit. The credit is only used if the PDF is generated successfully.`,
  alreadyGenerated: (v: string) => `This content was already generated as version ${v}. No credit is used.`,
};
