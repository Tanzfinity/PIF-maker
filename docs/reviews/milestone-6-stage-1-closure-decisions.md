# Milestone 6 — Stage 1 closure decisions: implementation report

**Date:** 2026-12-16 · **Scope:** owner's "Stage 1 Closure Decisions and Authorisation" (D49–D53,
N1, N2, N3–N10 assignment, Dependabot pull requests). Stage 2 starts only after this change is
green in CI.

Nothing was deployed. The hosted Supabase project, SMTP, CAPTCHA, CSP enforcement, AI, final
generation (D37), live payments, pricing, credit and regulatory rules are unchanged.

## 1. N1 / D50 — explicit e-mail link confirmation

- `app/auth/confirm/route.ts` (verified the token on GET) is removed.
- `app/(auth)/auth/confirm/page.tsx` only checks the parameters' shape and shows a button. Opening
  the link consumes nothing and signs nobody in. The page is `noindex` and sends no referrer.
- The button posts to the server action `confirmLink` (`actions.ts`). Server actions accept only
  same-origin POSTs, so another site cannot submit it. Token expiry (1 h), single use and replay
  refusal stay with Supabase Auth `verifyOtp`.
- If someone is already signed in, the page names their account and warns that continuing
  switches account (login-CSRF mitigation).
- Tests (e2e, against Mailpit): three automated GETs leave the address unconfirmed and the link
  usable once; a signed-in victim who opens an attacker's confirmation or reset link sees the
  warning and stays in their own organisation; reuse and forged tokens go to the error page.

## 2. N2 — password change needs a recovery session or the current password

- `lib/auth/recovery.ts`: a recovery session is a JWT whose `amr` has `otp`/`recovery` no more than
  15 minutes old, **and** whose `session_id` equals the HttpOnly `pif_recovery` marker set by the
  confirm action for a recovery link.
- Any other session must give the current password. It is checked by `signInWithPassword` on an
  isolated, non-persisted client (`lib/auth/password-change.ts`), after the per-user throttle.
- After the change, the marker is cleared and every other session is signed out
  (`signOut({ scope: 'others' })`). Supabase Auth itself ends every session except the one that
  changed the password; when the isolated session made the change, the browser is moved onto it
  first, so the person stays signed in. (CI run 49682112986 caught the browser being signed out
  intermittently before this fix; the test now reloads a page after the change.)
- Tests: unit (marker, method, age, clock skew); e2e for an ordinary session (wrong password,
  removed field, correct password; the other session is revoked; the new password works); a stolen
  session with a forged marker equal to its own id; a genuine marker copied from the owner's
  recovery session.

## 3. D49 — nonce coverage (CSP stays report-only)

- `cacheComponents` and `partialPrefetching` are off; the root layout awaits `connection()`. Every
  route is now dynamic (`ƒ` in the build output), so every script carries the request nonce.
- The e2e test checks 22 pages: public, error, `/auth/confirm` and signed-in pages, including a
  product, a formulation and a PIF's wizard, versions, preview and assistant. On every page each
  script has the request's nonce, the nonce is unique, the response is `no-store` and **zero**
  violations are reported. An injected inline handler is still reported.
- Measured cost (local production build, p50 of repeated requests): `/` 4.2 → 7.8 ms, `/register`
  3.7 → 9.2 ms, `/sign-in` 13.7 → 7.9 ms (it was already partly dynamic). On Vercel every page view
  becomes a function invocation and nothing is served from the CDN cache; estimate this against
  plan limits before launch.
- Side effect found and fixed: with per-request rendering, React's automatic form reset cleared
  the e-mail field after a failed sign-in. `AuthForm` now keeps non-password values (passwords
  are still cleared); `foundation.spec.ts` checks it.
- Enforcement is **not** switched on: it waits for a full verification and your approval.

## 4. D51 — hosted Auth checklist (preparation only)

`docs/security/hosted-auth-checklist.md`. It now includes the D50 requirement that templates link
to the `/auth/confirm` page, not to Supabase's `/verify` endpoint. Nothing applied.

## 5. D52 — rate limits

- Provisional values only. Completeness refresh limits stay provisional pending measurements.
- PIF package exports (`EXPORTS_PER_DAY`) and GDPR data exports (`DATA_EXPORTS_PER_DAY`, default 3)
  now use separate buckets (`lib/security/action-limits.ts`); DB test `action-limits.test.ts`.
- Fixed-window burst behaviour documented (`security-model.md` §4): up to twice the limit across
  a window boundary.
- The other recommended values are **not** applied yet. No pricing, eligibility or charging change.

## 6. D53 — Node and Dependabot

- `.nvmrc` = 22; `package.json` `engines.node` = `>=22 <23` (lockfile root updated to match).
- `.github/dependabot.yml` ignores semver-major updates of `typescript` and `@types/node`.
- No automatic merging is configured.

## 7. N3–N10

Recorded and assigned in `docs/decisions/0001-open-decisions.md` ("Stage 1 closure findings").
N3 before public registration, N4 before hosted deployment, N5 needs a retention and clean-up
policy (no deletion without approval), N6 done (separate export buckets), N7 Stage 3, N8 with the
invitation UI, N9 Stage 2/3 housekeeping, and N10 before the Admin Console is operational.

## 8. Dependabot pull requests (processed one at a time, CI after each)

| PR | Change | Action | CI after merge |
|---|---|---|---|
| tanzfinity/pif-maker#1 | actions/checkout 4 → 7 | Merged (squash `8ab1b4d`) | run 49676733699 — success |
| tanzfinity/pif-maker#2 | actions/upload-artifact 4 → 7 | Merged (`fadef6b`) | run 49678414445 — success |
| tanzfinity/pif-maker#3 | actions/setup-node 4 → 7 | Rerun of its failed check succeeded first; merged (`e6ef46d`) | run 49679504423 — success |
| tanzfinity/pif-maker#4 | tailwindcss, @tailwindcss/turbopack 4.3.3 → 4.3.5 | Visual verification, then merged (`d89f513`) | run 49681158240 — success |
| tanzfinity/pif-maker#5 | @types/node 22 → 26 | Closed (rejected; ignored by D53) | — |
| tanzfinity/pif-maker#6 | typescript 5.9 → 7.0 | Closed (rejected; ignored by D53) | — |

Visual verification of #4: both versions built side by side from the same commit. Compiled CSS
differs in one line only: Tailwind's Safari detection query for the placeholder colour fallback
(`margin-trim: inline` → `block`), which Chromium does not use. Screenshots of 11 pages (home,
sign-in, register, forgot-password, confirm, dashboard overview, products, credits, settings,
business, PIF library), taken signed in with a synthetic local account, were **pixel-identical**.

The merges went straight into `claude/trusting-newton-z6kose`, which is the repository's default
branch and the target of the Dependabot pull requests.

## 9. Tests executed locally (before commit)

Lint, Prettier check, TypeScript: pass. Unit: 293 tests (24 files) pass. Database: 277 tests
(22 files) pass. Production build: pass, all routes dynamic. E2E: 26 tests pass (after the form
fix; foundation spec rerun after the added assertion: 4/4). `npm audit --audit-level=high`:
0 vulnerabilities.

## 10. Deviations and open points

- D49 needed a rendering-architecture change (no static or partially prerendered pages). Measured
  above. It is reversible by restoring the two `next.config.ts` flags and the layout.
- D52 values other than the export split are not applied (provisional, as instructed).
- A user who reads the account-switch warning and still presses the button does switch account.
  That is the user's own action, not a forged request.
- An access token issued before a password change stays valid at the Data API until it expires
  (`jwt_expiry` 3600 s); see the D51 checklist.
