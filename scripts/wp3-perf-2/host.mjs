/** WP3 replacement performance protocol: what the instrument and its watchdog read from the computer, Git and Docker. */
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EVIDENCE, isListed, listedFiles, MUST_BE_LISTED, PROTOCOL, sha256 } from './core.mjs';

export const ROOT = path.resolve(import.meta.dirname, '../..');
export const CONTAINER = 'supabase_db_pif-studio';
const HOST = '127.0.0.1:54322';
export const OWNER = (db) => `postgresql://postgres:postgres@${HOST}/${db}`;
export const ADMIN = (db) => `postgresql://supabase_admin:postgres@${HOST}/${db}`;

export const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, {
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 1 << 30,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...opts,
  });
const git = (args, root = ROOT) => run('git', args, { cwd: root });
const read = (f) => {
  try {
    return readFileSync(f, 'utf8');
  } catch {
    return null;
  }
};
export const shaOf = (file, root = ROOT) => {
  try {
    return sha256(readFileSync(path.join(root, file)));
  } catch {
    return null;
  }
};
/** Written completely or not at all. */
export function writeWhole(file, value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 1) + '\n';
  writeFileSync(`${file}.part`, text);
  renameSync(`${file}.part`, file);
}

// ---------------------------------------------------------------------------
// Processes and processor time
// ---------------------------------------------------------------------------
/** The fields of /proc/<pid>/stat that are needed; null when the process has ended. */
export function processStat(pid) {
  const t = read(`/proc/${pid}/stat`);
  if (!t) return null;
  const f = t.slice(t.lastIndexOf(')') + 2).split(' ');
  return {
    pid: Number(pid),
    name: t.slice(t.indexOf('(') + 1, t.lastIndexOf(')')),
    state: f[0],
    ppid: Number(f[1]),
    pgid: Number(f[2]),
    sid: Number(f[3]),
    ticks: Number(f[11]) + Number(f[12]),
    start: f[19],
  };
}
let supabase = { at: 0, ids: [] };
/** Containers of the local Supabase stack. */
function stackIds() {
  if (Date.now() - supabase.at > 60_000) {
    const ids = run('docker', ['ps', '--no-trunc', '--format', '{{.ID}} {{.Names}}'])
      .split('\n')
      .filter((l) => /^\S+ supabase_/.test(l))
      .map((l) => l.split(' ')[0]);
    supabase = { at: Date.now(), ids };
  }
  return supabase.ids;
}
const DOCKER = new Set(['dockerd', 'containerd', 'containerd-shim', 'docker-proxy', 'runc', 'docker-init']);

/** All processes with their processor time and group. `own`: process groups of the instrument and the watchdog. */
export function processes(own) {
  const ids = stackIds();
  const all = [];
  for (const d of readdirSync('/proc'))
    if (/^\d+$/.test(d)) {
      const p = processStat(d);
      if (p) all.push(p);
    }
  return all.map((p) => {
    const cgroup = read(`/proc/${p.pid}/cgroup`) ?? '';
    const container = /(?:docker[-/])([0-9a-f]{64})/.exec(cgroup)?.[1] ?? null;
    let group = 'other';
    if (container && ids.includes(container)) group = 'database';
    else if (own.includes(p.pgid)) group = 'instrument';
    else if (DOCKER.has(p.name) || p.name.startsWith('containerd-shim')) group = 'database';
    else if (p.pid === 2 || p.ppid === 2) group = 'unclear'; // the kernel works for somebody else
    return { ...p, group, container };
  });
}
export function cpu() {
  const f = read('/proc/stat').split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
  return { idle: f[3] + f[4], steal: f[7], total: f.slice(0, 8).reduce((x, y) => x + y, 0) };
}
const command = (p) => (read(`/proc/${p.pid}/cmdline`) ?? '').replaceAll('\0', ' ').trim() || p.name;
/** What is needed to decide about another program (§6.6). */
export function describe(p) {
  const status = read(`/proc/${p.pid}/status`);
  const uid = /^Uid:\s+(\d+)/m.exec(status ?? '')?.[1];
  return {
    pid: p.pid,
    command: command(p).slice(0, 300),
    started: p.start,
    uid: uid === undefined ? null : Number(uid),
    sid: p.sid,
    ppid: p.ppid,
    parent: (read(`/proc/${p.ppid}/comm`) ?? '').trim() || null,
    container: Boolean(p.container),
  };
}
/** Programs of the list that run beside the instrument. The whole command counts, not its stored beginning. */
export const listedPrograms = (all) =>
  all.filter((p) => p.group !== 'instrument' && p.state !== 'Z' && isListed(command(p))).map(describe);

