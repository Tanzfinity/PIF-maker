# N10-1 — Platform administrator identity: implementation specification (amended for step 0)

**Status:** implementation specification for N10-1, amended with step 0 findings S0-1 to S0-9 (owner authorisation of 20 December 2026). This specification is not an acceptance of N10. N10 stays unresolved until the owner accepts the implementation.

**Inputs:**
- the gate review package (deliverables A–G), of which deliverable E is the base of this document;
- the step 0 verification report, run on a reconstructed disposable baseline at `62fe3b0`;
- owner decisions OQ-1 to OQ-7;
- migration allocation `20261219003880`. 3870 is reserved for F-14 and 3900 for OD-2b; neither is authorised by this work.

The gate package and the step 0 report were working documents held outside the repository. Their conclusions that matter here are restated below.

**Evidence boundary.** Step 0 evidence comes from a reconstructed disposable stack: PostgreSQL 17.12, GoTrue v2.199.0 and PostgREST v16.7, with image IDs identical to the existing local stack. It is not evidence about the existing local database or the hosted project. **AV-4** (hosted read and lock access to `auth.*`) is unverified and not authorised. Supabase-owned schemas (`graphql`, `storage`, `extensions`) were **not** audited function by function.

## 1. Approved decisions (unchanged)

| ID | Decision |
|---|---|
| OQ-1 | Option A+. `authenticated` wrappers with no `p_admin`. The administrator's identity comes from live server-side Auth state. Business bodies are preserved as `_impl` |
| OQ-2 | TOTP factor pinning; the eight-step owner-controlled recovery and re-pinning procedure (§8). The owner verifies identity through a second trusted channel |
| OQ-3 | Only the database owner writes `platform_admins`; `service_role` keeps SELECT for `lib/auth/admin.ts` and `billing_email_recipients` |
| OQ-4 | Guarded rollback for development and pre-production only. Never restore the old `p_admin` signatures or a service-role execution path |
| OQ-5 | Option C: a new instrument measuring the `_impl` and the wrapper. Its thresholds need owner approval **before** any measurement. Historical D-R3-4 instruments are unchanged |
| OQ-6 | `admin_adjust_credits` requires TOTP verified within 15 minutes, from `auth.mfa_amr_claims`. **Fail closed** if the source is unavailable. Hosted availability is unverified |
| OQ-7 | `admin.privileged_call` audit event in the same transaction; SHA-256 for session and factor references; no raw secrets, tokens, TOTP codes or raw session or factor identifiers |

## 2. Objects

### 2.1 Wrappers (`public`)

All five wrappers are SECURITY DEFINER, `search_path = ''`, owned by `postgres`.

| Wrapper | Returns | Calls |
|---|---|---|
| `admin_adjust_credits(p_org uuid, p_quantity integer, p_reason text, p_key text)` | `jsonb` | `app.admin_adjust_credits_impl` |
| `cancel_job(p_job_id uuid, p_reason text)` | `boolean` | `app.cancel_job_impl` |
| `requeue_job(p_job_id uuid, p_reason text)` | `boolean` | `app.requeue_job_gate_impl` → `app.requeue_job_impl` (unchanged) |
| `resolve_subscription_change(p_change uuid, p_outcome text, p_note text)` | `jsonb` | `app.resolve_subscription_change_impl` |
| `resolve_stalled_plan_change(p_request uuid, p_note text)` | `jsonb` | `app.resolve_stalled_plan_change_impl` |

Each wrapper does three things, in order:
1. `v_admin := app.require_platform_admin_session(<'15 minutes' for admin_adjust_credits, otherwise null>)`;
2. `perform app.record_privileged_call(v_admin, '<fn>', <org or null>, <target>)`;
3. returns the `_impl` result, called with `v_admin` in the old `p_admin` position.

### 2.2 Preserved implementations (`app`)

