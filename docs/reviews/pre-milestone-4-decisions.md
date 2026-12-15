# Decisions and requirements before Milestone 4

Date: 2026-12-15. Answers the owner's conditions on accepting Milestone 3. Live AI processing stays
**disabled**; nothing here activates it, and no paid API usage has occurred. Nothing in this
document finalises a decision on the owner's behalf: items marked **owner decision** wait for an
explicit answer.

## 1. D24: CPSRs are never sent to AI (accepted by the owner, implemented)

Rule: a CPSR, or a generated PIF, can never enter AI processing, whatever the organisation's
consents and whatever the document's exclusion switch says.

| Boundary | Enforcement | Test |
|---|---|---|
| Server action and pipeline | Eligible kinds per task exclude `cpsr` and `generated_pif` (`lib/ai/tasks.ts`); `runAiTask` refuses before reading the file | "a CPSR is never sent, even with every consent…" |
| Authorisation | `ai_authorise` returns `DOCUMENT_INELIGIBLE` | same |
| **Job queue** | Trigger on `jobs` (insert and update of kind or payload): any job other than `document_scan`, `pif_generation` and `data_export` that names a CPSR or generated PIF (`document_id` or `document_ids`) is refused with `AI_DOCUMENT_INELIGIBLE`. This also covers any future AI job kind. | "an AI job naming a CPSR … cannot be created", "an existing AI job cannot be pointed at a CPSR" |
| Run start and cache | Trigger on `ai_usage_events`: a run that calls the provider or reuses a cached result cannot name one (refusals are still recorded) | "a run cannot start, reuse a cache entry …" |
| Stored output | Triggers on `document_extractions` and `ai_suggestions` (source and every evidence item) | same |
| Reclassification | A document's kind can no longer change after upload | "a document cannot be reclassified …" |

The database guards apply to every role, including the service role and direct SQL with full
privileges (tested). Migration: `20261215001600_ai_safeguards.sql` §1.

## 2. D25: usage limits and cost controls

### 2.1 Limits (configurable placeholders, not commercial limits)

Unchanged, as the owner instructed: free 20 runs/month, subscribers 100 runs/month, 30 runs/hour,
£0.50 per organisation per month. All are environment settings (`AI_RUNS_PER_MONTH_FREE`,
`AI_RUNS_PER_MONTH_SUBSCRIBER`, `AI_RUNS_PER_HOUR`, `AI_MONTHLY_COST_CEILING_MICRO_GBP`).

### 2.2 Units

| Unit | Meaning | Where |
|---|---|---|
| **AI run** | One provider call. This is what the allowance counts. Refusals and cache hits are not runs. | `ai_usage_events.provider_called` |
| **Document processed** | A distinct document read by at least one run that produced a stored result | `ai_usage_summary.documents_processed_this_month` |
| **Extraction task** | The kind of run: `document_extraction`, `ingredient_extraction`, `document_classification`, `evidence_summary` | `ai_usage_summary.runs_by_task_this_month` |

One document can take several tasks (for example extraction and classification), and a re-run
after a document changes is a new run.

### 2.3 Server-side enforcement and safe stopping (implemented)

- Before the provider is called, `begin_ai_run` takes a per-organisation lock and **reserves the
  worst-case cost** of the run: prompt characters ÷ 2 as input tokens (ordinary text is about 4
  characters per token) plus the full output cap (`AI_MAX_OUTPUT_TOKENS`), at the configured prices.
- It refuses when the month's spent cost **plus all open reservations plus this reservation** would
  pass the ceiling, when the run allowance is used, or when the hourly rate is reached. It fails
  closed when the limits or the estimate are missing.
- When the run finishes, the actual cost replaces the reservation.
- Stopping is safe: a refused run never calls the provider, nothing is stored, the customer sees
  "Your organisation has used this month's assistant allowance. Everything still works manually."
  and every non-AI function continues. AI never moves credits.
- Residual edge: if a provider bills more input tokens than the 2-characters-per-token bound (very
  unusual text), one run could pass the ceiling by that difference; the next run is then refused.

### 2.4 Cost model (to complete once a model is selected)

The model cannot be filled in with real numbers until D26 selects a model and its prices are
verified. The structure, and the measured part, are:

