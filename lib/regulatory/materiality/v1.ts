/**
 * Materiality rules v1 (docs/billing/credit-engine.md §5.2–§5.3, ADR 0004).
 *
 * Pure, deterministic functions. The server builds a canonical snapshot from the database,
 * computes hashes and change items here, and the database function request_generation makes
 * the charging decision from them. Never AI. Changing any rule means a new rules version (v2)
 * and an ADR; stored versions keep the version they were classified under.
 */
import { createHash } from 'node:crypto';

export const MATERIALITY_RULES_VERSION = 'materiality-v1';

export type Market = 'GB' | 'NI' | 'EU';

export type SnapshotIngredient = {
  inci: string;
  tradeName?: string | null;
  cas?: string | null;
  /** As entered, e.g. "3,5" or "0.50". Null when not yet known. */
  concentration?: string | null;
  unit?: string | null;
  function?: string | null;
  supplier?: string | null;
};

export type PifSnapshot = {
  market: Market;
  /** The record's regulatory profile; the database checks both against the record (migration 1900). */
  regulatoryProfileId?: string;
  regulatoryProfileVersion: number;
  product: {
    name: string;
    type?: string | null;
    category?: string | null;
    intendedPurpose?: string | null;
    description?: string | null;
    brand?: string | null;
  };
  ingredients: SnapshotIngredient[];
  manufacturer: { name?: string | null; site?: string | null; method?: string | null; gmpStatement?: string | null };
  responsiblePerson: {
    name?: string | null;
    country?: string | null;
    address?: string | null;
    email?: string | null;
    phone?: string | null;
  };
  claims: { category: string; text?: string | null }[];
  animalTesting?: string | null;
  /** Attached documents by kind and content hash. Documents are never material. */
  documents: { id?: string; kind: string; sha256: string }[];
  /** Other wizard section data (narrative). Never material. */
  sections?: Record<string, unknown>;
};

// ---------------------------------------------------------------------------
// Canonical form and hashing
// ---------------------------------------------------------------------------
export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

// ---------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------
/** Unicode NFC, case folding, collapsed whitespace. */
export function normText(s: string | null | undefined): string {
  return (s ?? '').normalize('NFC').toLocaleLowerCase('en-GB').replace(/\s+/g, ' ').trim();
}

/** Names and INCI: as normText, plus punctuation treated as whitespace ("PEG-40" = "peg 40"). */
export function normName(s: string | null | undefined): string {
  return normText(s)
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Canonical decimal string ("3,50" -> "3.5", "0.050" -> "0.05"); null when absent; raw text when not a number. */
export function normConcentration(v: string | null | undefined): string | null {
  if (v === null || v === undefined || v.trim() === '') return null;
  const t = v.trim().replace(/\s/g, '').replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(t)) return `raw:${normText(v)}`;
  const [int, frac = ''] = t.split('.');
  const i = int.replace(/^0+(?=\d)/, '');
  const f = frac.replace(/0+$/, '');
  return f ? `${i}.${f}` : i;
}

/** "%" and "% w/w" are the same convention; ppm equals mg/kg. */
export function normUnit(u: string | null | undefined): string {
  const t = normText(u ?? '%').replace(/\s/g, '');
  if (t === '' || t === '%' || t === '%w/w') return '%';
  if (t === 'ppm' || t === 'mg/kg') return 'ppm';
  return t;
}

// ---------------------------------------------------------------------------
// Material state
// ---------------------------------------------------------------------------
export type MaterialState = {
  market: Market;
  product: { name: string; type: string; category: string; intendedPurpose: string };
  /** Keyed by normalised INCI. */
  ingredients: Record<string, { concentration: string | null; unit: string; inciAsEntered: string }>;
  manufacturer: { name: string; site: string };
  responsiblePerson: { name: string; country: string };
  claimCategories: string[];
};

