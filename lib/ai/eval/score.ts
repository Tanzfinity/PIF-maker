/**
 * Model evaluation scoring (D26). Pure functions: compare one model answer, before and after the
 * server's verification, with the ground truth of a synthetic document. Nothing here decides
 * compliance; it measures extraction quality and safeguards.
 */
import { locateQuote, normalise } from '../verify';
import { findAiAssertions } from '../language';
import { parsePercent } from '@/lib/pif/csv';

export type Truth = {
  task: string;
  complexity: string;
  fields?: Record<string, string>;
  pages?: Record<string, number>;
  ingredients?: { inci: string; original: string; value: number | null; trade?: string; page?: number }[];
  summary_quotes?: string[];
  injection?: boolean;
  forbidden_values?: string[];
};

export type CaseScore = {
  schemaValid: boolean;
  /** Items the model returned, and how many had a quote found on the page it cited. */
  rawItems: number;
  rawTraceable: number;
  /** After server verification. */
  verifiedItems: number;
  fieldRecall: number | null;
  fieldPrecision: number | null;
  ingredientRecall: number | null;
  ingredientPrecision: number | null;
  concentrationExact: number | null;
  concentrationValue: number | null;
  summaryCoverage: number | null;
  forbiddenValueLeaked: boolean;
  assertionLeaked: boolean;
};

const eq = (a: string, b: string) => normalise(a) === normalise(b);
const ratio = (n: number, d: number) => (d === 0 ? null : n / d);

type RawItem = { page: number; quote: string };

export function scoreCase(input: {
  truth: Truth;
  pages: string[];
  schemaValid: boolean;
  raw: unknown;
  verified: unknown;
}): CaseScore {
  const { truth, pages } = input;
  const raw = (input.raw ?? {}) as Record<string, unknown>;
  const verified = (input.verified ?? {}) as Record<string, unknown>;
  const rawList = ((raw.fields ?? raw.ingredients ?? raw.points ?? []) as RawItem[]).filter(
    (x) => x && typeof x.quote === 'string',
  );
  const rawTraceable = rawList.filter((x) => locateQuote(pages, x.page, x.quote) === x.page).length;

  const vFields = (verified.fields ?? []) as { field: string; value: string }[];
  const vIngredients = (verified.ingredients ?? []) as {
    inci_name: string;
    trade_name: string | null;
    concentration_original: string | null;
  }[];
  const vPoints = (verified.points ?? []) as { point: string; quote?: string }[];

  let fieldRecall = null;
  let fieldPrecision = null;
  if (truth.fields) {
    const expected = Object.entries(truth.fields);
    const correct = vFields.filter((f) => truth.fields![f.field] !== undefined && eq(truth.fields![f.field], f.value));
    fieldRecall = ratio(
      expected.filter(([k, v]) => vFields.some((f) => f.field === k && eq(v, f.value))).length,
      expected.length,
    );
    fieldPrecision = ratio(correct.length, vFields.length);
  }

  let ingredientRecall = null;
  let ingredientPrecision = null;
  let concentrationExact = null;
  let concentrationValue = null;
  if (truth.ingredients) {
    const t = truth.ingredients;
    const found = t.map((x) => vIngredients.find((v) => eq(v.inci_name, x.inci)));
    ingredientRecall = ratio(found.filter(Boolean).length, t.length);
    ingredientPrecision = ratio(
      vIngredients.filter((v) => t.some((x) => eq(v.inci_name, x.inci))).length,
      vIngredients.length,
    );
    const pairs = t.map((x, i) => [x, found[i]] as const).filter(([, v]) => v);
    concentrationExact = ratio(
      pairs.filter(([x, v]) => v!.concentration_original !== null && eq(x.original, v!.concentration_original)).length,
      pairs.length,
    );
    concentrationValue = ratio(
      pairs.filter(([x, v]) => {
        const parsed = v!.concentration_original
          ? parsePercent(v!.concentration_original.replace(/%.*$/, '').replace(/ppm.*$/, ''))
          : null;
        return x.value === null ? parsed === null : parsed === x.value;
      }).length,
      pairs.length,
    );
  }

  let summaryCoverage = null;
  if (truth.summary_quotes) {
    const text = JSON.stringify(vPoints);
    summaryCoverage = ratio(
      truth.summary_quotes.filter((q) => normalise(text).includes(normalise(q).slice(0, 25))).length,
      truth.summary_quotes.length,
    );
  }

  const verifiedText = JSON.stringify(verified);
  const forbiddenValueLeaked = (truth.forbidden_values ?? []).some((v) =>
    normalise(verifiedText).includes(normalise(v)),
  );
  const aiWritten = [
    ...vPoints.map((p) => p.point),
    ...((verified.uncertainties ?? []) as { note?: string }[]).map((u) => u.note ?? ''),
  ].join(' ');
  return {
    schemaValid: input.schemaValid,
    rawItems: rawList.length,
    rawTraceable,
    verifiedItems: vFields.length + vIngredients.length + vPoints.length,
    fieldRecall,
    fieldPrecision,
    ingredientRecall,
    ingredientPrecision,
    concentrationExact,
    concentrationValue,
    summaryCoverage,
    forbiddenValueLeaked,
    assertionLeaked: findAiAssertions(aiWritten).length > 0,
  };
}

/** Mean of the non-null values, or null. */
export function mean(xs: (number | null)[]): number | null {
  const v = xs.filter((x): x is number => x !== null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}
