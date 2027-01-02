/** One label with everything it shows, read as the signed-in user (RLS) and only within the selected organisation. */
import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { labelState } from './finish';
import { detailsSchema, type FormulaRow, type LabelInput } from './label';
import type { LabelSize } from './template';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export async function loadLabel(db: SupabaseClient, org: string, productId: string, labelId: string) {
  if (!UUID.test(productId) || !UUID.test(labelId)) return null;
  const [label, people, formulas] = await Promise.all([
    db
      .from('product_labels')
      .select(
        'id, name, shape, width_mm, height_mm, details, revision, formulation_id, responsible_person_id, finished_at, finished_mark, products(name, brand, archived_at)',
      )
      .eq('id', labelId)
      .eq('product_id', productId)
      .eq('organisation_id', org)
      .maybeSingle(),
    db
      .from('responsible_persons')
      .select('id, name, address, country, archived_at')
      .eq('organisation_id', org)
      .order('name'),
    db
      .from('product_formulations')
      .select(
        'id, version_no, version_label, ingredients(position, inci_name, concentration_value, concentration_unit, concentration_original)',
      )
      .eq('product_id', productId)
      .eq('organisation_id', org)
      .order('version_no', { ascending: false }),
  ]);
  // A failed read must not look like an empty label.
  const failed = label.error ?? people.error ?? formulas.error;
  if (failed) throw new Error('LABEL_LOAD_FAILED');
  if (!label.data) return null;
  const row = label.data;
  const product = row.products as unknown as { name: string; brand: string | null; archived_at: string | null };
  const formula = formulas.data!.find((f) => f.id === row.formulation_id);
  const person = people.data!.find((p) => p.id === row.responsible_person_id);
  const details = detailsSchema.parse(row.details);
  const input: LabelInput = {
    brand: product.brand,
    productName: product.name,
    person: person ? { ...person, archived: !!person.archived_at } : null,
    formula: formula
      ? [...(formula.ingredients as (FormulaRow & { position: number })[])].sort((a, b) => a.position - b.position)
      : null,
    details,
  };
  const size: LabelSize = { shape: row.shape, width: Number(row.width_mm), height: Number(row.height_mm) };
  const state = labelState(input, size, row.finished_mark);
  return { row, product, people: people.data!, formulas: formulas.data!, input, size, state };
}
