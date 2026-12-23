# AI Core (Milestone 3): architecture and data flow

Status: **disconnected** (ADR 0003,
[Amendment 1 to §3](../decisions/0003-generation-charging-privacy-and-preservation.md#amendment-1-to-3)).
AI processing of customer documents and formulation information is prohibited, and no field is
approved. Current rules and controls: `docs/security/ai-data-processing.md` §1.

**What exists today**

| Part | State |
|---|---|
| `lib/ai/policy.ts` | Active. The input rules; every input is refused today |
| `lib/ai/run.ts` | Kept, refuses at step 0 (`AI_PROHIBITED`). Nothing calls it |
| `lib/ai/providers/*`, `prompt.ts`, `tasks.ts`, `verify.ts`, `language.ts`, `text.ts`, `cost.ts` | Kept for the synthetic evaluation and unit tests. No route from the application |
| `lib/ai/consistency.ts`, `explanations.ts` | Deterministic, not AI. Unused since the assistant page was removed |
| `lib/ai/server.ts`, `messages.ts`, the assistant page, the consent form and all AI actions except withdrawal | Removed |
| Migration `20261223003910_ai_processing_prohibited.sql` | Database refusals; overrides the behaviour of migrations 1500 and 1600 described below |

**Everything below is the Milestone 3 design as built on 2026-12-15**, kept as a technical reference
for the retained code and stored data. Where it says that something is processed, consented to or
accepted, that is no longer possible.

## 1. What it did

| Function | Engine | How |
|---|---|---|
| Document information extraction | `document_extraction` (AI) | Product, business, manufacturing and claims facts from supplier specs, GMP evidence, test reports and similar documents |
| Ingredient and formulation extraction | `ingredient_extraction` (AI) | INCI names, trade names, concentrations exactly as written, functions. Concentrations are parsed by code, never by the model |
| Structured PIF section suggestions / section organisation | Output of the engines above, mapped by code (`FIELD_TARGETS`, `KIND_STEP`) | A fixed whitelist of wizard fields (`app.ai_section_field_allowed`); everything else becomes a note |
| Document type and PIF section | `document_classification` (AI) | A note only; the upload's type is never changed automatically |
| Supporting evidence summaries | `evidence_summary` (AI) | Quoted points with pages; assertions are withheld |
| Missing information detection | Deterministic completeness checker (M2) + the engines' `not_found` lists | No AI judgement of completeness |
| Cross-document consistency | `lib/ai/consistency.ts` (deterministic) | Documents that disagree with each other, with the record or with the formulation |
| Explanations of documentation requirements | `lib/ai/explanations.ts` (fixed text, not AI) | One draft explanation per completeness rule (18 rules), marked "awaiting professional review" |

CPSRs and generated PIFs are never eligible for any engine (P7, stricter than the earlier design,
which allowed CPSRs under the formulation consent; see D24).

## 2. Data flow of one run

```
Customer (editor+) ── server action runAssistant ──► aiActor(): explicit organisation (cookie or single
                                                         membership) must equal the form's organisation
  runAiTask (lib/ai/run.ts)
   1. Platform gate          AI_EXTERNAL_PROCESSING_ENABLED, else AI_DISABLED (nothing read)
   2. Document lookup        organisation-scoped; task/kind eligibility; record and formulation belong to the org
   3. ai_authorise (SQL)     editor role; document available, not excluded, not CPSR; consent for the scope
                             (confidential → formulation_data); consent's notice version is current
   4. Read the original      private bucket, SHA-256 must equal the stored hash (INTEGRITY_FAILED)
   5. Text                   PDFs with a text layer and CSV only (P8); length ≤ AI_MAX_INPUT_CHARS
   6. Cache                  same organisation + same bytes + engine + prompt version + model → reuse,
                             no provider call, no budget
   7. begin_ai_run (SQL)     per-organisation lock; monthly runs, monthly cost ceiling, hourly rate (D25)
   8. Prompt                 fixed rules + document between random DOC-<hex> markers; injection detector
   9. Provider               mock (in-process) or OpenAI Responses API (store:false, strict json_schema)
  10. Schema                 JSON.parse + strict zod schema, else SCHEMA_INVALID (nothing stored)
  11. Verify                 every value must appear in a quote that occurs in the document; regulatory
                             wording detector on AI-written text; flags; confidence caps
  12. store_ai_result (SQL)  locks the consent row, re-authorises (withdrawn → result discarded), stores
                             the extraction and proposals with the record's current value as base_value
  13. finish_ai_run          tokens, cost, latency, outcome; audit entry without content
Customer reviews ── decideSuggestion ──► decide_ai_suggestion (SQL): accept (optionally edited) / reject
```

Nothing in steps 1–13 changes product information. Only `decide_ai_suggestion` writes to the
record, after a person accepts, and only:

- if the field still holds the value it had when the suggestion was made (`STALE_SUGGESTION`
  otherwise);
- if the field is empty, or the person ticked "Replace the current value" (`CONFIRM_REPLACE`);
- for ingredients: INCI required; a duplicate INCI needs the same explicit confirmation; locked
  formulations are refused.

Accepted values are labelled "AI-assisted, confirmed by your organisation"; the audit log records
who decided, when, whether the value was edited and whether it replaced an existing value.

## 3. Components

| Path | Role |
|---|---|
| `lib/ai/run.ts` | The pipeline above; returns error codes, never provider or database text |
| `lib/ai/server.ts` | Reads configuration, picks the provider (`openai` only if configured **and** `AI_LIVE_PROVIDER_APPROVED`), builds dependencies |
| `lib/ai/tasks.ts` | Task definitions, strict zod schemas (no verdict fields), prompt versions, eligible kinds, scope |
| `lib/ai/prompt.ts` | Sanitising, random delimiters, injection detection |
| `lib/ai/verify.ts` | Source verification, unit parsing, flags, confidence caps |
| `lib/ai/language.ts` | Regulatory wording detector for AI text (extends `lib/regulatory/status.ts`) |
| `lib/ai/providers/{openai,mock}.ts` | Provider adapters. OpenAI: text-only, `store: false`, no tools or files; errors keep only the HTTP status |
| `lib/ai/log.ts` | Content-free log lines (whitelisted keys, codes and numbers only) |
| `lib/ai/consistency.ts`, `lib/ai/explanations.ts` | Deterministic consistency checks and fixed explanations |
| `lib/pif/context.ts` (`selectedOrganisation`, `aiActor`) | Explicit organisation selection for AI (D23, P1) |
| `app/(dashboard)/dashboard/_actions/ai.ts` | Server actions: select organisation, consent, withdrawal, exclusion, run, decide |
| `app/(dashboard)/dashboard/pifs/[recordId]/assistant/page.tsx` | Assistant page |
| `components/ai/*` | Organisation selector, consent panel |
| `supabase/migrations/20261215001500_ai_core.sql` | Schema and functions (§5) |

## 4. Providers and configuration

| Variable | Default | Meaning |
|---|---|---|
| `AI_EXTERNAL_PROCESSING_ENABLED` | `false` | Platform gate |
| `AI_PROVIDER` | `mock` | `mock`: deterministic in-process heuristics, for development and CI with synthetic documents. Refused with the gate open in Vercel production. `openai`: refused unless the next three are set |
| `AI_LIVE_PROVIDER_APPROVED` | `false` | Owner approval of live activation (D11) |
| `OPENAI_API_KEY`, `AI_MODEL_STANDARD` | empty | Server-only secret; model not chosen (D26) |
| `AI_PRICE_*_MICRO_GBP_PER_1K` | 100 / 400 | Placeholder prices for cost accounting (D26) |
| `AI_RUNS_PER_MONTH_FREE` / `_SUBSCRIBER`, `AI_RUNS_PER_HOUR`, `AI_MONTHLY_COST_CEILING_MICRO_GBP` | 20 / 100, 30, 500000 (£0.50) | Provisional fair-use limits (D25) |
| `AI_MAX_INPUT_CHARS`, `AI_MAX_OUTPUT_TOKENS`, `AI_REQUEST_TIMEOUT_SECONDS` | 60000, 4000, 40 | Request bounds |

The mock never leaves the process, so CI and E2E run the whole flow without any paid service. The
OpenAI adapter is covered by unit tests with a fake `fetch` only; it has never been called.

## 5. Database (migration `20261215001500_ai_core.sql`)

- **`ai_suggestions`** (new, 35th public table): one proposal per value or note, with `evidence`
  (document, page, verbatim quote), `confidence`, `flags`, `base_value` (the record's value when
  proposed), `status` (`proposed`, `accepted`, `rejected`, `superseded`) and the decision fields.
  Customers can read their organisation's rows (viewer+); all writes go through service functions.
- **`ai_usage_events`**: adds scope, provider, provider_called, injection_suspected, actor and
  finish time. Never content.
- **`document_extractions`**: adds consent and usage-event links, an engine check, an output size
  limit and an organisation-scoped cache index; direct customer updates are revoked.
- Service-only functions: `ai_authorise`, `begin_ai_run`, `finish_ai_run`, `record_ai_event`,
  `store_ai_result`, `decide_ai_suggestion`, `ai_usage_summary`; `record_ai_consent` now renews
  consent given under an older notice.

## 6. Safeguards against regulatory overreach

1. Schemas have no verdict fields (control 1 in `regulatory-risks.md` §4).
2. Values without a verifiable quote are dropped; values the model "completes" never reach the customer.
3. AI-written text (summaries, uncertainty notes) passes the wording detector; anything asserting
   safety, compliance, approval, certification, professional verification, a produced assessment or
   readiness for market is withheld and counted (`blocked_assertion`).
4. Status wording quoted from the customer's own document stays an attributed quotation with a
   warning flag (`quoted_status_wording`).
5. CPSRs are never read; no engine can produce CPSR content.
6. Stage (b) of the assertion check (a second, classifying AI call) is **not built**: flagged text
   is always withheld (fail-closed), which is stricter.
7. Exemptions are clause-scoped (since migration 1600's companion change): negations, conditions
   and attributions remove only the words they govern before the patterns run. Corpus: 429
   sentences, all 204 disallowed blocked, one known false positive kept withheld on purpose
   (`docs/reviews/pre-milestone-4-decisions.md` §6).

## 7. Safeguards added before Milestone 4 (migration `20261215001600_ai_safeguards.sql`)

**CPSR exclusion (D24, since superseded: migration 3910 extends it to every document).** Besides the pipeline check, database triggers refuse any job
other than `document_scan`, `pif_generation` and `data_export` that names a CPSR or generated PIF,
any run or cache hit, extraction or suggestion that uses one, and any change to a document's kind.
They apply to every role, including the service role.

**Cost reservation (D25).** `begin_ai_run(…, p_estimated_cost_micro_gbp)` reserves the worst-case
cost of a run (prompt characters ÷ 2 as input tokens plus the full output cap, `lib/ai/cost.ts`)
under a per-organisation lock and refuses when spent + open reservations + this estimate would pass
the ceiling. `finish_ai_run` replaces the reservation with the actual cost. Missing limits or
estimates fail closed. `ai_usage_summary` reports runs, distinct documents processed and runs by task.

**Evidence when a source is removed or replaced.** Each suggestion has an `evidence_state`
derived from its source and evidence documents (worst state wins):

| State | When |
|---|---|
| `current` | every source is available and not superseded |
| `source_replaced` | a newer upload of a source is available |
| `source_removal_requested` | a removal request is open on a source |
| `source_unavailable` | a source failed integrity, was rejected or is missing |

Triggers on `pif_documents` (status, removal request) recompute it and audit the change, without
content. Effects: a proposal without current evidence cannot be accepted (`SOURCE_UNAVAILABLE`) and
is shown apart; an accepted value is never changed or deleted automatically, but keeps its
provenance and is shown with a warning; consistency checks ignore it. Nothing is deleted, and the
state returns to `current` if the source becomes available again. When D18 allows permanent
deletion, the procedure must remove stored quotes with the document while keeping the accepted
value and its AI-assisted marker (the `ai_suggestions` foreign key currently cascades and must be
revisited then).
