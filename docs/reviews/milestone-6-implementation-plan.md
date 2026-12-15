# Milestone 6 implementation plan, and the Platform Admin Console plan

Date: 2026-12-15. **Status: proposal awaiting owner approval. Nothing in this plan has been started.**

Sources:
- `milestone-6-assessment.md` (summary);
- `milestone-6-security-assessment.md` (SEC-*);
- `milestone-6-quality-assessment.md` (QA-*, PDF-*);
- `milestone-6-recovery-assessment.md` (REL-*, REC-*, PERF-*).

## 1. Rules for every stage

These are unchanged from the current restrictions:
- No production or preview deployment. The D36 spike needs separate approval.
- Final generation stays off (D37).
- No real AI and no live Stripe.
- No paid services, and no deletion of data.
- No change to pricing, credit rules, eligibility or charging.

Working practice:
- Every schema change is a new, documented migration with tests.
- Docs that overstated a control are corrected in the same change (CLAUDE.md).
- Each stage ends with the full gate: lint, format, typecheck, unit, database/storage/PDF, build and e2e. Then CI, a short stage report, and a stop for your review. Stages can be merged into fewer review points if you prefer.

Complexity scale:
- **S:** under one day of work.
- **M:** one to three days.
- **L:** more than three days.

## 2. Stages

### Stage 1: critical security and authentication

| Item | Finding | Complexity |
|---|---|---|
| 1.0 | Correct the security docs that overstate controls (CSP, CAPTCHA, rate-limit module, admin MFA, integrity sweep, backups, fonts) | SEC-M6, S |
| 1.1 | Membership only by invitation: revoke direct INSERT; `accept_invitation(token)` with hashed token, matching e-mail, expiry and single use; server-controlled `created_at`/`id`. No invitation UI | SEC-H1, M |
| 1.2 | One selected-organisation helper used by every page and action; a new membership never changes the working organisation | SEC-L9, QA-L1, M |
| 1.3 | Nonce-based CSP in `proxy.ts` (report-only first, then enforced) | SEC-M1, M |
| 1.4 | `httpOnly` and `secure` auth cookies (verify the upload flow still works) | SEC-L1, S |
| 1.5 | Login and registration limits per e-mail and per client IP; CAPTCHA hook ready but **off** until D12 | SEC-M2, M |
| 1.6 | Auth recovery: `/auth/confirm`, forgot password, set new password, other sessions revoked after a reset, no account enumeration | SEC-M4, QA-H1, M |
| 1.7 | `requirePlatformAdmin` requires `aal2`; TOTP enrolment enabled in config | SEC-M3, S |
| 1.8 | Upload size checked against the stored object; safe download filename; limits on download, completeness refresh and exports | SEC-L2, L6, L7, S |
| 1.9 | Dependency audit step in CI; `dependabot.yml`. You switch on Dependabot alerts and secret scanning; branch protection depends on D19 | SEC-M5, S |

- **Tests:** a direct-insert refusal, a backdated insert, invitation acceptance and rejection, organisation selection with two memberships, a CSP header and violations e2e, a recovery e2e through Inbucket, a throttling test, cookie flags, an upload size mismatch, and an `aal2` unit or integration test.
- **Acceptance:**
  - SEC-H1 can no longer be reproduced.
  - No Medium security finding remains open except those waiting for your decision (D12 provider, D19 plan).
  - The docs match the code.
- **Dependencies:** none. This stage goes first.

### Stage 2: data integrity and organisation isolation

| Item | Finding | Complexity |
|---|---|---|
| 2.1 | TRUNCATE guards on the ledger, audit, history and versions tables; revoke TRUNCATE and audit DELETE from `service_role` | SEC-L3, S |
| 2.2 | Lock in `keep_one_owner`, with a two-session test | SEC-L4, S |
| 2.3 | Default privileges in schema `app` revoked from PUBLIC; extend the grant sweep test to `app` | SEC-L5, S |
| 2.4 | RLS fuzzing: a generated permission matrix covering every table, role and command, including outsiders | M |
| 2.5 | `integrity_sweep` job (sampled re-hash, results recorded, orphan report with no deletion) | REC-M5, REL-L4, M |
| 2.6 | Foreign-key indexes on job, ledger and payment tables | PERF-L1, S |
| 2.7 | Consolidated reconciliation test: ledger, reservations, balances and storage references all agree after the soak | S |

