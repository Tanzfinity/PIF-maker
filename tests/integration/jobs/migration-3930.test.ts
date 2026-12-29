/**
 * WP3: migration 3930 and its rollback on real data (T-46 and T-90 to T-95 of the approved specification §13).
 *
 * Every case runs in its own temporary local database. The starting point is a copy of the local schema, taken back
 * to level 3920 by the rollback under test and filled through the ordinary database functions. That the rollback gives
 * exactly the schema of 3920 is proven against a database built by the Supabase CLI:
 * tests/migration/rollback-3930.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALLOW,
  MIGRATION,
  ROLLBACK as FILE,
  apply,
  connected,
  dump,
  psql,
  query,
  rollBack,
  throwaway,
  url,
} from '@/tests/support/databases';

const PRECHECK = 'scripts/m3930-precheck.sql';
const own = throwaway('m');
let base: string;
let populated: string;
const schema = (db: string) => dump(db, '-s', '-n', 'public', '-n', 'app');
/** Definitions, permissions and every row. */
const everything = (db: string) => dump(db, '-n', 'public', '-n', 'app');

/** Every row of every table, without the columns that the migration is allowed to add or touch. */
async function rows(db: string) {
  const tables = await query<{ t: string }>(
    db,
    `select format('%I.%I', schemaname, tablename) as t from pg_tables where schemaname in ('public', 'app') order by 1`,
  );
  const out: Record<string, unknown> = {};
  for (const { t } of tables) {
    const without = t === 'public.generation_jobs' ? ` - 'updated_at' - 'pif_record_id' - 'request_fingerprint'` : '';
    out[t] = await query(db, `select to_jsonb(x)${without} as r from ${t} x order by 1`, 'supabase_admin');
  }
  return out;
}

const database = (from = populated) => own.copy(from);

type Rows = {
  /** 1.0 and 2.0 generated and paid, 2.1 generated and free, 3.0 failed. */
  done: Record<'1.0' | '2.0' | '2.1' | '3.0', string>;
  /** 1.0 generated and paid, 2.0 paid and waiting. */
  active: Record<'1.0' | '2.0', string>;
};
let ids: Rows;

beforeAll(async () => {
  base = await own.base();
  populated = await own.copy(base, 'populated');
  const back = rollBack(populated);
  if (back.code !== 0) throw new Error(back.output);
  ids = await connected(populated, async ({ h, s }) => {
    const done = await s.scene(5);
    const again: typeof done = {
      u: done.u,
      rec: (await h.createPifRecord(done.u.orgId, 'GB', { eligible: true })).recordId,
    };
    const paid = await s.make(done, 'a', 'A');
    const second = await s.make(done, 'b', 'B', 'success', { changes: s.changed });
    const minor = await s.make(done, 'b2', 'B');
    const failed = await s.make(done, 'c', 'C', 'fatal', { changes: s.changed });
    const first = await s.make(again, 'a', 'A');
    const waiting = await s.ask(again, 'b', 'B', { changes: s.changed });
    // A new copy, and an organisation with a subscription and nothing generated.
    const { generation_job_id: copy } = await h.svc<{ generation_job_id: string }>('request_rerender', [
      done.u.orgId,
      done.u.userId,
      paid.version_id,
      `rr_${randomUUID()}`,
    ]);
    await h.runGeneration(copy);
    const other = await s.scene(0);
    await h.subscribe(other.u.orgId, 'plan_monthly', new Date(Date.now() - 3_600_000).toISOString());
    await s.reconciled(done.u.orgId, other.u.orgId);
    const v = { paid, second, minor, failed, first, waiting };
    const id = (k: keyof typeof v) => v[k].version_id;
    return {
      done: { '1.0': id('paid'), '2.0': id('second'), '2.1': id('minor'), '3.0': id('failed') },
      active: { '1.0': id('first'), '2.0': id('waiting') },
    };
  });
}, 120_000);
afterAll(() => own.drop());

