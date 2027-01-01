/**
 * Reads the change history, read only, from two existing append-only tables:
 *   - change_history: what was changed (every member may read it);
 *   - audit_logs: downloads, invitations and account requests (admins and owners only, by RLS).
 * The client passed in is the signed-in user's (RLS); the organisation filter comes on top of it.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { readAll } from '@/lib/database/read-all';
import type { Translate } from '@/lib/i18n/translate';
import {
  ACTIVITY,
  describeActivity,
  describeChange,
  emptyNames,
  text,
  type AuditRow,
  type Entry,
  type HistoryRow,
  type Names,
  type Values,
} from './change-log';
import { CHANGE_KINDS, FIELDS, TABLE_KIND, type ChangeKind } from './change-log-fields';

// ---------------------------------------------------------------------------
// Paging: newest first, from a point in time. The rows are append-only, so "everything up to this
// time, without the first n rows of that time" always continues exactly where a page stopped.
// ---------------------------------------------------------------------------
export type Cursor = { at: string; skip: number };
export type HistoryFilters = { product?: string; kind?: ChangeKind; view: 'changes' | 'activity'; from?: Cursor };
type Params = Record<string, string | string[] | undefined>;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?\+00:00$/;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export function parseHistoryFilters(p: Params): HistoryFilters {
  const product = one(p.product);
  const kind = one(p.kind);
  const at = one(p.before);
  const skip = Number(one(p.skip) ?? 0);
  return {
    view: one(p.view) === 'activity' ? 'activity' : 'changes',
    product: product && UUID.test(product) ? product : undefined,
    kind: kind && Object.hasOwn(CHANGE_KINDS, kind) ? (kind as ChangeKind) : undefined,
    from:
      at && TIME.test(at) && !Number.isNaN(Date.parse(at)) && Number.isInteger(skip) && skip >= 0 && skip <= 1_000_000
        ? { at, skip }
        : undefined,
  };
}

export function historyHref(f: Partial<HistoryFilters>): string {
  const s = new URLSearchParams();
  if (f.view === 'activity') s.set('view', 'activity');
  if (f.kind) s.set('kind', f.kind);
  if (f.product) s.set('product', f.product);
  if (f.from) {
    s.set('before', f.from.at);
    if (f.from.skip) s.set('skip', String(f.from.skip));
  }
  const qs = s.toString();
  return `/dashboard/history${qs ? `?${qs}` : ''}`;
}

const PAGE = 40;
const BATCH = 200;
const MAX_BATCHES = 10;

/** `next`: where older entries continue. `partial`: the search stopped early and may find more there. */
export type HistoryPage = { entries: Entry[]; next: Cursor | null; partial: boolean };

/**
 * Reads batches until a page is full, the history ends, or the limit for one request is reached.
 * Null: the history could not be read.
 */
export async function collect<R extends { created_at: string }>(
  from: Cursor | undefined,
  read: (from: Cursor | undefined, size: number) => Promise<R[] | null>,
  describe: (rows: R[]) => Promise<(Entry | null)[] | null>,
  keep: (e: Entry) => boolean,
  page = PAGE,
  batch = BATCH,
): Promise<HistoryPage | null> {
  const entries: Entry[] = [];
  let cursor = from;
  for (let n = 0; n < MAX_BATCHES; n++) {
    const rows = await read(cursor, batch);
    if (!rows) return null;
    const described = await describe(rows);
    if (!described) return null;
    for (const [i, row] of rows.entries()) {
      const e = described[i];
      if (e && keep(e)) {
        const last = entries.at(-1);
        if (e.group && last?.group?.key === e.group.key) {
          last.group.items.push(...e.group.items);
          last.changes.push(...e.changes);
          last.sentence = last.group.write(last.group.items);
        } else if (entries.length === page) {
          return { entries, next: cursor ?? { at: row.created_at, skip: 0 }, partial: false };
        } else {
          entries.push(e);
        }
      }
      cursor =
        cursor?.at === row.created_at ? { at: cursor.at, skip: cursor.skip + 1 } : { at: row.created_at, skip: 1 };
    }
    if (rows.length < batch) return { entries, next: null, partial: false };
  }
  return { entries, next: cursor ?? null, partial: true };
}

