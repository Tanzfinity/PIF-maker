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
  type InvoiceLinePage,
  type Price,
  type StripeApi,
  type SchedulePhasesUpdate,
  type StripeEvent,
  type Subscription,
  type SubscriptionSchedule,
} from '@/lib/payments/stripe';

let idSeed: { n: number } | null = null;
/**
 * Stage 7.4b O-1 (O-T6): ids from a seeded counter, so that two runs of the same scenario (R and N)
 * get the same Stripe ids. `null` restores random ids (the default).
 */
export function seedIds(seed: number | null) {
  idSeed = seed === null ? null : { n: seed * 1_000_000 };
}
export const rid = (prefix: string) =>
  idSeed ? `${prefix}_s${(idSeed.n++).toString(16).padStart(16, '0')}` : `${prefix}_${randomBytes(12).toString('hex')}`;
export const unix = (iso: string | Date) => Math.floor(new Date(iso).getTime() / 1000);

/** Adds whole UTC months to unix seconds (Stripe's monthly calendar, end-of-month clamped). */
export function addMonthsUnix(t: number, months: number): number {
  const d = new Date(t * 1000);
  const day = d.getUTCDate();
  const target = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()),
  );
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return Math.floor(target.getTime() / 1000);
}

/** A Stripe API error with an HTTP status (a definite refusal), as the SDK raises it. */
export class FakeStripeError extends Error {
  type = 'StripeInvalidRequestError';
  constructor(
    message: string,
    public readonly statusCode = 400,
  ) {
    super(message);
  }
}
/** A connection failure: the request may or may not have reached Stripe (no HTTP status). */
export class FakeStripeConnectionError extends Error {
  type = 'StripeConnectionError';
}

