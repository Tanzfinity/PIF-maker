/** What the dashboard asks for, by completeness rule (lib/pif/next-step.ts). English keys for t(). */
/* prettier-ignore */
export const NEXT_ITEM_TEXT: Record<string, { title: string; body: string }> = { /* i18n */
  'PRODUCT.NAME': {
    title: 'Enter the product name',
    body: 'Add the name of the product. You can save and come back.',
  },
  'PRODUCT.CATEGORY': {
    title: 'Enter the product category',
    body: 'Say what kind of product it is, for example a face cream or a lip balm.',
  },
  'PRODUCT.INTENDED_PURPOSE': {
    title: 'Describe the intended purpose',
    body: 'Say what the product is for and how it is used. You can save and come back.',
  },
  'BUSINESS.RESPONSIBLE_PERSON': {
    title: 'Complete the Responsible Person',
    body: 'Choose the Responsible Person and check that their name, address and country are entered.',
  },
  'BUSINESS.MANUFACTURER': {
    title: 'Enter the manufacturer',
    body: 'Add the name of the business that makes the product.',
  },
  'FORMULATION.INGREDIENTS': {
    title: 'Add the ingredients',
    body: 'Choose a formulation that has at least one ingredient with its INCI name.',
  },
  'MANUFACTURING.METHOD': {
    title: 'Describe how the product is made',
    body: 'Add the method of manufacture. You can save and come back.',
  },
  'MANUFACTURING.GMP_STATEMENT': {
    title: 'Add the GMP statement',
    body: 'Enter a statement on Good Manufacturing Practice.',
  },
  'SAFETY.CPSR': {
    title: 'Confirm the CPSR declaration',
    body: 'A CPSR is uploaded. Confirm the declaration only if it is a complete assessment signed by a qualified safety assessor.',
  },
  'CLAIMS.ANIMAL_TESTING': {
    title: 'Enter the animal testing information',
    body: 'Add the information on animal testing for this product.',
  },
};

/** For a required rule that has no text of its own yet. */
/* prettier-ignore */
export const OTHER_ITEM_TEXT = { /* i18n */
  title: 'Complete the next required item',
  body: 'Open the step to see what is missing.',
};
