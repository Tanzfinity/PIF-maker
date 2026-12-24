/**
 * WP1 reliable autosave (docs/specifications/reliable-autosave-and-generation-retry-specification.md
 * §3 and §9.1; QA-M2). Failures are produced in the browser by aborting the save request, either
 * before it reaches the server or after the server has answered (a lost reply). Local stack only.
 */
import { randomUUID } from 'node:crypto';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { registerAccount } from './support/auth';

const db = new Pool({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres', max: 2 });
test.afterAll(() => db.end());

const PASSWORD = 'correct horse battery staple';
type Account = { email: string; orgId: string; userId: string };

async function register(page: Page, business: string): Promise<Account> {
  const email = `e2e-${randomUUID()}@example.test`;
  await registerAccount(page, { email, password: PASSWORD, business });
  const { rows } = await db.query(
    `select m.organisation_id, u.id as user_id from auth.users u join organisation_members m on m.user_id = u.id where u.email = $1`,
    [email],
  );
  return { email, orgId: rows[0].organisation_id, userId: rows[0].user_id };
}

/** Test set-up as the database owner: one product with one GB PIF. */
async function createRecord(orgId: string): Promise<string> {
  const { rows: p } = await db.query(
    `insert into products (organisation_id, name) values ($1, 'Autosave Cream') returning id`,
    [orgId],
  );
  const { rows: r } = await db.query(
    `insert into pif_records (organisation_id, product_id, market, regulatory_profile_id)
     values ($1, $2, 'GB', (select id from regulatory_profiles where market = 'GB' order by version desc limit 1))
     returning id`,
    [orgId, p[0].id],
  );
  return r[0].id;
}

const section = async (recordId: string, step = 1) =>
  (
    await db.query<{ data: Record<string, string>; revision: number }>(
      `select data, revision from pif_sections where pif_record_id = $1 and step = $2`,
      [recordId, step],
    )
  ).rows[0];

const form = (page: Page, step = 1) => page.getByTestId(`step-form-${step}`);
const description = (page: Page) => form(page).getByLabel('Product description');
const status = (page: Page, step = 1) => form(page, step).getByTestId('autosave-status');
const saved = (page: Page, step = 1) =>
  expect(status(page, step)).toContainText('All changes saved', { timeout: 15_000 });
const tryAgain = (page: Page) => status(page).getByRole('button', { name: 'Try again' });

/**
 * Breaks the next `times` section saves. 'before': the request never reaches the server.
 * 'after': the server answers and the reply is lost.
 */
async function breakSaves(page: Page, mode: 'before' | 'after', times = 1) {
  let left = times;
  let broken = 0;
  await page.route('**/dashboard/**', async (route) => {
    const req = route.request();
    const isSave =
      req.method() === 'POST' &&
      !!req.headers()['next-action'] &&
      /"revision"|"baseRevision"/.test(req.postData() ?? '');
    if (!isSave || left === 0) return route.fallback();
    left--;
    if (mode === 'after') await route.fetch();
    broken++;
    return route.abort('connectionreset');
  });
  return { count: () => broken, stop: () => (left = 0) };
}

async function signInAt(page: Page, email: string) {
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(email);
  await page
    .getByLabel(/Password/)
    .and(page.locator(':visible'))
    .fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL((u) => u.pathname.startsWith('/dashboard'));
}

const clearSession = async (context: BrowserContext) => {
  await context.clearCookies();
};

/** Signed in, with a fresh PIF open at step 1. */
async function open(page: Page, business: string) {
  const user = await register(page, business);
  const recordId = await createRecord(user.orgId);
  await page.goto(`/dashboard/pifs/${recordId}/1`);
  await expect(description(page)).toBeEditable();
  return { ...user, recordId };
}

test('W1: one failed save does not stop autosave', async ({ page }) => {
  const { recordId } = await open(page, 'Auto W1');
  const broken = await breakSaves(page, 'before');
  await description(page).fill('First text.');
  await expect.poll(broken.count).toBe(1);
  await expect(description(page)).toHaveValue('First text.');
  await description(page).fill('First text. Second text.');
  await saved(page);
  expect((await section(recordId)).data.description).toBe('First text. Second text.');
});

test('W1: a failed save says that the result is not confirmed, and Try again stores it', async ({ page }) => {
  const { recordId } = await open(page, 'Auto W1b');
  await breakSaves(page, 'before');
  await description(page).fill('Text to retry.');
  await expect(status(page)).toContainText('We could not confirm that your last change was saved.', {
    timeout: 10_000,
  });
  await expect(status(page)).not.toContainText('Nothing was changed');
  await tryAgain(page).click();
  await saved(page);
  expect((await section(recordId)).data.description).toBe('Text to retry.');
});

test('W2: a stored save whose reply was lost is recognised, not reported as a conflict', async ({ page }) => {
  const { recordId } = await open(page, 'Auto W2');
  const before = (await section(recordId)).revision;
  const broken = await breakSaves(page, 'after');
  await description(page).fill('Stored, reply lost.');
  await expect.poll(broken.count).toBe(1);
  expect((await section(recordId)).data.description).toBe('Stored, reply lost.');
  await tryAgain(page).click();
  await saved(page);
  await expect(page.getByTestId('conflict')).toHaveCount(0);
  // Recognised, not written a second time.
  expect((await section(recordId)).revision).toBe(before + 1);
  await description(page).fill('And a later edit.');
  await expect.poll(async () => (await section(recordId)).data.description).toBe('And a later edit.');
  await expect(page.getByTestId('conflict')).toHaveCount(0);
});

test('W3: typing after a lost reply is stored in order, with no conflict', async ({ page }) => {
  const { recordId } = await open(page, 'Auto W3');
  const before = (await section(recordId)).revision;
  const broken = await breakSaves(page, 'after');
  await description(page).fill('One.');
  await expect.poll(broken.count).toBe(1);
  await description(page).fill('One. Two.');
  await saved(page);
  await expect(page.getByTestId('conflict')).toHaveCount(0);
  expect(await section(recordId)).toMatchObject({ revision: before + 2, data: { description: 'One. Two.' } });
});

test('W4: a change by someone else after a lost reply is still a conflict', async ({ page }) => {
  const { recordId } = await open(page, 'Auto W4');
  const broken = await breakSaves(page, 'after');
  await description(page).fill('Mine.');
  await expect.poll(broken.count).toBe(1);
  await db.query(
    `update pif_sections set data = data || '{"description":"By a colleague."}' where pif_record_id = $1 and step = 1`,
    [recordId],
  );
  await tryAgain(page).click();
  await expect(page.getByTestId('conflict')).toContainText('changed in another window or by a colleague');
  await expect(page.getByTestId('conflict')).not.toContainText('Your changes were not saved');
  await expect(description(page)).toHaveValue('Mine.');
  expect((await section(recordId)).data.description).toBe('By a colleague.');
});

test('W8: typing while a document is being checked is neither hidden nor lost', async ({ page }) => {
  test.setTimeout(90_000);
  const user = await register(page, 'Auto W8');
  const recordId = await createRecord(user.orgId);
  // A document that stays "being checked": the page refreshes itself every 3 seconds.
  await db.query(
    `insert into pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path, original_filename,
       mime_type, size_bytes, status, source_type, uploaded_by)
     values ($1, $2, 'gmp', 'quarantine', $3, 'gmp.pdf', 'application/pdf', 100, 'quarantined', 'customer', $4)`,
    [user.orgId, recordId, `${user.orgId}/${randomUUID()}`, user.userId],
  );
  await page.goto(`/dashboard/pifs/${recordId}/4`);
  const method = form(page, 4).getByLabel('Method of manufacture');
  await method.click();
  let text = '';
  // Pauses long enough for an autosave, then more typing, across several refreshes.
  for (let i = 1; i <= 6; i++) {
    const part = `Part ${i} of the method. `;
    await page.keyboard.type(part, { delay: 40 });
    text += part;
    await page.waitForTimeout(1600);
  }
  await expect(method).toHaveValue(text);
  await expect(method).toBeFocused();
  await expect(page.getByTestId('conflict')).toHaveCount(0);
  await expect.poll(async () => (await section(recordId, 4)).data.method).toBe(text);
});

test('W9: Back after an autosave shows the newer text and does not conflict', async ({ page }) => {
  const { recordId } = await open(page, 'Auto W9');
  await description(page).fill('Newer text.');
  await saved(page);
  await page
    .getByRole('navigation', { name: 'Dashboard' })
    .getByRole('link', { name: 'Products', exact: true })
    .click();
  await expect(page).toHaveURL(/\/dashboard\/products$/);
  await page.goBack();
  await expect(description(page)).toHaveValue('Newer text.');
  await description(page).fill('Newer text. Edited after Back.');
  await expect.poll(async () => (await section(recordId)).data.description).toBe('Newer text. Edited after Back.');
  await expect(page.getByTestId('conflict')).toHaveCount(0);
});

test('W10: an ended session keeps the text; the original user signs in again and saves it', async ({
  page,
  context,
}) => {
  const { recordId, email } = await open(page, 'Auto W10');
  await clearSession(context);
  await description(page).fill('Typed after the session ended.');
  await expect(status(page)).toContainText('You are not signed in', { timeout: 10_000 });
  await expect(description(page)).toHaveValue('Typed after the session ended.');
  const [other] = await Promise.all([
    context.waitForEvent('page'),
    status(page)
      .getByRole('link', { name: /Sign in/ })
      .click(),
  ]);
  await signInAt(other, email);
  await tryAgain(page).click();
  await saved(page);
  expect((await section(recordId)).data.description).toBe('Typed after the session ended.');
});

test('W10: a session ended on the server does not send the customer away while typing', async ({ page }) => {
  const { recordId, userId } = await open(page, 'Auto W10r');
  await db.query(`delete from auth.sessions where user_id = $1`, [userId]); // the cookie is still there
  await description(page).fill('Typed after the session was revoked.');
  await expect(status(page)).toContainText('You are not signed in', { timeout: 10_000 });
  await page.waitForTimeout(1500);
  await expect(page).toHaveURL(new RegExp(`/dashboard/pifs/${recordId}/1$`));
  await expect(description(page)).toHaveValue('Typed after the session was revoked.');
  // Any ordinary page still asks for a new sign-in.
  await page.getByRole('link', { name: /2\. Business information/ }).click();
  await expect(page).toHaveURL(/\/sign-in/);
});

test('unsaved text in a form that became read-only is still shown as not saved', async ({ page, browser }) => {
  const { recordId, orgId, userId } = await open(page, 'Auto Role');
  const other = await browser.newContext();
  const boss = await register(await other.newPage(), 'Auto Boss');
  await other.close();
  await db.query(`insert into organisation_members (organisation_id, user_id, role) values ($1, $2, 'owner')`, [
    orgId,
    boss.userId,
  ]);
  await db.query(`update organisation_members set role = 'viewer' where organisation_id = $1 and user_id = $2`, [
    orgId,
    userId,
  ]);
  await description(page).fill('Typed after the role changed.');
  await expect(status(page)).toContainText('permission', { timeout: 10_000 });
  await page.getByRole('link', { name: /2\. Business information/ }).click();
  await page.getByTestId('unsaved-notice').getByRole('link', { name: 'Return to the step' }).click();
  await expect(description(page)).toBeDisabled();
  await expect(description(page)).toHaveValue('Typed after the role changed.');
  await expect(status(page)).toContainText('permission');
  expect((await section(recordId)).data.description).toBeUndefined();
});

test('W10: signing in again in the same tab also keeps the unsaved text', async ({ page, context }) => {
  const { recordId, email } = await open(page, 'Auto W10s');
  await clearSession(context);
  await description(page).fill('Kept through sign-in.');
  await expect(status(page)).toContainText('You are not signed in', { timeout: 10_000 });
  await page
    .getByRole('navigation', { name: 'Dashboard' })
    .getByRole('link', { name: 'Products', exact: true })
    .click();
  await expect(page).toHaveURL(/\/sign-in/);
  await expect(page.locator('body')).not.toContainText('Kept through sign-in.');
  await page.getByLabel('Email').fill(email);
  await page
    .getByLabel(/Password/)
    .and(page.locator(':visible'))
    .fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  const notice = page.getByTestId('unsaved-notice');
  await expect(notice).toContainText('step 1, Product information', { timeout: 15_000 });
  await notice.getByRole('button', { name: 'Try again' }).click();
  await expect(notice).toHaveCount(0);
  expect((await section(recordId)).data.description).toBe('Kept through sign-in.');
});

test('W10a: a different user of the same organisation can never save the text', async ({ page, context, browser }) => {
  test.setTimeout(120_000);
  const { recordId, orgId } = await open(page, 'Auto W10a');
  const colleagueContext = await browser.newContext();
  const colleaguePage = await colleagueContext.newPage();
  const colleague = await register(colleaguePage, 'Auto Colleague');
  await colleagueContext.close();
  await db.query(`delete from organisation_members where user_id = $1`, [colleague.userId]).catch(() => undefined);
  await db.query(
    `insert into organisation_members (organisation_id, user_id, role) values ($1, $2, 'editor') on conflict do nothing`,
    [orgId, colleague.userId],
  );
  // One save whose reply is lost (an unconfirmed attempt), then a different person signs in.
  const broken = await breakSaves(page, 'after');
  await description(page).fill('Typed by the first person.');
  await expect.poll(broken.count).toBe(1);
  await clearSession(context);
  const other = await context.newPage();
  await signInAt(other, colleague.email);
  if (
    /\/dashboard\/organisation$/.test(other.url()) ||
    (await other.getByTestId('organisation-name').textContent()) !== 'Auto W10a'
  ) {
    await other.goto('/dashboard/organisation');
    await other.getByRole('button', { name: 'Work for Auto W10a' }).click();
    await expect(other.getByTestId('organisation-name')).toHaveText('Auto W10a');
  }
  const before = await section(recordId);
  await description(page).fill('Typed by the first person. More.');
  await expect(status(page)).toContainText('A different account is now signed in', { timeout: 10_000 });
  await tryAgain(page).click();
  await expect(status(page)).toContainText('A different account is now signed in');
  expect(await section(recordId)).toEqual(before);
  // Opening a page as the new person removes the old text from this tab and explains it.
  await page.getByRole('link', { name: /2\. Business information/ }).click();
  await expect(page.getByTestId('unsaved-removed')).toContainText('were removed from this tab');
  await page.getByRole('link', { name: /1\. Product information/ }).click();
  await expect(description(page)).toHaveValue(before.data.description);
  await page.waitForTimeout(2000);
  expect(await section(recordId)).toEqual(before);
});

test('W10b: after a change of organisation in another tab nothing is saved until it is changed back', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  const { recordId, userId } = await open(page, 'Auto W10b');
  const { rows } = await db.query(`insert into organisations (name) values ('Auto Second Org') returning id`);
  await db.query(`insert into organisation_members (organisation_id, user_id, role) values ($1, $2, 'owner')`, [
    rows[0].id,
    userId,
  ]);
  const other = await context.newPage();
  const work = async (name: string) => {
    await other.goto('/dashboard/organisation');
    await other.getByRole('button', { name: `Work for ${name}` }).click();
    await expect(other.getByTestId('organisation-name')).toHaveText(name);
  };
  await work('Auto Second Org');
  const before = await section(recordId);
  await description(page).fill('For the first organisation.');
  await expect(status(page)).toContainText('not working for the organisation of this PIF', { timeout: 10_000 });
  expect(await section(recordId)).toEqual(before);
  await work('Auto W10b');
  await tryAgain(page).click();
  await saved(page);
  expect((await section(recordId)).data.description).toBe('For the first organisation.');
});

test('W11: a save that fails while leaving the step is reported and the text comes back', async ({ page }) => {
  const { recordId } = await open(page, 'Auto W11');
  // Leaving can send the text twice (leaving the field, then the step): both must fail here.
  const broken = await breakSaves(page, 'before', 100);
  await description(page).fill('Typed just before leaving.');
  await page.getByRole('link', { name: /2\. Business information/ }).click();
  await expect(page).toHaveURL(/\/2$/);
  const notice = page.getByTestId('unsaved-notice');
  await expect(notice).toContainText('step 1, Product information', { timeout: 10_000 });
  broken.stop();
  await notice.getByRole('link', { name: 'Return to the step' }).click();
  await expect(description(page)).toHaveValue('Typed just before leaving.');
  await tryAgain(page).click();
  await saved(page);
  await expect(notice).toHaveCount(0);
  expect((await section(recordId)).data.description).toBe('Typed just before leaving.');
});

test('W12 and W13: signing out asks first, says what is uncertain, and leaves no text behind', async ({ page }) => {
  const { recordId } = await open(page, 'Auto W12');
  const before = await section(recordId);
  const lines: string[] = [];
  page.on('console', (m) => lines.push(m.text()));
  await breakSaves(page, 'before', 100);
  await description(page).fill('Confidential text 4711.');
  await expect(tryAgain(page)).toBeVisible({ timeout: 10_000 });
  // W13: memory only.
  const stored = await page.evaluate(() =>
    JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]),
  );
  expect(stored).not.toContain('4711');
  expect(page.url()).not.toContain('4711');
  expect(lines.join('\n')).not.toContain('4711');

  await page.getByRole('button', { name: 'Sign out' }).click();
  const ask = page.getByRole('dialog');
  await expect(ask).toContainText('It cannot be recalled and may still be stored.', { timeout: 10_000 });
  await ask.getByRole('button', { name: 'Stay' }).click();
  await expect(ask).toHaveCount(0);
  await expect(description(page)).toHaveValue('Confidential text 4711.');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await ask.getByRole('button', { name: 'Continue without saving' }).click();
  await expect(page).toHaveURL(/\/sign-in$/, { timeout: 15_000 });
  await expect(page.getByTestId('unsaved-notice')).toHaveCount(0);
  expect(await section(recordId)).toEqual(before);
});

