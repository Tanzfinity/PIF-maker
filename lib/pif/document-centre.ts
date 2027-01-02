/**
 * The document centre: every document of one organisation, read only. The client passed in is the
 * signed-in user's (RLS); the organisation filter comes on top of it. Nothing here offers a file that
 * the download action would refuse: only `available` documents can be downloaded.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Translate } from '@/lib/i18n/translate';
import { STEP_DOCUMENTS } from './steps';

export const PAGE_SIZE = 25;

export const KIND_LABEL: Record<string, string> = {
  /* i18n */
  cpsr: 'Cosmetic Product Safety Report (CPSR)',
  formula_sheet: 'Formula sheet (confidential)',
  supplier_spec: 'Supplier specifications',
  gmp: 'GMP evidence',
  stability: 'Stability data',
  micro: 'Microbiological data',
  packaging: 'Packaging compatibility',
  claims_evidence: 'Claims evidence',
  animal_testing: 'Animal testing statements',
  sds: 'Safety data sheet',
  coa: 'Certificate of analysis',
  other: 'Other safety documents',
  generated_pif: 'Generated PIF file',
};

/** Status filter: the word in the address and the stored status behind it. */
export const STATUS_FILTER = {
  checking: 'quarantined',
  available: 'available',
  rejected: 'rejected',
  withheld: 'integrity_failed',
} as const;
export type StatusKey = keyof typeof STATUS_FILTER;
export const STATUS_LABEL: Record<StatusKey, string> = {
  /* i18n */
  checking: 'Checking',
  available: 'Available',
  rejected: 'Rejected',
  withheld: 'Withheld',
};

const REJECTED: Record<string, string> = {
  /* i18n */
  malware: 'The security check flagged this file.',
  type_mismatch: 'The file content does not match its type.',
  type_not_allowed: 'This file type is not accepted.',
  too_large: 'The file is larger than the upload limit.',
  empty: 'The file is empty.',
  unscannable:
    'This file could not be fully checked, for example because it is locked with a password. Upload a version that opens without a password.',
};

export type CentreRow = {
  id: string;
  kind: string;
  original_filename: string;
  size_bytes: number;
  status: (typeof STATUS_FILTER)[StatusKey];
  uploaded_at: string;
  deletion_requested_at: string | null;
  reason: string | null;
  verdict: string | null;
  pif_records: { id: string; market: 'GB' | 'NI' | 'EU'; products: { name: string } | null } | null;
};

export const statusKey = (status: CentreRow['status']) =>
  (Object.keys(STATUS_FILTER) as StatusKey[]).find((k) => STATUS_FILTER[k] === status) ?? 'checking';

/** What the status means for this file, when the short label does not say enough. */
export function statusDetail(d: Pick<CentreRow, 'status' | 'reason' | 'verdict'>, t: Translate): string | null {
  if (d.status === 'integrity_failed') return t('The stored file failed an integrity check. It is kept unchanged.');
  if (d.status === 'rejected') return d.reason && REJECTED[d.reason] ? t(REJECTED[d.reason]) : null;
  if (d.status === 'quarantined' && (d.verdict || d.reason)) return t('Held until the security check has run.');
  return null;
}

/** The page where a document is managed: the wizard step of its type, or the versions page. */
export function managedAt(d: Pick<CentreRow, 'kind' | 'pif_records'>): string | null {
  if (!d.pif_records) return null;
  const base = `/dashboard/pifs/${d.pif_records.id}`;
  if (d.kind === 'generated_pif') return `${base}/versions`;
  const step = Object.entries(STEP_DOCUMENTS).find(([, docs]) => docs.some((x) => x.kind === d.kind))?.[0];
  return `${base}/${step ?? 7}`;
}

export type DocumentFilters = { kind?: string; status?: StatusKey; product?: string; q?: string; page: number };
type Params = Record<string, string | string[] | undefined>;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Filters from the address. Anything unknown is ignored, never passed on. */
export function parseDocumentFilters(p: Params): DocumentFilters {
  const kind = first(p.type);
  const status = first(p.status);
  const product = first(p.product);
  const q = first(p.q)?.trim().slice(0, 100);
  const page = Number(first(p.page));
  return {
    kind: kind && Object.hasOwn(KIND_LABEL, kind) ? kind : undefined,
    status: status && Object.hasOwn(STATUS_FILTER, status) ? (status as StatusKey) : undefined,
    product: product && UUID.test(product) ? product : undefined,
    q: q || undefined,
    page: Number.isInteger(page) && page >= 1 && page <= 100_000 ? page : 1,
  };
}

export function documentsHref(f: DocumentFilters): string {
  const s = new URLSearchParams();
  if (f.q) s.set('q', f.q);
  if (f.kind) s.set('type', f.kind);
  if (f.status) s.set('status', f.status);
  if (f.product) s.set('product', f.product);
  if (f.page > 1) s.set('page', String(f.page));
  const qs = s.toString();
  return `/dashboard/documents${qs ? `?${qs}` : ''}`;
}

/**
 * A typed name as a literal "contains" pattern. PostgREST also reads * as a wildcard and has no
 * escape for it, so a typed * matches any single character instead.
 */
export const containsPattern = (q: string) => `%${q.replace(/[\\%_]/g, '\\$&').replaceAll('*', '_')}%`;

export type DocumentPage = { rows: CentreRow[]; total: number; replaced: Set<string> };

/** One page, newest first with a fixed order. Null: the list could not be read. */
export async function loadDocumentPage(
  db: SupabaseClient,
  organisationId: string,
  f: DocumentFilters,
): Promise<DocumentPage | null> {
  const record = `pif_records${f.product ? '!inner' : ''}(id, market, products(name))`;
  const build = (columns: string, head: boolean) => {
    let query = db
      .from('pif_documents')
      .select(columns, { count: 'exact', head })
      .eq('organisation_id', organisationId);
    if (f.kind) query = query.eq('kind', f.kind);
    if (f.status) query = query.eq('status', STATUS_FILTER[f.status]);
    if (f.product) query = query.eq('pif_records.product_id', f.product);
    if (f.q) query = query.ilike('original_filename', containsPattern(f.q));
    return query;
  };
  const counted = await build(`id, ${record}`, true);
  if (counted.error || counted.count === null) return null;
  const total = counted.count;
  const from = (f.page - 1) * PAGE_SIZE;
  if (from >= total) return { rows: [], total, replaced: new Set() };
  const { data, error } = await build(
    `id, kind, original_filename, size_bytes, status, uploaded_at, deletion_requested_at, reason:scan_result->>reason, verdict:scan_result->>verdict, ${record}`,
    false,
  )
    .order('uploaded_at', { ascending: false })
    .order('id')
    .range(from, from + PAGE_SIZE - 1);
  if (error) return null;
  const rows = data as unknown as CentreRow[];
  if (!rows.length) return { rows, total, replaced: new Set() };
  // The same rule as the wizard (./documents.ts): a newer upload that was in use, also if it is withheld now.
  const newer = await db
    .from('pif_documents')
    .select('supersedes_id')
    .eq('organisation_id', organisationId)
    .eq('storage_bucket', 'documents')
    .in('status', ['available', 'integrity_failed'])
    .is('deletion_requested_at', null)
    .in(
      'supersedes_id',
      rows.map((r) => r.id),
    );
  if (newer.error) return null;
  return { rows, total, replaced: new Set(newer.data.map((r) => r.supersedes_id as string)) };
}
