/**
 * components/pif/messages.ts: each message that lib/ builds for the PIF pages must be found by a
 * template, or people who use another language would see English. The wording comes from lib/ itself,
 * so a message that changes there without its template fails here.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { changeText } from '@/components/pif/change-text';
import { message, placeName, TEMPLATES, translated } from '@/components/pif/messages';
import { stepNotes } from '@/components/pif/step-notes';
import { createT } from '@/lib/i18n/translate';
import { attemptText, copyText, GENERATION_TEXT, PLAN_TEXT, type VersionView } from '@/lib/pif/generation-status';
import type { Rule, RuleResult } from '@/lib/regulatory/completeness/v1';
import { applyDeclarations, diffMaterial, type MaterialState } from '@/lib/regulatory/materiality/v1';
import { notificationCheck } from '@/lib/regulatory/notification';
import { unsupportedCharacters, unsupportedMessage } from '@/lib/validation/writing-systems';

const en = createT('en', {});
/** A catalogue that puts every known template in brackets: text outside brackets was not translated. */
const de = createT('de', Object.fromEntries(TEMPLATES.map((k) => [k, `[${k}]`])));

function untranslated(text: string): string {
  let rest = message(de, text);
  while (/\[[^[\]]*\]/.test(rest)) rest = rest.replace(/\[[^[\]]*\]/g, '');
  return rest.trim();
}

