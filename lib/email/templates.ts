/**
 * Billing email templates (D31). Pure functions: data in, subject/text/HTML out. Facts only
 * (amounts, credits, dates, what happens next); no claims about products or documents. Every text
 * is checked by the wording detector in tests/unit/email-templates.test.ts.
 */
import { formatGBP } from '@/lib/payments/pricing';

export const BILLING_TEMPLATES = [
  'subscription_started',
  'subscription_renewed',
  'pack_purchased',
  'renewal_failed',
  'cancellation_scheduled',
  'subscription_ended',
  'refund_confirmed',
  'duplicate_subscription',
  'billing_review_alert',
] as const;
export type BillingTemplate = (typeof BILLING_TEMPLATES)[number];

/** Who receives each template: the organisation's owners and admins, or PIF Studio staff. */
export const TEMPLATE_AUDIENCE: Record<BillingTemplate, 'organisation_admins' | 'platform_admins'> = {
  subscription_started: 'organisation_admins',
  subscription_renewed: 'organisation_admins',
  pack_purchased: 'organisation_admins',
  renewal_failed: 'organisation_admins',
  cancellation_scheduled: 'organisation_admins',
  subscription_ended: 'organisation_admins',
  refund_confirmed: 'organisation_admins',
  duplicate_subscription: 'organisation_admins',
  billing_review_alert: 'platform_admins',
};

export type EmailData = {
  organisationName: string;
  appUrl: string;
  testMode: boolean;
  planName?: string;
  amountMinor?: number;
  credits?: number;
  creditsRemoved?: number;
  periodStart?: string | null;
  periodEnd?: string | null;
  reason?: string;
  reference?: string;
};

export type RenderedEmail = { subject: string; text: string; html: string };

const day = (iso: string | null | undefined) =>
  iso
    ? new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'Europe/London' }).format(new Date(iso))
    : 'the end of the current billing period';

function body(t: BillingTemplate, d: EmailData): { subject: string; lines: string[] } {
  const amount = d.amountMinor !== undefined ? formatGBP(d.amountMinor) : '';
  const billing = `${d.appUrl.replace(/\/$/, '')}/dashboard/credits`;
  switch (t) {
    case 'subscription_started':
      return {
        subject: `Your PIF Studio ${d.planName} has started`,
        lines: [
          `Thank you. We have received your payment of ${amount} for the ${d.planName}.`,
          `5 PIF generation credits are included for each monthly period. The current period runs from ${day(d.periodStart)} to ${day(d.periodEnd)}. Unused included credits expire at the end of each period.`,
          `You can see your credits, invoices and payment details at ${billing}.`,
        ],
      };
    case 'subscription_renewed':
      return {
        subject: `Your PIF Studio ${d.planName} has renewed`,
        lines: [
          `We have received your renewal payment of ${amount} for the ${d.planName}.`,
          `The new period runs from ${day(d.periodStart)} to ${day(d.periodEnd)}.`,
          `Details and invoices: ${billing}.`,
        ],
      };
    case 'pack_purchased':
      return {
        subject: `${d.credits} PIF credit${d.credits === 1 ? '' : 's'} added to your account`,
        lines: [
          `Thank you. We have received your payment of ${amount}, and ${d.credits} purchased credit${d.credits === 1 ? ' has' : 's have'} been added for ${d.organisationName}.`,
          'Purchased credits are used after any included subscription credits. They are kept if a subscription ends.',
          `Your balance and payment history: ${billing}.`,
        ],
      };
    case 'renewal_failed':
      return {
        subject: 'Your PIF Studio payment did not go through',
        lines: [
          `We could not take the renewal payment of ${amount} for the ${d.planName}.`,
          'Stripe will try again. To avoid an interruption, please check your card details using "Manage subscription" on the Credits and Subscription page.',
          `No new included credits are added until a payment succeeds. Your documents and purchased credits are not affected. ${billing}`,
        ],
      };
    case 'cancellation_scheduled':
      return {
        subject: 'Your PIF Studio subscription will end',
        lines: [
          `Your ${d.planName ?? 'subscription'} has been cancelled and will end on ${day(d.periodEnd)}. You will not be charged again.`,
          'Until then your included credits remain available. Afterwards your account continues as a free account: your documents, previously generated PIFs and purchased credits stay available.',
          `If this was a mistake, you can resume the subscription before that date: ${billing}.`,
        ],
      };
    case 'subscription_ended':
      return {
        subject: 'Your PIF Studio subscription has ended',
        lines: [
          `The subscription for ${d.organisationName} has ended, and no further payments will be taken.`,
          'Your documents, previously generated PIFs and purchased credits remain available in your free account.',
          `You can subscribe again at any time: ${billing}.`,
        ],
      };
    case 'refund_confirmed':
      return {
        subject: 'Your PIF Studio refund',
        lines: [
          `A refund has been issued to your original payment method. Refunds on this payment now total ${amount}. It may take 5 to 10 working days to appear.`,
          d.creditsRemoved
            ? `${d.creditsRemoved} unused credit${d.creditsRemoved === 1 ? ' has' : 's have'} been removed from your balance as a result. Credits already used are not affected.`
            : 'Your credit balance has been updated where needed.',
          `Details: ${billing}.`,
        ],
      };
    case 'duplicate_subscription':
      return {
        subject: 'A second PIF Studio subscription needs our attention',
        lines: [
          `We noticed that ${d.organisationName} has more than one active subscription. This can happen if checkout was completed twice.`,
          'Nothing has been cancelled. Our team will contact you to confirm which subscription to keep and will refund any duplicate payment. You do not need to do anything now.',
          `Your current subscription: ${billing}.`,
        ],
      };
    case 'billing_review_alert':
      return {
        subject: `[PIF Studio billing review] ${d.reason}`,
        lines: [
          `A billing event needs a staff review: ${d.reason}.`,
          `Organisation: ${d.organisationName}. Stripe reference: ${d.reference ?? 'none'}.`,
          'Nothing has been changed automatically. Review the audit log entry "billing.review_required" and decide with the customer.',
        ],
      };
  }
}

const escape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function renderBillingEmail(t: BillingTemplate, d: EmailData): RenderedEmail {
  const { subject, lines } = body(t, d);
  const testLine = d.testMode
    ? 'TEST MODE: this message relates to a Stripe test payment. No real money was taken.'
    : null;
  const footer = 'PIF Studio, billing. Payments are processed by Stripe.';
  const all = [...(testLine ? [testLine] : []), ...lines];
  const text = [...all, '', footer].join('\n\n');
  const html = [
    '<!doctype html><html><body style="font-family:Inter,Arial,sans-serif;color:#303C35;background:#F7F6F2;padding:24px">',
    '<div style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #E9EDE6;border-radius:8px;padding:24px">',
    ...all.map((l) => `<p style="margin:0 0 12px;line-height:1.5">${escape(l)}</p>`),
    `<p style="margin:24px 0 0;font-size:12px;color:#728575">${escape(footer)}</p>`,
    '</div></body></html>',
  ].join('');
  return { subject: d.testMode ? `[TEST] ${subject}` : subject, text, html };
}
