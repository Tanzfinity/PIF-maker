/**
 * WP3: what migration 3930 adds to each database call, against 3920. Second instrument, for the replacement protocol
 * docs/reviews/wp3-performance-protocol-2.md (the first one, perf-3930.test.ts, stays as it is and defines the calls).
 * LOCAL stack only, invented data only, never in CI: without WP3_PERF2 nothing here runs.
 *
 * WP3_PERF2=measure  refused unless every condition of protocol §8 is met; writes to the fixed evidence folder
 * WP3_PERF2=trial    tiny sizes, a folder outside the repository, invented times: no real time is shown or stored, and
 *                    the outcome is never a result about 3930
 */
import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { Books, checkSide, connect, different, historyTotals, readBooks } from '../../scripts/wp3-perf-2/check.mjs';
import * as core from '../../scripts/wp3-perf-2/core.mjs';
import * as host from '../../scripts/wp3-perf-2/host.mjs';
import * as maintenance from '../../scripts/wp3-perf-2/maintenance.mjs';
import {
  addMonths,
  applyWithCli,
  BASE_VERSION,
  cloneDb,
  closeHarness,
  createDb,
  dropDb,
  filesAfterBase,
  hash,
  type Db,
} from './harness';
import { buildScale, type ScaleExpect } from './scale';

const M3930 = '20261225003930_generation_charging.sql';
const T0 = '2026-03-10T12:00:00.000Z';
const LATER = addMonths(T0, 1).replace('T12', 'T13');

type Side = 'before' | 'after';
type Mode = 'single' | 'concurrent';
type User = { userId: string; orgId: string };
type Answer = Record<string, unknown>;
type Reason = { case: string; [k: string]: unknown };
type Size = {
  orgs: number;
  rounds: number;
  history: number;
  warmup: number;
  lead: number;
  reserve: number;
  reserve_expiry: number;
  packs: { single: number; concurrent: number; shared: number };
  prepared: number;
  single: { sessions: number; blocks: number; recorded: number };
  concurrent: { sessions: number; blocks: number; recorded: number };
  large: {
    chars: readonly number[];
    single: { blocks: number; recorded: number };
    concurrent: { blocks: number; recorded: number };
  };
};
type Step = { round: number; mode: Mode; phase: string; block: number; side: Side };
type Used = { largest_in_one_session: number; total: number };
type Spare = Record<string, { allowed_per_session_and_block: number } & Record<Side, Used>>;
type Hook = (point: string, x: Record<string, unknown>) => unknown;
type Trial = {
  dir: string;
  size?: Partial<Size>;
  quiet?: { wait: number; sample: number; pause: number };
  timeout_ms?: number;
  /** Quiet readings before the start (§7.1): number, pause and limit of a trial. */
  start?: { readings: number; pause: number; limit_ms: number };
  hook?: string;
  keep?: boolean;
};

const SIDES: Side[] = ['before', 'after'];
const MODE = process.env.WP3_PERF2;
const REAL = MODE === 'measure';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const key = () => `gen_perf_${randomUUID()}`;

class Fault extends Error {
  constructor(
    readonly fault: string,
    message: string,
    readonly more: Answer = {},
  ) {
    super(message);
  }
}
/** A session stops at its next call because the run has ended. */
class Stopped extends Error {}

/** Trials can never reach the sizes of a measurement. Only the untimed history may have its full size (rehearsal). */
function trialSize(t: Trial): Size {
  const s: Size = {
    orgs: 10,
    rounds: 2,
    history: 3,
    warmup: 1,
    lead: 1,
    reserve: 20,
    reserve_expiry: 100,
    packs: { single: 1, concurrent: 1, shared: 1 },
    prepared: 2,
    single: { sessions: 1, blocks: 2, recorded: 1 },
    concurrent: { sessions: 3, blocks: 2, recorded: 1 },
    large: { chars: [14_000, 130_000], single: { blocks: 2, recorded: 1 }, concurrent: { blocks: 2, recorded: 1 } },
    ...t.size,
  };
  const perSide = (m: { sessions?: number; blocks: number; recorded: number }) =>
    s.rounds * m.blocks * m.recorded * (m.sessions ?? 1);
  if ((s.orgs > 20 && s.orgs !== core.MEASURE.orgs) || perSide(s.single) > 40 || perSide(s.concurrent) > 80)
    throw new Error('a trial must stay tiny');
  return s;
}

class Run {
  readonly trial: Trial | null = REAL ? null : (JSON.parse(process.env.WP3_PERF2_TRIAL ?? 'null') as Trial | null);
  readonly number = REAL ? Number(process.env.WP3_PERF2_RUN) : 0;
  readonly size: Size;
  readonly quietRule: { wait: number; sample: number; pause: number };
  readonly dir: string;
  readonly marker: string;
  readonly names: Record<Side | 'base', string>;
  /** The untimed rehearsal with the full history: databases of its own, and no row is judged or stored. */
  readonly rehearsal: boolean;
  readonly own: number[];
  readonly starter = { uid: process.getuid!(), sid: host.processStat(process.pid)!.sid };
  readonly books: Record<Side, Books> = { before: new Books(), after: new Books() };
  readonly fails: Reason[] = [];
  readonly invalids: Reason[] = [];
  /** Set once the main result is closed: what follows belongs to the supplementary cases (§10). */
  after_result = false;
  readonly checks: Answer[] = [];
  readonly serverStates: Answer[] = [];
  readonly fresh = new Set<string>();
  stop = false;
  where: Partial<Step> & { step?: string } = {};
  notes: string[] = [];
  hook: Hook = () => undefined;
  spareCycles(allowed: number) {
    return (this.spare[this.where.phase!] ??= {
      allowed_per_session_and_block: allowed,
      before: { largest_in_one_session: 0, total: 0 },
      after: { largest_in_one_session: 0, total: 0 },
    });
  }
  watchdog!: ChildProcess;
  pong = -1;
  startedAt = '';
  /** Spare cycles really used, by phase and side (§4). */
  spare: Spare = {};
  samples = 0;
  /** Processor time of other programs in the blocks of the present part (§7.2). */
  others = { ticks: 0, unclear: 0, total: 0, programs: [] as Answer[] };
  /** The same for every finished part, for the report. */
  readonly parts: Answer[] = [];
  /** Counters of the computer at the start of the run (§7.3), and what the start waited for (§7.1). */
  machine0!: ReturnType<typeof host.machine>;
  waiting: Answer = {};
  started!: ReturnType<typeof host.checkout>;
  server0!: Answer;
  /** When the server last read its configuration, as confirmed before the first block (§8.1). */
  configuration = '';
  scale!: ScaleExpect;
  history: Answer = {};
  databases: Db[] = [];

  constructor() {
    if (!REAL && !this.trial) throw new Error('a trial needs WP3_PERF2_TRIAL');
    this.size = REAL ? (core.MEASURE as unknown as Size) : trialSize(this.trial!);
    this.quietRule = REAL
      ? { wait: 5000, sample: 2000, pause: 10_000 }
      : (this.trial!.quiet ?? { wait: 0, sample: 200, pause: 1000 });
    if (REAL) {
      this.dir = path.join(host.ROOT, core.EVIDENCE, `run-${this.number}`);
      this.marker = path.join(host.gitDir(), core.markerName(this.number));
    } else {
      this.dir = path.resolve(this.trial!.dir);
      if (!path.relative(host.ROOT, this.dir).startsWith('..'))
        throw new Error('the folder of a trial lies outside the repository');
      this.marker = `${this.dir}.marker.json`;
    }
    this.rehearsal = !REAL && this.size.orgs === core.MEASURE.orgs;
    const p = REAL ? `wp3p2_r${this.number}` : this.rehearsal ? 'wp3p2_rehearsal' : 'wp3p2_trial';
    this.names = { base: `${p}_base`, before: `${p}_3920`, after: `${p}_3930` };
    this.own = [host.processStat(process.pid)!.pgid];
  }

  file = (f: string) => path.join(this.dir, f);
  /** A trial stores no time. */
  at = () => (REAL ? new Date().toISOString() : null);
  say(text: string) {
    process.stdout.write(`${text}\n`);
    if (existsSync(this.dir)) appendFileSync(this.file('console.log'), `${text}\n`);
  }
  line(f: string, value: unknown) {
    appendFileSync(this.file(f), `${JSON.stringify(value)}\n`);
  }
  /** Counters of the computer. A trial can invent a change of them. */
  machine() {
    return { ...host.machine(), ...((this.hook('machine', {}) as object | undefined) ?? {}) };
  }
  /** One completed step of the plan: the only thing that counts as progress (§6.5). */
  progress(step: string, more: Answer = {}) {
    this.line('progress.jsonl', { at: this.at(), step, ...more });
  }
  fail(r: Reason) {
    this.stop = true;
    this.fails.push({ ...this.where, ...r });
  }
  /**
   * An outside disturbance (IV-1 to IV-3, §6.6). It never stops the run: every row is still measured, so that a FAIL is
   * found. Stored at once, so that it is known also if the run ends early.
   */
  disturbed(r: Reason) {
    const x = { ...this.where, ...r };
    this.invalids.push(x);
    this.line('disturbances.jsonl', { at: this.at(), part: this.after_result ? 'supplementary' : 'main', ...x });
    if (!this.invalids.slice(0, -1).some((i) => i.case === r.case))
      this.say(
        `${r.case}: ${r.detail}. ${this.after_result ? 'The supplementary cases end after this part; the main result stays' : 'The run goes on to its end'}.`,
      );
  }
  /** Notes what a call has done, after its answer. */
  note(side: Side, o: string, e: string, n?: number, a?: Answer, end?: Answer) {
    const x = {
      s: side,
      o,
      e,
      ...(n === undefined ? {} : { n }),
      ...(a ? { a } : {}),
      ...(end ? { end_of: end } : {}),
    };
    this.books[side].add(x);
    this.notes.push(JSON.stringify(x));
  }
  flushNotes(end = false) {
    if (end) this.notes.push(JSON.stringify({ end: true }));
    if (this.notes.length) appendFileSync(this.file('calls.jsonl'), this.notes.join('\n') + '\n');
    this.notes = [];
  }
  /** An identifier that the database must not have given before. */
  isNew(kind: string, id: unknown) {
    const k = `${kind}|${id}`;
    if (typeof id !== 'string' || !id || this.fresh.has(k)) return false;
    this.fresh.add(k);
    return true;
  }
}

/** One connection. The statements are those of harness.ts (svc, createUser, createPifRecord, prepareGeneration, buyPack). */
class Session {
  samples: Record<string, number[]> = {};
  private constructor(
    readonly run: Run,
    readonly side: Side,
    readonly index: number,
    readonly client: pg.Client,
    readonly pid: number,
  ) {}
  static async open(run: Run, side: Side, index: number) {
    const client = new pg.Client({ connectionString: host.OWNER(`m7_${run.names[side]}`) });
    const box: { closing: boolean } = { closing: false };
    client.on(
      'error',
      (e) => void (box.closing || run.fail({ case: 'FC-9', side, detail: `connection lost: ${e.message}` })),
    );
    client.on('end', () => void (box.closing || run.fail({ case: 'FC-9', side, detail: 'connection ended' })));
    await client.connect();
    const pid = (await client.query('select pg_backend_pid() as pid')).rows[0].pid as number;
    const s = new Session(run, side, index, client, pid);
    s.close = async () => {
      box.closing = true;
      await client.end();
    };
    return s;
  }
  close!: () => Promise<void>;

