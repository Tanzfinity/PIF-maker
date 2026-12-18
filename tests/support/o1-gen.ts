/**
 * Stage 7.4b Option O-1 (spec revision 6, §13 O-T5 dimensions and distributions): the seeded
 * invoice generator shared by O-T5 (classifier level) and O-T6 (webhook level). Synthetic only.
 */
import type { StoredTerms } from '@/lib/payments/webhook';
import type { Invoice } from '@/lib/payments/stripe';
import type { LineFault } from './fake-stripe';
import { invoice, line, type LineSpec } from './o1-invoices';
import { PRICE } from './o1-env';

export const E = 10; // Stripe's embedded line count (and the fake's default)
// ---------------------------------------------------------------------------
// Seeded generator (mulberry32)
// ---------------------------------------------------------------------------
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export type R = () => number;
export const pick = <T>(r: R, w: [number, T][]): T => {
  const total = w.reduce((s, [p]) => s + p, 0);
  let x = r() * total;
  for (const [p, v] of w) if ((x -= p) < 0) return v;
  return w[w.length - 1][1];
};
export const int = (r: R, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));

// Fixture time: the subscription starts at A; invoice periods sit after it.
export const PS = Math.floor(new Date('2032-02-05T09:00:00.000Z').getTime() / 1000);
export const PE = Math.floor(new Date('2032-03-05T09:00:00.000Z').getTime() / 1000);
export const STORED = PRICE.plan_starter;
export const INACTIVE = PRICE.plan_monthly; // made inactive inside each case's transaction (N-14)

export type Mode = 'embedded' | 'paged' | LineFault;
export type Gen = {
  inv: Invoice;
  all: ReturnType<typeof line>[];
  mode: Mode;
  terms: StoredTerms;
  held: boolean;
  tax: 'off' | 'stripe_tax';
  request: null | { rel: 'before' | 'at' | 'after'; inside: boolean };
};

/** One generated case (§13 O-T5 dimensions); `ps`/`pe` is the invoice period (Unix seconds). */
export function gen(r: R, ps = PS, pe = PE): Gen {
  const n = pick<() => number>(r, [
    [5, () => 0],
    [60, () => 1],
    [20, () => int(r, 2, 3)],
    [10, () => int(r, 4, 15)],
    [5, () => int(r, 101, 1050)],
  ])();
  const storedPrice = pick<string | null>(r, [
    [85, STORED],
    [10, null],
    [5, ''],
  ]);
  const curCat = pick(r, [
    [55, 'gbp'],
    [5, 'GBP'],
    [5, 'mixed'],
    [10, 'iso'],
    [5, 'null'],
    [5, 'empty'],
    [5, 'malformed'],
    [10, 'nonascii'],
  ] as [number, string][]);
  let storedCurrency = 'GBP';
  let currency: string | null;
  switch (curCat) {
    case 'gbp':
      currency = 'gbp';
      break;
    case 'GBP':
      currency = 'GBP';
      break;
    case 'mixed':
      currency = pick(r, [
        [1, 'gBp'],
        [1, 'Gbp'],
        [1, 'gbP'],
      ] as [number, string][]);
      break;
    case 'iso':
      currency = pick(r, [
        [1, 'eur'],
        [1, 'usd'],
        [1, 'sek'],
        [1, 'EUR'],
      ] as [number, string][]);
      break;
    case 'null':
      currency = null;
      break;
    case 'empty':
      currency = '';
      break;
    case 'malformed':
      currency = pick(r, [
        [1, 'gb'],
        [1, 'gbpx'],
        [1, 'g1p'],
        [1, ' gbp'],
      ] as [number, string][]);
      break;
    default: {
      const [c, s] = pick(r, [
        [1, ['ſek', 'SEK']],
        [1, ['ıNR', 'INR']],
        [1, ['gbр', 'GBP']], // Cyrillic р
        [1, ['ß', 'GBP']],
        [1, ['eßß', 'GBP']],
        [1, ['ſek', 'GBP']],
      ] as [number, [string, string]][]);
      currency = c;
      storedCurrency = s;
    }
  }
  const total = pick<number | null>(r, [
    [60, 500],
    [25, int(r, 1, 3000)],
    [5, 0],
    [5, null],
    [5, 500.5],
  ]);
  const held = r() < 0.15;
  const tax = r() < 0.7 ? 'off' : 'stripe_tax';
  const prorationKind = pick(r, [
    [75, 'none'],
    [10, 'sub'],
    [10, 'item'],
    [5, 'both'],
  ] as [number, string][]);
  const prorationAt = new Map<number, 'sub' | 'item'>();
  if (n > 0 && prorationKind !== 'none') {
    const i = int(r, 0, n - 1);
    if (prorationKind === 'both' && n >= 2) {
      const j = (i + 1 + int(r, 0, n - 2)) % n;
      prorationAt.set(i, 'sub');
      prorationAt.set(j, 'item');
    } else prorationAt.set(i, prorationKind === 'item' ? 'item' : 'sub');
  }
  const specs: LineSpec[] = [];
  for (let i = 0; i < n; i++) {
    const price = pick<string | { id: string } | null>(r, [
      [45, STORED],
      [
        15,
        pick(r, [
          [1, PRICE.plan_basic],
          [1, PRICE.plan_professional],
          [1, PRICE.plan_business],
        ] as [number, string][]),
      ],
      [5, INACTIVE],
      [
        10,
        pick(r, [
          [1, 'price_tcredits5'],
          [1, `price_o1_unknown_${int(r, 1, 9)}`],
        ] as [number, string][]),
      ],
      [10, null],
      [5, ''],
      [10, { id: r() < 0.6 ? STORED : PRICE.plan_basic }],
    ]);
    const amount = pick<number | null>(r, [
      [50, 500],
      [20, int(r, 1, 3000)],
      [10, 0],
      [15, -int(r, 1, 3000)],
      [5, null],
    ]);
    const same = r() < 0.7;
    const start = same ? ps : ps - int(r, 1, 40) * 86_400;
    specs.push({ price, start, end: same ? pe : start + 30 * 86_400, proration: prorationAt.get(i) ?? 'none', amount });
  }
  const all = specs.map(line);
  let mode: Mode = 'embedded';
  if (n > E) {
    mode = pick<Mode>(r, [
      [50, 'paged'],
      [5, 'empty_page'],
      [5, 'repeat_page'],
      [5, 'repeat_id'],
      [n > 100 ? 5 : 0, 'oversized'],
      [5, 'inconsistent'],
      [5, 'short'],
      [5, 'equal'],
    ]);
  }
  const inv = invoice({
    lines: all.slice(0, E),
    hasMore: n > E,
    currency,
    total,
    periodStart: ps,
    periodEnd: pe,
  });
  const terms: StoredTerms = {
    product_key: 'plan_starter',
    stripe_price_id: storedPrice as string,
    amount_minor: 500,
    currency: storedCurrency,
    interval: 'month',
    credits_per_period: 5,
  };
  const request =
    r() < 0.4
      ? {
          rel: pick(r, [
            [1, 'before'],
            [1, 'at'],
            [1, 'after'],
          ] as [number, 'before' | 'at' | 'after'][]),
          inside: r() < 0.5,
        }
      : null;
  return { inv, all, mode, terms, held, tax, request };
}

