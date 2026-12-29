/**
 * Database test harness. Connects to the LOCAL Supabase Postgres only (never a hosted project)
 * as the database owner, and impersonates roles exactly as PostgREST does:
 * `set local role authenticated` plus `request.jwt.claims` for customers, `service_role` for the
 * server. Each test creates its own users and organisations, so tests never share state.
 */
import { createHash, randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';

const url = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
if (!/@(127\.0\.0\.1|localhost):/.test(url)) {
  throw new Error('Database tests only run against a local database.');
}

export const pool = new Pool({ connectionString: url, max: 30 });

export type TestUser = { userId: string; orgId: string; email: string };

export async function sql<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  const res = await pool.query(text, params);
  return res.rows as T[];
}

export async function one<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T> {
  const rows = await sql<T>(text, params);
  if (rows.length !== 1) throw new Error(`expected 1 row, got ${rows.length}: ${text}`);
  return rows[0];
}

/** Creates an auth user; the auth trigger creates the profile and an owned organisation. */
export async function createUser(orgName = 'Test business'): Promise<TestUser> {
  const userId = randomUUID();
  const email = `test-${userId}@example.test`;
  await pool.query(
    `insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at)
     values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, $3, now(), now())`,
    [userId, email, JSON.stringify({ organisation_name: orgName })],
  );
  const { organisation_id } = await one<{ organisation_id: string }>(
    `select organisation_id from public.organisation_members where user_id = $1`,
    [userId],
  );
  return { userId, orgId: organisation_id, email };
}

/** Adds an existing user to another organisation with a role (as the server would). */
export async function addMember(orgId: string, userId: string, role: 'viewer' | 'editor' | 'admin' | 'owner') {
  await pool.query(`insert into public.organisation_members (organisation_id, user_id, role) values ($1, $2, $3)`, [
    orgId,
    userId,
    role,
  ]);
}

