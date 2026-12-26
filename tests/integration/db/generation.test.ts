/**
 * PIF generation charging (ADR 0003/0004), reservations, failures, retries, the job queue and
 * concurrency. Content and material "hashes" here stand in for the materiality module output.
 */
import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  adminImpl,
  attachDeclaredCpsr,
  markSupplied,
  balance,
  buyPack,
  claimJob,
  createPifRecord,
  createUser,
  errorOf,
  hash,
  makePlatformAdmin,
  one,
  pool,
  preview,
  requestGen,
  runGeneration,
  setClock,
  sql,
  svc,
  type ChangeItem,
  type TestUser,
  setGenerationEnabled,
} from './helpers';

afterEach(() => setClock(null));
// These suites exercise the generation mechanics, so they switch generation on for their run.
beforeAll(() => setGenerationEnabled(true));
afterAll(async () => {
  await setGenerationEnabled(false);
  await pool.end();
});

const ledgerTypes = async (orgId: string) =>
  (
    await sql<{ type: string }>(
      `select type from public.credit_transactions where organisation_id = $1 order by created_at, id`,
      [orgId],
    )
  ).map((r) => r.type);

async function generated(u: TestUser, recordId: string, content: string, material: string, changes: ChangeItem[] = []) {
  const r = await requestGen(u, recordId, content, material, { changes });
  if (r.generation_job_id) await runGeneration(r.generation_job_id as string);
  return r;
}

