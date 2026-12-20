/**
 * Stage 7.4b Option O-1, migration 3860 (spec revision 6, §5, §6.5, §11.1, §13 O-T3, O-T4):
 * attributes, permissions and the isolation guard of the five functions; the classification table
 * with every rule, every precedence combination and the named cases, each compared with the
 * unchanged TypeScript oracle where it is defined. Local database, synthetic data only.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { asAnon, asService, asUser, createUser, errorOf, one, pool, sql } from './helpers';
import { invoice, line, oracle, sqlClassify, terms, type Cls } from '../../support/o1-invoices';
import type { Invoice } from '@/lib/payments/stripe';

afterAll(async () => {
  await pool.end();
});

const PAID = 'public.record_subscription_invoice_paid(uuid, text, text, jsonb, jsonb, jsonb, boolean, text)';
const FAILED = 'public.record_subscription_invoice_failed(uuid, text, text, jsonb, jsonb, jsonb)';
const HELPER = 'app.subscription_invoice_context(uuid, text, jsonb, jsonb)';
const CLASSIFY = 'app.classify_subscription_invoice(jsonb, jsonb, jsonb, boolean, text)';
const BILLED = 'app.billed_product_key(jsonb)';

// ---------------------------------------------------------------------------
describe('O-T3 attributes, permissions and isolation', () => {
  it('exact signatures, definer/invoker, volatility, search_path; one signature per name', async () => {
    const rows = await sql<{ sig: string; secdef: boolean; vol: string; cfg: string[] | null; n: number }>(
      `select p.oid::regprocedure::text as sig, p.prosecdef as secdef, p.provolatile as vol, p.proconfig as cfg,
              (select count(*)::int from pg_proc q where q.pronamespace = p.pronamespace and q.proname = p.proname) as n
         from pg_proc p
        where (p.pronamespace = 'public'::regnamespace
               and p.proname in ('record_subscription_invoice_paid', 'record_subscription_invoice_failed'))
           or (p.pronamespace = 'app'::regnamespace
               and p.proname in ('subscription_invoice_context', 'classify_subscription_invoice', 'billed_product_key'))
        order by 1`,
    );
    const norm = (s: string) => s.replace(/timestamp with time zone/g, 'timestamptz');
    expect(rows.map((r) => [norm(r.sig), r.secdef, r.vol, r.cfg, r.n])).toEqual(
      [
        ['app.billed_product_key(jsonb)', false, 's', ['search_path=""'], 1],
        ['app.classify_subscription_invoice(jsonb,jsonb,jsonb,boolean,text)', false, 's', ['search_path=""'], 1],
        ['app.subscription_invoice_context(uuid,text,jsonb,jsonb)', false, 'v', ['search_path=""'], 1],
        ['record_subscription_invoice_failed(uuid,text,text,jsonb,jsonb,jsonb)', true, 'v', ['search_path=""'], 1],
        [
          'record_subscription_invoice_paid(uuid,text,text,jsonb,jsonb,jsonb,boolean,text)',
          true,
          'v',
          ['search_path=""'],
          1,
        ],
      ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    );
  });

  it('no PUBLIC entry; customers cannot execute; service_role only the two public functions', async () => {
    for (const [fn, svcExec] of [
      [PAID, true],
      [FAILED, true],
      [HELPER, false],
      [CLASSIFY, false],
      [BILLED, false],
    ] as const) {
      const r = await one<{ pub: boolean; anon: boolean; auth: boolean; svc: boolean }>(
        `select exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                         where a.grantee = 0 and a.privilege_type = 'EXECUTE') as pub,
                has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
                has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth,
                has_function_privilege('service_role', p.oid, 'EXECUTE') as svc
           from pg_proc p where p.oid = $1::regprocedure`,
        [fn],
      );
      expect(r, fn).toEqual({ pub: false, anon: false, auth: false, svc: svcExec });
    }
  });

  it('anon and authenticated get "permission denied"; the app. helpers are refused to service_role', async () => {
    const u = await createUser();
    const args = `(null, null, null, '[]', '{}', '{}', false, 'off')`;
    expect(await errorOf(asAnon((c) => c.query(`select public.record_subscription_invoice_paid${args}`)))).toMatch(
      /permission denied for function record_subscription_invoice_paid/,
    );
    expect(
      await errorOf(
        asUser(u.userId, (c) =>
          c.query(`select public.record_subscription_invoice_failed(null, null, null, '[]', '{}', '{}')`),
        ),
      ),
    ).toMatch(/permission denied for function record_subscription_invoice_failed/);
    for (const call of [
      `app.subscription_invoice_context(null, null, '[]', '{}')`,
      `app.classify_subscription_invoice('[]', '{}', '{}', false, 'off')`,
      `app.billed_product_key('[]')`,
    ]) {
      expect(await errorOf(asService((c) => c.query(`select ${call}`))), call).toMatch(
        /permission denied for (function|schema)/,
      );
    }
    // PostgREST exposes only public (graphql_public removed in Batch 1): app. is not reachable over HTTP at all.
    const schemas = await one<{ s: string | null }>(`select current_setting('pgrst.db_schemas', true) as s`);
    expect(schemas.s === null || !/\bapp\b/.test(schemas.s)).toBe(true);
  });

  it('repeatable read and serializable: INVALID_ISOLATION (0A000), nothing written', async () => {
    const count = async () =>
      one<{ p: number; s: number; a: number; l: number }>(
        `select (select count(*)::int from public.payments) as p, (select count(*)::int from public.subscriptions) as s,
                (select count(*)::int from public.subscription_allowances) as a, (select count(*)::int from public.audit_logs) as l`,
      );
    const before = await count();
    for (const level of ['repeatable read', 'serializable']) {
      for (const call of [
        `public.record_subscription_invoice_paid(gen_random_uuid(), 'sub_x', 'in_x', '[]', '{}', '{}', false, 'off')`,
        `public.record_subscription_invoice_failed(gen_random_uuid(), 'sub_x', 'in_x', '[]', '{}', '{}')`,
      ]) {
        const c = await pool.connect();
        try {
          await c.query(`begin isolation level ${level}`);
          await c.query(`set local role service_role`);
          const e = (await c.query(`select ${call}`).catch((x) => x)) as { code?: string; message?: string };
          expect(e.code, `${level} ${call}`).toBe('0A000');
          expect(e.message).toBe('INVALID_ISOLATION: read committed is required');
        } finally {
          await c.query('rollback');
          c.release();
        }
      }
    }
    expect(await count()).toEqual(before);
  });
});

// ---------------------------------------------------------------------------
// O-T4: the classification table
// ---------------------------------------------------------------------------
const S = 1_893_456_000; // 2030-01-01
const E = 1_896_134_400; // 2030-02-01
const T = terms();
type Tax = 'off' | 'stripe_tax';

/** SQL and oracle on the same invoice: equal in regular, reason and period. */
async function both(inv: Invoice, t = T, held = false, tax: Tax = 'off'): Promise<Cls> {
  const got = await sqlClassify(pool, inv, t, held, tax);
  expect(got, JSON.stringify({ inv, t, held, tax })).toEqual(oracle(inv, t, held, tax));
  return got;
}
const regularLine = (extra: Partial<Parameters<typeof line>[0]> = {}) =>
  line({ price: T.stripe_price_id, start: S, end: E, amount: 500, ...extra });

