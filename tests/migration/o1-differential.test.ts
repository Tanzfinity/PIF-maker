/**
 * Stage 7.4b Option O-1, O-T6: the differential end-to-end harness (spec revision 6, §13).
 *
 * Two throwaway databases from the same template and file set:
 *   R (m7_o1_r): Stage 7.2 files + 3400..3850, driven by the reference copy of the 3850 invoice
 *                path (tests/o1diff/webhook-r.ts, substituted for every importer of webhook.ts);
 *   N (m7_o1_n): the same + 3860, driven by the production O-1 code.
 * Each is served by its own local PostgREST container (the local stack's configuration with the
 * database name changed), behind an in-process proxy that maps `/rest/v1/*` as the gateway does.
 *
 * The same test files run once per side (vitest.o1-diff.config.mts). Per test, Stripe ids are
 * seeded and both clocks fixed; after each test the setup file writes a canonical snapshot of the
 * compared tables. This test then compares R with N test by test and fails on any difference that
 * is not an expected one (§13 "Expected differences"), and on any test failing on N. On R, only
 * tests listed in R_EXPECTED_FAILURES may fail (they assert O-1 request counts).
 *
 * Local stack, synthetic data, fake Stripe only. Phases: O1_DIFF_PHASE=all (default) | keep (do not
 * drop the twins or stop the containers, for inspection).
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT, bind, closeHarness, dropDb } from './harness';
import { buildTwin, docker, startProxy, startRest, waitReady } from './o1-twins';

const KEEP = process.env.O1_DIFF_PHASE === 'keep';
/** The suites replayed (§13 "Scenarios"): every invoice case of the existing suites, and O-1's own. */
export const SUITES = (
  process.env.O1_DIFF_SUITES ??
  [
    'tests/integration/db/billing.test.ts',
    'tests/integration/db/subscription-changes.test.ts',
    'tests/integration/db/plan-changes.test.ts',
    'tests/integration/db/plan-changes-db.test.ts',
    'tests/integration/db/invoice-read-context.test.ts',
    'tests/integration/db/invoice-read-context-webhook.test.ts',
    'tests/o1diff/o1-scenarios.test.ts',
  ].join(',')
).split(',');

const SIDES = {
  R: { db: 'm7_o1_r', container: 'pif-o1-rest-r', port: 54381, proxy: 54391 },
  N: { db: 'm7_o1_n', container: 'pif-o1-rest-n', port: 54382, proxy: 54392 },
} as const;
type Side = keyof typeof SIDES;

