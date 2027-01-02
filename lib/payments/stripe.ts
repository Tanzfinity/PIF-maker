/**
 * Stripe access (docs/billing/stripe.md). The rest of the billing code talks to Stripe only
 * through the narrow `StripeApi` interface below, so tests can run the real handlers against an
 * in-memory fake, and the API version is pinned in one place.
 *
 * Milestone 4 is test mode only: the configuration refuses anything but a test key unless the
 * owner has approved live payments, and `stripeApi()` checks again here.
 */
import Stripe from 'stripe';

export const STRIPE_API_VERSION = '2026-11-18.endive' as const;

/** Webhook timestamps older than this are refused (replay protection). */
export const WEBHOOK_TOLERANCE_SECONDS = 300;

export type CheckoutSession = Stripe.Checkout.Session;
export type Subscription = Stripe.Subscription;
export type Invoice = Stripe.Invoice;
export type Charge = Stripe.Charge;
export type Dispute = Stripe.Dispute;
export type Price = Stripe.Price;
export type StripeEvent = Stripe.Event;
export type SubscriptionSchedule = Stripe.SubscriptionSchedule;
/** Stage 7.4b Option O-1 (§12.5): one line of an invoice, as embedded or as listed. */
export type InvoiceLineItem = Stripe.InvoiceLineItem;
/** Stage 7.4b Option O-1 (§12.5): one page of an invoice's line listing. */
export type InvoiceLinePage = { data: InvoiceLineItem[]; has_more: boolean };
/** Stage 7.4b (§8.2): the only update shape PIF Studio sends to a subscription schedule. */
export type SchedulePhasesUpdate = Stripe.SubscriptionScheduleUpdateParams;

export interface StripeApi {
  /** Verifies the signature and parses the event. Throws on any failure. */
  constructEvent(rawBody: string, signature: string, secret: string): StripeEvent;
  retrieveCheckoutSession(id: string): Promise<CheckoutSession>;
  retrieveSubscription(id: string): Promise<Subscription>;
  retrieveInvoice(id: string): Promise<Invoice>;
  /**
   * Stage 7.4b Option O-1 (§12.5): one page (limit 100) of an invoice's lines, after the line id
   * `startingAfter` (null: from the start). A read only.
   */
  listInvoiceLines(id: string, startingAfter: string | null): Promise<InvoiceLinePage>;
  retrieveCharge(id: string): Promise<Charge>;
  retrieveDispute(id: string): Promise<Dispute>;
  retrievePrice(id: string): Promise<Price>;
  listCompletedCheckoutSessions(createdAfter: number): Promise<CheckoutSession[]>;
  listPaidInvoices(createdAfter: number): Promise<Invoice[]>;
  /** Subscriptions of one customer that are not ended (D28: checked before a subscription checkout). */
  listLiveSubscriptions(customer: string): Promise<{ id: string; status: string }[]>;
  createCustomer(params: Stripe.CustomerCreateParams, idempotencyKey: string): Promise<{ id: string }>;
  createCheckoutSession(
    params: Stripe.Checkout.SessionCreateParams,
    idempotencyKey: string,
  ): Promise<{ id: string; url: string | null; livemode: boolean; expires_at: number }>;
  createPortalSession(params: Stripe.BillingPortal.SessionCreateParams): Promise<{ url: string }>;
  /** Expires an open Checkout Session so it can never be completed (Stage 7.3a, retirement race). */
  expireCheckoutSession(id: string): Promise<{ id: string; status: string | null }>;
  // Stage 7.4b (§8.1). Development and CI use the fake only; real calls need gate G-2.
  retrieveSubscriptionSchedule(id: string): Promise<SubscriptionSchedule>;
  createScheduleFromSubscription(
    subscriptionId: string,
    metadata: { pif_request_id: string; organisation_id: string },
    idempotencyKey: string,
  ): Promise<SubscriptionSchedule>;
  updateSchedulePhases(id: string, params: SchedulePhasesUpdate, idempotencyKey: string): Promise<SubscriptionSchedule>;
  releaseSchedule(id: string, idempotencyKey: string): Promise<SubscriptionSchedule>;
  /** Resolver only (creation-window discovery, §6.4). */
  listCustomerSchedules(customer: string): Promise<SubscriptionSchedule[]>;
}

const LIST_LIMIT = 100;
const LIST_MAX_PAGES = 10;

type ClientOptions = { host?: string; port?: number; protocol?: 'http' | 'https' };

