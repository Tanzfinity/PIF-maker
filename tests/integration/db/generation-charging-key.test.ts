/**
 * WP3, migration 3930, revision 6: the early look-up of a request key and the second one under the credit lock
 * (T-110 to T-117 and T-150 of the approved specification, sections 19.5 and 20.7), and a request that waits while
 * the CPSR changes (T-124). Local disposable database only.
 */
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  addMember,
  balance,
  createUser,
  currentCpsrId,
  errorOf,
  hash,
  one,
  pool,
  preview as rawPreview,
  setClock,
  setGenerationEnabled,
  sql,
  subscribe,
} from './helpers';
import {
  ask,
  askOn,
  blocked,
  created,
  declared,
  fingerprint,
  holding,
  inTransaction,
  insertAttempt,
  insertVersion,
  lockBalance,
  make,
  previewOn,
  reconciled,
  refusal,
  scene,
  usedCredits,
  type AskOptions,
  type Scene,
} from '@/tests/support/charging';
import { orgState } from '@/tests/support/recovery';

beforeAll(() => setGenerationEnabled(true));
afterEach(async () => {
  await setClock(null);
  await setGenerationEnabled(true);
});
afterAll(async () => {
  await setGenerationEnabled(false);
  await pool.end();
});

const newKey = () => `gen_${randomUUID()}`;
const token = async (s: Scene, c: string, m: string) => (await rawPreview(s.u, s.rec, c, m)).token;
const release = async (c: PoolClient, end = 'commit') => {
  await c.query(end);
  c.release();
};
/** Every row that a request could write, with its times and the counted limits. */
const everything = async (s: Scene) => ({ rows: await orgState(s.u.orgId), counts: await created(s.u.orgId) });
/** The answer while somebody else holds the credit lock: after two seconds the call counts as waiting. */
const atOnce = <T>(p: Promise<T>) =>
  Promise.race([
    p,
    new Promise<never>((_, no) => setTimeout(() => no(new Error('the request waited for the credit lock')), 2_000)),
  ]);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}/;

/** Requests that differ from the first one in one thing each. */
const OTHERS: [string, string, (t: string) => AskOptions][] = [
  ['content', 'c-other', () => ({})],
  ['declaration', 'c', () => ({ changes: declared() })],
  ['source', 'c', (t) => ({ token: t.replace(/\..*/, '.subscription') })],
  ['confirmation', 'c', () => ({ confirm: false })],
];

