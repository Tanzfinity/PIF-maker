/**
 * N10-1 (migration 20261219003880) — locking and timeouts of the session helper with real Auth:
 * FOR SHARE on the pinned factor and on the registry row (S0-3/S0-4), GoTrue factor deletion waiting
 * for a privileged call, and PostgREST's 8 s lock and statement timeouts (S0-5).
 * Specification §6: SEC-L1 to SEC-L3, SEC-P4, SEC-T1. Signs in 3 times.
 */
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { one, pool } from './helpers';
import {
  WRAPPER_ARGS,
  claimsOf,
  codeOf,
  enrolVerify,
  history,
  pin,
  pinnedAdmin,
  privilegedCalls,
  rpcRaw,
  service,
  sleep,
  token,
} from './n10-support';

afterAll(async () => {
  await pool.end();
});

/** Opens a transaction that has made one privileged call as the session and keeps its locks. */
async function holdPrivilegedCall(claims: Record<string, unknown>) {
  const c = await pool.connect();
  await c.query('begin');
  await c.query(`select set_config('role', 'authenticated', true)`);
  await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
  expect((await c.query(`select public.cancel_job(gen_random_uuid(), 'N10 lock holder') as v`)).rows[0].v).toBe(false);
  return {
    c,
    end: async () => {
      await c.query('commit');
      c.release();
    },
  };
}
const failure = async (p: Promise<unknown>) => {
  try {
    await p;
    return null;
  } catch (e) {
    return (e as { code?: string }).code ?? 'error';
  }
};
async function withTx<T>(fn: (c: PoolClient) => Promise<T>) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    return await fn(c);
  } finally {
    await c.query('rollback').catch(() => undefined);
    c.release();
  }
}
const settled = (p: Promise<unknown>) => {
  let done = false;
  p.then(
    () => (done = true),
    () => (done = true),
  );
  return () => done;
};

