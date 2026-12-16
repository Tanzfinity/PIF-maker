import { describe, expect, it } from 'vitest';
import {
  findUnsupportedField,
  isAcceptedCodePoint,
  printableName,
  unsupportedCharacters,
  unsupportedMessage,
} from '@/lib/validation/writing-systems';
import { ACCEPTED_RANGES } from '@/lib/validation/writing-systems-data';
import { assertPifText } from '@/lib/validation/pif-text';
import { UnsupportedTextError } from '@/lib/documents/errors';
import { importIngredients } from '@/lib/pif/csv';
import { graphemes, truncateGraphemes } from '@/lib/text/graphemes';
import { downloadFilename, safeFilename } from '@/lib/storage/inspect';

const ok = (s: string) => expect(unsupportedCharacters(s)).toEqual([]);

describe('D44 accepted text (Latin, Greek, Cyrillic)', () => {
  it('accepts accented Latin from every EU/UK language', () => {
    ok('Crème brûlée, Ærøskøbing, Łódź, Kőszeg, Ștefan, Žilina, Ísafjörður, Straße, Čeština, Œuvre, ğüşıöç');
  });
  it('accepts Greek and Cyrillic, including Bulgarian and Ukrainian letters', () => {
    ok('Ελαιόλαδο, ΩΜΕΓΑ, Масло ши, Ёжик, Щавель, Ґанок, Їжак');
  });
  it('preserves combining marks, punctuation, symbols and scientific notation', () => {
    ok('é ä ñ'); // decomposed accents
    ok('µg/kg ≤ 0.5 % ± 0.1 °C × 10⁻³ H₂O CO₂ ‰ ℓ € £ “quoted” ‘x’ – — … • ® ™ © ½');
    ok('Tab\tand newline\nand CRLF\r\n and NBSP ');
  });
  it('accepts every code point in the generated table and nothing outside the scripts', () => {
    let n = 0;
    for (const [a, b] of ACCEPTED_RANGES) {
      for (let cp = a; cp <= b; cp++) {
        expect(isAcceptedCodePoint(cp)).toBe(true);
        n++;
      }
    }
    expect(n).toBe(2105);
    expect(isAcceptedCodePoint(0xfffd)).toBe(false);
  });
});

describe('D44 rejected text', () => {
  it.each([
    ['字', 'U+5B57'],
    ['ب', 'U+0628'],
    ['😀', 'U+1F600'],
    ['​', 'U+200B'],
    ['‮', 'U+202E'],
    ['\u0007', 'U+0007'],
    ['ก', 'U+0E01'],
  ])('rejects %j as %s', (ch, cp) => {
    const list = unsupportedCharacters(`Rose ${ch} cream`);
    expect(list).toEqual([{ char: ch, codePoint: cp }]);
  });
  it('names the field, shows the character and says nothing was saved', () => {
    const msg = unsupportedMessage('INCI name', unsupportedCharacters('Aqua 字'));
    expect(msg).toBe(
      'INCI name: contains a character that cannot be printed in a PIF: “字” (U+5B57). Version 1 supports Latin, Greek and Cyrillic text. Nothing was saved; please change the text.',
    );
    expect(unsupportedMessage('Name', unsupportedCharacters('a‮b'))).toContain('an invisible character (U+202E)');
  });
  it('lists distinct characters and summarises the rest', () => {
    const msg = unsupportedMessage('Claims', unsupportedCharacters('字字典型例😀'));
    expect(msg).toContain('characters');
    expect(msg).toContain('and 2 more');
  });
  it('reports the first offending field with its label', () => {
    const r = findUnsupportedField({ name: 'Rose', description: 'ok', claims: 'Vegan 🌱' });
    expect(r?.field).toBe('claims');
    expect(r?.message.startsWith('Claims:')).toBe(true);
    expect(findUnsupportedField({ name: 'Rose', n: 3, x: null })).toBeNull();
  });
  it('assertPifText throws a field-level error and never alters the value', () => {
    const fields = { manufacturer_name: 'Acme 株式会社' };
    expect(() => assertPifText(fields)).toThrow(UnsupportedTextError);
    try {
      assertPifText(fields, { manufacturer_name: 'Ingredient 2, Supplier' });
    } catch (e) {
      expect((e as UnsupportedTextError).userMessage.startsWith('Ingredient 2, Supplier:')).toBe(true);
    }
    expect(fields.manufacturer_name).toBe('Acme 株式会社');
    expect(() => assertPifText({ name: 'Масло ши — 2 %' })).not.toThrow();
  });
});

