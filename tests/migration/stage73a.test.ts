/**
 * Stage 7.3a (docs/reviews/milestone-7-stage-3a-implementation-report.md §3): migration 3400 and its
 * rollback, applied by the Supabase CLI to throwaway clones of m7_base with 3100, 3200 and 3300
 * first. LOCAL stack only (M7_MIGRATION=1); not part of CI.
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

const MIGRATION_3400 = '20261217003400_catalogue_offered.sql';
const ROLLBACK_AS = '20261217003401_rollback_3400.sql';
const REAPPLY_AS = '20261217003402_reapply_3400.sql';
const keep = process.env.M7_KEEP === '1';

const m3400 = () => readRepo(`supabase/migrations/${MIGRATION_3400}`);
const rb3400 = () => readRepo('supabase/rollback/20261217003400_catalogue_offered.down.sql');

let ref: Db; // 3100 + 3200 + 3300 (the accepted Stage 7.2 schema)
let db: Db; // the same plus 3400

beforeAll(async () => {
  ref = await createDb('s73a_ref');
  db = await createDb('s73a');
  const a = await applyWithCli(ref, await stage72Files());
  const b = await applyWithCli(db, { ...(await stage72Files()), [MIGRATION_3400]: await m3400() });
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

describe('migration 3400 on the Stage 7.2 schema', () => {
  it('adds only the column, the constraint, product_offered and the record_checkout_session check', async () => {
    const [got, want] = [await functionDefs(db), await functionDefs(ref)];
    const changed = Object.keys({ ...got, ...want })
      .filter((k) => got[k] !== want[k])
      .sort();
    expect(changed).toEqual([
      'product_offered(text)',
      'record_checkout_session(uuid,uuid,text,text,text,boolean,timestamp with time zone)',
    ]);
    expect(await db.sql(`select key from public.credit_products where not sellable`)).toEqual([]);
    expect(
      await db.sql(
        `select key, enabled from app.feature_flags where enabled and key in ('credit_rollover', 'signup_credits')`,
      ),
    ).toEqual([]);
  });

  it('the rollback is refused while a product is retired, and changes nothing', async () => {
    await db.sql(`update public.credit_products set sellable = false where key = 'credits_1'`);
    const before = await schemaDump(db);
    const r = await applyWithCli(db, {
      ...(await stage72Files()),
      [MIGRATION_3400]: await m3400(),
      [ROLLBACK_AS]: await rb3400(),
    });
    expect(r.code).not.toBe(0);
    expect(r.output).toMatch(/ERROR: M7_3A_ROLLBACK_CHECK_FAILED: a product is not sellable/);
    expect(await schemaDump(db)).toBe(before);
    await db.sql(`update public.credit_products set sellable = true where key = 'credits_1'`);
  });

  it('the rollback restores the exact Stage 7.2 schema and keeps every row; 3400 re-applies', async () => {
    const rows = await db.sql(`select key, active, credits, amount_minor from public.credit_products order by key`);
    const r = await applyWithCli(db, {
      ...(await stage72Files()),
      [MIGRATION_3400]: await m3400(),
      [ROLLBACK_AS]: await rb3400(),
    });
    if (r.code !== 0) console.log(r.output);
    expect(r.code).toBe(0);
    expect(await schemaDump(db)).toBe(await schemaDump(ref));
    expect(await db.sql(`select key, active, credits, amount_minor from public.credit_products order by key`)).toEqual(
      rows,
    );

    const again = await applyWithCli(db, {
      ...(await stage72Files()),
      [MIGRATION_3400]: await m3400(),
      [ROLLBACK_AS]: await rb3400(),
      [REAPPLY_AS]: await m3400(),
    });
    if (again.code !== 0) console.log(again.output);
    expect(again.code).toBe(0);
    expect(await db.sql(`select count(*)::int as n from public.credit_products where sellable`)).toEqual([{ n: 6 }]);
  });
});
