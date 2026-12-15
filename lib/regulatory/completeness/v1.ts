/**
 * Deterministic completeness checker v1 (no AI). Evaluates the draft regulatory rules of a
 * record's profile (seeded in migration 10) against the record's data and documents.
 * It checks PRESENCE only: never content, safety or legal compliance.
 */
import type { CpsrStatus } from '@/lib/regulatory/status';
import { classifyConcentration } from '@/lib/regulatory/concentration';
import { assessNotification, notificationCheck, type Market } from '@/lib/regulatory/notification';

/**
 * v2 (owner review of Milestone 5): D39 quantified concentrations and the market-aware
 * notification reference check. Results recorded under v1 stay as they were.
 */
export const COMPLETENESS_RULES_VERSION = 'completeness-v2';

export type Rule = {
  code: string;
  section: string;
  severity: 'blocking' | 'warning' | 'info';
  rule_type: 'document_present' | 'field_present' | 'field_matches' | 'custom';
  params: Record<string, unknown>;
  guidance_md: string | null;
};

export type CompletenessInput = {
  sections: Record<number, Record<string, unknown>>;
  responsiblePerson: { name: string | null; address: string | null; country: string | null } | null;
  formulation: {
    ingredients: {
      inci_name: string | null;
      concentration_value: number | string | null;
      /** The concentration exactly as the customer entered it (D39 grammar; never changed). */
      concentration_original?: string | null;
      concentration_unit?: string | null;
    }[];
  } | null;
  /** Active documents only: available and not requested for deletion. */
  documents: { kind: string }[];
  cpsrStatus: CpsrStatus;
  rules: Rule[];
  /** The PIF's market; needed by market-specific checks. */
  market?: Market;
};

export type Outcome = 'pass' | 'fail' | 'not_applicable';
export type RuleResult = {
  code: string;
  section: string;
  severity: Rule['severity'];
  outcome: Outcome;
  message: string;
};

export const SECTION_STEP: Record<string, number> = {
  product: 1,
  business: 2,
  formulation: 3,
  manufacturing: 4,
  safety: 5,
  claims: 6,
};

/** "1 ingredient", "2 ingredients". */
export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function present(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  if (typeof v === 'string') return v.trim().length > 0;
  if (Array.isArray(v)) return v.some(present);
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v === 'boolean') return true;
  return Object.keys(v as object).length > 0;
}

function claimsOf(step6: Record<string, unknown> | undefined): string[] {
  const c = step6?.claims;
  if (Array.isArray(c)) return c.filter((x): x is string => typeof x === 'string' && x.trim() !== '');
  if (typeof c === 'string')
    return c
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
  return [];
}

