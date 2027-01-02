/**
 * Fixtures for the charging safeguards of migration 3930 (WP3). Local stack only, synthetic data. Contents
 * and details are short names that stand for the hashes of the materiality module.
 */
import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { PoolClient } from 'pg';
import { assertJobInvariants } from '../chaos/invariants';
import {
  buyPack,
  createPifRecord,
  createUser,
  hash,
  one,
  pool,
  requestArgs,
  requestGen,
  runGeneration,
  sql,
  type ChangeItem,
  type RequestOptions,
  type TestUser,
} from '../integration/db/helpers';

type Q = { query: PoolClient['query'] };
export type Scene = { u: TestUser; rec: string };
export type Answer = {
  outcome: string;
  version_id: string;
  generation_job_id: string;
  charged: boolean;
  credit_source: string | null;
};
export type Preview = {
  token: string;
  outcome: string;
  credit_required: boolean;
  credit_source: string | null;
  existing_version_id: string | null;
  existing_generated: boolean;
  base_version_id: string | null;
  active_attempt: { version_id: string; joins: boolean } | null;
  failed_version_id: string | null;
  paid_rules_versions: string[];
};

/** A new organisation with purchased credits and one record that may be generated. */
export async function scene(credits: 0 | 1 | 5 = 5, u?: TestUser): Promise<Scene> {
  const user = u ?? (await createUser('Charging (fictional)'));
  if (credits) await buyPack(user.orgId, credits === 1 ? 'credits_1' : 'credits_5', credits === 1 ? 129 : 645);
  const { recordId } = await createPifRecord(user.orgId, 'GB', { eligible: true });
  return { u: user, rec: recordId };
}

/** Twenty purchased credits, in four packs so that one can be refunded. */
export async function buy20(orgId: string) {
  for (let i = 0; i < 4; i++) await buyPack(orgId, 'credits_5', 645);
}

export type AskOptions = RequestOptions;
export const ask = async (s: Scene, content: string, material: string, opts: AskOptions = {}) =>
  (await requestGen(s.u, s.rec, content, material, opts)) as unknown as Answer;

/** A public function called as the server on this connection, in the transaction that is open there or in its own. */
export async function svcOn<T = Record<string, unknown>>(c: Q, name: string, args: unknown[]): Promise<T> {
  await c.query('set role service_role');
  try {
    return (await c.query(`select public.${name}(${args.map((_, i) => `$${i + 1}`).join(', ')}) as v`, args)).rows[0].v;
  } finally {
    await c.query('reset role').catch(() => {}); // refused in an aborted transaction; its rollback resets the role
  }
}
/** `ask` on one connection. */
export const askOn = async (c: Q, s: Scene, content: string, material: string, opts: AskOptions = {}) =>
  svcOn<Answer>(c, 'request_generation', await requestArgs(s.u, s.rec, content, material, opts));
export const previewOn = (c: Q, s: Scene, content: string, material: string, changes: ChangeItem[] = []) =>
  svcOn<Preview>(c, 'preview_generation', [
    s.u.orgId,
    s.u.userId,
    s.rec,
    hash(content),
    hash(material),
    JSON.stringify(changes),
  ]);
/** The fingerprint that the request stores and compares (specification 5.1), calculated outside the function. */
export const fingerprint = async (s: Scene, content: string, material: string, token: string, o: AskOptions = {}) =>
  (
    await one<{ f: string }>(
      `select encode(extensions.digest(jsonb_build_array($1::uuid, $2::uuid, $3::uuid, 'version', $4::text, $5::text,
                $6::text, $7::jsonb, $8::boolean, $9::text)::text, 'sha256'), 'hex') as f`,
      [
        s.u.orgId,
        s.u.userId,
        s.rec,
        hash(content),
        hash(material),
        o.rules ?? 'materiality-v1',
        JSON.stringify(o.changes ?? []),
        o.confirm ?? true,
        token.split('.')[1],
      ],
    )
  ).f;

