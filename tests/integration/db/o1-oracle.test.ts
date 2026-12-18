/**
 * Stage 7.4b Option O-1, migration 3860 (spec revision 6, §5.2, §12.5, §13 O-T5): the
 * extraction-inclusive oracle. Seeded, generated Stripe-shaped invoices go through the line
 * completion (`completeInvoiceLines`, with the fake listing and its fault modes), the extraction
 * (`extractInvoiceInput`) and the SQL classifier, and are compared with the unchanged TypeScript
 * oracle (`classifyInvoice`) on the same completed invoice. Each case also compares, inside one
 * rolled-back transaction on a fixture subscription:
 *   - the helper's period start and terms with the 3850 `invoiceContext` rule (reference copy);
 *   - `app.billed_product_key` with the 3850 `billedProductKey`;
 *   - the helper's deferral decision with the 3850 `deferIfAwaitingAcceptance`, same fixed clock.
 *
 * Complete lists: zero disagreements. Incomplete lists: the fixed expected result of §5.2 on the
 * lines §12.5 step 3 selects, and full agreement with the oracle where two or more are visible.
 * At least 5,000 cases and at least 200 per class (stratified top-up). The seed is printed; set
 * O1_SEED to replay. Local database only; synthetic data only; no Stripe call.
 */
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  classifyInvoice,
  completeInvoiceLines,
  extractInvoiceInput,
  type NonStandardReason,
  type StoredTerms,
  type WebhookDeps,
} from '@/lib/payments/webhook';
import type { Invoice, InvoiceLinePage } from '@/lib/payments/stripe';
import { lineFaultPager, type LineFault } from '../../support/fake-stripe';
import { completed, invoice, line, oracle, type Cls, type LineSpec } from '../../support/o1-invoices';
import { reference } from '../../support/reference/invoice-path-3850';
import { PRICE, hour, o1Env, type O1Env } from '../../support/o1-env';
import { LEGACY_CONFIRMATION_VERSION, requestPlanChange } from '@/lib/payments/plan-changes';
import { pool } from './helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('these tests need the local stack (.env.local)');

const SEED = Number(process.env.O1_SEED ?? 74_860_001);
const CASES = Number(process.env.O1_CASES ?? 5000);
const PER_CLASS = 200;
const E = 10; // Stripe's embedded line count (and the fake's default)

// ---------------------------------------------------------------------------
// Seeded generator (mulberry32)
// ---------------------------------------------------------------------------
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
type R = () => number;
const pick = <T>(r: R, w: [number, T][]): T => {
  const total = w.reduce((s, [p]) => s + p, 0);
  let x = r() * total;
  for (const [p, v] of w) if ((x -= p) < 0) return v;
  return w[w.length - 1][1];
};
const int = (r: R, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));

// Fixture time: the subscription starts at A; invoice periods sit after it.
const A = '2032-01-05T09:00:00.000Z';
const PS = Math.floor(new Date('2032-02-05T09:00:00.000Z').getTime() / 1000);
const PE = Math.floor(new Date('2032-03-05T09:00:00.000Z').getTime() / 1000);
const STORED = PRICE.plan_starter;
const INACTIVE = PRICE.plan_monthly; // made inactive inside each case's transaction (N-14)

type Mode = 'embedded' | 'paged' | LineFault;
type Gen = {
  inv: Invoice;
  all: ReturnType<typeof line>[];
  mode: Mode;
  terms: StoredTerms;
  held: boolean;
  tax: 'off' | 'stripe_tax';
  request: null | { rel: 'before' | 'at' | 'after'; inside: boolean };
};

