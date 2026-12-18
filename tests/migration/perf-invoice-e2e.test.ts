/**
 * Stage 7.4b performance verification, Option B
 * (docs/reviews/milestone-7-stage-4b-performance-verification.md): end-to-end `invoice.paid`
 * handling, Stage 7.4a against Stage 7.4b, through the real `handleStripeWebhook` with the fake
 * Stripe API. Measurement only: local throwaway databases, local PostgREST, no real Stripe call.
 *
 * The same file runs in two source trees:
 *   - Stage 7.4a: a scratch worktree of commit 2ec84d5 (application code of 7.4a) against twin
 *     database `m7_e2e_74a` (migrations up to 3700);
 *   - Stage 7.4b: this branch against twin `m7_e2e_74b` (migrations up to 3800).
 * `@/lib/payments/webhook` and `../support/fake-stripe` therefore resolve to each version's own
 * code. Each twin is served by its own PostgREST container with the local stack's configuration
 * (only the database name differs); the webhook's `db` client talks to it over HTTP as in
 * production (supabase-js uses the same PostgREST client; the Kong gateway is not in the path for
 * either twin).
 *
 * Phases (M7_E2E_PHASE):
 *   setup    create both twins (CLI migrations), price ids, generation on; keep them;
 *   measure  one batch: M7_E2E_DB, M7_E2E_REST_URL, M7_E2E_LABEL, M7_E2E_MODE (single|concurrent),
 *            M7_E2E_ROUND; writes $M7_E2E_OUT (default /tmp/m7-evidence/e2e)/<label>.<mode>.r<round>.json;
 *   teardown drop both twins.
 *
 * A batch reproduces the P-1 shape: purchased cycles; then per subscription cycle (after untimed
 * setup of a subscription paid for its first period), with the two scenarios in alternating order:
 *   renewal     the subscription renews in Stripe ([T0, T0+1m]); timed `invoice.paid`
 *               (`subscription_cycle`) for an already stored subscription;
 *   first_sight timed `invoice.paid` (`subscription_create`) for a subscription never seen before;
 * then a generation hold; then expiry. Each timed call must return 200 with outcome `processed`.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import pg from 'pg';
import { PostgrestClient } from '@supabase/postgrest-js';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { handleStripeWebhook, type WebhookDeps } from '@/lib/payments/webhook';
import { FakeStripe, rid } from '../support/fake-stripe';
import { addMonths, applyWithCli, bind, closeHarness, createDb, dropDb, readRepo, stage72Files } from './harness';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const PHASE = process.env.M7_E2E_PHASE ?? 'measure';
const T0 = '2027-01-10T12:00:00Z';
const A0 = addMonths(T0, -1);
const END = addMonths(T0, 1);
const WARMUP = 10;
const SINGLE = Number(process.env.M7_E2E_SINGLE ?? 400);
const CONC = 8;
const CONC_CYCLES = Number(process.env.M7_E2E_CONC_CYCLES ?? 50);
const PRICE = 'price_e2eStarter';
const AMOUNT = 500;
const TWINS = {
  m7_e2e_74a: [
    '20261217003400_catalogue_offered.sql',
    '20261217003500_catalogue_tiers.sql',
    '20261217003600_price_link_guard.sql',
    '20261217003700_subscription_change_safety.sql',
  ],
  m7_e2e_74b: [
    '20261217003400_catalogue_offered.sql',
    '20261217003500_catalogue_tiers.sql',
    '20261217003600_price_link_guard.sql',
    '20261217003700_subscription_change_safety.sql',
    '20261217003800_plan_changes.sql',
    '20261218003850_invoice_read_context.sql',
    '20261218003860_invoice_write_classification.sql',
  ],
};
/**
 * Stage 7.4b Option O-1, step 9 diagnostics (docs/reviews/milestone-7-stage-4b-option-o1-step9-protocol.md):
 * two identical O-1 twins for the A/A noise floor (P-D1), and a 3850 twin with a fresh O-1 twin for
 * P-D2 and P-D3 (the 3850 side runs the reference invoice path through vitest.o1-diff.config.mts).
 * Built only with M7_E2E_SET=diagnostics; the measurements of record use the two twins above.
 */