/** Only rows that can be shown are asked for, so bookkeeping changes do not use up the search limit. */
export function changeFilter(kind?: ChangeKind): string {
  return Object.entries(TABLE_KIND)
    .filter(([, k]) => !kind || k === kind)
    .flatMap(([table]) => {
      // The seven empty steps created with every PIF are not changes; "PIF started" covers them.
      if (table === 'pif_sections') return [`and(table_name.eq.${table},operation.eq.update,changed_fields.ov.{data})`];
      const fields = Object.keys(FIELDS[table]).join(',');
      return [
        `and(table_name.eq.${table},operation.neq.update)`,
        `and(table_name.eq.${table},operation.eq.update,changed_fields.ov.{${fields}})`,
      ];
    })
    .join(',');
}

const ids = (values: unknown[]) => [
  ...new Set(values.filter((v): v is string => typeof v === 'string' && UUID.test(v))),
];

/** Rows by id in requests of a safe length. Null: a request failed. */
async function byIds<T>(
  list: string[],
  read: (part: string[]) => PromiseLike<{ data: unknown[] | null; error: unknown }>,
): Promise<T[] | null> {
  const parts: string[][] = [];
  for (let i = 0; i < list.length; i += 100) parts.push(list.slice(i, i + 100));
  const results = await Promise.all(parts.map(read));
  return results.some((r) => r.error || !r.data) ? null : (results.flatMap((r) => r.data) as T[]);
}

/** The organisation's products, formulas, PIFs and Responsible Persons, by name. */
async function loadDirectory(db: SupabaseClient, org: string): Promise<Names | null> {
  const all = { count: 'exact' } as const;
  const [products, formulations, records, persons] = await Promise.all([
    readAll<{ id: string; name: string }>((from, to) =>
      db.from('products').select('id, name', all).eq('organisation_id', org).order('id').range(from, to),
    ),
    readAll<{ id: string; product_id: string; version_no: number }>((from, to) =>
      db
        .from('product_formulations')
        .select('id, product_id, version_no', all)
        .eq('organisation_id', org)
        .order('id')
        .range(from, to),
    ),
    readAll<{ id: string; product_id: string; market: string }>((from, to) =>
      db
        .from('pif_records')
        .select('id, product_id, market', all)
        .eq('organisation_id', org)
        .order('id')
        .range(from, to),
    ),
    readAll<{ id: string; name: string }>((from, to) =>
      db.from('responsible_persons').select('id, name', all).eq('organisation_id', org).order('id').range(from, to),
    ),
  ]);
  if (!products || !formulations || !records || !persons) return null;
  return {
    ...emptyNames(),
    products: new Map(products.rows.map((r) => [r.id, r.name])),
    formulations: new Map(formulations.rows.map((r) => [r.id, r])),
    records: new Map(records.rows.map((r) => [r.id, r])),
    persons: new Map(persons.rows.map((r) => [r.id, r.name])),
  };
}

