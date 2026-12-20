# N10-1 — platform administrator identity: implementation report

**Status: IMPLEMENTED LOCALLY — ACCEPT WITH CONDITIONS (C1 to C3), NOT YET FINALLY ACCEPTED — NOT COMMITTED.**
N10 is **not** declared complete and stays open. The owner accepted conditions C1 to C3 in principle on
2026-12-20 after the final implementation acceptance review (§14). This report presents the evidence for owner
review and stops there.

- Authorisation: owner "N10-1 IMPLEMENTATION"; OQ-1 to OQ-7 unchanged; amendments S0-1 to S0-9.
- Specification and acceptance matrix: `docs/reviews/n10-1-platform-admin-identity-specification.md`.
- Evidence: `docs/reviews/evidence/n10-1/` (with `SHA256SUMS`).

## 1. Baseline and working tree

- Authorised baseline `62fe3b00f290e09f6e7278dcd5f5ef4691248569`. HEAD and `origin/claude/trusting-newton-z6kose` are both still this commit. The working tree was clean before the work began.
- All changes are uncommitted working-tree changes. Nothing was committed or pushed.

## 2. Files

**New**

| File | Purpose |
|---|---|
| `supabase/migrations/20261219003880_platform_admin_identity.sql` (513 lines) | Migration 3880 |
| `supabase/rollback/20261219003880_platform_admin_identity.down.sql` (80) | Guarded development rollback (OQ-4) |
| `lib/admin/rpc.ts` (81) | Typed wrappers over a user-session client; `AdminForbiddenError` on `42501` |
| `tests/integration/db/n10-support.ts` | Local-only Auth/TOTP helpers (refuses a non-local URL) |
| `tests/integration/db/n10-identity.test.ts` (18 tests) | Identity, pin, impersonation, freshness, audit, history |
| `tests/integration/db/n10-locks.test.ts` (4 tests) | Lock order, GoTrue wait, concurrency, PostgREST timeout |
| `tests/integration/db/n10-migration.test.ts` (10 tests) | Effective privileges, catalogue rules, post-condition block, rollbacks |
| `tests/unit/migration-3880-static.test.ts` (6 tests) | Static checks on the migration and rollback text |
| `tests/perf/n10-wrapper.test.ts` | OQ-5 instrument; refuses to run without an approved protocol |
| `docs/reviews/n10-1-performance-protocol.md` | Performance protocol, revision 2 (thresholds approved in principle; protocol hash not approved) |
| `docs/operations/admin-recovery.md` | Pinning and recovery runbook (OQ-2) |
| `docs/reviews/n10-1-implementation-report.md` | This report |

**Changed**

- `supabase/rollback/20261216002700_lock_order.down.sql`: a guard at the top (`N10_GUARD`).
- `tests/integration/db/helpers.ts`: `adminImpl()` calls `app.<fn>_impl` as the owner.
- Call path only, from `svc()` to `adminImpl()`:
  - `billing`, `credits`, `f14-targeted`, `generation-gate`, `generation`;
  - `plan-changes-db`, `rls`, `subscription-changes`.
- `jobs/lock-order`, `jobs/liveness`: the 2700 privilege test now asserts the post-3880 state; the 2700 rollback tests set the development acknowledgement.
- `rls.test.ts`: 44 tables; `platform_admin_changes` added to the permission matrix (no privilege).
- `vitest.config.mts`: an `n10perf` project, enabled only when `N10_PERF` is set.
- Documentation:
  - `docs/security/security-model.md`, `docs/security/hosted-auth-checklist.md` §7;
  - `docs/database/schema.md`, `docs/operations/jobs.md`;
  - `docs/decisions/0001-open-decisions.md` (status note; the N10 row is unchanged);
  - `CLAUDE.md` §20.

No `_impl` business body was edited. The migration moves the bodies with `alter function … rename/set schema`, and its post-condition compares their md5 with the values recorded before the move.

## 3. Migration 3880

1. **Precondition.** It refuses unless the 3860 state is present. It records the md5 of the five function bodies and of `app.is_platform_admin`.
2. **Moves.** The five `public` functions move unchanged to `app`:
   - `admin_adjust_credits_impl`, `cancel_job_impl`, `requeue_job_gate_impl`;
   - `resolve_subscription_change_impl`, `resolve_stalled_plan_change_impl`.

   EXECUTE is revoked from `public`, `anon`, `authenticated` and `service_role` (also on the existing `app.requeue_job_impl`).
