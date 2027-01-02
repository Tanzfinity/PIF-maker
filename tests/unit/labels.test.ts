/** Label maker, stage 1: ingredient order, checklist, markup. The PDF: integration/pdf/label.test.ts. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CHECK_TEXT,
  checkLabel,
  detailsSchema,
  figureHeight,
  formulaMark,
  ingredientList,
  labelName,
  type LabelInput,
} from '@/lib/labels/label';
import { labelMark, labelState } from '@/lib/labels/finish';
import { renderLabel, type LabelSize } from '@/lib/labels/template';
import { completeLabel } from '../fixtures/labels';

const row = (inci_name: string, concentration_value: number | string | null, concentration_unit = '%') => ({
  inci_name,
  concentration_value,
  concentration_unit,
});

describe('ingredient list', () => {
  it('orders by weight across units, allergens after ingredients, colourants last', () => {
    const l = ingredientList(
      [
        row('CI 77891', 5),
        row('Tocopherol', '5000', 'ppm'),
        row('Glycerin', 3, '% w/w'),
        row('Aqua', 80),
        row('Fragrance', 0.6),
        row('Citric Acid', 200, 'mg/kg'),
      ],
      'Limonene, linalool; LIMONENE\nCitral.',
    );
    expect(l.items).toEqual([
      'Aqua', 'Glycerin', 'Parfum', 'Tocopherol', 'Citric Acid', 'Limonene', 'linalool', 'Citral', 'CI 77891',
    ]); // prettier-ignore
    expect(l).toMatchObject({ unknown: [], mixtures: [], byVolume: false, hasFragrance: true });
  });

  it('adds up the same ingredient in two rows, keeps equal amounts in formula order', () => {
    const l = ingredientList([row('Glycerin', 2), row('Aqua', 3), row('GLYCERIN ', 2), row('Squalane', 3)], '');
    expect(l.items).toEqual(['Glycerin', 'Aqua', 'Squalane']);
  });

  it('reports what it cannot order and never guesses', () => {
    const l = ingredientList(
      [row('Aqua', null), row('Mica', 0), row('Glycerin, Aqua', 2), row('1,2-Hexanediol', 1, '% v/v')],
      '',
    );
    expect(l.unknown).toEqual(['Aqua', 'Mica']);
    expect(l.mixtures).toEqual(['Glycerin, Aqua']);
    expect(l.byVolume).toBe(true);
    expect(l.items.slice(-2)).toEqual(['Aqua', 'Mica']);
    const two = [row('Alcohol', 51, '% v/v'), row('Aqua', 49, '% v/v')];
    expect(ingredientList(two, '').byVolume).toBe(true);
    // One row without an amount makes the sum unknown.
    expect(ingredientList([row('Aqua', 5), row('Aqua', null)], '').unknown).toEqual(['Aqua']);
  });

  it('recognises a blend written in one row, but not a name with a slash or a comma between digits', () => {
    const mixtures = (s: string) => ingredientList([row(s, 1)], '').mixtures.length;
    for (const s of ['Cetearyl Alcohol (and) Ceteareth-20', 'Glycerin,Aqua', 'Aqua & Glycerin', 'Aqua + Mica', 'A; B'])
      expect(mixtures(s), s).toBe(1);
    for (const s of [
      '1,2-Hexanediol',
      'PEG/PPG-18/18 Dimethicone',
      'Aqua (Water)',
      'Parfum/Fragrance',
      'Candelilla Cera',
    ])
      expect(mixtures(s), s).toBe(0);
  });

  it('places a limit or range below 1%, and asks for the amount of a wider one', () => {
    const typed = (name: string, concentration_original: string) => ({ ...row(name, null), concentration_original });
    const l = ingredientList(
      [
        typed('Tocopherol', '<0.5 %'),
        row('Aqua', 90),
        row('Citric Acid', 1.5),
        typed('Mica', '1-2 %'),
        typed('Silica', '0,1-0,6 %'),
      ],
      '',
    );
    expect(l.items).toEqual(['Aqua', 'Citric Acid', 'Silica', 'Tocopherol', 'Mica']);
    expect(l.unknown).toEqual(['Mica']);
    expect(ingredientList([typed('Silica', '<0.6 %'), typed('Silica', '<0.6 %')], '').unknown).toEqual(['Silica']);
    expect(ingredientList([typed('A', '<1 %'), typed('B', '≤1 %'), typed('C', 'trace')], '').unknown).toEqual([
      'B',
      'C',
    ]);
  });

  it('does not list an allergen twice when the formula has it', () => {
    expect(ingredientList([row('Limonene', 1)], 'limonene,Geraniol').items).toEqual(['Limonene', 'Geraniol']);
  });

  it('names perfume and flavour as the regulation does, and nothing else', () => {
    for (const s of ['Perfume', 'Parfum (Fragrance)', 'Parfum/Fragrance', 'Fragrance Oil'])
      expect(labelName(s)).toBe('Parfum');
    expect(labelName('Flavour')).toBe('Aroma');
    expect(labelName('Oil')).toBe('Oil');
    expect(labelName('Fragrance-free base')).toBe('Fragrance-free base');
  });
});

it('figure heights follow the packaged goods bands', () => {
  expect([[50, 'ml'], [50.1, 'g'], [200, 'ml'], [201, 'ml'], [1, 'l'], [1.1, 'kg']].map(([v, u]) => figureHeight(v as number, u as string)))
    .toEqual([2, 3, 3, 4, 4, 6]); // prettier-ignore
});

describe('checklist', () => {
  const open = (l: Parameters<typeof checkLabel>[0]) =>
    checkLabel(l)
      .filter((c) => !c.done)
      .map((c) => c.key);
  const withDetails = (d: object) => ({ ...completeLabel, details: { ...completeLabel.details, ...d } });

  it('is complete for the example and lists everything for an empty label', () => {
    expect(open(completeLabel)).toEqual([]);
    const empty = { brand: null, productName: 'X', person: null, formula: null, details: detailsSchema.parse({}) };
    expect(open(empty)).toHaveLength(9);
    for (const c of checkLabel(empty)) for (const n of c.notes) expect(CHECK_TEXT[n.text]).toBeTruthy();
  });

  it('needs the value, not only the choice', () => {
    expect(open(withDetails({ opened_months: null }))).toEqual(['durability']);
    expect(open(withDetails({ durability: 'best_before', best_before: '' }))).toEqual(['durability']);
    expect(open(withDetails({ batch: 'printed', batch_code: '' }))).toEqual(['batch']);
    expect(open(withDetails({ content_value: null }))).toEqual(['content']);
    expect(open(withDetails({ content_unit: 'not_needed', content_value: null }))).toEqual([]);
    for (const origin_country of ['', 'EU', 'the European Union'])
      expect(open(withDetails({ origin: 'imported', origin_country }))).toEqual(['origin']);
    expect(open({ ...completeLabel, person: { name: 'A', address: ' ', country: 'GB' } })).toEqual(['person']);
  });

  it('keeps the ingredient item open until every amount is known, and warns about an address abroad', () => {
    const check = (formula: ReturnType<typeof row>[]) =>
      open({ ...completeLabel, formula, details: { ...completeLabel.details, confirmed_for: formulaMark(formula) } });
    expect(check([row('Aqua', null)])).toEqual(['ingredients']);
    expect(check([row('Aqua', 50), row('Alcohol', 50, '% v/v')])).toEqual(['ingredients']);
    for (const p of [{ country: 'US' }, { archived: true }])
      expect(open({ ...completeLabel, person: { ...completeLabel.person!, ...p } })).toEqual(['person']);
    const abroad = checkLabel({ ...completeLabel, person: { ...completeLabel.person!, country: 'FR' } });
    expect(abroad[0]).toMatchObject({ key: 'person', done: true, notes: [{ text: 'person_abroad' }] });
  });

  it('asks again for both confirmations when an ingredient or amount changed', () => {
    const changed = { ...completeLabel, formula: [...completeLabel.formula!, row('Lavandula Angustifolia Oil', 0.2)] };
    expect(open(changed)).toEqual(['allergens', 'safety']);
    expect(checkLabel(changed)[2].notes).toEqual([{ text: 'formula_changed' }]);
    // The database gives amounts as text: the same formula stays the same.
    expect(formulaMark([row('Aqua', '70.000000')])).toBe(formulaMark([row('AQUA', 70)]));
  });

  it('refuses a passed month, and an amount next to "not needed"', () => {
    const label = withDetails({ durability: 'best_before', best_before: '2028-11' });
    const state = (day: string) => checkLabel(label, new Date(day)).find((c) => c.key === 'durability');
    expect(state('2028-11-30')).toMatchObject({ done: true });
    expect(state('2028-12-01')).toMatchObject({ done: false, notes: [{ text: 'durability_past' }] });
    expect(open(withDetails({ content_unit: 'not_needed' }))).toEqual(['content']);
  });

  it('reads unreadable stored values as not filled in', () => {
    const d = detailsSchema.parse({
      content_value: 'abc',
      content_unit: 'stone',
      best_before: '2028-13',
      opened_months: 1.5,
      safety_checked: 'yes',
    });
    expect(d).toMatchObject({
      content_value: null,
      content_unit: '',
      best_before: '',
      opened_months: null,
      safety_checked: false,
    });
  });

  it('never says that a label is compliant, approved or safe', () => {
    expect(Object.values(CHECK_TEXT).join(' ')).not.toMatch(/complian|approved|certif|is safe|legal/i);
  });
});

describe('markup', () => {
  const size = { shape: 'rectangle', width: 70, height: 50 } as const;
  it('escapes customer text everywhere', () => {
    const x = '<img src=x onerror=alert(1)>"\'';
    const html = renderLabel(
      {
        brand: x,
        productName: x,
        person: { name: x, address: x, country: 'GB' },
        formula: [row(x, 1)],
        details: {
          ...completeLabel.details,
          function_text: x,
          directions: x,
          warnings: x,
          allergens: x,
          origin: 'imported',
          origin_country: x,
          batch: 'printed',
          batch_code: x,
        },
      },
      size,
      true,
    );
    expect(html).not.toContain('<img');
    expect(html.match(/&lt;img/g)!.length).toBeGreaterThanOrEqual(10);
  });

  it('marks every label as a draft until it is complete and finished', () => {
    expect(renderLabel(completeLabel, size, true)).not.toContain('DRAFT');
    expect(renderLabel(completeLabel, size, false)).toContain('DRAFT');
    expect(renderLabel({ ...completeLabel, person: null }, size, true)).toContain('DRAFT');
  });

  it('a finished label is a draft again after any change to what it shows', () => {
    const mark = labelMark(completeLabel, size);
    expect(labelState(completeLabel, size, null)).toBe('ready');
    expect(labelState(completeLabel, size, mark)).toBe('finished');
    expect(labelState({ ...completeLabel, person: null }, size, null)).toBe('open');
    const { details, person, formula } = completeLabel;
    const changed: [LabelInput, LabelSize][] = [
      [{ ...completeLabel, productName: 'Other' }, size],
      [{ ...completeLabel, brand: null }, size],
      [{ ...completeLabel, person: { ...person!, address: '2 Example Street, Exampleton EX1 2AB' } }, size],
      [{ ...completeLabel, formula: formula!.slice(1) }, size],
      [{ ...completeLabel, formula: formula!.map((i) => ({ ...i, inci_name: i.inci_name!.toUpperCase() })) }, size],
      [{ ...completeLabel, details: { ...details, warnings: 'Keep away from eyes.' } }, size],
      [completeLabel, { ...size, width: 71 }],
    ];
    for (const [l, s] of changed) expect(labelState(l, s, mark)).toBe('changed');
    // Only time passed: a draft, but nothing was changed.
    const old: LabelInput = {
      ...completeLabel,
      details: { ...details, durability: 'best_before', best_before: '2020-01' },
    };
    expect(labelState(old, size, labelMark(old, size))).toBe('open');
    // The order in which the database returns the entries does not matter.
    const turned = Object.fromEntries(Object.entries(details).reverse()) as typeof details;
    expect(labelMark({ ...completeLabel, details: turned }, size)).toBe(mark);
  });

  it('leaves the ingredient list out only when asked', () => {
    expect(renderLabel(completeLabel, size, true)).toContain('<b>Ingredients:</b> Aqua, ');
    const html = renderLabel(
      { ...completeLabel, details: { ...completeLabel.details, ingredients_elsewhere: true } },
      size,
      true,
    );
    expect(html).not.toContain('Ingredients:');
  });
});

it('migration 3990 only adds the label table, closed to anonymous users, without server writes', () => {
  const sql = readFileSync('supabase/migrations/20270102003990_product_labels.sql', 'utf8').replace(/--[^\n]*/g, '');
  const altered = [...sql.matchAll(/\b(?:alter|create) table (\S+)/g)].map((m) => m[1]);
  expect(new Set(altered)).toEqual(new Set(['public.product_labels']));
  expect(sql).not.toMatch(/\b(drop|truncate)\b|update public|delete from|security definer/i);
  expect(
    [...sql.matchAll(/grant ([\s\S]+?) on [\s\S]+? to (\w+);/g)]
      .filter((m) => m[2] === 'service_role')
      .map((m) => m[1]),
  ).toEqual(['select']);
});