describe('O-T4 every rule and every precedence combination (SQL = oracle)', () => {
  const RULES = [
    'proration',
    'change_pending',
    'multiple_or_missing_lines',
    'price_not_stored_product',
    'currency_mismatch',
    'amount_mismatch',
  ] as const;
  it('all 64 subsets of the six failing conditions, tax off and stripe_tax: first rule in precedence wins', async () => {
    let n = 0;
    for (let mask = 0; mask < 64; mask++) {
      for (const tax of ['off', 'stripe_tax'] as Tax[]) {
        const on = (r: (typeof RULES)[number]) => (mask & (1 << RULES.indexOf(r))) !== 0;
        const first = regularLine({
          proration: on('proration') ? 'sub' : 'none',
          price: on('price_not_stored_product') ? 'price_o1_other' : T.stripe_price_id,
        });
        const lines = on('multiple_or_missing_lines')
          ? [first, line({ price: 'price_o1_extra', start: S, end: E, amount: 100 })]
          : [first];
        const inv = invoice({
          lines,
          currency: on('currency_mismatch') ? 'eur' : 'gbp',
          total: on('amount_mismatch') ? 999 : 500,
        });
        const got = await both(inv, T, on('change_pending'), tax);
        const expected = RULES.find((r) => on(r) && !(r === 'amount_mismatch' && tax !== 'off')) ?? null;
        expect(got.reason, `mask ${mask} ${tax}`).toBe(expected);
        expect(got.regular).toBe(expected === null);
        n++;
      }
    }
    expect(n).toBe(128);
  });
});

