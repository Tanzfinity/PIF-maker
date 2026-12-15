/**
 * Market-specific notification references end to end on the server (owner review of Milestone 5,
 * item A): a complete record for each market, saved through the database rules, produces a
 * generation snapshot and a rendered PIF that use that market's notification system only.
 * Nothing is generated or charged here (final generation stays off).
 */
import { existsSync } from 'node:fs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { extractText, getDocumentProxy } from 'unpdf';
import { describe, expect, it } from 'vitest';
import { renderPif, pdfPageTexts } from '@/lib/pdf/render';
import { buildGenerationInput } from '@/lib/pif/generation';
import { buildSampleRecord, SAMPLE_NOTIFICATION } from '@/tests/support/pif-record';
import { sampleMeta } from '@/tests/fixtures/pif/sample';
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
const executablePath = process.env.PW_CHROMIUM_PATH || undefined;
const squash = (s: string) => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();

describe.each(['GB', 'NI', 'EU'] as const)(
  'notification reference in the %s snapshot and PIF',
  { timeout: 120_000 },
  (market) => {
    it('is confirmed for its own system and printed under that system only', async () => {
      const u = await createUser();
      const rec = await buildSampleRecord(db, browser, u, { market });
      const expected = SAMPLE_NOTIFICATION[market];
      const stored = await one<{ data: Record<string, string> }>(
        `select data from public.pif_sections where pif_record_id = $1 and step = 2`,
        [rec.recordId],
      );
      expect(stored.data).toMatchObject(expected);

      const { snapshot } = await buildGenerationInput(db, u.orgId, rec.recordId);
      expect(snapshot.notificationReference).toBe(expected.notification_reference);
      expect(snapshot.notification).toEqual({
        status: 'confirmed',
        expected: expected.notification_system,
        reference: expected.notification_reference,
        system: expected.notification_system,
      });
      expect(snapshot.completeness.results.find((r) => r.code === 'BUSINESS.NOTIFICATION')?.outcome).toBe('pass');

      const r = await renderPif(snapshot, sampleMeta(), { executablePath });
      const all = (await pdfPageTexts(r.bytes)).join('');
      const other = expected.notification_system === 'SCPN' ? 'CPNP' : 'SCPN';
      expect(all).toContain(
        squash(`${expected.notification_system} notification reference ${expected.notification_reference}`),
      );
      // Whole words in the unsquashed text layer ("its CPNP" squashes to "itscpnp").
      const pdf = await getDocumentProxy(new Uint8Array(r.bytes));
      const plain = (await extractText(pdf, { mergePages: true })).text;
      await pdf.loadingTask.destroy();
      expect(plain).not.toMatch(new RegExp(`\\b${other}\\b`, 'i'));
      expect(plain).toMatch(new RegExp(`\\b${expected.notification_system}\\b`));
    });
  },
);
