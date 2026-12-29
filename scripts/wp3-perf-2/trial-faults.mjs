/**
 * Trials only: invented times and one deliberate fault, chosen with WP3_PERF2_FAULT. The instrument refuses this
 * module (WP3_PERF2_TRIAL) in a measurement.
 */
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ADMIN, CONTAINER, OWNER, ROOT, run } from './host.mjs';
import { connect } from './check.mjs';
import { read } from './maintenance.mjs';

const fault = process.env.WP3_PERF2_FAULT ?? 'none';
let used = false;
let resultStored = false;
let machineReadings = 0;
let readings = 0;
const THEM = { pid: 1, command: 'invented tsc', started: '1', uid: 4242, sid: 1, container: false };
const once = (when = true) => when && !used && (used = true);
const db = (m, side) => `m7_${m.run.names[side]}`;
async function sql(url, text, params) {
  const c = await connect(url);
  try {
    return (await c.query(text, params)).rows;
  } finally {
    await c.end();
  }
}
const m2file = (m) => path.join(m.run.dir, 'raw.jsonl');
const inPhase = (x, phase) => x.measurement.run.where.phase === phase;
/** A purchased credit too many, on an organisation that the instrument knows. */
const breakBalance = async (m, side = 'after') => {
  const [o] = [...m.run.books[side].organisations.keys()].slice(-1);
  const c = await connect(ADMIN(db(m, side)));
  await c.query(`set session_replication_role = replica`);
  await c.query(
    `update public.credit_balances set purchased_available = purchased_available + 1 where organisation_id = $1`,
    [o],
  );
  await c.end();
};

