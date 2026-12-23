/**
 * Stage 7.1 Revision 3 performance (spec §8.7, D-R3-4). LOCAL stack only, synthetic data only.
 *
 * Two databases from the same template: `twin` stays at 3000; `rev3` has 3100 (Revision 3) applied
 * with the CLI. Both run the same workload with the same generator, call counts and key scheme:
 * per cycle a fresh organisation goes through grant, admin adjustment, purchased hold, commit,
 * purchased hold + release, dispute hold, dispute release and refund; a second phase allocates a
 * subscription allowance, holds a subscription credit and, after the test clock passes the period
 * end, expires the allowance. Each RPC is timed client-side (one transaction per call, as the
 * application). Preparation (PIF records, preview tokens, job claims, charge links) is not timed.
 *
 * Rounds alternate the order twin/rev3 (3 rounds); the first WARMUP cycles of every round and
 * database are discarded. Single-session: one session in sequence. Concurrent: CONC sessions,
 * each on its own organisations, at the same time. Thresholds (D-R3-4), per operation type and per
 * load condition, at p95: relative slowdown <= 25 % AND added latency <= 5 ms. Every measurement
 * is reported, passed or failed; nothing is re-run selectively.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import {
  addMonths,
  applyWithCli,
  closeHarness,
  createDb,
  dropDb,
  filesAfterBase,
  migration3100,
  MIGRATION_3100,
  readRepo,
  stage72Files,
  type Db,
} from './harness';
import { saveEvidence } from './checks';

/** M7_WITH_72=1: run on the Stage 7.2 schema (3100 + 3200 + 3300, switches off). */
const with72 = process.env.M7_WITH_72 === '1';
/**
 * M7_PERF_74A=1 (Stage 7.4a, spec §H.6): the twin is the accepted Stage 7.3c schema (3100–3600,
 * switches off); the measured database has 3700 on top. Same workload, rounds and thresholds.
 */
const with74a = process.env.M7_PERF_74A === '1';
const STAGE_73C = [
  '20261217003400_catalogue_offered.sql',
  '20261217003500_catalogue_tiers.sql',
  '20261217003600_price_link_guard.sql',
];
const M3700 = '20261217003700_subscription_change_safety.sql';
/**
 * M7_PERF_74B=1 (Stage 7.4b, spec §14 P-1): the twin is the accepted Stage 7.4a schema (3100–3700,
 * switches off); the measured database has 3800 on top (switch `plan_changes` off). Same workload,
 * rounds and thresholds. In addition, the invoice-path terms lookup (`subscription_terms_for_invoice`,
 * new in 3800, so it has no "before") is timed on the measured database after each allocation and
 * reported as added latency against the 5 ms limit.
 */
const withO1 = process.env.M7_PERF_O1 === '1';
const with74b = process.env.M7_PERF_74B === '1' || withO1;
const M3800 = '20261217003800_plan_changes.sql';
/**
 * M7_PERF_O1=1 (Stage 7.4b Option O-1, step 9; docs/reviews/milestone-7-stage-4b-option-o1-step9-protocol.md):
 * as M7_PERF_74B, with 3850 and 3860 on top of 3800 in the measured database. Twin, workload, rounds
 * and thresholds unchanged.
 */
const O1_FILES = ['20261218003850_invoice_read_context.sql', '20261218003860_invoice_write_classification.sql'];
/**
 * M7_PERF_R1=1 (R-1, job recovery isolation): the twin has every migration up to 3910, the measured
 * database also 3920. Workload, rounds and thresholds unchanged. Since migration 3880 the credit
 * adjustment needs a signed-in administrator, so its unchanged body is timed as the database owner.
 */
const withR1 = process.env.M7_PERF_R1 === '1';
const M3920 = '20261223003920_job_recovery_isolation.sql';
async function stage73cFiles(): Promise<Record<string, string>> {
  const files = await stage72Files();
  for (const f of STAGE_73C) files[f] = await readRepo(`supabase/migrations/${f}`);
  return files;
}

const ROUNDS = 3;
const CYCLES = Number(process.env.M7_PERF_CYCLES ?? 100);
const WARMUP = 10;
const CONC = 8;
const CONC_CYCLES = Number(process.env.M7_PERF_CONC_CYCLES ?? 25);
const T0 = '2027-01-10T12:00:00Z';