describe('migration 3930', { timeout: 60_000 }, () => {
  it('T-90 on existing data: applied, the PIF of each attempt is filled in, and no other value changes', async () => {
    const db = await database();
    const before = await rows(db);
    expect((before['public.generation_jobs'] as unknown[]).length).toBe(7);
    expect(psql(db, '-At', '-v', 'ON_ERROR_STOP=1', '-f', PRECHECK)).toMatchObject({ code: 0, stdout: '' });
    const r = apply(db);
    expect(r.code, r.output).toBe(0);
    expect(await rows(db)).toEqual(before);
    expect(
      await query(
        db,
        `select g.id from public.generation_jobs g join public.pif_versions v on v.id = g.pif_version_id
          where g.pif_record_id is distinct from v.pif_record_id or g.request_fingerprint is not null`,
      ),
    ).toEqual([]);
    // The accepted attempt finishes under the new rules, and the failed version can be tried again.
    await connected(db, async ({ h, s }) => {
      const row = (v: string) =>
        h.one<{ org: string; rec: string; actor: string; gen: string }>(
          `select g.organisation_id as org, g.pif_record_id as rec, g.requested_by as actor, g.id as gen
             from public.generation_jobs g where g.pif_version_id = $1 order by g.created_at desc limit 1`,
          [v],
        );
      const waiting = await row(ids.active['2.0']);
      await h.runGeneration(waiting.gen);
      const done = await row(ids.done['3.0']);
      const scene = { u: { userId: done.actor, orgId: done.org, email: '' }, rec: done.rec };
      expect(await s.make(scene, 'c', 'C', 'success', { changes: s.changed })).toMatchObject({
        outcome: 'credit',
        version_id: ids.done['3.0'],
      });
      expect(await s.versionsOf(scene.rec)).toEqual([
        '1.0 credit',
        '2.0 credit',
        '2.1 free_minor_revision',
        '3.0 credit',
      ]);
      await s.reconciled(done.org);
    });
    // Applied once: a second run is refused by the level check.
    expect(apply(db).output).toContain('M3930_LEVEL');
  });

  it('T-90 on an empty database: applied, and the definitions are those of a database that never left 3930', async () => {
    const db = await database(base);
    expect(psql(db, '-v', 'ON_ERROR_STOP=1', '-c', ALLOW, '-f', FILE).code).toBe(0);
    const r = apply(db);
    expect(r.code, r.output).toBe(0);
    expect(schema(db)).toBe(schema(base));
  });

  const credit = (v: string) => `(select id from public.credit_reservations where pif_version_id = '${v}' limit 1)`;
  /** A finished attempt of version `v` that names the credit `r`. */
  const attempt = (v: string, r: string) =>
    `insert into public.generation_jobs (organisation_id, pif_version_id, reservation_id, status, idempotency_key)
     select organisation_id, id, ${r}, 'failed', 'dd-attempt' from public.pif_versions where id = '${v}'`;
  const broken: [string, () => string, () => string][] = [
    [
      'DD-1',
      () =>
        `update public.pif_versions set material_hash = (select material_hash from public.pif_versions where id = '${ids.done['1.0']}')
          where id = '${ids.done['2.0']}'`,
      () => `2 case(s): ${[ids.done['1.0'], ids.done['2.0']].sort().join(', ')}`,
    ],
    [
      'DD-2',
      () => `update public.credit_reservations set status = 'released' where id = ${credit(ids.done['1.0'])}`,
      () => `1 case(s): ${ids.done['1.0']}`,
    ],
    [
      'DD-3',
      () => `update public.pif_versions set generated_at = null where id = '${ids.done['2.0']}'`,
      () => `1 case(s): `,
    ],
    [
      'DD-4',
      () =>
        `insert into public.credit_reservations (id, organisation_id, source, pif_version_id, expires_at, idempotency_key, grant_id)
         select '00000000-0000-4000-8000-000000000004', organisation_id, source, pif_version_id, now(), 'dd-4', grant_id
           from public.credit_reservations where id = ${credit(ids.done['1.0'])};
         ${attempt(ids.done['1.0'], `'00000000-0000-4000-8000-000000000004'`)}`,
      () => `1 case(s): ${ids.done['1.0']}`,
    ],
    [
      'DD-5',
      () => `update public.generation_jobs set status = 'queued' where pif_version_id = '${ids.active['1.0']}'`,
      () => `1 case(s): `,
    ],
    [
      'DD-6',
      () => `update public.generation_jobs set reservation_id = null where pif_version_id = '${ids.active['2.0']}'`,
      () => `1 case(s): `,
    ],
    ['DD-7', () => attempt(ids.done['1.0'], credit(ids.done['2.0'])), () => `1 case(s): `],
  ];
  for (const [name, damage, found] of broken)
    it(`T-91 ${name}: refused with its code and ids, and nothing changes`, async () => {
      const db = await database();
      await query(db, `set session_replication_role = replica; ${damage()}`, 'supabase_admin');
      const before = everything(db);
      const check = psql(db, '-At', '-f', PRECHECK).stdout.trim().split('\n');
      expect(check).toHaveLength(1); // this rule and no other
      expect(check[0]).toMatch(new RegExp(`^${name}\\|`));
      const r = apply(db);
      expect(r.output).toContain(`M3930_DATA_CHECK: ${name} ${found()}`);
      expect(r.output).toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
      expect(everything(db)).toBe(before);
    });

  const M = readFileSync(MIGRATION, 'utf8');
  const points: [string, string][] = [
    ['after the checks', '-- 2. Columns, keys and indexes'],
    ['after the PIF of each attempt was filled in', '-- INV-2: the PIF of an attempt'],
    ['between the functions', '-- 5. INV-6 to INV-8, for every writer'],
    ['after everything', ''],
    // T-171: after each function that revision 6 or options A and B changed.
    ...[
      'classify_generation',
      'next_credit_source',
      'current_cpsr',
      'generation_ineligibility',
      'entitled_subscription',
      'refresh_allowance_cache',
      'start_generation_job',
      'request_generation_impl',
      'request_rerender_impl',
      'check_generated_charge',
    ].map((f): [string, string] => {
      const start = M.search(new RegExp(`create (?:or replace )?function app\\.${f}\\(`));
      return [`after app.${f}`, start < 0 ? 'missing' : M.slice(M.indexOf('\n$$;\n', start) + 5).slice(0, 200)];
    }),
  ];
  for (const [label, marker] of points)
    it(`T-92 an error ${label} undoes everything, and a second run works`, async () => {
      expect(M.split(marker).length).toBe(marker ? 2 : M.length);
      const at = marker ? M.indexOf(marker) : M.length;
      const text = `${M.slice(0, at)}\ndo $x$ begin raise exception 'INJECTED'; end $x$;\n${M.slice(at)}`;
      const db = await database();
      const before = everything(db);
      expect(apply(db, text).output).toContain('INJECTED');
      expect(everything(db)).toBe(before);
      expect(apply(db).code).toBe(0);
    });

  it('T-93 a lock held by another connection: refused after five seconds, and nothing changes', async () => {
    const db = await database();
    const before = everything(db);
    const c = new Client({ connectionString: url(db) });
    await c.connect();
    await c.query(`begin; select 1 from public.credit_reservations limit 1 for update`);
    const start = Date.now();
    const r = apply(db); // blocks this process; the other transaction simply stays open
    expect(r.output).toContain('canceling statement due to lock timeout');
    expect(Date.now() - start).toBeGreaterThan(4_500);
    await c.query('rollback');
    await c.end();
    expect(everything(db)).toBe(before);
  });

  it('T-93 a transaction that wants the locks in another order: one side ends and is undone completely', async () => {
    const db = await database();
    const before = await rows(db);
    const clients = [0, 1].map(() => new Client({ connectionString: url(db) }));
    await Promise.all(clients.map((c) => c.connect()));
    const [tool, worker] = clients;
    await worker.query(
      `begin; update public.generation_jobs set attempt_count = attempt_count where status = 'queued'`,
    );
    const migrated = tool.query(`begin; ${M}; commit`).then(
      () => 'done',
      (e: Error) => e.message,
    );
    for (let i = 0; i < 200; i++) {
      const [{ n }] = await query<{ n: number }>(
        db,
        `select count(*)::int as n from pg_locks where not granted and relation = 'public.generation_jobs'::regclass`,
      );
      if (n) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    const worked = await worker.query(`select 1 from public.credit_balances for update`).then(
      () => 'done',
      (e: Error) => e.message,
    );
    await worker.query('rollback');
    const outcome = await migrated;
    expect([outcome, worked].filter((x) => x === 'deadlock detected')).toHaveLength(1);
    expect([outcome, worked].filter((x) => x === 'done')).toHaveLength(1);
    await tool.query('rollback');
    await Promise.all(clients.map((c) => c.end()));
    expect(await rows(db)).toEqual(before);
    expect((await query(db, `select to_regprocedure('app.next_credit_source(uuid)') is not null as on`))[0].on).toBe(
      outcome === 'done',
    );
    if (outcome !== 'done') expect(apply(db).code).toBe(0);
  });
});

describe('the rollback of migration 3930, run with psql', { timeout: 60_000 }, () => {
  /** Level 3930, with nothing being generated. */
  async function idle() {
    const db = await database();
    expect(apply(db).code).toBe(0);
    await connected(db, async ({ h }) => {
      const g = await h.one<{ id: string }>(`select id from public.generation_jobs where status = 'queued'`);
      await h.runGeneration(g.id);
    });
    return db;
  }

  for (const [label, args] of [
    ['ordinary psql -f', ['-f', FILE]],
    ['psql -f in one transaction', ['-1', '-f', FILE]],
    ['the setting of another rollback', ['-c', `set pif.allow_pre_3920_rollback = 'development'`, '-f', FILE]],
  ] as const)
    it(`T-94 without the setting (${label}): refused, and nothing is executed after the refusal`, async () => {
      const db = await database(base);
      const before = everything(db);
      const r = psql(db, '-a', ...args);
      expect(r.output).toContain('M3930_ROLLBACK_REFUSED');
      expect(r.output.match(/ERROR: /g)).toHaveLength(1);
      expect(r.output).not.toMatch(/^(?:CREATE|DROP|ALTER) |^DO$/m);
      expect(everything(db)).toBe(before);
    });

  it('T-94 refused while a version is generated, for equal content twice, and below a later migration', async () => {
    const back = (db: string) => psql(db, '-c', ALLOW, '-f', FILE).output;
    const busy = await database();
    expect(apply(busy).code).toBe(0);
    let before = everything(busy);
    expect(back(busy)).toContain('M3930_ROLLBACK_REFUSED: a version is being generated');
    expect(everything(busy)).toBe(before);

    const twice = await idle();
    // Normal use: a correction of the failed version 3.0 with the same content.
    await connected(twice, async ({ h, s }) => {
      const v = await h.one<{ org: string; rec: string; actor: string }>(
        `select organisation_id as org, pif_record_id as rec, created_by as actor from public.pif_versions where id = $1`,
        [ids.done['3.0']],
      );
      const scene = { u: { userId: v.actor, orgId: v.org, email: '' }, rec: v.rec };
      expect(await s.make(scene, 'c', 'C', 'success', { changes: s.declared() })).toMatchObject({
        outcome: 'free_correction',
      });
    });
    before = everything(twice);
    expect(back(twice)).toContain('M3930_ROLLBACK_REFUSED: a PIF has two versions with the same content');
    expect(everything(twice)).toBe(before);

    const later = await idle();
    await query(
      later,
      `create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key);
       insert into supabase_migrations.schema_migrations values ('20261225003930'), ('20991231000000')`,
      'supabase_admin',
    );
    await query(
      later,
      `grant usage on schema supabase_migrations to postgres; grant select on supabase_migrations.schema_migrations to postgres`,
      'supabase_admin',
    );
    before = everything(later);
    expect(back(later)).toContain('M3930_ROLLBACK_REFUSED: a later migration is applied');
    expect(everything(later)).toBe(before);
  });

  it('T-95 allowed: the definitions are those before the migration, the rows stay, and 3930 applies again', async () => {
    const at3920 = schema(populated);
    const db = await idle();
    const [at3930, before] = [schema(db), await rows(db)];
    const r = psql(db, '-v', 'ON_ERROR_STOP=1', '-c', ALLOW, '-f', FILE);
    expect(r.code, r.output).toBe(0);
    expect(schema(db)).toBe(at3920);
    expect(await rows(db)).toEqual(before);
    expect(psql(db, '-c', ALLOW, '-f', FILE).output).toContain('migration 20261225003930 is not applied');
    expect(apply(db).code).toBe(0);
    expect(schema(db)).toBe(at3930);
    expect(await rows(db)).toEqual(before);
  });

  it('an allowed rollback that fails on the way changes nothing', async () => {
    const db = await idle();
    await query(db, `create view app.wp3_dependent as select request_fingerprint from public.generation_jobs`);
    const before = everything(db);
    expect(psql(db, '-c', ALLOW, '-f', FILE).output).toMatch(/cannot drop column request_fingerprint/);
    expect(everything(db)).toBe(before);
  });
});

it('T-46 without the locks and the active-attempt step, the invariants alone still allow one attempt', async () => {
  const db = await database(base);
  const name = 'app.request_generation_impl';
  const [{ def }] = await query<{ def: string }>(
    db,
    `select pg_get_functiondef(p.oid) as def from pg_proc p where p.oid::regproc::text = '${name}'`,
  );
  const cut = (s: string, from: RegExp, to: string) => {
    expect(s.match(new RegExp(from, 'g')), String(from)).toHaveLength(1);
    return s.replace(from, to);
  };
  let mutated = cut(def, /perform app\.lock_balance\(p_org\);/, '');
  mutated = cut(mutated, /(from public\.pif_records where id = p_record and organisation_id = p_org) for update/, '$1');
  mutated = cut(mutated, /if jsonb_typeof\(c -> 'active_attempt'\) = 'object' then/, 'if false then');
  await query(db, mutated);
  await connected(db, async ({ h, s }) => {
    const u = await h.createUser('Mutated (fictional)');
    await s.buy20(u.orgId);
    const scene = await s.scene(0, u);
    const asked = Array.from({ length: 20 }, (_, i) => `text ${i}`);
    const tokens = await Promise.all(asked.map((c) => h.preview(u, scene.rec, c, 'A').then((p) => p.token)));
    const cpsr = await h.currentCpsrId(scene.rec);
    const results = await Promise.allSettled(
      asked.map((c, i) => s.ask(scene, c, 'A', { token: tokens[i], docs: cpsr ? [cpsr] : [], skipCompleteness: true })),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results)
      if (r.status === 'rejected')
        expect((r.reason as Error).message).toMatch(
          /generation_jobs_one_active_version_attempt|pif_versions_pif_record_id_major_no_minor_no_key|LOT_DRIFT/,
        );
    expect(
      await h.one(
        `select (select count(*)::int from public.generation_jobs where organisation_id = $1) as attempts,
                (select purchased_held from public.credit_balances where organisation_id = $1) as held`,
        [u.orgId],
      ),
    ).toEqual({ attempts: 1, held: 1 });
    await s.reconciled(u.orgId);
  });
}, 60_000);
