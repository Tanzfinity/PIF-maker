/**
 * Chooses "what to do next" for the dashboard (owner-approved rule, design review 3). Pure: the
 * completeness checker (lib/regulatory/completeness) decides which required items are present; this
 * file only orders them. It checks presence and never says anything about safety or the law.
 */
import { evaluate, SECTION_STEP, type CompletenessInput } from '@/lib/regulatory/completeness/v1';
import type { CpsrStatus } from '@/lib/regulatory/status';

export type Market = 'GB' | 'NI' | 'EU';

/* prettier-ignore */
export const MARKET_LABEL: Record<Market, string> = { /* i18n */
  GB: 'Great Britain',
  NI: 'Northern Ireland',
  EU: 'European Union',
};

const CPSR_ITEM = 'SAFETY.CPSR';

/** The fixed order in which missing items are offered. A rule that is not listed comes last. */
export const ITEM_ORDER = [
  'PRODUCT.NAME',
  'PRODUCT.CATEGORY',
  'PRODUCT.INTENDED_PURPOSE',
  'BUSINESS.RESPONSIBLE_PERSON',
  'BUSINESS.MANUFACTURER',
  'FORMULATION.INGREDIENTS',
  'MANUFACTURING.METHOD',
  'MANUFACTURING.GMP_STATEMENT',
  CPSR_ITEM,
  'CLAIMS.ANIMAL_TESTING',
];
const rank = (code: string) => (ITEM_ORDER.includes(code) ? ITEM_ORDER.indexOf(code) : ITEM_ORDER.length);

export type RequiredItem = { code: string; step: number; present: boolean };
export type RequiredCheck = {
  /** Every required item that applies, in the fixed order. */
  items: RequiredItem[];
  present: number;
  /** The first missing item the customer can do; never a CPSR that has not been uploaded. */
  next: RequiredItem | null;
  supplied: boolean;
};

/** Recommended and optional rules are left out: they are never "next" and never counted. */
export function checkRequired(input: CompletenessInput): RequiredCheck {
  const result = evaluate({ ...input, rules: input.rules.filter((r) => r.severity === 'blocking') });
  const items = result.results
    .filter((r) => r.outcome !== 'not_applicable')
    .map((r) => ({ code: r.code, step: SECTION_STEP[r.section] ?? 7, present: r.outcome === 'pass' }))
    .sort((a, b) => rank(a.code) - rank(b.code) || a.step - b.step || a.code.localeCompare(b.code));
  return {
    items,
    present: items.filter((i) => i.present).length,
    next: items.find((i) => !i.present && !(i.code === CPSR_ITEM && input.cpsrStatus === 'missing')) ?? null,
    supplied: result.supplied,
  };
}

export type DashboardPif = {
  id: string;
  productName: string;
  market: Market;
  cpsrStatus: CpsrStatus;
  currentStep: number;
  lastSavedAt: string | null;
  createdAt: string;
  /** Null: the PIF's data could not all be read, so nothing is said about its items. */
  check: RequiredCheck | null;
};

type Saved = Pick<DashboardPif, 'id' | 'lastSavedAt' | 'createdAt'>;

/** Most recently saved first (created, if never saved); then the newer PIF; then the lower ID. */
export function bySaved(a: Saved, b: Saved): number {
  const saved = (p: Saved) => Date.parse(p.lastSavedAt ?? p.createdAt);
  return (
    saved(b) - saved(a) || Date.parse(b.createdAt) - Date.parse(a.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

export type NextStep =
  | { kind: 'add-product' }
  | { kind: 'create-pif' }
  | { kind: 'item'; pif: DashboardPif; item: RequiredItem }
  /** No item can be offered and at least one PIF could not be checked. */
  | { kind: 'unchecked'; pif: DashboardPif }
  | { kind: 'cpsr-only'; pif: DashboardPif }
  | { kind: 'supplied' };

export function chooseNextStep(pifs: DashboardPif[], hasProducts: boolean): NextStep {
  if (!pifs.length) return { kind: hasProducts ? 'create-pif' : 'add-product' };
  const sorted = [...pifs].sort(bySaved);
  for (const pif of sorted) if (pif.check?.next) return { kind: 'item', pif, item: pif.check.next };
  const unchecked = sorted.find((p) => !p.check);
  if (unchecked) return { kind: 'unchecked', pif: unchecked };
  const open = sorted.find((p) => !p.check?.supplied);
  return open ? { kind: 'cpsr-only', pif: open } : { kind: 'supplied' };
}