async function withRole<T>(
  role: 'authenticated' | 'service_role' | 'anon',
  claims: Record<string, unknown> | null,
  fn: (c: PoolClient) => Promise<T>,
): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('role', $1, true)`, [role]);
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims ?? {})]);
    const out = await fn(c);
    await c.query('commit');
    return out;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export const asUser = <T>(userId: string, fn: (c: PoolClient) => Promise<T>) =>
  withRole('authenticated', { sub: userId, role: 'authenticated' }, fn);
export const asAnon = <T>(fn: (c: PoolClient) => Promise<T>) => withRole('anon', { role: 'anon' }, fn);
export const asService = <T>(fn: (c: PoolClient) => Promise<T>) =>
  withRole('service_role', { role: 'service_role' }, fn);

/** Calls a service-only function as the server (service_role). */
export async function svc<T = unknown>(fnName: string, args: unknown[]): Promise<T> {
  const placeholders = args.map((_, i) => `$${i + 1}`).join(', ');
  return asService(async (c) => {
    const r = await c.query(`select public.${fnName}(${placeholders}) as v`, args);
    return r.rows[0].v as T;
  });
}

/**
 * N10-1 (migration 20261219003880): the five privileged operations take the administrator from the
 * live Auth session and are no longer callable with the service role. Business-logic tests call
 * the preserved bodies (`app.<fn>_impl`, same arguments as the old public signatures, including the
 * administrator) as the database owner. The identity checks are tested in n10-*.test.ts.
 */
const ADMIN_IMPL: Record<string, string> = {
  admin_adjust_credits: 'app.admin_adjust_credits_impl',
  cancel_job: 'app.cancel_job_impl',
  requeue_job: 'app.requeue_job_gate_impl',
  resolve_subscription_change: 'app.resolve_subscription_change_impl',
  resolve_stalled_plan_change: 'app.resolve_stalled_plan_change_impl',
};
export async function adminImpl<T = unknown>(fnName: string, args: unknown[], db: Pool = pool): Promise<T> {
  const target = ADMIN_IMPL[fnName];
  if (!target) throw new Error(`adminImpl: ${fnName} is not one of the five privileged operations`);
  const r = await db.query(`select ${target}(${args.map((_, i) => `$${i + 1}`).join(', ')}) as v`, args);
  return r.rows[0].v as T;
}

/** Postgres error message for a failing call (asserts it fails). */
export async function errorOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('expected the call to fail');
}

export async function setClock(iso: string | null) {
  if (iso === null) await pool.query('delete from app.clock_override');
  else
    await pool.query(
      `insert into app.clock_override (singleton, fixed_now) values (true, $1)
       on conflict (singleton) do update set fixed_now = excluded.fixed_now`,
      [iso],
    );
}

/** Owner-only switch for final PDF generation (off until Milestone 5). */
export async function setGenerationEnabled(enabled: boolean) {
  await pool.query(`update app.feature_flags set enabled = $1 where key = 'pdf_generation'`, [enabled]);
}

export async function balance(orgId: string) {
  await svc('ensure_current_allowance', [orgId]);
  return one<{ allowance_available: number; purchased_available: number; purchased_held: number }>(
    `select allowance_available, purchased_available, purchased_held from public.credit_balances where organisation_id = $1`,
    [orgId],
  );
}

export async function makePlatformAdmin(userId: string) {
  await pool.query(`insert into public.platform_admins (user_id) values ($1) on conflict do nothing`, [userId]);
}

// ---------------------------------------------------------------------------
// Billing fixtures (simulate verified Stripe webhook outcomes)
// ---------------------------------------------------------------------------
export function paymentJson(amountMinor: number, extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    amount_subtotal_minor: amountMinor,
    amount_tax_minor: 0,
    amount_total_minor: amountMinor,
    currency: 'GBP',
    tax_mode: 'off',
    customer_country: 'GB',
    customer_type: 'consumer',
    ...extra,
  });
}

export async function buyPack(orgId: string, key: string, amountMinor: number, sessionId = `cs_${randomUUID()}`) {
  const r = await svc<{ payment_id: string; credits: number; duplicate: boolean }>('grant_purchased_credits', [
    orgId,
    key,
    sessionId,
    paymentJson(amountMinor),
  ]);
  return { ...r, sessionId };
}

const addMonths = (iso: string, n: number) => {
  const d = new Date(iso);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString();
};
export { addMonths };

/** Creates a subscription (customer.subscription.created) and pays its first invoice. */
export async function subscribe(orgId: string, plan: 'plan_monthly' | 'plan_annual', anchorIso: string) {
  const subId = `sub_${randomUUID()}`;
  const months = plan === 'plan_annual' ? 12 : 1;
  const end = addMonths(anchorIso, months);
  await svc('sync_subscription', [orgId, subId, plan, 'active', anchorIso, anchorIso, end, false, null]);
  await payInvoice(orgId, subId, anchorIso, end, plan === 'plan_annual' ? 1800 : 200);
  return { subId, end };
}

export async function payInvoice(
  orgId: string,
  subId: string,
  startIso: string,
  endIso: string,
  amountMinor: number,
  invoiceId = `in_${randomUUID()}`,
) {
  await svc('record_invoice_paid', [orgId, subId, invoiceId, startIso, endIso, paymentJson(amountMinor)]);
  return invoiceId;
}

// ---------------------------------------------------------------------------
// PIF fixtures
// ---------------------------------------------------------------------------
/**
 * Creates a product and PIF record (a bare draft). Pass `{ eligible: true }` to attach a declared,
 * signed CPSR and record all required documentation as supplied (migration 1900); requestGen does
 * the same for a record without a CPSR.
 */
export async function createPifRecord(
  orgId: string,
  market: 'GB' | 'NI' | 'EU' = 'GB',
  opts: { eligible?: boolean } = {},
) {
  const product = await one<{ id: string }>(
    `insert into public.products (organisation_id, name) values ($1, $2) returning id`,
    [orgId, `Product ${randomUUID().slice(0, 8)}`],
  );
  const profile = await one<{ id: string }>(
    `select id from public.regulatory_profiles where market = $1 order by version desc limit 1`,
    [market],
  );
  const rec = await one<{ id: string }>(
    `insert into public.pif_records (organisation_id, product_id, market, regulatory_profile_id)
     values ($1, $2, $3, $4) returning id`,
    [orgId, product.id, market, profile.id],
  );
  let cpsrId: string | null = null;
  if (opts.eligible) {
    cpsrId = await attachDeclaredCpsr(orgId, rec.id);
    await markSupplied(orgId, rec.id);
  }
  return { recordId: rec.id, productId: product.id, cpsrId };
}

/** Inserts an available, declared signed CPSR for the record (synthetic bytes, never stored). */
export async function attachDeclaredCpsr(orgId: string, recordId: string) {
  const doc = await one<{ id: string }>(
    `insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path,
       original_filename, mime_type, size_bytes, sha256, status, cpsr_signed_declaration, cpsr_assessor_name,
       cpsr_declared_at)
     values ($1, $2, 'cpsr', 'documents', $3, 'CPSR.pdf', 'application/pdf', 1000, $4, 'available', true,
       'Dr A. Assessor (fictional)', now()) returning id`,
    [orgId, recordId, `${orgId}/${randomUUID()}.pdf`, hash(randomUUID())],
  );
  await pool.query(`update public.pif_records set cpsr_status = 'uploaded_declared_signed' where id = $1`, [recordId]);
  return doc.id;
}

/** Records a completeness check (as the application does before every generation request). */
export async function markSupplied(orgId: string, recordId: string, supplied = true) {
  return svc<string>('record_completeness', [orgId, recordId, 'completeness-v1', supplied, '[]']);
}

/** The snapshot fields the database checks: market, regulatory profile and referenced documents. */
export async function snapshotFor(recordId: string, extra: Record<string, unknown>, docIds: string[]) {
  const r = await one<{ market: string; profile_id: string; version: number }>(
    `select r.market, r.regulatory_profile_id as profile_id, p.version
       from public.pif_records r join public.regulatory_profiles p on p.id = r.regulatory_profile_id
      where r.id = $1`,
    [recordId],
  );
  return {
    ...extra,
    market: r.market,
    regulatoryProfileId: r.profile_id,
    regulatoryProfileVersion: r.version,
    documents: docIds.map((id) => ({ id })),
  };
}

export async function currentCpsrId(recordId: string): Promise<string | null> {
  const r = await one<{ id: string | null }>(`select (app.current_cpsr($1)).id`, [recordId]);
  return r.id;
}

export const hash = (s: string) => createHash('sha256').update(s).digest('hex');

export type ChangeItem = {
  field: string;
  area: string;
  classification: 'material_change' | 'auto_spelling_correction' | 'declared_correction';
  reason?: string;
  confirmed?: boolean;
};

export async function preview(
  u: TestUser,
  recordId: string,
  content: string,
  material: string,
  changes: ChangeItem[] = [],
) {
  return svc<Record<string, unknown> & { token: string; outcome: string; credit_required: boolean }>(
    'preview_generation',
    [u.orgId, u.userId, recordId, hash(content), hash(material), JSON.stringify(changes)],
  );
}

export type RequestOptions = {
  changes?: ChangeItem[];
  confirm?: boolean;
  token?: string;
  key?: string;
  docs?: string[];
  /** Leave out the current CPSR (it is added to `docs` by default). */
  withoutCpsr?: boolean;
  /** Skip the completeness check the application runs before each request. */
  skipCompleteness?: boolean;
  snapshot?: Record<string, unknown>;
  /** Version of the materiality rules (default: the current one). */
  rules?: string;
};
/** The arguments of public.request_generation, after what the application does before it. */
export async function requestArgs(
  u: TestUser,
  recordId: string,
  content: string,
  material: string,
  opts: RequestOptions = {},
): Promise<unknown[]> {
  const changes = opts.changes ?? [];
  const token = opts.token ?? (await preview(u, recordId, content, material, changes)).token;
  let cpsr = opts.withoutCpsr ? null : await currentCpsrId(recordId);
  if (!opts.withoutCpsr && !cpsr) cpsr = await attachDeclaredCpsr(u.orgId, recordId);
  const docs = [...new Set([...(opts.docs ?? []), ...(cpsr ? [cpsr] : [])])];
  if (!opts.skipCompleteness) {
    const r = await one<{ documentation_status: string; cpsr_status: string }>(
      `select documentation_status, cpsr_status from public.pif_records where id = $1`,
      [recordId],
    );
    await markSupplied(u.orgId, recordId, r.cpsr_status === 'uploaded_declared_signed');
  }
  const snapshot = opts.snapshot ?? (await snapshotFor(recordId, { content, material }, docs));
  return [
    u.orgId,
    u.userId,
    recordId,
    JSON.stringify(snapshot),
    hash(content),
    hash(material),
    opts.rules ?? 'materiality-v1',
    JSON.stringify(changes),
    docs,
    token,
    opts.confirm ?? true,
    opts.key ?? `gen_${randomUUID()}`,
  ];
}
export async function requestGen(...args: Parameters<typeof requestArgs>) {
  return svc<Record<string, string | boolean | null>>('request_generation', await requestArgs(...args));
}

/**
 * Runs the worker side for one generation: claims its job through claim_jobs (the job is moved to
 * the front of the queue first, so jobs left over by other tests are not picked), then commits or
 * fails it with the lease token.
 */
export async function claimJob(jobId: string) {
  await pool.query(
    `update public.jobs set run_after = (select least(min(run_after), '2000-01-01') - interval '1 second'
                                           from public.jobs where status in ('queued','retry_scheduled'))
      where id = $1 and status in ('queued','retry_scheduled')`,
    [jobId],
  );
  const rows = await asService(
    async (c) => (await c.query(`select * from public.claim_jobs('test-worker', 1, null)`)).rows,
  );
  const job = rows.find((r: { id: string }) => r.id === jobId) as { id: string; lease_token: string } | undefined;
  if (!job) throw new Error('job was not claimed');
  return job;
}

export async function runGeneration(generationJobId: string, outcome: 'success' | 'fail' | 'fatal' = 'success') {
  const g = await one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [generationJobId]);
  const job = await claimJob(g.job_id);
  if (outcome === 'success') {
    return svc<string>('commit_generation', [
      generationJobId,
      job.lease_token,
      `org/${randomUUID()}.pdf`,
      hash(randomUUID()),
      1234,
      JSON.stringify({ template: 'test', pages: 1 }),
    ]);
  }
  return svc<string>('fail_job', [job.id, job.lease_token, 'RENDER_FAILED', 'renderer crashed', outcome === 'fail']);
}
