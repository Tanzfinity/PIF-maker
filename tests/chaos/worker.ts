/**
 * Chaos worker process (Milestone 6 Stage 4.0). Runs one drain of the real job runner against the
 * LOCAL stack in its own process, so a test can SIGKILL it at a named fault point
 * (lib/jobs/faults.ts, JOB_FAULTS) exactly as a platform would kill a function.
 *
 *   NODE_ENV=test JOB_FAULTS=generation:after-upload=kill \
 *     tsx --conditions=react-server tests/chaos/worker.ts '{"kinds":["pif_generation"],"budget":55}'
 *
 * Prints one JSON line with the drain result. Never used outside tests; no route reaches it.
 */
import { existsSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { drainJobs } from '@/lib/jobs/runner';

if (process.env.NODE_ENV !== 'test') throw new Error('the chaos worker only runs with NODE_ENV=test');
if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url))
  throw new Error('the chaos worker only runs against the local stack');

const opts = JSON.parse(process.argv[2] ?? '{}') as {
  kinds?: string[];
  budget?: number;
  worker?: string;
  maxJobs?: number;
};
const db = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
void (async () => {
  const result = await drainJobs(db, {
    worker: opts.worker ?? `chaos-${process.pid}`,
    budgetSeconds: opts.budget ?? 55,
    kinds: opts.kinds,
    maxJobs: opts.maxJobs,
  });
  // Peak resident memory of this worker (kB), for the soak tests' records.
  process.stdout.write(JSON.stringify({ ...result, maxRssKb: process.resourceUsage().maxRSS }) + '\n');
})();
