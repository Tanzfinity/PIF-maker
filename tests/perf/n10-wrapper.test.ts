/**
 * N10-1 performance instrument, revision 2 (OQ-5, Option C). LOCAL disposable stack only, synthetic data
 * only, never in CI. Protocol: docs/reviews/n10-1-performance-protocol.md (revision 2). Analysis:
 * scripts/n10-perf/analyse.mjs. Pure checks: scripts/n10-perf/guard.mjs. This file computes no verdict.
 *
 * Refusals before any database or Auth work, in this order (header guard):
 *   1. CI is set;
 *   2. the four connection variables are not all set explicitly in the operator's environment, or do
 *      not point at the disposable stack (pinned ports 55321/55322; never 54321/54322/54324), or the keys
 *      are not anon / service_role JWTs (checked before any module that reads .env.local is imported);
 *   3. the evidence directory already exists;
 *   4. any frozen file differs from the SHA-256 listed in the protocol (§9);
 *   5. a PT row still reads TBD;
 *   6. N10_PERF_APPROVED is not the SHA-256 of the protocol file.
 * Then, read-only and still before the evidence directory exists (protocol §3):
 *   7. the database state (migration 3880, three switches off, six pinned function definitions);
 *   8. no artefact of an earlier run on this database;
 *   9. the database and the API are one stack, the service key is accepted and the anon key is not.
 *
 * Measured per protocol §4–§5: for admin_adjust_credits (15-minute TOTP freshness) and cancel_job
 * (non-existent job id: a NO-OP business body), the series
 *   impl     app.<fn>_impl as the database owner (`begin` / call / `commit`);
 *   wrapper  the public wrapper as PostgREST runs it: `begin; set local role authenticated;
 *            select set_config('request.jwt.claims', …, true)` / call / `commit`;
 *   rest     the wrapper through PostgREST with the real access token (informational).
 * Four rounds; TOTP re-verified before each round outside the timed calls; ten warm-up iterations per
 * series per round; 400 single-session samples per series per round; eight concurrent sessions, each with
 * its own organisation and dedicated connection, 50 steps each per series per round. Every raw sample is
 * kept with a unique sequence number; none is removed. Any failure writes INVALID.json and stops the run.
 * The database state is checked again before COMPLETED.json; a change invalidates the run.
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cpus, freemem, loadavg, release, totalmem, type as osType } from 'node:os';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';
import { describe, expect, it } from 'vitest';
import * as G from '../../scripts/n10-perf/guard.mjs';

const PROTOCOL = 'docs/reviews/n10-1-performance-protocol.md';
const OUT = 'docs/reviews/evidence/n10-1-perf';
const SIZES = { rounds: 4, warmup: 10, single: 400, sessions: 8, concurrentSteps: 50, rest: 400 } as const;
const FNS = ['admin_adjust_credits', 'cancel_job'] as const;
type Fn = (typeof FNS)[number];
type Series = 'impl' | 'wrapper';
type DbState = { latest_migration: string; switches: Record<string, boolean>; functions: { sig: string; md5: string }[] };

const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

/** Every refusal of the header, before any database or Auth work. Returns the approved protocol hash. */
function guard() {
  if (process.env.CI) throw new Error('refused: never in CI (protocol §3); no measurement taken');
  // The operator's own environment, before any module that loads .env.local is imported (R2-03, R2-10).
  const envProblems = G.checkEnvironment(process.env);
  if (envProblems.length)
    throw new Error(`refused: environment is not the explicitly supplied disposable stack (${envProblems.join('; ')}) (protocol §3); no measurement taken`);
  if (existsSync(OUT))
    throw new Error(`refused: ${OUT} exists; an earlier run is never repeated without the owner's written approval (protocol §7); no measurement taken`);
  const text = readFileSync(PROTOCOL, 'utf8');
  const frozen = [...text.matchAll(/^\| `([^`]+)` \| `([0-9a-f]{64})` \|$/gm)].map((m) => [m[1], m[2]] as const);
  if (frozen.length === 0) throw new Error('refused: the protocol lists no frozen files (§9); no measurement taken');
  for (const [f, h] of frozen)
    if (sha256(readFileSync(f)) !== h) throw new Error(`refused: ${f} differs from the frozen hash (protocol §9); no measurement taken`);
  const rows = [...text.matchAll(/^\| (PT-\d) \|([^\n]*)$/gm)];
  if (rows.length !== 5 || rows.some((r) => /TBD/.test(r[2])))
    throw new Error('refused: thresholds are not all set (TBD in the protocol); no measurement taken');
  const sha = sha256(text);
  if (process.env.N10_PERF_APPROVED !== sha)
    throw new Error('refused: N10_PERF_APPROVED is not the SHA-256 of the approved protocol; no measurement taken');
  return { sha, frozen: Object.fromEntries(frozen) };
}

/** The database state (protocol §3), read-only. */
async function readState(cl: Client): Promise<DbState> {
  const latest = (await cl.query(G.STATE_SQL.migration)).rows[0].v as string;
  const flags = (await cl.query(G.STATE_SQL.switches)).rows as { key: string; enabled: boolean }[];
  const functions = (await cl.query(G.STATE_SQL.functions)).rows as { sig: string; md5: string }[];
  return { latest_migration: latest, switches: Object.fromEntries(flags.map((f) => [f.key, f.enabled])), functions };
}

/** CPU idle share between two /proc/stat readings (recorded only; protocol §3). */
function cpuTimes() {
  const f = readFileSync('/proc/stat', 'utf8').split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
  return { idle: f[3] + (f[4] ?? 0), total: f.reduce((a, b) => a + b, 0) };
}

describe('N10 wrapper performance (OQ-5, protocol revision 2)', () => {
  it('measures impl, wrapper and REST in four rounds and keeps every raw sample', async () => {
    const approval = guard(); // throws before any database or Auth work
    const dbUrl = process.env.TEST_DATABASE_URL!;
    const apiUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!.replace(/\/$/, '');
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;

    // Imported only after the guard: these modules connect to the local stack. They read .env.local,
    // which never overrides a variable already set, and all four were checked as set above.
    const s = await import('../integration/db/n10-support');
    const { pool } = await import('../integration/db/helpers');
    // .env.local may have added keys that were not set (for example PG*): check the environment again before any connection.
    const envAfterImport = G.checkEnvironment(process.env);
    if (envAfterImport.length) {
      await pool.end();
      throw new Error(`refused: environment changed after loading support modules (${envAfterImport.join('; ')}) (protocol §3); no measurement taken`);
    }

    // Read-only pre-checks (§3, §7), before the evidence directory exists.
    const check = new Client({ connectionString: dbUrl });
    let stateAtStart: DbState;
    try {
      await check.connect();
      // Every pre-check query runs in one read-only transaction, rolled back at the end.
      await check.query('begin transaction read only');
      stateAtStart = await readState(check);
      const stateProblems = G.checkDatabaseState(stateAtStart);
      if (stateProblems.length) throw new Error(`refused: database state (${stateProblems.join('; ')}) (protocol §3); no measurement taken`);
      const artefacts = (await check.query(G.ARTEFACT_SQL)).rows[0];
      const artefactProblems = G.checkArtefacts(artefacts);
      if (artefactProblems.length) throw new Error(`refused: ${artefactProblems.join('; ')} (protocol §7); no measurement taken`);
      const get = async (p: string, key: string) => {
        const r = await fetch(`${apiUrl}${p}`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
        let body: unknown = null;
        try {
          body = await r.json();
        } catch {
          /* not JSON */
        }
        return { status: r.status, body };
      };
      // One stack (§3): three Auth-readable users chosen by the database, each looked up in Auth by id with the
      // service key and the anon key (GET only), then re-read in the database; plus an id absent from the database.
      const health = await get('/auth/v1/health', anonKey);
      const selected = (await check.query(G.STACK_SELECT_SQL)).rows as { pick: string; id: string; email: string }[];
      const service: { status: number; body: unknown }[] = [];
      const anon: { status: number; body: unknown }[] = [];
      for (const u of selected) {
        service.push(await get(`/auth/v1/admin/users/${encodeURIComponent(u.id)}`, serviceKey));
        anon.push(await get(`/auth/v1/admin/users/${encodeURIComponent(u.id)}`, anonKey));
      }
      const confirmed = (await check.query(G.STACK_CONFIRM_SQL, [selected.map((u) => u.id)])).rows as { id: string; email: string }[];
      const absentId = randomUUID();
      const absent = {
        id: absentId,
        dbCount: (await check.query(G.ABSENT_SQL, [absentId])).rows[0].n as number,
        status: (await get(`/auth/v1/admin/users/${absentId}`, serviceKey)).status,
      };
      const stackProblems = G.checkSameStack({ health: health.status, selected, service, anon, confirmed, absent });
      await check.query('rollback');
      if (stackProblems.length) throw new Error(`refused: ${stackProblems.join('; ')} (protocol §3); no measurement taken`);
    } catch (e) {
      await pool.end().catch(() => {});
      throw e;
    } finally {
      await check.end().catch(() => {});
    }

    mkdirSync(OUT, { recursive: false });
    const started_at = new Date().toISOString();
    writeFileSync(path.join(OUT, 'STARTED.json'), JSON.stringify({ started_at, protocol_sha256: approval.sha }, null, 2));
    const raw: { seq: number; t_start_ms: number; fn: Fn; series: Series | 'rest'; mode: 'single' | 'concurrent'; round: number; i: number; session: number; ms: number }[] = [];
    const rounds: Record<string, unknown>[] = [];
    const clients: Client[] = [];
    const t0Run = performance.now();
    let env: Record<string, unknown> = {};
    const push = (r: Omit<(typeof raw)[number], 'seq'>) => raw.push({ seq: raw.length, ...r });
    try {
      // Fixture (untimed): one pinned administrator; one organisation per concurrent session (the first
      // also serves the single-session series).
      const admin = await s.newUser('perf-admin');
      await s.grant(admin.id);
      const c = await s.signIn(admin.email);
      const factor = await s.enrolVerify(c);
      await s.pin(admin.id, factor.factorId, 'N10 performance instrument (protocol revision 2)');
      const orgs: string[] = [];
      for (let k = 0; k < SIZES.sessions; k++) orgs.push(await s.orgOf((await s.newUser(`perf-org${k}`)).id));

      for (let k = 0; k < SIZES.sessions; k++) {
        const cl = new Client({ connectionString: dbUrl });
        await cl.connect();
        clients.push(cl);
      }
      const pg = (await clients[0].query(`select version() v, current_setting('server_version') sv`)).rows[0];
      const settings = (
        await clients[0].query(
          `select name, setting from pg_settings where name in ('shared_buffers','work_mem','max_connections','synchronous_commit','fsync','jit') order by name`,
        )
      ).rows;
      const git = (args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
      env = {
        label: 'N10-1 performance, protocol revision 2',
        started_at,
        protocol_sha256: approval.sha,
        approved_sha256: process.env.N10_PERF_APPROVED,
        frozen: approval.frozen,
        sizes: SIZES,
        git_head: git(['rev-parse', 'HEAD']),
        git_status_lines: git(['status', '--porcelain']).split('\n').filter(Boolean).length,
        host: { os: osType(), release: release(), cpu: cpus()[0]?.model, cpus: cpus().length, totalmem: totalmem(), freemem_at_start: freemem(), loadavg_at_start: loadavg() },
        node: process.version,
        postgres: { version: pg.v, server_version: pg.sv, settings },
        database: stateAtStart,
        stack: { database_port: Number(new URL(dbUrl).port), api_port: Number(new URL(apiUrl).port), environment_checked: true, same_stack_checked: true, artefacts_checked: true },
      };
      writeFileSync(path.join(OUT, 'environment.json'), JSON.stringify({ ...env, rounds }, null, 2));

      let claims = '';
      let token = '';
      const begin = (series: Series, cl: Client) =>
        series === 'impl'
          ? cl.query('begin')
          : cl.query(`begin; set local role authenticated; select set_config('request.jwt.claims', ${cl.escapeLiteral(claims)}, true)`);
      const call = (fn: Fn, series: Series, cl: Client, org: string) => {
        const key = `n10perf_${randomUUID()}`;
        if (fn === 'admin_adjust_credits')
          return series === 'impl'
            ? cl.query(`select app.admin_adjust_credits_impl($1, $2, 1, 'N10 perf', $3) v`, [org, admin.id, key])
            : cl.query(`select public.admin_adjust_credits($1, 1, 'N10 perf', $2) v`, [org, key]);
        return series === 'impl'
          ? cl.query(`select app.cancel_job_impl($1, $2, 'N10 perf') v`, [randomUUID(), admin.id])
          : cl.query(`select public.cancel_job($1, 'N10 perf') v`, [randomUUID()]);
      };
      let lastAdjust = 0;
      async function once(fn: Fn, series: Series, cl: Client, org: string) {
        const start = performance.now();
        let v: unknown;
        try {
          await begin(series, cl);
          v = (await call(fn, series, cl, org)).rows[0].v;
          await cl.query('commit');
        } catch (e) {
          await cl.query('rollback').catch(() => {});
          throw e;
        }
        const ms = performance.now() - start;
        // Expected results: a new adjustment (never an idempotent duplicate); a no-op cancel returns false.
        if (fn === 'admin_adjust_credits') {
          if ((v as { duplicate?: unknown } | null)?.duplicate !== false) throw new Error('admin_adjust_credits did not apply a new adjustment');
          lastAdjust = Date.now();
        } else if (v !== false) throw new Error('cancel_job did not return false (the measured path must be the no-op)');
        return { ms, t_start_ms: start - t0Run };
      }
      const orderOf = (i: number, round: number): Series[] => ((i + round) % 2 === 0 ? ['impl', 'wrapper'] : ['wrapper', 'impl']);
      const serverNow = async () => ((await clients[0].query(`select clock_timestamp() t`)).rows[0].t as Date).toISOString();

      for (let round = 0; round < SIZES.rounds; round++) {
        // TOTP re-verification outside the timed calls; CPU idle recorded over the wait (§3, §5).
        const cpu0 = cpuTimes();
        await s.reverify(c, factor);
        const cpu1 = cpuTimes();
        const verified_at = new Date().toISOString();
        token = await s.token(c);
        const cls = s.claimsOf(token);
        claims = JSON.stringify(cls);
        // The time the wrapper's freshness check actually reads (3880, require_platform_admin_session step 7).
        const server_verified_at = (
          await clients[0].query(
            `select max(updated_at) t from auth.mfa_amr_claims where session_id = $1 and authentication_method = 'totp'`,
            [cls.session_id],
          )
        ).rows[0].t as Date | null;
        // Server clock just before the first timed call, and just after the last call of the round (R2-06).
        const measure_started_at = await serverNow();
        const fnOrder: Fn[] = round % 2 === 0 ? [...FNS] : [...FNS].reverse();
        for (const fn of fnOrder) {
          // Single session (session 0, its organisation).
          for (let i = 0; i < SIZES.warmup; i++) for (const se of orderOf(i, round)) await once(fn, se, clients[0], orgs[0]);
          for (let i = 0; i < SIZES.single; i++)
            for (const se of orderOf(i, round)) {
              const r = await once(fn, se, clients[0], orgs[0]);
              push({ t_start_ms: r.t_start_ms, fn, series: se, mode: 'single', round, i, session: 0, ms: r.ms });
            }
          // Concurrent: eight sessions, each its own organisation and connection, one series per step.
          for (let i = 0; i < SIZES.warmup + SIZES.concurrentSteps; i++)
            for (const se of orderOf(i, round)) {
              const rs = await Promise.all(clients.map((cl, k) => once(fn, se, cl, orgs[k])));
              if (i >= SIZES.warmup)
                rs.forEach((r, k) => push({ t_start_ms: r.t_start_ms, fn, series: se, mode: 'concurrent', round, i: i - SIZES.warmup, session: k, ms: r.ms }));
            }
        }
        // REST block (informational, after the decisive series).
        for (const fn of fnOrder)
          for (let i = 0; i < SIZES.warmup + SIZES.rest; i++) {
            const start = performance.now();
            const r =
              fn === 'admin_adjust_credits'
                ? await s.rpcRaw(fn, { p_org: orgs[0], p_quantity: 1, p_reason: 'N10 perf', p_key: `n10perf_${randomUUID()}` }, token)
                : await s.rpcRaw(fn, { p_job_id: randomUUID(), p_reason: 'N10 perf' }, token);
            const ms = performance.now() - start;
            if (r.status !== 200) throw new Error(`REST ${fn} returned HTTP ${r.status}`);
            if (fn === 'admin_adjust_credits') {
              if ((r.body as { duplicate?: unknown } | null)?.duplicate !== false) throw new Error('REST admin_adjust_credits did not apply a new adjustment');
              lastAdjust = Date.now();
            } else if (r.body !== false) throw new Error('REST cancel_job did not return false (the measured path must be the no-op)');
            if (i >= SIZES.warmup) push({ t_start_ms: start - t0Run, fn, series: 'rest', mode: 'single', round, i: i - SIZES.warmup, session: 0, ms });
          }
        const round_ended_at = await serverNow();
        rounds.push({
          round: round + 1,
          verified_at,
          server_verified_at: server_verified_at ? new Date(server_verified_at).toISOString() : null,
          measure_started_at,
          round_ended_at,
          last_adjust_at: new Date(lastAdjust).toISOString(),
          function_order: fnOrder,
          cpu_idle_pct_during_verify_wait: (100 * (cpu1.idle - cpu0.idle)) / Math.max(1, cpu1.total - cpu0.total),
          loadavg_at_end: loadavg(),
        });
        writeFileSync(path.join(OUT, 'environment.json'), JSON.stringify({ ...env, rounds }, null, 2));
        // Samples so far, so that an interrupted run keeps them (it stays NOT COMPLETED, §7).
        writeFileSync(path.join(OUT, 'raw.json'), JSON.stringify(raw));
      }
      // Database state again, immediately before completion (R2-04): any change invalidates the run.
      const stateAtEnd = await readState(clients[0]);
      const endProblems = G.checkDatabaseState(stateAtEnd);
      if (endProblems.length || !G.sameState(stateAtStart, stateAtEnd))
        throw new Error(`database state changed during the run (${endProblems.join('; ') || 'differs from the start'})`);
      const rawText = JSON.stringify(raw);
      const envText = JSON.stringify({ ...env, rounds, database_at_end: stateAtEnd, finished_at: new Date().toISOString() }, null, 2);
      writeFileSync(path.join(OUT, 'raw.json'), rawText);
      writeFileSync(path.join(OUT, 'environment.json'), envText);
      const completedText = JSON.stringify(
        { completed_at: new Date().toISOString(), samples: raw.length, raw_sha256: sha256(rawText), environment_sha256: sha256(envText) },
        null,
        2,
      );
      writeFileSync(path.join(OUT, 'COMPLETED.json'), completedText);
      // For the run log (R2-11): the operator copies these into the owner report at once. They are
      // recorded outside the evidence directory; the hashes inside COMPLETED.json show only consistency.
      console.log(`N10 perf evidence: raw.json ${sha256(rawText)} environment.json ${sha256(envText)} COMPLETED.json ${sha256(completedText)}`);
    } catch (e) {
      // Invalid run (§7): recorded, never repeated silently. The message carries no token or key.
      const message = String((e as Error)?.message ?? e).replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[token]');
      writeFileSync(path.join(OUT, 'raw.json'), JSON.stringify(raw));
      writeFileSync(path.join(OUT, 'INVALID.json'), JSON.stringify({ at: new Date().toISOString(), samples_before_failure: raw.length, error: message }, null, 2));
      throw e;
    } finally {
      await Promise.all(clients.map((cl) => cl.end().catch(() => {})));
      await pool.end().catch(() => {});
    }
    expect(raw.length).toBeGreaterThan(0);
  }, 7_200_000);
});
