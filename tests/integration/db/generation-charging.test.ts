/**
 * WP3, migration 3930: what a generation costs, decided by the database. Test names carry the ids of the
 * approved specification (permanent charging safeguards, §13). Local disposable database only.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  addMember,
  adminImpl,
  balance,
  claimJob,
  createUser,
  errorOf,
  hash,
  makePlatformAdmin,
  markSupplied,
  one,
  paymentJson,
  pool,
  preview as rawPreview,
  runGeneration,
  setClock,
  setGenerationEnabled,
  sql,
  subscribe,
  svc,
  type ChangeItem,
  type TestUser,
} from './helpers';
import { asReplica, expire, setPayload } from '@/tests/support/recovery';
import {
  ask,
  attemptStatus,
  blocked,
  changed,
  created,
  declared,
  inTransaction,
  insertVersion,
  jobOf,
  label,
  make,
  reconciled,
  scene,
  spelling,
  usedCredits,
  versionsOf,
  type Preview,
  type Scene,
} from '@/tests/support/charging';

let admin: TestUser;
beforeAll(async () => {
  await setGenerationEnabled(true);
  admin = await createUser();
  await makePlatformAdmin(admin.userId);
});
afterEach(async () => {
  await setClock(null);
  await setGenerationEnabled(true);
});
afterAll(async () => {
  await setGenerationEnabled(false);
  await pool.end();
});

const preview = async (s: Scene, c: string, m: string, changes: ChangeItem[] = []) =>
  (await rawPreview(s.u, s.rec, c, m, changes)) as unknown as Preview;
/** The request is refused with this code and leaves nothing behind. */
async function refused(s: Scene, code: string, call: () => Promise<unknown>) {
  const b = await balance(s.u.orgId); // first: it books what has expired
  const before = await created(s.u.orgId);
  expect(await errorOf(call())).toMatch(new RegExp(`^${code}`));
  expect(await created(s.u.orgId)).toEqual(before);
  expect(await balance(s.u.orgId)).toEqual(b);
}
const requeue = async (genId: string) => adminImpl('requeue_job', [await jobOf(genId), admin.userId, 'test requeue']);