export default function hook(point, x) {
  switch (point) {
    case 'invented time': // before 100, after 101, look-up of a key 1: inside the limits
      if (x.op === 'request_key_lookup') return 1;
      // Outside the limits, but a very slow “before” in one or two rounds hides it.
      if (/^fragile/.test(fault) && x.op === 'refund') return x.side === 'after' ? 106 : x.where.round >= 3 ? 200 : 100;
      return x.side === 'before' ? 100 : /(^| and )slow$/.test(fault) && x.op === 'refund' ? 106 : 101;
    case 'answer':
      if (fault === 'wrong decision' && x.side === 'after' && x.call === 'preview, first version' && once())
        return 'wrong';
      if (fault === 'wrong answer' && x.side === 'after' && x.call === 'request, same key again' && once())
        return 'wrong';
      return undefined;
    case 'reading before the start':
      return fault === 'not quiet before the start' ? { busy_pct: 60 } : undefined;
    case 'migrations read':
      if (fault === 'other migration') x.files['20261225003930_generation_charging.sql'] += '\n-- changed';
      if (fault === 'other baseline') x.files['20261223003920_job_recovery_isolation.sql'] += '\n-- changed';
      return undefined;
    case 'database migrated':
      if (fault === 'switch on' && x.side === 'after')
        return x.db.sql(`update app.feature_flags set enabled = true where key = 'plan_changes'`);
      if (fault === 'switch missing' && x.side === 'before')
        return x.db.sql(`delete from app.feature_flags where key = 'job_lanes'`);
      return undefined;
    case 'machine':
      machineReadings++;
      if (machineReadings < 2) return undefined; // the reading at the start of the run
      if (fault === 'swapping') return { pages_swapped_out: 1e12 };
      if (fault === 'program ended for memory') return { oom_kills: 1e12 };
      if (fault === 'no memory reading') return { oom_kills: null };
      return undefined;
    case 'invented duration': {
      // The last round is slow: on both sides, or on the side of 3930 only.
      if (!/^slowdown/.test(fault) || x.step.round !== 3) return 1;
      return fault === `slowdown, ${x.step.side === 'before' ? 'one side' : 'before only'}` ? 1 : 1.5;
    }
    case 'use of a block':
      if (/program beside the blocks/.test(fault))
        return {
          total: 1000,
          ticks: { database: 500, instrument: 100, other: 100, unclear: 0 },
          others: [
            {
              pid: 1,
              command: 'invented',
              started: '1',
              ticks: 100,
              uid: /^own/.test(fault) ? process.getuid() : 4242,
              sid: 1,
              container: false,
            },
          ],
        };
      return undefined;
    case 'host':
      return /^steal/.test(fault) ? 'steal' : undefined;
    case 'reading':
      // Six readings that are not quiet: one block. “lasting”: every block.
      if (/^other user/.test(fault) && !/after a block/.test(fault) && (/lasting/.test(fault) || readings++ < 6))
        // The use is invented too. Otherwise a real program that works for a moment decides the reading (FC-12).
        return {
          busy_pct: 60,
          listed: [THEM],
          others: [],
          ticks: { database: 0, instrument: 0, other: 0, unclear: 0 },
        };
      return undefined;
    case 'programs after a block':
      if (fault === 'supplementary, other user') return resultStored && once() ? [THEM] : undefined;
      return fault === 'other user after a block' && once() ? [THEM] : undefined;
    case 'before the pause':
      if (fault === 'maintenance active' && x.copy !== 'base') return busyMaintenance(x);
      return undefined;
    case 'maintenance paused':
      return paused(x);
    case 'before the confirmation':
      if (fault === 'off before the first block') return switchOff();
      return undefined;
    case 'restoring':
      if (fault === 'restore never' || (fault === 'restore late' && x.copy === 'after')) return 'skip';
      return undefined;
    case 'block prepared':
      if (x.step.block !== 1) return undefined;
      if (fault === 'listed program' && once())
        // Its name is on the list; it only sleeps.
        spawn('bash', ['-c', 'exec -a "invented tsc" sleep 25'], {
          shell: false,
          stdio: 'ignore',
          detached: true,
        }).unref();
      if (fault === 'open query' && once())
        void connect(OWNER(db(x.measurement, 'before'))).then((c) =>
          c.query('select pg_sleep(20)').then(
            () => c.end(),
            () => {},
          ),
        );
      if (fault === 'watchdog killed' && once()) process.kill(x.measurement.run.watchdog.pid, 'SIGKILL');
      return undefined;
    case 'inside a block':
      if (fault === 'off and on in a block' && once())
        return switchOff().then(async () => {
          await sql(ADMIN('postgres'), 'alter system reset autovacuum');
          await sql(ADMIN('postgres'), 'select pg_reload_conf()');
        });
      return inside(x);
    case 'part finished':
      if (fault === 'off after a part') return switchOff();
      if (['balance', 'steal and balance', 'other user and balance'].includes(fault) && once())
        return breakBalance(x.measurement);
      if (fault === 'changed checkout' && once())
        return writeFileSync(path.join(ROOT, 'wp3-perf-2-trial.tmp'), 'trial\n');
      if (fault === 'missing samples' && once()) {
        const raw = m2file(x.measurement);
        return writeFileSync(raw, readFileSync(raw, 'utf8').split('\n').slice(1).join('\n'));
      }
      if (fault === 'missing block' && once()) {
        const blocks = path.join(x.measurement.run.dir, 'blocks.jsonl');
        const lines = readFileSync(blocks, 'utf8').split('\n');
        lines.splice(
          lines.findIndex((l) => JSON.parse(l).block === 1),
          1,
        );
        return writeFileSync(blocks, lines.join('\n'));
      }
      if (fault === 'broken rules' && once()) return breakRules(x.measurement);
      if (SINGLE[fault] && once()) return breakOne(x.measurement, SINGLE[fault]);
      if (fault === 'check impossible' && once())
        return sql(ADMIN('postgres'), `alter database "${db(x.measurement, 'after')}" connection limit 0`);
      if (fault === 'double charge' && once()) return doubleCharge(x.measurement);
      return undefined;
    case 'before the last check':
      if (fault === 'killed at the end' && once()) process.kill(process.pid, 'SIGKILL');
      return undefined;
    case 'before the decision':
      if (fault === 'watchdog killed at the end' && once()) process.kill(x.run.watchdog.pid, 'SIGKILL');
      if (fault === 'signal at the end' && once()) process.kill(process.pid, 'SIGTERM');
      if (fault === 'unexpected error' && once()) void Promise.reject(new Error('invented'));
      return undefined;
    case 'result stored':
      resultStored = true;
      if (fault === 'killed after the result' && once()) process.kill(process.pid, 'SIGKILL');
      return undefined;
    case 'spare cycle finished':
      return spare(x);
    case 'plans counted':
      if (x.side !== 'after') return undefined;
      if (fault === 'plans, balance' && once()) return breakBalance(x);
      if (fault === 'plans, double charge' && once())
        return doubleCharge({ run: x.run, control: { after: x.session } });
      return undefined;
    case 'supplementary part finished':
      if (fault === 'supplementary balance' && once()) return breakBalance(x.measurement);
      return undefined;
    default:
      return undefined;
  }
}

