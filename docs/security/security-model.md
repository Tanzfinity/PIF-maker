# Security model

Status: **approved direction** (ADR 0002, ADR 0003, 2026-12-15). AI-specific data handling is in
[`ai-data-processing.md`](ai-data-processing.md).

## 1. Organisations and roles

All data, credits and subscriptions belong to an **organisation**. Signup creates one with the
user as `owner`. The full role model exists in the database from Milestone 1.
Members and invitations are managed in `/dashboard/members`.

**Memberships (Milestone 6 Stage 1, SEC-H1).** Customers cannot insert memberships: the INSERT
policy is dropped and the privilege revoked (migration 2100). A membership is created only by the
sign-up trigger or by `accept_invitation` (reached through `join_organisation`, below). Membership ids and `created_at` are set
by the server (trigger), and identity columns cannot be changed later.

**Invitations.** `create_invitation` (admins, never the owner role) stores only the SHA-256 of a
256-bit random token (`lib/auth/invitations.ts`). Customers cannot read token hashes. Acceptance
(`/dashboard/invitations/accept`, a POST) requires the signed-in user's **confirmed** e-mail
address to match the invitation, an unexpired, unrevoked, unused invitation, and is single use,
row-locked and audited. A new invitation for the same address revokes earlier open ones.

**Invitations from the session (D79, migration 3970).** The application creates, withdraws and accepts
invitations with the signed-in user's own client, through `invite_member`, `withdraw_invitation` and
`join_organisation`. They are executable by `authenticated` only, take no actor argument and use
`auth.uid()`; the migration 2100 functions behind them stay closed to customers.

- Owners invite viewers, editors and administrators; administrators invite viewers and editors. Nobody
  invites an owner. Changing a role follows the same rule from migration 3975 (`members_update`): an
  administrator can make someone a viewer or editor, and only an owner can make someone an administrator.
  Without 3975 the database still lets an administrator do it; the application refuses.
- Administrators and owners withdraw any open invitation of their organisation.
- At most 20 new invitations an hour for each organisation. Refused calls are not counted, and there is
  no limit on accepting: the token has 256 bits.
- Two invitations created at the same moment for one address leave one open (N8).
- `invitation_state` tells the accept page what a link would do. It is read-only and names the
  organisation and role only to the invited, confirmed account.
- The link is shown once to the inviter, who sends it. PIF Studio sends no e-mail and stores only the hash.
- An open invitation stays valid when its creator leaves or loses their role, until it is withdrawn or expires.
- The 2100 functions keep their `service_role` grant because database tests use them; application code must not.
- Without migration 3970 the Users page says that inviting people is not available yet.

Tests: `tests/integration/db/invitation-wrappers.test.ts`, `tests/unit/migration-3970-static.test.ts`.

**Team management (Batch 2).** `/dashboard/members` lists the members and open invitations of the
selected organisation. Admins change roles and remove members through server actions
(`app/(dashboard)/dashboard/_actions/members.ts`) on the RLS-scoped user client. Enforcement:

- policies `members_update` and `members_delete` (admins; only owners grant, change or remove the
  owner role);
- the column grant `update (role)`;
- the trigger `organisation_members_server_fields` (membership identity is IMMUTABLE);
- the deferred last-owner trigger (SEC-L4).

Users cannot change their own role or remove themselves. Member e-mail addresses are not shown;
invitee addresses are visible to admins through the existing `organisation_invitations` column
grant. The Batch 2 profile action (`app/(dashboard)/dashboard/_actions/account.ts`) updates
`full_name` only, through `profiles_update` on the user's own row; it does not change `locale` or
`marketing_opt_in`, although the existing column grant also allows those two columns. Tests:
`tests/integration/db/batch2-members-profile.test.ts`.

**Selected organisation (SEC-L9).** One rule everywhere (`lib/auth/selection.ts`,
`lib/pif/context.ts`): the only membership, or an explicit selection stored in an HttpOnly cookie
(`pif_org`) and re-checked against the user's memberships on every request. With several
memberships and no valid selection, pages send the user to `/dashboard/organisation` and actions
refuse with `ORGANISATION_SELECTION_REQUIRED`. Nothing picks the first membership. Accepting an
invitation pins the current selection first, so it never changes silently. The cookie is never a
credential. `getMemberships()` returns only the user's own rows (RLS also shows colleagues' rows;
the missing filter was fixed in Stage 1).

| Capability | viewer | editor | admin | owner |
|---|:-:|:-:|:-:|:-:|
| Read products, PIFs, documents, balances, history | ✓ | ✓ | ✓ | ✓ |
| Edit products and wizard, upload | | ✓ | ✓ | ✓ |
| Generate a PIF (spends a credit) | | ✓ | ✓ | ✓ |
| Buy credits, manage subscription, billing and tax details, business profile | | | ✓ | ✓ |
| Manage members and invitations | | | ✓ | ✓ (only owners manage owners and invite administrators) |
| Delete organisation, full export | | | | ✓ |

**Platform administrators** (`platform_admins`) are separate from customer roles:

