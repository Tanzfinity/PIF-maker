/**
 * Stage 7.1 dry-run harness (spec §10). LOCAL stack only, synthetic data only.
 *
 * Every scenario gets its own throwaway database, cloned from `m7_base` (the local database at
 * migration 20261216003000, made by scripts/m7-template.sh). Migration 3100 is applied to it with the
 * Supabase CLI (`supabase migration up --remote=<url>`), which runs the same handler and
 * applyMigrationFile path as `--local` (CLI 3.6.0, commands/migration/up/up.handler.ts). The CLI runs
 * in a temporary workdir holding the repository's migrations up to 3000 plus the file under test,
 * so injected or rollback variants never touch supabase/migrations.
 *
 * The fixture helpers mirror tests/integration/db/helpers.ts, bound to one database, and build
 * history only through the existing SQL functions, one call (one transaction) per step.
 */
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Pool, type PoolClient } from 'pg';

const HOST = process.env.M7_DB_HOST ?? '127.0.0.1:54322';
if (!/^(127\.0\.0\.1|localhost):/.test(HOST))
  throw new Error('The migration harness only runs against a local database.');
const ADMIN_URL = (db: string) => `postgresql://supabase_admin:postgres@${HOST}/${db}`;
const OWNER_URL = (db: string) => `postgresql://postgres:postgres@${HOST}/${db}`;
/** Connections per bound database (8 by default; the scale run (R5) raises it for its parallel generator). */
const POOL_MAX = Number(process.env.M7_POOL_MAX ?? 8);

export const ROOT = path.resolve(import.meta.dirname, '../..');
export const MIGRATION_3100 = '20261216003100_credit_lots.sql';
export const ROLLBACK_3100 = '20261216003100_credit_lots.down.sql';
export const BASE_VERSION = '20261216003000';

export const readRepo = (rel: string) => readFile(path.join(ROOT, rel), 'utf8');
export const migration3100 = () => readRepo(`supabase/migrations/${MIGRATION_3100}`);
export const rollback3100 = () => readRepo(`supabase/rollback/${ROLLBACK_3100}`);

// Stage 7.2 (docs/reviews/milestone-7-stage-2-specification.md): enum values, then rollover and signup.
export const MIGRATION_3200 = '20261216003200_credit_rollover_signup_enums.sql';
export const MIGRATION_3300 = '20261216003300_credit_rollover_signup.sql';
export const ROLLBACK_3300 = '20261216003300_rollover_signup.down.sql';
export const rollback3300 = () => readRepo(`supabase/rollback/${ROLLBACK_3300}`);
/** 3100, 3200 and 3300 as applyWithCli files: the repository state after Stage 7.2. */
export async function stage72Files(): Promise<Record<string, string>> {
  return {
    [MIGRATION_3100]: await migration3100(),
    [MIGRATION_3200]: await readRepo(`supabase/migrations/${MIGRATION_3200}`),
    [MIGRATION_3300]: await readRepo(`supabase/migrations/${MIGRATION_3300}`),
  };
}

/** Every repository migration after 3000, as applyWithCli files (R-1 performance). */
export async function filesAfterBase(): Promise<Record<string, string>> {
  const names = (await readdir(path.join(ROOT, 'supabase', 'migrations'))).filter(
    (f) => f.endsWith('.sql') && f.slice(0, 14) > BASE_VERSION,
  );
  return Object.fromEntries(
    await Promise.all(names.sort().map(async (f) => [f, await readRepo(`supabase/migrations/${f}`)])),
  );
}

const adminPostgres = new Pool({ connectionString: ADMIN_URL('postgres'), max: 2 });

export async function closeHarness() {
  await adminPostgres.end();
}

// ---------------------------------------------------------------------------
// Databases
// ---------------------------------------------------------------------------
export type Db = ReturnType<typeof bind>;

export async function createDb(name: string, template = 'm7_base'): Promise<Db> {
  const db = `m7_${name}`.toLowerCase();
  if (!/^m7_[a-z0-9_]+$/.test(db) || db === 'm7_base') throw new Error(`bad database name ${db}`);
  await adminPostgres.query(`drop database if exists ${db} with (force)`);
  await adminPostgres.query(`create database ${db} template ${template} owner postgres`);
  return bind(db);
}

