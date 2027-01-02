/**
 * What happened to a generation attempt and to its credit (WP2, docs/specifications/reliable-
 * autosave-and-generation-retry-specification.md §4.2, §4.3, §5.2, §5.3). One place decides, for
 * step 7 and for the versions page. Everything is read from stored facts through the customer's own
 * access (RLS) and the organisation filter. A fact that cannot be read is "not known": never a
 * failure, and never "nothing was charged". Presentation only: the database decides eligibility,
 * duplicates and charges.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { readAll } from '@/lib/database/read-all';

export type AttemptState =
  'running' | 'completed' | 'cancelled' | 'integrity' | 'document_changed' | 'technical' | 'unknown';
export type CopyState = 'running' | 'failed' | 'failed_document';
/** Whether a generated PDF of the version can be downloaded now (pif_documents.status). */
export type FileState = 'available' | 'unavailable' | 'unknown';
/** `plan`: the version is covered by the product plan (migration 4020); a failed attempt does not count. */
export type CreditOutcome = 'none' | 'plan' | 'returned' | 'not_returned' | 'unknown';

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
  /** Being generated is not the same as downloadable: a stored PDF can be withheld later. */
  file: FileState;
  /** Job of the active attempt or copy, of the latest attempt and of the latest copy. */
  activeId: string | null;
  attemptId: string | null;
  copyId: string | null;
  /** When the active attempt was requested. */
  activeSince: string | null;
  /** When the latest attempt or new copy was requested. */
  attemptedAt: string | null;
  /** The documents of a version that failed an integrity check. Null: could not be read, or not needed. */
  documentIds: string[] | null;
  /** The product plans are switched on: "no credit was used" is not said. */
  byPlan?: boolean;
};
/**
 * Versions in page order (highest number first); `latest` is the one most recently attempted.
 * Not `complete`: some versions are missing, so `latest` is not known and nothing is concluded from
 * a version that is not in the list.
 */
export type Attempts = { versions: VersionView[]; latest: VersionView | undefined; complete: boolean };

/**
 * Every error code that can end a generation: lib/pdf, the job runner, and the codes set in the
 * database. A unit test compares this list with the TypeScript sources and the known SQL codes. A code missing at run time counts as technical.
 */
export const GENERATION_ERROR_STATES: Record<string, 'cancelled' | 'integrity' | 'document_changed' | 'technical'> = {
  INTEGRITY_FAILED: 'integrity',
  DOCUMENT_CHANGED: 'document_changed',
  NOT_ELIGIBLE: 'document_changed',
  CANCELLED: 'cancelled',
  GENERATION_OFF: 'cancelled',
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
  // A succeeded attempt set generated_at in the same transaction.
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
  if (chargeType === 'plan') return 'plan'; // it can never hold a credit (INV-7)
  if (!job) return 'unknown';
  if (!job.reservation_id) return chargeType === 'credit' ? 'unknown' : 'none';
  if (!lost || reservations?.get(job.reservation_id) !== 'released') return 'unknown';
  return lost.has(job.reservation_id) ? 'not_returned' : 'returned';
}

const JOB = 'id, pif_version_id, kind, status, error_code, reservation_id, created_at';
type AttemptRow = VersionRow & {
  attempt: JobRow[];
  active: JobRow[];
  copy: JobRow[];
  available: { id: string }[];
};
/** Few enough IDs for one request address. */
const CHUNK = 100;

/** Reservation status, and the reservations with an expiry entry; null for facts that could not be read. */
async function creditFacts(db: SupabaseClient, orgId: string, ids: string[]) {
  const chunks = Array.from({ length: Math.ceil(ids.length / CHUNK) }, (_, n) => ids.slice(n * CHUNK, (n + 1) * CHUNK));
  const [r, l] = await Promise.all([
    Promise.all(
      chunks.map((c) => db.from('credit_reservations').select('id, status').eq('organisation_id', orgId).in('id', c)),
    ),
    Promise.all(
      chunks.map((c) =>
        db
          .from('credit_transactions')
          .select('reservation_id')
          .eq('organisation_id', orgId)
          .in('type', ['subscription_expiry', 'grant_expiry'])
          .in('reservation_id', c),
      ),
    ),
  ]);
  return {
    reservations: r.some((x) => x.error)
      ? null
      : new Map(r.flatMap((x) => (x.data ?? []).map((y) => [y.id as string, y.status as string] as const))),
    lost: l.some((x) => x.error)
      ? null
      : new Set(l.flatMap((x) => (x.data ?? []).map((y) => y.reservation_id as string))),
  };
}