function gen(r: R): Gen {
  const n = pick<() => number>(r, [
    [5, () => 0],
    [60, () => 1],
    [20, () => int(r, 2, 3)],
    [10, () => int(r, 4, 15)],
    [5, () => int(r, 101, 1050)],
  ])();
  const storedPrice = pick<string | null>(r, [
    [85, STORED],
    [10, null],
    [5, ''],
  ]);
  const curCat = pick(r, [
    [55, 'gbp'],
    [5, 'GBP'],
    [5, 'mixed'],
    [10, 'iso'],
    [5, 'null'],
    [5, 'empty'],
    [5, 'malformed'],
    [10, 'nonascii'],
  ] as [number, string][]);
  let storedCurrency = 'GBP';
  let currency: string | null;
  switch (curCat) {
    case 'gbp':
      currency = 'gbp';
      break;
    case 'GBP':
      currency = 'GBP';
      break;
    case 'mixed':
      currency = pick(r, [
        [1, 'gBp'],
        [1, 'Gbp'],
        [1, 'gbP'],
      ] as [number, string][]);
      break;
    case 'iso':
      currency = pick(r, [
        [1, 'eur'],
        [1, 'usd'],
        [1, 'sek'],
        [1, 'EUR'],
      ] as [number, string][]);
      break;
    case 'null':
      currency = null;
      break;
    case 'empty':
      currency = '';
      break;
    case 'malformed':
      currency = pick(r, [
        [1, 'gb'],
        [1, 'gbpx'],
        [1, 'g1p'],
        [1, ' gbp'],
      ] as [number, string][]);
      break;
    default: {
      const [c, s] = pick(r, [
        [1, ['ſek', 'SEK']],
        [1, ['ıNR', 'INR']],
        [1, ['gbр', 'GBP']], // Cyrillic р
        [1, ['ß', 'GBP']],
        [1, ['eßß', 'GBP']],
        [1, ['ſek', 'GBP']],
      ] as [number, [string, string]][]);
      currency = c;
      storedCurrency = s;
    }
  }
  const total = pick<number | null>(r, [
    [60, 500],
    [25, int(r, 1, 3000)],
    [5, 0],
    [5, null],
    [5, 500.5],
  ]);
  const held = r() < 0.15;
  const tax = r() < 0.7 ? 'off' : 'stripe_tax';
  const prorationKind = pick(r, [
    [75, 'none'],
    [10, 'sub'],
    [10, 'item'],
    [5, 'both'],
  ] as [number, string][]);
  const prorationAt = new Map<number, 'sub' | 'item'>();
  if (n > 0 && prorationKind !== 'none') {
    const i = int(r, 0, n - 1);
    if (prorationKind === 'both' && n >= 2) {
      const j = (i + 1 + int(r, 0, n - 2)) % n;
      prorationAt.set(i, 'sub');
      prorationAt.set(j, 'item');
    } else prorationAt.set(i, prorationKind === 'item' ? 'item' : 'sub');
  }
  const specs: LineSpec[] = [];
  for (let i = 0; i < n; i++) {
    const price = pick<string | { id: string } | null>(r, [
      [45, STORED],
      [
        15,
        pick(r, [
          [1, PRICE.plan_basic],
          [1, PRICE.plan_professional],
          [1, PRICE.plan_business],
        ] as [number, string][]),
      ],
      [5, INACTIVE],
      [
        10,
        pick(r, [
          [1, 'price_tcredits5'],
          [1, `price_o1_unknown_${int(r, 1, 9)}`],
        ] as [number, string][]),
      ],
      [10, null],
      [5, ''],
      [10, { id: r() < 0.6 ? STORED : PRICE.plan_basic }],
    ]);
    const amount = pick<number | null>(r, [
      [50, 500],
      [20, int(r, 1, 3000)],
      [10, 0],
      [15, -int(r, 1, 3000)],
      [5, null],
    ]);
    const same = r() < 0.7;
    const start = same ? PS : PS - int(r, 1, 40) * 86_400;
    specs.push({ price, start, end: same ? PE : start + 30 * 86_400, proration: prorationAt.get(i) ?? 'none', amount });
  }
  const all = specs.map(line);
  let mode: Mode = 'embedded';
  if (n > E) {
    mode = pick<Mode>(r, [
      [50, 'paged'],
      [5, 'empty_page'],
      [5, 'repeat_page'],
      [5, 'repeat_id'],
      [n > 100 ? 5 : 0, 'oversized'],
      [5, 'inconsistent'],
      [5, 'short'],
      [5, 'equal'],
    ]);
  }
  const inv = invoice({
    lines: all.slice(0, E),
    hasMore: n > E,
    currency,
    total,
    periodStart: PS,
    periodEnd: PE,
  });
  const terms: StoredTerms = {
    product_key: 'plan_starter',
    stripe_price_id: storedPrice as string,
    amount_minor: 500,
    currency: storedCurrency,
    interval: 'month',
    credits_per_period: 5,
  };
  const request =
    r() < 0.4
      ? {
          rel: pick(r, [
            [1, 'before'],
            [1, 'at'],
            [1, 'after'],
          ] as [number, 'before' | 'at' | 'after'][]),
          inside: r() < 0.5,
        }
      : null;
  return { inv, all, mode, terms, held, tax, request };
}