/**
 * Programs in the process group of the instrument that do not belong to it. They would be counted as the instrument.
 * Its own are the programs that started it, and everything below the first of them that names Vitest.
 */
export function strangers(all, pid) {
  const by = new Map(all.map((p) => [p.pid, p]));
  const pgid = by.get(pid).pgid;
  const line = [];
  for (let p = by.get(pid); p && p.pgid === pgid; p = by.get(p.ppid)) line.push(p.pid);
  const top =
    line.filter((x) => /vitest/.test(command(by.get(x))) && !/^(ba|da|z)?sh$/.test(by.get(x).name)).at(-1) ?? pid;
  const below = (p) => {
    for (let x = p; x; x = by.get(x.ppid)) if (x.pid === top) return true;
    return false;
  };
  return all.filter((p) => p.pgid === pgid && p.state !== 'Z' && !line.includes(p.pid) && !below(p)).map(describe);
}

/** Processor use by group between two readings of processes() and cpu(). */
export function usage([a, ca], [b, cb]) {
  const before = new Map(a.map((p) => [`${p.pid}|${p.start}`, p.ticks]));
  const ticks = { database: 0, instrument: 0, other: 0, unclear: 0 };
  const others = [];
  for (const p of b) {
    const t = p.ticks - (before.get(`${p.pid}|${p.start}`) ?? 0);
    if (t <= 0) continue;
    ticks[p.group] += t;
    if (p.group === 'other') others.push([t, p]);
  }
  const total = cb.total - ca.total;
  const busy = total - (cb.idle - ca.idle);
  const steal = cb.steal - ca.steal;
  // What no living process explains: short programs that have ended, and interrupts.
  ticks.unclear += Math.max(0, busy - steal - ticks.database - ticks.instrument - ticks.other - ticks.unclear);
  return {
    total,
    busy,
    steal,
    ticks,
    others: others.sort((x, y) => y[0] - x[0]).map(([t, p]) => ({ ...describe(p), ticks: t })),
  };
}

// ---------------------------------------------------------------------------
// Stability of the computer (protocol §7.2 to §7.4)
// ---------------------------------------------------------------------------
/** Number after a name in a text of the kernel, or null. */
const counter = (text, name) => {
  const m = new RegExp(`^${name}:?\\s+(\\d+)`, 'm').exec(text ?? '');
  return m ? Number(m[1]) : null;
};
/** Time in microseconds that programs waited for this resource, or null when the kernel does not say. */
const waited = (what, kind) => {
  const m = new RegExp(`^${kind} .*total=(\\d+)`, 'm').exec(read(`/proc/pressure/${what}`) ?? '');
  return m ? Number(m[1]) : null;
};
/** Counters of the computer. What it does not show is null and is reported as not observable. */
export function machine() {
  const [vm, mem] = [read('/proc/vmstat'), read('/proc/meminfo')];
  const cpus = readdirSync('/sys/devices/system/cpu').filter((d) => /^cpu\d+$/.test(d));
  const each = (f) => cpus.map((c) => read(`/sys/devices/system/cpu/${c}/${f}`)).filter((x) => x !== null);
  const [core, pack, speed] = [
    each('thermal_throttle/core_throttle_count'),
    each('thermal_throttle/package_throttle_count'),
    each('cpufreq/scaling_cur_freq'),
  ];
  const sum = (xs) => (xs.length ? xs.reduce((a, x) => a + Number(x), 0) : null);
  return {
    pages_swapped_in: counter(vm, 'pswpin'),
    pages_swapped_out: counter(vm, 'pswpout'),
    oom_kills: counter(vm, 'oom_kill'),
    memory_available_kb: counter(mem, 'MemAvailable'),
    swap_total_kb: counter(mem, 'SwapTotal'),
    waited_us: {
      cpu: waited('cpu', 'some'),
      memory: waited('memory', 'some'),
      io: waited('io', 'some'),
    },
    thermal_throttling: core.length || pack.length ? { core: sum(core), package: sum(pack) } : null,
    processor_khz: speed.length ? speed.map(Number) : null,
  };
}

let area = null;
/**
 * A fixed piece of work without the database: arithmetic, then jumps through 32 MB of memory. It shows how fast the
 * computer is by itself. For information only: no rule uses it (§7.4).
 */
