/**
 * Stage 4.6 (migration 2900): billing isolation and lanes.
 *
 * Lane tests run inside one transaction on a fixed test clock and are rolled back, so jobs left
 * over by other test files cannot interfere and nothing is left behind. Times are test-clock
 * seconds (deterministic), never wall-clock assertions. Synthetic data only.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import type { PoolClient } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import {
  billingAllowanceBatchHandler,
  billingDailyHandler,
  billingLedgerCheckHandler,
  BILLING_BATCH_SIZE,
} from '@/lib/payments/jobs';
import type { ClaimedJob } from '@/lib/jobs/errors';
import { assertJobInvariants } from '@/tests/chaos/invariants';
import { addMonths, balance, createUser, one, pool, setClock, sql, subscribe } from '../db/helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');

afterAll(async () => {
  // The batches planned here for synthetic days are not run by later test files.
  await sql(
    `update public.jobs set status = 'cancelled', updated_at = now()
      where status in ('queued', 'retry_scheduled') and kind like 'billing\\_%' and payload ->> 'day' >= '2091-01-01'`,
  );
  await pool.end();
});

const T0 = '1990-06-01T12:00:00Z';
const at = (seconds: number) => new Date(Date.parse(T0) + seconds * 1000).toISOString();

/** Runs fn in a transaction that is always rolled back, with every other due job moved away. */
async function isolated<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`update public.jobs set run_after = '2999-01-01' where status in ('queued', 'retry_scheduled')`);
    return await fn(c);
  } finally {
    await c.query('rollback');
    c.release();
  }
}
const setClockIn = (c: PoolClient, seconds: number) =>
  c.query(
    `insert into app.clock_override (singleton, fixed_now) values (true, $1)
     on conflict (singleton) do update set fixed_now = excluded.fixed_now`,
    [at(seconds)],
  );
const add = async (c: PoolClient, kind: string, runAfterSeconds: number) =>
  (
    await c.query<{ id: string }>(
      `insert into public.jobs (kind, payload, idempotency_key, run_after, timeout_seconds, created_at)
       values ($1, '{}', $2, $3, 30, $3) returning id`,
      [kind, `lane-test:${randomUUID()}`, at(runAfterSeconds)],
    )
  ).rows[0]!.id;
const claim = async (c: PoolClient) => {
  const r = await c.query<{ id: string; kind: string; run_after: Date }>(
    `select id, kind, run_after from public.claim_jobs('lane-test', 1, null, null)`,
  );
  const j = r.rows[0];
  // Finish it at once (this test measures ordering, not execution).
  if (j) await c.query(`update public.jobs set status = 'succeeded', lease_token = null where id = $1`, [j.id]);
  return j;
};
const setFlag = (c: PoolClient, key: string, on: boolean) =>
  c.query(`update app.feature_flags set enabled = $2 where key = $1`, [key, on]);

