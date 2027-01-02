/**
 * Milestone 2 document lifecycle in the database: upload intents, quota, scan outcomes, CPSR
 * status and declaration, replacement, deletion requests (D18), audited downloads, data requests.
 * The real Storage round trip is tested in tests/integration/storage/.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  addMember,
  asAnon,
  asService,
  asUser,
  createPifRecord,
  createUser,
  errorOf,
  hash,
  one,
  pool,
  sql,
  svc,
  type TestUser,
} from './helpers';

afterAll(() => pool.end());

const MB = 1024 * 1024;
let A: TestUser;
let B: TestUser;
let viewer: TestUser;
let editor: TestUser;

beforeAll(async () => {
  A = await createUser('Docs A');
  B = await createUser('Docs B');
  viewer = await createUser();
  editor = await createUser();
  await addMember(A.orgId, viewer.userId, 'viewer');
  await addMember(A.orgId, editor.userId, 'editor');
});

type Intent = { document_id: string; bucket: string; path: string };
const intent = (
  u: TestUser,
  recordId: string | null,
  kind: string,
  opts: { size?: number; supersedes?: string | null; quota?: number | null; org?: string } = {},
) =>
  svc<Intent>('create_upload_intent', [
    opts.org ?? u.orgId,
    u.userId,
    recordId,
    kind,
    `${kind}.pdf`,
    'application/pdf',
    opts.size ?? 1000,
    'safety_assessor',
    'Assessor Ltd',
    'REF-1',
    opts.supersedes ?? null,
    opts.quota === undefined ? 100 * MB : opts.quota,
    25 * MB,
  ]);

/** Simulates the scan job's clean outcome (the real job is tested against Storage). */
async function promote(docId: string, content: string = randomUUID()) {
  const d = await one<{ organisation_id: string }>(`select organisation_id from public.pif_documents where id = $1`, [
    docId,
  ]);
  const sha = hash(content);
  await svc('record_scan_outcome', [
    docId,
    'promoted',
    sha,
    content.length,
    'application/pdf',
    false,
    null,
    'not_signed',
    JSON.stringify({ verdict: 'clean', engine: 'test' }),
    `${d.organisation_id}/${docId}/${sha}`,
  ]);
  return sha;
}

const record = (id: string) =>
  one<{ cpsr_status: string; documentation_status: string }>(
    `select cpsr_status, documentation_status from public.pif_records where id = $1`,
    [id],
  );

describe('upload intents', () => {
  it('use a server-generated storage key, never the filename, and are audited', async () => {
    const { recordId } = await createPifRecord(A.orgId);
    const i = await intent(A, recordId, 'stability');
    expect(i.bucket).toBe('quarantine');
    expect(i.path).toBe(`${A.orgId}/${i.document_id}/original`);
    const d = await one(`select status, original_filename, uploaded_by from public.pif_documents where id = $1`, [
      i.document_id,
    ]);
    expect(d).toEqual({ status: 'quarantined', original_filename: 'stability.pdf', uploaded_by: A.userId });
    const a = await one<{ action: string }>(`select action from public.audit_logs where target_id = $1`, [
      i.document_id,
    ]);
    expect(a.action).toBe('document.upload_requested');
  });

  it('enforce role, organisation, record ownership, size limit and the configured quota', async () => {
    const { recordId } = await createPifRecord(A.orgId);
    expect(await errorOf(intent(viewer, recordId, 'other', { org: A.orgId }))).toMatch(/FORBIDDEN/);
    expect(await errorOf(intent(B, recordId, 'other'))).toMatch(/NOT_FOUND/);
    expect(await errorOf(intent(A, recordId, 'generated_pif'))).toMatch(/INVALID_INPUT/);
    expect(await errorOf(intent(A, recordId, 'other', { size: 26 * MB }))).toMatch(/FILE_TOO_LARGE/);
    const small = await createUser();
    const { recordId: r2 } = await createPifRecord(small.orgId);
    await intent(small, r2, 'other', { size: 3 * MB, quota: 5 * MB });
    expect(await errorOf(intent(small, r2, 'other', { size: 3 * MB, quota: 5 * MB }))).toMatch(/QUOTA_EXCEEDED/);
    // No quota configured (null) means no limit from the database's side.
    await intent(small, r2, 'other', { size: 3 * MB, quota: null });
  });

  it('completing an upload queues one scan job (idempotent)', async () => {
    const i = await intent(A, null, 'coa');
    const j1 = await svc<string>('record_upload_completed', [A.orgId, A.userId, i.document_id]);
    const job = await one(`select kind, payload from public.jobs where id = $1`, [j1]);
    expect(job).toEqual({ kind: 'document_scan', payload: { document_id: i.document_id } });
    await promote(i.document_id);
    expect(await errorOf(svc('record_upload_completed', [A.orgId, A.userId, i.document_id]))).toMatch(/INVALID_STATE/);
    expect(await errorOf(svc('record_upload_completed', [B.orgId, B.userId, i.document_id]))).toMatch(
      /FORBIDDEN|NOT_FOUND/,
    );
  });
});

