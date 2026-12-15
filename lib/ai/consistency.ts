/**
 * Cross-document consistency checks (P6). Deterministic code over values the assistant extracted
 * with their sources, the customer's current record and the formulation. Nothing is sent to an AI
 * service, and the findings only point out differences for a person to resolve: they never
 * change a record and never judge which value is right.
 */
import { normalise, type Evidence } from './verify';
import { parsePercent } from '@/lib/pif/csv';

export type SuggestionFact = {
  id: string;
  target: 'section_field' | 'ingredient' | 'note';
  target_step: number | null;
  target_field: string | null;
  label: string;
  proposed: unknown;
  evidence: Evidence[];
  status: 'proposed' | 'accepted' | 'rejected' | 'superseded';
  /** Only facts whose source documents are still current count as evidence. */
  evidence_state?: 'current' | 'source_replaced' | 'source_removal_requested' | 'source_unavailable';
};

export type CurrentIngredient = {
  inci_name: string;
  concentration_value: number | null;
  concentration_original: string | null;
};

export type ConsistencyFinding = {
  severity: 'warning' | 'info';
  message: string;
  evidence: Evidence[];
};

const short = (v: string) => (v.length > 80 ? `${v.slice(0, 77)}…` : v);

function concentrationOf(p: { concentration_value?: unknown; concentration_original?: unknown }): number | null {
  if (typeof p.concentration_value === 'number') return p.concentration_value;
  if (typeof p.concentration_original === 'string') return parsePercent(p.concentration_original.replace(/%.*$/, ''));
  return null;
}

export function checkConsistency(input: {
  facts: SuggestionFact[];
  sections: Record<number, Record<string, unknown>>;
  ingredients: CurrentIngredient[];
  documentNames: Record<string, string>;
}): ConsistencyFinding[] {
  const findings: ConsistencyFinding[] = [];
  const live = input.facts.filter(
    (f) => (f.status === 'proposed' || f.status === 'accepted') && (f.evidence_state ?? 'current') === 'current',
  );
  const name = (e: Evidence[]) =>
    e.map((x) => `${input.documentNames[x.document_id] ?? 'a document'} (page ${x.page})`).join(', ');

  // 1. Documents that disagree with each other about the same field.
  const byField = new Map<string, SuggestionFact[]>();
  for (const f of live) {
    if (f.target !== 'section_field' || typeof f.proposed !== 'string') continue;
    const key = `${f.target_step}.${f.target_field}`;
    byField.set(key, [...(byField.get(key) ?? []), f]);
  }
  for (const group of byField.values()) {
    const distinct = new Map<string, SuggestionFact>();
    for (const f of group) distinct.set(normalise(f.proposed as string), f);
    if (distinct.size > 1) {
      const values = [...distinct.values()];
      findings.push({
        severity: 'warning',
        message: `Your documents give different values for ${values[0].label}: ${values
          .map((v) => `“${short(v.proposed as string)}” in ${name(v.evidence)}`)
          .join('; ')}.`,
        evidence: values.flatMap((v) => v.evidence),
      });
    }
  }

  // 2. Documents that disagree with what the record currently says.
  for (const f of live) {
    if (f.target !== 'section_field' || f.status !== 'proposed' || typeof f.proposed !== 'string') continue;
    const current = input.sections[f.target_step ?? 0]?.[f.target_field ?? ''];
    if (typeof current === 'string' && current.trim() && normalise(current) !== normalise(f.proposed)) {
      findings.push({
        severity: 'info',
        message: `${f.label}: your record says “${short(current)}”, but ${name(f.evidence)} says “${short(f.proposed)}”.`,
        evidence: f.evidence,
      });
    }
  }

  // 3. Ingredients: documents against each other and against the formulation.
  const docIngredients = live.filter((f) => f.target === 'ingredient');
  const byInci = new Map<string, SuggestionFact[]>();
  for (const f of docIngredients) {
    const inci = normalise(String((f.proposed as { inci_name?: unknown }).inci_name ?? ''));
    if (inci) byInci.set(inci, [...(byInci.get(inci) ?? []), f]);
  }
  for (const [inci, group] of byInci) {
    const values = new Map<string, SuggestionFact>();
    for (const f of group) {
      const c = concentrationOf(f.proposed as never);
      if (c !== null) values.set(String(c), f);
    }
    if (values.size > 1) {
      findings.push({
        severity: 'warning',
        message: `Your documents give different concentrations for ${group[0].label}: ${[...values.values()]
          .map(
            (v) =>
              `${(v.proposed as { concentration_original?: string }).concentration_original} in ${name(v.evidence)}`,
          )
          .join('; ')}.`,
        evidence: [...values.values()].flatMap((v) => v.evidence),
      });
    }
    const inFormula = input.ingredients.find((i) => normalise(i.inci_name) === inci);
    const docValue = [...values.values()][0];
    if (inFormula && docValue && values.size === 1) {
      const c = concentrationOf(docValue.proposed as never);
      if (inFormula.concentration_value !== null && c !== null && Math.abs(inFormula.concentration_value - c) > 1e-9) {
        findings.push({
          severity: 'warning',
          message: `${group[0].label}: your formulation says ${inFormula.concentration_value} %, but ${name(docValue.evidence)} says ${(docValue.proposed as { concentration_original?: string }).concentration_original}.`,
          evidence: docValue.evidence,
        });
      }
    }
  }
  const docInci = new Set(byInci.keys());
  if (docInci.size) {
    for (const i of input.ingredients) {
      if (!docInci.has(normalise(i.inci_name))) {
        findings.push({
          severity: 'info',
          message: `${i.inci_name} is in your formulation but was not found in the ingredient documents read by the assistant.`,
          evidence: [],
        });
      }
    }
  }
  return findings;
}
