/**
 * Label maker, stage 1: the rules for a cosmetic label in Great Britain. Pure and deterministic; no AI.
 *
 * Source: Regulation (EC) No 1223/2009 as it applies in Great Britain, Article 19, as explained in the GOV.UK
 * statutory guidance (read 2 January 2027). See docs/architecture/label-maker.md. A qualified professional has
 * not reviewed these rules yet (D13). The checklist says what is filled in, never that a label is compliant.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { classifyConcentration } from '@/lib/regulatory/concentration';

const text = (max: number) => z.string().trim().max(max).catch('').default('');
const flag = z
  .union([z.boolean(), z.literal('on').transform(() => true)])
  .catch(false)
  .default(false);
const choice = <const T extends [string, ...string[]]>(v: T) =>
  z
    .enum(['', ...v])
    .catch('')
    .default('');
const number = (min: number, max: number, whole = false) =>
  z
    .union([
      z.number(),
      z
        .string()
        .trim()
        .regex(/^\d+([.,]\d+)?$/)
        .transform((v) => Number(v.replace(',', '.'))),
    ])
    .pipe(whole ? z.number().int().min(min).max(max) : z.number().min(min).max(max))
    .nullable()
    .catch(null)
    .default(null);

/** The label-only entries (product_labels.details). Anything unreadable counts as not filled in. */
export const detailsSchema = z.object({
  function_text: text(120),
  function_clear: flag,
  content_value: number(0.01, 25000),
  content_unit: choice(['g', 'kg', 'ml', 'l', 'not_needed']),
  durability: choice(['opened', 'best_before', 'not_needed']),
  opened_months: number(1, 60, true),
  best_before: z
    .string()
    .regex(/^20\d\d-(0[1-9]|1[0-2])$/)
    .or(z.literal(''))
    .catch('')
    .default(''),
  directions: text(1500),
  warnings: text(1500),
  safety_checked: flag,
  allergens: text(1500),
  allergens_checked: flag,
  origin: choice(['uk', 'imported']),
  origin_country: text(60),
  batch: choice(['printed', 'space']),
  batch_code: text(40),
  ingredients_elsewhere: flag,
  /** formulaMark() of the formula that was on the page when the two boxes were ticked. */
  confirmed_for: text(64),
});
export type LabelDetails = z.infer<typeof detailsSchema>;

export const SIZE = { width: [20, 210], height: [15, 297] } as const;

/* ------------------------------------------------------------------ ingredients ----------------------------- */

export type FormulaRow = {
  inci_name: string;
  concentration_value: number | string | null;
  concentration_unit: string;
  /** What was typed, for example "<0.5 %" when there is no single number. */
  concentration_original?: string | null;
};
export type IngredientList = {
  items: string[];
  /** Rows whose amount is missing, 0, or too wide a range: their place in the order is not known. */
  unknown: string[];
  /** Rows that look like several ingredients in one. */
  mixtures: string[];
  /** Volume percentages: the order is by weight. */
  byVolume: boolean;
  hasFragrance: boolean;
};

/** A comma between two digits belongs to a name ("1,2-Hexanediol"); every other comma separates entries. */
const SEPARATOR = /(?<!\d),|,(?!\d)|;|\n/;
/** Also how suppliers write a blend: "Cetearyl Alcohol (and) Ceteareth-20". "PEG/PPG-18/18" is one name. */
const BLEND = new RegExp(`${SEPARATOR.source}|\\(and\\)|\\s(?:and|&|\\+|/)\\s`, 'i');
const COLOUR = /\bCI\s?\d{5}\b/i;
const sameName = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** Article 19(1)(g): perfume and aromatic compositions are called parfum or aroma. */
export function labelName(inci: string): string {
  const s = inci.replace(/\s+/g, ' ').trim();
  const words = s
    .toLowerCase()
    .split(/[\s/()]+/)
    .filter((w) => w && w !== 'oil');
  const all = (v: RegExp) => words.length > 0 && words.every((w) => v.test(w));
  if (all(/^(fragrance|perfume|parfum)$/)) return 'Parfum';
  if (all(/^(flavou?r|aroma)$/)) return 'Aroma';
  return s;
}

type Amount = { value: number | null; limit: boolean };
const ONE_PERCENT = 10_000;

/**
 * The amount in parts per million. "<0.5 %" and "0.1-0.5 %" have no single number, but below 1% any order is
 * allowed, so their upper end is enough to place them. A wider range is not.
 */