describe('13.1 one charge for the same product details', () => {
  it('T-01 a failed first text is free once another text with the same details is generated', async () => {
    const s = await scene();
    await make(s, 'c1', 'm', 'fatal');
    await make(s, 'c1-edited', 'm');
    expect(await preview(s, 'c1', 'm')).toMatchObject({ outcome: 'free_minor_revision', credit_required: false });
    expect(await make(s, 'c1', 'm')).toMatchObject({ outcome: 'free_minor_revision', charged: false });
    expect(await versionsOf(s.rec)).toEqual(['1.0 credit -', '2.0 credit', '2.1 free_minor_revision']);
    expect(await usedCredits(s.u.orgId)).toBe(1);
    await reconciled(s.u.orgId);
  });

  it('T-02 a second text with the same details waits for the first; afterwards it is free', async () => {
    const s = await scene();
    const a = await ask(s, 'c1', 'm');
    await refused(s, 'GENERATION_IN_PROGRESS', () => ask(s, 'c1-edited', 'm'));
    await runGeneration(a.generation_job_id);
    expect(await make(s, 'c1-edited', 'm')).toMatchObject({ outcome: 'free_minor_revision', charged: false });
    expect(await usedCredits(s.u.orgId)).toBe(1);
    await reconciled(s.u.orgId);
  });

  it('T-03 a spelling correction waits for the paid attempt; afterwards it is free', async () => {
    const s = await scene();
    const a = await ask(s, 'c1', 'm1');
    await refused(s, 'GENERATION_IN_PROGRESS', () => ask(s, 'c1-typo', 'm1-typo', { changes: spelling }));
    await runGeneration(a.generation_job_id);
    expect(await make(s, 'c1-typo', 'm1-typo', 'success', { changes: spelling })).toMatchObject({
      outcome: 'free_correction',
      charged: false,
    });
    expect(await usedCredits(s.u.orgId)).toBe(1);
  });

  it('T-04, T-05 after a failed 2.0: declared as a correction it is a new free 1.1, otherwise 2.0 is reused', async () => {
    const s = await scene();
    await make(s, 'c1', 'm1');
    const failed = await make(s, 'c2', 'm2', 'fatal', { changes: changed });
    // T-05 on a sibling record: the same decision reuses the failed row and needs the confirmation again.
    const t = await scene(0, s.u);
    await make(t, 'c1', 'm1');
    const f = await make(t, 'c2', 'm2', 'fatal', { changes: changed });
    expect(await preview(t, 'c2', 'm2', changed)).toMatchObject({
      outcome: 'credit',
      credit_required: true,
      existing_version_id: f.version_id,
      existing_generated: false,
      failed_version_id: f.version_id,
    });
    await refused(t, 'CONFIRMATION_REQUIRED', () => ask(t, 'c2', 'm2', { changes: changed, confirm: false }));
    expect(await make(t, 'c2', 'm2', 'success', { changes: changed })).toMatchObject({
      outcome: 'credit',
      version_id: f.version_id,
      charged: true,
    });
    // T-04
    const row = () => one(`select * from public.pif_versions where id = $1`, [failed.version_id]);
    const before = await row();
    const c = await make(s, 'c2', 'm2', 'success', { changes: declared() });
    expect(c).toMatchObject({ outcome: 'free_correction', charged: false });
    expect(await row()).toEqual(before);
    expect(await versionsOf(s.rec)).toEqual(['1.0 credit', '2.0 credit -', '1.1 free_correction']);
    expect(await one(`select material_changes from public.pif_versions where id = $1`, [c.version_id])).toEqual({
      material_changes: declared(),
    });
    expect(await usedCredits(s.u.orgId)).toBe(3); // 1.0 here, 1.0 and 2.0 of the sibling record
    await reconciled(s.u.orgId);
  });

  it('T-06 a short reason or an unconfirmed formulation item is still charged', async () => {
    const s = await scene();
    await make(s, 'c1', 'm1');
    await make(s, 'c2', 'm2', 'fatal', { changes: changed });
    const formula = { ...declared()[0], area: 'formulation' };
    for (const items of [declared('123456789'), [formula]])
      expect(await preview(s, 'c2', 'm2', items)).toMatchObject({ outcome: 'credit', credit_required: true });
    expect(await preview(s, 'c2', 'm2', [{ ...formula, confirmed: true }])).toMatchObject({
      outcome: 'free_correction',
    });
  });

  it('T-07 a failed correction is reused with the same reason, and a new row with another reason', async () => {
    const s = await scene();
    await make(s, 'c1', 'm1');
    const a = await make(s, 'c2', 'm2', 'fatal', { changes: declared() });
    const b = await make(s, 'c2', 'm2', 'fatal', { changes: declared() });
    expect(b).toMatchObject({ outcome: 'free_correction', version_id: a.version_id, charged: false });
    const c = await make(s, 'c2', 'm2', 'success', { changes: declared('Another honest reason') });
    expect(c.version_id).not.toBe(a.version_id);
    expect(await versionsOf(s.rec)).toEqual(['1.0 credit', '1.1 free_correction -', '1.2 free_correction']);
    expect(await usedCredits(s.u.orgId)).toBe(1);
  });

  it('T-08 an old failed 2.0 is not completed after 3.0', async () => {
    const s = await scene();
    await make(s, 'a', 'A');
    const failed = await make(s, 'b', 'B', 'fatal', { changes: changed });
    await make(s, 'c', 'C', 'success', { changes: changed });
    await make(s, 'a-again', 'A');
    const r = await make(s, 'b', 'B', 'success', { changes: changed });
    expect(r).toMatchObject({ outcome: 'credit', charged: true });
    expect(r.version_id).not.toBe(failed.version_id);
    expect(await versionsOf(s.rec)).toEqual([
      '1.0 credit',
      '2.0 credit -',
      '3.0 credit',
      '3.1 free_minor_revision',
      '4.0 credit',
    ]);
    expect(await usedCredits(s.u.orgId)).toBe(3);
  });

  it('T-09 a failed 2.0 is reused after a minor 1.1, and a new 3.0 is made when the change list differs', async () => {
    const s = await scene();
    await make(s, 'a', 'A');
    const failed = await make(s, 'b', 'B', 'fatal', { changes: changed });
    await make(s, 'a2', 'A');
    expect(await preview(s, 'b', 'B', [{ ...changed[0], field: 'other' }])).toMatchObject({
      outcome: 'credit',
      existing_version_id: null,
      failed_version_id: failed.version_id,
    });
    expect(await make(s, 'b', 'B', 'success', { changes: changed })).toMatchObject({
      outcome: 'credit',
      charged: true,
      version_id: failed.version_id,
    });
    expect(await usedCredits(s.u.orgId)).toBe(2);
  });

  it('T-146 a failed 1.1 is not completed after 1.2: the same text again is a new 1.3 (specification 4.3)', async () => {
    const s = await scene(1);
    await make(s, 'c', 'm');
    await make(s, 'c1', 'm', 'fatal');
    const b = await make(s, 'c2', 'm');
    const again = await make(s, 'c1', 'm');
    expect(await versionsOf(s.rec)).toEqual([
      '1.0 credit',
      '1.1 free_minor_revision -',
      '1.2 free_minor_revision',
      '1.3 free_minor_revision',
    ]);
    expect(await one(`select base_version_id from public.pif_versions where id = $1`, [again.version_id])).toEqual({
      base_version_id: b.version_id,
    });
  });

  it('T-10 staff requeue never takes a credit the customer did not confirm', async () => {
    // B: the credit was returned. Without one the function itself refuses.
    const b = await scene(1);
    const paid = await make(b, 'c', 'm', 'fatal');
    await refused(b, 'ATTEMPT_IDENTITY', () => requeue(paid.generation_job_id));
    expect(await attemptStatus(paid.generation_job_id)).toBe('dead');
    const none = await scene(1);
    const n = await make(none, 'c', 'm', 'fatal');
    const other = await scene(0, none.u);
    await make(other, 'x', 'x');
    await refused(none, 'INSUFFICIENT_CREDITS', () => requeue(n.generation_job_id));

    // A: ended by a failed R-1 recovery, credit still held: it continues with that credit.
    const a = await scene(1);
    const held = await ask(a, 'c', 'm');
    const job = await jobOf(held.generation_job_id);
    const { payload } = await one<{ payload: object }>(`select payload from public.jobs where id = $1`, [job]);
    await expire(job);
    await setPayload(job, { generation_job_id: 'damaged' });
    await svc('reap_expired_leases', []);
    await setPayload(job, payload);
    expect(await requeue(held.generation_job_id)).toBe(true);
    await runGeneration(held.generation_job_id);
    expect(await usedCredits(a.u.orgId)).toBe(1);

    // C: while a newer attempt of the PIF is active.
    const c = await scene();
    const old = await make(c, 'c1', 'm', 'fatal');
    const newer = await ask(c, 'c1', 'm');
    expect(await errorOf(requeue(old.generation_job_id))).toMatch(/generation_jobs_one_active/);
    await runGeneration(newer.generation_job_id);
    // D: after the customer's retry succeeded: accepted as today, and the commit is refused.
    expect(await requeue(old.generation_job_id)).toBe(true);
    const lease = await claimJob(await jobOf(old.generation_job_id));
    const commit = (genId: string, token: string) =>
      svc('commit_generation', [genId, token, `t/${randomUUID()}.pdf`, hash(randomUUID()), 10, '{}']);
    expect(await errorOf(commit(old.generation_job_id, lease.lease_token))).toMatch(/^RESERVATION_NOT_HELD/);
    await svc('fail_job', [lease.id, lease.lease_token, 'COMMIT_FAILED', 'x', false]);
    expect(await usedCredits(c.u.orgId)).toBe(1);

    // E, F2: a failed free version, alone and after other content with the same details.
    const e = await scene(1);
    await make(e, 'c1', 'm');
    const free = await make(e, 'c2', 'm', 'fatal');
    await make(e, 'c3', 'm');
    expect(await requeue(free.generation_job_id)).toBe(true);
    await runGeneration(free.generation_job_id);
    // F1: its own version was generated by a later retry: one extra copy.
    const f = await make(e, 'c4', 'm', 'fatal');
    await make(e, 'c4', 'm');
    expect(await requeue(f.generation_job_id)).toBe(true);
    await runGeneration(f.generation_job_id);
    // F3: the details of a failed correction were paid for since then.
    const g = await make(e, 'c5', 'm5', 'fatal', { changes: declared() });
    await make(e, 'c6', 'm5', 'success', { changes: declared('Another honest reason') });
    expect(await requeue(g.generation_job_id)).toBe(true);
    const l = await claimJob(await jobOf(g.generation_job_id));
    expect(await errorOf(commit(g.generation_job_id, l.lease_token))).toMatch(/pif_versions_details_paid_once/);
    await svc('fail_job', [l.id, l.lease_token, 'COMMIT_FAILED', 'x', false]);
    expect(await usedCredits(e.u.orgId)).toBe(1);
    await reconciled(b.u.orgId, a.u.orgId, c.u.orgId, e.u.orgId);
  });

  it('T-11 first, minor, reverted and new details cost what they cost before', async () => {
    const s = await scene();
    await make(s, 'c1', 'm1', 'fatal');
    expect(await make(s, 'c1', 'm1')).toMatchObject({ outcome: 'credit', charged: true });
    expect(await make(s, 'c1b', 'm1')).toMatchObject({ outcome: 'free_minor_revision', charged: false });
    expect(await make(s, 'c2', 'm2', 'success', { changes: changed })).toMatchObject({ charged: true });
    expect(await make(s, 'c1c', 'm1')).toMatchObject({ outcome: 'free_minor_revision', charged: false });
    expect(await usedCredits(s.u.orgId)).toBe(2);
    await reconciled(s.u.orgId);
  });

  it('T-13 content that has a PDF is answered with it, also while another version is being made', async () => {
    const s = await scene(1);
    const first = await make(s, 'c1', 'm');
    const { token } = await preview(s, 'c1', 'm');
    const running = await ask(s, 'c2', 'm');
    // Also with an old token, and without a confirmation.
    for (const o of [{}, { token }, { confirm: false }])
      expect(await ask(s, 'c1', 'm', o)).toMatchObject({ outcome: 'identical', version_id: first.version_id });
    await runGeneration(running.generation_job_id);
  });

  it('T-15 details paid for under other materiality rules are never compared', async () => {
    const s = await scene();
    await make(s, 'c1', 'm1');
    await asReplica([
      [`update public.pif_versions set materiality_rules_version = 'materiality-v0' where pif_record_id = $1`, [s.rec]],
    ]);
    expect((await preview(s, 'c2', 'm2', changed)).paid_rules_versions).toEqual(['materiality-v0']);
    await refused(s, 'RULES_VERSION_CHANGED', () => ask(s, 'c2', 'm2', { changes: changed }));
  });

  it('T-16, T-151 a failed version whose credit is still held waits until the credit is settled', async () => {
    const s = await scene(5);
    const a = await ask(s, 'c', 'm');
    const job = await jobOf(a.generation_job_id);
    await sql(`update public.jobs set status = 'dead', dead_at = now() where id = $1`, [job]);
    await sql(`update public.generation_jobs set status = 'dead' where id = $1`, [a.generation_job_id]);
    await refused(s, 'CREDIT_SETTLING', () => ask(s, 'c', 'm'));
    await sql(
      `update public.credit_reservations set expires_at = now() - interval '1 minute' where pif_version_id = $1`,
      [a.version_id],
    );
    await svc('sweep_expired_reservations', []);
    expect(await make(s, 'c', 'm')).toMatchObject({ version_id: a.version_id, charged: true });
    expect(await usedCredits(s.u.orgId)).toBe(1);
    await reconciled(s.u.orgId);
  });
});

