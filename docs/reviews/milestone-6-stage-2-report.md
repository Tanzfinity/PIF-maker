# Milestone 6 — Stage 2: data integrity and database security

**Date:** 2026-12-16 · **Authorised by:** "Stage 1 Closure Decisions and Authorisation" (after N1 and
N2 passed CI: run 49683913257 on `08a476c`). **Scope:** SEC-L3, SEC-L4, SEC-L5, RLS regression and
fuzz testing, integrity monitoring and verification, foreign-key indexing and database integrity.

Implemented in three sub-stages, each verified before the next. Nothing was deployed. The hosted
project, SMTP, CAPTCHA, CSP enforcement, AI, final generation (D37), live payments, pricing, credit
and regulatory rules are unchanged. No customer data was deleted; the sweep deletes nothing.

## 1. Findings before the changes (local database inventory)

| Finding | Evidence | Result |
|---|---|---|
| SEC-L3 | `service_role` held TRUNCATE on all 37 tables and UPDATE/DELETE on `audit_logs` and `change_history`; only `BEFORE UPDATE` guards existed there | Confirmed |
| SEC-L4 | `app.keep_one_owner` (deferred constraint trigger) checked without a lock | **Confirmed as real**, not only suspected: with the old function, two sessions demoting (or removing) each other both committed and left an organisation with **no owner** |
| SEC-L5 | No default ACL for schema `app`; 11 `app` functions executable by PUBLIC (trigger functions and helpers; none exposed data, but the default was unsafe) | Confirmed |
| PERF-L1 | 62 foreign keys without a supporting index (the assessment counted 46; tables added since) | Confirmed |
| REC-M5 | No integrity sweep existed although documents described one | Confirmed |
| RLS | All 37 tables have RLS; no unintended access found by the new matrix (§3) | No issue |

**Material architectural changes:** none were needed, so nothing was paused for approval. There
are no new tables, services or paid components; the sweep is one more job kind on the existing
Postgres queue. One change is broader than its finding and is flagged here: the default-privilege
fix is **role-wide** (§2.3).

## 2. Sub-stage 2A — guards (migration 2200)

1. **SEC-L3.** `BEFORE TRUNCATE` statement triggers on `audit_logs`, `change_history`,
   `credit_transactions`, `pif_versions`, `payments` and `stripe_events` refuse even the table
   owner. TRUNCATE is revoked from `anon`, `authenticated` and `service_role` on every table and
   from their default privileges. UPDATE and DELETE are revoked from the API roles on audit,
   history and ledger, and DELETE on versions. Retention, once D18 is decided, will need a
   dedicated function.
2. **SEC-L4.** `keep_one_owner` takes `FOR NO KEY UPDATE` on the organisation row before checking
   (it does not block inserts that merely reference the organisation).
3. **SEC-L5.** PostgreSQL only lets a schema-level default **add** privileges, so a revoke scoped
   to `app` had no effect (the first attempt; the test caught it). The fix is
   `alter default privileges for role postgres revoke execute on functions from public`, which
   covers new functions in **every** schema. Existing functions keep their grants. Every migration
   already grants explicitly, and the full suite passes on a fresh reset. The PUBLIC grant was also
   removed from the 11 existing `app` functions.
4. **PERF-L1.** One index per unindexed foreign key (62), generated from the catalogue; a test keeps
   it at zero.

## 3. Sub-stage 2B — permission matrix (RLS regression and fuzzing)

`rls.test.ts` probes every table with anonymous, an outsider, viewer, editor, admin and owner,
covering SELECT, INSERT, UPDATE and DELETE. Each probe runs in a transaction that is rolled back:

- INSERT copies one of the organisation's rows, so validation triggers that run before RLS are
  satisfied.
- UPDATE is tried on every column the role may update, moving the revision on as the
  application does.

The observed matrix equals the intended design:

- **Anonymous users:** nothing.
- **Outsiders:** only the public reference tables.
- **Viewers:** read only, without audit logs, payments, checkout sessions, data requests or invitations.
- **Editors:** product data.
- **Admins and owners:** additionally organisation settings and members.
- **Nobody:** can write balances, the ledger, versions or payments.

The matrix is frozen in the test. A mutation check (a temporary over-broad policy on `audit_logs`)
failed the test as expected and was removed.

## 4. Sub-stage 2C — integrity monitoring (migration 2300) and reconciliation

- **Integrity sweep** (`lib/documents/integrity.ts`, job `integrity_sweep`, queued once per UTC day
  by the cron tick):
  - It re-hashes the least recently verified available documents.
  - A mismatch or a missing object marks the document `integrity_failed` and raises an audit alert.
  - A Storage read error is counted and retried later.
  - It writes one `integrity.sweep_completed` audit row (counts only).