function amountOf(r: FormulaRow): Amount {
  const ppm = (v: number, unit: string) => (/ppm|mg/i.test(unit) ? v : v * 10_000);
  const exact = r.concentration_value === null ? NaN : Number(r.concentration_value);
  if (Number.isFinite(exact)) return { value: exact > 0 ? ppm(exact, r.concentration_unit) : null, limit: false };
  const typed = r.concentration_original ?? '';
  const c = classifyConcentration(typed, r.concentration_unit);
  const top = typed.match(/\d+(?:[.,]\d+)?/g)?.at(-1);
  if (!c.supplied || c.kind === 'exact' || !top) return { value: null, limit: false };
  const value = ppm(Number(top.replace(',', '.')), /ppm|mg|%/i.exec(typed)?.[0] ?? r.concentration_unit);
  return value < ONE_PERCENT || (value === ONE_PERCENT && typed.trim().startsWith('<') && !typed.includes('='))
    ? { value, limit: true }
    : { value: null, limit: false };
}

/** Changes when an ingredient or an amount changes. Ticked boxes count only for the formula they were ticked for. */
export function formulaMark(rows: FormulaRow[] | null): string {
  const text = (rows ?? []).map((r) => [
    sameName(r.inci_name),
    r.concentration_value === null ? null : Number(r.concentration_value),
    r.concentration_unit,
    r.concentration_original ?? null,
  ]);
  return createHash('sha256').update(JSON.stringify(text)).digest('hex').slice(0, 32);
}

/**
 * Descending order of weight, declared allergens after the ingredients, colourants last. Descending order is kept
 * below 1% too, where any order is allowed. The same name in two rows is listed once with the amounts added.
 */
export function ingredientList(rows: FormulaRow[], allergens: string): IngredientList {
  const merged = new Map<string, { name: string } & Amount>();
  for (const r of rows) {
    const name = labelName(r.inci_name);
    const amount = amountOf(r);
    const known = merged.get(sameName(name));
    if (!known) {
      merged.set(sameName(name), { name, ...amount });
      continue;
    }
    known.value = known.value === null || amount.value === null ? null : known.value + amount.value;
    known.limit ||= amount.limit;
    // Two limits that may come to 1% or more together no longer give a place.
    if (known.limit && known.value !== null && known.value >= ONE_PERCENT) known.value = null;
  }
  const all = [...merged.values()];
  // An unknown amount is shown, at the end, and reported.
  const sorted = [...all].sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
  const colours = sorted.filter((r) => COLOUR.test(r.name));
  const others = sorted.filter((r) => !COLOUR.test(r.name));
  const listed = new Set(sorted.map((r) => sameName(r.name)));
  const extra = allergens
    .split(SEPARATOR)
    .map((s) => s.replace(/\s+/g, ' ').replace(/\.$/, '').trim())
    .filter((s) => s && !listed.has(sameName(s)) && listed.add(sameName(s)));
  return {
    items: [...others.map((r) => r.name), ...extra, ...colours.map((r) => r.name)],
    unknown: all.filter((r) => r.value === null).map((r) => r.name),
    mixtures: all.filter((r) => BLEND.test(r.name)).map((r) => r.name),
    byVolume: all.length > 1 && rows.some((r) => r.concentration_unit === '% v/v'),
    hasFragrance: others.some((r) => /^(parfum|aroma)$/i.test(r.name) || /\boil\b/i.test(r.name)),
  };
}

/* ------------------------------------------------------------------ net contents ---------------------------- */

/**
 * Smallest height of the figures in mm: Weights and Measures (Packaged Goods) Regulations 2006, regulation 8
 * (up to 50 g or ml: 2; up to 200: 3; up to 1 kg or l: 4; above: 6).
 */
export function figureHeight(value: number, unit: string): number {
  const small = unit === 'kg' || unit === 'l' ? value * 1000 : value;
  return small <= 50 ? 2 : small <= 200 ? 3 : small <= 1000 ? 4 : 6;
}

/* ------------------------------------------------------------------ the label and its checklist ------------- */

export type LabelInput = {
  brand: string | null;
  productName: string;
  person: { name: string; address: string | null; country: string; archived?: boolean } | null;
  formula: FormulaRow[] | null;
  details: LabelDetails;
};

