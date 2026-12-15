/**
 * Milestone 5, database side: server-side generation eligibility (nothing created or charged when
 * refused), the CPSR declaration reset fix, and PIF export packages (idempotency, roles, rate
 * limit, lease checks, failure on a dead job, organisation isolation). Local stack only.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addMember,
  asUser,
  attachDeclaredCpsr,
  balance,
  buyPack,
  claimJob,
  createPifRecord,
  createUser,
  currentCpsrId,
  errorOf,
  markSupplied,
  one,
  pool,
  requestGen,
  runGeneration,
  setGenerationEnabled,
  snapshotFor,
  sql,
  svc,
  type TestUser,
} from './helpers';

let U: TestUser;
beforeAll(async () => {
  await setGenerationEnabled(true);
  U = await createUser('M5 eligibility (fictional)');
  await buyPack(U.orgId, 'credits_25', 3225);
});
afterAll(async () => {
  await setGenerationEnabled(false);
  await pool.end();
});

async function eligibleRecord() {
  const { recordId } = await createPifRecord(U.orgId);
  const cpsr = await attachDeclaredCpsr(U.orgId, recordId);
  await markSupplied(U.orgId, recordId);
  return { recordId, cpsr };
}

async function nothingCreated(recordId: string, before: Awaited<ReturnType<typeof balance>>) {
  expect(await sql(`select 1 from public.pif_versions where pif_record_id = $1`, [recordId])).toHaveLength(0);
  expect(await balance(U.orgId)).toEqual(before);
}

describe('generation eligibility (server-side, nothing created or charged when refused)', () => {
  it('an eligible record generates and reserves one credit', async () => {
    const { recordId } = await eligibleRecord();
    const r = await requestGen(U, recordId, 'c-ok', 'm-ok', { skipCompleteness: true });
    expect(r).toMatchObject({ outcome: 'credit', charged: true });
  });

  it('refuses when documentation is incomplete', async () => {
    const { recordId } = await createPifRecord(U.orgId);
    await attachDeclaredCpsr(U.orgId, recordId);
    await markSupplied(U.orgId, recordId, false);
    const before = await balance(U.orgId);
    expect(await errorOf(requestGen(U, recordId, 'c1', 'm1', { skipCompleteness: true }))).toMatch(
      /^NOT_ELIGIBLE: documentation_incomplete/,
    );
    await nothingCreated(recordId, before);
  });

  it('refuses when the record changed after the last completeness check', async () => {
    const { recordId } = await eligibleRecord();
    await pool.query(
      `update public.pif_sections set data = '{"name":"Changed"}' where pif_record_id = $1 and step = 1`,
      [recordId],
    );
    const before = await balance(U.orgId);
    expect(await errorOf(requestGen(U, recordId, 'c2', 'm2', { skipCompleteness: true }))).toMatch(
      /^NOT_ELIGIBLE: stale_completeness/,
    );
    await nothingCreated(recordId, before);
  });

  it('refuses without a professional CPSR (never generated as a final PIF)', async () => {
    const { recordId } = await createPifRecord(U.orgId);
    await markSupplied(U.orgId, recordId, true);
    const r = await one(`select documentation_status, cpsr_status from public.pif_records where id = $1`, [recordId]);
    // Without a declared CPSR the record can never be "documentation supplied".
    expect(r).toEqual({ documentation_status: 'incomplete', cpsr_status: 'missing' });
    const before = await balance(U.orgId);
    expect(await errorOf(requestGen(U, recordId, 'c3', 'm3', { withoutCpsr: true, skipCompleteness: true }))).toMatch(
      /^NOT_ELIGIBLE: documentation_incomplete/,
    );
    await nothingCreated(recordId, before);
  });

  it('refuses when the declared CPSR is not included in the version', async () => {
    const { recordId } = await eligibleRecord();
    const before = await balance(U.orgId);
    expect(await errorOf(requestGen(U, recordId, 'c4', 'm4', { withoutCpsr: true, skipCompleteness: true }))).toMatch(
      /^NOT_ELIGIBLE: cpsr_not_included/,
    );
    await nothingCreated(recordId, before);
  });

  it('refuses a snapshot for another market or with a different document list', async () => {
    const { recordId, cpsr } = await eligibleRecord();
    const before = await balance(U.orgId);
    const wrongMarket = { ...(await snapshotFor(recordId, {}, [cpsr])), market: 'EU' };
    expect(
      await errorOf(requestGen(U, recordId, 'c5', 'm5', { snapshot: wrongMarket, skipCompleteness: true })),
    ).toMatch(/^NOT_ELIGIBLE: snapshot_mismatch/);
    const noDocs = await snapshotFor(recordId, {}, []);
    expect(await errorOf(requestGen(U, recordId, 'c6', 'm6', { snapshot: noDocs, skipCompleteness: true }))).toMatch(
      /^NOT_ELIGIBLE: snapshot_mismatch/,
    );
    await nothingCreated(recordId, before);
  });

  it("refuses another organisation's document", async () => {
    const other = await createUser('Other (fictional)');
    const { recordId: otherRecord } = await createPifRecord(other.orgId);
    const foreign = await attachDeclaredCpsr(other.orgId, otherRecord);
    const { recordId } = await eligibleRecord();
    const before = await balance(U.orgId);
    expect(await errorOf(requestGen(U, recordId, 'c7', 'm7', { docs: [foreign], skipCompleteness: true }))).toMatch(
      /^INVALID_DOCUMENTS/,
    );
    await nothingCreated(recordId, before);
  });

  it('a viewer cannot generate', async () => {
    const viewer = await createUser('Viewer (fictional)');
    await addMember(U.orgId, viewer.userId, 'viewer');
    const { recordId } = await eligibleRecord();
    expect(
      await errorOf(requestGen({ ...U, userId: viewer.userId }, recordId, 'c8', 'm8', { skipCompleteness: true })),
    ).toMatch(/^FORBIDDEN/);
  });
});

describe('CPSR declaration reset (fix)', () => {
  it('resetting the record also clears the document declaration, which can then be confirmed again', async () => {
    const { recordId, cpsr } = await eligibleRecord();
    await pool.query(
      `update public.pif_records set cpsr_status = 'uploaded_pending_declaration', documentation_status = 'incomplete' where id = $1`,
      [recordId],
    );
    expect(await one(`select cpsr_signed_declaration from public.pif_documents where id = $1`, [cpsr])).toEqual({
      cpsr_signed_declaration: false,
    });
    expect(
      await sql(`select 1 from public.audit_logs where action = 'cpsr.declaration_reset' and target_id = $1`, [cpsr]),
    ).toHaveLength(1);
    await svc('declare_cpsr', [U.orgId, U.userId, cpsr, 'Dr B. Assessor (fictional)', true]);
    expect((await one(`select cpsr_status from public.pif_records where id = $1`, [recordId])).cpsr_status).toBe(
      'uploaded_declared_signed',
    );
    expect(await currentCpsrId(recordId)).toBe(cpsr);
  });
});

describe('PIF export packages', () => {
  async function generated() {
    const { recordId } = await eligibleRecord();
    const r = await requestGen(U, recordId, `c-${randomUUID()}`, `m-${randomUUID()}`, { skipCompleteness: true });
    const docId = await runGeneration(r.generation_job_id as string);
    return { recordId, versionId: r.version_id as string, docId };
  }

  it('is idempotent while queued and records who asked', async () => {
    const { docId } = await generated();
    const a = await svc<{ export_id: string; existing: boolean }>('request_pif_export', [U.orgId, U.userId, docId]);
    const b = await svc<{ export_id: string; existing: boolean }>('request_pif_export', [U.orgId, U.userId, docId]);
    expect(a.existing).toBe(false);
    expect(b).toMatchObject({ export_id: a.export_id, existing: true });
    const e = await one(`select status, requested_by from public.pif_exports where id = $1`, [a.export_id]);
    expect(e).toEqual({ status: 'queued', requested_by: U.userId });
    const job = await one(
      `select kind, timeout_seconds from public.jobs j join public.pif_exports e on e.job_id = j.id where e.id = $1`,
      [a.export_id],
    );
    expect(job).toEqual({ kind: 'pif_export', timeout_seconds: 45 });
  });

  it('a viewer may export; an outsider and a non-PIF document may not', async () => {
    const { docId } = await generated();
    const viewer = await createUser('Viewer 2 (fictional)');
    await addMember(U.orgId, viewer.userId, 'viewer');
    expect((await svc<{ status: string }>('request_pif_export', [U.orgId, viewer.userId, docId])).status).toBe(
      'queued',
    );
    const outsider = await createUser('Outsider (fictional)');
    expect(await errorOf(svc('request_pif_export', [U.orgId, outsider.userId, docId]))).toMatch(/^FORBIDDEN/);
    expect(await errorOf(svc('request_pif_export', [outsider.orgId, outsider.userId, docId]))).toMatch(/^NOT_FOUND/);
    const { recordId } = await createPifRecord(U.orgId);
    const cpsr = await attachDeclaredCpsr(U.orgId, recordId);
    expect(await errorOf(svc('request_pif_export', [U.orgId, U.userId, cpsr]))).toMatch(/^NOT_FOUND/);
  });

  it('is rate limited per organisation', async () => {
    const limited = await createUser('Rate limit (fictional)');
    const saved = U;
    U = limited;
    await buyPack(U.orgId, 'credits_5', 645);
    const a = await generated();
    const b = await generated();
    U = saved;
    await svc('request_pif_export', [limited.orgId, limited.userId, a.docId, 1]);
    expect(await errorOf(svc('request_pif_export', [limited.orgId, limited.userId, b.docId, 1]))).toMatch(
      /^RATE_LIMITED/,
    );
  });

  it('only the worker holding the lease can record the package; a dead job marks the export failed', async () => {
    const { docId } = await generated();
    const r = await svc<{ export_id: string }>('request_pif_export', [U.orgId, U.userId, docId]);
    const e = await one<{ job_id: string }>(`select job_id from public.pif_exports where id = $1`, [r.export_id]);
    const job = await claimJob(e.job_id);
    expect(
      await errorOf(
        svc('record_pif_export', [r.export_id, randomUUID(), 'x/package.zip', 'a'.repeat(64), 10, 3, 'b'.repeat(64)]),
      ),
    ).toMatch(/^STALE_LEASE/);
    await svc('fail_job', [job.id, job.lease_token, 'INTEGRITY_FAILED', 'test', false]);
    expect(await one(`select status, error_code from public.pif_exports where id = $1`, [r.export_id])).toEqual({
      status: 'failed',
      error_code: 'INTEGRITY_FAILED',
    });
    // A failed export does not block a new request.
    const again = await svc<{ export_id: string; existing: boolean }>('request_pif_export', [U.orgId, U.userId, docId]);
    expect(again.existing).toBe(false);
    expect(again.export_id).not.toBe(r.export_id);
  });

  it('a ready package downloads only for members, and only once it is ready', async () => {
    const { docId } = await generated();
    const r = await svc<{ export_id: string }>('request_pif_export', [U.orgId, U.userId, docId]);
    expect(await errorOf(svc('authorise_pif_package_download', [U.orgId, U.userId, r.export_id]))).toMatch(
      /^NOT_AVAILABLE/,
    );
    const e = await one<{ job_id: string }>(`select job_id from public.pif_exports where id = $1`, [r.export_id]);
    const job = await claimJob(e.job_id);
    await svc('record_pif_export', [
      r.export_id,
      job.lease_token,
      `${U.orgId}/package.zip`,
      'a'.repeat(64),
      1234,
      9,
      'b'.repeat(64),
    ]);
    const d = await svc<Record<string, unknown>>('authorise_pif_package_download', [U.orgId, U.userId, r.export_id]);
    expect(d).toMatchObject({ bucket: 'generated', sha256: 'a'.repeat(64) });
    expect(String(d.filename)).toMatch(/^PIF-package-v\d+\.\d+\.zip$/);
    const outsider = await createUser('Outsider 2 (fictional)');
    expect(await errorOf(svc('authorise_pif_package_download', [U.orgId, outsider.userId, r.export_id]))).toMatch(
      /^FORBIDDEN/,
    );
    // Row-level security: members see their exports, other organisations see none.
    const mine = await asUser(U.userId, async (c) => (await c.query(`select id from public.pif_exports`)).rows);
    expect(mine.map((x) => x.id)).toContain(r.export_id);
    const theirs = await asUser(
      outsider.userId,
      async (c) => (await c.query(`select id from public.pif_exports`)).rows,
    );
    expect(theirs).toHaveLength(0);
  });

  it('customers cannot write exports directly', async () => {
    const { docId } = await generated();
    const err = await errorOf(
      asUser(U.userId, (c) =>
        c.query(
          `insert into public.pif_exports (organisation_id, pif_record_id, pif_version_id, document_id)
           select organisation_id, pif_record_id, pif_version_id, id from public.pif_documents where id = $1`,
          [docId],
        ),
      ),
    );
    expect(err).toMatch(/permission denied|row-level security/);
  });
});