- **Acceptance:**
  - The fuzz matrix passes for every table.
  - The sweep detects a deliberately corrupted test object.
  - Truncation is refused.
- **Dependencies:** Stage 1 (membership model).

### Stage 3: PDF quality and rendering reliability

| Item | Finding | Complexity |
|---|---|---|
| 3.1 | Inline Inter font in the footer; assert no Type 3 font and no system font | PDF-M1, S |
| 3.2 | Golden PIF tests for GB, NI and EU plus stress fixtures (300 ingredients, 200 documents, long names, every status combination), using text, outline, page count, fonts and metadata | M |
| 3.3 | Visual regression on selected pages (pdftoppm with a tolerance), with a reviewed baseline-update command | M |
| 3.4 | Contents page numbers from the PDF outline; internal links | PDF-L1, L2, M |
| 3.5 | Grapheme-safe truncation; package entry-set check | PDF-L3, L4, S |
| 3.6 | Supported writing systems per D44: font subsets plus `<bdi>`, **or** input validation with a clear message | PDF-M2, M |
| 3.7 | PDF/UA and PDF/A feasibility: post-processing that adds XMP, a RoleMap, artifact marking, an OutputIntent and an ID **before** the hash is recorded; veraPDF in CI as information only until D43 is decided | PDF-M3, M4, L |

- **Acceptance:**
  - Golden and visual tests pass in CI on a pinned Chromium.
  - veraPDF results are recorded.
  - No conformance is claimed unless veraPDF passes and you have approved D43.
  - CPSR and originals stay byte-identical; SHA256SUMS passes.
- **Dependencies:** D43 and D44 for 3.6 and 3.7. Everything else can start without them.

### Stage 4: background job reliability

| Item | Finding | Complexity |
|---|---|---|
| 4.1 | Strict claim filter on the remaining budget, measured from the start of the function | REL-M1, S |
| 4.2 | Overall render deadline (lease minus margin) or a capped heartbeat | REL-M2, M |
| 4.3 | Inline reaping in `claim_jobs`; dispatch after a retryable failure; each maintenance step isolated | REL-M3, M |
| 4.4 | One lock order in the fail and reap paths | REL-L1, S |
| 4.5 | Explicit `billing_email` timeout and per-e-mail idempotency; handle errors from `complete_job`/`fail_job` | REL-L2, L3, S |
| 4.6 | `billing_daily` fan-out; reconciliation as its own job | REL-M4, M |
| 4.7 | Chaos and failure tests B2–B7, B9 and B10 in CI; soak and scale tests B1, B8 and B12 in a manual or nightly workflow | L |

- **Acceptance:**
  - No credit is double-consumed or left reserved under any B-test.
  - A killed worker is recovered without waiting for the cron.
  - All tests are green.
- **Dependencies:** Stage 2 (indexes and sweep).

### Stage 5: backup and recovery

| Item | Complexity |
|---|---|
| 5.1 Local drill script and runbook `docs/operations/backup-restore.md` (database dump, object archive, manifest, restore into a throwaway stack, verification, timings) | M |
| 5.2 Run the drill and record the measured local recovery time | S |
| 5.3 Hosted backup design for D42 (PITR, daily logical dump, object replication), **documented only** | S |
| 5.4 Staging drill: **only after D16 and D42 approval** | M |

- **Acceptance:** the local drill restores with zero hash mismatches and zero ledger drift, and its timings are recorded.

### Stage 6: performance and scalability

| Item | Finding | Complexity |
|---|---|---|
| 6.1 | RLS policies evaluated once per query (`in (select app.user_org_ids())`), with before and after timings | PERF-L2, M |
| 6.2 | Library pagination; storage use from the RPC | PERF-L3, S |
| 6.3 | Retention pruning for technical tables (jobs, rate-limit buckets, processed Stripe events after a set period); audit logs only after D18 | PERF-L4, S |
| 6.4 | Measure export memory at the cap (B11); streaming or resumable upload if needed | PERF-L5, M |
| 6.5 | D36 Chromium preview spike: **only with your separate approval** | REL-H1, M |

