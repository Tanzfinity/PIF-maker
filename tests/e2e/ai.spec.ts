/**
 * Milestone 3 assistant flow. Runs ONLY with the in-process mock provider and synthetic fixture
 * documents (tests/fixtures/ai): no data leaves the machine and no paid service is called.
 * CI writes .env.local with AI_EXTERNAL_PROCESSING_ENABLED=true and AI_PROVIDER=mock.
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
  await page.getByRole('textbox', { name: 'Business name' }).fill('E2E Assistant');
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

test('assistant: consent, source-backed suggestions, human confirmation, exclusion and withdrawal', async ({
  page,
}) => {
  test.setTimeout(180_000);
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

  // Upload a synthetic supplier specification in step 3; it is scanned before it is available.
  await page.goto(`/dashboard/pifs/${recordId}/3`);
  const spec = page.getByTestId('documents-supplier_spec');
  await spec.getByLabel('Upload: file').setInputFiles({
    name: 'supplier-spec.pdf',
    mimeType: 'application/pdf',
    buffer: await readFile('tests/fixtures/ai/supplier-spec.pdf'),
  });
  await spec.getByRole('button', { name: 'Upload', exact: true }).click();
  await expect(spec.getByTestId('document-status')).toHaveText(/^Available/, { timeout: 60_000 });

  // Without the organisation's agreement nothing is processed.
  await page.goto(`/dashboard/pifs/${recordId}/assistant`);
  const doc = page.getByTestId('ai-doc-supplier-spec.pdf');
  await expect(doc).toContainText('Assistant may read');
  await doc.getByRole('button', { name: 'Extract document information' }).click();
  await expect(page.getByText('Your organisation has not agreed to AI processing')).toBeVisible();
  expect(
    (await db.query(`select count(*)::int as n from ai_suggestions where organisation_id = $1`, [orgId])).rows[0].n,
  ).toBe(0);

  // An owner agrees for general documents only.
  await page.goto('/dashboard/settings');
  const general = page.getByTestId('consent-general_documents');
  await general.getByRole('checkbox').check();
  await general.getByRole('button', { name: 'Agree' }).click();
  await expect(general.getByText(/^Agreed /)).toBeVisible();
  await expect(page.getByTestId('consent-formulation_data').getByText('Not agreed')).toBeVisible();

  await page.goto(`/dashboard/pifs/${recordId}/assistant`);
  await page
    .getByTestId('ai-doc-supplier-spec.pdf')
    .getByRole('button', { name: 'Extract document information' })
    .click();
  await expect(page.getByText(/suggestions? ready for your review/)).toBeVisible();

  // Each suggestion shows its source document, page and quote.
  const manufacturer = page.getByTestId('suggestion').filter({ hasText: 'Manufacturer name' });
  await expect(manufacturer).toContainText('Source: supplier-spec.pdf, page 2');
  await expect(manufacturer).toContainText('Manufacturer: Example Manufacturing Ltd');

  // A value that differs from what the customer typed is never overwritten without confirmation.
  const name = page.getByTestId('suggestion').filter({ hasText: 'Product name' });
  await expect(name).toContainText('Your record currently says: Rose Face Cream');
  await name.getByRole('button', { name: 'Accept' }).click();
  await expect(name.getByText('This field already has a value.', { exact: false })).toBeVisible();

  // Accepting an empty field writes the confirmed value into the record.
  await manufacturer.getByRole('button', { name: 'Accept' }).click();
  await expect(page.getByTestId('accepted')).toContainText(
    'Manufacturer name: AI-assisted, confirmed by your organisation',
  );
  await page.goto(`/dashboard/pifs/${recordId}/2`);
  await expect(page.getByTestId('step-form-2').getByLabel('Manufacturer', { exact: true })).toHaveValue(
    'Example Manufacturing Ltd',
  );
  await page.goto(`/dashboard/pifs/${recordId}/1`);
  await expect(page.getByTestId('step-form-1').getByLabel('Product name')).toHaveValue('Rose Face Cream');

  // Excluding the document removes the assistant actions for it.
  await page.goto(`/dashboard/pifs/${recordId}/assistant`);
  const d2 = page.getByTestId('ai-doc-supplier-spec.pdf');
  await d2.getByRole('button', { name: 'Exclude from AI processing' }).click();
  await expect(d2).toContainText('Excluded from AI');
  await expect(d2.getByRole('button', { name: 'Extract document information' })).toHaveCount(0);
  await d2.getByRole('button', { name: 'Allow the assistant to read this document' }).click();
  await expect(d2).toContainText('Assistant may read');

  // Withdrawal takes effect at once.
  await page.goto('/dashboard/settings');
  await page.getByTestId('consent-general_documents').getByRole('button', { name: 'Withdraw' }).click();
  await expect(page.getByTestId('consent-general_documents').getByText('Not agreed')).toBeVisible();
  await page.goto(`/dashboard/pifs/${recordId}/assistant`);
  await page
    .getByTestId('ai-doc-supplier-spec.pdf')
    .getByRole('button', { name: 'Extract document information' })
    .click();
  await expect(page.getByText('Your organisation has not agreed to AI processing')).toBeVisible();

  // Usage is recorded without content; the mock provider is never an external service.
  const { rows } = await db.query(
    `select provider, outcome from ai_usage_events where organisation_id = $1 order by created_at`,
    [orgId],
  );
  expect(rows.map((r) => r.outcome)).toEqual(['refused_no_consent', 'ok', 'refused_no_consent']);
  expect(rows.every((r) => r.provider === 'mock' || r.provider === null)).toBe(true);
});