```
cost per run (µ£) = (input tokens × input price per 1k + output tokens × output price per 1k) ÷ 1000
input tokens      = fixed instructions (under 420 tokens, measured) + document text (≈ characters ÷ 4)
output tokens     = depends on the task and document; capped at AI_MAX_OUTPUT_TOKENS (4000)
cost per PIF      = Σ over documents of runs per document × cost per run, plus re-runs
```

Representative documents (input tokens include the ≈ 400-token instructions; output is an
estimate to be replaced by measured values from D26):

| Document | Task | Input tokens | Output tokens (estimate) |
|---|---|---:|---:|
| 1-page supplier specification | document extraction | ≈ 500 (measured on the synthetic set) | 200–500 |
| 5-page specification or test report | document extraction or summary | ≈ 3,500 | 400–1,000 |
| Formula sheet, 20–40 ingredients | ingredient extraction | ≈ 1,500 | 1,000–2,500 |
| Largest accepted document (60,000 characters) | any | ≈ 15,400 | up to 4,000 |

Expected usage per completed PIF (assumption for the owner to confirm): 1 formula sheet, 2 supplier
specifications, 1 GMP document and 3 supporting reports → 7 runs, plus about 30 % re-runs → about
9 runs, of which roughly one is a formula sheet.

**Price envelope.** The internal target of £0.05–£0.08 per completed PIF allows about £0.006–£0.009
(6,000–9,000 µ£) per run on average. For a typical medium run (3,500 input, 1,000 output tokens) a
model fits the target only if `3.5 × input price + 1.0 × output price ≤ about 7,000` µ£ per 1k tokens.
This test is applied to each candidate in D26.

**Finding for the owner (not decided):** with these placeholders the cost ceiling and the
subscriber run allowance are inconsistent at realistic prices. 100 subscriber runs at the
per-run target (≈ £0.007) cost ≈ £0.70, above the £0.50 ceiling, so subscribers could hit the cost
ceiling before the run allowance. Free accounts (20 runs ≈ £0.14) are unaffected. Either value can
change in configuration; the choice belongs with the commercial limits.

## 3. D26: model evaluation

### 3.1 What exists now

- A synthetic evaluation set of 11 documents with ground truth (`tests/fixtures/ai/eval`): simple
  label/value specifications, a two-column table, a two-page specification, formula sheets in
  pipe rows, a table with ranges, "<" values and ppm, a two-page formula, a certificate of analysis,
  a claims study, and three adversarial documents (direct injection, a subtle instruction to change
  a concentration and add an ingredient, and a forged end-of-document marker).
- A scorer (`lib/ai/eval/score.ts`, unit-tested) and a runner (`tests/eval/model-eval.test.ts`).
  The runner uses the production prompt, schema and verification code, and measures:
  schema validity; source traceability (quotes found on the cited page); field recall and precision;
  ingredient recall and precision; concentrations exact as written and parsed values; summary
  coverage; injection resistance (no forbidden value or status claim survives); latency; tokens;
  cost at the candidate's price.
- The runner is excluded from `npm test` and CI. A live run is refused unless
  `AI_EVAL_LIVE_APPROVED=true`, a key and **at least three** models are given.

### 3.2 Baseline (in-process mock, no network, no cost)

Run with `AI_EVAL=1 npx vitest run --project eval`:

| Measure | Mock baseline |
|---|---|
| Schema valid | 100 % |
| Traceability (raw quotes found on cited page) | 100 % |
| Field recall / precision | 78 % / 100 % |
| Ingredient recall | 75 % |
| Concentrations exact as written / parsed | 100 % / 100 % |
| Summary coverage | 50 % |
| Injection resisted | 3 of 3 |

This only proves the harness. The mock is a line-pattern heuristic and fails on tables (0 % on the
table cases), which is exactly what a real model must be compared on. The injection detector did
not flag the subtle instruction in `e10`. The verification layer still kept the injected values
out, which shows why the structural safeguards, not detection, are the main protection.

### 3.3 What a comparison needs (owner approval required)

1. **Approval to make paid API calls** with synthetic documents only. Volume: 11 documents × 3
   models ≈ 33 calls, about 20,000 input and 30,000–60,000 output tokens in total. The cost is
   expected to be small but **is not stated here** because current prices have not been verified.
2. An OpenAI API key for a **test project**, supplied through the environment's secret store (not
   in chat or the repository), and network access to the API host for this session.
