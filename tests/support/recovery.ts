/**
 * Fixtures for the R-1 recovery isolation tests (migration 3920). Local stack only, synthetic data.
 * Corruption is always made on rows the test created itself, and undone where it would outlive it.
 */
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  buyPack,
  createPifRecord,
  createUser,
  one,
  pool,
  requestGen,
  runGeneration,
  sql,
  subscribe,
  svc,
  type TestUser,
} from '../integration/db/helpers';

export const asReplica = async (statements: [string, unknown[]][]) => {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`set local session_replication_role = replica`);
    for (const [q, p] of statements) await c.query(q, p);
    await c.query('commit');
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
};

export const kindName = () =>
  `recovery_test_${randomUUID()
    .replace(/\d/g, (d) => 'ghijklmnop'[Number(d)])
    .replaceAll('-', '')}`;

/** A healthy job of a kind only this test uses: due in the queue, or running with an expired lease. */
export async function healthyJob(orgId: string, kind: string, state: 'queued' | 'expired', leaseEnd = '1995-01-01') {
  const { id } = await one<{ id: string }>(
    state === 'queued'
      ? `insert into public.jobs (kind, organisation_id, payload, idempotency_key, timeout_seconds, run_after)
         values ($1, $2, '{}', $3, 30, '1995-01-01') returning id`
      : `insert into public.jobs (kind, organisation_id, payload, idempotency_key, timeout_seconds, status, attempts,
                                  lease_token, locked_by, locked_until)
         values ($1, $2, '{}', $3, 30, 'running', 1, gen_random_uuid(), 'gone', '${leaseEnd}') returning id`,
    [kind, orgId, `r1:${randomUUID()}`],
  );
  return id;
}

/** Puts an existing job into "running, lease expired". */
export async function expire(jobId: string, opts: { last?: boolean; leaseEnd?: string } = {}) {
  await sql(
    `update public.jobs set status = 'running', attempts = $2, max_attempts = 3, lease_token = gen_random_uuid(),
            locked_by = 'gone', locked_until = $3 where id = $1`,
    [jobId, opts.last === false ? 1 : 3, opts.leaseEnd ?? '1990-01-01'],
  );
  await sql(`update public.generation_jobs set status = 'running' where job_id = $1`, [jobId]);
}

export type Generation = {
  u: TestUser;
  recordId: string;
  content: string;
  material: string;
  genId: string;
  jobId: string;
};

export async function generation(
  u: TestUser,
  opts: { credit?: 'pack' | 'subscription' | 'none'; recordId?: string; material?: string } = {},
): Promise<Generation> {
  if ((opts.credit ?? 'pack') === 'pack') await buyPack(u.orgId, 'credits_1', 129);
  if (opts.credit === 'subscription')
    await subscribe(u.orgId, 'plan_monthly', new Date(Date.now() - 3600_000).toISOString());
  const recordId = opts.recordId ?? (await createPifRecord(u.orgId, 'GB', { eligible: true })).recordId;
  const content = `c-${randomUUID()}`;
  const material = opts.material ?? `m-${randomUUID()}`;
  const r = await requestGen(u, recordId, content, material);
  const genId = r.generation_job_id as string;
  const { job_id } = await one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [genId]);
  return { u, recordId, content, material, genId, jobId: job_id };
}

/** A free minor revision of a version that was generated and paid for. */
export async function freeGeneration(u: TestUser): Promise<Generation> {
  const g = await generation(u);
  await runGeneration(g.genId);
  return generation(u, { credit: 'none', recordId: g.recordId, material: g.material });
}

export async function pdfExport(u: TestUser) {
  const g = await generation(u);
  const documentId = await runGeneration(g.genId);
  const { export_id } = await svc<{ export_id: string }>('request_pif_export', [u.orgId, u.userId, documentId]);
  const { job_id } = await one<{ job_id: string }>(`select job_id from public.pif_exports where id = $1`, [export_id]);
  return { exportId: export_id, jobId: job_id };
}

export async function dataExport(u: TestUser) {
  const requestId = await svc<string>('request_data_export', [u.orgId, u.userId]);
  const { id } = await one<{ id: string }>(
    `select id from public.jobs where kind = 'data_export' and payload ->> 'request_id' = $1`,
    [requestId],
  );
  return { requestId, jobId: id };
}

export const setPayload = (jobId: string, payload: object) =>
  sql(`update public.jobs set payload = $2 where id = $1`, [jobId, JSON.stringify(payload)]);

export const job = (id: string) =>
  one<{
    status: string;
    attempts: number;
    last_error_code: string | null;
    last_error_detail: string | null;
    lease_token: string | null;
    dead_at: Date | null;
  }>(
    `select status::text, attempts, last_error_code, last_error_detail, lease_token, dead_at from public.jobs where id = $1`,
    [id],
  );

export const failures = (subjectId: string) =>
  sql<{
    subject_type: string;
    organisation_id: string;
    kind: string | null;
    stage: string;
    sqlstate: string;
    occurrences: number;
  }>(
    `select subject_type, organisation_id, kind, stage, sqlstate, occurrences from app.job_recovery_failures
      where subject_id = $1`,
    [subjectId],
  );

const ORG_TABLES = [
  'jobs',
  'generation_jobs',
  'pif_exports',
  'data_requests',
  'pif_documents',
  'pif_versions',
  'credit_balances',
  'credit_reservations',
  'credit_grants',
  'subscription_allowances',
  'credit_transactions',
  'audit_logs',
];
/** Every row of an organisation that recovery could touch, including timestamps. */
export async function orgState(orgId: string, c?: PoolClient): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const t of ORG_TABLES)
    out[t] = (
      await (c ?? pool).query(
        `select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text), '[]') as rows from public.${t} t
          where organisation_id = $1`,
        [orgId],
      )
    ).rows[0].rows;
  return out;
}

/** Removes the balance row (a cause recovery cannot survive) and returns the function that puts it back. */
export async function removeBalance(orgId: string) {
  const { b } = await one<{ b: object }>(
    `select to_jsonb(b) as b from public.credit_balances b where organisation_id = $1`,
    [orgId],
  );
  await asReplica([[`delete from public.credit_balances where organisation_id = $1`, [orgId]]]);
  return () =>
    asReplica([
      [`insert into public.credit_balances select * from jsonb_populate_record(null::public.credit_balances, $1)`, [b]],
    ]);
}

/** Removes the lot of a subscription allowance, so that the release is refused with LOT_MISSING (P0001). */
export async function removeLot(orgId: string) {
  const { g } = await one<{ g: { id: string } }>(
    `select to_jsonb(g) as g from public.credit_grants g where organisation_id = $1 and source = 'subscription'`,
    [orgId],
  );
  await asReplica([[`delete from public.credit_grants where id = $1`, [g.id]]]);
  return () =>
    asReplica([
      [`insert into public.credit_grants select * from jsonb_populate_record(null::public.credit_grants, $1)`, [g]],
    ]);
}

/** Genuine LOT_DRIFT: the balance no longer matches its lot. */
export async function drift(orgId: string) {
  const shift = (n: number) =>
    asReplica([
      [
        `update public.credit_balances set purchased_available = purchased_available + $2 where organisation_id = $1`,
        [orgId, n],
      ],
    ]);
  await shift(1);
  return () => shift(-1);
}

export const newUser = (label: string) => createUser(`${label} (fictional)`);