export function materialState(s: PifSnapshot): MaterialState {
  const ingredients: MaterialState['ingredients'] = {};
  for (const ing of s.ingredients) {
    const key = normName(ing.inci);
    if (!key) continue;
    ingredients[key] = {
      concentration: normConcentration(ing.concentration),
      unit: normUnit(ing.unit),
      inciAsEntered: ing.inci,
    };
  }
  return {
    market: s.market,
    product: {
      name: normName(s.product.name),
      type: normText(s.product.type),
      category: normText(s.product.category),
      intendedPurpose: normText(s.product.intendedPurpose),
    },
    ingredients,
    manufacturer: { name: normName(s.manufacturer.name), site: normText(s.manufacturer.site) },
    responsiblePerson: { name: normName(s.responsiblePerson.name), country: normText(s.responsiblePerson.country) },
    claimCategories: [...new Set(s.claims.map((c) => normText(c.category)).filter(Boolean))].sort(),
  };
}

/** The hashed material state leaves out values that are not material (INCI as entered). */
function materialHashInput(m: MaterialState) {
  return {
    ...m,
    ingredients: Object.fromEntries(
      Object.entries(m.ingredients).map(([k, v]) => [k, { concentration: v.concentration, unit: v.unit }]),
    ),
  };
}

export function hashes(s: PifSnapshot) {
  return {
    contentHash: sha256(canonicalJson({ rules: MATERIALITY_RULES_VERSION, snapshot: s })),
    materialHash: sha256(
      canonicalJson({ rules: MATERIALITY_RULES_VERSION, material: materialHashInput(materialState(s)) }),
    ),
  };
}

// ---------------------------------------------------------------------------
// Change items
// ---------------------------------------------------------------------------
export type ChangeArea = 'product' | 'formulation' | 'manufacturer' | 'responsible_person' | 'claims' | 'market';
export type Classification = 'material_change' | 'auto_spelling_correction' | 'declared_correction';

export type ChangeItem = {
  key: string;
  path: string;
  area: ChangeArea;
  old: string | null;
  new: string | null;
  classification: Classification;
  /** Why the rule classified it this way, in plain language. */
  explanation: string;
  reason?: string;
  confirmed?: boolean;
};

