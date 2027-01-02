/**
 * Milestone 5 acceptance: the complete journey for a realistic fictional product, from the
 * existing PIF wizard through final generation, credit handling, PDF download, export package and
 * integrity verification. Production build, local Supabase, local ClamAV, local Chromium.
 * Synthetic data only: the sample CPSR is fictional and signed with a throwaway test certificate.
 *
 * Final generation is switched off in the database by default; this test switches it on for its
 * own run and off again afterwards (local stack only).
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import { Pool } from 'pg';
import { extractText, getDocumentProxy } from 'unpdf';
import { submitRegistrationAndConfirm } from './support/auth';

const db = new Pool({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres', max: 2 });
const PASSWORD = 'correct horse battery staple';
const FIX = join(process.cwd(), 'tests', 'fixtures', 'pif');
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const fixture = (f: string) => readFileSync(join(FIX, f));
const CPSR_NAME = 'CPSR - Calendula & Oat Night Balm (signed).pdf';

function keep(name: string, bytes: Uint8Array) {
  const dir = process.env.PDF_SAMPLE_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), bytes);
}

test.beforeAll(async () => {
  await db.query(`update app.feature_flags set enabled = true where key = 'pdf_generation'`);
});
test.afterAll(async () => {
  await db.query(`update app.feature_flags set enabled = false where key in ('pdf_generation', 'product_limits')`);
  await db.end();
});

async function register(page: Page) {
  const email = `e2e-gen-${randomUUID()}@example.test`;
  await page.goto('/register');
  await page.getByRole('textbox', { name: 'Business name' }).fill('Hedgerow & Thyme Botanicals (fictional)');
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page
    .getByLabel(/Password/)
    .and(page.locator(':visible'))
    .fill(PASSWORD);
  await submitRegistrationAndConfirm(page, email);
  const { rows } = await db.query(
    `select m.organisation_id from auth.users u join organisation_members m on m.user_id = u.id where u.email = $1`,
    [email],
  );
  return rows[0].organisation_id as string;
}

/** A purchased 5-credit pack, granted exactly as the verified Stripe webhook does (test data). */
async function grantPack(orgId: string) {
  const c = await db.connect();
  try {
    await c.query('begin');
    await c.query(`set local role service_role`);
    await c.query(`select public.grant_purchased_credits($1, 'credits_5', $2, $3)`, [
      orgId,
      `cs_e2e_${randomUUID()}`,
      JSON.stringify({
        amount_subtotal_minor: 645,
        amount_tax_minor: 0,
        amount_total_minor: 645,
        currency: 'GBP',
        tax_mode: 'off',
        customer_country: 'GB',
        customer_type: 'consumer',
      }),
    ]);
    await c.query('commit');
  } finally {
    c.release();
  }
}

async function balance(orgId: string) {
  const { rows } = await db.query(
    `select purchased_available, purchased_held from public.credit_balances where organisation_id = $1`,
    [orgId],
  );
  return rows[0] as { purchased_available: number; purchased_held: number };
}

async function saved(page: Page, step: number) {
  await expect(page.getByTestId(`step-form-${step}`).getByTestId('autosave-status')).toContainText(
    'All changes saved',
    { timeout: 15_000 },
  );
}

async function upload(page: Page, kind: string, name: string, bytes: Buffer, isCpsr = false) {
  const panel = page.getByTestId(`documents-${kind}`);
  const label = isCpsr ? 'Upload CPSR' : 'Upload';
  await panel.getByLabel(`${label}: file`).setInputFiles({ name, mimeType: 'application/pdf', buffer: bytes });
  await panel.getByRole('button', { name: label, exact: true }).click();
  await expect(panel.getByTestId('document-status').first()).toHaveText(/^Available/, { timeout: 60_000 });
}

