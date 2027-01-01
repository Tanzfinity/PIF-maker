/**
 * Milestone 4: the Credits and Subscription page. CI has no Stripe configuration, so buying is
 * unavailable; a pack payment and its refund are applied through the same SQL functions the
 * verified webhook uses, and the page must show them from the server (never from the browser).
 */
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { submitRegistrationAndConfirm } from './support/auth';

const db = new Pool({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres', max: 2 });
test.afterAll(() => db.end());

async function register(page: Page, business: string) {
  const email = `e2e-${randomUUID()}@example.test`;
  await page.goto('/register');
  await page.getByRole('textbox', { name: 'Business name' }).fill(business);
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

test('credits page: no buying without Stripe; purchases, dispute holds and refunds shown from the server', async ({
  page,
}) => {
  const orgId = await register(page, 'E2E Billing Ltd');
  await page.goto('/dashboard/credits');
  await expect(page.getByTestId('billing-unavailable')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Buy' })).toHaveCount(0);
  await expect(page.getByText('No payments yet.')).toBeVisible();
  await expect(page.getByTestId('purchased')).toHaveText('0');

  // A success URL grants nothing by itself.
  await page.goto('/dashboard/credits?checkout=success');
  await expect(page.getByTestId('purchased')).toHaveText('0');

  // The verified-webhook path: a paid 5-credit pack.
  const pi = `pi_${randomUUID().replaceAll('-', '')}`;
  await db.query(`select public.grant_purchased_credits($1, 'credits_5', $2, $3)`, [
    orgId,
    `cs_test_${randomUUID().replaceAll('-', '')}`,
    JSON.stringify({ amount_total_minor: 645, amount_subtotal_minor: 645, currency: 'GBP', payment_intent: pi }),
  ]);
  await page.goto('/dashboard/credits');
  await expect(page.getByTestId('purchased')).toHaveText('5');
  const payments = page.getByTestId('payments');
  await expect(payments.getByRole('row').nth(1)).toContainText('5 PIF credits');
  await expect(payments.getByRole('row').nth(1)).toContainText('£6.45');
  await expect(payments.getByRole('row').nth(1)).toContainText('Paid');
  await expect(page.getByTestId('ledger')).toContainText('Credits purchased');

  // D8: an open dispute puts the pack's unused credits on hold; winning it releases them.
  const dispute = `dp_${randomUUID().replaceAll('-', '')}`;
  await db.query(`select public.record_dispute($1, null, $2, 'needs_response')`, [pi, dispute]);
  await page.reload();
  await expect(page.getByTestId('purchased')).toHaveText('0');
  await expect(page.getByTestId('credits-on-hold')).toContainText('5 credits are on hold');
  await expect(payments.getByRole('row').nth(1)).toContainText('Disputed');
  await expect(page.getByTestId('ledger')).toContainText('Credits on hold (payment dispute)');
  await db.query(`select public.record_dispute($1, null, $2, 'won')`, [pi, dispute]);
  await page.reload();
  await expect(page.getByTestId('purchased')).toHaveText('5');
  await expect(page.getByTestId('credits-on-hold')).toHaveCount(0);
  await expect(page.getByTestId('ledger')).toContainText('Credits released from hold');

  // A full refund removes the unused credits.
  await db.query(`select public.record_charge_refund($1, null, 645, 'E2E refund')`, [pi]);
  await page.reload();
  await expect(page.getByTestId('purchased')).toHaveText('0');
  await expect(payments.getByRole('row').nth(1)).toContainText('Refunded');
  await expect(page.getByTestId('ledger')).toContainText('Credits removed after a refund');
});

test('the Stripe webhook route refuses requests when payments are not configured', async ({ request }) => {
  const res = await request.post('/api/stripe/webhook', { data: '{}', headers: { 'stripe-signature': 't=1,v1=x' } });
  expect(res.status()).toBe(503);
});

test('credits page: a product that is not sellable is not shown for purchase (Stage 7.3a)', async ({ page }) => {
  await register(page, 'E2E Catalogue Ltd');
  await page.goto('/dashboard/credits');
  await expect(page.getByTestId('plan-plan_business')).toContainText('£14.00 a month');
  await expect(page.getByTestId('pack-credits_25')).toContainText('25 PIF credits');
  // Retire two products from sale (they stay active, i.e. recognised). The display filter is not a
  // control: checkout and record_checkout_session refuse them independently.
  await db.query(`update public.credit_products set sellable = false where key in ('plan_business', 'credits_25')`);
  try {
    await page.goto('/dashboard/credits');
    await expect(page.getByTestId('plan-plan_professional')).toContainText('£10.00 a month');
    await expect(page.getByTestId('plan-plan_business')).toHaveCount(0);
    await expect(page.getByText('£14.00')).toHaveCount(0);
    await expect(page.getByTestId('pack-credits_10')).toContainText('10 PIF credits');
    await expect(page.getByTestId('pack-credits_25')).toHaveCount(0);
    await expect(page.getByText('£32.25')).toHaveCount(0);
  } finally {
    await db.query(`update public.credit_products set sellable = true where key in ('plan_business', 'credits_25')`);
  }
  await page.goto('/dashboard/credits');
  await expect(page.getByTestId('plan-plan_business')).toContainText('£14.00 a month');
  await expect(page.getByTestId('pack-credits_25')).toContainText('25 PIF credits');
});

test('credits page: Free and the four monthly tiers from the catalogue; no legacy or annual plan (Stage 7.3b)', async ({
  page,
}) => {
  await register(page, 'E2E Tiers Ltd');
  await page.goto('/dashboard/credits');
  await expect(page.getByTestId('plan-free')).toContainText('£0.00');
  await expect(page.getByTestId('plan-free')).toContainText('No credits are included.');
  // D83: no promise of signup credits to an organisation that holds none.
  await expect(page.getByText(/signup credits/i)).toHaveCount(0);
  for (const [key, name, price, credits] of [
    ['plan_starter', 'Starter', '£5.00 a month', '5 PIF credits every month'],
    ['plan_basic', 'Basic', '£7.00 a month', '10 PIF credits every month'],
    ['plan_professional', 'Professional', '£10.00 a month', '20 PIF credits every month'],
    ['plan_business', 'Business', '£14.00 a month', '40 PIF credits every month'],
  ]) {
    await expect(page.getByTestId(`plan-${key}`)).toContainText(name);
    await expect(page.getByTestId(`plan-${key}`)).toContainText(price);
    await expect(page.getByTestId(`plan-${key}`)).toContainText(credits);
  }
  await expect(page.getByText('Every plan has the same features.')).toBeVisible();
  await expect(page.getByTestId('plan-plan_monthly')).toHaveCount(0);
  await expect(page.getByTestId('plan-plan_annual')).toHaveCount(0);
  await expect(page.getByText(/£2\.00|£18\.00|a year/)).toHaveCount(0);
  // CI has no Stripe configuration: nothing can be bought from this page there.
  await expect(page.getByTestId('buy-plan_starter')).toHaveCount(0);
});