/** Requests and ends the attempt. */
export async function make(
  s: Scene,
  content: string,
  material: string,
  end: 'success' | 'fatal' = 'success',
  opts: AskOptions = {},
) {
  const r = await ask(s, content, material, opts);
  await runGeneration(r.generation_job_id, end);
  return r;
}

export const changed: ChangeItem[] = [{ field: 'name', area: 'product', classification: 'material_change' }];
export const spelling: ChangeItem[] = [{ field: 'name', area: 'product', classification: 'auto_spelling_correction' }];
export const declared = (reason = 'Name was typed wrongly'): ChangeItem[] => [
  { field: 'name', area: 'product', classification: 'declared_correction', reason },
];

export const versionsOf = async (rec: string) =>
  (
    await sql<{ v: string }>(
      `select major_no || '.' || minor_no || ' ' || charge_type || case when generated_at is null then ' -' else '' end as v
         from public.pif_versions where pif_record_id = $1 order by created_at, major_no, minor_no`,
      [rec],
    )
  ).map((r) => r.v);
export const label = async (versionId: string) =>
  (
    await one<{ v: string }>(`select major_no || '.' || minor_no as v from public.pif_versions where id = $1`, [
      versionId,
    ])
  ).v;
export const usedCredits = async (orgId: string) =>
  (
    await one<{ n: number }>(
      `select count(*)::int as n from public.credit_transactions where organisation_id = $1 and type = 'pif_generation'`,
      [orgId],
    )
  ).n;
export const jobOf = async (genId: string) =>
  (await one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [genId])).job_id;
export const attemptStatus = async (genId: string) =>
  (await one<{ status: string }>(`select status::text from public.generation_jobs where id = $1`, [genId])).status;

/** Everything a request may create, for "nothing created". */
export const created = (orgId: string) =>
  one(
    `select (select count(*)::int from public.pif_versions where organisation_id = $1) as versions,
            (select count(*)::int from public.credit_reservations where organisation_id = $1) as reservations,
            (select count(*)::int from public.generation_jobs where organisation_id = $1) as attempts,
            (select count(*)::int from public.jobs where organisation_id = $1) as jobs,
            (select count(*)::int from public.credit_transactions where organisation_id = $1) as ledger,
            (select count(*)::int from public.audit_logs where organisation_id = $1 and action like 'pif.%') as audits,
            (select coalesce(sum(count), 0)::int from public.rate_limit_buckets b
              join public.pif_records r on b.key = 'free_generation:' || r.id where r.organisation_id = $1) as limits`,
    [orgId],
  );

/** Balance, ledger, lots, reservations and jobs agree. */
export async function reconciled(...orgIds: string[]) {
  for (const o of orgIds) expect(await sql(`select * from public.reconcile_lots($1)`, [o])).toEqual([]);
  await assertJobInvariants(orgIds);
}

/** The error of a failing call, with the constraint that refused it. */
export async function refusal(p: Promise<unknown>): Promise<{ message: string; constraint?: string; code?: string }> {
  try {
    await p;
  } catch (e) {
    const { message, constraint, code } = e as Error & { constraint?: string; code?: string };
    return { message, constraint, code };
  }
  throw new Error('expected a refusal');
}

/** Runs `fn` in one transaction as the database owner and commits (deferred checks run at the end). */
export async function owner<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('begin');
    const out = await fn(c);
    await c.query('commit');
    return out;
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}