- **Orphan report:** counts unreferenced original, generated and export objects, plus quarantine
  objects older than 24 hours by record state (abandoned uploads, N5). It gives a short sample of
  id-only paths and **deletes nothing**.
- **Reconciliation test** after a concurrent workload: 4 organisations, concurrent and duplicated
  purchases, sequential and parallel generations that succeed or die. All of the following agree:
  - balances and the ledger;
  - reservations and settlement entries;
  - the purchased-credit chain;
  - generation outputs.

## 5. Tests (executed locally on a freshly reset database)

| Check | Result |
|---|---|
| Lint, Prettier, TypeScript | pass |
| Unit | 293 passed (24 files) |
| Database, storage and PDF | 301 passed (25 files) |
| Production build | pass |
| E2E | 26 passed |
| `npm audit --audit-level=high` | 0 vulnerabilities |

New: `integrity-guards.test.ts` (10), the permission-matrix test in `rls.test.ts` (1),
`reconciliation.test.ts` (6) and `integrity-sweep.test.ts` (7).

**CI:**

- Run 49687279420 on `da2eb74` **failed** in one e2e test: it removed the current-password field
  before React hydrated the page, so the field came back and the browser blocked the submit. The
  server-side check was not involved.
- After the test fix (`8fd4c26`, wait for hydration), run 49688317028 **passed** every step:
  audit, lint, unit, 301 database, storage and PDF tests, build, and 26 e2e tests.

## 6. Unresolved and carried forward

| Item | State | Where it goes |
|---|---|---|
| D54 sweep batch and cadence | Provisional 50/day, implemented as §8; **hosted performance and cost unverified** | Measure on a hosted (non-production) environment before raising the limit |
| N9 rate-limit rows never purged | Unchanged; pruning deletes rows and needs the retention decision | Stage 6 (retention pruning, PERF-L4) |
| Sweep failures and orphan findings visible to administrators | Audit log (`document.integrity_failed`, `integrity.sweep_completed`) and job result only | Platform Admin Console (mandatory pre-launch; A9, N10) |
| Orphaned or abandoned customer objects | Reported only; **no automatic deletion** of orphaned, abandoned or quarantined customer documents | Needs an explicit retention and clean-up policy approved by the owner (N5) |
| Integrity failures on documents | Marked `integrity_failed` and alerted; never repaired, restored or deleted automatically | A person decides (Admin Console procedure) |
| Archive download check memory | Each download reads the whole archive into the function's memory (as PIF downloads already did); bounded by the export size limits | Measure with D36 on the hosted runtime |
| Hosted verification | None: all results are local (D16) | Hosted testing, when authorised |
| N3, N4, N5, N7, N8, N10 | Unchanged; assigned in the register (N7 is in the Stage 3 proposal, item 3.8) | As assigned |

## 7. Deviations

- The PERF-L1 count is 62, not 46: more tables exist now than when the assessment was written.
- SEC-L5 is role-wide rather than schema-only, for the PostgreSQL reason given in §2.3.
- The truncation guard also covers `payments` and `stripe_events` (payment evidence), beyond the
  plan's "ledger, audit, history and versions".

## 8. Stage 2 follow-up (after the owner's acceptance in principle, 2026-12-16)

Authorised by "Stage 2 Acceptance and Stage 3 Preparation": D54 as a provisional decision and a
focused export-archive integrity improvement. No change to the PIF export structure, pricing,
credits, billing, regulatory rules or profiles; D37, AI and live payments stay off.

### 8.1 D54: integrity sweep configuration (migration `20261216002400_integrity_sweep_priority.sql`)

| Setting | Value |
|---|---|
| Cadence | Once per UTC day (`integrity_sweep:YYYY-MM-DD` idempotency key, queued by the cron tick) |
| Batch | `INTEGRITY_SWEEP_BATCH`, default **50**, range 1–500 (`lib/config.ts`, `.env.example`) |
| Scope | **Global**: one batch across all organisations per run, not per organisation |
| Tier 1: flagged | Documents already `integrity_failed`: re-hashed and **reported only** (`flagged_checked`, `flagged_still_failing`, `flagged_now_matching`). Status, timestamps and objects are left exactly as they are; no repeated alert |
| Tier 2: recent | Available documents uploaded in the last 7 days and not re-verified since the upload check, or whose record changed after their last verification in that window |
| Tier 3: rotation | All other available documents, least recently verified first |
| Fairness | Tiers 1 and 2 together take at most half the batch (rounded up); the rotation keeps the rest, so a burst of uploads or persistent failures cannot stop full coverage |
| Recorded per run | `duration_ms`, `batch_limit`, documents checked (total and per tier), `bytes_checked`, new failures, missing, unreadable, `stopped_at_deadline`, orphan and stale-quarantine counts, and storage usage per bucket (objects and bytes) plus available and failed document counts; in the job result and in one `integrity.sweep_completed` audit row |
| Deletion or modification | None. The sweep never deletes, repairs or rewrites a stored object or a customer document |

