/**
 * WP3: what migration 3930 adds to each database call, against 3920 (limits of D-R3-4: at most 5 ms and 25 % at p95).
 * Protocol: docs/reviews/wp3-performance-protocol.md. LOCAL stack only, synthetic data only, not part of CI.
 *
 * WP3_PERF=validation  tiny sizes; checks the instrument only, prints and stores no timing
 * WP3_PERF=measure     refused unless WP3_PERF_APPROVED is the SHA-256 of the protocol that the owner approved, and
 *                      every file listed there still has its listed hash
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, expect, it } from 'vitest';
import {
  addMonths,
  applyWithCli,
  cloneDb,
  closeHarness,
  createDb,
  dropDb,
  filesAfterBase,
  hash,
  type Db,
} from './harness';
import { buildScale } from './scale';

const M3930 = '20261225003930_generation_charging.sql';
const PROTOCOL = 'docs/reviews/wp3-performance-protocol.md';
const measuring = process.env.WP3_PERF === 'measure';
const SIZE = measuring
  ? { orgs: 1000, rounds: 4, single: 400, sessions: 8, each: 50, warmup: 10, history: 20 }
  : { orgs: 10, rounds: 2, single: 4, sessions: 3, each: 3, warmup: 1, history: 3 };
const LIMIT = { ms: 5, pct: 25 };
/** Calls that exist only after 3930. */
const NEW = 'request_key_lookup';
const T0 = '2026-03-10T12:00:00.000Z';
type Samples = Record<string, number[]>;
type User = { userId: string; orgId: string };
type Request = { generation_job_id: string; version_id: string; outcome: string };

const sha = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex');
const pct = (xs: number[], p: number) => {
  const a = [...xs].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.ceil((p / 100) * a.length) - 1)];
};
const r3 = (x: number) => Math.round(x * 1000) / 1000;

const claimLocks = new Map<string, Promise<unknown>>();
/** Claims one job (not timed), one after the other per database, so that sessions never take each other's job. */
function claim(db: Db, generation: string) {
  const next = (claimLocks.get(db.name) ?? Promise.resolve()).then(async () => {
    const g = await db.one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [generation]);
    await db.sql(`update public.jobs set run_after = '1990-01-01' where id = $1`, [g.job_id]);
    const { rows } = await db.asService((c) => c.query(`select * from public.claim_jobs('perf', 1, null)`));
    if (rows[0]?.id !== g.job_id) throw new Error('another job was claimed');
    return rows[0] as { id: string; lease_token: string };
  });
  claimLocks.set(
    db.name,
    next.catch(() => {}),
  );
  return next;
}
const commit = (db: Db, generation: string, lease: string) =>
  db.svc('commit_generation', [
    generation,
    lease,
    `org/${randomUUID()}.pdf`,
    'a'.repeat(64),
    1234,
    JSON.stringify({ template: 'perf', pages: 1 }),
  ]);
const key = () => `gen_perf_${randomUUID()}`;

/** The same PIF with another text: the same details (free) or other details (a credit). */
async function nextVersion(db: Db, args: unknown[], details: 'same' | 'other') {
  const next = [...args];
  const snapshot = JSON.parse(args[3] as string);
  snapshot.content = randomUUID();
  if (details === 'other') snapshot.material = randomUUID();
  next[3] = JSON.stringify(snapshot);
  next[4] = hash(snapshot.content);
  next[5] = hash(snapshot.material);
  return reviewed(db, next);
}
/** What the page does before each request: the completeness check and the preview. Never timed. */
async function reviewed(db: Db, a: unknown[]) {
  await db.svc('record_completeness', [a[0], a[2], 'completeness-v1', true, '[]']);
  return [...a.slice(0, 9), (await preview(db, a)).token, ...a.slice(10)];
}
const preview = (db: Db, a: unknown[]) =>
  db.svc<{ token: string }>('preview_generation', [a[0], a[1], a[2], a[4], a[5], a[7]]);

class Batch {
  readonly samples: Samples = {};
  constructor(
    readonly db: Db,
    readonly isNew: boolean,
  ) {}
  async timed<T>(op: string, record: boolean, f: () => Promise<T>): Promise<T> {
    const t = performance.now();
    const v = await f();
    if (record) (this.samples[op] ??= []).push(performance.now() - t);
    return v;
  }
  request(op: string, record: boolean, args: unknown[], k = key()) {
    return this.timed(op, record, () => this.db.svc<Request>('request_generation', [...args, k]));
  }