- `requirePlatformAdmin()` requires a `platform_admins` row **and** an `aal2` session (a TOTP
  factor verified in this session; `lib/auth/admin.ts`). A password-only session is refused. Since
  Batch 1 (migration 3890, L-1) the decision is the database's `platform_admin_session_status()`:
  the live session must also use the administrator's **pinned** factor, as for the privileged
  operations. Tested against the local Auth server (`tests/integration/db/auth-security.test.ts`,
  `tests/integration/db/n10-session-status.test.ts`). There is no admin
  console yet (a later stage); TOTP enrolment is enabled in the local Auth configuration and must be
  enabled on the hosted project.
- The admin console (planned, not authorised) is to read through `authenticated` admin read
  functions that check the live admin session and audit every read, not through the service
  client (proposed in `docs/reviews/batch-2c-production-readiness-blueprint.md` §3A; D45 open).
  Every admin view of customer documents is to write an audit entry. Since Batch 1 the service
  client cannot write tables directly.
- Credit adjustments and job requeue or cancel require a reason and are audited.
- **N10-1 (migration 3880; accepted as part of the accepted Batch 2 baseline `0cbccae` and contained in the accepted Batch 2B baseline `fe51451` (owner confirmation, 2026-12-21); not applied to any hosted database).**
  The five privileged database operations (`admin_adjust_credits`, `cancel_job`, `requeue_job`,
  `resolve_subscription_change`, `resolve_stalled_plan_change`) take no administrator argument.
  They are `authenticated`-only wrappers that call `app.require_platform_admin_session()`, which
  derives the administrator from the verified JWT, requires a registry row with a **pinned** TOTP
  factor, and decides on the **live** `auth.sessions` row (`aal2`, the session's `factor_id` equal
  to the pin, not expired); the JWT `aal` is preliminary only (S0-2). `admin_adjust_credits` also
  needs a TOTP verification within 15 minutes (`auth.mfa_amr_claims`, OQ-6). The factor row and
  then the registry row are locked `FOR SHARE`. Each successful call writes one
  `admin.privileged_call` audit row in the same transaction, with SHA-256 hashes instead of raw
  session or factor ids (OQ-7). Business bodies are unchanged in `app.*_impl`, executable by the
  database owner only. `service_role` has no EXECUTE on the five operations or their bodies and may
  only read `platform_admins`; pins, grants and revocations are owner-only and recorded in the
  append-only `platform_admin_changes`. Default privileges are revoked explicitly from
  `service_role` and checked by effective privilege at the end of the migration (S0-1).
  *Correction (Batch 1):* an earlier version of this paragraph said `service_role` had "no
  execution path" to the five operations without qualification. That was true of EXECUTE only:
  until migration 3890 `service_role` still held direct INSERT, UPDATE and DELETE on most public
  tables (open finding M-1), could insert forged audit rows (M-2) and could execute
  `app.is_platform_admin` (M-3), and the application's page gate did not check the pinned factor
  (L-1).
- **Batch 1 (migration 3890; accepted as part of the accepted Batch 2 baseline `0cbccae` and
  contained in the accepted Batch 2B baseline `fe51451` (owner confirmation, 2026-12-21); verified
  locally and in CI only; not applied to any hosted database).** Least privilege for `service_role` and the page gate:
  - *M-1:* `service_role` loses INSERT, UPDATE and DELETE on every table and view in `public` and
    keeps SELECT (except `platform_admin_changes`, closed since 3880). The default privileges of
    `postgres` (schema `public` and global) no longer give these rights to later tables; the
    migration proves both with a probe table. Every legitimate server write already goes through a
    SECURITY DEFINER function owned by `postgres`. Not covered: default privileges of other roles
    (for example `supabase_admin`, which the migrations cannot change), sequence privileges, and
    REFERENCES, TRIGGER and MAINTAIN on tables (not revoked; listed for an owner decision).
    *Amendment, 2026-12-31 (migration 3925, `20261224003925_service_role_explicit_reads.sql`;
    owner approval of the design and implementation; proposed in PR 26; not accepted for hosted application,
    not applied to any hosted database):* `service_role` keeps SELECT on the public tables, with five
    exceptions: `platform_admin_changes` (closed since 3880), and `ai_suggestions`,
    `checkout_sessions`, `credit_grants` and `signup_credit_grants` (closed by 3925; reached only
    through SECURITY DEFINER functions). On `pif_exports` SELECT is granted explicitly and is its
    only right. Access must not depend on automatic platform grants: a migration that creates a
    table states its `service_role` rights. REFERENCES, TRIGGER and MAINTAIN are removed on the five
    tables of 3925 only; on the other 33 tables they remain, still listed for an owner decision.
  - *M-2:* direct audit and history inserts are refused to every API role (the general revoke), and
    a row-level `BEFORE DELETE` trigger (`audit_logs_no_delete`) refuses deletion of audit rows for
    every role, the owner included. Audit rows are written by `app.audit` and the change triggers.
  - *M-3:* `service_role` loses EXECUTE on `app.is_platform_admin(uuid)`. A regression guard in the
    postcondition fails the migration if any function in `public` or `app` that `anon`,
    `authenticated` or `service_role` can execute takes an argument named like an administrator id
    (`^p_(platform_)?admin(_id|_user|_user_id)?$`, case-insensitive) or calls `is_platform_admin(`.
    A static test (`tests/unit/migration-3890-static.test.ts`) lists every such definition in the
    migration files, so a new one fails until reviewed. *Limits:* detection is by argument name and
    body text. A renamed argument (for example `p_staff`), an indirect call through another
    function, or dynamic SQL (`execute format(...)`) is not detected; review of new privileged
    functions stays necessary. The guard runs only when a migration that contains it is applied.
  - *L-1:* `public.platform_admin_session_status()` (SECURITY DEFINER, VOLATILE because the helper
    takes `FOR SHARE` locks, no argument, `authenticated` only) runs
    `app.require_platform_admin_session()` and returns true or false; it writes no audit row.
    `lib/auth/admin.ts` uses it with the user's own session and no longer reads `platform_admins`
    through the service client. There is still no Admin Console.
  - Configuration: `graphql_public` is no longer exposed by the API; Auth e-mail `max_frequency` is
    60 s (local `supabase/config.jsonc`; hosted settings are separate and not changed).
  - Rollback: development only, behind `pif.allow_pre_3890_rollback = 'development'`; it restores
    the recorded pre-3890 privileges exactly and therefore re-opens M-1 to M-3. The 3880 rollback
    refuses while 3890 is applied.
  M-1, M-2, M-3 and L-1 are recorded as resolved only after the database tests pass in CI.