/** Copies a database (all its connections must be closed first). */
export async function cloneDb(from: Db, name: string): Promise<Db> {
  await from.close();
  const to = await createDb(name, from.name);
  from.reopen();
  return to;
}

export async function dropDb(db: Db) {
  await db.close();
  await adminPostgres.query(`drop database if exists ${db.name} with (force)`);
}

// ---------------------------------------------------------------------------
// The CLI
// ---------------------------------------------------------------------------
export type CliResult = { code: number; output: string; ms: number };

/**
 * Applies pending migrations to `db` with the Supabase CLI. `files` are extra migration files
 * (name -> SQL) placed after the repository's migrations up to 3000.
 */
export async function applyWithCli(db: Db, files: Record<string, string>): Promise<CliResult> {
  const work = await mkdtemp(path.join(tmpdir(), 'm7-cli-'));
  await mkdir(path.join(work, 'supabase', 'migrations'), { recursive: true });
  for (const f of ['config.jsonc', 'templates', 'seed.sql']) {
    await cp(path.join(ROOT, 'supabase', f), path.join(work, 'supabase', f), { recursive: true });
  }
  for (const f of await readdir(path.join(ROOT, 'supabase', 'migrations'))) {
    if (f.endsWith('.sql') && f.slice(0, 14) <= BASE_VERSION) {
      await cp(path.join(ROOT, 'supabase', 'migrations', f), path.join(work, 'supabase', 'migrations', f));
    }
  }
  for (const [name, sql] of Object.entries(files)) {
    await writeFile(path.join(work, 'supabase', 'migrations', name), sql);
  }
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(
      'npx',
      ['supabase', 'migration', 'up', '--workdir', work, `--remote=${OWNER_URL(db.name)}`, '--yes'],
      { cwd: ROOT, env: { ...process.env, DO_NOT_TRACK: '1' } },
    );
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    child.on('close', (code) =>
      resolve({
        code: code ?? -1,
        output: output
          .split('\n')
          .filter((l) => !/posthog|agent-proxy|host that you know|README\.md|^Warning:/i.test(l))
          .join('\n'),
        ms: Date.now() - started,
      }),
    );
  });
}