  /** The eleven D-R3-4 operations: purchased credits. The same calls as perf-rev3.test.ts. */
  async purchased(record: boolean) {
    const { db } = this;
    const u = await db.createUser('WP3 perf purchased');
    const g = await this.timed('grant', record, () =>
      db.svc<{ payment_id: string }>('grant_purchased_credits', [
        u.orgId,
        'credits_10',
        `cs_perf_${randomUUID()}`,
        db.paymentJson(1290),
      ]),
    );
    const [pi, ch, d] = ['pi', 'ch', 'dp'].map((x) => `${x}_perf_${randomUUID()}`);
    await db.svc('link_payment_charge', [g.payment_id, pi, ch]);
    const admin = await db.platformAdmin();
    await this.timed('admin_adjustment', record, () =>
      db.sql(`select app.admin_adjust_credits_impl($1, $2, 1, 'WP3 perf', $3)`, [u.orgId, admin, key()]),
    );
    for (const outcome of ['commit', 'release']) {
      const h = await this.request('purchased_hold', record, await db.prepareGeneration(u));
      const job = await claim(db, h.generation_job_id);
      await this.timed(outcome, record, () =>
        outcome === 'commit'
          ? commit(db, h.generation_job_id, job.lease_token)
          : db.svc('fail_job', [job.id, job.lease_token, 'RENDER_FAILED', 'perf', false]),
      );
    }
    await this.timed('dispute_hold', record, () => db.svc('record_dispute', [pi, ch, d, 'needs_response']));
    await this.timed('dispute_release', record, () => db.svc('record_dispute', [pi, ch, d, 'won']));
    await this.timed('refund', record, () => db.svc('refund_purchase', [g.payment_id, 1, 129, 'perf refund', key()]));
  }

  /** The eleven D-R3-4 operations: subscription credits. Returns the organisation for the expiry. */
  async subscription(record: boolean) {
    const { db } = this;
    const u = await db.createUser('WP3 perf subscription');
    const sub = `sub_perf_${randomUUID()}`;
    const end = addMonths(T0, 1);
    await db.svc('sync_subscription', [u.orgId, sub, 'plan_monthly', 'active', T0, T0, end, false, null]);
    await this.timed('allocation', record, () =>
      db.svc('record_invoice_paid', [u.orgId, sub, `in_perf_${randomUUID()}`, T0, end, db.paymentJson(200)]),
    );
    await this.request('subscription_hold', record, await db.prepareGeneration(u));
    return u;
  }

  /** The calls that 3930 rewrites, in the order a customer meets them, on one new PIF. */
  async generation(u: User, record: boolean) {
    const { db } = this;
    const first = await db.prepareGeneration(u);
    await this.timed('preview, first version', record, () => preview(db, first));
    const k = key();
    const a = await this.request('request, one credit', record, first, k);
    await this.request('request, joins the active attempt', record, await reviewed(db, first));
    await this.request('request, same key again', record, first, k);
    if (this.isNew)
      await this.timed(NEW, record, () => db.svc('generation_request_result', [first[0], first[1], first[2], k]));
    const paid = await claim(db, a.generation_job_id);
    await this.timed('commit, one credit', record, () => commit(db, a.generation_job_id, paid.lease_token));
    await this.request('request, content already generated', record, await reviewed(db, first));
    const minor = await nextVersion(db, first, 'same');
    const b = await this.request('request, free revision', record, minor);
    if (b.outcome !== 'free_minor_revision') throw new Error(`unexpected outcome ${b.outcome}`);
    const free = await claim(db, b.generation_job_id);
    await this.timed('commit, free revision', record, () => commit(db, b.generation_job_id, free.lease_token));
    const c = await this.timed('request, new copy', record, () =>
      db.svc<Request>('request_rerender', [u.orgId, u.userId, a.version_id, key()]),
    );
    const copy = await claim(db, c.generation_job_id);
    await this.timed('failure, new copy', record, () =>
      db.svc('fail_job', [copy.id, copy.lease_token, 'RENDER_FAILED', 'perf', false]),
    );
  }

  /** One PIF with many generated versions: a preview, and a request for one credit that fails and is tried again. */
  async history(next: unknown[], record: boolean) {
    const { db } = this;
    await this.timed('preview, long history', record, () => preview(db, next));
    const r = await this.request('request, long history', record, await reviewed(db, next));
    const job = await claim(db, r.generation_job_id);
    await db.svc('fail_job', [job.id, job.lease_token, 'RENDER_FAILED', 'perf', false]);
  }