describe('4.4 an active attempt', () => {
  it('the same content and decision joins it, without a confirmation; another decision waits (C-3)', async () => {
    const s = await scene();
    await make(s, 'c1', 'm1');
    const a = await ask(s, 'c2', 'm2', { changes: changed });
    expect(await preview(s, 'c2', 'm2', changed)).toMatchObject({
      credit_required: false,
      existing_version_id: null,
      active_attempt: { version_id: a.version_id, joins: true },
    });
    expect(await ask(s, 'c2', 'm2', { changes: changed, confirm: false })).toMatchObject({
      outcome: 'in_progress',
      generation_job_id: a.generation_job_id,
      charged: false,
    });
    expect((await preview(s, 'c2', 'm2', declared())).active_attempt).toEqual({
      version_id: a.version_id,
      joins: false,
    });
    await refused(s, 'GENERATION_IN_PROGRESS', () => ask(s, 'c2', 'm2', { changes: declared() }));
    await runGeneration(a.generation_job_id);
  });
});

describe('20.3 the shorter decision gives the same answers', () => {
  it('T-142 the only version with this content is the active one: joined, also beside a failed one', async () => {
    const s = await scene();
    const a = await ask(s, 'c', 'm');
    const joined = { outcome: 'in_progress', charged: false };
    expect((await preview(s, 'c', 'm')).active_attempt).toEqual({ version_id: a.version_id, joins: true });
    expect(await ask(s, 'c', 'm')).toMatchObject({ ...joined, version_id: a.version_id });
    await runGeneration(a.generation_job_id);
    // A free one, then a paid one beside a failed correction with the same content.
    const b = await ask(s, 'c2', 'm');
    expect(await ask(s, 'c2', 'm')).toMatchObject({ ...joined, version_id: b.version_id });
    await runGeneration(b.generation_job_id);
    const failed = await make(s, 'x', 'X', 'fatal', { changes: declared() });
    const paid = await ask(s, 'x', 'X', { changes: changed });
    expect(paid.version_id).not.toBe(failed.version_id);
    expect(await ask(s, 'x', 'X', { changes: changed })).toMatchObject({ ...joined, version_id: paid.version_id });
    expect(await preview(s, 'x', 'X', changed)).toMatchObject({
      active_attempt: { version_id: paid.version_id, joins: true },
      failed_version_id: failed.version_id,
    });
  });

  it('T-144 only failed versions, then the first PDF, then the same content again', async () => {
    const s = await scene();
    const a = await make(s, 'c', 'm', 'fatal');
    await make(s, 'c2', 'm2', 'fatal');
    expect(await preview(s, 'c', 'm')).toMatchObject({
      outcome: 'credit',
      existing_version_id: a.version_id,
      paid_rules_versions: [],
    });
    const done = await make(s, 'c', 'm');
    expect(done).toMatchObject({ outcome: 'credit', charged: true, version_id: a.version_id });
    expect(await preview(s, 'c', 'm')).toMatchObject({
      outcome: 'identical',
      existing_version_id: a.version_id,
      paid_rules_versions: ['materiality-v1'],
    });
    expect(await ask(s, 'c', 'm')).toMatchObject({ outcome: 'identical', version_id: a.version_id });
  });

  it('T-145 failed versions under other rules say nothing; a generated one is not compared', async () => {
    const s = await scene();
    const old = { rules: 'materiality-v0' };
    await make(s, 'c', 'm', 'fatal', old);
    expect(await preview(s, 'c2', 'm2')).toMatchObject({ outcome: 'credit', paid_rules_versions: [] });
    await make(s, 'c', 'm', 'success', old);
    expect((await preview(s, 'c2', 'm2')).paid_rules_versions).toEqual(['materiality-v0']);
    await refused(s, 'RULES_VERSION_CHANGED', () => ask(s, 'c2', 'm2'));
  });
});

