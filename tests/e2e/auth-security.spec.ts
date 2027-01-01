/**
 * Milestone 6 Stage 1 — authentication and application security, end to end against the
 * production build, local Supabase and the local Mailpit mailbox. Synthetic accounts only.
 */
import { createHash, randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { followLink, linkFromMail, registerAccount, signInAs } from './support/auth';

const db = new Pool({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres', max: 2 });
test.afterAll(() => db.end());

const PASSWORD = 'correct horse battery staple';
const NEW_PASSWORD = 'a different long passphrase';
const newEmail = (tag: string) => `e2e-${tag}-${randomUUID()}@example.test`;

async function orgOf(email: string) {
  const { rows } = await db.query(
    `select m.organisation_id, u.id as user_id from auth.users u join organisation_members m on m.user_id = u.id where u.email = $1`,
    [email],
  );
  return { orgId: rows[0].organisation_id as string, userId: rows[0].user_id as string };
}

async function fillRegistration(page: Page, email: string, business = 'E2E Security') {
  await page.goto('/register');
  await page.getByRole('textbox', { name: 'Business name' }).fill(business);
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page
    .getByLabel(/Password/)
    .and(page.locator(':visible'))
    .fill(PASSWORD);
}

test.describe('e-mail confirmation', () => {
  test('a new account must confirm its address; the link works once; answers do not reveal accounts', async ({
    page,
  }) => {
    const email = newEmail('confirm');
    await fillRegistration(page, email);
    const sent = new Date();
    await page.getByRole('button', { name: 'Create account' }).click();
    const answer = await page.getByRole('status').textContent();
    expect(answer).toContain('Check your email');

    // Not usable before confirmation.
    await signInAs(page, email, PASSWORD);
    await expect(page.locator('p[role="alert"]')).toContainText('Confirm your email address first');

    const link = await linkFromMail(email, /Confirm your PIF Studio account/, sent);
    expect(link).toMatch(/\/auth\/confirm\?token_hash=[^&]+&type=email/);
    await followLink(page, link);
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByTestId('organisation-name')).toHaveText('E2E Security');

    // The same link cannot be used again (single use).
    await page.context().clearCookies();
    await followLink(page, link);
    await expect(page).toHaveURL(/\/sign-in\?error=link$/);
    await expect(page.getByTestId('link-error')).toBeVisible();

    // Registering the same address again gives the same answer as a new address.
    await fillRegistration(page, email, 'Someone else');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('status')).toHaveText(answer!);

    // Forged links are refused when confirmed; malformed ones as soon as they are opened.
    await followLink(page, '/auth/confirm?token_hash=forged-token-hash&type=email');
    await expect(page).toHaveURL(/\/sign-in\?error=link$/);
    await page.goto('/auth/confirm?type=email');
    await expect(page).toHaveURL(/\/sign-in\?error=link$/);
  });

  test('a confirmation link cannot redirect to another site', async ({ page }) => {
    const email = newEmail('redirect');
    await fillRegistration(page, email);
    const sent = new Date();
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('status')).toContainText('Check your email');
    const link = new URL(await linkFromMail(email, /Confirm/, sent));
    link.searchParams.set('next', '//evil.example/steal');
    await followLink(page, link.toString());
    await expect(page).toHaveURL(/^http:\/\/localhost:3000\/dashboard$/);
  });
});

/** The Supabase session id of a browser context, read from its (HttpOnly) auth cookie. */
async function sessionIdOf(page: Page) {
  const parts = (await page.context().cookies())
    .filter((c) => /^sb-.*-auth-token(\.\d+)?$/.test(c.name))
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  const raw = parts.map((c) => c.value).join('');
  const json = JSON.parse(Buffer.from(raw.replace(/^base64-/, ''), 'base64url').toString('utf8')) as {
    access_token: string;
  };
  return JSON.parse(Buffer.from(json.access_token.split('.')[1]!, 'base64url').toString('utf8')).session_id as string;
}

async function requestReset(page: Page, email: string) {
  const sent = new Date();
  await page.goto('/forgot-password');
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByRole('status')).toContainText('If an account exists');
  return linkFromMail(email, /Reset your PIF Studio password/, sent);
}

const confirmedAt = async (email: string) =>
  (await db.query(`select email_confirmed_at from auth.users where email = $1`, [email])).rows[0]
    ?.email_confirmed_at as Date | null;