/** Optimal string alignment distance (Damerau–Levenshtein with adjacent transpositions). */
export function damerauLevenshtein(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

const digits = (s: string) => s.replace(/\D/g, '');

/** The automatic spelling rule (§5.3): distance ≤ 2, length ≥ 6, no digit changed. */
export function isSpellingCorrection(oldNorm: string, newNorm: string): boolean {
  if (!oldNorm || !newNorm || oldNorm === newNorm) return false;
  if (Math.min(oldNorm.length, newNorm.length) < 6) return false;
  if (digits(oldNorm) !== digits(newNorm)) return false;
  return damerauLevenshtein(oldNorm, newNorm) <= 2;
}

function item(
  path: string,
  area: ChangeArea,
  oldV: string | null,
  newV: string | null,
  spellingEligible: boolean,
): ChangeItem {
  const auto = spellingEligible && oldV !== null && newV !== null && isSpellingCorrection(oldV, newV);
  return {
    key: sha256(`${path}|${oldV ?? ''}|${newV ?? ''}`),
    path,
    area,
    old: oldV,
    new: newV,
    classification: auto ? 'auto_spelling_correction' : 'material_change',
    explanation: auto
      ? 'Spelling correction (small change, no digits changed).'
      : `Material change: ${path} changed from "${oldV ?? '—'}" to "${newV ?? '—'}".`,
  };
}

/** Field-level diff of material fields between the base (latest covered) state and the current one. */
export function diffMaterial(base: MaterialState, cur: MaterialState): ChangeItem[] {
  const items: ChangeItem[] = [];
  const text = (path: string, area: ChangeArea, a: string, b: string, spelling: boolean) => {
    if (a !== b) items.push(item(path, area, a || null, b || null, spelling));
  };
  text('market', 'market', base.market, cur.market, false);
  text('product.name', 'product', base.product.name, cur.product.name, true);
  text('product.type', 'product', base.product.type, cur.product.type, false);
  text('product.category', 'product', base.product.category, cur.product.category, false);
  text('product.intendedPurpose', 'product', base.product.intendedPurpose, cur.product.intendedPurpose, false);
  text('manufacturer.name', 'manufacturer', base.manufacturer.name, cur.manufacturer.name, true);
  text('manufacturer.site', 'manufacturer', base.manufacturer.site, cur.manufacturer.site, false);
  text('responsiblePerson.name', 'responsible_person', base.responsiblePerson.name, cur.responsiblePerson.name, true);
  text(
    'responsiblePerson.country',
    'responsible_person',
    base.responsiblePerson.country,
    cur.responsiblePerson.country,
    false,
  );

  // Ingredients: pair a removed and an added INCI that differ only by spelling (same concentration),
  // so GLYCERINE -> GLYCERIN is a spelling correction, not a removal plus an addition.
  const removed = Object.keys(base.ingredients)
    .filter((k) => !(k in cur.ingredients))
    .sort();
  const added = Object.keys(cur.ingredients)
    .filter((k) => !(k in base.ingredients))
    .sort();
  const pairedAdded = new Set<string>();
  for (const r of removed) {
    const match = added.find(
      (a) =>
        !pairedAdded.has(a) &&
        isSpellingCorrection(r, a) &&
        base.ingredients[r].concentration === cur.ingredients[a].concentration &&
        base.ingredients[r].unit === cur.ingredients[a].unit,
    );
    if (match) {
      pairedAdded.add(match);
      items.push(item(`ingredients[${r}].inci`, 'formulation', r, match, true));
    } else {
      items.push({
        ...item(`ingredients[${r}]`, 'formulation', r, null, false),
        explanation: `Ingredient removed: ${r}.`,
      });
    }
  }
  for (const a of added) {
    if (!pairedAdded.has(a)) {
      items.push({
        ...item(`ingredients[${a}]`, 'formulation', null, a, false),
        explanation: `Ingredient added: ${a}.`,
      });
    }
  }
  for (const k of Object.keys(base.ingredients)
    .filter((x) => x in cur.ingredients)
    .sort()) {
    const o = base.ingredients[k];
    const n = cur.ingredients[k];
    if (o.concentration !== n.concentration || o.unit !== n.unit) {
      const fmt = (c: string | null, u: string) => (c === null ? null : `${c} ${u}`);
      items.push({
        ...item(
          `ingredients[${k}].concentration`,
          'formulation',
          fmt(o.concentration, o.unit),
          fmt(n.concentration, n.unit),
          false,
        ),
        explanation: `Formulation change: ${k} concentration ${fmt(o.concentration, o.unit) ?? '—'} → ${fmt(n.concentration, n.unit) ?? '—'}.`,
      });
    }
  }

  const bc = new Set(base.claimCategories);
  const cc = new Set(cur.claimCategories);
  for (const c of [...bc].filter((x) => !cc.has(x))) items.push(item(`claims[${c}]`, 'claims', c, null, false));
  for (const c of [...cc].filter((x) => !bc.has(x))) items.push(item(`claims[${c}]`, 'claims', null, c, false));
  return items;
}

export type Declaration = { key: string; reason: string; confirmed?: boolean };

export const DECLARATION_MIN_REASON = 10;

/**
 * Applies the customer's correction declarations. A declaration counts only with a reason of at
 * least 10 characters; formulation items (ingredient set, concentrations) also need the explicit
 * confirmation that the product as made and sold has not changed.
 */
export function applyDeclarations(items: ChangeItem[], declarations: Declaration[]): ChangeItem[] {
  const byKey = new Map(declarations.map((d) => [d.key, d]));
  return items.map((i) => {
    const d = byKey.get(i.key);
    if (!d || i.classification === 'auto_spelling_correction') return i;
    const reason = d.reason.trim();
    const valid = reason.length >= DECLARATION_MIN_REASON && (i.area !== 'formulation' || d.confirmed === true);
    if (!valid) return i;
    return {
      ...i,
      classification: 'declared_correction',
      reason,
      confirmed: d.confirmed === true,
      explanation: `Declared correction of an entry error: ${reason}`,
    };
  });
}

/** Plain-language explanation of why a credit is required (or not). */
export function explainCharge(items: ChangeItem[]): string[] {
  return items.filter((i) => i.classification === 'material_change').map((i) => i.explanation);
}

/** The items as sent to the database (no explanations: stored text stays minimal). */
export function toDbItems(items: ChangeItem[]) {
  return items.map(({ key, path, area, old, new: n, classification, reason, confirmed }) => ({
    key,
    field: path,
    area,
    old,
    new: n,
    classification,
    ...(reason ? { reason } : {}),
    ...(confirmed !== undefined ? { confirmed } : {}),
  }));
}