describe('13.5 request key, at the database', () => {
  it('T-63 a known key with another request is refused, and the same request gets the first answer', async () => {
    const s = await scene();
    const sibling = await scene(0, s.u);
    const colleague = await createUser();
    await addMember(s.u.orgId, colleague.userId, 'editor');
    await subscribe(s.u.orgId, 'plan_monthly', new Date(Date.now() - 3600_000).toISOString());
    const key = `gen_${randomUUID()}`;
    const { token } = await preview(s, 'c', 'm');
    expect(token).toMatch(/^[0-9a-f]{64}\.subscription$/);
    const first = await ask(s, 'c', 'm', { key, token });
    const again = { key, token, skipCompleteness: true };
    const other: [string, () => Promise<unknown>][] = [
      ['content', () => ask(s, 'c-other', 'm', again)],
      ['details', () => ask(s, 'c', 'm-other', again)],
      ['PIF', () => ask(sibling, 'c', 'm', again)],
      ['person', () => ask({ ...s, u: { ...s.u, userId: colleague.userId } }, 'c', 'm', again)],
      ['declaration', () => ask(s, 'c', 'm', { ...again, changes: declared() })],
      ['source', () => ask(s, 'c', 'm', { ...again, token: token.replace('subscription', 'purchased') })],
      ['confirmation', () => ask(s, 'c', 'm', { ...again, confirm: false })],
    ];
    for (const [, call] of other) await refused(s, 'REQUEST_KEY_REUSED', call);
    expect(await ask(s, 'c', 'm', again)).toMatchObject({
      outcome: 'duplicate',
      version_id: first.version_id,
      generation_job_id: first.generation_job_id,
    });
    await runGeneration(first.generation_job_id);
    expect(await usedCredits(s.u.orgId)).toBe(1);
  });

  it('T-64 a known key gives nothing to another organisation, version or person', async () => {
    const s = await scene(1);
    const other = await scene(1);
    const key = `gen_${randomUUID()}`;
    const a = await make(s, 'c', 'm', 'success', { key });
    const result = (u: TestUser, org: string, rec: string, k = key) =>
      svc<Record<string, string> | null>('generation_request_result', [org, u.userId, rec, k]);
    expect(await result(s.u, s.u.orgId, s.rec)).toEqual({
      outcome: 'duplicate',
      version_id: a.version_id,
      generation_job_id: a.generation_job_id,
    });
    const viewer = await createUser();
    await addMember(s.u.orgId, viewer.userId, 'viewer');
    const colleague = await createUser();
    await addMember(s.u.orgId, colleague.userId, 'editor');
    expect(await result(other.u, other.u.orgId, other.rec)).toBeNull();
    expect(await result(other.u, other.u.orgId, s.rec)).toBeNull();
    expect(await result(colleague, s.u.orgId, s.rec)).toBeNull();
    expect(await result(s.u, s.u.orgId, s.rec, 'gen_unknown')).toBeNull();
    expect(await errorOf(result(viewer, s.u.orgId, s.rec))).toMatch(/^FORBIDDEN/);
    expect(await errorOf(result(other.u, s.u.orgId, s.rec))).toMatch(/^FORBIDDEN/);
    await setGenerationEnabled(false);
    expect(await result(s.u, s.u.orgId, s.rec)).not.toBeNull(); // reads only
    await setGenerationEnabled(true);

    const id = new RegExp(`${a.version_id}|${a.generation_job_id}`);
    const crossed = await errorOf(ask(other, 'c', 'm', { key }));
    expect(crossed).toMatch(/^FORBIDDEN/);
    expect(crossed).not.toMatch(id);
    const b = await make(s, 'c2', 'm');
    const copyKey = `rr_${randomUUID()}`;
    const copy = (u: TestUser, org: string, version: string) =>
      svc<{ outcome: string }>('request_rerender', [org, u.userId, version, copyKey]);
    expect(await copy(s.u, s.u.orgId, a.version_id)).toMatchObject({ outcome: 'rerender' });
    expect(await copy(s.u, s.u.orgId, a.version_id)).toMatchObject({ outcome: 'duplicate' });
    const o = await make(other, 'c', 'm');
    const crossedCopy = await errorOf(copy(other.u, other.u.orgId, o.version_id));
    expect(crossedCopy).toMatch(/^FORBIDDEN/);
    expect(crossedCopy).not.toMatch(id);
    expect(await errorOf(copy(s.u, s.u.orgId, b.version_id))).toMatch(/^REQUEST_KEY_REUSED/);
    expect(await errorOf(copy(colleague, s.u.orgId, a.version_id))).toMatch(/^REQUEST_KEY_REUSED/);
  });

  it('a key from before the migration compares organisation, person and PIF only', async () => {
    const s = await scene(1);
    const sibling = await scene(0, s.u);
    const key = `gen_${randomUUID()}`;
    const a = await ask(s, 'c', 'm', { key });
    await asReplica([
      [`update public.generation_jobs set request_fingerprint = null where id = $1`, [a.generation_job_id]],
    ]);
    expect(await ask(s, 'changed', 'm', { key, token: 'x' })).toMatchObject({
      outcome: 'duplicate',
      version_id: a.version_id,
    });
    expect(await errorOf(ask(sibling, 'c', 'm', { key, token: 'x' }))).toMatch(/^REQUEST_KEY_REUSED/);
  });
});

