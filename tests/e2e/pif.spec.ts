/**
 * Milestone 2 acceptance flows against a production build, the local Supabase stack and the
 * local ClamAV scanner (development and CI only, D4).
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { submitRegistrationAndConfirm } from './support/auth';

const db = new Pool({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres', max: 2 });
test.afterAll(() => db.end());

const PASSWORD = 'correct horse battery staple';
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const pdf = (label: string) =>
  Buffer.from(
    `%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% ${label} ${randomUUID()}\ntrailer << /Root 1 0 R >>\n%%EOF\n`,
  );

async function register(page: Page, business: string) {
  const email = `e2e-${randomUUID()}@example.test`;
  await page.goto('/register');
  await page.getByRole('textbox', { name: 'Business name' }).fill(business);
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page
    .getByLabel(/Password/)
    .and(page.locator(':visible'))
    .fill(PASSWORD);
  await submitRegistrationAndConfirm(page, email);
  const { rows } = await db.query(
    `select m.organisation_id, u.id as user_id from auth.users u join organisation_members m on m.user_id = u.id where u.email = $1`,
    [email],
  );
  return { email, orgId: rows[0].organisation_id as string, userId: rows[0].user_id as string };
}

// Next.js keeps previously visited steps mounted but hidden, so always scope to the step's form.
async function saved(page: Page, step: number) {
  await expect(page.getByTestId(`step-form-${step}`).getByTestId('autosave-status')).toContainText(
    'All changes saved',
    {
      timeout: 15_000,
    },
  );
}

/** Builds a product with one formulation and a GB PIF; returns the record id. */
async function setUpRecord(page: Page) {
  await page
    .getByRole('navigation', { name: 'Dashboard' })
    .getByRole('link', { name: 'Organisation', exact: true })
    .click();
  const rp = page.getByTestId('rp-new');
  await rp.getByLabel('Name').fill('Rose Cosmetics Ltd');
  await rp.getByLabel('Country').fill('GB');
  await rp.getByLabel('Address').fill('1 High Street, Bath BA1 1AA');
  await rp.getByRole('button', { name: 'Add Responsible Person' }).click();
  await expect(page.getByText('Responsible Person added.')).toBeVisible();

  await page
    .getByRole('navigation', { name: 'Dashboard' })
    .getByRole('link', { name: 'Products', exact: true })
    .click();
  const np = page.getByTestId('new-product');
  await np.getByLabel('Product name').fill('Rose Face Cream');
  await np.getByLabel('Category').fill('Face cream');
  await np.getByRole('button', { name: 'Add product' }).click();
  await expect(page.getByRole('heading', { name: 'Rose Face Cream' })).toBeVisible();

  await page.getByTestId('new-formulation').getByRole('button', { name: 'New formulation version' }).click();
  await expect(page.getByRole('heading', { name: /Formulation version 1/ })).toBeVisible();
  await page.getByRole('button', { name: 'Add ingredient' }).click();
  await page.getByRole('button', { name: 'Add ingredient' }).click();
  await page.getByLabel('inci name 1').fill('AQUA');
  await page.getByLabel('concentration 1').fill('70');
  await page.getByLabel('inci name 2').fill('GLYCERIN');
  await page.getByLabel('concentration 2').fill('<5 %');
  await page.getByRole('button', { name: 'Save ingredients' }).click();
  await expect(page.getByText('Ingredients saved.')).toBeVisible();
  await expect(page.getByText('Kept as typed; not a number')).toBeVisible();

  await page.getByRole('link', { name: /Rose Face Cream/ }).click();
  await page.getByTestId('new-pif').getByRole('button', { name: 'Start a PIF' }).click();
  await expect(page).toHaveURL(/\/dashboard\/pifs\/[0-9a-f-]{36}\/1$/);
  return /pifs\/([0-9a-f-]{36})\//.exec(page.url())![1];
}

