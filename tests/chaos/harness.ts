/**
 * Runs tests/chaos/worker.ts in a child process (Stage 4.0). Faults are passed through JOB_FAULTS;
 * the process can kill itself (fault action `kill`) or be killed from outside (`killAfterMs`).
 */
import { spawn } from 'node:child_process';

export type WorkerRun = {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  /** Set when the harness killed the worker because `timeoutMs` passed (`onTimeout: 'resolve'`). */
  timedOut?: boolean;
};

export function runWorker(opts: {
  kinds?: string[];
  budget?: number;
  maxJobs?: number;
  faults?: string;
  killAfterMs?: number;
  env?: Record<string, string>;
  timeoutMs?: number;
  /**
   * What a harness timeout does: 'reject' (default, as before) throws; 'resolve' kills the worker
   * and returns the run with `timedOut: true`, so a long soak can record it (S4-04).
   */
  onTimeout?: 'reject' | 'resolve';
  /** Script to run instead of tests/chaos/worker.ts (harness unit tests use a fixture). */
  entry?: string;
}): Promise<WorkerRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        // One process (no tsx CLI wrapper), so SIGKILL hits the worker itself.
        '--conditions=react-server',
        '--import',
        'tsx',
        opts.entry ?? 'tests/chaos/worker.ts',
        JSON.stringify({ kinds: opts.kinds, budget: opts.budget ?? 55, maxJobs: opts.maxJobs }),
      ],
      {
        env: { ...process.env, ...opts.env, NODE_ENV: 'test', JOB_FAULTS: opts.faults ?? '' },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const kill = opts.killAfterMs ? setTimeout(() => child.kill('SIGKILL'), opts.killAfterMs) : null;
    let timedOut = false;
    const guard = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
      if (opts.onTimeout !== 'resolve') reject(new Error(`chaos worker did not finish: ${stderr.slice(-500)}`));
    }, opts.timeoutMs ?? 120_000);
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (kill) clearTimeout(kill);
      clearTimeout(guard);
      resolve(timedOut ? { code, signal, stdout, stderr, timedOut } : { code, signal, stdout, stderr });
    });
  });
}