describe('13.6 the kind of credit the customer reviewed', () => {
  const start = '2027-03-01T00:00:00Z';
  it('T-70 monthly reviewed, period over, purchased available: refused until it is reviewed again', async () => {
    await setClock('2027-03-31T23:59:00Z');
    const s = await scene(1);
    await subscribe(s.u.orgId, 'plan_monthly', start);
    const p = await preview(s, 'c', 'm');
    expect(p).toMatchObject({ credit_source: 'subscription', credit_required: true });
    await setClock('2027-04-01T00:01:00Z');
    await refused(s, 'CREDIT_SOURCE_CHANGED', () => ask(s, 'c', 'm', { token: p.token }));
    expect(await ask(s, 'c', 'm')).toMatchObject({ charged: true, credit_source: 'purchased' });
  });

  it('T-71, T-72 any other kind is refused; another monthly period is the same kind', async () => {
    await setClock('2027-03-31T23:59:00Z');
    const s = await scene(1);
    const p = await preview(s, 'c', 'm');
    expect(p.credit_source).toBe('purchased');
    const { subId, end } = await subscribe(s.u.orgId, 'plan_monthly', start);
    await refused(s, 'CREDIT_SOURCE_CHANGED', () => ask(s, 'c', 'm', { token: p.token }));
    const q = await preview(s, 'c', 'm');
    expect(q.credit_source).toBe('subscription');
    const next = '2027-05-01T00:00:00Z';
    await setClock('2027-04-01T00:01:00Z');
    await svc('sync_subscription', [s.u.orgId, subId, 'plan_monthly', 'active', start, end, next, false, null]);
    await svc('record_invoice_paid', [s.u.orgId, subId, `in_${randomUUID()}`, end, next, paymentJson(200)]);
    expect(await ask(s, 'c', 'm', { token: q.token })).toMatchObject({ charged: true, credit_source: 'subscription' });
  });

  it('an annual plan in its second month: the preview grants the allowance first, so it names the credit used', async () => {
    await setClock('2027-03-31T23:59:00Z');
    const s = await scene(1);
    await subscribe(s.u.orgId, 'plan_annual', start);
    await setClock('2027-04-01T00:01:00Z');
    const p = await preview(s, 'c', 'm');
    expect(p.credit_source).toBe('subscription');
    expect(await ask(s, 'c', 'm', { token: p.token })).toMatchObject({ charged: true, credit_source: 'subscription' });
  });

  it('T-74 the last credit used by another PIF; T-43 a review that named no credit', async () => {
    const s = await scene(1);
    const p = await preview(s, 'c', 'm');
    const other = await scene(0, s.u);
    const x = await ask(other, 'x', 'x');
    await refused(s, 'INSUFFICIENT_CREDITS', () => ask(s, 'c', 'm', { token: p.token }));
    const none = await preview(s, 'c', 'm');
    expect(none).toMatchObject({ credit_source: null, credit_required: true });
    expect(none.token).toMatch(/\.none$/);
    await runGeneration(x.generation_job_id, 'fatal');
    await refused(s, 'CONFIRMATION_REQUIRED', () => ask(s, 'c', 'm', { token: none.token, confirm: false }));
    await refused(s, 'CREDIT_SOURCE_CHANGED', () => ask(s, 'c', 'm', { token: none.token }));
  });

  it('T-73, T-76, T-131 next_credit_source names exactly the credit that hold_credit takes', async () => {
    const s = await scene(0);
    const c = await pool.connect();
    const seen = new Set<string>();
    try {
      await c.query('begin');
      const v = await insertVersion(c, s, { major: 1 });
      await c.query(`set local session_replication_role = replica`);
      const now = Date.now();
      const at = (h: number) => new Date(now + h * 3600_000).toISOString();
      // Without the lot triggers (replica mode) a reservation needs a lot id of its own.
      await c.query(`alter table public.credit_reservations alter column grant_id set default gen_random_uuid()`);
      // [granted, held, consumed, restricted, expires in hours] of a monthly credit; [free, expires] of a signup one.
      const monthly = [
        null,
        [1, 0, 0, 0, 5],
        [1, 1, 0, 0, 5],
        [1, 0, 1, 0, 5],
        [1, 0, 0, 1, 5],
        [1, 0, 0, 0, -1],
      ] as const;
      const signup = [null, [3, 0, 3], [3, 0, 8], [3, 3, 3], [3, 0, -1]] as const;
      for (const m of monthly)
        for (const g of signup)
          for (const purchased of [0, 1]) {
            await c.query('savepoint one');
            if (m)
              await c.query(
                `insert into public.subscription_allowances select * from jsonb_populate_record(
                   null::public.subscription_allowances, jsonb_build_object('id', gen_random_uuid(), 'organisation_id', $1::uuid,
                   'subscription_id', $2::uuid, 'period_index', 0, 'status', 'active', 'granted', $3::int, 'held', $4::int, 'consumed', $5::int,
                   'restricted', $6::int, 'expired', 0, 'period_start', $7::text, 'period_end', $8::text, 'expires_at', $8::text,
                   'created_at', now(), 'updated_at', now(), 'idempotency_key', gen_random_uuid()))`,
                [s.u.orgId, randomUUID(), m[0], m[1], m[2], m[3], at(-9), at(m[4])],
              );
            if (g)
              await c.query(
                `insert into public.signup_credit_grants (organisation_id, creator_user_id, granted, held, expires_at, granted_at)
                 select $1, $2, $3, $4, x, timezone('UTC', timezone('UTC', x) - interval '1 year')
                   from (select $5::timestamptz) t(x)`,
                [s.u.orgId, s.u.userId, g[0], g[1], at(g[2])],
              );
            await c.query(`update public.credit_balances set purchased_available = $2 where organisation_id = $1`, [
              s.u.orgId,
              purchased,
            ]);
            const { next } = (await c.query(`select app.next_credit_source($1)::text as next`, [s.u.orgId])).rows[0];
            const { taken } = (
              await c.query(
                `select (app.hold_credit($1, $2, $3, $4, now() + interval '1 hour')).source::text as taken`,
                [s.u.orgId, s.u.userId, v, `t_${randomUUID()}`],
              )
            ).rows[0];
            expect(next, JSON.stringify({ m, g, purchased })).toBe(taken);
            seen.add(String(taken));
            await c.query('rollback to savepoint one');
          }
      expect([...seen].sort()).toEqual(['null', 'purchased', 'signup', 'subscription']);
    } finally {
      await c.query('rollback');
      c.release();
    }
  });
});

