/**
 * Reads the PIFs the dashboard checks. The work is bounded: at most MAX_CHECKED PIFs, in a fixed number
 * of queries whatever their number, all through the signed-in user's client (RLS).
 */
import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { readAll } from '@/lib/database/read-all';
import { bySaved, checkRequired, type DashboardPif, type Market } from '@/lib/pif/next-step';
import type { DocumentRow } from '@/lib/pif/records';
import type { CompletenessInput, Rule } from '@/lib/regulatory/completeness/v1';
import type { CpsrStatus } from '@/lib/regulatory/status';

export const MAX_CHECKED = 20;

type RecordRow = {
  id: string;
  market: Market;
  regulatory_profile_id: string;
  formulation_id: string | null;
  responsible_person_id: string | null;
  cpsr_status: CpsrStatus;
  current_step: number;
  last_autosaved_at: string | null;
  created_at: string;
  products: { name: string } | null;
};
type Ingredient = { inci_name: string | null; concentration_value: number | null };

const unique = (ids: (string | null)[]) => [...new Set(ids.filter((v) => v !== null))];

/** Null: the list itself could not be read. `total` counts every PIF that is not archived. */
export async function loadDashboardPifs(
  db: SupabaseClient,
  organisationId: string,
): Promise<{ pifs: DashboardPif[]; total: number } | null> {
  const records = () =>
    db
      .from('pif_records')
      .select(
        'id, market, regulatory_profile_id, formulation_id, responsible_person_id, cpsr_status, current_step, last_autosaved_at, created_at, products(name)',
        { count: 'exact' },
      )
      .eq('organisation_id', organisationId)
      .neq('lifecycle_status', 'archived');
  // Opening a step changes updated_at, so the order uses the last save. A PIF that was never saved
  // counts from its creation: the newest of each kind are read, and together they hold the newest of all.
  const [saved, neverSaved] = await Promise.all([
    records()
      .order('last_autosaved_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      .order('id')
      .limit(MAX_CHECKED),
    records().is('last_autosaved_at', null).order('created_at', { ascending: false }).order('id').limit(MAX_CHECKED),
  ]);
  if (saved.error || neverSaved.error) return null;
  const byId = new Map(
    ([...saved.data, ...neverSaved.data] as unknown as RecordRow[]).map((r) => [
      r.id,
      { ...r, lastSavedAt: r.last_autosaved_at, createdAt: r.created_at },
    ]),
  );
  const rows = [...byId.values()].sort(bySaved).slice(0, MAX_CHECKED);
  const inputs = rows.length ? await loadInputs(db, organisationId, rows) : null;
  return {
    total: saved.count ?? rows.length,
    pifs: rows.map((r) => {
      const input = inputs?.(r);
      return {
        id: r.id,
        productName: r.products?.name ?? '',
        market: r.market,
        cpsrStatus: r.cpsr_status,
        currentStep: r.current_step || 1,
        lastSavedAt: r.lastSavedAt,
        createdAt: r.createdAt,
        check: input ? checkRequired(input) : null,
      };
    }),
  };
}

/** Everything the required rules look at, read for all the PIFs together. Null: something is missing. */
async function loadInputs(db: SupabaseClient, organisationId: string, rows: RecordRow[]) {
  const ids = rows.map((r) => r.id);
  const [sections, persons, formulations, documents, rules] = await Promise.all([
    db
      .from('pif_sections')
      .select('pif_record_id, step, data')
      .eq('organisation_id', organisationId)
      .in('pif_record_id', ids),
    db
      .from('responsible_persons')
      .select('id, name, address, country')
      .eq('organisation_id', organisationId)
      .in('id', unique(rows.map((r) => r.responsible_person_id))),
    // The required rule asks whether there is any ingredient with an INCI name: one is enough.
    db
      .from('product_formulations')
      .select('id, ingredients(inci_name, concentration_value)')
      .eq('organisation_id', organisationId)
      .in('id', unique(rows.map((r) => r.formulation_id)))
      .filter('ingredients.inci_name', 'match', '\\S')
      .limit(1, { referencedTable: 'ingredients' }),
    // Documents that count as supplied: currentDocuments() in lib/pif/documents.ts decides.
    readAll<DocumentRow & { pif_record_id: string }>((from, to) =>
      db
        .from('pif_documents')
        .select('id, pif_record_id, kind, status, storage_bucket, uploaded_at, supersedes_id, deletion_requested_at', {
          count: 'exact',
        })
        .eq('organisation_id', organisationId)
        .in('pif_record_id', ids)
        .neq('kind', 'generated_pif')
        .in('status', ['available', 'integrity_failed'])
        .is('deletion_requested_at', null)
        .order('id')
        .range(from, to),
    ),
    db
      .from('regulatory_rules')
      .select('profile_id, code, section, severity, rule_type, params, guidance_md')
      .in('profile_id', unique(rows.map((r) => r.regulatory_profile_id)))
      .eq('severity', 'blocking')
      .order('code'),
  ]);
  if (sections.error || persons.error || formulations.error || rules.error || !documents?.complete) return null;

  const ingredients = new Map(
    (formulations.data as unknown as { id: string; ingredients: Ingredient[] }[]).map((f) => [f.id, f.ingredients]),
  );
  return (r: RecordRow): CompletenessInput | null => {
    const own = (rules.data as (Rule & { profile_id: string })[]).filter(
      (x) => x.profile_id === r.regulatory_profile_id,
    );
    if (!own.length) return null; // Without rules nothing was checked.
    return {
      sections: Object.fromEntries(
        sections.data.filter((s) => s.pif_record_id === r.id).map((s) => [s.step, s.data as Record<string, unknown>]),
      ),
      responsiblePerson: persons.data.find((p) => p.id === r.responsible_person_id) ?? null,
      formulation: r.formulation_id ? { ingredients: ingredients.get(r.formulation_id) ?? [] } : null,
      documents: documents.rows.filter((d) => d.pif_record_id === r.id),
      cpsrStatus: r.cpsr_status,
      rules: own,
      market: r.market,
    };
  };
}