function runSide(side: Side, out: string): Promise<{ code: number; log: string }> {
  const s = SIDES[side];
  return new Promise((resolve) => {
    const child = spawn(
      'npx',
      [
        'vitest',
        'run',
        '--config',
        'vitest.o1-diff.config.mts',
        '--reporter=json',
        `--outputFile=${path.join(out, `${side}.results.json`)}`,
      ],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          O1_DIFF_SIDE: side,
          O1_DIFF_OUT: out,
          O1_DIFF_FILES: SUITES.join(','),
          TEST_DATABASE_URL: `postgresql://postgres:postgres@127.0.0.1:54322/${s.db}`,
          NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${s.proxy}`,
        },
      },
    );
    let log = '';
    child.stdout.on('data', (d) => (log += d));
    child.stderr.on('data', (d) => (log += d));
    child.on('close', (code) => resolve({ code: code ?? -1, log }));
  });
}

type Snap = { name: string; state: string; snap: { orgs: number; tables: Record<string, unknown[]> } };
const load = (dir: string) =>
  new Map(
    readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => [f, JSON.parse(readFileSync(path.join(dir, f), 'utf8')) as Snap]),
  );

/**
 * Tests whose R run is expected to fail: they assert O-1's request counts (O-T7, an expected
 * difference) or call O-1's functions directly. Their database state is still compared.
 */
export const R_EXPECTED_FAILURES: { test: RegExp; reason: string }[] = [
  {
    test: /invoice-read-context-webhook\.test\.ts > .*exactly eight PostgREST requests/,
    reason: 'asserts the O-1 trace (8 requests, record_subscription_invoice_paid): O-T7 expected difference',
  },
  {
    test: /invoice-read-context-webhook\.test\.ts > .*seven requests \(O-1\)/,
    reason: 'asserts the O-1 trace (7 requests, record_subscription_invoice_failed): O-T7 expected difference',
  },
  {
    test: /invoice-read-context-webhook\.test\.ts > .*the invoice observation accepts the change; the later context sees it/,
    reason:
      'asserts record_subscription_invoice_paid after observe_subscription in the trace: O-T7 expected difference',
  },
];

/**
 * Concurrency tests whose winner (which event id is recorded first, which delivery is the
 * duplicate) is decided by the scheduler, on R as on N: their state is not deterministic across
 * runs, so it is listed, not compared. Their properties are O-T9 (a), (c), (e) and their own
 * assertions, which must pass on both sides.
 */
export const NONDETERMINISTIC: { test: RegExp; reason: string }[] = [
  { test: /T-11: ten concurrent observations at the boundary/, reason: 'winner of 10 concurrent observations' },
  { test: /delivered five times concurrently/, reason: 'winner of 5 concurrent deliveries' },
  { test: /50 payment events x 10 concurrent, shuffled/, reason: 'shuffled concurrent deliveries' },
  {
    test: /T-26: twelve ticks in one UTC hour enqueue one sweep job; overlapping sweeps stall once/,
    reason:
      'two concurrent global sweeps; they also act on open requests of every organisation, including those left by the R expected failures',
  },
  {
    test: /T-19: two concurrent requests — one succeeds, the other is refused/,
    reason: 'which of 2 concurrent plan-change requests wins (no invoice involved)',
  },
  {
    test: /T-10: five concurrent duplicate released events after completion/,
    reason: 'which of 5 concurrent schedule events is processed first',
  },
];

/**
 * Expected differences keyed on markers in the test name (§13 O-T6 "Expected differences"; each
 * marker is set only by tests/o1diff/o1-scenarios.test.ts, and the in-test assertions hold on both
 * sides):
 *  - `[prefix]`: `stripe_events.error` (and a returned error) compared after removing the leading
 *    `<rpc name>: ` — the "prefix only" rows of §12.3;
 *  - `[has_more]`: an invoice with `has_more = true`, where N may complete the list: the
 *    non-standard reason, period and billed product may differ in `payments`, `jobs`,
 *    `audit_logs`, the event's stored reason text and the returned results. The class, status,
 *    amounts, allowances, ledger and
 *    every other table stay strictly compared.
 */
export const MARKERS = {
  prefix: '[prefix]',
  hasMore: '[has_more]',
} as const;
const HAS_MORE_KEYS =
  /^(non_standard_reason|reason|period_start|period_end|credit_product_id|product_key|billed_product_key|key)$/;
const HAS_MORE_TABLES = new Set(['payments', 'jobs', 'audit_logs', 'stripe_events', '__returned']);
/** The handler stores the non-standard reason in the event's error text. */
const NON_STANDARD_TEXT = /^(non-standard subscription invoice: )[a-z_]+$/;
export function normalise(name: string, table: string, rows: unknown): unknown {
  const prefix = name.includes(MARKERS.prefix);
  const hasMore = name.includes(MARKERS.hasMore) && HAS_MORE_TABLES.has(table);
  if (!prefix && !hasMore) return rows;
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const o: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (hasMore && HAS_MORE_KEYS.test(k)) o[k] = '<has_more>';
        else if (k === 'error' && typeof x === 'string') {
          let t = prefix ? x.replace(/^[a-z_]+: /, '') : x;
          if (hasMore) t = t.replace(NON_STANDARD_TEXT, '$1<has_more>');
          o[k] = t;
        } else o[k] = walk(x);
      }
      return o;
    }
    return v;
  };
  return walk(rows);
}

/** First differing path of two JSON values (for the report). */
function firstDiff(a: unknown, b: unknown, p = ''): string | null {
  if (JSON.stringify(a) === JSON.stringify(b)) return null;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a as object), ...Object.keys(b as object)]);
    for (const k of keys) {
      const d = firstDiff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${p}/${k}`);
      if (d) return d;
    }
  }
  return `${p}: R=${JSON.stringify(a)?.slice(0, 300)} N=${JSON.stringify(b)?.slice(0, 300)}`;
}

