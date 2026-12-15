# Milestone 1 — final technical review

Date: 2026-12-15. Branch `claude/trusting-newton-z6kose`. Nothing deployed; no paid services; no
live payments. Milestone 2 has **not** started.

This review made three changes to Milestone 1 (migration `20261215000800_generation_gate.sql`,
the Auth password policy, and error wording). Everything else is review and planning. Items marked
**Decision needed** are not decided here.

---

## 1. PDF generation readiness

**Before this review:** no UI or route offered generation. However, the service-only database
function `request_generation` was functional. A server path calling it would have reserved a
credit and queued a job. That job had no renderer, so it would end dead with `NO_HANDLER` and the
credit would be returned. Nobody would have been charged, but the job was a predictable failure.

**Now (migration 0800):**

| Layer | Behaviour |
|---|---|
| Database switch | `app.feature_flags.pdf_generation = false`, writable only by the database owner (no role, not even `service_role`, can change it). Enabling it is a reviewed Milestone 5 migration. A test fails if any later migration mentions the switch, so turning it on cannot slip through unnoticed. |
| `request_generation`, `request_rerender` | Check the role, then the switch, **before** anything is written. With the switch off: `GENERATION_UNAVAILABLE`, and no version, reservation, job, ledger row or charge is created (tested). |
| Admin `requeue_job` | Refuses to requeue `pif_generation` jobs while the switch is off. Other job kinds are unaffected. |
| `preview_generation` | Still works (read-only, never charges) and returns `generation_available: false`, so the Milestone 2 UI can show "not available yet" instead of a button. |
| UI | "Create PIF" stays inactive in the navigation. No generate action exists. |

**Unavailable is not the same as failed:**

| Situation | Code | What the customer sees | Charge |
|---|---|---|---|
| Feature not offered yet | `GENERATION_UNAVAILABLE` (refused at request; nothing created) | "Final PIF PDF generation is not available yet. Your records and documents are saved, and you have not been charged." | None: nothing reserved |
| Genuine technical failure after enabling | Job ends `dead` (e.g. `NO_HANDLER`, renderer crash); reservation released | "We could not generate this PIF because of a technical problem on our side. Your credit has been returned and you can try again." | Reserved credit released (tested) |

**Also fixed in the same migration (found during the security review):** `request_generation`
now rejects any referenced document that is not an available, non-generated document of the same
organisation and PIF record (`INVALID_DOCUMENTS`). Before this, a faulty server path could have
referenced another organisation's document and blocked its deletion. Tested.

---

## 2. CPSR and document immutability: implementation approach for Milestone 2

What already exists (Milestone 1): `pif_documents` rows with immutable `sha256`, `size_bytes`,
`kind`, `original_filename`, `uploaded_at`, `uploaded_by` and identity fields; signature metadata
immutable once recorded; storage location changeable only once (quarantine → documents);
`unique (storage_bucket, storage_path)`. Customers have no storage access (no `storage.objects`
policies). CPSR and formula sheets are confidential and AI-excluded by default. Documents
referenced by a version cannot be deleted. Generated PDFs can never be deleted.

