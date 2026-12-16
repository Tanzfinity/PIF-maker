/**
 * Fixed, fictional snapshots for the Stage 3 conformance, golden and visual tests (D43, D44).
 * Every fixture is deterministic: the same inputs always produce the same PDF content.
 */
import type { FinalSnapshot } from '@/lib/pif/snapshot';
import { sectionHeading, type RenderMeta } from '@/lib/pdf/template';
import { ACCEPTED_RANGES } from '@/lib/validation/writing-systems-data';
import { SAMPLE_INGREDIENTS, sampleDocuments, sampleMeta, sampleSnapshot } from './sample';

export type Stage3Fixture = { name: string; snapshot: FinalSnapshot; meta: RenderMeta };

/** Every character D44 accepts that is visible on its own (letters, digits, marks, symbols). */
export function allAcceptedVisible(): string {
  let out = '';
  for (const [a, b] of ACCEPTED_RANGES) {
    for (let cp = a; cp <= b; cp++) {
      const ch = String.fromCodePoint(cp);
      if (/\p{M}/u.test(ch))
        out += `o${ch}`; // a combining mark needs a base letter
      else if (/[\p{L}\p{N}\p{P}\p{S}]/u.test(ch)) out += ch;
    }
  }
  return out;
}

/** Splits a long string into lines of `n` characters (grapheme boundaries are kept: base+mark pairs). */
const lines = (s: string, n: number) =>
  (
    Array.from(s)
      .join('')
      .match(new RegExp(`[^]{1,${n}}`, 'gu')) ?? []
  ).join('\n');

export function multilingualSnapshot(): FinalSnapshot {
  const base = sampleSnapshot({ market: 'EU' });
  return sampleSnapshot({
    market: 'EU',
    organisationName: 'Ελληνικά Καλλυντικά Α.Ε. / Козметика ООД / Kosmetyki Łódź sp. z o.o. (fictional)',
    product: {
      ...base.product,
      name: 'Κρέμα νυκτός «Ελιά» — Нощен крем „Маслина“ — Krem na noc Żółć',
      brand: 'Ελιά & Маслина',
      description:
        'Греческий оливковый крем. Ελαιόλαδο εξαιρετικά παρθένο. Zażółć gęślą jaźń. Ąčęėįšųūž. Ünïcödé café naïve.\nCombining marks: é ä ô ñ ç.\nScientific: ≤ 0.5 % w/w, 1 × 10⁻³ CFU/g, 25 °C ± 2 °C, µg/kg, H₂O, CO₂, ‰, ℓ.',
    },
    ingredients: [
      { ...SAMPLE_INGREDIENTS[0], tradeName: 'Масло ши рафинированное', function: 'Кондиционирующий агент' },
      { ...SAMPLE_INGREDIENTS[1], tradeName: 'Αμυγδαλέλαιο', function: 'Μαλακτικό', supplier: 'Προμηθευτής Α.Ε.' },
      { ...SAMPLE_INGREDIENTS[2], tradeName: 'Wosk pszczeli bielony', supplier: 'Pszczółka Łęczyca' },
      ...SAMPLE_INGREDIENTS.slice(3),
    ],
    manufacturer: { ...base.manufacturer, name: 'Козметика ООД (fictional)', address: 'ул. „Примерна“ 1\nСофия 1000' },
    claimsText: '„Хидратира 24 часа“ — 87 % от 32 потребители. «Ενυδάτωση» — 90 % των χρηστών.',
  });
}

/** A PIF whose description holds every printable accepted character (glyph coverage, D44). */
export function glyphCoverageSnapshot(): FinalSnapshot {
  const base = sampleSnapshot();
  return sampleSnapshot({ product: { ...base.product, description: lines(allAcceptedVisible(), 70) } });
}

/** Long names, 300 ingredients (the maximum) and 60 documents. */
export function stressSnapshot(): FinalSnapshot {
  const base = sampleSnapshot();
  const long = `${'Extraordinarily Long Botanical Restoring Overnight Treatment Balm With Calendula And Oat '.repeat(3)}Supercalifragilisticexpialidociousbalmwithoutanyspaces`;
  return sampleSnapshot({
    product: { ...base.product, name: long },
    ingredients: Array.from({ length: 300 }, (_, i) => ({
      ...SAMPLE_INGREDIENTS[i % SAMPLE_INGREDIENTS.length],
      inci: `${SAMPLE_INGREDIENTS[i % SAMPLE_INGREDIENTS.length].inci} ${i + 1}`,
    })),
    documents: sampleDocuments(60),
  });
}

/** PDF-L1: customer text that repeats a section heading must not move the contents page numbers. */
export function headingEchoSnapshot(): FinalSnapshot {
  const base = sampleSnapshot();
  return sampleSnapshot({
    product: {
      ...base.product,
      description: `${base.product.description}\n${sectionHeading(4)}\n${sectionHeading(9)}\nContents`,
    },
  });
}

/** Optional information missing: empty table cells and "not provided" notes. */
export function sparseSnapshot(): FinalSnapshot {
  const base = sampleSnapshot();
  return sampleSnapshot({
    product: { ...base.product, brand: null, description: null },
    ingredients: SAMPLE_INGREDIENTS.map((x) => ({ ...x, tradeName: null, cas: null, function: null, supplier: null })),
    claims: [],
    claimsText: null,
    documents: sampleDocuments(2),
  });
}

export function stage3Fixtures(): Stage3Fixture[] {
  const meta = sampleMeta();
  return [
    { name: 'GB', snapshot: sampleSnapshot({ market: 'GB' }), meta },
    { name: 'NI', snapshot: sampleSnapshot({ market: 'NI' }), meta },
    { name: 'EU', snapshot: sampleSnapshot({ market: 'EU' }), meta },
    { name: 'multilingual', snapshot: multilingualSnapshot(), meta },
    { name: 'glyph-coverage', snapshot: glyphCoverageSnapshot(), meta },
    { name: 'stress', snapshot: stressSnapshot(), meta },
    { name: 'heading-echo', snapshot: headingEchoSnapshot(), meta },
    { name: 'sparse', snapshot: sparseSnapshot(), meta },
  ];
}
