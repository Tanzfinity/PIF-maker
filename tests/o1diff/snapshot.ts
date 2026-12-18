/**
 * Stage 7.4b Option O-1, O-T6: the canonical snapshot of the tables the differential compares
 * (spec revision 6, §13). `created_at` and `updated_at` are excluded; ids are replaced by stable
 * anchors (organisations by creation order, users by the organisation they own, products by key,
 * subscriptions, payments, allowances, requests and changes by their natural keys); any other id
 * by its order of first appearance after a content sort. The same scenario on R and N therefore
 * gives byte-identical snapshots unless a compared value differs.
 */
import type { Pool } from 'pg';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID_G = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
/**
 * Stripe-shaped ids made from random bytes by the suites themselves (not by the seeded `rid`):
 * `<prefix>_<24 or 32 hex>`. Mapped like ids without an anchor. Seeded ids (`_s` + 16 hex) are kept.
 */
const RANDOM_ID_G = /\b([a-z]+(?:_[a-z]+)*)_([0-9a-f]{32}|[0-9a-f]{24})\b/g;

/** Table → projection; `$ORGS` is the test's organisations, `$START` the test's start (real time). */
export const TABLES: [string, string][] = [
  [
    'payments',
    `select to_jsonb(t) - 'created_at' - 'updated_at' as r from public.payments t where organisation_id = any($1)`,
  ],
  [
    'credit_transactions',
    `select to_jsonb(t) - 'id' - 'created_at' as r from public.credit_transactions t where organisation_id = any($1)`,
  ],
  [
    'stripe_events',
    `select jsonb_build_object('id', id, 'type', type, 'status', status, 'organisation_id', organisation_id,
            'error', error) as r
       from public.stripe_events where organisation_id = any($1) or received_at >= $2::timestamptz`,
  ],
  [
    'jobs',
    `select jsonb_build_object('kind', kind, 'status', status, 'payload', payload, 'idempotency_key', idempotency_key,
            'organisation_id', organisation_id) as r
       from public.jobs where organisation_id = any($1) or (organisation_id is null and created_at >= $2::timestamptz)`,
  ],
  [
    'credit_balances',
    `select to_jsonb(t) - 'updated_at' as r from public.credit_balances t where organisation_id = any($1)`,
  ],
  [
    'credit_grants',
    `select to_jsonb(t) - 'created_at' - 'updated_at' as r from public.credit_grants t where organisation_id = any($1)`,
  ],
  [
    'subscription_allowances',
    `select to_jsonb(t) - 'created_at' - 'updated_at' as r from public.subscription_allowances t
      where organisation_id = any($1)`,
  ],
  [
    'subscriptions',
    `select jsonb_build_object('id', id, 'stripe_subscription_id', stripe_subscription_id,
            'organisation_id', organisation_id, 'paid_through', paid_through, 'status', status) as r
       from public.subscriptions where organisation_id = any($1)`,
  ],
  [
    'audit_logs',
    `select jsonb_build_object('organisation_id', organisation_id, 'action', action, 'target_table', target_table,
            'target_id', target_id, 'metadata', metadata) as r
       from public.audit_logs
      where organisation_id = any($1) or (organisation_id is null and created_at >= $2::timestamptz)`,
  ],
  [
    'subscription_terms',
    `select to_jsonb(t) - 'created_at' as r from public.subscription_terms t where organisation_id = any($1)`,
  ],
  [
    'plan_change_requests',
    `select to_jsonb(t) as r from public.plan_change_requests t where organisation_id = any($1)`,
  ],
  [
    'subscription_changes',
    `select to_jsonb(t) as r from public.subscription_changes t where organisation_id = any($1)`,
  ],
  [
    'subscription_change_resolutions',
    `select to_jsonb(t) as r from public.subscription_change_resolutions t where organisation_id = any($1)`,
  ],
];

type Row = Record<string, unknown>;
const isId = (u: string) => UUID.test(u) || new RegExp(`^${RANDOM_ID_G.source}$`).test(u);

function mapValue(v: unknown, f: (s: string) => string): unknown {
  if (typeof v === 'string') return v.replace(UUID_G, (u) => f(u)).replace(RANDOM_ID_G, (u) => f(u));
  if (Array.isArray(v)) return v.map((x) => mapValue(x, f));
  if (v && typeof v === 'object') {
    const o: Row = {};
    for (const k of Object.keys(v as Row).sort()) o[k] = mapValue((v as Row)[k], f);
    return o;
  }
  return v;
}

const TS = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?([+-]\d{2}(:\d{2})?|Z)$/;

