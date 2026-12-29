/**
 * WP3 replacement performance instrument: the rule for the expected monthly allowances (core.mjs, allowanceMonths)
 * against the real billing functions, and the check of the history against a database that was changed on purpose.
 * LOCAL stack and synthetic data only, on throwaway copies of m7_base. No time is measured.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { connect, different, historyTotals } from '../../scripts/wp3-perf-2/check.mjs';
import { allowanceMonths, historyPlan } from '../../scripts/wp3-perf-2/core.mjs';
import { addMonths, closeHarness, createDb, dropDb, HOUR, plusMs } from './harness';
import { buildScale } from './scale';

const START = '2025-01-01T00:00:00.000Z';
const T = (m: number) => addMonths(START, m);
type Case = { interval: 'month' | 'year'; months: number; invoiceDispute: null | 'needs_response' | 'won' | 'lost' };
const CASES: Case[] = (['month', 'year'] as const).flatMap((interval) =>
  ([null, 'needs_response', 'won', 'lost'] as const).flatMap((invoiceDispute) =>
    [1, 11, 24].map((months) => ({ interval, months, invoiceDispute })),
  ),
);

afterAll(closeHarness);

describe('expected allowances of the history', () => {
  it('the rule agrees with the billing functions, month by month', { timeout: 120_000 }, async () => {
    const db = await createDb('wp3p2_history_rule');
    try {
      await db.setClock(plusMs(T(0), HOUR));
      const subs = [];
      for (const c of CASES) {
        const u = await db.createUser(`${c.interval} ${c.months} ${c.invoiceDispute}`);
        const annual = c.interval === 'year';
        const s = await db.subscribe(u.orgId, annual ? 'plan_annual' : 'plan_monthly', T(0));
        if (c.invoiceDispute) await db.dispute(s, `dp_${s.subId}`, 'needs_response');
        if (c.invoiceDispute === 'won' || c.invoiceDispute === 'lost')
          await db.dispute(s, `dp_${s.subId}`, c.invoiceDispute);
        subs.push({ c, u, s, annual });
      }
      // The same calls in the same months as scale.ts.
      for (let k = 1; k < 24; k++) {
        await db.setClock(plusMs(T(k), HOUR));
        for (const { c, u, s, annual } of subs) {
          if (k >= c.months) continue;
          if (!annual || k % 12 === 0) {
            const plan = annual ? 'plan_annual' : 'plan_monthly';
            const end = addMonths(T(k), annual ? 12 : 1);
            await db.svc('sync_subscription', [u.orgId, s.subId, plan, 'active', T(0), T(k), end, false, null]);
            await db.payInvoice(u.orgId, s.subId, T(k), end, annual ? 1800 : 200);
          } else await db.ensure(u.orgId);
        }
      }
      for (const { c, u } of subs) {
        const rows = await db.sql<{ k: number }>(
          `select period_index as k from public.subscription_allowances where organisation_id = $1 order by 1`,
          [u.orgId],
        );
        expect({ ...c, months: rows.map((r) => r.k) }).toEqual({ ...c, months: allowanceMonths(c as never) });
      }
    } finally {
      await dropDb(db);
    }
  });

  it('a database with a wrong total is found', { timeout: 120_000 }, async () => {
    const db = await createDb('wp3p2_history_total');
    try {
      // The smallest history in which a lost dispute takes later months away: the error of run 1.
      const scale = await buildScale(db, 182);
      expect([scale.allowances, historyPlan(182).allowances]).toEqual([995, 995 - 11]);
      const differences = async () => {
        const c = await connect(db.url);
        try {
          return different(await historyTotals(c, scale));
        } finally {
          await c.end();
        }
      };
      expect(await differences()).toEqual([]);
      await db.sql(
        `insert into public.subscription_allowances (organisation_id, subscription_id, period_index, period_start, period_end, granted)
         select organisation_id, subscription_id, 900, period_start, period_end, 0 from public.subscription_allowances limit 1`,
      );
      expect((await differences()).map((d: { what: string }) => d.what)).toEqual([
        'subscriptions_with_other_allowances',
        'allowances',
      ]);
    } finally {
      await dropDb(db);
    }
  });
});
