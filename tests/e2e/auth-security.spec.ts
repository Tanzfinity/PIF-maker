/**
 * Milestone 6 Stage 1 — authentication and application security, end to end against the
 * production build, local Supabase and the local Mailpit mailbox. Synthetic accounts only.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { linkFromMail, registerAccount, signInAs } from './support/auth';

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
    await page.goto(link);
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByTestId('organisation-name')).toHaveText('E2E Security');

    // The same link cannot be used again (single use).
    await page.context().clearCookies();
    await page.goto(link);
    await expect(page).toHaveURL(/\/sign-in\?error=link$/);
    await expect(page.getByTestId('link-error')).toBeVisible();

    // Registering the same address again gives the same answer as a new address.
    await fillRegistration(page, email, 'Someone else');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('status')).toHaveText(answer!);

    // Forged or malformed links are refused.
    for (const bad of ['/auth/confirm?token_hash=forged-token-hash&type=email', '/auth/confirm?type=email']) {
      await page.goto(bad);
      await expect(page).toHaveURL(/\/sign-in\?error=link$/);
    }
  });

  test('a confirmation link cannot redirect to another site', async ({ page }) => {
    const email = newEmail('redirect');
    await fillRegistration(page, email);
    const sent = new Date();
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('status')).toContainText('Check your email');
    const link = new URL(await linkFromMail(email, /Confirm/, sent));
    link.searchParams.set('next', '//evil.example/steal');
    await page.goto(link.toString());
    await expect(page).toHaveURL(/^http:\/\/localhost:3000\/dashboard$/);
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
    await page.goto(link);
    await expect(page).toHaveURL(/\/reset-password$/);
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
    await reuse.goto(link);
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
    const owner = await orgOf(ownerEmail);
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

    // The owner invites the invitee (server function; the invitation UI comes with team management).
    const token = randomBytes(32).toString('base64url');
    await db.query(`select public.create_invitation($1, $2, $3, 'editor', $4, 3600)`, [
      owner.orgId,
      owner.userId,
      inviteeEmail,
      createHash('sha256').update(token).digest('hex'),
    ]);

    // Someone else holding the link cannot use it.
    await strangerPage.goto(`/dashboard/invitations/accept?token=${token}`);
    await strangerPage.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(strangerPage.locator('p[role="alert"]')).toContainText('sent to a different e-mail address');
    await expect(strangerPage.getByTestId('switch-organisation')).toHaveCount(0);

    // The invitee accepts and keeps working in their own organisation.
    await page.goto(`/dashboard/invitations/accept?token=${token}`);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page.getByRole('status')).toContainText('You joined E2E Inviter as editor');
    await page.goto('/dashboard');
    await expect(page.getByTestId('organisation-name')).toHaveText('E2E Invitee');
    await page.goto('/dashboard/products');
    await expect(page.getByText('Inviter Secret Balm')).toHaveCount(0);

    // Used once only.
    await page.goto(`/dashboard/invitations/accept?token=${token}`);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page.locator('p[role="alert"]')).toContainText('already been used');

    // Switching is explicit and changes what the dashboard shows.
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
    const seen = new Set<string>();
    const measured: string[] = [];
    for (const path of ['/', '/register', '/sign-in', '/dashboard', '/dashboard/products', '/dashboard/settings']) {
      violations.length = 0;
      const res = await page.goto(path);
      const headers = res!.headers();
      const policy = headers['content-security-policy-report-only'];
      expect(policy).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]{20,}' 'strict-dynamic'/);
      expect(policy).toContain("object-src 'none'");
      expect(policy).toContain('report-uri /api/csp-report');
      expect(policy).not.toContain('unsafe-eval');
      expect(headers['reporting-endpoints']).toBe('csp="/api/csp-report"');
      // The enforced baseline stays in place.
      expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
      const nonce = /'nonce-([^']+)'/.exec(policy)![1];
      expect(seen.has(nonce)).toBe(false);
      seen.add(nonce);
      // Scripts rendered for this request carry this request's nonce, never another one.
      const nonces = await page.locator('script').evaluateAll((els) => els.map((e) => (e as HTMLScriptElement).nonce));
      expect(nonces.filter((n) => n && n !== nonce)).toEqual([]);
      await page.waitForTimeout(300);
      // Report-only: nothing is blocked. Prerendered shells carry no nonce yet; that is measured
      // here and recorded (Stage 1 report, D49), not hidden.
      expect(violations.every((v) => v.endsWith(' report'))).toBe(true);
      measured.push(
        `${path}: ${nonces.filter((n) => n === nonce).length}/${nonces.length} scripts with nonce, ${violations.length} reported`,
      );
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