/** §12.5 step 3, derived independently from the fault mode: the lines used and completeness. */
function expectedLines(g: Gen): { count: number; complete: boolean } {
  const n = g.all.length;
  switch (g.mode) {
    case 'embedded':
      return { count: n, complete: true };
    case 'paged':
      return n <= 1000 ? { count: n, complete: true } : { count: 1000, complete: false }; // (a) / (b)
    case 'repeat_page':
    case 'repeat_id':
    case 'oversized':
      return { count: Math.min(n, 100), complete: false };
    default: // empty_page (P-4), inconsistent (P-5), short (P-1), equal (P-2)
      return { count: E, complete: false };
  }
}

function pagerApi(g: Gen) {
  let call = 0;
  const pager: (after: string | null, call: number) => InvoiceLinePage =
    g.mode === 'paged'
      ? (after) => {
          const from = after === null ? 0 : g.all.findIndex((l) => l.id === after) + 1;
          const rows = g.all.slice(from, from + 100);
          return { data: rows as unknown as InvoiceLinePage['data'], has_more: from + rows.length < g.all.length };
        }
      : lineFaultPager(g.mode as LineFault, g.all, E);
  return {
    calls: () => call,
    api: {
      listInvoiceLines: async (_id: string, after: string | null) => pager(after, ++call),
    },
  };
}

/** The fixed expected result for an incomplete list (§5.2 input domain). */
function incompleteExpected(visible: Invoice, held: boolean, t: StoredTerms, tax: 'off' | 'stripe_tax'): Cls {
  const o = oracle(visible, t, held, tax); // its period is the rule-2 period of the visible lines
  const lines = visible.lines?.data ?? [];
  const proration = lines.some((l) => extractInvoiceInput(visible, [l], true).p_lines[0].proration);
  const reason: NonStandardReason = proration ? 'proration' : held ? 'change_pending' : 'multiple_or_missing_lines';
  return { regular: false, reason, start: o.start, end: o.end };
}

const unix = (x: string | null) => (x === null ? null : Math.floor(new Date(x).getTime() / 1000));

// ---------------------------------------------------------------------------
// A pg-backed `rpc` for the reference helpers, on the case's own connection (one transaction).
// ---------------------------------------------------------------------------
function pgDb(c: PoolClient): SupabaseClient {
  return {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      const keys = Object.keys(args);
      try {
        const res = await c.query(
          `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as v`,
          keys.map((k) => args[k]),
        );
        return { data: res.rows[0].v, error: null };
      } catch (e) {
        return { data: null, error: { message: (e as Error).message } };
      }
    },
  } as unknown as SupabaseClient;
}

let env: O1Env;
let fixture: { orgId: string; subId: string };
let template: string;
const created: { id: string; userId: string }[] = [];
const tally: Record<string, number> = {};
const stats = { cases: 0, complete: 0, incomplete: 0, deferral: 0, deferred: 0, draws: 0, lines: 0, maxLines: 0 };

beforeAll(async () => {
  env = o1Env({ pool, restUrl: url, serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY! });
  await env.syncPrices();
  await env.setSwitch(true);
  try {
    // The fixture subscription (initial terms at A, plan_starter at STORED).
    const s = await env.started('plan_starter', A);
    fixture = { orgId: s.org.orgId, subId: s.sub.id };
    // A template open request on another subscription, copied per case (§5.3 rule needs one).
    const t = await env.started('plan_starter', '2032-01-07T09:00:00.000Z');
    await env.at(hour('2032-01-07T09:00:00.000Z', 24));
    const r = await requestPlanChange(
      { api: env.stripe, db: env.db, allowLive: false, now: () => env.clock },
      {
        organisationId: t.org.orgId,
        actorId: t.org.userId,
        targetKey: 'plan_basic',
        legacyConfirmationVersion: null,
        idempotencyKey: randomUUID(),
      },
    );
    expect(r.status).toBe('open');
    void LEGACY_CONFIRMATION_VERSION;
    template = r.request_id!;
    created.push({ id: template, userId: t.org.userId });
  } finally {
    await env.setSwitch(false);
    await env.setClock(null);
  }
}, 120_000);

