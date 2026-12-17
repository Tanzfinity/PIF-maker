/**
 * Stage 7.3c (docs/reviews/milestone-7-stage-3c-implementation-report.md §4): migration 3600 (Stripe
 * price-link guard, audit finding F2) and its rollback, applied by the Supabase CLI to throwaway
 * clones of m7_base with 3100–3500 first. LOCAL stack only (M7_MIGRATION=1); not part of CI.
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
const ROLLBACK_AS = '20261217003601_rollback_3600.sql';
const REAPPLY_AS = '20261217003602_reapply_3600.sql';
const keep = process.env.M7_KEEP === '1';

const read = (f: string) => readRepo(`supabase/migrations/${f}`);
const rb3600 = () => readRepo('supabase/rollback/20261217003600_price_link_guard.down.sql');
const base = async () => ({ ...(await stage72Files()), [M3400]: await read(M3400), [M3500]: await read(M3500) });
const withRollback = async () => ({ ...(await base()), [M3600]: await read(M3600), [ROLLBACK_AS]: await rb3600() });

let ref: Db; // 3100–3500 (the Stage 7.3b schema)
let db: Db; // the same plus 3600

const catalogue = (d: Db) =>
  d.sql(`select key, kind::text, credits, amount_minor, interval::text, active, sellable, stripe_price_id, stripe_livemode
           from public.credit_products order by key`);
const billingRows = async (d: Db) => ({
  subscriptions: await d.sql(`select count(*)::int as n from public.subscriptions`),
  payments: await d.sql(`select count(*)::int as n from public.payments`),
  checkouts: await d.sql(`select count(*)::int as n from public.checkout_sessions`),
  ledger: await d.sql(`select count(*)::int as n from public.credit_transactions`),
  audit: await d.sql(`select count(*)::int as n from public.audit_logs`),
});

beforeAll(async () => {
  ref = await createDb('s73c_ref');
  db = await createDb('s73c');
  const a = await applyWithCli(ref, await base());
  const b = await applyWithCli(db, { ...(await base()), [M3600]: await read(M3600) });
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

describe('migration 3600 on the Stage 7.3b schema', () => {
  it('adds only the guard: no function, catalogue value or switch changes', async () => {
    const [got, want] = [await functionDefs(db), await functionDefs(ref)];
    const changed = Object.keys({ ...got, ...want })
      .filter((k) => got[k] !== want[k])
      .sort();
    expect(changed).toEqual(['app.credit_products_price_guard()']);
    expect(await catalogue(db)).toEqual(await catalogue(ref));
    expect(await billingRows(db)).toEqual(await billingRows(ref));
    expect(
      await db.sql(`select key from app.feature_flags where enabled and key in ('credit_rollover', 'signup_credits')`),
    ).toEqual([]);
  });

  it('first link and a correction of an unreferenced product are still allowed', async () => {
    await db.sql(
      `update public.credit_products set stripe_price_id = 'price_m73cA', stripe_livemode = false where key = 'plan_basic'`,
    );
    await db.sql(`update public.credit_products set stripe_price_id = 'price_m73cB' where key = 'plan_basic'`);
    expect(await db.sql(`select public.product_for_stripe_price('price_m73cB') as k`)).toEqual([{ k: 'plan_basic' }]);
    await db.sql(
      `update public.credit_products set stripe_price_id = null, stripe_livemode = null where key = 'plan_basic'`,
    );
  });

  it('the rollback restores the exact Stage 7.3b schema, keeps every row; 3600 re-applies', async () => {
    const counts = await billingRows(db);
    const rows = await catalogue(db);
    const r = await applyWithCli(db, await withRollback());
    if (r.code !== 0) console.log(r.output);
    expect(r.code).toBe(0);
    expect(await schemaDump(db)).toBe(await schemaDump(ref));
    expect(await catalogue(db)).toEqual(rows);
    expect(await billingRows(db)).toEqual(counts);

    const again = await applyWithCli(db, { ...(await withRollback()), [REAPPLY_AS]: await read(M3600) });
    if (again.code !== 0) console.log(again.output);
    expect(again.code).toBe(0);
    expect(await functionDefs(db)).toHaveProperty(['app.credit_products_price_guard()']);
  });
});

// Rollback-safety correction (independent review of Stage 7.3c): the rollback refuses, before
// dropping anything, while a product linked to a Stripe price is referenced by billing records.
// Each case runs on its own clone of `db` (3100–3600 applied; the earlier rollback and re-apply are
// in its history), so `db` itself is never changed here.
describe('rollback of 3600: refused once billing records depend on a linked price', () => {
  const ROLLBACK_AGAIN_AS = '20261217003603_rollback_3600_again.sql';
  const rollbackAgain = async () => ({
    ...(await withRollback()),
    [REAPPLY_AS]: await read(M3600),
    [ROLLBACK_AGAIN_AS]: await rb3600(),
  });
  const guard = async (d: Db) => ({
    fn: await d.sql(`select to_regprocedure('app.credit_products_price_guard()') is not null as present`),
    trigger: await d.sql(
      `select tgname from pg_trigger where tgrelid = 'public.credit_products'::regclass
        and tgname = 'credit_products_price_guard'`,
    ),
  });
  async function organisation(d: Db) {
    const user = randomUUID();
    await d.sql(
      `insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at)
       values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, '{}', now(), now())`,
      [user, `m73c-${user}@example.test`],
    );
    const rows = (await d.sql(`select organisation_id from public.organisation_members where user_id = $1`, [
      user,
    ])) as { organisation_id: string }[];
    return { user, org: rows[0].organisation_id };
  }
  const product = async (d: Db, key: string) =>
    ((await d.sql(`select id from public.credit_products where key = $1`, [key])) as { id: string }[])[0].id;

  // One reference of each type, on a product whose Stripe price is linked.
  const references: Record<string, (d: Db) => Promise<void>> = {
    'checkout_sessions.product_key': async (d) => {
      const o = await organisation(d);
      await d.sql(
        `insert into public.checkout_sessions (organisation_id, stripe_checkout_session_id, mode, product_key,
                                              livemode, expires_at, created_by)
         values ($1, 'cs_test_m73c_rb', 'subscription', 'plan_basic', false, now() + interval '30 minutes', $2)`,
        [o.org, o.user],
      );
    },
    'subscriptions.credit_product_id': async (d) => {
      const o = await organisation(d);
      await d.sql(
        `insert into public.subscriptions (organisation_id, stripe_subscription_id, credit_product_id, status,
                                          interval, billing_cycle_anchor, entitlement_start, credits_per_period)
         values ($1, 'sub_m73c_rb', $2, 'active', 'month', now(), now(), 10)`,
        [o.org, await product(d, 'plan_basic')],
      );
    },
    'payments.credit_product_id': async (d) => {
      const o = await organisation(d);
      await d.sql(
        `insert into public.payments (organisation_id, kind, status, credit_product_id, stripe_checkout_session_id)
         values ($1, 'credit_pack', 'pending', $2, 'cs_test_m73c_rb_pay')`,
        [o.org, await product(d, 'plan_basic')],
      );
    },
  };

  for (const [name, addReference] of Object.entries(references)) {
    it(`refused while ${name} references a linked product; trigger, function and schema unchanged`, async () => {
      const c = await cloneDb(db, `s73c_rb_${name.split('.')[0]}`);
      try {
        await c.sql(`update public.credit_products set stripe_price_id = 'price_m73crb', stripe_livemode = false
                      where key = 'plan_basic'`);
        await addReference(c);
        const before = { schema: await schemaDump(c), rows: await catalogue(c), billing: await billingRows(c) };
        const r = await applyWithCli(c, await rollbackAgain());
        expect(r.code).not.toBe(0);
        expect(r.output).toMatch(
          /ERROR: M7_3C_ROLLBACK_CHECK_FAILED: a product linked to a Stripe price is referenced by billing records/,
        );
        expect(await guard(c)).toEqual({
          fn: [{ present: true }],
          trigger: [{ tgname: 'credit_products_price_guard' }],
        });
        expect(await schemaDump(c)).toBe(before.schema);
        expect(await catalogue(c)).toEqual(before.rows);
        expect(await billingRows(c)).toEqual(before.billing);
        // The guard still works after the refusal.
        await expect(
          c.sql(`update public.credit_products set stripe_price_id = 'price_m73crb2' where key = 'plan_basic'`),
        ).rejects.toThrow(/PRICE_LINKED/);
      } finally {
        if (!keep) await dropDb(c);
      }
    });
  }

  it('permitted pre-sale: references only to unlinked products, linked products unreferenced; removes only the trigger and function', async () => {
    const c = await cloneDb(db, 's73c_rb_presale');
    try {
      // plan_professional is referenced but has no Stripe price; plan_basic is linked but unreferenced.
      const o = await organisation(c);
      await c.sql(
        `insert into public.checkout_sessions (organisation_id, stripe_checkout_session_id, mode, product_key,
                                              livemode, expires_at, created_by)
         values ($1, 'cs_test_m73c_presale', 'subscription', 'plan_professional', false, now() + interval '30 minutes', $2)`,
        [o.org, o.user],
      );
      await c.sql(`update public.credit_products set stripe_price_id = 'price_m73cps', stripe_livemode = false
                    where key = 'plan_basic'`);
      const fnsBefore = await functionDefs(c);
      const rows = await catalogue(c);
      const counts = await billingRows(c);
      const r = await applyWithCli(c, await rollbackAgain());
      if (r.code !== 0) console.log(r.output);
      expect(r.code).toBe(0);
      expect(await guard(c)).toEqual({ fn: [{ present: false }], trigger: [] });
      const fnsAfter = await functionDefs(c);
      expect(
        Object.keys({ ...fnsBefore, ...fnsAfter })
          .filter((k) => fnsBefore[k] !== fnsAfter[k])
          .sort(),
      ).toEqual(['app.credit_products_price_guard()']);
      expect(await schemaDump(c)).toBe(await schemaDump(ref));
      expect(await catalogue(c)).toEqual(rows);
      expect(await billingRows(c)).toEqual(counts);
    } finally {
      if (!keep) await dropDb(c);
    }
  });
});
