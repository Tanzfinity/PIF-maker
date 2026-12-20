/**
 * Final PDF generation is unavailable until Milestone 5 (technical review item 1). While the
 * switch is off nothing is created and nobody is charged; "unavailable" is never a job failure.
 * Also: referenced documents must belong to the record's organisation (review item 4).
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminImpl,
  balance,
  buyPack,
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
  setGenerationEnabled,
  sql,
  subscribe,
  svc,
} from './helpers';

afterAll(async () => {
  await setGenerationEnabled(false);
  await pool.end();
});

describe('generation switch (off by default)', () => {
  beforeAll(() => setGenerationEnabled(false));

  it('the migration ships with generation switched off', () => {
    const sqlText = readFileSync('supabase/migrations/20261215000800_generation_gate.sql', 'utf8');
    expect(sqlText).toMatch(/\('pdf_generation', false,/);
    // No later migration may switch it on without an explicit, reviewed change.
    for (const f of readdirSync('supabase/migrations').filter((n) => n > '20261215000800_generation_gate.sql')) {
      expect(readFileSync(`supabase/migrations/${f}`, 'utf8'), f).not.toMatch(/pdf_generation/);
    }
  });

  it('refuses generation before creating anything: no version, reservation, job or charge', async () => {
    const u = await createUser();
    await subscribe(u.orgId, 'plan_monthly', new Date(Date.now() - 3_600_000).toISOString());
    await buyPack(u.orgId, 'credits_5', 645);
    const before = await balance(u.orgId);
    const { recordId } = await createPifRecord(u.orgId);

    const p = await preview(u, recordId, 'c', 'm');
    expect(p).toMatchObject({ generation_available: false, outcome: 'credit' });

    expect(await errorOf(requestGen(u, recordId, 'c', 'm', { token: p.token }))).toMatch(/^GENERATION_UNAVAILABLE/);
    for (const t of ['pif_versions', 'credit_reservations', 'generation_jobs']) {
      expect((await sql(`select 1 from public.${t} where organisation_id = $1`, [u.orgId])).length, t).toBe(0);
    }
    expect(
      (await sql(`select 1 from public.jobs where organisation_id = $1 and kind = 'pif_generation'`, [u.orgId])).length,
    ).toBe(0);
    expect(await balance(u.orgId)).toEqual(before);
    const types = await sql<{ type: string }>(
      `select distinct type from public.credit_transactions where organisation_id = $1`,
      [u.orgId],
    );
    expect(types.map((t) => t.type).sort()).toEqual(['purchase_allocation', 'subscription_allocation']);
  });

  it('refuses re-renders and admin requeues of generation jobs', async () => {
    const u = await createUser();
    const admin = await createUser();
    await makePlatformAdmin(admin.userId);
    await buyPack(u.orgId, 'credits_1', 129);
    const { recordId } = await createPifRecord(u.orgId);
    // A version generated while the switch was on (simulates the Milestone 5 state)...
    await setGenerationEnabled(true);
    const r = await requestGen(u, recordId, 'c', 'm');
    await runGeneration(r.generation_job_id as string);
    const failed = await requestGen(u, recordId, 'c2', 'm');
    await runGeneration(failed.generation_job_id as string, 'fatal');
    await setGenerationEnabled(false);
    // ...cannot be re-rendered or requeued while it is off.
    expect(await errorOf(svc('request_rerender', [u.orgId, u.userId, r.version_id, 'rr_' + randomUUID()]))).toMatch(
      /^GENERATION_UNAVAILABLE/,
    );
    const g = await one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [
      failed.generation_job_id,
    ]);
    expect(await errorOf(adminImpl('requeue_job', [g.job_id, admin.userId, 'retry after fix']))).toMatch(
      /^GENERATION_UNAVAILABLE/,
    );
    // Other job kinds are unaffected.
    const noop = await svc<string>('enqueue_job', ['noop', null, '{}', 'noop_' + randomUUID(), null, 1, 30]);
    await pool.query(`update public.jobs set status = 'dead' where id = $1`, [noop]);
    expect(await adminImpl('requeue_job', [noop, admin.userId, 'retry noop'])).toBe(true);
  });

  it('customers cannot change the switch, and the internal implementations are not callable', async () => {
    for (const role of ['authenticated', 'anon', 'service_role']) {
      const r = await one<{ t: boolean; f: boolean; g: boolean }>(
        `select has_table_privilege($1, 'app.feature_flags', 'update') as t,
                has_function_privilege($1, 'app.request_generation_impl(uuid, uuid, uuid, jsonb, text, text, text, jsonb, uuid[], text, boolean, text, integer, integer)', 'execute') as f,
                has_function_privilege($1, 'app.preview_generation_impl(uuid, uuid, uuid, text, text, jsonb)', 'execute') as g`,
        [role],
      );
      expect(r, role).toEqual({ t: false, f: false, g: false });
    }
  });
});

describe('referenced documents (switch on)', () => {
  beforeAll(() => setGenerationEnabled(true));

  async function doc(orgId: string, recordId: string | null, status = 'available') {
    return (
      await one<{ id: string }>(
        `insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path, original_filename, mime_type, size_bytes, sha256, status)
         values ($1, $2, 'stability', $5, $3, 'report.pdf', 'application/pdf', 10, $4, $6) returning id`,
        [
          orgId,
          recordId,
          `${orgId}/${randomUUID()}.pdf`,
          hash(randomUUID()),
          status === 'available' ? 'documents' : 'quarantine',
          status,
        ],
      )
    ).id;
  }

  it('rejects another organisation’s, another record’s or an unscanned document, and accepts its own', async () => {
    const a = await createUser();
    const b = await createUser();
    await buyPack(a.orgId, 'credits_1', 129);
    const { recordId } = await createPifRecord(a.orgId);
    const other = await createPifRecord(a.orgId);
    const foreign = await doc(b.orgId, null);
    const otherRecord = await doc(a.orgId, other.recordId);
    const quarantined = await doc(a.orgId, recordId, 'quarantined');
    const own = await doc(a.orgId, recordId);
    for (const bad of [foreign, otherRecord, quarantined]) {
      expect(await errorOf(requestGen(a, recordId, 'c', 'm', { docs: [bad] }))).toMatch(/^INVALID_DOCUMENTS/);
    }
    expect((await balance(a.orgId)).purchased_available).toBe(1);
    const ok = await requestGen(a, recordId, 'c', 'm', { docs: [own] });
    expect(ok.charged).toBe(true);
    // B's document stays deletable: it was never referenced.
    await pool.query(`delete from public.pif_documents where id = $1`, [foreign]);
  });
});
