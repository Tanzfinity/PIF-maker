/** Post-migration checks and precondition analysis shared by the runs (spec §8). */
import { writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect } from 'vitest';
import { migration3100, type Db } from './harness';

/** reconcile_balances v2, reconcile_lots and one record_reconciliation run all report nothing. */
export async function postconditionsHold(db: Db) {
  const drift = await db.asService(async (c) => (await c.query(`select * from public.reconcile_balances()`)).rows);
  expect(drift, 'reconcile_balances v2').toEqual([]);
  const lotDrift = await db.asService(async (c) => (await c.query(`select * from public.reconcile_lots()`)).rows);
  expect(lotDrift, 'reconcile_lots').toEqual([]);
  const recorded = await db.asService(
    async (c) => (await c.query(`select public.record_reconciliation() as n`)).rows[0].n as number,
  );
  expect(recorded, 'record_reconciliation (billing_ledger_check)').toBe(0);
  // Every lot's remaining equals the sum of the quantities of the ledger rows that map to it (§9).
  const sums = await db.sql(
    `select g.id, app.lot_remaining(g) as remaining, coalesce(s.q, 0)::int as ledger
       from public.credit_grants g
       left join (select app.ledger_grant_id(t) as gid, sum(t.quantity) as q
                    from public.credit_transactions t group by 1) s on s.gid = g.id
      where app.lot_remaining(g) <> coalesce(s.q, 0)`,
  );
  expect(sums, 'lot remaining = Σ ledger quantity').toEqual([]);
  const unmapped = await db.sql(
    `select id from public.credit_transactions t where app.ledger_grant_id(t) is null limit 5`,
  );
  expect(unmapped, 'unmapped ledger rows').toEqual([]);
  const held = await db.sql(
    `select g.id from public.credit_grants g
      where g.held <> (select count(*) from public.credit_reservations r where r.grant_id = g.id and r.status = 'held')`,
  );
  expect(held, 'held reservations per lot').toEqual([]);
}

/** The precondition checks of 3100, in file order, as (name, sql), read from the migration itself. */
export async function preconditionChecks(): Promise<[string, string][]> {
  const sql = await migration3100();
  const step2 = sql.slice(sql.indexOf('Step 2:'), sql.indexOf('Step 3:'));
  return [...step2.matchAll(/m7_assert_empty\('([^']+)', \$q\$([\s\S]*?)\$q\$\)/g)].map((m) => [m[1], m[2]]);
}

/** Runs every precondition check on its own and returns those that report rows (with P3c parts). */
export async function firingChecks(db: Db) {
  const out: Record<string, unknown[]> = {};
  for (const [name, q] of await preconditionChecks()) {
    const rows = await db.sql(`select * from (${q}) s limit 20`);
    if (rows.length) out[name] = rows;
  }
  return out;
}

// P3c (iii) as revision 2 (b76f77c) wrote it: no organisation, kind, actor, target or timing conditions.
const REV2_III = `
select a.id from public.subscription_allowances a
where a.status = 'voided' and not exists (
  select 1 from public.payments p
  join public.audit_logs l
    on (l.action = 'credit.allowance_voided' and l.metadata ->> 'payment_id' = p.id::text)
    or (l.action = 'credit.dispute_removed'  and l.target_table = 'payments' and l.target_id = p.id::text)
  where p.subscription_id = a.subscription_id
    and a.period_start >= p.period_start and a.period_start < p.period_end)`;

const III_BODY = (timing: string) => `
select a.id from public.subscription_allowances a
where a.status = 'voided' and not exists (
  select 1
  from public.payments p
  join public.audit_logs l
    on  l.organisation_id = a.organisation_id
    and l.actor_type      = 'stripe'
    and l.target_table    = 'payments'
    and (   (l.action = 'credit.allowance_voided' and l.metadata ->> 'payment_id' = p.id::text)
         or (l.action = 'credit.dispute_removed'  and l.target_id = p.id::text))
  where p.kind            = 'subscription_invoice'
    and p.organisation_id = a.organisation_id
    and p.subscription_id = a.subscription_id
    and a.period_start   >= p.period_start
    and a.period_start   <  p.period_end
    and ${timing})`;

// Revision 2.1 (9df7131): the same evidence, timing by l.created_at >= a.created_at.
const REV21_III = III_BODY('l.created_at >= a.created_at');
// Revision 2.2 / 2.3: (α) the voiding function's own expiry row, or (β) strictly earlier allowance.
const REV22_III = III_BODY(`(
      exists (
        select 1 from public.credit_transactions t
        where t.type            = 'subscription_expiry'
          and t.allowance_id    = a.id
          and t.payment_id      = p.id
          and t.organisation_id = a.organisation_id
          and t.created_at      = l.created_at
          and t.idempotency_key = case l.action
                when 'credit.allowance_voided' then l.target_id || ':' || a.id::text
                else 'dispute_lost:' || (l.metadata ->> 'stripe_dispute_id') || ':expire:' || a.id::text
              end)
      or l.created_at > a.created_at)`);
// (v), revision 2.3.
const REV23_V = `
select a.id from public.subscription_allowances a
where a.status = 'voided'
  and exists (select 1 from public.credit_transactions t where t.idempotency_key = 'expire:' || a.id::text)`;

/** For the N10 variants: whether each revision of the voided-allowance check would refuse (rows > 0). */
export async function voidCheckRevisions(db: Db) {
  const n = async (q: string) => (await db.sql(`select * from (${q}) s`)).length;
  const rev2 = await n(REV2_III);
  const rev21 = await n(REV21_III);
  const rev22 = await n(REV22_III);
  const v = await n(REV23_V);
  return {
    'rev2 (iii)': rev2 ? 'refuse' : 'accept',
    'rev2.1 (iii) >=': rev21 ? 'refuse' : 'accept',
    'rev2.2 (iii) α/β': rev22 ? 'refuse' : 'accept',
    'rev2.3 (iii)+(v)': rev22 || v ? 'refuse' : 'accept',
    '(v) alone': v ? 'refuse' : 'accept',
  };
}

/** Writes a run's evidence as JSON (default: the OS temp directory, or M7_EVIDENCE_DIR). */
export async function saveEvidence(name: string, data: unknown) {
  const dir = process.env.M7_EVIDENCE_DIR ?? path.join(tmpdir(), 'm7-evidence');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${name}.json`), JSON.stringify(data, null, 2));
}
