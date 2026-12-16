/**
 * Runs tests/chaos/worker.ts in a child process (Stage 4.0). Faults are passed through JOB_FAULTS;
 * the process can kill itself (fault action `kill`) or be killed from outside (`killAfterMs`).
 */
import { spawn } from 'node:child_process';

export type WorkerRun = { code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string };

export function runWorker(opts: {
  kinds?: string[];
  budget?: number;
  maxJobs?: number;
  faults?: string;
  killAfterMs?: number;
  env?: Record<string, string>;
  timeoutMs?: number;
}): Promise<WorkerRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        // One process (no tsx CLI wrapper), so SIGKILL hits the worker itself.
        '--conditions=react-server',
        '--import',
        'tsx',
        'tests/chaos/worker.ts',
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
    const guard = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`chaos worker did not finish: ${stderr.slice(-500)}`));
    }, opts.timeoutMs ?? 120_000);
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (kill) clearTimeout(kill);
      clearTimeout(guard);
      resolve({ code, signal, stdout, stderr });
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