describe('lanes (claim_jobs order)', () => {
  it('takes billing first, then scans and maintenance, then rendering, whatever was queued first', async () => {
    await isolated(async (c) => {
      await setClockIn(c, 0);
      await add(c, 'pif_export', -60);
      await add(c, 'data_export', -59);
      await add(c, 'document_scan', -30);
      await add(c, 'billing_allowance_batch', -10);
      await add(c, 'billing_email', -5);
      const order = [];
      for (let i = 0; i < 5; i++) order.push((await claim(c))!.kind);
      expect(order).toEqual(['billing_allowance_batch', 'billing_email', 'document_scan', 'pif_export', 'data_export']);
    });
  });

  it('with job_lanes off, claim_jobs keeps the earlier due order (rollback switch)', async () => {
    await isolated(async (c) => {
      await setFlag(c, 'job_lanes', false);
      await setClockIn(c, 0);
      await add(c, 'pif_export', -60);
      await add(c, 'document_scan', -30);
      await add(c, 'billing_email', -5);
      const order = [];
      for (let i = 0; i < 3; i++) order.push((await claim(c))!.kind);
      expect(order).toEqual(['pif_export', 'document_scan', 'billing_email']);
    });
  });

  it('a job that has waited longer than 120 s is promoted ahead of every lane (ageing)', async () => {
    await isolated(async (c) => {
      expect((await c.query(`select app.lane_promote_seconds() as s`)).rows[0].s).toBe(120);
      await setClockIn(c, 0);
      const old = await add(c, 'pif_export', -121);
      await add(c, 'pif_export', -119);
      await add(c, 'billing_email', -1);
      const first = await claim(c);
      expect(first!.id).toBe(old);
      expect((await claim(c))!.kind).toBe('billing_email');
      expect((await claim(c))!.kind).toBe('pif_export');
    });
  });

  it('with 200 rendering jobs queued, a new billing job is claimed next', async () => {
    await isolated(async (c) => {
      await setClockIn(c, 0);
      for (let i = 0; i < 200; i++) await add(c, 'pif_export', -100 + i * 0.1);
      const billing = await add(c, 'billing_allowance_batch', 0);
      expect((await claim(c))!.id).toBe(billing);
    });
  });

  it('under sustained billing load both lanes progress (ageing prevents starvation)', async () => {
    // Steps of 10 test-clock seconds; the workers take 3 jobs per step. For the first 30 steps,
    // 3 billing jobs and 1 rendering job arrive per step: billing alone fills the capacity, so
    // without ageing rendering would never run. Then arrivals stop and the backlog drains.
    const result = await isolated(async (c) => {
      const claimed: Array<{ step: number; lane: 'billing' | 'render'; wait: number }> = [];
      for (let step = 0; step < 50; step++) {
        const now = step * 10;
        await setClockIn(c, now);
        if (step < 30) {
          for (let k = 0; k < 3; k++) await add(c, 'billing_reconcile_batch', now);
          await add(c, 'pif_export', now);
        }
        for (let k = 0; k < 3; k++) {
          const j = await claim(c);
          if (!j) break;
          const lane = j.kind.startsWith('billing_') ? 'billing' : 'render';
          claimed.push({ step, lane, wait: (Date.parse(at(now)) - j.run_after.getTime()) / 1000 });
        }
      }
      const left = await c.query(`select count(*)::int as n from public.jobs
                                   where idempotency_key like 'lane-test:%' and status = 'queued'`);
      return { claimed, left: left.rows[0].n as number };
    });
    const during = result.claimed.filter((x) => x.step < 30);
    const summary = (lane: 'billing' | 'render', xs: typeof result.claimed) => {
      const w = xs.filter((x) => x.lane === lane).map((x) => x.wait);
      return {
        claimed: w.length,
        max_wait_s: w.length ? Math.max(...w) : null,
        first_step: xs.find((x) => x.lane === lane)?.step,
      };
    };
    const report = {
      saturated: { billing: summary('billing', during), render: summary('render', during) },
      overall: { billing: summary('billing', result.claimed), render: summary('render', result.claimed) },
      still_queued: result.left,
    };
    console.log(JSON.stringify({ fairness: report }));
    // Both lanes progress while billing saturates the workers.
    expect(report.saturated.billing.claimed).toBeGreaterThan(0);
    expect(report.saturated.render.claimed).toBeGreaterThan(0);
    // The first rendering job runs as soon as it is promoted (waited more than 120 s).
    expect(report.saturated.render.first_step).toBeLessThanOrEqual(13);
    // Everything that arrived was processed once the load stopped; nothing was lost or starved.
    expect(result.left).toBe(0);
    expect(report.overall.billing.claimed).toBe(90);
    expect(report.overall.render.claimed).toBe(30);
  });
});

