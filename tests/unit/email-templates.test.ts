/** D31: billing email templates and the test-only transport guard. */
import { describe, expect, it } from 'vitest';
import { serverEnvSchema } from '@/lib/config';
import { BILLING_TEMPLATES, PLAN_CHANGE_TEMPLATES, renderBillingEmail, TEMPLATE_AUDIENCE } from '@/lib/email/templates';
import { billingEmailPayloadSchema } from '@/lib/payments/emails';
import { findStatusAssertions } from '@/lib/regulatory/status';

const data = {
  organisationName: 'Example <Botanicals> & Co',
  appUrl: 'http://localhost:3000',
  testMode: true,
  planName: 'monthly plan',
  amountMinor: 645,
  credits: 5,
  creditsRemoved: 2,
  periodStart: '2027-01-01T00:00:00Z',
  periodEnd: '2027-02-01T00:00:00Z',
  reason: 'payment dispute opened',
  reference: 'dp_123',
  fromPlanName: 'Starter plan',
  toPlanName: 'Basic plan',
  effectiveAt: '2027-02-01T00:00:00Z',
};

describe('billing email templates', () => {
  it.each([...BILLING_TEMPLATES, ...PLAN_CHANGE_TEMPLATES])(
    '%s renders completely, marks test mode and asserts nothing',
    (t) => {
      const e = renderBillingEmail(t, data);
      expect(e.subject.startsWith('[TEST] ')).toBe(true);
      expect(e.text).toContain('TEST MODE');
      for (const part of [e.subject, e.text]) {
        expect(part).not.toMatch(/undefined|null|NaN|\[object/);
        expect(findStatusAssertions(part), part).toEqual([]);
      }
      expect(e.html).not.toContain('<Botanicals>'); // escaped
    },
  );

  it('live-mode rendering carries no test marker; amounts are formatted in pounds', () => {
    const e = renderBillingEmail('pack_purchased', { ...data, testMode: false });
    expect(e.subject).toBe('5 PIF credits added to your account');
    expect(e.text).toContain('£6.45');
    expect(e.text).not.toContain('TEST MODE');
  });

  it('staff alerts go to platform admins only; everything else to organisation owners and admins', () => {
    expect(
      Object.entries(TEMPLATE_AUDIENCE)
        .filter(([, a]) => a === 'platform_admins')
        .map(([t]) => t),
    ).toEqual(['billing_review_alert']);
  });
});

describe('Stage 7.4b plan-change templates (OD-3, D78)', () => {
  it('cannot be queued as billing e-mails: the job schema refuses them until D78 is approved', () => {
    for (const t of PLAN_CHANGE_TEMPLATES) {
      expect((BILLING_TEMPLATES as readonly string[]).includes(t)).toBe(false);
      expect(billingEmailPayloadSchema.safeParse({ template: t, object: 'req_1' }).success).toBe(false);
    }
  });

  it('never show a requested plan as active and state that nothing is charged now', () => {
    const e = renderBillingEmail('plan_change_requested', data);
    expect(e.text).toContain('Nothing is charged now');
    expect(e.text).toContain('Starter plan');
    expect(e.text).toContain('1 February 2027');
  });
});

describe('email transport configuration', () => {
  const base = {
    NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'a'.repeat(20),
    SUPABASE_SERVICE_ROLE_KEY: 'b'.repeat(20),
    APP_URL: 'http://localhost:3000',
    JOBS_SIGNING_SECRET: 'x'.repeat(32),
    CRON_SECRET: 'y'.repeat(32),
  };
  it('defaults to recording only, and accepts the local test mailbox', () => {
    expect(serverEnvSchema.parse(base).EMAIL_TRANSPORT).toBe('none');
    expect(serverEnvSchema.safeParse({ ...base, EMAIL_TRANSPORT: 'mailpit' }).success).toBe(true);
  });
  it('refuses a non-local test mailbox and any unknown transport', () => {
    expect(
      serverEnvSchema.safeParse({ ...base, EMAIL_TRANSPORT: 'mailpit', EMAIL_TEST_URL: 'https://mail.example.com' })
        .success,
    ).toBe(false);
    expect(serverEnvSchema.safeParse({ ...base, EMAIL_TRANSPORT: 'resend' }).success).toBe(false);
  });
});
