/**
 * Stage 7.4b (docs/reviews/milestone-7-stage-4b-technical-specification.md §6.3a, §14 M-1, M-2):
 * migration 3800 (plan changes at renewal) and its guarded rollback, applied by the Supabase CLI to
 * throwaway clones of m7_base with 3100–3700 first. LOCAL stack only (M7_MIGRATION=1); not part of
 * CI, as for 3100–3700.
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
const M3800 = '20261217003800_plan_changes.sql';
const ROLLBACK_AS = '20261217003801_rollback_3800.sql';
const REAPPLY_AS = '20261217003802_reapply_3800.sql';
const keep = process.env.M7_KEEP === '1';

const read = (f: string) => readRepo(`supabase/migrations/${f}`);
const rb3800 = () => readRepo('supabase/rollback/20261217003800_plan_changes.down.sql');
const base = async () => ({
  ...(await stage72Files()),
  [M3400]: await read(M3400),
  [M3500]: await read(M3500),
  [M3600]: await read(M3600),
  [M3700]: await read(M3700),
});
const with3800 = async () => ({ ...(await base()), [M3800]: await read(M3800) });
const withRollback = async () => ({ ...(await with3800()), [ROLLBACK_AS]: await rb3800() });

let ref: Db; // 3100–3700 (the Stage 7.4a schema), with one subscription
let db: Db; // the same plus 3800

const rows = async (d: Db) => ({
  subscriptions: await d.sql(
    `select id, credit_product_id, interval::text, credits_per_period, billing_cycle_anchor, paid_through
       from public.subscriptions order by id`,
  ),
  payments: await d.sql(
    `select id, status::text, amount_total_minor, credits_granted, credit_product_id from public.payments order by id`,
  ),
  ledger: await d.sql(`select count(*)::int as n from public.credit_transactions`),
  catalogue: await d.sql(
    `select key, credits, amount_minor, active, sellable, stripe_price_id from public.credit_products order by key`,
  ),
  switches: await d.sql(`select key, enabled from app.feature_flags where key <> 'plan_changes' order by key`),
});

async function subscription(d: Db, anchor = '2027-01-01T00:00:00Z', end = '2027-02-01T00:00:00Z') {
  const user = randomUUID();
  await d.sql(
    `insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at)
     values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, '{}', now(), now())`,
    [user, `m74b-${user}@example.test`],
  );
  const org = (
    (await d.sql(`select organisation_id from public.organisation_members where user_id = $1`, [user])) as {
      organisation_id: string;
    }[]
  )[0].organisation_id;
  const sub = `sub_m74b_${randomUUID().slice(0, 8)}`;
  await d.sql(`select public.sync_subscription($1, $2, 'plan_starter', 'active', $3, $3, $4, false, null)`, [
    org,
    sub,
    anchor,
    end,
  ]);
  return { user, org, sub, anchor, end };
}

beforeAll(async () => {
  ref = await createDb('s74b_ref');
  const a = await applyWithCli(ref, await base());
  if (a.code !== 0) console.log(a.output);
  expect(a.code).toBe(0);
  await subscription(ref);
  db = await cloneDb(ref, 's74b');
  const b = await applyWithCli(db, await with3800());
  if (b.code !== 0) console.log(b.output);
  expect(b.code).toBe(0);
});

afterAll(async () => {
  if (!keep) {
    await dropDb(db);
    await dropDb(ref);
  }
  await closeHarness();
});

describe('migration 3800 on the Stage 7.4a schema (M-1)', () => {
  it('changes only the specified functions and tables; no row, price, credit or switch', async () => {
    const [got, want] = [await functionDefs(db), await functionDefs(ref)];
    const changed = Object.keys({ ...got, ...want })
      .filter((k) => got[k] !== want[k])
      .sort();
    const T = 'timestamp with time zone';
    expect(changed).toEqual(
      [
        'app.plan_change_json(plan_change_requests)',
        'app.plan_change_lock(uuid)',
        'app.plan_change_owner_audit(plan_change_requests,text,uuid,uuid)',
        'app.plan_change_requests_guard()',
        'app.subscription_terms_at(uuid,timestamp with time zone)',
        `app.try_accept_plan_change(subscriptions,credit_products,credit_products,jsonb,text,text,${T},${T},subscription_status,text,text)`,
        'app.withdraw_plan_change_for_payment(uuid,text)',
        'begin_plan_change(uuid,uuid,text,text,uuid,jsonb)',
        'confirm_plan_change(uuid,text)',
        'fail_plan_change(uuid,text)',
        'mark_plan_change_released(uuid,text)',
        'audit_plan_change_schedule(uuid,text,text)',
        `observe_subscription(uuid,text,text,text,subscription_status,${T},${T},${T},boolean,${T},text,text)`,
        `observe_subscription(uuid,text,text,text,subscription_status,${T},${T},${T},boolean,${T},text,text,text)`,
        'plan_change_request_for_period(uuid)',
        'plan_changes_enabled()',
        'record_charge_refund(text,text,integer,text)',
        'record_dispute(text,text,text,text)',
        `record_invoice_non_standard(uuid,text,text,${T},${T},jsonb,text,text)`,
        `record_invoice_non_standard(uuid,text,text,${T},${T},jsonb,text,text,text)`,
        `record_invoice_paid(uuid,text,text,${T},${T},jsonb)`,
        `record_invoice_paid(uuid,text,text,${T},${T},jsonb,text)`,
        'record_payment_failed(uuid,text,text,jsonb)',
        'record_payment_failed(uuid,text,text,jsonb,text)',
        'record_plan_change_schedule(uuid,text)',
        'resolve_stalled_plan_change(uuid,uuid,text)',
        'subscription_terms_for_invoice(uuid,text,timestamp with time zone)',
        'sweep_plan_changes(timestamp with time zone)',
        'withdraw_plan_change(uuid,text,uuid,text)',
      ].sort(),
    );
    // Old signatures gone (no overload), new ones present.
    expect(Object.keys(got).filter((k) => k.startsWith('observe_subscription('))).toHaveLength(1);
    expect(Object.keys(got).filter((k) => k.startsWith('record_invoice_paid('))).toHaveLength(1);
    expect(Object.keys(got).filter((k) => k.startsWith('record_invoice_non_standard('))).toHaveLength(1);
    expect(Object.keys(got).filter((k) => k.startsWith('record_payment_failed('))).toHaveLength(1);
    const tables = async (d: Db) =>
      (await d.sql(`select tablename from pg_tables where schemaname = 'public' order by 1`)).map(
        (r) => (r as { tablename: string }).tablename,
      );
    const [t1, t0] = [await tables(db), await tables(ref)];
    expect(t1.filter((t) => !t0.includes(t))).toEqual(['plan_change_requests', 'subscription_terms']);
    expect(t0.filter((t) => !t1.includes(t))).toEqual([]);
    expect(await rows(db)).toEqual(await rows(ref));
    expect(await db.sql(`select key, enabled from app.feature_flags where key = 'plan_changes'`)).toEqual([
      { key: 'plan_changes', enabled: false },
    ]);
  });

  it('backfills one initial terms row per existing subscription, equal to its stored terms', async () => {
    const bad = await db.sql(
      `select s.id from public.subscriptions s
        where (select count(*) from public.subscription_terms t where t.subscription_id = s.id) <> 1
           or not exists (select 1 from public.subscription_terms t where t.subscription_id = s.id
                            and t.source = 'initial' and t.effective_from = s.entitlement_start
                            and t.credit_product_id = s.credit_product_id and t.interval = s.interval
                            and t.credits_per_period = s.credits_per_period)`,
    );
    expect(bad).toEqual([]);
    expect(((await db.sql(`select count(*)::int as n from public.subscription_terms`)) as { n: number }[])[0].n).toBe(
      ((await db.sql(`select count(*)::int as n from public.subscriptions`)) as { n: number }[])[0].n,
    );
  });

  it('precondition: refuses on a drifted function body and when 3800 objects already exist', async () => {
    const c = await cloneDb(ref, 's74b_pre');
    try {
      await c.sql(`create or replace function public.record_dispute(p_payment_intent text, p_charge text, p_dispute text, p_stripe_status text)
        returns jsonb language sql security definer set search_path = '' as $$ select '{}'::jsonb $$`);
      const before = await schemaDump(c);
      const r = await applyWithCli(c, await with3800());
      expect(r.code).not.toBe(0);
      expect(r.output).toMatch(/M7_4B_PRECONDITION: public\.record_dispute differs/);
      expect(await schemaDump(c)).toBe(before);
    } finally {
      if (!keep) await dropDb(c);
    }
    const d = await cloneDb(db, 's74b_pre2');
    try {
      const r = await applyWithCli(d, { ...(await with3800()), [REAPPLY_AS]: await read(M3800) });
      expect(r.code).not.toBe(0);
      expect(r.output).toMatch(/M7_4B_PRECONDITION: Stage 7\.4b objects already exist/);
    } finally {
      if (!keep) await dropDb(d);
    }
  });
});

describe('rollback of 3800 (M-2)', () => {
  it('before use restores the exact Stage 7.4a schema, bodies and grants and removes the switch; 3800 re-applies', async () => {
    const c = await cloneDb(db, 's74b_rb_empty');
    try {
      const before = await rows(c);
      const r = await applyWithCli(c, await withRollback());
      if (r.code !== 0) console.log(r.output);
      expect(r.code).toBe(0);
      // pg_dump includes every GRANT/REVOKE, so equality covers the ACLs (S-6 against 3700).
      expect(await schemaDump(c)).toBe(await schemaDump(ref));
      expect(await functionDefs(c)).toEqual(await functionDefs(ref));
      expect(await rows(c)).toEqual(before);
      expect(await c.sql(`select key from app.feature_flags where key = 'plan_changes'`)).toEqual([]);
      const acl = await c.sql(
        `select p.proname,
                exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
                         where x.grantee = 0 and x.privilege_type = 'EXECUTE') as public_exec,
                has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
                has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth,
                has_function_privilege('service_role', p.oid, 'EXECUTE') as service
           from pg_proc p where p.pronamespace = 'public'::regnamespace
            and p.proname in ('observe_subscription', 'record_invoice_paid', 'record_invoice_non_standard',
                              'record_payment_failed', 'record_charge_refund', 'record_dispute')
          order by 1`,
      );
      expect(acl).toHaveLength(6);
      for (const a of acl) expect(a).toMatchObject({ public_exec: false, anon: false, auth: false, service: true });
      const again = await applyWithCli(c, { ...(await withRollback()), [REAPPLY_AS]: await read(M3800) });
      if (again.code !== 0) console.log(again.output);
      expect(again.code).toBe(0);
      expect(await functionDefs(c)).toEqual(await functionDefs(db));
    } finally {
      if (!keep) await dropDb(c);
    }
  });

  // Test-mode price links for the clone (the tier rows of m7_base have none; never referenced yet).
  const prices = (d: Db) =>
    d.sql(`update public.credit_products set stripe_price_id = 'price_m74b_' || key
            where key in ('plan_starter', 'plan_business') and stripe_price_id is null`);
  const cases: Record<string, (d: Db) => Promise<void>> = {
    'a pending request': async (d) => {
      await prices(d);
      const s = await subscription(d, '2099-01-01T00:00:00Z', '2099-02-01T00:00:00Z');
      await d.sql(`update app.feature_flags set enabled = true where key = 'plan_changes'`);
      await d.sql(
        `select public.begin_plan_change($1, $2, 'plan_business', null, gen_random_uuid(),
           jsonb_build_object('subscription_id', $3::text, 'status', 'active', 'price', (select stripe_price_id from public.credit_products where key = 'plan_starter'),
             'anchor', '2099-01-01T00:00:00Z', 'current_period_end', '2099-02-01T00:00:00Z', 'schedule', null))`,
        [s.org, s.user, s.sub],
      );
      await d.sql(`update app.feature_flags set enabled = false where key = 'plan_changes'`);
    },
    'an accepted plan change (request and plan_change terms row)': async (d) => {
      await prices(d);
      const s = await subscription(d, '2099-01-01T00:00:00Z', '2099-02-01T00:00:00Z');
      await d.sql(`update app.feature_flags set enabled = true where key = 'plan_changes'`);
      const r = (
        (await d.sql(
          `select public.begin_plan_change($1, $2, 'plan_business', null, gen_random_uuid(),
             jsonb_build_object('subscription_id', $3::text, 'status', 'active', 'price', (select stripe_price_id from public.credit_products where key = 'plan_starter'),
               'anchor', '2099-01-01T00:00:00Z', 'current_period_end', '2099-02-01T00:00:00Z', 'schedule', null)) as v`,
          [s.org, s.user, s.sub],
        )) as { v: { request_id: string } }[]
      )[0].v.request_id;
      await d.sql(`select public.record_plan_change_schedule($1, 'sub_sched_m74b')`, [r]);
      await d.sql(`select public.confirm_plan_change($1, 'sub_sched_m74b')`, [r]);
      await d.sql(`update app.feature_flags set enabled = false where key = 'plan_changes'`);
      await d.sql(
        `select public.observe_subscription($1, $2, (select stripe_price_id from public.credit_products where key = 'plan_business'), 'plan_business', 'active', '2099-01-01T00:00:00Z',
           '2099-02-01T00:00:00Z', '2099-03-01T00:00:00Z', false, null, 'webhook', 'evt_m74b', 'sub_sched_m74b')`,
        [s.org, s.sub],
      );
      const t = await d.sql(`select count(*)::int as n from public.subscription_terms where source = 'plan_change'`);
      expect(t).toEqual([{ n: 1 }]);
    },
  };

  for (const [name, add] of Object.entries(cases)) {
    it(`refused with ${name}; every object and row intact`, async () => {
      const c = await cloneDb(db, `s74b_rb_${Object.keys(cases).indexOf(name)}`);
      try {
        await add(c);
        const before = {
          schema: await schemaDump(c),
          fns: await functionDefs(c),
          rows: await rows(c),
          requests: await c.sql(`select * from public.plan_change_requests order by id`),
          terms: await c.sql(`select * from public.subscription_terms order by id`),
          flag: await c.sql(`select key, enabled from app.feature_flags where key = 'plan_changes'`),
        };
        const r = await applyWithCli(c, await withRollback());
        expect(r.code).not.toBe(0);
        expect(r.output).toMatch(/ERROR: M7_4B_ROLLBACK_CHECK_FAILED/);
        expect(await schemaDump(c)).toBe(before.schema);
        expect(await functionDefs(c)).toEqual(before.fns);
        expect(await rows(c)).toEqual(before.rows);
        expect(await c.sql(`select * from public.plan_change_requests order by id`)).toEqual(before.requests);
        expect(await c.sql(`select * from public.subscription_terms order by id`)).toEqual(before.terms);
        expect(await c.sql(`select key, enabled from app.feature_flags where key = 'plan_changes'`)).toEqual(
          before.flag,
        );
      } finally {
        if (!keep) await dropDb(c);
      }
    });
  }
});