/** The drain result the worker printed, or null if it was killed first. */
export function drained(run: WorkerRun): { processed: number; succeeded: number; failed: number } | null {
  const line = run.stdout.trim().split('\n').pop();
  try {
    return line ? JSON.parse(line) : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Worker outcome classification and soak tallies (Stage 4 follow-up S4-04). Test reporting only:
// the job runner is unchanged.

/** The counters a worker prints (lib/jobs/runner.ts DrainResult, plus the worker's maxRssKb). */
export type DrainReport = {
  processed: number;
  succeeded: number;
  failed: number;
  unreported?: number;
  maxRssKb?: number;
};

/**
 * - `ok`: exit 0, no signal, valid result.
 * - `result_with_abnormal_exit`: a valid result, but a non-zero exit or a signal afterwards. Its
 *   counters are used, as before.
 * - `timeout`: the harness killed the worker at `timeoutMs` (takes precedence).
 * - `signal`: killed by a signal, no valid result.
 * - `abnormal_exit`: non-zero exit, no valid result.
 * - `no_result`: exit 0 with no result line.
 * - `invalid_result`: exit 0, but the last line is not JSON or its counters are not valid.
 */
export type OutcomeKind =
  'ok' | 'result_with_abnormal_exit' | 'timeout' | 'signal' | 'abnormal_exit' | 'no_result' | 'invalid_result';

export type RunOutcome = {
  kind: OutcomeKind;
  code: number | null;
  signal: NodeJS.Signals | null;
  /** Present for `ok` and `result_with_abnormal_exit` only. */
  result?: DrainReport;
  /** Why no valid result was used (for every kind without a result). */
  reason?: string;
  /** Bounded, redacted tail of stderr (for every kind except `ok`). */
  stderrExcerpt?: string;
};

const STDERR_EXCERPT_CHARS = 600;

/**
 * The last `max` characters of a worker's stderr with credential-like strings redacted. The worker
 * prints job ids, codes and stack traces; this is a second guard so a report never carries a key.
 */
export function stderrExcerpt(stderr: string, max = STDERR_EXCERPT_CHARS): string {
  const redacted = stderr
    .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[redacted-jwt]')
    .replace(/\b(?:sk|rk|pk|whsec)_(?:test|live)?_?[A-Za-z0-9]{8,}/g, '[redacted-key]')
    .replace(/\b(?:postgres(?:ql)?|https?):\/\/[^\s"']*@[^\s"']*/g, '[redacted-url]');
  return redacted.length > max ? `...${redacted.slice(-max)}` : redacted;
}

const isCount = (v: unknown) => Number.isInteger(v) && (v as number) >= 0;

/** Parses the result line and checks its counters; returns the problem when it is not usable. */
function parseResult(stdout: string): { result: DrainReport } | { problem: string } {
  const line = stdout.trim().split('\n').pop()?.trim();
  if (!line) return { problem: 'no result line on stdout' };
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    return { problem: 'result line is not valid JSON' };
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return { problem: 'result is not an object' };
  const r = v as Record<string, unknown>;
  if (!isCount(r.processed) || !isCount(r.succeeded) || !isCount(r.failed))
    return { problem: 'processed, succeeded or failed is missing or not a non-negative integer' };
  if (r.unreported !== undefined && !isCount(r.unreported))
    return { problem: 'unreported is not a non-negative integer' };
  const res = r as unknown as DrainReport;
  if (res.succeeded + res.failed > res.processed) return { problem: 'succeeded + failed exceeds processed' };
  if ((res.unreported ?? 0) > res.processed) return { problem: 'unreported exceeds processed' };
  return { result: res };
}

export function classifyRun(run: WorkerRun): RunOutcome {
  const base = { code: run.code, signal: run.signal };
  const excerpt = stderrExcerpt(run.stderr);
  if (run.timedOut)
    return { ...base, kind: 'timeout', reason: 'killed by the harness timeout', stderrExcerpt: excerpt };
  const parsed = parseResult(run.stdout);
  const clean = run.code === 0 && run.signal === null;
  if ('result' in parsed)
    return clean
      ? { ...base, kind: 'ok', result: parsed.result }
      : { ...base, kind: 'result_with_abnormal_exit', result: parsed.result, stderrExcerpt: excerpt };
  if (run.signal)
    return {
      ...base,
      kind: 'signal',
      reason: `terminated by ${run.signal}; ${parsed.problem}`,
      stderrExcerpt: excerpt,
    };
  if (run.code !== 0)
    return {
      ...base,
      kind: 'abnormal_exit',
      reason: `exit code ${run.code}; ${parsed.problem}`,
      stderrExcerpt: excerpt,
    };
  const kind = parsed.problem === 'no result line on stdout' ? 'no_result' : 'invalid_result';
  return { ...base, kind, reason: parsed.problem, stderrExcerpt: excerpt };
}

/** The runner's log events for an outcome it could not record (lib/jobs/runner.ts). */
export const UNREPORTED_EVENTS = ['complete_failed', 'fail_failed', 'fail_stale_lease'] as const;
export type UnreportedCause = {
  event: (typeof UNREPORTED_EVENTS)[number];
  job_id?: string;
  kind?: string;
  code?: string;
};

/** The unreported-outcome log lines a worker wrote to stderr (jobLog JSON lines; ids and codes only). */
export function unreportedCauses(stderr: string): UnreportedCause[] {
  const out: UnreportedCause[] = [];
  for (const line of stderr.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try {
      const v = JSON.parse(t) as Record<string, unknown>;
      if (v.source !== 'jobs' || !(UNREPORTED_EVENTS as readonly string[]).includes(v.event as string)) continue;
      const str = (x: unknown) => (typeof x === 'string' ? x.slice(0, 80) : undefined);
      out.push({
        event: v.event as UnreportedCause['event'],
        job_id: str(v.job_id),
        kind: str(v.kind),
        code: str(v.code),
      });
    } catch {
      // Not a job log line.
    }
  }
  return out;
}

const DETAIL_LIMIT = 20;

/** Per-soak totals. Each worker run is added once; counters come only from a valid result. */
export type RunTally = {
  invocations: number;
  processed: number;
  failed: number;
  unreported: number;
  /** Unreported outcomes by runner case, from the worker's log lines. */
  unreportedByCause: Record<UnreportedCause['event'], number>;
  /** Unreported outcomes with no matching log line (e.g. stderr lost). */
  unreportedUnexplained: number;
  /** First DETAIL_LIMIT unreported outcomes: case, job id, kind and code. */
  unreportedDetails: UnreportedCause[];
  peakRssKb: number;
  outcomes: Record<OutcomeKind, number>;
  /** Runs with no usable result: timeout, signal, abnormal_exit, no_result, invalid_result. */
  withoutResult: number;
  /** First DETAIL_LIMIT runs that were not `ok`, with a reason and a bounded stderr excerpt. */
  abnormal: Array<Omit<RunOutcome, 'result'>>;
};

export function newRunTally(): RunTally {
  return {
    invocations: 0,
    processed: 0,
    failed: 0,
    unreported: 0,
    unreportedByCause: { complete_failed: 0, fail_failed: 0, fail_stale_lease: 0 },
    unreportedUnexplained: 0,
    unreportedDetails: [],
    peakRssKb: 0,
    outcomes: {
      ok: 0,
      result_with_abnormal_exit: 0,
      timeout: 0,
      signal: 0,
      abnormal_exit: 0,
      no_result: 0,
      invalid_result: 0,
    },
    withoutResult: 0,
    abnormal: [],
  };
}

/** Adds one worker run to the tally and returns its classification. */
export function addRun(t: RunTally, run: WorkerRun): RunOutcome {
  const o = classifyRun(run);
  t.invocations++;
  t.outcomes[o.kind]++;
  if (o.kind !== 'ok' && t.abnormal.length < DETAIL_LIMIT) {
    t.abnormal.push({ kind: o.kind, code: o.code, signal: o.signal, reason: o.reason, stderrExcerpt: o.stderrExcerpt });
  }
  if (!o.result) {
    t.withoutResult++;
    return o;
  }
  const r = o.result;
  t.processed += r.processed;
  t.failed += r.failed;
  t.peakRssKb = Math.max(t.peakRssKb, r.maxRssKb ?? 0);
  const unreported = r.unreported ?? 0;
  t.unreported += unreported;
  if (unreported > 0) {
    const causes = unreportedCauses(run.stderr).slice(0, unreported);
    for (const c of causes) {
      t.unreportedByCause[c.event]++;
      if (t.unreportedDetails.length < DETAIL_LIMIT) t.unreportedDetails.push(c);
    }
    t.unreportedUnexplained += unreported - causes.length;
  }
  return o;
}