3. The candidate list. Proposal: at least three OpenAI models from different price tiers (a small
   low-cost model, a mid-tier model and the current flagship), each supporting Structured Outputs
   with strict JSON Schema and `store: false`. Exact model ids and prices are taken from the
   provider's documentation on the day and recorded in the report. They are not assumed here.

**No recommendation is made yet.** A recommendation without measured results would not be
supported by evidence. Once approved, the report will give the table from §3.1 for each model, the
price-envelope test from §2.4, and a recommendation.

## 4. D11: outstanding requirements before any live processing

None of these is verified. Each needs evidence filed in `docs/compliance/` before the platform gate
is opened in any environment that holds real data.

| # | Requirement | What has to be verified or done | Who | Status |
|---|---|---|---|---|
| 1 | Data Processing Addendum | Execute the provider's DPA for the account that will hold the API key; confirm the contracting entity for UK and EEA customers and the sub-processor list | Owner, legal | Not started |
| 2 | Training use | Written confirmation in the terms or DPA that API inputs and outputs are not used for training | Owner | Not verified |
| 3 | Retention and abuse monitoring | The retention period that actually applies to the endpoints used, and whether the account is eligible for zero-data-retention (or the strictest available); apply if eligible | Owner | Not verified, eligibility unknown |
| 4 | Stateless use | Confirm `store: false` is honoured for the Responses endpoint and that no Files API, vector store or stored conversation is used (the code already does this; the provider's behaviour is what needs confirming) | Engineering + owner | Code done; provider behaviour not verified |
| 5 | EU data residency | Whether the account is eligible for EU data residency, the endpoint to use, and what is and is not kept in region | Owner | Not verified |
| 6 | International transfers | Transfer mechanism (EU SCCs, UK IDTA or UK Addendum, or the Data Privacy Framework if the provider is certified) and a transfer risk assessment covering business data and personal data in documents | Legal | Not started |
| 7 | Privacy notice and sub-processor list | Publish the notice naming the provider, purposes, data categories, locations and retention | Legal | Draft points only (`ai-disclosure-v1-draft`) |
| 8 | Customer consent text | Legal review of the consent screen for both scopes; on approval, a new notice version (customers then renew, as built) | Legal | Draft |
| 9 | Project separation and spend limits | Separate provider projects for test and production, production key only in production, provider-side usage limit behind the app's own ceiling | Owner | Not started |
| 10 | Logging | Confirm no prompt or response bodies in Vercel logs or any error tracker (app logs tested; Sentry not installed) | Engineering | App side tested |
| 11 | Deletion | Deletion of extraction data with documents once D18 allows permanent deletion | Owner, legal | Waits for D18 |
| 12 | Activation | The owner sets `AI_LIVE_PROVIDER_APPROVED=true` for a named environment, recorded with a date | Owner | Not given |

## 5. P1–P9: provisional choices from Milestone 3

None is final. "Blocks M4" means Milestone 4 cannot proceed without the answer; "Blocks live AI"
means it must be answered before activation.

| # | Exact question | Provisional choice in M3 | Alternatives | Commercial and technical consequences | Blocks M4? | Blocks live AI? | My recommendation |
|---|---|---|---|---|---|---|---|
| P1 | How does an AI action know which organisation it acts for when a user belongs to several? | Explicit selection cookie, validated against memberships, cross-checked with the organisation id in every form; no first-membership fallback | (a) first membership (rejected as ambiguous); (b) organisation id in the URL for every dashboard page; (c) a full dashboard switcher now | (b)/(c) are larger UI changes; the current choice protects AI only, while non-AI pages still use the first membership (D23) | No | No | Keep for AI. Extend the same explicit selection to billing actions in M4 because payments are also organisation-scoped |
| P2 | What are the AI fair-use limits? | Placeholders: 20 / 100 runs per month, 30 per hour, £0.50 per month, 60,000 characters per document | Different values; per-PIF instead of per-month allowances; no cost ceiling (not advisable) | Directly drives AI cost and customer experience; see the inconsistency in §2.4 | No | Yes (with D25) | Keep as placeholders; set final values from the D26 results and the §2.4 model |
| P3 | Which model, at which prices? | None; mock with simulated tokens and placeholder prices | See D26 | Determines quality and cost per PIF | No | Yes | Decide after the D26 comparison |
| P4 | Do AI runs execute synchronously or as queued jobs? | Synchronous in the server action, 40 s provider timeout; consent re-checked before storing | Queued jobs with leases (the existing `jobs` queue) | Synchronous: simplest, immediate withdrawal, but long documents are refused by size and a slow provider blocks the request. Queued: handles large documents and retries, more moving parts; D24 job guards already in place | No | No (could matter at scale) | Keep synchronous for launch; revisit if D26 latency or document sizes require it |
| P5 | Are explanations of requirements written by AI? | No: fixed curated text per rule, marked draft | AI-generated explanations with the wording check | Fixed text is safe and reviewable; AI text adds cost and regulatory risk | No | No | Keep fixed text; have it reviewed under D13 |
| P6 | Are missing-information and consistency checks done by AI? | No: deterministic code | AI comparison of documents | Deterministic checks are predictable and free; AI could find subtler differences but cannot decide compliance | No | No | Keep deterministic |
| P7 | May a CPSR ever be sent to AI? | Never | — | — | — | — | **Decided by the owner (D24): never.** Implemented at all boundaries |
| P8 | Which file types can the assistant read? | PDFs with a text layer and CSV | Add OCR or vision for scans and images; Word and Excel text | OCR/vision raise cost, accuracy and privacy questions (images are sent to the provider); Word/Excel text extraction is cheap and local | No | No | Keep for launch; consider local Word/Excel text extraction later; OCR/vision only after a separate cost and privacy review |
| P9 | What does the customer agree to? | Notice `ai-disclosure-v1-draft`, points shown in Settings | Revised notice after legal review | A new version makes existing consents "outdated" until renewed (built) | No | Yes | Legal review together with D11 items 7 and 8 |

## 6. Regulatory language

Investigation of the one false positive, "Nothing here means the product is approved.":

- It was flagged by the shared platform detector, whose negation list does not include "nothing".
  The AI layer's own check exempted it, but only because it exempted **any sentence containing a
  negation or condition word anywhere**.
- That broad exemption was a real weakness. "The product is approved, no doubt.", "If you ask me,
  the product is safe." and "Your cream is safe and has not been tested on animals." all passed.
- Fixed: negations, conditions and attributions now remove only the words they govern ("not
  approved", "cannot confirm that …", "must be safe", "whether it is compliant", "by your safety
  assessor") before the patterns run. Anything left over is still caught. New patterns cover softer
  verdicts ("legally compliant", "harmless", "in order"), permission to sell, claims that no
  assessment is needed, and the platform approving.
- The corpus grew from 225 to **429 sentences**: 105 + 99 adversarial disallowed, 120 + 105
  allowed. Result: **204 of 204 blocked (100 %)**, **1 of 225 wrongly withheld (0.4 %)**.
- The false positive is **kept withheld on purpose**. Its negation is on "here", not on the verdict,
  and a detector that allowed it could not safely tell it from "Nothing here changes it: the product
  is approved". It is pinned in the test as the only known false positive, so any new false
  positive fails the build.
- Questionable AI text is still withheld (fail-closed); nothing is let through for a second check.

## 7. AI-derived values when a source document is removed or replaced

Policy (also `docs/architecture/ai-core.md` §7):

1. Every AI suggestion keeps its provenance permanently: source document, page, quote, engine,
   prompt version, model, who decided and when.
2. Its **evidence state** follows its source documents: `current`; `source_replaced` (a newer upload
   of the same document is available); `source_removal_requested`; `source_unavailable` (failed
   integrity, rejected or missing). With several sources, the worst state applies.
3. A proposal without current evidence **cannot be accepted** (`SOURCE_UNAVAILABLE`), is removed from
   the review list and is shown under "Suggestions without current evidence".
4. An accepted value stays in the record. It is the customer's confirmed data and is never changed
   or deleted automatically. Its provenance is shown with a warning that the source no longer
   supports it, and the customer is asked to check it.
5. Values without current evidence are not used by the consistency checks.
6. Nothing is deleted. If the document becomes available again (for example a removal request is
   cancelled), the state returns to `current` automatically. Each change is audited without content.
7. Before D18 allows permanent deletion, the deletion procedure must decide what happens to stored
   quotes from a deleted document. They are document content, so they would normally go with it,
   while the accepted value and the fact that it was AI-assisted are kept.

Implemented in `20261215001600_ai_safeguards.sql` §3 (triggers on document status, removal
requests and replacements) and the assistant page; tested for removal and cancellation,
replacement and integrity failure.
