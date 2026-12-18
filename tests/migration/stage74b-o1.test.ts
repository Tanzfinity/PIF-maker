/**
 * Stage 7.4b Option O-1 (spec revision 6, §11, §13 O-T1, O-T2): migration 3860, its rollback and
 * the O1-D5 refusal in the 3850 rollback, applied by the Supabase CLI to throwaway clones of
 * m7_base with 3100–3850 first. LOCAL stack only (M7_MIGRATION=1). Rollbacks applied as
 * migrations use versions after 3860, never the 3900 range (OD-2b).
 */
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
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
import { FILES_74, M3860 } from './o1-twins';

const M = (f: string) => readRepo(`supabase/migrations/${f}`);
const rb3860 = () => readRepo('supabase/rollback/20261218003860_invoice_write_classification.down.sql');
const rb3850 = () => readRepo('supabase/rollback/20261218003850_invoice_read_context.down.sql');
const rb3800 = () => readRepo('supabase/rollback/20261217003800_plan_changes.down.sql');
const keep = process.env.M7_KEEP === '1';
const FIVE = [
  'record_subscription_invoice_paid(uuid,text,text,jsonb,jsonb,jsonb,boolean,text)',
  'record_subscription_invoice_failed(uuid,text,text,jsonb,jsonb,jsonb)',
  'subscription_invoice_context(uuid,text,jsonb,jsonb)',
  'classify_subscription_invoice(jsonb,jsonb,jsonb,boolean,text)',
  'billed_product_key(jsonb)',
];
const O1_NAMES =
  /(record_subscription_invoice_paid|record_subscription_invoice_failed|subscription_invoice_context|classify_subscription_invoice|billed_product_key)/;

const files = async (upTo: '3700' | '3800' | '3850' | '3860') => {
  const out = await stage72Files();
  const order = upTo === '3700' ? FILES_74.slice(0, 4) : upTo === '3800' ? FILES_74.slice(0, 5) : FILES_74;
  for (const f of order) out[f] = await M(f);
  if (upTo === '3860') out[M3860] = await M(M3860);
  return out;
};

let ref: Db; // 3100–3850 with data
let db: Db; // the same plus 3860

const rows = async (d: Db) => ({
  subscriptions: await d.sql(`select * from public.subscriptions order by id`),
  terms: await d.sql(`select * from public.subscription_terms order by id`),
  requests: await d.sql(`select * from public.plan_change_requests order by id`),
  payments: await d.sql(`select * from public.payments order by id`),
  allowances: await d.sql(`select * from public.subscription_allowances order by id`),
  ledger: await d.sql(`select * from public.credit_transactions order by id`),
  balances: await d.sql(`select * from public.credit_balances order by organisation_id`),
  audit: await d.sql(`select * from public.audit_logs order by id`),
  catalogue: await d.sql(`select * from public.credit_products order by key`),
  switches: await d.sql(`select key, enabled from app.feature_flags order by key`),
});
const snapshot = async (d: Db) => ({
  schema: await schemaDump(d),
  fns: await functionDefs(d),
  rows: await rows(d),
  versions: await migrationVersions(d),
});
const stripO1 = (dump: string) =>
  dump
    .split(/\n(?=--\n-- Name: )/)
    .filter((b) => !O1_NAMES.test(b))
    .join('\n');

async function seed(d: Db) {
  const user = randomUUID();
  await d.sql(
    `insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at)
     values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, '{}', now(), now())`,
    [user, `m74bo1-${user}@example.test`],
  );
  const org = (
    await d.sql<{ organisation_id: string }>(
      `select organisation_id from public.organisation_members where user_id = $1`,
      [user],
    )
  )[0].organisation_id;
  const sub = `sub_m74bo1_${randomUUID().slice(0, 8)}`;
  await d.sql(
    `select public.sync_subscription($1, $2, 'plan_starter', 'active', '2099-01-01T00:00:00Z', '2099-01-01T00:00:00Z',
       '2099-02-01T00:00:00Z', false, null)`,
    [org, sub],
  );
  return { org, sub };
}
let s: { org: string; sub: string };

