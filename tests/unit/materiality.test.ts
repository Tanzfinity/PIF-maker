import { describe, expect, it } from 'vitest';
import {
  applyDeclarations,
  canonicalJson,
  damerauLevenshtein,
  diffMaterial,
  hashes,
  isSpellingCorrection,
  materialState,
  normConcentration,
  normName,
  normUnit,
  toDbItems,
  type PifSnapshot,
} from '@/lib/regulatory/materiality/v1';

const base = (): PifSnapshot => ({
  market: 'GB',
  regulatoryProfileVersion: 1,
  product: {
    name: 'Lavender Face Cream',
    type: 'Leave-on',
    category: 'Face cream',
    intendedPurpose: 'Moisturise facial skin',
    description: 'A light cream.',
  },
  ingredients: [
    { inci: 'AQUA', concentration: '70', unit: '%' },
    { inci: 'GLYCERINE', concentration: '3', unit: '%', tradeName: 'Glycerin USP', supplier: 'Acme' },
    { inci: 'CI 77491', concentration: '0.5', unit: '% w/w' },
  ],
  manufacturer: { name: 'Herb Works Ltd', site: 'Unit 4, Leeds', method: 'Cold process' },
  responsiblePerson: { name: 'Herb Works Ltd', country: 'GB', address: '1 High St' },
  claims: [{ category: 'moisturising', text: 'Moisturises for 24h' }],
  documents: [{ kind: 'cpsr', sha256: 'a'.repeat(64) }],
});

describe('normalisation', () => {
  it('normalises names, numbers and units', () => {
    expect(normName('  PEG-40   Hydrogenated  Castor Oil ')).toBe('peg 40 hydrogenated castor oil');
    expect(normName('Café')).toBe(normName('Café'));
    expect(normConcentration('3,50')).toBe('3.5');
    expect(normConcentration('003.000')).toBe('3');
    expect(normConcentration('0.050')).toBe('0.05');
    expect(normConcentration('')).toBeNull();
    expect(normConcentration('trace')).toBe('raw:trace');
    expect(normUnit('% w/w')).toBe('%');
    expect(normUnit('mg/kg')).toBe('ppm');
  });

  it('canonical JSON is independent of key order', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, 2], c: null } })).toBe(canonicalJson({ a: { c: null, d: [1, 2] }, b: 1 }));
  });
});