/** Adds the names one batch of rows needs. False: something could not be read. */
async function addNames(
  db: SupabaseClient,
  org: string,
  names: Names,
  need: { sections?: unknown[]; ingredients?: unknown[]; documents?: unknown[]; people: unknown[] },
): Promise<boolean> {
  const missing = (list: unknown[] | undefined, known: Map<string, unknown>) =>
    ids(list ?? []).filter((id) => !known.has(id));
  const wanted = missing(need.ingredients, names.ingredients);
  const [sections, ingredients, documents, people] = await Promise.all([
    byIds<{ id: string; pif_record_id: string }>(missing(need.sections, names.sections), (part) =>
      db.from('pif_sections').select('id, pif_record_id').eq('organisation_id', org).in('id', part),
    ),
    byIds<{ id: string; formulation_id: string; inci_name: string }>(wanted, (part) =>
      db.from('ingredients').select('id, formulation_id, inci_name').eq('organisation_id', org).in('id', part),
    ),
    byIds<{ id: string; original_filename: string; pif_record_id: string | null; pif_version_id: string | null }>(
      missing(need.documents, names.documents),
      (part) =>
        db
          .from('pif_documents')
          .select('id, original_filename, pif_record_id, pif_version_id')
          .eq('organisation_id', org)
          .in('id', part),
    ),
    // RLS decides which names can be read: people who share an organisation with the reader.
    byIds<{ id: string; full_name: string | null }>(missing(need.people, names.people), (part) =>
      db.from('profiles').select('id, full_name').in('id', part),
    ),
  ]);
  if (!sections || !ingredients || !documents || !people) return false;
  for (const r of sections) names.sections.set(r.id, r.pif_record_id);
  for (const r of ingredients) names.ingredients.set(r.id, r);
  for (const r of documents) names.documents.set(r.id, r);
  for (const r of people) names.people.set(r.id, r.full_name?.trim() ?? '');

  // Ingredients that have since been removed: the history itself holds their last values.
  const removed = await byIds<{ row_id: string; old_values: Values | null }>(
    wanted.filter((id) => !names.ingredients.has(id)),
    (part) =>
      db
        .from('change_history')
        .select('row_id, old_values')
        .eq('organisation_id', org)
        .eq('table_name', 'ingredients')
        .eq('operation', 'delete')
        .in('row_id', part),
  );
  const versions = await byIds<{ id: string; major_no: number; minor_no: number; pif_record_id: string }>(
    missing(
      documents.map((d) => d.pif_version_id),
      names.versions,
    ),
    (part) =>
      db.from('pif_versions').select('id, major_no, minor_no, pif_record_id').eq('organisation_id', org).in('id', part),
  );
  if (!removed || !versions) return false;
  for (const r of removed)
    names.ingredients.set(r.row_id, {
      formulation_id: text(r.old_values?.formulation_id),
      inci_name: text(r.old_values?.inci_name),
    });
  for (const v of versions)
    names.versions.set(v.id, { label: `${v.major_no}.${v.minor_no}`, pif_record_id: v.pif_record_id });
  return true;
}

export async function loadChanges(
  db: SupabaseClient,
  org: string,
  f: Pick<HistoryFilters, 'product' | 'kind' | 'from'>,
  t: Translate,
): Promise<HistoryPage | null> {
  const names = await loadDirectory(db, org);
  if (!names) return null;
  return collect<HistoryRow>(
    f.from,
    async (from, size) => {
      let query = db
        .from('change_history')
        .select('table_name, row_id, operation, changed_fields, old_values, new_values, actor_user_id, created_at')
        .eq('organisation_id', org)
        .or(changeFilter(f.kind));
      if (from) query = query.lte('created_at', from.at);
      const { data, error } = await query
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(from?.skip ?? 0, (from?.skip ?? 0) + size - 1);
      return error ? null : (data as HistoryRow[]);
    },
    async (rows) => {
      const of = (table: string) => rows.filter((r) => r.table_name === table).map((r) => r.row_id);
      const ok = await addNames(db, org, names, {
        sections: of('pif_sections'),
        // Added and removed rows carry their own values; only changed rows need a name.
        ingredients: rows
          .filter((r) => r.table_name === 'ingredients' && r.operation === 'update')
          .map((r) => r.row_id),
        documents: of('pif_documents'),
        people: rows.flatMap((r) => {
          const v = { ...r.old_values, ...r.new_values };
          return [r.actor_user_id, v.user_id, v.uploaded_by, v.deletion_requested_by, v.cpsr_declared_by];
        }),
      });
      return ok ? rows.map((r) => describeChange(r, names, t)) : null;
    },
    (e) => !f.product || e.productId === f.product,
  );
}

/** Account activity. RLS returns no rows to editors and viewers; the page does not offer it to them. */
export async function loadActivity(
  db: SupabaseClient,
  org: string,
  from: Cursor | undefined,
  t: Translate,
): Promise<HistoryPage | null> {
  const names = emptyNames();
  return collect<AuditRow>(
    from,
    async (at, size) => {
      let query = db
        .from('audit_logs')
        .select('action, actor_user_id, target_table, target_id, created_at')
        .eq('organisation_id', org)
        .in('action', Object.keys(ACTIVITY));
      if (at) query = query.lte('created_at', at.at);
      const { data, error } = await query
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(at?.skip ?? 0, (at?.skip ?? 0) + size - 1);
      return error ? null : (data as AuditRow[]);
    },
    async (rows) => {
      const ok = await addNames(db, org, names, {
        documents: rows.filter((r) => r.target_table === 'pif_documents').map((r) => r.target_id),
        people: rows.map((r) => r.actor_user_id),
      });
      return ok ? rows.map((r) => describeActivity(r, names, t)) : null;
    },
    () => true,
  );
}
