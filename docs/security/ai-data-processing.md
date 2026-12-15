# AI data processing and confidential formulations

Status: **approved direction** (ADR 0003, 2026-12-15). Engineering design, not legal advice. The
privacy notice, DPA wording and transfer assessment need professional review before launch.

## 1. The rule

**No customer document content, and above all no confidential formulation data, is sent to any AI
service until every safeguard in §2 is in place.** This is enforced in code by two gates, both of
which must be open:

| Gate | Where | Default |
|---|---|---|
| **Platform gate:** `AI_EXTERNAL_PROCESSING_ENABLED` | Env config, per environment | **`false`** in every environment. In development and CI only **synthetic test documents** are processed, by the in-process **mock** provider (Milestone 3). A live provider additionally needs `AI_PROVIDER=openai`, `AI_LIVE_PROVIDER_APPROVED=true` (owner approval, D11), a key and a model; configuration validation refuses anything less. |
| **Customer gate:** a current, unwithdrawn row in `organisation_ai_consents` covering the data scope | Database, per organisation | No consent |

With either gate closed, the AI engines refuse (`AI_DISABLED`, `NO_CONSENT`, `CONSENT_OUTDATED`,
`DOCUMENT_EXCLUDED`, `SCOPE_MISMATCH`) before any document is read, and the whole product still works
manually: wizard, uploads, completeness checks, generation and downloads. AI is an optional aid and
never a dependency.

## 2. Launch checklist for opening the platform gate in production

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

| Flow | From | To | Mechanism to confirm |
|---|---|---|---|
| Document text or images for extraction | Vercel `fra1` / Supabase `eu-central-1` | OpenAI (US unless EU residency is granted) | EU SCCs, UK IDTA or UK Addendum, or the EU-US Data Privacy Framework and UK extension if the provider is certified; transfer risk assessment |
| AI outputs | OpenAI | Supabase `eu-central-1` | Returned in the same request |

The data in these flows is mostly **business information** (formulas, supplier specifications),
but documents may contain personal data such as assessor names, signatures and contact details.
The transfer assessment covers both.

## 5. Customer disclosure and consent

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

- **Confidentiality class** on `pif_documents`: `standard` or `confidential_formulation`. It is set
  from the document kind and editable by the user. Formulation fields in the database (`ingredients`,
  concentrations) are always treated as confidential.
- **Minimum necessary:** engines send only the pages or text spans needed. The organisation's name,
  user identities and unrelated products are never added to prompts. Ingredient data is sent only
  to the ingredient-extraction engine, and only with `formulation_data` consent.
- **No secondary AI use:** the Drafting and Product Information assistants receive confirmed
  descriptive fields only, never the concentration table. Completeness checks are deterministic and
  send nothing.
- **At rest and in transit:** Supabase encryption at rest, TLS in transit, private buckets, RLS,
  60-second signed URLs. Formulation data is never placed in URLs, analytics events, emails or logs.
- **Staff access:** platform admins cannot view formulations or documents without an audited
  support-access action. The audit log records the reason.
- **Tests:** integration tests refuse processing for an excluded document, without consent, with
  an outdated consent, for a CPSR, or with the platform gate closed, and prove that the provider is
  never called in those cases. A unit test asserts the OpenAI request is always `store: false` with
  no tools or files. Log tests check that AI log lines never contain document text (Sentry is not
  installed yet).

## 7. Deletion of uploaded documents and extracted data

| Action | Effect |
|---|---|
| Customer deletes a supporting document that **no generated PIF version references** | Storage object deleted. `document_extractions` rows for it hard-deleted, including the cached outputs. Values the user already confirmed into product data stay as customer-entered data; the user is told this before confirming. Audit entry kept, with no content. |
| Document referenced by a generated PIF version | Cannot be deleted on its own, because versions are immutable evidence. The user can delete the **whole PIF version or record**, with a warning about the 10-year retention duty. That deletes the referenced documents not used elsewhere. |
| Consent withdrawn | No new processing. Existing extractions remain until the user deletes them, and the screen offers "delete all AI extraction data". |
| Account deletion | As `schema.md` §10. All documents, extractions and cache entries are deleted after the grace period. |
| Provider side | With stateless calls and ZDR, nothing persists at OpenAI. Otherwise the provider's stated retention applies, as disclosed in §3. |

`ai_usage_events` keeps metadata only (no content), so its retention follows the accounting and
monitoring needs.

## 8. AI usage monitoring

- Every call writes `ai_usage_events`: organisation, engine, model, prompt version, input and
  output tokens, cost, latency, cache hit, outcome, document ID, consent ID and scope.
- Budgets per tier (free and subscriber) are enforced before the call, with a hard ceiling on the
  OpenAI project as well.
- The admin dashboard shows cost per organisation, per engine and **per completed PIF** (target
  £0.05–£0.08), cache hit rate, error and escalation rates, and alerts on spend anomalies.
- Weekly sampled quality review, run only on synthetic or explicitly consented test data, feeds
  the evaluation corpus.

## 9. Milestone 3 implementation status (2026-12-15)

Built and tested with synthetic documents and the in-process mock provider only. Architecture and
data flow: `docs/architecture/ai-core.md`. Report: `docs/reviews/milestone-3-report.md`.

| Item | Status |
|---|---|
| Platform gate, provider approval switch | Built; off by default; live provider refused without approval (D11) |
| Consent per scope, notice version, withdrawal, renewal | Built (Settings); notice `ai-disclosure-v1-draft` awaits legal review (P9) |
| Per-document exclusion, confidential documents excluded by default | Built (M2 columns, M3 UI and enforcement) |
| CPSRs never sent | Enforced in code and SQL (P7, D24) |
| Stateless request builder (`store: false`, no Files API) | Built and unit-tested; never called |
| Usage and cost recording, budgets | Built; limits and prices are placeholders (D25, D26) |
| Launch checklist §2 (DPA, retention, ZDR, residency, transfers, privacy notice) | **Not started: owner and legal action (D11)** |
| Deletion of extraction data on document deletion (§7) | Not changed in M3: permanent deletion stays off pending D18 |