describe('scan outcomes', () => {
  it('promotion requires a clean verdict and the {org}/{id}/{sha256} path; the hash is then immutable', async () => {
    const i = await intent(A, null, 'other');
    const sha = hash('bytes');
    const bad = (path: string, verdict = 'clean') =>
      svc('record_scan_outcome', [
        i.document_id,
        'promoted',
        sha,
        5,
        'application/pdf',
        false,
        null,
        'not_signed',
        JSON.stringify({ verdict }),
        path,
      ]);
    expect(await errorOf(bad(`${A.orgId}/${i.document_id}/${sha}`, 'unavailable'))).toMatch(/only a clean scan/);
    expect(await errorOf(bad(`${A.orgId}/other/${sha}`))).toMatch(/promoted path/);
    await bad(`${A.orgId}/${i.document_id}/${sha}`);
    const d = await one(`select status, storage_bucket, sha256 from public.pif_documents where id = $1`, [
      i.document_id,
    ]);
    expect(d).toEqual({ status: 'available', storage_bucket: 'documents', sha256: sha });
    expect(
      await errorOf(
        pool.query(`update public.pif_documents set sha256 = $2 where id = $1`, [i.document_id, hash('x')]),
      ),
    ).toMatch(/IMMUTABLE/);
    // A retried job does not change a decided document.
    expect(
      await svc('record_scan_outcome', [i.document_id, 'rejected', null, 0, null, null, null, null, '{}', null]),
    ).toBe('available');
  });

  it('without a scanner the document stays quarantined and is never served', async () => {
    const i = await intent(A, null, 'other');
    const s = await svc('record_scan_outcome', [
      i.document_id,
      'awaiting_scanner',
      hash('q'),
      1,
      null,
      null,
      null,
      null,
      JSON.stringify({ verdict: 'unavailable', engine: 'none' }),
      null,
    ]);
    expect(s).toBe('quarantined');
    expect(await errorOf(svc('authorise_document_download', [A.orgId, A.userId, i.document_id]))).toMatch(
      /NOT_AVAILABLE/,
    );
  });
});