/** The IDs of the documents each version was made from (its frozen snapshot); no entry if not read. */
async function versionDocuments(db: SupabaseClient, orgId: string, ids: string[]) {
  const out = new Map<string, string[]>();
  for (let n = 0; n < ids.length; n += CHUNK) {
    const { data } = await db
      .from('pif_versions')
      .select('id, documents:snapshot->documents')
      .eq('organisation_id', orgId)
      .in('id', ids.slice(n, n + CHUNK));
    for (const v of (data ?? []) as { id: string; documents: unknown }[]) {
      if (Array.isArray(v.documents))
        out.set(
          v.id,
          (v.documents as { id: string }[]).map((d) => d.id),
        );
    }
  }
  return out;
}

/**
 * All versions of a record with their state, or null when they could not be read. Each version
 * brings its own latest attempt, active attempt, latest new copy and available PDF, in one
 * statement: no number of attempts can push out those of an older version. `byPlan`: the product plans are
 * switched on, so the texts do not speak of credits, except for an attempt that did hold one.
 */
export async function loadAttempts(
  db: SupabaseClient,
  orgId: string,
  recordId: string,
  byPlan = false,
): Promise<Attempts | null> {
  const list = await readAll<AttemptRow>((from, to) => {
    let q = db
      .from('pif_versions')
      .select(
        `id, major_no, minor_no, charge_type, generated_at, created_at,
         attempt:generation_jobs(${JOB}), active:generation_jobs(${JOB}), copy:generation_jobs(${JOB}),
         available:pif_documents(id)`,
        { count: 'exact' },
      )
      .eq('organisation_id', orgId)
      .eq('pif_record_id', recordId)
      .eq('attempt.kind', 'version')
      .eq('active.kind', 'version')
      .in('active.status', ['queued', 'running'])
      .eq('copy.kind', 'rerender')
      .eq('available.kind', 'generated_pif')
      .eq('available.status', 'available')
      .limit(1, { referencedTable: 'available' });
    for (const jobs of ['attempt', 'active', 'copy'])
      q = q
        .order('created_at', { ascending: false, referencedTable: jobs })
        .order('id', { ascending: false, referencedTable: jobs })
        .limit(1, { referencedTable: jobs });
    // The foreign key already ties these rows to the version's organisation; stated here as well.
    for (const own of ['attempt', 'active', 'copy', 'available']) q = q.eq(`${own}.organisation_id`, orgId);
    return q.order('major_no', { ascending: false }).order('minor_no', { ascending: false }).range(from, to);
  });
  if (!list) return null;
  const states = list.rows.map(({ attempt, active, copy, available, ...row }) => ({
    row,
    attempt: attempt[0],
    copied: copy[0],
    file: (available.length ? 'available' : 'unavailable') as FileState,
    ...versionState(row, [...attempt, ...active, ...copy]),
  }));

  const held = states.flatMap(({ state, job }) => (state !== 'completed' && job?.reservation_id) || []);
  const { reservations, lost } = await creditFacts(db, orgId, held);

  const documentIds = await versionDocuments(
    db,
    orgId,
    states.filter((s) => s.state === 'integrity').map((s) => s.row.id),
  );

  const versions = states.map(({ row, attempt, copied, file, state, copy, job }): VersionView => ({
    ...row,
    label: `${row.major_no}.${row.minor_no}`,
    state,
    copy,
    file,
    credit: state === 'completed' ? 'none' : creditOutcome(row.charge_type, job, reservations, lost),
    activeId: job && isActive(job) ? job.id : null,
    attemptId: attempt?.id ?? null,
    copyId: copied?.id ?? null,
    activeSince: job && isActive(job) ? job.created_at : null,
    attemptedAt: (copied ?? attempt)?.created_at ?? null,
    documentIds: documentIds.get(row.id) ?? null,
    byPlan,
  }));
  const newest = states.reduce<JobRow | undefined>(
    (a, { attempt: b }) => (b && (!a || Date.parse(b.created_at) > Date.parse(a.created_at)) ? b : a),
    undefined,
  );
  return {
    versions,
    latest: list.complete ? versions.find((x) => x.id === newest?.pif_version_id) : undefined,
    complete: list.complete,
  };
}

const LONG_MS = 5 * 60_000;
export const isLong = (activeSince: string | null, now = Date.now()) =>
  activeSince !== null && now - Date.parse(activeSince) > LONG_MS;

