/**
 * Accessibility baseline (Batch 2): axe-core with the WCAG 2.0/2.1 A and AA rule tags on the public,
 * authentication and main dashboard pages, plus keyboard checks for the skip link and the mobile
 * navigation. Runs in the existing E2E job against the local Supabase stack (registration uses
 * the Mailpit helper, as the other specs do).
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { registerAccount } from './support/auth';

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

async function expectNoViolations(page: Page, path: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  const summary = violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  expect(summary, `axe violations on ${path}`).toEqual([]);
}

const PUBLIC = [
  '/',
  '/how-it-works',
  '/features',
  '/pricing',
  '/uk-cosmetics-pif',
  '/eu-cosmetics-pif',
  '/faq',
  '/about',
  '/contact',
  '/terms',
  '/privacy',
  '/cookies',
  '/regulatory-disclaimer',
  '/sign-in',
  '/register',
  '/forgot-password',
  '/no-such-page',
];

test.describe('public and authentication pages', () => {
  for (const path of PUBLIC) {
    test(`axe: ${path}`, async ({ page }) => {
      await page.goto(path);
      await expectNoViolations(page, path);
    });
  }

  test('the skip link is the first stop and moves focus to the main content', async ({ page }) => {
    await page.goto('/pricing');
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to main content' });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#main-content$/);
  });

  test('legal placeholders are marked as drafts and are not indexed', async ({ page }) => {
    for (const path of ['/terms', '/privacy', '/cookies', '/regulatory-disclaimer']) {
      await page.goto(path);
      await expect(page.getByText('Draft — not published, awaiting legal review')).toBeVisible();
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
    }
  });

  test('the pricing page shows the monthly tiers and packs, and no legacy plan', async ({ page }) => {
    await page.goto('/pricing');
    const plans = page.getByTestId('pricing-plans');
    for (const text of ['£5.00', '£7.00', '£10.00', '£14.00']) await expect(plans).toContainText(text);
    const packs = page.getByTestId('pricing-packs');
    for (const text of ['£1.29', '£6.45', '£12.90', '£32.25']) await expect(packs).toContainText(text);
    await expect(page.getByText('£2.00')).toHaveCount(0);
    await expect(page.getByText('£18.00')).toHaveCount(0);
  });
});

test.describe('signed-in pages', () => {
  test('dashboard pages pass axe and the mobile navigation works by keyboard', async ({ page }) => {
    const email = `e2e-a11y-${Date.now()}@example.com`;
    await registerAccount(page, { email, password: 'correct horse battery staple', business: 'E2E Accessible' });

    for (const path of [
      '/dashboard',
      '/dashboard/pifs',
      '/dashboard/pifs/new',
      '/dashboard/products',
      '/dashboard/documents',
      '/dashboard/history',
      '/dashboard/business',
      '/dashboard/members',
      '/dashboard/credits',
      '/dashboard/settings',
      '/dashboard/settings/account',
    ]) {
      await page.goto(path);
      await expect(page.locator('h1')).toHaveCount(1);
      await expectNoViolations(page, path);
    }

    // The current section is marked for assistive technology.
    await page.goto('/dashboard/members');
    await expect(
      page.getByRole('navigation', { name: 'Dashboard' }).getByRole('link', { name: 'Users', exact: true }),
    ).toHaveAttribute('aria-current', 'page');

    // Small screen: one menu button opens the navigation as a modal drawer.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/dashboard');
    const menu = page.getByRole('button', { name: 'Menu' });
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await expect(
      page.getByRole('navigation', { name: 'Dashboard' }).getByRole('link', { name: 'Products', exact: true }),
    ).toBeHidden();
    // Keyboard only: the skip link first, then the menu button.
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(menu).toBeFocused();
    // A visible focus indicator on the focused control.
    expect(await menu.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe('none');
    await page.keyboard.press('Enter');
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    const drawer = page.getByRole('dialog', { name: 'Navigation' });
    await expect(drawer).toBeVisible();
    // Focus moves into the drawer and stays there.
    await expect(drawer.locator(':focus')).toHaveCount(1);
    for (let i = 0; i < 15; i++) {
      await page.keyboard.press('Tab');
      await expect(drawer.locator(':focus')).toHaveCount(1);
    }
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await expect(menu).toBeFocused();
    // No horizontal scrolling on a phone-sized screen.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // Navigating from the drawer closes it.
    await menu.click();
    await page
      .getByRole('navigation', { name: 'Dashboard' })
      .getByRole('link', { name: 'Products', exact: true })
      .click();
    await expect(page).toHaveURL(/\/dashboard\/products$/);
    await expect(page.getByRole('dialog', { name: 'Navigation' })).toHaveCount(0);
  });
});