beforeAll(async () => {
  ref = await createDb('s74bo1_ref');
  const a = await applyWithCli(ref, await files('3850'));
  if (a.code !== 0) console.log(a.output);
  expect(a.code).toBe(0);
  s = await seed(ref);
  db = await cloneDb(ref, 's74bo1');
  const b = await applyWithCli(db, await files('3860'));
  if (b.code !== 0) console.log(b.output);
  expect(b.code).toBe(0);
}, 600_000);

afterAll(async () => {
  if (!keep) {
    await dropDb(db);
    await dropDb(ref);
  }
  await closeHarness();
});

describe('O-T1 migration 3860 on the 3850 schema', () => {
  it('adds exactly the five functions; schema otherwise identical; rows unchanged; version recorded', async () => {
    const [got, want] = [await functionDefs(db), await functionDefs(ref)];
    const changed = Object.keys({ ...got, ...want })
      .filter((k) => got[k] !== want[k])
      .sort();
    expect(changed.map((k) => k.replace(/^[a-z]+\./, '')).sort()).toEqual([...FIVE].sort());
    for (const k of changed) expect(want[k]).toBeUndefined();
    expect(stripO1(await schemaDump(db))).toBe(stripO1(await schemaDump(ref)));
    expect(await rows(db)).toEqual(await rows(ref));
    expect(await migrationVersions(db)).toContain('20261218003860');
  });

  it('works on the migrated data: the failed function records a failed payment for the stored subscription', async () => {
    const c = await cloneDb(db, 's74bo1_use');
    try {
      const r = await c.sql<{ v: { product_key: string } }>(
        `select public.record_subscription_invoice_failed($1, $2, 'in_m74bo1', $3::jsonb, $4::jsonb, $5::jsonb) as v`,
        [
          s.org,
          s.sub,
          JSON.stringify([
            { price: null, start: '2099-01-01T00:00:00Z', end: '2099-02-01T00:00:00Z', proration: false, amount: 500 },
          ]),
          JSON.stringify({
            currency: 'GBP',
            total: 500,
            period_start: '2099-01-01T00:00:00Z',
            period_end: '2099-02-01T00:00:00Z',
            lines_complete: true,
          }),
          JSON.stringify({
            amount_subtotal_minor: 500,
            amount_tax_minor: 0,
            amount_total_minor: 500,
            currency: 'GBP',
            tax_mode: 'off',
            customer_country: 'GB',
            customer_type: 'consumer',
          }),
        ],
      );
      expect(r[0].v.product_key).toBe('plan_starter');
    } finally {
      if (!keep) await dropDb(c);
    }
  });
});

