# Milestone 6: security assessment

Date: 2026-12-15. Baseline: `100ac32`, the accepted Milestone 5 commit; the CI run for it, 49651655218, passed. Assessment HEAD: `600090d`.

**This is an assessment only.** It changes no code, migrations or configuration and deploys nothing.

The review follows OWASP ASVS 4.0 Level 2 headings, applied to the actual architecture:
- Next.js server actions;
- Supabase PostgREST with RLS;
- SECURITY DEFINER functions;
- private Storage;
- Stripe webhooks;
- a signed job worker;
- an offline Chromium renderer.

The companion documents are `milestone-6-assessment.md` (summary), `milestone-6-quality-assessment.md`, `milestone-6-recovery-assessment.md` and `milestone-6-implementation-plan.md`.

## 1. Method and evidence

- I read every migration (0100–2000), all server actions and route handlers, `proxy.ts`, `next.config.ts`, `lib/` and `supabase/config.jsonc`.
- I ran read-only catalogue queries on the local database (`pg_class`, `pg_policies`, `role_table_grants`, `column_privileges`, `pg_proc`, `pg_trigger`, `pg_default_acl`).
- I ran `npm audit`.
- I checked the GitHub repository's settings through the API.
- I proved one finding (SEC-H1) in a transaction that was **rolled back**, on synthetic local data. Nothing was written.
- No test ran against an external or production service.
- **Verified** means proved by a query, a test run or an end-to-end code trace. **Suspected** means it rests on reasoning or on hosted behaviour that could not be checked locally.

## 2. Summary

| Severity | Count | Items |
|---|---:|---|
| Critical | 0 | — |
| High | 1 | SEC-H1: a user can be added to another organisation without consent, and with a backdated membership the victim's default organisation becomes the attacker's |
| Medium | 6 | SEC-M1 CSP; SEC-M2 login and registration abuse; SEC-M3 platform-admin MFA; SEC-M4 auth recovery and confirmation; SEC-M5 repository and supply-chain protection; SEC-M6 security docs that do not match the code |
| Low | 10 | SEC-L1 to SEC-L10 |
| Info | 6 | SEC-I1 to SEC-I6 |

`npm audit` (full tree and production only) reports **0 vulnerabilities** at every severity on 2026-12-15.

## 3. Findings

### SEC-H1. A user can be added to any organisation without consent, and the membership can be backdated (High, verified)

**Evidence**
- `supabase/migrations/20261215000500_access_control.sql:53` runs `grant select, insert, delete on public.organisation_members to authenticated`. This is a table-level INSERT, so it covers every column, including `user_id` and `created_at`.
- Policy `members_insert` (lines 57–59) checks only that the caller is an admin of the **target organisation**. It does not check that the **added user** agreed.
- There is no invitation function. The `organisation_invitations` table exists, with a select-only policy.
- No BEFORE INSERT trigger normalises `created_at`. The only triggers are audit, change-history, `keep_one_owner` and `updated_at` on update.
- `lib/auth/session.ts:32-38` orders memberships by `created_at`. `lib/pif/context.ts:11-16` (`currentOrg`) takes **the first membership** for the dashboard, products, formulations, uploads, wizard, settings and exports.

**Proof**
- I took two synthetic local users, each the owner of their own organisation.
- Acting as user A through the `authenticated` role, I inserted user B into A's organisation as `admin` with `created_at = '2000-01-01'`. The database accepted it.
- Read as user B, B's first membership was A's organisation.
- The transaction was rolled back.

**Exploit scenario**
- Every new account owns its own organisation, so any signed-in user can call PostgREST directly with a victim's user UUID.
- From then on the victim's dashboard opens in the attacker's organisation. Products, formulations, CPSRs and supporting documents the victim creates or uploads land there, where the attacker, as owner, can read them.
- The victim's name becomes visible to the attacker, and the victim receives the attacker's billing emails.
- **Precondition:** the victim's UUID. UUIDs are not enumerable. They can leak through a shared or former organisation's audit and change history, or through support exchanges.
- Confidential formulations are trade secrets, so this is rated **High**, not Critical.

**Remediation (Stage 1)**
1. Revoke INSERT on `organisation_members` from `authenticated`.
2. Create memberships only through a service-side `accept_invitation(token)` function. It should check a hashed token, a matching e-mail address, expiry and single use. No UI is needed yet; the invitation UI stays a later release.
3. Make `created_at` and `id` server-controlled: column-level grants plus a BEFORE INSERT trigger.
4. Replace "first membership" with one explicit selected-organisation helper used everywhere (see SEC-L9). A new membership must never silently change the working organisation.
5. Add tests: an RLS test that a direct insert is refused, an invitation flow test, a backdated-insert regression test, and an organisation-selection test with two memberships.

