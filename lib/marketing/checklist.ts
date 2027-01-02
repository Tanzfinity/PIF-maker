/**
 * The ten items on the home page tick list. Each one is a required item of the completeness checker
 * (the `blocking` rules of the draft regulatory profiles); tests/unit/marketing-checklist.test.ts
 * keeps the two lists the same. The page only counts ticks: nothing is evaluated, stored or sent.
 */
export type ChecklistItem = { code: string; label: string; assessor?: true };

// prettier-ignore
export const CHECKLIST: { title: string; items: ChecklistItem[] }[] = [ /* i18n */
  {
    title: 'The product',
    items: [
      { code: 'PRODUCT.NAME', label: 'Product name' },
      { code: 'PRODUCT.CATEGORY', label: 'Product category' },
      { code: 'PRODUCT.INTENDED_PURPOSE', label: 'Intended purpose and use' },
    ],
  },
  {
    title: 'The business',
    items: [
      { code: 'BUSINESS.RESPONSIBLE_PERSON', label: 'Responsible Person, name and address' },
      { code: 'BUSINESS.MANUFACTURER', label: 'Manufacturer' },
    ],
  },
  {
    title: 'How it is made',
    items: [
      { code: 'FORMULATION.INGREDIENTS', label: 'Ingredients with INCI names' },
      { code: 'MANUFACTURING.METHOD', label: 'Method of manufacture' },
      {
        code: 'MANUFACTURING.GMP_STATEMENT',
        label: 'Good Manufacturing Practice statement',
      },
    ],
  },
  {
    title: 'Safety and testing',
    items: [
      { code: 'SAFETY.CPSR', label: 'Professional CPSR, signed', assessor: true },
      { code: 'CLAIMS.ANIMAL_TESTING', label: 'Animal testing information' },
    ],
  },
];