describe('the off switch for uploads (D87, migration 3985)', () => {
  const DOWN = readFileSync('supabase/rollback/20270102003985_upload_switch.down.sql', 'utf8');
  const set = (on: boolean) => pool.query(`update app.feature_flags set enabled = $1 where key = 'uploads'`, [on]);
  afterEach(() => set(true));

  it('off: no upload can start and nothing is written; one that had started is still checked', async () => {
    const started = await intent(A, null, 'other');
    const count = () =>
      one<{ d: number; a: number }>(
        `select (select count(*)::int from public.pif_documents where organisation_id = $1) as d,
                (select count(*)::int from public.audit_logs where organisation_id = $1) as a`,
        [A.orgId],
      );
    const before = await count();
    await set(false);
    expect(await svc('uploads_switched_on', [])).toBe(false);
    expect(await errorOf(intent(A, null, 'other'))).toMatch(/^UPLOADS_UNAVAILABLE:/);
    expect(await count()).toEqual(before);
    // The role is tested first: an outsider learns nothing about the switch.
    expect(await errorOf(intent(B, null, 'other', { org: A.orgId }))).toMatch(/^FORBIDDEN/);
    expect(await svc('record_upload_completed', [A.orgId, A.userId, started.document_id])).toBeTruthy();
    await promote(started.document_id);
    expect(await svc('authorise_document_download', [A.orgId, A.userId, started.document_id])).toBeTruthy();
    await set(true);
    expect(await svc('uploads_switched_on', [])).toBe(true);
    expect((await intent(A, null, 'other')).bucket).toBe('quarantine');
  });

  it('only the database owner changes it, every change is audited, and only the server reads it', async () => {
    const audits = async () =>
      (
        await one<{ n: number }>(
          `select count(*)::int as n from public.audit_logs where action = 'feature_flag.changed' and target_id = 'uploads'`,
        )
      ).n;
    const n = await audits();
    await set(false);
    expect(await audits()).toBe(n + 1);
    await expect(
      asService((c) => c.query(`update app.feature_flags set enabled = true where key = 'uploads'`)),
    ).rejects.toThrow(/permission denied/);
    await expect(asAnon((c) => c.query('select public.uploads_switched_on()'))).rejects.toThrow(/permission denied/);
    await expect(asUser(A.userId, (c) => c.query('select public.uploads_switched_on()'))).rejects.toThrow(
      /permission denied/,
    );
  });

  it('the rollback is guarded and removes the switch', async () => {
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query('savepoint s');
      await expect(c.query(DOWN)).rejects.toThrow('M3985_ROLLBACK_REFUSED');
      await c.query('rollback to s');
      await c.query(`select set_config('pif.allow_pre_3985_rollback', 'development', true)`);
      await c.query(DOWN);
      const r = await c.query(`select to_regprocedure('public.uploads_switched_on()') as f,
        (select count(*)::int from app.feature_flags where key = 'uploads') as n`);
      expect(r.rows[0]).toEqual({ f: null, n: 0 });
    } finally {
      await c.query('rollback');
      c.release();
    }
  });
});

describe('CPSR status, declaration and replacement', () => {
  it('moves from missing to pending declaration to declared; the declaration is audited', async () => {
    const { recordId } = await createPifRecord(A.orgId);
    expect((await record(recordId)).cpsr_status).toBe('missing');
    const i = await intent(editor, recordId, 'cpsr', { org: A.orgId });
    expect((await record(recordId)).cpsr_status).toBe('missing'); // not scanned yet
    await promote(i.document_id);
    expect((await record(recordId)).cpsr_status).toBe('uploaded_pending_declaration');
    expect(await errorOf(svc('declare_cpsr', [A.orgId, editor.userId, i.document_id, 'Dr Assessor', false]))).toMatch(
      /CONFIRMATION_REQUIRED/,
    );
    expect(await errorOf(svc('declare_cpsr', [A.orgId, viewer.userId, i.document_id, 'Dr Assessor', true]))).toMatch(
      /FORBIDDEN/,
    );
    await svc('declare_cpsr', [A.orgId, editor.userId, i.document_id, 'Dr Assessor', true]);
    expect((await record(recordId)).cpsr_status).toBe('uploaded_declared_signed');
    const d = await one(
      `select cpsr_declared_by, cpsr_assessor_name, cpsr_declared_at is not null as at from public.pif_documents where id = $1`,
      [i.document_id],
    );
    expect(d).toEqual({ cpsr_declared_by: editor.userId, cpsr_assessor_name: 'Dr Assessor', at: true });
    expect(await errorOf(svc('declare_cpsr', [A.orgId, editor.userId, i.document_id, 'Other', true]))).toMatch(
      /already declared/,
    );
    const audit = await one<{ actor_user_id: string }>(
      `select actor_user_id from public.audit_logs where action = 'cpsr.declared' and target_id = $1`,
      [i.document_id],
    );
    expect(audit.actor_user_id).toBe(editor.userId);
  });

  it('a second CPSR must use Replace; the original is kept and the replacement needs a new declaration', async () => {
    const { recordId } = await createPifRecord(A.orgId);
    const first = await intent(A, recordId, 'cpsr');
    const firstSha = await promote(first.document_id, 'original cpsr bytes');
    await svc('declare_cpsr', [A.orgId, A.userId, first.document_id, 'Dr One', true]);
    expect(await errorOf(intent(A, recordId, 'cpsr'))).toMatch(/USE_REPLACE/);
    expect(await errorOf(intent(A, recordId, 'stability', { supersedes: first.document_id }))).toMatch(
      /INVALID_REPLACEMENT/,
    );

    const second = await intent(A, recordId, 'cpsr', { supersedes: first.document_id });
    // While the replacement is being scanned, the declared original still counts.
    expect((await record(recordId)).cpsr_status).toBe('uploaded_declared_signed');
    expect(await errorOf(intent(A, recordId, 'cpsr', { supersedes: first.document_id }))).toMatch(
      /already has a replacement/,
    );
    await promote(second.document_id, 'replacement cpsr bytes');
    expect((await record(recordId)).cpsr_status).toBe('uploaded_pending_declaration');
    const original = await one(
      `select status, sha256, cpsr_signed_declaration, storage_path from public.pif_documents where id = $1`,
      [first.document_id],
    );
    expect(original).toEqual({
      status: 'available',
      sha256: firstSha,
      cpsr_signed_declaration: true,
      storage_path: `${A.orgId}/${first.document_id}/${firstSha}`,
    });
    await svc('declare_cpsr', [A.orgId, A.userId, second.document_id, 'Dr Two', true]);
    expect((await record(recordId)).cpsr_status).toBe('uploaded_declared_signed');
    const a = await one<{ action: string }>(
      `select action from public.audit_logs where target_id = $1 order by created_at limit 1`,
      [second.document_id],
    );
    expect(a.action).toBe('document.replacement_requested');
  });

  it('a rejected replacement does not supersede the original and frees the slot', async () => {
    const { recordId } = await createPifRecord(A.orgId);
    const first = await intent(A, recordId, 'cpsr');
    await promote(first.document_id);
    const bad = await intent(A, recordId, 'cpsr', { supersedes: first.document_id });
    await svc('record_scan_outcome', [
      bad.document_id,
      'rejected',
      null,
      0,
      null,
      null,
      null,
      null,
      JSON.stringify({ verdict: 'infected', reason: 'malware' }),
      null,
    ]);
    expect((await record(recordId)).cpsr_status).toBe('uploaded_pending_declaration');
    await intent(A, recordId, 'cpsr', { supersedes: first.document_id });
  });
});

