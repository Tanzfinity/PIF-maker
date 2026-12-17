/**
 * Contract check of every Stripe API call the application makes, against stripe-mock (Stripe's
 * official mock, which validates requests against Stripe's OpenAPI specification). No Stripe
 * account, key or network access is used. Start it with:
 *   docker run -d --name pif-stripe-mock -p 127.0.0.1:12111:12111 stripe/stripe-mock:latest
 */
import { describe, expect, it } from 'vitest';
import Stripe from 'stripe';
import { buildCheckoutParams } from '@/lib/payments/checkout';
import { loadPricing } from '@/lib/payments/pricing';
import { createStripeApi, STRIPE_API_VERSION } from '@/lib/payments/stripe';

const host = process.env.STRIPE_MOCK_HOST ?? '127.0.0.1';
const port = Number(process.env.STRIPE_MOCK_PORT ?? 12111);
const api = createStripeApi('sk_test_123', { host, port, protocol: 'http' });

const env = {
  APP_URL: 'http://localhost:3000',
  TAX_MODE: 'off' as const,
  TAX_ID_COLLECTION: false,
  TAX_REQUIRE_BILLING_ADDRESS: true,
  CHECKOUT_EXPIRY_MINUTES: 30,
  STRIPE_PORTAL_CONFIGURATION: undefined,
};
const prices = loadPricing({
  STRIPE_PRICE_PLAN_MONTHLY: 'price_1',
  STRIPE_PRICE_PLAN_ANNUAL: 'price_2',
  STRIPE_PRICE_CREDITS_5: 'price_3',
  STRIPE_PRICE_PLAN_BUSINESS: 'price_4',
});
const org = '6f1d2b4e-0000-4000-8000-000000000001';

describe('Stripe API contract (stripe-mock)', () => {
  it('pins the API version the SDK was built for', () => {
    expect(STRIPE_API_VERSION).toBe(new Stripe('sk_test_x').getApiField('version'));
  });

  it('accepts the Checkout parameters for packs and plans, with and without tax collection', async () => {
    for (const key of ['credits_5', 'plan_business', 'plan_monthly', 'plan_annual'] as const) {
      for (const taxMode of ['off', 'stripe_tax'] as const) {
        const params = buildCheckoutParams({
          entry: prices.find((p) => p.key === key)!,
          customer: 'cus_123',
          organisationId: org,
          metadata: { organisation_id: org, product_key: key, initiated_by: org, customer_type: 'consumer' },
          env: { ...env, TAX_MODE: taxMode, TAX_ID_COLLECTION: taxMode === 'stripe_tax' },
        });
        const s = await api.createCheckoutSession(params, `contract:${key}:${taxMode}:${Date.now()}`);
        expect(s.id).toMatch(/^cs_/);
      }
    }
  });

  it('accepts customer, portal, retrieval and listing calls as the application makes them', async () => {
    expect(
      (
        await api.createCustomer(
          { name: 'Example Ltd', metadata: { organisation_id: org }, address: { country: 'GB' } },
          `c:${Date.now()}`,
        )
      ).id,
    ).toMatch(/^cus_/);
    expect(
      (await api.createPortalSession({ customer: 'cus_123', return_url: 'http://localhost:3000/dashboard/credits' }))
        .url,
    ).toBeTruthy();
    expect((await api.retrieveCheckoutSession('cs_123')).object).toBe('checkout.session');
    expect((await api.retrieveSubscription('sub_123')).object).toBe('subscription');
    expect((await api.retrieveInvoice('in_123')).object).toBe('invoice');
    expect((await api.retrieveCharge('ch_123')).object).toBe('charge');
    expect((await api.retrieveDispute('dp_123')).object).toBe('dispute');
    expect((await api.retrievePrice('price_123')).object).toBe('price');
    expect(Array.isArray(await api.listCompletedCheckoutSessions(Math.floor(Date.now() / 1000) - 3600))).toBe(true);
    expect(Array.isArray(await api.listPaidInvoices(Math.floor(Date.now() / 1000) - 3600))).toBe(true);
    expect(Array.isArray(await api.listLiveSubscriptions('cus_123'))).toBe(true);
  });

  it('rejects parameters that are not part of the API (the mock really validates)', async () => {
    await expect(
      api.createCheckoutSession({ mode: 'payment', not_a_parameter: true } as never, `bad:${Date.now()}`),
    ).rejects.toThrow();
  });
});
