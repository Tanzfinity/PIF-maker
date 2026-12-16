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

- **D54 (new, provisional):** sweep cadence and batch size. At 50 a day a full pass over N
  documents takes N/50 days; on a hosted plan each run costs Storage egress and function time.
- **N9:** rate-limit rows are still not purged. This moves to Stage 6 (retention pruning) because
  it deletes rows and needs the retention decision.
- **Export archives** are not re-hashed by the sweep (rebuilt from originals, D38).
- **Admin surfacing:** sweep failures and orphans appear in the audit log and the job result only,
  until the Admin Console exists (A9, N10).
- **Hosted verification:** none. All results are local (D16).

## 7. Deviations

- The PERF-L1 count is 62, not 46: more tables exist now than when the assessment was written.
- SEC-L5 is role-wide rather than schema-only, for the PostgreSQL reason given in §2.3.
- The truncation guard also covers `payments` and `stripe_events` (payment evidence), beyond the
  plan's "ledger, audit, history and versions".
