# Milestone 6, Stage 1: critical security and authentication

Status: **implemented, awaiting owner review**. Stage 2 not started.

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

## Result

Implementation commit `987e272`. Migration created: `20261215002100_membership_invitations_security.sql`
(forward-only, no existing rows changed, applied locally with `supabase migration up`). 67 files changed.

### SEC-H1 can no longer be reproduced

| Evidence | Before (assessment, `fd28c92`) | After (Stage 1) |
|---|---|---|
| Authenticated owner inserts another user into their organisation with `created_at '2000-01-01'` | Succeeded; the victim's "first membership" became the attacker's organisation | `permission denied for table organisation_members` (DB test `membership.test.ts`, "reproduction") |
| `INSERT` privilege and policy for `authenticated` | Present (`members_insert`) | `has_table_privilege(...,'INSERT') = false`, no INSERT policy (checked in the local database) |
| Backdating by any path, even the database owner | Possible | Trigger replaces `id`, `created_at`, `updated_at`; later changes refused with `IMMUTABLE` (DB test) |
| Selection by "first membership" | `actingAs()` used the first membership | Removed: explicit selection only (`lib/auth/selection.ts`; unit, e2e) |

### Additional finding fixed (found during Stage 1)

**SEC-H1b. `getMemberships()` returned colleagues' membership rows.** RLS lets a member see the
other members of their organisation; the query did not filter by the signed-in user. A member of a
shared organisation therefore received the other members' rows too, and `requireOrgRole` (which
takes the first matching row) could act on another member's role in the application layer. The
database functions re-check the actor's own role, which limited the impact. Before Stage 1 it was
only reachable with a second membership, which needed SEC-H1. Fixed with `.eq('user_id', user.id)`;
the e2e test checks that an invited editor sees exactly their own two memberships with their own
roles.

### Vulnerabilities addressed

| Finding | Status |
|---|---|
| SEC-H1 membership injection and backdating | Fixed and tested |
| SEC-H1b colleagues' rows in `getMemberships` | Fixed and tested |
| SEC-L9 two selection mechanisms | Fixed: one explicit mechanism for dashboard, products, formulations, documents, settings, billing and AI |
| SEC-M3 admin MFA not enforced | Partly: the `aal2` decision is implemented and tested (real TOTP enrolment), but no admin entry point calls it yet and the database admin functions do not check `aal` (closure review, `milestone-6-stage-1-closure.md` §2, N10) |
| SEC-M4 no password reset or confirmation handler | Fixed and tested through Mailpit |
| SEC-L1 readable auth cookies | Fixed: HttpOnly, Secure, SameSite=Lax (tested) |
| SEC-L2 declared upload size | Fixed at completion and in the scan job (tested) |
| SEC-L6 download filenames | Fixed (tested) |
| SEC-L7 expensive actions without limits | Fixed for downloads, completeness refresh, PIF packages and data exports (limiter tested; maxima are placeholders, D52) |
| SEC-L8 enumeration at registration | Fixed in the application (tested); still possible directly against the Supabase Auth API (residual) |
| SEC-M2 login and registration abuse | Application throttles added (sign-in tested end to end); CAPTCHA prepared, not active (D12) |
| SEC-M1 no script CSP | Partly: nonce CSP in **report-only** mode with reporting (tested). Not enforced; enforcement needs D49 |
| SEC-M5 supply chain | Partly: `npm audit --audit-level=high` in CI and Dependabot version updates. Branch protection and Dependabot alerts remain D19 |
| SEC-M6 documentation | Corrected (`security-model.md` §1, §3, §4, §7; `schema.md`; `testing.md`) |
| SEC-L10 local Auth config | Local config now has confirmations, templates, TOTP. Hosted settings are D51 |

### CSP measurement (report-only)

Next.js adds the nonce only to scripts rendered for the request. Measured in the e2e test (scripts
carrying the nonce / all scripts; violations reported):

| Page | Nonce | Reported |
|---|---|---|
| `/` (static) | 0/16 | 16 |
| `/register` (static) | 0/19 | 19 |
| `/sign-in` (partial prerender) | 6/16 | 10 |
| `/dashboard` | 12/21 | 9 |
| `/dashboard/products` | 11/21 | 10 |
| `/dashboard/settings` | 15/25 | 10 |

No script carries a wrong nonce, and nothing is blocked. Enforcing this policy now would break
every page. Decision D49.

### Tests added and results (local)

| Suite | Added | Result |
|---|---|---|
| Unit | `selection.test.ts`, `security-stage1.test.ts` | 287/287 passed (23 files) |
| Database, storage, PDF | `membership.test.ts` (11), `rate-limit.test.ts` (3), `auth-security.test.ts` (5), storage size and filename tests (4) | 275/275 passed (21 files) |
| End to end | `auth-security.spec.ts` (8); every registration now confirms through Mailpit; `pif.spec.ts` viewer test uses the selection page instead of backdating | 20/20 passed |
| Lint, format, typecheck, production build, `npm audit --audit-level=high` | | Passed; 0 vulnerabilities |

Mandatory test mapping: direct insertion refused, backdating refused, invitation only for the
intended user, expired and reused tokens refused (DB); several memberships and switching, no
cross-organisation access, forged selection cookie (e2e); password reset and e-mail confirmation
through Mailpit, session revocation, login throttling, cookie flags, CSP headers and violations
(e2e); upload size mismatch (storage); platform admin without `aal2` refused (DB, against Auth).
Registration throttling uses the same tested limiter but has no separate end-to-end test.

### Remaining security findings

- SEC-M1: CSP not enforced (D49).
- SEC-M2 / D12: no CAPTCHA; Auth API enumeration residual.
- SEC-M5 / D19: branch protection and Dependabot alerts.
- SEC-L3 truncation of append-only tables, SEC-L4 concurrent owner demotion, SEC-L5 default
  EXECUTE on `app` functions, SEC-I1–I6: not in Stage 1 scope.
- E-mail links verified on GET (D50).
- Hosted Auth settings not applied (D51; no hosted project used).

### Unresolved decisions

D12, D19, D49 (CSP enforcement), D50 (confirm button), D51 (hosted Auth settings, SMTP), D52
(limit values), plus the earlier register.

### Confirmations

- D37 final generation stays off (`app.feature_flags.pdf_generation` unchanged; tests switch it
  on only inside their own run and off again).
- Real AI stays disabled (mock provider only, synthetic data). Stripe test mode only; no live
  payments.
- No deployment of any kind, no paid service, no CAPTCHA provider, no data deletion. Pricing,
  credits, eligibility, charging, the PDF pipeline, regulatory rules and profiles unchanged.
