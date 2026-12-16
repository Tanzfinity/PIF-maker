import { after } from 'next/server';
import { serverEnv } from '@/lib/config';
import { serviceClient } from '@/lib/database/service';
import { verify, SIGNATURE_HEADER, TIMESTAMP_HEADER } from '@/lib/jobs/signing';
import { drainJobs } from '@/lib/jobs/runner';
import { dispatchWorker } from '@/lib/jobs/dispatch';

// Must equal WORKER_ROUTE_MAX_DURATION in lib/config.ts (validated there).
export const maxDuration = 60;

/** Signed internal trigger: acknowledges at once (202) and drains the queue after responding. */
export async function POST(request: Request) {
  const startedAt = Date.now();
  const env = serverEnv();
  const body = await request.text();
  const ok = verify(
    env.JOBS_SIGNING_SECRET,
    {
      signature: request.headers.get(SIGNATURE_HEADER),
      timestamp: request.headers.get(TIMESTAMP_HEADER),
    },
    body,
  );
  if (!ok) return new Response(null, { status: 401 });
  after(async () => {
    await drainJobs(serviceClient(), {
      worker: `run-${crypto.randomUUID()}`,
      budgetSeconds: env.JOB_DRAIN_BUDGET_SECONDS,
      marginSeconds: env.JOB_CLAIM_MARGIN_SECONDS,
      renderCap: env.JOB_RENDER_CAP,
      startedAt,
      followUp: dispatchWorker,
    });
  });
  return new Response(null, { status: 202 });
}