test('final PIF: wizard → charge confirmation → generation → download → export package → integrity', async ({
  page,
}) => {
  test.setTimeout(300_000);
  const orgId = await register(page);
  await grantPack(orgId);

  // Business: Responsible Person.
  await page
    .getByRole('navigation', { name: 'Dashboard' })
    .getByRole('link', { name: 'Organisation', exact: true })
    .click();
  const rp = page.getByTestId('rp-new');
  await rp.getByLabel('Name').fill('Hedgerow & Thyme Botanicals Ltd (fictional)');
  await rp.getByLabel('Country').fill('GB');
  await rp.getByLabel('Address').fill('Unit 4, Example Business Park, Exampleton EX1 2AB');
  await rp.getByRole('button', { name: 'Add Responsible Person' }).click();
  await expect(page.getByText('Responsible Person added.')).toBeVisible();

  // Product and formulation, with special characters and a comma decimal kept as typed.
  await page
    .getByRole('navigation', { name: 'Dashboard' })
    .getByRole('link', { name: 'Products', exact: true })
    .click();
  const np = page.getByTestId('new-product');
  await np.getByLabel('Product name').fill('Calendula & Oat Restoring Night Balm');
  await np.getByLabel('Category').fill('Skin care — balm');
  await np.getByRole('button', { name: 'Add product' }).click();
  await expect(page.getByRole('heading', { name: 'Calendula & Oat Restoring Night Balm' })).toBeVisible();
  await page.getByTestId('new-formulation').getByRole('button', { name: 'New formulation version' }).click();
  await expect(page.getByRole('heading', { name: /Formulation version 1/ })).toBeVisible();
  const formula: [string, string][] = [
    ['BUTYROSPERMUM PARKII (SHEA) BUTTER', '32.5'],
    ['PRUNUS AMYGDALUS DULCIS (SWEET ALMOND) OIL', '20'],
    ['CERA ALBA', '12'],
    ['CALENDULA OFFICINALIS FLOWER EXTRACT', '5'],
    ['AVENA SATIVA (OAT) KERNEL OIL', '4,5'],
    ['TOCOPHEROL', '0.5'],
    ['LINALOOL', '<0.03 %'],
  ];
  for (let i = 0; i < formula.length; i++) await page.getByRole('button', { name: 'Add ingredient' }).click();
  for (const [i, [inci, conc]] of formula.entries()) {
    await page.getByLabel(`inci name ${i + 1}`).fill(inci);
    await page.getByLabel(`concentration ${i + 1}`).fill(conc);
  }
  await page.getByRole('button', { name: 'Save ingredients' }).click();
  await expect(page.getByText('Ingredients saved.')).toBeVisible();
  await page.getByRole('link', { name: /Calendula & Oat Restoring Night Balm/ }).click();
  await page.getByTestId('new-pif').getByRole('button', { name: 'Start a PIF' }).click();
  await expect(page).toHaveURL(/\/dashboard\/pifs\/[0-9a-f-]{36}\/1$/);
  const recordId = /pifs\/([0-9a-f-]{36})\//.exec(page.url())![1];

  // Wizard steps 1–6.
  const s1 = page.getByTestId('step-form-1');
  await s1.getByLabel('Brand').fill('Hedgerow & Thyme');
  await s1.getByLabel('Product type').fill('Leave-on');
  await s1
    .getByLabel('Intended purpose and use')
    .fill('Leave-on balm for the face and body of adults. Apply a small amount in the evening.');
  await s1
    .getByLabel('Product description')
    .fill('An anhydrous balm of plant butters, oils and beeswax with calendula extract and oat kernel oil.');
  await saved(page, 1);

  await page.getByRole('link', { name: 'Continue to Business' }).click();
  const s2 = page.getByTestId('step-form-2');
  await s2.getByLabel('Responsible Person').selectOption({ label: 'Hedgerow & Thyme Botanicals Ltd (fictional) (GB)' });
  await s2.getByLabel('Manufacturer', { exact: true }).fill('Hedgerow & Thyme Botanicals Ltd (fictional)');
  await s2.getByLabel('Manufacturer address').fill('Unit 4, Example Business Park, Exampleton EX1 2AB');
  await s2.getByLabel('Manufacturer country').fill('GB');
  await saved(page, 2);

  await page.getByRole('link', { name: 'Continue to Formulation' }).click();
  await page.getByTestId('step-form-3').getByLabel('Formulation version').selectOption({ label: 'Version 1' });
  await saved(page, 3);
  await upload(page, 'supplier_spec', 'Shea butter - specification.pdf', fixture('docs/supplier-spec-shea.pdf'));

  await page.getByRole('link', { name: 'Continue to Manufacturing' }).click();
  const s4 = page.getByTestId('step-form-4');
  await s4
    .getByLabel('Method of manufacture')
    .fill('1. Melt butters, oils and beeswax at 70–75 °C.\n2. Cool to 45 °C and add the actives.\n3. Fill at 42 °C.');
  await s4.getByLabel('Manufacturing site').fill('Unit 4, Example Business Park, Exampleton');
  await s4.getByLabel('Statement on Good Manufacturing Practice').fill('Manufactured following ISO 22716:2007.');
  await s4.getByLabel('GMP standard followed').fill('ISO 22716:2007');
  await saved(page, 4);
  await upload(page, 'gmp', 'ISO 22716 statement.pdf', fixture('docs/gmp-statement.pdf'));

  await page.getByRole('link', { name: 'Continue to Safety' }).click();
  const cpsrBytes = fixture('sample-cpsr-signed.pdf');
  await upload(page, 'cpsr', CPSR_NAME, cpsrBytes, true);
  const cpsr = page.getByTestId('documents-cpsr');
  await expect(cpsr.getByText(`SHA-256 ${sha(cpsrBytes)}`)).toBeVisible();
  const decl = cpsr.getByTestId('cpsr-declaration');
  await decl.getByLabel(/Safety assessor/).fill('Dr Imogen Vale (fictional)');
  await decl.getByRole('checkbox').check();
  await decl.getByRole('button', { name: 'Confirm declaration' }).click();
  await expect(cpsr.getByText(/Declared by you on .* signed by Dr Imogen Vale \(fictional\)\./)).toBeVisible();
  await upload(page, 'stability', 'Stability study 12 weeks.pdf', fixture('docs/stability-12-weeks.pdf'));
  await upload(page, 'micro', 'Challenge test.pdf', fixture('docs/challenge-test.pdf'));
  await upload(page, 'packaging', 'Aluminium tin compatibility.pdf', fixture('docs/packaging-compatibility.pdf'));

  await page.getByRole('link', { name: 'Continue to Claims' }).click();
  const s6 = page.getByTestId('step-form-6');
  await s6.getByLabel('Moisturising or hydrating').check();
  await s6.getByLabel('Natural or organic').check();
  await s6
    .getByLabel('Product claims (one per line)')
    .fill('“Deeply nourishing overnight” — 87 % of 32 users agreed skin felt softer after 4 weeks.');
  await s6
    .getByLabel('Animal testing information')
    .fill('No animal testing has been carried out on the finished product.');
  await saved(page, 6);
  await upload(page, 'claims_evidence', 'Consumer perception study.pdf', fixture('docs/claims-consumer-study.pdf'));

  // Step 7: the charge is shown and must be confirmed before anything is reserved.
  await page.getByRole('link', { name: 'Continue to Review' }).click();
  await expect(page.getByTestId('record-status').first()).toContainText('All required documentation supplied');
  await expect(page.getByTestId('generation-outcome')).toHaveText(
    'New major version: generating it uses 1 PIF credit.',
  );
  await page.getByRole('button', { name: 'Generate PIF (1 credit)' }).click();
  await expect(page.getByTestId('generate-form').getByRole('alert')).toContainText(
    'Please confirm that you want to use 1 credit',
  );
  expect(await balance(orgId)).toEqual({ purchased_available: 5, purchased_held: 0 });

  await page.getByTestId('confirm-charge').getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Generate PIF (1 credit)' }).click();
  await expect(page).toHaveURL(new RegExp(`/dashboard/pifs/${recordId}/versions`));

  // The background job renders and commits; the credit is consumed only then.
  const renditions = page.getByTestId('renditions-1.0');
  await expect(async () => {
    await page.reload();
    await expect(renditions.getByText('PIF v1.0 — copy 1')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 90_000 });
  expect(await balance(orgId)).toEqual({ purchased_available: 4, purchased_held: 0 });

  // Download the PDF: identical to the stored fingerprint, and a real PIF.
  const { rows: pdfRows } = await db.query(
    `select id, sha256 from public.pif_documents where pif_record_id = $1 and kind = 'generated_pif'`,
    [recordId],
  );
  const dl = page.waitForEvent('download');
  await page.getByTestId(`download-pdf-${pdfRows[0].id}`).getByRole('button').click();
  const pdfBytes = await readFile((await (await dl).path())!);
  expect(sha(pdfBytes)).toBe(pdfRows[0].sha256);
  keep('e2e-PIF-v1.0.pdf', pdfBytes);
  const { text } = await extractText(await getDocumentProxy(new Uint8Array(pdfBytes)), { mergePages: false });
  const all = (text as string[]).join('\n');
  expect(text[0]).toContain('Calendula & Oat Restoring Night Balm');
  expect(all).toContain('Product Information File');
  expect(all).toContain(sha(cpsrBytes));

  // Export package: request, build in the background, download, verify every file.
  const requestForm = page.getByTestId(`request-package-${pdfRows[0].id}`);
  await requestForm.getByRole('button').click();
  // The request is recorded before the page refreshes to show the package being prepared.
  await expect(page.getByText(/Export package being prepared|Download export package/)).toBeVisible({
    timeout: 30_000,
  });
  const pkgButton = page.getByTestId(`download-package-${pdfRows[0].id}`).getByRole('button');
  await expect(async () => {
    await page.reload();
    await expect(pkgButton).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  const zdl = page.waitForEvent('download');
  await pkgButton.click();
  const zip = await readFile((await (await zdl).path())!);
  keep('e2e-package.zip', zip);
  const files = unzipSync(new Uint8Array(zip));
  const sums = new TextDecoder()
    .decode(files['SHA256SUMS'])
    .trim()
    .split('\n')
    .map((l) => /^([0-9a-f]{64}) {2}(.+)$/.exec(l)!);
  expect(sums.length).toBe(Object.keys(files).length - 1);
  for (const [, digest, path] of sums) expect(sha(files[path]), path).toBe(digest);
  const cpsrEntry = Object.keys(files).find((p) => p.startsWith('originals/cpsr/'))!;
  expect(Buffer.compare(Buffer.from(files[cpsrEntry]), cpsrBytes)).toBe(0);
  expect(Object.keys(files).filter((p) => p.startsWith('originals/'))).toHaveLength(7);
  const { rows: docRows } = await db.query(
    `select id, sha256 from public.pif_documents where pif_record_id = $1 and kind <> 'generated_pif'`,
    [recordId],
  );
  for (const d of docRows) {
    const entry = Object.keys(files).find((p) => p.startsWith('originals/') && p.includes(`/${d.id.slice(0, 8)}-`))!;
    expect(sha(files[entry])).toBe(d.sha256);
  }

  // Regenerating unchanged content is free and creates nothing.
  await page.goto(`/dashboard/pifs/${recordId}/7`);
  await expect(page.getByTestId('generation-identical')).toContainText('No credit is used');
  expect(await balance(orgId)).toEqual({ purchased_available: 4, purchased_held: 0 });

  // The product plans are switched on (migration 4020): a new major version needs a place, not a credit.
  await db.query(`update app.feature_flags set enabled = true where key = 'product_limits'`);
  const noCredit = () => expect(page.locator('main')).not.toContainText(/credit/i);
  await page.goto(`/dashboard/pifs/${recordId}/6`);
  await page.getByTestId('step-form-6').getByLabel('Natural or organic').uncheck();
  await saved(page, 6);
  await page.goto(`/dashboard/pifs/${recordId}/7`);
  await expect(page.getByTestId('generation-outcome')).toHaveText(
    'New major version: included in your plan, with nothing extra to pay.',
  );
  await expect(page.getByTestId('generation-place')).toContainText('already one of your 5 free PIFs');
  await expect(page.getByTestId('confirm-charge')).toHaveCount(0);
  await noCredit();
  await page.getByRole('button', { name: 'Generate PIF', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/dashboard/pifs/${recordId}/versions`));
  await expect(async () => {
    await page.reload();
    await expect(page.getByTestId('renditions-2.0').getByText('PIF v2.0 — copy 1')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 90_000 });
  await expect(page.getByText('New major version (in your plan)')).toBeVisible();
  await noCredit();
  const second = page.waitForEvent('download');
  await page
    .getByTestId('renditions-2.0')
    .getByTestId(/^download-pdf-/)
    .first()
    .getByRole('button')
    .click();
  const v2 = await extractText(await getDocumentProxy(new Uint8Array(await readFile((await (await second).path())!))), {
    mergePages: true,
  });
  expect(v2.text).not.toMatch(/credit/i);
  expect(await balance(orgId)).toEqual({ purchased_available: 4, purchased_held: 0 });
  await db.query(`update app.feature_flags set enabled = false where key = 'product_limits'`);
});
