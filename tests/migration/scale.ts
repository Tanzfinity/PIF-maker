/**
 * Synthetic scale generator for R5 (spec §10.4, C-7): N organisations with mixed billing histories,
 * built at 3000 with the real credit and billing functions only (as the B12 harness does).
 *
 * The 24-month timeline is shared by every organisation, so the single application clock moves
 * month by month and all organisations act in parallel within a month. Generations are held in
 * parallel, then claimed in batches and settled (committed or failed) in parallel.
 *
 * Profiles: 15% free with no billing; 15% free with packs only; 35% monthly and 35% annual
 * subscribers with 1-24 allowances (some for the whole timeline), who may also buy packs. Activity:
 * consumed, released and (in the last month) held reservations; partial pack refunds; open, won
 * and lost disputes on packs and on invoices; admin adjustments. Synthetic data, local only.
 */
import { randomUUID } from 'node:crypto';
import { addMonths, HOUR, plusMs, type Db } from './harness';

type U = { userId: string; orgId: string };
type Pack = { paymentId: string; pi: string; ch: string; credits: number; refunded: number; disputed: boolean };
type Sub = { subId: string; plan: 'plan_monthly' | 'plan_annual'; start: number; months: number };
type Org = { u: U; profile: 'none' | 'packs' | 'monthly' | 'annual'; sub?: Sub; packs: Pack[] };

export type ScaleExpect = {
  organisations: number;
  profiles: Record<string, number>;
  /** Allowance rows the generator expects: one per paid month, less those cut by lost invoice disputes. */
  allowances: number;
  /** Paid months that get no allowance because a lost invoice dispute cut paid_through (included above). */
  allowancesCutByLostDisputes: number;
  orgsWithPurchasedLedger: number;
  reservations: { consumed: number; released: number; held: number };
  packs: number;
  refunds: number;
  disputes: { needs_response: number; won: number; lost: number };
  invoiceDisputes: { needs_response: number; won: number; lost: number };
  adjustments: number;
  skipped: Record<string, number>;
  timings: Record<string, number>;
};