export function fixedWork() {
  if (!area) {
    area = new Uint32Array(1 << 23);
    for (let i = 0; i < area.length; i++) area[i] = i;
  }
  const t0 = performance.now();
  let a = 20261227;
  for (let i = 0; i < 20_000_000; i++) a = (Math.imul(a ^ (a >>> 15), 0x2c1b3c6d) + i) >>> 0;
  const t1 = performance.now();
  let at = a & (area.length - 1);
  for (let i = 0; i < 1_000_000; i++) at = (Math.imul(area[at] ^ i, 0x9e3779b1) >>> 9) & (area.length - 1);
  return { arithmetic_ms: t1 - t0, memory_ms: performance.now() - t1, check: (a ^ at) >>> 0 };
}

// ---------------------------------------------------------------------------
// Docker
// ---------------------------------------------------------------------------
export function containerState() {
  const [restarts, oom, started, running, pid] = run('docker', [
    'inspect',
    CONTAINER,
    '--format',
    '{{.RestartCount}} {{.State.OOMKilled}} {{.State.StartedAt}} {{.State.Running}} {{.State.Pid}}',
  ])
    .trim()
    .split(' ');
  return { restarts: Number(restarts), oom: oom === 'true', started, running: running === 'true', pid: Number(pid) };
}
/** Log of the database server since a moment. Docker writes it to both streams. */
export const serverLog = (since) => run('sh', ['-c', `docker logs --since "$1" ${CONTAINER} 2>&1`, 'sh', since]);

// ---------------------------------------------------------------------------
// The checkout
// ---------------------------------------------------------------------------
const status = (root) =>
  git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'], root)
    .split('\0')
    .filter(Boolean)
    .map((l) => ({ code: l.slice(0, 2), path: l.slice(3) }));

/** Commit, `git status` and the checksum of every listed file: read at the start and at the end (FC-14). */
export function checkout(root = ROOT, run = 0) {
  const protocol = read(path.join(root, PROTOCOL)) ?? '';
  const migrations = readdirSync(path.join(root, 'supabase/migrations'))
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => `supabase/migrations/${f}`);
  const listed = listedFiles(protocol);
  const files = [...new Set([...listed.map((l) => l.file), ...MUST_BE_LISTED, ...migrations])];
  return {
    commit: git(['rev-parse', 'HEAD'], root).trim(),
    protocolSha: sha256(protocol),
    listed,
    migrations,
    status: status(root),
    earlier: folders(root).filter((f) => f.run !== run),
    actual: Object.fromEntries(files.map((f) => [f, shaOf(f, root)])),
  };
}
export const gitDir = (root = ROOT) =>
  realpathSync(path.resolve(root, git(['rev-parse', '--git-common-dir'], root).trim()));

/** Earlier runs: number, stored outcome, and whether the folder still matches its SHA256SUMS. */
export function folders(root = ROOT) {
  const dir = path.join(root, EVIDENCE);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((d) => /^run-\d+$/.test(d))
    .map((d) => {
      const here = path.join(dir, d);
      const json = (f) => JSON.parse(read(path.join(here, f)) ?? 'null');
      const outcomes = [json('result.json')?.outcome, json('closure.json')?.outcome].filter(Boolean);
      return {
        run: Number(d.slice(4)),
        outcome: outcomes.includes('FAIL') ? 'FAIL' : (outcomes[0] ?? null),
        intact: sums(here) === read(path.join(here, 'SHA256SUMS')),
        sums: sha256(read(path.join(here, 'SHA256SUMS')) ?? ''),
      };
    });
}
/** The content of SHA256SUMS for a folder: every file except itself. */
export const sums = (dir) =>
  readdirSync(dir)
    .filter((f) => f !== 'SHA256SUMS' && statSync(path.join(dir, f)).isFile())
    .sort()
    .map((f) => `${sha256(readFileSync(path.join(dir, f)))}  ${f}\n`)
    .join('');

/**
 * Attempts to start (§7.1), kept beside the start markers, so that every worktree sees them. A line is written when the
 * waiting begins and another when it ends, except when the instrument itself was ended. An attempt without the line "started" was in vain: also one that was
 * ended by hand, by an error or by a refusal after the waiting.
 */
const ATTEMPTS = 'wp3-perf-2-attempts.jsonl';
export const addAttempt = (dir, x) => appendFileSync(path.join(dir, ATTEMPTS), `${JSON.stringify(x)}\n`);
/**
 * Attempts in vain for this run, without the present one. A line that cannot be read counts for every run.
 * @param {string} dir
 * @param {number} run
 * @param {string | null} present
 */