test('W12: signing out right after typing finishes the save first, without a question', async ({ page }) => {
  const { recordId } = await open(page, 'Auto W12b');
  await description(page).fill('Saved on the way out.');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/sign-in$/, { timeout: 15_000 });
  expect((await section(recordId)).data.description).toBe('Saved on the way out.');
});

test('W12: changing organisation with unsaved text asks first', async ({ page }) => {
  const { recordId, userId } = await open(page, 'Auto W12c');
  const { rows } = await db.query(`insert into organisations (name) values ('Auto Other Org') returning id`);
  await db.query(`insert into organisation_members (organisation_id, user_id, role) values ($1, $2, 'owner')`, [
    rows[0].id,
    userId,
  ]);
  // Two memberships need an explicit choice before anything else.
  await page.goto('/dashboard/organisation');
  await page.getByRole('button', { name: 'Work for Auto W12c' }).click();
  await expect(page.getByTestId('organisation-name')).toHaveText('Auto W12c');
  await page.goto(`/dashboard/pifs/${recordId}/1`);
  const before = await section(recordId);
  await breakSaves(page, 'before', 100);
  await description(page).fill('Not for the other organisation.');
  await expect(tryAgain(page)).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('switch-organisation').click();
  await page.getByRole('button', { name: 'Work for Auto Other Org' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Continue without saving' }).click();
  await expect(page.getByTestId('organisation-name')).toHaveText('Auto Other Org', { timeout: 15_000 });
  await expect(page.getByTestId('unsaved-notice')).toHaveCount(0);
  await page.waitForTimeout(1500);
  expect(await section(recordId)).toEqual(before);
});
