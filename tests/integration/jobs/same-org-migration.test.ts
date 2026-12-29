/**
 * Migration 3930 with options A and B, and its rollback, on databases in use (T-253, T-255, T-256 of the
 * same-organisation specification, 6.4). Throwaway local databases, synthetic data.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Answer, Scene } from '@/tests/support/charging';
import {
  ALLOW,
  MIGRATION,
  ROLLBACK,
  apply,
  connected,
  dump,
  query,
  rollBack,
  throwaway,
  url,
  type Tools,
} from '@/tests/support/databases';

const own = throwaway('s');
const M = readFileSync(MIGRATION, 'utf8');
const R = `${ALLOW}; ${readFileSync(ROLLBACK, 'utf8')}`;
let base: string;
let at3920: string;
beforeAll(async () => {
  base = await own.base();
  at3920 = await own.copy(base, 'before');
  const r = rollBack(at3920);
  if (r.code !== 0) throw new Error(r.output);
}, 120_000);
afterAll(() => own.drop());

const everything = (db: string) => dump(db, '-n', 'public', '-n', 'app');

describe('T-253 the check before the migration', { timeout: 120_000 }, () => {
  const LISTED = [...M.match(/p\.proname in \(([\s\S]*?)\)/)![1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
  it('names every function that the migration replaces', async () => {
    expect(LISTED).toHaveLength(28);
    const written = [...M.matchAll(/^create (?:or replace )?function (app|public)\.(\w+)\(/gm)].map((m) => m[2]);
    const added = written.filter((f) => !LISTED.includes(f)); // the new ones: 3920 has none of them
    const known = await query(
      at3920,
      `select p.proname from pg_proc p where p.proname = any (array[${added.map((f) => `'${f}'`)}])`,
    );
    expect(added.length).toBeGreaterThan(0);
    expect(known).toEqual([]);
  });

  const refused = async (change: string) => {
    const db = await own.copy(at3920);
    try {
      await query(db, change);
      const before = everything(db);
      const r = apply(db);
      expect(r.output, change.slice(0, 80)).toContain('M3930_LEVEL');
      expect(r.code).not.toBe(0);
      expect(everything(db)).toBe(before);
    } finally {
      await own.remove(db); // one test makes up to 25 of them
    }
  };
  it.each(['generation_ineligibility', 'entitled_subscription', 'refresh_allowance_cache'])(
    'refuses another text of %s, and another attribute; nothing changes',
    async (name) => {
      const f = `app.${name}`;
      const [{ def, signature, volatility }] = await query<{ def: string; signature: string; volatility: string }>(
        at3920,
        `select pg_get_functiondef(p.oid) as def, p.oid::regprocedure::text as signature, p.provolatile::text as volatility
           from pg_proc p where p.oid = '${f}'::regproc`,
      );
      await refused(def.replace(/(AS \$function\$)/, '$1\n-- another text\n'));
      await refused(`alter function ${signature} ${volatility === 's' ? 'volatile' : 'stable'}`);
      await refused(`alter function ${signature} security invoker`);
      await refused(`alter function ${signature} set search_path to 'public'`);
      await refused(`alter function ${signature} reset search_path`);
      const other = /LANGUAGE sql/.test(def)
        ? def.replace('LANGUAGE sql', 'LANGUAGE plpgsql')
        : def.replace('LANGUAGE plpgsql', 'LANGUAGE sql');
      expect(other).not.toBe(def);
      await refused(`set check_function_bodies = off; ${other}`);
    },
  );
  it('refuses another text of any other listed function', async () => {
    for (const f of LISTED.filter((x) => !/ineligibility|entitled|refresh/.test(x))) {
      const defs = await query<{ def: string }>(
        at3920,
        `select pg_get_functiondef(p.oid) as def from pg_proc p
          where p.proname = '${f}' and p.pronamespace in ('app'::regnamespace, 'public'::regnamespace)`,
      );
      expect(defs.length, f).toBeGreaterThan(0);
      for (const { def } of defs) await refused(def.replace(/(AS \$function\$)/, '$1\n-- another text\n'));
    }
  });
  it('accepts the unchanged level', async () => {
    const db = await own.copy(at3920);
    expect(apply(db).code).toBe(0);
  });
});

/** One organisation with credits of every kind, one per PIF, on the connections of `h.pool`. */
async function customer({ h, s }: Tools) {
  await h.sql(`update app.feature_flags set enabled = true where key = 'signup_credits'`);
  const u = await h.createUser();
  await h.sql(`update auth.users set email_confirmed_at = now() where id = $1`, [u.userId]);
  await h.subscribe(u.orgId, 'plan_monthly', new Date(Date.now() - 3_600_000).toISOString());
  await h.buyPack(u.orgId, 'credits_10', 1290);
  await h.sql(`update app.feature_flags set enabled = false where key = 'signup_credits'`);
  const pif = async (): Promise<Scene> => ({
    u,
    rec: (await h.createPifRecord(u.orgId, 'GB', { eligible: true })).recordId,
  });
  /** The kind of credit that a new PDF used. */
  const use = async (outcome: 'success' | 'fatal' = 'success') => {
    const a = await s.make(await pif(), 'c', 'm', outcome);
    return a.credit_source;
  };
  return { u, pif, use };
}

