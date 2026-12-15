/**
 * Builds a complete, eligible fictional PIF record through the real application paths: wizard
 * sections, Responsible Person, formulation and ingredients (save_formulation_ingredients), real
 * uploads to local Storage scanned by the local ClamAV, and the CPSR declaration. Synthetic data
 * only (tests/fixtures/pif). Requires the local stack and clamd (CI starts both).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { finishUpload, startUpload } from '@/lib/documents/service';
import { scanDocument } from '@/lib/documents/scan';
import { recomputeCompleteness } from '@/lib/pif/records';
import { clamavScanner } from '@/lib/storage/scanner';
import { createPifRecord, one, pool, svc, type TestUser } from '../integration/db/helpers';

const FIX = join(process.cwd(), 'tests', 'fixtures', 'pif');
export const SAMPLE_CPSR_FILE = 'CPSR — Calendula & Oat Night Balm (signed).pdf';

export const SAMPLE_UPLOADS: {
  kind: string;
  file: string;
  filename: string;
  sourceName?: string;
  sourceReference?: string;
}[] = [
  { kind: 'cpsr', file: 'sample-cpsr-signed.pdf', filename: SAMPLE_CPSR_FILE },
  {
    kind: 'supplier_spec',
    file: 'docs/supplier-spec-shea.pdf',
    filename: 'Shea butter — specification.pdf',
    sourceName: 'Wren Valley Oils (fictional)',
    sourceReference: 'SPEC-SB-0042',
  },
  { kind: 'gmp', file: 'docs/gmp-statement.pdf', filename: 'ISO 22716 statement.pdf' },
  { kind: 'stability', file: 'docs/stability-12-weeks.pdf', filename: 'Stability study 12 weeks (40 °C & 25 °C).pdf' },
  { kind: 'micro', file: 'docs/challenge-test.pdf', filename: 'Challenge test — Ph. Eur. 5.1.3.pdf' },
  { kind: 'packaging', file: 'docs/packaging-compatibility.pdf', filename: 'Aluminium tin compatibility.pdf' },
  { kind: 'claims_evidence', file: 'docs/claims-consumer-study.pdf', filename: 'Consumer perception study (n=32).pdf' },
  {
    kind: 'animal_testing',
    file: 'docs/animal-testing-declarations.pdf',
    filename: 'Supplier animal testing declarations.pdf',
  },
];

export const fixtureBytes = (file: string) => new Uint8Array(readFileSync(join(FIX, file)));

export const SAMPLE_SECTIONS: Record<number, Record<string, string>> = {
  1: {
    name: 'Calendula & Oat Restoring Night Balm',
    brand: 'Hedgerow & Thyme',
    category: 'Skin care — balm',
    product_type: 'Leave-on',
    intended_purpose: 'Leave-on balm for the face and body of adults. Apply a small amount in the evening.',
    description: 'An anhydrous balm of plant butters, oils and beeswax with calendula extract and oat kernel oil.',
  },
  2: {
    manufacturer_name: 'Hedgerow & Thyme Botanicals Ltd (fictional)',
    manufacturer_address: 'Unit 4, Example Business Park, Exampleton EX1 2AB',
    manufacturer_country: 'GB',
  },
  4: {
    method: '1. Melt butters, oils and beeswax at 70–75 °C.\n2. Cool to 45 °C and add the actives.\n3. Fill at 42 °C.',
    manufacturing_site: 'Unit 4, Example Business Park, Exampleton',
    gmp_statement: 'Manufactured following the principles of ISO 22716:2007.',
    gmp_standard: 'ISO 22716:2007',
  },
  6: {
    claim_categories: 'moisturising,natural_organic',
    claims: '“Deeply nourishing overnight” — 87 % of 32 users agreed skin felt softer after 4 weeks.',
    animal_testing_statement: 'No animal testing has been carried out on the finished product.',
  },
};

/** Fictional, clearly labelled notification references, confirmed for the record's own market. */
export const SAMPLE_NOTIFICATION = {
  GB: { notification_reference: 'SCPN-FICTIONAL-000123', notification_system: 'SCPN' },
  NI: { notification_reference: 'CPNP-FICTIONAL-000456', notification_system: 'CPNP' },
  EU: { notification_reference: 'CPNP-FICTIONAL-000789', notification_system: 'CPNP' },
} as const;

export const sampleSections = (market: 'GB' | 'NI' | 'EU'): Record<number, Record<string, string>> => ({
  ...SAMPLE_SECTIONS,
  2: { ...SAMPLE_SECTIONS[2], ...SAMPLE_NOTIFICATION[market] },
});

