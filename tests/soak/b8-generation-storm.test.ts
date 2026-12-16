/**
 * B8 (Stage 4.7): a generation storm. 100 organisations each send 5 concurrent final-generation
 * requests for the same record; then 4 worker processes render everything. At most one
 * reservation per version, no negative balance, exactly one document and one consumption per
 * charged generation. Latency is recorded, not asserted.
 *
 * Manual only (SOAK=1; .github/workflows/soak.yml). Local stack, synthetic data, real Chromium;
 * final generation is switched on only inside this throwaway database for the run (D37).
 */
import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertJobInvariants } from '@/tests/chaos/invariants';
import { drained, runWorker } from '@/tests/chaos/harness';
import { requestFinalGeneration } from '@/tests/support/generation';
import { buildSampleRecord } from '@/tests/support/pif-record';
import { buyPack, createUser, pool, setGenerationEnabled, sql, type TestUser } from '../integration/db/helpers';

process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('soak tests need the local stack');
const db = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
const browser = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
const chromium = process.env.PDF_CHROMIUM_PATH || process.env.PW_CHROMIUM_PATH;
const ORGS = Number(process.env.B8_ORGS ?? 100);
const PER_ORG = 5;

beforeAll(() => setGenerationEnabled(true));
afterAll(async () => {
  await setGenerationEnabled(false);
  await pool.end();
});

const pct = (xs: number[], p: number) =>
  [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))];

describe('B8: generation storm', () => {
  it(`${ORGS} organisations x ${PER_ORG} concurrent requests: one charge per version, every PDF once`, async () => {
    const t0 = performance.now();
    const users: Array<{ u: TestUser; recordId: string }> = [];
    for (let i = 0; i < ORGS; i++) {
      const u = await createUser(`B8 storm ${i} (fictional)`);
      await buyPack(u.orgId, 'credits_5', 645);
      const rec = await buildSampleRecord(db, browser, u);
      users.push({ u, recordId: rec.recordId });
    }
    const setupS = (performance.now() - t0) / 1000;

    // The storm: every request of every organisation in flight together.
    const latencies: number[] = [];
    const outcomes: Record<string, number> = {};
    await Promise.all(
      users.flatMap(({ u, recordId }) =>
        Array.from({ length: PER_ORG }, async () => {
          const s = performance.now();
          try {
            const r = await requestFinalGeneration(db, u, recordId);
            outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1;
          } catch (e) {
            const code = /([A-Z_]{4,})/.exec((e as Error).message)?.[1] ?? 'error';
            outcomes[code] = (outcomes[code] ?? 0) + 1;
          } finally {
            latencies.push(performance.now() - s);
          }
        }),
      ),
    );
    const orgIds = users.map((x) => x.u.orgId);

    // At most one reservation per version and per record; nothing negative.
    const perVersion = await sql<{ n: number }>(
      `select count(*)::int as n from public.credit_reservations r
         join public.organisations o on o.id = r.organisation_id
        where r.organisation_id = any($1) group by r.pif_version_id having count(*) > 1`,
      [orgIds],
    );
    expect(perVersion).toEqual([]);
    const negative = await sql(
      `select 1 from public.credit_balances where organisation_id = any($1)
          and (purchased_available < 0 or purchased_held < 0 or allowance_available < 0)`,
      [orgIds],
    );
    expect(negative).toEqual([]);

    // Render everything with 4 worker processes.
    await sql(
      `update public.jobs set run_after = '1980-01-01'
        where kind = 'pif_generation' and organisation_id = any($1) and status = 'queued'`,
      [orgIds],
    );
    const r0 = performance.now();
    const rss: number[] = [];
    const drainer = async () => {
      for (;;) {
        const run = await runWorker({
          kinds: ['pif_generation'],
          maxJobs: 10,
          env: chromium ? { PDF_CHROMIUM_PATH: chromium } : undefined,
          timeoutMs: 600_000,
        });
        const d = drained(run) as { processed: number; maxRssKb?: number } | null;
        if (d?.maxRssKb) rss.push(d.maxRssKb);
        if (!d || d.processed === 0) return;
      }
    };
    await Promise.all([drainer(), drainer(), drainer(), drainer()]);
    const renderS = (performance.now() - r0) / 1000;

    const jobs = await sql<{ status: string; n: number }>(
      `select status::text, count(*)::int as n from public.jobs
        where kind = 'pif_generation' and organisation_id = any($1) group by 1`,
      [orgIds],
    );
    const docs = await sql<{ n: number }>(
      `select count(*)::int as n from public.generation_jobs g join public.pif_documents d on d.id = g.output_document_id
        where g.organisation_id = any($1)`,
      [orgIds],
    );
    const report = {
      organisations: ORGS,
      requests: ORGS * PER_ORG,
      outcomes,
      request_latency_ms: { p50: pct(latencies, 0.5), p95: pct(latencies, 0.95), max: Math.max(...latencies) },
      jobs,
      documents: docs[0]?.n,
      setup_s: setupS,
      render_s: renderS,
      worker_peak_rss_mb: rss.length ? Math.max(...rss) / 1024 : null,
    };
    console.log(JSON.stringify({ B8: report }));
    expect(jobs.every((j) => j.status === 'succeeded')).toBe(true);
    await assertJobInvariants(orgIds, { storage: db });
  });
});