The existing `public` functions are moved with `ALTER FUNCTION … SET SCHEMA app` and `RENAME TO …_impl`, so their bodies are **unchanged byte for byte**:
- `public.admin_adjust_credits(uuid,uuid,integer,text,text)` → `app.admin_adjust_credits_impl`;
- `public.cancel_job(uuid,uuid,text)` → `app.cancel_job_impl`;
- `public.requeue_job(uuid,uuid,text)` (the generation-gate wrapper) → `app.requeue_job_gate_impl`. It still calls the existing, unchanged `app.requeue_job_impl`;
- `public.resolve_subscription_change(uuid,uuid,text,text)` → `app.resolve_subscription_change_impl`;
- `public.resolve_stalled_plan_change(uuid,uuid,text)` → `app.resolve_stalled_plan_change_impl`.

They keep their internal `app.is_platform_admin(p_admin)` check, which is now fed the verified id: an extra layer, unchanged. Transactions, locks, idempotency keys, business audit rows, error codes and messages are unchanged.

### 2.3 Security helper

`app.require_platform_admin_session(p_fresh_mfa interval default null) returns uuid`. SECURITY DEFINER, `search_path = ''`, executable by no API role. It refuses with `42501 FORBIDDEN: platform admin required` unless every step passes, in this order:

1. `current_setting('role', true) = 'authenticated'` **and** `auth.jwt()->>'role' = 'authenticated'`. These are role and claim checks; `current_user` is never used (S0-8).
2. `auth.uid()` is not null; `auth.jwt()->>'session_id'` is a valid uuid (`pg_input_is_valid`); `auth.jwt()->>'aal' = 'aal2'`. **The JWT `aal` is a preliminary check only** (S0-2).
3. Read the pinned factor from `platform_admins` without a lock; a missing row or a null pin refuses.
4. **Lock the factor:** `auth.mfa_factors` row = the pin, same user, `factor_type = 'totp'`, `status = 'verified'`, **`FOR SHARE`**. A missing row refuses.
5. **Lock the registry:** `platform_admins` row for `auth.uid()` **`FOR SHARE`**. The pin must still equal the value read in step 3; otherwise refuse.

   Steps 3–5 put the factor lock **before** the registry lock, the same order in which GoTrue's factor deletion cascades (`mfa_factors` delete → `platform_admins` set null). This avoids a lock-order inversion with GoTrue (S0-4).
6. **Live session (authoritative, S0-2).** An `auth.sessions` row with `id` = the JWT `session_id`, `user_id = auth.uid()`, `aal = 'aal2'`, `factor_id` = the pin (S0-9: GoTrue records the factor verified most recently in the session) and `not_after` null or in the future. A missing, downgraded or mismatched row refuses. A stale JWT `aal2` never overrides it.
7. **Fresh MFA (OQ-6), only when `p_fresh_mfa` is given.** The `auth.mfa_amr_claims` row for this session with `authentication_method = 'totp'` must have `updated_at >= now() - p_fresh_mfa`. A missing row refuses. The check uses `now()`, not `app.now()`, which has a test clock override.

Reason codes go to the server log as `RAISE LOG 'N10_DENY:<code>'`, with no identifiers; the caller always sees the same message.

### 2.4 Audit (OQ-7)

`app.record_privileged_call(p_admin uuid, p_fn text, p_org uuid, p_target jsonb)` inserts one `audit_logs` row:
- `actor_type 'admin'`, `action 'admin.privileged_call'`, `target_table 'function'`, `target_id` = function name;
- metadata `{fn, aal:'aal2', session_sha256, factor_sha256, path:'n10', target}`, where `target` holds the business identifiers already present in business audit rows (job, change, request or organisation id).

The hashes are unsalted SHA-256 hex of the uuid text. The row is written in the same transaction, before the `_impl` call, so a failed or rolled-back call leaves no row. No token, TOTP code, secret or raw session or factor id is stored.

### 2.5 Registry hardening (OQ-3)

- `platform_admins` gains:
  - `totp_factor_id uuid references auth.mfa_factors(id) on delete set null`;
  - `pinned_at timestamptz`;
  - the check `(totp_factor_id is null) = (pinned_at is null)`.
- `BEFORE INSERT OR UPDATE` trigger:
  - a non-null pin must be a verified TOTP factor of the same user;
  - `pinned_at` is set when the pin changes and cleared when it becomes null, including the null set by the foreign key's `ON DELETE SET NULL`.
