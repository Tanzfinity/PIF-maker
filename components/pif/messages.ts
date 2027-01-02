/**
 * Translates the English messages that lib/ builds for these pages (generation status, completeness,
 * text checks, autosave). Those modules stay the single source of the wording and know nothing about
 * languages; here a finished message is matched to its template, so that the catalogue holds whole
 * sentences. English is returned untouched, and so is anything without a template.
 * tests/unit/pif-messages.test.ts compares the templates with what lib/ really produces.
 */
import type { Translate } from '@/lib/i18n/translate';

export const TEMPLATES = [
  /* i18n */
  // lib/pif/generation-status.ts
  'Version {label} is being generated.',
  'Version {label} has been generated. You can download it below.',
  'Version {label} has been generated, but its PDF cannot be downloaded at the moment.',
  'Version {label} has been generated. We could not check whether its PDF can be downloaded.',
  'Generation of version {label} was cancelled before a PDF was produced. Your PIF and documents are unchanged.',
  'Version {label} was not generated. A stored document no longer matches the file you uploaded, so we stopped and withheld that document.',
  'Version {label} was not generated, because a document it refers to was not available or could not be verified.',
  'Version {label} was not generated because of a technical problem on our side. Your PIF and documents are unchanged.',
  'We cannot show what happened to version {label}.',
  'No credit was used.',
  'This attempt does not count.',
  'The credit held for this attempt has been returned.',
  'No PDF was produced. The credit held for this attempt could no longer be used when the attempt ended, so it was not returned to your balance.',
  'We cannot confirm here what happened to the credit for this attempt. Your credit balance shows what is available now.',
  'A new copy of version {label} is being prepared. No credit is used.',
  'A new copy of version {label} is being prepared.',
  'The new copy of version {label} could not be made.',
  'The new copy of version {label} could not be made, because a stored document did not pass its check.',
  'The new copy of version {label} is ready. You can download it below.',
  'Existing copies are unchanged.',
  'No copy can be downloaded at the moment.',
  'We could not check whether an existing copy can be downloaded.',
  'Version {label} is taking longer than usual. You can leave this page and check again later. The result will be shown here.',
  'An earlier attempt for version {label} has ended, and another one is in progress. Its result will be shown here.',
  'This content was already generated as version {label}. No credit is used.',
  'This content was already generated as version {label}.',
  'Version {label} has not been generated yet. Trying again uses 1 PIF credit, and only if the PDF is generated successfully.',
  'Version {label} has not been generated yet. Trying again does not use a credit.',
  'Version {label} has not been generated yet.',
  'A stored document no longer matches the file you uploaded, so it is withheld and not used for a new PIF: {files}.',
  'Stored documents no longer match the files you uploaded, so they are withheld and not used for a new PIF: {files}.',
  // lib/pif/refresh-state.ts
  'This page updates by itself.',
  'This page has stopped updating by itself.',
  // lib/regulatory/completeness/v1.ts
  'No Responsible Person is selected.',
  'The Responsible Person is missing: {fields}.',
  'No formulation is selected.',
  'The selected formulation has no ingredients.',
  'A CPSR is uploaded, but the declaration has not been confirmed.',
  'No CPSR has been uploaded.',
  'This check is not available yet.',
  'Confirm the CPSR declaration on the Safety documentation step.',
  // lib/regulatory/notification.ts
  'Record the {system} notification reference when you have one.',
  'Confirm that the notification reference entered is your {system} reference for {where}.',
  'The notification reference does not match {where}, where the {system} applies. Check and correct it.',
  // lib/validation/writing-systems.ts and lib/pif/text-check.ts
  '{field}: contains a character that cannot be printed in a PIF: {characters}.',
  '{field}: contains characters that cannot be printed in a PIF: {characters}.',
  'Version 1 supports Latin, Greek and Cyrillic text.',
  'Nothing was saved; please change the text.',
  'Please correct it before generating the final PIF.',
  'If this formulation version is locked, create a new version from it and correct the ingredient there.',
  'Use “Correct source details” under the document.',
  'A recorded CPSR declaration is not changed. Upload the CPSR again (the original stays stored unchanged) and declare it with the name written in Latin, Greek or Cyrillic letters.',
  // components/pif/document-panel.tsx (statusLabel)
  'Waiting for the security check: your file is stored unchanged and will be checked again (not yet available).',
  'You can also upload it again.',
  // lib/pif/autosave.ts
  'We could not confirm that your last change was saved. {reason} Your text is still here.',
  // lib/regulatory/materiality/v1.ts
  'Spelling correction (small change, no digits changed).',
  'Declared correction of an entry error: {details}',
  // Guidance of the regulatory rules (regulatory_rules.guidance_md).
  'Add a product description.',
  'Choose a formulation with at least one ingredient (INCI name).',
  'Choose the Responsible Person and make sure their name, address and country are entered.',
  'Describe the intended purpose and how the product is used.',
  'Describe the method of manufacture.',
  'Enter a concentration for every ingredient.',
  'Enter a statement on Good Manufacturing Practice.',
  'Enter the information on animal testing.',
  'Enter the manufacturer.',
  'Enter the product category.',
  'Enter the product name.',
  'If you make claims, upload the evidence for them.',
  'Record and confirm the product notification reference for this market (Great Britain: SCPN; Northern Ireland and the EU: CPNP) when you have one.',
  'Upload microbiological data if it is held separately from the CPSR.',
  'Upload packaging compatibility information if it is held separately from the CPSR.',
  'Upload stability data if it is held separately from the CPSR.',
  'Upload supporting GMP evidence if you have it.',
  'Upload the Cosmetic Product Safety Report prepared by a qualified safety assessor and confirm the declaration. The platform records that it is present; it does not review its content.',

  'Ingredient added: {ingredient}.',
  'Ingredient removed: {ingredient}.',
  'Formulation change: {ingredient} concentration {from} → {to}.',
];

