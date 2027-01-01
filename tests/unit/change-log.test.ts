import { describe, expect, it } from 'vitest';
import { createT } from '@/lib/i18n/translate';
import { describeActivity, describeChange, emptyNames, type Entry, type HistoryRow } from '@/lib/pif/change-log';
import { changeFilter, collect, historyHref, parseHistoryFilters, type Cursor } from '@/lib/pif/change-log-load';
import { findStatusAssertions } from '@/lib/regulatory/status';

const t = createT('en', {});
const AT = '2027-01-01T14:13:07.924675+00:00';
const names = {
  ...emptyNames(),
  products: new Map([['p1', 'Oat Cream']]),
  formulations: new Map([
    ['f1', { product_id: 'p1', version_no: 1 }],
    ['f2', { product_id: 'p1', version_no: 2 }],
  ]),
  records: new Map([['r1', { product_id: 'p1', market: 'GB' }]]),
  sections: new Map([['s4', 'r1']]),
  ingredients: new Map([['i1', { formulation_id: 'f1', inci_name: 'Glycerin' }]]),
  documents: new Map([['d1', { original_filename: 'report.pdf', pif_record_id: 'r1', pif_version_id: null }]]),
  people: new Map([['u1', 'Ada Example']]),
};
const row = (r: Partial<HistoryRow>): HistoryRow => ({
  table_name: 'pif_sections',
  row_id: 's4',
  operation: 'update',
  changed_fields: [],
  old_values: null,
  new_values: null,
  actor_user_id: 'u1',
  created_at: AT,
  ...r,
});
const section = (before: object, after: object) =>
  describeChange(row({ old_values: { data: before }, new_values: { data: after } }), names, t);

describe('change history sentences', () => {
  it('names the field, the product, the market and the person', () => {
    expect(section({ method: 'Mix.' }, { method: 'Mix and fill.' })).toMatchObject({
      sentence: 'Method of manufacture changed in Oat Cream, Great Britain',
      actor: 'Ada Example',
      productId: 'p1',
      changes: [{ label: 'Method of manufacture', before: 'Mix.', after: 'Mix and fill.' }],
    });
    expect(section({}, { method: 'Mix.' })?.sentence).toBe('Method of manufacture added in Oat Cream, Great Britain');
    expect(section({ method: 'Mix.' }, { method: '' })?.sentence).toBe(
      'Method of manufacture removed in Oat Cream, Great Britain',
    );
    expect(section({}, { method: 'Mix.', gmp_standard: 'ISO 22716' })?.sentence).toBe(
      '2 fields changed in Oat Cream, Great Britain',
    );
  });

  it('shows references by name and never an identifier, unknown field or unknown code', () => {
    const e = section(
      { formulation_id: 'f1', responsible_person_id: 'x-secret' },
      { formulation_id: 'f2', responsible_person_id: 'y-secret', internal_token: 'z-secret' },
    );
    expect(e?.changes).toEqual([{ label: 'Formulation version', before: 'Version 1', after: 'Version 2' }]);
    expect(JSON.stringify(e)).not.toContain('secret');
    const status = describeChange(
      row({
        table_name: 'pif_records',
        row_id: 'r1',
        old_values: { cpsr_status: 'missing' },
        new_values: { cpsr_status: 'raw_code' },
      }),
      names,
      t,
    );
    expect(status?.changes[0]).toEqual({
      label: 'CPSR status',
      before: 'Professional CPSR missing',
      after: 'Not known',
    });
  });

  it('leaves out bookkeeping and empty changes', () => {
    expect(section({ method: 'Mix.' }, { method: 'Mix. ' })).toBeNull();
    expect(section({}, { method: '' })).toBeNull();
    expect(
      describeChange(row({ new_values: { completed: true }, old_values: { completed: false } }), names, t),
    ).toBeNull();
    expect(describeChange(row({ table_name: 'unknown_table' }), names, t)).toBeNull();
    expect(
      describeChange(
        row({ table_name: 'ingredients', row_id: 'i1', old_values: { position: 1 }, new_values: { position: 2 } }),
        names,
        t,
      ),
    ).toBeNull();
  });

  it('does not invent a person', () => {
    const doc = (r: Partial<HistoryRow>) =>
      describeChange(row({ table_name: 'pif_documents', row_id: 'd1', ...r }), names, t);
    expect(
      doc({ operation: 'insert', actor_user_id: null, new_values: { uploaded_by: 'u1', kind: 'gmp' } }),
    ).toMatchObject({
      sentence: 'Upload of report.pdf started for Oat Cream, Great Britain',
      actor: 'Ada Example',
    });
    expect(
      doc({ actor_user_id: 'left', old_values: { ai_excluded: true }, new_values: { ai_excluded: false } })?.actor,
    ).toBe('Name not available');
    expect(
      doc({ actor_user_id: null, old_values: { status: 'quarantined' }, new_values: { status: 'available' } }),
    ).toMatchObject({
      sentence: 'report.pdf passed the file check and is available',
      actor: 'Recorded automatically',
    });
    expect(
      describeChange(row({ table_name: 'products', row_id: 'p1', operation: 'insert', actor_user_id: null }), names, t)
        ?.actor,
    ).toBe('Person not recorded');
  });

  it('makes no statement about safety or compliance', () => {
    const sentences = [
      section({}, { claims: 'This product is safe' })!.sentence,
      describeChange(
        row({
          table_name: 'pif_documents',
          row_id: 'd1',
          old_values: { status: 'quarantined' },
          new_values: { status: 'available' },
        }),
        names,
        t,
      )!.sentence,
    ];
    expect(sentences.flatMap(findStatusAssertions)).toEqual([]);
  });

  it('shows only the listed account activity', () => {
    const a = (action: string) =>
      describeActivity(
        { action, actor_user_id: 'u1', target_table: 'pif_documents', target_id: 'd1', created_at: AT },
        names,
        t,
      );
    expect(a('document.downloaded')?.sentence).toBe('report.pdf downloaded');
    expect(a('invitation.created')?.sentence).toBe('Invitation created');
    expect(a('admin.privileged_call')).toBeNull();
    expect(a('constructor')).toBeNull();
  });
});

