/**
 * The ten items on the home page tick list. Each one is a required item of the completeness checker
 * (the `blocking` rules of the draft regulatory profiles); tests/unit/marketing-checklist.test.ts
 * keeps the two lists the same. The page only counts ticks: nothing is evaluated, stored or sent.
 */
export type ChecklistItem = { code: string; label: string; from: string; assessor?: true };

// prettier-ignore
export const CHECKLIST: { title: string; items: ChecklistItem[] }[] = [ /* i18n */
  {
    title: 'The product',
    items: [
      { code: 'PRODUCT.NAME', label: 'Product name', from: 'You' },
      { code: 'PRODUCT.CATEGORY', label: 'Product category', from: 'You' },
      { code: 'PRODUCT.INTENDED_PURPOSE', label: 'Intended purpose and use', from: 'You' },
    ],
  },
  {
    title: 'The business',
    items: [
      { code: 'BUSINESS.RESPONSIBLE_PERSON', label: 'Responsible Person, name and address', from: 'You' },
      { code: 'BUSINESS.MANUFACTURER', label: 'Manufacturer', from: 'You' },
    ],
  },
  {
    title: 'How it is made',
    items: [
      { code: 'FORMULATION.INGREDIENTS', label: 'Ingredients with INCI names', from: 'You or your supplier' },
      { code: 'MANUFACTURING.METHOD', label: 'Method of manufacture', from: 'You or your manufacturer' },
      {
        code: 'MANUFACTURING.GMP_STATEMENT',
        label: 'Good Manufacturing Practice statement',
        from: 'You or your manufacturer',
      },
    ],
  },
  {
    title: 'Safety and testing',
    items: [
      { code: 'SAFETY.CPSR', label: 'Professional CPSR, signed', from: 'Your safety assessor', assessor: true },
      { code: 'CLAIMS.ANIMAL_TESTING', label: 'Animal testing information', from: 'You and your suppliers' },
    ],
  },
];