it(
  'T-255 migrate, use credits of every kind, roll back, use, migrate again: the books are right each time',
  { timeout: 120_000 },
  async () => {
    const db = await own.copy(at3920);
    await connected(db, async (t) => {
      const { s } = t;
      const { u, use } = await customer(t);
      const right = async (used: number) => {
        await s.reconciled(u.orgId);
        expect(await s.usedCredits(u.orgId)).toBe(used);
      };
      const kinds: (string | null)[] = [];
      kinds.push(await use());
      await use('fatal');
      await right(1);
      let r = apply(db);
      expect(r.code, r.output).toBe(0);
      for (let i = 0; i < 6; i++) kinds.push(await use());
      await use('fatal');
      await right(7);
      r = rollBack(db);
      expect(r.code, r.output).toBe(0);
      for (let i = 0; i < 2; i++) kinds.push(await use());
      await use('fatal');
      await right(9);
      r = apply(db);
      expect(r.code, r.output).toBe(0);
      for (let i = 0; i < 2; i++) kinds.push(await use());
      await right(11);
      // Monthly first, then the signup credits, then the purchased ones: the same order across all four states.
      expect(kinds).toEqual([
        ...Array(5).fill('subscription'),
        ...Array(3).fill('signup'),
        ...Array(3).fill('purchased'),
      ]);
    });
  },
);

describe('T-256 open connections', { timeout: 180_000 }, () => {
  it('keep giving the right answers with plans kept from before, after the migration and after the rollback', async () => {
    const db = await own.copy(at3920);
    await connected(db, async (t) => {
      const { h, s } = t;
      const { u, pif } = await customer(t);
      const doc = await pif();
      const cpsr = (await h.currentCpsrId(doc.rec))!;
      const snapshot = JSON.stringify(await h.snapshotFor(doc.rec, {}, [cpsr]));
      const c = await h.pool.connect();
      try {
        const answers = async () => {
          const { rows } = await c.query(
            `select (app.entitled_subscription($1)).organisation_id as org, app.refresh_allowance_cache($1)::text as done,
                    (select app.generation_ineligibility(r, $3, $4) from public.pif_records r where r.id = $2) as why`,
            [u.orgId, doc.rec, snapshot, [cpsr]],
          );
          expect(rows[0]).toMatchObject({ org: u.orgId, why: null });
          expect(
            (await c.query(`select app.entitled_subscription($1)::text as v`, [randomUUID()])).rows[0].v,
          ).toBeNull();
        };
        const round = async () => {
          for (let i = 0; i < 12; i++) await answers();
          const x = await pif();
          const a = await s.svcOn<Answer>(c, 'request_generation', await h.requestArgs(u, x.rec, 'c', 'm'));
          expect(a.outcome).toBe('credit');
          await h.runGeneration(a.generation_job_id);
          await s.reconciled(u.orgId);
        };
        await round();
        expect(apply(db).code).toBe(0);
        await round();
        const back = rollBack(db);
        expect(back.code, back.output).toBe(0);
        await round();
        expect(apply(db).code).toBe(0);
        await round();
      } finally {
        c.release();
      }
      expect(await s.usedCredits(u.orgId)).toBe(4);
    });
  });

  it.each([
    ['the migration', 0, M],
    ['the rollback', 1, R],
  ] as const)(
    'a request that waits for the lock while %s starts: one may fail, and nothing is charged twice',
    async (label, from, text) => {
      const seen: Record<string, number> = {};
      for (let i = 0; i < 5; i++) {
        const db = await own.copy(from ? base : at3920);
        await connected(db, async ({ h, s }) => {
          const x = await s.scene(5);
          const args = await h.requestArgs(x.u, x.rec, 'c', 'm');
          const tool = new Client({ connectionString: url(db) });
          await tool.connect();
          const lock: PoolClient = await s.lockBalance(x.u.orgId);
          const { request, change } = await s.holding(lock, async () => {
            const asked = h.svc<Answer>('request_generation', args).then(
              (a) => a.outcome,
              (e: Error & { code?: string }) => e.code ?? e.message,
            );
            await s.blocked(lock);
            const changed = tool.query(`begin; ${text}; commit`).then(
              () => 'done',
              (e: Error & { code?: string }) => e.code ?? e.message,
            );
            for (let n = 0; n < 200; n++) {
              const { w } = await h.one<{ w: number }>(
                `select count(*)::int as w from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
              );
              if (w >= 2) break;
              await new Promise((r) => setTimeout(r, 10));
            }
            return { request: asked, change: changed };
          });
          const out = [await request, await change];
          await tool.query('rollback');
          await tool.end();
          const pair = out.join(' / ');
          seen[pair] = (seen[pair] ?? 0) + 1;
          // 40P01 deadlock, 55P03 lock timeout. The rollback may also refuse because the version is now being generated.
          expect(['credit', '40P01', '55P03']).toContain(out[0]);
          expect(['done', '40P01', '55P03', ...(from ? ['P0001'] : [])]).toContain(out[1]);
          expect(out.filter((o) => o === 'credit' || o === 'done').length, pair).toBeGreaterThan(0);
          // Completely undone, or completely done.
          const n = out[0] === 'credit' ? 1 : 0;
          expect(await s.created(x.u.orgId)).toMatchObject({ versions: n, reservations: n, attempts: n, jobs: n });
          await s.reconciled(x.u.orgId);
          const [{ level }] = await query<{ level: number }>(
            db,
            `select (to_regprocedure('app.next_credit_source(uuid)') is not null)::int as level`,
          );
          expect(level).toBe(out[1] === 'done' ? 1 - from : from);
          // A repeat works.
          const again = await s.ask(x, 'c', 'm');
          expect(['credit', 'in_progress']).toContain(again.outcome);
          await h.runGeneration(again.generation_job_id);
          if (out[1] !== 'done') {
            const r = from ? rollBack(db) : apply(db);
            expect(r.code, r.output).toBe(0);
          }
          expect(await s.usedCredits(x.u.orgId)).toBe(1);
          await s.reconciled(x.u.orgId);
        }).finally(() => own.remove(db));
      }
      console.log(`T-256 ${label}: ${JSON.stringify(seen)}`);
    },
  );
});