describe('O-T1 refusals change nothing', () => {
  it('3860 on a 3800-only schema (3850 absent) refuses', async () => {
    const c = await createDb('s74bo1_pre_a');
    try {
      expect((await applyWithCli(c, await files('3800'))).code).toBe(0);
      const before = { schema: await schemaDump(c), fns: await functionDefs(c), versions: await migrationVersions(c) };
      const r = await applyWithCli(c, { ...(await files('3800')), [M3860]: await M(M3860) });
      expect(r.code).not.toBe(0);
      expect(r.output).toMatch(/ERROR: M7_4B_O1_PRECONDITION: migration 20261218003850 must be applied first/);
      expect({ schema: await schemaDump(c), fns: await functionDefs(c), versions: await migrationVersions(c) }).toEqual(
        before,
      );
    } finally {
      if (!keep) await dropDb(c);
    }
  });

  for (const flag of ['plan_changes', 'credit_rollover', 'signup_credits']) {
    it(`3860 with ${flag} on refuses`, async () => {
      const c = await cloneDb(ref, `s74bo1_pre_${flag}`);
      try {
        await c.sql(`update app.feature_flags set enabled = true where key = $1`, [flag]);
        const before = await snapshot(c);
        const r = await applyWithCli(c, await files('3860'));
        expect(r.code).not.toBe(0);
        expect(r.output).toMatch(
          /ERROR: M7_4B_O1_PRECONDITION: plan_changes, credit_rollover and signup_credits must be off/,
        );
        expect(await snapshot(c)).toEqual(before);
      } finally {
        if (!keep) await dropDb(c);
      }
    });
  }

  const SQUATTERS: [string, string][] = [
    [
      'public.record_subscription_invoice_paid(integer)',
      'create function public.record_subscription_invoice_paid(integer) returns int language sql as $$ select 1 $$',
    ],
    [
      'public.record_subscription_invoice_failed(integer)',
      'create function public.record_subscription_invoice_failed(integer) returns int language sql as $$ select 1 $$',
    ],
    [
      'app.subscription_invoice_context(integer)',
      'create function app.subscription_invoice_context(integer) returns int language sql as $$ select 1 $$',
    ],
    [
      'app.classify_subscription_invoice(integer)',
      'create function app.classify_subscription_invoice(integer) returns int language sql as $$ select 1 $$',
    ],
    [
      'app.billed_product_key(text)',
      'create function app.billed_product_key(text) returns text language sql as $$ select $1 $$',
    ],
  ];
  for (const [name, ddl] of SQUATTERS) {
    it(`3860 with ${name} already present under another signature refuses`, async () => {
      const c = await cloneDb(ref, `s74bo1_sq_${name.replace(/[^a-z]/g, '_').slice(0, 30)}`);
      try {
        await c.sql(ddl);
        const before = await snapshot(c);
        const r = await applyWithCli(c, await files('3860'));
        expect(r.code).not.toBe(0);
        expect(r.output).toMatch(/ERROR: M7_4B_O1_PRECONDITION: an O-1 function name already exists/);
        expect(await snapshot(c)).toEqual(before);
      } finally {
        if (!keep) await dropDb(c);
      }
    });
  }

  it('the 3860 rollback without 3860 refuses', async () => {
    const c = await cloneDb(ref, 's74bo1_rb_none');
    try {
      const before = await snapshot(c);
      const r = await applyWithCli(c, { ...(await files('3850')), '20261218003861_rollback_3860.sql': await rb3860() });
      expect(r.code).not.toBe(0);
      expect(r.output).toMatch(/ERROR: M7_4B_O1_ROLLBACK_CHECK_FAILED: the five O-1 functions are not all present/);
      expect(await snapshot(c)).toEqual(before);
    } finally {
      if (!keep) await dropDb(c);
    }
  });
});

describe('O-T1 rollback, re-application and O-T2 rollback order', () => {
  it('rollback 3860 restores the 3850 schema exactly; re-application gives the same functions; then 3850 and 3800 roll back', async () => {
    const c = await cloneDb(db, 's74bo1_rb');
    try {
      const rb = { ...(await files('3860')), '20261218003861_rollback_3860.sql': await rb3860() };
      const r = await applyWithCli(c, rb);
      if (r.code !== 0) console.log(r.output);
      expect(r.code).toBe(0);
      expect(await functionDefs(c)).toEqual(await functionDefs(ref));
      expect(await schemaDump(c)).toBe(await schemaDump(ref));
      expect(await rows(c)).toEqual(await rows(ref));

      const again = { ...rb, '20261218003862_reapply_3860.sql': await M(M3860) };
      const r2 = await applyWithCli(c, again);
      if (r2.code !== 0) console.log(r2.output);
      expect(r2.code).toBe(0);
      expect(await functionDefs(c)).toEqual(await functionDefs(db));
      expect(await rows(c)).toEqual(await rows(ref));

      const order = {
        ...again,
        '20261218003863_rollback_3860.sql': await rb3860(),
        '20261218003864_rollback_3850.sql': await rb3850(),
        '20261218003865_rollback_3800.sql': await rb3800(),
      };
      const r3 = await applyWithCli(c, order);
      if (r3.code !== 0) console.log(r3.output);
      expect(r3.code).toBe(0);
      const fns = Object.keys(await functionDefs(c));
      expect(
        fns.filter(
          (k) => O1_NAMES.test(k) || /invoice_classification_context|subscription_observation_context/.test(k),
        ),
      ).toEqual([]);
      expect(await c.sql(`select to_regclass('public.plan_change_requests') as t`)).toEqual([{ t: null }]);
      expect(await migrationVersions(c)).not.toContain('20261218003900');
    } finally {
      if (!keep) await dropDb(c);
    }
  });
});