describe('hashes', () => {
  it('narrative, documents, trade names and order are not material', () => {
    const a = base();
    const b = base();
    b.product.description = 'A lighter cream with lavender.';
    b.ingredients.reverse();
    b.ingredients[1].tradeName = 'Other trade name';
    b.ingredients[1].supplier = 'Other supplier';
    b.documents.push({ kind: 'stability', sha256: 'b'.repeat(64) });
    b.responsiblePerson.address = '2 High St';
    b.claims[0].text = 'Hydrates all day';
    b.manufacturer.method = 'Hot process narrative';
    b.ingredients.find((i) => i.inci === 'AQUA')!.concentration = '70.0';
    b.product.name = 'lavender   face-cream';
    expect(hashes(a).materialHash).toBe(hashes(b).materialHash);
    expect(hashes(a).contentHash).not.toBe(hashes(b).contentHash);
  });

  it.each([
    [
      'concentration',
      (s: PifSnapshot) => {
        s.ingredients[1].concentration = '5';
      },
    ],
    [
      'unit',
      (s: PifSnapshot) => {
        s.ingredients[0].unit = 'ppm';
      },
    ],
    [
      'ingredient added',
      (s: PifSnapshot) => {
        s.ingredients.push({ inci: 'TOCOPHEROL', concentration: '0.1' });
      },
    ],
    [
      'ingredient removed',
      (s: PifSnapshot) => {
        s.ingredients.pop();
      },
    ],
    [
      'product type',
      (s: PifSnapshot) => {
        s.product.type = 'Rinse-off';
      },
    ],
    [
      'intended purpose',
      (s: PifSnapshot) => {
        s.product.intendedPurpose = 'Sun protection';
      },
    ],
    [
      'manufacturer site',
      (s: PifSnapshot) => {
        s.manufacturer.site = 'Unit 9, York';
      },
    ],
    [
      'RP legal identity',
      (s: PifSnapshot) => {
        s.responsiblePerson.name = 'Other Company Ltd';
      },
    ],
    [
      'claim category',
      (s: PifSnapshot) => {
        s.claims.push({ category: 'anti-ageing' });
      },
    ],
    [
      'market',
      (s: PifSnapshot) => {
        s.market = 'EU';
      },
    ],
  ])('%s is material', (_, mutate) => {
    const b = base();
    mutate(b);
    expect(hashes(b).materialHash).not.toBe(hashes(base()).materialHash);
  });

  it('is stable for identical input', () => {
    expect(hashes(base())).toEqual(hashes(base()));
    expect(hashes(base()).contentHash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('automatic spelling rule', () => {
  it('Damerau–Levenshtein counts transpositions as one edit', () => {
    expect(damerauLevenshtein('glycerin', 'glycerine')).toBe(1);
    expect(damerauLevenshtein('glyecrin', 'glycerin')).toBe(1);
    expect(damerauLevenshtein('abc', 'xyz')).toBe(3);
  });

  it('applies to small changes without digit changes on long enough values', () => {
    expect(isSpellingCorrection('glycerine', 'glycerin')).toBe(true);
    expect(isSpellingCorrection('ci 77491', 'ci 77492')).toBe(false); // digit changed
    expect(isSpellingCorrection('aqua', 'aquo')).toBe(false); // too short
    expect(isSpellingCorrection('herb works ltd', 'herbal works plc')).toBe(false); // too far
  });
});

describe('change items', () => {
  it('INCI spelling fix is one automatic correction, not a removal plus an addition', () => {
    const b = base();
    b.ingredients[1].inci = 'GLYCERIN';
    const items = diffMaterial(materialState(base()), materialState(b));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      path: 'ingredients[glycerine].inci',
      area: 'formulation',
      classification: 'auto_spelling_correction',
    });
  });

  it('a renamed INCI with a different concentration is a material change', () => {
    const b = base();
    b.ingredients[1] = { inci: 'GLYCERIN', concentration: '5' };
    const items = diffMaterial(materialState(base()), materialState(b));
    expect(items.map((i) => i.classification)).toEqual(['material_change', 'material_change']);
  });

  it('a concentration change explains itself', () => {
    const b = base();
    b.ingredients[1].concentration = '5';
    const [i] = diffMaterial(materialState(base()), materialState(b));
    expect(i).toMatchObject({ classification: 'material_change', area: 'formulation', old: '3 %', new: '5 %' });
    expect(i.explanation).toContain('glycerine concentration 3 % → 5 %');
  });

  it('declarations: reason ≥ 10 chars; formulation items also need confirmation', () => {
    const b = base();
    b.ingredients[1].concentration = '0.3';
    b.responsiblePerson.name = 'Herb Werks Limited';
    const items = diffMaterial(materialState(base()), materialState(b));
    const conc = items.find((i) => i.area === 'formulation')!;
    const rp = items.find((i) => i.area === 'responsible_person')!;

    const weak = applyDeclarations(items, [
      { key: conc.key, reason: 'typo' },
      { key: rp.key, reason: 'short' },
    ]);
    expect(weak.every((i) => i.classification === 'material_change')).toBe(true);

    const unconfirmed = applyDeclarations(items, [{ key: conc.key, reason: 'Decimal point in the wrong place' }]);
    expect(unconfirmed.find((i) => i.key === conc.key)!.classification).toBe('material_change');

    const ok = applyDeclarations(items, [
      { key: conc.key, reason: 'Decimal point in the wrong place', confirmed: true },
      { key: rp.key, reason: 'Company name was typed wrongly' },
    ]);
    expect(ok.map((i) => i.classification)).toEqual(['declared_correction', 'declared_correction']);
    expect(toDbItems(ok)[0]).not.toHaveProperty('explanation');
  });

  it('item keys are stable and depend on path and values', () => {
    const b = base();
    b.product.category = 'Body lotion';
    const k1 = diffMaterial(materialState(base()), materialState(b))[0].key;
    const k2 = diffMaterial(materialState(base()), materialState(b))[0].key;
    expect(k1).toBe(k2);
    b.product.category = 'Hand cream';
    expect(diffMaterial(materialState(base()), materialState(b))[0].key).not.toBe(k1);
  });
});
