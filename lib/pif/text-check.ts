/**
 * D44 report for a snapshot: customer text that contains characters a PIF cannot print. New text is
 * refused when it is saved; this finds values saved before the check existed. They are reported to
 * the customer before generation; generation eligibility is unchanged (the PDF prints such a
 * character visibly as [U+XXXX], lib/pdf/html.ts). Uploaded file names are not listed: originals
 * are never refused for their names (D44).
 */
import { findUnsupportedField } from '@/lib/validation/writing-systems';
import type { FinalSnapshot } from './snapshot';

export function snapshotTextIssues(s: FinalSnapshot): string[] {
  const groups: [string, Record<string, unknown>][] = [
    ['Business', { 'Business name': s.organisationName }],
    [
      'Product',
      {
        'Product name': s.product.name,
        Brand: s.product.brand,
        Category: s.product.category,
        'Product type': s.product.type,
        'Intended purpose': s.product.intendedPurpose,
        Description: s.product.description,
        'Notification reference': s.notificationReference,
      },
    ],
    [
      'Responsible Person',
      {
        'Responsible Person name': s.responsiblePerson.name,
        'Responsible Person address': s.responsiblePerson.address,
        'Responsible Person country': s.responsiblePerson.country,
        'Responsible Person e-mail': s.responsiblePerson.email,
        'Responsible Person telephone': s.responsiblePerson.phone,
      },
    ],
    [
      'Manufacturing',
      {
        'Manufacturer name': s.manufacturer.name,
        'Manufacturer address': s.manufacturer.address,
        'Manufacturer country': s.manufacturer.country,
        'Manufacturing site': s.manufacturer.site,
        'Method of manufacture': s.manufacturer.method,
        'GMP statement': s.manufacturer.gmpStatement,
        'GMP standard': s.manufacturer.gmpStandard,
      },
    ],
    ['Formulation', { 'Formulation version label': s.formulation.versionLabel, 'Formula notes': s.formulation.notes }],
    [
      'Claims and declarations',
      {
        Claims: s.claimsText,
        'Animal testing statement': s.animalTesting,
        'Declarations and notes': s.declarationsNotes,
        'Safety notes': s.safetyNotes,
      },
    ],
  ];
  s.ingredients.forEach((i, n) =>
    groups.push([
      'Ingredients',
      {
        [`Ingredient ${n + 1}, INCI name`]: i.inci,
        [`Ingredient ${n + 1}, trade name`]: i.tradeName,
        [`Ingredient ${n + 1}, CAS number`]: i.cas,
        [`Ingredient ${n + 1}, concentration`]: i.concentration,
        [`Ingredient ${n + 1}, function`]: i.function,
        [`Ingredient ${n + 1}, supplier`]: i.supplier,
      },
    ]),
  );
  s.documents.forEach((d, n) =>
    groups.push([
      'Documents',
      {
        [`Document ${n + 1}, source`]: d.sourceName,
        [`Document ${n + 1}, source reference`]: d.sourceReference,
        [`Document ${n + 1}, safety assessor name`]: d.cpsr?.assessorName,
      },
    ]),
  );
  const out: string[] = [];
  for (const [, fields] of groups) {
    for (const [label, value] of Object.entries(fields)) {
      const bad = findUnsupportedField({ [label]: value }, (k) => k);
      if (bad)
        out.push(bad.message.replace(' Nothing was saved; please change the text.', ' Edit it before generating.'));
    }
  }
  return out;
}