- **Timeouts (S0-5).** Through PostgREST a privileged call runs under `statement_timeout = 8s`
  (`authenticated`) and `lock_timeout = 8s` (`authenticator`). A lock not obtained in time raises
  `55P03` or `57014`; the transaction rolls back with no audit row and no business change. The
  `_impl` bodies are not changed to hide this; staff retry.
- Rate limiting of these RPCs and a function-by-function audit of Supabase-owned schemas
  (`graphql`, `storage`, `extensions`) are not part of N10-1 (separate considerations).
  Specification: `docs/reviews/n10-1-platform-admin-identity-specification.md`.

## 2. Defence layers

1. **RLS** on every customer table via `app.has_org_role` (the main IDOR defence).
2. **Server Actions** re-check the role with `requireOrgRole`.
3. **SQL functions** for credits, billing and jobs re-check membership and run in one transaction.
   `EXECUTE` is granted only to `service_role` (the platform-admin operations and the session
   check: `authenticated` only, N10-1 and Batch 1). Since Batch 1 these functions are the only way
   `service_role` can change data in `public`.
4. **Storage policies**: the first path segment must be a member organisation. All buckets are
   private. Downloads use **60-second signed URLs** issued after an RLS-checked lookup.

## 3. Threats and controls

| Threat | Control |
|---|---|
| Cross-tenant access (IDOR) | RLS, function checks, composite tenant foreign keys, server-only storage; isolation test over **every** organisation-scoped table (`tests/integration/db/rls.test.ts`) |
| Credit double-spend and replay | Per-organisation row lock, idempotency keys, partial unique indexes, concurrency tests |
| Forged payments or credits | Credits only from verified webhooks plus fetch-on-event. Credits derived from the price ID. Amount and currency checked. The success page grants nothing. |
| Webhook spoofing or replay | Signature on the raw body, timestamp tolerance, `stripe_events` dedupe |
| Forged job execution | `/api/jobs/run` and `/api/cron/tick` need an HMAC-signed request (internal secret; Vercel's `CRON_SECRET` for cron). Job IDs alone give no access. Handlers re-load all state from the DB. |
| Stale worker overwriting results | Lease tokens on `complete_job` / `fail_job` |
| Service-role key leak | `server-only` module, lint ban, never `NEXT_PUBLIC_*`, env scoped per environment. Since Batch 1 (3890) a leaked key cannot write public tables directly, forge or delete audit rows, or call the privileged operations; it can still read almost every public table (39 of 44 once migration 3925 is applied, 43 before; §1, M-1), call the server's SECURITY DEFINER functions (including the billing functions that record webhook outcomes and grant credits) and use the Auth admin API (key custody stays essential). A key rotation runbook is **not yet written** (pre-launch item). |
| Malicious uploads | Quarantine bucket, 25 MB cap, magic-byte MIME check, allow-list (PDF, PNG, JPEG, DOCX, XLSX, CSV), malware scan before promotion, page cap, downloads as `attachment` only |
| Prompt injection | Not reachable: no customer content is sent to a model. The disconnected pipeline keeps its safeguards and fixtures |
| Confidential formulations leaving the platform | AI processing of documents and formulation information is prohibited and refused in configuration, code and database, for every provider and environment (`ai-data-processing.md` §1). No content in logs |
| Tampering with original documents or evidence | Bytes and hash immutable (trigger), no customer storage access at all (no `storage.objects` policies) and the server never upserts (replacement = new object and row), re-hash on promotion, download and export, and a daily integrity sweep that re-hashes a rotating batch (§11), PDF signatures recorded and never re-saved |
| Unsupported safety or compliance claims in output | Structural schema controls plus a context-aware claim-assertion check (`regulatory-risks.md` §4) |
| XSS | React escaping, no raw HTML from users. Enforced CSP baseline (`frame-ancestors`, `base-uri`, `form-action`, `object-src`). Nonce CSP **report-only** (§7); not yet enforced. PDF templates escape everything; Chromium renders with JS disabled and network blocked. |
| SSRF via PDF rendering | Renderer loads only inline HTML and local assets; all network requests are blocked |
| CSRF | Server Action Origin check; other routes POST-only with Origin or signature checks; SameSite=Lax cookies |
| SQL injection | Query builder and parameterised RPCs only; `search_path = ''` in functions |
| Abuse and brute force | Supabase Auth limits; `consume_rate_limit` per account and per address on sign-in, registration and password reset, and on upload, checkout, preview, download, completeness refresh and export. CAPTCHA is prepared but **not active** (D12). |
| Account takeover | E-mail confirmation before sign-in, single-use expiring links, other sessions signed out after a password reset, HttpOnly/Secure/SameSite=Lax session cookies, `aal2` for platform admins. Leaked-password protection is a hosted Supabase setting (not available locally; to confirm before launch) |
| Information leakage | Generic errors with a correlation ID. Sentry with PII scrubbing and no document contents. |
| Data loss | Never-overwrite storage (implemented). Planned, not yet in place: Supabase PITR, weekly logical backup to separate EU storage, restore drill before launch (Milestone 6 recovery assessment) |

## 4. Rate limiting

A Postgres `rate_limit_buckets` table with an atomic `consume_rate_limit(key, window, max)`
(service role only; DB test `rate-limit.test.ts`, including concurrency). Callers:
`lib/security/rate-limit.ts` (authentication: per account, fixed; per address,
`RATE_LIMIT_AUTH_PER_IP`; e-mail addresses and IPs are hashed in keys) and
`lib/security/action-limits.ts` (downloads, completeness refreshes, PIF export packages and GDPR
data exports in **separate** buckets since D52; provisional maxima in `lib/config.ts`). The limiter
fails closed. Vercel Firewall is not configured (no deployment).

**Fixed windows.** Each bucket counts requests in a fixed window aligned to the epoch (for example
the clock hour). A burst at the end of one window and the start of the next can therefore pass up
to **twice** the maximum within a short time (e.g. 10 sign-in attempts at 10:14 and 10 more at
10:15 for a 15-minute window). The values are set with this in mind (D52); a sliding window or
token bucket is a possible later refinement and not needed for the current values.

## 5. Privacy and GDPR

- PIF Studio is the **controller** for account, billing and usage data, and a **processor** for
  the contents of customer documents. A DPA forms part of the Terms.
- Formulations are trade secrets. They, and all customer documents, are never processed by AI
  (`ai-data-processing.md` §1).
- Data subject rights: self-serve export (zip plus JSON), deletion-request flow
  (`schema.md` §10), and correction through the UI.
- Cookies: only strictly necessary cookies by default; analytics after consent.
- Records of processing, the sub-processor list and transfer impact assessments are maintained in
  `docs/compliance/` before launch.

## 6. Service locations and international data transfers

**Hosting in Frankfurt does not by itself make PIF Studio GDPR-compliant.** Compliance also
depends on lawful bases, DPAs, transfer mechanisms, retention, security and data subject rights.
Every row below must be verified against the vendor's **current** DPA and sub-processor list
before launch.

| Service | Data processed | Primary location (planned) | Transfer considerations |
|---|---|---|---|
| Supabase | All application data, files, auth | **Frankfurt, `eu-central-1`** (on AWS). Staging only: London, `eu-west-2`, invented data only (ADR 0002 Amendment 1 to §3) | Supabase's support staff and sub-processors may be outside the UK/EEA. DPA plus SCCs / UK IDTA or Addendum. |
| Vercel | Requests, rendered pages, function execution, logs | Functions **`fra1` (Frankfurt)**; CDN edge global | US company. Build infrastructure, logs and the dashboard may be outside the EU. DPA, SCCs / UK Addendum, DPF where certified. Keep document content out of logs. |
| Stripe | Payment, billing identity, tax IDs, addresses | Stripe UK/EU entity (to confirm for the account) | Processes in the US as well. Partly an independent controller for payment data. |
| AI provider | **None. No customer data** | — | Not a sub-processor: customer documents and formulation information are never sent (ADR 0003, Amendment 1 to §3). |
| Resend | Recipient email, email content | Choose an EU sending region if offered | US company. DPA, SCCs. Keep email content minimal (no document data). |
| Sentry | Error events | Choose the **EU data region** | PII scrubbing; no document contents |
| Malware scanning (D4) | Uploaded files | ClamAV in Vercel Sandbox, **`fra1` (Frankfurt)**; a temporary machine per file, no network | Same company as Vercel above; no separate provider. **Preview with invented files only**; production use needs the owner's approval |
| CAPTCHA provider | IP, browser signals | Provider-dependent | Consent and cookie analysis |
| GitHub | Source code only | US | No customer data permitted in the repo or issues |

## 7. Secrets

`.env.example` lists names only. Secrets live in Vercel env per environment. There is a rotation
runbook for the Stripe keys and webhook secret, Supabase keys, the job-runner HMAC
secret and `CRON_SECRET`. GitHub secret scanning, push protection and branch protection must be enabled and confirmed by the repository owner (open decision D19). What could and could not be verified is recorded in `repository-protection.md`.

## 8. AI (prohibited)

- ADR 0003, Amendment 1 to §3: no customer document or protected formulation information is
  processed by AI. The controls by layer are in `ai-data-processing.md` §1.
- The database half (migration 3910) holds for the service role too, so neither a leaked service key
  nor a coding mistake in the application can start a run through `begin_ai_run`, store a
  result or accept a suggestion. The limits of its job and usage-record checks are listed in
  `ai-data-processing.md` §1. It cannot stop someone who holds both a service key and a provider key
  from sending data outside the application; key custody and the absence of any provider key protect
  against that.
- Its rollback is for development databases only, behind `pif.allow_pre_3910_rollback = 'development'`.
- Customers cannot write `ai_suggestions`, `document_extractions` or `ai_usage_events`, and since 3910
  cannot change `pif_documents.ai_excluded`.
- Milestone 3 history: `docs/reviews/milestone-3-report.md`.

## 8a. Milestone 4: billing (Stripe test mode only)

Implemented and tested (`docs/billing/stripe.md`, `docs/reviews/milestone-4-report.md` §4):

- **Credits come only from Stripe.**
  - Purchased credits are granted only by a signed webhook or by the daily reconciliation. Both
    re-read the object from Stripe (fetch-on-event).
  - The credit quantity comes from the line-item **price ID** matched to `credit_products`, never
    from metadata.
  - The amount and currency are checked against the approved price. A mismatch grants nothing
    and goes to review.
  - The success page grants nothing.
- **Attribution.**
  - The Stripe customer → organisation link is stored once, server-side (`link_stripe_customer`,
    first link wins).
  - A session is applied only if that link, `client_reference_id` and the metadata all agree.
    Otherwise it goes to review.
- **Webhooks.**
  - Signature on the raw body with a 300-second tolerance. Live-mode events are refused while
    live payments are not approved.
  - Deduplication by event ID; idempotent SQL keyed on Stripe object IDs; cumulative refund
    amounts.
  - A paid invoice cannot undo a refund or dispute, and dispute states only move forward
    (none → open → won or lost), so late or duplicate events cannot reverse a dispute.
  - A refund or dispute that arrives before its payment is recorded fails and is retried by
    Stripe; it is never applied to a guessed payment.
  - Only identifiers are stored from events, never customer data.
- **Keys.**
  - Non-test keys are refused by config unless `ALLOW_LIVE_PAYMENTS=true`. The setup script and
    the catalogue code also refuse live accounts.
  - The Stripe key is read only in server-only modules.
  - In the development container, the key is injected by the network proxy and never appears in
    the repository, env files or logs.
- **Authorisation.**
  - Only owners and admins can start a checkout or open the portal (checked in the action and in
    SQL).
  - Every billing function is granted to `service_role` only.
  - Customers can read only their own organisation's payments and checkout sessions (admins);
    `stripe_events` has no customer access at all.
- **Disputes (D8).** Unused credits from a disputed payment are held (unavailable for
  generation), released if the dispute is won and removed if it is lost. Consumed credits are
  never reversed; every step is a ledger and audit row; balances never go negative.
- **Duplicate subscriptions (D28).** Checked in the database, by open checkout, and against the
  customer's live subscriptions in Stripe before a new subscription checkout. A duplicate is
  reviewed by a person; nothing is cancelled automatically.
- **Billing emails (D31).** Job payloads and audit rows hold identifiers only, never email
  addresses or content. Recipients (owners and admins only) are read at send time by a
  service-role function. Only a local test transport exists; it is refused on Vercel and for
  non-local URLs.
- **Abuse.** 20 checkout attempts per organisation per hour, checked before any Stripe call; one
  open subscription checkout per organisation; idempotency keys on customer and session
  creation.
- **Manual review.**
  - Anything ambiguous is recorded as `billing.review_required` in `audit_logs` and is never
    auto-corrected. This covers unattributable sessions, a second live subscription, amount
    mismatches, partial invoice refunds, disputes and unknown payments.
  - The admin console view of these rows comes with the admin area (§16 of the brief); in
    Milestone 4 they are queryable in the database.

## 8b. Milestone 5: PDF generation and export packages

- **Server decides everything.** The browser sends only the record, the preview token, the item
  keys it reviewed, any correction declarations and the charge confirmation. The snapshot, hashes,
  documents and charge are rebuilt on the server and decided by `request_generation`.
- **Renderer isolation.** Customer text is escaped by construction (`h` template); the page has a
  CSP of `default-src 'none'`; Chromium runs with JavaScript disabled, offline, and every request
  aborted. Chromium's own process sandbox is off (`--no-sandbox`, usual in containers and
  serverless); the controls above are the reason that is acceptable, and the host spike (D36)
  re-checks it.
