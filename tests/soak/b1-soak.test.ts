/**
 * B1 (Stage 4.7): soak. About 2,000 mixed jobs arrive in waves over B1_MINUTES (default 30) while
 * 8 worker processes drain in parallel with 1-5 % random retryable faults at several points
 * (lib/jobs/faults.ts, `throw@<n>`). Every job must end `succeeded` or `dead`; every success is
 * recorded once; balances reconcile with the ledger (drift 0); database and storage agree
 * (assertJobInvariants with storage); no duplicate output.
 *
 * Mix per wave: no-op jobs (queue mechanics), billing allowance batches over real synthetic
 * subscribers, document scans of real uploads, and a few charged final generations.
 *
 * Manual only (SOAK=1; .github/workflows/soak.yml). Local stack, synthetic data, real Chromium;
 * final generation is switched on only inside this throwaway database for the run (D37).
 */
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { finishUpload, startUpload } from '@/lib/documents/service';
import { assertJobInvariants } from '@/tests/chaos/invariants';
import { addRun, newRunTally, runWorker } from '@/tests/chaos/harness';
import { requestFinalGeneration } from '@/tests/support/generation';
import { buildSampleRecord } from '@/tests/support/pif-record';
import {
  buyPack,
  createUser,
  pool,
  setGenerationEnabled,
  sql,
  subscribe,
  svc,
  type TestUser,
} from '../integration/db/helpers';

process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('soak tests need the local stack');
const db = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
const browser = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
const chromium = process.env.PDF_CHROMIUM_PATH || process.env.PW_CHROMIUM_PATH;

const minutes = Number(process.env.B1_MINUTES ?? 30);
if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) throw new Error('B1_MINUTES must be 1-60');
const TOTAL = Number(process.env.B1_JOBS ?? 2000);
const DRAINERS = 8;
const WAVE_SECONDS = 30;
const FAULTS = [
  'job:before-complete=throw@2',
  'storage:upload=throw@3',
  'scan:after-copy=throw@3',
  'generation:after-upload=throw@5',
  'generation:before-commit=throw@2',
].join(',');

beforeAll(() => setGenerationEnabled(true));
afterAll(async () => {
  await setGenerationEnabled(false);
  await pool.end();
});