- **Acceptance:**
  - Measured timings are reported as measured.
  - No unmeasured capacity claim is made.
  - The D36 results are recorded, or D36 is still pending.

### Stage 7: accessibility and user experience

| Item | Finding | Complexity |
|---|---|---|
| 7.1 | Branded error, global-error and not-found boundaries | QA-M1, S |
| 7.2 | Autosave try/finally; ingredient editor unsaved-changes guard | QA-M2, M3, S |
| 7.3 | Responsive dashboard navigation | QA-M4, M |
| 7.4 | Contrast tokens (moss-text, helper text, borders, focus rings); skip link; `aria-current`; visible focus on file inputs | QA-M5, L2, M |
| 7.5 | Field-level validation errors (`aria-invalid`, `aria-describedby`) | QA-M6, M |
| 7.6 | Personal account settings and a personal-data request path for any member (scope after D48) | QA-M7, M |
| 7.7 | Small UX fixes | QA-L3, S |
| 7.8 | axe-core e2e scans, a keyboard-only journey, and a 375 px viewport test | M |

- **Acceptance:**
  - Zero serious or critical axe violations on the main pages.
  - The keyboard journey completes.
  - No horizontal scroll at 375 px.

### Stage 8: final regression and release readiness

1. A full gate plus all chaos tests and one soak run.
2. Golden PDFs and veraPDF results.
3. A security re-check of every SEC item, and `npm audit`.
4. A permission-matrix report.
5. A local drill report.
6. An updated decision register.
7. A **launch readiness checklist** that lists everything still blocked by external review or your approvals.
8. The Milestone 6 report.

Stage 8 does **not** switch on generation, AI or live payments.

## 3. Platform Admin Console: a separate mandatory pre-launch milestone

### 3.1 Dependencies

- **Stage 1:** `aal2` enforcement and the membership model.
- **Stage 2:** append-only guards, the integrity sweep and the RLS matrix.
- **Stage 4:** safe retry primitives.
- **D45:** the admin identity model and the procedure for confidential document access.

The console can start after Stages 1, 2 and 4, in parallel with Stages 5–7.

### 3.2 Identity and access (proposal for D45)

**Recommended model**
- Separate platform-owner accounts in the same Supabase Auth instance, listed in `platform_admins`.
- These accounts are **not allowed to hold any organisation membership**, enforced by a trigger.
- TOTP MFA (`aal2`) is mandatory on every request.
- Short sessions: a re-authentication window, for example 12 h.
- A separate `/admin` route group with its own layout. It is not linked from the customer dashboard and returns 404 to anyone else.
- Optionally, a Vercel Firewall IP allow-list (a hosting configuration change; needs approval).

**Admin roles:**
- `platform_owner`: everything.
- `support`: read-only plus controlled retries.
- `finance`: billing views and credit adjustments.

Roles are checked in SQL, not only in the UI.

**Alternative:** a separate Supabase project for administration. It is stronger isolation but adds cost and duplication, so I do not recommend it for v1.

**Rules for every admin request:**
- Every privileged action goes through a SECURITY DEFINER function that checks `is_platform_admin` and the admin role, requires a **reason**, and writes an append-only `admin_audit_log` row (actor, action, target, reason, before and after, request id, time).
- Reads of customer data are also logged.

**Confidential documents (formulations, CPSRs, supporting files):**
- **Never visible by default.** The console shows metadata only: file name, type, size, hash, status.
- Access needs a **document access grant** containing:
  - the reason and a support reference;
  - the scope (one document or one record);
  - an expiry of at most 24 h;
  - approval by a second platform owner **or** recorded customer consent (D45 decides which);
  - viewing through a 60 s signed URL, logged on every use.
- The customer can be told about the access. Whether that notice is mandatory is a privacy decision (D45, D48).

### 3.3 Modules

