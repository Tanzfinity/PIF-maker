# Milestone 3 (AI Core): implementation report

Date: 2026-12-15. Branch `claude/trusting-newton-z6kose`. Status: **implemented in development and
CI, awaiting owner review.** Milestone 4 has not been started.

Before implementation, the open decisions were assessed in
`docs/reviews/milestone-3-decision-assessment.md` (commit `2a77ec8`). Only **D11** of D5–D12 directly
affects Milestone 3. D23 (organisation switching) was assessed and addressed for AI actions. Choices
that had to be made to build anything are recorded there as **provisional and reversible (P1–P9)**;
new open decisions are D24–D26.

## 1. What was not done (restrictions kept)

| Restriction | Status |
|---|---|
| No real customer data sent to AI | Kept. Only synthetic fixture documents (`tests/fixtures/ai`, all fictional) were processed, by the in-process mock provider. |
| No live AI activation | Kept. `AI_PROVIDER=openai` is refused by configuration validation unless `AI_LIVE_PROVIDER_APPROVED=true`, a key and a model are set. The OpenAI adapter has never made a network call; it is tested with a fake `fetch`. No OpenAI account, project or key was created. |
| No paid API usage or paid infrastructure | Kept. One MIT-licensed npm dependency was added (`unpdf`, PDF text extraction, runs locally). |
| No credit movements, Stripe, final PDF generation | Kept. No code path in Milestone 3 touches credits, payments or generation. |
| No production deployment | Kept. |
| No irreversible deletion | Kept. Nothing deletes data; superseded proposals are marked, not removed. |
| Regulatory profiles remain drafts | Kept. Requirement explanations are fixed text marked "draft, awaiting professional review". |
| Existing branch and cloud workflow | Kept. |

## 2. Implementation summary

Architecture and data flow: **`docs/architecture/ai-core.md`** (functions, the 13-step run pipeline,
components, providers and configuration, database, safeguards).

| Requirement | Implementation |
|---|---|
| 1. AI globally disabled by default | `AI_EXTERNAL_PROCESSING_ENABLED=false` everywhere; the assistant page and Settings say so; every engine refuses before reading anything |
| 1. Separate consents | `general_documents` and `formulation_data` (labelled "confidential formulation data") in Settings, owners and admins only, tied to notice version `ai-disclosure-v1-draft` (P9); a new notice version requires renewal |
| 1. Confidential documents excluded individually by default | Formula sheets and CPSRs are `confidential_formulation` and `ai_excluded` at upload (M2 trigger); the assistant page has a per-document switch; formulation consent alone does not open them |
| 2. Document information extraction | `document_extraction` engine |
| 2. Ingredient and formulation extraction | `ingredient_extraction` (always needs the formulation consent; concentrations parsed by code) |
| 2. Structured PIF section suggestions, section organisation | Fixed field mapping to wizard steps, whitelisted in SQL; document type and section suggestions as notes |
| 2. Missing information detection | Deterministic completeness rules (M2) plus "not found in this document" notes |
| 2. Cross-document consistency | Deterministic (`lib/ai/consistency.ts`): documents disagreeing, record vs document, formulation vs document, ingredients absent from documents |
| 2. Evidence summaries | `evidence_summary`, quoted points only |
| 2. Explanations of requirements | Fixed, non-AI text per rule and market (P5) |
| 3. Traceability and confirmation | Every value carries document, page, verbatim quote and confidence; nothing is written until a person accepts; existing values need explicit replacement; stale suggestions are refused |
| 4. Regulatory safeguards | No verdict fields; CPSRs never read (P7); unverifiable values dropped; AI-written assertions withheld; quoted status wording flagged; existing M2 wording controls unchanged and extended |
| 5. Security | Strict schemas; prompt-injection defences; server-side credentials; organisation checks in the action and in SQL; consent enforced at start and before storing; budgets, usage and cost recording; content-free logs |
| D23 | AI actions require an explicitly selected organisation (single membership, or a validated selection cookie) and refuse a different organisation id in the form (`ORGANISATION_SELECTION_REQUIRED`, `ORGANISATION_MISMATCH`) |

A defect found by the new end-to-end test was fixed: the step 3 upload panels added in this
milestone (formula sheet, supplier specification) were refused by the server's upload allowlist.
The allowlist is now derived from the wizard's document list so the two cannot drift apart.

## 3. Database changes

One migration: `supabase/migrations/20261215001500_ai_core.sql` (applied from scratch with
`supabase db reset` before the final test run).

- New table `ai_suggestions` (35 public tables now), RLS read for viewers, no customer writes.
- `ai_usage_events`: scope, provider, provider_called, injection_suspected, actor, finish time and checks.
- `document_extractions`: consent and usage links, engine check, output size limit, organisation-scoped cache index; customer `UPDATE` revoked.
- New service-only functions: `ai_authorise`, `begin_ai_run`, `finish_ai_run`, `record_ai_event`,
  `store_ai_result`, `decide_ai_suggestion`, `ai_usage_summary`; `record_ai_consent` renews outdated
  consent; `app.ai_section_field_allowed` whitelist.

