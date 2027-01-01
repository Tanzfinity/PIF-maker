/**
 * Where the open items of one step are shown: beside the field or the document they ask for. Reads the
 * result of the completeness checker only (lib/regulatory/completeness); decides nothing.
 */
import type { Rule, RuleResult } from '@/lib/regulatory/completeness/v1';

export type Note = { message: string; required: boolean };

/** The field or document kind a custom check is about. */
const CHECK_TARGET: Record<string, string> = {
  responsible_person_complete: 'responsible_person_id',
  formulation_has_ingredients: 'formulation_id',
  ingredient_concentrations: 'formulation_id',
  notification_reference_market: 'notification_reference',
  cpsr_declared: 'cpsr',
  claims_evidence_if_claims: 'claims_evidence',
};

const targetOf = (rule: Rule | undefined) =>
  String(rule?.params.path ?? rule?.params.kind ?? CHECK_TARGET[String(rule?.params.check)] ?? '');

/** Missing required and recommended items by field or document kind; optional ones are on Review only. */
export function stepNotes(rules: Rule[], results: RuleResult[], section: string): Record<string, Note[]> {
  const notes: Record<string, Note[]> = {};
  for (const r of results) {
    if (r.section !== section || r.outcome !== 'fail' || r.severity === 'info') continue;
    const target = targetOf(rules.find((x) => x.code === r.code));
    (notes[target] ??= []).push({ message: r.message, required: r.severity === 'blocking' });
  }
  return notes;
}