const O1 = [...TWINS.m7_e2e_74b];
const DIAGNOSTIC_TWINS = {
  m7_e2e_aa1: O1,
  m7_e2e_aa2: O1,
  m7_e2e_3850: O1.slice(0, -1),
  m7_e2e_pd2: O1,
};
const ALL_TWINS: Record<string, string[]> = { ...TWINS, ...DIAGNOSTIC_TWINS };
const SET: Record<string, string[]> = process.env.M7_E2E_SET === 'diagnostics' ? DIAGNOSTIC_TWINS : TWINS;
const OUT = process.env.M7_E2E_OUT ?? '/tmp/m7-evidence/e2e';
const hour = (iso: string, n = 1) => new Date(new Date(iso).getTime() + n * 3_600_000).toISOString();
const unixOf = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);

function cpuTimes() {
  return readFile('/proc/stat', 'utf8').then((s) => {
    const f = s.split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
    const idle = f[3] + (f[4] ?? 0);
    return { idle, total: f.reduce((a, b) => a + b, 0) };
  });
}

function startSampler(url: string) {
  const client = new pg.Client({ connectionString: url });
  const counts: Record<string, number> = {};
  const active: number[] = [];
  const backends: number[] = [];
  let stop = false;
  const done = (async () => {
    await client.connect();
    while (!stop) {
      const r = await client.query<{ a: string; w: string; state: string }>(
        `select coalesce(nullif(application_name, ''), 'unnamed') as a, state,
                coalesce(wait_event_type || ':' || wait_event, 'CPU (no wait event)') as w
           from pg_stat_activity
          where datname = current_database() and pid <> pg_backend_pid() and backend_type = 'client backend'`,
      );
      backends.push(r.rows.length);
      const act = r.rows.filter((x) => x.state === 'active');
      active.push(act.length);
      for (const x of act) {
        const k = `${x.a.toLowerCase().startsWith('postgrest') ? 'postgrest' : 'harness'} | ${x.w}`;
        counts[k] = (counts[k] ?? 0) + 1;
      }
      await new Promise((d) => setTimeout(d, 10));
    }
    await client.end();
  })();
  return async () => {
    stop = true;
    await done;
    const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
    return {
      samples: active.length,
      active_backends: { p50: med(active), max: Math.max(0, ...active) },
      client_backends: { p50: med(backends), max: Math.max(0, ...backends) },
      states: counts,
    };
  };
}