describe('O-T6 differential harness (R at 3850 + reference code, N at 3860 + O-1 code)', () => {
  it('replays the suites on both and finds only the expected differences', async () => {
    const work = mkdtempSync(path.join(tmpdir(), 'o1-diff-'));
    const servers: http.Server[] = [];
    const evidence = process.env.O1_DIFF_EVIDENCE ?? path.join(work, 'summary.json');
    try {
      // --- twins -----------------------------------------------------------------------------
      for (const side of ['R', 'N'] as Side[]) {
        const db = await buildTwin(SIDES[side].db.replace(/^m7_/, ''), side === 'N');
        await db.close();
        startRest(SIDES[side], work);
        await waitReady(SIDES[side].port);
        servers.push(await startProxy(SIDES[side].proxy, SIDES[side].port));
      }

      // --- replay ----------------------------------------------------------------------------
      const results: Record<Side, { code: number; log: string }> = {} as never;
      for (const side of ['R', 'N'] as Side[]) results[side] = await runSide(side, work);
      writeFileSync(path.join(work, 'R.log'), results.R.log);
      writeFileSync(path.join(work, 'N.log'), results.N.log);

      // --- compare ---------------------------------------------------------------------------
      const R = load(path.join(work, 'R'));
      const N = load(path.join(work, 'N'));
      const failedN = [...N.values()].filter((s) => s.state !== 'pass').map((s) => s.name);
      const failedR = [...R.values()].filter((s) => s.state !== 'pass').map((s) => s.name);
      const expectedR = (n: string) => R_EXPECTED_FAILURES.find((x) => x.test.test(n));
      const unexpectedR = failedR.filter((n) => !expectedR(n));
      // A test that stopped on R at an expected trace assertion did not run its remaining steps on R:
      // its state is not comparable and is listed, not compared.
      const notComparable = failedR.filter((n) => expectedR(n)).map((n) => ({ name: n, reason: expectedR(n)!.reason }));
      const diffs: { name: string; table: string; at: string }[] = [];
      for (const [k, n] of N) {
        const r = R.get(k);
        if (notComparable.some((x) => x.name === n.name)) continue;
        if (NONDETERMINISTIC.some((x) => x.test.test(n.name))) continue;
        if (!r) {
          diffs.push({ name: n.name, table: '-', at: 'missing on R' });
          continue;
        }
        const tables = new Set([...Object.keys(n.snap.tables), ...Object.keys(r.snap.tables)]);
        for (const t of tables) {
          // Normalised rows are re-sorted (a masked value may have decided the snapshot's order).
          const norm = (rows: unknown) => {
            const x = normalise(n.name, t, rows);
            if (t === '__returned' || !Array.isArray(x) || x === rows) return x;
            return [...x].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
          };
          const d = firstDiff(norm(r.snap.tables[t]), norm(n.snap.tables[t]));
          if (d) diffs.push({ name: n.name, table: t, at: d });
        }
      }
      const summary = {
        suites: SUITES,
        tests: { R: R.size, N: N.size },
        compared: [...N.values()].filter(
          (x) => !notComparable.some((y) => y.name === x.name) && !NONDETERMINISTIC.some((y) => y.test.test(x.name)),
        ).length,
        rows: [...N.values()].reduce(
          (s, x) => s + Object.values(x.snap.tables).reduce((a, rows) => a + rows.length, 0),
          0,
        ),
        exit: { R: results.R.code, N: results.N.code },
        failedN,
        failedR,
        unexpectedR,
        notComparable,
        nondeterministic: [...N.values()]
          .filter((x) => NONDETERMINISTIC.some((y) => y.test.test(x.name)))
          .map((x) => x.name),
        diffs,
        work,
      };
      writeFileSync(evidence, JSON.stringify(summary, null, 2));
      console.log(`O-T6 summary: ${evidence}`);
      // Never vacuous: every test of both runs wrote a snapshot.
      const total = (side: Side) =>
        (JSON.parse(readFileSync(path.join(work, `${side}.results.json`), 'utf8')) as { numTotalTests: number })
          .numTotalTests;
      expect(N.size, 'N snapshots').toBe(total('N'));
      expect(R.size, 'R snapshots').toBe(total('R'));
      expect(N.size).toBeGreaterThan(0);
      expect(results.N.code, 'N exit').toBe(0);
      expect(failedN, 'N failures').toEqual([]);
      expect(unexpectedR, 'unexpected R failures').toEqual([]);
      expect(diffs, 'R/N differences').toEqual([]);
      expect(summary.compared + notComparable.length + summary.nondeterministic.length).toBe(N.size);
      expect(notComparable.length).toBe(failedR.length);
    } finally {
      for (const s of servers) s.close();
      if (!KEEP) {
        for (const side of ['R', 'N'] as Side[]) {
          try {
            docker(['rm', '-f', SIDES[side].container]);
          } catch {
            /* gone */
          }
          await dropDb(bind(SIDES[side].db));
        }
      }
      await closeHarness();
      for (const side of ['R', 'N'] as Side[]) {
        const f = path.join(work, `${SIDES[side].container}.env`);
        if (existsSync(f)) rmSync(f);
      }
    }
  }, 3_600_000);
});