test.describe('e-mail links need an explicit confirmation (closure N1, D50)', () => {
  test('a mail scanner opening the link does not use it up or sign anyone in', async ({ page, playwright }) => {
    test.setTimeout(60_000);
    const email = newEmail('scanner');
    await fillRegistration(page, email);
    const sent = new Date();
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('status')).toContainText('Check your email');
    const link = await linkFromMail(email, /Confirm your PIF Studio account/, sent);

    // A scanner fetches the link (GET, following redirects) several times, with no cookies.
    const scanner = await playwright.request.newContext({ baseURL: 'http://localhost:3000' });
    for (let i = 0; i < 3; i++) {
      const res = await scanner.get(link);
      expect(res.status()).toBe(200);
      expect(res.url()).toContain('/auth/confirm?');
      expect(res.headers()['set-cookie'] ?? '').not.toMatch(/sb-[^=]*-auth-token=/);
    }
    await scanner.dispose();
    expect(await confirmedAt(email)).toBeNull();

    // The person can still use the link afterwards; it then works once.
    await followLink(page, link);
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect.poll(() => confirmedAt(email), { timeout: 10_000 }).not.toBeNull();
    await page.context().clearCookies();
    await followLink(page, link);
    await expect(page).toHaveURL(/\/sign-in\?error=link$/);
  });

  test('a link for someone else’s account does not silently switch a signed-in person (login CSRF)', async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    // The victim, signed in to their own account.
    const victimEmail = newEmail('victim');
    const victim = await (await browser.newContext()).newPage();
    await registerAccount(victim, { email: victimEmail, password: PASSWORD, business: 'E2E Victim' });

    // The attacker registers an account of their own and keeps its confirmation link…
    const attackerEmail = newEmail('attacker');
    const attacker = await (await browser.newContext()).newPage();
    await fillRegistration(attacker, attackerEmail, 'E2E Attacker');
    const sent = new Date();
    await attacker.getByRole('button', { name: 'Create account' }).click();
    await expect(attacker.getByRole('status')).toContainText('Check your email');
    const confirmLink = await linkFromMail(attackerEmail, /Confirm your PIF Studio account/, sent);

    // …and sends it to the victim. Opening it changes nothing and warns who is signed in.
    await victim.goto(confirmLink);
    await expect(victim.getByTestId('confirm-signed-in-warning')).toContainText(victimEmail);
    await victim.goto('/dashboard');
    await expect(victim.getByTestId('organisation-name')).toHaveText('E2E Victim');
    expect(await confirmedAt(attackerEmail)).toBeNull();

    // The same holds for a password-reset link of the attacker's (confirmed) account.
    await followLink(attacker, confirmLink);
    await expect(attacker).toHaveURL(/\/dashboard$/);
    const resetLink = await requestReset(attacker, attackerEmail);
    await victim.goto(resetLink);
    await expect(victim.getByTestId('confirm-signed-in-warning')).toContainText(victimEmail);
    await victim.goto('/dashboard');
    await expect(victim.getByTestId('organisation-name')).toHaveText('E2E Victim');
  });
});