describe('D44 imported ingredient data', () => {
  it('rejects an imported row with the row and column, importing nothing', () => {
    const r = importIngredients('INCI name,Supplier\nAqua,Acme\nGlycerin,北京化工\n');
    expect(r.rows).toEqual([]);
    expect(r.error).toMatch(/^Row 3, supplier: contains characters that cannot be printed in a PIF: “北” \(U\+5317\)/);
  });
  it('keeps accented and Greek/Cyrillic imported text exactly', () => {
    const r = importIngredients('INCI name,Function,Concentration\nTocophérol,Антиоксидант,0.5 %\n');
    expect(r.error).toBeUndefined();
    expect(r.rows[0]).toMatchObject({
      inci_name: 'Tocophérol',
      function: 'Антиоксидант',
      concentration_original: '0.5 %',
    });
  });
});

describe('grapheme-safe text', () => {
  it('never splits a base letter from its combining mark or a surrogate pair', () => {
    expect(graphemes('éa')).toEqual(['é', 'a']);
    expect(truncateGraphemes('ab\u0301c', 2)).toBe('a…');
    expect(truncateGraphemes('ae\u0301b', 3)).toBe('ae\u0301b');
    expect(truncateGraphemes('ae\u0301bc', 3)).toBe('ae\u0301…');
    expect(truncateGraphemes('short', 10)).toBe('short');
    expect(truncateGraphemes('😀😀😀', 2, '')).toBe('😀😀');
  });
  it('shows unprintable legacy characters visibly in the PDF, never dropping them', () => {
    expect(printableName('CPSR 字.pdf')).toBe('CPSR [U+5B57].pdf');
    expect(printableName('a‮b')).toBe('a[U+202E]b');
    expect(printableName('Crème\tok')).toBe('Crème\tok');
  });
});

describe('N7 download filenames', () => {
  it('removes bidirectional and invisible controls', () => {
    expect(downloadFilename('invoice‮fdp.exe', 'application/pdf')).toBe('invoicefdp.exe.pdf');
    for (const c of ['‪', '‫', '‬', '‭', '⁦', '⁧', '⁨', '⁩', '‎', '‏', '؜', '​', '﻿']) {
      const n = downloadFilename(`CPSR${c}.pdf`, 'application/pdf');
      expect(n).toBe('CPSR.pdf');
    }
  });
  it('always ends with the extension of the verified content type', () => {
    expect(downloadFilename('report.exe', 'application/pdf')).toBe('report.exe.pdf');
    expect(downloadFilename('report.pdf.exe', 'application/pdf')).toBe('report.pdf.exe.pdf');
    expect(downloadFilename('report.PDF', 'application/pdf')).toBe('report.PDF');
    expect(downloadFilename('photo.jpeg', 'image/jpeg')).toBe('photo.jpeg');
    expect(downloadFilename('photo.png', 'image/jpeg')).toBe('photo.png.jpg');
    expect(downloadFilename('report.pdf. . .', 'application/pdf')).toBe('report.pdf');
    expect(downloadFilename('.pdf', 'application/pdf')).toBe('pdf.pdf');
    expect(downloadFilename('', 'application/zip')).toBe('document.zip');
    expect(downloadFilename('export.zip', 'application/zip')).toBe('export.zip');
  });
  it('keeps path-traversal and header-injection protections', () => {
    expect(downloadFilename('../../etc/passwd', 'text/csv')).toBe('_.._etc_passwd.csv');
    expect(downloadFilename('a"b\r\nX-Evil: 1.pdf', 'application/pdf')).toBe('a_b_X-Evil_ 1.pdf');
  });
  it('keeps the extension when a long name is shortened, without splitting characters', () => {
    const n = downloadFilename(`${'😀'.repeat(200)}.exe`, 'application/pdf');
    expect(n.endsWith('.pdf')).toBe(true);
    expect(n).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });
  it('preserves accented and Greek/Cyrillic names', () => {
    expect(downloadFilename('CPSR – Crème Ελιά Масло.pdf', 'application/pdf')).toBe('CPSR – Crème Ελιά Масло.pdf');
  });
  it('does not change archive entry names (safeFilename is unchanged)', () => {
    expect(safeFilename('invoice‮fdp.exe')).toBe('invoice‮fdp.exe');
  });
});

describe('D44 invisible characters', () => {
  it('rejects a soft hyphen (not in every embedded Inter face)', () => {
    expect(unsupportedCharacters('soft­hyphen')).toEqual([{ char: '­', codePoint: 'U+00AD' }]);
  });
});