**Covered by tests today:** no. `rls.test.ts:319` covers only the owner-role escalation.

### SEC-M1. No CSP that restricts scripts (Medium, verified)

- **Evidence.** `next.config.ts:12-14` sets only `frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'`. There is no `default-src`, no `script-src` and no nonce. `docs/security/security-model.md` §3 claims a "strict CSP with nonces".
- **Mitigation today.** There are no `dangerouslySetInnerHTML` or `innerHTML` sinks in `app/`, `components/` or `lib/`, and React escapes output.
- **Risk.** Any future XSS would run without restriction. Combined with SEC-L1, it could read the session tokens.
- **Fix.** A nonce-based CSP generated in `proxy.ts`: `script-src 'nonce-…' 'strict-dynamic'`, `connect-src` for the Supabase URL, `img-src 'self' data:`, `style-src` as Next requires, and `report-to` to a log endpoint. Roll it out report-only first.
- **Test.** An e2e header assertion, plus a page check for CSP violations in the console.

### SEC-M2. Brute-force and abuse protection for login and registration (Medium, suspected for hosted behaviour)

- **Evidence.** `app/(auth)/actions.ts:20-45` calls Supabase Auth from a **server action**. Hosted Auth then sees the Vercel egress IP, not the user's.
- **Current limits.** The only limits are the Auth per-IP limits (`supabase/config.jsonc:239`). There is no application-level limit per e-mail address or per client IP, and no CAPTCHA (D12 is open).
- **Docs mismatch.** `lib/security/` does not exist, although the docs name `lib/security/rateLimit.ts`. "Vercel Firewall handles IP-level abuse" is not configured.
- **Scenario.** Credential stuffing spread across shared egress IPs, or the opposite failure: legitimate users locked out together.
- **Fix.**
  - `consume_rate_limit` per e-mail address and per client IP (`x-vercel-forwarded-for`) in `signIn` and `register`.
  - A CAPTCHA token passed to Auth (D12, provider approval needed).
  - A Vercel Firewall rule on `/sign-in` and `/register` (a configuration change, needs approval).
- **Test.** A DB or integration test of the limiter, and an e2e test that the limit message appears.

### SEC-M3. Platform-admin MFA is documented but not enforced (Medium, verified)

- **Evidence.** `docs/security/security-model.md:28` and `docs/architecture/overview.md:34` state that `requirePlatformAdmin()` requires `aal2`.
  - `lib/auth/session.ts:59-68` only checks for a `platform_admins` row.
  - MFA TOTP is disabled in `supabase/config.jsonc`.
- **Exposure today.** Low: no admin route calls it yet. It must be fixed **before** the Admin Console exists.
- **Fix.** Require `aal2` (from `getAuthenticatorAssuranceLevel()` or the JWT `aal` claim), enable TOTP enrolment, and add a test. Part of the separate admin identity (D45).

### SEC-M4. No password reset and no handler for the e-mail confirmation link (Medium for security, High as a launch blocker; verified)

- **Evidence.** There is no recovery page, no `resetPasswordForEmail`, `verifyOtp` or `exchangeCodeForSession`, and no `emailRedirectTo` in `signUp`. Confirmation is off locally (`config.jsonc:261`) but planned on for hosted environments.
- **Effects.**
  - A user who forgets their password is locked out for good.
  - Once confirmation is on, the link lands without a session, so the user gets nothing.
  - Recovery flows are security-sensitive: token expiry, single use, no account enumeration, and session revocation after a password change.
- **Fix.**
  - An `/auth/confirm` route handler (`verifyOtp` with `token_hash` and `type`).
  - "Forgot password" and "Set new password" pages with an identical response whether or not the account exists.
  - Sign out other sessions after a reset.
- **Test.** E2E that reads the local Inbucket mailbox (already in the stack) and follows the links. The QA item is QA-H1.

### SEC-M5. Repository and supply-chain protection is not in place (Medium, verified)

- **Evidence (GitHub API, 2026-12-15).**
  - Branch protection on this private repository returns *"Upgrade to GitHub Pro or make this repository public"*.
  - Dependabot alerts: *"disabled for this repository"*.
  - There is no `.github/dependabot.yml` and no code-scanning workflow.
  - The default branch is the development branch `claude/trusting-newton-z6kose`.
  - Secret scanning could not be confirmed. D19 remains open (`docs/security/repository-protection.md`).
- **Risk.** Vulnerable dependencies go unnoticed between manual audits. Anyone with write access can force-push or push unreviewed code to the deploying branch.
- **Fix.**
  - Enable Dependabot alerts and security updates. These are free; the owner turns them on in the repository settings.
  - Add `dependabot.yml`.
  - Add an `npm audit --omit=dev --audit-level=high` step to CI.
  - Create a protected `main` branch and make it the default.
  - Branch protection on a private repository needs a paid GitHub plan: **owner decision**, D19.