export function createStripeClient(secretKey: string, options: ClientOptions = {}): Stripe {
  return new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 2,
    timeout: 20_000,
    appInfo: { name: 'pif-studio' },
    // The fetch client is used everywhere (one code path); it also honours the standard proxy
    // variables where Node is started with NODE_USE_ENV_PROXY=1.
    httpClient: Stripe.createFetchHttpClient(),
    ...options,
  });
}

export function createStripeApi(secretKey: string, options: ClientOptions = {}): StripeApi {
  const client = createStripeClient(secretKey, options);
  return {
    constructEvent: (raw, sig, secret) => client.webhooks.constructEvent(raw, sig, secret, WEBHOOK_TOLERANCE_SECONDS),
    retrieveCheckoutSession: (id) => client.checkout.sessions.retrieve(id, { expand: ['line_items'] }),
    retrieveSubscription: (id) => client.subscriptions.retrieve(id),
    retrieveInvoice: (id) => client.invoices.retrieve(id, { expand: ['payments'] }),
    listInvoiceLines: async (id, startingAfter) => {
      const res = await client.invoices.listLineItems(id, {
        limit: LIST_LIMIT,
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      });
      return { data: res.data, has_more: res.has_more };
    },
    retrieveCharge: (id) => client.charges.retrieve(id),
    retrieveDispute: (id) => client.disputes.retrieve(id),
    retrievePrice: (id) => client.prices.retrieve(id),
    listCompletedCheckoutSessions: async (createdAfter) => {
      const out: CheckoutSession[] = [];
      let starting_after: string | undefined;
      for (let page = 0; page < LIST_MAX_PAGES; page++) {
        const res = await client.checkout.sessions.list({
          created: { gte: createdAfter },
          status: 'complete',
          limit: LIST_LIMIT,
          starting_after,
        });
        out.push(...res.data);
        if (!res.has_more || res.data.length === 0) break;
        starting_after = res.data[res.data.length - 1].id;
      }
      return out;
    },
    listPaidInvoices: async (createdAfter) => {
      const out: Invoice[] = [];
      let starting_after: string | undefined;
      for (let page = 0; page < LIST_MAX_PAGES; page++) {
        const res = await client.invoices.list({
          created: { gte: createdAfter },
          status: 'paid',
          limit: LIST_LIMIT,
          starting_after,
        });
        out.push(...res.data);
        if (!res.has_more || res.data.length === 0) break;
        starting_after = res.data[res.data.length - 1].id;
      }
      return out;
    },
    listLiveSubscriptions: async (customer) => {
      const res = await client.subscriptions.list({ customer, status: 'all', limit: LIST_LIMIT });
      return res.data
        .filter((x) => !['canceled', 'incomplete_expired'].includes(x.status))
        .map((x) => ({ id: x.id, status: x.status }));
    },
    createCustomer: (params, idempotencyKey) => client.customers.create(params, { idempotencyKey }),
    createCheckoutSession: (params, idempotencyKey) => client.checkout.sessions.create(params, { idempotencyKey }),
    createPortalSession: (params) => client.billingPortal.sessions.create(params),
    expireCheckoutSession: (id) => client.checkout.sessions.expire(id),
    retrieveSubscriptionSchedule: (id) => client.subscriptionSchedules.retrieve(id),
    createScheduleFromSubscription: (subscriptionId, metadata, idempotencyKey) =>
      client.subscriptionSchedules.create({ from_subscription: subscriptionId, metadata }, { idempotencyKey }),
    updateSchedulePhases: (id, params, idempotencyKey) =>
      client.subscriptionSchedules.update(id, params, { idempotencyKey }),
    releaseSchedule: (id, idempotencyKey) => client.subscriptionSchedules.release(id, {}, { idempotencyKey }),
    listCustomerSchedules: async (customer) => {
      const out: SubscriptionSchedule[] = [];
      let starting_after: string | undefined;
      for (let page = 0; page < LIST_MAX_PAGES; page++) {
        const res = await client.subscriptionSchedules.list({ customer, limit: LIST_LIMIT, starting_after });
        out.push(...res.data);
        if (!res.has_more || res.data.length === 0) break;
        starting_after = res.data[res.data.length - 1].id;
      }
      return out;
    },
  };
}

/** Unix seconds to ISO string. */
export const isoFromUnix = (s: number | null | undefined): string | null =>
  s === null || s === undefined ? null : new Date(s * 1000).toISOString();

/** The id of an expandable Stripe field. */
export const idOf = (v: string | { id: string } | null | undefined): string | null =>
  v === null || v === undefined ? null : typeof v === 'string' ? v : v.id;
