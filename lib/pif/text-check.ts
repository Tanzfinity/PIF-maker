/**
 * D44 / S3-U4 safeguard: customer text that a PIF cannot print. New text is refused when it is saved
 * (lib/validation/pif-text.ts); this finds values saved before that check existed.
 *
 * Every field listed here is printed in the generated PIF, so while any of them holds an unsupported
 * character the record is not eligible for final generation (planGeneration, confirmGeneration).
 * Nothing is ever changed or deleted: the customer corrects the field where it is edited, and each
 * issue says where that is. Viewing records, draft previews, downloads and uploading originals are
 * never blocked. Uploaded file names are not listed: originals are never refused for their names (D44).
 */
import { findUnsupportedField, printableName } from '@/lib/validation/writing-systems';
import { STEP_DOCUMENTS } from './steps';
import type { FinalSnapshot } from './snapshot';

export type TextIssue = {
  /** Field label as the customer sees it. */
  label: string;
  /** Field-level message: what is wrong and what to do. */
  message: string;
  /** Where the field is edited. */
  place: string;
  href: string;
  /** Wizard step and form field, when the field is on a wizard step form. */
  step?: number;
  field?: string;
  /** Uploaded document whose source details hold the text. */
  documentId?: string;
};

export type TextCheckContext = { recordId: string; productId: string; formulationId: string | null };

const SAVE_HINT = / Nothing was saved; please change the text\.$/;

function stepOfKind(kind: string): number {
  for (const [step, kinds] of Object.entries(STEP_DOCUMENTS)) if (kinds.some((k) => k.kind === kind)) return +step;
  return 5;
}

