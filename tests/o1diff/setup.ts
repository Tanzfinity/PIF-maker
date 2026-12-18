/**
 * Stage 7.4b Option O-1, O-T6 differential replay: per-test determinism and snapshots
 * (spec revision 6, §13 "Determinism" and "Compared after each scenario").
 *
 * Before each test: Stripe ids made by `rid` come from a seed derived from the test's full name.
 * Clocks are left exactly as the test sets them (no freezing: a frozen JavaScript clock that
 * disagrees with the database clock a test sets changes behaviour). Values written from the real
 * clock are marked in the snapshot instead (snapshot.ts).
 * After each test: the rows the test produced (its new organisations, plus organisation-less rows
 * created during the test) are read from the compared tables, ids are mapped to stable anchors,
 * and the canonical snapshot is written to O1_DIFF_OUT/<side>/<hash>.json.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeEach } from 'vitest';
import { seedIds } from '../support/fake-stripe';
import { canonicalSnapshot } from './snapshot';

const url = process.env.TEST_DATABASE_URL ?? '';
if (!/@(127\.0\.0\.1|localhost):\d+\/m7_o1_/.test(url)) throw new Error('the O-T6 replay runs on an m7_o1_ twin only');
const side = process.env.O1_DIFF_SIDE as 'R' | 'N';
const out = path.join(process.env.O1_DIFF_OUT as string, side);
mkdirSync(out, { recursive: true });

const pool = new Pool({ connectionString: url, max: 2 });
pool.on('error', () => {});
let start: string;

const hashOf = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

const returned = () => (globalThis as { __o1Returned?: unknown[] }).__o1Returned;

beforeEach(async (ctx) => {
  returned()?.splice(0);
  const name = `${ctx.task.file?.name ?? ''} > ${ctx.task.fullName ?? ctx.task.name}`;
  const h = hashOf(name);
  seedIds(parseInt(h.slice(0, 6), 16));
  start = (await pool.query<{ t: string }>(`select clock_timestamp()::text as t`)).rows[0].t;
});

afterEach(async (ctx) => {
  seedIds(null);
  const name = `${ctx.task.file?.name ?? ''} > ${ctx.task.fullName ?? ctx.task.name}`;
  const snap = await canonicalSnapshot(pool, start, [...(returned() ?? [])]);
  writeFileSync(
    path.join(out, `${hashOf(name)}.json`),
    JSON.stringify({ name, state: ctx.task.result?.state ?? 'unknown', snap }),
  );
});

afterAll(async () => {
  await pool.end();
});