describe('13.7 lifecycle, accounting and boundaries', () => {
  const lifecycle: [string, (s: Scene) => Promise<unknown>][] = [
    [
      'RECORD_ARCHIVED',
      (s) => sql(`update public.pif_records set lifecycle_status = 'archived' where id = $1`, [s.rec]),
    ],
    [
      'ORGANISATION_DELETED',
      (s) => sql(`update public.organisations set deleted_at = now() where id = $1`, [s.u.orgId]),
    ],
  ];
  it.each(lifecycle)('T-80 (C-1) %s: no new version and no new copy; the existing PDF stays', async (code, end) => {
    const s = await scene();
    const a = await make(s, 'c', 'm');
    await end(s);
    await markSupplied(s.u.orgId, s.rec);
    const { token } = await preview(s, 'c2', 'm');
    await refused(s, code, () => ask(s, 'c2', 'm', { token, skipCompleteness: true }));
    await refused(s, code, () => svc('request_rerender', [s.u.orgId, s.u.userId, a.version_id, `rr_${randomUUID()}`]));
    expect(
      await sql(`select status from public.pif_documents where pif_version_id = $1 and kind = 'generated_pif'`, [
        a.version_id,
      ]),
    ).toEqual([{ status: 'available' }]);
  });

  it('T-81 a PIF archived after acceptance still gets its PDF', async () => {
    const s = await scene(1);
    const a = await ask(s, 'c', 'm');
    await lifecycle[0][1](s);
    await runGeneration(a.generation_job_id);
    expect(await usedCredits(s.u.orgId)).toBe(1);
    await reconciled(s.u.orgId);
  });

  it('T-82 accepted jobs continue after generation is switched off, as before', async () => {
    const s = await scene();
    const queued = await ask(s, 'c', 'm');
    const t = await scene(0, s.u);
    const retrying = await ask(t, 'c', 'm');
    await runGeneration(retrying.generation_job_id, 'fail');
    await setGenerationEnabled(false);
    await refused(s, 'GENERATION_UNAVAILABLE', () => ask(s, 'c2', 'm'));
    await runGeneration(queued.generation_job_id);
    await runGeneration(retrying.generation_job_id);
    expect(await usedCredits(s.u.orgId)).toBe(2);
  });

  it('T-83 a refund while the credit is held behaves as before', async () => {
    const s = await scene(1);
    const pay = await one<{ id: string }>(`select id from public.payments where organisation_id = $1`, [s.u.orgId]);
    const a = await ask(s, 'c', 'm');
    await svc('refund_purchase', [pay.id, 1, 129, 'full refund', `t:${randomUUID()}`]);
    await runGeneration(a.generation_job_id, 'fatal');
    // Known release blocker, unchanged here: the returned credit is usable again.
    expect(await balance(s.u.orgId)).toMatchObject({ purchased_available: 1, purchased_held: 0 });
  });

  it('T-83 a dispute while the credit is held behaves as before', async () => {
    const s = await scene(1);
    const pi = `pi_${s.u.orgId}`;
    await sql(`update public.payments set stripe_payment_intent_id = $2 where organisation_id = $1`, [s.u.orgId, pi]);
    const a = await ask(s, 'c', 'm');
    await svc('record_dispute', [pi, null, `dp_${s.u.orgId}`, 'needs_response']);
    await runGeneration(a.generation_job_id);
    // Known release blocker, unchanged here: the held credit is used although its payment is disputed.
    expect(await usedCredits(s.u.orgId)).toBe(1);
    expect(await balance(s.u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 0 });
  });

  it('T-84 automatic retries use one credit; a final failure returns it', async () => {
    const s = await scene(1);
    const a = await ask(s, 'c', 'm');
    expect(await runGeneration(a.generation_job_id, 'fail')).toBe('retry_scheduled');
    await refused(s, 'GENERATION_IN_PROGRESS', () => ask(s, 'c2', 'm'));
    await runGeneration(a.generation_job_id);
    expect(await balance(s.u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 0 });
    const t = await scene(1);
    const b = await ask(t, 'c', 'm');
    for (let i = 0; i < 3; i++) await runGeneration(b.generation_job_id, 'fail');
    expect(await balance(t.u.orgId)).toMatchObject({ purchased_available: 1, purchased_held: 0 });
    await reconciled(s.u.orgId, t.u.orgId);
  });

  it('T-85 a paid attempt ended by recovery blocks the PIF until the sweep returned its credit', async () => {
    const s = await scene(1);
    const a = await ask(s, 'c', 'm');
    const job = await jobOf(a.generation_job_id);
    await expire(job);
    await setPayload(job, { generation_job_id: 'damaged' });
    await svc('reap_expired_leases', []);
    await refused(s, 'GENERATION_IN_PROGRESS', () => ask(s, 'c2', 'm'));
    expect(await attemptStatus(a.generation_job_id)).toBe('running'); // C-4 never closes one that holds a credit
    await sql(
      `update public.credit_reservations set expires_at = now() - interval '1 minute' where pif_version_id = $1`,
      [a.version_id],
    );
    await svc('sweep_expired_reservations', []);
    await make(s, 'c2', 'm');
    expect(await usedCredits(s.u.orgId)).toBe(1);
    await reconciled(s.u.orgId);
  });

  describe('T-85 free twin (C-4, Q5): an open free attempt whose job has ended', () => {
    /** claim_jobs ends a queued job with damaged data and leaves the free attempt open (Q5). */
    async function stranded() {
      const s = await scene();
      await make(s, 'c1', 'm');
      const a = await ask(s, 'c2', 'm');
      const job = await jobOf(a.generation_job_id);
      await setPayload(job, { generation_job_id: 'damaged' });
      await claimJob(job).catch(() => {});
      expect(await one(`select status::text, last_error_code from public.jobs where id = $1`, [job])).toEqual({
        status: 'dead',
        last_error_code: 'INVALID_PAYLOAD',
      });
      expect(await attemptStatus(a.generation_job_id)).toBe('queued');
      return { s, a, job };
    }
    it('T-143 is not joined but closed by the next request, which then continues normally', async () => {
      const { s, a } = await stranded();
      expect(await preview(s, 'c2', 'm')).toMatchObject({
        active_attempt: null,
        existing_version_id: a.version_id,
        failed_version_id: a.version_id,
      });
      const again = await make(s, 'c2', 'm');
      expect(again).toMatchObject({ outcome: 'free_minor_revision', version_id: a.version_id, charged: false });
      expect(
        await one(`select status::text, error_code from public.generation_jobs where id = $1`, [a.generation_job_id]),
      ).toEqual({ status: 'dead', error_code: 'RECOVERY_FAILED' });
      expect(
        await sql(
          `select target_id, metadata ->> 'generation_job_id' as attempt from public.audit_logs
            where organisation_id = $1 and action = 'pif.generation_attempt_closed'`,
          [s.u.orgId],
        ),
      ).toEqual([{ target_id: a.version_id, attempt: a.generation_job_id }]);
      await reconciled(s.u.orgId);
    });
    it('is not closed when its job is queued again while the request waits for that job', async () => {
      const { s, a, job } = await stranded();
      const { token } = await preview(s, 'c3', 'm');
      const { r } = await inTransaction(async (c) => {
        await c.query(
          `update public.jobs set status = 'queued', dead_at = null, completed_at = null, run_after = '2090-01-01',
                  payload = jsonb_build_object('generation_job_id', $2::uuid) where id = $1`,
          [job, a.generation_job_id],
        );
        const waiting = errorOf(ask(s, 'c3', 'm', { token, skipCompleteness: true }));
        await blocked(c);
        return { r: waiting };
      });
      expect(await r).toMatch(/^GENERATION_IN_PROGRESS/);
      expect(await attemptStatus(a.generation_job_id)).toBe('queued');
      await runGeneration(a.generation_job_id, 'fatal');
      await reconciled(s.u.orgId);
    });
    it('is closed for a paid request with other content too', async () => {
      const { s, a } = await stranded();
      expect(await make(s, 'c3', 'm3', 'success', { changes: changed })).toMatchObject({ charged: true });
      expect(await attemptStatus(a.generation_job_id)).toBe('dead');
      await reconciled(s.u.orgId);
    });
    it('a refused request leaves it as it was', async () => {
      const { s, a } = await stranded();
      const { token } = await preview(s, 'c2', 'm');
      await refused(s, 'CLASSIFICATION_CHANGED', () => ask(s, 'c2', 'm', { token: token.replace(/^./, 'x') }));
      expect(await attemptStatus(a.generation_job_id)).toBe('queued');
    });
    it.each(['queued', 'running', 'retry_scheduled'])(
      'is not closed while another %s job can still run it',
      async (st) => {
        const { s, a } = await stranded();
        const id = await svc<string>('enqueue_job', [
          'pif_generation',
          s.u.orgId,
          JSON.stringify({ generation_job_id: a.generation_job_id }),
          `second:${randomUUID()}`,
          '2090-01-01',
          3,
          45,
        ]);
        await sql(
          `update public.jobs set status = $2::public.job_status, lease_token = case when $2::text = 'running' then gen_random_uuid() end,
                locked_until = case when $2::text = 'running' then now() + interval '1 hour' end where id = $1`,
          [id, st],
        );
        await refused(s, 'GENERATION_IN_PROGRESS', () => ask(s, 'c3', 'm'));
        expect(await attemptStatus(a.generation_job_id)).toBe('queued');
        await sql(
          `update public.jobs set status = 'cancelled', lease_token = null, locked_until = null where id = $1`,
          [id],
        );
      },
    );
    it('is not closed while its own job is live, or without a job to prove that it ended', async () => {
      const s = await scene();
      await make(s, 'c1', 'm');
      const a = await ask(s, 'c2', 'm');
      await refused(s, 'GENERATION_IN_PROGRESS', () => ask(s, 'c3', 'm'));
      // Also when the data of the live job is damaged, so that nothing but the attempt itself names it.
      await setPayload(await jobOf(a.generation_job_id), { generation_job_id: 'damaged' });
      await refused(s, 'GENERATION_IN_PROGRESS', () => ask(s, 'c3', 'm'));
      await sql(`update public.generation_jobs set job_id = null where id = $1`, [a.generation_job_id]);
      await refused(s, 'GENERATION_IN_PROGRESS', () => ask(s, 'c3', 'm'));
      expect(await attemptStatus(a.generation_job_id)).toBe('queued');
    });
  });

  it('T-86 a rule broken at the end of the commit: no PDF, and the credit is returned after the failure', async () => {
    const s = await scene(1);
    const a = await ask(s, 'c', 'm');
    await asReplica([
      [
        `update public.pif_versions set charge_type = 'free_minor_revision', base_version_id = id where id = $1`,
        [a.version_id],
      ],
    ]);
    const j = await claimJob(await jobOf(a.generation_job_id));
    expect(
      await errorOf(
        svc('commit_generation', [a.generation_job_id, j.lease_token, `t/${randomUUID()}.pdf`, hash('p'), 10, '{}']),
      ),
    ).toMatch(/^CHARGE_INVARIANT/);
    expect(await sql(`select 1 from public.pif_documents where pif_version_id = $1`, [a.version_id])).toEqual([]);
    await svc('fail_job', [j.id, j.lease_token, 'COMMIT_FAILED', 'x', false]);
    expect(await balance(s.u.orgId)).toMatchObject({ purchased_available: 1, purchased_held: 0 });
    await reconciled(s.u.orgId);
  });

  it('T-87 a new copy runs beside a version attempt and uses no credit', async () => {
    const s = await scene(1);
    const a = await make(s, 'c', 'm');
    const b = await ask(s, 'c2', 'm');
    const r = await svc<{ generation_job_id: string }>('request_rerender', [
      s.u.orgId,
      s.u.userId,
      a.version_id,
      `rr_${randomUUID()}`,
    ]);
    await runGeneration(r.generation_job_id);
    await runGeneration(b.generation_job_id);
    expect(await usedCredits(s.u.orgId)).toBe(1);
    await reconciled(s.u.orgId);
  });

  it('T-88 PL001 still stops a request on real drift', async () => {
    const s = await scene();
    const { token } = await preview(s, 'c', 'm');
    const shift = (n: number) =>
      asReplica([
        [
          `update public.credit_balances set purchased_available = purchased_available + $2 where organisation_id = $1`,
          [s.u.orgId, n],
        ],
      ]);
    await shift(1);
    try {
      await expect(ask(s, 'c', 'm', { token })).rejects.toMatchObject({ code: 'PL001' });
    } finally {
      await shift(-1);
    }
    await make(s, 'c', 'm');
    await reconciled(s.u.orgId);
  });
});