- **Originals are never altered.** They are read, hashed and copied byte-for-byte into the ZIP;
  nothing is rewritten, merged or embedded. The PDF and every original are re-hashed before
  packaging, and the package is unpacked and verified before storage. A mismatch is recorded as
  an integrity failure.
- **Storage.** PDFs and packages live in the private `generated` bucket, written without
  overwrite and protected by the D20 guard. Downloads are 60-second signed URLs issued after
  re-hashing, audited.
- **Access.** Generation and re-render need editor or above; exports and downloads need viewer or
  above; every function checks the organisation; exports are rate limited per organisation
  (`PIF_EXPORTS_PER_HOUR`). `pif_exports` is readable by members and writable only by the worker.
- **CSV injection.** The document index neutralises cells that start with `=`, `+`, `-` or `@`.

## 9. Milestone 2: what is implemented (and what is not yet)

The table in §3 is the target design. This section records what exists after Milestone 2.

**Implemented and tested**

- **Uploads:** the server creates the document row and a one-time signed upload URL into the
  private `quarantine` bucket (`upsert: false`). Type allow-list, 25 MiB cap (also the bucket
  limit), configurable quota with a per-organisation advisory lock, 60 uploads/hour per
  organisation (`consume_rate_limit`).
- **Scanning (D4):** a `document_scan` job checks size, detects the type from magic bytes, requires
  it to match the declared type, scans with ClamAV, records PDF signature
  presence (**detection only**: a signed file gets `signature_integrity = 'unknown'`, never
  `intact`), copies to `documents/{org}/{id}/{sha256}`, re-reads and re-hashes, and only then marks
  the document `available`. Without a scanner (`MALWARE_SCANNER=none`) files stay quarantined and
  are never marked clean. `clamav` (a local clamd) is for development and CI only. `vercel_sandbox`
  is accepted on the Vercel preview only (`lib/storage/sandbox-scanner.ts`):
  - **Image:** a machine that can reach only the Ubuntu package servers and the ClamAV database
    installs ClamAV and current signatures, and is saved. It never holds an uploaded file. It is
    installed in the background, outside the job. After 24 hours a new one is prepared while the old
    one is still used, up to 7 days; without an image, files wait on hold and the job retries.
  - **Scan:** each file gets a new machine from that image, with no network; it is never saved and is
    deleted afterwards. The EICAR test virus is scanned with every file, and a result counts only
    when ClamAV finds it. An error or a timeout leaves the upload in quarantine. A file that ClamAV
    cannot read in full (encrypted, or over its limits) is **rejected** with a message that says what to
    do (D87); it is never made available.
  - **Known limits (tested 2 Jan 2027):** a small file takes about 13 s. A 25.5 MB zipped file (such as
    `.docx`) needs about 26 s in ClamAV alone and did not finish within the job's 40 s, so it stays on
    hold; other 25 MB data takes about 10 s. A timer in the staging
    database wakes the worker once a minute while work waits (`docs/operations/staging-background-work.md` §6).

  Rejected files stay in the private quarantine bucket and are never served.