describe('the early look-up, while another connection holds the credit lock', { timeout: 60_000 }, () => {
  it('T-110 the same request again gets its first answer without any lock, and writes nothing', async () => {
    const s = await scene();
    const key = newKey();
    const t = await token(s, 'c', 'm');
    const first = await ask(s, 'c', 'm', { key, token: t });
    const again = { key, token: t, skipCompleteness: true };
    const before = await everything(s);
    const held = await lockBalance(s.u.orgId);
    const c = await pool.connect();
    try {
      expect(await atOnce(ask(s, 'c', 'm', again))).toEqual({
        outcome: 'duplicate',
        version_id: first.version_id,
        generation_job_id: first.generation_job_id,
      });
      // In an open transaction: a row lock or a written row would need a transaction id.
      await c.query('begin');
      expect(await atOnce(askOn(c, s, 'c', 'm', again))).toMatchObject({ outcome: 'duplicate' });
      const { xid, modes } = (
        await c.query(
          `select pg_current_xact_id_if_assigned() as xid,
                  (select array_agg(distinct mode) from pg_locks where pid = pg_backend_pid() and locktype = 'relation') as modes`,
        )
      ).rows[0];
      expect({ xid, modes }).toEqual({ xid: null, modes: ['AccessShareLock'] });
    } finally {
      await release(c, 'rollback');
      await release(held, 'rollback');
    }
    expect(await everything(s)).toEqual(before);
  });

  it('T-111 another request with a known key is refused at once with the same codes, and names no id', async () => {
    const s = await scene();
    const sibling = await scene(0, s.u);
    const colleague = await createUser();
    await addMember(s.u.orgId, colleague.userId, 'editor');
    const stranger = await scene();
    const key = newKey();
    const t = await token(s, 'c', 'm');
    await ask(s, 'c', 'm', { key, token: t });
    const same = { key, token: t, skipCompleteness: true };
    const person: Scene = { ...s, u: { ...s.u, userId: colleague.userId } };

    // Attempts whose stored fingerprint is that of the request, so that only the named field tells them apart.
    let major = 90;
    const byHand = async (o: Parameters<typeof insertAttempt>[3], as: Scene) => {
      const k = newKey();
      const v = await insertVersion(pool, o?.rec === sibling.rec ? sibling : s, { major: major++ });
      await insertAttempt(pool, s, v, {
        status: 'dead',
        actor: s.u.userId,
        key: k,
        fingerprint: await fingerprint(as, 'c', 'm', t),
        ...o,
      });
      return { ...same, key: k };
    };
    const otherPerson = await byHand({}, person);
    const otherPif = await byHand({ rec: sibling.rec }, s);
    const otherKind = await byHand({ kind: 'rerender' }, s);

    const before = await everything(s);
    const locks = [await lockBalance(s.u.orgId), await lockBalance(stranger.u.orgId)];
    try {
      const reused: [string, () => Promise<unknown>][] = [
        ...OTHERS.map(([name, content, o]): [string, () => Promise<unknown>] => [
          name,
          () => ask(s, content, 'm', { ...same, ...o(t) }),
        ]),
        ['details', () => ask(s, 'c', 'm-other', same)],
        ['rules', () => ask(s, 'c', 'm', { ...same, rules: 'materiality-v0' })],
        ['PIF', () => ask(sibling, 'c', 'm', same)],
        ['person', () => ask(person, 'c', 'm', same)],
        ['person, same fingerprint', () => ask(person, 'c', 'm', otherPerson)],
        ['PIF, same fingerprint', () => ask(s, 'c', 'm', otherPif)],
        ['kind, same fingerprint', () => ask(s, 'c', 'm', otherKind)],
      ];
      for (const [name, call] of reused) {
        const r = await refusal(atOnce(call()));
        expect(r, name).toMatchObject({
          code: 'P0001',
          message: 'REQUEST_KEY_REUSED: this request key belongs to another request',
        });
      }
      const r = await refusal(atOnce(ask(stranger, 'c', 'm', same)));
      expect(r).toMatchObject({ code: '42501', message: 'FORBIDDEN' });
      expect(r.message).not.toMatch(UUID);
    } finally {
      for (const c of locks) await release(c, 'rollback');
    }
    expect(await everything(s)).toEqual(before);
  });

  it('T-114 a key without a fingerprint waits for the lock; step 3 then decides as before', async () => {
    const s = await scene();
    const sibling = await scene(0, s.u);
    const colleague = await createUser();
    await addMember(s.u.orgId, colleague.userId, 'editor');
    const stranger = await scene();
    const v = await insertVersion(pool, s, { major: 90 });
    const old = async (o: Parameters<typeof insertAttempt>[3] = {}) => {
      const key = newKey();
      return { key, id: await insertAttempt(pool, s, v, { status: 'dead', actor: s.u.userId, key, ...o }) };
    };
    const plain = await old();
    const copy = await old({ kind: 'rerender' });
    const cases: [string, Scene, string, string][] = [
      ['matching', s, plain.key, 'duplicate'],
      ['another person', { ...s, u: { ...s.u, userId: colleague.userId } }, plain.key, 'REQUEST_KEY_REUSED'],
      ['another PIF', sibling, plain.key, 'REQUEST_KEY_REUSED'],
      ['another kind', s, copy.key, 'REQUEST_KEY_REUSED'],
      ['another organisation', stranger, plain.key, 'FORBIDDEN'],
    ];
    for (const [name, who, key, expected] of cases) {
      const before = await everything(who);
      const held = await lockBalance(who.u.orgId);
      const { answer } = await holding(held, async () => {
        const waiting = ask(who, 'c', 'm', { key, token: 'x.purchased', skipCompleteness: true }).then(
          (r) => r.outcome,
          (e: Error) => e.message,
        );
        await blocked(held); // the request waits, so the early look-up did not answer it
        return { answer: waiting };
      });
      expect(await answer, name).toMatch(new RegExp(`^${expected}`));
      expect(await everything(who), name).toEqual(before);
    }
  });
});