type Samples = Record<string, number[]>;
const keep = process.env.M7_KEEP === '1';
const report: Record<string, unknown> = {};

async function timed<T>(s: Samples, op: string, record: boolean, f: () => Promise<T>): Promise<T> {
  const t = performance.now();
  const v = await f();
  if (record) (s[op] ??= []).push(performance.now() - t);
  return v;
}

/** Purchased paths for one fresh organisation. */
async function purchasedCycle(db: Db, s: Samples, record: boolean) {
  const u = await db.createUser('M7 perf purchased');
  const g = await timed(s, 'grant', record, () =>
    db.svc<{ payment_id: string }>('grant_purchased_credits', [
      u.orgId,
      'credits_10',
      `cs_m7_perf_${randomUUID()}`,
      db.paymentJson(1290),
    ]),
  );
  const pi = `pi_m7_${randomUUID()}`;
  const ch = `ch_m7_${randomUUID()}`;
  await db.svc('link_payment_charge', [g.payment_id, pi, ch]);
  const adminUser = await db.platformAdmin();
  await timed(s, 'admin_adjustment', record, () =>
    withR1
      ? db.sql(`select app.admin_adjust_credits_impl($1, $2, 1, 'M7 perf', $3)`, [
          u.orgId,
          adminUser,
          `adj_m7_${randomUUID()}`,
        ])
      : db.svc('admin_adjust_credits', [u.orgId, adminUser, 1, 'M7 perf', `adj_m7_${randomUUID()}`]),
  );
  for (const outcome of ['success', 'fatal'] as const) {
    const args = [...(await db.prepareGeneration(u)), `gen_m7_perf_${randomUUID()}`];
    const h = await timed(s, 'purchased_hold', record, () =>
      db.svc<{ generation_job_id: string }>('request_generation', args),
    );
    const { job_id } = await db.one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [
      h.generation_job_id,
    ]);
    const job = await claim(db, job_id);
    if (outcome === 'success')
      await timed(s, 'commit', record, () =>
        db.svc('commit_generation', [
          h.generation_job_id,
          job.lease_token,
          `org/${randomUUID()}.pdf`,
          'a'.repeat(64),
          1234,
          JSON.stringify({ template: 'm7', pages: 1 }),
        ]),
      );
    else
      await timed(s, 'release', record, () =>
        db.svc('fail_job', [job.id, job.lease_token, 'RENDER_FAILED', 'M7 perf failure', false]),
      );
  }
  const d = `dp_m7_${randomUUID()}`;
  await timed(s, 'dispute_hold', record, () => db.svc('record_dispute', [pi, ch, d, 'needs_response']));
  await timed(s, 'dispute_release', record, () => db.svc('record_dispute', [pi, ch, d, 'won']));
  await timed(s, 'refund', record, () =>
    db.svc('refund_purchase', [g.payment_id, 1, 129, 'M7 perf refund', `refund_m7_${randomUUID()}`]),
  );
}

/** Claims one specific job (untimed). Claims are serialised per database so that concurrent
 * sessions never take each other's job: each puts its job at the head of the queue, then claims one. */
const claimLocks = new Map<string, Promise<unknown>>();
async function claim(db: Db, jobId: string) {
  const prev = claimLocks.get(db.name) ?? Promise.resolve();
  const next = prev.then(async () => {
    await db.sql(
      `update public.jobs set run_after = (select least(min(run_after), '2000-01-01') - interval '1 second'
                                             from public.jobs where status in ('queued','retry_scheduled'))
        where id = $1 and status in ('queued','retry_scheduled')`,
      [jobId],
    );
    const rows = await db.asService(
      async (c) => (await c.query(`select * from public.claim_jobs('m7-perf', 1, null)`)).rows,
    );
    const job = rows.find((x: { id: string }) => x.id === jobId) as { id: string; lease_token: string } | undefined;
    if (!job) throw new Error(`job was not claimed: ${JSON.stringify(rows.map((r: { id: string }) => r.id))}`);
    return job;
  });
  claimLocks.set(
    db.name,
    next.catch(() => {}),
  );
  return next;
}