  private halt() {
    if (this.run.stop) throw new Stopped();
  }
  async sql<T = Answer>(text: string, params: unknown[] = []): Promise<T[]> {
    this.halt();
    return (await this.client.query(text, params)).rows as T[];
  }
  async one<T = Answer>(text: string, params: unknown[] = []): Promise<T> {
    const rows = await this.sql<T>(text, params);
    if (rows.length !== 1) throw new Fault('FC-5', `expected 1 row, got ${rows.length}`);
    return rows[0];
  }
  async asService<T>(f: (c: pg.Client) => Promise<T>): Promise<T> {
    this.halt();
    const c = this.client;
    try {
      await c.query('begin');
      await c.query(`select set_config('role', 'service_role', true)`);
      await c.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
      const out = await f(c);
      await c.query('commit');
      return out;
    } catch (e) {
      await c.query('rollback').catch(() => {});
      throw e;
    }
  }
  async svc<T = Answer>(fnName: string, args: unknown[]): Promise<T> {
    const ph = args.map((_, i) => `$${i + 1}`).join(', ');
    return this.asService(async (c) => (await c.query(`select public.${fnName}(${ph}) as v`, args)).rows[0].v as T);
  }
  /** One sample. In a trial the time is invented, so that no real one exists. */
  async timed<T>(op: string, record: boolean, f: () => Promise<T>): Promise<T> {
    const t = REAL ? performance.now() : 0;
    const v = await f();
    const ms = REAL ? performance.now() - t : 0;
    if (record)
      (this.samples[op] ??= []).push(
        REAL ? ms : Number(this.run.hook('invented time', { op, side: this.side, where: this.run.where }) ?? 1),
      );
    return v;
  }
  /** Compares an answer with the tables of §6.3, after the clock was read. */
  must(call: string, ok: boolean, answer: unknown, extra: 'FC-1' | 'FC-2' | null = null) {
    if (this.run.hook('answer', { call, side: this.side, session: this }) === 'wrong') ok = false;
    if (ok) return;
    if (extra)
      this.run.fail({ case: extra, side: this.side, call, detail: 'the answer concerns a charge or a decision' });
    throw new Fault('FC-5', `unexpected answer of "${call}"`, { call, answer });
  }
  note(o: string, e: string, n?: number, a?: Answer, end?: Answer) {
    this.run.note(this.side, o, e, n, a, end);
  }
  available(o: string) {
    return (this.run.books[this.side].organisations.get(o) as Record<string, number>).avail;
  }

  // -- the same helpers as harness.ts ------------------------------------------------------------
  async createUser(orgName: string): Promise<User> {
    const userId = randomUUID();
    await this.sql(
      `insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at)
       values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, $3, now(), now())`,
      [userId, `m7-${userId}@example.test`, JSON.stringify({ organisation_name: orgName })],
    );
    // Without halt(): an organisation that exists must be noted, also while the run stops.
    const { rows } = await this.client.query(
      `select organisation_id from public.organisation_members where user_id = $1`,
      [userId],
    );
    if (rows.length !== 1) throw new Fault('FC-5', `a new account has ${rows.length} organisations`);
    const organisation_id = rows[0].organisation_id as string;
    this.note(organisation_id, 'organisation');
    return { userId, orgId: organisation_id };
  }
  paymentJson(amountMinor: number) {
    return JSON.stringify({
      amount_subtotal_minor: amountMinor,
      amount_tax_minor: 0,
      amount_total_minor: amountMinor,
      currency: 'GBP',
      tax_mode: 'off',
      customer_country: 'GB',
      customer_type: 'consumer',
    });
  }
  async buyPack(orgId: string) {
    const g = await this.svc('grant_purchased_credits', [
      orgId,
      'credits_25',
      `cs_perf_${randomUUID()}`,
      this.paymentJson(3225),
    ]);
    this.must(
      'pack for the preparation',
      g.credits === 25 && g.duplicate === false && this.run.isNew('payment', g.payment_id),
      g,
      'FC-1',
    );
    this.note(orgId, 'pack', 25);
    await this.svc('link_payment_charge', [g.payment_id, `pi_perf_${randomUUID()}`, `ch_perf_${randomUUID()}`]);
  }
  async createPifRecord(orgId: string) {
    const product = await this.one<{ id: string }>(
      `insert into public.products (organisation_id, name) values ($1, $2) returning id`,
      [orgId, `M7 product ${randomUUID().slice(0, 8)}`],
    );
    const profile = await this.one<{ id: string }>(
      `select id from public.regulatory_profiles where market = 'GB' order by version desc limit 1`,
    );
    const rec = await this.one<{ id: string }>(
      `insert into public.pif_records (organisation_id, product_id, market, regulatory_profile_id)
       values ($1, $2, 'GB', $3) returning id`,
      [orgId, product.id, profile.id],
    );
    this.note(orgId, 'pif');
    const doc = await this.one<{ id: string }>(
      `insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path,
         original_filename, mime_type, size_bytes, sha256, status, cpsr_signed_declaration, cpsr_assessor_name,
         cpsr_declared_at)
       values ($1, $2, 'cpsr', 'documents', $3, 'CPSR.pdf', 'application/pdf', 1000, $4, 'available', true,
         'Dr A. Assessor (fictional)', now()) returning id`,
      [orgId, rec.id, `${orgId}/${randomUUID()}.pdf`, hash(randomUUID())],
    );
    await this.sql(`update public.pif_records set cpsr_status = 'uploaded_declared_signed' where id = $1`, [rec.id]);
    await this.svc('record_completeness', [orgId, rec.id, 'completeness-v1', true, '[]']);
    return { recordId: rec.id, cpsrId: doc.id };
  }
  async prepareGeneration(u: User): Promise<unknown[]> {
    const { recordId, cpsrId } = await this.createPifRecord(u.orgId);
    const content = randomUUID();
    const material = randomUUID();
    const prev = await this.svc('preview_generation', [
      u.orgId,
      u.userId,
      recordId,
      hash(content),
      hash(material),
      '[]',
    ]);
    this.must(
      'preview while a new PIF is prepared',
      prev.outcome === 'credit' && prev.credit_required === true,
      prev,
      'FC-2',
    );
    const r = await this.one<{ market: string; profile_id: string; version: number }>(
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
    ];
  }

  // -- the same helpers as perf-3930.test.ts -----------------------------------------------------
  preview(a: unknown[]) {
    return this.svc('preview_generation', [a[0], a[1], a[2], a[4], a[5], a[7]]);
  }
  /** What the page does before each request: the completeness check and the preview. Never timed. */
  async reviewed(a: unknown[], call: string, ok: (p: Answer) => boolean): Promise<unknown[]> {
    await this.svc('record_completeness', [a[0], a[2], 'completeness-v1', true, '[]']);
    const p = await this.preview(a);
    this.must(call, ok(p), p, 'FC-2');
    return [...a.slice(0, 9), p.token, ...a.slice(10)];
  }
  /** The same PIF with another text: the same details (free) or other details (a credit). */
  nextVersion(args: unknown[], details: 'same' | 'other', call: string) {
    const next = [...args];
    const snapshot = JSON.parse(args[3] as string);
    snapshot.content = randomUUID();
    if (details === 'other') snapshot.material = randomUUID();
    next[3] = JSON.stringify(snapshot);
    next[4] = hash(snapshot.content);
    next[5] = hash(snapshot.material);
    return this.reviewed(next, call, (p) =>
      details === 'other'
        ? p.outcome === 'credit' && p.credit_required === true
        : p.outcome === 'free_minor_revision' && p.credit_required === false,
    );
  }
  /** The note of a stored attempt (INV-6). */
  attempt(a: unknown[], r: Answer, k: string, kind: 'version' | 'rerender', source: string | null) {
    return {
      id: r.generation_job_id,
      actor: a[1],
      record: a[2],
      version: r.version_id,
      kind,
      key: k,
      charged: source !== null,
      content: a[4],
      material: a[5],
      source,
    };
  }
  /** A request that uses one credit for a new version. */
  async paid(
    op: string,
    record: boolean,
    args: unknown[],
    source: 'purchased' | 'subscription' = 'purchased',
    k = key(),
  ) {
    const r = await this.timed(op, record, () => this.svc('request_generation', [...args, k]));
    const ok = r.outcome === 'credit' && r.charged === true && r.credit_source === source;
    this.must(
      op,
      ok && this.run.isNew('version', r.version_id) && this.run.isNew('attempt', r.generation_job_id),
      r,
      'FC-1',
    );
    this.note(
      args[0] as string,
      source === 'purchased' ? 'hold_new' : 'hold_monthly',
      undefined,
      this.attempt(args, r, k, 'version', source),
    );
    return r;
  }
  /** Claims one job (not timed), one after the other per database, so that sessions never take each other's job. */
  claim(generation: unknown) {
    const next = (claims.get(this.side) ?? Promise.resolve()).then(async () => {
      const g = await this.one<{ job_id: string }>(`select job_id from public.generation_jobs where id = $1`, [
        generation,
      ]);
      await this.sql(`update public.jobs set run_after = '1990-01-01' where id = $1`, [g.job_id]);
      const { rows } = await this.asService((c) => c.query(`select * from public.claim_jobs('perf', 1, null)`));
      this.must(
        'claim',
        rows.length === 1 && rows[0].id === g.job_id,
        rows.map((x) => x.id),
        'FC-2',
      );
      return rows[0] as { id: string; lease_token: string };
    });
    claims.set(
      this.side,
      next.catch(() => {}),
    );
    return next;
  }
  commit(generation: unknown, lease: string) {
    return this.svc<string>('commit_generation', [
      generation,
      lease,
      `org/${randomUUID()}.pdf`,
      'a'.repeat(64),
      1234,
      JSON.stringify({ template: 'perf', pages: 1 }),
    ]);
  }
  async committed(op: string, record: boolean, org: string, generation: unknown, effect: 'used' | 'free_done') {
    const job = await this.claim(generation);
    const doc = await this.timed(op, record, () => this.commit(generation, job.lease_token));
    this.must(op, this.run.isNew('document', doc), doc);
    this.note(org, effect, undefined, undefined, { id: generation, state: 'succeeded', doc });
  }
  failJob(job: { id: string; lease_token: string }) {
    return this.svc<string>('fail_job', [job.id, job.lease_token, 'RENDER_FAILED', 'perf', false]);
  }