describe('charging decision', () => {
  it('first generation needs explicit confirmation and one credit', async () => {
    const u = await createUser();
    await buyPack(u.orgId, 'credits_5', 645);
    const { recordId } = await createPifRecord(u.orgId);
    const p = await preview(u, recordId, 'c1', 'm1');
    expect(p).toMatchObject({ outcome: 'credit', credit_required: true });
    expect(await errorOf(requestGen(u, recordId, 'c1', 'm1', { confirm: false, token: p.token }))).toMatch(
      /CONFIRMATION_REQUIRED/,
    );
    // The refused request left nothing behind.
    expect((await sql(`select 1 from public.pif_versions where pif_record_id = $1`, [recordId])).length).toBe(0);
    expect((await balance(u.orgId)).purchased_available).toBe(5);
    const r = await requestGen(u, recordId, 'c1', 'm1', { token: p.token });
    expect(r).toMatchObject({ outcome: 'credit', charged: true });
    // Reserved, not yet consumed.
    expect(await balance(u.orgId)).toMatchObject({ purchased_available: 4, purchased_held: 1 });
    await runGeneration(r.generation_job_id as string);
    expect(await balance(u.orgId)).toMatchObject({ purchased_available: 4, purchased_held: 0 });
    expect(await ledgerTypes(u.orgId)).toEqual(['purchase_allocation', 'reservation', 'pif_generation']);
    const v = await one(
      `select major_no, minor_no, charge_type, generated_at is not null as gen from public.pif_versions where id = $1`,
      [r.version_id],
    );
    expect(v).toEqual({ major_no: 1, minor_no: 0, charge_type: 'credit', gen: true });
  });

  it('without credits: INSUFFICIENT_CREDITS and no version is created', async () => {
    const u = await createUser();
    const { recordId } = await createPifRecord(u.orgId);
    expect(await errorOf(requestGen(u, recordId, 'c', 'm'))).toMatch(/INSUFFICIENT_CREDITS/);
    expect((await sql(`select 1 from public.pif_versions where pif_record_id = $1`, [recordId])).length).toBe(0);
  });

  it('a stale preview token is refused with CLASSIFICATION_CHANGED', async () => {
    const u = await createUser();
    await buyPack(u.orgId, 'credits_5', 645);
    const { recordId } = await createPifRecord(u.orgId);
    const p = await preview(u, recordId, 'c1', 'm1');
    // The record changes between preview and confirmation.
    expect(await errorOf(requestGen(u, recordId, 'c1-edited', 'm1-edited', { token: p.token }))).toMatch(
      /CLASSIFICATION_CHANGED/,
    );
  });

  it('identical regeneration, minor revisions and reverting are free; material changes cost 1', async () => {
    const u = await createUser();
    await buyPack(u.orgId, 'credits_5', 645);
    const { recordId } = await createPifRecord(u.orgId);
    await generated(u, recordId, 'c1', 'm1'); // v1.0, 1 credit
    expect((await balance(u.orgId)).purchased_available).toBe(4);

    const same = await requestGen(u, recordId, 'c1', 'm1');
    expect(same).toMatchObject({ outcome: 'identical', charged: false });

    const minor = await generated(u, recordId, 'c1-typo-in-description', 'm1');
    expect(minor).toMatchObject({ outcome: 'free_minor_revision', charged: false });

    const major = await generated(u, recordId, 'c2', 'm2', [
      { field: 'ingredients[3].concentration', area: 'formulation', classification: 'material_change' },
    ]);
    expect(major).toMatchObject({ outcome: 'credit', charged: true });
    expect((await balance(u.orgId)).purchased_available).toBe(3);

    // Reverting material data to the state already paid for (v1) is free.
    const revert = await generated(u, recordId, 'c1-reverted', 'm1');
    expect(revert).toMatchObject({ outcome: 'free_minor_revision', charged: false });
    expect((await balance(u.orgId)).purchased_available).toBe(3);

    const versions = await sql(
      `select major_no || '.' || minor_no as v, charge_type from public.pif_versions where pif_record_id = $1 order by created_at`,
      [recordId],
    );
    expect(versions).toEqual([
      { v: '1.0', charge_type: 'credit' },
      { v: '1.1', charge_type: 'free_minor_revision' },
      { v: '2.0', charge_type: 'credit' },
      { v: '2.1', charge_type: 'free_minor_revision' },
    ]);
    // Exactly two credits consumed in the ledger.
    const consumed = await sql(
      `select count(*)::int as n from public.credit_transactions where organisation_id = $1 and type = 'pif_generation'`,
      [u.orgId],
    );
    expect(consumed[0].n).toBe(2);
  });

  it('corrections (automatic spelling or declared with a reason) are free; weak declarations are not', async () => {
    const u = await createUser();
    await buyPack(u.orgId, 'credits_5', 645);
    const { recordId } = await createPifRecord(u.orgId);
    await generated(u, recordId, 'c1', 'm1');

    const spelling = await generated(u, recordId, 'c1b', 'm1b', [
      { field: 'product.name', area: 'product', classification: 'auto_spelling_correction' },
    ]);
    expect(spelling).toMatchObject({ outcome: 'free_correction', charged: false });

    const shortReason = await preview(u, recordId, 'c1c', 'm1c', [
      { field: 'rp.name', area: 'responsible_person', classification: 'declared_correction', reason: 'typo' },
    ]);
    expect(shortReason.outcome).toBe('credit');

    const formulaUnconfirmed = await preview(u, recordId, 'c1c', 'm1c', [
      {
        field: 'ingredients[0].inci',
        area: 'formulation',
        classification: 'declared_correction',
        reason: 'INCI name was mistyped on entry',
      },
    ]);
    expect(formulaUnconfirmed.outcome).toBe('credit');

    const declared = await generated(u, recordId, 'c1c', 'm1c', [
      {
        field: 'rp.name',
        area: 'responsible_person',
        classification: 'declared_correction',
        reason: 'Company name was misspelt when typed in',
      },
    ]);
    expect(declared).toMatchObject({ outcome: 'free_correction', charged: false });

    // The corrected material state is now covered: returning to it later is a free minor revision.
    await generated(u, recordId, 'c3', 'm3', [
      { field: 'product.name', area: 'product', classification: 'material_change' },
    ]);
    const back = await preview(u, recordId, 'c1c-again', 'm1c');
    expect(back.outcome).toBe('free_minor_revision');
    expect((await balance(u.orgId)).purchased_available).toBe(3);
    const stored = await one<{ material_changes: ChangeItem[] }>(
      `select material_changes from public.pif_versions where id = $1`,
      [declared.version_id],
    );
    expect(stored.material_changes[0]).toMatchObject({
      classification: 'declared_correction',
      reason: 'Company name was misspelt when typed in',
    });
  });

  it('a declared formulation correction resets the CPSR declaration', async () => {
    const u = await createUser();
    await buyPack(u.orgId, 'credits_1', 129);
    const { recordId } = await createPifRecord(u.orgId);
    await generated(u, recordId, 'c1', 'm1');
    await pool.query(
      `update public.pif_records set cpsr_status = 'uploaded_declared_signed', documentation_status = 'documentation_supplied' where id = $1`,
      [recordId],
    );
    await generated(u, recordId, 'c2', 'm2', [
      {
        field: 'ingredients[0].concentration',
        area: 'formulation',
        classification: 'declared_correction',
        reason: 'Decimal point entered in the wrong place',
        confirmed: true,
      },
    ]);
    const r = await one(`select cpsr_status, documentation_status from public.pif_records where id = $1`, [recordId]);
    expect(r).toEqual({ cpsr_status: 'uploaded_pending_declaration', documentation_status: 'incomplete' });
  });

  it('frequent declared corrections are flagged for review, never charged', async () => {
    const u = await createUser();
    await buyPack(u.orgId, 'credits_1', 129);
    const { recordId } = await createPifRecord(u.orgId);
    await generated(u, recordId, 'c0', 'm0');
    for (let i = 1; i <= 4; i++) {
      await generated(u, recordId, `c${i}`, `m${i}`, [
        {
          field: 'rp.address',
          area: 'responsible_person',
          classification: 'declared_correction',
          reason: `Address typo number ${i} fixed`,
        },
      ]);
    }
    expect((await balance(u.orgId)).purchased_available).toBe(0);
    const flags = await sql(
      `select 1 from public.audit_logs where organisation_id = $1 and action = 'credit.correction_review_flag'`,
      [u.orgId],
    );
    expect(flags.length).toBe(1);
  });

  it('free generations are rate limited per record per day', async () => {
    const u = await createUser();
    await buyPack(u.orgId, 'credits_1', 129);
    const { recordId } = await createPifRecord(u.orgId);
    await generated(u, recordId, 'c0', 'm0');
    // One version at a time per PIF (migration 3930), so each is generated before the next is requested.
    for (let i = 1; i <= 10; i++) await generated(u, recordId, `c0-${i}`, 'm0');
    expect(await errorOf(requestGen(u, recordId, 'c0-11', 'm0'))).toMatch(/RATE_LIMITED/);
  });

  it('re-rendering a generated version is free and adds a rendition', async () => {
    const u = await createUser();
    await buyPack(u.orgId, 'credits_1', 129);
    const { recordId } = await createPifRecord(u.orgId);
    const r = await generated(u, recordId, 'c1', 'm1');
    const rr = await svc<{ generation_job_id: string; charged: boolean }>('request_rerender', [
      u.orgId,
      u.userId,
      r.version_id,
      'rr_' + recordId,
    ]);
    expect(rr.charged).toBe(false);
    await runGeneration(rr.generation_job_id);
    const docs = await sql(
      `select rendition_no from public.pif_documents where pif_version_id = $1 order by rendition_no`,
      [r.version_id],
    );
    expect(docs).toEqual([{ rendition_no: 1 }, { rendition_no: 2 }]);
    expect((await balance(u.orgId)).purchased_available).toBe(0);
  });

  it('viewers cannot request generation', async () => {
    const owner = await createUser();
    const viewer = await createUser();
    await pool.query(
      `insert into public.organisation_members (organisation_id, user_id, role) values ($1, $2, 'viewer')`,
      [owner.orgId, viewer.userId],
    );
    const { recordId } = await createPifRecord(owner.orgId);
    expect(
      await errorOf(svc('preview_generation', [owner.orgId, viewer.userId, recordId, hash('a'), hash('b'), '[]'])),
    ).toMatch(/FORBIDDEN/);
  });
});