/** Deterministic PRNG (mulberry32). */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function parallel<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let i = 0;
  const run = async () => {
    while (i < items.length) await fn(items[i++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
}

const MONTHS = 24;
const PACK_SIZES = [1, 5, 10, 25] as const;

export async function buildScale(db: Db, n: number, seed = 20261216, concurrency = 16): Promise<ScaleExpect> {
  const rnd = prng(seed);
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
  const t0 = performance.now();
  const timings: Record<string, number> = {};
  const skipped: Record<string, number> = {};
  const skip = (what: string, e: unknown) => {
    const code = /^([A-Z_]+):/.exec((e as Error).message)?.[1] ?? 'other';
    skipped[`${what}:${code}`] = (skipped[`${what}:${code}`] ?? 0) + 1;
  };
  const ex: ScaleExpect = {
    organisations: n,
    profiles: {},
    allowances: 0,
    allowancesCutByLostDisputes: 0,
    orgsWithPurchasedLedger: 0,
    reservations: { consumed: 0, released: 0, held: 0 },
    packs: 0,
    refunds: 0,
    disputes: { needs_response: 0, won: 0, lost: 0 },
    invoiceDisputes: { needs_response: 0, won: 0, lost: 0 },
    adjustments: 0,
    skipped,
    timings,
  };

  // The last month contains today, so the current allowances are current after the clock is reset.
  const now = new Date();
  const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const T = (m: number) => addMonths(last, m - (MONTHS - 1));

  await db.setGenerationEnabled(true);
  await db.setClock(plusMs(T(0), HOUR));
  // Organisations and their plans (decided up front, deterministically).
  const plans: Omit<Org, 'u'>[] = [];
  for (let i = 0; i < n; i++) {
    const r = rnd();
    const profile = r < 0.15 ? 'none' : r < 0.3 ? 'packs' : r < 0.65 ? 'monthly' : 'annual';
    ex.profiles[profile] = (ex.profiles[profile] ?? 0) + 1;
    let sub: Sub | undefined;
    if (profile === 'monthly' || profile === 'annual') {
      const full = rnd() < 0.03;
      const start = full ? 0 : Math.floor(rnd() * MONTHS);
      let months = full ? MONTHS : 1 + Math.floor(rnd() * (MONTHS - start));
      // A paid year yields an allowance in every one of its months (ensure_current_allowance), so an
      // annual subscriber's history covers whole paid years, cut only by the end of the timeline.
      if (profile === 'annual') months = Math.min(12 * Math.ceil(months / 12), MONTHS - start);
      sub = {
        subId: `sub_m7s_${randomUUID()}`,
        plan: profile === 'monthly' ? 'plan_monthly' : 'plan_annual',
        start,
        months,
      };
      ex.allowances += months;
    }
    plans.push({ profile, sub, packs: [] });
  }
  const orgs: Org[] = new Array(n);
  await parallel(
    [...plans.keys()],
    concurrency,
    async (i) => void (orgs[i] = { ...plans[i], u: await db.createUser(`M7 scale ${i}`) }),
  );
  timings.create_s = (performance.now() - t0) / 1000;
  const purchasedLedger = new Set<string>();

  const available = async (orgId: string) =>
    (
      await db.one<{ n: number }>(
        `select allowance_available + purchased_available as n from public.credit_balances where organisation_id = $1`,
        [orgId],
      )
    ).n;

  for (let m = 0; m < MONTHS; m++) {
    const tm = performance.now();
    await db.setClock(plusMs(T(m), HOUR));
    // Decisions for this month, drawn in organisation order so the history is deterministic.
    const plan = orgs.map((o) => {
      const active = !!o.sub && m >= o.sub.start && m < o.sub.start + o.sub.months;
      const k = o.sub ? m - o.sub.start : -1;
      return {
        o,
        active,
        k,
        buy: (o.profile === 'packs' && (m === 0 || rnd() < 0.08)) || (active && rnd() < 0.04),
        size: pick(PACK_SIZES),
        uses:
          o.profile === 'none' ? 0 : active ? pick([0, 1, 1, 2, 3]) : o.profile === 'packs' ? pick([0, 0, 1, 2]) : 0,
        releases: rnd() < 0.1 ? 1 : 0,
        refund: rnd() < 0.03,
        dispute: rnd() < 0.015,
        disputeEnd: pick(['needs_response', 'won', 'lost'] as const),
        invoiceDispute: active && rnd() < 0.004,
        adjust: o.profile !== 'none' && rnd() < 0.01 ? pick([2, 1, -1]) : 0,
        holdAtEnd: m === MONTHS - 1 && o.profile !== 'none' && rnd() < 0.08,
      };
    });
    const gens: { id: string; outcome: 'success' | 'fatal'; org: string }[] = [];

    await parallel(plan, concurrency, async (p) => {
      const { o } = p;
      const sub = o.sub;
      // Subscription billing for the month.
      if (p.active && sub) {
        const monthly = sub.plan === 'plan_monthly';
        if (p.k === 0) {
          const s = await db.subscribe(o.u.orgId, sub.plan, T(m));
          sub.subId = s.subId;
          if (p.invoiceDispute) {
            const id = `dp_m7s_${randomUUID()}`;
            await db.dispute(s, id, 'needs_response').then(
              async () => {
                if (p.disputeEnd === 'needs_response') ex.invoiceDisputes.needs_response++;
                else
                  await db.dispute(s, id, p.disputeEnd).then(
                    () => {
                      ex.invoiceDisputes[p.disputeEnd]++;
                      // A lost invoice dispute voids this month's allowance and cuts paid_through to now
                      // (dispute_release, D8): the rest of the disputed paid period gets no allowance. Only
                      // the next paid invoice restores it. For a monthly plan the period is this month; for
                      // an annual plan it is the year, so its later months up to the renewal (or the end of
                      // the timeline) are not allocated.
                      if (p.disputeEnd === 'lost') {
                        const cut = Math.min(monthly ? 1 : 12, sub.months) - 1;
                        ex.allowances -= cut;
                        ex.allowancesCutByLostDisputes += cut;
                      }
                    },
                    (e) => skip('invoice_dispute_end', e),
                  );
              },
              (e) => skip('invoice_dispute', e),
            );
          }
        } else if (monthly || p.k % 12 === 0) {
          const end = addMonths(T(m), monthly ? 1 : 12);
          await db.svc('sync_subscription', [
            o.u.orgId,
            sub.subId,
            sub.plan,
            'active',
            T(sub.start),
            T(m),
            end,
            false,
            null,
          ]);
          await db.payInvoice(o.u.orgId, sub.subId, T(m), end, monthly ? 200 : 1800);
        } else {
          await db.ensure(o.u.orgId);
        }
      }
      if (p.buy) {
        const b = await db.buyPack(o.u.orgId, p.size);
        o.packs.push({ ...b, credits: p.size, refunded: 0, disputed: false });
        purchasedLedger.add(o.u.orgId);
        ex.packs++;
      }
      if (p.adjust) {
        if (p.adjust < 0 && (await available(o.u.orgId)) < 1) {
          skipped['adjust:no_credit'] = (skipped['adjust:no_credit'] ?? 0) + 1;
        } else {
          await db.adjust(o.u.orgId, p.adjust).then(
            () => {
              ex.adjustments++;
              purchasedLedger.add(o.u.orgId);
            },
            (e) => skip('adjust', e),
          );
        }
      }
      // Generations: holds now; claimed and settled below.
      const want = p.uses + p.releases;
      for (let g = 0; g < want; g++) {
        if ((await available(o.u.orgId)) < 1) {
          skipped['generation:no_credit'] = (skipped['generation:no_credit'] ?? 0) + 1;
          break;
        }
        let r: Record<string, string>;
        try {
          r = await db.hold(o.u);
        } catch (e) {
          // An ended subscription's last allowance expires at the request: no credit after all.
          if (!/^(no generation|INSUFFICIENT_CREDITS)/.test((e as Error).message)) throw e;
          const why = /^INSUFFICIENT_CREDITS/.test((e as Error).message)
            ? 'INSUFFICIENT_CREDITS'
            : (/"(?:status|reason|error)":"([^"]+)"/.exec((e as Error).message)?.[1] ?? 'refused');
          skipped[`generation:${why}`] = (skipped[`generation:${why}`] ?? 0) + 1;
          break;
        }
        gens.push({ id: r.generation_job_id, outcome: g < p.uses ? 'success' : 'fatal', org: o.u.orgId });
      }
      // Partial refund of one credit, or a dispute, on an earlier pack.
      const pack = o.packs.find((x) => x.refunded < x.credits && !x.disputed);
      if (pack && p.refund) {
        await db.refundPack(pack.paymentId, 1, 0).then(
          () => {
            pack.refunded++;
            ex.refunds++;
          },
          (e) => skip('refund', e),
        );
      } else if (pack && p.dispute) {
        pack.disputed = true;
        const id = `dp_m7s_${randomUUID()}`;
        await db.dispute(pack, id, 'needs_response').then(
          async () => {
            if (p.disputeEnd === 'needs_response') ex.disputes.needs_response++;
            else
              await db.dispute(pack, id, p.disputeEnd).then(
                () => void ex.disputes[p.disputeEnd]++,
                (e) => skip('dispute_end', e),
              );
          },
          (e) => skip('dispute', e),
        );
      }
    });

    // Claim and settle this month's generations (pif_generation jobs only).
    const byJob = new Map<string, { id: string; outcome: 'success' | 'fatal' }>();
    if (gens.length) {
      const rows = await db.sql<{ id: string; job_id: string }>(
        `select id, job_id from public.generation_jobs where id = any($1::uuid[])`,
        [gens.map((g) => g.id)],
      );
      const outcome = new Map(gens.map((g) => [g.id, g.outcome]));
      for (const r of rows) byJob.set(r.job_id, { id: r.id, outcome: outcome.get(r.id)! });
    }
    let pending = byJob.size;
    for (let round = 0; pending > 0; round++) {
      if (round > 1000) throw new Error(`generations not claimable: ${pending} left`);
      const claimed = await db.asService(
        async (c) =>
          (await c.query(`select id, lease_token from public.claim_jobs('m7-scale', 200, array['pif_generation'])`))
            .rows as { id: string; lease_token: string }[],
      );
      if (!claimed.length) throw new Error(`claim returned nothing with ${pending} generations pending`);
      await parallel(claimed, concurrency, async (j) => {
        const g = byJob.get(j.id);
        if (!g) {
          const info = await db.sql(
            `select j.status, j.attempts, j.created_at, j.last_error_code, g.status as gstatus, g.created_at as gcreated
               from public.jobs j left join public.generation_jobs g on g.job_id = j.id where j.id = $1`,
            [j.id],
          );
          throw new Error(`claimed a job that is not this month's: ${j.id} ${JSON.stringify(info)}`);
        }
        if (g.outcome === 'success') {
          await db.svc('commit_generation', [
            g.id,
            j.lease_token,
            `org/${randomUUID()}.pdf`,
            'a'.repeat(64),
            1234,
            JSON.stringify({ template: 'm7', pages: 1 }),
          ]);
          ex.reservations.consumed++;
        } else {
          await db.svc('fail_job', [j.id, j.lease_token, 'RENDER_FAILED', 'M7 scale failure', false]);
          ex.reservations.released++;
        }
        pending--;
      });
    }
    // Reservations left held at the end (created after the month's claims, so nobody settles them).
    await parallel(
      plan.filter((p) => p.holdAtEnd),
      concurrency,
      async (p) => {
        try {
          await db.hold(p.o.u);
          ex.reservations.held++;
        } catch (e) {
          if (!/^(no generation|INSUFFICIENT_CREDITS)/.test((e as Error).message)) throw e;
          skipped['held:no_credit'] = (skipped['held:no_credit'] ?? 0) + 1;
        }
      },
    );
    timings[`month_${m}_s`] = (performance.now() - tm) / 1000;
  }
  await db.setClock(null);
  ex.orgsWithPurchasedLedger = purchasedLedger.size;
  timings.total_s = (performance.now() - t0) / 1000;
  return ex;
}