describe('deletion requests (D18)', () => {
  it('are audited, keep the bytes and the row, can be cancelled, and update the CPSR status', async () => {
    const { recordId } = await createPifRecord(A.orgId);
    const i = await intent(A, recordId, 'cpsr');
    const sha = await promote(i.document_id);
    await svc('declare_cpsr', [A.orgId, A.userId, i.document_id, 'Dr A', true]);
    expect(await errorOf(svc('request_document_deletion', [A.orgId, A.userId, i.document_id, '']))).toMatch(
      /give a reason/,
    );
    expect(
      await errorOf(svc('request_document_deletion', [A.orgId, viewer.userId, i.document_id, 'wrong file'])),
    ).toMatch(/FORBIDDEN/);
    await svc('request_document_deletion', [A.orgId, A.userId, i.document_id, 'Uploaded the wrong file']);
    expect((await record(recordId)).cpsr_status).toBe('missing');
    const d = await one(
      `select status, sha256, deletion_reason, deletion_requested_by from public.pif_documents where id = $1`,
      [i.document_id],
    );
    expect(d).toEqual({
      status: 'available',
      sha256: sha,
      deletion_reason: 'Uploaded the wrong file',
      deletion_requested_by: A.userId,
    });
    await svc('cancel_document_deletion', [A.orgId, A.userId, i.document_id]);
    expect((await record(recordId)).cpsr_status).toBe('uploaded_declared_signed');
    const actions = (
      await sql<{ action: string }>(`select action from public.audit_logs where target_id = $1`, [i.document_id])
    ).map((r) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining(['document.deletion_requested', 'document.deletion_cancelled', 'cpsr.declared']),
    );
  });

  it('documents in a generated PIF version cannot even be requested for deletion', async () => {
    const i = await intent(A, null, 'other');
    await promote(i.document_id);
    const { recordId } = await createPifRecord(A.orgId);
    const profile = await one<{ id: string }>(
      `select regulatory_profile_id as id from public.pif_records where id = $1`,
      [recordId],
    );
    await pool.query(
      `insert into public.pif_versions (organisation_id, pif_record_id, major_no, minor_no, snapshot, content_hash,
         material_hash, materiality_rules_version, charge_type, regulatory_profile_id, documentation_status, cpsr_status,
         referenced_document_ids)
       values ($1, $2, 1, 0, '{}', $3, $3, 'materiality-v1', 'credit', $4, 'incomplete', 'missing', array[$5::uuid])`,
      [A.orgId, recordId, hash(randomUUID()), profile.id, i.document_id],
    );
    expect(await errorOf(svc('request_document_deletion', [A.orgId, A.userId, i.document_id, 'cleanup']))).toMatch(
      /RETAINED/,
    );
  });
});

