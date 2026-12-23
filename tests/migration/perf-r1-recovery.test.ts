/**
 * R-1 timing of a claim, of recovery and of the reservation sweep, before and after migration 3920
 * (docs/reviews/r1-job-isolation-specification.md §12.3; limits of D-R3-4: p95 at most 25 % and 5 ms).
 * LOCAL stack only, synthetic data only. The 22 credit operations: perf-rev3.test.ts with M7_PERF_R1=1.
 *
 * Two databases from the same template, one at 3910 and one at 3920, with the same fixtures. Four
 * rounds in ABBA order; the first WARMUP samples of every round and database are discarded. Every sample
 * starts from the same state: claims and recovery are committed and then reset (not timed); a sweep
 * settles credits for good, so its transaction is rolled back and its commit is not timed. Every
 * measurement is reported, passed or failed; nothing is re-run selectively.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { saveEvidence } from './checks';
import { applyWithCli, closeHarness, createDb, dropDb, filesAfterBase, type Db } from './harness';

const ROUNDS = 4;
const SAMPLES = 110;
const WARMUP = 10;
const EXPIRED = 10; // the most that one claim recovers
const CONC = 8;
const M3920 = '20261223003920_job_recovery_isolation.sql';
type Samples = Record<string, number[]>;

const timed = async (f: () => Promise<unknown>) => {
  const t = performance.now();
  await f();
  return performance.now() - t;
};
const pct = (xs: number[], p: number) => {
  const a = [...xs].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.ceil((p / 100) * a.length) - 1)];
};
const r2 = (x: number) => Math.round(x * 100) / 100;

/** Ten generations whose lease expired, ten expired reservations whose job ended, and queued jobs. */
async function fixtures(db: Db) {
  await db.setGenerationEnabled(true);
  await db.sql(`update public.jobs set status = 'cancelled' where status in ('queued', 'running', 'retry_scheduled')`);
  const { orgId } = await db.createUser('R1 perf claims');
  const queued: string[] = [];
  for (let i = 0; i < CONC * 5; i++)
    queued.push(
      (
        await db.one<{ id: string }>(
          `insert into public.jobs (kind, organisation_id, payload, idempotency_key, run_after)
           values ('noop', $1, '{}', $2, '1995-01-01') returning id`,
          [orgId, `r1perf:${randomUUID()}`],
        )
      ).id,
    );
  const generation = async () => {
    const u = await db.createUser('R1 perf generation');
    await db.buyPack(u.orgId, 1);
    const { generation_job_id: gen } = await db.hold(u);
    return (await db.one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [gen])).job_id;
  };
  const leased: string[] = [];
  const ended: string[] = [];
  for (let i = 0; i < EXPIRED; i++) {
    leased.push(await generation());
    ended.push(await generation());
  }
  await db.sql(`update public.jobs set status = 'dead', dead_at = now() where id = any($1)`, [ended]);
  await db.sql(
    `update public.credit_reservations set expires_at = now() - interval '1 minute'
      where id in (select reservation_id from public.generation_jobs where job_id = any($1))`,
    [ended],
  );
  return { queued, leased };
}

