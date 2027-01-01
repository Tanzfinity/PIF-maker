/** Job handlers for final PIF generation and export packages, wired to configuration. */
import 'server-only';
import { serverEnv } from '@/lib/config';
import { serviceClient } from '@/lib/database/service';
import { JobError, type ClaimedJob } from '@/lib/jobs/errors';
import type { JobContext } from '@/lib/jobs/deadline';
import type { SupabaseClient } from '@supabase/supabase-js';
import { chromiumPath } from './browser';
import { pifGenerationHandler } from './generate';
import { pifExportHandler } from './package';

/**
 * Attempts that were waiting or running when generation was switched off end here, without a PDF; a dead
 * job returns its credit (app.on_job_dead). A PDF that was just stored and not committed is never listed.
 */
export async function requireGenerationOn(db: SupabaseClient) {
  const { data, error } = await db.rpc('generation_switched_on');
  if (error || typeof data !== 'boolean') throw new JobError('LOAD_FAILED', 'could not read the generation switch');
  if (!data) throw new JobError('GENERATION_OFF', 'generation is switched off', false);
}

export async function generationJobHandler(job: ClaimedJob, ctx?: JobContext) {
  const env = serverEnv();
  const db = serviceClient();
  return pifGenerationHandler(
    job,
    {
      db,
      checkSwitch: () => requireGenerationOn(db),
      executablePath: () => chromiumPath(env.PDF_CHROMIUM_PATH),
      timeoutSeconds: env.PDF_RENDER_TIMEOUT_SECONDS,
    },
    ctx,
  );
}

export async function exportJobHandler(job: ClaimedJob, ctx?: JobContext) {
  return pifExportHandler(job, { db: serviceClient(), maxBytes: serverEnv().PIF_PACKAGE_MAX_BYTES }, ctx);
}
