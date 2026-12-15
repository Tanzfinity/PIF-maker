/**
 * D39 (approved): recognised quantified concentrations count as supplied for the presence check;
 * empty values and unquantified text do not. Presence only, never a safety assessment; the stored
 * value is never changed and no number is derived from a limit or a range.
 */
import { describe, expect, it } from 'vitest';
import { classifyConcentration } from '@/lib/regulatory/concentration';
import { evaluate, type CompletenessInput } from '@/lib/regulatory/completeness/v1';

describe('D39 concentration grammar', () => {
  it.each([
    // exact numeric values, with and without units, decimal point and comma
    ['0.5', '%', 'exact'],
    ['0.5 %', '%', 'exact'],
    ['0.5%', '%', 'exact'],
    ['4,5', '% w/w', 'exact'],
    ['4,5 % w/w', '% w/w', 'exact'],
    ['4,5 %W/W', '% w/w', 'exact'],
    ['2 % v/v', '% v/v', 'exact'],
    ['120 ppm', 'ppm', 'exact'],
    ['120 PPM', 'ppm', 'exact'],
    ['15 mg/kg', 'mg/kg', 'exact'],
    ['0,125 %', '%', 'exact'],
    ['100 %', '%', 'exact'],
    ['0', '%', 'exact'],
    // "%" typed, a "% w/w" unit recorded: compatible
    ['3 %', '% w/w', 'exact'],
    // less-than and less-than-or-equal
    ['<0.03 %', '%', 'limit'],
    ['<0.03', '%', 'limit'],
    ['< 0,03 %', '%', 'limit'],
    ['≤0.03 %', '%', 'limit'],
    ['≤ 0,1 % w/w', '% w/w', 'limit'],
    ['<=0.03 %', '%', 'limit'],
    ['<10 ppm', 'ppm', 'limit'],
    // ranges
    ['1-2 %', '%', 'range'],
    ['1 - 2 %', '%', 'range'],
    ['0,5–1,0 % w/w', '% w/w', 'range'],
    ['1 to 2 %', '%', 'range'],
    ['1 % - 2 %', '%', 'range'],
    ['10-50 ppm', 'ppm', 'range'],
  ] as const)('accepts %j (unit %s) as a %s concentration', (text, unit, kind) => {
    expect(classifyConcentration(text, unit)).toEqual({ supplied: true, kind });
  });

  it.each([
    ['trace', '%'],
    ['traces', '%'],
    ['low', '%'],
    ['as required', '%'],
    ['q.s.', '%'],
    ['q.s. to 100 %', '%'],
    ['ad 100', '%'],
    ['>0.1 %', '%'],
    ['≥ 1 %', '%'],
    ['approx. 2 %', '%'],
    ['~2 %', '%'],
    ['ca 2 %', '%'],
    ['-1 %', '%'],
    ['+1 %', '%'],
    ['1e-3 %', '%'],
    ['0.5 % or 1 %', '%'],
    ['0.5; 1', '%'],
    ['1.2.3', '%'],
    ['0.5 g', '%'],
    ['5 % m/m', '%'],
  ] as const)('rejects unquantified or unsupported text %j', (text, unit) => {
    expect(classifyConcentration(text, unit)).toEqual({ supplied: false, reason: 'unquantified' });
  });

  it.each([
    // a comma followed by three digits could be a thousands separator
    ['1,000 ppm', 'ppm'],
    ['<1,000 ppm', 'ppm'],
    ['2,500-3,000 ppm', 'ppm'],
    // the typed unit contradicts the recorded unit
    ['120 ppm', '%'],
    ['0.5 %', 'ppm'],
    ['<10 mg/kg', 'ppm'],
    // no usable unit at all
    ['0.5', null],
    ['<0.03', 'kg'],
    // a unit on the low end of a range only, or two different units
    ['1 % - 2', '%'],
    ['1 % - 2 ppm', '%'],
  ] as const)('flags ambiguous input %j (unit %s)', (text, unit) => {
    expect(classifyConcentration(text, unit)).toEqual({ supplied: false, reason: 'ambiguous' });
  });

  it.each([
    ['120 %', '%'],
    ['<0 %', '%'],
    ['≤0', '%'],
    ['2-1 %', '%'],
    ['1-1 %', '%'],
    ['50-150 %', '%'],
    ['2000000 ppm', 'ppm'],
    // the recorded unit defaults to "%", so a bare ppm figure is out of range rather than accepted
    ['120', '%'],
  ] as const)('rejects recognised but impossible values %j', (text, unit) => {
    expect(classifyConcentration(text, unit)).toEqual({ supplied: false, reason: 'invalid' });
  });

  it.each(['', '   ', null, undefined])('treats %j as missing', (text) => {
    expect(classifyConcentration(text, '%')).toEqual({ supplied: false, reason: 'empty' });
  });
});

describe('FORMULATION.CONCENTRATIONS with D39 (warning, presence only)', () => {
  const rule = {
    code: 'FORMULATION.CONCENTRATIONS',
    section: 'formulation',
    severity: 'warning' as const,
    rule_type: 'custom' as const,
    params: { check: 'ingredient_concentrations' },
    guidance_md: null,
  };
  type Ing = NonNullable<CompletenessInput['formulation']>['ingredients'][number];
  const run = (ingredients: Ing[]) => {
    const input: CompletenessInput = {
      sections: {},
      responsiblePerson: null,
      formulation: { ingredients },
      documents: [],
      cpsrStatus: 'missing',
      rules: [rule],
    };
    const before = JSON.stringify(input);
    const r = evaluate(input);
    // The input (the stored values) is never changed.
    expect(JSON.stringify(input)).toBe(before);
    return r;
  };
  const ing = (original: string | null, value: number | null = null, unit = '%'): Ing => ({
    inci_name: 'X',
    concentration_value: value,
    concentration_original: original,
    concentration_unit: unit,
  });

  it('counts numbers and recognised expressions as supplied', () => {
    const r = run([
      ing('70', 70),
      ing('<0.03 %'),
      ing('≤0,1 % w/w', null, '% w/w'),
      ing('1–2 %'),
      ing('120 ppm', null, 'ppm'),
    ]);
    expect(r.results[0].outcome).toBe('pass');
  });

  it('reports empty, unquantified, ambiguous and impossible values separately, without blocking', () => {
    const r = run([ing(null), ing(''), ing('trace'), ing('as required'), ing('1,000 ppm', null, 'ppm'), ing('120 %')]);
    expect(r.results[0]).toMatchObject({
      outcome: 'fail',
      severity: 'warning',
      message:
        '2 ingredients have no concentration; 2 ingredients have a concentration that is not a quantity (for example "trace"); 1 ingredient has a concentration that can be read in more than one way (unit or separator unclear); 1 ingredient has a concentration outside the possible range. Values are kept as entered.',
    });
    expect(r.blockingMissing).toEqual([]);
  });
});
