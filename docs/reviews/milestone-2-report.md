# Milestone 2 — Implementation report

**Date:** 2026-12-15 · **Branch:** `claude/trusting-newton-z6kose` · **Status:** implemented, awaiting
owner review. Milestone 3 has not started.

## 1. Restrictions kept

| Restriction | How it holds |
|---|---|
| Final PDF generation disabled | `app.feature_flags.pdf_generation` is still `false`. The review step says "Final PDF generation is not available yet." and has no generate button (E2E checks there is none). |
| No credit movements or charges | No Milestone 2 code calls a credit function. The E2E flow checks `credit_transactions` and `credit_reservations` stay empty for the organisation. |
| No live Stripe payments | No Stripe code was added. |
| No AI processing of customer documents | No AI code was added. `AI_EXTERNAL_PROCESSING_ENABLED=false`. |
| No production deployment, no paid infrastructure | Nothing deployed. ClamAV runs as a free container in development and CI only. |
| No permanent deletion policy | Deletion requests keep the bytes. Account closure records a request and deletes nothing. Retention policies are `pending_legal_review` with automatic action `none`. |

## 2. What was built

1. **Business profile and Responsible Persons** (My Business). Organisation details are editable by
   admins. Responsible Persons can be added, edited, archived and restored by editors, with market
   scope; they are never deleted.
2. **Products** (My Products): create, edit, archive.
3. **Formulations and ingredients:** numbered versions, optionally copied from an earlier version;
   an ingredient editor with reorder and CSV import; one atomic, revision-checked save. Original
   concentration text is kept beside the parsed value (for example "<5 %").
4. **PIF records for GB, NI and EU:** one record per product and market, tied to that market's
   draft regulatory profile. Seven sections are created with the record, and step 1 is pre-filled
   from the product.
5. **Seven-step wizard with autosave:** sequential saves 1.2 s after typing, on blur and when
   leaving a step. A save status line shows progress; there is a warning before closing with
   unsaved changes. The wizard resumes at the last step. A per-step progress count comes from the
   checker.
6. **Secure uploads:** one-time signed URL into the private quarantine bucket, then a background
   scan job (size, magic-byte type that must match the declared type, ClamAV, PDF signature
   detection), then copy to `documents/{org}/{id}/{sha256}`, re-hash, and only then `available`.
   Also: replacement (a new object and row; the original is kept and shown as replaced), verified
   download, deletion request and cancellation.