  // -- the cycles (§3.1) -------------------------------------------------------------------------
  /** Phase 1: purchased credits. */
  async purchased(record: boolean, admin: string) {
    const u = await this.createUser('WP3 perf purchased');
    const g = await this.timed('grant', record, () =>
      this.svc('grant_purchased_credits', [u.orgId, 'credits_10', `cs_perf_${randomUUID()}`, this.paymentJson(1290)]),
    );
    this.must('grant', g.credits === 10 && g.duplicate === false && this.run.isNew('payment', g.payment_id), g, 'FC-1');
    this.note(u.orgId, 'pack', 10);
    const [pi, ch, d] = ['pi', 'ch', 'dp'].map((x) => `${x}_perf_${randomUUID()}`);
    await this.svc('link_payment_charge', [g.payment_id, pi, ch]);
    const [adj] = await this.timed('admin_adjustment', record, () =>
      this.sql<{ admin_adjust_credits_impl: Answer }>(
        `select app.admin_adjust_credits_impl($1, $2, 1, 'WP3 perf', $3)`,
        [u.orgId, admin, key()],
      ),
    );
    const a = adj?.admin_adjust_credits_impl;
    this.must('admin_adjustment', a?.duplicate === false && a.purchased_available === 11, a, 'FC-1');
    this.note(u.orgId, 'adjust', 1);
    for (const outcome of ['commit', 'release']) {
      const h = await this.paid('purchased_hold', record, await this.prepareGeneration(u));
      if (outcome === 'commit') await this.committed('commit', record, u.orgId, h.generation_job_id, 'used');
      else {
        const job = await this.claim(h.generation_job_id);
        const status = await this.timed('release', record, () => this.failJob(job));
        this.must('release', status === 'dead', status, 'FC-1');
        this.note(u.orgId, 'returned', undefined, undefined, { id: h.generation_job_id, state: 'dead', doc: null });
      }
    }
    const held = await this.timed('dispute_hold', record, () =>
      this.svc('record_dispute', [pi, ch, d, 'needs_response']),
    );
    const h = held.hold as Answer | null;
    this.must(
      'dispute_hold',
      held.status === 'applied' && held.dispute === 'open' && h?.held === 10 && h.not_held === 0,
      held,
      'FC-1',
    );
    this.note(u.orgId, 'dispute', 10);
    const won = await this.timed('dispute_release', record, () => this.svc('record_dispute', [pi, ch, d, 'won']));
    const w = won.release as Answer | null;
    this.must(
      'dispute_release',
      won.status === 'applied' && won.dispute === 'won' && w?.released === 10 && w.removed === 0,
      won,
      'FC-1',
    );
    this.note(u.orgId, 'dispute_won', 10);
    const refund = await this.timed('refund', record, () =>
      this.svc('refund_purchase', [g.payment_id, 1, 129, 'perf refund', key()]),
    );
    this.must('refund', refund.removed === 1 && refund.shortfall === 0 && refund.duplicate === false, refund, 'FC-1');
    this.note(u.orgId, 'refund', 1);
  }

  /** Phase 2: the calls that 3930 rewrites, in the order a customer meets them, on one new PIF. */
  async generation(u: User, record: boolean) {
    const first = await this.prepareGeneration(u);
    const p = await this.timed('preview, first version', record, () => this.preview(first));
    const notYet = this.side === 'before' ? p.existing_version_id === null : true;
    this.must(
      'preview, first version',
      p.outcome === 'credit' && p.credit_required === true && p.existing_generated === false && notYet,
      p,
      'FC-2',
    );
    const k = key();
    const a = await this.paid('request, one credit', record, first, 'purchased', k);
    const same = (r: Answer | null) => r?.version_id === a.version_id && r?.generation_job_id === a.generation_job_id;
    const joining = await this.reviewed(first, 'review before joining', (x) => {
      const active = x.active_attempt as Answer | null;
      return (
        x.credit_required === false &&
        (this.side === 'before'
          ? x.outcome === 'identical' && x.existing_generated === false && x.existing_version_id === a.version_id
          : x.outcome === 'credit' && active?.joins === true && active.version_id === a.version_id)
      );
    });
    let r = await this.timed('request, joins the active attempt', record, () =>
      this.svc('request_generation', [...joining, key()]),
    );
    this.must(
      'request, joins the active attempt',
      r.outcome === 'in_progress' && r.charged === false && same(r),
      r,
      'FC-1',
    );
    r = await this.timed('request, same key again', record, () => this.svc('request_generation', [...first, k]));
    this.must('request, same key again', r.outcome === 'duplicate' && same(r), r, 'FC-1');
    if (this.side === 'after') {
      const found = await this.timed(core.LOOKUP, record, () =>
        this.svc('generation_request_result', [first[0], first[1], first[2], k]),
      );
      this.must(core.LOOKUP, found?.outcome === 'duplicate' && same(found), found, 'FC-2');
    }
    await this.committed('commit, one credit', record, u.orgId, a.generation_job_id, 'used');
    const done = await this.reviewed(
      first,
      'review after the paid commit',
      (x) =>
        x.outcome === 'identical' &&
        x.existing_generated === true &&
        x.credit_required === false &&
        x.existing_version_id === a.version_id,
    );
    r = await this.timed('request, content already generated', record, () =>
      this.svc('request_generation', [...done, key()]),
    );
    this.must(
      'request, content already generated',
      r.outcome === 'identical' &&
        r.charged === false &&
        r.version_id === a.version_id &&
        (r.generation_job_id ?? null) === null,
      r,
      'FC-1',
    );
    const minor = await this.nextVersion(first, 'same', 'review of the free revision');
    const freeKey = key();
    const b = await this.timed('request, free revision', record, () =>
      this.svc('request_generation', [...minor, freeKey]),
    );
    this.must(
      'request, free revision',
      b.outcome === 'free_minor_revision' &&
        b.charged === false &&
        this.run.isNew('version', b.version_id) &&
        this.run.isNew('attempt', b.generation_job_id),
      b,
      'FC-1',
    );
    this.note(u.orgId, 'free_version', undefined, this.attempt(minor, b, freeKey, 'version', null));
    await this.committed('commit, free revision', record, u.orgId, b.generation_job_id, 'free_done');
    const copyKey = key();
    const c = await this.timed('request, new copy', record, () =>
      this.svc('request_rerender', [u.orgId, u.userId, a.version_id, copyKey]),
    );
    this.must(
      'request, new copy',
      c.outcome === 'rerender' && c.charged === false && this.run.isNew('attempt', c.generation_job_id),
      c,
      'FC-1',
    );
    this.note(
      u.orgId,
      'copy',
      undefined,
      this.attempt(first, { ...c, version_id: a.version_id }, copyKey, 'rerender', null),
    );
    const copy = await this.claim(c.generation_job_id);
    const status = await this.timed('failure, new copy', record, () => this.failJob(copy));
    this.must('failure, new copy', status === 'dead', status, 'FC-1');
    this.note(u.orgId, 'copy_failed', undefined, undefined, { id: c.generation_job_id, state: 'dead', doc: null });
  }

  /** The PIF of phase 3: many generated versions, each paid with a credit, and a next text that needs another one. */
  async longHistory(u: User) {
    let args = await this.prepareGeneration(u);
    for (let n = 0; n < this.run.size.history; n++) {
      if (n) args = await this.nextVersion(args, 'other', 'building the versions: review');
      const g = await this.paid('building the versions: request', false, args);
      await this.committed('building the versions: commit', false, u.orgId, g.generation_job_id, 'used');
    }
    return {
      args: await this.nextVersion(args, 'other', 'building the versions: review'),
      version: null as string | null,
    };
  }
  /** Phase 3: a preview, and a request for one credit that fails and is tried again. */
  async history(long: { args: unknown[]; version: string | null }, record: boolean) {
    const { args } = long;
    const outcome = long.version && this.side === 'before' ? 'identical' : 'credit';
    const expected = (p: Answer) =>
      p.outcome === outcome &&
      p.credit_required === true &&
      p.existing_generated === false &&
      (long.version === null || p.existing_version_id === long.version);
    const p = await this.timed('preview, long history', record, () => this.preview(args));
    this.must('preview, long history', expected(p), p, 'FC-2');
    const ready = await this.reviewed(args, 'review, long history', expected);
    const k = key();
    const r = await this.timed('request, long history', record, () => this.svc('request_generation', [...ready, k]));
    const version = long.version === null ? this.run.isNew('version', r.version_id) : r.version_id === long.version;
    this.must(
      'request, long history',
      r.outcome === outcome &&
        r.charged === true &&
        r.credit_source === 'purchased' &&
        version &&
        this.run.isNew('attempt', r.generation_job_id),
      r,
      'FC-1',
    );
    this.note(
      args[0] as string,
      long.version === null ? 'hold_new' : 'hold_again',
      undefined,
      this.attempt(args, r, k, 'version', 'purchased'),
    );
    long.version = r.version_id as string;
    const status = await this.failJob(await this.claim(r.generation_job_id));
    this.must('failure, long history', status === 'dead', status, 'FC-1');
    this.note(args[0] as string, 'returned', undefined, undefined, {
      id: r.generation_job_id,
      state: 'dead',
      doc: null,
    });
  }

  /** Phase 5: subscription credits. Returns the organisation for the expiry. */
  async subscription(record: boolean) {
    const u = await this.monthly('WP3 perf subscription', record);
    await this.paid('subscription_hold', record, await this.prepareGeneration(u), 'subscription');
    return u;
  }
  async monthly(name: string, record: boolean) {
    const u = await this.createUser(name);
    const sub = `sub_perf_${randomUUID()}`;
    const end = addMonths(T0, 1);
    await this.svc('sync_subscription', [u.orgId, sub, 'plan_monthly', 'active', T0, T0, end, false, null]);
    const g = await this.timed('allocation', record, () =>
      this.svc('record_invoice_paid', [u.orgId, sub, `in_perf_${randomUUID()}`, T0, end, this.paymentJson(200)]),
    );
    this.must('allocation', g.allowance_available === 5 && this.run.isNew('payment', g.payment_id), g, 'FC-1');
    this.note(u.orgId, 'invoice', 5);
    return u;
  }
  /** Phase 6. */
  async expiry(u: User, record: boolean) {
    const b = await this.timed('expiry', record, () => this.svc('ensure_current_allowance', [u.orgId]));
    this.must('expiry', b.allowance_available === 0, b, 'FC-1');
    this.note(u.orgId, 'expired', 4);
  }
}
const claims = new Map<Side, Promise<unknown>>();

/** Everything that happens on both databases: phases, blocks, checks. */
class Measurement {
  control!: Record<Side, Session>;
  admin!: pg.Client; // reads the state of the server between blocks
  sessions: Record<Side, Session[]> = { before: [], after: [] };
  staff: Record<Side, string> = { before: '', after: '' };
  data: Record<
    Side,
    {
      own: User[];
      long: { args: unknown[]; version: string | null }[];
      shared: User | null;
      ready: unknown[][][];
      subs: User[][];
    }
  > = {
    before: { own: [], long: [], shared: null, ready: [], subs: [] },
    after: { own: [], long: [], shared: null, ready: [], subs: [] },
  };
  constructor(
    readonly run: Run,
    readonly line: (kind: 'raw' | 'block' | 'check', value: Answer) => void,
  ) {}
  names = () => SIDES.map((s) => `m7_${this.run.names[s]}`);

  async open() {
    this.admin = await connect(host.ADMIN('postgres'));
    this.control = {
      before: await Session.open(this.run, 'before', -1),
      after: await Session.open(this.run, 'after', -1),
    };
    for (const side of SIDES) {
      const c = this.control[side];
      const { userId } = await c.createUser('M7 platform admin');
      await c.sql(`insert into public.platform_admins (user_id) values ($1) on conflict do nothing`, [userId]);
      this.staff[side] = userId;
    }
  }
  async closeSessions() {
    for (const side of SIDES) {
      await Promise.all(this.sessions[side].map((s) => s.close()));
      this.sessions[side] = [];
    }
  }
  async close() {
    await this.closeSessions().catch(() => {});
    for (const side of SIDES) await this.control?.[side].close().catch(() => {});
    await this.admin?.end().catch(() => {});
  }