describe('N10 locks (FOR SHARE) and re-pinning', () => {
  it('SEC-L1 / SEC-P4: a privileged call blocks a pin change until it commits; the next call uses the new pin; FOR KEY SHARE would not', async () => {
    const g = await pinnedAdmin('locks');
    const claims = claimsOf(await token(g.c));
    const hold = await holdPrivilegedCall(claims);
    // SEC-L1: the owner's suspension waits for the registry FOR SHARE (here it gives up after 1 s).
    const blocked = await withTx(async (c) => {
      await c.query(`set local lock_timeout = '1s'`);
      return failure(c.query(`select app.unpin_platform_admin_factor($1, 'N10 blocked')`, [g.id]));
    });
    expect(blocked).toBe('55P03');
    // SEC-P4: a real suspension waits, then commits after the call.
    const o = await pool.connect();
    const unpin = o.query(`select app.unpin_platform_admin_factor($1, 'N10 re-pin')`, [g.id]);
    const unpinDone = settled(unpin);
    await sleep(1_500);
    expect(unpinDone()).toBe(false);
    await hold.end();
    await unpin;
    o.release();
    expect(codeOf(await rpcRaw('cancel_job', WRAPPER_ARGS.cancel_job(), await token(g.c)))).toBe('42501');
    const f2 = await enrolVerify(g.c);
    await pin(g.id, f2.factorId, 'N10 re-pin to the new factor');
    expect((await rpcRaw('cancel_job', WRAPPER_ARGS.cancel_job(), await token(g.c))).status).toBe(200);
    expect((await history(g.id)).map((h) => h.event)).toEqual(['granted', 'pinned', 'unpinned', 'pinned']);

    // Negative control: FOR KEY SHARE does not block a non-key update of the pin; FOR SHARE does.
    for (const [mode, expected] of [
      ['for key share', null],
      ['for share', '55P03'],
    ] as const) {
      const k = await pool.connect();
      try {
        await k.query('begin');
        await k.query(`select 1 from public.platform_admins where user_id = $1 ${mode}`, [g.id]);
        const r = await withTx(async (c) => {
          await c.query(`set local lock_timeout = '1s'`);
          return failure(c.query(`update public.platform_admins set totp_factor_id = null where user_id = $1`, [g.id]));
        });
        expect(r, mode).toBe(expected);
      } finally {
        await k.query('rollback');
        k.release();
      }
    }
  }, 60_000);

  it("SEC-L2: GoTrue factor deletion waits for a privileged call's factor lock, then succeeds", async () => {
    const h = await pinnedAdmin('l2');
    const hold = await holdPrivilegedCall(claimsOf(await token(h.c)));
    const del = service.auth.admin.mfa.deleteFactor({ id: h.factor.factorId, userId: h.id });
    const delDone = settled(del);
    await sleep(2_000);
    expect(delDone()).toBe(false);
    await hold.end();
    const { error } = await del;
    expect(error).toBeNull();
    expect(await one(`select totp_factor_id from public.platform_admins where user_id = $1`, [h.id])).toEqual({
      totp_factor_id: null,
    });
    expect((await history(h.id)).at(-1)?.event).toBe('factor_deleted');
  }, 30_000);

  it('SEC-L3: concurrent factor deletion and privileged calls: no hang or deadlock; each call succeeds or is refused; consistent end state', async () => {
    const j = await pinnedAdmin('l3');
    const t = await token(j.c);
    const calls = Array.from({ length: 10 }, (_, i) =>
      sleep(i * 40).then(() => rpcRaw('cancel_job', WRAPPER_ARGS.cancel_job(), t)),
    );
    const del = sleep(150).then(() => service.auth.admin.mfa.deleteFactor({ id: j.factor.factorId, userId: j.id }));
    const started = Date.now();
    const results = await Promise.all(calls);
    expect((await del).error).toBeNull();
    expect(Date.now() - started).toBeLessThan(15_000);
    for (const r of results) {
      if (r.status === 200) expect(r.body).toBe(false);
      else expect({ status: r.status, code: codeOf(r) }).toEqual({ status: 403, code: '42501' });
    }
    const ok = results.filter((r) => r.status === 200).length;
    expect((await privilegedCalls(j.id)).length).toBe(ok);
    expect(await one(`select totp_factor_id from public.platform_admins where user_id = $1`, [j.id])).toEqual({
      totp_factor_id: null,
    });
    expect((await history(j.id)).filter((x) => x.event === 'factor_deleted')).toHaveLength(1);
    expect(codeOf(await rpcRaw('cancel_job', WRAPPER_ARGS.cancel_job(), t))).toBe('42501');
  }, 30_000);
});

describe('SEC-T1 / S0-5: PostgREST timeouts fail safe', () => {
  it('a registry row locked for more than 8 s: the call fails on the lock timeout with no audit row and no business change', async () => {
    const k = await pinnedAdmin('t1');
    const t = await token(k.c);
    const job = (
      await one<{ id: string }>(
        `insert into public.jobs (kind, payload, idempotency_key, run_after) values ('noop', '{}', $1, now() + interval '1 day') returning id`,
        [`n10_${randomUUID()}`],
      )
    ).id;
    const before = (await privilegedCalls(k.id)).length;
    for (const lock of [
      [`select 1 from public.platform_admins where user_id = $1 for update`, k.id], // the helper's registry lock
      [`select 1 from public.jobs where id = $1 for update`, job], // the business lock inside cancel_job
    ] as const) {
      const holder = await pool.connect();
      try {
        await holder.query('begin');
        await holder.query(lock[0], [lock[1]]);
        const start = Date.now();
        const r = await rpcRaw('cancel_job', { p_job_id: job, p_reason: 'N10 timeout' }, t);
        const waited = Date.now() - start;
        expect(r.status, lock[0]).toBeGreaterThanOrEqual(400);
        expect(['55P03', '57014'], JSON.stringify(r.body)).toContain(codeOf(r));
        expect(waited).toBeGreaterThan(7_000);
        expect(waited).toBeLessThan(15_000);
      } finally {
        await holder.query('rollback');
        holder.release();
      }
    }
    expect((await privilegedCalls(k.id)).length).toBe(before);
    expect(await one(`select status from public.jobs where id = $1`, [job])).toEqual({ status: 'queued' });
    expect((await rpcRaw('cancel_job', { p_job_id: job, p_reason: 'N10 after the timeout' }, t)).body).toBe(true);
  }, 60_000);
});