// ---------------------------------------------------------------------------
// Texts (§5.2, §5.3). Fixed strings; no error code, job ID or path. `not_returned` describes a lost
// credit and needs legal review (D30) before customers can see it.
// ---------------------------------------------------------------------------
export const CREDIT_TEXT: Record<Exclude<CreditOutcome, 'plan'>, string> = {
  none: 'No credit was used.',
  returned: 'The credit held for this attempt has been returned.',
  not_returned:
    'No PDF was produced. The credit held for this attempt could no longer be used when the attempt ended, so it was not returned to your balance.',
  unknown:
    'We cannot confirm here what happened to the credit for this attempt. Your credit balance shows what is available now.',
};

const COMPLETED_TEXT: Record<FileState, (label: string) => string> = {
  available: (v) => `Version ${v} has been generated. You can download it below.`,
  unavailable: (v) => `Version ${v} has been generated, but its PDF cannot be downloaded at the moment.`,
  unknown: (v) => `Version ${v} has been generated. We could not check whether its PDF can be downloaded.`,
};

/** What happened, for every role. What an editor can do about it is said separately (nextText). */
export function attemptText({
  label,
  state,
  credit,
  file,
  byPlan,
}: Pick<VersionView, 'label' | 'state' | 'credit' | 'file' | 'byPlan'>): string {
  const text = credit === 'plan' ? CREDIT_TEXT.none : CREDIT_TEXT[credit];
  // While the plans are switched on, credits are mentioned only for an attempt that may have held one.
  const c = !byPlan
    ? ` ${text}`
    : credit === 'none'
      ? ''
      : credit === 'plan'
        ? ' This attempt does not count.'
        : ` ${text}`;
  switch (state) {
    case 'running':
      return `Version ${label} is being generated.`;
    case 'completed':
      return COMPLETED_TEXT[file](label);
    case 'cancelled':
      return `Generation of version ${label} was cancelled before a PDF was produced. Your PIF and documents are unchanged.${c}`;
    case 'integrity':
      return `Version ${label} was not generated. A stored document no longer matches the file you uploaded, so we stopped and withheld that document.${c}`;
    case 'document_changed':
      return `Version ${label} was not generated, because a document it refers to was not available or could not be verified.${c}`;
    case 'technical':
      return `Version ${label} was not generated because of a technical problem on our side. Your PIF and documents are unchanged.${c}`;
    case 'unknown':
      return `We cannot show what happened to version ${label}.${byPlan && credit !== 'unknown' ? '' : ` ${CREDIT_TEXT.unknown}`}`;
  }
}

const EXISTING_COPIES: Record<FileState, string> = {
  available: 'Existing copies are unchanged.',
  unavailable: 'No copy can be downloaded at the moment.',
  unknown: 'We could not check whether an existing copy can be downloaded.',
};
export function copyText({
  copy,
  label,
  file,
  byPlan,
}: Pick<VersionView, 'label' | 'file' | 'byPlan'> & { copy: CopyState }): string {
  const none = byPlan ? '' : ' No credit was used.';
  switch (copy) {
    case 'running':
      return `A new copy of version ${label} is being prepared.${byPlan ? '' : ' No credit is used.'}`;
    case 'failed':
      return `The new copy of version ${label} could not be made. ${EXISTING_COPIES[file]}${none}`;
    case 'failed_document':
      return `The new copy of version ${label} could not be made, because a stored document did not pass its check. ${EXISTING_COPIES[file]}${none}`;
  }
}

/**
 * Keys and texts for the refresh notice (refresh-state.ts). A key names one attempt or copy of a version,
 * so that two in a row are told apart. The text under the version alone is for an attempt that ended and
 * was followed by another one before the page was read again.
 */
export const attemptKey = (v: Pick<VersionView, 'id' | 'activeId'>) => `${v.id}/${v.activeId}`;
export function resultTexts(versions: VersionView[]): Record<string, string> {
  // An attempt that has just ended is among the most recent ones.
  const recent = [...versions]
    .sort((a, b) => Date.parse(b.attemptedAt ?? b.created_at) - Date.parse(a.attemptedAt ?? a.created_at))
    .slice(0, 50);
  return Object.fromEntries(
    recent.flatMap((v) => {
      const copy = v.copy
        ? copyText({ ...v, copy: v.copy })
        : v.file === 'available'
          ? `The new copy of version ${v.label} is ready. You can download it below.`
          : attemptText(v);
      const latest = v.copyId ? copy : attemptText(v);
      return [
        [v.id, v.activeId ? GENERATION_TEXT.followed(v.label) : latest],
        [`${v.id}/${v.attemptId}`, attemptText(v)],
        [`${v.id}/${v.copyId}`, copy],
      ];
    }),
  );
}

