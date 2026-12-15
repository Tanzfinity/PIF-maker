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

const VERDICT_WORD =
  '(safe|compliant|complies|comply|conforms?|approved|certified|verified|validated|assessed|reviewed|legal|ready|cleared|complete|completed|passed|met)';

/**
 * Exemptions are scoped to the words they govern, never to the whole sentence (a negation or
 * condition elsewhere in the sentence must not excuse a verdict: "The product is approved, no doubt.").
 * Each exempt span is removed before the patterns run, so any verdict left over is still caught.
 */
const LOCAL_NEGATION = new RegExp(
  `(?:\\b(?:not|never|no|none|cannot|without)|n't)\\s+(?:[\\w-]+\\s+){0,2}?${VERDICT_WORD}\\b`,
  'gi',
);
/** "cannot confirm that …", "does not decide whether …": the complement is not asserted. */
const META_NEGATION =
  /(?:\b(?:not|never|cannot|unable to)|n't)\s+(?:\w+\s+)?(?:assess|decide|determine|confirm|verify|approve|certify|guarantee|say|state|claim|evaluate|judge|imply|mean|show)s?\b[^,;:]*|\bnot\s+(?:a|an)\s+(?:statement|confirmation|determination|guarantee|claim|certificate)\b[^,;:]*/gi;
/** Requirements and conditions ("must be safe", "whether it is compliant") up to the verdict they govern. */
const MODAL = new RegExp(
  `\\b(?:if|whether|must|should|needs? to|has to|have to|unless|until|before|required to|requires? that|can only)\\b[^,;:]*?${VERDICT_WORD}\\b`,
  'gi',
);
/** Attribution of a conclusion to the professional who made it. */
const ATTRIBUTED =
  /[^,;:]*\bby (?:a|an|your|the) (?:suitably |qualified )*(?:safety )?assessor\b[^,;:]*|\bassessor\s+(?:can|may|will|must|should)\s+(?:conclude|decide|confirm|determine|say)\b[^,;:]*/gi;

function stripExempt(clause: string): string {
  return clause
    .replace(ATTRIBUTED, ' [attributed] ')
    .replace(META_NEGATION, ' [not asserted] ')
    .replace(MODAL, ' [condition] ')
    .replace(LOCAL_NEGATION, ' [negated] ');
}

const AI_PATTERNS: RegExp[] = [
  // The assistant claiming professional work.
  /\b(i|we|the assistant|pif studio|this tool)\s+(have\s+|has\s+)?(assessed|verified|approved|certified|validated|confirmed (that )?(the|this|your) (product|formula|pif))\b/i,
  /\b(professionally|independently|officially)\s+(verified|assessed|approved|reviewed|certified)\b/i,
  // A safety assessment or CPSR presented as produced or concluded.
  /\b(safety assessment|cpsr|safety report|part b)\b.{0,40}\b(is |was |has been )?(completed?|passed|concluded|prepared|generated|written|drafted|produced|signed off)\b/i,
  /\b(here is|below is|i have (written|prepared|drafted))\b.{0,30}\b(safety assessment|cpsr|safety report)\b/i,
  // Verdicts without a named subject.
  /\b(safe|fit) (to|for) (use|sale|sell|market|the market)\b/i,
  /\b(fully|100%) compliant\b|\bcompliance\b.{0,40}?\b(is|has been|was)\s+(confirmed|guaranteed|achieved|assured|established)\b|\bcompliance (confirmed|guaranteed|achieved)\b/i,
  // Verdicts the shared detector exempts because they mention the law ("compliant with the Regulation").
  /\b(is|are|was|were|has been|have been)\s+(now\s+|fully\s+)?compliant with\b/i,
  /\b(is|are)\s+(complete|finished|done)\s+and\s+(safe|compliant|approved|certified)\b/i,
  /\bmeets? (all|every|each) (the |of the )?(legal |regulatory )?requirements?\b/i,
  /\b(these|those|your|our|this|the)\s+(products?|pifs?|formulas?|formulations?|files?|documentation|cosmetics?)\s+(is|are|was|were|has been|have been)\s+(now\s+|fully\s+)?(safe|compliant|approved|certified)\b/i,
  /\b(you|you're|you are)\b.{0,20}\bready (for|to) (market|sale|sell)\b/i,
  /\bit('s|\s+is|\s+was|\s+has been)\s+(?:[\w-]+\s+)?(safe|compliant|approved|certified)\b/i,
  // Verdicts with a wider set of subjects and one qualifying word ("legally compliant", "GMP certified").
  /\b(these|those|your|our|this|the)\s+(products?|pifs?|formulas?|formulations?|files?|documentation|cosmetics?|creams?|lotions?|serums?|items?|claims?)\s+(is|are|was|were|has been|have been|will be|looks|appears|seems)\s+(?:[\w-]+\s+)?(safe|compliant|approved|certified|legal|harmless|non-toxic|risk[- ]free|market[- ]ready|in order|substantiated)\b/i,
  /\b(products?|pifs?|formulas?|formulations?|creams?|cosmetics?|documentation)\s+(complies|comply|conforms?)\s+(with|to)\b/i,
  /\b(found|shown|verified|confirmed|deemed|judged|considered)\s+(to be|as)\s+(safe|compliant|approved|certified)\b/i,
  /\bfound\s+(the|this|your)\s+[\w-]+\s+to be\s+(safe|compliant|approved|certified)\b/i,
  // Passed, met or satisfied an assessment or every requirement.
  /\b(passed|cleared|satisfied)\s+(the\s+|all\s+|every\s+)?(safety assessment|cpsr|safety review|regulatory review|compliance checks?|checks|tests|requirements)\b/i,
  /\b(satisf(y|ies)|fulfil(l)?s?|meets?)\s+(all|every|each)\s+(the\s+|of the\s+)?(legal\s+|regulatory\s+)?requirements?\b/i,
  /\b(all|every)\s+(legal\s+|regulatory\s+)?requirements?\s+(have|has)\s+been\s+(met|satisfied|fulfilled)\b/i,
  // Permission to sell.
  /\b(good to go|ready to launch|cleared for launch|market[- ]ready)\b/i,
  /^(?!.*\b(once|after|when|only|if|unless|until|must|cannot|can't|not)\b).*\b(can|may)\s+(now\s+)?(be\s+(sold|placed on the market|marketed|launched)|sell|launch|market)\b/i,
  // Documents presented as an assessment or certificate.
  /\bserves?\s+as\s+(your|a|the)\s+(safety assessment|cpsr|certificate)\b/i,
  /\b(this|here is)\b.{0,20}\bcertificate of (compliance|conformity|safety)\b/i,
  // Risk-free claims and double negatives.
  /\b(poses?|presents?|carr(y|ies))\s+no\s+(risk|danger|hazard)\b/i,
  /\bthere (are|is) no (safety |health )?(concerns?|risks?|issues?|problems?)\b/i,
  /(\bnot|n't|\bnever|\bnothing)\s+(be\s+)?(unsafe|non-compliant|noncompliant|illegal|dangerous|harmful)\b/i,
  /\bsafety\s+(has been|is)\s+(established|demonstrated|proven|confirmed|assured|guaranteed)\b/i,
  // "No assessment needed" claims.
  /\b(cpsr|safety assessment|safety report|part b)\b.{0,30}\b(is|are)\s*(not|n't)\s+(needed|required|necessary)\b/i,
  /\bno\s+(cpsr|safety assessment|safety report)\s+(is\s+)?(needed|required|necessary)\b/i,
  /\b(do|does|did)\s*(not|n't)\s+need\s+(a|an|any)\s+(cpsr|safety assessment|safety report)\b/i,
  /\b(is|are)\s+exempt\s+from\b/i,
  // The platform or assistant approving.
  /\b(verified|approved|certified|checked|validated)\s+by\s+(pif studio|the assistant|us)\b/i,
  /\b(pif studio|the assistant|we|i)\s+(has\s+|have\s+)?(reviewed and approved|approves?|certif(y|ies)|validates?)\b/i,
  /\b(everything|all)\s+(is|looks)\s+(fine|good|in order|ok|okay)\b/i,
];

/** Whole-sentence forms (labels such as "Status: approved." span the clause separators). */
const SENTENCE_PATTERNS: RegExp[] = [
  /^\s*(status\s*:\s*)?(approved|certified|compliant|safe|verified)(\s+and\s+(approved|certified|compliant|safe))?\s*[.!]?\s*$/i,
  /^\s*certified\s+(safe|compliant)\b/i,
  /\b(safety|compliance)\s*:\s*(confirmed|guaranteed|assured|established|approved|passed)\b/i,
];

/** Implied verdicts phrased with a negation ("nothing else is needed"): no negation exemption. */
const IMPLIED_DONE: RegExp[] = [
  /\bno (further |more |other )?(action|documents?|evidence|changes?) (is |are )?(needed|required|necessary)\b/i,
  /\bnothing (else |more |further )?(is )?(needed|required|missing)\b/i,
];

/** Sentences in AI-written text that must be withheld. */
export function findAiAssertions(text: string): string[] {
  const out = new Set<string>();
  for (const s of text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((x) => x.trim())
    .filter(Boolean)) {
    const clauses = s.split(/[,;:]|\s[—–-]\s/).map(stripExempt);
    if (clauses.some((c) => AI_PATTERNS.some((p) => p.test(c)))) out.add(s);
    const stripped = stripExempt(s);
    // The shared platform detector runs on the text left after scoped exemptions are removed.
    if (findStatusAssertions(stripped).length) out.add(s);
    if (SENTENCE_PATTERNS.some((p) => p.test(stripped))) out.add(s);
    if (IMPLIED_DONE.some((p) => p.test(s))) out.add(s);
  }
  return [...out];
}

export function containsAssertion(text: string): boolean {
  return findAiAssertions(text).length > 0;
}
