/**
 * Market-specific notification references (owner review of Milestone 5, item A): the database
 * refuses a reference or confirmation for the wrong market, for customers and for the server alike;
 * references stored before the rule are never refused unchanged, converted or relabelled.
 */
import { describe, expect, it } from 'vitest';
import { toDocumentError } from '@/lib/documents/errors';
import { asUser, createPifRecord, createUser, errorOf, one, pool, sql } from './helpers';

type Market = 'GB' | 'NI' | 'EU';
const EXPECTED: Record<Market, 'SCPN' | 'CPNP'> = { GB: 'SCPN', NI: 'CPNP', EU: 'CPNP' };
const OTHER: Record<Market, 'SCPN' | 'CPNP'> = { GB: 'CPNP', NI: 'SCPN', EU: 'SCPN' };

async function step2(recordId: string) {
  return one<{ data: Record<string, string>; revision: number }>(
    `select data, revision from public.pif_sections where pif_record_id = $1 and step = 2`,
    [recordId],
  );
}

/** Saves step 2 as the customer does (RLS, column grants, revision check). */
async function save(userId: string, recordId: string, data: Record<string, string>) {
  const cur = await step2(recordId);
  return asUser(userId, (c) =>
    c.query(`update public.pif_sections set data = $2, revision = $3 where pif_record_id = $1 and step = 2`, [
      recordId,
      JSON.stringify(data),
      cur.revision + 1,
    ]),
  );
}

/** Writes step 2 as data stored before this rule existed (triggers off for this transaction only). */
async function legacy(recordId: string, data: Record<string, string>) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`set local session_replication_role = replica`);
    await c.query(`update public.pif_sections set data = $2 where pif_record_id = $1 and step = 2`, [
      recordId,
      JSON.stringify(data),
    ]);
    await c.query('commit');
  } finally {
    c.release();
  }
}

describe.each(['GB', 'NI', 'EU'] as const)('notification reference for %s', (market) => {
  it(`accepts a ${EXPECTED[market]} reference confirmed for ${market}`, async () => {
    const u = await createUser();
    const { recordId } = await createPifRecord(u.orgId, market);
    const data = { notification_reference: `${EXPECTED[market]}-FICTIONAL-1`, notification_system: EXPECTED[market] };
    await save(u.userId, recordId, data);
    expect((await step2(recordId)).data).toMatchObject(data);
    // A reference without confirmation is accepted (autosave), and kept unconfirmed.
    await save(u.userId, recordId, { notification_reference: '1234567' });
    expect((await step2(recordId)).data.notification_system).toBeUndefined();
  });

  it(`refuses a ${OTHER[market]} confirmation or reference for ${market}`, async () => {
    const u = await createUser();
    const { recordId } = await createPifRecord(u.orgId, market);
    const wrongSystem = await errorOf(
      save(u.userId, recordId, { notification_reference: '1234567', notification_system: OTHER[market] }),
    );
    expect(wrongSystem).toMatch(/^NOTIFICATION_MARKET_MISMATCH/);
    expect(toDocumentError(wrongSystem).code).toBe('NOTIFICATION_MARKET_MISMATCH');
    for (const ref of [`${OTHER[market]}-1234`, `${OTHER[market].toLowerCase()} 1234`, `ref (${OTHER[market]})`]) {
      expect(await errorOf(save(u.userId, recordId, { notification_reference: ref }))).toMatch(
        /^NOTIFICATION_MARKET_MISMATCH/,
      );
    }
    expect(await errorOf(save(u.userId, recordId, { notification_system: 'XYZ' }))).toMatch(/^INVALID_INPUT/);
    // The server is held to the same rule.
    expect(
      await errorOf(
        sql(`update public.pif_sections set data = $2 where pif_record_id = $1 and step = 2`, [
          recordId,
          JSON.stringify({ notification_system: OTHER[market] }),
        ]),
      ),
    ).toMatch(/^NOTIFICATION_MARKET_MISMATCH/);
    expect((await step2(recordId)).data.notification_reference).toBeUndefined();
  });

  it('never refuses, converts or relabels a reference stored before the rule', async () => {
    const u = await createUser();
    const { recordId } = await createPifRecord(u.orgId, market);
    const old = { notification_reference: `${OTHER[market]}-LEGACY-9`, manufacturer_name: 'Old Ltd' };
    await legacy(recordId, old);
    // Editing another field keeps the stored reference exactly as it was.
    await save(u.userId, recordId, { ...old, manufacturer_name: 'New Ltd' });
    const after = (await step2(recordId)).data;
    expect(after.notification_reference).toBe(old.notification_reference);
    expect(after.notification_system).toBeUndefined();
    // Confirming it for this market is refused: it names the other system.
    expect(await errorOf(save(u.userId, recordId, { ...after, notification_system: EXPECTED[market] }))).toMatch(
      /^NOTIFICATION_MARKET_MISMATCH/,
    );
  });
});

describe('BUSINESS.NOTIFICATION rule', () => {
  it('is a market-aware custom check, still non-blocking, in every draft profile', async () => {
    const rows = await sql<{ market: string; severity: string; rule_type: string; check: string }>(
      `select p.market, r.severity, r.rule_type, r.params ->> 'check' as check
         from public.regulatory_rules r join public.regulatory_profiles p on p.id = r.profile_id
        where r.code = 'BUSINESS.NOTIFICATION' order by p.market`,
    );
    expect(rows.map((r) => r.market).sort()).toEqual(['EU', 'GB', 'NI']);
    for (const r of rows) {
      expect(r).toMatchObject({ severity: 'info', rule_type: 'custom', check: 'notification_reference_market' });
    }
  });
});