  async run(sessions: number, cycles: number) {
    const { db } = this;
    const each = (f: (i: number, session: number) => Promise<void>) =>
      Promise.all(
        Array.from({ length: sessions }, async (_, s) => {
          for (let i = 0; i < cycles; i++) await f(i, s);
        }),
      );
    const rec = (i: number) => i >= SIZE.warmup;
    await db.setClock(null);
    await each((i) => this.purchased(rec(i)));

    // One organisation per session, with credits enough for every cycle.
    const credits = async (n: number) => {
      const u = await db.createUser('WP3 perf generation');
      for (let have = 0; have < n; have += 25) await db.buyPack(u.orgId, 25);
      return u;
    };
    const own = await Promise.all(Array.from({ length: sessions }, () => credits(cycles + SIZE.history)));
    await each((i, s) => this.generation(own[s], rec(i)));

    const long = await Promise.all(
      own.map(async (u) => {
        let args = await db.prepareGeneration(u);
        for (let n = 0; n < SIZE.history; n++) {
          if (n) args = await nextVersion(db, args, 'other');
          const g = await db.svc<Request>('request_generation', [...args, key()]);
          await commit(db, g.generation_job_id, (await claim(db, g.generation_job_id)).lease_token);
        }
        return nextVersion(db, args, 'other');
      }),
    );
    await each((i, s) => this.history(long[s], rec(i)));

    if (sessions > 1) {
      // All sessions in one organisation: they wait for each other at the balance, before and after 3930.
      const shared = await credits(sessions * cycles);
      const ready = await Promise.all(Array.from({ length: sessions * cycles }, () => db.prepareGeneration(shared)));
      await each(async (i, s) => {
        await this.request('request, one organisation', rec(i), ready[s * cycles + i]);
      });
    }

    await db.setClock(T0);
    const subs: { u: User; record: boolean }[][] = Array.from({ length: sessions }, () => []);
    await each(async (i, s) => void subs[s].push({ u: await this.subscription(rec(i)), record: rec(i) }));
    await db.setClock(addMonths(T0, 1).replace('T12', 'T13'));
    await each(async (i, s) => {
      const { u, record } = subs[s][i];
      await this.timed('expiry', record, () => db.svc('ensure_current_allowance', [u.orgId]));
    });
    await db.setClock(null);
    // Nothing of this batch is left for the next one.
    await db.sql(`update public.jobs set run_after = '2090-01-01' where status in ('queued', 'retry_scheduled')`);
    return this.samples;
  }
}

/** The host is quiet: at most 15 % busy, no other test, build or browser, no other active connection. */
async function quiet(db: Db) {
  const cpu = () => {
    const f = readFileSync('/proc/stat', 'utf8').split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
    return { idle: f[3] + f[4], total: f.reduce((x, y) => x + y, 0) };
  };
  const seen: unknown[] = [];
  for (let i = 0; i < 6; i++) {
    if (i) await new Promise((r) => setTimeout(r, 10_000));
    const a = cpu();
    await new Promise((r) => setTimeout(r, 2000));
    const b = cpu();
    const busy = Math.round((1 - (b.idle - a.idle) / (b.total - a.total)) * 1000) / 10;
    const group = execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).trim();
    const others = execFileSync('ps', ['-eo', 'pgid=,stat=,args='], { encoding: 'utf8' })
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && l.split(/\s+/)[0] !== group && !/^\d+\s+Z/.test(l))
      .filter((l) => /(vitest|next (dev|build|start)|\btsc\b|eslint|chrom(e|ium)|supabase (db|start))/.test(l))
      .filter((l) => !/playwright.?mcp/.test(l));
    const active = await db.sql(
      `select datname, left(query, 60) as query from pg_stat_activity
        where state = 'active' and pid <> pg_backend_pid() and backend_type = 'client backend'`,
    );
    seen.push({ at: new Date().toISOString(), busy_pct: busy, others: others.length, active });
    if (busy <= 15 && !others.length && !active.length) return seen;
  }
  throw new Error(`INVALID RUN: the host is not quiet: ${JSON.stringify(seen)}`);
}

const open: Db[] = [];
afterAll(async () => {
  for (const db of open) await dropDb(db);
  await closeHarness();
});

