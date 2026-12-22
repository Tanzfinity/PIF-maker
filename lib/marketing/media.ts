/**
 * Images used on the public site (Batch 2A).
 *
 * Product screens are genuine screenshots of the implemented application, captured once on a local
 * development stack with synthetic example data (owner decision Q1). They are always shown with an
 * "Example data" label. Photographs are licensed stock images; every one is recorded with its
 * source, photographer and licence in docs/design/image-credits.md.
 */
export type MarketingImage = {
  src: string;
  alt: string;
  width: number;
  height: number;
};

export type ProductScreen = MarketingImage & { caption: string };

export const PRODUCT_SCREENS = {
  overview: {
    src: '/images/product/overview.webp',
    alt: 'PIF Studio overview for an example business: counts of products and PIF records, documentation progress, recent PIFs with their status labels, and credits.',
    caption: 'Overview: what is in progress and what is missing.',
    width: 1600,
    height: 1000,
  },
  wizard: {
    src: '/images/product/wizard-product.webp',
    alt: 'Step 1 of the seven-step PIF wizard for an example night cream, with the step list, status labels and product information fields.',
    caption: 'The seven-step PIF wizard, saved as you type.',
    width: 1600,
    height: 1000,
  },
  formulation: {
    src: '/images/product/formulation.webp',
    alt: 'Formulation version 1 of an example product: a table of ingredients with INCI names and concentrations, and the total of the numeric concentrations.',
    caption: 'Formulation versions with INCI names and concentrations, kept as typed.',
    width: 1600,
    height: 1000,
  },
  completeness: {
    src: '/images/product/review-completeness.webp',
    alt: 'Review step of an example PIF: a completeness list showing which items are present, recommended or optional, and a note that the check covers presence only.',
    caption: 'Completeness review: presence of required items, not a determination.',
    width: 1600,
    height: 1000,
  },
} satisfies Record<string, ProductScreen>;

/**
 * Licensed photographs, shown as transparent cut-outs on the ivory background (no frame or panel).
 * Both come from one photograph, so the pair is coherent; see docs/design/image-credits.md.
 */
export const PHOTOS = {
  // Vie Studio, Pexels photo 6167445: the dried-lavender bundle and the upright jar, background removed.
  hero: {
    src: '/images/photos/lavender-jar-cutout.webp',
    alt: 'A bundle of dried lavender tied with twine beside a frosted glass jar of cream with a black lid.',
    width: 1000,
    height: 1212,
  },
  // Same photograph: the second jar alone, background removed.
  secondary: {
    src: '/images/photos/cream-jar-cutout.webp',
    alt: 'A frosted glass jar of cream with a black lid, tilted on its side.',
    width: 600,
    height: 577,
  },
} satisfies Record<string, MarketingImage>;