describe('O-T4 named cases', () => {
  it('1. one line, null price, otherwise matching → price_not_stored_product (F-01)', async () => {
    for (const tax of ['off', 'stripe_tax'] as Tax[]) {
      const got = await both(
        invoice({ lines: [regularLine({ price: null })], currency: 'gbp', total: 500 }),
        T,
        false,
        tax,
      );
      expect(got).toMatchObject({ regular: false, reason: 'price_not_stored_product', start: S, end: E });
    }
  });

  it("2. one line, '' price, otherwise matching → price_not_stored_product (F-01)", async () => {
    for (const tax of ['off', 'stripe_tax'] as Tax[]) {
      const got = await both(
        invoice({ lines: [regularLine({ price: '' })], currency: 'gbp', total: 500 }),
        T,
        false,
        tax,
      );
      expect(got.reason).toBe('price_not_stored_product');
    }
  });

  it('3. stored price null: a null-priced and a priced line → price_not_stored_product, period of the null-priced line (E-1)', async () => {
    const t = terms({ stripe_price_id: null });
    const inv = invoice({
      lines: [
        line({ price: 'price_o1_a', start: S, end: E, amount: 300 }),
        line({ price: null, start: S + 86_400, end: E + 86_400, amount: 200 }),
      ],
      currency: 'gbp',
      total: 500,
    });
    const got = await both(inv, t);
    // Two lines: rule 5 fires first, the recorded period is the null-priced line's (rule 1 null = null).
    expect(got).toMatchObject({ regular: false, reason: 'multiple_or_missing_lines', start: S + 86_400 });
    const single = await both(
      invoice({ lines: [line({ price: 'price_o1_a', start: S, end: E, amount: 500 })], currency: 'gbp', total: 500 }),
      t,
    );
    expect(single.reason).toBe('price_not_stored_product');
  });

  it('4. stored price null; the only line has a null price → price_not_stored_product, its period', async () => {
    const got = await both(
      invoice({ lines: [line({ price: null, start: S + 60, end: E + 60, amount: 500 })], currency: 'gbp', total: 500 }),
      terms({ stripe_price_id: null }),
    );
    expect(got).toMatchObject({ reason: 'price_not_stored_product', start: S + 60, end: E + 60 });
  });

  it("5. stored price ''; a line priced '' → price_not_stored_product, period of that line (E-2)", async () => {
    const got = await both(
      invoice({ lines: [line({ price: '', start: S + 120, end: E + 120, amount: 500 })], currency: 'gbp', total: 500 }),
      terms({ stripe_price_id: '' }),
    );
    expect(got).toMatchObject({ reason: 'price_not_stored_product', start: S + 120, end: E + 120 });
  });

  it('6. currency: exact equivalence with the oracle (ten cases)', async () => {
    const one_ = (currency: string | null, stored = 'GBP', total = 500) =>
      both(invoice({ lines: [regularLine()], currency, total }), terms({ currency: stored }));
    expect((await one_('gbp')).regular).toBe(true); // 6.1
    expect((await one_('GBP')).regular).toBe(true); // 6.2
    expect((await one_('gBp')).regular).toBe(true); // 6.3
    expect((await one_(null)).reason).toBe('currency_mismatch'); // 6.4
    expect((await one_('')).reason).toBe('currency_mismatch'); // 6.5
    expect((await one_('ſek', 'SEK')).regular).toBe(true); // 6.6 long s → S
    expect((await one_('ıNR', 'INR')).regular).toBe(true); // 6.6 dotless i → I
    expect((await one_('gbр')).reason).toBe('currency_mismatch'); // 6.6 Cyrillic р
    expect((await one_('ß')).reason).toBe('currency_mismatch'); // 6.7 'SS'
    expect((await one_('eßß')).reason).toBe('currency_mismatch'); // 6.7 'ESSSS'
    expect((await one_('eur', 'EUR')).regular).toBe(true); // 6.8
    expect((await one_('eur', 'GBP')).reason).toBe('currency_mismatch'); // 6.8
    expect((await one_('eur', 'GBP', 999)).reason).toBe('currency_mismatch'); // 6.9 rule 7 before rule 8
    expect((await one_(null, 'GBP')).reason).toBe('currency_mismatch'); // 6.10
  });

  it('7. total null (amount 0 and non-zero), total 0, a non-integer total', async () => {
    expect((await both(invoice({ lines: [regularLine()], currency: 'gbp', total: null }))).reason).toBe(
      'amount_mismatch',
    );
    expect(
      (await both(invoice({ lines: [regularLine()], currency: 'gbp', total: null }), terms({ amount_minor: 0 })))
        .regular,
    ).toBe(true);
    expect(
      (await both(invoice({ lines: [regularLine()], currency: 'gbp', total: 0 }), terms({ amount_minor: 0 }))).regular,
    ).toBe(true);
    expect((await both(invoice({ lines: [regularLine()], currency: 'gbp', total: 0 }))).reason).toBe('amount_mismatch');
    expect((await both(invoice({ lines: [regularLine()], currency: 'gbp', total: 500.5 }))).reason).toBe(
      'amount_mismatch',
    );
    expect((await both(invoice({ lines: [regularLine()], currency: 'gbp', total: 500.0 }))).regular).toBe(true); // E-5
    expect(
      (await both(invoice({ lines: [regularLine()], currency: 'gbp', total: 500.5 }), T, false, 'stripe_tax')).regular,
    ).toBe(true);
  });

  it('8. precedence pairs named in the specification', async () => {
    const two = [regularLine(), line({ price: 'price_o1_x', start: S, end: E, amount: 1 })];
    expect(
      (await both(invoice({ lines: [regularLine({ proration: 'item' })], currency: 'gbp', total: 500 }), T, true))
        .reason,
    ).toBe('proration');
    expect((await both(invoice({ lines: two, currency: 'gbp', total: 500 }), T, true)).reason).toBe('change_pending');
    expect(
      (
        await both(
          invoice({
            lines: [line({ price: 'price_o1_x', start: S, end: E, amount: 1 }), regularLine()],
            currency: 'gbp',
            total: 500,
          }),
        )
      ).reason,
    ).toBe('multiple_or_missing_lines');
    expect(
      (await both(invoice({ lines: [regularLine({ price: 'price_o1_x' })], currency: 'eur', total: 500 }))).reason,
    ).toBe('price_not_stored_product');
    expect((await both(invoice({ lines: [regularLine()], currency: 'eur', total: 1 }))).reason).toBe(
      'currency_mismatch',
    );
  });

  it('9. a pending 7.4a change: regular → change_pending, same period; non-standard keeps its reason (database check)', async () => {
    // The database check of §4.3 step 5 is exercised end to end in o1-invoice-write.test.ts; here
    // the classifier half: held is rule 4, after proration only.
    expect(await both(invoice({ lines: [regularLine()], currency: 'gbp', total: 500 }), T, true)).toMatchObject({
      reason: 'change_pending',
      start: S,
      end: E,
    });
  });

  it('10. zero lines (invoice period), two lines, a negative-amount line, a line period different from the invoice', async () => {
    const zero = await both(invoice({ lines: [], currency: 'gbp', total: 500, periodStart: S + 7, periodEnd: E + 7 }));
    expect(zero).toMatchObject({ reason: 'multiple_or_missing_lines', start: S + 7, end: E + 7 });
    expect(
      (await both(invoice({ lines: [regularLine(), regularLine({ amount: -500 })], currency: 'gbp', total: 0 })))
        .reason,
    ).toBe('multiple_or_missing_lines');
    expect((await both(invoice({ lines: [regularLine({ amount: -500 })], currency: 'gbp', total: 500 }))).regular).toBe(
      true,
    );
    const shifted = await both(
      invoice({ lines: [regularLine({ start: S + 3600, end: E + 3600 })], currency: 'gbp', total: 500 }),
    );
    expect(shifted).toMatchObject({ regular: true, start: S + 3600, end: E + 3600 });
  });

  it('11a. lines_complete = false: one visible line, a visible proration, held → never regular', async () => {
    const inv = invoice({ lines: [regularLine()], currency: 'gbp', total: 500, hasMore: true });
    const lines = inv.lines!.data;
    expect(await sqlClassify(pool, inv, T, false, 'off', lines, false)).toMatchObject({
      regular: false,
      reason: 'multiple_or_missing_lines',
      start: S,
    });
    const pro = invoice({ lines: [regularLine({ proration: 'sub' })], currency: 'gbp', total: 500 });
    expect((await sqlClassify(pool, pro, T, false, 'off', pro.lines!.data, false)).reason).toBe('proration');
    expect((await sqlClassify(pool, inv, T, true, 'off', lines, false)).reason).toBe('change_pending');
  });

  it('11b. SQL-only defence: stored currency null → currency_mismatch (the oracle throws a TypeError here)', async () => {
    const inv = invoice({ lines: [regularLine()], currency: 'gbp', total: 500 });
    const got = await sqlClassify(pool, inv, { ...T, currency: null }, false, 'off');
    expect(got.reason).toBe('currency_mismatch');
    expect(() => oracle(inv, { ...T, currency: null as unknown as string }, false, 'off')).toThrow(TypeError);
  });
});