3. **Registry.**
   - New columns: `totp_factor_id` (FK to `auth.mfa_factors`, `on delete set null`) and `pinned_at`.
   - New check `platform_admins_pin_consistent`, and an index.
   - `revoke all` from the four roles, then `grant select to service_role` (OQ-3).
   - A BEFORE trigger validates pins.
4. **History.** The append-only `platform_admin_changes`:
   - written by an AFTER trigger;
   - UPDATE, DELETE and TRUNCATE are rejected;
   - RLS is on, with no policies and no API privilege.
5. **Owner-only functions.** `grant_`, `revoke_`, `pin_` and `unpin_platform_admin_factor`, plus `platform_admin_reason` and `sha256_hex`.
6. **Helper `app.require_platform_admin_session(p_fresh_mfa)`.** Steps in order:
   1. role context (PostgREST role setting and JWT role; never `current_user`);
   2. claims;
   3. registry pin;
   4. factor row `FOR SHARE`;
   5. registry row `FOR SHARE` and re-check;
   6. live `auth.sessions` row with `aal2`, `factor_id` equal to the pin, and `not_after` not passed;
   7. optional freshness of the TOTP `amr` (`now()`).

   Every refusal logs `N10_DENY:<reason>` (no identifiers) and raises `42501 FORBIDDEN: platform admin required`.
7. **`app.record_privileged_call`.** Writes one `admin.privileged_call` audit row, holding SHA-256 hashes of the session and factor ids.
8. **Five `public` wrappers.** SECURITY DEFINER, `search_path = ''`, EXECUTE for `authenticated` only:
   - `admin_adjust_credits(p_org, p_quantity, p_reason, p_key)`, with the 15-minute freshness check;
   - `cancel_job(p_job_id, p_reason)`;
   - `requeue_job(p_job_id, p_reason)`;
   - `resolve_subscription_change(p_change, p_outcome, p_note)`;
   - `resolve_stalled_plan_change(p_request, p_note)`.

   Each calls the helper, then the audit function, then the unchanged `_impl` with the derived administrator, all in the caller's transaction.
9. **Post-condition block.** The migration aborts unless all of these hold:
   - the bodies' md5 values are unchanged;
   - **effective** privileges (`has_function_privilege`, `has_table_privilege`, `PUBLIC` ACL entries) match the intended matrix;
   - `search_path` and SECURITY DEFINER are set as specified;
   - no `p_admin` signature remains in `public`;
   - the S0-6 allow-list, compared by oid, holds;
   - no API-executable function sets `request.*`.

## 4. Rollback

- **Guard.** `N10_ROLLBACK_REFUSED` while any pin, `admin.privileged_call` row or history row exists, unless `pif.n10_rollback_ack = 'development-discard'`.
- **Removes** every N10 object. It does **not** restore the `p_admin` signatures or any `service_role` path. The `_impl` stay owner-only in `app`.
- **Post-conditions** check this end state.
- **Re-applying 3880 after the rollback** is refused by its precondition; in development, re-apply from a database reset (specification §4).
- **2700 rollback guard** (`N10_GUARD`). It stops the old insecure `public.cancel_job(uuid,uuid,text)` from being recreated with `service_role` EXECUTE.

## 5. S0 mapping (where each amendment is met and tested)

| | Met by | Executed tests |
|---|---|---|
| S0-1 | Explicit revokes from `service_role`, `anon`, `authenticated`, `public`; post-condition checks effective privileges | SEC-ACL1, SEC-ACL2, SEC-D3, SEC-P6; unit static |
| S0-2 | Live `auth.sessions` decides; JWT `aal` only preliminary | SEC-I5 (global sign-out), SEC-I8 (factor deletion) with old tokens still accepted by PostgREST |
| S0-3 | Recovery step 3 kept | SEC-P3b, SEC-P9 |
| S0-4 | `FOR SHARE` factor → registry; never `FOR KEY SHARE` | SEC-L1/SEC-P4 (with `FOR KEY SHARE` negative control), SEC-L2, SEC-L3 |
| S0-5 | PostgREST 8 s limits; no `_impl` change; fail safe | SEC-T1 |
| S0-6 | Direct RPC, service role, nested definers, role context, malformed input, forged context | SEC-I1–I3, SEC-D1, SEC-D2, SEC-D4, SEC-M1, SEC-F2 |
| S0-7 | Pin comparison | SEC-P5a (password reset), SEC-P5b (magic link) |
| S0-8 | No `current_user` | SEC-D1, static SEC-D6 |
| S0-9 | Session `factor_id` equals the pin | SEC-P2 |

