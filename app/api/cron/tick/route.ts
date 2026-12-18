import { serverEnv } from '@/lib/config';
import { serviceClient } from '@/lib/database/service';
import { verifyBearer } from '@/lib/jobs/signing';
import { dispatchWorker } from '@/lib/jobs/dispatch';
import { reapExpiredLeases, sweepExpiredReservations } from '@/lib/jobs/runner';
import { runTick } from '@/lib/jobs/tick';
import { enqueueDailyIntegritySweep, requeueAwaitingScan } from '@/lib/documents/jobs';
import { enqueueDailyBilling, enqueueHourlyPlanChangeSweep } from '@/lib/payments/jobs';

export const maxDuration = 60;

/**
 * Backstop (vercel.json, default every 5 minutes): reap expired leases, release expired
 * reservations, queue the daily billing and integrity-sweep jobs, drain due jobs (retries), and
 * report queue health. Each step is isolated (Stage 4.3): one failing step never skips the drain.
 * Correctness never depends on how often this runs.
 */
export async function GET(request: Request) {
  // The drain budget counts from here, so the maintenance steps below are inside it (Stage 4.1).
  const startedAt = Date.now();
  const env = serverEnv();
  if (!verifyBearer(env.CRON_SECRET, request.headers.get('authorization'))) {
    return new Response(null, { status: 401 });
  }
  const db = serviceClient();
  const r = await runTick({
    db,
    startedAt,
    budgetSeconds: env.JOB_DRAIN_BUDGET_SECONDS,
    marginSeconds: env.JOB_CLAIM_MARGIN_SECONDS,
    worker: `cron-${crypto.randomUUID()}`,
    followUp: dispatchWorker,
    scanReviewDays: env.SCAN_REVIEW_DAYS,
    renderCap: env.JOB_RENDER_CAP,
    steps: {
      reaped: () => reapExpiredLeases(db),
      swept: () => sweepExpiredReservations(db),
      rescans: () => requeueAwaitingScan(),
      billing: () => enqueueDailyBilling(),
      planChangeSweep: () => enqueueHourlyPlanChangeSweep(),
      integritySweep: () => enqueueDailyIntegritySweep(),
    },
  });
  return Response.json(r);
}
