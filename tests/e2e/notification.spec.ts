/**
 * Market-specific notification references in the wizard (owner review of Milestone 5, item A):
 * Great Britain uses SCPN, Northern Ireland and the EU use CPNP. A reference is shown under a
 * system only after the customer confirms it; the other market's system is refused by the server;
 * a reference stored before the rule is flagged for confirmation, never relabelled.
 * Fictional references only.
 */
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { submitRegistrationAndConfirm } from './support/auth';

const db = new Pool({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres', max: 2 });
test.afterAll(() => db.end());

const PASSWORD = 'correct horse battery staple';
const SYSTEM = { GB: 'SCPN', NI: 'CPNP', EU: 'CPNP' } as const;
const PLACE = { GB: 'Great Britain', NI: 'Northern Ireland', EU: 'the European Union' } as const;

async function register(page: Page) {
  const email = `e2e-${randomUUID()}@example.test`;
  await page.goto('/register');
  await page.getByRole('textbox', { name: 'Business name' }).fill('E2E Notify');
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page
    .getByLabel(/Password/)
    .and(page.locator(':visible'))
    .fill(PASSWORD);
  await submitRegistrationAndConfirm(page, email);
}

async function saved(page: Page) {
  await expect(page.getByTestId('step-form-2').getByTestId('autosave-status')).toContainText('All changes saved', {
    timeout: 15_000,
  });
}

async function step2Data(recordId: string) {
  const { rows } = await db.query(`select data from pif_sections where pif_record_id = $1 and step = 2`, [recordId]);
  return rows[0].data as Record<string, string>;
}

test('notification references follow the market of each PIF', async ({ page }) => {
  test.setTimeout(180_000);
  await register(page);
  await page
    .getByRole('navigation', { name: 'Dashboard' })
    .getByRole('link', { name: 'Products', exact: true })
    .click();
  const np = page.getByTestId('new-product');
  await np.getByLabel('Product name').fill('Notify Balm');
  await np.getByRole('button', { name: 'Add product' }).click();
  await expect(page.getByRole('heading', { name: 'Notify Balm' })).toBeVisible();
  const productUrl = page.url();

  const records: Partial<Record<keyof typeof SYSTEM, string>> = {};
  for (const market of ['GB', 'NI', 'EU'] as const) {
    await page.goto(productUrl);
    const form = page.getByTestId('new-pif');
    await form.getByLabel('Market').selectOption(market);
    await form.getByRole('button', { name: 'Start a PIF' }).click();
    await expect(page).toHaveURL(/\/dashboard\/pifs\/[0-9a-f-]{36}\/1$/);
    const recordId = /pifs\/([0-9a-f-]{36})\//.exec(page.url())![1];
    records[market] = recordId;

    await page.goto(`/dashboard/pifs/${recordId}/2`);
    const s2 = page.getByTestId('step-form-2');
    const sys = SYSTEM[market];
    const other = sys === 'SCPN' ? 'CPNP' : 'SCPN';
    const field = s2.getByLabel(`${sys} notification reference (if notified)`);
    await expect(field).toBeVisible();
    await expect(s2.getByLabel(`${other} notification reference (if notified)`)).toHaveCount(0);

    // The other market's system is refused by the server, and nothing is saved.
    await field.fill(`${other}-FICTIONAL-1`);
    await field.blur();
    await expect(s2.getByText(/does not match the market of this PIF/)).toBeVisible({ timeout: 15_000 });
    expect((await step2Data(recordId)).notification_reference).toBeUndefined();

    // A reference for this market, explicitly confirmed.
    await page.reload();
    const ref = `${sys}-FICTIONAL-${market}`;
    await page.getByTestId('step-form-2').getByLabel(`${sys} notification reference (if notified)`).fill(ref);
    await page.getByTestId('step-form-2').getByLabel(`${sys} notification reference (if notified)`).blur();
    await saved(page);
    await page
      .getByTestId('step-form-2')
      .getByLabel(`This is my ${sys} reference for this product in ${PLACE[market]}.`)
      .check();
    await saved(page);
    expect(await step2Data(recordId)).toMatchObject({ notification_reference: ref, notification_system: sys });

    await page.goto(`/dashboard/pifs/${recordId}/preview`);
    await expect(page.getByText(`${sys} notification reference`, { exact: true })).toBeVisible();
    await expect(page.getByText(`${other} notification reference`)).toHaveCount(0);
  }

  // A reference stored before the rule (written directly, as it was) is flagged, not relabelled.
  const eu = records.EU!;
  const c = await db.connect();
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    await c.query(`update pif_sections set data = $2 where pif_record_id = $1 and step = 2`, [
      eu,
      JSON.stringify({ notification_reference: '7654321' }),
    ]);
    await c.query('commit');
  } finally {
    c.release();
  }
  await page.goto(`/dashboard/pifs/${eu}/2`);
  await expect(page.getByTestId('notification-flag')).toContainText(
    'Confirm that the notification reference entered is your CPNP reference for the European Union.',
  );
  await page.goto(`/dashboard/pifs/${eu}/preview`);
  await expect(page.getByText('Notification reference (not confirmed for this market)')).toBeVisible();
  expect(await step2Data(eu)).toEqual({ notification_reference: '7654321' });

  await page.goto(`/dashboard/pifs/${eu}/2`);
  await page
    .getByTestId('step-form-2')
    .getByLabel('This is my CPNP reference for this product in the European Union.')
    .check();
  await saved(page);
  await page.reload();
  await expect(page.getByTestId('notification-flag')).toHaveCount(0);
  expect(await step2Data(eu)).toMatchObject({ notification_reference: '7654321', notification_system: 'CPNP' });
});