describe('two presses with one key', { timeout: 60_000 }, () => {
  /** The first request is saved, but its transaction is still open while the second one starts. */
  async function overlapping(end: 'commit' | 'rollback') {
    const s = await scene();
    const key = newKey();
    const t = await token(s, 'c', 'm');
    const o = { key, token: t, skipCompleteness: true };
    const { first, second } = await inTransaction(async (c) => {
      const saved = await askOn(c, s, 'c', 'm', o);
      const waiting = ask(s, 'c', 'm', o);
      waiting.catch(() => {}); // looked at below
      await blocked(c);
      expect(await sql(`select 1 from public.generation_jobs where idempotency_key = $1`, [key])).toEqual([]);
      return { first: saved, second: waiting };
    }, end);
    return { s, first, second: await second };
  }
  it('T-112 the second looks before the first is saved: one attempt, one credit, the same answer', async () => {
    const { s, first, second } = await overlapping('commit');
    expect(first).toMatchObject({ outcome: 'credit', charged: true });
    expect(second).toEqual({
      outcome: 'duplicate',
      version_id: first.version_id,
      generation_job_id: first.generation_job_id,
    });
    expect(await created(s.u.orgId)).toMatchObject({ versions: 1, attempts: 1, reservations: 1 });
    await reconciled(s.u.orgId);
    // The design needs READ COMMITTED: nothing sets another level for the roles that call the function.
    for (const role of ['service_role', 'authenticator', 'postgres']) {
      const { level } = await one<{ level: string }>(
        `select coalesce((select x from pg_db_role_setting s, unnest(s.setconfig) x
                           where s.setrole = $1::regrole and x like 'default_transaction_isolation%'), 'default') as level`,
        [role],
      );
      expect(level, role).toBe('default');
    }
    expect(await one(`select current_setting('transaction_isolation') as level`)).toEqual({ level: 'read committed' });
  });
  it('T-113 the first is undone: the second is a new request and passes every check', async () => {
    const { s, first, second } = await overlapping('rollback');
    expect(second).toMatchObject({ outcome: 'credit', charged: true });
    expect(second.version_id).not.toBe(first.version_id);
    expect(await created(s.u.orgId)).toMatchObject({ versions: 1, attempts: 1, reservations: 1 });
    await reconciled(s.u.orgId);
    // And it is refused like a new request when a check fails.
    const x = await scene();
    const key = newKey();
    const t = await token(x, 'c', 'm');
    const { other } = await inTransaction(async (c) => {
      await askOn(c, x, 'c', 'm', { key, token: t, skipCompleteness: true });
      const waiting = errorOf(ask(x, 'c', 'm', { key, token: t, confirm: false, skipCompleteness: true }));
      await blocked(c);
      return { other: waiting };
    }, 'rollback');
    expect(await other).toMatch(/^CONFIRMATION_REQUIRED/);
  });
});

