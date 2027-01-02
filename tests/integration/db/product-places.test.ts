/** Migration 20270102004000: scents, finished labels and the product counter. */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addMember,
  asAnon,
  asService,
  asUser,
  balance,
  buyPack,
  createPifRecord,
  createUser,
  errorOf,
  hash,
  one,
  pool,
  requestGen,
  runGeneration,
  setGenerationEnabled,
  sql,
  svc,
  type TestUser,
} from './helpers';

const DOWN = readFileSync('supabase/rollback/20270102004000_product_places.down.sql', 'utf8');
const UP = readFileSync('supabase/migrations/20270102004000_product_places.sql', 'utf8');
const MARK = hash('label');
const limits = (on: boolean) =>
  pool.query(`update app.feature_flags set enabled = $1 where key = 'product_limits'`, [on]);
const plan = (org: string, name: 'maker' | 'studio' | 'brand') =>
  pool.query(
    `insert into app.organisation_plans (organisation_id, plan) values ($1, $2)
     on conflict (organisation_id) do update set plan = excluded.plan`,
    [org, name],
  );
type Row = [name: string, amount: number | null, unit?: string];
const SOAP: Row[] = [
  ['Sodium Olivate', 60],
  ['Sodium Cocoate', 25],
  ['Aqua', 12],
  ['Rosa Damascena Flower Oil', 3],
];
async function formula(org: string, product: string, rows: Row[], version = 1) {
  const f = await one<{ id: string }>(
    `insert into public.product_formulations (organisation_id, product_id, version_no) values ($1, $2, $3) returning id`,
    [org, product, version],
  );
  for (const [i, [name, amount, unit]] of rows.entries())
    await pool.query(
      `insert into public.ingredients (organisation_id, formulation_id, position, inci_name, concentration_value, concentration_unit)
       values ($1, $2, $3, $4, $5, $6)`,
      [org, f.id, i, name, amount, unit ?? '%'],
    );
  return f.id;
}
async function product(org: string, rows: Row[] = SOAP) {
  const p = await one<{ id: string }>(
    `insert into public.products (organisation_id, name, brand, category) values ($1, 'Rose Soap', 'Hedgerow', 'Soap') returning id`,
    [org],
  );
  await formula(org, p.id, rows);
  return p.id;
}
/** A label with the newest formula of its product. */
const label = async (org: string, productId: string) =>
  (
    await one<{ id: string }>(
      `insert into public.product_labels (organisation_id, product_id, name, formulation_id)
       values ($1, $2, 'Wrap', (select id from public.product_formulations where product_id = $2 order by version_no desc limit 1)) returning id`,
      [org, productId],
    )
  ).id;
const finish = async (u: TestUser, id: string, revision?: number) =>
  svc('finish_label', [
    u.orgId,
    u.userId,
    id,
    revision ??
      (await one<{ revision: number }>(`select revision from public.product_labels where id = $1`, [id])).revision,
    MARK,
  ]);
const finished = async (u: TestUser, productId: string) => {
  const id = await label(u.orgId, productId);
  await finish(u, id);
  return id;
};
const scent = (u: TestUser, main: string, name = 'Lavender Soap') =>
  svc<string>('add_scent', [u.orgId, u.userId, main, name]);
const usage = (u: TestUser, productId: string | null = null) =>
  svc<Record<string, unknown>>('product_allowance', [u.orgId, u.userId, productId]);
/** Archives or restores as the customer does. */
const archive = (u: TestUser, id: string, when: string | null) =>
  asUser(u.userId, (c) =>
    c.query(
      `update public.products set archived_at = $2, revision = revision + 1 where id = $1 returning archived_at`,
      [id, when],
    ),
  );
const archivedFor = (id: string, days: number) =>
  pool.query(
    `update public.products set archived_at = now() - make_interval(days => $2) where id = $1 or scent_of = $1`,
    [id, days],
  );
/** Uses `n` places without going through labels one by one. */
const fill = (org: string, n: number) =>
  pool.query(
    `with p as (insert into public.products (organisation_id, name) select $1, 'Filler ' || g from generate_series(1, $2::int) g returning id)
     insert into app.label_finishes (label_id, organisation_id, product_id) select gen_random_uuid(), $1, id from p`,
    [org, n],
  );

beforeAll(() => limits(true));
afterAll(async () => {
  await limits(false);
  await setGenerationEnabled(false);
  await pool.end();
});

