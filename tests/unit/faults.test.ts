/** Stage 4.0: the fault seam is inert unless NODE_ENV=test and JOB_FAULTS name the point. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fault, FaultError, parseFaults } from '@/lib/jobs/faults';

afterEach(() => vi.unstubAllEnvs());

describe('job fault injection (test-only)', () => {
  it('parses only known points and actions', () => {
    const m = parseFaults('generation:after-upload=kill, storage:upload=throw,bogus=kill,render:print=explode');
    expect([...m]).toEqual([
      ['generation:after-upload', 'kill'],
      ['storage:upload', 'throw'],
    ]);
  });

  it('parses the Stage 4.2 actions: enospc, kill-children and a bounded stall', () => {
    const m = parseFaults(
      'render:print=enospc,storage:upload=kill-children,generation:before-commit=stall:250,job:before-complete=stall:x',
    );
    expect([...m]).toEqual([
      ['render:print', 'enospc'],
      ['storage:upload', 'kill-children'],
      ['generation:before-commit', 'stall:250'],
    ]);
  });

  it('ENOSPC is thrown with the file-system error code; a stall blocks synchronously', async () => {
    vi.stubEnv('JOB_FAULTS', 'render:print=enospc,generation:before-commit=stall:120');
    await expect(fault('render:print')).rejects.toMatchObject({ code: 'ENOSPC' });
    const t0 = Date.now();
    await fault('generation:before-commit');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(110);
  });

  it('throw@<n> fails about n % of calls (Stage 4.7 soak); out-of-range percentages are ignored', async () => {
    expect([...parseFaults('storage:upload=throw@3,render:print=throw@0,job:before-complete=throw@100')]).toEqual([
      ['storage:upload', 'throw@3'],
    ]);
    vi.stubEnv('JOB_FAULTS', 'storage:upload=throw@50');
    let thrown = 0;
    for (let i = 0; i < 2000; i++) await fault('storage:upload').catch(() => thrown++);
    expect(thrown).toBeGreaterThan(800);
    expect(thrown).toBeLessThan(1200);
  });

  it('does nothing without JOB_FAULTS', async () => {
    vi.stubEnv('JOB_FAULTS', '');
    await expect(fault('storage:upload')).resolves.toBeUndefined();
  });

  it('throws at a named point under NODE_ENV=test', async () => {
    vi.stubEnv('JOB_FAULTS', 'storage:upload=throw');
    await expect(fault('storage:upload')).rejects.toBeInstanceOf(FaultError);
    await expect(fault('generation:after-upload')).resolves.toBeUndefined();
  });

  it('cannot be activated when NODE_ENV is production, whatever JOB_FAULTS says', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('JOB_FAULTS', 'storage:upload=throw,generation:after-upload=kill');
    await expect(fault('storage:upload')).resolves.toBeUndefined();
    await expect(fault('generation:after-upload')).resolves.toBeUndefined();
  });

  it('a hang ends with the caller’s deadline', async () => {
    vi.stubEnv('JOB_FAULTS', 'render:print=hang');
    const c = new AbortController();
    const p = fault('render:print', c.signal);
    c.abort(new Error('deadline'));
    await expect(p).rejects.toThrow('deadline');
  });
});
