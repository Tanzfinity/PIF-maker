/**
 * TEMPORARY application safeguard against an incorrect second credit (WP2, owner decision 5 of
 * 2026-12-24; specification §4.7). It is NOT a correction of the database and must not be relied on
 * as the permanent production safeguard: app.classify_generation must be corrected under its own
 * approved migration before final generation is switched on (D37).
 *
 * The database looks for identical content before it applies the free-revision and correction rules,
 * and considers only versions that are already generated. It therefore asks for a credit again when
 *   - content that failed earlier is requested after another version was generated, or
 *   - another version is still being generated: the free-revision and correction rules compare with
 *     generated versions only, so even a spelling correction would be charged until it has finished.
 * Used for the plan shown on step 7 and again on the server before a request. It only ever refuses.
 * If the facts cannot be read it refuses too. A free generation, and one that the product plan covers
 * (migration 4020), is never affected: no credit is asked for.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { readAll } from '@/lib/database/read-all';

export type ChargeBlock = 'CHARGE_UNRESOLVED' | 'CHARGE_WAIT' | 'CHARGE_UNVERIFIED';

export async function chargeBlock(
  db: SupabaseClient,
  orgId: string,
  recordId: string,
  materialHash: string,
  preview: { credit_required: boolean; existing_version_id?: string | null },
): Promise<ChargeBlock | null> {
  if (!preview.credit_required) return null;
  // Attempts first: one that ends between the two reads is then seen as generated.
  const active = await db
    .from('generation_jobs')
    .select('pif_version_id, pif_versions!inner(pif_record_id)')
    .eq('organisation_id', orgId)
    .eq('pif_versions.pif_record_id', recordId)
    .eq('kind', 'version')
    .in('status', ['queued', 'running']);
  if (active.error) return 'CHARGE_UNVERIFIED';
  const versions = await readAll<{
    id: string;
    material_hash: string;
    charge_type: string;
    generated_at: string | null;
    created_at: string;
  }>((from, to) =>
    db
      .from('pif_versions')
      .select('id, material_hash, charge_type, generated_at, created_at', { count: 'exact' })
      .eq('organisation_id', orgId)
      .eq('pif_record_id', recordId)
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, to),
  );
  if (!versions?.complete) return 'CHARGE_UNVERIFIED';
  const data = versions.rows;

  // The version's own active attempt is joined by the database, never charged again.
  if (active.data.some((j) => j.pif_version_id !== preview.existing_version_id)) return 'CHARGE_WAIT';
  // Versions that settle these product details, as in app.classify_generation.
  const covering = data.filter(
    (v) => v.material_hash === materialHash && ['credit', 'plan', 'free_correction'].includes(v.charge_type),
  );
  const covered = covering.some((v) => v.generated_at);
  // New content is free once its details are covered: the version was generated after the preview.
  if (!preview.existing_version_id) return covered ? 'CHARGE_UNVERIFIED' : null;
  if (covered) return 'CHARGE_UNRESOLVED';

  const existing = data.find((v) => v.id === preview.existing_version_id);
  if (!existing) return 'CHARGE_UNVERIFIED';
  // Any version generated since then may have changed what this content should cost.
  const since = Date.parse(existing.created_at);
  const intervening = data.some((v) => v.generated_at && Date.parse(v.generated_at) >= since);
  return intervening ? 'CHARGE_UNRESOLVED' : null;
}