describe('a repeated key', () => {
  it('T-115 after an archive or a deleted organisation: the first answer; a new key is refused', async () => {
    for (const [code, statement, id] of [
      ['RECORD_ARCHIVED', `update public.pif_records set lifecycle_status = 'archived' where id = $1`, 'rec'],
      ['ORGANISATION_DELETED', `update public.organisations set deleted_at = now() where id = $1`, 'org'],
    ]) {
      const s = await scene();
      const o = { key: newKey(), token: await token(s, 'c', 'm') };
      const first = await ask(s, 'c', 'm', o);
      await sql(statement, [id === 'rec' ? s.rec : s.u.orgId]);
      const before = await everything(s);
      expect(await ask(s, 'c', 'm', { ...o, skipCompleteness: true })).toMatchObject({
        outcome: 'duplicate',
        generation_job_id: first.generation_job_id,
      });
      expect(await errorOf(ask(s, 'c', 'm', { ...o, key: newKey(), skipCompleteness: true }))).toMatch(
        new RegExp(`^${code}`),
      );
      expect(await everything(s)).toEqual(before);
    }
  });

  it('T-116 changes no balance, allowance, reservation, ledger, lot, limit, job or audit row', async () => {
    await setClock('2027-03-31T23:59:00Z');
    const s = await scene(1);
    await subscribe(s.u.orgId, 'plan_annual', '2027-03-01T00:00:00Z');
    const paid = { key: newKey(), token: await token(s, 'c', 'm') };
    await make(s, 'c', 'm', 'success', paid);
    const free = { key: newKey(), token: await token(s, 'c2', 'm') };
    expect(await ask(s, 'c2', 'm', free)).toMatchObject({ outcome: 'free_minor_revision' });
    // Also when a monthly allowance is due: a repeated key does not grant it.
    await setClock('2027-04-01T00:01:00Z');
    const before = await everything(s);
    for (let i = 0; i < 3; i++) {
      expect(await ask(s, 'c', 'm', { ...paid, skipCompleteness: true })).toMatchObject({ outcome: 'duplicate' });
      expect(await ask(s, 'c2', 'm', { ...free, skipCompleteness: true })).toMatchObject({ outcome: 'duplicate' });
    }
    expect(await everything(s)).toEqual(before);
    expect(await balance(s.u.orgId)).toMatchObject({ allowance_available: 5 }); // it was due
  });

  it('T-117 is refused by the role and the switch before any look-up', async () => {
    const s = await scene();
    const other = await scene();
    const o = { key: newKey(), token: await token(s, 'c', 'm'), skipCompleteness: true };
    const theirs = { ...o, key: newKey() };
    await ask(s, 'c', 'm', o);
    await ask(other, 'c', 'm', { ...theirs, token: await token(other, 'c', 'm') });
    await setGenerationEnabled(false);
    for (const k of [o, theirs]) expect(await errorOf(ask(s, 'c', 'm', k))).toMatch(/^GENERATION_UNAVAILABLE/);
    await setGenerationEnabled(true);
    const colleague = await createUser();
    await addMember(s.u.orgId, colleague.userId, 'owner');
    await sql(`update public.organisation_members set role = 'viewer' where organisation_id = $1 and user_id = $2`, [
      s.u.orgId,
      s.u.userId,
    ]);
    for (const k of [o, theirs]) expect(await errorOf(ask(s, 'c', 'm', k))).toMatch(/^FORBIDDEN/);
    // The same through the function alone, where only its own role check stands before the look-up.
    const direct = (k: string) =>
      errorOf(
        sql(
          `select app.request_generation_impl($1, $2, $3, '{}', $4, $5, 'materiality-v1', '[]', '{}', $6, true, $7)`,
          [s.u.orgId, s.u.userId, s.rec, hash('c'), hash('m'), o.token, k],
        ),
      );
    expect(await direct(o.key)).toMatch(/^FORBIDDEN/);
    expect(await direct(theirs.key)).toMatch(/^FORBIDDEN/);
  });
});

describe('T-150 the comparison under the lock, on its own', { timeout: 60_000 }, () => {
  type Saved = { by: Scene; o?: Parameters<typeof insertAttempt>[3]; sameFingerprint?: boolean };
  /**
   * The request finds nothing in the early look-up and waits for the credit lock. Only then is an attempt with its
   * key saved. Whatever the answer is, it comes from step 3.
   */
  async function step3(s: Scene, saved: Saved, request: { content?: string; o?: AskOptions } = {}) {
    const key = newKey();
    const t = await token(s, 'c', 'm');
    const version = await insertVersion(pool, saved.by, { major: 90 });
    const print = saved.sameFingerprint ? await fingerprint(s, 'c', 'm', t) : null;
    let released = false;
    const l = await lockBalance(s.u.orgId); // 1
    try {
      const answer = ask(s, request.content ?? 'c', 'm', { key, token: t, skipCompleteness: true, ...request.o }).then(
        (r) => r as unknown,
        (e: Error & { code?: string }) => ({ message: e.message, code: e.code }),
      ); // 2
      await blocked(l); // 3
      expect(await sql(`select 1 from public.generation_jobs where idempotency_key = $1`, [key])).toEqual([]); // 4
      const id = await insertAttempt(saved.by.u.orgId === s.u.orgId ? l : pool, saved.by, version, {
        status: 'dead',
        actor: saved.by.u.userId,
        key,
        fingerprint: print,
        ...saved.o,
      });
      await l.query('commit'); // 5
      const before = [await everything(s), await everything(saved.by)];
      l.release();
      released = true;
      const r = await answer;
      expect([await everything(s), await everything(saved.by)]).toEqual(before); // 6
      return { r, first: { outcome: 'duplicate', version_id: version, generation_job_id: id } };
    } catch (e) {
      if (!released) l.release(true); // closed, so that no lock stays after a failure
      throw e;
    }
  }
  const REUSED = { message: 'REQUEST_KEY_REUSED: this request key belongs to another request', code: 'P0001' };

  it('a, g: everything matches, with a fingerprint and without one: the first answer', async () => {
    for (const sameFingerprint of [true, false]) {
      const s = await scene();
      const { r, first } = await step3(s, { by: s, sameFingerprint });
      expect(r).toEqual(first);
    }
  });
  it('b: another organisation', async () => {
    const s = await scene();
    expect((await step3(s, { by: await scene() })).r).toEqual({ message: 'FORBIDDEN', code: '42501' });
  });
  it('c: another person', async () => {
    const s = await scene();
    const colleague = await createUser();
    expect((await step3(s, { by: s, o: { actor: colleague.userId } })).r).toEqual(REUSED);
  });
  it('c: a person whose account is gone, saved without a fingerprint', async () => {
    const s = await scene();
    expect((await step3(s, { by: s, o: { actor: null } })).r).toEqual(REUSED);
  });
  it('d: another PIF', async () => {
    const s = await scene();
    expect((await step3(s, { by: await scene(0, s.u) })).r).toEqual(REUSED);
  });
  it('e: a new copy', async () => {
    const s = await scene();
    expect((await step3(s, { by: s, o: { kind: 'rerender' } })).r).toEqual(REUSED);
  });
  it.each(OTHERS)('f: another %s', async (_name, content, o) => {
    const s = await scene();
    const t = await token(s, 'c', 'm');
    expect((await step3(s, { by: s, sameFingerprint: true }, { content, o: o(t) })).r).toEqual(REUSED);
  });
});