export const CHECK_TEXT = {
  /* i18n */
  person: 'Responsible Person, with a UK address',
  person_missing: 'Choose a Responsible Person that has an address.',
  person_abroad:
    'This address is outside the UK. Until 31 December 2027 a Responsible Person in the EU is accepted if the label meets the EU rules. Check this with your adviser.',
  person_outside: 'Choose a Responsible Person with an address in the UK.',
  person_archived: 'This Responsible Person is archived. Choose another one.',
  ingredients: 'Ingredient list',
  ingredients_missing: 'Choose a formula version that has ingredients.',
  ingredients_unknown: 'Add the amount of these ingredients, so that the order is right: {names}',
  ingredients_mixtures: 'List each ingredient of a mixture separately: {names}',
  ingredients_units:
    'The formula has volume percentages (v/v). The order on a label is by weight, so enter weight percentages.',
  allergens: 'Fragrance allergens',
  allergens_missing: 'Check the allergens with your fragrance or essential oil supplier, then tick the box.',
  formula_changed: 'The formula has changed since you ticked this box. Check it again, then tick the box.',
  safety: 'Warnings and directions',
  safety_missing: 'Compare the warnings and directions with your CPSR, then tick the box.',
  durability: 'Time after opening, or best before date',
  durability_missing: 'Choose one and fill in the months or the date.',
  durability_past: 'This month has passed. Enter a later one.',
  content: 'Contents by weight or volume',
  content_missing: 'Enter the amount and the unit.',
  content_both: 'Delete the amount, or choose its unit.',
  batch: 'Batch number',
  batch_missing: 'Enter a batch number, or leave a space for it.',
  purpose: 'What the product is for',
  purpose_missing: 'Describe it in a few words, or tick that the name makes it clear.',
  origin: 'Country of origin, if imported',
  origin_missing: 'Say where the product is made. For an imported product, name the country, not “EU”.',
} as const;
export type CheckKey =
  'person' | 'ingredients' | 'allergens' | 'safety' | 'durability' | 'content' | 'batch' | 'purpose' | 'origin';
export type Check = {
  key: CheckKey;
  done: boolean;
  /** What to do, or something to know. Keys of CHECK_TEXT. */
  notes: { text: keyof typeof CHECK_TEXT; names?: string }[];
};

const NOT_A_COUNTRY = /^(the )?(eu|e\.u\.|european union|europe|eea)$/i;

/** EU member states: their Responsible Persons are accepted for a limited time. */
const EU = new Set('AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE'.split(' '));

export function checkLabel(l: LabelInput, today = new Date()): Check[] {
  const d = l.details;
  const sameFormula = d.confirmed_for === formulaMark(l.formula);
  const ticked = (key: 'allergens' | 'safety', on: boolean) =>
    item(key, on && sameFormula, on && !sameFormula ? [{ text: 'formula_changed' }] : []);
  const list = ingredientList(l.formula ?? [], d.allergens);
  const item = (key: CheckKey, done: boolean, notes: Check['notes'] = []): Check => ({
    key,
    done,
    notes: done || notes.length ? notes : [{ text: `${key}_missing` }],
  });

  const listNotes: Check['notes'] = [];
  if (!d.ingredients_elsewhere && list.items.length) {
    if (list.unknown.length) listNotes.push({ text: 'ingredients_unknown', names: list.unknown.join(', ') });
    if (list.mixtures.length) listNotes.push({ text: 'ingredients_mixtures', names: list.mixtures.join('; ') });
    if (list.byVolume) listNotes.push({ text: 'ingredients_units' });
  }
  const person = l.person?.address?.trim() ? l.person : null;
  const uk = person?.country === 'GB';
  const eu = !!person && EU.has(person.country);
  const personNotes: Check['notes'] = [];
  if (person?.archived) personNotes.push({ text: 'person_archived' });
  else if (eu) personNotes.push({ text: 'person_abroad' });
  else if (person && !uk) personNotes.push({ text: 'person_outside' });
  const past = d.durability === 'best_before' && !!d.best_before && d.best_before < today.toISOString().slice(0, 7);
  const noContent = d.content_unit === 'not_needed';
  return [
    item('person', (uk || eu) && !person?.archived, personNotes),
    item(
      'ingredients',
      d.ingredients_elsewhere ||
        (list.items.length > 0 && !list.unknown.length && !list.mixtures.length && !list.byVolume),
      listNotes,
    ),
    d.ingredients_elsewhere ? item('allergens', true) : ticked('allergens', d.allergens_checked),
    ticked('safety', d.safety_checked),
    item(
      'durability',
      d.durability === 'not_needed' ||
        (d.durability === 'opened' && d.opened_months !== null) ||
        (d.durability === 'best_before' && !!d.best_before && !past),
      past ? [{ text: 'durability_past' }] : [],
    ),
    item(
      'content',
      noContent ? d.content_value === null : !!d.content_unit && d.content_value !== null,
      noContent && d.content_value !== null ? [{ text: 'content_both' }] : [],
    ),
    item('batch', d.batch === 'space' || (d.batch === 'printed' && !!d.batch_code)),
    item('purpose', d.function_clear || !!d.function_text),
    item(
      'origin',
      d.origin === 'uk' || (d.origin === 'imported' && !!d.origin_country && !NOT_A_COUNTRY.test(d.origin_country)),
    ),
  ];
}