it('the PIF or version of another organisation is not found, with a key that is new', async () => {
  const s = await scene(1);
  const a = await make(s, 'c', 'm');
  const stranger = await scene(1);
  const as: Scene = { ...stranger, rec: s.rec };
  const before = [await created(s.u.orgId), await created(stranger.u.orgId), await balance(stranger.u.orgId)];
  expect(await errorOf(preview(as, 'c', 'm'))).toMatch(/^NOT_FOUND: PIF record/);
  expect(await errorOf(ask(as, 'c', 'm', { token: 'x.purchased', skipCompleteness: true }))).toMatch(
    /^NOT_FOUND: PIF record/,
  );
  expect(
    await errorOf(svc('request_rerender', [stranger.u.orgId, stranger.u.userId, a.version_id, `rr_${randomUUID()}`])),
  ).toMatch(/^NOT_FOUND: generated PIF version/);
  expect([await created(s.u.orgId), await created(stranger.u.orgId), await balance(stranger.u.orgId)]).toEqual(before);
});

it('the preview keeps working with empty hashes (it only asks whether generation is switched on)', async () => {
  const s = await scene(0);
  expect(await svc('preview_generation', [s.u.orgId, s.u.userId, s.rec, '', '', '[]'])).toMatchObject({
    generation_available: true,
  });
});

it('T-14 (database part) the failed version with the most recent attempt is reported, not the highest number', async () => {
  const s = await scene();
  await make(s, 'c1', 'm1');
  const second = await make(s, 'c2', 'm2', 'fatal', { changes: changed });
  const correction = await make(s, 'c2', 'm2', 'fatal', { changes: declared() });
  expect(await label(correction.version_id)).toBe('1.1');
  expect(await preview(s, 'c2', 'm2', changed)).toMatchObject({
    existing_version_id: second.version_id,
    failed_version_id: correction.version_id,
  });
});