describe('T-124 the CPSR changes while a request waits', { timeout: 60_000 }, () => {
  it.each([
    ['withheld', 'INVALID_DOCUMENTS'],
    ['replaced', 'NOT_ELIGIBLE'],
  ])('%s: %s, and nothing is created', async (change, code) => {
    const s = await scene();
    const t = await token(s, 'c', 'm');
    const cpsr = await currentCpsrId(s.rec);
    const before = await created(s.u.orgId);
    const held = await lockBalance(s.u.orgId);
    const { answer } = await holding(held, async () => {
      const waiting = errorOf(ask(s, 'c', 'm', { token: t, skipCompleteness: true }));
      await blocked(held);
      if (change === 'withheld')
        await sql(`update public.pif_documents set status = 'integrity_failed' where id = $1`, [cpsr]);
      else
        await sql(
          `insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path,
           original_filename, mime_type, size_bytes, sha256, status, supersedes_id)
         values ($1, $2, 'cpsr', 'documents', $3, 'CPSR-2.pdf', 'application/pdf', 1000, $4, 'available', $5)`,
          [s.u.orgId, s.rec, `${s.u.orgId}/${randomUUID()}.pdf`, hash(randomUUID()), cpsr],
        );
      return { answer: waiting };
    });
    expect(await answer).toMatch(new RegExp(`^${code}`));
    expect(await created(s.u.orgId)).toEqual(before);
  });
});

it(
  'T-134 the kind of credit on a connection that has kept its plans: the same refusals',
  { timeout: 60_000 },
  async () => {
    await setClock('2027-03-31T23:59:00Z');
    const s = await scene(1);
    const c = await pool.connect();
    try {
      const refused = async (code: string, o: AskOptions) => {
        const before = [await balance(s.u.orgId), await created(s.u.orgId)];
        expect(await errorOf(askOn(c, s, 'c', 'm', { skipCompleteness: true, ...o }))).toMatch(new RegExp(`^${code}`));
        expect([await balance(s.u.orgId), await created(s.u.orgId)]).toEqual(before);
      };
      for (let i = 0; i < 12; i++) expect((await previewOn(c, s, 'c', 'm')).credit_source).toBe('purchased');
      // A monthly credit is granted between the review and the confirmation.
      const purchased = await previewOn(c, s, 'c', 'm');
      await subscribe(s.u.orgId, 'plan_monthly', '2027-03-01T00:00:00Z');
      await refused('CREDIT_SOURCE_CHANGED', { token: purchased.token });
      const monthly = await previewOn(c, s, 'c', 'm');
      expect(monthly.credit_source).toBe('subscription');
      await setClock('2027-04-01T00:01:00Z');
      await refused('CREDIT_SOURCE_CHANGED', { token: monthly.token });
      const again = await previewOn(c, s, 'c', 'm');
      expect(again.credit_source).toBe('purchased');
      // The last credit is used by another PIF.
      const other = await scene(0, s.u);
      await ask(other, 'x', 'x');
      await refused('INSUFFICIENT_CREDITS', { token: again.token });
      expect((await previewOn(c, s, 'c', 'm')).credit_source).toBeNull();
      expect(await usedCredits(s.u.orgId)).toBe(0);
    } finally {
      c.release();
    }
  },
);