describe('B1: soak with random retryable faults', () => {
  it(
    `~${TOTAL} mixed jobs over ${minutes} min, ${DRAINERS} drainers: every job ends once, no drift`,
    async () => {
      const tag = `b1_${randomUUID().slice(0, 8)}`;
      // Fixtures: subscribers for allowance batches, an uploader, and organisations with charged records.
      const subscribers: TestUser[] = [];
      for (let i = 0; i < 20; i++) {
        const u = await createUser(`B1 subscriber ${i} (fictional)`);
        await subscribe(u.orgId, 'plan_monthly', new Date().toISOString());
        subscribers.push(u);
      }
      const uploader = await createUser('B1 uploader (fictional)');
      const generators: Array<{ u: TestUser; recordId: string }> = [];
      for (let i = 0; i < 6; i++) {
        const u = await createUser(`B1 generator ${i} (fictional)`);
        await buyPack(u.orgId, 'credits_25', 3225);
        generators.push({ u, recordId: (await buildSampleRecord(db, browser, u)).recordId });
      }
      const orgs = [...subscribers, uploader, ...generators.map((g) => g.u)].map((u) => u.orgId);

      const waves = Math.max(1, Math.floor((minutes * 60) / WAVE_SECONDS));
      const perWave = Math.ceil(TOTAL / waves);
      let enqueued = 0;
      const enqueueWave = async (w: number) => {
        for (let k = 0; k < perWave && enqueued < TOTAL; k++, enqueued++) {
          const r = (w * perWave + k) % 100;
          if (r < 4) {
            // A billing allowance batch over all synthetic subscribers (idempotent).
            await svc('enqueue_job', [
              'billing_allowance_batch',
              null,
              JSON.stringify({ organisation_ids: subscribers.map((s) => s.orgId), day: tag }),
              `${tag}:allow:${w}:${k}`,
              null,
              3,
              45,
            ]);
          } else if (r < 7) {
            // A real upload, scanned by a worker.
            const bytes = new TextEncoder().encode(`%PDF-1.4\n% ${tag} ${w} ${k} ${randomUUID()}\n%%EOF\n`);
            const s = await startUpload(db, {
              organisationId: uploader.orgId,
              actorId: uploader.userId,
              recordId: null,
              kind: 'other',
              filename: `Soak ${w}-${k}.pdf`,
              mimeType: 'application/pdf',
              size: bytes.length,
              sourceType: 'customer',
              supersedesId: null,
              quotaBytes: 500 * 1024 * 1024,
              maxFileBytes: 25 * 1024 * 1024,
            });
            const up = await browser.storage
              .from('quarantine')
              .uploadToSignedUrl(s.path, s.token, bytes, { contentType: 'application/pdf' });
            if (up.error) throw new Error(up.error.message);
            await finishUpload(db, uploader.orgId, uploader.userId, s.documentId);
          } else if (r === 7 && w % 4 === 0) {
            // A charged final generation (one at a time per record: a new major version each time).
            const g = generators[(w / 4) % generators.length]!;
            const live = await sql(
              `select 1 from public.generation_jobs where organisation_id = $1 and status in ('queued', 'running')`,
              [g.u.orgId],
            );
            if (!live.length) {
              await sql(
                `update public.pif_sections set data = data || jsonb_build_object('soak', $2::text)
                        where pif_record_id = $1 and step = 1`,
                [g.recordId, `${tag}-${w}`],
              );
              await requestFinalGeneration(db, g.u, g.recordId).catch(() => null);
            }
          } else {
            await svc('enqueue_job', ['noop', null, '{}', `${tag}:noop:${w}:${k}`, null, 3, 30]);
          }
        }
      };

      const started = Date.now();
      const end = started + minutes * 60_000;
      let stop = false;
      // Each worker run is classified once (S4-04, tests/chaos/harness.ts): how it ended, its
      // counters if its result is valid, and for unreported outcomes the runner case from its log.
      const runs = newRunTally();
      const drainer = async () => {
        while (!stop) {
          const run = await runWorker({
            budget: 55,
            faults: FAULTS,
            env: chromium ? { PDF_CHROMIUM_PATH: chromium } : undefined,
            timeoutMs: 120_000,
            // A worker that overruns is recorded as `timeout` instead of aborting the soak.
            onTimeout: 'resolve',
          });
          const o = addRun(runs, run);
          if (o.result?.processed === 0) await new Promise((r) => setTimeout(r, 2_000));
        }
      };
      const drainers = Array.from({ length: DRAINERS }, drainer);
      for (let w = 0; w < waves; w++) {
        await enqueueWave(w);
        const next = started + (w + 1) * WAVE_SECONDS * 1000;
        while (Date.now() < Math.min(next, end)) await new Promise((r) => setTimeout(r, 1_000));
      }
      // Let the queue empty: retries whose backoff runs past the end are made due (at most 10 min).
      const ours = `(idempotency_key like '${tag}:%' or organisation_id = any($1))`;
      for (let i = 0; i < 600; i++) {
        const open = await sql<{ n: number }>(
          `select count(*)::int as n from public.jobs where ${ours} and status in ('queued', 'running', 'retry_scheduled')`,
          [orgs],
        );
        if (open[0]!.n === 0) break;
        await sql(
          `update public.jobs set run_after = now() where ${ours} and status = 'retry_scheduled' and run_after > now()`,
          [orgs],
        );
        await new Promise((r) => setTimeout(r, 1_000));
      }
      stop = true;
      await Promise.all(drainers);

      const states = await sql<{ kind: string; status: string; n: number }>(
        `select kind, status::text, count(*)::int as n from public.jobs where ${ours} group by 1, 2 order by 1, 2`,
        [orgs],
      );
      const attempts = await sql<{ attempts: number; n: number }>(
        `select attempts, count(*)::int as n from public.jobs where ${ours} group by 1 order by 1`,
        [orgs],
      );
      const report = {
        minutes,
        wall_minutes: +((Date.now() - started) / 60_000).toFixed(1),
        enqueued_direct: enqueued,
        states,
        attempts,
        runs: { ...runs, peakRssMb: +(runs.peakRssKb / 1024).toFixed(1) },
      };
      console.log(JSON.stringify({ B1: report }));

      // Every job ended, once.
      expect(states.filter((s) => !['succeeded', 'dead'].includes(s.status))).toEqual([]);
      const keys = await sql(`select idempotency_key from public.jobs where ${ours} group by 1 having count(*) > 1`, [
        orgs,
      ]);
      expect(keys).toEqual([]);
      // Every worker run produced a usable result (timeout, signal, abnormal exit, missing or
      // invalid result: each fails this, with the first cases listed).
      expect(runs.withoutResult, JSON.stringify(runs.abnormal)).toBe(0);
      // Exactly one document per succeeded generation, one consumption each; ledger drift 0;
      // database and storage agree.
      for (const o of orgs) expect(await sql(`select * from public.reconcile_balances($1)`, [o])).toEqual([]);
      await assertJobInvariants(orgs, { storage: db });
      // The waves alone take B1_MINUTES; allow 30 more for setup, the final drain and the checks.
    },
    (minutes + 30) * 60_000,
  );
});
