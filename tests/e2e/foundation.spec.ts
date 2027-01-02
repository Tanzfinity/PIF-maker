import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { submitRegistrationAndConfirm } from './support/auth';

test('register, see an empty free account, sign out and sign back in', async ({ page }) => {
  const email = `e2e-${randomUUID()}@example.test`;
  const password = 'correct horse battery staple';

  await page.goto('/');
  await page.getByRole('link', { name: 'Create a free account' }).click();
  await page.getByRole('textbox', { name: 'Business name' }).fill('E2E Botanicals');
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page
    .getByLabel(/Password/)
    .and(page.locator(':visible'))
    .fill(password);
  await submitRegistrationAndConfirm(page, email);

  await expect(page.getByTestId('organisation-name')).toHaveText('E2E Botanicals');
  await expect(page.getByTestId('plan')).toHaveText('Free account');
  // The dashboard shows the plan and its use, and no credits.
  await expect(page.getByTestId('places-note')).toContainText('0 of 5 free PIFs used');
  await expect(page.getByTestId('places-note')).toContainText('0 of 5 free labels used');
  await expect(page.locator('main').getByText(/credits/i)).toHaveCount(0);
  await expect(page.getByTestId('next-step')).toContainText('Add a product');

  await page
    .getByRole('navigation', { name: 'Dashboard' })
    .getByRole('link', { name: 'Billing & Credits', exact: true })
    .click();
  await expect(page.getByText('£6.45')).toBeVisible();
  await expect(page.getByTestId('allowance')).toHaveText('0');
  await expect(page.getByTestId('purchased')).toHaveText('0');
  // Stage 7.3b (D61, D64-A): the monthly tiers are offered; the retired £2/£18 plans are not.
  await expect(page.getByTestId('plan-plan_starter')).toContainText('£5.00 a month');
  await expect(page.getByText(/£18\.00|a year/)).toHaveCount(0);

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/sign-in$/);

  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByLabel('Password').and(page.locator(':visible')).fill('wrong password!!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Incorrect email or password.')).toBeVisible();
  // A failed attempt keeps the e-mail address but never the password.
  await expect(page.getByRole('textbox', { name: 'Email' })).toHaveValue(email);
  await expect(page.getByLabel('Password').and(page.locator(':visible'))).toHaveValue('');

  await page.getByLabel('Password').and(page.locator(':visible')).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('organisation-name')).toHaveText('E2E Botanicals');
});

test('the dashboard requires a session', async ({ page }) => {
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/sign-in$/);
});

test('internal job routes reject unsigned requests', async ({ request }) => {
  expect((await request.post('/api/jobs/run', { data: {} })).status()).toBe(401);
  expect((await request.get('/api/cron/tick')).status()).toBe(401);
  expect((await request.get('/api/cron/tick', { headers: { authorization: 'Bearer nope' } })).status()).toBe(401);
});

test('security headers are set', async ({ request }) => {
  const res = await request.get('/');
  expect(res.headers()['x-frame-options']).toBe('DENY');
  expect(res.headers()['x-content-type-options']).toBe('nosniff');
  expect(res.headers()['x-powered-by']).toBeUndefined();
});