async function round(db: Db, f: Awaited<ReturnType<typeof fixtures>>, out: Samples) {
  const requeue = () =>
    db.sql(
      `update public.jobs set status = 'queued', attempts = 0, lease_token = null, locked_by = null,
              locked_until = null, run_after = '1995-01-01' where id = any($1) and status <> 'queued'`,
      [f.queued],
    );
  const park = () =>
    db.sql(
      `update public.jobs set status = 'succeeded', lease_token = null, locked_by = null, locked_until = null
        where id = any($1)`,
      [f.leased],
    );
  const expireLeases = async () => {
    await db.sql(`update public.generation_jobs set status = 'running' where job_id = any($1)`, [f.leased]);
    await db.sql(
      `update public.jobs set status = 'running', attempts = 1, lease_token = gen_random_uuid(), locked_by = 'gone',
              locked_until = '1990-01-01' where id = any($1)`,
      [f.leased],
    );
  };
  const claimOne = () =>
    db
      .asService((c) => c.query(`select id from public.claim_jobs('r1-perf', 1, array['noop'])`))
      .then((r) => {
        if (r.rowCount !== 1) throw new Error('nothing was claimed');
      });
  const record = (op: string, i: number, ms: number) => {
    if (i >= WARMUP) (out[op] ??= []).push(ms);
  };
  await db.sql('vacuum analyze public.jobs');
  await db.sql('vacuum analyze public.generation_jobs');

  await park();
  for (let i = 0; i < SAMPLES; i++) {
    await requeue();
    record('claim, nothing to recover', i, await timed(claimOne));
  }
  for (let i = 0; i < SAMPLES / 5; i++) {
    await requeue();
    const got = await Promise.all(
      Array.from({ length: CONC }, async () => {
        const xs: number[] = [];
        for (let k = 0; k < 5; k++) xs.push(await timed(claimOne));
        return xs;
      }),
    );
    if (i >= WARMUP / 5) (out['claim, nothing to recover, 8 sessions'] ??= []).push(...got.flat());
  }
  for (let i = 0; i < SAMPLES; i++) {
    await requeue();
    await expireLeases();
    record('claim, recovering 10 expired generations', i, await timed(claimOne));
  }
  for (let i = 0; i < SAMPLES; i++) {
    await expireLeases();
    record('scheduled recovery of 10 expired generations', i, await timed(() => db.svc('reap_expired_leases', [])));
  }
  await park();
  for (let i = 0; i < SAMPLES; i++) {
    const c = await db.pool.connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('role', 'service_role', true)`);
      let swept = 0;
      record(
        'sweep of 10 expired reservations',
        i,
        await timed(async () => {
          swept = (await c.query(`select public.sweep_expired_reservations() as n`)).rows[0].n;
        }),
      );
      if (swept !== EXPIRED) throw new Error(`swept ${swept}`);
    } finally {
      await c.query('rollback');
      c.release();
    }
  }
}

describe('R-1 performance (D-R3-4 limits)', () => {
  const dbs: Db[] = [];
  afterAll(async () => {
    for (const db of dbs) await dropDb(db);
    await closeHarness();
  });

  it('claim, recovery and sweep, 3910 against 3920', async () => {
    const files = await filesAfterBase();
    const { [M3920]: added, ...before } = files;
    expect(added).toBeDefined();
    for (const [name, set] of [
      ['perf_r1_3910', before],
      ['perf_r1_3920', files],
    ] as const) {
      const db = await createDb(name);
      dbs.push(db);
      const r = await applyWithCli(db, set);
      expect(r.code, r.output).toBe(0);
    }
    const fx = [await fixtures(dbs[0]), await fixtures(dbs[1])];
    const samples: Samples[] = [{}, {}];
    for (let r = 0; r < ROUNDS; r++)
      for (const i of r % 2 === 0 ? [0, 1] : [1, 0]) await round(dbs[i], fx[i], samples[i]);

    const rows = Object.keys(samples[0]).map((op) => {
      const [b, a] = [samples[0][op], samples[1][op]];
      const row = Object.fromEntries(
        [50, 95, 99].map((p) => [`p${p}`, { before: r2(pct(b, p)), after: r2(pct(a, p)) }]),
      );
      const added95 = pct(a, 95) - pct(b, 95);
      const change = (added95 / pct(b, 95)) * 100;
      return {
        op,
        samples: [b.length, a.length],
        ...row,
        p95_added_ms: r2(added95),
        p95_change_pct: r2(change),
        within_25pct: change <= 25,
        within_5ms: added95 <= 5,
      };
    });
    const failures = await dbs[1].sql(`select * from app.job_recovery_failures`);
    await saveEvidence('perf-r1-recovery', { rounds: ROUNDS, samples: SAMPLES, warmup: WARMUP, rows });
    console.log(`PERF-R1 ${JSON.stringify(rows, null, 1)}`);
    expect(failures).toEqual([]);
    expect(rows.filter((r) => !r.within_25pct || !r.within_5ms)).toEqual([]);
  }, 3_600_000);
});