  // -- the check of correctness and the state of the server (§6.2, §6.4) ---------------------------
  async check(at: string, final = false) {
    const { run } = this;
    run.flushNotes();
    let complete = true;
    for (const side of SIDES) {
      const c = await checkSide({ url: host.OWNER(`m7_${run.names[side]}`), side, books: run.books[side], at, final });
      this.line('check', { kind: 'books', ...c });
      if (!c.complete) {
        complete = false;
        run.fail({ case: 'FC-13', side, detail: `check of correctness "${at}": ${c.error}` });
      }
      for (const f of c.findings) run.fail({ side, at, ...f });
    }
    try {
      const s = await serverState(run);
      this.line('check', { kind: 'server', at, ...s });
      const first = run.server0;
      if (s.server_start !== first.server_start || JSON.stringify(s.container) !== JSON.stringify(first.container))
        run.fail({
          case: 'FC-8',
          at,
          detail: 'the database server or its container was restarted, or ran out of memory',
        });
      if (Object.values(s.deadlocks as Record<string, number>).some((n) => n !== 0))
        run.fail({ case: 'FC-6', at, detail: 'deadlock', deadlocks: s.deadlocks });
      if (s.autovacuum !== 'on') run.fail({ case: 'FC-10', at, detail: 'automatic maintenance is not on' });
      if (s.configuration_read_again)
        run.fail({ case: 'FC-10', at, detail: 'the server has read its configuration again after the confirmation' });
      for (const f of s.log as Reason[]) run.fail({ at, ...f });
      const m = run.machine();
      this.line('check', { kind: 'computer', at, ...m });
      for (const f of core.memoryFindings(run.machine0, m) as Reason[]) run.fail({ at, ...f });
    } catch (e) {
      complete = false;
      run.fail({ case: 'FC-13', at, detail: `state of the server: ${(e as Error).message}` });
      try {
        for (const f of serverLog(run).log as Reason[]) run.fail({ at, ...f });
      } catch (x) {
        run.fail({ case: 'FC-13', at, detail: `server log: ${(x as Error).message}` });
      }
    }
    if (complete && !run.stop) run.progress('check of correctness', { check: at });
  }

  // -- parts (§4) ----------------------------------------------------------------------------------
  async beginPart(mode: Mode) {
    this.run.others = { ticks: 0, unclear: 0, total: 0, programs: [] };
    await this.admin.query('checkpoint'); // one for the whole server
    for (const side of SIDES) await this.control[side].sql('vacuum analyze');
    for (const side of SIDES)
      this.sessions[side] = await Promise.all(
        Array.from({ length: this.run.size[mode].sessions }, (_, i) => Session.open(this.run, side, i)),
      );
    for (const side of SIDES)
      this.data[side] = { own: [], long: [], shared: null, ready: [], subs: this.sessions[side].map(() => []) };
    return host.cpu();
  }
  async endPart(start: { steal: number; total: number }) {
    const end = host.cpu();
    await this.closeSessions();
    for (const side of SIDES)
      await this.control[side].sql(
        `update public.jobs set run_after = '2090-01-01' where status in ('queued', 'retry_scheduled')`,
      );
    const [steal, total] = [end.steal - start.steal, end.total - start.total];
    if (core.hostTookTime(steal, total) || this.run.hook('host', {}) === 'steal')
      this.run.disturbed({
        case: 'IV-2',
        detail: 'the host took more than 5 % of the processor time of this part',
        ticks: { steal, total },
      });
    // §7.2: who is to blame is decided as in §6.6. The run is measured to its end, so that no FAIL is hidden.
    const o = this.run.others;
    this.run.parts.push({ ...this.run.where, total: o.total, other: o.ticks, unclear: o.unclear, steal });
    if (core.othersTookTime(o.ticks, o.total)) {
      const d = core.disturbance(
        {
          listed: [],
          open: [],
          others: o.programs,
          ticks: { database: 0, instrument: 0, other: o.ticks, unclear: 0 },
        },
        this.run.starter,
      ) as Reason;
      const found = {
        ...this.run.where,
        ...d,
        detail: `${d.detail} (blocks of a part)`,
        ticks: o.ticks,
        total: o.total,
      };
      if (!d.case.startsWith('IV')) throw new Fault(d.case, found.detail, found);
      this.run.disturbed(found);
    }
  }
  setClock(side: Side, iso: string | null) {
    return iso === null
      ? this.control[side].sql('delete from app.clock_override')
      : this.control[side].sql(
          `insert into app.clock_override (singleton, fixed_now) values (true, $1)
           on conflict (singleton) do update set fixed_now = excluded.fixed_now`,
          [iso],
        );
  }
  async credits(side: Side, name: string, packs: number) {
    const u = await this.control[side].createUser(name);
    for (let i = 0; i < packs; i++) await this.control[side].buyPack(u.orgId);
    return u;
  }
  async atLeast(side: Side, u: User, credits: number) {
    while (this.control[side].available(u.orgId) < credits) await this.control[side].buyPack(u.orgId);
  }

  /** What a phase needs once, before its warm-up. Untimed, on the control connection. */
  async preparePhase(side: Side, mode: Mode, phase: string) {
    const { size } = this.run;
    const d = this.data[side];
    const c = this.control[side];
    await this.setClock(side, phase === 'subscription' ? T0 : phase === 'expiry' ? LATER : null);
    if (phase === 'generation')
      for (let i = 0; i < this.sessions[side].length; i++)
        d.own.push(await this.credits(side, 'WP3 perf generation', size.packs[mode]));
    if (phase === 'history')
      for (const u of d.own) {
        await this.atLeast(side, u, size.history + 1);
        d.long.push(await c.longHistory(u));
      }
    if (phase === 'shared') {
      d.shared = await this.credits(side, 'WP3 perf generation', size.packs.shared);
      d.ready = this.sessions[side].map(() => []);
      await this.prepared(side, size.prepared);
    }
  }
  async prepared(side: Side, each: number) {
    const d = this.data[side];
    for (const list of d.ready)
      while (list.length < each) list.push(await this.control[side].prepareGeneration(d.shared!));
  }
  /** The credits, PIFs and subscriptions for a block, with the reserve for additional cycles (§4). */
  async reserve(side: Side, phase: string, cycles: number) {
    const d = this.data[side];
    if (phase === 'generation') for (const u of d.own) await this.atLeast(side, u, cycles + 1);
    if (phase === 'shared') {
      await this.prepared(side, cycles);
      await this.atLeast(side, d.shared!, cycles * d.ready.length);
    }
    if (phase === 'expiry' && d.subs.some((s) => s.length < cycles)) {
      // Only spares that an earlier block has used: made at the clock of phase 5, then back to the clock of phase 6.
      await this.setClock(side, T0);
      await this.subscriptions(side, cycles);
      await this.setClock(side, LATER);
    }
  }
  /** Subscriptions whose period has ended at the clock of phase 6. The clock must be that of phase 5. */
  async subscriptions(side: Side, each: number) {
    for (const list of this.data[side].subs)
      while (list.length < each) list.push(await this.control[side].subscription(false));
  }

  cycle(phase: string, s: Session, record: boolean): Promise<unknown> {
    const d = this.data[s.side];
    switch (phase) {
      case 'purchased':
        return s.purchased(record, this.staff[s.side]);
      case 'generation':
        return s.generation(d.own[s.index], record);
      case 'history':
        return s.history(d.long[s.index], record);
      case 'shared':
        return s.paid('request, one organisation', record, d.ready[s.index].shift()!);
      case 'subscription':
        return s.subscription(record).then((u) => d.subs[s.index].push(u));
      case 'expiry':
        return s.expiry(d.subs[s.index].shift()!, record);
      default:
        throw new Fault('FC-10', `unknown phase ${phase}`);
    }
  }

  /** Runs cycles on all sessions of one side. Recorded ones only while all sessions work. */
  async work(
    side: Side,
    plan: { lead: number; recorded: number; spare: number | null },
    cycle: (s: Session, record: boolean) => Promise<unknown>,
  ) {
    const { run } = this;
    const sessions = this.sessions[side];
    let working = sessions.length;
    const unrecorded = sessions.map(() => 0);
    const used = plan.spare === null ? null : run.spareCycles(plan.spare)[side];
    const results = await Promise.allSettled(
      sessions.map(async (s) => {
        try {
          s.samples = {};
          for (let i = 0; i < plan.lead; i++, unrecorded[s.index]++) await cycle(s, false);
          for (let i = 0; i < plan.recorded; i++) {
            await cycle(s, true);
            if (i === 0 && s.index === 0) await run.hook('inside a block', { side, session: s, measurement: this });
          }
          working--;
          for (let extra = 0; working > 0 && plan.recorded > 0; extra++, unrecorded[s.index]++) {
            if (plan.spare !== null && extra >= plan.spare)
              throw new Fault('FC-15', 'the spare cycles have run out before all sessions had finished', {
                spare_cycles_allowed: plan.spare,
                spare_cycles_used: extra,
              });
            if (used) {
              used.largest_in_one_session = Math.max(used.largest_in_one_session, extra + 1);
              used.total++;
            }
            await cycle(s, false);
            if (run.trial)
              await run.hook('spare cycle finished', {
                side,
                used: extra + 1,
                working: () => working,
                measurement: this,
              });
          }
        } catch (e) {
          if (!(e instanceof Stopped)) {
            const x = e as Error & { code?: string; more?: Answer };
            run.fail({
              case: core.errorCase(e),
              side,
              session: s.index,
              detail: x.message,
              ...(x.code ? { code: x.code } : {}),
              ...x.more,
            });
          }
          throw e;
        }
      }),
    );
    if (results.some((r) => r.status === 'rejected')) throw new Stopped();
    return unrecorded;
  }