### SEC-M6. Security documentation that does not match the code (Medium, verified)

CLAUDE.md requires code and docs to agree. These statements are not true today:

| Statement | Location | Reality |
|---|---|---|
| Strict CSP with nonces | `security-model.md` §3 | SEC-M1 |
| CAPTCHA on sign-up | §3, §4 | Not built (D12) |
| `lib/security/rateLimit.ts`; Vercel Firewall for IP abuse | §4 | The file does not exist (limits live in the actions); no firewall rule |
| Platform admins need MFA | §1, `overview.md:34` | SEC-M3 |
| Daily integrity re-hash sweep | `security-model.md:56,255`, `regulatory-risks.md:147` | Not built (REC-M5 in the recovery assessment) |
| PITR plus a weekly logical backup to separate EU storage | §3 | No backup exists yet; no staging project (D16, D42) |
| "Fonts are embedded from the repository" | `milestone-5-report.md:46` | The footer uses the host's system font (PDF-M1) |

**Fix.** Correct each statement in the same change that implements the control, or mark it "planned" now. Stage 1 starts with the documentation correction so the docs stop overstating controls.

### Low

| # | Finding | Evidence | Fix |
|---|---|---|---|
| SEC-L1 | Auth cookies can be read by JavaScript and have no explicit `Secure` | `proxy.ts:12` and `lib/database/server.ts:17` set no `cookieOptions`. `@supabase/ssr` defaults to `httpOnly: false`, `maxAge` 400 days | `cookieOptions: { httpOnly: true, secure: true, sameSite: 'lax' }`. The only browser client uploads with a one-time token, so this looks feasible; verify the upload still works |
| SEC-L2 | Upload quota counts the **declared** size | `_actions/documents.ts:46` → `create_upload_intent` (`1100:191-221`). The signed URL accepts up to the 25 MB bucket cap. `scan.ts:79` rejects only oversize files | In `finishUpload`, compare the stored object size with the declared size; reject a mismatch or update `size_bytes` before the quota counts |
| SEC-L3 | Append-only tables can still be truncated, and audit rows deleted, by the service role | Only BEFORE UPDATE guards on `audit_logs` and `change_history`. `service_role` has TRUNCATE on `credit_transactions`, `audit_logs` and `pif_versions`, and DELETE on `audit_logs` | BEFORE TRUNCATE statement triggers; revoke TRUNCATE and audit DELETE; retention only through a dedicated function |
| SEC-L4 | Two owners demoting or removing each other at the same time can leave no owner (suspected) | `app.keep_one_owner` checks `exists(owner)` without locking the organisation | Lock the organisation row (`FOR UPDATE`) or take an advisory lock in the trigger; add a two-session test |
| SEC-L5 | New `app.*` functions get EXECUTE for PUBLIC by default | No `pg_default_acl` entry for schema `app`; `authenticated` has USAGE. Every migration revokes by hand today | `alter default privileges in schema app revoke execute on functions from public`; extend the `rls.test.ts:237` sweep to `app` |
| SEC-L6 | Download filename is not sanitised | `lib/storage/index.ts:131` passes the raw `original_filename` to `createSignedUrl({download})` | Apply the existing `safeFilename()` |
| SEC-L7 | Expensive actions without limits | `downloadDocument` re-hashes up to 25 MB on every call; `refreshCompleteness` writes on every poll; the number of completed data-export archives is unlimited | Rate-limit buckets per organisation |
| SEC-L8 | Possible account enumeration at registration (suspected; depends on hosted Auth) | `app/(auth)/actions.ts:32-36` | Identical response; confirmation on in hosted environments |
| SEC-L9 | Two ways of choosing the organisation | `actingAs()` uses the first membership; AI and billing use the cookie selection (`aiActor`) | One selected-organisation helper (part of the SEC-H1 fix) |
| SEC-L10 | Local Auth configuration is weaker than the documented posture | `config.jsonc`: confirmations off, no password character rules, no CAPTCHA, no TOTP. The 12-character minimum and refresh-token rotation are on | Hosted configuration checklist at staging (D16); leaked-password protection (a Supabase paid-plan feature, to confirm) |

### Info

- **SEC-I1.** Chromium is launched with `--no-sandbox` (`lib/pdf/render.ts:62`). This is acceptable because JavaScript is off, the context is offline, every request is aborted and all values are escaped. Record it as an accepted risk; re-check on Vercel (D36).
- **SEC-I2.** Concurrent duplicate Stripe deliveries can both get `process`. Safety relies on the object-keyed idempotent SQL functions, which are tested (`billing.test.ts:188`).
- **SEC-I3.** `x-vercel-ip-country` is used as tax evidence. Vercel overwrites it in production; off Vercel it could be spoofed.
- **SEC-I4.** COOP and CORP headers are missing (minor).
- **SEC-I5.** `SHA256SUMS` in export packages detects accidental change, not deliberate tampering (it is not signed). This is not claimed otherwise.
- **SEC-I6.** Error monitoring (Sentry) and a hosted malware scanner (D4) do not exist yet, so their configuration could not be reviewed.