## 6. Effective privileges after migration (`effective-acl-after-3880-reset.txt`)

| Object | anon | authenticated | service_role | PUBLIC |
|---|---|---|---|---|
| Five `public` wrappers | no | **EXECUTE** | no | no |
| Six `app.*_impl`, helper, audit, owner and trigger functions, `sha256_hex` | no | no | no | no |
| `public.platform_admins` | none | none | **SELECT only** | none |
| `public.platform_admin_changes` | none | none | none | none |

ACLs: `platform_admins {postgres=arwdDxtm, service_role=r}`; `platform_admin_changes {postgres=arwdDxtm}`; every internal function `{postgres=X}`.

Functions in `public` or `app` executable by `anon` or `authenticated`:
- the five wrappers (`authenticated`);
- the four existing RLS helpers: `app.has_org_role`, `app.shares_org_with`, `app.now`, `app.ai_section_field_allowed`.

**Pre-existing, not changed:** `app.is_platform_admin(uuid)` keeps `service_role` EXECUTE. The `app` schema is not exposed to the Data API, and the function only reads the registry. It is outside the N10-1 scope and recorded here for the owner.

Two captures (after the first `migration up`, and after a full `db reset`) have identical content.

## 7. Security results

All on the isolated disposable stack, with real GoTrue v2.199.0 sessions, real TOTP enrolment and verification, and PostgREST v16.7.

**Refused (`42501`, or not found / permission denied at the API):**
- service role with the legacy JWT and with the `sb_secret` key, on all five wrappers;
- anon;
- an authenticated non-administrator at `aal2`;
- an administrator at `aal1`;
- an unpinned administrator at `aal2`;
- a second, unpinned factor verified last;
- the old token after a global sign-out;
- the old token after deletion of the pinned factor;
- a session on another factor, before and after deletion of the pinned factor;
- password-reset impersonation and magic-link impersonation (both reach `aal2`);
- a stale TOTP for `admin_adjust_credits`;
- forged claims: no live session, wrong user, `aal1` session, role mismatch, forged `amr`;
- a service-role definer chain into a wrapper;
- the old `p_admin` signatures (not found);
- `service_role` INSERT, UPDATE and DELETE on `platform_admins`;
- UPDATE, DELETE and TRUNCATE on the history;
- pin refusals: unverified factor, another user's factor, a pre-suspension factor, an already pinned user.

**Accepted:**
- a pinned administrator, through PostgREST and through `lib/admin/rpc.ts`, on all five operations;
- the business actor is the verified user;
- one `admin.privileged_call` row per success, with hashed ids;
- a business error after authorisation leaves no audit row (SEC-A3);
- authorisation is checked before business validation (SEC-M1);
- the §8 recovery procedure end to end (SEC-P9);
- history rows for grant, revoke, pin, unpin and factor deletion (SEC-P7).

**Logs (SEC-A2):** 77 `N10_DENY` lines in the database log, with reason codes only:
- `not_pinned` 51, `session` 11, `claims` 6, `role` 4, `stale_mfa` 4;
- one line is the migration's own source text.

None contains a UUID, token or hex identifier.

## 8. Regression

| Suite | Result |
|---|---|
| Unit (`--project unit`) | **522/522 passed**, 46 files (includes the 6 static 3880 tests) |
| TypeScript (`tsc --noEmit`) | passed, no output |
| ESLint (`npm run lint`) | passed |
| N10 database tests | identity 18/18, locks 4/4, migration 10/10 |
| Full `db` suite on 3880 | 732 passed, **5 failed**, 0 skipped (737) |
| Control: full `db` suite on the baseline `62fe3b0` (same disposable stack, reset to 3860) | 699 passed, 6 failed (705) |