test('prepare a PIF: wizard, autosave and resume, CPSR upload, declaration, replacement, review', async ({ page }) => {
  test.setTimeout(180_000);
  const owner = await register(page, 'E2E Rose');
  const recordId = await setUpRecord(page);

  // Step 1 is pre-filled from the product; edits autosave and survive a reload (resume).
  const step1 = page.getByTestId('step-form-1');
  await expect(step1.getByLabel('Product name')).toHaveValue('Rose Face Cream');
  await expect(page.getByTestId('record-status').first()).toHaveText('Incomplete PIF');
  await step1.getByLabel('Intended purpose and use').fill('Leave-on moisturiser for the face, applied daily.');
  await saved(page, 1);
  await page.reload();
  await expect(page.getByTestId('step-form-1').getByLabel('Intended purpose and use')).toHaveValue(
    'Leave-on moisturiser for the face, applied daily.',
  );

  await page.getByRole('link', { name: 'Continue to Business' }).click();
  const step2 = page.getByTestId('step-form-2');
  await step2.getByLabel('Responsible Person').selectOption({ label: 'Rose Cosmetics Ltd (GB)' });
  await step2.getByLabel('Manufacturer', { exact: true }).fill('Rose Labs Ltd');
  await saved(page, 2);

  await page.getByRole('link', { name: 'Continue to Formulation' }).click();
  await page.getByTestId('step-form-3').getByLabel('Formulation version').selectOption({ label: 'Version 1' });
  await saved(page, 3);
  await page.reload();
  await expect(page.getByText('The selected version has 2 ingredients.')).toBeVisible();

  await page.getByRole('link', { name: 'Continue to Manufacturing' }).click();
  const step4 = page.getByTestId('step-form-4');
  await step4.getByLabel('Method of manufacture').fill('Hot process emulsion, 75 °C, homogenised.');
  await step4.getByLabel('Statement on Good Manufacturing Practice').fill('Made under EN ISO 22716.');
  await saved(page, 4);

  // Step 5: upload the CPSR; it is scanned, promoted and then declared by the customer.
  await page.getByRole('link', { name: 'Continue to Safety' }).click();
  await expect(page.getByTestId('cpsr-detail')).toContainText('No CPSR has been uploaded for this PIF.');
  const cpsrBytes = pdf('cpsr-original');
  const cpsr = page.getByTestId('documents-cpsr');
  await cpsr
    .getByLabel('Upload CPSR: file')
    .setInputFiles({ name: 'cpsr.pdf', mimeType: 'application/pdf', buffer: cpsrBytes });
  await cpsr.getByRole('button', { name: 'Upload CPSR', exact: true }).click();
  await expect(cpsr.getByTestId('document-status')).toHaveText(/^Available/, { timeout: 60_000 });
  await expect(cpsr.getByText(`SHA-256 ${sha(cpsrBytes)}`)).toBeVisible();
  const decl = cpsr.getByTestId('cpsr-declaration');
  await decl.getByLabel(/Safety assessor/).fill('Dr A Assessor');
  await decl.getByRole('checkbox').check();
  await decl.getByRole('button', { name: 'Confirm declaration' }).click();
  // The declaration form is replaced by the recorded declaration.
  await expect(cpsr.getByText(/Declared by you on .* signed by Dr A Assessor\./)).toBeVisible();
  await expect(page.getByTestId('cpsr-detail')).toContainText('You have declared that the uploaded CPSR');

  // The original downloads byte-for-byte.
  const dl = page.waitForEvent('download');
  await cpsr.getByRole('button', { name: 'Download original' }).click();
  const downloaded = await readFile((await (await dl).path())!);
  expect(sha(downloaded)).toBe(sha(cpsrBytes));

  await page.getByRole('link', { name: 'Continue to Claims' }).click();
  await page
    .getByTestId('step-form-6')
    .getByLabel('Animal testing information')
    .fill('The finished product has not been tested on animals.');
  await saved(page, 6);

  // Step 7: all required items present; this is presence only, and generation is unavailable.
  await page.getByRole('link', { name: 'Continue to Review' }).click();
  const status = page.getByTestId('record-status').first();
  await expect(status).toHaveText('All required documentation supplied');
  await expect(page.getByText(/PIF Studio checks presence only/)).toBeVisible();
  await expect(page.getByTestId('cpsr-note')).toHaveCount(0);
  await expect(page.getByTestId('missing-required')).toHaveCount(0);
  await expect(page.getByTestId('generation-unavailable')).toHaveText('Final PDF generation is not available yet.');
  await expect(page.getByRole('button', { name: /generate/i })).toHaveCount(0);

  // Draft preview: watermarked, never stored.
  await page.getByRole('link', { name: 'Draft preview' }).click();
  await expect(page.getByTestId('watermark')).toHaveText('DRAFT — NOT A PRODUCT INFORMATION FILE');
  await expect(page.getByTestId('draft-preview')).toContainText('AQUA');
  await expect(page.getByTestId('draft-preview')).toContainText('<5 %');

  // Replace the CPSR: the original is kept unchanged and a new declaration is required.
  await page.goto(`/dashboard/pifs/${recordId}/5`);
  await cpsr.getByText('More actions').click();
  const newBytes = pdf('cpsr-replacement');
  await cpsr
    .getByLabel('Upload replacement: file')
    .setInputFiles({ name: 'cpsr-v2.pdf', mimeType: 'application/pdf', buffer: newBytes });
  await cpsr.getByRole('button', { name: 'Upload replacement', exact: true }).click();
  await expect(cpsr.getByTestId('document')).toHaveCount(2);
  await expect(cpsr.getByText(/Replaced by a newer upload/)).toBeVisible({ timeout: 60_000 });
  await page.reload();
  await expect(page.getByTestId('record-status').first()).toHaveText('Incomplete PIF');
  await expect(page.getByTestId('cpsr-declaration')).toBeVisible();
  // Review names the missing item first, with a link to its step.
  await page.goto(`/dashboard/pifs/${recordId}/7`);
  await expect(page.getByTestId('cpsr-note')).toHaveText('CPSR declaration not confirmed');
  await page.getByTestId('missing-required').getByRole('link', { name: 'Go to step 5: Safety' }).click();
  await expect(page.getByTestId('cpsr-declaration')).toBeVisible();

  const { rows: docs } = await db.query(
    `select sha256, status, supersedes_id from pif_documents where pif_record_id = $1 and kind = 'cpsr' order by uploaded_at`,
    [recordId],
  );
  expect(docs.map((d) => [d.sha256, d.status])).toEqual([
    [sha(cpsrBytes), 'available'],
    [sha(newBytes), 'available'],
  ]);

  // No credit movement of any kind, and an audit trail for uploads, downloads and the declaration.
  const { rows: ledger } = await db.query(
    `select (select count(*) from credit_transactions where organisation_id = $1)::int as tx,
            (select count(*) from credit_reservations where organisation_id = $1)::int as res`,
    [owner.orgId],
  );
  expect(ledger[0]).toEqual({ tx: 0, res: 0 });
  const { rows: audit } = await db.query(`select distinct action from audit_logs where organisation_id = $1`, [
    owner.orgId,
  ]);
  expect(audit.map((a) => a.action)).toEqual(
    expect.arrayContaining([
      'document.upload_requested',
      'document.uploaded',
      'document.downloaded',
      'cpsr.declared',
      'document.replacement_requested',
    ]),
  );
});