  // -- blocks --------------------------------------------------------------------------------------
  async reading(seconds: number) {
    // Before the start there is no watchdog and no session yet.
    const own = [...this.run.own, ...(this.run.watchdog ? [this.run.watchdog.pid!] : [])];
    const a: [ReturnType<typeof host.processes>, ReturnType<typeof host.cpu>] = [host.processes(own), host.cpu()];
    await sleep(seconds);
    const b: typeof a = [host.processes(own), host.cpu()];
    const u = host.usage(a, b);
    const mine = new Set(
      SIDES.flatMap((s) => [...this.sessions[s], ...(this.control ? [this.control[s]] : [])].map((x) => x.pid)),
    );
    const { rows } = await this.admin.query(
      `select pid, datname, state, backend_type, wait_event, left(query, 80) as query from pg_stat_activity
        where pid <> pg_backend_pid() and (backend_type in ('client backend', 'autovacuum worker', 'checkpointer'))`,
    );
    const clients = rows.filter((r) => r.backend_type === 'client backend' && r.state !== 'idle');
    return {
      busy_pct: u.total ? (u.busy / u.total) * 100 : 100,
      total: u.total,
      ticks: u.ticks,
      steal: u.steal,
      others: u.others,
      listed: host.listedPrograms(b[0]),
      open: clients.filter((r) => !mine.has(r.pid)),
      working: clients.filter((r) => mine.has(r.pid)),
      maintenance: rows.some(
        (r) =>
          (r.backend_type === 'autovacuum worker' && r.state === 'active') ||
          (r.backend_type === 'checkpointer' && r.wait_event !== 'CheckpointerMain'),
      ),
      lost: [...mine].filter((p) => !rows.some((r) => r.pid === p)),
    };
  }
  /** Before the run (§7.1): several minutes without a disturbance, within a fixed time. False: it may not start. */
  async steady() {
    const { run } = this;
    const rule = REAL
      ? { ...core.STABLE.start, pause: 10_000 }
      : { readings: 2, pause: 0, limit_ms: 60_000, ...run.trial!.start };
    const seen: boolean[] = [];
    const last: Answer[] = [];
    const begin = performance.now();
    this.admin = await connect(host.ADMIN('postgres'));
    try {
      for (;;) {
        const r = await this.reading(run.quietRule.sample);
        Object.assign(r, (run.hook('reading before the start', {}) as Answer | undefined) ?? {});
        seen.push(core.readQuiet(r, []).quiet);
        last.push({
          quiet: seen.at(-1),
          busy_pct: r.busy_pct,
          // Names only: a command line can hold private data, and these programs decide nothing.
          programs: [...new Set([...r.listed, ...r.others].map((p) => path.basename(p.command.split(' ')[0])))],
          open: r.open.length,
        });
        const now = core.steady(seen, performance.now() - begin, rule);
        if (now !== 'wait') {
          run.waiting = {
            readings: seen.length,
            not_quiet: seen.filter((q) => !q).length,
            ...(REAL ? { waited_ms: performance.now() - begin, all: last } : {}),
          };
          return now === 'start';
        }
        await sleep(rule.pause);
      }
    } finally {
      await this.admin.end();
    }
  }
  /** Waits for a quiet computer (§7). Returns the readings. If another user's program is the cause, the block follows. */
  async quiet() {
    const { run } = this;
    await sleep(run.quietRule.wait);
    const seen: Answer[] = [];
    for (let tries = 0; tries < 6;) {
      const r = await this.reading(run.quietRule.sample);
      Object.assign(r, (run.hook('reading', { reading: r }) as Answer | undefined) ?? {});
      seen.push(r);
      if (r.lost.length) throw new Fault('FC-9', 'a connection of the instrument is gone', { lost: r.lost });
      const v = core.readQuiet(r, this.names());
      if (v.fault) throw new Fault(v.fault.case, v.fault.detail, { reading: r });
      if (v.quiet) return seen;
      if (!v.waiting) tries++;
      if (tries === 6) {
        this.disturbed(r);
        return seen;
      }
      await sleep(run.quietRule.pause);
    }
    throw new Fault('FC-10', 'unreachable');
  }
  /** Who disturbed (§6.6): IV-1 is recorded and the run goes on; every other answer is a FAIL and stops it. */
  disturbed(r: Awaited<ReturnType<Measurement['reading']>>) {
    const d = core.disturbance(r, this.run.starter) as Reason;
    if (!d.case.startsWith('IV')) throw new Fault(d.case, d.detail as string, d);
    this.run.disturbed(d);
  }
  async watchdogWorks() {
    const { run } = this;
    const n = run.pong + 1;
    const p = host.processStat(run.watchdog.pid!);
    if (p && p.state !== 'T' && p.state !== 'Z' && run.watchdog.connected) {
      run.watchdog.send({ ping: n });
      for (let i = 0; i < 100 && run.pong < n; i++) await sleep(50);
      if (run.pong === n) return;
    }
    throw new Fault('FC-10', 'the watchdog is missing or does not answer');
  }
  async counters(side: Side) {
    const { rows } = await this.admin.query(
      `select (select (num_timed + num_requested)::int from pg_stat_checkpointer) as checkpoints,
              (select wal_bytes::text from pg_stat_wal) as wal_bytes, (select wal_fpi::text from pg_stat_wal) as full_page_images`,
    );
    const [m] = await this.control[side].sql(
      `select coalesce(sum(autovacuum_count + autoanalyze_count), 0)::int as maintenance from pg_stat_user_tables`,
    );
    return { ...rows[0], ...m } as Answer;
  }
  /** One block (or a warm-up: block 0, nothing recorded). */
  async block(
    step: Step,
    plan: { lead: number; recorded: number; spare: number | null },
    prepare: () => Promise<void>,
    cycle: (s: Session, record: boolean) => Promise<unknown>,
  ) {
    const { run } = this;
    run.where = step;
    if (run.stop) throw new Stopped();
    await prepare();
    await this.watchdogWorks();
    if (step.block) run.progress('block prepared', step);
    await run.hook('block prepared', { step, measurement: this });
    // Fixed work without the database, before the readings, so that it is over when the block begins (§7.4).
    const fixed_work = REAL ? host.fixedWork() : { invented: true };
    const known = run.invalids.length;
    const checks = await this.quiet();
    const began_quiet = run.invalids.length === known;
    run.say(
      `round ${step.round}, ${step.mode === 'single' ? 'one session' : 'several sessions'}, ${step.phase}, ${step.block ? `block ${step.block}` : 'warm-up'}, ${step.side}`,
    );
    const own = [...run.own, run.watchdog.pid!];
    const c0 = await this.counters(step.side);
    const m0 = run.machine();
    const u0: [ReturnType<typeof host.processes>, ReturnType<typeof host.cpu>] = [host.processes(own), host.cpu()];
    const start = run.at();
    const t0 = REAL ? performance.now() : 0;
    const unrecorded = await this.work(step.side, plan, cycle);
    const took = REAL ? performance.now() - t0 : 0;
    const end = run.at();
    const p1 = host.processes(own);
    const use = host.usage(u0, [p1, host.cpu()]);
    const m1 = run.machine();
    const c1 = await this.counters(step.side);
    const cycles = unrecorded.reduce((x, n) => x + n + plan.recorded, 0);
    // A trial has no real duration: one unit per cycle, unless the trial is about a slowdown.
    const duration_ms = REAL ? took : cycles * Number(run.hook('invented duration', { step }) ?? 1);
    const o = Object.assign(use, (run.hook('use of a block', {}) as object | undefined) ?? {});
    run.others.ticks += o.ticks.other;
    run.others.unclear += o.ticks.unclear;
    run.others.total += o.total;
    for (const p of o.others) {
      const known = run.others.programs.find((x) => x.pid === p.pid && x.started === p.started);
      if (known) known.ticks = (known.ticks as number) + p.ticks;
      else run.others.programs.push({ ...p });
    }
    const listed = [
      ...host.listedPrograms(p1),
      ...((run.hook('programs after a block', { step }) as ReturnType<typeof host.listedPrograms> | undefined) ?? []),
    ];
    const { rows } = await this.admin.query(`select pid, state from pg_stat_activity where pid = any ($1)`, [
      this.sessions[step.side].map((s) => s.pid),
    ]);
    if (rows.length !== this.sessions[step.side].length)
      throw new Fault('FC-9', 'a session of this block has lost its connection');
    if (rows.some((r) => r.state !== 'idle')) throw new Fault('FC-10', 'a session is still working after the block');
    if (step.block)
      for (const s of this.sessions[step.side])
        for (const [op, ms] of Object.entries(s.samples)) {
          this.line('raw', { ...step, session: s.index, op, ms });
          run.samples += ms.length;
        }
    run.flushNotes();
    this.line('block', {
      ...step,
      start,
      end,
      duration_ms,
      cycles,
      unrecorded_cycles: unrecorded,
      spare_cycles: { allowed: plan.spare, used: unrecorded.map((n) => n - plan.lead) },
      connections: this.sessions[step.side].map((s) => s.pid),
      began_quiet,
      quiet: REAL ? checks : { readings: checks.length },
      ...(REAL ? { processor: use, before: { ...c0, computer: m0 }, after: { ...c1, computer: m1 } } : {}),
      fixed_work,
      listed,
    });
    if (step.block) run.progress('block finished', step);
    if (listed.length)
      this.disturbed({
        ...(checks.at(-1) as Awaited<ReturnType<Measurement['reading']>>),
        listed,
        open: [],
        others: [],
        ticks: { database: 0, instrument: 0, other: 0, unclear: 0 },
      });
  }

  /** One phase: both sides prepared, both warmed up, then the alternating blocks. */
  async phase(round: number, mode: Mode, phase: string) {
    const { size } = this.run;
    const order = core.sideOrder(round, size[mode].blocks) as Side[];
    const spare = core.spareOf(size, phase) as number | null;
    const cycle = (s: Session, record: boolean) => this.cycle(phase, s, record);
    for (const side of order.slice(0, 2)) await this.preparePhase(side, mode, phase);
    for (const side of order.slice(0, 2))
      await this.block(
        { round, mode, phase, block: 0, side },
        { lead: size.warmup, recorded: 0, spare },
        () => this.reserve(side, phase, size.warmup),
        cycle,
      );
    for (const [i, side] of order.entries())
      await this.block(
        { round, mode, phase, block: i + 1, side },
        { lead: size.lead, recorded: size[mode].recorded, spare },
        () => this.reserve(side, phase, size.lead + size[mode].recorded + (spare ?? 0)),
        cycle,
      );
    if (phase === 'subscription')
      for (const side of SIDES) await this.subscriptions(side, core.subscriptionsFor(size, mode));
    if (phase === 'expiry') for (const side of SIDES) await this.setClock(side, null);
  }

  /** The 49 rows: all rounds and parts. */
  async main() {
    const { run } = this;
    await run.hook('before the confirmation', {});
    // The gate of §8.1: without it no block begins.
    run.configuration = await maintenance.confirm(
      recordMaintenance(run),
      maintenance.history(run.file(maintenance.FILE)),
      ['base', ...SIDES],
    );
    run.progress('automatic maintenance confirmed');
    await this.check('before the first sample');
    if (run.stop) throw new Stopped();
    for (let round = 1; round <= run.size.rounds; round++)
      for (const mode of core.MODES as Mode[]) {
        if (run.stop) throw new Stopped();
        run.where = { round, mode };
        const start = await this.beginPart(mode);
        for (const phase of core.phasesOf(mode)) await this.phase(round, mode, phase);
        run.where = { round, mode };
        await this.endPart(start);
        await run.hook('part finished', { round, mode, measurement: this });
        await this.check(`after round ${round}, ${mode}`);
      }
  }
}

/** Findings in the server log. They need no database, so a server that crashed cannot hide them. */
function serverLog(run: Run) {
  const dbs = [run.names.base, run.names.before, run.names.after].map((n) => `m7_${n}`);
  // The one exception of §6.3: refusals for a missing credit while the history is built.
  const history = new RegExp(`@m7_${run.names.base} ERROR:\\s+INSUFFICIENT_CREDITS`);
  const lines = host.serverLog(run.startedAt).split('\n');
  return {
    history_refusals: lines.filter((l: string) => history.test(l)).length,
    log: core.logFindings(lines.filter((l: string) => !history.test(l)).join('\n'), dbs),
  };
}

async function serverState(run: Run): Promise<Answer> {
  const c = await connect(host.ADMIN('postgres'));
  try {
    const configuration = await maintenance.loaded(c);
    const dbs = [run.names.base, run.names.before, run.names.after].map((n) => `m7_${n}`);
    const { rows } = await c.query(
      `select datname, deadlocks::int as n from pg_stat_database where datname = any ($1) order by 1`,
      [dbs],
    );
    const start = (await c.query('select pg_postmaster_start_time()::text as t')).rows[0].t;
    return {
      deadlocks: Object.fromEntries(rows.map((r) => [r.datname, r.n])),
      server_start: start,
      container: host.containerState(),
      autovacuum: (await c.query(`select setting from pg_settings where name = 'autovacuum'`)).rows[0].setting,
      // a trial stores no time
      configuration_read_again: Boolean(run.configuration) && configuration !== run.configuration,
      ...serverLog(run),
    };
  } finally {
    await c.end();
  }
}

