/**
 * Runs the TypeScript server modules (job runner, materiality) against the local Supabase API
 * with the service client, to prove the RPC contracts between TypeScript and SQL match.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { drainJobs, maintenance } from '@/lib/jobs/runner';
import {
  applyDeclarations,
  diffMaterial,
  hashes,
  materialState,
  MATERIALITY_RULES_VERSION,
  toDbItems,
  type PifSnapshot,
} from '@/lib/regulatory/materiality/v1';
import {
  balance,
  buyPack,
  createPifRecord,
  createUser,
  one,
  pool,
  runGeneration,
  svc,
  setGenerationEnabled,
  currentCpsrId,
  markSupplied,
  snapshotFor,
} from './helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url))
  throw new Error('app-layer tests need the local stack (.env.local)');
const db = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

// These suites exercise the generation mechanics, so they switch generation on for their run.
beforeAll(() => setGenerationEnabled(true));
afterAll(async () => {
  await setGenerationEnabled(false);
  await pool.end();
});

describe('job runner (TypeScript) against the database', () => {
  it('runs registered jobs; a generation that can never succeed dies and releases its credit', async () => {
    const u = await createUser();
    await buyPack(u.orgId, 'credits_1', 129);
    const { recordId, cpsrId } = await createPifRecord(u.orgId, 'GB', { eligible: true });
    const noop = await svc<string>('enqueue_job', ['noop', null, '{}', 'noop_' + randomUUID(), '1990-01-01', 3, 30]);
    const unknown = await svc<string>('enqueue_job', [
      'no_such_kind',
      null,
      '{}',
      'nk_' + randomUUID(),
      '1990-01-01',
      3,
      30,
    ]);

    // A real generation request whose snapshot the renderer cannot use: it fails permanently.
    const p = await svc<{ token: string }>('preview_generation', [
      u.orgId,
      u.userId,
      recordId,
      'a'.repeat(64),
      'b'.repeat(64),
      '[]',
    ]);
    const r = await svc<{ generation_job_id: string }>('request_generation', [
      u.orgId,
      u.userId,
      recordId,
      JSON.stringify(await snapshotFor(recordId, {}, [cpsrId!])),
      'a'.repeat(64),
      'b'.repeat(64),
      MATERIALITY_RULES_VERSION,
      '[]',
      [cpsrId],
      p.token,
      true,
      'k_' + randomUUID(),
    ]);
    const g = await one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [
      r.generation_job_id,
    ]);
    await pool.query(`update public.jobs set run_after = '1990-01-01' where id = $1`, [g.job_id]);
    expect((await balance(u.orgId)).purchased_held).toBe(1);

    // Drain until both of our jobs are finished (other tests may have left jobs in the queue).
    for (let i = 0; i < 50; i++) {
      const st = await pool.query(
        `select status from public.jobs where id = any($1) and status in ('queued','retry_scheduled','running')`,
        [[noop, unknown, g.job_id]],
      );
      if (st.rowCount === 0) break;
      await drainJobs(db, { worker: 'vitest', budgetSeconds: 55 }); // a 30 s job needs a budget that fits it (Stage 4.1)
    }
    expect((await one(`select status from public.jobs where id = $1`, [noop])).status).toBe('succeeded');
    const dead = await one(`select status, last_error_code from public.jobs where id = $1`, [g.job_id]);
    expect(dead).toEqual({ status: 'dead', last_error_code: 'SNAPSHOT_UNSUPPORTED' });
    expect(await one(`select status, last_error_code from public.jobs where id = $1`, [unknown])).toEqual({
      status: 'dead',
      last_error_code: 'NO_HANDLER',
    });
    expect(await balance(u.orgId)).toMatchObject({ purchased_available: 1, purchased_held: 0 });
    const m = await maintenance(db);
    expect(typeof m.reaped).toBe('number');
  });
});

describe('materiality module output drives the database decision', () => {
  const snap = (): PifSnapshot => ({
    market: 'GB',
    regulatoryProfileVersion: 1,
    product: { name: 'Rose Balm', type: 'Leave-on', category: 'Balm', intendedPurpose: 'Lip care' },
    ingredients: [
      { inci: 'BUTYROSPERMUM PARKII BUTTER', concentration: '40' },
      { inci: 'GLYCERINE', concentration: '5' },
    ],
    manufacturer: { name: 'Rose Kitchen Ltd', site: 'Bristol' },
    responsiblePerson: { name: 'Rose Kitchen Ltd', country: 'GB' },
    claims: [{ category: 'moisturising' }],
    documents: [],
  });

  async function generate(
    u: { orgId: string; userId: string; email: string },
    recordId: string,
    s: PifSnapshot,
    base: PifSnapshot | null,
    decl: { path: string; reason: string; confirmed?: boolean }[] = [],
  ) {
    const cpsr = (await currentCpsrId(recordId))!;
    const profile = await one<{ id: string }>(
      `select regulatory_profile_id as id from public.pif_records where id = $1`,
      [recordId],
    );
    s = { ...s, regulatoryProfileId: profile.id, documents: [{ id: cpsr, kind: 'cpsr', sha256: 'c'.repeat(64) }] };
    // A declared formulation correction resets the CPSR declaration (ADR 0004): confirm it again.
    const st = await one<{ cpsr_status: string }>(`select cpsr_status from public.pif_records where id = $1`, [
      recordId,
    ]);
    if (st.cpsr_status !== 'uploaded_declared_signed') {
      await svc('declare_cpsr', [u.orgId, u.userId, cpsr, 'Dr A. Assessor (fictional)', true]);
    }
    await markSupplied(u.orgId, recordId);
    const h = hashes(s);
    let items = base ? diffMaterial(materialState(base), materialState(s)) : [];
    items = applyDeclarations(
      items,
      decl.map((d) => ({ key: items.find((i) => i.path === d.path)!.key, reason: d.reason, confirmed: d.confirmed })),
    );
    const changes = JSON.stringify(toDbItems(items));
    const p = await svc<{ token: string; outcome: string }>('preview_generation', [
      u.orgId,
      u.userId,
      recordId,
      h.contentHash,
      h.materialHash,
      changes,
    ]);
    const r = await svc<{ outcome: string; generation_job_id?: string }>('request_generation', [
      u.orgId,
      u.userId,
      recordId,
      JSON.stringify(s),
      h.contentHash,
      h.materialHash,
      MATERIALITY_RULES_VERSION,
      changes,
      [cpsr],
      p.token,
      true,
      'k_' + randomUUID(),
    ]);
    if (r.generation_job_id) await runGeneration(r.generation_job_id);
    return r.outcome;
  }

  it('spelling fix free, declared formulation correction free, reformulation charged', async () => {
    const u = await createUser();
    await buyPack(u.orgId, 'credits_5', 645);
    const { recordId } = await createPifRecord(u.orgId, 'GB', { eligible: true });
    const v1 = snap();
    expect(await generate(u, recordId, v1, null)).toBe('credit');

    const spelled = snap();
    spelled.ingredients[1].inci = 'GLYCERIN';
    expect(await generate(u, recordId, spelled, v1)).toBe('free_correction');

    const corrected = structuredClone(spelled);
    corrected.ingredients[1].concentration = '0.5';
    expect(
      await generate(u, recordId, corrected, spelled, [
        {
          path: 'ingredients[glycerin].concentration',
          reason: 'Decimal point was misplaced when typing',
          confirmed: true,
        },
      ]),
    ).toBe('free_correction');

    const reformulated = structuredClone(corrected);
    reformulated.ingredients.push({ inci: 'TOCOPHEROL', concentration: '0.5' });
    expect(await generate(u, recordId, reformulated, corrected)).toBe('credit');

    expect((await balance(u.orgId)).purchased_available).toBe(3);
  });
});