test.describe('changing the password needs a recovery session or the current password (closure N2)', () => {
  test('a normal session must give the current password; others are then signed out', async ({ browser }) => {
    test.setTimeout(90_000);
    const email = newEmail('change');
    const page = await (await browser.newContext()).newPage();
    await registerAccount(page, { email, password: PASSWORD, business: 'E2E Change' });
    const other = await (await browser.newContext()).newPage();
    await signInAs(other, email, PASSWORD);
    await expect(other).toHaveURL(/\/dashboard$/);

    await page.goto('/reset-password');
    await expect(page.getByTestId('reset-current-required')).toBeVisible();
    const fill = async (current: string) => {
      await page.getByLabel('Current password').fill(current);
      await page.getByLabel('New password (at least 12 characters)').fill(NEW_PASSWORD);
      await page.getByLabel('Repeat the new password').fill(NEW_PASSWORD);
      await page.getByRole('button', { name: 'Change password' }).click();
    };
    await fill('not my password!!');
    await expect(page.locator('p[role="alert"]')).toHaveText('Your current password is incorrect.');

    // Removing the field in the browser does not get round the check: the server enforces it.
    await page.goto('/reset-password');
    // Wait for hydration first: React would otherwise put the field back (empty and required).
    await page.waitForLoadState('networkidle');
    await page.getByLabel('Current password').evaluate((el) => el.closest('label')!.remove());
    await expect(page.getByLabel('Current password')).toHaveCount(0);
    await page.getByLabel('New password (at least 12 characters)').fill(NEW_PASSWORD);
    await page.getByLabel('Repeat the new password').fill(NEW_PASSWORD);
    await page.getByRole('button', { name: 'Change password' }).click();
    await expect(page.locator('p[role="alert"]')).toHaveText('Enter your current password.');

    await page.goto('/reset-password');
    await fill(PASSWORD);
    await expect(page).toHaveURL(/\/dashboard$/);
    // The person who changed the password stays signed in (Supabase Auth ends every other session).
    await page.goto('/dashboard/settings');
    await expect(page).toHaveURL(/\/dashboard\/settings$/);
    await other.goto('/dashboard');
    await expect(other).toHaveURL(/\/sign-in$/);
    const check = await (await browser.newContext()).newPage();
    await signInAs(check, email, NEW_PASSWORD);
    await expect(check).toHaveURL(/\/dashboard$/);
  });

  test('a stolen session cannot pass as a recovery session, even with a forged marker', async ({ browser }) => {
    test.setTimeout(90_000);
    const email = newEmail('stolen');
    const owner = await (await browser.newContext()).newPage();
    await registerAccount(owner, { email, password: PASSWORD, business: 'E2E Stolen' });

    // The thief holds a password session and plants a recovery marker naming that very session.
    const thiefContext = await browser.newContext();
    const thief = await thiefContext.newPage();
    await signInAs(thief, email, PASSWORD);
    await expect(thief).toHaveURL(/\/dashboard$/);
    await thiefContext.addCookies([
      { name: 'pif_recovery', value: await sessionIdOf(thief), url: 'http://localhost:3000', httpOnly: true },
    ]);
    await thief.goto('/reset-password');
    await expect(thief.getByTestId('reset-current-required')).toBeVisible();

    // A genuine recovery marker copied from the owner's reset does not transfer either.
    const resetLink = await requestReset(owner, email);
    await followLink(owner, resetLink);
    await expect(owner.getByTestId('reset-recovery')).toBeVisible();
    const marker = (await owner.context().cookies()).find((c) => c.name === 'pif_recovery');
    expect(marker?.httpOnly).toBe(true);
    await thiefContext.addCookies([{ ...marker!, domain: undefined, path: undefined, url: 'http://localhost:3000' }]);
    await thief.goto('/reset-password');
    await expect(thief.getByTestId('reset-current-required')).toBeVisible();
  });
});

test.describe('password reset', () => {
  test('reset through the mailbox signs out other sessions; links are single use', async ({ browser }) => {
    test.setTimeout(90_000);
    const email = newEmail('reset');
    const first = await (await browser.newContext()).newPage();
    await registerAccount(first, { email, password: PASSWORD, business: 'E2E Reset' });
    await expect(first.getByTestId('organisation-name')).toHaveText('E2E Reset');

    // Same answer for an unknown address and a known one.
    const page = await (await browser.newContext()).newPage();
    await page.goto('/forgot-password');
    await page.getByRole('textbox', { name: 'Email' }).fill(newEmail('nobody'));
    await page.getByRole('button', { name: 'Send reset link' }).click();
    const unknownAnswer = await page.getByRole('status').textContent();
    const sent = new Date();
    await page.goto('/forgot-password');
    await page.getByRole('textbox', { name: 'Email' }).fill(email);
    await page.getByRole('button', { name: 'Send reset link' }).click();
    await expect(page.getByRole('status')).toHaveText(unknownAnswer!);

    const link = await linkFromMail(email, /Reset your PIF Studio password/, sent);
    await followLink(page, link);
    await expect(page).toHaveURL(/\/reset-password$/);
    // A recovery session needs no current password (closure finding N2).
    await expect(page.getByTestId('reset-recovery')).toBeVisible();
    await expect(page.getByLabel('Current password')).toHaveCount(0);
    await page.getByLabel('New password (at least 12 characters)').fill(NEW_PASSWORD);
    await page.getByLabel('Repeat the new password').fill(NEW_PASSWORD);
    await page.getByRole('button', { name: 'Change password' }).click();
    await expect(page).toHaveURL(/\/dashboard$/);

    // The other session (signed in before the reset) is revoked.
    await first.goto('/dashboard');
    await expect(first).toHaveURL(/\/sign-in$/);

    // Old password refused, new one accepted.
    const third = await (await browser.newContext()).newPage();
    await signInAs(third, email, PASSWORD);
    await expect(third.locator('p[role="alert"]')).toHaveText('Incorrect email or password.');
    await signInAs(third, email, NEW_PASSWORD);
    await expect(third).toHaveURL(/\/dashboard$/);

    // The reset link cannot be used a second time.
    const reuse = await (await browser.newContext()).newPage();
    await followLink(reuse, link);
    await expect(reuse).toHaveURL(/\/forgot-password\?error=link$/);
    await reuse.goto('/reset-password');
    await expect(reuse.getByTestId('reset-link-expired')).toBeVisible();
  });
});