/** Reads from the database server what the refusals need (§8). */
async function serverFacts(run: Run) {
  const c = await connect(host.ADMIN('postgres'));
  try {
    const one = async (sql: string, p: unknown[] = []) => (await c.query(sql, p)).rows;
    const settings = Object.fromEntries(
      (
        await one(`select name, setting from pg_settings where name in ('fsync', 'synchronous_commit', 'autovacuum')`)
      ).map((r) => [r.name, r.setting]),
    );
    const postgresql = (await one(`select current_setting('server_version') as v`))[0].v.split(' ')[0];
    const databases = (
      await one(`select datname from pg_database where datname = any ($1)`, [
        Object.values(run.names).map((n) => `m7_${n}`),
      ])
    ).map((r) => r.datname);
    let template = false;
    if ((await one(`select 1 from pg_database where datname = 'm7_base'`)).length) {
      const t = await connect(host.ADMIN('m7_base'));
      // Every migration of the template is the file of this checkout, not only its last version number.
      const done = (await t.query('select version, statements from supabase_migrations.schema_migrations order by 1'))
        .rows as { version: string; statements: string[] }[];
      const dir = path.join(host.ROOT, 'supabase/migrations');
      const files = readdirSync(dir).filter((f) => f.endsWith('.sql') && f.slice(0, 14) <= BASE_VERSION);
      template =
        done.map((m) => m.version).join() ===
          files
            .sort()
            .map((f) => f.slice(0, 14))
            .join() &&
        done.every((m, i) => core.sameStatements(readFileSync(path.join(dir, files[i]), 'utf8'), m.statements));
      await t.end();
    }
    // The server that answers is the container that is inspected: both name the same start of the server process.
    const start = Number((await one(`select extract(epoch from pg_postmaster_start_time()) as t`))[0].t) * 1000;
    const box = host.containerState();
    return {
      settings,
      versions: { postgresql },
      databases,
      template,
      container: box.running && Math.abs(Date.parse(box.started) - start) < 120_000,
    };
  } finally {
    await c.end();
  }
}

