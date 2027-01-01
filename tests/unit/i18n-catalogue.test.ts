import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LOCALES } from '@/lib/i18n/locales';
import {
  checkCatalogue,
  extractFromSource,
  extractProject,
  generatedFiles,
  readMessages,
} from '../../scripts/i18n-extract.mjs';

const keysOf = (code: string) => extractFromSource(code).keys.map((k: { key: string }) => k.key);

describe('extraction', () => {
  it('reads literal calls, both sides of a choice, and plurals', () => {
    expect(keysOf(`t('Save'); t(\`Cancel\`); t(a ? 'Yes' : 'No'); t('Long ' + 'text');`)).toEqual([
      'Save',
      'Cancel',
      'Yes',
      'No',
      'Long text',
    ]);
    expect(extractFromSource(`t.n(n, '{count} item', '{count} items')`).keys).toEqual([
      { key: '{count} items', one: '{count} item' },
    ]);
  });

  it('reads marked constants wherever the formatter puts the marker, without codes and links', () => {
    for (const code of [
      `const A: X[] = [ /* i18n */\n { label: 'Overview', href: '/dashboard', icon: 'home' }];`,
      `const A: X[] = [\n /* i18n */\n { label: 'Overview', href: '/dashboard', icon: 'home' }];`,
      `const A = /* i18n */ [{ label: 'Overview', href: '/dashboard', icon: 'home' }];`,
    ])
      expect(keysOf(code)).toEqual(['Overview']);
    expect(keysOf(`const L = { /* i18n */\n draft: 'Draft', 'in-review': 'In review' } as const;`)).toEqual([
      'Draft',
      'In review',
    ]);
    expect(keysOf(`const L = ['One', 'Two'] as const; /* i18n */\nconst M = ['Three'];`)).toEqual(['One', 'Two']);
  });

  it('reads every entry of a marked list, also when the marker stands inside it', () => {
    for (const list of ['[ /* i18n */', '/* i18n */ ['])
      expect(keysOf(`const STEPS = ${list} { step: 1, title: 'One' }, { step: 2, title: 'Two' }];`)).toEqual([
        'One',
        'Two',
      ]);
    expect(keysOf(`const SOURCES = [ /* i18n */ ['lab', 'Laboratory'], ['own', 'My business']];`)).toEqual([
      'Laboratory',
      'My business',
    ]);
  });

  it('reads the text beside a value it cannot read', () => {
    const r = extractFromSource(`t(LABEL[x] ?? 'Other')`);
    expect(r.keys).toEqual([{ key: 'Other' }]);
    expect(r.unresolved).toMatchObject([{ constant: 'LABEL' }]);
  });

  it('reports calls it cannot read and text outside t()', () => {
    const r = extractFromSource(`const x = <p title="Close it">Hello {t(name)} <b>{t('Done')}</b> PIF</p>;`);
    expect(r.unresolved).toMatchObject([{ at: 'file.tsx:1', code: 't(name)' }]);
    expect(r.untranslated.map((u: { text: string }) => u.text)).toEqual(['title="Close it"', 'Hello']);
  });
});

describe('catalogue check', () => {
  const keys = [
    { key: 'Updated {date}', plural: false, client: false },
    { key: '{count} files', one: '{count} file', plural: true, client: false },
  ];

  it('accepts a complete catalogue, and reports missing and unused keys without an error', () => {
    const files = { one: 'Ein Dokument', other: '{count} Dokumente' };
    expect(checkCatalogue('de', { 'Updated {date}': 'Stand {date}', '{count} files': files }, keys)).toEqual({
      errors: [],
      missing: [],
      unused: [],
    });
    expect(checkCatalogue('de', { Old: 'Alt' }, keys)).toEqual({
      errors: [],
      missing: ['Updated {date}', '{count} files'],
      unused: ['Old'],
    });
  });

  it('finds wrong placeholders and plural forms', () => {
    const errors = (locale: string, messages: object) => checkCatalogue(locale, messages, keys).errors.join('\n');
    expect(errors('de', { 'Updated {date}': 'Stand {datum}' })).toContain('{date}, {datum}');
    expect(errors('de', { 'Updated {date}': ' ' })).toContain('empty text');
    expect(errors('de', { '{count} files': '{count} Dokumente' })).toContain('needs plural forms');
    expect(errors('pl', { '{count} files': { one: '1 plik', other: '{count} pliku' } })).toMatch(/"few"[^]*"many"/);
    // In Croatian "one" is also used for 21, so the number may not be written as a word.
    const hr = { one: 'Jedan dokument', few: '{count} dokumenta', other: '{count} dokumenata' };
    expect(errors('hr', { '{count} files': hr })).toContain('(one): placeholders differ: {count}');
  });
});

describe('the catalogues in the repository', () => {
  const project = extractProject();
  const messages = readMessages();

  it('has one file for every language except English', () => {
    expect(Object.keys(messages)).toEqual(LOCALES.filter((l) => l !== 'en').sort());
  });

  // Missing translations fall back to English; `node scripts/i18n-extract.mjs --check` lists them.
  it.each(Object.keys(messages))('%s has correct placeholders and plural forms', (locale) => {
    expect(checkCatalogue(locale, messages[locale], project.keys).errors).toEqual([]);
  });

  // If this fails: node scripts/i18n-extract.mjs
  it('has up-to-date key files, so the browser receives every string it needs', () => {
    for (const [file, content] of Object.entries(generatedFiles(project)))
      expect(fs.readFileSync(file, 'utf8') === content, `${file} is out of date`).toBe(true);
  });
});
