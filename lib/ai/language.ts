/**
 * Regulatory language control for AI output (regulatory-risks.md §4, controls 2 and 3).
 *
 * Stage (a) is the deterministic detector shared with the platform wording checks
 * (findStatusAssertions), extended here with statements only an assistant would make: claiming to
 * have assessed, verified or approved something, or that a CPSR or safety assessment was produced.
 * Stage (b), a classification call for borderline text, needs the live provider; until it is
 * approved the check fails closed: anything stage (a) flags in AI-written text is withheld.
 *
 * Text quoted verbatim from the customer's own document is not AI-written. It is kept as an
 * attributed quotation, flagged so the interface says PIF Studio has not verified it.
 */
import { findStatusAssertions } from '@/lib/regulatory/status';

const NEGATED = /\b(not|never|no|nothing|cannot|can't|doesn't|does not|isn't|aren't|hasn't|has not|without)\b/i;
/** Requirements, conditions and attributions to a professional are explanations, not verdicts. */
const MODAL =
  /\b(if|whether|must|should|needs? to|has to|have to|unless|before|by (a|an|your|the) (suitably |qualified )*(safety )?assessor)\b/i;

const AI_PATTERNS: RegExp[] = [
  // The assistant claiming professional work.
  /\b(i|we|the assistant|pif studio|this tool)\s+(have\s+|has\s+)?(assessed|verified|approved|certified|validated|confirmed (that )?(the|this|your) (product|formula|pif))\b/i,
  /\b(professionally|independently|officially)\s+(verified|assessed|approved|reviewed|certified)\b/i,
  // A safety assessment or CPSR presented as produced or concluded.
  /\b(safety assessment|cpsr|safety report|part b)\b.{0,40}\b(is |was |has been )?(completed?|passed|concluded|prepared|generated|written|drafted|produced|signed off)\b/i,
  /\b(here is|below is|i have (written|prepared|drafted))\b.{0,30}\b(safety assessment|cpsr|safety report)\b/i,
  // Verdicts without a named subject.
  /\b(safe|fit) (to|for) (use|sale|sell|market|the market)\b/i,
  /\b(fully|100%) compliant\b|\bcompliance (is )?(confirmed|guaranteed|achieved)\b/i,
  // Verdicts the shared detector exempts because they mention the law ("compliant with the Regulation").
  /\b(is|are|was|were|has been|have been)\s+(now\s+|fully\s+)?compliant with\b/i,
  /\b(is|are)\s+(complete|finished|done)\s+and\s+(safe|compliant|approved|certified)\b/i,
  /\bmeets? (all|every|each) (the |of the )?(legal |regulatory )?requirements?\b/i,
  /\b(these|those|your|our|this|the)\s+(products?|pifs?|formulas?|formulations?|files?|documentation|cosmetics?)\s+(is|are|was|were|has been|have been)\s+(now\s+|fully\s+)?(safe|compliant|approved|certified)\b/i,
  /\b(you|you're|you are)\b.{0,20}\bready (for|to) (market|sale|sell)\b/i,
];

/** Implied verdicts phrased with a negation ("nothing else is needed"): no negation exemption. */
const IMPLIED_DONE: RegExp[] = [
  /\bno (further |more |other )?(action|documents?|evidence|changes?) (is |are )?(needed|required|necessary)\b/i,
  /\bnothing (else |more |further )?(is )?(needed|required|missing)\b/i,
];

/** Sentences in AI-written text that must be withheld. */
export function findAiAssertions(text: string): string[] {
  const out = new Set(findStatusAssertions(text));
  for (const s of text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((x) => x.trim())
    .filter(Boolean)) {
    if (!NEGATED.test(s) && !MODAL.test(s) && AI_PATTERNS.some((p) => p.test(s))) out.add(s);
    if (IMPLIED_DONE.some((p) => p.test(s))) out.add(s);
  }
  return [...out];
}

export function containsAssertion(text: string): boolean {
  return findAiAssertions(text).length > 0;
}