it('every measured call, 3920 against 3930', async () => {
  const out = process.env.WP3_PERF_OUT ?? '';
  if (measuring) {
    expect(out, 'WP3_PERF_OUT').not.toBe('');
    expect(process.env.WP3_PERF_APPROVED, 'the owner approved this protocol').toBe(sha(PROTOCOL));
    const listed = [...readFileSync(PROTOCOL, 'utf8').matchAll(/^\| `([^`]+)` \| `([0-9a-f]{64})` \|$/gm)];
    expect(listed.length).toBeGreaterThanOrEqual(6);
    for (const [, file, expected] of listed) expect(sha(file), file).toBe(expected);
    mkdirSync(out, { recursive: true });
    // `wx`: a second run into the same place is refused.
    writeFileSync(
      path.join(out, 'started.json'),
      JSON.stringify({ at: new Date().toISOString(), size: SIZE, cpus: os.cpus().length, model: os.cpus()[0].model }),
      { flag: 'wx' },
    );
  }

  // The same history on both sides: built once at 3000, copied, then migrated.
  const base = await createDb('wp3_perf_base');
  open.push(base);
  const scale = await buildScale(base, SIZE.orgs);
  const files = await filesAfterBase();
  const { [M3930]: added, ...before } = files;
  expect(added).toBeDefined();
  expect(Object.keys(files).at(-1)).toBe(M3930);
  const dbs: Db[] = [];
  for (const [name, set] of [
    ['wp3_perf_3920', before],
    ['wp3_perf_3930', files],
  ] as const) {
    const db = await cloneDb(base, name);
    open.push(db);
    dbs.push(db);
    const r = await applyWithCli(db, set);
    expect(r.code, r.output).toBe(0);
    await db.setGenerationEnabled(true);
    // Jobs of the history never compete with the measured ones.
    await db.sql(`update public.jobs set run_after = '2090-01-01' where status in ('queued', 'retry_scheduled')`);
  }

  const samples = { single: [{}, {}], concurrent: [{}, {}] } as Record<'single' | 'concurrent', Samples[]>;
  const batches: unknown[] = [];
  for (let round = 0; round < SIZE.rounds; round++)
    for (const mode of ['single', 'concurrent'] as const)
      for (const side of round % 4 === 0 || round % 4 === 3 ? [0, 1] : [1, 0]) {
        const db = dbs[side];
        const checks = measuring ? await quiet(db) : [];
        await db.close();
        db.reopen();
        await db.sql('vacuum analyze');
        const got = await new Batch(db, side === 1).run(
          mode === 'single' ? 1 : SIZE.sessions,
          mode === 'single' ? SIZE.single : SIZE.each,
        );
        for (const [op, xs] of Object.entries(got)) (samples[mode][side][op] ??= []).push(...xs);
        batches.push({ round: round + 1, mode, side: ['3920', '3930'][side], checks, samples: got });
        if (measuring) writeFileSync(path.join(out, 'raw.json'), JSON.stringify(batches));
      }

  const rows = (['single', 'concurrent'] as const).flatMap((mode) => {
    const [b, a] = samples[mode];
    return Object.keys(a).map((op) => {
      const base95 = b[op] ? pct(b[op], 95) : 0;
      const added95 = pct(a[op], 95) - base95;
      const share = base95 ? (added95 / base95) * 100 : null;
      return {
        mode,
        op,
        samples: [b[op]?.length ?? 0, a[op].length],
        ...Object.fromEntries(
          [50, 95, 99].map((p) => [`p${p}`, [b[op] ? r3(pct(b[op], p)) : null, r3(pct(a[op], p))]]),
        ),
        added_p95_ms: r3(added95),
        added_p95_pct: share === null ? null : r3(share),
        pass: added95 <= LIMIT.ms && (share === null || share <= LIMIT.pct),
      };
    });
  });
  const expected = (mode: string) => 11 + 12 + (mode === 'concurrent' ? 1 : 0) + 1;
  for (const mode of ['single', 'concurrent'])
    expect(
      rows.filter((r) => r.mode === mode).map((r) => r.op),
      mode,
    ).toHaveLength(expected(mode));
  if (measuring) writeFileSync(path.join(out, 'result.json'), JSON.stringify({ size: SIZE, scale, rows }, null, 1));
  // The books are correct on both sides.
  for (const db of dbs)
    for (const f of ['reconcile_balances', 'reconcile_lots'])
      expect((await db.asService((c) => c.query(`select * from public.${f}()`))).rows, `${db.name} ${f}`).toEqual([]);

  if (!measuring) {
    console.log(`validation only: ${rows.length} rows, sample counts ${JSON.stringify(rows.map((r) => r.samples))}`);
    return;
  }
  console.table(
    rows.map(({ mode, op, added_p95_ms, added_p95_pct, pass }) => ({ mode, op, added_p95_ms, added_p95_pct, pass })),
  );
  expect(rows.filter((r) => !r.pass)).toEqual([]);
}, 14_400_000);