- **Off switch (D87, migration 3985):** `app.feature_flags` key `uploads`, **off** in every new
  database. While it is off, `create_upload_intent` refuses before anything is written
  (`UPLOADS_UNAVAILABLE`), and the PIF pages say so instead of offering an upload. An upload that had
  already started can finish and is still scanned; stored documents and downloads are not affected.
  Only the database owner can change it, and every change is audited:
  `update app.feature_flags set enabled = false, updated_at = now() where key = 'uploads';`
- **Originals immutable:** ESLint bans `upsert: true` and any `.storage` access outside
  `lib/storage`. The D20 trigger blocks overwrite, move and referenced delete, even with the
  service key. Customers have no Storage policies at all.
- **Downloads:** authorised and audited in SQL (`authorise_document_download`), bytes re-hashed
  before a 60-second signed URL is issued (served as an attachment). A mismatch sets
  `integrity_failed`, writes an administrator-visible audit entry and refuses the download.
- **Data export:** admin only, background job, every original re-hashed (a mismatch stops the
  export), ZIP in the private `exports` bucket, audited downloads.
- **Authorisation:** every server action calls `requireOrgRole` (viewer, editor, admin or owner as
  appropriate). Every service function checks the actor's role again. RLS applies to every read.
  Organisation filters are repeated in queries. Column-level grants stop customers changing
  ownership columns (migration 12). Customer writes to sections, documents, records, ingredients
  and formulations are restricted to named columns or to service functions.