export type ScheduleOp = 'create' | 'update' | 'release' | 'retrieveSchedule' | 'list';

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
  // --- Stage 7.4b: subscription schedules (fake only; no real Stripe call, gate G-2) ---------
  schedules = new Map<string, Any>();
  /** Every schedule call, in order, for assertions (including refused ones). */
  scheduleCalls: { op: ScheduleOp; id?: string; key?: string; params?: unknown }[] = [];
  /** Errors to throw on the next call of an operation (one per call, in order). */
  scheduleFailures: Partial<Record<ScheduleOp, Error[]>> = {};
  /** The next create succeeds at "Stripe" but its response is lost (connection error). */
  loseNextCreateResponse = false;
  /** The next update succeeds at "Stripe" but its response is lost (connection error). */
  loseNextUpdateResponse = false;
  private scheduleByKey = new Map<string, Any>();
  // --- Stage 7.4b Option O-1 (§12.5): embedded line page and line listing ---------------------
  /** The embedded `lines` of a retrieved invoice hold at most this many lines (Stripe: 10). */
  embeddedLineLimit = 10;
  /** Page size of `listInvoiceLines` (Stripe: the requested limit, 100). */
  linePageSize = 100;
  /** Every `listInvoiceLines` call, in order. */
  lineListCalls: { id: string; startingAfter: string | null }[] = [];
  /** Fault: a Stripe error on the n-th listing call (1-based) of each listing, counted per invoice. */
  lineListErrorOnPage: number | null = null;
  /** Fault modes: a per-invoice pager replacing the regular listing (see `lineFaultPager`). */
  linePagers = new Map<string, (startingAfter: string | null, call: number) => InvoiceLinePage>();
  private lineCallsByInvoice = new Map<string, number>();
  /** Stripe's clock for schedule timestamps (tests align it with the database clock). */
  clock: () => number = () => Math.floor(Date.now() / 1000);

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
      created: this.clock(),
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
      schedule: null,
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
      created: this.clock(),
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
      status_transitions: { paid_at: o.status === 'open' ? null : this.clock() },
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
  /**
   * The stored invoice holds every line; the retrieved copy embeds at most `embeddedLineLimit`
   * of them with `has_more`, as Stripe does. A stored `has_more: true` is kept as set.
   */
  retrieveInvoice = async (id: string) => {
    const inv = await this.get<Invoice>(this.invoices, id);
    const list = inv.lines as unknown as { data: unknown[]; has_more?: boolean } | undefined;
    if (list && Array.isArray(list.data)) {
      const more = list.data.length > this.embeddedLineLimit || list.has_more === true;
      list.data = list.data.slice(0, this.embeddedLineLimit);
      list.has_more = more;
    }
    return inv;
  };
  /** Pages every stored line with `linePageSize` and `startingAfter`, or a fault pager's pages. */
  listInvoiceLines = async (id: string, startingAfter: string | null): Promise<InvoiceLinePage> => {
    this.lineListCalls.push({ id, startingAfter });
    const call = (this.lineCallsByInvoice.get(id) ?? 0) + 1;
    this.lineCallsByInvoice.set(id, startingAfter === null ? 1 : call);
    const n = startingAfter === null ? 1 : call;
    if (this.lineListErrorOnPage !== null && n === this.lineListErrorOnPage) {
      throw new FakeStripeError(`line listing failed on page ${n}`, 500);
    }
    const pager = this.linePagers.get(id);
    if (pager) return structuredClone(pager(startingAfter, n));
    const stored = this.invoices.get(id);
    if (!stored) throw new Error(`no such object ${id}`);
    const all = ((stored.lines as { data?: { id: string }[] } | undefined)?.data ?? []) as { id: string }[];
    const from = startingAfter === null ? 0 : all.findIndex((l) => l.id === startingAfter) + 1;
    const data = all.slice(from, from + this.linePageSize);
    return structuredClone({
      data: data as unknown as InvoiceLinePage['data'],
      has_more: from + data.length < all.length,
    });
  };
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

  // --- Stage 7.4b schedule API --------------------------------------------------------------
  private failIfQueued(op: ScheduleOp) {
    const e = this.scheduleFailures[op]?.shift();
    if (e) throw e;
  }
  private item(sub: Any) {
    return (sub.items as { data: Any[] }).data[0] as Any & {
      price: { id: string };
      current_period_start: number;
      current_period_end: number;
    };
  }
  private subOrThrow(id: string) {
    const sub = this.subscriptions.get(id);
    if (!sub) throw new FakeStripeError(`No such subscription: ${id}`, 404);
    return sub;
  }

  retrieveSubscriptionSchedule = async (id: string) => {
    this.scheduleCalls.push({ op: 'retrieveSchedule', id });
    this.failIfQueued('retrieveSchedule');
    const v = this.schedules.get(id);
    if (!v) throw new FakeStripeError(`No such subscription_schedule: ${id}`, 404);
    return structuredClone(v) as unknown as SubscriptionSchedule;
  };

  createScheduleFromSubscription = async (
    subscriptionId: string,
    metadata: { pif_request_id: string; organisation_id: string },
    idempotencyKey: string,
  ) => {
    this.scheduleCalls.push({ op: 'create', id: subscriptionId, key: idempotencyKey, params: metadata });
    this.failIfQueued('create');
    const prior = this.scheduleByKey.get(`create:${idempotencyKey}`);
    if (prior) return structuredClone(prior) as unknown as SubscriptionSchedule;
    const sub = this.subOrThrow(subscriptionId);
    if (sub.schedule) throw new FakeStripeError('The subscription is already attached to a schedule');
    if (['canceled', 'incomplete_expired'].includes(sub.status as string)) {
      throw new FakeStripeError('The subscription is not active');
    }
    const it = this.item(sub);
    const id = rid('sub_sched');
    const sched: Any = {
      id,
      object: 'subscription_schedule',
      livemode: false,
      created: this.clock(),
      customer: sub.customer,
      subscription: sub.id,
      status: 'active',
      end_behavior: 'release',
      metadata: { ...metadata },
      released_at: null,
      released_subscription: null,
      canceled_at: null,
      completed_at: null,
      current_phase: { start_date: it.current_period_start, end_date: it.current_period_end },
      phases: [
        {
          start_date: it.current_period_start,
          end_date: it.current_period_end,
          items: [{ price: it.price.id, quantity: 1 }],
          proration_behavior: 'create_prorations',
          metadata: {},
        },
      ],
    };
    this.schedules.set(id, sched);
    sub.schedule = id;
    this.scheduleByKey.set(`create:${idempotencyKey}`, sched);
    if (this.loseNextCreateResponse) {
      this.loseNextCreateResponse = false;
      throw new FakeStripeConnectionError('connection reset after create');
    }
    return structuredClone(sched) as unknown as SubscriptionSchedule;
  };

  updateSchedulePhases = async (id: string, params: SchedulePhasesUpdate, idempotencyKey: string) => {
    this.scheduleCalls.push({ op: 'update', id, key: idempotencyKey, params });
    this.failIfQueued('update');
    const prior = this.scheduleByKey.get(`update:${idempotencyKey}`);
    if (prior) return structuredClone(prior) as unknown as SubscriptionSchedule;
    const sched = this.schedules.get(id);
    if (!sched) throw new FakeStripeError(`No such subscription_schedule: ${id}`, 404);
    if (!['active', 'not_started'].includes(sched.status as string)) {
      throw new FakeStripeError(`You cannot update a subscription schedule in the ${sched.status} status`);
    }
    if (params.end_behavior) sched.end_behavior = params.end_behavior;
    if (params.phases) {
      let prevEnd: number | null = null;
      sched.phases = params.phases.map((ph) => {
        const start = typeof ph.start_date === 'number' ? ph.start_date : (prevEnd as number);
        const end =
          typeof ph.end_date === 'number'
            ? ph.end_date
            : ph.duration
              ? addMonthsUnix(
                  start,
                  ph.duration.interval === 'year'
                    ? 12 * (ph.duration.interval_count ?? 1)
                    : (ph.duration.interval_count ?? 1),
                )
              : null;
        prevEnd = end;
        return {
          start_date: start,
          end_date: end,
          items: (ph.items ?? []).map((i) => ({ price: i.price, quantity: i.quantity ?? 1 })),
          proration_behavior: ph.proration_behavior ?? params.proration_behavior ?? 'create_prorations',
          billing_cycle_anchor: (ph as { billing_cycle_anchor?: string }).billing_cycle_anchor ?? null,
          metadata: ph.metadata ?? {},
        };
      });
      const first = (sched.phases as Any[])[0];
      sched.current_phase = { start_date: first.start_date, end_date: first.end_date };
    }
    this.scheduleByKey.set(`update:${idempotencyKey}`, sched);
    if (this.loseNextUpdateResponse) {
      this.loseNextUpdateResponse = false;
      throw new FakeStripeConnectionError('connection reset after update');
    }
    return structuredClone(sched) as unknown as SubscriptionSchedule;
  };

  releaseSchedule = async (id: string, idempotencyKey: string) => {
    this.scheduleCalls.push({ op: 'release', id, key: idempotencyKey });
    this.failIfQueued('release');
    const prior = this.scheduleByKey.get(`release:${idempotencyKey}`);
    if (prior) return structuredClone(prior) as unknown as SubscriptionSchedule;
    const sched = this.schedules.get(id);
    if (!sched) throw new FakeStripeError(`No such subscription_schedule: ${id}`, 404);
    if (!['active', 'not_started'].includes(sched.status as string)) {
      throw new FakeStripeError(
        `You cannot release a subscription schedule that is currently in the ${sched.status} status`,
      );
    }
    this.detachSchedule(sched, 'released');
    this.scheduleByKey.set(`release:${idempotencyKey}`, sched);
    return structuredClone(sched) as unknown as SubscriptionSchedule;
  };

  listCustomerSchedules = async (customer: string) => {
    this.scheduleCalls.push({ op: 'list', id: customer });
    this.failIfQueued('list');
    return [...this.schedules.values()]
      .filter((x) => x.customer === customer)
      .map((x) => structuredClone(x)) as unknown as SubscriptionSchedule[];
  };

  /** Stripe-side release, cancellation or abort (no API call by the application). */
  detachSchedule(sched: Any, status: 'released' | 'canceled' | 'aborted' | 'completed') {
    const subId = sched.subscription as string | null;
    sched.status = status;
    if (status === 'released' || status === 'completed') {
      sched.released_at = this.clock();
      sched.released_subscription = subId;
    }
    if (status === 'canceled' || status === 'aborted') sched.canceled_at = this.clock();
    sched.subscription = null;
    if (subId) {
      const sub = this.subscriptions.get(subId);
      if (sub && sub.schedule === sched.id) sub.schedule = null;
    }
  }

  /**
   * Renewal of a subscription at its period end. With a schedule attached whose next phase starts
   * at the boundary, the subscription moves to that phase's price (what Stripe did in P14); the
   * billing anchor is kept. Returns the subscription after the renewal.
   */
  renew(subscriptionId: string) {
    const sub = this.subOrThrow(subscriptionId);
    const it = this.item(sub);
    const boundary = it.current_period_end;
    const sched = sub.schedule ? this.schedules.get(sub.schedule as string) : undefined;
    const next = sched ? (sched.phases as Any[]).find((ph) => ph.start_date === boundary) : undefined;
    if (next) {
      it.price = { id: ((next.items as Any[])[0] as { price: string }).price };
      sched!.current_phase = { start_date: next.start_date, end_date: next.end_date };
    }
    it.current_period_start = boundary;
    it.current_period_end = addMonthsUnix(boundary, 1);
    return structuredClone(sub);
  }

  /** Customer portal cancellation (P14 Test B): releases an attached schedule, cancels at period end. */
  portalCancel(subscriptionId: string) {
    const sub = this.subOrThrow(subscriptionId);
    if (sub.schedule) this.detachSchedule(this.schedules.get(sub.schedule as string)!, 'released');
    sub.cancel_at_period_end = true;
    return structuredClone(sub);
  }
}

