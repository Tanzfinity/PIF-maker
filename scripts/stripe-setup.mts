/**
 * Creates the approved Stripe catalogue in TEST MODE and prints the environment lines to set.
 * Usage: STRIPE_SECRET_KEY=sk_test_... npx tsx scripts/stripe-setup.mts
 * Price and portal ids are not secrets. Live keys are refused (lib/payments/catalog.ts).
 */
import Stripe from 'stripe';
import { ensureCatalog } from '../lib/payments/catalog';
import { STRIPE_API_VERSION } from '../lib/payments/stripe';

const key = process.env.STRIPE_SECRET_KEY ?? '';
if (!/^(sk|rk)_test_/.test(key)) {
  console.error('A Stripe test-mode key (sk_test_ or rk_test_) is required. Live keys are refused.');
  process.exit(1);
}
const client = new Stripe(key, { apiVersion: STRIPE_API_VERSION, httpClient: Stripe.createFetchHttpClient() });
const appUrl = process.env.APP_URL ?? 'http://localhost:3000';
const r = await ensureCatalog(client, { allowLive: false, returnUrl: `${appUrl}/dashboard/credits` });
console.log(`# Stripe catalogue (${r.livemode ? 'LIVE' : 'test mode'}); created ${r.created.length} object(s)`);
for (const [k, id] of Object.entries(r.prices)) console.log(`STRIPE_PRICE_${k.toUpperCase()}=${id}`);
console.log(`STRIPE_PORTAL_CONFIGURATION=${r.portalConfiguration}`);