function custom(check: string, input: CompletenessInput): { outcome: Outcome; message?: string } {
  switch (check) {
    case 'responsible_person_complete': {
      const rp = input.responsiblePerson;
      if (!rp) return { outcome: 'fail', message: 'No Responsible Person is selected.' };
      const missing = (['name', 'address', 'country'] as const).filter((k) => !present(rp[k]));
      return missing.length
        ? { outcome: 'fail', message: `The Responsible Person is missing: ${missing.join(', ')}.` }
        : { outcome: 'pass' };
    }
    case 'formulation_has_ingredients': {
      const f = input.formulation;
      if (!f) return { outcome: 'fail', message: 'No formulation is selected.' };
      return f.ingredients.some((i) => present(i.inci_name))
        ? { outcome: 'pass' }
        : { outcome: 'fail', message: 'The selected formulation has no ingredients.' };
    }
    case 'ingredient_concentrations': {
      const list = input.formulation?.ingredients ?? [];
      if (!list.length) return { outcome: 'not_applicable' };
      // D39: a numeric value, or the value as typed when it is a recognised quantified expression
      // (lib/regulatory/concentration.ts). Presence only; the stored value is never changed.
      const counts = { empty: 0, unquantified: 0, ambiguous: 0, invalid: 0 };
      for (const i of list) {
        if (i.concentration_value !== null && i.concentration_value !== '') continue;
        const c = classifyConcentration(i.concentration_original, i.concentration_unit);
        if (!c.supplied) counts[c.reason]++;
      }
      const parts = [
        counts.empty ? `${plural(counts.empty, 'ingredient has', 'ingredients have')} no concentration` : '',
        counts.unquantified
          ? `${plural(counts.unquantified, 'ingredient has', 'ingredients have')} a concentration that is not a quantity (for example "trace")`
          : '',
        counts.ambiguous
          ? `${plural(counts.ambiguous, 'ingredient has', 'ingredients have')} a concentration that can be read in more than one way (unit or separator unclear)`
          : '',
        counts.invalid
          ? `${plural(counts.invalid, 'ingredient has', 'ingredients have')} a concentration outside the possible range`
          : '',
      ].filter(Boolean);
      if (!parts.length) return { outcome: 'pass' };
      return {
        outcome: 'fail',
        message:
          `${parts.join('; ')}.${counts.unquantified + counts.ambiguous + counts.invalid ? ' Values are kept as entered.' : ''}`.replace(
            /^./,
            (c) => c.toUpperCase(),
          ),
      };
    }
    case 'notification_reference_market': {
      if (!input.market) return { outcome: 'fail', message: 'This check is not available yet.' };
      const s2 = input.sections[2] ?? {};
      const a = assessNotification(
        input.market,
        typeof s2.notification_reference === 'string' ? s2.notification_reference : null,
        typeof s2.notification_system === 'string' ? s2.notification_system : null,
      );
      const r = notificationCheck(input.market, a);
      return r.pass ? { outcome: 'pass' } : { outcome: 'fail', message: r.message };
    }
    case 'cpsr_declared':
      if (input.cpsrStatus === 'uploaded_declared_signed') return { outcome: 'pass' };
      return {
        outcome: 'fail',
        message:
          input.cpsrStatus === 'uploaded_pending_declaration'
            ? 'A CPSR is uploaded, but the declaration has not been confirmed.'
            : 'No CPSR has been uploaded.',
      };
    case 'claims_evidence_if_claims': {
      const claims = claimsOf(input.sections[6]);
      if (!claims.length) return { outcome: 'not_applicable' };
      return input.documents.some((d) => d.kind === 'claims_evidence')
        ? { outcome: 'pass' }
        : {
            outcome: 'fail',
            message: `You list ${plural(claims.length, 'claim', 'claims')} but no claims evidence is uploaded.`,
          };
    }
    default:
      // An unknown rule never passes silently.
      return { outcome: 'fail', message: 'This check is not available yet.' };
  }
}

export function evaluate(input: CompletenessInput) {
  const results: RuleResult[] = input.rules.map((r) => {
    let res: { outcome: Outcome; message?: string };
    if (r.rule_type === 'field_present') {
      const step = Number(r.params.step);
      const path = String(r.params.path);
      res = present(input.sections[step]?.[path]) ? { outcome: 'pass' } : { outcome: 'fail' };
    } else if (r.rule_type === 'document_present') {
      res = input.documents.some((d) => d.kind === r.params.kind) ? { outcome: 'pass' } : { outcome: 'fail' };
    } else if (r.rule_type === 'custom') {
      res = custom(String(r.params.check), input);
    } else {
      res = { outcome: 'fail', message: 'This check is not available yet.' };
    }
    return {
      code: r.code,
      section: r.section,
      severity: r.severity,
      outcome: res.outcome,
      message: res.outcome === 'pass' ? 'Present' : (res.message ?? r.guidance_md ?? 'Missing'),
    };
  });

  const blockingMissing = results.filter((r) => r.severity === 'blocking' && r.outcome === 'fail');
  const warnings = results.filter((r) => r.severity === 'warning' && r.outcome === 'fail');
  const steps: Record<number, { required: number; done: number }> = {};
  for (const r of results) {
    if (r.severity !== 'blocking' || r.outcome === 'not_applicable') continue;
    const s = SECTION_STEP[r.section] ?? 7;
    steps[s] ??= { required: 0, done: 0 };
    steps[s].required++;
    if (r.outcome === 'pass') steps[s].done++;
  }
  return {
    rulesVersion: COMPLETENESS_RULES_VERSION,
    results,
    blockingMissing,
    warnings,
    steps,
    // Presence only. Impossible without a declared CPSR (also enforced by the database).
    supplied: blockingMissing.length === 0 && input.cpsrStatus === 'uploaded_declared_signed',
  };
}
