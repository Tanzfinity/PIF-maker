/** An invented, complete label. */
import { detailsSchema, formulaMark, type LabelInput } from '@/lib/labels/label';

const amounts: [string, number][] = [
  ['Aqua', 71.2],
  ['Glycerin', 5],
  ['Butyrospermum Parkii Butter', 8],
  ['Cetearyl Alcohol', 5.5],
  ['Prunus Amygdalus Dulcis Oil', 7],
  ['Glyceryl Stearate', 1.8],
  ['Phenoxyethanol', 0.9],
  ['Parfum', 0.4],
  ['Tocopherol', 0.1],
  ['Citric Acid', 0.1],
];

const formula = amounts.map(([inci_name, concentration_value]) => ({
  inci_name,
  concentration_value,
  concentration_unit: '%',
}));

export const completeLabel: LabelInput = {
  brand: 'Hedgerow & Thyme',
  productName: 'Calendula Day Cream',
  person: {
    name: 'Hedgerow & Thyme Ltd (fictional)',
    address: 'Unit 4, Example Park,\nExampleton EX1 2AB',
    country: 'GB',
  },
  formula,
  details: detailsSchema.parse({
    function_text: 'Face moisturiser',
    content_value: 50,
    content_unit: 'ml',
    durability: 'opened',
    opened_months: 12,
    directions: 'Smooth over clean skin in the morning.',
    warnings: 'For external use only. Avoid contact with the eyes.',
    safety_checked: true,
    allergens: 'Linalool, Limonene',
    allergens_checked: true,
    origin: 'uk',
    batch: 'space',
    confirmed_for: formulaMark(formula),
  }),
};