test('a stale autosave is refused instead of overwriting newer changes', async ({ page, context }) => {
  test.setTimeout(120_000);
  await register(page, 'E2E Conflict');
  const recordId = await setUpRecord(page);
  const other = await context.newPage();
  await other.goto(`/dashboard/pifs/${recordId}/1`);

  await page.getByTestId('step-form-1').getByLabel('Product description').fill('Written in the first window.');
  await saved(page, 1);

  await other.getByTestId('step-form-1').getByLabel('Product description').fill('Written in the second window.');
  await expect(other.getByTestId('conflict')).toContainText('changed in another window or by a colleague');

  await page.reload();
  await expect(page.getByTestId('step-form-1').getByLabel('Product description')).toHaveValue(
    'Written in the first window.',
  );
});

test('a viewer cannot edit, and another organisation cannot open the record', async ({ browser }) => {
  test.setTimeout(120_000);
  const ownerPage = await (await browser.newContext()).newPage();
  const owner = await register(ownerPage, 'E2E Owner');
  const recordId = await setUpRecord(ownerPage);

  const viewerPage = await (await browser.newContext()).newPage();
  const viewer = await register(viewerPage, 'E2E Viewer');
  // Test set-up only (as the database owner): give the viewer a second membership.
  await db.query(`insert into organisation_members (organisation_id, user_id, role) values ($1, $2, 'viewer')`, [
    owner.orgId,
    viewer.userId,
  ]);
  // With two memberships nothing is chosen automatically: the viewer must pick one (SEC-L9).
  await viewerPage.goto(`/dashboard/pifs/${recordId}/1`);
  await expect(viewerPage).toHaveURL(/\/dashboard\/organisation$/);
  await viewerPage.getByRole('button', { name: 'Work for E2E Owner' }).click();
  await expect(viewerPage).toHaveURL(/\/dashboard$/);
  await expect(viewerPage.getByTestId('organisation-name')).toHaveText('E2E Owner');
  await viewerPage.goto(`/dashboard/pifs/${recordId}/1`);
  await expect(viewerPage.getByRole('note')).toContainText('view-only access');
  await expect(viewerPage.getByTestId('step-form-1').getByLabel('Product name')).toBeDisabled();
  await expect(viewerPage.getByTestId('autosave-status')).toHaveCount(0);
  await viewerPage.goto(`/dashboard/pifs/${recordId}/5`);
  await expect(viewerPage.getByRole('button', { name: 'Upload CPSR', exact: true })).toHaveCount(0);

  const strangerPage = await (await browser.newContext()).newPage();
  await register(strangerPage, 'E2E Stranger');
  // Pages stream, so a not-found arrives as the not-found page (with noindex) rather than a 404 status.
  for (const path of [
    `/dashboard/pifs/${recordId}/1`,
    `/dashboard/pifs/${recordId}/preview`,
    `/dashboard/pifs/${recordId}/5`,
  ]) {
    await strangerPage.goto(path);
    await expect(strangerPage.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await expect(strangerPage.getByText('Rose Face Cream')).toHaveCount(0);
    await expect(strangerPage.getByText('Rose Cosmetics Ltd')).toHaveCount(0);
  }
});

test('D44: a character a PIF cannot print is refused at its field and nothing is saved; Greek, Cyrillic and accents are kept', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await register(page, 'E2E Scripts');
  const recordId = await setUpRecord(page);
  const step1 = page.getByTestId('step-form-1');
  const description = step1.getByLabel('Product description');

  await description.fill('Crème Ελιά Масло 字');
  await description.blur();
  await expect(step1.getByTestId('field-error-description')).toHaveText(
    'Product description: contains a character that cannot be printed in a PIF: “字” (U+5B57). Version 1 supports Latin, Greek and Cyrillic text. Nothing was saved; please change the text.',
  );
  await expect(description).toHaveAttribute('aria-invalid', 'true');
  await expect(description).toHaveValue('Crème Ελιά Масло 字'); // never stripped in the form
  await page.goto(`/dashboard/pifs/${recordId}/1`);
  await expect(page.getByTestId('step-form-1').getByLabel('Product description')).toHaveValue('');

  const text = 'Crème Ελιά Масло — é, 10⁻³ CFU/g, ≤ 0.5 % w/w, 25 °C ± 2 °C';
  await page.getByTestId('step-form-1').getByLabel('Product description').fill(text);
  await saved(page, 1);
  await page.reload();
  await expect(page.getByTestId('step-form-1').getByLabel('Product description')).toHaveValue(text);
});

