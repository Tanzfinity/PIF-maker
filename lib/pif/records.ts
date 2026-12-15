/**
 * Loads a PIF record with everything the completeness checker and the draft preview need, and
 * recomputes completeness. Callers check the user's role first; every query is scoped to the
 * organisation as well (defence in depth on top of RLS).
 */
import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { evaluate, type Rule } from '@/lib/regulatory/completeness/v1';
import type { CpsrStatus, DocumentationStatus, LifecycleStatus } from '@/lib/regulatory/status';
import { DocumentError, toDocumentError } from '@/lib/documents/errors';

export type RecordRow = {
  id: string;
  organisation_id: string;
  product_id: string;
  market: 'GB' | 'NI' | 'EU';
  regulatory_profile_id: string;
  formulation_id: string | null;
  responsible_person_id: string | null;
  lifecycle_status: LifecycleStatus;
  documentation_status: DocumentationStatus;
  cpsr_status: CpsrStatus;
  current_step: number;
  last_autosaved_at: string | null;
  updated_at: string;
};

export type SectionRow = {
  id: string;
  step: number;
  data: Record<string, unknown>;
  completed: boolean;
  revision: number;
};
export type IngredientRow = {
  id: string;
  position: number;
  trade_name: string | null;
  inci_name: string | null;
  cas_no: string | null;
  concentration_value: number | null;
  concentration_unit: string | null;
  concentration_original: string | null;
  function: string | null;
  supplier_name: string | null;
};
export type DocumentRow = {
  id: string;
  kind: string;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  sha256: string | null;
  status: 'quarantined' | 'available' | 'rejected' | 'integrity_failed';
  scan_result: Record<string, unknown> | null;
  uploaded_at: string;
  source_type: string;
  source_name: string | null;
  source_reference: string | null;
  signature_present: boolean | null;
  signature_integrity: string | null;
  supersedes_id: string | null;
  pif_version_id: string | null;
  cpsr_signed_declaration: boolean;
  cpsr_assessor_name: string | null;
  cpsr_declared_at: string | null;
  deletion_requested_at: string | null;
  deletion_reason: string | null;
  confidentiality: 'standard' | 'confidential_formulation';
  ai_excluded: boolean;
};

export const DOCUMENT_COLUMNS =
  'id, kind, original_filename, mime_type, size_bytes, sha256, status, scan_result, uploaded_at, source_type, source_name, source_reference, signature_present, signature_integrity, supersedes_id, pif_version_id, cpsr_signed_declaration, cpsr_assessor_name, cpsr_declared_at, deletion_requested_at, deletion_reason, confidentiality, ai_excluded';

export async function loadRecordBundle(db: SupabaseClient, organisationId: string, recordId: string) {
  const { data: record, error } = await db
    .from('pif_records')
    .select('*')
    .eq('id', recordId)
    .eq('organisation_id', organisationId)
    .maybeSingle<RecordRow>();
  if (error) throw toDocumentError(error.message);
  if (!record) throw new DocumentError('NOT_FOUND');

  const [sections, product, profile, rp, ingredients, documents, rules, formulation] = await Promise.all([
    db
      .from('pif_sections')
      .select('id, step, data, completed, revision')
      .eq('pif_record_id', recordId)
      .eq('organisation_id', organisationId)
      .order('step'),
    db
      .from('products')
      .select('id, name, brand')
      .eq('id', record.product_id)
      .eq('organisation_id', organisationId)
      .single(),
    db
      .from('regulatory_profiles')
      .select('id, market, version, name, status, legal_basis')
      .eq('id', record.regulatory_profile_id)
      .single(),
    record.responsible_person_id
      ? db
          .from('responsible_persons')
          .select('id, name, address, country, email, phone, archived_at')
          .eq('id', record.responsible_person_id)
          .eq('organisation_id', organisationId)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    record.formulation_id
      ? db
          .from('ingredients')
          .select(
            'id, position, trade_name, inci_name, cas_no, concentration_value, concentration_unit, concentration_original, function, supplier_name',
          )
          .eq('formulation_id', record.formulation_id)
          .eq('organisation_id', organisationId)
          .order('position')
      : Promise.resolve({ data: null, error: null }),
    db
      .from('pif_documents')
      .select(DOCUMENT_COLUMNS)
      .eq('pif_record_id', recordId)
      .eq('organisation_id', organisationId)
      .neq('kind', 'generated_pif')
      .order('uploaded_at', { ascending: false }),
    db
      .from('regulatory_rules')
      .select('code, section, severity, rule_type, params, guidance_md')
      .eq('profile_id', record.regulatory_profile_id)
      .order('code'),
    record.formulation_id
      ? db
          .from('product_formulations')
          .select('id, version_no, version_label, status')
          .eq('id', record.formulation_id)
          .eq('organisation_id', organisationId)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  for (const r of [sections, product, profile, rp, ingredients, documents, rules, formulation]) {
    if (r.error) throw toDocumentError(r.error.message);
  }
  return {
    record,
    sections: (sections.data ?? []) as SectionRow[],
    product: product.data as { id: string; name: string; brand: string | null },
    profile: profile.data as {
      id: string;
      market: string;
      version: number;
      name: string;
      status: string;
      legal_basis: string[];
    },
    responsiblePerson: rp.data as {
      id: string;
      name: string | null;
      address: string | null;
      country: string | null;
      email: string | null;
      phone: string | null;
      archived_at: string | null;
    } | null,
    ingredients: (ingredients.data ?? null) as IngredientRow[] | null,
    documents: (documents.data ?? []) as DocumentRow[],
    rules: (rules.data ?? []) as Rule[],
    formulation: formulation.data as {
      id: string;
      version_no: number;
      version_label: string | null;
      status: string;
    } | null,
  };
}

export type RecordBundle = Awaited<ReturnType<typeof loadRecordBundle>>;

/** Documents that count as supplied: available, clean and not requested for deletion. */
export function activeDocuments(docs: DocumentRow[]) {
  return docs.filter((d) => d.status === 'available' && !d.deletion_requested_at);
}

export function evaluateBundle(b: RecordBundle) {
  return evaluate({
    sections: Object.fromEntries(b.sections.map((s) => [s.step, s.data])),
    responsiblePerson: b.responsiblePerson,
    formulation: b.ingredients ? { ingredients: b.ingredients } : null,
    documents: activeDocuments(b.documents),
    cpsrStatus: b.record.cpsr_status,
    rules: b.rules,
    market: b.record.market,
  });
}

/**
 * Recomputes completeness and stores the results. `service` must be the service-role client
 * (record_completeness is service-only); the caller has already checked the user's role.
 */
export async function recomputeCompleteness(service: SupabaseClient, organisationId: string, recordId: string) {
  const bundle = await loadRecordBundle(service, organisationId, recordId);
  const result = evaluateBundle(bundle);
  const { data, error } = await service.rpc('record_completeness', {
    p_org: organisationId,
    p_record: recordId,
    p_rules_version: result.rulesVersion,
    p_supplied: result.supplied,
    p_results: result.results,
  });
  if (error) throw toDocumentError(error.message);
  return { ...result, documentationStatus: data as DocumentationStatus, bundle };
}
