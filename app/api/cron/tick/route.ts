import { serverEnv } from '@/lib/config';
import { serviceClient } from '@/lib/database/service';
import { verifyBearer } from '@/lib/jobs/signing';
import { drainJobs, maintenance } from '@/lib/jobs/runner';
import { enqueueDailyIntegritySweep, requeueAwaitingScan } from '@/lib/documents/jobs';
import { enqueueDailyBilling } from '@/lib/payments/jobs';

export const maxDuration = 60;

/**
 * Backstop (vercel.json, default every 5 minutes): reap expired leases, release expired
 * reservations, queue the daily billing and integrity-sweep jobs, drain due jobs (retries). Correctness never depends on how often this runs.
 */
export async function GET(request: Request) {
  // The drain budget counts from here, so the maintenance steps below are inside it (Stage 4.1).
  const startedAt = Date.now();
  const env = serverEnv();
  if (!verifyBearer(env.CRON_SECRET, request.headers.get('authorization'))) {
    return new Response(null, { status: 401 });
  }
  const db = serviceClient();
  const m = await maintenance(db);
  const rescans = await requeueAwaitingScan();
  await enqueueDailyBilling();
  await enqueueDailyIntegritySweep();
  const d = await drainJobs(db, {
    worker: `cron-${crypto.randomUUID()}`,
    budgetSeconds: env.JOB_DRAIN_BUDGET_SECONDS,
    marginSeconds: env.JOB_CLAIM_MARGIN_SECONDS,
    startedAt,
  });
  return Response.json({ ...m, ...d, rescans });
}