test('sign-in is throttled per account, even with the right password', async ({ page }) => {
  test.setTimeout(90_000);
  const email = newEmail('throttle');
  await registerAccount(page, { email, password: PASSWORD, business: 'E2E Throttle' });
  await page.context().clearCookies();
  // registerAccount does not sign in with the password; ten attempts are allowed per 15 minutes.
  for (let i = 0; i < 10; i++) {
    await signInAs(page, email, 'wrong password!!');
    await expect(page.locator('p[role="alert"]')).toHaveText('Incorrect email or password.');
  }
  await signInAs(page, email, PASSWORD);
  await expect(page.locator('p[role="alert"]')).toHaveText(
    'Too many attempts. Please wait a few minutes and try again.',
  );
  await expect(page).toHaveURL(/\/sign-in$/);
});

test.describe('registration throttling (Stage 1 closure)', () => {
  const TOO_MANY = 'Too many attempts. Please wait a few minutes and try again.';

  /** Submits the registration form once and returns the answer shown (fresh page each time). */
  async function attemptRegistration(page: Page, email: string) {
    await fillRegistration(page, email, 'E2E Register Throttle');
    await page.getByRole('button', { name: 'Create account' }).click();
    const answer = page.locator('p[role="status"], p[role="alert"]');
    await expect(answer).toBeVisible();
    return { role: await answer.getAttribute('role'), text: (await answer.textContent())?.trim() ?? '' };
  }

  async function bucketCount(email: string) {
    const key = `auth:register:email:${createHash('sha256').update(email.trim().toLowerCase()).digest('hex')}`;
    const { rows } = await db.query(
      `select count from rate_limit_buckets where key = $1 order by window_start desc limit 1`,
      [key],
    );
    return rows[0]?.count as number | undefined;
  }

  async function mailCount(email: string) {
    const res = await fetch(
      `${process.env.MAILPIT_URL ?? 'http://127.0.0.1:54324'}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`,
    );
    return ((await res.json()) as { messages: unknown[] }).messages.length;
  }

  test('repeated attempts reach the limit with the same answers for existing and unknown addresses', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    // An existing, confirmed account (its registration is attempt 1 for that address).
    const existing = newEmail('reg-existing');
    await registerAccount(page, { email: existing, password: PASSWORD, business: 'E2E Register Throttle' });
    await page.context().clearCookies();
    // An address with no account at all.
    const unknown = newEmail('reg-unknown');

    // Five attempts per address per hour (AUTH_LIMITS.registerPerEmail), submitted back to back so
    // that Supabase Auth's own resend interval is also hit. Upper-case variants count against the
    // same bucket, so changing the case is no way round the limit.
    const existingAnswers = [];
    for (let attempt = 2; attempt <= 6; attempt++) {
      existingAnswers.push(await attemptRegistration(page, attempt % 2 ? existing.toUpperCase() : existing));
    }
    const unknownAnswers = [];
    for (let attempt = 1; attempt <= 6; attempt++) {
      unknownAnswers.push(await attemptRegistration(page, attempt % 2 ? unknown : unknown.toUpperCase()));
    }

    const checkEmail = unknownAnswers[0]!;
    expect(checkEmail.role).toBe('status');
    expect(checkEmail.text).toContain('Check your email');
    // Within the limit: the neutral answer every time, for both addresses.
    for (const a of [...existingAnswers.slice(0, 4), ...unknownAnswers.slice(0, 5)]) expect(a).toEqual(checkEmail);
    // Over the limit: the same refusal for both, which names neither account nor address.
    const refusal = { role: 'alert', text: TOO_MANY };
    expect(existingAnswers[4]).toEqual(refusal);
    expect(unknownAnswers[5]).toEqual(refusal);

    // The shared limiter recorded every attempt in the same per-address bucket (hashed key).
    expect(await bucketCount(existing)).toBe(6);
    expect(await bucketCount(unknown)).toBe(6);
    // A refused attempt never reaches Supabase Auth: no further e-mail after the refusal.
    const mailsBefore = await mailCount(unknown);
    expect(await attemptRegistration(page, unknown)).toEqual(refusal);
    await new Promise((r) => setTimeout(r, 1500));
    expect(await mailCount(unknown)).toBe(mailsBefore);
    // The unknown address only ever got confirmation messages (never an account disclosure).
    expect(mailsBefore).toBeGreaterThanOrEqual(1);
  });

  test('a legitimate registration within the limit works while another address is throttled', async ({ page }) => {
    test.setTimeout(90_000);
    const flooded = newEmail('reg-flooded');
    for (let i = 0; i < 5; i++) await attemptRegistration(page, flooded);
    expect(await attemptRegistration(page, flooded)).toEqual({ role: 'alert', text: TOO_MANY });

    // Same browser, same address (IP): a different person registering normally is not affected.
    const legitimate = newEmail('reg-legitimate');
    await registerAccount(page, { email: legitimate, password: PASSWORD, business: 'E2E Legitimate' });
    await expect(page.getByTestId('organisation-name')).toHaveText('E2E Legitimate');
    expect(await bucketCount(legitimate)).toBe(1);
  });
});