describe('failures and retries', () => {
  it('a transient failure keeps the reservation; the retry succeeds and charges once', async () => {
    const u = await createUser();
    await buyPack(u.orgId, 'credits_1', 129);
    const { recordId } = await createPifRecord(u.orgId);
    const r = await requestGen(u, recordId, 'c', 'm');
    expect(await runGeneration(r.generation_job_id as string, 'fail')).toBe('retry_scheduled');
    expect(await balance(u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 1 });
    await runGeneration(r.generation_job_id as string, 'success');
    expect(await balance(u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 0 });
    expect(await ledgerTypes(u.orgId)).toEqual(['purchase_allocation', 'reservation', 'pif_generation']);
  });

  it('a dead job restores the credit, and the retry of the same content is never charged twice', async () => {
    const u = await createUser();
    await buyPack(u.orgId, 'credits_1', 129);
    const { recordId } = await createPifRecord(u.orgId);
    const r = await requestGen(u, recordId, 'c', 'm');
    for (let i = 0; i < 3; i++) await runGeneration(r.generation_job_id as string, 'fail');
    const g = await one(`select status from public.generation_jobs where id = $1`, [r.generation_job_id]);
    expect(g.status).toBe('dead');
    expect(await balance(u.orgId)).toMatchObject({ purchased_available: 1, purchased_held: 0 });

    // The customer tries again: same content, same version, one credit in total.
    const again = await requestGen(u, recordId, 'c', 'm');
    expect(again).toMatchObject({ outcome: 'credit', version_id: r.version_id, charged: true });
    await runGeneration(again.generation_job_id as string);
    expect(await balance(u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 0 });
    const consumed = await sql(
      `select count(*)::int as n from public.credit_transactions where organisation_id = $1 and type = 'pif_generation'`,
      [u.orgId],
    );
    expect(consumed[0].n).toBe(1);
  });

  it('a non-retryable failure goes straight to dead and releases the credit', async () => {
    const u = await createUser();
    await buyPack(u.orgId, 'credits_1', 129);
    const { recordId } = await createPifRecord(u.orgId);
    const r = await requestGen(u, recordId, 'c', 'm');
    expect(await runGeneration(r.generation_job_id as string, 'fatal')).toBe('dead');
    expect((await balance(u.orgId)).purchased_available).toBe(1);
  });

  it('a subscription credit released after its period ended expires instead of returning', async () => {
    const u = await createUser();
    const anchor = '2027-04-01T00:00:00Z';
    await setClock('2027-04-30T23:50:00Z');
    const { subscribe } = await import('./helpers');
    await subscribe(u.orgId, 'plan_monthly', anchor);
    const { recordId } = await createPifRecord(u.orgId);
    const r = await requestGen(u, recordId, 'c', 'm');
    expect(r.credit_source).toBe('subscription');
    await setClock('2027-05-01T00:10:00Z'); // the period ended while the credit was held
    await runGeneration(r.generation_job_id as string, 'fatal');
    expect((await balance(u.orgId)).allowance_available).toBe(0);
    const a = await one(
      `select granted, consumed, held, expired from public.subscription_allowances where organisation_id = $1`,
      [u.orgId],
    );
    expect(a).toEqual({ granted: 5, consumed: 0, held: 0, expired: 5 });
    expect((await sql(`select * from public.reconcile_balances($1)`, [u.orgId])).length).toBe(0);
  });

  it('a commit with a stale lease is rejected and does not consume', async () => {
    const u = await createUser();
    await buyPack(u.orgId, 'credits_1', 129);
    const { recordId } = await createPifRecord(u.orgId);
    const r = await requestGen(u, recordId, 'c', 'm');
    const g = await one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [
      r.generation_job_id,
    ]);
    const first = await claimJob(g.job_id);
    // The lease expires, the reaper reschedules, another worker claims it.
    await pool.query(`update public.jobs set locked_until = now() - interval '1 minute' where id = $1`, [g.job_id]);
    expect(await svc<number>('reap_expired_leases', [])).toBeGreaterThanOrEqual(1);
    const second = await claimJob(g.job_id);
    expect(
      await errorOf(
        svc('commit_generation', [r.generation_job_id, first.lease_token, `x/${randomUUID()}.pdf`, hash('1'), 10]),
      ),
    ).toMatch(/STALE_LEASE/);
    expect(await svc<string | null>('fail_job', [g.job_id, first.lease_token, 'X', 'late', true])).toBeNull();
    await svc('commit_generation', [r.generation_job_id, second.lease_token, `x/${randomUUID()}.pdf`, hash('2'), 10]);
    expect(await balance(u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 0 });
  });

  it('expired reservations without a live job are swept back', async () => {
    const u = await createUser();
    await buyPack(u.orgId, 'credits_1', 129);
    const { recordId } = await createPifRecord(u.orgId);
    const r = await requestGen(u, recordId, 'c', 'm');
    // Simulate a job lost outside the queue (cancelled row) with an expired reservation.
    await pool.query(
      `update public.jobs set status = 'cancelled' where id = (select job_id from public.generation_jobs where id = $1)`,
      [r.generation_job_id],
    );
    await pool.query(
      `update public.credit_reservations set expires_at = now() - interval '1 minute' where pif_version_id = $1`,
      [r.version_id],
    );
    expect(await svc<number>('sweep_expired_reservations', [])).toBeGreaterThanOrEqual(1);
    expect((await balance(u.orgId)).purchased_available).toBe(1);
  });

  it('admins cannot requeue a dead generation with a new credit (INV-6); they can cancel queued ones, with a reason', async () => {
    const u = await createUser();
    const admin = await createUser();
    await makePlatformAdmin(admin.userId);
    await buyPack(u.orgId, 'credits_1', 129);
    const { recordId } = await createPifRecord(u.orgId);
    const r = await requestGen(u, recordId, 'c', 'm');
    await runGeneration(r.generation_job_id as string, 'fatal');
    const g = await one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [
      r.generation_job_id,
    ]);
    expect(await errorOf(adminImpl('requeue_job', [g.job_id, u.userId, 'please']))).toMatch(/FORBIDDEN/);
    // The credit was returned. A new one needs a new confirmation by the customer: nothing is reserved or changed.
    expect(await errorOf(adminImpl('requeue_job', [g.job_id, admin.userId, 'renderer fixed']))).toMatch(
      /ATTEMPT_IDENTITY/,
    );
    expect(await balance(u.orgId)).toMatchObject({ purchased_available: 1, purchased_held: 0 });
    expect(
      (await one(`select status::text from public.generation_jobs where id = $1`, [r.generation_job_id])).status,
    ).toBe('dead');
    // The customer tries again and confirms; staff can still cancel that attempt.
    const again = await requestGen(u, recordId, 'c', 'm');
    const next = await one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [
      again.generation_job_id,
    ]);
    expect(await balance(u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 1 });
    expect(await adminImpl('cancel_job', [next.job_id, admin.userId, 'customer asked to stop'])).toBe(true);
    expect(await balance(u.orgId)).toMatchObject({ purchased_available: 1, purchased_held: 0 });
    const audits = await sql(`select action from public.audit_logs where target_id = any ($1) order by created_at`, [
      [g.job_id, next.job_id],
    ]);
    expect(audits.map((a) => a.action)).toEqual(['job.cancelled']);
  });
});