afterAll(async () => {
  await pool.query(`update app.feature_flags set enabled = true where key = 'plan_changes'`);
  for (const r of created) await env.svc('withdraw_plan_change', [r.id, 'customer', r.userId, null]);
  await pool.query(`update app.feature_flags set enabled = false where key = 'plan_changes'`);
  await env.sql(`update public.jobs set status = 'cancelled', updated_at = now()
                  where status in ('queued', 'retry_scheduled')
                    and kind in ('billing_schedule_release', 'billing_plan_change_resolve', 'billing_plan_change_sweep')`);
  expect(await env.sql(`select * from public.reconcile_balances()`)).toEqual([]); // O-T15
  expect(await env.sql(`select * from public.reconcile_lots()`)).toEqual([]);
  console.log(`O-T5 seed=${SEED} ${JSON.stringify(stats)} per-class=${JSON.stringify(tally)}`);
  await pool.end();
});

/** One case: classification (extraction-inclusive) plus the C-2, billed-product and deferral comparisons. */
async function runCase(g: Gen, label: string) {
  const p = pagerApi(g);
  const got = await completeInvoiceLines(p.api, g.inv);
  const exp = expectedLines(g);
  expect(got.complete, `${label} completeness`).toBe(exp.complete);
  expect(got.lines.length, `${label} lines used`).toBe(exp.count);
  if (g.mode === 'embedded') expect(p.calls(), `${label} no Stripe call`).toBe(0);
  const visible = completed(g.inv, got.lines);
  const input = extractInvoiceInput(g.inv, got.lines, got.complete);

  const c = await pool.connect();
  try {
    await c.query('begin');
    // --- classification --------------------------------------------------------------------
    const v = (
      await c.query(`select app.classify_subscription_invoice($1::jsonb, $2::jsonb, $3::jsonb, $4, $5) as v`, [
        JSON.stringify(input.p_lines),
        JSON.stringify(input.p_invoice),
        JSON.stringify(g.terms),
        g.held,
        g.tax,
      ])
    ).rows[0].v as {
      regular: boolean;
      reason: NonStandardReason | null;
      period_start: string | null;
      period_end: string | null;
    };
    const sql: Cls = { regular: v.regular, reason: v.reason, start: unix(v.period_start), end: unix(v.period_end) };
    if (got.complete) {
      expect(sql, `${label} SQL = oracle`).toEqual(oracle(visible, g.terms, g.held, g.tax));
      stats.complete++;
    } else {
      expect(sql, `${label} incomplete fixed result`).toEqual(incompleteExpected(visible, g.held, g.terms, g.tax));
      if (got.lines.length >= 2)
        expect(sql, `${label} incomplete = oracle`).toEqual(oracle(visible, g.terms, g.held, g.tax));
      expect(sql.regular).toBe(false);
      stats.incomplete++;
    }
    const cls = sql.regular ? 'regular' : (sql.reason as string);
    tally[cls] = (tally[cls] ?? 0) + 1;

    // --- C-2 period and terms, billed product, deferral (one transaction, rolled back) --------
    await c.query(`update public.credit_products set active = false where stripe_price_id = $1`, [INACTIVE]);
    const db = pgDb(c);
    const fixedNow = { t: new Date(A) };
    const deps = { db, now: () => fixedNow.t, taxMode: g.tax } as unknown as WebhookDeps;
    const fallback = { ...g.terms, stripe_price_id: STORED, currency: 'GBP' };
    const ref0 = await reference.invoiceContext(deps, fixture.orgId, fixture.subId, visible, fallback);

    let deferredRef = false;
    if (g.request) {
      stats.deferral++;
      const ps = ref0.periodStart * 1000;
      const boundary = g.request.rel === 'before' ? ps - 1000 : g.request.rel === 'after' ? ps + 1000 : ps;
      const now = g.request.inside ? boundary + 3_600_000 : boundary + 24 * 3_600_000 + 1000;
      fixedNow.t = new Date(now);
      await c.query(
        `insert into public.plan_change_requests
         select (jsonb_populate_record(null::public.plan_change_requests,
                   to_jsonb(r) || jsonb_build_object('id', gen_random_uuid(), 'organisation_id', s.organisation_id,
                     'subscription_id', s.id, 'stripe_subscription_id', s.stripe_subscription_id,
                     'stripe_schedule_id', 'sub_sched_' || gen_random_uuid()::text,
                     'idempotency_key', gen_random_uuid()::text,
                     'effective_at', $3::timestamptz, 'cutoff_at', $3::timestamptz - interval '1 hour'))).*
           from public.plan_change_requests r, public.subscriptions s
          where r.id = $1 and s.stripe_subscription_id = $2`,
        [template, fixture.subId, new Date(boundary).toISOString()],
      );
    }
    await c.query(
      `insert into app.clock_override (singleton, fixed_now) values (true, $1)
       on conflict (singleton) do update set fixed_now = excluded.fixed_now`,
      [fixedNow.t.toISOString()],
    );
    const ref = await reference.invoiceContext(deps, fixture.orgId, fixture.subId, visible, fallback);
    try {
      reference.deferIfAwaitingAcceptance(deps, ref.open, ref.periodStart);
    } catch {
      deferredRef = true;
    }
    await c.query('savepoint h');
    const h = await c
      .query(`select app.subscription_invoice_context($1, $2, $3::jsonb, $4::jsonb) as v`, [
        fixture.orgId,
        fixture.subId,
        JSON.stringify(input.p_lines),
        JSON.stringify(input.p_invoice),
      ])
      .then((x) => ({ ok: true as const, v: x.rows[0].v as { period_start: string; terms: StoredTerms } }))
      .catch((e: Error) => ({ ok: false as const, e }));
    if (h.ok) {
      expect(deferredRef, `${label} deferral (reference deferred, helper did not)`).toBe(false);
      expect(unix(h.v.period_start), `${label} C-2 period start`).toBe(ref.periodStart);
      expect(h.v.terms.product_key).toBe(ref.terms.product_key);
      expect(h.v.terms.stripe_price_id).toBe(ref.terms.stripe_price_id);
    } else {
      expect(h.e.message, `${label} helper error`).toMatch(/^PLAN_CHANGE_IN_TRANSITION: /);
      expect(deferredRef, `${label} deferral (helper deferred, reference did not)`).toBe(true);
      stats.deferred++;
      await c.query('rollback to savepoint h');
    }
    const billedSql = (await c.query(`select app.billed_product_key($1::jsonb) as v`, [JSON.stringify(input.p_lines)]))
      .rows[0].v as string | null;
    expect(billedSql, `${label} billed product`).toBe(await reference.billedProductKey(db, visible));
  } finally {
    await c.query('rollback');
    c.release();
  }
  stats.cases++;
  stats.lines += g.all.length;
  stats.maxLines = Math.max(stats.maxLines, g.all.length);
}