- `AFTER INSERT OR UPDATE OR DELETE` trigger writes history.
- Privileges: `revoke all … from service_role, anon, authenticated`, then `grant select … to service_role`.
- RLS stays enabled with no policies.

### 2.6 Append-only history

`public.platform_admin_changes`:
- columns: `id` identity, `user_id`, `event` (`granted`, `revoked`, `pinned`, `unpinned`, `factor_deleted`), `old_factor_sha256`, `new_factor_sha256`, `reason`, `db_user` (`session_user`), `occurred_at` (`now()`);
- written only by the trigger in §2.5;
- `BEFORE UPDATE OR DELETE` → `app.reject_mutation`; `BEFORE TRUNCATE` → `app.reject_truncate`;
- RLS enabled, no policies;
- **`revoke all` from `service_role`, `anon`, `authenticated` and `public`** (S0-1).

Changes made by a referential action are told apart by the data, not by trigger depth: when the pin is cleared and the old factor row no longer exists in `auth.mfa_factors`, the event is `factor_deleted`; when a registry row is deleted and its `auth.users` row no longer exists, the event is `revoked` with reason `auth user deleted`. (Implementation finding: the referential action's `AFTER` trigger fires at depth 1, so the `pg_trigger_depth() > 1` test first written recorded a GoTrue factor deletion as `unpinned`; caught by SEC-P3 and corrected.)

### 2.7 Owner-only functions

No grant to any API role.
- `app.grant_platform_admin(p_user uuid, p_reason text, p_granted_by uuid default null)`
- `app.revoke_platform_admin(p_user uuid, p_reason text)`
- `app.pin_platform_admin_factor(p_user uuid, p_factor uuid, p_reason text)`. It refuses if the user is already pinned (suspend first) and, after any `unpinned` or `factor_deleted` event, refuses a factor created before the latest such event (§8 step 6).
- `app.unpin_platform_admin_factor(p_user uuid, p_reason text)`

Each needs a reason of 3–500 characters, carried to the trigger in the transaction-local setting `pif.platform_admin_reason`.

## 3. S0 amendments and how this specification meets them

| Finding | Requirement | Where met |
|---|---|---|
| **S0-1** | Supabase default privileges give `service_role` EXECUTE on new `public` functions and broad rights on new `public` tables; `revoke … from public` does not remove them | The migration revokes EXECUTE **explicitly from `service_role`, `anon`, `authenticated` and `public`** on the helper, the audit function, the owner functions, the trigger functions and all five `_impl`. On the wrappers it revokes from `public`, `anon` and `service_role`, then grants EXECUTE **to `authenticated` only**. `revoke all on platform_admin_changes from public, anon, authenticated, service_role`. A post-condition block at the end of the migration checks **effective** privileges (`has_function_privilege`, `has_table_privilege`, ACL `PUBLIC` entries), so a wrong grant aborts the migration. Tests repeat the checks after migration (§6, SEC-ACL) |
| **S0-2** | The JWT `aal` survives factor deletion and global sign-out | Helper step 6 decides. Tests: factor deletion and global sign-out with the old access token still accepted by PostgREST must be refused (SEC-I5, SEC-I8) |
| **S0-3** | Factor deletion does not invalidate sessions verified with another factor | §8 keeps step 3 (session invalidation). Test SEC-P3b: a session verified with a second, unpinned factor is refused, and stays refused after the pinned factor is deleted |
| **S0-4** | GoTrue waits on a factor-row lock; past 10 s its request fails | Helper steps 3–5: factor first, then registry, both `FOR SHARE`, never `FOR KEY SHARE`. Privileged calls are bounded by PostgREST's 8 s limits (S0-5), so GoTrue waits less than 10 s. Tests SEC-L1 to SEC-L3 and SEC-P4 |
| **S0-5** | PostgREST runs requests with `statement_timeout 8s` (`authenticated`) and `lock_timeout 8s` (`authenticator`) | No `_impl` change. A lock not obtained within the limit raises `55P03` or `57014`; the whole transaction rolls back, leaving no audit row and no business change (fail safe). Test SEC-T1 holds the registry row longer than 8 s and calls the wrapper through PostgREST. Documented in the security model |
| **S0-6** | The wrappers are the first `public` RPCs callable by `authenticated` | Tests SEC-I1 to SEC-I4, SEC-D1 to SEC-D4 and SEC-M1 (malformed input). The static guard asserts that the five wrappers are the only `public` or `app` functions executable by `authenticated` besides the four existing `app` RLS helpers, and that no API-executable function sets `request.*` settings. **Rate limiting is not part of N10-1**; it is recorded as a separate consideration (§9) |
| **S0-7** | Both impersonation paths | SEC-P5a (password reset) and SEC-P5b (magic link) must be refused against the pin |
| **S0-8** | Role context | Helper step 1; no `current_user`. SEC-D1 and SEC-D2 |
| **S0-9** | The session `factor_id` is the factor verified most recently | Helper step 6 compares with the live session. SEC-P2: verifying with an unpinned second factor is refused |

## 4. Rollback (OQ-4)

`supabase/rollback/20261219003880_platform_admin_identity.down.sql`:

- **Guard.** It refuses if any factor is pinned, any `admin.privileged_call` audit row exists, or any `platform_admin_changes` row exists — unless the transaction sets `pif.n10_rollback_ack = 'development-discard'`. That setting is an explicit statement that this is a development or pre-production database whose N10 data may be discarded. After production use, the migration is forward-only.
- **Removes:** the five wrappers, the helper, the audit and owner functions, the triggers and trigger functions, `platform_admin_changes`, `totp_factor_id`, `pinned_at` and the check constraint.
- **Does not restore** the `p_admin` signatures in `public`, nor any `service_role` EXECUTE or registry write privilege. The five `_impl` stay in `app`, executable by the owner only.

So after this rollback the database is **not** identical to 3860: privileged operations are reachable only through owner SQL. This is the conservative reading of OQ-4.

**Re-applying 3880 after the rollback** is refused by the migration's precondition (`N10_PRECONDITION`), because the five `public` functions it moves no longer exist. In development, re-apply from a database reset.

**Older rollback.** `20261216002700_lock_order.down.sql` re-creates `public.cancel_job(uuid, uuid, text)`. Default privileges would give that function `service_role` EXECUTE: an old insecure path. A guard is added at its top. It refuses while any N10 object exists (`app.cancel_job_impl`, or the helper), unless the transaction sets `pif.allow_pre_n10_rollback = 'development'`. The 3700 and 3800 rollbacks only `drop` the old signatures, which no longer exist after 3880, so they fail without recreating anything; they are not changed.

Two existing database tests run the 2700 rollback inside a transaction that is then rolled back: `jobs/lock-order`, and `jobs/liveness` (which applies 2700 down as part of its chain). They set this acknowledgement inside their transaction.

## 5. Application and test call paths

- `lib/admin/rpc.ts`: typed functions taking a user-session `SupabaseClient`; a server caller passes `await userClient()`. They never use `serviceClient()`. `42501` maps to `AdminForbiddenError`; other errors pass through as `AdminRpcError`. The module has no Next.js or `server-only` import (like `lib/auth/admin.ts`), so tests drive it with a real signed-in session. There is no Admin Console UI and no application caller yet.
- Existing database tests that called the five functions through `svc()` with a caller-supplied administrator now call `app.<fn>_impl` as the database owner (`adminImpl()` in `tests/integration/db/helpers.ts`). Only the call path changes, not the business assertions.
- `jobs/lock-order`'s 2700 privilege test asserted the **old** `service_role` grants on `public.cancel_job(uuid,uuid,text)` and `public.requeue_job(uuid,uuid,text)`. Those signatures no longer exist in `public`, so it now asserts the post-3880 state.
- Migration-twin tests (`tests/migration`, `M7_MIGRATION`) build from fixed earlier states (`m7_base` at 3000 plus explicit files) and never apply 3880, so they are unchanged. The historical D-R3-4 instruments are unchanged (OQ-5).

## 6. Acceptance matrix

Security gates come first. Every row needs an executed result.

| ID | Test |
|---|---|
| SEC-ACL1 | Effective privileges after migration, for every affected function and table, by role (`anon`, `authenticated`, `service_role`, `PUBLIC`) |
| SEC-ACL2 | Migration post-condition block present and passing; a deliberately wrong grant makes it fail (static test of the block) |
| SEC-I1 | Service role (legacy JWT and `sb_secret`) → each wrapper through PostgREST: denied |
| SEC-I2 | Anon → each wrapper: denied |
| SEC-I3 | Authenticated non-admin at `aal2` → `42501` |
| SEC-I4 | Admin at `aal1` → `42501` |
| SEC-I5 | Admin `aal2`, global sign-out, old token still accepted by PostgREST → `42501` |
| SEC-I6 | Old `p_admin` signature called through PostgREST → not found |
| SEC-I7 | Business audit actor = verified user |
| SEC-I8 | Pinned factor deleted through the Auth admin API, old `aal2` token → `42501` |
| SEC-P1 | Unpinned administrator at `aal2` → `42501` |
| SEC-P2 | Second, unpinned factor verified last in the session → `42501` |
| SEC-P3 | Pinned factor deleted → pin cleared by the foreign key, `factor_deleted` history row, `42501` |
| SEC-P3b | Session on the unpinned second factor, before and after deletion of the pinned factor → `42501` |
| SEC-P4 | Re-pin concurrency: an owner re-pin waits on the wrapper's `FOR SHARE` and commits after it; the next call uses the new pin. `FOR KEY SHARE` negative control: a non-key update is **not** blocked |
| SEC-P5a / SEC-P5b | Password-reset and magic-link impersonation reach `aal2` but are refused by the pin |
| SEC-P6 | `service_role` INSERT, UPDATE or DELETE on `platform_admins` through PostgREST → refused; SELECT allowed |
| SEC-P7 | History rows for grant, revoke, pin, unpin and factor deletion; UPDATE, DELETE and TRUNCATE on history rejected |
| SEC-P8 | Pin function refuses an unverified factor, another user's factor, a pre-suspension factor, or an already pinned user |
| SEC-P9 | §8 recovery end to end |
| SEC-D1 | Role context in nested definers: an authenticated caller passes the role check |
| SEC-D2 | A service-role definer chain into a wrapper (possible because of default privileges) → `42501` |
| SEC-D3 | No API role executes an `_impl`, the helper, or an owner, audit or trigger function |
| SEC-D4 | Static: no API-executable function in `public` or `app` sets `request.*`; the five wrappers are the only new `authenticated` RPCs |
| SEC-D5 | `search_path = ''` on every new function; SECURITY DEFINER on every new function except `app.sha256_hex` and `app.platform_admin_reason`, which are invoker functions executable by the owner only |
| SEC-D6 | The helper ignores `app.clock_override` (uses `now()`) |
| SEC-F1 | `admin_adjust_credits` refused when the TOTP amr is older than 15 minutes, accepted after a fresh verify. The other four are not subject to freshness |
| SEC-F2 | Freshness cannot be supplied by the caller (no parameter; forged claims insufficient) |
| SEC-M1 | Malformed or unauthorised input (null ids, wrong types, unknown ids) → no privileged effect; authorisation is checked before any business validation |
| SEC-L1 | `FOR SHARE` on the registry blocks a pin update (registry lock) |
| SEC-L2 | GoTrue factor deletion waits for a wrapper's factor lock and then succeeds |
| SEC-L3 | Concurrent GoTrue factor deletion and wrapper calls: no hang, every call ends in success or `42501`, consistent final state |
| SEC-T1 | Registry row held longer than 8 s → the wrapper through PostgREST fails (timeout); no audit row, no business change |
| SEC-A1 | One `admin.privileged_call` row per successful call with the required fields |
| SEC-A2 | No raw session or factor id, token or TOTP code in the audit row, history row or server log entries written by N10 |
| SEC-A3 | A call that fails after the audit insert (business error) leaves no audit row |
| REG-1 | Unit and database regression suites pass; no test skipped or deleted |
| REG-2 | The five operations' business tests pass unchanged except for the call path |
| REG-3 | Rollback: the guard refuses with data; with the development acknowledgement it applies and leaves no `p_admin` `public` signature and no `service_role` execution path; the 2700 rollback guard refuses without its acknowledgement |
| PERF-1 | The OQ-5 instrument is written and frozen (protocol revision 2; thresholds approved in principle); **measurement waits for owner approval of the exact protocol hash** |
| DOC-1 | Security model, schema, hosted checklist and recovery runbook updated; the register's N10 status unchanged until owner acceptance |

## 7. Implementation ambiguities and how they are handled

Each item is flagged for the owner; none changes an approved decision.

1. **Rollback end state (OQ-4).** Read strictly: the rollback does not restore the `p_admin` signatures at all, even owner-only (§4). The result is not identical to 3860.
2. **Development acknowledgement settings** (`pif.n10_rollback_ack`, `pif.allow_pre_n10_rollback`). Footgun guards for the database owner, not a security boundary: only the owner can run DDL.
3. **Guard on the 2700 rollback.** This changes an existing rollback file, following the U-2 and O1-D5 precedent, so that it cannot re-create an insecure entry point.
4. **`granted_by`** stays nullable. The database owner is not an Auth user; the history records `session_user` and the reason. The gate package proposed requiring it, but the owner credential has no user id.
5. **Lock order.** The factor row is locked before the registry row, a refinement of the gate package's order (registry → factor), to match GoTrue's cascade order. Both are still `FOR SHARE`.
6. **Audit organisation.** `organisation_id` is set for `admin_adjust_credits` and null for the other four, which avoids an extra read before the business locks. Business identifiers go in `metadata.target`.
7. **MFA recovery codes.** GoTrue v2.199.0 has an `auth.mfa_recovery_code_sets` table. Recovery-code sign-in was not tested in step 0. The helper requires the session's `factor_id` to equal the pinned verified TOTP factor and, for credit adjustments, a fresh `totp` amr. Whether a recovery-code session could satisfy the non-fresh check is **untested** (residual risk).
8. **Existing administrators** are unpinned after migration, so all privileged calls fail closed until the owner pins a factor (§8 step 6). This is intended.

## 8. Owner-controlled recovery and re-pinning (OQ-2)

Every step leaves a history or audit record.

1. **Suspend:** `app.unpin_platform_admin_factor(user, reason)`. Every call fails closed at once.
2. **Revoke the old factor:** delete it through the Auth admin API or as the owner. If it was still pinned, the foreign key records `factor_deleted`.
3. **Invalidate sessions:** delete the user's `auth.sessions` rows, or sign out globally. Required even after step 2: sessions verified with another factor stay `aal2` (S0-3).
4. **Verify identity independently,** through the owner's second trusted channel. Recorded by reference only; never in the database.
5. **Enrol and verify** a new TOTP factor as the administrator (genuine `aal2`).
6. **Re-pin:** `app.pin_platform_admin_factor(user, factor, reason)`. The factor must be verified, TOTP, belong to the user, and be created after the latest suspension.
7. **Confirm** with one privileged call (`admin.privileged_call`).
8. **Review:** the owner compares pins against `auth.mfa_factors` periodically; this changes nothing.

There is no self-service path and no `service_role` path: every step that changes the registry needs the database owner credential.

## 9. Separate considerations (not in N10-1)

- Rate limiting of the new `authenticated` RPCs: not an approved design change; recorded only.
- AV-4: hosted read and lock (UPDATE) access to `auth.sessions`, `auth.mfa_factors` and `auth.mfa_amr_claims`, and REFERENCES on `auth.mfa_factors` for the foreign key. If AV-4 is negative, the hosted migration would fail, or the helper would fail closed. **Hosted use is blocked until AV-4 is authorised and run.**
- Hosted clock skew between GoTrue and the database for OQ-6.
- Supabase-owned schemas not audited function by function.