/** Subscription allocation and hold at T0 for one fresh organisation; returns it for the expiry. */
async function subscriptionCycle(db: Db, s: Samples, record: boolean) {
  const u = await db.createUser('M7 perf subscription');
  const sub = `sub_m7_${randomUUID()}`;
  const end = addMonths(T0, 1);
  await db.svc('sync_subscription', [u.orgId, sub, 'plan_monthly', 'active', T0, T0, end, false, null]);
  await timed(s, 'allocation', record, () =>
    db.svc('record_invoice_paid', [u.orgId, sub, `in_m7_${randomUUID()}`, T0, end, db.paymentJson(200)]),
  );
  if (with74b && db.name.includes('rev3'))
    await timed(s, 'terms_lookup', record, () => db.svc('subscription_terms_for_invoice', [u.orgId, sub, T0]));
  const args = [...(await db.prepareGeneration(u)), `gen_m7_perf_${randomUUID()}`];
  await timed(s, 'subscription_hold', record, () => db.svc('request_generation', args));
  return u;
}

async function runBatch(db: Db, cycles: number, sessions: number): Promise<Samples> {
  const s: Samples = {};
  await db.setClock(null);
  await Promise.all(
    Array.from({ length: sessions }, async () => {
      for (let i = 0; i < cycles; i++) await purchasedCycle(db, s, i >= WARMUP);
    }),
  );
  await db.setClock(T0);
  const subs: { u: { orgId: string }; record: boolean }[][] = await Promise.all(
    Array.from({ length: sessions }, async () => {
      const out: { u: { orgId: string }; record: boolean }[] = [];
      for (let i = 0; i < cycles; i++)
        out.push({ u: await subscriptionCycle(db, s, i >= WARMUP), record: i >= WARMUP });
      return out;
    }),
  );
  await db.setClock(addMonths(T0, 1).replace('T12', 'T13'));
  await Promise.all(
    subs.map(async (list) => {
      for (const { u, record } of list)
        await timed(s, 'expiry', record, () => db.svc('ensure_current_allowance', [u.orgId]));
    }),
  );
  await db.setClock(null);
  return s;
}

const pct = (xs: number[], p: number) => {
  const a = [...xs].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.ceil((p / 100) * a.length) - 1)];
};
const r2 = (x: number) => Math.round(x * 100) / 100;

function compare(before: Samples, after: Samples) {
  const out: Record<string, unknown> = {};
  let pass = true;
  for (const op of Object.keys(before).sort()) {
    const b = before[op];
    const a = after[op] ?? [];
    const row: Record<string, unknown> = { samples_before: b.length, samples_after: a.length };
    for (const p of [50, 95, 99]) {
      const pb = pct(b, p);
      const pa = pct(a, p);
      row[`p${p}`] = { before: r2(pb), after: r2(pa), diff_ms: r2(pa - pb), change_pct: r2(((pa - pb) / pb) * 100) };
    }
    const p95 = row.p95 as { before: number; after: number; diff_ms: number; change_pct: number };
    const relOk = p95.change_pct <= 25;
    const absOk = p95.diff_ms <= 5;
    row.verdict = { relative_le_25pct: relOk, added_le_5ms: absOk, pass: relOk && absOk };
    pass &&= relOk && absOk;
    out[op] = row;
  }
  return { pass, operations: out };
}