- **Concurrency:** revision checks on organisations, Responsible Persons, products, formulations and
  wizard sections. Stale writes fail with `CONFLICT` (DB tests and an E2E test).
- **Audit:** upload requested, uploaded, promoted, rejected, awaiting scanner, integrity failure,
  download, replacement, CPSR declaration, deletion requested and cancelled, data export
  requested and downloaded, account closure requested and cancelled, membership changes.
  Change history records every update to business, product, formulation, section and document rows.
- **Errors:** customer messages come from a fixed list (`lib/documents/errors.ts`). Database text is
  never shown. Server logs record only an error name, never document content.
- **Preview:** rendered per request from escaped React output, not stored, `noindex`, 120 per hour
  per organisation.

**Not yet implemented (planned)**

- An enforced nonce Content Security Policy. The nonce policy is report-only (§7); the enforced
  CSP sets `frame-ancestors`, `base-uri`, `form-action` and `object-src` only.
- A PDF page cap. (The periodic integrity sweep exists since Milestone 6 Stage 2, §11.)
- A malware scanner approved for production and real documents (D4), an active CAPTCHA provider (D12; the hook exists, switched off),
  the admin console (admin MFA is enforced in `requirePlatformAdmin`), Sentry.
- Verification against hosted Supabase (D16, D20).

**Known behaviour to note**

- With streamed rendering, a page whose record belongs to another organisation shows the not-found
  page with HTTP status 200 (the response has already started). No data from the record is sent;
  the E2E test checks the content.

## 10. Authentication, sessions and browser controls (Milestone 6 Stage 1)

