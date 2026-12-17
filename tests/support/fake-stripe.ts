/**
 * In-memory stand-in for the Stripe API used by the billing tests. Objects have the shape of the
 * pinned API version for the fields the application reads. Webhook signatures are produced and
 * verified with the real Stripe library, so signature handling is tested for real.
 */
import { randomBytes } from 'node:crypto';
import Stripe from 'stripe';
import {
  STRIPE_API_VERSION,
  WEBHOOK_TOLERANCE_SECONDS,
  type CheckoutSession,
  type Charge,
  type Dispute,
  type Invoice,
  type Price,
  type StripeApi,
  type StripeEvent,
  type Subscription,
} from '@/lib/payments/stripe';

export const rid = (prefix: string) => `${prefix}_${randomBytes(12).toString('hex')}`;
export const unix = (iso: string | Date) => Math.floor(new Date(iso).getTime() / 1000);

const real = new Stripe('sk_test_placeholder', { apiVersion: STRIPE_API_VERSION });

type Any = Record<string, unknown>;

export class FakeStripe implements StripeApi {
  sessions = new Map<string, Any>();
  subscriptions = new Map<string, Any>();
  invoices = new Map<string, Any>();
  charges = new Map<string, Any>();
  disputes = new Map<string, Any>();
  prices = new Map<string, Any>();
  createdSessions: { params: Stripe.Checkout.SessionCreateParams; idempotencyKey: string }[] = [];
  createdCustomers: { params: Stripe.CustomerCreateParams; idempotencyKey: string; id: string }[] = [];
  /** Makes the next retrieve of any object fail once (simulates a Stripe outage). */
  failNextRetrieve = false;

  constructor(public readonly webhookSecret = 'whsec_testsecret') {}

  // --- webhook helpers ------------------------------------------------------
  constructEvent(raw: string, signature: string, secret: string): StripeEvent {
    return real.webhooks.constructEvent(raw, signature, secret, WEBHOOK_TOLERANCE_SECONDS);
  }

  /** A signed webhook delivery for `type`, whose payload is a snapshot of the object. */
  delivery(
    type: string,
    object: Any,
    opts: { livemode?: boolean; eventId?: string; timestamp?: number; secret?: string } = {},
  ) {
    const payload = JSON.stringify({
      id: opts.eventId ?? rid('evt'),
      object: 'event',
      api_version: STRIPE_API_VERSION,
      created: Math.floor(Date.now() / 1000),
      livemode: opts.livemode ?? false,
      pending_webhooks: 1,
      request: { id: null, idempotency_key: null },
      type,
      data: { object },
    });
    const signature = real.webhooks.generateTestHeaderString({
      payload,
      secret: opts.secret ?? this.webhookSecret,
      timestamp: opts.timestamp,
    });
    return { payload, signature };
  }

  // --- object factories -----------------------------------------------------
  addPrice(
    id: string,
    p: {
      unit_amount: number;
      interval?: 'month' | 'year';
      tax_behavior?: string;
      active?: boolean;
      currency?: string;
      livemode?: boolean;
    },
  ) {
    this.prices.set(id, {
      id,
      object: 'price',
      active: p.active ?? true,
      currency: p.currency ?? 'gbp',
      unit_amount: p.unit_amount,
      tax_behavior: p.tax_behavior ?? 'inclusive',
      recurring: p.interval ? { interval: p.interval } : null,
      livemode: p.livemode ?? false,
    });
  }

  packSession(o: {
    customer: string;
    org: string;
    priceId: string;
    amount: number;
    paymentStatus?: 'paid' | 'unpaid';
    status?: 'complete' | 'open' | 'expired';
    id?: string;
  }) {
    const id = o.id ?? rid('cs_test');
    const s = {
      id,
      object: 'checkout.session',
      mode: 'payment',
      status: o.status ?? 'complete',
      payment_status: o.paymentStatus ?? 'paid',
      customer: o.customer,
      client_reference_id: o.org,
      metadata: { organisation_id: o.org, customer_type: 'consumer', ip_country: 'GB' },
      line_items: { object: 'list', data: [{ id: rid('li'), price: { id: o.priceId }, quantity: 1 }] },
      amount_subtotal: o.amount,
      amount_total: o.amount,
      total_details: { amount_tax: 0 },
      currency: 'gbp',
      customer_details: { address: { country: 'GB' }, tax_ids: [] },
      payment_intent: rid('pi'),
      subscription: null,
      livemode: false,
      created: Math.floor(Date.now() / 1000),
      url: `https://checkout.stripe.test/${id}`,
    };
    this.sessions.set(id, s);
    return s;
  }

