/**
 * S3-U4 safeguard on the server: a value saved before the D44 input check (written here directly,
 * as legacy data would be) makes the record ineligible for final generation. confirmGeneration
 * refuses before anything is requested, reserved or created; the stored text is never changed; once
 * the customer corrects the field the safeguard clears.
 */
import { existsSync } from 'node:fs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { CreditError } from '@/lib/credits/errors';
import { buildGenerationInput, confirmGeneration } from '@/lib/pif/generation';
import { buildSampleRecord } from '@/tests/support/pif-record';
import { createUser, one } from '../db/helpers';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('these tests need the local stack');
const db: SupabaseClient = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false },
});
const browser: SupabaseClient = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
  auth: { persistSession: false },
});

const LEGACY = 'Made in Kyoto 京都 workshop';

async function counts(recordId: string) {
  return one<{ jobs: number; reservations: number; versions: number }>(
    `select (select count(*)::int from public.generation_jobs g
               join public.pif_versions v on v.id = g.pif_version_id where v.pif_record_id = $1) as jobs,
            (select count(*)::int from public.credit_reservations r
               join public.pif_versions v on v.id = r.pif_version_id where v.pif_record_id = $1) as reservations,
            (select count(*)::int from public.pif_versions where pif_record_id = $1) as versions`,
    [recordId],
  );
}

async function confirmError(orgId: string, recordId: string) {
  try {
    await confirmGeneration(orgId, recordId, {
      token: 'not-a-real-token',
      declarations: [],
      confirmCharge: true,
      idempotencyKey: `gen_test_${crypto.randomUUID()}`,
    });
  } catch (e) {
    return e instanceof CreditError ? e.code : `unexpected: ${String(e)}`;
  }
  return 'no error';
}

describe('S3-U4 legacy unsupported text blocks final generation', { timeout: 120_000 }, () => {
  it('reports the field, refuses confirmation without side effects, keeps the text, and clears once corrected', async () => {
    const u = await createUser();
    const rec = await buildSampleRecord(db, browser, u, { market: 'GB' });

    const clean = await buildGenerationInput(db, u.orgId, rec.recordId);
    expect(clean.textIssues).toEqual([]);

    // Legacy value, written as it would have been before the input check existed.
    await one(
      `update public.pif_sections set data = data || jsonb_build_object('manufacturing_site', $2::text)
        where pif_record_id = $1 and step = 4 returning id`,
      [rec.recordId, LEGACY],
    );

    const b = await buildGenerationInput(db, u.orgId, rec.recordId);
    expect(b.textIssues).toHaveLength(1);
    expect(b.textIssues[0]).toMatchObject({ label: 'Manufacturing site', step: 4, field: 'manufacturing_site' });
    expect(b.textIssues[0].message).toContain('U+4EAC');
    // The snapshot carries the value exactly as stored: nothing is stripped or replaced.
    expect(b.snapshot.manufacturer.site).toBe(LEGACY);

    const before = await counts(rec.recordId);
    expect(await confirmError(u.orgId, rec.recordId)).toBe('UNSUPPORTED_TEXT');
    expect(await counts(rec.recordId)).toEqual(before);

    const stored = await one<{ site: string }>(
      `select data->>'manufacturing_site' as site from public.pif_sections where pif_record_id = $1 and step = 4`,
      [rec.recordId],
    );
    expect(stored.site).toBe(LEGACY);

    // The customer corrects the field: the safeguard clears and the database decides as before.
    await one(
      `update public.pif_sections set data = data || jsonb_build_object('manufacturing_site', $2::text)
        where pif_record_id = $1 and step = 4 returning id`,
      [rec.recordId, 'Made in Kyoto workshop'],
    );
    expect((await buildGenerationInput(db, u.orgId, rec.recordId)).textIssues).toEqual([]);
    // Past the safeguard, confirmGeneration goes on to request_generation, where D37 (final
    // generation switched off) still refuses: covered by generation-gate.test.ts. Nothing changed here.
    expect(await counts(rec.recordId)).toEqual(before);
  });
});
