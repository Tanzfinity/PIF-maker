/**
 * R5: the rule for the expected allowances against the real billing functions at the boundaries that
 * wp3-perf-2-history.test.ts leaves out: 2 months, exactly one paid year, and one month after a renewal; monthly and
 * yearly; no dispute, open, won and lost. LOCAL stack and synthetic data only, on a throwaway copy of m7_base.
 */
import { afterAll, expect, it } from 'vitest';
import { allowanceMonths } from '../../scripts/wp3-perf-2/core.mjs';
import { addMonths, closeHarness, createDb, dropDb, HOUR, plusMs } from './harness';

const T = (m: number) => addMonths('2025-01-01T00:00:00.000Z', m);
const CASES = (['month', 'year'] as const).flatMap((interval) =>
  ([null, 'needs_response', 'won', 'lost'] as const).flatMap((invoiceDispute) =>
    [2, 12, 13].map((months) => ({ interval, months, invoiceDispute })),
  ),
);

afterAll(closeHarness);

it('gives exactly the expected months for every case', { timeout: 120_000 }, async () => {
  const db = await createDb('r5_expected_allowances');
  try {
    await db.setClock(plusMs(T(0), HOUR));
    const subs = [];
    for (const c of CASES) {
      const u = await db.createUser(`R5 ${c.interval} ${c.months} ${c.invoiceDispute}`);
      const s = await db.subscribe(u.orgId, c.interval === 'year' ? 'plan_annual' : 'plan_monthly', T(0));
      if (c.invoiceDispute) await db.dispute(s, `dp_${s.subId}`, 'needs_response');
      if (c.invoiceDispute === 'won' || c.invoiceDispute === 'lost')
        await db.dispute(s, `dp_${s.subId}`, c.invoiceDispute);
      subs.push({ c, u, s });
    }
    // The same calls in the same months as scale.ts.
    for (let k = 1; k < 13; k++) {
      await db.setClock(plusMs(T(k), HOUR));
      for (const { c, u, s } of subs) {
        if (k >= c.months) continue;
        const paid = c.interval === 'year' ? 12 : 1;
        if (k % paid === 0) {
          const plan = c.interval === 'year' ? 'plan_annual' : 'plan_monthly';
          const end = addMonths(T(k), paid);
          await db.svc('sync_subscription', [u.orgId, s.subId, plan, 'active', T(0), T(k), end, false, null]);
          await db.payInvoice(u.orgId, s.subId, T(k), end, paid === 12 ? 1800 : 200);
        } else await db.ensure(u.orgId);
      }
    }
    for (const { c, u } of subs) {
      const rows = await db.sql<{ k: number }>(
        `select period_index as k from public.subscription_allowances where organisation_id = $1 order by 1`,
        [u.orgId],
      );
      expect({ ...c, got: rows.map((r) => r.k) }).toEqual({ ...c, got: allowanceMonths(c as never) });
    }
  } finally {
    await dropDb(db);
  }
});
