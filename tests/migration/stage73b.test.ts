/**
 * Stage 7.3b (docs/reviews/milestone-7-stage-3b-implementation-report.md §4): migration 3500 and its
 * rollback, applied by the Supabase CLI to throwaway clones of m7_base with 3100–3400 first. LOCAL
 * stack only (M7_MIGRATION=1); not part of CI.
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
const ROLLBACK_AS = '20261217003501_rollback_3500.sql';
const REAPPLY_AS = '20261217003502_reapply_3500.sql';
const keep = process.env.M7_KEEP === '1';

const read = (f: string) => readRepo(`supabase/migrations/${f}`);
const rb3500 = () => readRepo('supabase/rollback/20261217003500_catalogue_tiers.down.sql');
const base = async () => ({ ...(await stage72Files()), [M3400]: await read(M3400) });
const withRollback = async () => ({ ...(await base()), [M3500]: await read(M3500), [ROLLBACK_AS]: await rb3500() });

let ref: Db; // 3100–3400 (the accepted Stage 7.3a schema)
let db: Db; // the same plus 3500

const catalogue = (d: Db) =>
  d.sql(`select key, kind::text, credits, amount_minor, interval::text, active, sellable, stripe_price_id
           from public.credit_products order by key`);
const billingRows = async (d: Db) => ({
  subscriptions: await d.sql(`select count(*)::int as n from public.subscriptions`),
  payments: await d.sql(`select count(*)::int as n from public.payments`),
  checkouts: await d.sql(`select count(*)::int as n from public.checkout_sessions`),
  ledger: await d.sql(`select count(*)::int as n from public.credit_transactions`),
});

beforeAll(async () => {
  ref = await createDb('s73b_ref');
  db = await createDb('s73b');
  const a = await applyWithCli(ref, await base());
  const b = await applyWithCli(db, { ...(await base()), [M3500]: await read(M3500) });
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

describe('migration 3500 on the Stage 7.3a schema', () => {
  it('adds the tiers, retires the legacy plans and changes no credit or billing function', async () => {
    const [got, want] = [await functionDefs(db), await functionDefs(ref)];
    const changed = Object.keys({ ...got, ...want })
      .filter((k) => got[k] !== want[k])
      .sort();
    // Only the two new trigger functions; no credit, lot, ledger, checkout or webhook function changes.
    expect(changed).toEqual(['app.credit_products_audit()', 'app.credit_products_terms_guard()']);
    expect(
      await db.sql(`select key, active, sellable from public.credit_products where not sellable order by key`),
    ).toEqual([
      { key: 'plan_annual', active: true, sellable: false },
      { key: 'plan_monthly', active: true, sellable: false },
    ]);
    expect(
      await db.sql(`select key, credits, amount_minor from public.credit_products
                     where key in ('plan_starter', 'plan_basic', 'plan_professional', 'plan_business') order by amount_minor`),
    ).toEqual([
      { key: 'plan_starter', credits: 5, amount_minor: 500 },
      { key: 'plan_basic', credits: 10, amount_minor: 700 },
      { key: 'plan_professional', credits: 20, amount_minor: 1000 },
      { key: 'plan_business', credits: 40, amount_minor: 1400 },
    ]);
    expect(
      await db.sql(
        `select key, enabled from app.feature_flags where enabled and key in ('credit_rollover', 'signup_credits')`,
      ),
    ).toEqual([]);
  });

  it('the rollback is refused once a tier is linked to Stripe or referenced, and changes nothing', async () => {
    await db.sql(`update public.credit_products set stripe_price_id = 'price_m73b_test' where key = 'plan_basic'`);
    const before = await schemaDump(db);
    const rows = await catalogue(db);
    const r = await applyWithCli(db, await withRollback());
    expect(r.code).not.toBe(0);
    expect(r.output).toMatch(/ERROR: M7_3B_ROLLBACK_CHECK_FAILED: a tier product is linked to Stripe/);
    expect(await schemaDump(db)).toBe(before);
    expect(await catalogue(db)).toEqual(rows);
    await db.sql(`update public.credit_products set stripe_price_id = null where key = 'plan_basic'`);
  });

  it('the rollback restores the exact Stage 7.3a schema and catalogue, keeps billing rows and audit; 3500 re-applies', async () => {
    const counts = await billingRows(db);
    const audit = await db.sql(`select count(*)::int as n from public.audit_logs`);
    const r = await applyWithCli(db, await withRollback());
    if (r.code !== 0) console.log(r.output);
    expect(r.code).toBe(0);
    expect(await schemaDump(db)).toBe(await schemaDump(ref));
    expect(await catalogue(db)).toEqual(await catalogue(ref));
    expect(await billingRows(db)).toEqual(counts);
    // Audit rows written under 3500 are kept; the four tier deletions and the two legacy re-offers are
    // recorded.
    const after = (await db.sql(`select count(*)::int as n from public.audit_logs`)) as { n: number }[];
    expect(after[0].n).toBe((audit as { n: number }[])[0].n + 6);

    const again = await applyWithCli(db, { ...(await withRollback()), [REAPPLY_AS]: await read(M3500) });
    if (again.code !== 0) console.log(again.output);
    expect(again.code).toBe(0);
    expect(await db.sql(`select count(*)::int as n from public.credit_products where active and sellable`)).toEqual([
      { n: 8 },
    ]);
  });
});