/** The originals of the PIF that are withheld now and not resolved (snapshot.ts). Null: could not be read. */
export type Withheld = { ids: string[]; complete: boolean } | null;

/**
 * What someone who may edit this PIF can do now about a document problem. Null: nothing to add. The
 * upload instruction is given only while a document of that version is still withheld: what happened to
 * an old attempt stays true, but once the document was replaced there is nothing left to do about it.
 */
export function nextText(v: Pick<VersionView, 'state' | 'documentIds'>, withheld: Withheld): string | null {
  if (v.state === 'document_changed') return GENERATION_TEXT.documentNext;
  if (v.state !== 'integrity') return null;
  if (withheld?.complete && !withheld.ids.length) return null;
  if (v.documentIds && withheld?.ids.some((id) => v.documentIds?.includes(id))) return GENERATION_TEXT.integrityNext;
  return v.documentIds && withheld?.complete ? null : GENERATION_TEXT.integrityUnknown;
}

export const GENERATION_TEXT = /* i18n */ {
  long: (v: string) =>
    `Version ${v} is taking longer than usual. You can leave this page and check again later. The result will be shown here.`,
  unreadable: 'We could not load the versions of this PIF. Please try again.',
  incomplete:
    'We could not load the full history of this PIF, so some versions or their status may be missing here. Please try again.',
  filesUnreadable:
    'We could not load the complete list of generated PDFs, so some copies may be missing here. Please try again.',
  exportsUnreadable:
    'We could not load the details of the export packages. PDFs that are available can still be downloaded. Please try again later for the packages.',
  unlisted: 'The status of these versions could not be loaded. Copies that are available can still be downloaded.',
  newCopy: 'You can request a new copy of this version. It does not use a credit.',
  withheld: (files: string[]) =>
    `${files.length === 1 ? 'A stored document no longer matches the file you uploaded, so it is' : 'Stored documents no longer match the files you uploaded, so they are'} withheld and not used for a new PIF: ${files.map((f) => `“${f}”`).join(', ')}.`,
  withheldNext: 'If it is still needed, upload the original file again.',
  withheldSee: 'The documents of this PIF show which files are available now:',
  integrityNext:
    'Open the documents of this PIF to check which files are available now. If the withheld document is still needed, upload the original file again.',
  integrityUnknown:
    'We could not check whether that document is still withheld. The documents of this PIF show which files are available now.',
  documentsIncomplete:
    'We could not load all documents of this PIF. Documents and warnings about withheld documents may be missing here, and the completeness shown may not be right. Please try again.',
  documentNext: 'Check the documents, then review the PIF again.',
  followed: (v: string) =>
    `An earlier attempt for version ${v} has ended, and another one is in progress. Its result will be shown here.`,
  switchedOff: 'New PDFs and new copies cannot be generated at the moment. PDFs that are available can be downloaded.',
  switchUnknown: 'We could not check whether new PDFs or new copies can be generated at the moment.',
  planUnreadable:
    'We could not check whether this PIF can be generated. This check does not start a generation or use a credit.',
  creditsUnreadable: 'We could not load your credit balance. Please try again later.',
  archived: 'This PIF is archived, so a new version is not offered here.',
  reviewStep: 'Open the review step to see whether you can try again.',
  retryCredit: (v: string) =>
    `Version ${v} has not been generated yet. Trying again uses 1 PIF credit, and only if the PDF is generated successfully.`,
  retryFree: (v: string) => `Version ${v} has not been generated yet. Trying again does not use a credit.`,
  source: {
    subscription: 'This will use 1 of your included monthly credits.',
    signup: 'This will use 1 of your free signup credits.',
    purchased: 'This will use 1 of your purchased credits.',
  },
  correctionOnly:
    'If every change listed above only corrects an entry error, mark each one as a correction: a correction does not use a credit.',
  wait: 'Another version of this PIF is being generated. Please wait until it has finished, then review this PIF again.',
  sameContent: 'The PIF as it is now has the same content as that version, so there is nothing new to generate.',
  notDownloadable: 'Its PDF cannot be downloaded at the moment.',
  alreadyGenerated: (v: string) => `This content was already generated as version ${v}. No credit is used.`,
};

/** The same texts while the product plans are switched on (migration 4020): nothing is said about credits. */
export const PLAN_TEXT = /* i18n */ {
  newCopy: 'You can request a new copy of this version.',
  planUnreadable: 'We could not check whether this PIF can be generated.',
  retry: (v: string) => `Version ${v} has not been generated yet.`,
  alreadyGenerated: (v: string) => `This content was already generated as version ${v}.`,
};