/**
 * Stage 7.4b Option O-1 (§12.5): pagers for the listing fault modes. `all` is the invoice's full
 * line list (as stored), `e` the embedded count, `size` the page size.
 *
 *   empty_page        the first page is empty with has_more (guard c)
 *   repeat_page       the second page repeats the first (repeated cursor / ids, guards d and e)
 *   repeat_id         a page repeats a line id already listed (guard e)
 *   oversized         the first page holds size + 1 lines (guard f)
 *   inconsistent      the listing's first line differs from the embedded first line (P-5)
 *   short             the listing ends with fewer lines than the embedded page (P-1)
 *   equal             the listing ends with exactly the embedded lines (P-2)
 *   endless           every page has has_more (page bound b)
 */
export type LineFault =
  'empty_page' | 'repeat_page' | 'repeat_id' | 'oversized' | 'inconsistent' | 'short' | 'equal' | 'endless';

export function lineFaultPager(
  mode: LineFault,
  all: { id: string }[],
  e: number,
  size = 100,
): (startingAfter: string | null, call: number) => InvoiceLinePage {
  const page = (rows: { id: string }[], more: boolean): InvoiceLinePage => ({
    data: rows as unknown as InvoiceLinePage['data'],
    has_more: more,
  });
  const regular = (list: { id: string }[], startingAfter: string | null) => {
    const from = startingAfter === null ? 0 : list.findIndex((l) => l.id === startingAfter) + 1;
    const rows = list.slice(from, from + size);
    return page(rows, from + rows.length < list.length);
  };
  return (startingAfter, call) => {
    switch (mode) {
      case 'empty_page':
        return page([], true);
      case 'repeat_page':
        return page(all.slice(0, size), true);
      case 'repeat_id': {
        if (call === 1) return page(all.slice(0, size), true);
        return page([all[0], ...all.slice(size, 2 * size - 1)], true);
      }
      case 'oversized':
        return page(all.slice(0, size + 1), all.length > size + 1);
      case 'inconsistent':
        return regular([{ ...all[0], id: `${all[0].id}_x` }, ...all.slice(1)], startingAfter);
      case 'short':
        return regular(all.slice(0, Math.max(e - 1, 0)), startingAfter);
      case 'equal':
        return regular(all.slice(0, e), startingAfter);
      case 'endless':
        return page(
          Array.from({ length: size }, (_, i) => ({ ...all[i % all.length], id: `il_endless_${call}_${i}` })),
          true,
        );
    }
  };
}
