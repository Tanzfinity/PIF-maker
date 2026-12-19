/**
 * Stage 4 follow-up S4-04: the chaos harness classifies how each worker run ended, and the soak
 * tally counts each run once. A fixture process (tests/fixtures/chaos/fake-worker.mjs) stands in
 * for the worker; no database is used.
 */
import { describe, expect, it } from 'vitest';
import {
  addRun,
  classifyRun,
  newRunTally,
  runWorker,
  stderrExcerpt,
  unreportedCauses,
  type WorkerRun,
} from '@/tests/chaos/harness';

const fake = (mode: string, extra: Partial<Parameters<typeof runWorker>[0]> = {}) =>
  runWorker({ entry: 'tests/fixtures/chaos/fake-worker.mjs', env: { FAKE_MODE: mode }, timeoutMs: 20_000, ...extra });

const run = (r: Partial<WorkerRun>): WorkerRun => ({ code: 0, signal: null, stdout: '', stderr: '', ...r });

describe('worker outcome classification (real child processes)', { timeout: 60_000 }, () => {
  it('normal exit with a valid result is ok', async () => {
    const o = classifyRun(await fake('ok'));
    expect(o).toMatchObject({ kind: 'ok', code: 0, signal: null, result: { processed: 2, succeeded: 1, failed: 1 } });
    expect(o.stderrExcerpt).toBeUndefined();
  });

  it('normal exit with no stdout is no_result', async () => {
    expect(classifyRun(await fake('none'))).toMatchObject({
      kind: 'no_result',
      code: 0,
      reason: 'no result line on stdout',
    });
  });

  it('normal exit with malformed JSON is invalid_result', async () => {
    expect(classifyRun(await fake('garbage'))).toMatchObject({
      kind: 'invalid_result',
      reason: 'result line is not valid JSON',
    });
  });

  it('a non-zero exit without a result is abnormal_exit, with the exit code and stderr', async () => {
    const o = classifyRun(await fake('exit3'));
    expect(o).toMatchObject({ kind: 'abnormal_exit', code: 3, signal: null });
    expect(o.reason).toContain('exit code 3');
    expect(o.stderrExcerpt).toContain('Error: boom');
  });

  it('a valid result followed by a non-zero exit keeps its counters but is flagged', async () => {
    expect(classifyRun(await fake('ok-nonzero'))).toMatchObject({
      kind: 'result_with_abnormal_exit',
      code: 2,
      result: { processed: 2 },
    });
  });

  it('termination by a signal is signal, not abnormal_exit', async () => {
    const o = classifyRun(await fake('sigterm'));
    expect(o).toMatchObject({ kind: 'signal', signal: 'SIGTERM' });
    expect(o.reason).toContain('SIGTERM');
  });

  it("a harness timeout is recorded as timeout with onTimeout 'resolve'", async () => {
    const r = await fake('hang', { timeoutMs: 1_500, onTimeout: 'resolve' });
    expect(r.timedOut).toBe(true);
    expect(classifyRun(r)).toMatchObject({
      kind: 'timeout',
      signal: 'SIGKILL',
      reason: 'killed by the harness timeout',
    });
  });

  it('a harness timeout still rejects by default (existing callers unchanged)', async () => {
    await expect(fake('hang', { timeoutMs: 1_500 })).rejects.toThrow('chaos worker did not finish');
  });

  it('a large stderr is reported as a bounded, redacted excerpt', async () => {
    const r = await fake('stderr-flood');
    expect(r.stderr.length).toBeGreaterThan(100_000);
    const excerpt = stderrExcerpt(r.stderr);
    expect(excerpt.length).toBeLessThanOrEqual(603);
    expect(excerpt).toContain('[redacted-key]');
    expect(excerpt).not.toContain('sk_test_abcdefghijklmnop');
  });
});

describe('result validation and redaction (pure)', () => {
  it('rejects counters that do not add up or are not non-negative integers', () => {
    expect(classifyRun(run({ stdout: '{"processed":1,"succeeded":1,"failed":1}\n' })).reason).toBe(
      'succeeded + failed exceeds processed',
    );
    expect(classifyRun(run({ stdout: '{"processed":-1,"succeeded":0,"failed":0}' })).kind).toBe('invalid_result');
    expect(classifyRun(run({ stdout: '{"processed":1,"succeeded":0,"failed":0,"unreported":2}' })).reason).toBe(
      'unreported exceeds processed',
    );
    expect(classifyRun(run({ stdout: '[1,2]' })).reason).toBe('result is not an object');
  });

  it('redacts JWTs and URLs with credentials', () => {
    const e = stderrExcerpt('a eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.abcdefghijkl b postgresql://u:p@127.0.0.1:54322/db c');
    expect(e).toBe('a [redacted-jwt] b [redacted-url] c');
  });
});

describe('soak tally', () => {
  it('counts each run once and splits unreported outcomes by runner case', async () => {
    const t = newRunTally();
    const unreported = await fake('unreported');
    expect(unreportedCauses(unreported.stderr).map((c) => c.event)).toEqual(['complete_failed', 'fail_stale_lease']);
    addRun(t, unreported);
    addRun(t, run({ stdout: '{"processed":1,"succeeded":1,"failed":0,"maxRssKb":5000}' }));
    addRun(t, run({ code: 1, stderr: 'boom' }));
    addRun(t, run({ signal: 'SIGKILL', code: null, timedOut: true }));
    expect(t).toMatchObject({
      invocations: 4,
      processed: 4,
      failed: 1,
      unreported: 2,
      unreportedByCause: { complete_failed: 1, fail_failed: 0, fail_stale_lease: 1 },
      unreportedUnexplained: 0,
      peakRssKb: 5000,
      withoutResult: 2,
      outcomes: { ok: 2, abnormal_exit: 1, timeout: 1, signal: 0, no_result: 0, invalid_result: 0 },
    });
    expect(t.unreportedDetails).toEqual([
      { event: 'complete_failed', job_id: 'job-a', kind: 'noop', code: 'PGRST' },
      { event: 'fail_stale_lease', job_id: 'job-b', kind: 'noop', code: 'PGRST' },
    ]);
    expect(t.abnormal.map((a) => a.kind)).toEqual(['abnormal_exit', 'timeout']);
  });

  it('records unreported outcomes without a log line as unexplained', () => {
    const t = newRunTally();
    addRun(t, run({ stdout: '{"processed":2,"succeeded":1,"failed":0,"unreported":1}' }));
    expect(t).toMatchObject({ unreported: 1, unreportedUnexplained: 1, unreportedDetails: [] });
  });

  it('caps the detail lists', () => {
    const t = newRunTally();
    for (let i = 0; i < 30; i++) addRun(t, run({ code: 1 }));
    expect(t.withoutResult).toBe(30);
    expect(t.abnormal).toHaveLength(20);
  });
});