| # | Module | Data source today | New work | Privileged actions (all audited, with a reason) |
|---|---|---|---|---|
| A1 | Overview and health | jobs, generation jobs, Stripe events, integrity checks | Health view (queue depth, dead jobs, webhook lag, last tick, reconciliation drift) | — |
| A2 | Customers and organisations | organisations, members | Search; organisation detail (plan, balances, usage, flags) | Suspend or unsuspend an organisation (new state; needs a design decision) |
| A3 | Users and access | auth users, profiles, members | User detail, memberships, MFA state | Force sign-out; resend confirmation; lock an account (no deletion without the D18 process) |
| A4 | Subscriptions and revenue | subscriptions, payments | Active and cancelled lists, monthly totals (reporting only, not accounting, T10) | — |
| A5 | Payments, refunds, disputes | payments, refunds, disputes (M4) | Views linked to Stripe test mode | Mark reviewed (refunds stay in Stripe) |
| A6 | Purchased credits and adjustments | `admin_adjust_credits` (M1) | Adjustment form | Adjust with a mandatory reason; ledger entry, never negative |
| A7 | PIF generation monitoring | generation jobs, versions | Volume, failure rate, timings | — |
| A8 | Failed and dead jobs | jobs, `requeue_job`, `cancel_job` | List and detail (payload with no document content) | Re-queue or cancel with a reason; credit restoration stays automatic |
| A9 | Document integrity failures | integrity checks, sweep (Stage 2) | List, re-check | Re-check now; mark investigated (never modifies an original) |
| A10 | AI controls, usage and costs | AI runs and usage, budgets | Usage and cost per organisation and per completed PIF | Per-organisation AI suspension; the platform gate stays an environment setting needing your approval |
| A11 | Storage monitoring | `storage_used_bytes`, documents | Use per organisation, growth, quarantine backlog | Quota override with a reason |
| A12 | Billing review flags | duplicate-subscription flags (D28), reconciliation differences | Review queue | Resolve with a note |
| A13 | Customer data requests | export, closure and deletion requests (D18) | Queue with deadlines | Progress a request through the approved process only |
| A14 | Security and audit logs | `audit_logs`, `change_history`, new `admin_audit_log` | Search and filter, export | — (read-only) |
| A15 | Application errors and monitoring | none today (Sentry not set up, D16) | Error summary or link-out once monitoring is approved | — |
| A16 | Regulatory profiles and rules | regulatory profiles and rules (draft) | Read-only view with versions and status | Status changes only by the platform owner, recording the qualified reviewer (D13); profiles stay draft until review |
| A17 | Platform settings and feature flags | `app.feature_flags` (`pdf_generation`), environment gates | Read-only display | A two-person, audited flag change; D37 and the AI gate still need your explicit approval and are never one-click |

### 3.4 Tests and acceptance

- **Access:** every admin function is refused to customers, organisation owners, and admins without `aal2` (permission matrix).
- **Audit:** every privileged action writes exactly one audit row with a reason.
- **Confidential data:** document access without a grant is impossible; an expired grant is refused.
- **Credit adjustments:** recorded in the ledger, never negative, reconciled.
- **Coverage:** e2e for each module.
- **Review:** an independent security review of the console before launch is recommended.

**Complexity:** L (about 3–4 weeks of work across modules A1–A17).

## 4. Items requiring your approval before or during Milestone 6

| Item | Needed for |
|---|---|
| Approve this plan and its stage order | Start of Milestone 6 |
| D36 preview deployment spike | Stage 6.5 |
| D16 staging Supabase project (paid) and D42 backup targets and services (paid) | Stage 5.4; launch |
| D12 CAPTCHA provider | Stage 1.5 activation |
| D19 GitHub plan for branch protection (paid); switching on Dependabot alerts and secret scanning (free, owner action) | Stage 1.9 |
| D43 PDF/A and PDF/UA target | Stage 3.7 |
| D44 supported writing systems | Stage 3.6 |
| D45 admin identity and confidential-access procedure | Admin Console |
| D48 personal data rights per member | Stage 7.6 |
| Independent penetration test (paid, recommended) | Before launch |
