/**
 * R3 (spec §10.4, C-6): atomicity. Dry-run copies of 3100, each failing at one late point, are
 * applied through the CLI to fixtures A-G at 3000. Every attempt must leave the schema, the
 * function definitions, the data fingerprints and the migration history byte-identical, create
 * no lot object, record no 3100 version and leave no lock or open transaction. The unmodified
 * 3100 is then applied to the same database and R1's evidence must hold (the retry is safe).
 * Fixture H (P1) ran in R1c with the same criteria.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyWithCli,
  cloneDb,
  closeHarness,
  createDb,
  dataFingerprints,
  dropDb,
  evidence,
  inject,
  leftovers,
  lotObjects,
  migration3100,
  MIGRATION_3100,
  migrationVersions,
  type Db,
} from './harness';
import { buildAtoG } from './fixtures';
import { postconditionsHold, saveEvidence } from './checks';

const STEP = (n: number, title: string) => `-- Step ${n}: ${title}`;

// Where each failure is injected (the text immediately after the injected statement).
const POINTS: Record<string, { marker: string; what: string }> = {
  F1: { marker: STEP(5, 'subscription lots'), what: 'after step 4 (enum, table, triggers, policy)' },
  F2: { marker: STEP(7, 'reservations assigned'), what: 'after steps 5-6 (lots inserted)' },
  F3: { marker: STEP(8, 'ledger grant_id'), what: 'after step 7 (reservation grant_id backfilled, not null)' },
  // Revision 3 §9.3: F4 is after the triggers are created (step 9), before step 10.
  F4: {
    marker: STEP(10, 'ledger-to-lot mapping'),
    what: 'after step 9 (lot helpers and the four lot triggers created), before step 10',
  },
  F5: { marker: STEP(11, 'postconditions'), what: 'after step 10 (reconcile_balances v2 created)' },
};

// F6: a subscription lot counter +1 before step 11, so the postcondition Q2 must fail.
const F6_CORRUPTION = `update public.credit_grants set consumed = consumed + 1
 where id = (select id from public.credit_grants
              where source = 'subscription' and app.lot_remaining(credit_grants) > 0
              order by id limit 1);

`;

function withCorruption(sql: string) {
  const marker = STEP(11, 'postconditions');
  const at = sql.indexOf(marker);
  if (at < 0 || sql.indexOf(marker, at + 1) >= 0) throw new Error('marker not unique');
  return `${sql.slice(0, at)}${F6_CORRUPTION}${sql.slice(at)}`;
}

let base: Db;
const results: Record<string, unknown> = {};

beforeAll(async () => {
  base = await createDb('r3_base');
  await buildAtoG(base);
});
afterAll(async () => {
  await saveEvidence('r3', results);
  if (process.env.M7_KEEP !== '1') await dropDb(base);
  await closeHarness();
});

async function attempt(name: string, sql: string, tag: RegExp) {
  const db = await cloneDb(base, `r3_${name.toLowerCase()}`);
  try {
    const before = await evidence(db);
    expect(await lotObjects(db)).toEqual({ grants: null, enum: 0, res_col: 0, tx_col: 0, ledger_fn: 0 });

    const r = await applyWithCli(db, { [MIGRATION_3100]: sql });
    const after = await evidence(db);
    const objects = await lotObjects(db);
    const left = await leftovers(db);
    const record: Record<string, unknown> = {
      point: POINTS[name]?.what ?? 'before step 11: subscription lot consumed + 1 (Q2 must fail)',
      exit: r.code,
      ms: r.ms,
      tag_in_output: tag.test(r.output),
      error_line: r.output.split('\n').find((l) => tag.test(l)) ?? null,
      identical: {
        schema: after.schema === before.schema,
        functions: after.functions === before.functions,
        data: JSON.stringify(after.data) === JSON.stringify(before.data),
        versions: JSON.stringify(after.versions) === JSON.stringify(before.versions),
      },
      schema_hash: before.schema,
      functions_hash: before.functions,
      lot_objects: objects,
      leftovers: left,
    };
    console.log(`${name}: exit ${r.code} in ${r.ms} ms; ${JSON.stringify(record.identical)}; ${record.error_line}`);
    if (!record.tag_in_output) console.log(r.output);

    expect(r.code, `${name}: CLI exit`).not.toBe(0);
    expect(r.output).toMatch(tag);
    expect(after.schema, `${name}: schema dump`).toBe(before.schema);
    expect(after.functions, `${name}: function definitions`).toBe(before.functions);
    expect(after.data, `${name}: data fingerprints`).toEqual(before.data);
    expect(after.versions, `${name}: migration versions`).toEqual(before.versions);
    expect(after.versions).not.toContain('20261216003100');
    expect(objects).toEqual({ grants: null, enum: 0, res_col: 0, tx_col: 0, ledger_fn: 0 });
    expect(left, `${name}: locks or open transactions`).toEqual([]);

    // Retry with the unmodified 3100: R1's evidence must hold.
    const fpBefore = await dataFingerprints(db);
    const retry = await applyWithCli(db, { [MIGRATION_3100]: await migration3100() });
    if (retry.code !== 0) console.log(retry.output);
    expect(retry.code, `${name}: retry exit`).toBe(0);
    expect((await migrationVersions(db)).at(-1)).toBe('20261216003100');
    const fpAfter = await dataFingerprints(db);
    expect(fpAfter.ledger_global).toEqual(fpBefore.ledger_global);
    expect(fpAfter.ledger_per_org).toEqual(fpBefore.ledger_per_org);
    for (const t of ['credit_balances', 'subscription_allowances', 'credit_reservations', 'payments', 'audit_logs']) {
      expect(fpAfter[t], `${name}: retry ${t}`).toEqual(fpBefore[t]);
    }
    const n = await db.one<{ n: number }>(`select count(*)::int as n from public.credit_grants`);
    expect(n.n, `${name}: lots after retry`).toBe(11);
    await postconditionsHold(db);
    record.retry = { exit: retry.code, ms: retry.ms, lots: n.n, postconditions: 'hold' };
    results[name] = record;
  } finally {
    if (process.env.M7_KEEP !== '1') await dropDb(db);
  }
}

describe('R3: injected late failures roll back completely and the retry is safe', () => {
  for (const name of Object.keys(POINTS)) {
    it(`${name}: ${POINTS[name].what}`, async () => {
      const tag = `M7_INJECTED_FAILURE_${name}`;
      await attempt(name, inject(await migration3100(), POINTS[name].marker, tag), new RegExp(tag));
    });
  }

  it('F6: postcondition failure (Q2) after a lot counter change', async () => {
    const sql = withCorruption(await migration3100());
    await attempt('F6', sql, /M7_CHECK_FAILED Q2 subscription lots equal allowances/);
  });

  it('every injection point is inside the file, at a distinct place', async () => {
    const sql = await migration3100();
    const at = Object.values(POINTS).map((p) => sql.indexOf(p.marker));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    // F4 lies after the last lot trigger created in step 9 and before step 10 (Revision 3 §9.3).
    const step9 = sql.indexOf(STEP(9, 'lot helpers and the four lot triggers'));
    const lastTrigger = sql.lastIndexOf('create trigger credit_lot_');
    expect(step9).toBeGreaterThan(0);
    expect(step9).toBeLessThan(lastTrigger);
    expect(lastTrigger).toBeLessThan(at[3]);
    expect(sql.indexOf(STEP(10, 'ledger-to-lot mapping'))).toBe(at[3]);
  });
});