describe('concurrency', () => {
  it('20 concurrent generation requests with 1 credit: exactly one reserves', async () => {
    const u = await createUser();
    await buyPack(u.orgId, 'credits_1', 129);
    const records = await Promise.all(Array.from({ length: 20 }, () => createPifRecord(u.orgId)));
    const tokens = await Promise.all(records.map((r, i) => preview(u, r.recordId, `c${i}`, `m${i}`)));
    const results = await Promise.allSettled(
      records.map((r, i) => requestGen(u, r.recordId, `c${i}`, `m${i}`, { token: tokens[i].token })),
    );
    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(ok.length).toBe(1);
    expect(failed.every((f) => /INSUFFICIENT_CREDITS/.test(String(f.reason)))).toBe(true);
    expect(await balance(u.orgId)).toMatchObject({ purchased_available: 0, purchased_held: 1 });
  });

  it('the same request submitted 10 times creates one generation and one reservation', async () => {
    const u = await createUser();
    await buyPack(u.orgId, 'credits_5', 645);
    const { recordId } = await createPifRecord(u.orgId);
    // Prepare the record once (CPSR and completeness), so the ten requests are truly identical.
    await attachDeclaredCpsr(u.orgId, recordId);
    await markSupplied(u.orgId, recordId);
    const p = await preview(u, recordId, 'c', 'm');
    const key = 'gen_same_' + randomUUID();
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        requestGen(u, recordId, 'c', 'm', { token: p.token, key, skipCompleteness: true }),
      ),
    );
    // All succeed or report the duplicate; at most one reservation exists.
    const res = await sql(`select count(*)::int as n from public.credit_reservations where organisation_id = $1`, [
      u.orgId,
    ]);
    expect(res[0].n).toBe(1);
    expect(results.filter((r) => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
    expect((await balance(u.orgId)).purchased_available).toBe(4);
  });

  it('concurrent workers never claim the same job twice', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 10; i++) {
      ids.push(await svc<string>('enqueue_job', ['noop', null, '{}', 'noop_' + randomUUID(), '2000-01-01', 3, 45]));
    }
    const claims = await Promise.all(
      Array.from({ length: 8 }, (_, w) =>
        sql<{ id: string }>(`select id from public.claim_jobs($1, 3, array['noop'])`, [`w${w}`]),
      ),
    );
    const claimed = claims
      .flat()
      .map((r) => r.id)
      .filter((id) => ids.includes(id));
    expect(new Set(claimed).size).toBe(claimed.length);
    expect(claimed.length).toBe(10);
  });

  it('enqueue is idempotent by key', async () => {
    const key = 'noop_' + randomUUID();
    const a = await svc<string>('enqueue_job', ['noop', null, '{}', key, null, 3, 45]);
    const b = await svc<string>('enqueue_job', ['noop', null, '{}', key, null, 3, 45]);
    expect(a).toBe(b);
  });

  it('retries back off exponentially and end as dead', async () => {
    const id = await svc<string>('enqueue_job', ['noop', null, '{}', 'noop_' + randomUUID(), '2000-01-01', 2, 45]);
    const j1 = await claimJob(id);
    expect(await svc('fail_job', [id, j1.lease_token, 'E', 'x', true])).toBe('retry_scheduled');
    const after = await one<{ delay: number }>(
      `select extract(epoch from run_after - app.now())::int as delay from public.jobs where id = $1`,
      [id],
    );
    expect(after.delay).toBeGreaterThanOrEqual(14);
    const j2 = await claimJob(id);
    expect(await svc('fail_job', [id, j2.lease_token, 'E', 'x', true])).toBe('dead');
  });
});