async function startWatchdog(run: Run) {
  const me = host.processStat(process.pid)!;
  const config = {
    dir: run.dir,
    marker: run.marker,
    pid: me.pid,
    start: me.start,
    group: me.pgid,
    databases: { before: `m7_${run.names.before}`, after: `m7_${run.names.after}` },
    timeout_ms: REAL ? 15 * 60_000 : (run.trial!.timeout_ms ?? 60_000),
    trial: !REAL,
  };
  run.watchdog = fork(path.join(host.ROOT, 'scripts/wp3-perf-2/watchdog.mjs'), [JSON.stringify(config)], {
    detached: true, // its own session and process group: Ctrl-C does not reach it
    execArgv: [],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  run.watchdog.on('message', (m) => void (run.pong = (m as { pong: number }).pong));
  const m = new Measurement(run, () => {});
  await m.watchdogWorks();
}

const recordMaintenance = (run: Run) => maintenance.recorder(run.file(maintenance.FILE), run.at, 'instrument');
/** Puts automatic maintenance back if a pause is still open (§8.1). Not confirmed: FAIL, whatever else has happened. */
async function restoreMaintenance(run: Run, copy: string) {
  try {
    const original = maintenance.pending(maintenance.history(run.file(maintenance.FILE)));
    if (!original) return;
    const skip = run.trial && run.hook('restoring', { copy }) === 'skip';
    await maintenance.restore(recordMaintenance(run), original, {
      copy,
      ...(skip ? { change: false, wait: 2000 } : {}),
    });
  } catch (e) {
    run.fail({ case: 'FC-10', detail: (e as Error).message });
  }
}
/** Every copy of a database, for both sides the same: pause, copy, restore (§8.1). Never inside a timed part. */
async function withoutMaintenance(run: Run, copy: string, make: () => Promise<Db>): Promise<Db> {
  try {
    await run.hook('before the pause', { copy, run });
    if (!(await maintenance.pause(recordMaintenance(run), copy, () => run.stop))) throw new Stopped();
    await run.hook('maintenance paused', { copy, run });
    if (run.stop) throw new Stopped();
    const db = await make();
    run.databases.push(db);
    return db;
  } finally {
    await restoreMaintenance(run, copy);
  }
}

/** History, copies and migrations (§1 and §2). */
async function build(run: Run) {
  run.where = { step: 'history' };
  const base = await withoutMaintenance(run, 'base', () => createDb(run.names.base));
  if (run.stop) throw new Stopped();
  run.scale = await buildScale(base, run.size.orgs);
  const refused = Object.keys(run.scale.skipped).filter((k) => !/:(no_credit|INSUFFICIENT_CREDITS)$/.test(k));
  if (refused.length) throw new Fault('FC-6', `building the history: ${refused.join(', ')}`);
  const c = await connect(base.url);
  try {
    const totals = await historyTotals(c, run.scale);
    run.history.totals = totals;
    const wrong = different(totals);
    if (wrong.length)
      throw new Fault('FC-5', 'the history differs from the totals of scale.ts', { differences: wrong });
  } finally {
    await c.end();
  }
  run.progress('history finished');
  const files = await filesAfterBase();
  await run.hook('migrations read', { files });
  // What is applied is what was approved: the content in memory is compared, not only the files (§1).
  const pinned = core.pinnedContent(files) as string | null;
  if (pinned) throw new Fault('FC-10', pinned);
  const { [M3930]: added, ...before } = files;
  if (!added || Object.keys(files).at(-1) !== M3930) throw new Fault('FC-10', 'migration 3930 is not the last one');
  for (const [side, set] of [
    ['before', before],
    ['after', files],
  ] as const) {
    if (run.stop) throw new Stopped();
    run.where = { step: 'copy and migrate', side };
    const db = await withoutMaintenance(run, side, () => cloneDb(base, run.names[side]));
    if (run.stop) throw new Stopped();
    run.progress('database copied', { side });
    const r = await applyWithCli(db, set);
    if (r.code !== 0) throw new Fault('FC-6', `the migrations failed: ${r.output.slice(-500)}`);
    await db.setGenerationEnabled(true);
    await run.hook('database migrated', { side, db });
    // Jobs of the history never compete with the measured ones.
    await db.sql(`update public.jobs set run_after = '2090-01-01' where status in ('queued', 'retry_scheduled')`);
    await db.close();
    const d = await connect(db.url);
    try {
      const state = {
        version: (await d.query('select max(version) as v from supabase_migrations.schema_migrations')).rows[0].v,
        switches: Object.fromEntries(
          (await d.query('select key, enabled from app.feature_flags order by key')).rows.map((r) => [
            r.key,
            r.enabled,
          ]),
        ),
      };
      const wrong = core.sideWrong(side, state) as string | null;
      if (wrong) throw new Fault('FC-10', `side "${side}": ${wrong}`);
      const { history } = await readBooks(d);
      run.books[side].add({ history });
      run.notes.push(JSON.stringify({ s: side, history }));
      run.history[side] = {
        ...history,
        counts: (
          await d.query(`select (select count(*)::int from public.organisations) as organisations, (select count(*)::int from public.pif_versions) as versions,
            (select count(*)::int from public.generation_jobs) as attempts, (select count(*)::int from public.credit_transactions) as ledger_rows,
            (select max(version) from supabase_migrations.schema_migrations) as migration`)
        ).rows[0],
      };
    } finally {
      await d.end();
    }
    run.flushNotes();
    run.progress('database migrated', { side });
  }
  await base.close();
}

/** SP-1 and SP-2 (§10): never part of the 49 rows. Everything they measure goes to supplementary.json. */
async function supplementary(run: Run, resultSha: string) {
  const { size } = run;
  const store = { raw: [] as Answer[], block: [] as Answer[], check: [] as Answer[] };
  const sizes: Record<string, { ids: string[]; json: number[]; stored: number[] }> = {};
  // Every line is also stored at once, so that nothing is lost if this part is interrupted.
  const m = new Measurement(run, (kind, v) => {
    store[kind].push(v);
    run.line('supplementary.jsonl', { kind, ...v });
  });
  const [fails, invalids] = [run.fails.length, run.invalids.length];
  run.after_result = true;
  run.spare = {};
  let finished = false;
  try {
    run.stop = false;
    await m.open();
    for (let round = 1; round <= size.rounds; round++)
      for (const mode of core.MODES as Mode[]) {
        run.where = { round, mode, phase: 'supplementary' };
        const start = await m.beginPart(mode);
        const target: Record<string, unknown[]> = {};
        // SP-1: the preview with a monthly credit.
        for (const side of SIDES) {
          await m.setClock(side, T0);
          for (const s of m.sessions[side]) {
            const u = await m.control[side].monthly('WP3 perf subscription', false);
            target[`${side}${s.index}`] = await m.control[side].prepareGeneration(u);
          }
        }
        const SP1 = 'SP-1 preview with a monthly credit';
        const preview = async (s: Session, record: boolean) => {
          const p = await s.timed(SP1, record, () => s.preview(target[`${s.side}${s.index}`]));
          const kind = s.side === 'before' || p.credit_source === 'subscription';
          s.must(
            SP1,
            p.outcome === 'credit' &&
              p.credit_required === true &&
              kind &&
              (p.balances as Answer).allowance_available === 5,
            p,
            'FC-2',
          );
        };
        const none = async () => {};
        const order = core.sideOrder(round, size[mode].blocks) as Side[];
        for (const side of order.slice(0, 2))
          await m.block(
            { round, mode, phase: SP1, block: 0, side },
            { lead: size.warmup, recorded: 0, spare: null },
            none,
            preview,
          );
        for (const [i, side] of order.entries())
          await m.block(
            { round, mode, phase: SP1, block: i + 1, side },
            { lead: size.lead, recorded: size[mode].recorded, spare: null },
            none,
            preview,
          );
        for (const side of SIDES) {
          await m.setClock(side, null);
          m.data[side].own = [];
          for (let i = 0; i < m.sessions[side].length; i++)
            m.data[side].own.push(await m.credits(side, 'WP3 perf generation', 1));
        }
        // SP-2: the first, paid version with a large text.
        for (const chars of size.large.chars) {
          const op = `SP-2 commit, text enlarged by ${chars} characters`;
          const s2 = (sizes[op] ??= { ids: [], json: [], stored: [] });
          const large = async (s: Session, record: boolean) => {
            const u = m.data[s.side].own[s.index];
            const args = await s.prepareGeneration(u);
            const filler = Array.from({ length: Math.ceil(chars / 36) }, () => randomUUID())
              .join('')
              .slice(0, chars);
            args[3] = JSON.stringify({ ...JSON.parse(args[3] as string), filler });
            const r = await s.paid('request with a large text', false, args);
            await s.committed(op, record, u.orgId, r.generation_job_id, 'used');
            if (record) s2.ids.push(`${s.side}|${r.version_id}`);
          };
          const b = size.large[mode];
          const two = core.sideOrder(round, b.blocks) as Side[];
          const fill = (side: Side, cycles: number) => async () => {
            for (const u of m.data[side].own) await m.atLeast(side, u, cycles);
          };
          for (const side of two.slice(0, 2))
            await m.block(
              { round, mode, phase: op, block: 0, side },
              { lead: size.warmup, recorded: 0, spare: size.reserve },
              fill(side, size.warmup),
              large,
            );
          for (const [i, side] of two.entries())
            await m.block(
              { round, mode, phase: op, block: i + 1, side },
              { lead: size.lead, recorded: b.recorded, spare: size.reserve },
              fill(side, size.lead + b.recorded + size.reserve),
              large,
            );
          for (const side of SIDES) {
            const ids = s2.ids.filter((x) => x.startsWith(`${side}|`)).map((x) => x.split('|')[1]);
            const rows = await m.control[side].sql<{ a: number; b: number }>(
              `select octet_length(snapshot::text) as a, pg_column_size(snapshot) as b from public.pif_versions where id = any ($1)`,
              [ids],
            );
            s2.json.push(...rows.map((r) => r.a));
            s2.stored.push(...rows.map((r) => r.b));
          }
          s2.ids = [];
        }
        await m.endPart(start);
        await run.hook('supplementary part finished', { round, mode, measurement: m });
        await m.check(`supplementary, round ${round}, ${mode}`);
        if (run.stop || run.invalids.length > invalids) throw new Stopped();
      }
    finished = true;
  } catch (e) {
    if (!(e instanceof Stopped)) run.fail({ case: core.errorCase(e), detail: (e as Error).message });
  } finally {
    await m.close();
  }
  if (!finished) {
    if (existsSync(run.file('watchdog.json'))) return void (await leaveToWatchdog(run));
    await m.check('supplementary, stopped', true);
  }
  const rows = [];
  if (finished) {
    const ops = [...new Set(store.raw.map((r) => r.op as string))];
    for (const mode of core.MODES as Mode[])
      for (const op of ops) {
        const xs = (side: Side) =>
          store.raw.filter((r) => r.mode === mode && r.op === op && r.side === side).flatMap((r) => r.ms as number[]);
        const b = size.large[mode];
        const planned =
          size.rounds *
          size[mode].sessions *
          (op.startsWith('SP-1') ? size[mode].blocks * size[mode].recorded : b.blocks * b.recorded);
        const [x, y] = [xs('before'), xs('after')];
        if (x.length !== planned || y.length !== planned)
          run.fail({ case: 'FC-15', detail: `${op}, ${mode}: ${x.length} and ${y.length} of ${planned} samples` });
        else {
          const { p95, added_ms, added_pct } = core.judge(x, y);
          rows.push({
            mode,
            op,
            samples: [x.length, y.length],
            p95,
            added_ms,
            added_pct,
            p50: [x, y].map((v) => core.percentile(v, 50)),
            p99: [x, y].map((v) => core.percentile(v, 99)),
          });
        }
      }
  }
  const reasons = [...run.fails.slice(fails), ...run.invalids.slice(invalids)];
  const complete = finished && !reasons.length;
  host.writeWhole(run.file('supplementary.json'), {
    note: 'Supplementary, never part of the 49 rows. The times are for information only.',
    ...(REAL ? {} : { trial: 'invented times, not a result' }),
    main_result_sha256: resultSha,
    complete,
    blocks_acceptance_of_3930: !complete,
    reasons,
    spare_cycles: run.spare,
    rows: run.rehearsal ? rows.map((r) => withoutTimes(r as Answer)) : rows,
    text_sizes: Object.fromEntries(
      Object.entries(sizes).map(([op, s]) => [
        op,
        s.json.length
          ? {
              json_bytes: [Math.min(...s.json), Math.max(...s.json)],
              stored_bytes: [Math.min(...s.stored), Math.max(...s.stored)],
            }
          : null,
      ]),
    ),
    checks: store.check,
    blocks: store.block,
    raw: store.raw,
  });
  run.progress('supplementary cases closed');
  return complete;
}

/** How often the plans for the CPSR and the next credit are made on kept connections (§11). Untimed, last. */
async function plans(run: Run): Promise<boolean> {
  const fails = run.fails.length;
  const admin = await connect(host.ADMIN('postgres'));
  const out: Answer = {
    note: 'For information only. Counted on new connections of the same kind; nothing is timed. The query for the next credit does not exist before 3930.',
  };
  run.where = { step: 'plans' };
  try {
    for (const side of SIDES) {
      const db = `m7_${run.names[side]}`;
      await admin.query(`alter database "${db}" set pg_stat_statements.track = 'all'`);
      await admin.query(`alter database "${db}" set pg_stat_statements.track_planning = on`);
      const s = await Session.open(run, side, 0);
      const u = await s.createUser('WP3 perf generation');
      const cycles = REAL ? 20 : 2;
      while (s.available(u.orgId) < cycles + 1) await s.buyPack(u.orgId);
      await admin.query('select extensions.pg_stat_statements_reset()');
      for (let i = 0; i < cycles; i++) await s.generation(u, false);
      await run.hook('plans counted', { run, side, session: s });
      await s.close();
      out[side] = (
        await admin.query(
          `select case when q.query like '%supersedes_id%' then 'CPSR' else 'next credit' end as what, sum(q.calls)::int as calls, sum(q.plans)::int as plans
             from extensions.pg_stat_statements q join pg_database d on d.oid = q.dbid
            where d.datname = $1 and not q.toplevel
              and ((q.query like '%pif_documents%' and q.query like '%supersedes_id%')
                   or (q.query like '%signup_credit_grants%' and q.query like '%credit_balances%' and q.query like '%union all%'))
            group by 1 order by 1`,
          [db],
        )
      ).rows;
      await admin.query(`alter database "${db}" reset pg_stat_statements.track`);
      await admin.query(`alter database "${db}" reset pg_stat_statements.track_planning`);
    }
  } catch (e) {
    out.error = (e as Error).message || 'stopped';
    if (!(e instanceof Stopped))
      run.fail({ case: core.errorCase(e), detail: `counting the plans: ${(e as Error).message}` });
  } finally {
    await admin.end();
  }
  // These cycles use credits too: a wrong charge here is reported and blocks the acceptance like SP-1 and SP-2.
  const checks: Answer[] = [];
  await new Measurement(run, (_, v) => void checks.push(v)).check('after counting the plans', true);
  const reasons = run.fails.slice(fails);
  const ok = !reasons.length && !out.error;
  host.writeWhole(run.file('plans.json'), { ...out, blocks_acceptance_of_3930: !ok, reasons, checks });
  return ok;
}

/** What a rehearsal keeps of a row: that every sample arrived, and nothing calculated from the invented times. */
const withoutTimes = ({ mode, op, samples }: Answer) => ({ mode, op, samples });

/** The watchdog has ended this run: store what is still known and wait to be stopped. */
async function leaveToWatchdog(run: Run) {
  run.flushNotes(true);
  await sleep(24 * 3_600_000);
}

/** The outcome as it is shown. A PASS is never shown without its reservation (§9.1). */
const headline = (r: Answer) => `${r.outcome}${r.owner_review ? ', NOT ACCEPTED BY THE OWNER' : ''}`;

function ownerReviewText(review: Answer) {
  return [
    '**NOT ACCEPTED. This result counts only after the explicit written acceptance of the owner (section 9.1).**',
    '',
    ...((review.findings as Answer[]).length
      ? [
          '**FRAGILE:** the limits may have been met only because of a disturbance:',
          '',
          ...(review.findings as Answer[]).map((f) => `- ${f.text}`),
        ]
      : ['- No sign of a fragile result was found. Section 9.1 names what these signs cannot see.']),
  ];
}

function readable(result: Answer) {
  // A rehearsal has no table: none of its rows was judged.
  const rows = (result.rows as Answer[]).filter((r) => r.p95);
  const n = (x: unknown) => (x === null || x === undefined ? 'none' : (x as number).toFixed(3));
  return [
    `# WP3 replacement performance measurement: ${headline(result)}`,
    '',
    ...(REAL
      ? [`Run ${result.run}, commit ${result.commit}.`]
      : ['Trial of the instrument with invented times. This is not a result about migration 3930.']),
    '',
    `**${(result.assessment as Answer).text}**`,
    '',
    ...(result.owner_review ? [...ownerReviewText(result.owner_review as Answer), ''] : []),
    ...core.counted(
      (result.reasons as Reason[]).map(
        (r) => `- ${r.case}: ${r.detail ?? r.what ?? ''}${r.op ? ` (${r.mode}, ${r.op})` : ''}`,
      ),
    ),
    '',
    ...Object.entries(result.spare_cycles as Spare).map(
      ([phase, x]) =>
        `- Spare cycles, ${phase}: at most ${x.allowed_per_session_and_block} per session and block; largest use ${x.before.largest_in_one_session} before and ${x.after.largest_in_one_session} after.`,
    ),
    '',
    ...(result.stability
      ? [
          `- Speed of the computer: ${(result.stability as Answer).slow} of ${((result.stability as Answer).groups as unknown[]).length} groups of blocks slow on both sides, at most ${(result.stability as Answer).longest} in a row; ${(result.stability as Answer).one_side} slow on one side only.`,
          ...((result.stability as Answer).groups as Answer[])
            .filter((g) => g.one_side)
            .map((g) => {
              const ratio = g.ratio as Record<string, number>;
              const against = g.one_side === 'before' ? 'makes a pass easier' : 'makes a pass harder';
              return `  - Only “${g.one_side}” was slow: round ${g.round}, ${g.mode}, ${g.phase}, blocks ${(g.blocks as number[]).join(' to ')}, ${ratio[g.one_side as string].toFixed(2)} times its usual value. This ${against}.`;
            }),
          '',
        ]
      : []),
    ...(REAL
      ? [
          '- Earlier official results, all unchanged: first measurement FAIL, 43 of 49; run 1 FAIL, 0 of 49 measured; run 2 FAIL, 48 of 49.',
          `- ${result.about_a_pass}`,
          '- Attempts to start: see environment.json, and wp3-perf-2-attempts.jsonl beside the start marker.',
          '',
        ]
      : []),
    ...(rows.length
      ? [
          '| Group | Sessions | Call | Samples | p95 before | p95 after | Added ms | Added % | Within the limits |',
          '|---|---|---|---|---|---|---|---|---|',
        ]
      : []),
    ...rows.map((r) => {
      const p = r.p95 as unknown[];
      return `| ${r.group} | ${r.mode} | ${r.op} | ${(r.samples as number[]).join(' / ')} | ${n(p[0])} | ${n(p[1])} | ${n(r.added_ms)} | ${n(r.added_pct)} | ${r.pass ? 'yes' : 'NO'} |`;
    }),
    '',
  ].join('\n');
}

describe.skipIf(!MODE)('WP3 replacement performance protocol', () => {
  it('the 49 rows, 3920 against 3930', { timeout: 24 * 3_600_000, retry: 0 }, async () => {
    if (MODE !== 'measure' && MODE !== 'trial') throw new Error('WP3_PERF2 is "measure" or "trial"');
    const run = new Run();
    // -- may it start? (§8) ------------------------------------------------------------------------
    const attempt = `${run.at()} ${process.pid}`;
    const noteAttempt = (step: string) => {
      if (REAL)
        host.addAttempt(host.gitDir(), {
          run: run.number,
          attempt,
          step,
          at: run.at(),
          checkout: host.ROOT,
          ...run.waiting,
        });
    };
    const mayStart = async () => {
      const no = core.refusals(
        host.facts({ own: run.own, pid: process.pid, db: await serverFacts(run), attempt }),
      ) as string[];
      if (REAL && no.length)
        throw new Error(`REFUSED TO START. Nothing was measured, this is not a run.\n- ${no.join('\n- ')}`);
      return no;
    };
    if (run.trial?.hook) run.hook = ((await import(/* @vite-ignore */ run.trial.hook)) as { default: Hook }).default;
    await mayStart();
    // §7.1: a quiet computer for some minutes, before anything exists that a run would leave behind.
    noteAttempt('waiting begins');
    if (!(await new Measurement(run, () => {}).steady())) {
      noteAttempt('not quiet in time');
      throw new Error(
        'REFUSED TO START. Nothing was measured, this is not a run.\n- the computer was not quiet for long enough',
      );
    }
    const why = await mayStart().catch((e) => {
      noteAttempt(`refused after the waiting: ${(e as Error).message}`);
      throw e;
    }); // the wait can take an hour: everything is read again
    if (!REAL && (existsSync(run.dir) || existsSync(run.marker))) throw new Error('the folder of this trial exists');
    run.started = host.checkout(host.ROOT, run.number);
    run.machine0 = run.machine();
    await startWatchdog(run);

    // -- the run begins ----------------------------------------------------------------------------
    run.startedAt = new Date().toISOString();
    writeFileSync(run.marker, `${JSON.stringify({ run: run.number, at: run.startedAt, checkout: host.ROOT })}\n`, {
      flag: 'wx',
    });
    noteAttempt('started');
    mkdirSync(run.dir, { recursive: true });
    const interrupted = (how: string) => {
      if (run.fails.some((f) => f.case === 'FC-12')) return;
      writeFileSync(
        run.file('interrupted.json'),
        `${JSON.stringify({ case: 'FC-12', at: run.at(), how, where: run.where })}\n`,
      );
      run.fail({ case: 'FC-12', detail: `interrupted: ${how}` });
      run.flushNotes();
    };
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
    const handlers = signals.map((s) => [s, () => interrupted(s)] as const);
    for (const [s, h] of handlers) process.on(s, h);
    const gone = () => interrupted('the test runner has ended');
    process.on('disconnect', gone);
    const unexpected = (e: unknown) =>
      run.fail({ case: 'FC-10', detail: `unexpected error: ${(e as Error)?.message ?? e}` });
    process.on('uncaughtException', unexpected);
    process.on('unhandledRejection', unexpected);

    let analysis: ReturnType<typeof core.analyse> | null = null;
    let main: Measurement | null = null;
    const stored: Answer[] = [];
    try {
      const { listed, actual, status, commit, protocolSha } = run.started;
      host.writeWhole(run.file('started.json'), {
        at: run.at(),
        run: run.number,
        ...(REAL
          ? {
              approval: {
                protocol: process.env.WP3_PERF2_APPROVED,
                commit: process.env.WP3_PERF2_COMMIT,
                git_dir: process.env.WP3_PERF2_GIT_DIR,
                review: process.env.WP3_PERF2_REVIEW ?? null,
              },
            }
          : { trial: 'not a measurement', a_measurement_would_be_refused_because: why }),
        commit,
        protocol_sha256: protocolSha,
        start_marker: run.marker,
        listed_files: listed.length,
        files: actual,
        status,
        size: run.size,
      });
      const admin = await connect(host.ADMIN('postgres'));
      const settings = (
        await admin.query(
          `select name, setting, boot_val, source from pg_settings where setting is distinct from boot_val order by 1`,
        )
      ).rows;
      const version = (await admin.query('select version() as v')).rows[0].v;
      await admin.end();
      host.writeWhole(run.file('environment.json'), {
        ...host.computer(),
        counters_at_the_start: run.machine0,
        waited_before_the_start: run.waiting,
        attempts_to_start_in_vain: REAL ? host.attempts(host.gitDir(), run.number, attempt) : 0,
        postgresql: version,
        database_settings_that_differ_from_the_default: settings,
      });

      run.server0 = await serverState(run);
      if ((run.server0.log as Reason[]).length) for (const f of run.server0.log as Reason[]) run.fail(f);
      stored.push({ kind: 'server', at: 'start', ...run.server0 });
      await build(run);
      main = new Measurement(run, (kind, v) => {
        if (kind !== 'check') return run.line(kind === 'raw' ? 'raw.jsonl' : 'blocks.jsonl', v);
        stored.push(v);
        if (v.kind === 'books') run.checks.push(v);
        host.writeWhole(run.file('checks.json'), stored);
      });
      await main.open();
      await main.main();
    } catch (e) {
      if (!(e instanceof Stopped)) {
        const x = e as Error & { more?: Answer };
        run.fail({ case: core.errorCase(e), detail: x.message, ...x.more });
      }
    }
    if (existsSync(run.file('watchdog.json'))) return leaveToWatchdog(run);

    // -- the end, or any stop ----------------------------------------------------------------------
    const stoppedEarly = run.stop;
    run.where = { step: 'end' };
    await main?.close();
    main ??= new Measurement(run, (_, v) => {
      stored.push(v);
      if (v.kind === 'books') run.checks.push(v);
      host.writeWhole(run.file('checks.json'), stored);
    });
    run.server0 ??= {};
    await restoreMaintenance(run, 'last attempt'); // only if a pause is still open
    await run.hook('before the last check', { run, measurement: main });
    await main.check(stoppedEarly ? 'the run stopped early' : 'the end', true);
    const changed = core.changedSince(
      run.started,
      host.checkout(host.ROOT, run.number),
      REAL ? path.relative(host.ROOT, run.dir) : null,
    ) as string[];
    if (changed.length)
      run.fail({ case: 'FC-14', detail: `changed since the start: ${changed.slice(0, 10).join(', ')}` });
    const planned = core.blockPlan(run.size);
    const raw = existsSync(run.file('raw.jsonl'))
      ? readFileSync(run.file('raw.jsonl'), 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l))
      : [];
    const complete = new Set(raw.map((r) => [r.round, r.mode, r.phase, r.block].join('|'))).size === planned.length;
    if (complete)
      try {
        analysis = core.analyse(raw, run.size);
        run.progress('analysis finished');
      } catch (e) {
        run.fail({ case: 'FC-10', detail: `analysis: ${(e as Error).message}` });
      }
    await run.hook('before the decision', { run });
    // §7.4: only for a complete run, from stored facts. Nothing is left out, and a FAIL stays a FAIL.
    let stability: ReturnType<typeof core.slowdown> | null = null;
    if (complete)
      try {
        const lines = readFileSync(run.file('blocks.jsonl'), 'utf8').trim().split('\n');
        stability = core.slowdown(
          lines.map((l) => JSON.parse(l)),
          run.size,
        );
        if (stability.errors.length) run.fail({ case: 'FC-15', detail: `blocks.jsonl: ${stability.errors[0]}` });
        if (stability.breach)
          run.disturbed({
            case: 'IV-3',
            detail: `both sides were at least ${core.STABLE.slow} times slower than usual in ${stability.longest} groups of blocks in a row`,
          });
      } catch (e) {
        run.fail({ case: 'FC-10', detail: `stability: ${(e as Error).message}` });
      }
    try {
      writeFileSync(run.file('server.log'), host.serverLog(run.startedAt));
    } catch (e) {
      run.fail({ case: 'FC-13', detail: `server log: ${(e as Error).message}` });
    }
    // The last look: a stopped watchdog, its time limit, a signal or an unexpected error. From here to the stored result
    // nothing is awaited.
    await main.watchdogWorks().catch((e: Fault) => run.fail({ case: 'FC-10', detail: e.message }));
    for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
    if (existsSync(run.file('watchdog.json'))) return leaveToWatchdog(run);
    const decision = core.decide({
      fails: run.fails,
      invalids: run.invalids,
      analysis,
      checks: run.checks,
      plannedChecks: 2 * (2 * run.size.rounds + 2),
    });
    const first = JSON.parse(readFileSync(path.join(host.ROOT, 'docs/reviews/evidence/wp3-perf/result.json'), 'utf8'))
      .scale as ScaleExpect;
    const counts = { ...run.scale, timings: undefined };
    const firstCounts = { ...first, timings: undefined };
    const result: Answer = {
      // A trial has no outcome about 3930, whatever its invented times say.
      outcome: REAL ? decision.outcome : 'TRIAL, NOT A RESULT',
      ...(REAL
        ? {}
        : {
            trial: {
              rules_would_say: decision.outcome === 'PASS' ? 'no FAIL or INVALID case' : decision.outcome,
              times: 'invented',
            },
          }),
      reasons: decision.reasons,
      at: run.at(),
      run: run.number,
      commit: run.started.commit,
      protocol_sha256: run.started.protocolSha,
      first_result: 'FAIL, 43 of 49: unchanged',
      earlier_official_runs: {
        1: 'FAIL, 0 of 49 rows measured: unchanged',
        2: 'FAIL, 48 of 49, with an earlier 3930: unchanged',
      },
      complete: core.assessment(analysis).complete,
      // §6.7: a run that ended early assesses no row, and a row without an assessment never counts as passed.
      assessment: core.assessment(analysis),
      // §9.1: a PASS counts only after the owner has accepted it.
      owner_review: core.ownerReview(decision.outcome, analysis, stability),
      samples: run.samples,
      spare_cycles: run.spare,
      stability,
      processor_time_of_parts: run.parts,
      checks_of_correctness: run.checks.length,
      history: { this_run: counts, first_run: firstCounts, databases: run.history },
      rows: (analysis?.rows ?? []).map((r) =>
        run.rehearsal
          ? withoutTimes(r)
          : {
              ...r,
              rounded: {
                p95: r.p95.map((x) => (x === null ? null : Math.round(x * 1000) / 1000)),
                added_ms: Math.round(r.added_ms * 1000) / 1000,
                added_pct: r.added_pct === null ? null : Math.round(r.added_pct * 1000) / 1000,
              },
            },
      ),
      ...(analysis
        ? {}
        : {
            rows_measured_so_far: 'incomplete: no pass or fail of their own, no p95 is calculated',
            blocks_with_samples: new Set(raw.map((r) => [r.round, r.mode, r.phase, r.block].join('|'))).size,
          }),
      ...(analysis?.errors.length ? { analysis_errors: analysis.errors } : {}),
      about_a_pass:
        'A pass alone does not accept migration 3930. OPT-7a and option B make queries faster that are older than 3930 and so offset part of its cost.',
    };
    host.writeWhole(run.file('result.json'), result);
    writeFileSync(run.file('result.md'), readable(result));
    const resultSha = core.sha256(readFileSync(run.file('result.json'))) as string;
    run.progress('result closed', { sha256: resultSha });
    run.say((result.assessment as Answer).text as string);
    if (result.owner_review)
      run.say(
        `NOT ACCEPTED: the owner must accept this result explicitly${(result.owner_review as Answer).fragile ? '. It is FRAGILE' : ''}`,
      );
    run.say(`${headline(result)}${run.trial ? ` (${(result.trial as Answer).rules_would_say})` : ''}`);
    for (const l of core.counted((decision.reasons as Reason[]).map((r) => `  ${r.case}: ${r.detail ?? r.what ?? ''}`)))
      run.say(l);

    await run.hook('result stored', { run });
    // -- only after a complete run: supplementary cases, plans ---------------------------------------
    const cases = new Set((decision.reasons as Reason[]).map((r) => r.case));
    const intact = Boolean(analysis) && decision.outcome !== 'INVALID' && [...cases].every((c) => c === 'FC-16');
    let extra: boolean | void = true;
    if (intact) {
      extra = await supplementary(run, resultSha);
      if (extra) extra = await plans(run);
      run.say(
        `supplementary cases and plans: ${extra ? 'complete' : 'INCOMPLETE OR FAILED: they block the acceptance of 3930'}`,
      );
    }
    appendFileSync(
      run.file('result.md'),
      `\n**Supplementary cases SP-1 and SP-2 and the plans (never part of the 49 rows): ${
        !intact
          ? 'not run'
          : extra
            ? 'complete, without a failure'
            : 'incomplete or failed. This blocks the acceptance of migration 3930'
      }.**\n`,
    );
    if (intact && extra && !run.trial?.keep) for (const db of run.databases) await dropDb(db);
    await closeHarness();
    for (const [s, h] of handlers) process.off(s, h);
    process.off('disconnect', gone);
    process.off('uncaughtException', unexpected);
    process.off('unhandledRejection', unexpected);
    run.flushNotes(true);
    writeFileSync(run.file('SHA256SUMS'), host.sums(run.dir));
    const w = run.watchdog;
    if (w.connected) w.send({ done: true });
    if (w.exitCode === null && w.signalCode === null) await new Promise((r) => w.once('exit', r));
    if (REAL)
      expect({ outcome: decision.outcome, supplementary: intact && extra === true }).toEqual({
        outcome: 'PASS',
        supplementary: true,
      });
  });
});