describe('downloads', () => {
  it('are authorised per organisation and audited; integrity failures block further downloads', async () => {
    const i = await intent(A, null, 'other');
    const sha = await promote(i.document_id);
    const info = await svc<{ path: string; sha256: string }>('authorise_document_download', [
      A.orgId,
      viewer.userId,
      i.document_id,
    ]);
    expect(info.sha256).toBe(sha);
    expect(await errorOf(svc('authorise_document_download', [B.orgId, B.userId, i.document_id]))).toMatch(/NOT_FOUND/);
    expect(await errorOf(svc('authorise_document_download', [A.orgId, B.userId, i.document_id]))).toMatch(/FORBIDDEN/);
    const n = await one<{ n: number }>(
      `select count(*)::int as n from public.audit_logs where action = 'document.downloaded' and target_id = $1`,
      [i.document_id],
    );
    expect(n.n).toBe(1);
    await svc('record_integrity_check', [i.document_id, false, 'download']);
    expect(await errorOf(svc('authorise_document_download', [A.orgId, A.userId, i.document_id]))).toMatch(
      /NOT_AVAILABLE/,
    );
    const alert = await one(
      `select actor_type, metadata from public.audit_logs where action = 'document.integrity_failed' and target_id = $1`,
      [i.document_id],
    );
    expect(alert).toEqual({ actor_type: 'system', metadata: { stage: 'download', expected_sha256: sha } });
  });
});

describe('data requests (D18)', () => {
  it('exports need an admin, one at a time; closure needs the owner and only awaits legal review', async () => {
    const u = await createUser();
    const ed = await createUser();
    await addMember(u.orgId, ed.userId, 'editor');
    expect(await errorOf(svc('request_data_export', [u.orgId, ed.userId]))).toMatch(/FORBIDDEN/);
    const r = await svc<string>('request_data_export', [u.orgId, u.userId]);
    expect(await errorOf(svc('request_data_export', [u.orgId, u.userId]))).toMatch(/ALREADY_REQUESTED/);
    expect(await one(`select kind from public.jobs where payload ->> 'request_id' = $1`, [r])).toEqual({
      kind: 'data_export',
    });

    expect(await errorOf(svc('request_account_closure', [u.orgId, ed.userId, 'bye']))).toMatch(/FORBIDDEN/);
    const c = await svc<string>('request_account_closure', [u.orgId, u.userId, 'Closing the business']);
    expect(await one(`select status from public.data_requests where id = $1`, [c])).toEqual({
      status: 'awaiting_legal_review',
    });
    // Nothing is deleted: the organisation and its members remain.
    expect((await sql(`select 1 from public.organisations where id = $1`, [u.orgId])).length).toBe(1);
    await svc('cancel_account_closure', [u.orgId, u.userId, c]);
    expect(await one(`select status from public.data_requests where id = $1`, [c])).toEqual({ status: 'cancelled' });
  });

  it('retention policies are configuration only: all pending legal review, no automatic action', async () => {
    const rows = await sql<{ status: string; automatic_action: string }>(
      `select distinct status, automatic_action from public.retention_policies`,
    );
    expect(rows).toEqual([{ status: 'pending_legal_review', automatic_action: 'none' }]);
    expect(
      await errorOf(
        pool.query(`update public.retention_policies set status = 'approved' where key = 'pif_documentation'`),
      ),
    ).toMatch(/check constraint/);
  });
});
