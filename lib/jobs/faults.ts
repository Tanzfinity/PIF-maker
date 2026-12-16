/**
 * Test-only fault injection for the job chaos tests (Milestone 6 Stage 4.0).
 *
 * A job handler calls `await fault('generation:after-upload')` at a named point. It does nothing
 * unless BOTH hold:
 *   - NODE_ENV is 'test' (Vitest and the chaos worker process set it; `next build` inlines
 *     NODE_ENV as 'production', so in a production bundle the body below is dead code and is
 *     removed: scripts/check-no-faults.mjs verifies that the built server contains no trace of it);
 *   - JOB_FAULTS names the point, e.g. `generation:after-upload=kill,storage:upload=throw`.
 *
 * There is no route, setting or database flag that can switch a fault on. Faults never touch data
 * themselves: they only crash, hang or fail the worker at that point, as a real outage would.
 *
 * Actions:
 *   kill   SIGKILL the current process (the chaos worker runs in its own child process).
 *   throw  throw a FaultError (a retryable failure, like a lost connection).
 *   hang   never resolve (until the job's deadline aborts the work).
 */

export const FAULT_POINTS = [
  'generation:after-render',
  'generation:after-upload',
  'generation:before-commit',
  'generation:after-commit',
  'export:after-upload',
  'scan:after-copy',
  'storage:upload',
  'render:print',
  'email:after-send',
  'job:before-complete',
] as const;
export type FaultPoint = (typeof FAULT_POINTS)[number];
export type FaultAction = 'kill' | 'throw' | 'hang';

export class FaultError extends Error {
  constructor(public readonly point: FaultPoint) {
    super(`injected fault at ${point}`);
  }
}

/** Parses JOB_FAULTS; exported for the unit test only. */
export function parseFaults(spec: string | undefined): Map<FaultPoint, FaultAction> {
  const out = new Map<FaultPoint, FaultAction>();
  for (const part of (spec ?? '').split(',')) {
    const [point, action] = part.trim().split('=');
    if ((FAULT_POINTS as readonly string[]).includes(point) && ['kill', 'throw', 'hang'].includes(action)) {
      out.set(point as FaultPoint, action as FaultAction);
    }
  }
  return out;
}

export async function fault(point: FaultPoint, signal?: AbortSignal): Promise<void> {
  if (process.env.NODE_ENV !== 'test') return;
  const action = parseFaults(process.env.JOB_FAULTS).get(point);
  if (!action) return;
  if (action === 'kill') {
    process.kill(process.pid, 'SIGKILL');
    await new Promise(() => {}); // not reached
  }
  if (action === 'throw') throw new FaultError(point);
  // hang: until the caller's deadline (if any) aborts.
  await new Promise<void>((_, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}