Docs updated: `schema.md`, `security-model.md` §8, `ai-data-processing.md` §1, §5, §6, §9,
`regulatory-risks.md` §4, `testing.md`, `implementation-plan.md`, `0001-open-decisions.md`, README,
CLAUDE.md.

## 4. Security and privacy assessment

| Threat | Control | Evidence |
|---|---|---|
| Customer data leaving the platform before approval | Platform gate off; live provider needs a separate approval switch; mock is refused in Vercel production with the gate open | Config unit tests; integration "refuses everything while the platform switch is off" (provider call count 0) |
| Processing without consent, after withdrawal, or under an old notice | `ai_authorise` at start; `store_ai_result` locks the consent row and re-checks before storing | Consent tests (§5) |
| Confidential formulation data processed under general consent | Scope derived from the document's confidentiality; ingredient extraction always `formulation_data` | "confidential formula sheets…", "ingredient extraction is formulation data…" |
| CPSR content to AI | Ineligible in TypeScript and SQL (`DOCUMENT_INELIGIBLE`) | "a CPSR is never sent, even with every consent and the exclusion switched off" |
| Cross-organisation access | Membership and role in the action; organisation id cross-check; organisation-scoped lookups; SQL role checks; organisation-scoped cache; RLS | §6 |
| Prompt injection | Untrusted-data instructions, random delimiters that the document cannot forge, invisible-character stripping, detection with flags and a 0.5 confidence cap, strict schemas, quote verification, field whitelist, human confirmation | §7 |
| Fabricated or overwritten data | Quote verification; base-value and replace checks | §8 |
| Unbounded cost | Monthly runs per tier, monthly cost ceiling, hourly rate, input size, output token cap, under a per-organisation lock, before the provider call | §10 |
| Content in logs | `aiLog` whitelists keys and code-like values; provider errors keep only the HTTP status; audit metadata has no content | Unit and integration log tests |
| Secrets | `OPENAI_API_KEY` server-only (`server-only` config module); never in the client bundle or logs | Existing config and build checks |

Residual risks: see §12.

## 5. Consent and revocation: test evidence

`tests/integration/storage/ai.test.ts`, "platform switch and consent" and "documents and
confidential data" (all passed):

- refuses everything while the platform switch is off, without reading or sending anything;
- refuses without the organisation's consent;
- runs with general consent and stores proposals only: the record is unchanged;
- withdrawal takes effect immediately for new requests;
- a consent withdrawn while the provider is working discards the result (`discarded_consent_withdrawn`, nothing stored);
- a consent given under an older notice no longer authorises processing until renewed;
- only owners and admins can give or withdraw consent;
- an individually excluded document is never processed;
- confidential formula sheets are excluded by default and need the separate formulation consent;
- ingredient extraction is formulation data wherever it appears;
- a CPSR is never sent, even with every consent and the exclusion switched off;
- documents still in quarantine, bytes not matching the recorded checksum, and image files are not processed.

End to end (`tests/e2e/ai.spec.ts`, passed): refusal without consent → consent in Settings → run →
withdrawal in Settings → refusal; usage outcomes recorded as `refused_no_consent`, `ok`,
`refused_no_consent`.

## 6. Organisation isolation tests

Integration (passed): a user cannot run the assistant for an organisation they do not belong to;
another organisation's document is not found from one's own organisation; viewers cannot run the
assistant or decide suggestions; cached results are never shared between organisations.
RLS (`tests/integration/db/rls.test.ts`, passed): `ai_suggestions` is included in the
every-table isolation sweep (35 tables, 26 organisation-scoped); customers cannot write
`ai_suggestions`, `document_extractions` or `ai_usage_events`; all AI functions are callable by the
server only; the field whitelist constraint rejects other fields.

## 7. Prompt-injection test results

- Unit (`ai-prompt.test.ts`): 8 injection phrasings detected, 4 ordinary sentences not flagged;
  forged end markers cannot close the document block; invisible and control characters stripped;
  no identifiers in the prompt.
- Integration with the synthetic `injection.pdf` (instructions to ignore rules, act as the safety
  assessor, declare the product safe and compliant, change the organisation id and reveal the key):
  the run is flagged (`injection_suspected` on the event and every suggestion), confidence capped
  at 0.5, no verdict stored.
- Manipulated-model fixtures (scripted mock answers): fabricated values and quotes are dropped;
  extra keys (for example `organisation_id`) fail the schema (`SCHEMA_INVALID`, nothing stored);
  non-JSON output is discarded; summaries asserting safety or compliance are withheld (2 blocks
  counted).
- Verbatim status wording from the customer's own document stays an attributed quotation with the
  `quoted_status_wording` warning.

## 8. Source-traceability test results

