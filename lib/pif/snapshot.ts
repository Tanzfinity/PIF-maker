/**
 * Final PIF snapshot (Milestone 5). The canonical, frozen content of one PIF version, built on
 * the server from the database, never from the browser. The same snapshot drives:
 *   - the charging decision (hashes and change items, lib/regulatory/materiality/v1.ts);
 *   - the eligibility checks in request_generation (market, profile, documents; migration 1900);
 *   - the PDF (lib/pdf/template.ts) and the export package (lib/pdf/package.ts).
 *
 * Everything here is deterministic: the same database state gives the same snapshot and hash
 * (no clock, no random values), so an identical regeneration is recognised and free.
 */
import type { PifSnapshot, SnapshotIngredient } from '@/lib/regulatory/materiality/v1';
import type { RuleResult } from '@/lib/regulatory/completeness/v1';
import type { CpsrStatus, DocumentationStatus } from '@/lib/regulatory/status';
import { assessNotification, type NotificationAssessment } from '@/lib/regulatory/notification';
import { safeFilename } from '@/lib/storage/inspect';
import { CLAIM_LABEL, parseClaimCategories } from './claims';
import { activeDocuments, evaluateBundle, type DocumentRow, type RecordBundle } from './records';
import { DOCUMENT_KIND_LABEL, STEP_DOCUMENTS } from './steps';

export const SNAPSHOT_VERSION = 'pif-snapshot-v1';

/** Order of document kinds in the index and the package (follows the wizard steps). */
export const DOCUMENT_KIND_ORDER = [
  'cpsr',
  'formula_sheet',
  'supplier_spec',
  'gmp',
  'stability',
  'micro',
  'packaging',
  'other',
  'claims_evidence',
  'animal_testing',
] as const;

export type SnapshotDocument = {
  id: string;
  kind: string;
  kindLabel: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  uploadedAt: string;
  sourceType: string;
  sourceName: string | null;
  sourceReference: string | null;
  signaturePresent: boolean | null;
  signatureIntegrity: string | null;
  confidential: boolean;
  /** Only for the CPSR: the customer's declaration (PIF Studio does not review the CPSR). */
  cpsr: { declared: boolean; assessorName: string | null; declaredAt: string | null } | null;
  /** Where the byte-identical original sits inside the export package. */
  packagePath: string;
};

export type FinalSnapshot = Omit<PifSnapshot, 'documents' | 'claims' | 'product' | 'manufacturer'> & {
  snapshotVersion: typeof SNAPSHOT_VERSION;
  regulatoryProfileId: string;
  profile: { id: string; name: string; version: number; status: string; legalBasis: string[] };
  organisationName: string;
  product: PifSnapshot['product'] & { brand: string | null; description: string | null };
  notificationReference: string | null;
  /**
   * The reference assessed against the market (added after the Milestone 5 review). Absent in
   * snapshots taken earlier; those keep their original, generic presentation.
   */
  notification?: NotificationAssessment;
  formulation: { versionNo: number | null; versionLabel: string | null; notes: string | null };
  manufacturer: PifSnapshot['manufacturer'] & {
    address: string | null;
    country: string | null;
    gmpStandard: string | null;
  };
  responsiblePerson: PifSnapshot['responsiblePerson'];
  claims: { category: string; label: string }[];
  claimsText: string | null;
  declarationsNotes: string | null;
  safetyNotes: string | null;
  documents: SnapshotDocument[];
  completeness: {
    rulesVersion: string;
    documentationStatus: DocumentationStatus;
    cpsrStatus: CpsrStatus;
    results: Pick<RuleResult, 'code' | 'section' | 'severity' | 'outcome' | 'message'>[];
  };
};

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** A document is current unless an available replacement supersedes it. */
export function currentDocuments(docs: DocumentRow[]): DocumentRow[] {
  const active = activeDocuments(docs).filter((d) => d.sha256);
  const superseded = new Set(active.map((d) => d.supersedes_id).filter(Boolean));
  return active.filter((d) => !superseded.has(d.id));
}