7. **CPSR preservation and integrity:** bytes never modified (application rules, ESLint and the
   D20 database guard). SHA-256 recorded at promotion and re-checked before every download and
   export. A replacement CPSR needs a new declaration (status returns to "Professional CPSR
   assessment missing"). A detected digital signature is recorded, not validated.
8. **Completeness checker:** deterministic and presence-only (`lib/regulatory/completeness/v1.ts`)
   over 18 draft rules per market. Recomputed after every save, declaration, deletion request and
   scan; stored in `validation_results`. "All required documentation supplied" is impossible
   without a declared CPSR, which the database also enforces.
9. **Watermarked draft preview:** "DRAFT — NOT A PRODUCT INFORMATION FILE", lists missing items,
   not stored, `noindex`, limited to 120 per hour per organisation.
10. **Dashboard:** Overview (recent PIFs with statuses, recent activity for admins, credit
    summary), Create PIF, My PIF Library, My Products, My Business and Settings (storage use, data
    export, account-closure request, retention policies). Viewers get a read-only interface.

**Deferred, with reasons:** billing country, customer type and VAT number on My Business belong
with checkout and tax (M4). The confidentiality and AI-exclusion switches in the UI only matter
once AI processing exists (M3); the columns and grants are already in place.

## 3. Owner decisions applied

| Decision | Applied as |
|---|---|
| D3 | Quotas and limits are configuration, marked PLACEHOLDER in `.env.example`: storage 250 MiB default with a per-organisation override, 25 MiB per file, 60 uploads and 120 previews per hour, 45 MiB exports with 7-day links. |
| D4 | `MALWARE_SCANNER=clamav` only in development and CI; configuration validation refuses it on Vercel. With `none`, uploads stay quarantined and are never marked clean (tested). A daily rescan picks them up once a scanner is configured. |
| D13 | Profiles are draft and labelled "draft, awaiting professional review". Status wording is presence-only, checked in CI by the assertion detector. |
| D16 | No accounts or paid services were created. |
| D18 | Document deletion requests, data export, account-closure requests and a retention-policy table are three separate things. Nothing is permanently deleted. |
| D19 | Checked through the API. Nothing could be verified as enabled. See `docs/security/repository-protection.md`. |
| D20 | Compatibility assessment done; guard adopted with a kill switch and CI tests. See `docs/reviews/d20-storage-trigger-assessment.md`. |

## 4. Migrations

| Migration | Content |
|---|---|
| `20261215000900_storage_object_guard` | D20 guard on `storage.objects` (overwrite, move and referenced delete blocked for API roles, service role included); owner-only flag `storage_object_guard`. |
| `20261215001000_records_concurrency_audit` | `revision` columns and the `CONFLICT` trigger on five tables; quota override column (`storage_used_bytes` dropped, computed instead); membership audit; profile/market check; automatic section creation with step 1 pre-fill; section size limit and link validation (RP, formulation); narrowed customer grants; `create_formulation`, `save_formulation_ingredients`, `record_completeness`; 18 draft rules per market. |
| `20261215001100_documents_lifecycle` | Document lifecycle columns; customer delete revoked and update narrowed; one live replacement per document; CPSR status kept by trigger; upload, scan, declaration, download, integrity and deletion-request functions; `data_requests` and `retention_policies` tables; private `exports` bucket. |
| `20261215001200_column_grants` | Customers can no longer change `organisation_id` or `id` of products and Responsible Persons (possible before for a member of two organisations), and can no longer delete them (archive instead). |
| `20261215001300_claim_jobs_budget` | Bug fix: jobs that fit the worker's remaining budget are claimed first, so one long job at the head of the queue no longer limits each worker run to a single job. Milestone 1 behaviour is otherwise unchanged. |
| `20261215001400_claims_rule_severity` | Claims evidence becomes a warning, as `regulatory-risks.md` §2 specifies. |

All six apply cleanly from scratch (`supabase db reset`, locally and in CI). Tables: 32 → 34.

## 5. Security findings

**Found and fixed during Milestone 2**

1. **Organisation move (fixed, migration 12):** the table-level UPDATE grant on `products` and
   `responsible_persons` let a user who belongs to two organisations change a row's
   `organisation_id` (RLS accepted it because they had a role in both). This came from Milestone 1.
   A test now proves it is refused.
2. **Queue starvation (fixed, migration 13):** a job with a timeout longer than the worker budget
   at the head of the queue made each worker run stop after that job. Malware scans could wait
   behind leftover jobs. Found by the E2E test; a DB test now covers it.
3. **Wording control mismatch (fixed):** my first version failed the build on page text, but the
   approved control treats human-written page text as warnings only. Fixed platform wording still
   fails the build.

**Controls added:** see `docs/security/security-model.md` §8 (uploads, scanning, immutability,
verified downloads, column grants, revision checks, audit events, safe error messages).

**Open risks**

- No hosted scanner yet (D4). Hosted uploads would stay quarantined forever, which is safe but
  unusable.
- D20 is verified only against the local Storage version; hosted Supabase is untested (D16).
- The CSP is still the baseline; the strict CSP with nonces is not yet built.
- Repository protections are not verified and partly unavailable on the current plan (D19).
- With streamed pages, another organisation's record shows the not-found page with HTTP 200. No
  record data is sent (tested).
- If the browser reports an empty MIME type (some systems do for CSV), the upload is refused
  rather than guessed.
- D21 (generation timeout versus worker budget) must be resolved in M5.

## 6. Test results (executed on 2026-12-15)

Local, on a freshly reset database with the local ClamAV container:

| Gate | Result |
|---|---|
| ESLint | clean |
| Prettier | clean |
| TypeScript (`tsc --noEmit`) | clean |
| Unit (`npm run test:unit`) | **72 passed** (10 files) |
| Database and storage (`npm run test:db`) | **106 passed** (9 files) |
| Production build | succeeded |
| End-to-end (`npm run test:e2e`) | **7 passed** (4 from M1, 3 new) |

CI (GitHub Actions, local Supabase stack and a ClamAV container): run 49575900062 on `19720fd`
and run 49577208729 on `2b8bbb2` both passed every step, end-to-end tests included. The earlier
run on `cbe0b15` failed because CI had no scanner yet ("SCANNER_UNREACHABLE"); `19720fd` added it.

## 7. Acceptance-test evidence

| Requirement | Evidence |
|---|---|
| Every upload, replacement, download and deletion request is auditable | `documents.test.ts` (audit rows for each action); E2E checks `document.upload_requested`, `document.uploaded`, `document.downloaded`, `cpsr.declared` and `document.replacement_requested` |
| Unique server-generated storage identities | `create_upload_intent` builds `{org}/{id}/original`; promotion to `{org}/{id}/{sha256}` (`storage.test.ts`) |
| Original CPSRs never overwritten or modified | `storage.test.ts`: overwrite, update, move and delete refused even with the service key; replacement leaves the original byte-identical. E2E: byte-identical download and both CPSR hashes kept after replacement |
| Replacement keeps the previous original and needs a new declaration | `documents.test.ts`, `storage.test.ts`, E2E (status returns to "Professional CPSR assessment missing", declaration form shown again) |
| Organisation isolation on every operation | `rls.test.ts` (34 tables); service functions take `p_org` and check the actor; E2E: another organisation sees only the not-found page for wizard, documents and preview |
| Autosave never silently overwrites newer changes | `records.test.ts` (CONFLICT); E2E: the second window gets a conflict alert and the first window's text is kept |
| Incomplete is distinguished from merely supplied | Four fixed statuses; "supplied" says "not a compliance or safety determination"; CI detector over all fixed wording; E2E checks the statuses before and after the CPSR declaration and after replacement |
| Never marking an unscanned file clean | `storage.test.ts` (no scanner: stays quarantined, `scan_result` "unavailable", promoted only after a later scan) |
| Malware never served | `storage.test.ts` (EICAR rejected, no download) |
| Viewer cannot edit | `records.test.ts` (denied writes); E2E (disabled fields, no upload button, no autosave) |
| No charges | E2E ledger check; generation switch unchanged |

## 8. Unresolved decisions

D3 values, D4 hosted scanner, D5–D12, D13 reviewer, D15 sample CPSR, D16 staging, D18 legal
retention, D19 repository protection, D20 hosted verification, and the new D21 (generation timeout
versus worker budget, M5), D22 (market-specific wizard wording) and D23 (organisation switcher).
Tax items T1–T10 are unchanged. Details: `docs/decisions/0001-open-decisions.md`.
