/**
 * Fixed status wording (docs/compliance/regulatory-risks.md §3). Statuses are set only by
 * deterministic code; this wording is the only way they are described to customers. Every string
 * here is checked in CI by the assertion detector below (tests/unit/status-wording.test.ts).
 */

export type DocumentationStatus = 'incomplete' | 'documentation_supplied';
export type CpsrStatus = 'missing' | 'uploaded_pending_declaration' | 'uploaded_declared_signed';
export type LifecycleStatus = 'draft' | 'generated' | 'archived';

export const STATUS_TEXT = /* i18n */ {
  draft: { label: 'Draft — not generated', tone: 'neutral' },
  incomplete: { label: 'Incomplete PIF — required documentation missing', tone: 'warning' },
  documentation_supplied: {
    label: 'All required documentation supplied — not a compliance or safety determination',
    tone: 'info',
  },
  cpsr_missing: { label: 'Professional CPSR assessment missing', tone: 'alert' },
} as const;

export const CPSR_DETAIL: Record<CpsrStatus, string> = /* i18n */ {
  missing: 'No CPSR has been uploaded for this PIF.',
  uploaded_pending_declaration:
    'A CPSR has been uploaded, but you have not yet confirmed that it is a complete assessment signed by a qualified safety assessor.',
  uploaded_declared_signed:
    'You have declared that the uploaded CPSR is a complete assessment signed by a qualified safety assessor. PIF Studio has not reviewed its content.',
};

export const SUPPLIED_EXPLANATION =
  /* i18n */
  '“Supplied” means the required items are present. PIF Studio checks presence only: it does not check whether their content is correct, and it does not decide whether a product is safe or meets the law.';

export const PREVIEW_WATERMARK = 'DRAFT — NOT A PRODUCT INFORMATION FILE';

export const PLATFORM_DISCLAIMER =
  /* i18n */
  'Prepared from information you supplied. Not reviewed by PIF Studio. Not a certificate, and not a safety or compliance determination. The Responsible Person remains responsible for the Product Information File.';

/** The status badges to show for a record: always a documentation state, plus the CPSR banner when needed. */
export function recordStatuses(r: {
  lifecycle_status: LifecycleStatus;
  documentation_status: DocumentationStatus;
  cpsr_status: CpsrStatus;
}) {
  const out: (typeof STATUS_TEXT)[keyof typeof STATUS_TEXT][] = [];
  if (r.lifecycle_status === 'draft') out.push(STATUS_TEXT.draft);
  out.push(
    r.documentation_status === 'documentation_supplied' ? STATUS_TEXT.documentation_supplied : STATUS_TEXT.incomplete,
  );
  if (r.cpsr_status !== 'uploaded_declared_signed') out.push(STATUS_TEXT.cpsr_missing);
  return out;
}

// ---------------------------------------------------------------------------
// Assertion detector (control 3a, deterministic stage). Flags sentences in which the platform
// asserts that a product, PIF, formula or documentation IS safe, compliant, approved or
// certified, or is ready for market. Negated, conditional and general legal statements pass.
// ---------------------------------------------------------------------------
const SUBJECT =
  /\b(your|this|the|our)\s+(product|products|pif|pifs|formula|formulation|documentation|file|cosmetic|cream|cpsr)\b|\b(it|everything)\b/i;
const VERDICT =
  /\b(is|are|was|has been|have been|will be|looks|appears)\s+(fully\s+|now\s+|100%\s+)?(safe|compliant|approved|certified|legal|ready (for|to) (market|sale|sell))\b|\bmeets? (all|every) (the )?(legal |regulatory )?requirements\b|\b(ready|cleared) (for|to) (market|sale|sell)\b|\bchecks? out\b/i;
const NEGATION = /\b(not|never|no|cannot|can't|doesn't|does not|isn't|aren't|without)\b/i;
const CONDITIONAL_OR_LEGAL = /\b(if|whether|must|requires?|required|should|regulation|article|law says)\b/i;

export function findStatusAssertions(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s && SUBJECT.test(s) && VERDICT.test(s) && !NEGATION.test(s) && !CONDITIONAL_OR_LEGAL.test(s));
}