export function snapshotTextIssues(s: FinalSnapshot, ctx: TextCheckContext): TextIssue[] {
  const wizard = (step: number) => `/dashboard/pifs/${ctx.recordId}/${step}`;
  const formulation = ctx.formulationId
    ? `/dashboard/products/${ctx.productId}/formulations/${ctx.formulationId}`
    : `/dashboard/products/${ctx.productId}`;
  type Row = [label: string, value: unknown, where: Omit<TextIssue, 'label' | 'message'>, todo?: string];
  const onStep = (step: number, field: string, place: string): Omit<TextIssue, 'label' | 'message'> => ({
    place: `Step ${step}, ${place}`,
    href: wizard(step),
    step,
    field,
  });
  const rows: Row[] = [
    ['Business name', s.organisationName, { place: 'My Business', href: '/dashboard/business' }],
    ['Product name', s.product.name, onStep(1, 'name', 'Product information')],
    ['Brand', s.product.brand, onStep(1, 'brand', 'Product information')],
    ['Category', s.product.category, onStep(1, 'category', 'Product information')],
    ['Product type', s.product.type, onStep(1, 'product_type', 'Product information')],
    ['Intended purpose and use', s.product.intendedPurpose, onStep(1, 'intended_purpose', 'Product information')],
    ['Product description', s.product.description, onStep(1, 'description', 'Product information')],
    ['Manufacturer', s.manufacturer.name, onStep(2, 'manufacturer_name', 'Business information')],
    ['Manufacturer address', s.manufacturer.address, onStep(2, 'manufacturer_address', 'Business information')],
    ['Manufacturer country', s.manufacturer.country, onStep(2, 'manufacturer_country', 'Business information')],
    ['Notification reference', s.notificationReference, onStep(2, 'notification_reference', 'Business information')],
    [
      'Responsible Person name',
      s.responsiblePerson.name,
      { place: 'My Business, Responsible Persons', href: '/dashboard/business' },
    ],
    [
      'Responsible Person address',
      s.responsiblePerson.address,
      { place: 'My Business, Responsible Persons', href: '/dashboard/business' },
    ],
    [
      'Responsible Person country',
      s.responsiblePerson.country,
      { place: 'My Business, Responsible Persons', href: '/dashboard/business' },
    ],
    [
      'Responsible Person e-mail',
      s.responsiblePerson.email,
      { place: 'My Business, Responsible Persons', href: '/dashboard/business' },
    ],
    [
      'Responsible Person telephone',
      s.responsiblePerson.phone,
      { place: 'My Business, Responsible Persons', href: '/dashboard/business' },
    ],
    [
      'Formulation version label',
      s.formulation.versionLabel,
      { place: 'My Products, formulation details', href: formulation },
    ],
    ['Notes on the formula', s.formulation.notes, onStep(3, 'formula_notes', 'Formulation')],
    ['Method of manufacture', s.manufacturer.method, onStep(4, 'method', 'Manufacturing')],
    ['Manufacturing site', s.manufacturer.site, onStep(4, 'manufacturing_site', 'Manufacturing')],
    [
      'Statement on Good Manufacturing Practice',
      s.manufacturer.gmpStatement,
      onStep(4, 'gmp_statement', 'Manufacturing'),
    ],
    ['GMP standard followed', s.manufacturer.gmpStandard, onStep(4, 'gmp_standard', 'Manufacturing')],
    ['Notes on the safety documentation', s.safetyNotes, onStep(5, 'safety_notes', 'Safety documentation')],
    ['Product claims', s.claimsText, onStep(6, 'claims', 'Claims and declarations')],
    ['Animal testing information', s.animalTesting, onStep(6, 'animal_testing_statement', 'Claims and declarations')],
    ['Other declarations', s.declarationsNotes, onStep(6, 'declarations_notes', 'Claims and declarations')],
  ];
  const ingredientPlace = { place: 'My Products, ingredient list', href: formulation };
  const lockedHint =
    ' If this formulation version is locked, create a new version from it and correct the ingredient there.';
  s.ingredients.forEach((i, n) => {
    const p = `Ingredient ${n + 1}`;
    rows.push(
      [`${p}, INCI name`, i.inci, ingredientPlace, lockedHint],
      [`${p}, trade name`, i.tradeName, ingredientPlace, lockedHint],
      [`${p}, CAS number`, i.cas, ingredientPlace, lockedHint],
      [`${p}, concentration`, i.concentration, ingredientPlace, lockedHint],
      [`${p}, function`, i.function, ingredientPlace, lockedHint],
      [`${p}, supplier`, i.supplier, ingredientPlace, lockedHint],
    );
  });
  s.documents.forEach((d) => {
    const step = stepOfKind(d.kind);
    // For messages only: any character a PIF cannot print, bidirectional controls included, is shown
    // as [U+XXXX]. The stored file name is unchanged.
    const name = printableName(d.filename);
    const where = { place: `Step ${step}, documents (${name})`, href: wizard(step), step, documentId: d.id };
    rows.push(
      [`Source name of ${name}`, d.sourceName, where, ' Use “Correct source details” under the document.'],
      [`Source reference of ${name}`, d.sourceReference, where, ' Use “Correct source details” under the document.'],
      [
        `Safety assessor name for ${name}`,
        d.cpsr?.assessorName,
        where,
        ' A recorded CPSR declaration is not changed. Upload the CPSR again (the original stays stored unchanged) and declare it with the name written in Latin, Greek or Cyrillic letters.',
      ],
    );
  });

  const out: TextIssue[] = [];
  for (const [label, value, where, todo] of rows) {
    const bad = findUnsupportedField({ v: value }, () => label);
    if (!bad) continue;
    const message = bad.message.replace(SAVE_HINT, ` Please correct it before generating the final PIF.${todo ?? ''}`);
    out.push({ label, message, ...where });
  }
  return out;
}

/** The wizard form fields of one step that hold unsupported text, with their messages. */
export function stepFieldIssues(issues: TextIssue[], step: number): Record<string, string> {
  return Object.fromEntries(
    issues.filter((i) => i.step === step && i.field).map((i) => [i.field as string, i.message]),
  );
}

/** Documents (by id) whose source details or declaration hold unsupported text, with messages. */
export function documentIssues(issues: TextIssue[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const i of issues) if (i.documentId) (out[i.documentId] ??= []).push(i.message);
  return out;
}
