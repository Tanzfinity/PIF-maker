import { CheckIcon } from '@/components/ui/icons';
import { advertisedPricing, perCreditMinor } from '@/lib/marketing/pricing';
import { formatGBP } from '@/lib/payments/pricing';

/** Exact wording approved by the owner (Batch 2A §7.4). Shown near every price list. */
export const TEST_PRICE_NOTICE =
  'Test prices. These prices are for this preview and are not final. Subscriptions and credit packs cannot be bought yet.';

export function TestPriceNotice({ className = '' }: { className?: string }) {
  return (
    <p
      role="note"
      data-testid="test-price-notice"
      className={`flex items-start gap-3 rounded-lg border border-plum-700/25 bg-lavender-100 px-4 py-3 text-sm text-plum-900 ${className}`}
    >
      <span aria-hidden="true" className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-plum-700" />
      {TEST_PRICE_NOTICE}
    </p>
  );
}

/** Features every plan shares (plans differ only in included credits, D64-A). */
export const SHARED_FEATURES = [
  'Product records and formulation versions',
  'The seven-step PIF wizard with save and resume',
  'Secure storage of uploaded documents, kept byte-identical',
  'Completeness checks and draft previews',
  'Downloads of documents you have generated',
];

/**
 * The four monthly tiers, all from the central pricing configuration. No plan is highlighted:
 * the tiers have the same features, and no preference is claimed. There is no buy button.
 */
export function PlanCards() {
  const { plans } = advertisedPricing();
  return (
    <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-testid="pricing-plans">
      {plans.map((p) => (
        <li
          key={p.key}
          className="group flex flex-col rounded-xl border border-line bg-surface p-6 transition duration-200 hover:-translate-y-0.5 hover:border-plum-600/40 hover:shadow-[0_18px_36px_-24px_rgba(58,38,57,0.45)] sm:p-7"
        >
          <h3 className="font-serif text-2xl text-plum-900">{p.name}</h3>
          <p className="mt-5 flex items-baseline gap-1.5">
            <span className="font-serif text-5xl leading-none text-plum-900">{formatGBP(p.amountMinor)}</span>
            <span className="text-sm text-muted">/ month</span>
          </p>
          <div className="mt-6 border-t border-line pt-5">
            <p className="text-3xl font-medium text-plum-700 tabular-nums">{p.credits}</p>
            <p className="text-sm text-ink">PIF credits each month</p>
          </div>
          <p className="mt-4 rounded-md bg-sage-100 px-3 py-2 text-sm text-sage-800">
            <span className="font-medium tabular-nums">{formatGBP(perCreditMinor(p))}</span> per included credit
          </p>
        </li>
      ))}
    </ul>
  );
}

/** The free account, described without purchases, signup credits or final generation. */
export function FreeAccountBand() {
  return (
    <div
      className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-6 sm:flex-row sm:items-center sm:justify-between sm:p-7"
      data-testid="pricing-free"
    >
      <div className="flex flex-col gap-1">
        <h3 className="font-serif text-2xl text-plum-900">Free account</h3>
        <p className="max-w-2xl text-sm text-muted">
          Register, create product records, upload and store documents, run completeness checks and download what you
          have saved. No monthly credits are included.
        </p>
      </div>
      <p className="font-serif text-4xl text-plum-900">£0</p>
    </div>
  );
}

export function SharedFeatures() {
  return (
    <div className="rounded-xl border border-line bg-surface p-6 sm:p-7">
      <h3 className="font-medium text-plum-900">Every plan includes</h3>
      <ul className="mt-4 grid gap-x-8 gap-y-2.5 text-sm sm:grid-cols-2">
        {SHARED_FEATURES.map((f) => (
          <li key={f} className="flex items-start gap-2.5">
            <CheckIcon className="mt-0.5 h-4 w-4 shrink-0 text-sage-800" />
            {f}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One-time packs, visibly separate from the subscriptions; not available to buy yet. */
export function PackCards() {
  const { packs } = advertisedPricing();
  return (
    <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="pricing-packs">
      {packs.map((p) => (
        <li
          key={p.key}
          className="flex flex-col gap-1 rounded-lg border border-sage/60 bg-surface px-5 py-4 transition duration-200 hover:border-sage-800/50"
        >
          <p className="text-sm text-muted">
            {p.credits} PIF credit{p.credits === 1 ? '' : 's'}
          </p>
          <p className="font-serif text-3xl text-plum-900">{formatGBP(p.amountMinor)}</p>
          <p className="text-xs text-sage-800">{formatGBP(perCreditMinor(p))} per credit</p>
        </li>
      ))}
    </ul>
  );
}
