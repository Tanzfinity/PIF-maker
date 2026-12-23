# AI data processing and confidential formulations

Status: **AI processing is prohibited and not available** (ADR 0003,
[Amendment 1 to §3](../decisions/0003-generation-charging-privacy-and-preservation.md#amendment-1-to-3)).
§1 and §6–§9 describe the current state. §2–§5 are the 2026-12-15 design for a provider integration
that was never activated. They are kept as **dormant** background for a possible future feature, and
nothing in them permits processing. Engineering design, not legal advice.

## 1. The rule

**No customer document, nothing extracted from one, and no protected formulation information is sent
to or processed by any AI provider.** Consent does not change this. It applies to mock and live
providers, in development, preview and production. No customer field is approved for AI either.

Protected formulation information means ingredient names, INCI names, CAS numbers, concentrations,
functions, trade names, ingredient suppliers, formula versions, formulation notes and any other
formulation-related free text. It is protected wherever it is written.

| Layer | What refuses |
|---|---|
| Configuration (`lib/config.ts`) | The configuration is rejected if `AI_EXTERNAL_PROCESSING_ENABLED` is true or `AI_PROVIDER` is not `mock`, in every environment. It is checked when it is first read, **not when the server starts**: signing in, the dashboard, jobs and everything else that reads it then fail with an error, while the server starts and public pages, including the sign-in form, still load. No code uses either setting to run AI |
| Application | No assistant page or link, no action that runs AI, gives consent, lifts an exclusion or accepts a suggestion. The code that connected the pipeline to a provider is removed |
| Pipeline (`lib/ai/run.ts`) | First step asks `lib/ai/policy.ts` and returns `AI_PROHIBITED` before any document lookup or read |
| Database (migration 3910) | `ai_authorise` and `store_ai_result` always refuse; `begin_ai_run` and `record_ai_consent` raise `AI_PROCESSING_PROHIBITED`; triggers refuse an extraction, a suggestion, a provider call or a cache reuse that names a document, any change to `accepted`, and the jobs described below. This holds for the service role too |
| Tests | `tests/unit/ai-gate.test.ts` fails if product code outside `lib/ai` imports the pipeline or a provider |

What the database half does **not** guarantee:

- **Jobs.** The guard refuses a job kind that starts with `ai_`, and refuses any other kind except
  `document_scan`, `pif_generation` and `data_export` if its payload names a document in the
  top-level keys `document_id` or `document_ids`. It does not recognise a document under another
  key or nested deeper, or an AI job with another kind of name. Such a job still does nothing: the
  application has no handler for it, and only the service role can create jobs.
- **Usage records.** `record_ai_event` accepts, from the service role only, a row with any outcome,
  whether or not it names a document. A row that names a document is refused only if it is marked as
  a provider call or a cache hit; `record_ai_event` cannot mark a provider call at all. Such a row
  could be misleading, for example by looking like a completed run on a document, but it holds
  metadata only: it processes no customer content and reaches no provider.
- **Rows without a document.** Direct writes by the service role to the AI tables are stopped by
  migration 3890, which removed its table access, not by 3910.

The product works fully without AI: wizard, uploads, completeness checks (deterministic), generation
and downloads.

## 2. Launch checklist for opening the platform gate in production

> **Dormant** (Amendment 1 to §3). Describes the earlier design; it permits nothing today.

Each item is recorded in `docs/compliance/` with a date and owner before the flag is set:

1. OpenAI API **Data Processing Addendum** executed for the organisation's API account, and the
   contracting entity for UK/EEA customers confirmed.
2. **Retention settings** confirmed and configured (§3).
3. **Transfer mechanism and transfer risk assessment** completed (§4).
4. **Privacy notice and sub-processor list** published, naming OpenAI, the purposes, data
   categories, locations and retention.
5. **Customer consent UI** live (§5).
6. **Deletion paths** tested (§7).
7. **Logging review**: no prompt or response bodies in application logs, Vercel logs or Sentry.
8. Penetration and prompt-injection test results reviewed.

## 3. OpenAI processing arrangements and retention

> **Dormant** (Amendment 1 to §3). Describes the earlier design; it permits nothing today.

These are to be verified against OpenAI's terms and documentation at the time of setup. The design
assumes the most restrictive configuration available.

- **No training:** API inputs and outputs are not used for model training by default under
  OpenAI's business terms. This is confirmed in the DPA and not assumed.
- **Stateless calls only.** Content is sent inline in each request. The design does **not** use
  OpenAI-side persistent storage: no Files API, no vector stores, no stored conversation threads.
  If any Responses-style endpoint has a "store" option, it is set to **off** (`store: false`), and
  a unit test asserts the request builder always sets it.
- **Abuse-monitoring retention:** by default, API providers may keep inputs and outputs for a
  limited period for abuse monitoring. PIF Studio will **apply for zero-data-retention** (or the
  strictest retention available) for the endpoints it uses. The retention that actually applies is
  stated in the privacy notice. Until ZDR is granted, the notice states the provider's standard
  retention period.
- **Data residency:** apply for **European data residency** for the API project if PIF Studio's
  account is eligible. If it is granted, use the EU project's endpoint; if not, processing happens
  in the US (§4).
- **Separate projects and keys:** separate OpenAI projects for production and test, with
  production keys only in production Vercel env. Usage limits are set on the OpenAI project as a
  hard ceiling behind the app's own budgets.

## 4. International data transfers

> **Dormant** (Amendment 1 to §3). Describes the earlier design; it permits nothing today.

| Flow | From | To | Mechanism to confirm |
|---|---|---|---|
| Document text or images for extraction | Vercel `fra1` / Supabase `eu-central-1` | OpenAI (US unless EU residency is granted) | EU SCCs, UK IDTA or UK Addendum, or the EU-US Data Privacy Framework and UK extension if the provider is certified; transfer risk assessment |
| AI outputs | OpenAI | Supabase `eu-central-1` | Returned in the same request |

The data in these flows is mostly **business information** (formulas, supplier specifications),
but documents may contain personal data such as assessor names, signatures and contact details.
The transfer assessment covers both.

## 5. Customer disclosure and consent

> **Dormant** (Amendment 1 to §3). Describes the earlier design; it permits nothing today.

- Before first AI use, an **owner or admin** sees a disclosure screen. It covers what is sent, to
  whom, where, retention, no training, how to exclude documents, and that AI output needs human
  review. They choose scopes:
  - `general_documents`: supplier specifications, certificates, test reports, claims evidence;
  - `formulation_data`: formula sheets, ingredient lists with concentrations. This is a
    separate, explicit opt-in labelled "confidential formulation data".
  - **CPSRs are never sent to an AI service in Milestone 3** (P7), under any consent. Whether that
    ever changes is open decision D24.
- The consent is stored in `organisation_ai_consents`: scope, `disclosure_version`, `accepted_by`,
  `accepted_at`, `withdrawn_at`, `withdrawn_by`. A new disclosure version requires fresh consent
  before further processing.
- **Withdrawal** (Settings → AI processing) takes effect immediately for new requests. Milestone 3
  runs are synchronous (P4), so there is no queue to cancel: a run already in progress re-checks
  consent under a row lock before storing, and its result is discarded if consent was withdrawn
  (`discarded_consent_withdrawn`).
- **Per-document control:** every upload has an "Exclude from AI processing" switch
  (`pif_documents.ai_excluded`). Documents classified as `confidential_formulation` (CPSR, formula
  sheets, ingredient lists) default to **excluded**, even with `formulation_data` consent. The
  user switches each one on deliberately.
- The UI shows an "AI processed" marker on documents and on extracted values. The audit log
  records each processing event.

## 6. Protecting confidential formulations

- **No AI use:** formulation fields and formula documents are never sent to an AI provider (§1).
  Completeness and consistency logic is deterministic and sends nothing.
- **Formulation information in ordinary text** stays protected. Software cannot recognise it with
  certainty: the check in `lib/ai/policy.ts` finds the product's recorded values, CAS numbers,
  concentrations and ingredient-list markers, but can miss a misspelt, translated, abbreviated or
  unrecorded ingredient. That is one reason why no field is approved.
- **Confidentiality class** on `pif_documents`: `standard` or `confidential_formulation`, set from
  the document kind. `ai_excluded` is a historical switch: it defaults to true, customers cannot
  change it, and nothing consults it.
- **At rest and in transit:** Supabase encryption at rest, TLS in transit, private buckets, RLS,
  60-second signed URLs. Formulation data is never placed in URLs, analytics events, emails or logs.
- **Staff access:** platform admins cannot view formulations or documents without an audited
  support-access action. The audit log records the reason.
- **Tests:** `tests/integration/storage/ai.test.ts` runs every uploadable document kind against
  every task with the mock and the live adapter (fake transport), with earlier consents in place, and
  proves that no provider is called and no byte is read. It also proves the database refusals
  separately. `tests/unit/ai-gate.test.ts` covers the content rules and their known limits.

## 7. Deletion of uploaded documents and extracted data

| Action | Effect |
|---|---|
| Customer asks to remove a supporting document that **no generated PIF version references** | The request is recorded. **Nothing is deleted yet** (D18). The planned rule: the stored object and its extractions are deleted, and values the customer already confirmed stay as customer-entered data with their history. |
| Document referenced by a generated PIF version | Cannot be deleted on its own, because versions are immutable evidence. The user can delete the **whole PIF version or record**, with a warning about the 10-year retention duty. That deletes the referenced documents not used elsewhere. |
| Consent withdrawn (only consents given before Amendment 1 exist) | The withdrawal is recorded. No processing exists to stop. Existing extractions stay until the retention plan (D18); there is no "delete all AI data" control. |
| Account deletion | As `schema.md` §10: planned to include all documents, extractions and cache entries after the grace period. Not implemented yet (D18). |
| Provider side | No live provider has been connected or called by the application, so nothing is held there. |

`ai_usage_events` keeps metadata only (no content), so its retention follows the accounting and
monitoring needs.

Known gap for D18: `ai_suggestions` is deleted together with its extraction or source document
(foreign-key cascade), so deleting an extraction today would also delete the history of an accepted
value. The value itself would stay. No deletion may run before this is resolved.

## 8. AI usage records

- `ai_usage_events` holds metadata only: engine, outcome, tokens, cost and links. The
  retained pipeline can record only a refusal, which names no document, and nothing in the
  application calls it. The database refuses a provider call or cache hit that names a document;
  see §1 for what it does not check.
- There is no AI spend. Budgets and price settings (D25, D26) are dormant, and no administrator
  dashboard for AI exists.
- Evaluation (`AI_EVAL=1 npx vitest run --project eval`) uses the in-process mock and synthetic
  fixtures only. Live providers are blocked there as well.

## 9. Implementation status

| Item | Status |
|---|---|
| Prohibition in configuration, application, pipeline and database (§1) | Implemented; formal adoption date of the amendment to be recorded by the owner |
| Assistant page, wizard link, consent form, exclusion switch, provider wiring (`lib/ai/server.ts`) | Removed |
| Withdrawal of an earlier consent (Settings) | Available |
| Accepted values, suggestions, extractions, consents, usage events | Kept unchanged. Accepted values remain visible and editable in the wizard; the separate list of accepted suggestions went with the assistant page |
| Rejecting a stored suggestion that is still pending | Possible in the database only (`decide_ai_suggestion`). **Customers cannot do it**: no page or action shows pending suggestions or calls the function. What customers should see is undecided (D18) |
| Stored AI data in a hosted database | **Not checked.** To be reviewed with the retention plan (D18) |
| Migration 3910 on a hosted database | **Not applied** |
| Milestone 3 history | `docs/reviews/milestone-3-report.md`, unchanged |