test('S3-U4: legacy text a PIF cannot print is flagged at its field, blocks final generation, and clears once corrected', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await register(page, 'E2E Legacy Text');
  const recordId = await setUpRecord(page);

  // Step 4: a GMP document uploaded normally.
  await page.goto(`/dashboard/pifs/${recordId}/4`);
  const gmp = page.getByTestId('documents-gmp');
  await gmp
    .getByLabel('Upload: file')
    .setInputFiles({ name: 'gmp.pdf', mimeType: 'application/pdf', buffer: pdf('gmp') });
  await gmp.getByRole('button', { name: 'Upload', exact: true }).click();
  await expect(gmp.getByTestId('document-status')).toHaveText(/^Available/, { timeout: 60_000 });

  // Values saved before the D44 check existed (written directly, as legacy data would be).
  const legacySite = 'Kyoto 京都 workshop';
  await db.query(
    `update pif_sections set data = data || jsonb_build_object('manufacturing_site', $2::text)
      where pif_record_id = $1 and step = 4`,
    [recordId, legacySite],
  );
  await db.query(`update pif_documents set source_name = 'Lab 字' where pif_record_id = $1 and kind = 'gmp'`, [
    recordId,
  ]);

  // The record still opens; the field shows what is wrong, with its value kept exactly.
  await page.goto(`/dashboard/pifs/${recordId}/4`);
  const step4 = page.getByTestId('step-form-4');
  const site = step4.getByLabel('Manufacturing site');
  await expect(site).toHaveValue(legacySite);
  await expect(site).toHaveAttribute('aria-invalid', 'true');
  await expect(step4.getByTestId('field-error-manufacturing_site')).toHaveText(
    'Manufacturing site: contains characters that cannot be printed in a PIF: “京” (U+4EAC), “都” (U+90FD). Version 1 supports Latin, Greek and Cyrillic text. Please correct it before generating the final PIF.',
  );
  const docIssue = page.getByTestId('documents-gmp').getByTestId('document-text-issues');
  await expect(docIssue).toContainText('Source name of gmp.pdf: contains a character');

  // Step 7 lists both, with where to correct them; generation is blocked (and D37 stays off).
  await page.goto(`/dashboard/pifs/${recordId}/7`);
  const issues = page.getByTestId('generation-text-issues');
  await expect(issues.getByTestId('generation-text-issue')).toHaveCount(2);
  await expect(issues).toContainText('The final PIF cannot be generated until these fields are corrected.');
  await expect(issues.getByRole('link', { name: 'Correct it in Step 4, Manufacturing' })).toHaveAttribute(
    'href',
    `/dashboard/pifs/${recordId}/4`,
  );
  await expect(page.getByTestId('generation-unavailable')).toBeVisible();

  // Correct the source details and the field; nothing else changes.
  await page.goto(`/dashboard/pifs/${recordId}/4`);
  const docs = page.getByTestId('documents-gmp');
  await docs.getByLabel('Source name', { exact: true }).fill('Lab Kyoto');
  await docs.getByRole('button', { name: 'Correct source details' }).click();
  // Once saved, the page refreshes and the notice (with its form) is gone.
  await expect(docs.getByTestId('document-text-issues')).toHaveCount(0);
  const form4 = page.getByTestId('step-form-4');
  await form4.getByLabel('Manufacturing site').fill('Kyoto workshop');
  await expect(form4.getByTestId('field-error-manufacturing_site')).toHaveCount(0);
  await saved(page, 4);

  await page.goto(`/dashboard/pifs/${recordId}/7`);
  await expect(page.getByTestId('generation-unavailable')).toBeVisible();
  await expect(page.getByTestId('generation-text-issues')).toHaveCount(0);
  const { rows } = await db.query(
    `select (select data->>'manufacturing_site' from pif_sections where pif_record_id = $1 and step = 4) as site,
            (select source_name from pif_documents where pif_record_id = $1 and kind = 'gmp') as source`,
    [recordId],
  );
  expect(rows[0]).toEqual({ site: 'Kyoto workshop', source: 'Lab Kyoto' });
});

