# ADR 0003 — Generation charging, Vercel workers, AI privacy, CPSR preservation, regulatory language, golden PIF test

- **Status:** Accepted
- **Date:** 2026-12-15
- **Decided by:** product owner, final adjustments before Milestone 1
- **Builds on:** [ADR 0002](0002-approved-architecture-decisions.md). Resolves D1, D2 and D14 of
  [0001](0001-open-decisions.md).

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