Each item below is implemented **and** covered by the named test. Anything not listed is not
claimed.

| Control | Implementation | Test |
|---|---|---|
| E-mail confirmation | `enable_confirmations = true`; token-hash links open the `/auth/confirm` page, which only checks the parameters and consumes nothing; the token is verified (`verifyOtp`) only when the user presses the button (a same-origin server action, POST). Single use, one-hour expiry; only fixed relative `next` destinations; if someone is already signed in, the page warns that continuing switches account (D50, closure N1) | e2e `auth-security.spec.ts` (Mailpit, scanner and login-CSRF cases), unit `security-stage1.test.ts` |
| Password reset | `/forgot-password` → mail → `/auth/confirm?type=recovery` → `/reset-password`; recovery links only lead to the password form. A new password is accepted without the current one only in a recovery session: the JWT's `amr` shows `otp`/`recovery` no more than 15 minutes old **and** the HttpOnly `pif_recovery` marker set by the confirm action equals the session's `session_id`. Any other session must give the current password, checked with an isolated, non-persisted sign-in (closure N2) | e2e (Mailpit; forged and copied markers), unit `recovery-session.test.ts` |
| Session revocation | After a password change: `signOut({ scope: 'others' })`; the other sessions' refresh tokens stop working and `getUser()` refuses them at once; an access JWT already issued stays valid at the Data API until it expires (`jwt_expiry` 3600 s) | DB `auth-security.test.ts`, e2e |
| No account enumeration | Same answer for new and existing addresses at registration (including Supabase's `user_already_exists` and, since the closure review, its `over_email_send_rate_limit` resend refusal for unconfirmed addresses) and for unknown and known addresses at reset; sign-in says "Incorrect email or password." | e2e |
| Throttling | Sign-in 10 per account per 15 min; registration and reset 5 per account per hour; per address `RATE_LIMIT_AUTH_PER_IP` per 15 min; password change 5 per user per hour | e2e (sign-in; registration since the closure review), DB `rate-limit.test.ts` |
| Cookies | Supabase session cookies and `pif_org`: HttpOnly, Secure (outside `next dev`), SameSite=Lax, path `/`. No browser code reads the session (uploads use a session-less client with the one-time token) | e2e |
| Platform admin MFA | `requirePlatformAdmin` refuses anything below `aal2` (§1). **Not yet reachable:** no admin route, action or MFA enrolment UI exists, and the database admin functions checked `is_platform_admin` only, not `aal`, until N10-1 (migration 3880, accepted in the implementation baseline, not applied to any hosted database), which checks the live session, a pinned factor and `aal2` in the database (§1). Every future admin entry point must call `requirePlatformAdmin` (Admin Console milestone) | DB `auth-security.test.ts` (decision function only) |
| CAPTCHA | Hook only (`lib/security/captcha.ts`, `CAPTCHA_PROVIDER=off`); nothing is sent anywhere | unit |
| CSP | Per-request nonce, `script-src 'self' 'nonce-…' 'strict-dynamic'`, sent as `Content-Security-Policy-Report-Only` with `report-uri`/`report-to` → `/api/csp-report` (size-limited, rate-limited, logs only directive and origin+path) | e2e, unit |
| Upload size | Stored size (Storage metadata) must equal the declared size at completion; the scan job checks again; mismatches are rejected, audited and the real size recorded | storage `storage.test.ts` |
| Download filenames | `downloadFilename` (N7) on every signed download URL: `safeFilename` rules, plus bidirectional and invisible characters removed and an extension that matches the verified content type always last (`report.exe` stored as a PDF is offered as `report.exe.pdf`). Stored names, bytes, hashes and archive paths are unchanged | `tests/unit/writing-systems.test.ts` (N7), storage `storage.test.ts` |

**Known limitations.**

- *CSP still report-only.* Since D49 every page renders per request (Cache Components and partial
  prerendering are off; the root layout awaits `connection()`), so every script carries the request
  nonce; the e2e test checks 22 public, error and signed-in pages and finds zero violations. Cost:
  no static or prerendered pages; every page is `no-store` and, on Vercel, a function call (local
  p50 rose by a few milliseconds). Enforcement waits for a full verification and owner approval.
- *Enumeration through the Auth API.* Supabase Auth's own sign-up endpoint answers
  `user_already_exists` for confirmed addresses. The application hides it, but the public Auth API
  can still be called directly with the anon key. Mitigations: Supabase Auth rate limits now, and
  CAPTCHA once approved (D12).
- *Link scanners* (resolved, D50). Opening a link consumes nothing; only the button does. Tested
  with three automated GETs that leave the address unconfirmed and the link usable.
- The hosted Supabase project needs the same Auth settings (confirmations, templates, TOTP,
  limits, site URL). Not done: no hosted project is used in this stage. Checklist: D51.
- *Login CSRF through `/auth/confirm`* (closure N1, mitigated). The token is consumed only by a
  same-origin POST the user makes, and a signed-in user is told which account they are in and that
  continuing switches account. A user who reads the warning and presses on anyway still switches:
  that is the user's own action, not a forged request.
- *Password change from any session* (closure N2, resolved). A stolen ordinary session cannot change
  the password without the current one; a forged or copied `pif_recovery` marker is refused because
  it must equal the session's own id and the session must be a fresh `otp`/`recovery` one.
- *Per-IP keys trust forwarding headers.* `clientIp` reads `x-vercel-forwarded-for`, then
  `x-forwarded-for`. Correct on Vercel, which sets them; anywhere else they can be forged.
- *Per-account sign-in bucket.* Counted before the password is checked, so anyone can keep a known
  address locked out of password sign-in (10 attempts per 15 min). Password reset still works.
- *Other Stage 1 closure findings* (abandoned quarantine uploads, shared `export` bucket,
  bidi characters in filenames, duplicate open invitations, unpurged rate-limit rows): see
  `docs/reviews/milestone-6-stage-1-closure.md`.

## 11. Data integrity and database privileges (Milestone 6 Stage 2)

Migrations 2200 and 2300. Each item is implemented **and** covered by the named test.

| Control | Implementation | Test |
|---|---|---|
| No truncation (SEC-L3) | `BEFORE TRUNCATE` statement triggers (`app.reject_truncate`) on `audit_logs`, `change_history`, `credit_transactions`, `pif_versions`, `payments`, `stripe_events`; they also stop the table owner. TRUNCATE revoked from `anon`, `authenticated` and `service_role` on every table, and removed from the default privileges for new tables | DB `integrity-guards.test.ts` |
| Audit, history and ledger rows unchangeable (SEC-L3) | UPDATE and DELETE revoked from the API roles on `audit_logs`, `change_history`, `credit_transactions`; DELETE on `pif_versions`. Rows are written only by SECURITY DEFINER functions and triggers. The existing row triggers stay. Retention, once decided (D18), needs its own function | DB `integrity-guards.test.ts`, `rls.test.ts` |
| At least one owner under concurrency (SEC-L4) | `app.keep_one_owner` (deferred, at commit) locks the organisation row (`FOR NO KEY UPDATE`) before checking, so concurrent changes are checked one after the other. Without the lock the test reproduced an organisation with no owner | DB `integrity-guards.test.ts` (two sessions, demote and remove) |
| No default EXECUTE for PUBLIC (SEC-L5) | `alter default privileges for role postgres revoke execute on functions from public` (role-wide: a schema-level default can only add privileges); the PUBLIC grant removed from the existing `app` functions. New functions are executable only by roles granted explicitly | DB `integrity-guards.test.ts` (probe function), `rls.test.ts` |
| Explicit server reads (migration 3925) | The five tables created after migration 0500 without a statement for `service_role` get one: SELECT on `pif_exports`, nothing on `ai_suggestions`, `checkout_sessions`, `credit_grants` and `signup_credit_grants`. The migration checks its own result and that nothing else changed. A static test requires a stated access for every public table and every table that application code reads | Unit `migration-3925-static.test.ts`, `service-role-reads-static.test.ts`; DB `migration-3925.test.ts`, `rls.test.ts`; manual `tests/migration/clean-install-3925.test.ts` |
| Permission matrix | Every table × anonymous, outsider, viewer, editor, admin, owner × SELECT, INSERT, UPDATE (each updatable column), DELETE, probed and rolled back; must equal the declared matrix, so any change of access fails until reviewed | DB `rls.test.ts` (mutation-checked: an extra policy is caught) |
| Foreign-key indexes (PERF-L1) | An index whose leading columns are the key's columns for every foreign key (62 added) | DB `integrity-guards.test.ts` |
| Integrity sweep (REC-M5) | Daily job `integrity_sweep` (queued by the cron tick, one per UTC day): re-hashes a global batch of `INTEGRITY_SWEEP_BATCH` documents (D54): previously flagged failures (re-checked and reported only, never changed), recent uploads or record changes, then the least recently verified (the first two tiers capped at half the batch); mismatch or missing object → `integrity_failed` and an audit alert; unreadable (Storage error) → counted and retried later. One `integrity.sweep_completed` audit row per run with counts, duration, bytes checked and storage usage | Storage `integrity-sweep.test.ts` (corrupted, missing, intact, flagged, tiers, metrics, deadline, scope) |
| Archive integrity (Stage 2 follow-up) | `lib/storage/archive.ts`: every PIF export package and data export is checked after it is built and again before a download link is issued: exact entry set (nothing unlisted), no duplicate or unsafe paths, every file against the manifest, SHA256SUMS coverage, and every original against the snapshot and the document record | Unit `archive-integrity.test.ts`; pipeline and storage tests |
| Orphan report (REL-L4, N5) | `integrity_orphan_report`: unreferenced objects in `documents`/`generated` and `exports`, quarantine objects older than 24 h by record state; counts plus a short sample of paths (ids only). **Nothing is deleted** | Storage `integrity-sweep.test.ts` |
| Consolidated reconciliation | After a concurrent workload: balances equal the ledger, no reservation left held, one reservation and one matching settlement entry per reservation, a continuous purchased-credit chain, generation jobs agree with reservations and output documents | DB `reconciliation.test.ts` |

**Limits.** The batch is global (D54, provisional): at 50 a day, with at least 25 for the rotation,
a full pass over N documents takes between N / 50 and N / 25 days. Hosted cost is unmeasured. The
sweep checks `pif_documents` (originals and generated PIFs); export archives are not swept but are
re-hashed and checked in full before every download. Rate-limit rows are still not
purged (N9, with the retention work in Stage 6).