export const SAMPLE_FORMULA = [
  ['BUTYROSPERMUM PARKII (SHEA) BUTTER', 'Refined shea butter', '91080-23-8', 32.5, '32.5'],
  ['PRUNUS AMYGDALUS DULCIS (SWEET ALMOND) OIL', 'Sweet almond oil', '8007-69-0', 20, '20'],
  ['CERA ALBA', 'Beeswax, white', '8012-89-3', 12, '12'],
  ['SIMMONDSIA CHINENSIS (JOJOBA) SEED OIL', 'Golden jojoba', '61789-91-1', 10, '10'],
  ['CALENDULA OFFICINALIS FLOWER EXTRACT', 'Calendula CO₂ extract', '84776-23-8', 5, '5'],
  ['AVENA SATIVA (OAT) KERNEL OIL', 'Oat kernel oil', '84012-26-0', 4.5, '4,5'],
  ['SQUALANE', 'Olive squalane', '111-01-3', 4, '4'],
  ['TOCOPHEROL', 'Vitamin E', '59-02-9', 0.5, '0.5'],
  ['LINALOOL', '(from essential oils)', '78-70-6', 0.0285, '0.0285'],
  ['LIMONENE', '(from essential oils)', '5989-27-5', 0.0376, '0.0376'],
].map(([inci, trade, cas, value, original]) => ({
  inci_name: inci,
  trade_name: trade,
  cas_no: cas,
  concentration_value: value,
  concentration_unit: '% w/w',
  concentration_original: original,
  function: 'Skin conditioning',
  supplier_name: 'Wren Valley Oils (fictional)',
}));

export async function uploadFixture(
  db: SupabaseClient,
  browser: SupabaseClient,
  u: TestUser,
  recordId: string,
  up: (typeof SAMPLE_UPLOADS)[number],
  bytes = fixtureBytes(up.file),
) {
  const s = await startUpload(db, {
    organisationId: u.orgId,
    actorId: u.userId,
    recordId,
    kind: up.kind,
    filename: up.filename,
    mimeType: 'application/pdf',
    size: bytes.length,
    sourceType: up.sourceName ? 'supplier' : 'customer',
    sourceName: up.sourceName ?? null,
    sourceReference: up.sourceReference ?? null,
    quotaBytes: 500 * 1024 * 1024,
    maxFileBytes: 25 * 1024 * 1024,
  });
  const res = await browser.storage
    .from('quarantine')
    .uploadToSignedUrl(s.path, s.token, bytes, { contentType: 'application/pdf' });
  if (res.error) throw new Error(`upload failed: ${res.error.message}`);
  await finishUpload(db, u.orgId, u.userId, s.documentId);
  const scanner = clamavScanner(process.env.CLAMAV_HOST ?? '127.0.0.1', Number(process.env.CLAMAV_PORT ?? 3310));
  const r = await scanDocument(s.documentId, { db, scanner, maxBytes: 25 * 1024 * 1024 });
  if (r.outcome !== 'promoted') throw new Error(`scan outcome ${r.outcome}`);
  return { documentId: s.documentId, bytes };
}

/** A complete fictional record with every document, a declared signed CPSR and completeness recorded. */
export async function buildSampleRecord(
  db: SupabaseClient,
  browser: SupabaseClient,
  u: TestUser,
  opts: { market?: 'GB' | 'NI' | 'EU'; uploads?: typeof SAMPLE_UPLOADS } = {},
) {
  const { recordId, productId } = await createPifRecord(u.orgId, opts.market ?? 'GB');
  for (const [step, data] of Object.entries(sampleSections(opts.market ?? 'GB'))) {
    await pool.query(`update public.pif_sections set data = $3 where pif_record_id = $1 and step = $2`, [
      recordId,
      Number(step),
      JSON.stringify(data),
    ]);
  }
  const rp = await one<{ id: string }>(
    `insert into public.responsible_persons (organisation_id, name, address, country, email)
     values ($1, 'Hedgerow & Thyme Botanicals Ltd (fictional)', 'Unit 4, Example Business Park, Exampleton EX1 2AB', 'GB', 'rp@example.test')
     returning id`,
    [u.orgId],
  );
  const formulationId = await svc<string>('create_formulation', [u.orgId, u.userId, productId, 'v3', null]);
  await svc('save_formulation_ingredients', [u.orgId, u.userId, formulationId, 0, JSON.stringify(SAMPLE_FORMULA)]);
  await pool.query(`update public.pif_records set formulation_id = $2, responsible_person_id = $3 where id = $1`, [
    recordId,
    formulationId,
    rp.id,
  ]);
  const uploaded: Record<string, { documentId: string; bytes: Uint8Array; filename: string; kind: string }> = {};
  for (const up of opts.uploads ?? SAMPLE_UPLOADS) {
    const r = await uploadFixture(db, browser, u, recordId, up);
    uploaded[r.documentId] = { ...r, filename: up.filename, kind: up.kind };
  }
  const cpsrId = Object.values(uploaded).find((x) => x.kind === 'cpsr')!.documentId;
  await svc('declare_cpsr', [u.orgId, u.userId, cpsrId, 'Dr Imogen Vale (fictional)', true]);
  await recomputeCompleteness(db, u.orgId, recordId);
  return { recordId, productId, formulationId, cpsrId, uploaded };
}