**Global versus per organisation.** The 50-document limit is global. Documents are taken in order of
last verification across all organisations, so each organisation's share of a run is proportional to
how many of its documents are due, not fixed. Effects:

- Every document is re-verified roughly every `ceil(available documents / rotation share)` days. With
  50 per run and the rotation's guaranteed 25, that is between N/50 and N/25 days for N documents (for
  example, 10,000 documents: 200 to 400 days).
- A large organisation takes most of each batch in proportion to its size; a small organisation is
  not starved, because ordering is by last verification, not by organisation.
- A large organisation's upload burst can fill the recent tier (at most half the batch); the rest of
  the batch keeps rotating through everyone.
- Raising the batch, or running per organisation, increases Storage egress and function time; both are
  unmeasured on the hosted plan. The limit stays at 50 until they are measured.

### 8.2 Export archive integrity (`lib/storage/archive.ts`)

One check for every ZIP given to a customer, run **after it is built, before it is stored**, and
again **on the stored bytes before any download link** is issued:

| Check | PIF export package | GDPR data export |
|---|---|---|
| Archive unpacks; no duplicate entry names; no absolute, `..` or backslash paths | yes | yes |
| Every manifest file present with its size and SHA-256 | yes | yes |
| No unexpected file (entry set = manifest files + control files) | yes (`manifest.json`, `SHA256SUMS`) | yes (`manifest.json`, `README.txt`) |
| SHA256SUMS lists exactly every other entry with matching hashes | yes | — (format has none) |
| Originals carry exactly the expected SHA-256, none missing or added | yes: the PIF PDF and every original against the version snapshot, and the snapshot against each document's current record (download) | yes: against each document's record (build and download) |
| Whole archive matches its recorded SHA-256 (download) | yes (existing) | yes (new) |

A failure stops the build (`PACKAGE_INVALID` / `INTEGRITY_FAILED`, permanent, nothing stored) or
refuses the download (`INTEGRITY_FAILED`, no link issued). The archive and the originals are never
changed. The package layout is unchanged (`pif-package-v1`).

### 8.3 Tests added (executed locally on a freshly reset database)

- `tests/unit/archive-integrity.test.ts` (12): accepted package; unexpected file; missing file;
  changed file; a forged original with a consistently rewritten manifest and SHA256SUMS (caught only by
  the expected hashes); missing or extra expected originals; incomplete SHA256SUMS; missing or
  malformed manifest; unsafe path; truncated archive; duplicate entry names; the data-export layout.
- `tests/integration/pdf/pipeline.test.ts`: the stored package passes the download check; an extra
  file or a changed CPSR is refused.
- `tests/integration/storage/storage.test.ts`: data export download check (good, wrong hash, no hash,
  stored archive with an unlisted file, changed original).
- `tests/integration/storage/integrity-sweep.test.ts` (10, was 7): flagged documents re-checked and
  reported without any change or new alert; tier order and the half-batch cap; metrics in the result
  and the audit row; malformed metrics refused; deadline stop; function privileges updated for the
  new signatures.

### 8.4 Results and references

| Check (local, freshly reset database) | Result |
|---|---|
| Lint, Prettier, TypeScript | pass |
| Unit | 305 passed (25 files) |
| Database, storage and PDF | 304 passed |
| Production build | pass |
| E2E | 26 passed (includes a real package download through the new check) |
| `npm audit --audit-level=high` | 0 vulnerabilities |

**Commits (all of Stage 2):** `da2eb74` (2A–2C), `8fd4c26` (e2e hydration fix), `0dba91b` (report),
`bf1af61` (D54, archive integrity, Stage 3 proposal), plus this report update.

**CI:** 49687279420 failed (e2e race, §5); 49688317028 and 49689275537 passed; **49693578348 passed**
on `bf1af61` (audit, lint, unit, database/storage/PDF, build, e2e).

**Migrations:** `20261216002200_data_integrity_guards.sql`, `20261216002300_integrity_sweep.sql`,
`20261216002400_integrity_sweep_priority.sql`. All apply cleanly with `supabase db reset`.