describe('Stage 7.4b Option B: end-to-end invoice.paid', () => {
  it(`phase ${PHASE}`, async () => {
    if (PHASE === 'setup') {
      for (const [name, extra] of Object.entries(SET)) {
        const db = await createDb(name.replace(/^m7_/, ''));
        const files = await stage72Files();
        for (const f of extra) files[f] = await readRepo(`supabase/migrations/${f}`);
        expect((await applyWithCli(db, files)).code).toBe(0);
        await db.setGenerationEnabled(true);
        await db.svc('sync_stripe_prices', [
          JSON.stringify([
            {
              key: 'plan_starter',
              stripe_price_id: PRICE,
              amount_minor: AMOUNT,
              currency: 'gbp',
              interval: 'month',
              tax_behavior: 'inclusive',
              active: true,
              livemode: false,
            },
          ]),
        ]);
        expect(await db.one(`select key from public.credit_products where stripe_price_id = $1`, [PRICE])).toEqual({
          key: 'plan_starter',
        });
        await db.close();
      }
      await closeHarness();
      return;
    }
    if (PHASE === 'teardown') {
      for (const name of Object.keys(SET)) await dropDb(bind(name));
      await closeHarness();
      return;
    }

    const name = process.env.M7_E2E_DB as string;
    const restUrl = process.env.M7_E2E_REST_URL as string;
    const label = process.env.M7_E2E_LABEL as string;
    const mode = process.env.M7_E2E_MODE as 'single' | 'concurrent';
    const round = process.env.M7_E2E_ROUND as string;
    expect(Object.keys(ALL_TWINS)).toContain(name);
    const db = bind(name);
    const flags = await db.sql<{ key: string; enabled: boolean }>(
      `select key, enabled from app.feature_flags where key in ('plan_changes', 'credit_rollover', 'signup_credits')`,
    );
    expect(flags.every((f) => !f.enabled)).toBe(true);
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY as string;
    // Optional request trace (M7_E2E_TRACE=1): every PostgREST request of the measured phase, by
    // endpoint, with its client-side duration. Only the webhook handler uses PostgREST here.
    const trace: Record<string, number[]> = {};
    let tracing = false;
    const tracedFetch: typeof fetch = async (input, init) => {
      const t = performance.now();
      const res = await fetch(input, init);
      if (tracing) {
        const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        (trace[`${init?.method ?? 'GET'} ${u.pathname}`] ??= []).push(performance.now() - t);
      }
      return res;
    };
    const rest = new PostgrestClient(restUrl, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
      ...(process.env.M7_E2E_TRACE === '1' ? { fetch: tracedFetch } : {}),
    });

    let clock = new Date(hour(A0));
    const stripe = new FakeStripe();
    stripe.clock = () => Math.floor(clock.getTime() / 1000);
    stripe.addPrice(PRICE, { unit_amount: AMOUNT, interval: 'month' });
    const deps = {
      api: stripe,
      db: rest as unknown as SupabaseClient,
      webhookSecret: stripe.webhookSecret,
      taxMode: 'off',
      allowLive: false,
      now: () => clock,
    } as WebhookDeps;
    const send = async (type: string, object: Record<string, unknown>) => {
      const d = stripe.delivery(type, object);
      return handleStripeWebhook(d.payload, d.signature, deps);
    };
    /** Fails with the full webhook response, so an unexpected outcome is reported, never hidden. */
    const ok = (r: { status: number; body: unknown }, what: string, processed = true) => {
      const good = r.status === 200 && (!processed || (r.body as { outcome?: string })?.outcome === 'processed');
      if (!good) throw new Error(`${what}: status ${r.status} body ${JSON.stringify(r.body)}`);
    };
    const at = async (iso: string) => {
      clock = new Date(iso);
      await db.setClock(iso);
    };
    const sessions = mode === 'single' ? 1 : CONC;
    const cycles = mode === 'single' ? SINGLE : CONC_CYCLES;

    async function customerOrg() {
      const u = await db.createUser('M7 e2e');
      const customer = rid('cus');
      await db.svc('link_stripe_customer', [u.orgId, u.userId, customer]);
      return { ...u, customer };
    }

    // Untimed setup: one subscription per cycle, paid for [A0, T0].
    await at(hour(A0));
    const started = await Promise.all(
      Array.from({ length: sessions }, async () => {
        const out: { org: Awaited<ReturnType<typeof customerOrg>>; subId: string }[] = [];
        for (let i = 0; i < cycles; i++) {
          const org = await customerOrg();
          const sub = stripe.subscription({
            customer: org.customer,
            org: org.orgId,
            priceId: PRICE,
            anchor: A0,
            periodEnd: T0,
          });
          ok(await send('customer.subscription.created', sub), 'setup subscription.created', false);
          const inv = stripe.invoice({
            subscription: sub.id,
            priceId: PRICE,
            start: A0,
            end: T0,
            amount: AMOUNT,
            billingReason: 'subscription_create',
          });
          const r = await send('invoice.paid', inv);
          ok(r, 'setup invoice.paid');
          out.push({ org, subId: sub.id });
        }
        return out;
      }),
    );

    // P-1 workload part 1: purchased cycles (real time, as perf-rev3).
    await db.setClock(null);
    // harness.ts caches the platform admin lazily without caching the promise: 8 sessions calling it
    // at once can return an id whose platform_admins row is not yet inserted (FORBIDDEN, series 1).
    // Create it once here, before the sessions start.
    await db.platformAdmin();
    await Promise.all(
      Array.from({ length: sessions }, async () => {
        for (let i = 0; i < cycles; i++) {
          const u = await db.createUser('M7 e2e purchased');
          const g = await db.svc<{ payment_id: string }>('grant_purchased_credits', [
            u.orgId,
            'credits_10',
            `cs_m7_e2e_${randomUUID()}`,
            db.paymentJson(1290),
          ]);
          await db.svc('link_payment_charge', [g.payment_id, `pi_m7_${randomUUID()}`, `ch_m7_${randomUUID()}`]);
          await db.svc('admin_adjust_credits', [
            u.orgId,
            await db.platformAdmin(),
            1,
            'M7 e2e',
            `adj_m7_${randomUUID()}`,
          ]);
        }
      }),
    );

    // Measured phase at T0 + 1 h.
    await at(hour(T0));
    const samples: Record<'renewal' | 'first_sight', number[]> = { renewal: [], first_sight: [] };
    const loop = monitorEventLoopDelay({ resolution: 1 });
    const sampler = startSampler(db.url);
    const cpu0 = await cpuTimes();
    const t0 = performance.now();
    tracing = true;
    loop.enable();
    const orgs = await Promise.all(
      started.map(async (list) => {
        const out: string[] = [];
        for (let i = 0; i < list.length; i++) {
          const rec = i >= WARMUP;
          const { org, subId } = list[i];
          const renewal = async () => {
            const s = stripe.subscriptions.get(subId) as {
              items: { data: { current_period_start: number; current_period_end: number }[] };
            };
            s.items.data[0].current_period_start = unixOf(T0);
            s.items.data[0].current_period_end = unixOf(END);
            const inv = stripe.invoice({
              subscription: subId,
              priceId: PRICE,
              start: T0,
              end: END,
              amount: AMOUNT,
              billingReason: 'subscription_cycle',
            });
            const t = performance.now();
            const r = await send('invoice.paid', inv);
            const ms = performance.now() - t;
            ok(r, 'renewal invoice.paid');
            if (rec) samples.renewal.push(ms);
          };
          const firstSight = async () => {
            const o2 = await customerOrg();
            const sub = stripe.subscription({
              customer: o2.customer,
              org: o2.orgId,
              priceId: PRICE,
              anchor: T0,
              periodEnd: END,
            });
            const inv = stripe.invoice({
              subscription: sub.id,
              priceId: PRICE,
              start: T0,
              end: END,
              amount: AMOUNT,
              billingReason: 'subscription_create',
            });
            const t = performance.now();
            const r = await send('invoice.paid', inv);
            const ms = performance.now() - t;
            ok(r, 'first-sight invoice.paid');
            if (rec) samples.first_sight.push(ms);
            out.push(o2.orgId);
          };
          if (i % 2 === 0) {
            await renewal();
            await firstSight();
          } else {
            await firstSight();
            await renewal();
          }
          const args = [...(await db.prepareGeneration(org)), `gen_m7_e2e_${randomUUID()}`];
          await db.svc('request_generation', args);
          out.push(org.orgId);
        }
        return out;
      }),
    );
    loop.disable();
    tracing = false;
    const elapsed = performance.now() - t0;
    const cpu1 = await cpuTimes();
    const activity = await sampler();

    // P-1 workload part 3: expiry.
    await db.setClock(hour(END));
    await Promise.all(
      orgs.map(async (list) => {
        for (const org of list) await db.svc('ensure_current_allowance', [org]);
      }),
    );
    await db.setClock(null);

    // Correctness spot check: every renewal and first-sight subscription has its allocation.
    const recon = await db.asService(async (c) => ({
      balances: (await c.query(`select * from public.reconcile_balances()`)).rows.length,
      lots: (await c.query(`select * from public.reconcile_lots()`)).rows.length,
    }));
    const busy = 1 - (cpu1.idle - cpu0.idle) / (cpu1.total - cpu0.total);
    const evidence = {
      label,
      mode,
      round,
      database: name,
      sessions,
      cycles,
      warmup: WARMUP,
      samples,
      measured_phase_ms: Math.round(elapsed),
      host_cpu_busy_pct: Math.round(busy * 1000) / 10,
      event_loop_delay_ms: {
        p50: loop.percentile(50) / 1e6,
        p95: loop.percentile(95) / 1e6,
        p99: loop.percentile(99) / 1e6,
        max: loop.max / 1e6,
      },
      pg_stat_activity: activity,
      reconciliation_rows: recon,
      ...(process.env.M7_E2E_TRACE === '1' ? { postgrest_trace: trace } : {}),
    };
    await mkdir(OUT, { recursive: true });
    await writeFile(`${OUT}/${label}.${mode}.r${round}.json`, JSON.stringify(evidence, null, 1));
    expect(recon).toEqual({ balances: 0, lots: 0 });
    expect(samples.renewal.length).toBe(sessions * (cycles - WARMUP));
    await db.close();
    await closeHarness();
  }, 3_600_000);
});
