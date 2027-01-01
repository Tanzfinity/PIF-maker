/**
 * Typed text survives a refusal. React resets the fields of a form after its action, so a product that
 * was refused (here: a character a PIF cannot print, D44) came back with an empty form.
 */
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { registerAccount } from './support/auth';

test('a refused product keeps everything that was typed, and a saved one does not come back', async ({ page }) => {
  await registerAccount(page, {
    email: `e2e-${randomUUID()}@example.test`,
    password: 'correct horse battery staple',
    business: 'E2E Typed Text',
  });

  // An account without products starts with the form open.
  await page.goto('/dashboard/products');
  const form = page.getByTestId('new-product');
  await form.getByLabel('Product name').fill('漢 cream');
  await form.getByLabel('Brand').fill('Oat & Co');
  await form.getByLabel('Category').fill('Hand cream');
  await form.getByRole('button', { name: 'Add product' }).click();
  await expect(form.getByRole('alert')).toBeVisible();
  await expect(form.getByLabel('Product name')).toHaveValue('漢 cream');
  await expect(form.getByLabel('Brand')).toHaveValue('Oat & Co');
  await expect(form.getByLabel('Category')).toHaveValue('Hand cream');

  await form.getByLabel('Product name').fill('Oat cream');
  await form.getByRole('button', { name: 'Add product' }).click();
  await expect(page.getByRole('heading', { name: 'Oat cream' })).toBeVisible();

  // The same for a form that edits something, and it shows the saved values after a success.
  const details = page.getByTestId('product-form');
  await details.getByLabel('Product name').fill('Oat 漢');
  await details.getByLabel('Description').fill('A long description nobody wants to type twice.');
  await details.getByRole('button', { name: 'Save product' }).click();
  await expect(details.getByRole('alert')).toBeVisible();
  await expect(details.getByLabel('Product name')).toHaveValue('Oat 漢');
  await expect(details.getByLabel('Description')).toHaveValue('A long description nobody wants to type twice.');
  await details.getByLabel('Product name').fill('Oat hand cream');
  await details.getByRole('button', { name: 'Save product' }).click();
  await expect(details.getByRole('status')).toContainText('Product saved.');
  await expect(details.getByLabel('Product name')).toHaveValue('Oat hand cream');
  await expect(page.getByRole('heading', { name: 'Oat hand cream' })).toBeVisible();

  // With products in the list, the form opens from the button, and the list can be searched.
  await page.goto('/dashboard/products');
  await expect(form).toHaveCount(0);
  await page.getByRole('link', { name: 'Add a product' }).click();
  await expect(form.getByLabel('Product name')).toBeVisible();
  await page.goto('/dashboard/products?q=HAND');
  await expect(page.getByRole('cell', { name: 'Oat hand cream' })).toBeVisible();
  await page.goto('/dashboard/products?q=%25');
  await expect(page.getByText('No product matches your search.')).toBeVisible();
  // Clearing the search also empties the field.
  await page.getByRole('link', { name: 'Clear' }).click();
  await expect(page.getByRole('searchbox')).toHaveValue('');
});