  subscription(o: {
    customer: string;
    org?: string;
    priceId: string;
    anchor: string;
    periodEnd: string;
    status?: string;
    id?: string;
  }) {
    const id = o.id ?? rid('sub');
    const s = {
      id,
      object: 'subscription',
      customer: o.customer,
      metadata: o.org ? { organisation_id: o.org } : {},
      status: o.status ?? 'active',
      billing_cycle_anchor: unix(o.anchor),
      cancel_at_period_end: false,
      cancel_at: null,
      canceled_at: null,
      created: unix(o.anchor),
      items: {
        object: 'list',
        data: [
          {
            id: rid('si'),
            price: { id: o.priceId },
            quantity: 1,
            current_period_start: unix(o.anchor),
            current_period_end: unix(o.periodEnd),
          },
        ],
      },
    };
    this.subscriptions.set(id, s);
    return s;
  }

  subscriptionSession(o: { customer: string; org: string; subscription: string; id?: string }) {
    const id = o.id ?? rid('cs_test');
    const s = {
      id,
      object: 'checkout.session',
      mode: 'subscription',
      status: 'complete',
      payment_status: 'paid',
      customer: o.customer,
      client_reference_id: o.org,
      metadata: { organisation_id: o.org },
      line_items: { object: 'list', data: [] },
      amount_subtotal: 0,
      amount_total: 0,
      currency: 'gbp',
      payment_intent: null,
      subscription: o.subscription,
      livemode: false,
      created: Math.floor(Date.now() / 1000),
      url: null,
    };
    this.sessions.set(id, s);
    return s;
  }

  invoice(o: {
    subscription: string;
    priceId: string;
    start: string;
    end: string;
    amount: number;
    status?: 'paid' | 'open';
    id?: string;
    billingReason?: 'subscription_create' | 'subscription_cycle' | 'subscription_update' | 'manual';
    /**
     * Stage 7.4a: explicit lines, e.g. a proration credit and debit after a plan or anchor change
     * made in Stripe. `proration` is `parent.subscription_item_details.proration` of the pinned API.
     */
    lines?: { priceId: string; start: string; end: string; amount: number; proration?: boolean }[];
  }) {
    const id = o.id ?? rid('in');
    const pi = rid('pi');
    const lineData = o.lines
      ? o.lines.map((l) => ({
          id: rid('il'),
          amount: l.amount,
          parent: {
            type: 'subscription_item_details',
            subscription_item_details: {
              proration: l.proration ?? false,
              proration_details: { credited_items: null },
              subscription: o.subscription,
              subscription_item: rid('si'),
            },
          },
          pricing: { type: 'price_details', price_details: { price: l.priceId } },
          period: { start: unix(l.start), end: unix(l.end) },
        }))
      : [
          {
            id: rid('il'),
            pricing: { type: 'price_details', price_details: { price: o.priceId } },
            period: { start: unix(o.start), end: unix(o.end) },
          },
        ];
    const inv = {
      id,
      object: 'invoice',
      status: o.status ?? 'paid',
      billing_reason: o.billingReason ?? 'subscription_cycle',
      amount_due: o.amount,
      parent: { type: 'subscription_details', subscription_details: { subscription: o.subscription } },
      lines: { object: 'list', data: lineData },
      subtotal: o.amount,
      total: o.amount,
      total_taxes: [],
      currency: 'gbp',
      customer_address: { country: 'GB' },
      customer_tax_ids: [],
      payments: {
        object: 'list',
        data: [
          { status: o.status === 'open' ? 'open' : 'paid', payment: { type: 'payment_intent', payment_intent: pi } },
        ],
      },
      status_transitions: { paid_at: o.status === 'open' ? null : Math.floor(Date.now() / 1000) },
      created: unix(o.start),
    };
    this.invoices.set(id, inv);
    return inv;
  }