describe('change history filters and paging', () => {
  it('reads known filters and ignores everything else', () => {
    const f = parseHistoryFilters({ kind: 'formula', before: AT, skip: '3' });
    expect(f).toEqual({ view: 'changes', kind: 'formula', product: undefined, from: { at: AT, skip: 3 } });
    expect(parseHistoryFilters(Object.fromEntries(new URL(historyHref(f), 'http://x').searchParams))).toEqual(f);
    expect(parseHistoryFilters({ kind: 'toString', before: `${AT},id.gt.0`, product: 'x' })).toEqual({
      view: 'changes',
      kind: undefined,
      product: undefined,
      from: undefined,
    });
    expect(parseHistoryFilters({ before: AT, skip: '-1' }).from).toBeUndefined();
  });

  it('asks the database only for the chosen kind', () => {
    expect(changeFilter('pif')).toContain('pif_sections');
    expect(changeFilter('pif')).not.toContain('pif_documents');
    expect(changeFilter()).toContain('organisations');
  });

  // Newest first, several rows per time, some hidden (h) and some saved together (g).
  const source = Array.from({ length: 57 }, (_, n) => ({
    created_at: `T${String(99 - Math.floor(n / 5)).padStart(2, '0')}`,
    n,
    hidden: n % 7 === 0,
    grouped: n % 5 > 2,
  }));
  type Row = (typeof source)[number];
  const read = async (from: Cursor | undefined, size: number) =>
    source.filter((r) => !from || r.created_at <= from.at).slice(from?.skip ?? 0, (from?.skip ?? 0) + size);
  const describeRows = async (rows: Row[]) =>
    rows.map((r): Entry | null =>
      r.hidden
        ? null
        : {
            at: r.created_at,
            sentence: String(r.n),
            actor: '',
            changes: [],
            productId: null,
            ...(r.grouped
              ? { group: { key: r.created_at, items: [String(r.n)], write: (i: string[]) => i.join('+') } }
              : {}),
          },
    );
  const pages = async (page: number, batch: number) => {
    const out: string[] = [];
    let from: Cursor | undefined;
    for (let guard = 0; guard < 100; guard++) {
      const p = await collect<Row>(from, read, describeRows, () => true, page, batch);
      out.push(...p!.entries.map((e) => e.sentence));
      if (!p!.next) return out;
      from = p!.next;
    }
    throw new Error('paging did not end');
  };

  it('shows every entry once, in order, whatever the page and batch size', async () => {
    const whole = await pages(1000, 1000);
    expect(whole.flatMap((s) => s.split('+'))).toEqual(source.filter((r) => !r.hidden).map((r) => String(r.n)));
    for (const [page, batch] of [
      [3, 4],
      [1, 6],
      [10, 3],
      [7, 57],
    ])
      expect(await pages(page, batch)).toEqual(whole);
  });

  it('stops a long search and says that it is partial', async () => {
    const p = await collect<Row>(undefined, read, describeRows, () => false, 5, 2);
    expect(p).toMatchObject({ entries: [], partial: true, next: { at: 'T96', skip: 5 } });
  });

  it('reports a failed read instead of an empty history', async () => {
    expect(
      await collect(
        undefined,
        async () => null,
        async () => [],
        () => true,
      ),
    ).toBeNull();
    expect(
      await collect<Row>(
        undefined,
        read,
        async () => null,
        () => true,
      ),
    ).toBeNull();
  });
});
