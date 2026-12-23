# ADR 0003 — Generation charging, Vercel workers, AI privacy, CPSR preservation, regulatory language, golden PIF test

- **Status:** Accepted
- **Date:** 2026-12-15
- **Decided by:** product owner, final adjustments before Milestone 1
- **Builds on:** [ADR 0002](0002-approved-architecture-decisions.md). Resolves D1, D2 and D14 of
  [0001](0001-open-decisions.md).
- **Amended by:** [Amendment 1 to §3](#amendment-1-to-3) at the end of this record. It replaces the
  policy in §3 and supersedes the sentence on AI assistance in §1; the original text below is kept
  unchanged.

## Decisions

### 1. What is charged

Only **generating the final PIF PDF for a new major version** consumes a credit (1 credit).

These are always free:

- drafts and saving incomplete records;
- editing product information;
- uploading supporting documents and CPSRs;
- completeness checks;
- draft previews;
- downloads;
- corrections of technical generation errors (failed jobs, re-renders of the same version);
- **minor revisions**.

AI assistance is included within fair-use limits.

Materiality is decided by a **deterministic, versioned rule set** (`credit-engine.md` §5.2):

- **Material** (charged, new major version): product name, type, category or intended purpose;
  ingredient set (by normalised INCI); any concentration; manufacturer or site; Responsible Person
  legal identity; claim categories.
- **Minor** (free, new minor version): everything else, including **all document additions and
  replacements, CPSRs included**.

Returning to a previously paid material state is free. The user sees the classification and the
list of detected material changes before confirming.

**Consequences:**

- Customers are never charged for document management. Completing an incomplete PIF is free.
- A mistyped concentration fixed later counts as material under the deterministic rule. Support
  can grant a goodwill credit.
- Free revisions and re-renders are rate-limited to bound compute cost.
- Schema: `pif_versions` gains `major_no`, `minor_no`, `material_hash`,
  `materiality_rules_version`, `material_changes`, `charge_type` and `base_version_id`, and
  becomes fully immutable. Generated renditions are `pif_documents` rows.

### 2. Background processing on Vercel

There are no permanent processes and no paid queue. Jobs run inside short Vercel Function
invocations:

- **Immediate:** signed dispatch via `after()`, then a 202 acknowledgement and an `after()` drain
  loop.
- **Within limits:** chained draining; per-route `maxDuration` and memory; job timeouts validated
  against the route limits at boot.
- **Locking:** `FOR UPDATE SKIP LOCKED` with leases and lease tokens.
- **Retries:** automatic, with backoff.
- **Backstop:** a **five-minute configurable** Vercel Cron tick.
- **Dead letter:** dead jobs restore reserved credits atomically.
- **Admin:** inspection and retry or cancel in the admin console, with an audit trail.

A container fallback for Chromium would need a new ADR.

### 3. AI privacy and confidential formulations

The design is in `docs/security/ai-data-processing.md`:

- the platform gate `AI_EXTERNAL_PROCESSING_ENABLED` is **off by default**, and is opened in
  production only after the DPA, retention, transfer assessment, privacy notice, consent UI,
  deletion and log checks are done;
- per-organisation consent per scope (`general_documents`, `formulation_data`), stored in the new
  table `organisation_ai_consents`;
- per-document AI exclusion, defaulting to excluded for confidential formulation documents;
- stateless OpenAI calls (`store: false`, no Files API); apply for zero-data-retention and EU
  residency;
- data minimisation and no content in logs;
- defined deletion behaviour;
- full usage monitoring.

**No confidential formulation data is sent to AI until these safeguards and disclosures are in
place.**

### 4. CPSR and original-document preservation

Every uploaded original, and the CPSR in particular, is immutable. The system preserves:

- the exact bytes (overwrite denied by the storage policy);
- the SHA-256 hash (verified on promotion, on export and by a periodic sweep);
- the server-side upload date;
- source information;
- PDF digital-signature metadata and integrity status, recorded read-only.

Processing never modifies the file. The final export is a **PIF package** (zip with originals and
a hash manifest). The PIF PDF embeds originals as unchanged attachments and indexes them. **CPSR
pages are never merged**, and signed documents are never re-saved.

### 5. Regulatory language: context-aware, not a word ban

The blanket prohibition is withdrawn. Explanations of legal requirements, guidance, and attributed
quotations from the customer's own documents are allowed. **Unsupported assertions** that the
product or PIF is safe, compliant, approved or certified are prevented by:

- structural schema controls (no verdict fields);
- deterministic status wording;
- an attribution model for quotations;
- a two-stage claim-assertion check on AI free text, which fails closed;
- editorial and legal review for human-written copy;
- a labelled evaluation set with targets in CI.

### 6. Complete example PIF test (Milestone 5)

A "golden PIF" fixture: a representative fictional product, a full supporting documentation set,
and a **professionally prepared, signed sample CPSR** (owner to obtain, D15), plus a synthetic
signed PDF. The test verifies:

- document structure;
- product-data accuracy;
- index completeness;
- GB/NI/EU market identification;
- byte-identical CPSR preservation with a signature that still validates;
- version history across minor, major and re-render;
- rendering snapshots;
- download and package export.

It runs in CI for changes to the PDF, template, regulatory or generation code.

## Consequences for the schema

There are now 31 tables (adds `organisation_ai_consents`). New columns on `pif_documents`: source,
signature, confidentiality, AI exclusion, upload time, rendition. `pif_versions` is reworked as
described in §1. `request_generation` and `request_rerender` replace `reserve_generation_credit`.
Storage overwrite is denied in the `documents` and `generated` buckets.

---

## Amendment 1 to §3

**AI privacy and confidential formulations: prohibition of AI processing of customer documents and
protected formulation information**

| | |
|---|---|
| **Policy** | Decided by the product owner, who authorised its implementation |
| **Implementation** | Migration 3910, `lib/ai/policy.ts` and the changes in `docs/security/ai-data-processing.md` §9 |
| **Formal adoption date** | *Not yet recorded. To be entered by the owner when this amendment is formally adopted.* |
| **Effect on §3** | Replaces its policy. §3 stays above, unchanged, as the record of what was decided on 2026-12-15 |

### A. Owner policy

1. **Customer documents.** No customer document of any type, and nothing extracted from one, may be
   sent to or processed by any AI provider. This includes CPSRs, formula sheets, supplier
   specifications, safety data sheets, certificates, test reports, evidence, generated PIFs and any
   type added later.
2. **Protected formulation information.** The following may never be sent to or processed by any AI
   provider: ingredient names, INCI names, CAS numbers, concentrations, functions, trade names,
   ingredient suppliers, formula versions, formulation notes and any other formulation-related free
   text.
3. **Protection follows the content, not the field.** Formulation information pasted or typed into
   an ordinary field stays protected. Other text copied from a document is not protected solely
   because of where it came from. Manufacturing methods and processing instructions are not
   automatically protected, unless they contain protected formulation information.
4. **Consent does not change this.** Neither a consent given earlier nor a new one permits it.
5. **All providers and environments.** The rule applies to mock and live providers, and to
   development, preview and production.
6. **No field is approved.** No customer field is currently approved for AI processing, and no
   customer-facing AI assistant is offered.
7. **Existing suggestions.** No stored AI suggestion may be newly accepted. Values accepted earlier
   stay in the customer's record, and their history is kept. No customer information is silently
   altered or deleted.
8. **Wording.** PIF Studio does not claim to be AI-powered or AI-assisted until an approved feature
   exists. AI may stay in internal planning as a future possibility.

### B. Conditions for any future AI feature

Each needs to be met before any field is opened, and the last is a separate owner decision:

1. the exact fields and purpose are defined, and none is in A.1 or A.2;
2. the text is checked for protected formulation information first, and refused if any is detected.
   The customer may remove the detail and submit again;
3. detection is described as a safeguard that can miss things, never as infallible;
4. a privacy and security assessment is done, including the open items in D11;
5. customer wording and a new consent are reviewed. Consents given before this amendment do not
   carry over;
6. the owner approves the feature, separately from this amendment.

### C. Technical detail (may change without amending the policy)

- **Synthetic evaluation.** The in-process mock may process the synthetic fixtures in
  `tests/fixtures/ai/eval`, in the isolated `eval` test project only. Live providers are blocked
  there. This is not customer data and has no route from the application.
- **Database.** Migration 3910 makes every document ineligible, refuses authorisation, runs, stored
  results, new consent, `ai_*` jobs and acceptance, and changes no existing row. The exact limits of
  its job and usage-record checks are in `docs/security/ai-data-processing.md` §1. A pending
  suggestion can be rejected in the database, but no customer screen or action does so (D18).
- **Server.** The pipeline refuses before it looks up or reads a document. No action or page calls
  it. If the AI switch is on or a live provider is chosen, the server configuration is rejected when
  it is first read: signing in, the dashboard and jobs fail. The server itself still starts, and
  public pages still load.
- **Detection.** `lib/ai/policy.ts` compares text with the product's recorded formulation values and
  with general patterns (CAS numbers, concentrations, ingredient-list markers). It has no caller
  in the application today, because no field is approved.
- **Stored AI data.** Extractions, suggestions, consents and usage events from before this amendment
  are kept. Their review and retention belong to D18. Nothing is deleted without an approved
  migration and retention plan.

### D. Effect on other records

| Record | Effect |
|---|---|
| §1 above, the sentence "AI assistance is included within fair-use limits." | Superseded: no AI assistance is offered. The sentence stays above as history. The rest of §1, including every charging rule, is unchanged |
| §3 above: per-scope consent, per-document opt-in, "stateless calls" as sufficient safeguards | Superseded by A.1–A.6 |
| D24 (may a CPSR ever be sent to AI?) | Closed as superseded: the answer is no, and it now covers every document type |
| P7 and P8 (Milestone 3: eligible kinds and formats) | Superseded: no kind or format is eligible |
| P9 (disclosure text), D25 (budgets), D26 (model and prices) | Dormant: relevant only to a future feature under B |
| D11 (provider agreements and transfers) | Stays open as a condition for a future feature. Completing it does not permit A.1 or A.2 |
| D18 (retention) | Extended to stored AI data, and to what customers should see of it, including pending suggestions they cannot reject today |