/**
 * Values written from the database's real clock (`now()` defaults such as `granted_at`,
 * `detected_at`, `resolved_at`) differ between any two runs and carry no O-1 behaviour. A
 * timestamp inside the test's real-time window is replaced by a marker; every timestamp the
 * scenario controls (the fixed clocks, years 2027+) is compared as is.
 */
function realTimeMarker(lo: number, hi: number) {
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string' && TS.test(v)) {
      const t = new Date(v.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00')).getTime();
      return t >= lo && t <= hi ? '<real-time>' : v;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk;
}

/** `returned`: the webhook results and reconciliation objects the test recorded, in order (§13 O-T6). */
export async function canonicalSnapshot(pool: Pool, start: string, returned: unknown[] = []) {
  const end = (await pool.query<{ t: string }>(`select clock_timestamp()::text as t`)).rows[0].t;
  const ms = (x: string) => new Date(x.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00')).getTime();
  const marker = realTimeMarker(ms(start) - 1000, ms(end) + 1000);
  const orgs = (
    await pool.query<{ id: string }>(
      `select id from public.organisations where created_at >= $1::timestamptz order by created_at, id`,
      [start],
    )
  ).rows.map((r) => r.id);
  const anchor = new Map<string, string>();
  orgs.forEach((id, i) => anchor.set(id, `org#${i}`));
  const set = (rows: { id: string; a: string }[]) => rows.forEach((r) => anchor.set(r.id, r.a));
  set(
    (
      await pool.query(
        `select m.user_id::text as id, 'user:' || m.organisation_id::text || ':' || m.role::text as a
           from public.organisation_members m where m.organisation_id = any($1)`,
        [orgs],
      )
    ).rows,
  );
  set((await pool.query(`select id::text, 'product:' || key as a from public.credit_products`)).rows);
  set(
    (
      await pool.query(
        `select id::text, 'sub:' || stripe_subscription_id as a from public.subscriptions where organisation_id = any($1)`,
        [orgs],
      )
    ).rows,
  );
  set(
    (
      await pool.query(
        `select id::text, 'pay:' || coalesce(stripe_invoice_id, stripe_checkout_session_id, id::text) as a
           from public.payments where organisation_id = any($1)`,
        [orgs],
      )
    ).rows,
  );
  set(
    (
      await pool.query(
        `select a.id::text, 'alw:' || s.stripe_subscription_id || ':' || a.period_index as a
           from public.subscription_allowances a join public.subscriptions s on s.id = a.subscription_id
          where a.organisation_id = any($1)`,
        [orgs],
      )
    ).rows,
  );
  set(
    (
      await pool.query(
        `select id::text, 'pcr:' || stripe_subscription_id || ':' || requested_at::text || ':' || to_stripe_price_id as a
           from public.plan_change_requests where organisation_id = any($1)`,
        [orgs],
      )
    ).rows,
  );
  set(
    (
      await pool.query(
        `select id::text, 'chg:' || stripe_subscription_id || ':' || field || ':' || occurrence || ':' || fingerprint as a
           from public.subscription_changes where organisation_id = any($1)`,
        [orgs],
      )
    ).rows,
  );
  // Organisation anchors inside other anchors (users) are themselves mapped.
  for (const [id, a] of anchor)
    anchor.set(
      id,
      a.replace(UUID_G, (u) => anchor.get(u) ?? u),
    );

  const out: Record<string, unknown[]> = {};
  const raw: [string, Row[]][] = [];
  for (const [table, q] of TABLES) {
    const rows = (await pool.query<{ r: Row }>(q, q.includes('$2') ? [orgs, start] : [orgs])).rows.map(
      (x) => marker(x.r) as Row,
    );
    raw.push([table, rows.map((r) => mapValue(r, (u) => anchor.get(u) ?? u) as Row)]);
  }
  raw.push(['__returned', returned.map((r) => mapValue(marker(r), (u) => anchor.get(u) ?? u) as Row)]);
  // Remaining ids: sorted by content with those ids blanked, then numbered by first appearance.
  const rest = new Map<string, string>();
  for (const [table, rows] of raw) {
    const key = (r: Row) => JSON.stringify(mapValue(r, (u) => (isId(u) ? '#' : u)));
    if (table !== '__returned') rows.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
    out[table] = rows.map(
      (r) =>
        mapValue(r, (u) => {
          if (!isId(u)) return u;
          if (!rest.has(u)) rest.set(u, `id#${rest.size}`);
          return rest.get(u) as string;
        }) as Row,
    );
  }
  return { orgs: orgs.length, tables: out };
}