describe('billing fan-out (plan_billing_batches)', () => {
  // A fresh day per run, so a re-run on the same local database plans from scratch.
  const day = new Date(Date.UTC(2100, 0, 1) + Math.floor(Math.random() * 36_500) * 86_400_000)
    .toISOString()
    .slice(0, 10);

  it('creates deterministic batches of at most 50 subscribed organisations, once per day', async () => {
    // At least 51 subscribed organisations, so there are always two batches or more.
    const users = [];
    for (let i = 0; i < 51; i++) users.push(await createUser(`Batch test ${i} (fictional)`));
    for (const u of users) await subscribe(u.orgId, 'plan_monthly', new Date().toISOString());

    const plan = await one<{ p: Record<string, unknown> }>(`select public.plan_billing_batches($1, 50) as p`, [day]);
    const expected = (
      await sql<{ organisation_id: string }>(
        `select distinct organisation_id from public.subscriptions
          where status not in ('canceled', 'incomplete_expired') order by organisation_id`,
      )
    ).map((r) => r.organisation_id);
    expect(plan.p).toMatchObject({ fanout: true, organisations: expected.length, ledger_check: true });
    expect(plan.p.allowance_batches).toBe(Math.ceil(expected.length / BILLING_BATCH_SIZE));

    const jobs = await sql<{ key: string; ids: string[] }>(
      `select idempotency_key as key, array(select jsonb_array_elements_text(payload -> 'organisation_ids')) as ids
         from public.jobs where kind = 'billing_allowance_batch' and payload ->> 'day' = $1 order by idempotency_key`,
      [day],
    );
    const batches = jobs.map((j) => j.ids).sort((a, b) => (a[0]! < b[0]! ? -1 : 1));
    expect(batches.flat()).toEqual(expected); // every organisation exactly once, in id order
    for (const b of batches) {
      expect(b.length).toBeLessThanOrEqual(50);
      expect(b).toEqual([...b].sort());
    }
    expect(batches.slice(0, -1).every((b) => b.length === 50)).toBe(true);
    for (const j of jobs) expect(j.key).toBe(`billing_allowance_batch:${day}:${j.ids[0]}`);
    expect(
      await sql(`select 1 from public.jobs where idempotency_key = $1`, [`billing_ledger_check:${day}`]),
    ).toHaveLength(1);

    // Planning the same day again creates nothing new.
    const before = await one<{ n: string }>(`select count(*) as n from public.jobs where payload ->> 'day' = $1`, [
      day,
    ]);
    await sql(`select public.plan_billing_batches($1, 50)`, [day]);
    expect(await one(`select count(*) as n from public.jobs where payload ->> 'day' = $1`, [day])).toEqual(before);
  });

  it('refuses an invalid batch size and plans nothing with the flag off', async () => {
    await expect(sql(`select public.plan_billing_batches('2091-03-05', 0)`)).rejects.toThrow(/INVALID_INPUT/);
    await expect(sql(`select public.plan_billing_batches('2091-03-05', 501)`)).rejects.toThrow(/INVALID_INPUT/);
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query(`update app.feature_flags set enabled = false where key = 'billing_fanout'`);
      const r = await c.query(`select public.plan_billing_batches('2091-03-06', 50) as p`);
      expect(r.rows[0].p).toEqual({ fanout: false });
      expect((await c.query(`select 1 from public.jobs where payload ->> 'day' = '2091-03-06'`)).rowCount).toBe(0);
    } finally {
      await c.query('rollback');
      c.release();
    }
  });

  it('billing_daily only plans: it queues the batches and the ledger check and grants nothing itself', async () => {
    const u = await createUser('Daily plan (fictional)');
    await subscribe(u.orgId, 'plan_monthly', new Date().toISOString());
    const ledger = await one<{ n: string }>(`select count(*) as n from public.credit_transactions`);
    const r = await billingDailyHandler({ payload: { day: '2091-03-07' } } as unknown as ClaimedJob);
    expect(r).toMatchObject({ planned: true });
    expect(r.allowance_batches).toBeGreaterThanOrEqual(1);
    expect(await one(`select count(*) as n from public.credit_transactions`)).toEqual(ledger);
    expect(
      await sql(`select 1 from public.jobs where kind = 'billing_ledger_check' and payload ->> 'day' = '2091-03-07'`),
    ).toHaveLength(1);
  });

  it('an allowance batch tops up the current period exactly once, however often it runs', async () => {
    const u = await createUser('Allowance batch (fictional)');
    // An annual subscriber whose first monthly allowance was granted two months ago (test clock):
    // the current monthly allowance is missing until something tops it up.
    const anchor = addMonths(new Date(Date.now() - 86_400_000).toISOString(), -2);
    await setClock(anchor);
    try {
      await subscribe(u.orgId, 'plan_annual', anchor);
    } finally {
      await setClock(null);
    }
    const allocations = () =>
      one<{ n: string }>(
        `select count(*) as n from public.credit_transactions
          where organisation_id = $1 and source = 'subscription' and quantity > 0`,
        [u.orgId],
      );
    const before = Number((await allocations()).n);
    const job = { payload: { organisation_ids: [u.orgId], day: '2091-03-08' } } as unknown as ClaimedJob;
    expect(await billingAllowanceBatchHandler(job)).toEqual({ allowances_checked: 1 });
    const once = Number((await allocations()).n);
    expect(once).toBe(before + 1);
    expect((await balance(u.orgId)).allowance_available).toBe(5);
    // Re-runs (a retry, an overlapping batch) grant nothing.
    await billingAllowanceBatchHandler(job);
    await billingAllowanceBatchHandler(job);
    expect(Number((await allocations()).n)).toBe(once);
    expect((await balance(u.orgId)).allowance_available).toBe(5);
    await assertJobInvariants([u.orgId]);
  });

  it('rejects a malformed batch payload without retrying', async () => {
    const bad = { payload: { organisation_ids: 'not-a-list' } } as unknown as ClaimedJob;
    await expect(billingAllowanceBatchHandler(bad)).rejects.toMatchObject({
      code: 'INVALID_PAYLOAD',
      retryable: false,
    });
    const big = {
      payload: { organisation_ids: Array.from({ length: 501 }, () => randomUUID()) },
    } as unknown as ClaimedJob;
    await expect(billingAllowanceBatchHandler(big)).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' });
  });

  it('the ledger check records drift without changing any balance', async () => {
    const before = await sql(
      `select organisation_id, purchased_available, purchased_held from public.credit_balances order by 1`,
    );
    const r = await billingLedgerCheckHandler();
    expect(typeof r.ledger_drift).toBe('number');
    expect(
      await sql(`select organisation_id, purchased_available, purchased_held from public.credit_balances order by 1`),
    ).toEqual(before);
  });
});