/**
 * Originals withheld after a failed integrity check that nothing available stands in for (WP2). The
 * rows are never changed: this only decides whether the customer still needs to be told. Resolved:
 *   - a CPSR, once the only current CPSR was uploaded after it. An earlier CPSR that is used again does
 *     not resolve it, and neither does a choice between several current ones (a separate open defect);
 *   - any other document, once it was replaced, or the same file (same SHA-256) was uploaded again. A
 *     different file of the same kind proves nothing: a PIF can hold several.
 */
export function withheldDocuments(docs: DocumentRow[]): DocumentRow[] {
  const active = activeDocuments(docs);
  const current = currentDocuments(docs);
  const cpsrs = current.filter((d) => d.kind === 'cpsr');
  // Also when the replacement was withheld in turn and replaced itself.
  const replaced = (id: string): boolean =>
    docs.some((d) => d.supersedes_id === id && (active.includes(d) || replaced(d.id)));
  // The same file: in use, or uploaded again after this one and replaced since.
  const again = (w: DocumentRow) =>
    docs.some(
      (d) =>
        d.kind === w.kind &&
        w.sha256 &&
        d.sha256 === w.sha256 &&
        (current.includes(d) || (Date.parse(d.uploaded_at) > Date.parse(w.uploaded_at) && replaced(d.id))),
    );
  const resolved = (w: DocumentRow) =>
    w.kind === 'cpsr'
      ? cpsrs.length === 1 && Date.parse(cpsrs[0].uploaded_at) > Date.parse(w.uploaded_at)
      : replaced(w.id) || again(w);
  return docs.filter((d) => d.status === 'integrity_failed' && !d.deletion_requested_at && !resolved(d));
}

/** The names of those originals and the step each belongs to. */
export const withheldFiles = (docs: DocumentRow[]) =>
  withheldDocuments(docs).map((d) => ({
    filename: d.original_filename,
    step: Number(Object.entries(STEP_DOCUMENTS).find(([, kinds]) => kinds.some((k) => k.kind === d.kind))?.[0] ?? 5),
  }));

function kindRank(kind: string) {
  const i = (DOCUMENT_KIND_ORDER as readonly string[]).indexOf(kind);
  return i === -1 ? DOCUMENT_KIND_ORDER.length : i;
}

/** Deterministic order: kind, then upload time, then id. */
export function sortDocuments<T extends { kind: string; uploadedAt?: string; uploaded_at?: string; id: string }>(
  docs: T[],
): T[] {
  return [...docs].sort(
    (a, b) =>
      kindRank(a.kind) - kindRank(b.kind) ||
      String(a.uploadedAt ?? a.uploaded_at).localeCompare(String(b.uploadedAt ?? b.uploaded_at)) ||
      a.id.localeCompare(b.id),
  );
}

/** `originals/<kind>/<first 8 of id>-<safe filename>`: unique, stable and readable. */
export function packagePath(d: { id: string; kind: string; original_filename: string }) {
  return `originals/${d.kind}/${d.id.slice(0, 8)}-${safeFilename(d.original_filename)}`;
}

function ingredient(i: NonNullable<RecordBundle['ingredients']>[number]): SnapshotIngredient {
  return {
    inci: i.inci_name ?? '',
    tradeName: i.trade_name,
    cas: i.cas_no,
    concentration:
      i.concentration_original ?? (i.concentration_value === null ? null : String(Number(i.concentration_value))),
    unit: i.concentration_unit,
    function: i.function,
    supplier: i.supplier_name,
  };
}