**The 5 failures on 3880 are a subset of the control's 6** and are environmental:
- `billing.test.ts` (2) and one `job-kinds.test.ts` test fail with `ECONNREFUSED 127.0.0.1:54324`: the tests hard-code the existing stack's Mailpit port (`billing.test.ts:1335`, `job-kinds.test.ts:27`).
- Two further `job-kinds.test.ts` tests fail with `expected null to be 'SIGKILL'`: the child process gets `EMAIL_TEST_URL` hard-coded to 54324 (`job-kinds.test.ts:233`), so it fails before the kill point.

**Baseline-only failure:** the control's sixth failure (`plan-changes-db`, an order-sensitive array assertion) occurred on the baseline and not on 3880. It is unrelated to N10 and recorded as observed.

The +32 tests are the new N10 tests (18 + 4 + 10). No test was skipped, disabled or deleted. The five operations' business assertions are unchanged; only the call path changed (REG-2).

An earlier full run on 3880, before ClamAV, stripe-mock, Chromium and Mailpit were configured for the disposable stack, had 46 environmental failures (`db-full-run1.log`, not copied). It is superseded by the run above.

**Defects found and corrected during implementation:**
1. The history trigger first used `pg_trigger_depth() > 1` to recognise referential actions. Referential-action triggers fire at depth 1, so a GoTrue factor deletion was recorded as `unpinned`. SEC-P3 caught it. The cause is now read from the data: the factor or user row is gone.
2. A static test matched the words `current_user` and `app.now()` inside SQL comments of the helper. The test now strips line comments, and additionally forbids `clock_override` in code. The helper's code was already compliant.

## 9. Locking and timeouts

- **SEC-L1 / SEC-P4.** A wrapper holding `FOR SHARE` blocks an owner re-pin until it commits; the next call uses the new pin. The `FOR KEY SHARE` negative control shows a non-key update is **not** blocked, which is why `FOR SHARE` is required.
- **SEC-L2.** A GoTrue factor deletion waits for a wrapper's factor lock, then succeeds.
- **SEC-L3.** Concurrent factor deletion and wrapper calls produce no hang or deadlock. Each call ends in success or `42501`, and the end state is consistent.
- **SEC-T1.** The registry row, then a job row, each held for more than 8 s. The call through PostgREST fails with `55P03` or `57014`, leaving no audit row and no business change. No `_impl` was changed to hide this.

## 10. Performance (OQ-5)

