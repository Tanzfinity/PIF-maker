/**
 * Stage 7.3c (docs/reviews/milestone-7-stage-3c-implementation-report.md §4): migration 3600 (Stripe
 * price-link guard, audit finding F2) and its rollback, applied by the Supabase CLI to throwaway
 * clones of m7_base with 3100–3500 first. LOCAL stack only (M7_MIGRATION=1); not part of CI.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyWithCli,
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