  charge(o: { paymentIntent: string; amountRefunded: number; id?: string; customer?: string }) {
    const id = o.id ?? rid('ch');
    const c = {
      id,
      object: 'charge',
      payment_intent: o.paymentIntent,
      amount_refunded: o.amountRefunded,
      customer: o.customer ?? null,
    };
    this.charges.set(id, c);
    return c;
  }

  dispute(o: { paymentIntent: string; charge: string; status: string; id?: string }) {
    const id = o.id ?? rid('dp');
    const d = { id, object: 'dispute', payment_intent: o.paymentIntent, charge: o.charge, status: o.status };
    this.disputes.set(id, d);
    return d;
  }

  // --- StripeApi ------------------------------------------------------------
  private get<T>(map: Map<string, Any>, id: string): Promise<T> {
    if (this.failNextRetrieve) {
      this.failNextRetrieve = false;
      return Promise.reject(new Error('stripe unavailable'));
    }
    const v = map.get(id);
    if (!v) return Promise.reject(new Error(`no such object ${id}`));
    return Promise.resolve(structuredClone(v) as T);
  }
  retrieveCheckoutSession = (id: string) => this.get<CheckoutSession>(this.sessions, id);
  retrieveSubscription = (id: string) => this.get<Subscription>(this.subscriptions, id);
  retrieveInvoice = (id: string) => this.get<Invoice>(this.invoices, id);
  retrieveCharge = (id: string) => this.get<Charge>(this.charges, id);
  retrieveDispute = (id: string) => this.get<Dispute>(this.disputes, id);
  retrievePrice = (id: string) => this.get<Price>(this.prices, id);
  listCompletedCheckoutSessions = async (after: number) =>
    [...this.sessions.values()].filter(
      (s) => s.status === 'complete' && (s.created as number) >= after,
    ) as unknown as CheckoutSession[];
  listPaidInvoices = async (after: number) =>
    [...this.invoices.values()].filter(
      (i) => i.status === 'paid' && (i.created as number) >= after,
    ) as unknown as Invoice[];
  listLiveSubscriptions = async (customer: string) =>
    [...this.subscriptions.values()]
      .filter((x) => x.customer === customer && !['canceled', 'incomplete_expired'].includes(x.status as string))
      .map((x) => ({ id: x.id as string, status: x.status as string }));

  createCustomer = async (params: Stripe.CustomerCreateParams, idempotencyKey: string) => {
    const prior = this.createdCustomers.find((c) => c.idempotencyKey === idempotencyKey);
    if (prior) return { id: prior.id };
    const id = rid('cus');
    this.createdCustomers.push({ params, idempotencyKey, id });
    return { id };
  };
  createCheckoutSession = async (params: Stripe.Checkout.SessionCreateParams, idempotencyKey: string) => {
    const prior = this.createdSessions.findIndex((c) => c.idempotencyKey === idempotencyKey);
    const id = prior >= 0 ? ((this.createdSessions[prior].params as Any).__id as string) : rid('cs_test');
    if (prior < 0) this.createdSessions.push({ params: { ...params, __id: id } as never, idempotencyKey });
    const s = {
      id,
      url: `https://checkout.stripe.test/${id}`,
      livemode: false,
      expires_at: params.expires_at ?? 0,
      status: 'open',
    };
    this.sessions.set(id, {
      ...s,
      mode: params.mode,
      customer: params.customer,
      client_reference_id: params.client_reference_id,
    });
    return s;
  };
  createPortalSession = async (params: Stripe.BillingPortal.SessionCreateParams) => ({
    url: `https://billing.stripe.test/${params.customer}`,
  });
  expiredSessions: string[] = [];
  expireCheckoutSession = async (id: string) => {
    const s = this.sessions.get(id);
    if (!s || s.status !== 'open') throw new Error(`session ${id} is not open`);
    s.status = 'expired';
    this.expiredSessions.push(id);
    return { id, status: 'expired' };
  };
}