- **Revision 1** of the protocol (`docs/reviews/n10-1-performance-protocol.md`) and its instrument (`tests/perf/n10-wrapper.test.ts`) and analysis (`scripts/n10-perf/analyse.mjs`) are written under the owner's revision 1 authorisation. That authorisation approved the PT-1 to PT-4 thresholds in principle (added p95 ≤ 5.00 ms, classified PASS, FAIL or INCONCLUSIVE from a fixed-seed bootstrap 95 % confidence interval); PT-5 is informational only.
- At revision 1 the **protocol hash was not approved** and **no measurement was taken**; this was superseded on 2026-12-20 by the approval and the measurement run recorded at the end of this section. Revision 0 (thresholds `TBD`) is superseded; its corrections P-1 to P-11 are listed in the protocol §10.
- **Revision 2** (owner's revision 2 authorisation) addresses the second fresh-context review's findings R2-01 to R2-12 (protocol §12): a step-clustered bootstrap for the concurrent thresholds, non-decisive per-round warnings and an informational round-level t interval, explicit environment and one-stack checks (`scripts/n10-perf/guard.mjs`), the `n10perf` project run alone, pinned function definitions checked at the start and again before `COMPLETED.json`, four ordered round records, malformed-input handling, a read-only earlier-run artefact check and a sequence number per sample. Thresholds and the decision rule are unchanged. Checked by unit tests and static checks. On 2026-12-20 the disposable stack was restarted on its existing volumes (owner's validation authorisation) and the pre-check queries and guard functions were exercised read-only: state, pins and artefacts passed, and the list-based one-stack check failed closed because legacy test users with NULL token columns make Auth answer 500. Under the owner's same-stack guard correction authorisation the check now looks up three Auth-readable users by id (protocol §3); it passes read-only on the disposable stack, and no database record was changed. The instrument's own pre-check path has not run. Earlier revision hashes are superseded; the current protocol hash is **not approved**.
- **Final full-scope review and owner decision on F-1 (2026-12-20).** A fresh-context, read-only review of the complete revision 2 (protocol SHA-256 `6f5149ec391c86ee8b16b98baebb98c30147d78a44c7d545a39a2cd1d97dbfae`) found no technical, statistical, safety or approval-gate defect and returned NOT READY solely on F-1 (Medium): the same-stack check does not record the selected synthetic user ids or the individual Auth responses in `environment.json`. **The owner accepted F-1 as a known limitation.** It reduces post-run auditability only; it does not affect measurement validity, security or the performance decision. No revision 3 is required, revision 2 stays unchanged, and the approved-for-consideration protocol SHA-256 stays `6f5149ec391c86ee8b16b98baebb98c30147d78a44c7d545a39a2cd1d97dbfae`. The review's other findings (F-2 Low: the `bad_jwt` result for another stack's anon key depends on this stack's non-default JWT secret; F-3 to F-8 informational wording and method notes) were not corrected, because the protocol is unchanged. This decision does not approve the protocol hash, set `N10_PERF_APPROVED` or authorise a measurement.
- **Formal owner approval of the protocol (2026-12-20).** The owner approved **N10-1 Performance Protocol Revision 2**, exactly the file with SHA-256 **`6f5149ec391c86ee8b16b98baebb98c30147d78a44c7d545a39a2cd1d97dbfae`**. Statements above and in the protocol that the hash is "not approved" describe the state before this decision. Checks made before the approval was recorded:
  - the protocol file still gives that SHA-256;
  - all eight frozen-file hashes in protocol §9 match the files on disk (`sha256sum -c`);
  - the final full-scope review and the F-1 acceptance are recorded in the bullet above and in the decision register;
  - HEAD is `62fe3b0`;
  - the working tree holds the same 35 uncommitted paths as before.

  Basis and scope:
  - **Final full-scope review:** no technical, statistical, safety or approval-gate defect. NOT READY was returned solely on F-1, which the owner accepted as a known limitation.
  - **F-2 to F-8:** retained as disclosed findings and limitations.
  - **What the approval covers:** this protocol revision and hash only. A different hash is not approved.
  - **What it does not cover:**
    - acceptance of the N10-1 implementation;
    - resolution of N10 or of any outstanding security requirement (including AV-4);
    - authorisation to run the protocol, take a measurement, create the evidence directory or set `N10_PERF_APPROVED`. A separate explicit owner authorisation is required before any measurement begins.
- **Measurement run (2026-12-20; owner's measurement and daemon-restart authorisations).** Revision 2 was run once, unchanged, against the disposable stack `pif-n10-impl` after the isolated daemon was restarted on its existing volumes and every pre-run check was repeated. Evidence: `docs/reviews/evidence/n10-1-perf/` (`STARTED.json`, `raw.json`, `environment.json`, `COMPLETED.json`, `analysis.json`).
  - **Integrity.** `STARTED.json` and `environment.json` record protocol and approved SHA-256 `6f5149ec391c86ee8b16b98baebb98c30147d78a44c7d545a39a2cd1d97dbfae`. The eight frozen-file hashes in `environment.json` equal protocol §9 and the files on disk. The SHA-256 of `raw.json` (`17e717cdb51037000b9f6cae8719b2dff4b2386395c1da8ab34e8524f2a0df3c`) and of `environment.json` (`d24a42674fdc3d674b0558d26e3ee6c07956e83e381133f233f58c0accdda980`) equal the values in `COMPLETED.json`. `analysis.json` records `analysis_sha256` equal to `scripts/n10-perf/analyse.mjs`, verdict `ANALYSED`, 219 conformance checks. No `INVALID.json`.
  - **Execution.** Started 14:28:18.765Z, completed 14:30:05.506Z. **16,000 samples across four rounds**: 1,600 per series (400 per round) for `impl` and `wrapper` in single-session and eight-session concurrent mode (8 sessions × 50 steps per round), and for the informational REST series of each function; 10 warm-ups per series per round (size constant; a failed warm-up would have invalidated the run). TOTP was re-verified before each round. Database state (migration `20261219003880`, switches, six md5 pins) identical at start and end; `credit_rollover`, `plan_changes`, `signup_credits` and `pdf_generation` off.
  - **Results** (added p95 = wrapper p95 − impl p95, pooled, nearest rank; fixed-seed bootstrap 95 % interval, 10,000 resamples; PASS if the upper bound ≤ 5.00 ms):

    | Test | Added p95 | 95 % CI | Result |
    |---|---|---|---|
    | PT-1 `admin_adjust_credits`, single session | 0.503 ms | 0.430–0.579 ms | PASS |
    | PT-2 `admin_adjust_credits`, 8 sessions | 1.187 ms | 0.958–1.473 ms | PASS |
    | PT-3 `cancel_job`, single session | 0.783 ms | 0.732–0.826 ms | PASS |
    | PT-4 `cancel_job`, 8 sessions | 1.464 ms | 1.306–1.726 ms | PASS |

    PT-1 and PT-3 use the single-session sample bootstrap; PT-2 and PT-4 the step-clustered bootstrap stratified by round (seeds 20261220 to 20261223). No round warning; the largest per-round added p95 is 1.584 ms (PT-4, round 3). PT-5 and the REST series are informational only (`analysis.json`).
  - **Outlier disclosure.** `raw.json` contains one `admin_adjust_credits` `wrapper` single-session sample of **113.53 ms** (`seq` 277, round 1, index 138). It was retained in the raw evidence and was not deleted or excluded. It was an isolated observation (no other sample in that series exceeds 5 ms) and **its cause is unknown**. It does not change the nearest-rank p95 classification of PT-1. It is an absolute latency, not the gated added-p95 quantity, and the run must not be read as showing that no latency anomaly occurred. Other individual samples above 5 ms (absolute, not gated): 2 in `admin_adjust_credits` `impl` concurrent (max 10.45 ms), 44 in `admin_adjust_credits` `wrapper` concurrent (max 9.86 ms), 8 in `cancel_job` `wrapper` concurrent (max 8.38 ms), 13 and 9 in the informational REST series.
  - **Limitations.** One run on one local host (4 vCPU) and a disposable stack without network latency; variation between runs and hosts is not measured. The wrapper is timed on a direct database connection with PostgREST's statements, not through PostgREST (REST is informational). The `cancel_job` body is short, so its relative overhead (about 103–109 %, informational, not gated) is high. F-1 (accepted) and F-2 to F-8 of the final protocol review stand. The selected same-stack users are not recorded.
  - **Scope.** The result is evidence of **local wrapper overhead only**. It does not establish the security properties of N10-1, hosted behaviour (AV-4), clock-skew behaviour or production readiness, and it does not accept the implementation (§14).
- The instrument refuses before any database or Auth work: without `N10_PERF_APPROVED`, with a wrong hash, with a non-local URL, in CI, or when its evidence directory already exists. The analysis logic is tested on synthetic samples only (`tests/unit/n10-perf-analysis.test.ts`).
- Historical D-R3-4 instruments and results are unchanged.

## 11. Environment and isolation

- **Disposable Supabase project `pif-n10-impl`** (ports 55321, 55322, 55324):
  - runs in a separate Docker daemon: socket `/var/run/docker-n10impl.sock`, data root `/var/lib/docker-n10impl`, no bridge, no iptables;
  - also hosts ClamAV (55310) and stripe-mock (55311) containers;
  - Chromium from `/opt/pw-browsers` via `PDF_CHROMIUM_PATH` (no `playwright install`).
- **The existing local stack** was not started, stopped or altered: ports 54321, 54322 and 54324 are closed. The `/var/lib/docker` fingerprint (container and volume listing, config hashes, volume sizes) is byte-identical to the one taken at step 0 (`existing-docker-after.txt` = `existing-docker-before.txt`).
- **Telemetry.** The Supabase CLI attempted to send telemetry to `eu.i.posthog.com` during `db reset`. The session's network proxy refused it. No project data is in that event by design, but the attempt is recorded here.
- **Disposable stack state.** It is **down**. Its isolated daemon stopped at 13:46:11 UTC on 2026-12-20 when the session's background time limit expired, was restarted under the owner's authorisation at 14:26:12 UTC for the measurement run, and stopped again when the session's container restarted after the run. Its volumes (`supabase_db_pif-n10-impl`, `supabase_storage_pif-n10-impl`) are kept, at 3880, holding only synthetic test data. Restarting or tearing it down needs owner authorisation.

## 12. Risks and open points

1. **AV-4 not run.** Hosted read and `FOR SHARE` access to `auth.sessions`, `auth.mfa_factors` and `auth.mfa_amr_claims`, and REFERENCES on `auth.mfa_factors`, are unverified. On the hosted project the migration could fail, or the helper fail closed. Hosted use is blocked.
2. **Clock skew** between GoTrue and the database affects the 15-minute freshness rule (OQ-6); unverified on the hosted project.
3. **MFA recovery codes are untested** (specification §7 item 7).
4. **All administrators are unpinned after 3880,** so privileged calls fail closed until the owner pins. This is intended.
5. **No rate limiting** of the new `authenticated` RPCs. This is a separate consideration, not an approved change.
6. **Supabase-owned schemas** (`graphql`, `storage`, `extensions`) were not audited function by function during step 0.
7. **`app.is_platform_admin(uuid)`** keeps `service_role` EXECUTE (pre-existing; `app` not exposed). Recorded as open finding **M-3** (§14).
8. **Old access tokens** remain accepted by PostgREST until they expire. The database refuses them for privileged calls, but other `authenticated` reads are not affected by N10.
9. **Mailpit port 54324 is hard-coded** in three test places. This is environmental here; CI uses the standard ports.
10. **The ambiguities in specification §7** (rollback end state, acknowledgement settings, 2700 guard, `granted_by`, lock order, audit organisation, recovery codes, unpinned start) await the owner.

## 13. Confirmation

- No hosted access: no hosted Supabase query or connection, and no AV-4.
- No hosted migration and no deployment.
- No production activation and no switch change (`plan_changes`, `credit_rollover` and `signup_credits` stay off).
- No live Stripe, AI or PDF generation activation.
- No Admin Console.
- No change to F-14, migration 3900, ADR 0006 or the Milestone 6 Stage 4 acceptance.
- **No commit and no push.**

When this report was first written, N10 was not declared complete and the implementation was not declared
accepted, pending owner review. That review has since taken place (§14). Current position:

- **N10-1: ACCEPT WITH CONDITIONS — not yet finally accepted.**
- **Accepted in principle:** the migration 3880 design and code, the guarded rollbacks, `lib/admin/rpc.ts`, the
  local security test evidence for the five operations, and the performance result as evidence of local wrapper
  overhead (§10).
- **Conditions outstanding:** C1 (a separately authorised commit followed by a passing CI run including the N10
  database tests) is open and not authorised; C2 (documentation corrections and performance disclosure) is
  APPROVED; C3 (M-1, M-2, M-3 and L-1 recorded as open N10 findings) is recorded, and the four findings
  stay open.
- **Final N10-1 acceptance** depends on C1 being completed and verified.
- **N10 overall stays open.** Hosted verification (AV-4, clock skew, MFA recovery codes, the Supabase-owned schema
  audit), the full service-role boundary, Admin Console readiness and production readiness are not accepted.

## 14. Final implementation acceptance review and open N10 findings (2026-12-20)

A fresh-context, read-only acceptance review of the implementation, the tests, the documentation and the
performance evidence recommended **ACCEPT WITH CONDITIONS** for the N10-1 local implementation only. It found no
Critical or High defect within the authorised scope. The owner accepted conditions C1 to C3 in principle.

**Position: N10-1 — ACCEPT WITH CONDITIONS — not yet finally accepted. N10 overall stays open.**

| Condition | Content | Status |
|---|---|---|
| C1 | A separately authorised commit, followed by a passing CI run that includes the N10 database tests | **Open**; no commit or CI run is authorised yet. There is no CI run of 3880; the recorded regression (732/737, the 5 failures a subset of the 6 on baseline `62fe3b0`, Mailpit port 54324) is local only. |
| C2 | Documentation corrections and accurate performance disclosure | Made in this report §10, §11 and §14, `CLAUDE.md` and the decision register; **APPROVED** by the owner |
| C3 | M-1, M-2, M-3 and L-1 recorded as open N10 items | Recorded below and in the decision register; all **open** |

**Open N10 findings.** None is fixed by N10-1, and none is closed by this record.

| ID | Severity | Finding | Evidence | Required before |
|---|---|---|---|---|
| **M-1** | Medium, pre-existing | `service_role` keeps broad direct table DML: `grant all on all tables in schema public to service_role` (`supabase/migrations/20261215000500_access_control.sql:14`); `supabase/migrations/20261216002200_data_integrity_guards.sql` later revokes TRUNCATE on every table, UPDATE and DELETE on `audit_logs`, `change_history` and `credit_transactions`, and DELETE on `pif_versions`, but no INSERT or UPDATE elsewhere. A service-role key holder can reproduce some privileged business effects by direct table access, for example updating `public.jobs`. Credit-table INSERT and UPDATE exposure remains and is subject to further database verification (whether triggers block a forged adjustment was not verified). The five protected functions do **not** remove every service-role path to an equivalent business effect. | acceptance review; migrations cited | an owner decision before N10 closure |
| **M-2** | Medium | `service_role` keeps INSERT on `public.audit_logs` (the same grant; `20261216002200_data_integrity_guards.sql` revokes only UPDATE, DELETE and TRUNCATE), so it can create misleading or forged `admin.privileged_call` rows. | acceptance review; migrations cited | before the audit trail is relied on for X-D5 or two-person controls |
| **M-3** | Medium | `service_role` keeps EXECUTE on `app.is_platform_admin(uuid)` (`supabase/migrations/20261215000200_tenancy.sql:142`). The 3880 postconditions and tests check only the five operations and the `anon`/`authenticated` allow-list, so a future migration could add a service-role-callable function that takes a caller-supplied administrator id without any check failing. The grant is unchanged. | acceptance review; `20261219003880_platform_admin_identity.sql` postconditions | owner review before migration 3900 or any further privileged-function expansion |
| **L-1** | Low | The page gate `platformAdminDecision` (`lib/auth/admin.ts:13`, called at `lib/auth/session.ts:72`) does not enforce factor pinning; the N10 tests show it allows sessions that the database refuses (`tests/integration/db/n10-identity.test.ts:332` and `:390`). There is no Admin Console route in scope. Not fixed. | acceptance review; files cited | before an Admin Console is introduced |

**Outside this acceptance** (status unchanged; none closed):

| Item | Classification |
|---|---|
| AV-4 hosted access to `auth.*` (read, `FOR SHARE`, REFERENCES) | Explicitly excluded; not authorised or run |
| Clock skew and the 15-minute freshness rule on the hosted project (OQ-6) | Implemented; verified locally only with a simulated age (SEC-F1); exact boundary and skew not tested |
| MFA recovery-code behaviour (specification §7 item 7) | Not verified |
| Supabase-owned schema audit (`graphql`, `storage`, `extensions`); the GraphQL route to the wrappers | Not done; not tested |
| RPC rate limiting | Not implemented (separate consideration) |
| Session timebox or inactivity limit on the hosted project | Documented only (`docs/security/hosted-auth-checklist.md:44`, owner decision) |
| Untested helper branches: `not_after` expiry; a session row at `aal1` behind an `aal2` JWT; audit-insert failure aborting the call (by construction) | Implemented but not verified |
| Full service-role security boundary (M-1, M-2) | Not accepted |
| Production readiness; Admin Console readiness | Not accepted |

**Documentation discrepancies identified by the review and not changed by C2** (recorded here, not resolved):
- `docs/security/security-model.md:63` states that `service_role` has no execution path. This holds only for the
  five operations; see M-1 and M-2. `docs/operations/jobs.md:68` (the service-role key cannot call these
  operations) and `docs/operations/admin-recovery.md:8` (no `service_role` path to registry changes) are accurate
  as written but must not be read as covering direct table DML (M-1) or audit INSERT (M-2).
- `docs/operations/admin-recovery.md:8` says every step leaves a record. Steps 3 (session
  invalidation), 4 (second-channel identity check) and 8 (review) leave no N10 record, and
  `pin_platform_admin_factor` does not check that sessions were revoked. Sessions not on the new factor are
  refused, which mitigates this.
- §7 of this report lists the service role "with the legacy JWT and with the `sb_secret` key" as tested. The
  recorded logs give counts only, so the `sb_secret` branch cannot be confirmed from the evidence.