/** The class the case will have, cheaply, for the stratified top-up. */
function predictedClass(g: Gen): string {
  const exp = expectedLines(g);
  const used = g.mode === 'embedded' || exp.complete ? g.all.slice(0, exp.count) : null;
  if (used) {
    const o = classifyInvoice(completed(g.inv, used), g.terms, g.held, g.tax);
    return o.regular ? 'regular' : o.reason;
  }
  return 'incomplete';
}

describe('O-T5 extraction-inclusive oracle (seeded)', () => {
  it('P-1 to P-5 (named, §12.5)', async () => {
    const r = rng(SEED ^ 0x5a5a);
    for (const mode of ['short', 'equal', 'paged', 'empty_page', 'inconsistent'] as Mode[]) {
      for (let k = 0; k < 6; k++) {
        let g = gen(r);
        while (g.all.length <= E || g.all.length > 100) g = gen(r);
        await runCase({ ...g, mode }, `P(${mode})#${k}`);
      }
    }
  }, 120_000);

  it(`${CASES} generated cases, then at least ${PER_CLASS} per class; zero disagreements`, async () => {
    const r = rng(SEED);
    for (let i = 0; i < CASES; i++) {
      stats.draws++;
      await runCase(gen(r), `seed=${SEED} case=${i}`);
    }
    const classes: string[] = [
      'regular',
      'proration',
      'change_pending',
      'multiple_or_missing_lines',
      'price_not_stored_product',
      'currency_mismatch',
      'amount_mismatch',
    ];
    let draws = 0;
    while (classes.some((k) => (tally[k] ?? 0) < PER_CLASS) && draws < 400_000) {
      draws++;
      stats.draws++;
      const g = gen(r);
      const k = predictedClass(g);
      if (k === 'incomplete' || (tally[k] ?? 0) >= PER_CLASS) continue;
      await runCase(g, `seed=${SEED} topup=${draws}`);
    }
    for (const k of classes) expect(tally[k] ?? 0, k).toBeGreaterThanOrEqual(PER_CLASS);
    expect(stats.cases).toBeGreaterThanOrEqual(CASES);
  }, 1_800_000);
});
