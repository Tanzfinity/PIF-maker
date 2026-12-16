/**
 * Shared end-to-end helpers for authentication (Milestone 6 Stage 1). E-mail confirmation is on,
 * so a new account is only usable after following the link delivered to the local Mailpit
 * mailbox (the Supabase CLI's mail catcher; never a real mail service).
 */
import { expect, type Page } from '@playwright/test';

const MAILPIT = process.env.MAILPIT_URL ?? 'http://127.0.0.1:54324';

type MailSummary = { ID: string; Subject: string; Created: string };

/** Waits for the newest message to `to` whose subject matches, and returns its first app link. */
export async function linkFromMail(to: string, subject: RegExp, after?: Date): Promise<string> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
    if (res.ok) {
      const { messages } = (await res.json()) as { messages: MailSummary[] };
      const match = messages.find(
        (m) => subject.test(m.Subject) && (!after || new Date(m.Created).getTime() >= after.getTime() - 1000),
      );
      if (match) {
        const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${match.ID}`)).json()) as { HTML: string };
        const href = /href="([^"]*\/auth\/confirm\?[^"]+)"/.exec(msg.HTML)?.[1];
        if (!href) throw new Error('no confirmation link in the message');
        return href.replace(/&amp;/g, '&');
      }
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`no "${subject}" message for ${to}`);
}

/**
 * Submits the filled registration form, checks the non-committal answer, follows the
 * confirmation link from Mailpit and lands on the dashboard (signed in).
 */
export async function submitRegistrationAndConfirm(page: Page, email: string) {
  const sent = new Date();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('status')).toContainText('Check your email');
  await followLink(page, await linkFromMail(email, /Confirm your PIF Studio account/, sent));
  await expect(page).toHaveURL(/\/dashboard$/);
}

/**
 * Opens an e-mail link and presses the button on the confirmation page (decision D50: opening
 * the link alone verifies nothing).
 */
export async function followLink(page: Page, link: string) {
  await page.goto(link);
  await expect(page).toHaveURL(/\/auth\/confirm\?/);
  await page.getByRole('button', { name: /Confirm and sign in|Continue to reset password/ }).click();
  // The link itself ends in `next=/dashboard`: wait until the action has run and the browser left.
  await page.waitForURL((url) => url.pathname !== '/auth/confirm');
}

/** Fills and submits the registration form and confirms the address. */
export async function registerAccount(page: Page, opts: { email: string; password: string; business: string }) {
  await page.goto('/register');
  await page.getByRole('textbox', { name: 'Business name' }).fill(opts.business);
  await page.getByRole('textbox', { name: 'Email' }).fill(opts.email);
  await page
    .getByLabel(/Password/)
    .and(page.locator(':visible'))
    .fill(opts.password);
  await submitRegistrationAndConfirm(page, opts.email);
}

export async function signInAs(page: Page, email: string, password: string) {
  await page.goto('/sign-in');
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByLabel('Password').and(page.locator(':visible')).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}