| Requirement | Milestone 2 implementation |
|---|---|
| **Unique immutable storage identity** | The server creates the `pif_documents` row first (UUID). The object key is `{organisation_id}/{document_id}/original` in `quarantine`, and after promotion `{organisation_id}/{document_id}/{sha256}` in `documents`. Keys never contain user-supplied names (the filename is stored as data only). One object per row, never reused. |
| **No overwrite of existing CPSR (or any original)** | Three independent layers. (1) **Application:** `lib/storage` is the only module allowed to write storage. It never passes `upsert: true`, and an ESLint `no-restricted-syntax` rule fails the build on `upsert: true` anywhere. Customer uploads use signed upload URLs created with `upsert: false`, so a second upload to the same key fails. (2) **Database:** a trigger on `storage.objects` for the `documents` and `generated` buckets rejects `UPDATE` of an existing object (which is how an upsert overwrites) and rejects `DELETE` unless the matching `pif_documents` row is already gone. This holds even for the service role. **Decision needed (D20):** it is a trigger on a Supabase-managed schema, so a Milestone 2 spike must first confirm that Storage API upgrades tolerate it. If not, the fallback is the application and test layers alone. (3) **Row:** existing immutability triggers on `pif_documents`. |
| **Replacement creates a new object** | "Replace document" creates a new row and object with `supersedes_id` pointing to the old one. The old row and object stay unchanged, and stay referenced by any version that used them. Replacing a CPSR resets `cpsr_status` to `uploaded_pending_declaration` (a new declaration is needed). |
| **Original SHA-256 and metadata preserved** | The hash is computed **server-side** in the `document_scan` job from the bytes in storage, never taken from the client. On promotion the promoted object is re-downloaded and re-hashed. A mismatch sets `integrity_failed` and the document is not promoted. The server records upload time (`uploaded_at`, set by trigger), source type/name/reference and signature metadata (`/ByteRange` + `/Sig` detection without re-saving). The bytes are never re-encoded, merged or re-saved. |
| **Integrity verification during export** | The export job (Milestone 5 package; Milestone 2 "download original") streams each original and recomputes its SHA-256 against the row. A mismatch aborts the export with `INTEGRITY_FAILED`, marks the document `integrity_failed`, writes an audit row and alerts admins. The package includes `manifest.json` with every file's SHA-256, size, upload date and source. Originals go into the zip with their exact bytes. A periodic integrity sweep job re-hashes a sample daily. |
| **Automated tests (Milestone 2)** | Upload → scan → promote keeps the hash. A second upload to the same signed URL fails. `lib/storage` overwrite attempt (`upsert`) fails. Service-role overwrite and delete of an object in `documents` fail (if D20 is approved). A tampered object (bytes changed directly in test storage) is detected at download and export (`integrity_failed`). Replacement leaves the old object byte-identical (hash re-checked). A signed CPSR keeps its signature bytes (hash before = after). Row-level immutability tests (already in Milestone 1). ESLint rule test. A customer JWT has no direct storage read or write (already in Milestone 1). |

---

## 3. Open decisions

Nothing below has been decided. "Approval" means your decision or explicit go-ahead is required.

