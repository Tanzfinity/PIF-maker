/**
 * ADR 0003, Amendment 1 to §3, in the browser: there is no AI route, link, control or consent form
 * for customers; a consent given before the amendment can be withdrawn; and a value accepted
 * before it is still in the record. Synthetic data only.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { submitRegistrationAndConfirm } from './support/auth';

const db = new Pool({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres', max: 2 });
test.afterAll(() => db.end());

async function register(page: Page) {
  const email = `e2e-ai-${randomUUID()}@example.test`;
  await page.goto('/register');
  await page.getByRole('textbox', { name: 'Business name' }).fill('E2E Earlier Consent');
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page
    .getByLabel(/Password/)
    .and(page.locator(':visible'))
    .fill('correct horse battery staple');
  await submitRegistrationAndConfirm(page, email);
  const { rows } = await db.query(
    `select m.organisation_id from auth.users u join organisation_members m on m.user_id = u.id where u.email = $1`,
    [email],
  );
  return rows[0].organisation_id as string;
}

test('no AI feature is reachable; earlier consent can be withdrawn; accepted values stay', async ({ page }) => {
  test.setTimeout(120_000);
  const orgId = await register(page);

  await page
    .getByRole('navigation', { name: 'Dashboard' })
    .getByRole('link', { name: 'Products', exact: true })
    .click();
  const np = page.getByTestId('new-product');
  await np.getByLabel('Product name').fill('Rose Face Cream');
  await np.getByLabel('Category').fill('Face cream');
  await np.getByRole('button', { name: 'Add product' }).click();
  await expect(page.getByRole('heading', { name: 'Rose Face Cream' })).toBeVisible();
  await page.getByTestId('new-pif').getByRole('button', { name: 'Start a PIF' }).click();
  await expect(page).toHaveURL(/\/dashboard\/pifs\/[0-9a-f-]{36}\/1$/);
  const recordId = /pifs\/([0-9a-f-]{36})\//.exec(page.url())![1];

  await page.goto(`/dashboard/pifs/${recordId}/3`);
  const spec = page.getByTestId('documents-supplier_spec');
  await spec.getByLabel('Upload: file').setInputFiles({
    name: 'supplier-spec.pdf',
    mimeType: 'application/pdf',
    buffer: await readFile('tests/fixtures/ai/supplier-spec.pdf'),
  });
  await spec.getByRole('button', { name: 'Upload', exact: true }).click();
  await expect(spec.getByTestId('document-status')).toHaveText(/^Available/, { timeout: 60_000 });

  // No AI control anywhere in the wizard, and the former assistant address does not exist.
  for (const step of [1, 2, 3, 4, 5, 6, 7]) {
    await page.goto(`/dashboard/pifs/${recordId}/${step}`);
    await expect(page.locator('main')).not.toContainText(/assistant|\bAI\b/i);
    await expect(page.locator('a[href*="assistant"]')).toHaveCount(0);
  }
  // Pages stream, so a not-found arrives as the not-found page rather than a 404 status (pif.spec.ts).
  await page.goto(`/dashboard/pifs/${recordId}/assistant`);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/supplier-spec|extract|suggestion/i);

  // Without an earlier consent, settings say nothing about AI and offer no way to agree.
  await page.goto('/dashboard/settings');
  await expect(page.locator('main')).not.toContainText(/assistant|\bAI\b/i);
  await expect(page.getByRole('button', { name: 'Agree' })).toHaveCount(0);

  // State from before the amendment: an active consent and an accepted value.
  await db.query(
    `insert into organisation_ai_consents (organisation_id, scope, disclosure_version, accepted_by)
     select $1, 'general_documents', 'ai-disclosure-v1-draft', user_id from organisation_members where organisation_id = $1`,
    [orgId],
  );
  await db.query(
    `update pif_sections set data = data || '{"manufacturer_name": "Example Manufacturing Ltd"}'
      where pif_record_id = $1 and step = 2`,
    [recordId],
  );
  await page.goto('/dashboard/settings');
  await expect(page.getByTestId('ai-consent-status')).toContainText('AI processing is not available');
  await expect(page.getByRole('button', { name: 'Agree' })).toHaveCount(0);
  await page.getByTestId('consent-general_documents').getByRole('button', { name: 'Withdraw' }).click();
  await expect(page.getByTestId('consent-general_documents')).toHaveCount(0);
  expect(
    (
      await db.query(
        `select count(*)::int as n from organisation_ai_consents where organisation_id = $1 and withdrawn_at is not null`,
        [orgId],
      )
    ).rows[0].n,
  ).toBe(1);
  await page.goto(`/dashboard/pifs/${recordId}/2`);
  await expect(page.getByTestId('step-form-2').getByLabel('Manufacturer', { exact: true })).toHaveValue(
    'Example Manufacturing Ltd',
  );

  // Uploading and using the product processed nothing with AI.
  const { rows } = await db.query(
    `select (select count(*)::int from document_extractions where organisation_id = $1) as extractions,
            (select count(*)::int from ai_suggestions where organisation_id = $1) as suggestions,
            (select count(*)::int from ai_usage_events where organisation_id = $1) as events`,
    [orgId],
  );
  expect(rows[0]).toEqual({ extractions: 0, suggestions: 0, events: 0 });
});

test('public pages advertise no AI feature', async ({ page }) => {
  for (const path of [
    '/',
    '/features',
    '/how-it-works',
    '/pricing',
    '/about',
    '/register',
    '/uk-cosmetics-pif',
    '/eu-cosmetics-pif',
  ]) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(200);
    await expect(page.locator('body'), path).not.toContainText(/\bAI\b|AI-assisted|AI-powered|assistant/i);
  }
  await page.goto('/faq');
  await page.getByText('Is my data sent to an AI service?').click();
  await expect(page.getByText('PIF Studio has no AI features at present.', { exact: false })).toBeVisible();
});