describe('scents', () => {
  it('a scent starts as a copy of its product, with its own formula', async () => {
    const u = await createUser();
    const main = await product(u.orgId);
    await formula(u.orgId, main, [...SOAP.slice(0, 3), ['Rosa Damascena Flower Oil', 2]], 2);
    const id = await scent(u, main);
    expect(await one(`select name, brand, category, scent_of from public.products where id = $1`, [id])).toEqual({
      name: 'Lavender Soap',
      brand: 'Hedgerow',
      category: 'Soap',
      scent_of: main,
    });
    const rows = await sql<{ inci_name: string; v: number }>(
      `select i.inci_name, i.concentration_value::float as v from public.ingredients i
         join public.product_formulations f on f.id = i.formulation_id where f.product_id = $1 order by i.position`,
      [id],
    );
    expect(rows.map((r) => r.v)).toEqual([60, 25, 12, 2]);
  });

  it('20 scents at most, also when two people add the last one together; archived ones do not count', async () => {
    const u = await createUser();
    const main = await product(u.orgId);
    await pool.query(
      `insert into public.products (organisation_id, name, scent_of) select $1, 'S' || g, $2 from generate_series(1, 19) g`,
      [u.orgId, main],
    );
    const both = await Promise.allSettled([scent(u, main, 'A'), scent(u, main, 'B')]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(String((both.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason)).toMatch(/SCENTS_FULL/);
    const one_ = (both.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<string>).value;
    await archive(u, one_, new Date().toISOString());
    await scent(u, main, 'C');
    expect(await errorOf(archive(u, one_, null))).toMatch(/SCENTS_FULL/);
  });

  it('the limit also holds when two archived scents are restored together', async () => {
    const u = await createUser();
    const main = await product(u.orgId);
    await pool.query(
      `insert into public.products (organisation_id, name, scent_of) select $1, 'S' || g, $2 from generate_series(1, 18) g`,
      [u.orgId, main],
    );
    const two = [await scent(u, main, 'A'), await scent(u, main, 'B')];
    for (const id of two) await archive(u, id, new Date().toISOString());
    await scent(u, main, 'C');
    const both = await Promise.allSettled(two.map((id) => archive(u, id, null)));
    expect(both.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    // Restoring the product while its scents are detached: each is done or refused, and nothing is stuck.
    await archive(u, main, new Date().toISOString());
    await Promise.all([archive(u, main, null), svc('detach_scent', [u.orgId, u.userId, two[0]])]);
  });

  it('only one level, only in the same organisation, only for editors, and never written directly', async () => {
    const [u, other, viewer] = await Promise.all([createUser(), createUser(), createUser()]);
    await addMember(u.orgId, viewer.userId, 'viewer');
    const main = await product(u.orgId);
    const id = await scent(u, main);
    expect(await errorOf(scent(u, id))).toMatch(/INVALID_INPUT/);
    expect(await errorOf(scent(other, main))).toMatch(/NOT_FOUND/);
    expect(await errorOf(svc('add_scent', [u.orgId, other.userId, main, 'X']))).toMatch(/FORBIDDEN/);
    expect(await errorOf(svc('add_scent', [u.orgId, viewer.userId, main, 'X']))).toMatch(/FORBIDDEN/);
    for (const q of [
      `update public.products set scent_of = null, revision = revision + 1 where id = '${id}'`,
      `insert into public.products (organisation_id, name, scent_of) values ('${u.orgId}', 'X', '${main}')`,
      `update public.product_labels set finished_at = now(), finished_mark = '${MARK}', revision = revision + 1`,
      `select public.add_scent('${u.orgId}', '${u.userId}', '${main}', 'X')`,
      `select public.product_allowance('${u.orgId}', '${u.userId}', null)`,
      `select * from app.label_finishes`,
      `insert into app.organisation_plans values ('${u.orgId}', 'brand')`,
    ])
      for (const as of [(f: never) => asUser(u.userId, f), asAnon])
        expect(await errorOf(as(((c: { query: (q: string) => unknown }) => c.query(q)) as never)), q).toMatch(
          /permission denied/,
        );
    for (const t of ['label_finishes', 'organisation_plans'])
      expect(await errorOf(asService((c) => c.query(`select * from app.${t}`)))).toMatch(/permission denied/);
    expect(
      await errorOf(
        pool.query(`insert into public.products (organisation_id, name, scent_of) values ($1, 'X', $2)`, [
          other.orgId,
          main,
        ]),
      ),
    ).toMatch(/foreign key/);
  });
});

describe('the counter', () => {
  it('a product and all its scents, labels and PIFs use one place', async () => {
    const u = await createUser();
    await plan(u.orgId, 'maker');
    const main = await product(u.orgId);
    expect(await usage(u, main)).toMatchObject({
      enforced: true,
      plan: 'maker',
      limit: 30,
      products: 0,
      has_place: false,
    });
    const first = await finished(u, main);
    expect(await usage(u, main)).toMatchObject({ products: 1, labels: 1, has_place: true });
    const s = await scent(u, main);
    expect(await usage(u, s)).toMatchObject({ has_place: true });
    await finished(u, s);
    await finished(u, main);
    await finish(u, first); // again after a change
    await pool.query(`delete from public.product_labels where id = $1`, [first]);
    expect(await usage(u)).toMatchObject({ products: 1, labels: 3 });
  });

  it('the last place is given once when two people finish together', async () => {
    const u = await createUser();
    await plan(u.orgId, 'maker');
    await fill(u.orgId, 29);
    const labels = await Promise.all([1, 2, 3].map(async () => label(u.orgId, await product(u.orgId))));
    const r = await Promise.allSettled(labels.map((l) => finish(u, l)));
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    for (const x of r) if (x.status === 'rejected') expect(String(x.reason)).toMatch(/PLACES_FULL/);
    expect(await usage(u)).toMatchObject({ products: 30 });
    expect(
      (
        await sql(`select 1 from public.product_labels where organisation_id = $1 and finished_at is not null`, [
          u.orgId,
        ])
      ).length,
    ).toBe(1);
  });

  it('a free account has 5 labels for good, and may change the finished ones', async () => {
    const u = await createUser();
    const p = await product(u.orgId);
    const mine = [];
    for (let i = 0; i < 5; i++) mine.push(await finished(u, p));
    expect(await usage(u)).toMatchObject({ plan: 'free', limit: 5, labels: 5, pifs: 0 });
    const sixth = await label(u.orgId, p);
    expect(await errorOf(finish(u, sixth))).toMatch(/FREE_LABELS_USED/);
    await finish(u, mine[0]);
    await pool.query(`delete from public.product_labels where id = $1`, [mine[1]]);
    await archivedFor(p, 40);
    expect(await usage(u)).toMatchObject({ labels: 5 });
    await archive(u, p, null);
    expect(await errorOf(finish(u, sixth))).toMatch(/FREE_LABELS_USED/);
    await plan(u.orgId, 'maker');
    await finish(u, sixth);
  });

  it('archiving frees a place after 30 days, counted by the server; restoring needs a free place', async () => {
    const u = await createUser();
    await plan(u.orgId, 'maker');
    await fill(u.orgId, 29);
    const old = await product(u.orgId);
    await finished(u, old);
    const s = await scent(u, old);
    const next = await label(u.orgId, await product(u.orgId));
    const { rows } = await archive(u, old, '2020-01-01T00:00:00Z');
    expect(Date.now() - rows[0].archived_at.getTime()).toBeLessThan(60_000);
    await archive(u, old, '2020-01-01T00:00:00Z');
    expect((await one<{ a: Date }>(`select archived_at as a from public.products where id = $1`, [s])).a).toEqual(
      rows[0].archived_at,
    );
    expect(await errorOf(finish(u, next))).toMatch(/PLACES_FULL/);
    expect(await errorOf(finish(u, await label(u.orgId, old)))).toMatch(/PRODUCT_ARCHIVED/);
    expect(await errorOf(archive(u, s, null))).toMatch(/MAIN_ARCHIVED/);
    await archivedFor(old, 31);
    await finish(u, next);
    expect(await errorOf(archive(u, old, null))).toMatch(/PLACES_FULL/);
    await plan(u.orgId, 'studio');
    await archive(u, old, null);
    expect(await usage(u)).toMatchObject({ products: 31, limit: 70 });
    expect((await one(`select archived_at from public.products where id = $1`, [s])).archived_at).toBeNull();
  });

  it('a scent that was archived on its own stays archived when its product is restored', async () => {
    const u = await createUser();
    const main = await product(u.orgId);
    const [a, b] = [await scent(u, main, 'A'), await scent(u, main, 'B')];
    await archive(u, a, new Date().toISOString());
    await archive(u, main, new Date().toISOString());
    await archive(u, main, null);
    const state = await sql<{ id: string; off: boolean }>(
      `select id, archived_at is not null as off from public.products where scent_of = $1`,
      [main],
    );
    expect(Object.fromEntries(state.map((r) => [r.id, r.off]))).toEqual({ [a]: true, [b]: false });
  });

  it('a label is finished only in the state that was shown, by an editor of its organisation', async () => {
    const [u, other, viewer] = await Promise.all([createUser(), createUser(), createUser()]);
    await addMember(u.orgId, viewer.userId, 'viewer');
    const l = await label(u.orgId, await product(u.orgId));
    expect(await errorOf(finish(u, l, 7))).toMatch(/CONFLICT/);
    expect(await errorOf(svc('finish_label', [u.orgId, viewer.userId, l, 0, MARK]))).toMatch(/FORBIDDEN/);
    expect(await errorOf(finish(other, l, 0))).toMatch(/NOT_FOUND/);
    expect(await errorOf(usage({ ...u, userId: other.userId }))).toMatch(/FORBIDDEN/);
    expect(await usage(u)).toMatchObject({ labels: 0 });
  });
});

describe('a scent must be the same product', () => {
  let u: TestUser, main: string;
  beforeAll(async () => {
    u = await createUser();
    await plan(u.orgId, 'maker');
    main = await product(u.orgId);
  });
  const attempt = async (rows: Row[]) => {
    const s = await scent(u, main, randomUUID());
    await formula(u.orgId, s, rows, 2);
    return finish(u, await label(u.orgId, s)).then(
      () => 'ok',
      (e: Error) => e.message.split(':')[0],
    );
  };
  const base = SOAP.slice(0, 3);
  it.each<[string, Row[], string]>([
    ['another oil', [...base, ['Lavandula Angustifolia Oil', 3]], 'ok'],
    [
      'another oil, in ppm and other letter case',
      [['SODIUM  olivate', 600_000, 'ppm'], ...base.slice(1), ['Citrus Limon Peel Oil', 2.5]],
      'ok',
    ],
    ['an amount not known yet', [['Sodium Olivate', null], ...base.slice(1)], 'ok'],
    [
      'a fragrance with ten named parts',
      [...base, ...Array.from({ length: 10 }, (_, i): Row => [`Part ${i}`, 0.3])],
      'ok',
    ],
    ['one part more', [...base, ...Array.from({ length: 11 }, (_, i): Row => [`Part ${i}`, 0.2])], 'SCENT_DIFFERENT'],
    [
      'a cream',
      [
        ['Aqua', 70],
        ['Glycerin', 20],
        ['Cetearyl Alcohol', 10],
      ],
      'SCENT_DIFFERENT',
    ],
    [
      'another base oil',
      [['Sodium Olivate', 40], ['Sodium Shea Butterate', 20], ...base.slice(1), SOAP[3]],
      'SCENT_DIFFERENT',
    ],
    [
      'nothing in common, no amounts',
      [
        ['Aloe', null],
        ['Talc', null],
      ],
      'SCENT_DIFFERENT',
    ],
    ['no ingredients', [], 'SCENT_NEEDS_FORMULA'],
  ])('%s: %s', async (_, rows, want) => {
    expect(await attempt(rows)).toBe(want);
  });

  it('a new version of the main formula does not lock a finished scent out', async () => {
    const m = await product(u.orgId);
    const s = await scent(u, m);
    const l = await finished(u, s);
    await formula(u.orgId, m, [['Glycerin', 90]], 2);
    await finish(u, l);
    await formula(u.orgId, s, [['Talc', 100]], 2);
    expect(await errorOf(finish(u, await label(u.orgId, s)))).toMatch(/SCENT_DIFFERENT/);
  });

  it('can be made a separate product, which needs its own place once something is finished', async () => {
    const s = await scent(u, main, 'Cream');
    const before = (await usage(u)).products as number;
    await svc('detach_scent', [u.orgId, u.userId, s]);
    expect(await errorOf(svc('detach_scent', [u.orgId, u.userId, s]))).toMatch(/NOT_FOUND/);
    await finished(u, s);
    expect(await usage(u)).toMatchObject({ products: before + 1 });

    const s2 = await scent(u, main, 'Lemon Soap');
    await finished(u, s2);
    await finished(u, main);
    await fill(u.orgId, 30 - ((await usage(u)).products as number));
    expect(await errorOf(svc('detach_scent', [u.orgId, u.userId, s2]))).toMatch(/PLACES_FULL/);
    expect((await one(`select scent_of from public.products where id = $1`, [s2])).scent_of).toBe(main);
  });
});

describe('final PIFs', () => {
  beforeAll(() => setGenerationEnabled(true));
  const record = async (u: TestUser) => createPifRecord(u.orgId, 'GB', { eligible: true });

  it('one place from the request on; a failed PIF gives it back; a new version uses nothing', async () => {
    const u = await createUser();
    await plan(u.orgId, 'maker');
    await buyPack(u.orgId, `credits_5`, 645);
    await fill(u.orgId, 29);
    const [a, b] = [await record(u), await record(u)];
    const first = await requestGen(u, a.recordId, 'c1', 'm1');
    expect(await usage(u, a.productId)).toMatchObject({ products: 30, pifs: 1, has_place: true });
    expect(await errorOf(requestGen(u, b.recordId, 'c1', 'm1'))).toMatch(/PLACES_FULL/);
    // The refused request left no version, and no credit is held for either (migration 4020).
    expect(await balance(u.orgId)).toMatchObject({ purchased_available: 5, purchased_held: 0 });
    expect(await sql(`select 1 from public.pif_versions where pif_record_id = $1`, [b.recordId])).toHaveLength(0);
    await runGeneration(first.generation_job_id as string, 'fatal');
    expect(await usage(u)).toMatchObject({ products: 29, pifs: 0 });
    await runGeneration((await requestGen(u, b.recordId, 'c1', 'm1')).generation_job_id as string);
    expect(await usage(u)).toMatchObject({ products: 30, pifs: 1 });
    await runGeneration((await requestGen(u, b.recordId, 'c2', 'm1')).generation_job_id as string);
    await finished(u, b.productId);
    expect(await usage(u)).toMatchObject({ products: 30, pifs: 1 });
    // The failed attempt had given its place back: queueing it again needs one.
    const again = () =>
      pool.query(`update public.generation_jobs set status = 'queued' where id = $1`, [first.generation_job_id]);
    expect(await errorOf(again())).toMatch(/PLACES_FULL/);
    await plan(u.orgId, 'studio');
    await again();
    expect(await usage(u)).toMatchObject({ products: 31, pifs: 2 });
    await pool.query(`update public.generation_jobs set status = 'cancelled' where id = $1`, [first.generation_job_id]);
  });

  it('a free account has 5 PIFs', async () => {
    const u = await createUser();
    await buyPack(u.orgId, 'credits_10', 1290);
    const made = [];
    for (let i = 0; i < 5; i++) {
      const r = await record(u);
      await runGeneration((await requestGen(u, r.recordId, 'c', 'm')).generation_job_id as string);
      made.push(r.recordId);
    }
    expect(await errorOf(requestGen(u, (await record(u)).recordId, 'c', 'm'))).toMatch(/FREE_PIFS_USED/);
    await requestGen(u, made[0], 'c2', 'm');
    expect(await usage(u)).toMatchObject({ pifs: 5, labels: 0 });
  });
});

it('while the switch is off nothing is refused, and the counter still counts', async () => {
  await limits(false);
  try {
    const u = await createUser();
    const p = await product(u.orgId);
    for (let i = 0; i < 6; i++) await finished(u, p);
    expect(await usage(u)).toMatchObject({ enforced: false, labels: 6 });
  } finally {
    await limits(true);
  }
});

it('the rollback refuses while there is work to lose, and otherwise restores the schema', async () => {
  const c = await pool.connect();
  try {
    await c.query('begin');
    expect(await errorOf(c.query(DOWN))).toMatch(/M4000_ROLLBACK/);
    await c.query('rollback; begin; set local session_replication_role = replica');
    await c.query(
      `update public.products set scent_of = null; delete from app.label_finishes; delete from app.organisation_plans`,
    );
    await c.query(DOWN);
    await c.query(UP);
    const { rows } = await c.query(`select enabled from app.feature_flags where key = 'product_limits'`);
    expect(rows).toEqual([{ enabled: false }]);
  } finally {
    await c.query('rollback');
    c.release();
  }
});
