/** Job handlers for final PIF generation and export packages, wired to configuration. */
import 'server-only';
import { serverEnv } from '@/lib/config';
import { serviceClient } from '@/lib/database/service';
import type { ClaimedJob } from '@/lib/jobs/errors';
import { pifGenerationHandler } from './generate';
import { pifExportHandler } from './package';

export async function generationJobHandler(job: ClaimedJob) {
  const env = serverEnv();
  return pifGenerationHandler(job, {
    db: serviceClient(),
    executablePath: env.PDF_CHROMIUM_PATH || undefined,
    timeoutSeconds: env.PDF_RENDER_TIMEOUT_SECONDS,
  });
}

export async function exportJobHandler(job: ClaimedJob) {
  return pifExportHandler(job, { db: serviceClient(), maxBytes: serverEnv().PIF_PACKAGE_MAX_BYTES });
}
