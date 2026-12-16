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