/** Waits until another connection is waiting for a lock that `c` holds. */
export async function blocked(c: PoolClient, count = 1) {
  const { pid } = (await c.query(`select pg_backend_pid() as pid`)).rows[0];
  for (let i = 0; i < 200; i++) {
    const { n } = await one<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity where datname = current_database() and $1 = any (pg_blocking_pids(pid))`,
      [pid],
    );
    if (n >= count) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('nothing waits for this connection');
}
/** Runs `fn` with an open transaction on a connection of its own, then ends it. After a failure the connection is closed. */
export async function inTransaction<T>(fn: (c: PoolClient) => Promise<T>, end = 'commit'): Promise<T> {
  const c = await pool.connect();
  let done = false;
  try {
    await c.query('begin');
    const out = await fn(c);
    await c.query(end);
    done = true;
    return out;
  } finally {
    c.release(!done);
  }
}
/** Ends the transaction that is open on `c` and gives the connection back, also when `fn` fails. */
export async function holding<T>(c: PoolClient, fn: () => Promise<T>): Promise<T> {
  try {
    const out = await fn();
    await c.query('commit');
    return out;
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}
export async function lockBalance(orgId: string) {
  const c = await pool.connect();
  await c.query('begin');
  await c.query(`select 1 from public.credit_balances where organisation_id = $1 for update`, [orgId]);
  return c;
}

// ---- Rows written directly by the database owner -------------------------------------------------
type VersionValues = {
  content?: string;
  material?: string;
  charge?: 'credit' | 'plan' | 'free_correction' | 'free_minor_revision';
  base?: string | null;
  major: number;
  minor?: number;
  generated?: boolean;
  rules?: string;
  changes?: ChangeItem[];
  snapshot?: string;
};
export async function insertVersion(c: Q, s: Scene, v: VersionValues): Promise<string> {
  return (
    await c.query(
      `insert into public.pif_versions (organisation_id, pif_record_id, major_no, minor_no, snapshot, content_hash,
         material_hash, materiality_rules_version, charge_type, base_version_id, regulatory_profile_id,
         documentation_status, cpsr_status, generated_at, material_changes)
       select organisation_id, id, $2, $3, $10::jsonb, $4, $5, $6, $7, $8, regulatory_profile_id, documentation_status,
              cpsr_status, case when $9 then now() end, $11::jsonb from public.pif_records where id = $1 returning id`,
      [
        s.rec,
        v.major,
        v.minor ?? 0,
        hash(v.content ?? randomUUID()),
        hash(v.material ?? randomUUID()),
        v.rules ?? 'materiality-v1',
        v.charge ?? 'credit',
        v.base ?? null,
        v.generated ?? false,
        v.snapshot ?? '{}',
        JSON.stringify(v.changes ?? []),
      ],
    )
  ).rows[0].id;
}
export async function insertAttempt(
  c: Q,
  s: Scene,
  versionId: string,
  o: {
    rec?: string;
    kind?: string;
    reservation?: string | null;
    status?: string;
    job?: string | null;
    key?: string;
    actor?: string | null;
    fingerprint?: string | null;
  } = {},
): Promise<string> {
  return (
    await c.query(
      `insert into public.generation_jobs (organisation_id, pif_version_id, pif_record_id, kind, reservation_id, status,
         idempotency_key, job_id, requested_by, request_fingerprint)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
      [
        s.u.orgId,
        versionId,
        o.rec ?? s.rec,
        o.kind ?? 'version',
        o.reservation ?? null,
        o.status ?? 'queued',
        o.key ?? `t_${randomUUID()}`,
        o.job ?? null,
        o.actor ?? null,
        o.fingerprint ?? null,
      ],
    )
  ).rows[0].id;
}
/** A reservation row only: balance, lot and ledger are not touched, so its organisation must be thrown away. */
export async function insertReservation(
  c: Q,
  s: Scene,
  versionId: string,
  status: 'held' | 'consumed' | 'released',
): Promise<string> {
  return (
    await c.query(
      `insert into public.credit_reservations (organisation_id, source, pif_version_id, expires_at, idempotency_key,
         status, settled_at) values ($1, 'purchased', $2, now() + interval '1 hour', $3, $4::public.reservation_status,
         case when $4::text = 'held' then null else now() end) returning id`,
      [s.u.orgId, versionId, `t_${randomUUID()}`, status],
    )
  ).rows[0].id;
}