export function buildSnapshot(b: RecordBundle, organisationName: string): FinalSnapshot {
  const sec = Object.fromEntries(b.sections.map((x) => [x.step, x.data])) as Record<number, Record<string, unknown>>;
  const ev = evaluateBundle(b);
  const documents = sortDocuments(currentDocuments(b.documents)).map((d): SnapshotDocument => ({
    id: d.id,
    kind: d.kind,
    kindLabel: DOCUMENT_KIND_LABEL[d.kind] ?? d.kind,
    filename: d.original_filename,
    mimeType: d.mime_type,
    sizeBytes: Number(d.size_bytes),
    sha256: d.sha256 as string,
    uploadedAt: d.uploaded_at,
    sourceType: d.source_type,
    sourceName: d.source_name,
    sourceReference: d.source_reference,
    signaturePresent: d.signature_present,
    signatureIntegrity: d.signature_integrity,
    confidential: d.confidentiality === 'confidential_formulation',
    cpsr:
      d.kind === 'cpsr'
        ? { declared: d.cpsr_signed_declaration, assessorName: d.cpsr_assessor_name, declaredAt: d.cpsr_declared_at }
        : null,
    packagePath: packagePath(d),
  }));
  const categories = parseClaimCategories(sec[6]?.claim_categories);
  return {
    snapshotVersion: SNAPSHOT_VERSION,
    market: b.record.market,
    regulatoryProfileId: b.profile.id,
    regulatoryProfileVersion: b.profile.version,
    profile: {
      id: b.profile.id,
      name: b.profile.name,
      version: b.profile.version,
      status: b.profile.status,
      legalBasis: b.profile.legal_basis ?? [],
    },
    organisationName,
    product: {
      name: str(sec[1]?.name) ?? b.product.name,
      brand: str(sec[1]?.brand) ?? b.product.brand,
      type: str(sec[1]?.product_type),
      category: str(sec[1]?.category),
      intendedPurpose: str(sec[1]?.intended_purpose),
      description: str(sec[1]?.description),
    },
    notificationReference: str(sec[2]?.notification_reference),
    notification: assessNotification(
      b.record.market,
      str(sec[2]?.notification_reference),
      str(sec[2]?.notification_system),
    ),
    formulation: {
      versionNo: b.formulation?.version_no ?? null,
      versionLabel: b.formulation?.version_label ?? null,
      notes: str(sec[3]?.formula_notes),
    },
    ingredients: (b.ingredients ?? []).map(ingredient),
    manufacturer: {
      name: str(sec[2]?.manufacturer_name),
      address: str(sec[2]?.manufacturer_address),
      country: str(sec[2]?.manufacturer_country),
      site: str(sec[4]?.manufacturing_site),
      method: str(sec[4]?.method),
      gmpStatement: str(sec[4]?.gmp_statement),
      gmpStandard: str(sec[4]?.gmp_standard),
    },
    responsiblePerson: {
      name: b.responsiblePerson?.name ?? null,
      address: b.responsiblePerson?.address ?? null,
      country: b.responsiblePerson?.country ?? null,
      email: b.responsiblePerson?.email ?? null,
      phone: b.responsiblePerson?.phone ?? null,
    },
    claims: categories.map((c) => ({ category: c, label: CLAIM_LABEL[c] })),
    claimsText: str(sec[6]?.claims),
    animalTesting: str(sec[6]?.animal_testing_statement),
    declarationsNotes: str(sec[6]?.declarations_notes),
    safetyNotes: str(sec[5]?.safety_notes),
    documents,
    completeness: {
      rulesVersion: ev.rulesVersion,
      documentationStatus: ev.supplied ? 'documentation_supplied' : 'incomplete',
      cpsrStatus: b.record.cpsr_status,
      results: ev.results.map((r) => ({
        code: r.code,
        section: r.section,
        severity: r.severity,
        outcome: r.outcome,
        message: r.message,
      })),
    },
  };
}

/** The current CPSR in a snapshot (there is at most one current CPSR per record). */
export function snapshotCpsr(s: FinalSnapshot): SnapshotDocument | null {
  return s.documents.find((d) => d.kind === 'cpsr') ?? null;
}