## 4. Controls that work (verified)

1. **RLS on every customer table.**
   - All 37 `public` tables have RLS enabled.
   - The five service-only tables (`jobs`, `platform_admins`, `rate_limit_buckets`, `stripe_events`, plus `app.*`) have no customer grants and no policies.
   - Every customer policy keys on `organisation_id` through `app.has_org_role`.
   - `anon` has no table privileges.
2. **Cross-organisation integrity in the schema.** Composite foreign keys `(x_id, organisation_id)` stop rows pointing across organisations.
3. **Column-scoped writes.**
   - `pif_documents` updates are limited to source fields and `ai_excluded`.
   - `pif_records` updates are limited to `current_step`.
   - Clients have no write access to hashes, statuses, balances, ledger, payments, versions, jobs or audit.
4. **SECURITY DEFINER hygiene.**
   - All 140 definer functions set `search_path = ''`.
   - There is no dynamic SQL in function bodies.
   - No `public` function is executable by `anon` or `authenticated` (tested, `rls.test.ts:237`).
   - Actor-taking functions call `app.require_role` and re-check that the record belongs to the organisation.
5. **Server actions.**
   - Every action authenticates with `getUser()`, re-checks the role, and validates input with Zod.
   - Service-role queries always add `organisation_id`.
   - Customer error messages come from a fixed list.
   - Next's Origin check covers CSRF for actions.
   - The three route handlers use no cookies and are signature-authenticated.
6. **Secrets.**
   - Only `.env.example` is tracked, and it has no values.
   - No real keys are in the repository.
   - `server-only` guards the service and config modules.
   - `sk_live_` keys are refused without `ALLOW_LIVE_PAYMENTS` (tested).
7. **Webhooks and workers.**
   - Stripe signature verification on the raw body with a 300 s tolerance; live events refused.
   - Event de-duplication, and objects re-fetched from Stripe.
   - The job worker uses HMAC with a timestamp and `timingSafeEqual`; the cron uses a constant-time bearer check; secrets must be at least 32 characters.
8. **Uploads and downloads.**
   - Uploads go through one-time signed URLs into the private quarantine bucket, which has a MIME allow-list and a 25 MB cap.
   - Uploads never overwrite (a database trigger also blocks overwrite, move and referenced delete).
   - Magic-byte checks refuse HTML, SVG and scripts.
   - ClamAV scans in dev and CI; on Vercel, files stay quarantined until a scanner is chosen.
   - Files are re-hashed before every download.
   - Downloads use 60 s signed URLs served as attachments.
9. **PDF renderer.** Escaped template, JavaScript off, offline, every request aborted, inline fonts. There is no SSRF path, and no server fetch takes a user-supplied URL.
10. **AI safeguards.**
    - Platform gate off by default.
    - Consent per scope, per-document exclusion, and CPSRs and generated PIFs always excluded.
    - Random delimiters, injection detection, schema validation, source verification, `store:false`.
    - Live provider needs a separate approval flag.
    - Extensive tests, including cross-organisation cases.
11. **D37 is off.** `app.feature_flags.pdf_generation = false`, and neither `authenticated` nor `service_role` can change it (tested).
12. **Headers.** HSTS with preload, `X-Frame-Options: DENY`, `nosniff`, Referrer-Policy and Permissions-Policy.

## 5. Testing requirements (security)

- RLS and grant regression for SEC-H1, SEC-L3, SEC-L5 and SEC-L4 (two sessions).
- **RLS fuzzing.** For each customer table and role (anon, viewer, editor, admin, owner, outsider), attempt SELECT, INSERT, UPDATE and DELETE with random columns and assert against a generated permission matrix.
- E2E: CSP header and violations, auth recovery and confirmation via Inbucket, login throttling, cookie flags.
- **Upload size mismatch:** declare 1 byte, upload 2 MB, expect refusal.
- A CI dependency audit step and Dependabot.
- Admin `aal2` enforcement test (before the Admin Console).

## 6. Approvals and external input needed

- **D12 CAPTCHA provider** (vendor; Turnstile is free).
- **D19 repository protection** (GitHub paid plan for private branch protection; owner turns on Dependabot and secret scanning).
- **D16 staging project** (paid) to check hosted Auth settings.
- **D45 platform-admin identity model.**
- A Vercel Firewall rule (configuration of the hosting account).
- An independent penetration test before launch (recommended; paid; owner decision).