// ---------------------------------------------------------------------------
// Helpers bound to one database
// ---------------------------------------------------------------------------
export function bind(name: string) {
  // Idle connections are terminated when a throwaway database is dropped WITH (FORCE).
  const quiet = (p: Pool) => (p.on('error', () => {}), p);
  let pool = quiet(new Pool({ connectionString: OWNER_URL(name), max: POOL_MAX }));
  let admin = quiet(new Pool({ connectionString: ADMIN_URL(name), max: 2 }));

  async function sql<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
    return (await pool.query(text, params)).rows as T[];
  }
  async function one<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T> {
    const rows = await sql<T>(text, params);
    if (rows.length !== 1) throw new Error(`expected 1 row, got ${rows.length}: ${text}`);
    return rows[0];
  }
  /** Runs statements as the local superuser (corruption fixtures only, replica mode allowed). */
  async function asAdmin(statements: string[], replica = false) {
    const c = await admin.connect();
    try {
      await c.query('begin');
      if (replica) await c.query(`set local session_replication_role = replica`);
      for (const s of statements) await c.query(s);
      await c.query('commit');
    } catch (e) {
      await c.query('rollback').catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }
  async function asService<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('role', 'service_role', true)`);
      await c.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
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
  async function svc<T = unknown>(fnName: string, args: unknown[]): Promise<T> {
    const ph = args.map((_, i) => `$${i + 1}`).join(', ');
    return asService(async (c) => (await c.query(`select public.${fnName}(${ph}) as v`, args)).rows[0].v as T);
  }
  async function setClock(iso: string | null) {
    if (iso === null) await pool.query('delete from app.clock_override');
    else
      await pool.query(
        `insert into app.clock_override (singleton, fixed_now) values (true, $1)
         on conflict (singleton) do update set fixed_now = excluded.fixed_now`,
        [iso],
      );
  }
  async function setGenerationEnabled(enabled: boolean) {
    await pool.query(`update app.feature_flags set enabled = $1 where key = 'pdf_generation'`, [enabled]);
  }
  async function createUser(orgName = 'M7 dry-run business') {
    const userId = randomUUID();
    await pool.query(
      `insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at)
       values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, $3, now(), now())`,
      [userId, `m7-${userId}@example.test`, JSON.stringify({ organisation_name: orgName })],
    );
    const { organisation_id } = await one<{ organisation_id: string }>(
      `select organisation_id from public.organisation_members where user_id = $1`,
      [userId],
    );
    return { userId, orgId: organisation_id };
  }
  let adminUser: string | null = null;
  async function platformAdmin() {
    if (!adminUser) {
      adminUser = (await createUser('M7 platform admin')).userId;
      await pool.query(`insert into public.platform_admins (user_id) values ($1) on conflict do nothing`, [adminUser]);
    }
    return adminUser;
  }
  const paymentJson = (amountMinor: number) =>
    JSON.stringify({
      amount_subtotal_minor: amountMinor,
      amount_tax_minor: 0,
      amount_total_minor: amountMinor,
      currency: 'GBP',
      tax_mode: 'off',
      customer_country: 'GB',
      customer_type: 'consumer',
    });
  const PACKS: Record<number, [string, number]> = {
    1: ['credits_1', 129],
    5: ['credits_5', 645],
    10: ['credits_10', 1290],
    25: ['credits_25', 3225],
  };
  /** Buys a pack and links a synthetic PaymentIntent and charge (for refunds and disputes). */
  async function buyPack(orgId: string, credits: 1 | 5 | 10 | 25) {
    const [key, amount] = PACKS[credits];
    const session = `cs_m7_${randomUUID()}`;
    const r = await svc<{ payment_id: string }>('grant_purchased_credits', [orgId, key, session, paymentJson(amount)]);
    const pi = `pi_m7_${randomUUID()}`;
    const ch = `ch_m7_${randomUUID()}`;
    await svc('link_payment_charge', [r.payment_id, pi, ch]);
    return { paymentId: r.payment_id, pi, ch, amount };
  }
  async function adjust(orgId: string, quantity: number, reason = 'M7 dry-run adjustment') {
    return svc('admin_adjust_credits', [orgId, await platformAdmin(), quantity, reason, `adj_m7_${randomUUID()}`]);
  }
  async function refundPack(paymentId: string, credits: number, amountMinor = 0, key = `refund_m7_${randomUUID()}`) {
    return svc<Record<string, number | boolean>>('refund_purchase', [
      paymentId,
      credits,
      amountMinor,
      'M7 dry-run refund',
      key,
    ]);
  }
  async function dispute(p: { pi: string; ch: string }, disputeId: string, status: 'needs_response' | 'won' | 'lost') {
    return svc<Record<string, unknown>>('record_dispute', [p.pi, p.ch, disputeId, status]);
  }
  async function subscribe(orgId: string, plan: 'plan_monthly' | 'plan_annual', anchorIso: string) {
    const subId = `sub_m7_${randomUUID()}`;
    const end = addMonths(anchorIso, plan === 'plan_annual' ? 12 : 1);
    await svc('sync_subscription', [orgId, subId, plan, 'active', anchorIso, anchorIso, end, false, null]);
    const inv = await payInvoice(orgId, subId, anchorIso, end, plan === 'plan_annual' ? 1800 : 200);
    return { subId, end, ...inv };
  }
  async function payInvoice(orgId: string, subId: string, startIso: string, endIso: string, amountMinor: number) {
    const invoiceId = `in_m7_${randomUUID()}`;
    const r = await svc<{ payment_id: string }>('record_invoice_paid', [
      orgId,
      subId,
      invoiceId,
      startIso,
      endIso,
      paymentJson(amountMinor),
    ]);
    const pi = `pi_m7_${randomUUID()}`;
    const ch = `ch_m7_${randomUUID()}`;
    await svc('link_payment_charge', [r.payment_id, pi, ch]);
    return { invoiceId, paymentId: r.payment_id, pi, ch, amount: amountMinor };
  }
  async function chargeRefund(p: { pi: string; ch: string }, amountRefundedTotal: number) {
    return svc<Record<string, unknown>>('record_charge_refund', [p.pi, p.ch, amountRefundedTotal, 'M7 dry-run refund']);
  }
  async function ensure(orgId: string) {
    return svc('ensure_current_allowance', [orgId]);
  }

  // PIF fixtures, as tests/integration/db/helpers.ts
  async function createPifRecord(orgId: string) {
    const product = await one<{ id: string }>(
      `insert into public.products (organisation_id, name) values ($1, $2) returning id`,
      [orgId, `M7 product ${randomUUID().slice(0, 8)}`],
    );
    const profile = await one<{ id: string }>(
      `select id from public.regulatory_profiles where market = 'GB' order by version desc limit 1`,
    );
    const rec = await one<{ id: string }>(
      `insert into public.pif_records (organisation_id, product_id, market, regulatory_profile_id)
       values ($1, $2, 'GB', $3) returning id`,
      [orgId, product.id, profile.id],
    );
    const doc = await one<{ id: string }>(
      `insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path,
         original_filename, mime_type, size_bytes, sha256, status, cpsr_signed_declaration, cpsr_assessor_name,
         cpsr_declared_at)
       values ($1, $2, 'cpsr', 'documents', $3, 'CPSR.pdf', 'application/pdf', 1000, $4, 'available', true,
         'Dr A. Assessor (fictional)', now()) returning id`,
      [orgId, rec.id, `${orgId}/${randomUUID()}.pdf`, hash(randomUUID())],
    );
    await pool.query(`update public.pif_records set cpsr_status = 'uploaded_declared_signed' where id = $1`, [rec.id]);
    await svc('record_completeness', [orgId, rec.id, 'completeness-v1', true, '[]']);
    return { recordId: rec.id, cpsrId: doc.id };
  }
  /** The request_generation arguments for a fresh record, without the idempotency key. */
  async function prepareGeneration(u: { userId: string; orgId: string }) {
    const { recordId, cpsrId } = await createPifRecord(u.orgId);
    const content = randomUUID();
    const material = randomUUID();
    const prev = await svc<{ token: string }>('preview_generation', [
      u.orgId,
      u.userId,
      recordId,
      hash(content),
      hash(material),
      '[]',
    ]);
    const r = await one<{ market: string; profile_id: string; version: number }>(
      `select r.market, r.regulatory_profile_id as profile_id, p.version
         from public.pif_records r join public.regulatory_profiles p on p.id = r.regulatory_profile_id where r.id = $1`,
      [recordId],
    );
    const snapshot = {
      content,
      material,
      market: r.market,
      regulatoryProfileId: r.profile_id,
      regulatoryProfileVersion: r.version,
      documents: [{ id: cpsrId }],
    };
    return [
      u.orgId,
      u.userId,
      recordId,
      JSON.stringify(snapshot),
      hash(content),
      hash(material),
      'materiality-v1',
      '[]',
      [cpsrId],
      prev.token,
      true,
    ] as unknown[];
  }
  /** Requests a final generation for a fresh record: holds exactly one credit (hold_credit). */
  async function hold(u: { userId: string; orgId: string }, key = `gen_m7_${randomUUID()}`) {
    const res = await svc<Record<string, string>>('request_generation', [...(await prepareGeneration(u)), key]);
    if (!res.generation_job_id) throw new Error(`no generation: ${JSON.stringify(res)}`);
    return res;
  }
  async function claimJob(jobId: string) {
    await pool.query(
      `update public.jobs set run_after = (select least(min(run_after), '2000-01-01') - interval '1 second'
                                             from public.jobs where status in ('queued','retry_scheduled'))
        where id = $1 and status in ('queued','retry_scheduled')`,
      [jobId],
    );
    const rows = await asService(
      async (c) => (await c.query(`select * from public.claim_jobs('m7-worker', 1, null)`)).rows,
    );
    const job = rows.find((x: { id: string }) => x.id === jobId) as { id: string; lease_token: string } | undefined;
    if (!job) throw new Error('job was not claimed');
    return job;
  }
  /** success = consume the held credit; fatal = the job dies and the credit is released. */
  async function settle(generationJobId: string, outcome: 'success' | 'fatal') {
    const g = await one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [
      generationJobId,
    ]);
    const job = await claimJob(g.job_id);
    if (outcome === 'success') {
      return svc<string>('commit_generation', [
        generationJobId,
        job.lease_token,
        `org/${randomUUID()}.pdf`,
        hash(randomUUID()),
        1234,
        JSON.stringify({ template: 'm7', pages: 1 }),
      ]);
    }
    return svc<string>('fail_job', [job.id, job.lease_token, 'RENDER_FAILED', 'M7 dry-run failure', false]);
  }
  async function consume(u: { userId: string; orgId: string }, key?: string) {
    const r = await hold(u, key);
    await settle(r.generation_job_id, 'success');
    return r;
  }
  async function release(u: { userId: string; orgId: string }, key?: string) {
    const r = await hold(u, key);
    await settle(r.generation_job_id, 'fatal');
    return r;
  }

  return {
    name,
    url: OWNER_URL(name),
    get pool() {
      return pool;
    },
    async close() {
      await pool.end().catch(() => {});
      await admin.end().catch(() => {});
    },
    reopen() {
      pool = quiet(new Pool({ connectionString: OWNER_URL(name), max: POOL_MAX }));
      admin = quiet(new Pool({ connectionString: ADMIN_URL(name), max: 2 }));
    },
    sql,
    one,
    asAdmin,
    asService,
    svc,
    setClock,
    setGenerationEnabled,
    createUser,
    platformAdmin,
    buyPack,
    adjust,
    refundPack,
    dispute,
    subscribe,
    payInvoice,
    chargeRefund,
    ensure,
    createPifRecord,
    prepareGeneration,
    paymentJson,
    hold,
    settle,
    consume,
    release,
  };
}

export const hash = (s: string) => createHash('sha256').update(s).digest('hex');

export const addMonths = (iso: string, n: number) => {
  const d = new Date(iso);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString();
};
export const plusMs = (iso: string, ms: number) => new Date(new Date(iso).getTime() + ms).toISOString();
export const HOUR = 3_600_000;

// ---------------------------------------------------------------------------
// Evidence (spec §10.4, R3 (a)-(d))
// ---------------------------------------------------------------------------
export async function schemaDump(db: Db): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', [
      'exec',
      process.env.M7_DB_CONTAINER ?? 'supabase_db_pif-studio',
      'pg_dump',
      '-U',
      'supabase_admin',
      '-d',
      db.name,
      '--schema-only',
      '--schema=public',
      '--schema=app',
      // pg_dump 17 writes a random \restrict key per dump unless one is given.
      '--restrict-key=m7dryrun',
    ]);
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(err))));
  });
}

/** Definitions of every function in public and app, keyed by signature. */
export async function functionDefs(db: Db): Promise<Record<string, string>> {
  const rows = await db.sql<{ sig: string; def: string }>(
    `select p.oid::regprocedure::text as sig, pg_get_functiondef(p.oid) as def
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public', 'app') and p.prokind in ('f', 'p')
      order by 1`,
  );
  return Object.fromEntries(rows.map((r) => [r.sig, r.def]));
}

const FP = (table: string, order: string, exclude = '') =>
  `select count(*)::int as n, encode(sha256(convert_to(coalesce(string_agg((to_jsonb(t)${exclude})::text, E'\\n' order by ${order}), ''), 'UTF8')), 'hex') as fp from public.${table} t`;

/**
 * (c): C0, ledger fingerprints (global and per organisation) and table fingerprints.
 * credit_reservations is compared without grant_id and updated_at: the §2.4 backfill is an UPDATE,
 * and the table's set_updated_at trigger stamps updated_at (spec §2.4 allows this update).
 * credit_reservations_full keeps updated_at, for the byte-identity checks of failed attempts (R3).
 */
/** (c) detail:  (global and per organisation) and table fingerprints. */
export async function dataFingerprints(db: Db) {
  await db.sql(`set timezone = 'UTC'`);
  const c = await db.pool.connect();
  try {
    await c.query(`set timezone = 'UTC'`);
    const q = async (s: string) => (await c.query(s)).rows;
    const columns = (
      await q(
        `select array_agg(column_name::text order by column_name::text collate "C") as cols
           from information_schema.columns where table_schema = 'public' and table_name = 'credit_transactions'`,
      )
    )[0].cols;
    const ledgerPerOrg = await q(
      `select t.organisation_id, count(*)::int as n,
              encode(sha256(convert_to(string_agg((to_jsonb(t) - 'grant_id')::text, E'\\n' order by t.id), 'UTF8')), 'hex') as fp
         from public.credit_transactions t group by 1 order by 1`,
    );
    const out: Record<string, unknown> = {
      columns,
      ledger_global: (await q(FP('credit_transactions', 't.id', " - 'grant_id'")))[0],
      ledger_per_org: ledgerPerOrg,
    };
    out.credit_reservations_full = (await q(FP('credit_reservations', 't.id', " - 'grant_id'")))[0];
    for (const [t, order, ex] of [
      ['credit_balances', 't.organisation_id', ''],
      ['subscription_allowances', 't.id', ''],
      ['credit_reservations', 't.id', " - 'grant_id' - 'updated_at'"],
      ['payments', 't.id', ''],
      ['audit_logs', 't.id', ''],
    ] as const) {
      out[t] = (await q(FP(t, order, ex)))[0];
    }
    return out;
  } finally {
    c.release();
  }
}

export async function migrationVersions(db: Db) {
  return (
    await db.sql<{ version: string }>(`select version from supabase_migrations.schema_migrations order by version`)
  ).map((r) => r.version);
}

/** Objects 3100 creates; all must be absent after a failed attempt. */
export async function lotObjects(db: Db) {
  return db.one<{ grants: string | null; enum: number; res_col: number; tx_col: number; ledger_fn: number }>(
    `select to_regclass('public.credit_grants')::text as grants,
            (select count(*)::int from pg_type where typname = 'credit_grant_source') as enum,
            (select count(*)::int from information_schema.columns
              where table_schema = 'public' and table_name = 'credit_reservations' and column_name = 'grant_id') as res_col,
            (select count(*)::int from information_schema.columns
              where table_schema = 'public' and table_name = 'credit_transactions' and column_name = 'grant_id') as tx_col,
            (select count(*)::int from pg_proc where proname = 'ledger_grant_id') as ledger_fn`,
  );
}

/** Locks or open transactions left in this database by any other session. */
export async function leftovers(db: Db) {
  return db.sql(
    `select a.pid, a.state, a.application_name, l.mode, l.relation::regclass::text as rel
       from pg_stat_activity a left join pg_locks l on l.pid = a.pid and l.locktype = 'relation'
      where a.datname = current_database() and a.pid <> pg_backend_pid()
        and (a.state like 'idle in transaction%' or (l.mode is not null and l.relation::regclass::text like 'public.%'))`,
  );
}

export async function evidence(db: Db) {
  return {
    schema: hash(await schemaDump(db)),
    functions: hash(JSON.stringify(await functionDefs(db))),
    data: await dataFingerprints(db),
    versions: await migrationVersions(db),
  };
}

/** Injects `do $$ begin raise exception '<tag>'; end $$;` immediately before `marker`. */
export function inject(sql: string, marker: string, tag: string, extra = '') {
  const at = sql.indexOf(marker);
  if (at < 0 || sql.indexOf(marker, at + 1) >= 0) throw new Error(`marker not unique: ${marker}`);
  return `${sql.slice(0, at)}${extra}do $$ begin raise exception '${tag}'; end $$;\n\n${sql.slice(at)}`;
}

export const uuid = randomUUID;

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
/**
 * Replaces every UUID that is not in `stable` (rows that existed before the compared operations,
 * identical in both copies) by a positional token, so results of the same operation on two
 * databases can be compared although new rows get random ids.
 */
export function normalise(value: unknown, stable: Set<string>): unknown {
  const seen = new Map<string, string>();
  const text = JSON.stringify(value).replace(UUID_RE, (u) => {
    if (stable.has(u)) return u;
    if (!seen.has(u)) seen.set(u, `<new-${seen.size}>`);
    return seen.get(u)!;
  });
  return JSON.parse(text);
}

/** Every UUID present in the credit and billing tables now (the "stable" set for normalise). */
export async function stableIds(db: Db) {
  const rows = await db.sql<{ id: string }>(
    `select id::text from public.organisations union all select id::text from auth.users
     union all select id::text from public.payments union all select id::text from public.subscriptions
     union all select id::text from public.subscription_allowances union all select id::text from public.credit_reservations
     union all select id::text from public.credit_transactions union all select id::text from public.generation_jobs
     union all select id::text from public.jobs union all select id::text from public.pif_records
     union all select id::text from public.pif_documents union all select id::text from public.products
     union all select id::text from public.pif_versions`,
  );
  return new Set(rows.map((r) => r.id));
}
