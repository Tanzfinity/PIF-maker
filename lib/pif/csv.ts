/**
 * Minimal CSV parsing for ingredient import (RFC 4180 quoting). Runs in the browser; the server
 * validates every row again. Values are kept exactly as typed in concentration_original.
 */
import { truncateGraphemes } from '@/lib/text/graphemes';
import { findUnsupportedField } from '@/lib/validation/writing-systems';
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',' || c === ';' || c === '\t') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((v) => v.trim() !== ''));
}

export type ImportedIngredient = {
  inci_name: string | null;
  trade_name: string | null;
  cas_no: string | null;
  concentration_value: number | null;
  concentration_unit: '%';
  concentration_original: string | null;
  function: string | null;
  supplier_name: string | null;
};

type TextColumn = 'inci_name' | 'trade_name' | 'cas_no' | 'function' | 'supplier_name';
const HEADERS: Record<string, TextColumn | 'concentration'> = {
  inci: 'inci_name',
  'inci name': 'inci_name',
  inci_name: 'inci_name',
  'trade name': 'trade_name',
  trade_name: 'trade_name',
  cas: 'cas_no',
  'cas no': 'cas_no',
  cas_no: 'cas_no',
  'cas number': 'cas_no',
  concentration: 'concentration',
  '%': 'concentration',
  'concentration %': 'concentration',
  function: 'function',
  supplier: 'supplier_name',
  supplier_name: 'supplier_name',
};

/** A plain number with an optional % sign, or null (anything else is kept only as typed). */
export function parsePercent(raw: string): number | null {
  const m = /^\s*(\d{1,3}(?:[.,]\d+)?)\s*%?\s*$/.exec(raw);
  if (!m) return null;
  const n = Number(m[1].replace(',', '.'));
  return n >= 0 && n <= 100 ? n : null;
}

export function importIngredients(text: string): { rows: ImportedIngredient[]; error?: string } {
  const [header, ...data] = parseCsv(text);
  if (!header) return { rows: [], error: 'The file is empty.' };
  const cols = header.map((h) => HEADERS[h.trim().toLowerCase()]);
  if (!cols.includes('inci_name')) return { rows: [], error: 'Add a header row with an "INCI name" column.' };
  if (data.length > 300) return { rows: [], error: 'A formulation can have at most 300 ingredients.' };
  const rows = data.map((r) => {
    const out: ImportedIngredient = {
      inci_name: null,
      trade_name: null,
      cas_no: null,
      concentration_value: null,
      concentration_unit: '%',
      concentration_original: null,
      function: null,
      supplier_name: null,
    };
    cols.forEach((c, i) => {
      const v = truncateGraphemes((r[i] ?? '').trim(), 300, '') || null;
      if (!c || v === null) return;
      if (c === 'concentration') {
        out.concentration_original = truncateGraphemes(v, 100, '');
        out.concentration_value = parsePercent(v);
      } else out[c] = v;
    });
    return out;
  });
  // D44: imported text is checked like typed text; the first problem is reported by row and column.
  for (const [n, row] of rows.entries()) {
    const bad = findUnsupportedField(row, (k) => `Row ${n + 2}, ${CSV_LABEL[k] ?? k}`);
    if (bad) return { rows: [], error: bad.message };
  }
  return { rows };
}

const CSV_LABEL: Record<string, string> = {
  inci_name: 'INCI name',
  trade_name: 'trade name',
  cas_no: 'CAS number',
  concentration_original: 'concentration',
  function: 'function',
  supplier_name: 'supplier',
};