describe('migration 2900: plan evidence, privileges and rollback', () => {
  it('claim_jobs with 5,000 queued jobs: plan recorded', async () => {
    await isolated(async (c) => {
      await setClockIn(c, 0);
      await c.query(
        `insert into public.jobs (kind, payload, idempotency_key, run_after, timeout_seconds)
         select (array['pif_export','document_scan','billing_email'])[1 + g % 3], '{}', 'lane-test:' || gen_random_uuid(),
                $1::timestamptz - make_interval(secs => g % 600), 30
           from generate_series(1, 5000) g`,
        [at(0)],
      );
      await c.query('analyze public.jobs');
      const plan = await c.query(
        `explain (analyze, buffers, format text)
         select id from public.jobs
          where status in ('queued', 'retry_scheduled') and run_after <= app.now()
          order by (timeout_seconds <= 45) desc,
                   case when run_after < app.now() - make_interval(secs => app.lane_promote_seconds()) then 0
                        else app.job_lane(kind) end, run_after, created_at
          limit 1 for update skip locked`,
      );
      const text = plan.rows.map((r) => r['QUERY PLAN']).join('\n');
      console.log(`EXPLAIN claim_jobs candidate query (5,000 due jobs):\n${text}`);
      const t0 = performance.now();
      const j = await claim(c);
      console.log(`claim_jobs with 5,000 due jobs: ${(performance.now() - t0).toFixed(1)} ms`);
      expect(j!.kind).toBe('billing_email');
      expect(text).toMatch(/Execution Time/);
    });
  });

  it('only the service role may call the new and changed functions; no PUBLIC EXECUTE', async () => {
    for (const sig of [
      'public.plan_billing_batches(date, integer)',
      'public.claim_jobs(text, integer, text[], integer)',
      'app.job_lane(text)',
      'app.lane_promote_seconds()',
    ]) {
      const r = await one<{ anon: boolean; auth: boolean; svc: boolean; pub: boolean }>(
        `select has_function_privilege('anon', $1::regprocedure, 'execute') as anon,
                has_function_privilege('authenticated', $1::regprocedure, 'execute') as auth,
                has_function_privilege('service_role', $1::regprocedure, 'execute') as svc,
                exists (select 1 from pg_proc p, aclexplode(p.proacl) a
                         where p.oid = $1::regprocedure and a.grantee = 0) as pub`,
        [sig],
      );
      expect(r, sig).toEqual({ anon: false, auth: false, svc: true, pub: false });
    }
  });

  it('the rollback migration applies cleanly and restores the 2800 state', async () => {
    const down = readFileSync('supabase/rollback/20261216002900_billing_fanout_lanes.down.sql', 'utf8');
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query(down);
      expect(
        (
          await c.query(
            `select 1 from pg_proc where proname in ('plan_billing_batches', 'job_lane', 'lane_promote_seconds')`,
          )
        ).rowCount,
      ).toBe(0);
      const src = (await c.query(`select prosrc from pg_proc where proname = 'claim_jobs'`)).rows[0].prosrc as string;
      expect(src).not.toMatch(/v_lanes|job_lane/);
      expect(src).toMatch(/inline_reap/);
      expect(src).toMatch(/lock_job_ordered|skip locked/);
      // Flags are switched off, not deleted (the history stays).
      const flags = await c.query(
        `select key, enabled from app.feature_flags where key in ('billing_fanout', 'job_lanes') order by key`,
      );
      expect(flags.rows).toEqual([
        { key: 'billing_fanout', enabled: false },
        { key: 'job_lanes', enabled: false },
      ]);
      const r = await c.query(
        `select has_function_privilege('authenticated', 'public.claim_jobs(text, integer, text[], integer)', 'execute') as a`,
      );
      expect(r.rows[0].a).toBe(false);
    } finally {
      await c.query('rollback');
      c.release();
    }
  });
});
