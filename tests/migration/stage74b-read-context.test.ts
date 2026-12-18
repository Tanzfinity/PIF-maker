/**
 * Stage 7.4b performance correction (docs/reviews/milestone-7-stage-4b-performance-correction-
 * specification.md §F, §H T-16; owner decision U-2): migration 3850 (invoice read context), its
 * rollback and the refusal added to the 3800 rollback, applied by the Supabase CLI to throwaway
 * clones of m7_base with 3100–3800 first. LOCAL stack only (M7_MIGRATION=1); not part of CI, as for
 * 3100–3800. Rollbacks applied as migrations use versions after 3850, never the 3900 range (OD-2b).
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
  migrationVersions,
  readRepo,
  schemaDump,
  stage72Files,
  type Db,
} from './harness';

const M = (f: string) => readRepo(`supabase/migrations/${f}`);
const M3850 = '20261218003850_invoice_read_context.sql';
const rb3850 = () => readRepo('supabase/rollback/20261218003850_invoice_read_context.down.sql');
const rb3800 = () => readRepo('supabase/rollback/20261217003800_plan_changes.down.sql');
const C1 = 'subscription_observation_context(uuid,text,text)';
const C2 = 'invoice_classification_context(uuid,text,text[],timestamp with time zone[],timestamp with time zone)';
const keep = process.env.M7_KEEP === '1';

const upTo3700 = async () => ({
  ...(await stage72Files()),
  '20261217003400_catalogue_offered.sql': await M('20261217003400_catalogue_offered.sql'),
  '20261217003500_catalogue_tiers.sql': await M('20261217003500_catalogue_tiers.sql'),
  '20261217003600_price_link_guard.sql': await M('20261217003600_price_link_guard.sql'),
  '20261217003700_subscription_change_safety.sql': await M('20261217003700_subscription_change_safety.sql'),
});
const upTo3800 = async () => ({
  ...(await upTo3700()),
  '20261217003800_plan_changes.sql': await M('20261217003800_plan_changes.sql'),
});
const with3850 = async () => ({ ...(await upTo3800()), [M3850]: await M(M3850) });

let ref: Db; // the 7.4b schema (3100–3800) with one subscription
let db: Db; // the same plus 3850

const rows = async (d: Db) => ({
  subscriptions: await d.sql(`select * from public.subscriptions order by id`),
  terms: await d.sql(`select * from public.subscription_terms order by id`),
  requests: await d.sql(`select * from public.plan_change_requests order by id`),
  payments: await d.sql(`select * from public.payments order by id`),
  ledger: await d.sql(`select * from public.credit_transactions order by id`),
  catalogue: await d.sql(`select * from public.credit_products order by key`),
  switches: await d.sql(`select key, enabled from app.feature_flags order by key`),
});
const snapshot = async (d: Db) => ({
  schema: await schemaDump(d),
  fns: await functionDefs(d),
  rows: await rows(d),
  versions: await migrationVersions(d),
});

async function subscription(d: Db) {
  const user = randomUUID();
  await d.sql(
    `insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at)
     values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, '{}', now(), now())`,
    [user, `m74bp-${user}@example.test`],
  );
  const org = (
    (await d.sql(`select organisation_id from public.organisation_members where user_id = $1`, [user])) as {
      organisation_id: string;
    }[]
  )[0].organisation_id;
  const sub = `sub_m74bp_${randomUUID().slice(0, 8)}`;
  await d.sql(
    `select public.sync_subscription($1, $2, 'plan_starter', 'active', '2099-01-01T00:00:00Z', '2099-01-01T00:00:00Z',
       '2099-02-01T00:00:00Z', false, null)`,
    [org, sub],
  );
  return { org, sub };
}

let s: { org: string; sub: string };

beforeAll(async () => {
  ref = await createDb('s74bp_ref');
  const a = await applyWithCli(ref, await upTo3800());
  if (a.code !== 0) console.log(a.output);
  expect(a.code).toBe(0);
  s = await subscription(ref);
  db = await cloneDb(ref, 's74bp');
  const b = await applyWithCli(db, await with3850());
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

describe('migration 3850 on the Stage 7.4b schema (T-16)', () => {
  it('adds exactly the two functions; no table, column, index, trigger, policy, row or switch changes', async () => {
    const [got, want] = [await functionDefs(db), await functionDefs(ref)];
    const changed = Object.keys({ ...got, ...want })
      .filter((k) => got[k] !== want[k])
      .sort();
    expect(changed).toEqual([C2, C1].sort());
    expect(want[C1]).toBeUndefined();
    expect(want[C2]).toBeUndefined();
    expect(await rows(db)).toEqual(await rows(ref));
    // The schema dump differs only by the two functions and their ACL lines.
    const strip = (dump: string) =>
      dump
        .split(/\n(?=--\n-- Name: )/)
        .filter((b) => !/(subscription_observation_context|invoice_classification_context)/.test(b))
        .join('\n');
    expect(strip(await schemaDump(db))).toBe(strip(await schemaDump(ref)));
    expect(await migrationVersions(db)).toContain('20261218003850');
  });

  it('works on the migrated data: C-1 and C-2 return the stored subscription and its initial terms', async () => {
    const c1 = (await db.sql(`select public.subscription_observation_context($1, $2, 'price_none') as v`, [
      s.org,
      s.sub,
    ])) as {
      v: Record<string, unknown>;
    }[];
    expect(c1[0].v).toMatchObject({
      stored: true,
      conflict: false,
      open_request: null,
      open_request_count: 0,
      product_key: null,
    });
    const c2 = (await db.sql(
      `select public.invoice_classification_context($1, $2, array[]::text[], array[]::timestamptz[], '2099-01-01T00:00:00Z') as v`,
      [s.org, s.sub],
    )) as { v: { terms: Record<string, unknown>; period_line: number | null } }[];
    expect(c2[0].v.period_line).toBeNull();
    expect(c2[0].v.terms).toMatchObject({ product_key: 'plan_starter', source: 'initial' });
  });
});

describe('preconditions refuse and change nothing', () => {
  it('3850 on the Stage 7.4a schema (3800 absent) refuses', async () => {
    const c = await createDb('s74bp_pre_a');
    try {
      expect((await applyWithCli(c, await upTo3700())).code).toBe(0);
      // The 7.4a schema has no 3800 tables: compare schema, functions and versions.
      const snap = async () => ({
        schema: await schemaDump(c),
        fns: await functionDefs(c),
        versions: await migrationVersions(c),
      });
      const before = await snap();
      const r = await applyWithCli(c, { ...(await upTo3700()), [M3850]: await M(M3850) });
      expect(r.code).not.toBe(0);
      expect(r.output).toMatch(/ERROR: M7_4B_PERF_PRECONDITION: migration 20261217003800 must be applied first/);
      expect(await snap()).toEqual(before);
    } finally {
      if (!keep) await dropDb(c);
    }
  });

  it('3850 with a switch on refuses', async () => {
    const c = await cloneDb(ref, 's74bp_pre_b');
    try {
      await c.sql(`update app.feature_flags set enabled = true where key = 'plan_changes'`);
      const before = await snapshot(c);
      const r = await applyWithCli(c, await with3850());
      expect(r.code).not.toBe(0);
      expect(r.output).toMatch(
        /ERROR: M7_4B_PERF_PRECONDITION: plan_changes, credit_rollover and signup_credits must be off/,
      );
      expect(await snapshot(c)).toEqual(before);
    } finally {
      if (!keep) await dropDb(c);
    }
  });

  it('the 3850 rollback without 3850 applied refuses', async () => {
    const c = await cloneDb(ref, 's74bp_pre_c');
    try {
      const before = await snapshot(c);
      const r = await applyWithCli(c, { ...(await upTo3800()), '20261218003851_rollback_3850.sql': await rb3850() });
      expect(r.code).not.toBe(0);
      expect(r.output).toMatch(
        /ERROR: M7_4B_PERF_ROLLBACK_CHECK_FAILED: the 3850 read-context functions are not both present/,
      );
      expect(await snapshot(c)).toEqual(before);
    } finally {
      if (!keep) await dropDb(c);
    }
  });
});

describe('U-2 and rollback order (T-16)', () => {
  it('the 3800 rollback refuses while 3850 is applied; the database is unchanged', async () => {
    const c = await cloneDb(db, 's74bp_u2');
    try {
      const before = await snapshot(c);
      const r = await applyWithCli(c, {
        ...(await with3850()),
        '20261218003851_rollback_3800.sql': await rb3800(),
      });
      expect(r.code).not.toBe(0);
      expect(r.output).toMatch(
        /ERROR: M7_4B_ROLLBACK_CHECK_FAILED: migration 20261218003850 \(invoice read context\) is applied; roll back 20261218003850 first/,
      );
      expect(await snapshot(c)).toEqual(before);
      // With only one of the two functions present the guard still refuses.
      await c.sql(
        `drop function public.invoice_classification_context(uuid, text, text[], timestamptz[], timestamptz)`,
      );
      const one = await snapshot(c);
      const r2 = await applyWithCli(c, {
        ...(await with3850()),
        '20261218003851_rollback_3800.sql': await rb3800(),
      });
      expect(r2.code).not.toBe(0);
      expect(r2.output).toMatch(/roll back 20261218003850 first/);
      expect(await snapshot(c)).toEqual(one);
    } finally {
      if (!keep) await dropDb(c);
    }
  });

  it('rollback 3850 restores the 7.4b schema exactly; re-application works; then 3800 rolls back', async () => {
    const c = await cloneDb(db, 's74bp_rb');
    try {
      const files = { ...(await with3850()), '20261218003851_rollback_3850.sql': await rb3850() };
      const r = await applyWithCli(c, files);
      if (r.code !== 0) console.log(r.output);
      expect(r.code).toBe(0);
      expect(await functionDefs(c)).toEqual(await functionDefs(ref));
      expect(await schemaDump(c)).toBe(await schemaDump(ref));
      expect(await rows(c)).toEqual(await rows(ref));

      // Re-application (as a new version) passes its postconditions and gives the same functions.
      const again = { ...files, '20261218003852_reapply_3850.sql': await M(M3850) };
      const r2 = await applyWithCli(c, again);
      if (r2.code !== 0) console.log(r2.output);
      expect(r2.code).toBe(0);
      expect(await functionDefs(c)).toEqual(await functionDefs(db));
      expect(await rows(c)).toEqual(await rows(ref));

      // Rolled back again, the 3800 rollback now succeeds (no request, no plan_change terms).
      const order = {
        ...again,
        '20261218003853_rollback_3850.sql': await rb3850(),
        '20261218003854_rollback_3800.sql': await rb3800(),
      };
      const r3 = await applyWithCli(c, order);
      if (r3.code !== 0) console.log(r3.output);
      expect(r3.code).toBe(0);
      const fns = await functionDefs(c);
      expect(
        Object.keys(fns).filter((k) =>
          /subscription_observation_context|invoice_classification_context|subscription_terms_for_invoice/.test(k),
        ),
      ).toEqual([]);
      expect(await c.sql(`select to_regclass('public.plan_change_requests') as t`)).toEqual([{ t: null }]);
      expect(await migrationVersions(c)).not.toContain('20261218003900');
    } finally {
      if (!keep) await dropDb(c);
    }
  });
});