/** Names inside a message: field labels and places. */
const PLACE_TEMPLATES = [
  /* i18n */
  'name',
  'address',
  'country',
  'Great Britain',
  'Northern Ireland',
  'the European Union',
  'Organisation',
  'Organisation, Responsible Persons',
  'Products, formulation details',
  'Products, ingredient list',
  'Business name',
  'Responsible Person name',
  'Responsible Person address',
  'Responsible Person country',
  'Responsible Person e-mail',
  'Responsible Person telephone',
  'Formulation version label',
  'Product claims',
  'Notification reference',
  'Step {number}, documents ({file})',
  'Step {number}, {step}',
  'Source name of {file}',
  'Source reference of {file}',
  'Safety assessor name for {file}',
  'Ingredient {number}, INCI name',
  'Ingredient {number}, trade name',
  'Ingredient {number}, CAS number',
  'Ingredient {number}, concentration',
  'Ingredient {number}, function',
  'Ingredient {number}, supplier',
];

/** Messages with counted clauses, said more simply in other languages (the ingredient list has the details). */
const SIMPLER: [RegExp, string][] = [
  /* i18n */
  [
    /^\d+ ingredients? ha(s|ve) (no|a) concentration/,
    'Some ingredients have no usable concentration. Values are kept as entered.',
  ],
  [
    /^You list \d+ claims? but no claims evidence is uploaded\.$/,
    'You list claims, but no claims evidence is uploaded.',
  ],
];

type Pattern = { template: string; regex: RegExp; names: string[] };
/** Text a customer typed, which may contain full stops: such a message runs to the end of the text. */
const TYPED = ['files', 'details', 'ingredient'];
const compile = (templates: string[]): Pattern[] =>
  [...templates]
    // The most specific first: "…could not be made, because…" before "…could not be made."
    .sort((a, b) => b.length - a.length)
    .map((template) => {
      const names = [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      const typed = names.some((n) => TYPED.includes(n));
      const fixed = template.split(/\{\w+\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      return {
        template,
        names,
        regex: new RegExp(`^${fixed.join(typed ? '(.+)' : '(.+?)')}${typed ? '$' : '(?=\\s|$)'}`),
      };
    });
const SENTENCES = compile(TEMPLATES);
const PLACES = compile(PLACE_TEMPLATES);

function name(t: Translate, text: string): string {
  for (const p of PLACES) {
    const m = p.regex.exec(text);
    if (m && m[0].length === text.length)
      return t(p.template, Object.fromEntries(p.names.map((k, i) => [k, k === 'step' ? t(m[i + 1]) : m[i + 1]])));
  }
  return t(text);
}

function variable(t: Translate, key: string, value: string): string {
  if (key === 'field' || key === 'where') return name(t, value);
  if (key === 'fields')
    return value
      .split(', ')
      .map((v) => name(t, v))
      .join(', ');
  return key === 'reason' ? message(t, value) : value;
}

/** A finished English message in the language of the page. */
export function message(t: Translate, text: string): string {
  if (t.locale === 'en') return text;
  const whole = t(text);
  if (whole !== text) return whole;
  const simpler = SIMPLER.find(([regex]) => regex.test(text));
  if (simpler) return t(simpler[1]);
  const out: string[] = [];
  let rest = text.trim();
  while (rest) {
    const found = SENTENCES.map((p) => ({ p, m: p.regex.exec(rest) })).find((x) => x.m);
    if (!found?.m) return [...out, t(rest)].join(' ');
    const { p, m } = found;
    out.push(t(p.template, Object.fromEntries(p.names.map((k, i) => [k, variable(t, k, m[i + 1])]))));
    rest = rest.slice(m[0].length).trim();
  }
  return out.join(' ');
}

/** A place or field name from lib/pif/text-check.ts, such as "Step 4, Manufacturing". */
export const placeName = (t: Translate, text: string) => (t.locale === 'en' ? text : name(t, text));

/** The message a server action returns, in the language of the person who pressed the button. */
export function translated<T extends { error?: string } | undefined>(t: Translate, state: T): T {
  return state?.error ? { ...state, error: message(t, state.error) } : state;
}