describe('Revision 3 performance (D-R3-4)', () => {
  let twin: Db;
  let rev3: Db;

  afterAll(async () => {
    await saveEvidence(
      withR1
        ? 'perf-r1-3920-vs-3910'
        : withO1
          ? 'perf-7.4b-o1-vs-7.4a'
          : with74b
            ? 'perf-7.4b-vs-7.4a'
            : with74a
              ? 'perf-7.4a-vs-7.3c'
              : with72
                ? 'perf-7.2-vs-7.1'
                : 'perf-rev3',
      report,
    );
    if (!keep) {
      if (twin) await dropDb(twin);
      if (rev3) await dropDb(rev3);
    }
    await closeHarness();
  });

  it('measures every credit operation type before and after, single-session and concurrent', async () => {
    twin = await createDb('perf_twin');
    rev3 = await createDb('perf_rev3');
    for (const db of [twin, rev3]) await db.setGenerationEnabled(true);
    // M7_WITH_72=1 measures the Stage 7.2 schema (3100 + 3200 + 3300, switches off) against the accepted
    // Stage 7.1 baseline: the twin then gets 3100 (identical to commit 879d8d8), not 3000.
    if (withR1) {
      const { [M3920]: _measured, ...before } = await filesAfterBase();
      expect(_measured).toBeDefined();
      const t = await applyWithCli(twin, before);
      expect(t.code).toBe(0);
    } else if (with74b) {
      const t = await applyWithCli(twin, {
        ...(await stage73cFiles()),
        [M3700]: await readRepo(`supabase/migrations/${M3700}`),
      });
      expect(t.code).toBe(0);
    } else if (with74a) {
      const t = await applyWithCli(twin, await stage73cFiles());
      expect(t.code).toBe(0);
    } else if (with72) {
      const t = await applyWithCli(twin, { [MIGRATION_3100]: await migration3100() });
      expect(t.code).toBe(0);
    }
    const r = await applyWithCli(
      rev3,
      withR1
        ? await filesAfterBase()
        : with74b
          ? {
              ...(await stage73cFiles()),
              [M3700]: await readRepo(`supabase/migrations/${M3700}`),
              [M3800]: await readRepo(`supabase/migrations/${M3800}`),
              ...(withO1
                ? Object.fromEntries(
                    await Promise.all(O1_FILES.map(async (f) => [f, await readRepo(`supabase/migrations/${f}`)])),
                  )
                : {}),
            }
          : with74a
            ? { ...(await stage73cFiles()), [M3700]: await readRepo(`supabase/migrations/${M3700}`) }
            : with72
              ? await stage72Files()
              : { [MIGRATION_3100]: await migration3100() },
    );
    expect(r.code).toBe(0);

    const merged = {
      single: { twin: {} as Samples, rev3: {} as Samples },
      concurrent: { twin: {} as Samples, rev3: {} as Samples },
    };
    const add = (into: Samples, from: Samples) => {
      for (const [k, v] of Object.entries(from)) (into[k] ??= []).push(...v);
    };
    const order: string[] = [];
    for (let round = 0; round < ROUNDS; round++) {
      const pair: [string, Db][] =
        round % 2 === 0
          ? [
              ['twin', twin],
              ['rev3', rev3],
            ]
          : [
              ['rev3', rev3],
              ['twin', twin],
            ];
      for (const [name, db] of pair) {
        add(merged.single[name as 'twin' | 'rev3'], await runBatch(db, CYCLES, 1));
        order.push(`round ${round + 1} single ${name}`);
      }
      for (const [name, db] of pair) {
        add(merged.concurrent[name as 'twin' | 'rev3'], await runBatch(db, CONC_CYCLES, CONC));
        order.push(`round ${round + 1} concurrent ${name}`);
      }
    }
    const recon = await rev3.asService(async (c) => ({
      balances: (await c.query(`select * from public.reconcile_balances()`)).rows,
      lots: (await c.query(`select * from public.reconcile_lots()`)).rows,
    }));
    const triggerStats = await rev3.sql(
      `select funcname, calls::int, round(self_time::numeric, 1) as self_ms, round(total_time::numeric, 1) as total_ms
         from pg_stat_user_functions where funcname like 'lot_%' order by 1`,
    );
    Object.assign(report, {
      config: {
        rounds: ROUNDS,
        cycles_single: CYCLES,
        warmup_cycles: WARMUP,
        sessions_concurrent: CONC,
        cycles_per_session: CONC_CYCLES,
      },
      order,
      single: compare(merged.single.twin, merged.single.rev3),
      concurrent: compare(merged.concurrent.twin, merged.concurrent.rev3),
      ...(with74b
        ? {
            terms_lookup_added_ms: Object.fromEntries(
              (['single', 'concurrent'] as const).map((m) => {
                const xs = merged[m].rev3.terms_lookup ?? [];
                const p95 = r2(pct(xs, 95));
                return [
                  m,
                  { samples: xs.length, p50: r2(pct(xs, 50)), p95, p99: r2(pct(xs, 99)), added_le_5ms: p95 <= 5 },
                ];
              }),
            ),
          }
        : {}),
      rev3_reconciliation_after: recon,
      trigger_function_stats: triggerStats,
    });
    console.log(`PERF ${JSON.stringify(report, null, 1)}`);
    expect(recon).toEqual({ balances: [], lots: [] });
  }, 3_600_000);
});
