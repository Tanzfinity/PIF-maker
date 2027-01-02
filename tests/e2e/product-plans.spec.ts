/**
 * The plan and billing page where the plans by number of products are on sale. CI has no Stripe configuration, so nothing
 * can be bought; a subscription and its payment are stored through the function the verified webhook uses. Buying and
 * changing against real Stripe test mode: scripts/stripe-plans-check.mts.
 */
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { Pool } from 'pg';
import { submitRegistrationAndConfirm } from './support/auth';

const db = new Pool({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres', max: 2 });
const limits = (on: boolean) =>
  db.query(`update app.feature_flags set enabled = $1 where key = 'product_limits'`, [on]);
test.beforeAll(() => limits(true));
test.afterAll(async () => {
  await limits(false);
  await db.query(`delete from app.plan_payments; delete from app.plan_subscriptions;
    delete from app.organisation_plans where source = 'subscription'; update app.plan_prices set stripe_price_id = null`);
  await db.end();
});

test('plan page: prices, period, present plan, planned change and payments', async ({ page }) => {
  const email = `e2e-${randomUUID()}@example.test`;
  await page.goto('/register');
  await page.getByRole('textbox', { name: 'Business name' }).fill('E2E Plans Ltd');
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page
    .getByLabel(/Password/)
    .and(page.locator(':visible'))
    .fill('correct horse battery staple');
  await submitRegistrationAndConfirm(page, email);
  const org = (
    await db.query(
      `select m.organisation_id from auth.users u join organisation_members m on m.user_id = u.id where u.email = $1`,
      [email],
    )
  ).rows[0].organisation_id as string;

  await page.goto('/dashboard/credits');
  await expect(page.getByTestId('billing-unavailable')).toBeVisible();
  await expect(page.getByTestId('plan-maker')).toContainText('£7.00 a month');
  await expect(page.getByTestId('plan-maker')).toContainText('Up to 30 products');
  await expect(page.getByTestId('plan-free')).toContainText('Your plan');
  await expect(page.getByText('credit', { exact: false }).and(page.locator('main *'))).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^(Choose|Change to)/ })).toHaveCount(0);
  await page.getByRole('link', { name: /Pay yearly/ }).click();
  await expect(page.getByTestId('plan-brand')).toContainText('£290.00 a year');

  // The address alone changes nothing.
  await page.goto('/dashboard/credits?checkout=success&changed=now&plan=brand&period=year');
  await expect(page.getByTestId('plan-free')).toContainText('Your plan');

  // What the verified webhook stores.
  for (const [p, amount] of [
    ['studio', 1500],
    ['maker', 700],
  ] as const)
    await db.query(`select public.link_plan_price($1, 'month', $2, $3)`, [p, `price_e2e${p}`, amount]);
  const sub = `sub_${randomUUID().replaceAll('-', '')}`;
  await db.query(
    `select public.sync_plan_subscription($1, $2, 'price_e2estudio', 'active', now() + interval '20 days', null, 'price_e2emaker', now() + interval '20 days', null, false, now())`,
    [org, sub],
  );
  await db.query(
    `select public.record_plan_payment($1, $2, $3, 'price_e2estudio', 1500, 'GBP', 'pi_e2e', '{}', false, now())`,
    [org, `in_${randomUUID()}`, sub],
  );
  await page.goto('/dashboard/credits');
  await expect(page.getByTestId('subscription-state')).toContainText('Studio, monthly: £15.00 a month');
  await expect(page.getByTestId('subscription-state')).toContainText('Changes to Maker, monthly on');
  await expect(page.getByTestId('places-note')).toContainText('0 of 70 products used');
  await expect(page.getByTestId('plan-studio')).toContainText('Your plan');
  await expect(page.getByTestId('plan-payments').getByRole('row').nth(1)).toContainText('£15.00');
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
});