test('session and selection cookies are HttpOnly, Secure and SameSite=Lax', async ({ page }) => {
  const email = newEmail('cookies');
  await registerAccount(page, { email, password: PASSWORD, business: 'E2E Cookies' });
  const cookies = await page.context().cookies();
  const auth = cookies.filter((c) => /^sb-.*-auth-token/.test(c.name));
  expect(auth.length).toBeGreaterThan(0);
  for (const c of auth) {
    expect(c).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Lax', path: '/' });
  }
  // Page scripts cannot read the session.
  expect(await page.evaluate(() => document.cookie)).not.toContain('auth-token');
});

test.describe('organisations and invitations', () => {
  test('several memberships need an explicit choice; accepting an invitation keeps the current one', async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const ownerEmail = newEmail('inviter');
    const inviteeEmail = newEmail('invitee');
    const strangerEmail = newEmail('stranger');
    const ownerPage = await (await browser.newContext()).newPage();
    await registerAccount(ownerPage, { email: ownerEmail, password: PASSWORD, business: 'E2E Inviter' });
    await ownerPage.goto('/dashboard/products');
    await ownerPage.getByLabel('Product name').fill('Inviter Secret Balm');
    await ownerPage.getByRole('button', { name: 'Add product' }).click();
    await expect(ownerPage.getByRole('heading', { name: 'Inviter Secret Balm' })).toBeVisible();
    await ownerPage.goto('/dashboard/products');
    await expect(ownerPage.getByRole('cell', { name: 'Inviter Secret Balm' })).toBeVisible();

    const page = await (await browser.newContext()).newPage();
    await registerAccount(page, { email: inviteeEmail, password: PASSWORD, business: 'E2E Invitee' });
    const strangerPage = await (await browser.newContext()).newPage();
    await registerAccount(strangerPage, { email: strangerEmail, password: PASSWORD, business: 'E2E Stranger' });

    // The owner creates the link on the Users page; it is shown once.
    await ownerPage.goto('/dashboard/members');
    await ownerPage.getByTestId('invite-member').getByLabel('E-mail address').fill(inviteeEmail);
    await ownerPage.getByTestId('invite-member').getByLabel('Role').selectOption('editor');
    await ownerPage.getByRole('button', { name: 'Create invitation link' }).click();
    const link = await ownerPage.getByLabel('Invitation link', { exact: true }).inputValue();
    const token = new URL(link).searchParams.get('token');
    await expect(ownerPage.getByTestId('invitations')).toContainText(inviteeEmail);
    await ownerPage.reload();
    await expect(ownerPage.getByTestId('invitation-link')).toHaveCount(0);

    // Someone else holding the link cannot use it.
    await strangerPage.goto(`/dashboard/invitations/accept?token=${token}`);
    await expect(strangerPage.locator('p[role="alert"]')).toContainText('is for a different e-mail address');
    await expect(strangerPage.getByText('E2E Inviter')).toHaveCount(0);
    await expect(strangerPage.getByRole('button', { name: 'Accept invitation' })).toHaveCount(0);
    await expect(strangerPage.getByTestId('switch-organisation')).toHaveCount(0);

    // The invitee accepts and keeps working in their own organisation.
    await page.goto(`/dashboard/invitations/accept?token=${token}`);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page.getByRole('status')).toContainText('You joined E2E Inviter.');
    await page.goto('/dashboard');
    await expect(page.getByTestId('organisation-name')).toHaveText('E2E Invitee');
    await page.goto('/dashboard/products');
    await expect(page.getByText('Inviter Secret Balm')).toHaveCount(0);

    // Used once only.
    await page.goto(`/dashboard/invitations/accept?token=${token}`);
    await expect(page.locator('p[role="alert"]')).toContainText('already been used');
    await expect(page.getByRole('button', { name: 'Accept invitation' })).toHaveCount(0);

    // Switching is explicit and changes what the dashboard shows. The server action above re-renders
    // the layout; while the new payload streams in, React can briefly hold the old and the new
    // account badge (seen once in CI). Wait until exactly one link is left, then use it.
    await expect(page.getByTestId('switch-organisation')).toHaveCount(1);
    await page.getByTestId('switch-organisation').click();
    await expect(page).toHaveURL(/\/dashboard\/organisation$/);
    // Exactly the user's own two memberships, with the user's own roles (SEC-H1b regression).
    await expect(page.getByTestId('organisation-list').getByRole('listitem')).toHaveCount(2);
    const inviterItem = page.getByTestId('organisation-list').getByRole('listitem').filter({ hasText: 'E2E Inviter' });
    await expect(inviterItem).toHaveCount(1);
    await expect(inviterItem).toContainText('editor', { ignoreCase: true });
    await expect(inviterItem).not.toContainText('owner', { ignoreCase: true });
    await page.getByRole('button', { name: 'Work for E2E Inviter' }).click();
    await expect(page.getByTestId('organisation-name')).toHaveText('E2E Inviter');
    await page.goto('/dashboard/products');
    await expect(page.getByRole('cell', { name: 'Inviter Secret Balm' })).toBeVisible();
    const selection = (await page.context().cookies()).find((c) => c.name === 'pif_org');
    expect(selection).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Lax' });

    // A forged selection cookie for an organisation the user does not belong to selects nothing.
    const stranger = await orgOf(strangerEmail);
    await page.context().addCookies([{ ...selection!, value: stranger.orgId }]);
    await page.goto('/dashboard/products');
    await expect(page).toHaveURL(/\/dashboard\/organisation$/);
    await expect(page.getByText('E2E Stranger')).toHaveCount(0);
  });
});