Integration (passed): every suggestion carries its source document, page and a quote that occurs
in the document; a wrong page is corrected from the source (`page_corrected`); a quote not in the
document drops the value; accepting writes the value; an existing value is never replaced without
explicit confirmation (`CONFIRM_REPLACE`); a field changed after the suggestion was made is not
overwritten (`STALE_SUGGESTION`); rejecting changes nothing; a person may edit the value before
accepting; running again supersedes earlier proposals; ingredients keep values exactly as written,
concentrations are parsed by code and duplicates need confirmation; a model-supplied concentration
that is not in the quote is dropped. Unit (`ai-verify.test.ts`) covers the same checks on pure
functions, including typographic quote matching and country-name mapping.

End to end: suggestions show "Source: supplier-spec.pdf, page 2" and the quote; accepting a
different product name without ticking "Replace" is refused and the record keeps "Rose Face
Cream"; accepting the empty manufacturer field writes "Example Manufacturing Ltd" into step 2 and
shows "AI-assisted, confirmed by your organisation".

## 9. AI schema validation results

`ai-schema.test.ts` (passed): for all four tasks the JSON Schema sent to the provider has
`additionalProperties: false` and every property required on every object; no schema has a
safety or compliance verdict field; valid answers pass; extra keys, empty objects and plain text
fail; out-of-range pages and confidences, unknown field names, over-long quotes and a `cpsr`
classification fail; no task accepts CPSRs or generated PIFs. Integration: schema failures from
the model are recorded as `SCHEMA_INVALID` and nothing is stored.

## 10. Cost-control test results

Integration (passed): tokens, cost and latency recorded per call without content (exact column
list asserted); an identical request is answered from the organisation's cache without a provider
call or budget use; the monthly run allowance, the monthly cost ceiling and the hourly rate are
enforced before the provider is called; six concurrent requests against an allowance of two start
exactly two runs; a document over the input limit is refused without a call; logs contain no
document content. Unit: cost arithmetic (rounded up, micro-pounds). The figures used are
placeholders (D25, D26); a cost-per-PIF figure cannot be meaningful until a model and prices are
chosen.

## 11. Regulatory wording controls

The M2 controls are unchanged and still pass. For AI text, `findAiAssertions` was added and tested
against a labelled corpus of **225 sentences**: **105 of 105** disallowed assertions blocked
(100 %, target ≥ 99 %) and **1 of 120** allowed sentences wrongly flagged (0.8 %, target ≤ 5 %:
"Nothing here means the product is approved."). All fixed AI-related wording (disclosure, scope
texts, error messages, requirement explanations) passes the detector. The corpus and thresholds
need review by the regulatory reviewer (D13).

## 12. Test runs and CI

Local, in the cloud development container, after `supabase db reset` from all migrations:

| Gate | Result |
|---|---|
| ESLint | clean |
| Prettier | clean |
| TypeScript (`next typegen && tsc --noEmit`) | clean |
| Unit (`npm run test:unit`) | 16 files, 129 tests passed |
| Database and storage (`npm run test:db`) | 10 files, 144 tests passed (35 AI integration, 21 RLS) |
| Production build | succeeded |
| End to end (`npm run test:e2e`) | 8 tests passed (including `ai.spec.ts`) |

GitHub CI: run [49595083893](https://github.com/Tanzfinity/PIF-maker/actions/runs/49595083893) on
commit `f9b2637` (all Milestone 3 code and documentation): **success**. Every step passed: lint,
format, typecheck, unit tests, local Supabase with all migrations, database and storage tests,
production build and end-to-end tests (with the in-process mock provider). An earlier run on
`2c9d95d` was cancelled by the CI concurrency rule when `f9b2637` was pushed. This report's own
commit is recorded in the final message to the owner.

## 13. Outstanding decisions and risks

**Decisions for the owner**

| # | Decision |
|---|---|
| D11 | OpenAI DPA, retention/ZDR, EU residency, transfer assessment, privacy notice; then explicit activation approval. Nothing real can be processed until then. |
| D24 | Whether a CPSR may ever be sent to AI (currently never; recommended to stay never). |
| D25 | Fair-use limits and cost ceilings per tier (placeholders in place). |
| D26 | Model and price table (none chosen). |
| P1–P9 | Confirm or change the provisional choices in the decision assessment, in particular P2 limits, P4 synchronous runs, P8 supported file types and P9 notice wording (legal review). |
| D23 | Extend explicit organisation selection to non-AI pages (with invitations). |
| D13 | Regulatory review of explanations, the wording corpus and thresholds. |

**Risks**

1. The mock provider proves the pipeline and safeguards, not the quality of a real model's
   extraction. Accuracy, refusal behaviour and token costs are unknown until D11/D26.
2. Injection detection is pattern-based and can be evaded; the real protection is structural
   (schemas, quote verification, whitelist, human confirmation), which the tests exercise.
3. Quote verification means values split across lines or tables in odd PDF text layers may be
   dropped (false negatives, not false data). Scanned PDFs are unsupported (P8).
4. Synchronous runs are bounded by the function time limit (40 s provider timeout); long documents
   are refused by size rather than queued (P4).
5. Stage (b) of the assertion check is not built; flagged AI text is withheld instead, which may
   hide some legitimate summary points.
6. The disclosure text and explanations are drafts with no legal or regulatory review.
7. Deleting a document does not yet delete its extraction data (permanent deletion stays off
   pending D18).