| # | What remains unresolved | Affects M2? | Affects later? | Needs your approval? | Recommendation |
|---|---|---|---|---|---|
| D3 | Fair-use limits: storage quota and AI runs per tier | **Yes**: storage quota on upload | M3 (AI runs), M4 (tiers) | Yes (business) | Free 250 MB, subscriber 2 GB, 25 MB per file; AI 5 / 100 runs per month (M3). All config-driven. The current default (250 MB) is a placeholder only. |
| D4 | Malware-scanning provider | **Yes**: uploads cannot be promoted without a scan | M5, M7 | Yes (vendor and cost) | M2 builds a scanner interface plus a **free local ClamAV container in CI/dev only** (no production infrastructure). Hosted uploads stay quarantined until you choose a provider: a managed EU-region API, or ClamAV in an EU container if M5 needs one anyway. |
| D5 | Purchased-credit dormancy and expiry wording | No | M4, M7 (terms) | Yes (legal and commercial) | No expiry while the account exists. Define dormancy with notice. Lawyer to confirm. |
| D6 | Refunds of partially used packs | No | M4 | Yes (commercial and legal) | Pro-rata refund of unused credits only. (The engine already supports partial refunds and records shortfalls.) |
| D7 | Plan switching (monthly ↔ annual) | No | M4 | Yes (commercial) | Switch only at renewal, no proration, in v1 |
| D8 | Do payment disputes freeze credit use? | No | M4 | Yes (policy) | Freeze purchased-credit use from the disputed pack while the dispute is open |
| D9 | PDF worker location (Vercel Function with Chromium vs a separate EU container) | No | **M5** | Yes if it adds infrastructure or cost | Decide through the M5 spike. Prefer Vercel Functions only, if a 20-page PIF renders within limits. |
| D10 | Long-term storage for dormant free accounts | Indirectly (quota display) | M7 (policy) | Yes (business and legal) | Keep files while the account exists, warn before any change, quota applies. Must reconcile with the 10-year PIF retention guidance and D18. |
| D11 | OpenAI DPA, zero data retention, EU residency; the `ai-data-processing.md` §2 checklist | No (no AI in M2) | **M3** (real data) | Yes (contract and privacy) | Apply now, so the answer is known before M3. The AI gate stays off until you approve. |
| D12 | CAPTCHA provider | No | M7 (before public signup) | Yes (vendor) | Cloudflare Turnstile (free tier) through Supabase Auth configuration |
| D13 | Qualified regulatory reviewer | Partially: M2 ships **draft** profiles and checker rules | M6 (must review), M7 | Yes (who, cost, timing) | Engage before M6. M2 labels all statuses as presence-only and the profiles stay `draft`. |
| D15 | Professionally prepared, digitally signed sample CPSR test fixture | Useful (signature-detection tests) | **M5** (golden PIF test) | Yes (commission and cost) | Commission from a qualified assessor. M2 tests use a self-signed synthetic PDF, clearly labelled as such. |
| D16 | Cloud accounts: Supabase staging (Frankfurt), Vercel Pro, Stripe test account, Sentry EU | **Yes, for hosted testing**: M2 can be built and tested locally without it | M4 (Stripe test), M5 (Vercel limits), M7 | **Yes (paid services)** | Approve a **staging** Supabase project and a Vercel project before the end of M2, so storage, Auth email and Function limits can be verified on real infrastructure. Stripe test mode is free; Sentry EU can wait. |
| **D18 (new)** | **Account and organisation deletion vs record retention.** Billing records (`payments`, `credit_transactions`, `subscriptions`) block organisation deletion (`on delete restrict`). AI consent rows block deleting the user who gave consent. Accounting law may require keeping payment records for about 6 years; PIF documents carry a 10-year retention obligation for the customer. | Yes: the deletion flow and the "delete document" UI | M7 (privacy policy, DSAR) | **Yes (legal)** | Delete or anonymise personal data and customer documents on request. Keep billing and ledger rows with personal fields removed for the statutory period. Keep consent evidence pseudonymised. Warn customers to export PIFs before deletion. Have a lawyer confirm the periods. |
| **D19 (new)** | GitHub repository protections: secret scanning and push protection, and branch protection for `main`. The docs claimed secret scanning "is on", but this session cannot verify it (it needs admin rights). The doc now says it must be confirmed. | No | Before any staging secret exists | Yes (repository admin, you) | Enable secret scanning and push protection (free for private repositories with GitHub's secret protection offering, or confirm your plan), plus branch protection with required CI |
| **D20 (new)** | Database trigger on Supabase's `storage.objects` to block overwrite and delete even for the service role (§2) | Yes | — | Yes (architectural, managed schema) | Approve a time-boxed M2 spike. Adopt it if Storage API behaviour and upgrades are compatible; otherwise rely on the application layer, the lint rule and tests. |

Tax questions T1–T10 are unchanged and still need an accountant. Tax collection stays off.

---

## 4. Security review

| Area | Status | Evidence | Gaps and actions |
|---|---|---|---|
| **RLS and organisation isolation** | Strong | RLS on all 32 public tables; 28 tables have policies. 4 tables (`stripe_events`, `jobs`, `platform_admins`, `rate_limit_buckets`) have no policies and no grants, so they are server-only. Composite tenant foreign keys prevent cross-organisation references. Column-level grants protect system fields (status, balances, CPSR state). Tested: an outsider sees 0 rows in each of the 24 organisation-scoped tables; anonymous users are denied on every table; viewer/editor/admin limits; last-owner protection. | Membership and role changes are not in `change_history` or `audit_logs` yet: **add in M2** (trigger on `organisation_members`). |
| **Function permissions and SECURITY DEFINER** | Strong | 60 SECURITY DEFINER functions; **all** have `search_path = ''` (verified by query). No public function is executable by `authenticated` or `anon` (tested over every function). Only `app.has_org_role`, `app.shares_org_with` and `app.now` are executable by `authenticated` (needed by RLS). Schema `app` is not exposed to the Data API, and `anon` has no usage on it. Every customer-scoped function re-checks the actor's role inside the database (`app.require_role`). | Functions trust the `p_actor` argument from the server (service role). Acceptable because only the server can call them and it takes the actor from the verified session. Documented. |
| **Credit reservation and concurrency** | Strong | A per-organisation row lock on `credit_balances` for every credit operation, plus row-lock serialisation in allowance maintenance (two layers). Idempotency keys on every ledger row, purchase, refund, request and job. Append-only ledger; reconciliation reports drift. Tested: 20 concurrent requests with 1 credit → exactly 1 reservation; 10 duplicate requests → 1 reservation; duplicate and concurrent webhooks credited once; stale lease cannot commit. | No explicit concurrency test drawing on **subscription allowance** credits (only purchased): add in M4. |
| **Authentication and sessions** | Good for M1 | Supabase Auth; server identity via `getUser()` (verified with the Auth server, not just cookie decoding); `proxy.ts` refreshes the session only. Authorisation happens in every page, action and function, never in the proxy. Generic sign-in errors (no account enumeration). Refresh-token rotation on. **Fixed in this review:** the Auth server itself now requires 12-character passwords (it allowed 6), and secure password change is on (tested by calling the Auth API directly). | Hosted project settings (email confirmation **on**, SMTP, CAPTCHA, MFA option) can only be set and tested once staging exists (D16, D12). No server-side login rate limiting beyond Supabase's defaults. Server actions rely on Next.js origin checking for CSRF; no extra token. Acceptable; review in M7. |
| **Internal job endpoints** | Good | `/api/jobs/run`: HMAC-SHA256 over timestamp and body, 5-minute window, constant-time compare, returns 202 then drains. `/api/cron/tick`: constant-time Bearer `CRON_SECRET` check. Secrets must be ≥ 32 characters (config validation). Tested: unsigned and wrong-token requests get 401. Replaying a signed request within the window only triggers an extra drain (harmless and idempotent). | No per-IP rate limit on these routes (Vercel firewall can add one at deployment). |
| **Secret management** | Good | Server-only modules (`server-only`) for service key and secrets; `.env*` git-ignored (only `.env.example` committed, with no values); config refuses `sk_live_` keys without `ALLOW_LIVE_PAYMENTS=true`. Local keys are the public local-demo keys, generated into git-ignored `.env.local`. Commit history scanned: no secrets. Error details stored for jobs are short codes, never document content. | GitHub secret scanning and push protection not verifiable (D19). Production secrets will live in Vercel and Supabase settings, never in the repo. Key rotation procedure to be documented before staging. |
| **File upload security** | **Not built (M2)** | Ready: private buckets with size limits and a MIME allow-list on quarantine; no customer storage policies; row immutability; confidential and AI-excluded defaults. | M2 must add: signed upload URLs with `upsert: false`; server-side magic-byte check (not just the declared MIME type); page and size caps; malware scan before promotion (D4); `Content-Disposition: attachment` downloads with 60-second signed URLs; never render uploaded HTML/SVG; per-organisation quota (D3); upload rate limits. |
| **Audit logging** | Partial, by design for M1 | Append-only `audit_logs` (credit adjustments, refund shortfalls, AI consent, job requeue and cancel, generation requests, correction review flags, reconciliation drift) and `change_history` (field-level changes with actor on products, formulations, ingredients, PIF records and sections, RPs). Both immutable (tested). | Add in M2: membership and role changes, document upload, replace, delete and download, organisation settings changes. Admin UI to read them is M6/M7. |
| **Data deletion and retention** | **Gap: needs a decision (D18)** | Documents referenced by versions, generated PDFs, versions, ledger and history cannot be deleted (correct for evidence). Unreferenced originals can be deleted by editors (row only). | No storage-object deletion when a row is deleted (M2: deletion job). No account or organisation deletion flow: billing FKs restrict it, and the AI-consent FK blocks user deletion. No retention schedule. Needs D18 before the M2 deletion UI and the M7 privacy policy. |

---

## 5. Test evidence

**GitHub Actions CI** (workflow `.github/workflows/ci.yml`, job `quality`) for the Milestone 1
report commit `d617f5e`: run
[49559697075](https://github.com/Tanzfinity/PIF-maker/actions/runs/49559697075). All steps passed:
lint, format, typecheck, unit tests, local Supabase start (all migrations and seed), database
tests, production build, Chromium install, end-to-end tests. The run for this review's commit is
listed in the chat report.

Commands (identical locally and in CI):

```bash
npm ci
npx supabase start            # local stack: applies migrations + seed
./scripts/local-env.sh        # local keys, random secrets → .env.local
npm run lint                  # ESLint
npm run format                # Prettier check
npm run typecheck             # next typegen && tsc --noEmit
npm run test:unit             # Vitest, unit project
npm run test:db               # Vitest, database project (serial files)
npm run build                 # next build
npm run test:e2e              # Playwright (Chromium) against the production build
```

Results after this review (run locally in the cloud development container; CI result in the chat
report):

| Suite | Files | Tests | Result |
|---|---|---|---|
| Unit | 6 | 41 | passed |
| Database and contract | 6 | 63 | passed |
| End-to-end | 1 | 4 | passed |
| Lint, format, typecheck, build | — | — | passed |
| `npm audit --omit=dev` | — | — | 0 vulnerabilities |

**Important areas not yet tested:**

1. Stripe end to end: webhook signature verification, event routing, Checkout sessions (M4). The
   database side is tested by direct function calls.
2. Storage: upload, scan, promotion, overwrite prevention, integrity on download and export (M2).
3. Hosted infrastructure: Vercel `after()` under real `maxDuration`, the cron invocation, `fra1`,
   hosted Supabase Auth email confirmation and SMTP. Needs staging (D16).
4. Concurrency drawing on subscription allowance credits (only purchased credits are tested for
   20-way concurrency); annual renewal at month 12 with a paid invoice.
5. Account and organisation deletion and data export (not built; D18).
6. Admin console (not built).
7. Accessibility (no automated checks yet), browsers other than Chromium, load and performance.
8. Backup and restore drill (needs staging).
9. AI processing (M3); the gate is tested only as pure logic plus the consent query.

---

## 6. Milestone 2 implementation plan (not started)

**Goal:** customers can describe their business, create products and formulations, fill in the
seven-step wizard with autosave, upload supporting documents (CPSR included) safely and
immutably, and see deterministic completeness status. **No charging, no final PDFs, no AI.**

### Features

1. **Dashboard overview:** plan, balances, recent activity, PIF records with status badges.
2. **My Business:** organisation details, billing country, customer type, VAT number (stored, not
   validated against VIES yet), Responsible Persons (CRUD, archive).
3. **My Products:** products, formulations (versions, draft and locked), ingredients (INCI, value
   and unit as entered, function, supplier), CSV ingredient import (validated, no AI).
4. **PIF records:** create per product and market (GB/NI/EU), linked to a draft regulatory profile.
5. **Seven-step wizard** (CLAUDE.md §5): steps 1–6 editable; step 7 shows completeness, missing
   documents, the four statuses (Draft / Incomplete PIF / All required documentation supplied /
   Professional CPSR missing) and **"Final PDF generation is not available yet"** (no button).
   Autosave with optimistic concurrency (version check), save and resume, progress indicator,
   server-side validation.
6. **Uploads:** quarantine → scan → hash → signature detection → promotion (§2); source capture;
   confidentiality class and AI-exclusion switch; CPSR declaration ("signed by a qualified safety
   assessor", assessor name); replace (new object); delete unreferenced (row plus storage job);
   download original (integrity check, 60-second signed URL, attachment).
7. **Deterministic completeness checker** with draft GB/NI/EU rules v1 (presence only; wording
   reviewed against the language controls in `regulatory-risks.md` §4).
8. **Free watermarked draft preview (HTML)**, not stored, rate-limited, clearly marked "Draft —
   not a Product Information File".

### Database changes (new migrations; no change to applied ones)

- Trigger on `organisation_members` writing `change_history`, plus audit rows for role changes.
- `storage.objects` overwrite and delete guard for `documents` and `generated` (subject to D20).
- Document deletion: a `storage_cleanup` job kind (no schema change) and audit rows on delete.
- Optimistic concurrency for autosave: `pif_sections.revision integer` incremented by trigger.
- Seed draft `regulatory_rules` v1 for GB/NI/EU (status `draft`).
- Storage quota accounting: a `document_usage` view (sum of `size_bytes` per organisation) checked
  before upload. Quota values per D3.
- Possibly `pif_documents.scan_engine` and `scan_completed_at` (scan provenance). Documented in
  `schema.md` if added.
- Fix for D18 foreign keys only after D18 is decided.

### Storage implementation

As §2: server-issued UUID keys, `upsert: false` signed upload URLs to `quarantine`, the
`document_scan` job (hash, magic bytes, page and size caps, signature detection, malware scan via
the D4 interface), copy-promotion with re-hash, `integrity_failed` handling, a single `lib/storage`
module, an ESLint ban on `upsert: true`, and 60-second attachment download URLs.

### Security requirements

Every server action: `requireOrgRole`, zod validation, rate limit (`consume_rate_limit`) on
uploads and previews. No customer storage access. Uploaded files treated as untrusted (never
rendered inline, no HTML/SVG). CSP tightened for the upload flow. Audit rows for document and
membership events. Viewer role read-only in the UI as well as the database. Regulatory language
controls on all status text (no "safe", "compliant", "approved").

### Automated tests

- **DB:** isolation for each new table and function; autosave conflicts; quota enforcement;
  membership audit; storage guard (if D20).
- **Storage integration** (local Supabase Storage): all §2 tests.
- **Unit:** validators, CSV import, completeness rules per market, status wording (banned-assertion
  check), magic-byte detection, signature detection on the synthetic signed PDF.
- **E2E:** business profile, product and formulation, the whole wizard with autosave and resume,
  CPSR upload → declaration → status change, replace keeps the old version, viewer cannot edit,
  outsider cannot open another organisation's record by URL (IDOR), no generate button.
- **Accessibility:** axe checks on the wizard pages.

### Acceptance criteria

1. A free account can complete steps 1–6 for a GB, NI and EU record; autosave survives reloads and
   detects conflicting edits.
2. Uploaded originals are byte-identical on download (hash verified). No code path, customer or
   server, can overwrite or silently delete an original (tests for each layer).
3. A CPSR shows "Professional CPSR missing" until uploaded and declared. Replacing it requires a new
   declaration.
4. Status wording never asserts safety or compliance (automated check).
5. No credit is reserved or consumed anywhere in Milestone 2 (ledger unchanged across the E2E suite).
6. All Milestone 1 tests still pass; CI green; docs updated (`schema.md`, `security-model.md`).
7. Uploads in any hosted environment stay quarantined until D4 is decided.

### Dependencies on unresolved decisions

| Decision | Needed for | If not decided |
|---|---|---|
| D3 quotas | Upload limits | Build config-driven; use placeholders locally |
| D4 scanner | Promotion out of quarantine in hosted environments | Local ClamAV in CI/dev only; hosted uploads stay quarantined |
| D13 reviewer | Content of rules and statuses | Rules stay `draft`; presence-only wording |
| D16 staging | Hosted verification of storage, Auth email and limits | Local-only verification; reported as untested |
| D18 deletion and retention | Delete-account and delete-document behaviour | Only unreferenced-document deletion; no account deletion UI |
| D20 storage trigger | Database-level overwrite guard | Application layer, lint rule and tests only |
