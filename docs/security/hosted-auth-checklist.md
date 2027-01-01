# Hosted Supabase Auth configuration checklist (D51)

**Status: prepared only.** Approved as a checklist (Stage 1 closure decisions). The hosted project
has **not** been changed and no production e-mail provider is active. Applying it needs separate
owner authorisation, then a test on a non-production hosted project first.

The local reference is `supabase/config.jsonc` and `supabase/templates/`. Each hosted project
(staging: London, `eu-west-2`; production: Frankfurt, `eu-central-1`) must match it except where
noted.

## 1. URLs

- [ ] Site URL = the production origin.
- [ ] Redirect allow-list = exactly `<origin>/auth/confirm`. Add the preview origin only if preview
      deployments are approved. No wildcards.

## 2. E-mail links (D50, closure N1)

- [ ] Confirmation and recovery templates copied from `supabase/templates/*.html`. They link to
      the application's `/auth/confirm` **page** with `token_hash`. They must not link to
      Supabase's own `/auth/v1/verify` endpoint, which consumes the token when the link is opened
      and would bring back the mail-scanner and login-CSRF problems.
- [ ] The e-mail-change, magic-link, invite and reauthentication templates use the same
      token-hash page, or those flows are disabled.
- [ ] After applying: open a link with a plain GET (curl) and check the address is still
      unconfirmed and the link still works once from the button.

## 3. Sign-up and passwords (closure N2)

- [ ] E-mail confirmations **on**; secure e-mail change (double confirm) **on**; secure password
      change **on**; anonymous sign-ins **off**; manual linking **off**.
- [ ] Minimum password length 12. Leaked-password protection **on** if the plan offers it (it is a
      paid-plan feature: needs approval).
- [ ] If `password_requirements` is set, first check that an existing and an unknown address
      with a weak password get the same answer (registration enumeration, closure §3).
- [ ] The application's own rule stays in force: a new password without the current one only in
      a recovery session no older than 15 minutes (`lib/auth/recovery.ts`).

## 4. Links, OTP and sessions

- [ ] OTP and link expiry 3600 s; resend interval (`max_frequency`) 60 s.
- [ ] JWT expiry 3600 s, or lower (for example 900 s) to shorten the window in which an access
      token stays valid after `signOut({ scope: 'others' })`.
- [ ] Refresh-token rotation **on**, reuse interval 10 s. Consider a session time-box and an
      inactivity timeout (owner decision).

## 5. E-mail delivery (not authorised yet)

- [ ] A production SMTP provider (paid; with D16) with an EU data location; SPF, DKIM and DMARC on
      the sending domain; project `email_sent` limit sized to sign-ups plus resets (start at
      100/hour). **Do not activate without approval.**

## 6. Rate limits and CAPTCHA

- [ ] Auth rate limits per IP: sign-ups and sign-ins 30 per 5 min; token verifications 30 per
      5 min; token refresh 150 per 5 min. Provisional; review with D52 measurements.
- [ ] CAPTCHA stays **off** until D12 is approved. When approved, configure the same provider in
      Auth and in `CAPTCHA_PROVIDER`.

## 7. MFA and administrators (N10)

- [ ] TOTP enrol and verify **on**; maximum factors 10.
- [ ] Platform administrators enrol before the Admin Console is operational. Every privileged
      database entry point must check administrator identity and `aal2` (N10).
- [ ] **N10-1 (migration 3880) is not applied to the hosted project.** Before it may be:
      AV-4 must be authorised and run (hosted read and `FOR SHARE` access to `auth.sessions`,
      `auth.mfa_factors`, `auth.mfa_amr_claims`, and REFERENCES on `auth.mfa_factors`); clock skew
      between Auth and the database checked for the 15-minute freshness rule (OQ-6).
- [ ] After 3880: every administrator is unpinned and every privileged call fails closed until the
      database owner pins a verified TOTP factor (`app.pin_platform_admin_factor`). Recovery and
      re-pinning: `docs/operations/admin-recovery.md`.
- [ ] After 3880: confirm effective privileges (wrappers executable by `authenticated` only;
      `service_role` SELECT only on `platform_admins`; no API role on `platform_admin_changes` or
      any `app.*_impl`).
- [ ] After 3925 (`20261224003925_service_role_explicit_reads.sql`; not applied to the hosted
      project): confirm that `service_role` has SELECT only on `pif_exports` and no right on
      `ai_suggestions`, `checkout_sessions`, `credit_grants` and `signup_credit_grants`. How a hosted
      result is accepted is a separate owner decision.

## 8. Keys

- [ ] The service-role (secret) key only in server environment variables of the hosting
      platform; never in the browser, the repository or CI logs.
- [ ] Rotate the JWT secret and API keys if they were ever exposed.

## 9. Verification before any customer use

- [ ] Run `tests/e2e/auth-security.spec.ts` against a non-production hosted project with a test
      mailbox (confirmation, scanner GETs, login CSRF, reset, password change, revocation,
      throttling, cookies).
- [ ] Record the result and the applied settings in a review document.