test.describe('content security policy (report-only)', () => {
  test('every page carries a fresh nonce policy; violations reach the report endpoint', async ({ page }, info) => {
    test.setTimeout(120_000);
    const email = newEmail('csp');
    const violations: string[] = [];
    await page.exposeFunction('reportViolation', (v: string) => violations.push(v));
    await page.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (e) =>
        (window as unknown as { reportViolation: (v: string) => void }).reportViolation(
          `${e.effectiveDirective} ${e.blockedURI} ${e.disposition}`,
        ),
      );
    });
    await registerAccount(page, { email, password: PASSWORD, business: 'E2E CSP' });
    // A product, a formulation and a PIF, so that detail pages are covered as well.
    await page.goto('/dashboard/products');
    const np = page.getByTestId('new-product');
    await np.getByLabel('Product name').fill('CSP Balm');
    await np.getByLabel('Category').fill('Balm');
    await np.getByRole('button', { name: 'Add product' }).click();
    await expect(page.getByRole('heading', { name: 'CSP Balm' })).toBeVisible();
    const productPath = new URL(page.url()).pathname;
    await page.getByTestId('new-formulation').getByRole('button', { name: 'New formulation version' }).click();
    await expect(page.getByRole('heading', { name: /Formulation version 1/ })).toBeVisible();
    const formulationPath = new URL(page.url()).pathname;
    await page.goto(productPath);
    await page.getByTestId('new-pif').getByRole('button', { name: 'Start a PIF' }).click();
    await expect(page).toHaveURL(/\/dashboard\/pifs\/[0-9a-f-]{36}\/1$/);
    const pif = /\/dashboard\/pifs\/[0-9a-f-]{36}/.exec(page.url())![0];

    // Decision D49: every page is rendered per request, so EVERY script carries this request's
    // nonce and nothing is reported, on public, authentication and signed-in pages alike.
    const paths = [
      '/',
      '/register',
      '/sign-in',
      '/forgot-password',
      '/reset-password',
      '/auth/confirm?token_hash=not-a-real-token-hash&type=email',
      '/no-such-page',
      '/dashboard',
      '/dashboard/products',
      productPath,
      formulationPath,
      '/dashboard/business',
      '/dashboard/settings',
      '/dashboard/credits',
      '/dashboard/organisation',
      '/dashboard/pifs',
      '/dashboard/pifs/new',
      `${pif}/1`,
      `${pif}/7`,
      `${pif}/versions`,
      `${pif}/preview`,
    ];
    const seen = new Set<string>();
    const measured: string[] = [];
    for (const path of paths) {
      violations.length = 0;
      const res = await page.goto(path);
      const headers = res!.headers();
      const policy = headers['content-security-policy-report-only'];
      expect(policy, path).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]{20,}' 'strict-dynamic'/);
      expect(policy).toContain("object-src 'none'");
      expect(policy).toContain('report-uri /api/csp-report');
      expect(policy).not.toContain('unsafe-eval');
      expect(headers['reporting-endpoints']).toBe('csp="/api/csp-report"');
      // The enforced baseline stays in place, and pages are never cached as shared HTML.
      expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
      expect(headers['cache-control'], path).toContain('no-store');
      const nonce = /'nonce-([^']+)'/.exec(policy)![1]!;
      expect(seen.has(nonce)).toBe(false);
      seen.add(nonce);
      await page.waitForLoadState('load');
      const nonces = await page.locator('script').evaluateAll((els) => els.map((e) => (e as HTMLScriptElement).nonce));
      expect(nonces.length, path).toBeGreaterThan(0);
      expect(
        nonces.filter((n) => n !== nonce),
        `${path}: every script must carry this request's nonce`,
      ).toEqual([]);
      await page.waitForTimeout(300);
      expect(violations, `${path}: no CSP violation`).toEqual([]);
      measured.push(`${path}: ${nonces.length}/${nonces.length} scripts with nonce, 0 reported`);
    }
    info.annotations.push({ type: 'csp-measurement', description: measured.join('; ') });
    console.log('[csp-measurement]', measured.join('; '));

    // Injected markup that runs inline code (an event handler attribute) is reported. Browsers
    // deliver reports to /api/csp-report in batches (Reporting API); the endpoint itself is tested below.
    violations.length = 0;
    await page.evaluate(() =>
      document.body.insertAdjacentHTML('beforeend', '<img alt="" src="data:," onload="window.__injected = true">'),
    );
    await expect.poll(() => violations.some((v) => v.startsWith('script-src-attr inline'))).toBe(true);
  });

  test('the report endpoint accepts reports and refuses anything else', async ({ request }) => {
    const ok = await request.post('/api/csp-report', {
      headers: { 'content-type': 'application/csp-report' },
      data: JSON.stringify({
        'csp-report': {
          'document-uri': 'http://localhost:3000/dashboard?secret=1',
          'effective-directive': 'script-src-elem',
          'blocked-uri': 'inline',
        },
      }),
    });
    expect(ok.status()).toBe(204);
    const list = await request.post('/api/csp-report', {
      headers: { 'content-type': 'application/reports+json' },
      data: JSON.stringify([{ type: 'csp-violation', body: { effectiveDirective: 'script-src-elem' } }]),
    });
    expect(list.status()).toBe(204);
    expect(
      (await request.post('/api/csp-report', { headers: { 'content-type': 'text/plain' }, data: 'x' })).status(),
    ).toBe(415);
    expect(
      (
        await request.post('/api/csp-report', {
          headers: { 'content-type': 'application/csp-report' },
          data: 'x'.repeat(20_000),
        })
      ).status(),
    ).toBe(413);
  });
});
