/**
 * D39 (approved): which concentrations, as the customer typed them, count as SUPPLIED for the
 * presence check FORMULATION.CONCENTRATIONS. Recognised quantified expressions count even when they
 * are not one number ("<0.03 %", "1–2 %"). This is a completeness (presence) decision only: it
 * is not a safety assessment, it never changes the stored value or snapshot, and it never derives
 * a number from an inequality or a range (nothing here is stored).
 *
 * Accepted grammar (whitespace between tokens is optional; units are case-insensitive):
 *
 *   expression := exact | limit | range
 *   exact      := number [unit]                       e.g. "0.5", "4,5 %", "120 ppm"
 *   limit      := ("<" | "≤" | "<=") number [unit]    e.g. "<0.03 %", "≤ 0,1 % w/w"
 *   range      := number [unit] sep number [unit]     e.g. "1-2 %", "0,5 – 1,0 % w/w", "1 to 2 %"
 *   sep        := "-" | "–" | "to"
 *   number     := digits [ ("." | ",") digits ]       one decimal point or comma; no sign,
 *                                                     exponent or thousands separator
 *   unit       := "%" | "% w/w" | "% v/v" | "ppm" | "mg/kg"
 *
 * Further rules:
 *   - Without a unit in the text, the ingredient's recorded unit is used; with one, it must match
 *     the recorded unit ("%" is compatible with "% w/w" and "% v/v").
 *   - In a range, the low end is below the high end; a unit on the low end only, or two different
 *     units, is ambiguous.
 *   - A comma followed by exactly three digits after a non-zero whole number ("1,000") could be a
 *     thousands separator, so it is ambiguous; "0,125" is a decimal comma.
 *   - Limits are above zero. Percentages are at most 100; ppm and mg/kg at most 1 000 000.
 *     A recognised expression that breaks these limits, or a range whose low end is not below its
 *     high end, is "invalid".
 *   - Anything else is not a quantified concentration: words ("trace", "low", "as required",
 *     "q.s."), ">" or "≥", "approx." or "~", signs, several values, and so on.
 */
export const CONCENTRATION_GRAMMAR_VERSION = 'concentration-grammar-v1';

export type ConcentrationClass =
  | { supplied: true; kind: 'exact' | 'limit' | 'range' }
  | { supplied: false; reason: 'empty' | 'unquantified' | 'ambiguous' | 'invalid' };

const UNITS = ['%', '% w/w', '% v/v', 'ppm', 'mg/kg'] as const;
const NUMBER = String.raw`(\d+(?:[.,]\d+)?)`;
const UNIT = String.raw`(%\s*w\s*/\s*w|%\s*v\s*/\s*v|%|ppm|mg\s*/\s*kg)`;
const EXACT = new RegExp(String.raw`^${NUMBER}\s*${UNIT}?$`, 'i');
const LIMIT = new RegExp(String.raw`^(<=|<|≤)\s*${NUMBER}\s*${UNIT}?$`, 'i');
const RANGE = new RegExp(String.raw`^${NUMBER}\s*${UNIT}?\s*(?:-|–|to)\s*${NUMBER}\s*${UNIT}?$`, 'i');

function unitOf(raw: string | undefined): string | null {
  if (!raw) return null;
  const u = raw.toLowerCase().replace(/\s+/g, '');
  return { '%': '%', '%w/w': '% w/w', '%v/v': '% v/v', ppm: 'ppm', 'mg/kg': 'mg/kg' }[u] ?? null;
}

/** null when the number could be read in more than one way. */
function numberOf(raw: string): number | null {
  if (/^[1-9]\d*,\d{3}$/.test(raw)) return null; // "1,000": thousands separator or decimal comma
  return Number(raw.replace(',', '.'));
}

const MAX: Record<string, number> = { '%': 100, '% w/w': 100, '% v/v': 100, ppm: 1_000_000, 'mg/kg': 1_000_000 };

/** The unit that applies, or null when the text and the recorded unit disagree or none is known. */
function effectiveUnit(typed: string | null, recorded: string | null | undefined): string | null {
  const rec = recorded && (UNITS as readonly string[]).includes(recorded) ? recorded : null;
  if (!typed) return rec;
  if (!rec || typed === rec) return typed;
  if (typed === '%' && rec.startsWith('% ')) return rec;
  return null;
}

export function classifyConcentration(
  original: string | null | undefined,
  recordedUnit: string | null | undefined,
): ConcentrationClass {
  const text = (original ?? '').trim().replace(/\s+/g, ' ');
  if (!text) return { supplied: false, reason: 'empty' };
  const ambiguous = { supplied: false, reason: 'ambiguous' } as const;
  const invalid = { supplied: false, reason: 'invalid' } as const;

  let m = LIMIT.exec(text);
  if (m) {
    const unit = effectiveUnit(unitOf(m[3]), recordedUnit);
    const n = numberOf(m[2]);
    if (!unit || n === null) return ambiguous;
    return n > 0 && n <= MAX[unit] ? { supplied: true, kind: 'limit' } : invalid;
  }
  m = RANGE.exec(text);
  if (m) {
    const [lowUnit, highUnit] = [unitOf(m[2]), unitOf(m[4])];
    if (lowUnit && (!highUnit || lowUnit !== highUnit)) return ambiguous;
    const unit = effectiveUnit(highUnit, recordedUnit);
    const [low, high] = [numberOf(m[1]), numberOf(m[3])];
    if (!unit || low === null || high === null) return ambiguous;
    return low < high && high <= MAX[unit] ? { supplied: true, kind: 'range' } : invalid;
  }
  m = EXACT.exec(text);
  if (m) {
    const unit = effectiveUnit(unitOf(m[2]), recordedUnit);
    const n = numberOf(m[1]);
    if (!unit || n === null) return ambiguous;
    return n <= MAX[unit] ? { supplied: true, kind: 'exact' } : invalid;
  }
  return { supplied: false, reason: 'unquantified' };
}