/** A real maintenance worker is at work in the database that is about to be copied, and needs some seconds. */
async function busyMaintenance(x) {
  const db = `m7_${x.run.names.base}`;
  if (x.copy === 'before')
    await sql(
      ADMIN(db),
      `create table app.trial_busy with (autovacuum_vacuum_cost_delay = 50, autovacuum_vacuum_cost_limit = 20) as
         select n, repeat('x', 500) as t from generate_series(1, 3000) n`,
    );
  await sql(ADMIN(db), 'update app.trial_busy set n = n');
  for (let i = 0; i < 1300; i++) {
    const r = await sql(
      ADMIN('postgres'),
      `select 1 from pg_stat_activity where datname = $1 and backend_type = 'autovacuum worker' and query like '%trial_busy%'`,
      [db],
    );
    if (r.length) return;
    if (i % 50 === 0) x.run.progress('trial: waiting for a maintenance worker');
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('the trial found no maintenance worker');
}

async function switchOff() {
  await sql(ADMIN('postgres'), 'alter system set autovacuum = off');
  await sql(ADMIN('postgres'), 'select pg_reload_conf()');
  await new Promise((r) => setTimeout(r, 500));
}

/** Faults while automatic maintenance is off, before the copy for the 3930 side. */
async function paused(x) {
  if (x.copy !== 'after' || !/^copy, /.test(fault)) return;
  const base = `m7_${x.run.names.base}`;
  const c = await connect(ADMIN('postgres'));
  const s = await read(c).finally(() => c.end());
  if (s.autovacuum !== 'off' || s.launcher || s.workers) throw new Error('the trial expected a pause');
  if (fault === 'copy, database error') await connect(ADMIN(base)); // PostgreSQL refuses to copy a database in use
  if (fault === 'copy, exception') throw new Error('invented');
  if (fault === 'copy, other setting') {
    await sql(ADMIN('postgres'), 'alter system set vacuum_cost_page_hit = 2');
  }
  if (fault === 'copy, SIGKILL while copying') {
    const watch = await connect(ADMIN('postgres'));
    const look = async () => {
      const { rows } = await watch.query(
        `select 1 from pg_stat_activity where state = 'active' and query like 'create database m7_wp3p2_trial_3930%'`,
      );
      if (rows.length) process.kill(process.pid, 'SIGKILL');
      setTimeout(look, 1);
    };
    void look();
    return;
  }
  if (/^copy, SIG/.test(fault)) {
    process.kill(process.pid, fault.slice(6));
    await new Promise((r) => setTimeout(r, 200));
  }
  if (fault === 'copy, hang') for (;;) await new Promise((r) => setTimeout(r, 3_600_000));
  if (fault === 'copy, server crash') {
    const [{ pid }] = await sql(ADMIN('postgres'), 'select pg_backend_pid() as pid');
    const d = await connect(ADMIN('postgres'));
    const own = (await d.query('select pg_backend_pid() as pid')).rows[0].pid;
    if (own !== pid) run('docker', ['exec', CONTAINER, 'sh', '-c', `kill -9 ${own}`]);
  }
  if (fault === 'copy, lost connection') {
    const d = await connect(ADMIN('postgres'));
    const own = (await d.query('select pg_backend_pid() as pid')).rows[0].pid;
    await sql(ADMIN('postgres'), 'select pg_terminate_backend($1)', [own]);
  }
}

/** 'spare 50': in every block of phase 6 the second session needs exactly 50 spare cycles; 'none': it never ends. */
const SPARE = /^spare (\d+|none)(?:, (before|after))?$/.exec(fault);
let held = false;
async function spare(x) {
  if (!held || x.used !== Number(SPARE?.[1])) return;
  held = false;
  while (x.working() > 0 && !x.measurement.run.stop) await new Promise((r) => setTimeout(r, 1));
}

async function inside(x) {
  const { measurement: m, session: s, side } = x;
  if (SPARE && inPhase(x, 'expiry') && m.sessions[side].length > 1 && (!SPARE[2] || SPARE[2] === side)) {
    // The first session waits until the second one has used the wanted number of spare cycles.
    held = true;
    while (held && !m.run.stop) await new Promise((r) => setTimeout(r, 1));
  } else if (fault === 'lost connection' && once(m.sessions[side].length > 1)) {
    await sql(ADMIN('postgres'), `select pg_terminate_backend($1)`, [m.sessions[side][1].pid]);
  } else if (fault === 'hang' && once(inPhase(x, 'generation'))) {
    const c = await connect(OWNER(db(m, side)));
    await c.query('begin');
    await c.query('lock table public.credit_balances in access exclusive mode');
  } else if (fault === 'hang in the instrument' && once()) {
    for (;;) await new Promise((r) => setTimeout(r, 3_600_000));
  } else if (/^SIG|and SIG/.test(fault) && once(inPhase(x, 'generation'))) {
    process.kill(process.pid, fault.split(' ').at(-1));
    await new Promise((r) => setTimeout(r, 200));
  } else if (fault === 'database error' && once()) {
    await s.sql('select 1 / 0');
  } else if (fault === 'server crash' && once()) {
    // One backend of the local container dies: PostgreSQL ends all connections and recovers.
    run('docker', ['exec', CONTAINER, 'sh', '-c', `kill -9 ${s.pid}`]);
  } else if (fault === 'deadlock' && once()) {
    const [a, b] = [await connect(OWNER(db(m, side))), await connect(OWNER(db(m, side)))];
    for (const [c, n] of [
      [a, 1],
      [b, 2],
    ]) {
      await c.query('begin');
      await c.query('select pg_advisory_xact_lock($1)', [n]);
    }
    await Promise.allSettled([a.query('select pg_advisory_xact_lock(2)'), b.query('select pg_advisory_xact_lock(1)')]);
    await Promise.allSettled([a.end(), b.end()]);
  }
}

/** A second paid version whose books agree in the database, but which no customer has asked for. */
async function doubleCharge(m) {
  const s = m.control.after;
  const o = [...m.run.books.after.organisations.entries()].find(([, v]) => v.avail > 0 && v.pifs > 0)?.[0];
  const [u] = await s.sql('select user_id from public.organisation_members where organisation_id = $1 limit 1', [o]);
  const note = s.note;
  s.note = () => {}; // the instrument does not learn about it
  try {
    await s.paid('request, one credit', false, await s.prepareGeneration({ userId: u.user_id, orgId: o }));
  } finally {
    s.note = note;
  }
}

/** One violation of each charging rule on the after side, past all protections of the database. */
async function breakRules(m) {
  const c = await connect(ADMIN(db(m, 'after')));
  await c.query('begin');
  await c.query('set local session_replication_role = replica');
  for (const i of [
    'generation_jobs_one_active_version_attempt',
    'pif_versions_details_paid_once',
    'pif_versions_content_generated_once',
    'credit_reservations_one_live_per_version',
  ])
    await c.query(`drop index public.${i}`);
  const one = async (text) => {
    const r = await c.query(text);
    if (r.rowCount < 1) throw new Error(`the trial changed nothing: ${text}`);
  };
  // The newest PIF with a paid and a free generated version and a failed copy: all its attempts are ended.
  const g = `select v.id from public.pif_versions v where v.generated_at is not null and v.charge_type = 'credit' order by v.created_at desc`;
  await one(`update public.generation_jobs set status = 'queued' where kind = 'version' and pif_record_id =
    (select pif_record_id from public.pif_versions where charge_type = 'free_minor_revision' order by created_at desc limit 1)`); // INV-1
  await one(
    `update public.generation_jobs set pif_record_id = gen_random_uuid() where id = (select id from public.generation_jobs where kind = 'rerender' limit 1)`,
  ); // INV-2
  await one(`update public.pif_versions v set content_hash = (select w.content_hash from public.pif_versions w where w.pif_record_id = v.pif_record_id and w.charge_type = 'credit' limit 1),
    charge_type = 'free_correction' where v.id = (select id from public.pif_versions where charge_type = 'free_minor_revision' limit 1)`); // INV-3 and INV-4
  await one(`insert into public.credit_reservations select (jsonb_populate_record(r, jsonb_build_object('id', gen_random_uuid(), 'idempotency_key', gen_random_uuid()))).*
    from public.credit_reservations r where r.pif_version_id in (${g} limit 1)`); // INV-5
  await one(
    `update public.credit_reservations set status = 'released' where status = 'consumed' and pif_version_id in (${g} offset 1 limit 1)`,
  ); // INV-7
  await one(`update public.generation_jobs set reservation_id = null where pif_version_id in (${g} offset 2 limit 1)`); // INV-8
  await one(
    `update public.generation_jobs set request_fingerprint = repeat('0', 64) where id = (select id from public.generation_jobs where kind = 'rerender' order by created_at desc limit 1)`,
  ); // INV-6
  await c.query('commit');
  await c.end();
}

/** One change only, so that exactly one part of a rule has to find it. */
const paid = `select id from public.pif_versions where generated_at is not null and charge_type = 'credit' order by created_at desc limit 1`;
const SINGLE = {
  'other request': `update public.generation_jobs set request_fingerprint = repeat('0', 64) where id = (select id from public.generation_jobs where kind = 'version' order by created_at desc limit 1)`,
  'other PDF': `update public.generation_jobs set output_document_id = (select output_document_id from public.generation_jobs where output_document_id is not null order by created_at limit 1)
     where id = (select id from public.generation_jobs where output_document_id is not null order by created_at desc limit 1)`,
  'used credit missing': `update public.credit_reservations set status = 'released' where status = 'consumed' and pif_version_id in (${paid})`,
  'credit without attempt': `update public.generation_jobs set reservation_id = null where pif_version_id in (${paid})`,
};
async function breakOne(m, text) {
  const c = await connect(ADMIN(db(m, 'after')));
  await c.query('set session_replication_role = replica');
  const r = await c.query(text);
  await c.end();
  if (r.rowCount < 1) throw new Error('the trial changed nothing');
}