test('D87: with uploads switched off the page says so; an upload begun before is refused; files stay available', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await register(page, 'E2E Upload Switch');
  const recordId = await setUpRecord(page);
  await page.goto(`/dashboard/pifs/${recordId}/4`);
  const gmp = page.getByTestId('documents-gmp');
  const choose = async (name: string) => {
    await gmp.getByLabel('Upload: file').setInputFiles({ name, mimeType: 'application/pdf', buffer: pdf(name) });
    await gmp.getByRole('button', { name: 'Upload', exact: true }).click();
  };
  const text = 'Uploading files is switched off at the moment. Files already in PIF Studio are not affected.';
  await choose('gmp.pdf');
  await expect(gmp.getByTestId('document-status')).toHaveText(/^Available/, { timeout: 60_000 });
  await expect(page.getByTestId('uploads-off')).toHaveCount(0);
  try {
    await db.query(`update app.feature_flags set enabled = false where key = 'uploads'`);
    // The page was opened before the switch: the server refuses.
    await choose('late.pdf');
    await expect(gmp.getByRole('alert')).toHaveText(text);
    await page.reload();
    await expect(page.getByTestId('uploads-off')).toHaveText(text);
    await expect(gmp.getByLabel('Upload: file')).toHaveCount(0);
    await expect(gmp.getByTestId('document')).toHaveCount(1);
    await expect(gmp.getByRole('button', { name: 'Download original' })).toBeVisible();
    // A file the scanner could not read in full (the scan itself: integration/storage/storage.test.ts).
    await db.query(
      `insert into pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path, original_filename,
         mime_type, size_bytes, uploaded_by, source_type, status, scan_result)
       select organisation_id, pif_record_id, kind, 'quarantine', organisation_id || '/' || gen_random_uuid() || '/original',
         'locked.pdf', mime_type, 10, uploaded_by, source_type, 'rejected', '{"verdict":"rejected","reason":"unscannable"}'
         from pif_documents where pif_record_id = $1 and kind = 'gmp'`,
      [recordId],
    );
    await page.reload();
    await expect(gmp).toContainText('locked with a password. Upload a version that opens without a password.');
  } finally {
    await db.query(`update app.feature_flags set enabled = true where key = 'uploads'`);
  }
  await page.reload();
  await expect(gmp.getByLabel('Upload: file').first()).toBeVisible();
});
