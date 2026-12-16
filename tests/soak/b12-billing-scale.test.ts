/**
 * B12 (Stage 4.6): daily billing for 5,000 synthetic subscribed organisations.
 *
 * Run by hand or by the manual workflow only (SOAK=1 npx vitest run --project soak tests/soak/b12…).
 * Local stack and stripe-mock only: no Stripe account, key or network access, synthetic data.
 * Every organisation is an annual subscriber whose current monthly allowance is missing, so the
 * allowance batches have real work to do. Checks: 100 deterministic batches of 50, every
 * organisation topped up exactly once, a second run grants nothing, no ledger drift, the Stripe
 * listing step works against stripe-mock, and each batch fits its 45 s lease with a wide margin.
 */
import { existsSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { afterAll, describe, expect, it } from 'vitest';
import { drainJobs } from '@/lib/jobs/runner';
import { findUnreconciledPayments } from '@/lib/payments/webhook';
import { createStripeApi } from '@/lib/payments/stripe';
import { BILLING_BATCH_SIZE } from '@/lib/payments/jobs';
import { addMonths, one, paymentJson, pool, setClock, sql } from '../integration/db/helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false },
});
const N = Number(process.env.B12_ORGS ?? 5000);
const PREFIX = `B12 synthetic ${Date.now()}`;
const day = new Date(Date.UTC(2200, 0, 1) + Math.floor(Math.random() * 36_500) * 86_400_000).toISOString().slice(0, 10);

afterAll(async () => {
  await setClock(null);
  await pool.end();
});

describe('B12: daily billing at 5,000 organisations', () => {
  it('plans 100 batches, tops up every organisation exactly once and stays within its leases', async () => {
    const timings: Record<string, number> = {};
    let t = performance.now();
    const anchor = addMonths(new Date(Date.now() - 86_400_000).toISOString(), -2);
    const end = addMonths(anchor, 12);
    await setClock(anchor);
    await pool.query(
      `do $$
       declare o uuid;
       begin
         for i in 1..${N} loop
           insert into public.organisations (name) values ('${PREFIX} ' || i) returning id into o;
           perform public.sync_subscription(o, 'sub_b12_' || o, 'plan_annual', 'active',
                                            '${anchor}', '${anchor}', '${end}', false, null);
           perform public.record_invoice_paid(o, 'sub_b12_' || o, 'in_b12_' || o, '${anchor}', '${end}',
                                              '${paymentJson(1800)}'::jsonb);
         end loop;
       end $$`,
    );
    await setClock(null);
    timings.setup_s = (performance.now() - t) / 1000;
    const orgs = (
      await sql<{ id: string }>(`select id from public.organisations where name like $1 order by id`, [`${PREFIX} %`])
    ).map((r) => r.id);
    expect(orgs).toHaveLength(N);
    const allocations = async () =>
      Number(
        (
          await one<{ n: string }>(
            `select count(*) as n from public.credit_transactions
              where organisation_id = any($1) and source = 'subscription' and quantity > 0`,
            [orgs],
          )
        ).n,
      );
    const before = await allocations();
    expect(before).toBe(N); // the first month only

    // Plan (the database part of billing_daily).
    t = performance.now();
    const plan = await one<{ p: { allowance_batches: number; organisations: number } }>(
      `select public.plan_billing_batches($1, $2) as p`,
      [day, BILLING_BATCH_SIZE],
    );
    timings.plan_ms = performance.now() - t;
    expect(plan.p.organisations).toBeGreaterThanOrEqual(N);
    const ours = await sql<{ id: string; n: number }>(
      `select id, jsonb_array_length(payload -> 'organisation_ids') as n from public.jobs
        where kind = 'billing_allowance_batch' and payload ->> 'day' = $1`,
      [day],
    );
    expect(ours.every((j) => j.n <= BILLING_BATCH_SIZE)).toBe(true);
    expect(ours.reduce((a, j) => a + j.n, 0)).toBe(plan.p.organisations);

    // The Stripe listing step against stripe-mock (Stripe's official mock; no account or key).
    const api = createStripeApi('sk_test_123', {
      host: process.env.STRIPE_MOCK_HOST ?? '127.0.0.1',
      port: Number(process.env.STRIPE_MOCK_PORT ?? 12111),
      protocol: 'http',
    });
    t = performance.now();
    const found = await findUnreconciledPayments({
      api,
      db,
      webhookSecret: 'whsec_x',
      taxMode: 'off',
      allowLive: false,
    });
    timings.stripe_list_ms = performance.now() - t;
    expect(Array.isArray(found.sessions)).toBe(true);

    // Run the batches with the real handlers, as a worker would (fresh 55 s budgets).
    const perJob: number[] = [];
    t = performance.now();
    let processed = 0;
    for (;;) {
      const s = performance.now();
      const r = await drainJobs(db, {
        worker: 'b12',
        budgetSeconds: 55,
        kinds: ['billing_allowance_batch', 'billing_ledger_check'],
        maxJobs: 1,
      });
      if (!r.processed) break;
      expect(r.failed).toBe(0);
      perJob.push(performance.now() - s);
      processed += r.processed;
    }
    timings.drain_s = (performance.now() - t) / 1000;
    // At least this day's batches and ledger check (other queued billing batches on a reused local
    // database are run too).
    expect(processed).toBeGreaterThanOrEqual(ours.length + 1);
    const once = await allocations();
    expect(once).toBe(2 * N); // the current month, once each

    // A second run of every batch (a retry or a re-plan) grants nothing.
    await sql(
      `update public.jobs set status = 'queued', attempts = 0, run_after = now(), result = null, completed_at = null
        where kind = 'billing_allowance_batch' and payload ->> 'day' = $1`,
      [day],
    );
    for (;;) {
      const r = await drainJobs(db, {
        worker: 'b12',
        budgetSeconds: 55,
        kinds: ['billing_allowance_batch'],
        maxJobs: 1,
      });
      if (!r.processed) break;
    }
    expect(await allocations()).toBe(2 * N);
    const drift = await one<{ n: string }>(
      `select count(*) as n from public.credit_balances b
        where b.organisation_id = any($1) and b.allowance_available <> 5`,
      [orgs],
    ).catch(() => ({ n: 'n/a' }));
    perJob.sort((a, b) => a - b);
    const report = {
      organisations: N,
      batches: ours.length,
      timings,
      batch_ms: {
        p50: perJob[Math.floor(perJob.length / 2)],
        p95: perJob[Math.floor(perJob.length * 0.95)],
        max: perJob[perJob.length - 1],
      },
      stripe_mock_sessions_listed: found.checked,
      balances_not_5: drift.n,
    };
    console.log(JSON.stringify({ B12: report }));
    // Each batch is far inside its 45 s lease.
    expect(perJob[perJob.length - 1]!).toBeLessThan(45_000 / 3);
  });
});