describe('O-T2 the 3850 rollback refuses while an O-1 public function exists (O1-D5)', () => {
  /** Runs the 3850 rollback in one session and transaction; returns the error and the session's setting afterwards. */
  async function rollbackInOneSession(d: Db) {
    const client = new Client({ connectionString: `postgresql://postgres:postgres@127.0.0.1:54322/${d.name}` });
    await client.connect();
    try {
      await client.query('begin');
      const e = (await client.query(await rb3850()).catch((x) => x)) as { message?: string };
      await client.query('rollback');
      const setting = (await client.query(`select current_setting('pif.m3850_rb_defs', true) as v`)).rows[0].v as
        string | null;
      return { message: e.message, setting };
    } finally {
      await client.end();
    }
  }
  const VARIANTS: [string, string[]][] = [
    [
      'the paid function only',
      ['drop function public.record_subscription_invoice_failed(uuid, text, text, jsonb, jsonb, jsonb)'],
    ],
    [
      'the failed function only',
      ['drop function public.record_subscription_invoice_paid(uuid, text, text, jsonb, jsonb, jsonb, boolean, text)'],
    ],
    ['both', []],
    [
      'a paid-named function under a different signature',
      [
        'drop function public.record_subscription_invoice_paid(uuid, text, text, jsonb, jsonb, jsonb, boolean, text)',
        'drop function public.record_subscription_invoice_failed(uuid, text, text, jsonb, jsonb, jsonb)',
        'create function public.record_subscription_invoice_paid(integer) returns int language sql as $$ select 1 $$',
      ],
    ],
    [
      'a failed-named function under a different signature',
      [
        'drop function public.record_subscription_invoice_paid(uuid, text, text, jsonb, jsonb, jsonb, boolean, text)',
        'drop function public.record_subscription_invoice_failed(uuid, text, text, jsonb, jsonb, jsonb)',
        'create function public.record_subscription_invoice_failed(text) returns int language sql as $$ select 1 $$',
      ],
    ],
  ];
  for (const [label, prep] of VARIANTS) {
    it(`${label}: refused by the CLI and in one session; snapshot identical; no pif.m3850_rb_defs left`, async () => {
      const c = await cloneDb(db, `s74bo1_g_${label.replace(/[^a-z]/g, '_').slice(0, 28)}`);
      try {
        for (const q of prep) await c.sql(q);
        const before = await snapshot(c);
        const r = await applyWithCli(c, {
          ...(await files('3860')),
          '20261218003861_rollback_3850.sql': await rb3850(),
        });
        expect(r.code).not.toBe(0);
        expect(r.output).toMatch(
          /ERROR: M7_4B_PERF_ROLLBACK_CHECK_FAILED: roll back 20261218003860 first \(O-1 invoice write functions exist\)/,
        );
        expect(await snapshot(c)).toEqual(before);
        const one = await rollbackInOneSession(c);
        expect(one.message).toBe(
          'M7_4B_PERF_ROLLBACK_CHECK_FAILED: roll back 20261218003860 first (O-1 invoice write functions exist)',
        );
        expect(one.setting ?? '').toBe('');
        expect(await snapshot(c)).toEqual(before);
      } finally {
        if (!keep) await dropDb(c);
      }
    });
  }
});
