/**
 * Stage 7.4a (docs/reviews/milestone-7-stage-4a-specification.md §H.5, items 19–21): migration 3700
 * (subscription change safety) and its guarded rollback, applied by the Supabase CLI to throwaway
 * clones of m7_base with 3100–3600 first. LOCAL stack only (M7_MIGRATION=1); not part of CI.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyWithCli,
  cloneDb,
  closeHarness,
  createDb,
  dropDb,
  functionDefs,
  readRepo,
  schemaDump,
  stage72Files,
  type Db,
} from './harness';

const M3400 = '20261217003400_catalogue_offered.sql';
const M3500 = '20261217003500_catalogue_tiers.sql';
const M3600 = '20261217003600_price_link_guard.sql';
const M3700 = '20261217003700_subscription_change_safety.sql';
const ROLLBACK_AS = '20261217003701_rollback_3700.sql';
const REAPPLY_AS = '20261217003702_reapply_3700.sql';
const keep = process.env.M7_KEEP === '1';

const read = (f: string) => readRepo(`supabase/migrations/${f}`);
const rb3700 = () => readRepo('supabase/rollback/20261217003700_subscription_change_safety.down.sql');
const base = async () => ({
  ...(await stage72Files()),
  [M3400]: await read(M3400),
  [M3500]: await read(M3500),
  [M3600]: await read(M3600),
});
const withRollback = async () => ({ ...(await base()), [M3700]: await read(M3700), [ROLLBACK_AS]: await rb3700() });

let ref: Db; // 3100–3600 (the Stage 7.3c schema)
let db: Db; // the same plus 3700

const rows = async (d: Db) => ({
  subscriptions: await d.sql(
    `select id, credit_product_id, billing_cycle_anchor, paid_through from public.subscriptions order by id`,
  ),
  payments: await d.sql(
    `select id, status::text, amount_total_minor, credits_granted from public.payments order by id`,
  ),
  ledger: await d.sql(`select count(*)::int as n from public.credit_transactions`),
  audit: await d.sql(`select count(*)::int as n from public.audit_logs`),
  catalogue: await d.sql(
    `select key, credits, amount_minor, active, sellable, stripe_price_id from public.credit_products order by key`,
  ),
});

beforeAll(async () => {
  ref = await createDb('s74a_ref');
  db = await createDb('s74a');
  const a = await applyWithCli(ref, await base());
  const b = await applyWithCli(db, { ...(await base()), [M3700]: await read(M3700) });
  if (a.code !== 0) console.log(a.output);
  if (b.code !== 0) console.log(b.output);
  expect(a.code).toBe(0);
  expect(b.code).toBe(0);
});

afterAll(async () => {
  if (!keep) {
    await dropDb(db);
    await dropDb(ref);
  }
  await closeHarness();
});

describe('migration 3700 on the Stage 7.3c schema (19)', () => {
  it('changes only the specified functions, tables and columns; no row, price, credit or switch', async () => {
    const [got, want] = [await functionDefs(db), await functionDefs(ref)];
    const changed = Object.keys({ ...got, ...want })
      .filter((k) => got[k] !== want[k])
      .sort();
    // regprocedure text: schema public and its types are on the search_path, so unqualified.
    expect(changed).toEqual(
      [
        'app.dispute_hold(uuid,text)',
        'app.dispute_release(uuid,text,boolean)',
        'app.subscription_change_pending(uuid)',
        'app.subscription_terms(subscriptions,credit_products)',
        'observe_subscription(uuid,text,text,text,subscription_status,timestamp with time zone,timestamp with time zone,timestamp with time zone,boolean,timestamp with time zone,text,text)',
        'pending_subscription_changes(uuid)',
        'record_invoice_non_standard(uuid,text,text,timestamp with time zone,timestamp with time zone,jsonb,text,text)',
        'record_invoice_paid(uuid,text,text,timestamp with time zone,timestamp with time zone,jsonb)',
        'resolve_subscription_change(uuid,uuid,text,text)',
        'subscriptions_for_stripe_check(text,integer)',
        'void_allowance_for_refund(uuid,text,text)',
      ].sort(),
    );
    const tables = async (d: Db) =>
      (await d.sql(`select tablename from pg_tables where schemaname = 'public' order by 1`)).map(
        (r) => (r as { tablename: string }).tablename,
      );
    const [t1, t0] = [await tables(db), await tables(ref)];
    expect(t1.filter((t) => !t0.includes(t))).toEqual(['subscription_change_resolutions', 'subscription_changes']);
    expect(t0.filter((t) => !t1.includes(t))).toEqual([]);
    const cols = (d: Db) =>
      d.sql(
        `select column_name from information_schema.columns where table_schema = 'public' and table_name = 'payments' order by 1`,
      );
    const [c1, c0] = [
      (await cols(db)).map((r) => (r as { column_name: string }).column_name),
      (await cols(ref)).map((r) => (r as { column_name: string }).column_name),
    ];
    expect(c1.filter((c) => !c0.includes(c)).sort()).toEqual(['billing_class', 'non_standard_reason']);
    expect(await rows(db)).toEqual(await rows(ref));
    expect(
      await db.sql(`select key from app.feature_flags where enabled and key in ('credit_rollover', 'signup_credits')`),
    ).toEqual([]);
  });
});

describe('rollback of 3700 (20)', () => {
  it('on an empty history restores the exact Stage 7.3c schema and bodies; 3700 re-applies', async () => {
    const c = await cloneDb(db, 's74a_rb_empty');
    try {
      const before = await rows(c);
      const r = await applyWithCli(c, await withRollback());
      if (r.code !== 0) console.log(r.output);
      expect(r.code).toBe(0);
      expect(await schemaDump(c)).toBe(await schemaDump(ref));
      expect(await functionDefs(c)).toEqual(await functionDefs(ref));
      expect(await rows(c)).toEqual(before);
      const again = await applyWithCli(c, { ...(await withRollback()), [REAPPLY_AS]: await read(M3700) });
      if (again.code !== 0) console.log(again.output);
      expect(again.code).toBe(0);
      expect(await functionDefs(c)).toEqual(await functionDefs(db));
    } finally {
      if (!keep) await dropDb(c);
    }
  });
});

// Each refusal case runs on its own clone of `db` (3100–3700), so `db` itself is never changed.
describe('rollback of 3700: refused once history or non-standard payments exist (21)', () => {
  async function subscription(d: Db) {
    const user = randomUUID();
    await d.sql(
      `insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at)
       values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, '{}', now(), now())`,
      [user, `m74a-${user}@example.test`],
    );
    const org = (
      (await d.sql(`select organisation_id from public.organisation_members where user_id = $1`, [user])) as {
        organisation_id: string;
      }[]
    )[0].organisation_id;
    const sub = `sub_m74a_${randomUUID().slice(0, 8)}`;
    await d.sql(
      `select public.sync_subscription($1, $2, 'plan_starter', 'active', '2027-01-01T00:00:00Z',
                                       '2027-01-01T00:00:00Z', '2027-02-01T00:00:00Z', false, null)`,
      [org, sub],
    );
    return { user, org, sub };
  }
  const change = async (d: Db) => {
    const s = await subscription(d);
    await d.sql(
      `select public.observe_subscription($1, $2, 'price_m74a', 'plan_starter', 'active', '2027-01-05T00:00:00Z',
                                          '2027-01-01T00:00:00Z', '2027-02-01T00:00:00Z', false, null, 'webhook', null)`,
      [s.org, s.sub],
    );
    return s;
  };
  const cases: Record<string, (d: Db) => Promise<void>> = {
    'a subscription change': async (d) => {
      await change(d);
    },
    'a resolved change (change and resolution)': async (d) => {
      const s = await change(d);
      await d.sql(`insert into public.platform_admins (user_id) values ($1)`, [s.user]);
      await d.sql(
        `select public.resolve_subscription_change(c.id, $1, 'stored_terms_kept', 'Calendar kept')
           from public.subscription_changes c where c.stripe_subscription_id = $2`,
        [s.user, s.sub],
      );
    },
    'a non-standard payment': async (d) => {
      const s = await subscription(d);
      await d.sql(
        `select public.record_invoice_non_standard($1, $2, 'in_m74a', '2027-01-10T00:00:00Z', '2027-02-01T00:00:00Z',
                  '{"amount_total_minor": 120, "currency": "GBP"}', null, 'proration')`,
        [s.org, s.sub],
      );
    },
  };

  for (const [name, add] of Object.entries(cases)) {
    it(`refused with ${name}; every object and row intact`, async () => {
      const c = await cloneDb(db, `s74a_rb_${Object.keys(cases).indexOf(name)}`);
      try {
        await add(c);
        const before = {
          schema: await schemaDump(c),
          fns: await functionDefs(c),
          rows: await rows(c),
          changes: await c.sql(`select * from public.subscription_changes order by id`),
          resolutions: await c.sql(`select * from public.subscription_change_resolutions order by id`),
          classes: await c.sql(`select id, billing_class, non_standard_reason from public.payments order by id`),
        };
        const r = await applyWithCli(c, await withRollback());
        expect(r.code).not.toBe(0);
        expect(r.output).toMatch(
          /ERROR: M7_4A_ROLLBACK_CHECK_FAILED: subscription change history or non-standard payments exist/,
        );
        expect(await schemaDump(c)).toBe(before.schema);
        expect(await functionDefs(c)).toEqual(before.fns);
        expect(await rows(c)).toEqual(before.rows);
        expect(await c.sql(`select * from public.subscription_changes order by id`)).toEqual(before.changes);
        expect(await c.sql(`select * from public.subscription_change_resolutions order by id`)).toEqual(
          before.resolutions,
        );
        expect(await c.sql(`select id, billing_class, non_standard_reason from public.payments order by id`)).toEqual(
          before.classes,
        );
      } finally {
        if (!keep) await dropDb(c);
      }
    });
  }
});
