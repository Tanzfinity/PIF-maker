/** Label maker, stage 1: from a product to a downloaded label, with invented data. */
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { registerAccount } from './support/auth';

const db = new Pool({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres', max: 2 });
const limits = (on: boolean) =>
  db.query(`update app.feature_flags set enabled = $1 where key = 'product_limits'`, [on]);
test.afterAll(async () => {
  await limits(false);
  await db.end();
});

const PASSWORD = 'correct horse battery staple';

test('a label is made, filled in, checked, downloaded and deleted', async ({ page }, info) => {
  test.setTimeout(120_000);
  const email = `e2e-${randomUUID()}@example.test`;
  await registerAccount(page, { email, password: PASSWORD, business: 'Hedgerow Ltd' });
  const { rows } = await db.query(
    `select m.organisation_id as org from auth.users u join organisation_members m on m.user_id = u.id where u.email = $1`,
    [email],
  );
  const org = rows[0].org as string;
  const product = (
    await db.query(
      `insert into products (organisation_id, name, brand) values ($1, 'Calendula Day Cream', 'Hedgerow & Thyme') returning id`,
      [org],
    )
  ).rows[0].id as string;
  const formula = (
    await db.query(
      `insert into product_formulations (organisation_id, product_id, version_no) values ($1, $2, 1) returning id`,
      [org, product],
    )
  ).rows[0].id as string;
  await db.query(
    `insert into ingredients (organisation_id, formulation_id, position, inci_name, concentration_value)
     select $1, $2, n, i, v from (values (0, 'Glycerin', 5), (1, 'Aqua', 90.0), (2, 'Fragrance', 0.5)) t(n, i, v)`,
    [org, formula],
  );
  await db.query(
    `insert into responsible_persons (organisation_id, name, address, country) values ($1, 'Hedgerow Ltd (fictional)', '1 Example Street, Exampleton EX1 2AB', 'GB')`,
    [org],
  );

  await page.goto(`/dashboard/products/${product}`);
  await page.getByTestId('new-label').getByLabel('Label name').fill('50 ml jar');
  await page.getByTestId('new-label').getByRole('button', { name: 'Make a label' }).click();
  await expect(page.getByRole('heading', { level: 1, name: '50 ml jar' })).toBeVisible();

  // The formula and the only Responsible Person are already chosen.
  const preview = page.getByTestId('label-preview');
  await expect(preview).toContainText('Ingredients: Aqua, Glycerin, Parfum');
  await expect(preview).toContainText('Exampleton EX1 2AB');
  await expect(preview).toContainText('DRAFT');
  const checks = page.getByTestId('label-checks');
  await expect(checks).toContainText('7 items still to do');

  const form = page.getByTestId('label-form');
  const choose = (name: string, value: string) => form.locator(`select[name=${name}]`).selectOption(value);
  await form.getByLabel('What the product is for').fill('Face moisturiser');
  await form.locator('[name=content_value]').fill('50');
  await choose('content_unit', 'ml');
  await form.getByLabel('Fragrance allergens to list').fill('Linalool, Limonene');
  await form.getByLabel('I have checked the allergens, and this list is complete').check();
  await form.locator('[name=directions]').fill('Smooth over clean skin.');
  await form.locator('[name=warnings]').fill('For external use only.');
  await form.getByLabel('I have compared the warnings and directions with my CPSR').check();
  await expect(form.locator('[name=opened_months]')).toBeHidden();
  await choose('durability', 'opened');
  await form.locator('[name=opened_months]').fill('12');
  await choose('origin', 'uk');
  await choose('batch', 'space');
  await form.getByRole('button', { name: 'Save and update preview' }).click();

  await expect(form.getByText('Label saved.')).toBeVisible();
  await expect(checks).toContainText('Nothing is missing from this checklist.');
  await expect(preview).toContainText('DRAFT');
  const finish = page.getByTestId('label-finish');
  await expect(finish.getByRole('button', { name: 'Finish label' })).toBeVisible();
  // The switch product_limits is off: nothing is said about a limit.
  await expect(finish).not.toContainText('free labels');
  await expect(preview).toContainText('Parfum, Linalool, Limonene');
  await expect(preview).toContainText('50 ml');
  // The form shows what was saved, also in lists and boxes.
  await expect(form.locator('[name=content_unit]')).toHaveValue('ml');
  await expect(form.locator('[name=durability]')).toHaveValue('opened');
  await expect(form.getByLabel('I have compared the warnings and directions with my CPSR')).toBeChecked();
  const fitted = Number(await preview.getAttribute('data-size'));
  expect(fitted).toBeGreaterThanOrEqual(5);

  // The pale DRAFT across the preview is a watermark; the page says the same in normal text.
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .exclude('.draft')
    .analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  await info.attach('label', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
  if (process.env.LABEL_SHOT) await page.screenshot({ fullPage: true, path: `${process.env.LABEL_SHOT}/page.png` });
  // On a phone nothing may be wider than the screen.
  await page.setViewportSize({ width: 375, height: 812 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
    .toBeLessThanOrEqual(0);
  if (process.env.LABEL_SHOT) await page.screenshot({ fullPage: true, path: `${process.env.LABEL_SHOT}/phone.png` });
  await page.setViewportSize({ width: 1280, height: 720 });

  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download PDF' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('Calendula Day Cream - 50 ml jar.pdf');
  expect((await readFile(await file.path())).subarray(0, 5).toString()).toBe('%PDF-');

  await finish.getByLabel('I have checked the saved label in the preview, and I want to finish it').check();
  await finish.getByRole('button', { name: 'Finish label' }).click();
  await expect(finish).toContainText('Finished on');
  await expect(preview).not.toContainText('DRAFT');

  // A new ingredient in the formula: both confirmations are asked for again.
  await db.query(
    `insert into ingredients (organisation_id, formulation_id, position, inci_name, concentration_value)
     values ($1, $2, 3, 'Lavandula Angustifolia Oil', 0.2)`,
    [org, formula],
  );
  await page.reload();
  await expect(checks).toContainText('2 items still to do');
  await expect(checks).toContainText('The formula has changed since you ticked this box.');
  await expect(preview).toContainText('DRAFT');
  await expect(finish).toContainText('Something changed after you finished this label');
  await expect(finish.getByRole('button')).toHaveCount(0);
  await form.getByLabel('I have checked the allergens, and this list is complete').check();
  await form.getByLabel('I have compared the warnings and directions with my CPSR').check();
  await form.getByRole('button', { name: 'Save and update preview' }).click();
  await expect(checks).toContainText('Nothing is missing from this checklist.');

  // A label that is too small: said on the page, and no PDF with cut-off text.
  await form.getByLabel('Width or diameter (mm)').fill('20');
  await form.getByLabel('Height (mm)').fill('15');
  await form.getByRole('button', { name: 'Save and update preview' }).click();
  await expect(page.getByTestId('label-too-small')).toBeVisible();
  await page.getByRole('link', { name: 'Download PDF' }).click();
  await expect(page.getByText('The text does not fit, so no PDF was made.')).toBeVisible();

  // A value that cannot be used is refused, and nothing typed is lost.
  await form.getByLabel('Width or diameter (mm)').fill('70');
  await form.getByLabel('Height (mm)').fill('50');
  await choose('origin', 'imported');
  await form.locator('[name=origin_country]').fill('EU');
  await form.getByRole('button', { name: 'Save and update preview' }).click();
  await expect(checks).toContainText('name the country, not “EU”');

  // Another organisation cannot open or download it.
  const url = page.url().split('?')[0];
  const other = await page.context().browser()!.newContext();
  const stranger = await other.newPage();
  await registerAccount(stranger, {
    email: `e2e-${randomUUID()}@example.test`,
    password: PASSWORD,
    business: 'Other Ltd',
  });
  await stranger.goto(url);
  await expect(stranger.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await expect(stranger.getByText('Calendula')).toHaveCount(0);
  expect((await stranger.request.get(`${url}/pdf`)).status()).toBe(404);
  await other.close();

  await page.getByLabel('Delete this label. This cannot be undone.').check();
  await page.getByRole('button', { name: 'Delete label' }).click();
  await expect(page).toHaveURL(new RegExp(`/dashboard/products/${product}$`));
  await expect(page.getByText('No label yet.')).toBeVisible();
});

test('scents count as one product, and a label counts when it is finished', async ({ page }) => {
  test.setTimeout(120_000);
  await limits(true);
  const email = `e2e-${randomUUID()}@example.test`;
  await registerAccount(page, { email, password: PASSWORD, business: 'Soapworks Ltd' });
  const { rows } = await db.query(
    `select m.organisation_id as org from auth.users u join organisation_members m on m.user_id = u.id where u.email = $1`,
    [email],
  );
  const org = rows[0].org as string;
  const soap = (
    await db.query(`insert into products (organisation_id, name) values ($1, 'Rose Soap') returning id`, [org])
  ).rows[0].id as string;
  await db.query(
    `with f as (insert into product_formulations (organisation_id, product_id, version_no) values ($1, $2, 1) returning id)
     insert into ingredients (organisation_id, formulation_id, position, inci_name, concentration_value)
     select $1, f.id, n, i, v from f, (values (0, 'Sodium Olivate', 85), (1, 'Aqua', 12), (2, 'Rosa Damascena Flower Oil', 3)) t(n, i, v)`,
    [org, soap],
  );
  await db.query(
    `insert into responsible_persons (organisation_id, name, address, country) values ($1, 'Soapworks Ltd (fictional)', '1 Example Street, Exampleton EX1 2AB', 'GB')`,
    [org],
  );

  await page.goto('/dashboard/products');
  await expect(page.getByTestId('places-note')).toContainText('0 of 5 free PIFs and 0 of 5 free labels used');
  await page.getByTestId('products-table').getByRole('link', { name: 'Rose Soap' }).click();
  await page.getByTestId('new-scent').getByLabel('Full name with the scent').fill('Lavender Soap');
  await page.getByTestId('new-scent').getByRole('button', { name: 'Add a scent' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Lavender Soap' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Scent of Rose Soap' })).toBeVisible();
  await expect(page.getByTestId('formulations')).toContainText('3 ingredients');
  await expect(page.getByTestId('new-scent')).toHaveCount(0);

  // A complete label for the scent.
  await page.getByTestId('new-label').getByLabel('Label name').fill('Wrap');
  await page.getByTestId('new-label').getByRole('button', { name: 'Make a label' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Wrap' })).toBeVisible();
  const finish = page.getByTestId('label-finish');
  await expect(finish).toContainText('You can finish it when nothing is missing from the checklist.');
  const form = page.getByTestId('label-form');
  const choose = (name: string, value: string) => form.locator(`select[name=${name}]`).selectOption(value);
  await form.getByLabel('The product name already makes this clear, so leave it out').check();
  await form.locator('[name=content_value]').fill('100');
  await choose('content_unit', 'g');
  await form.getByLabel('I have checked the allergens, and this list is complete').check();
  await form.getByLabel('I have compared the warnings and directions with my CPSR').check();
  await choose('durability', 'opened');
  await form.locator('[name=opened_months]').fill('12');
  await choose('origin', 'uk');
  await choose('batch', 'space');
  await form.getByRole('button', { name: 'Save and update preview' }).click();
  await expect(finish).toContainText('This uses 1 of your 5 free labels. You have 5 left.');
  if (process.env.LABEL_SHOT) await page.screenshot({ fullPage: true, path: `${process.env.LABEL_SHOT}/ready.png` });

  // Changed in another window: what was shown is not what would be finished.
  await db.query(`update products set brand = 'New brand' where organisation_id = $1`, [org]);
  const finishIt = async () => {
    await finish.getByLabel('I have checked the saved label in the preview, and I want to finish it').check();
    await finish.getByRole('button', { name: 'Finish label' }).click();
  };
  await finishIt();
  await expect(finish).toContainText('This was changed in another window');
  await page.reload();
  await finishIt();
  await expect(finish).toContainText('Finished on');
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(violations.map((v) => v.id)).toEqual([]);

  // A change makes it a draft again, and finishing it again uses nothing.
  await form.locator('[name=content_value]').fill('90');
  await form.getByRole('button', { name: 'Save and update preview' }).click();
  await expect(finish).toContainText('This label was already counted, so finishing it again uses nothing.');
  await finishIt();
  await expect(finish).toContainText('Finished on');

  // On a paid plan the two scents are one product.
  await db.query(`insert into app.organisation_plans (organisation_id, plan) values ($1, 'maker')`, [org]);
  await page.goto('/dashboard/products');
  await expect(page.getByTestId('places-note')).toContainText('1 of 30 products used');
  await expect(page.getByTestId('products-table').getByRole('row').nth(2)).toContainText('Scent of Rose Soap');
  if (process.env.LABEL_SHOT) await page.screenshot({ fullPage: true, path: `${process.env.LABEL_SHOT}/list.png` });
  await page.goto('/dashboard/products?q=Lavender');
  await expect(page.getByTestId('products-table')).toContainText('Scent of Rose Soap');
  await page.goto('/dashboard');
  await expect(page.getByTestId('places-note')).toContainText('1 of 30 products used');
  await page.goto(`/dashboard/products/${soap}`);
  await expect(page.getByTestId('product-scents')).toContainText('Lavender Soap');
  const product = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(product.violations.map((v) => v.id)).toEqual([]);
  if (process.env.LABEL_SHOT) await page.screenshot({ fullPage: true, path: `${process.env.LABEL_SHOT}/product.png` });
  await page.setViewportSize({ width: 375, height: 812 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
    .toBeLessThanOrEqual(0);

  // Making the scent its own product gives it its own place.
  await page.getByTestId('product-scents').getByRole('link', { name: 'Lavender Soap' }).click();
  await page.getByRole('button', { name: 'Make it a separate product' }).click();
  await expect(page.getByTestId('new-scent')).toBeVisible();
});