/** Rule guidance as the migrations write it: the text after each rule's parameters. */
const migrations = join(process.cwd(), 'supabase/migrations');
const guidance = [
  ...new Set(
    readdirSync(migrations)
      .map((f) => readFileSync(join(migrations, f), 'utf8'))
      .filter((sql) => /insert into public\.regulatory_rules/.test(sql))
      .flatMap((sql) =>
        [...sql.matchAll(/'\{[^']*\}'(?:::jsonb)?,\s*'((?:[^']|'')+\.)'/g)].map((m) => m[1].replace(/''/g, "'")),
      ),
  ),
];

const states: VersionView['state'][] = [
  'running',
  'completed',
  'cancelled',
  'integrity',
  'document_changed',
  'technical',
  'unknown',
];
const files: VersionView['file'][] = ['available', 'unavailable', 'unknown'];
const credits: VersionView['credit'][] = ['none', 'plan', 'returned', 'not_returned', 'unknown'];
const built: string[] = [
  ...states.flatMap((state) =>
    files.flatMap((file) => credits.map((credit) => attemptText({ label: '1.0', state, file, credit }))),
  ),
  ...(['running', 'failed', 'failed_document'] as const).flatMap((copy) =>
    files.map((file) => copyText({ label: '1.0', copy, file })),
  ),
  // While the product plans are switched on.
  ...states.flatMap((state) =>
    credits.map((credit) => attemptText({ label: '1.0', state, file: 'available', credit, byPlan: true })),
  ),
  ...(['running', 'failed', 'failed_document'] as const).map((copy) =>
    copyText({ label: '1.0', copy, file: 'available', byPlan: true }),
  ),
  PLAN_TEXT.alreadyGenerated('1.0'),
  PLAN_TEXT.retry('1.0'),
  GENERATION_TEXT.long('1.0'),
  GENERATION_TEXT.followed('1.0'),
  GENERATION_TEXT.alreadyGenerated('1.0'),
  GENERATION_TEXT.retryCredit('1.0'),
  GENERATION_TEXT.retryFree('1.0'),
  GENERATION_TEXT.withheld(['a b.pdf']),
  GENERATION_TEXT.withheld(['a b.pdf', 'c. d.pdf']),
  ...(['GB', 'NI', 'EU'] as const).flatMap((market) => {
    const expected = market === 'GB' ? ('SCPN' as const) : ('CPNP' as const);
    return (['none', 'unconfirmed', 'conflict'] as const).map((status) => {
      const r = notificationCheck(market, { status, expected, reference: null, system: null });
      return r.message ?? '';
    });
  }),
  unsupportedMessage('Product name', unsupportedCharacters('字')),
  unsupportedMessage('Product name', unsupportedCharacters('字都')),
  'The Responsible Person is missing: name, address.',
].filter(Boolean);

describe('guidance of the regulatory rules', () => {
  it('is found in the migrations', () => expect(guidance.length).toBeGreaterThanOrEqual(18));
  it.each(guidance)('has a template: %s', (text) => expect(untranslated(text)).toBe(''));
});

describe('messages built in lib/', () => {
  it.each(built)('has a template: %s', (text) => {
    expect(untranslated(text)).toBe('');
    expect(message(en, text)).toBe(text);
    // Nothing is lost or reordered: without the brackets it is the same text.
    expect(message(de, text).replace(/[[\]]/g, '')).toBe(text);
  });

  it('keeps an unknown text and customer text as they are', () => {
    expect(message(de, 'A sentence nobody wrote a template for.')).toBe('A sentence nobody wrote a template for.');
    expect(message(de, 'Version 1.0 is being generated. Something new.')).toBe(
      '[Version 1.0 is being generated.] Something new.',
    );
  });

  it('translates the reason inside an unconfirmed save', () => {
    const t = createT('de', {
      'We could not confirm that your last change was saved. {reason} Your text is still here.': 'X {reason} Y',
      'Something went wrong. Please try again.': 'Z',
    });
    const text =
      'We could not confirm that your last change was saved. Something went wrong. Please try again. Your text is still here.';
    expect(message(t, text)).toBe('X Z Y');
  });

  it('translates places but not the file name in them', () => {
    const t = createT('de', {
      'Step {number}, {step}': 'Schritt {number}, {step}',
      'Step {number}, documents ({file})': 'Schritt {number}, Dokumente ({file})',
      Manufacturing: 'Herstellung',
    });
    expect(placeName(t, 'Step 4, Manufacturing')).toBe('Schritt 4, Herstellung');
    expect(placeName(t, 'Step 4, documents (Manufacturing)')).toBe('Schritt 4, Dokumente (Manufacturing)');
  });

  it('changes only the error of an action result', () => {
    expect(translated(en, undefined)).toBeUndefined();
    expect(translated(en, { error: 'x' })).toEqual({ error: 'x' });
    expect(translated(de, { download: 'https://example.test/a' } as { error?: string })).toEqual({
      download: 'https://example.test/a',
    });
  });
});

describe('changes since the last version', () => {
  const ingredient = (inciAsEntered: string, concentration: string) => ({ inciAsEntered, concentration, unit: '%' });
  const base: MaterialState = {
    market: 'GB',
    product: { name: 'Night Balm', type: 'leave-on', category: 'balm', intendedPurpose: 'face' },
    manufacturer: { name: 'Maker Ltd', site: 'Exampleton' },
    responsiblePerson: { name: 'Person Ltd', country: 'GB' },
    ingredients: { AQUA: ingredient('AQUA', '70'), 'CERA ALBA': ingredient('CERA ALBA', '5') },
    claimCategories: ['moisturising'],
  };
  const current: MaterialState = {
    market: 'EU',
    product: { name: 'Different Cream', type: 'rinse-off', category: '', intendedPurpose: 'hands' },
    manufacturer: { name: 'Another Company', site: 'Elsewhere' },
    responsiblePerson: { name: 'Somebody Else GmbH', country: 'DE' },
    ingredients: { AQUA: ingredient('AQUA', '60'), GLYCERIN: ingredient('GLYCERIN', '5') },
    claimCategories: ['natural_organic'],
  };
  const items = diffMaterial(base, current);

  it('are sentences without internal field names', () => {
    const texts = items.map((i) => changeText(en, i));
    expect(texts).toContain('Product name changed from “Night Balm” to “Different Cream”.');
    expect(texts).toContain('Category changed from “balm” to “nothing entered”.');
    expect(texts).toContain('Claim category added: Natural or organic.');
    expect(texts).toContain('Claim category removed: Moisturising or hydrating.');
    for (const text of texts) expect(text).not.toMatch(/Material change:|product\.|responsiblePerson|claims\[|_/);
  });

  it('name a declared correction with the reason as it was typed', () => {
    const name = items.find((i) => i.path === 'product.name')!;
    const [declared] = applyDeclarations([name], [{ key: name.key, reason: 'Typed wrongly at first' }]);
    expect(changeText(en, declared)).toBe(declared.explanation);
    expect(changeText(de, declared)).toContain('Typed wrongly at first');
  });
});

describe('open items of a step', () => {
  const rule = (code: string, rule_type: Rule['rule_type'], params: Rule['params']): Rule => ({
    code,
    section: 'business',
    severity: 'blocking',
    rule_type,
    params,
    guidance_md: null,
  });
  const result = (code: string, more: Partial<RuleResult> = {}): RuleResult => ({
    code,
    section: 'business',
    severity: 'blocking',
    outcome: 'fail',
    message: `${code} message`,
    ...more,
  });
  const rules = [
    rule('B.FIELD', 'field_present', { path: 'manufacturer_name' }),
    rule('B.DOC', 'document_present', { kind: 'gmp' }),
    rule('B.RP', 'custom', { check: 'responsible_person_complete' }),
    rule('B.NEW', 'custom', { check: 'something_new' }),
  ];

  it('stand at the field or document they ask for; an unknown check is never dropped', () => {
    expect(
      stepNotes(
        rules,
        [result('B.FIELD'), result('B.DOC', { severity: 'warning' }), result('B.RP'), result('B.NEW')],
        'business',
      ),
    ).toEqual({
      manufacturer_name: [{ message: 'B.FIELD message', required: true }],
      gmp: [{ message: 'B.DOC message', required: false }],
      responsible_person_id: [{ message: 'B.RP message', required: true }],
      '': [{ message: 'B.NEW message', required: true }],
    });
  });

  it('leave out present, optional and not applicable items and other steps', () => {
    const rest = [
      result('B.FIELD', { outcome: 'pass' }),
      result('B.DOC', { severity: 'info' }),
      result('B.RP', { outcome: 'not_applicable' }),
      result('B.NEW', { section: 'product' }),
    ];
    expect(stepNotes(rules, rest, 'business')).toEqual({});
  });
});
