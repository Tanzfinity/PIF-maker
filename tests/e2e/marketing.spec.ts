/**
 * Batch 2A: the draft marketing site. Checks the approved test-price notice, noindex on every
 * marketing route (and not on the authentication pages), the absence of any purchase path, the
 * free-account wording, layout at the four review widths, reduced motion, images and keyboard use.
 */
import { expect, test } from '@playwright/test';

const TEST_PRICE_NOTICE =
  'Test prices. These prices are for this preview and are not final. Subscriptions and credit packs cannot be bought yet.';

const MARKETING = [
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
];

const WIDTHS = [390, 768, 1280, 1440];

test('every marketing route is noindex, and the authentication pages are not affected', async ({ page }) => {
  for (const path of MARKETING) {
    await page.goto(path);
    await expect(page.locator('meta[name="robots"]'), path).toHaveAttribute('content', /noindex/);
  }
  for (const path of ['/sign-in', '/register']) {
    await page.goto(path);
    await expect(page.locator('meta[name="robots"]'), path).toHaveCount(0);
  }
});

test('the approved test-price notice is shown wherever prices are listed', async ({ page }) => {
  for (const path of ['/', '/pricing']) {
    await page.goto(path);
    const notice = page.getByTestId('test-price-notice');
    await expect(notice).toHaveCount(1);
    await expect(notice).toHaveText(TEST_PRICE_NOTICE);
    await expect(page.getByTestId('pricing-plans')).toBeVisible();
  }
});

test('plan cards show the per-credit figures from the pricing configuration', async ({ page }) => {
  await page.goto('/pricing');
  const plans = page.getByTestId('pricing-plans');
  for (const [price, credits, perCredit] of [
    ['£5.00', '5', '£1.00'],
    ['£7.00', '10', '£0.70'],
    ['£10.00', '20', '£0.50'],
    ['£14.00', '40', '£0.35'],
  ]) {
    const card = plans.getByRole('listitem').filter({ hasText: price });
    await expect(card).toHaveCount(1);
    await expect(card).toContainText(`${credits}PIF credits each month`);
    await expect(card).toContainText(`${perCredit} per included credit`);
  }
});

test('no marketing page offers a way to buy', async ({ page }) => {
  for (const path of MARKETING) {
    await page.goto(path);
    const hrefs = await page.locator('a[href]').evaluateAll((as) => as.map((a) => a.getAttribute('href') ?? ''));
    expect(
      hrefs.filter((h) => /checkout|stripe|\/api\/|credits/i.test(h)),
      path,
    ).toEqual([]);
    await expect(page.getByRole('button', { name: /buy|subscribe|checkout|purchase/i }), path).toHaveCount(0);
    await expect(page.getByRole('link', { name: /buy|subscribe|checkout|purchase/i }), path).toHaveCount(0);
  }
});

test('the free account is described without purchases, signup credits or final generation', async ({ page }) => {
  await page.goto('/pricing');
  const free = page.getByTestId('pricing-free');
  await expect(free).toContainText('No monthly credits are included.');
  const text = (await free.innerText()).toLowerCase();
  for (const word of ['buy', 'purchase', 'credit pack', 'signup', 'sign-up', 'generate', 'final pdf']) {
    expect(text, word).not.toContain(word);
  }
});

for (const width of WIDTHS) {
  test(`no horizontal overflow at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    for (const path of MARKETING) {
      await page.goto(path);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${path} at ${width}px`).toBeLessThanOrEqual(0);
    }
  });
}

test('with reduced motion, nothing animates and all content is shown', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const animated = await page
    .locator('.motion-rise, .motion-unveil, .motion-scroll')
    .evaluateAll(
      (els) =>
        els.filter((el) => getComputedStyle(el).animationName !== 'none' || getComputedStyle(el).opacity !== '1')
          .length,
    );
  expect(animated).toBe(0);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});

test('images have alternative text, example screens are labelled, and below-the-fold images load lazily', async ({
  page,
}) => {
  await page.goto('/');
  const images = page.locator('main img');
  const count = await images.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    const alt = await images.nth(i).getAttribute('alt');
    expect(alt?.trim().length, `image ${i}`).toBeGreaterThan(0);
  }
  const screens = page.locator('main figure');
  await expect(screens.first()).toContainText('Example data');
  expect(await page.locator('main figure').count()).toBe(await page.getByText('Example data', { exact: true }).count());
  const lazy = await page.locator('main figure img').evaluateAll((els) => els.map((e) => e.getAttribute('loading')));
  expect(lazy.every((l) => l === 'lazy')).toBe(true);
});

test('the FAQ preview and the small-screen menu work by keyboard', async ({ page }) => {
  await page.goto('/');
  const summary = page.locator('main summary').first();
  await summary.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('main details').first()).toHaveAttribute('open', '');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const menu = page.locator('header summary');
  await menu.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('navigation', { name: 'Main (small screens)' })).toBeVisible();
});

test('the approved logo is used in the header and footer, and the browser icons are linked', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('header').first().getByRole('img', { name: 'PIF Studio' })).toHaveAttribute(
    'src',
    '/brand/pif-studio-logo-compact.svg',
  );
  await expect(page.locator('footer').getByRole('img', { name: /^PIF Studio/ })).toHaveAttribute(
    'src',
    '/brand/pif-studio-logo-horizontal-reverse.svg',
  );
  expect(await page.locator('link[rel="icon"]').count()).toBeGreaterThan(0);
  expect(await page.locator('link[rel="apple-touch-icon"]').count()).toBe(1);
  // Photographs are transparent cut-outs, never inside a framed panel.
  for (const img of await page.locator('main img[src*="cutout"]').all()) {
    await expect(img).toHaveAttribute('alt', /.+/);
  }
  expect(await page.locator('main img[src*="cutout"]').count()).toBe(2);
});
