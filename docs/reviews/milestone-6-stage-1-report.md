# Milestone 6, Stage 1: critical security and authentication

Status: **in progress**.

## Baseline

- Branch: `claude/trusting-newton-z6kose`.
- HEAD at the start: `fd28c92`, the M6 assessment (CI 49656010937 success).
- Accepted Milestone 5 baseline: `100ac32` (CI 49651655218 success).

## Implementation checklist (prepared before implementation)

1. Migration `20261215002100_membership_invitations_security.sql`. It is forward-only and changes no existing rows. It:
   - revokes direct INSERT on `organisation_members` from `authenticated` and drops `members_insert`;
   - adds a BEFORE INSERT trigger that sets `id`, `created_at` and `updated_at` on the server;
   - adds a BEFORE UPDATE trigger that keeps `id`, `organisation_id`, `user_id` and `created_at` immutable;
   - adds invitation functions `create_invitation`, `accept_invitation` and `revoke_invitation`, callable by the service role only. Tokens are stored as SHA-256 hashes, accepted only by the intended confirmed e-mail address, expire, and work once. The token hash column is hidden from clients;
   - adds `reject_upload` for size mismatches.
2. One organisation selection, `lib/auth/selection.ts` with `lib/pif/context.ts`, used by every page and action:
   - with one membership, that membership is used;
   - with several, only an explicit, still-valid selection stored in an `httpOnly` cookie counts;
   - there is never an automatic "first membership";
   - a selection page and a header switcher let the user choose;
   - accepting an invitation keeps the current selection.
3. Authentication:
   - e-mail confirmation turned on locally, with token-hash e-mail templates;
   - an `/auth/confirm` route handler;
   - forgot-password and set-new-password pages;
   - other sessions signed out after a password change;
   - responses that do not reveal whether an address has an account;
   - explicit cookie options (`httpOnly`, `secure`, `sameSite=lax`);
   - per-e-mail and per-IP limits on sign-in, registration and password reset;
   - a CAPTCHA hook, prepared but switched off;
   - `requirePlatformAdmin` requires `aal2`, and TOTP is enabled in the local Auth config.
4. Application:
   - a nonce-based CSP in report-only mode, with a report endpoint;
   - the stored object size checked on upload completion and in the scan job;
   - safe download file names;
   - rate limits on downloads, completeness refresh and data exports.
5. CI: a dependency audit step and `.github/dependabot.yml`.
6. Tests for every item; the full regression suite; documentation corrected.

**Not touched:** pricing, credits, eligibility, charging, the PDF pipeline, regulatory rules and profiles, D37, AI and live payments.