export function attempts(dir, run, present = null) {
  const open = new Set();
  let unclear = 0;
  for (const l of (read(path.join(dir, ATTEMPTS)) ?? '').split('\n').filter(Boolean))
    try {
      const x = JSON.parse(l);
      if (x.run !== run || x.attempt === present) continue;
      if (x.step === 'started') open.delete(x.attempt);
      else open.add(x.attempt);
    } catch {
      unclear++;
    }
  return open.size + unclear;
}

/** The versions of core.VERSIONS that can be read here; the version of PostgreSQL comes from the server. */
export function versions(c = computer()) {
  return {
    database_image: /sha256:[0-9a-f]{64}/.exec(c.database_image.digest)?.[0] ?? null,
    supabase_tool: c.supabase_tool,
    node: c.node,
    npm: c.npm,
    vitest: c.vitest,
    pg: c.pg,
    docker: c.docker,
  };
}

/**
 * Everything refusals() needs. `db` holds what was read from the database server.
 * @param {any} _
 */
export function facts({ root = ROOT, env = process.env, own, pid = process.pid, db, attempt = null }) {
  const c = checkout(root);
  const dir = gitDir(root);
  const tracked = new Set(git(['ls-tree', '-r', '--name-only', 'HEAD'], root).split('\n'));
  // Settings that would change the instrument's work or its connections.
  const allowed = [
    'WP3_PERF2',
    'WP3_PERF2_RUN',
    'WP3_PERF2_APPROVED',
    'WP3_PERF2_COMMIT',
    'WP3_PERF2_GIT_DIR',
    'WP3_PERF2_REVIEW',
  ];
  const environment = Object.keys(env).filter(
    (k) =>
      (/^WP3_PERF2/.test(k) && !allowed.includes(k)) ||
      /^PG[A-Z]/.test(k) ||
      ['M7_DB_HOST', 'M7_POOL_MAX', 'M7_DB_CONTAINER'].includes(k),
  );
  const review = env.WP3_PERF2_REVIEW;
  const all = processes(own);
  return {
    ...c,
    approval: {
      run: env.WP3_PERF2_RUN,
      protocol: env.WP3_PERF2_APPROVED,
      commit: env.WP3_PERF2_COMMIT,
      gitDir: env.WP3_PERF2_GIT_DIR && existsSync(env.WP3_PERF2_GIT_DIR) ? realpathSync(env.WP3_PERF2_GIT_DIR) : null,
      review: review && tracked.has(review) ? review : null,
    },
    gitDir: dir,
    untracked: [PROTOCOL, ...MUST_BE_LISTED, ...c.migrations].filter((f) => !tracked.has(f)),
    markers: readdirSync(dir)
      .flatMap((f) => /^wp3-perf-2-run-(\d+)\.json$/.exec(f)?.[1] ?? [])
      .map(Number),
    folders: folders(root),
    listedPrograms: listedPrograms(all),
    strangers: strangers(all, pid),
    environment,
    attempts: attempts(dir, Number(env.WP3_PERF2_RUN), attempt),
    ...db,
    versions: { ...versions(), ...db.versions },
  };
}

export function computer() {
  const c = os.cpus();
  const version = (cmd, args) => {
    try {
      return run(cmd, args, { cwd: ROOT }).trim().split('\n')[0];
    } catch (e) {
      return `not readable: ${String(e.message).slice(0, 80)}`;
    }
  };
  const pkg = (n) => JSON.parse(read(path.join(ROOT, 'node_modules', n, 'package.json'))).version;
  const image = run('docker', ['inspect', CONTAINER, '--format', '{{.Config.Image}} {{.Image}}']).trim().split(' ');
  return {
    processor: c[0].model,
    cores: c.length,
    memory_bytes: os.totalmem(),
    system: /PRETTY_NAME="(.*)"/.exec(read('/etc/os-release') ?? '')?.[1] ?? os.type(),
    kernel: os.release(),
    first_run_computer: 'four processors, Intel Xeon 2.10 GHz',
    node: process.version,
    npm: version('npm', ['--version']),
    pg: pkg('pg'),
    vitest: pkg('vitest'),
    supabase_tool: pkg('supabase'),
    docker: version('docker', ['version', '--format', '{{.Server.Version}}']),
    database_image: {
      name: image[0],
      id: image[1],
      digest: version('docker', ['image', 'inspect', image[1], '--format', '{{join .RepoDigests " "}}']),
    },
  };
}
