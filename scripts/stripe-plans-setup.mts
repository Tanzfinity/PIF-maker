/**
 * Creates the six Stripe prices of the plans by number of products, in TEST MODE only, and lists them.
 * Usage: STRIPE_SECRET_KEY=sk_test_... npx tsx scripts/stripe-plans-setup.mts
 * Nothing has to be configured afterwards: the application finds each price by its lookup key and checks the amount.
 */
import { PLANS, planAmount, type PaidPlanKey, type PlanInterval } from '../lib/plans/catalogue';
import { lookupKey, PLAN_FAMILY } from '../lib/plans/stripe';
import { createStripeClient } from '../lib/payments/stripe';

const secret = process.env.STRIPE_SECRET_KEY ?? '';
if (!/^(sk|rk)_test_/.test(secret)) throw new Error('A Stripe test-mode key is required. Live keys are refused.');
const client = createStripeClient(secret);
if ((await client.balance.retrieve()).livemode) throw new Error('This is a live account: refused.');

for (const plan of PLANS.filter((p) => p.key !== 'free')) {
  const key = plan.key as PaidPlanKey;
  const metadata = { family: PLAN_FAMILY, plan: key };
  const id = `pif_products_${key}`;
  let product = await client.products.retrieve(id).catch((e) => {
    if (e.code === 'resource_missing') return null;
    throw e;
  });
  product ??= await client.products.create({
    id,
    name: `PIF Studio ${plan.name} plan`,
    description: `Up to ${plan.products} products`,
    metadata,
  });
  for (const interval of ['month', 'year'] as PlanInterval[]) {
    const lookup = lookupKey(key, interval);
    const found = (await client.prices.list({ lookup_keys: [lookup], limit: 1 })).data[0];
    const price =
      found ??
      (await client.prices.create({
        product: product.id,
        currency: 'gbp',
        unit_amount: planAmount(plan, interval),
        recurring: { interval },
        tax_behavior: 'inclusive',
        lookup_key: lookup,
        metadata,
      }));
    if (price.unit_amount !== planAmount(plan, interval))
      throw new Error(`${lookup}: the amount is not the approved one`);
    console.log(`${lookup} ${price.id} ${price.unit_amount} ${found ? 'found' : 'created'}`);
  }
}
