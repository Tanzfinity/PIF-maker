/**
 * Billing emails (D31): queued by the webhook handlers as `billing_email` jobs and sent by the job
 * runner. The job key `email:{template}:{object}` makes each email unique per Stripe object, so
 * duplicate or late webhooks never send it twice. Payloads hold identifiers and amounts only;
 * recipient addresses are looked up at send time and never stored or logged.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { JobError, type ClaimedJob } from '@/lib/jobs/errors';
import { fault } from '@/lib/jobs/faults';
import { BILLING_TEMPLATES, renderBillingEmail, TEMPLATE_AUDIENCE, type BillingTemplate } from '@/lib/email/templates';
import { deliver, type EmailTransportConfig } from '@/lib/email/transport';

export const billingEmailPayloadSchema = z.object({
  template: z.enum(BILLING_TEMPLATES),
  object: z.string().min(1).max(200),
  plan: z.string().max(80).optional(),
  amount_minor: z.number().int().nonnegative().optional(),
  credits: z.number().int().nonnegative().optional(),
  credits_removed: z.number().int().nonnegative().optional(),
  period_start: z.string().nullable().optional(),
  period_end: z.string().nullable().optional(),
  reason: z.string().max(200).optional(),
});
export type BillingEmailPayload = z.infer<typeof billingEmailPayloadSchema>;

export const PLAN_NAMES: Record<string, string> = {
  plan_starter: 'Starter plan',
  plan_basic: 'Basic plan',
  plan_professional: 'Professional plan',
  plan_business: 'Business plan',
  plan_monthly: 'monthly plan',
  plan_annual: 'annual plan',
};

/** Queues one billing email. Idempotent per template and Stripe object. */
export async function queueBillingEmail(
  db: SupabaseClient,
  organisationId: string | null,
  payload: BillingEmailPayload,
): Promise<void> {
  const p = billingEmailPayloadSchema.parse(payload);
  const { error } = await db.rpc('enqueue_job', {
    p_kind: 'billing_email',
    p_org: organisationId,
    p_payload: p,
    p_key: deliveryKey(p.template, p.object),
    // Explicit lease (Stage 4 condition 2): the send itself is bounded well inside it.
    p_timeout_seconds: 30,
  });
  if (error) throw new Error(`enqueue billing email: ${error.message}`);
}

export type BillingEmailDeps = {
  db: SupabaseClient;
  transport: EmailTransportConfig;
  appUrl: string;
  testMode: boolean;
};

export async function sendBillingEmail(job: ClaimedJob, deps: BillingEmailDeps): Promise<Record<string, unknown>> {
  const parsed = billingEmailPayloadSchema.safeParse(job.payload);
  if (!parsed.success) throw new JobError('INVALID_PAYLOAD', 'billing email payload is invalid', false);
  const p = parsed.data;
  const template: BillingTemplate = p.template;
  const audience = TEMPLATE_AUDIENCE[template];

  let organisationName = 'your organisation';
  if (job.organisation_id) {
    const { data } = await deps.db.from('organisations').select('name').eq('id', job.organisation_id).maybeSingle();
    if (data?.name) organisationName = data.name as string;
  }
  if (audience === 'organisation_admins' && !job.organisation_id) {
    throw new JobError('NO_ORGANISATION', 'customer email without an organisation', false);
  }
  const { data: rows, error } = await deps.db.rpc('billing_email_recipients', {
    p_org: job.organisation_id,
    p_audience: audience,
  });
  if (error) throw new JobError('RECIPIENTS', 'could not read recipients');
  const to = ((rows as { email: string }[] | null) ?? []).map((r) => r.email);

  const email = renderBillingEmail(template, {
    organisationName,
    appUrl: deps.appUrl,
    testMode: deps.testMode,
    planName: p.plan ? (PLAN_NAMES[p.plan] ?? p.plan) : undefined,
    amountMinor: p.amount_minor,
    credits: p.credits,
    creditsRemoved: p.credits_removed,
    periodStart: p.period_start,
    periodEnd: p.period_end,
    reason: p.reason,
    reference: p.object,
  });
  // Delivery record (Stage 4.5, condition 2): 'sending' before the transport, 'accepted' right
  // after it. A retry after acceptance sends nothing. A retry after an unknown outcome (the worker
  // died between the transport call and the marker) sends again and is flagged possible_duplicate:
  // without provider idempotency, exactly-once delivery cannot be guaranteed.
  const key = deliveryKey(template, p.object);
  const begun = await deps.db.rpc('begin_email_delivery', {
    p_key: key,
    p_org: job.organisation_id,
    p_template: template,
    p_object: p.object,
    p_transport: deps.transport.transport,
  });
  if (begun.error) throw new JobError('DELIVERY_RECORD', 'could not record the email delivery');
  if (begun.data === 'accepted') {
    return { template, recipients: to.length, sent: 0, transport: deps.transport.transport, already_accepted: true };
  }
  const possibleDuplicate = begun.data === 'resend' && deps.transport.transport !== 'none';
  await fault('email:before-send');
  const delivery = await deliver(deps.transport, to, email, key);
  await fault('email:after-send');
  const rec = await deps.db.rpc('mark_email_accepted', {
    p_key: key,
    p_recipients: to.length,
    p_provider_message_id: delivery.providerMessageId,
    p_audience: audience,
    p_possible_duplicate: possibleDuplicate,
  });
  if (rec.error) throw new JobError('AUDIT', 'could not record the email');
  return {
    template,
    recipients: to.length,
    sent: delivery.recipients,
    transport: deps.transport.transport,
    ...(possibleDuplicate ? { possible_duplicate: true } : {}),
  };
}

/** Deterministic per e-mail: one template, one Stripe object. At most 256 characters. */
export function deliveryKey(template: BillingTemplate, object: string): string {
  return `email:${template}:${object}`;
}
