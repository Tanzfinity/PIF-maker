/** Migration 20270102003990: who can read and write labels, and what a label can refer to. */
import { readFileSync } from 'node:fs';
import { beforeAll, expect, it } from 'vitest';
import { addMember, asAnon, asUser, createUser, errorOf, one, pool, sql, type TestUser } from './helpers';

const DOWN = readFileSync('supabase/rollback/20270102003990_product_labels.down.sql', 'utf8');
const UP = readFileSync('supabase/migrations/20270102003990_product_labels.sql', 'utf8');
let A: TestUser, B: TestUser, viewer: TestUser, product: string, formula: string, person: string, label: string;

const product_ = (org: string) =>
  one<{ id: string }>(`insert into public.products (organisation_id, name) values ($1, 'Cream') returning id`, [org]);
const insert = (user: string, org: string, productId: string, extra = '') =>
  asUser(user, (c) =>
    c.query(
      `insert into public.product_labels (organisation_id, product_id, name) values ($1, $2, 'Jar') returning id${extra}`,
      [org, productId],
    ),
  );
const set = (user: string, change: string, revision = 1, id = label) =>
  asUser(user, (c) =>
    c.query(`update public.product_labels set ${change}, revision = ${revision} where id = $1`, [id]),
  );

beforeAll(async () => {
  [A, B, viewer] = await Promise.all([createUser(), createUser(), createUser()]);
  await addMember(A.orgId, viewer.userId, 'viewer');
  product = (await product_(A.orgId)).id;
  formula = (
    await one<{ id: string }>(
      `insert into public.product_formulations (organisation_id, product_id, version_no) values ($1, $2, 1) returning id`,
      [A.orgId, product],
    )
  ).id;
  person = (
    await one<{ id: string }>(
      `insert into public.responsible_persons (organisation_id, name, country) values ($1, 'A', 'GB') returning id`,
      [A.orgId],
    )
  ).id;
  label = (
    await one<{ id: string }>(
      `insert into public.product_labels (organisation_id, product_id, name, formulation_id, responsible_person_id)
       values ($1, $2, 'Jar', $3, $4) returning id`,
      [A.orgId, product, formula, person],
    )
  ).id;
});

it('editors write, viewers only read, other organisations and anonymous users see nothing', async () => {
  const read = (c: { query: (q: string) => Promise<{ rows: unknown[] }> }) =>
    c.query(`select id from public.product_labels where id = '${label}'`);
  expect((await asUser(A.userId, read)).rows).toHaveLength(1);
  expect((await asUser(viewer.userId, read)).rows).toHaveLength(1);
  expect((await asUser(B.userId, read)).rows).toHaveLength(0);
  expect(await errorOf(asAnon(read))).toMatch(/permission denied/);

  expect((await insert(A.userId, A.orgId, product)).rows).toHaveLength(1);
  expect(await errorOf(insert(viewer.userId, A.orgId, product))).toMatch(/row-level security/);
  expect(await errorOf(insert(B.userId, A.orgId, product))).toMatch(/row-level security/);
  expect((await set(viewer.userId, `name = 'X'`)).rowCount).toBe(0);
  expect((await set(B.userId, `name = 'X'`)).rowCount).toBe(0);
  for (const u of [viewer, B])
    expect(
      (await asUser(u.userId, (c) => c.query(`delete from public.product_labels where id = $1`, [label]))).rowCount,
    ).toBe(0);
});

it('a label cannot refer to another organisation’s product, formula or person', async () => {
  expect(await errorOf(insert(B.userId, B.orgId, product))).toMatch(/foreign key/);
  const own = await product_(B.orgId);
  const { id } = await one<{ id: string }>(
    `insert into public.product_labels (organisation_id, product_id, name) values ($1, $2, 'Jar') returning id`,
    [B.orgId, own.id],
  );
  expect(await errorOf(set(B.userId, `formulation_id = '${formula}'`, 1, id))).toMatch(/foreign key/);
  expect(await errorOf(set(B.userId, `responsible_person_id = '${person}'`, 1, id))).toMatch(/foreign key/);
});

it('organisation, product and market cannot be changed, and a stale change is refused', async () => {
  for (const c of [`organisation_id = '${B.orgId}'`, `product_id = gen_random_uuid()`, `market = 'EU'`])
    expect(await errorOf(set(A.userId, c))).toMatch(/permission denied/);
  expect(await errorOf(set(A.userId, `name = 'X'`, 7))).toMatch(/CONFLICT/);
});

it('refuses impossible sizes, a round label that is not round, and oversized details', async () => {
  for (const c of [
    'width_mm = 5',
    'height_mm = 400',
    `shape = 'round', width_mm = 50, height_mm = 40`,
    `details = '[]'`,
    `details = jsonb_build_object('x', repeat('a', 20001))`,
  ])
    expect(await errorOf(set(A.userId, c)), c).toMatch(/check constraint/);
});

it('records who changed what, and keeps the label when its formula is deleted', async () => {
  await pool.query(`delete from public.product_formulations where id = $1`, [formula]);
  const l = await one<{ formulation_id: string | null; responsible_person_id: string | null }>(
    `select formulation_id, responsible_person_id from public.product_labels where id = $1`,
    [label],
  );
  expect(l).toEqual({ formulation_id: null, responsible_person_id: person });
  const history = await sql<{ operation: string }>(
    `select operation from public.change_history where table_name = 'product_labels' and row_id = $1 order by id`,
    [label],
  );
  expect(history.map((h) => h.operation)).toEqual(['insert', 'update']);
});

it('the rollback refuses while labels exist, and up and down again leaves the same table', async () => {
  const c = await pool.connect();
  const shape = `select md5(string_agg(x, ',' order by x)) as m from (
    select pg_get_constraintdef(oid) x from pg_constraint where conrelid = 'public.product_labels'::regclass
    union all select relacl::text from pg_class where oid = 'public.product_labels'::regclass
    union all select tgname from pg_trigger where tgrelid = 'public.product_labels'::regclass and not tgisinternal
    union all select indexdef from pg_indexes where tablename = 'product_labels'
    union all select policyname || cmd from pg_policies where tablename = 'product_labels') s`;
  try {
    await c.query('begin');
    await c.query(`set local lock_timeout = '10s'`);
    // As migration 3990 left it: without the columns of migration 4000.
    await c.query('alter table public.product_labels drop column finished_at, drop column finished_mark');
    const before = (await c.query(shape)).rows[0].m;
    await c.query('savepoint s');
    expect(await errorOf(c.query(DOWN))).toMatch(/M3990_ROLLBACK/);
    await c.query('rollback to s');
    await c.query('delete from public.product_labels');
    await c.query(DOWN);
    await c.query(UP);
    expect((await c.query(shape)).rows[0].m).toBe(before);
  } finally {
    await c.query('rollback');
    c.release();
  }
});
