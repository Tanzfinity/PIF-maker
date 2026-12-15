# Milestone 6 Stage 1 — closure review

Date: 2026-12-15. Scope: the owner's "Stage 1 Closure Review and Outstanding Decisions" request.
Baseline: Stage 1 commits `987e272` (code) and `411a4f5` (report), CI run 49663483124.

This review has three parts:

- an independent re-review of every Stage 1 fix, reading the code and querying the live local
  database, not relying on tests;
- the missing end-to-end registration throttling test;
- the evidence for decisions D49–D52 and the six Dependabot pull requests.

**Nothing here implements or activates D49–D52.**

Nothing was deployed. Hosted Supabase was not touched. CAPTCHA, CSP enforcement, final generation
(D37), real AI and live payments all stay off. No pull request was merged.

## 1. Summary

| Area | Result |
|---|---|
| SEC-H1, SEC-H1b, selection, cookies | Verified in code and database |
| Recovery and confirmation, admin MFA, upload size, filenames, action limits, enumeration | Verified **with caveats** (§2) |
| Registration throttling e2e test | Added (2 tests). It found an enumeration gap (§3), now fixed |
| New issues | 1 Medium, 1 Low/Medium, 6 Low, 2 Info (§5). Not fixed here; proposed for owner decision |
| Doc discrepancies | 6 found (§6). All corrected in this change |
| Local gate | All passed (§4). CI result in §4 |
| Dependabot | Merge #1, #2, #4; merge #3 after a green re-run; reject #5 and #6 (§8) |

## 2. Verification of the Stage 1 fixes

Method: a separate reviewer read the implementation with no access to the Stage 1 conclusions. It
enumerated grants, policies, triggers and `has_function_privilege` for `anon` and `authenticated`
on the running database. I then checked every claim below against the code myself.

### SEC-H1 — invitation-only membership: **verified**

**Table privileges on `organisation_members`:**

- `authenticated` has SELECT, DELETE and UPDATE (`role` column only).
- It has **no INSERT**. `anon` has nothing.
- Policies: `members_select`, `members_update`, `members_delete`. There is no insert policy.

**Server-set fields.** The trigger `membership_server_fields` sets id, `created_at` and `updated_at`
on insert. On update it refuses any change to id, `organisation_id`, `user_id` or `created_at`.
This blocks org moves, user swaps and backdating, even for the table owner.

**Functions open to clients.** Of the functions `anon` or `authenticated` can execute, none writes
memberships or invitations: they are trigger functions, `app.has_org_role`, `app.shares_org_with`,
`app.now`, and pure helpers. The following are callable by `service_role` only:

- `create_invitation`, `accept_invitation`, `revoke_invitation`
- `create_organisation_with_owner`, `reject_upload`

**Invitation tokens:**

| Property | How it is enforced |
|---|---|
| Token | 256-bit random, stored as SHA-256 |
| `token_hash` | Hidden from clients by column grants |
| E-mail binding | Address compared lower-cased |
| Confirmed address | Required |
| Expiry, revocation, single use | Checked |
| Two simultaneous accepts | Serialised by `FOR UPDATE` plus `unique(organisation_id, user_id)` |
| Owner role | Never invitable (table check and function) |
| Who may create or revoke | Admin or above (`app.require_role`) |

**Existing users.** The last-owner constraint trigger is unchanged, so existing users are not
locked out.

**Caveats (by design, not regressions):**

- An admin can still remove or demote other admins.
- Nothing in the application calls `createInvitation` yet. There is no invite UI.

### SEC-H1b — role isolation: **verified**

`getMemberships` filters on `user_id` (`lib/auth/session.ts:43`). It is the only application query
on `organisation_members`. Every role check derives from it:

- `requireOrgRole`
- `selected.role`
- `actingAs`
- `aiActor`

### Explicit organisation selection: **verified**

`resolveSelection` chooses automatically only when the user has exactly one membership.

- No `memberships[0]` or `.single()` fallback remains.
- Dashboard pages use `currentOrg` or `selectedOrganisation`.
- Products, PIF, documents, business, generation and settings actions use `actingAs`.
- AI and billing use `aiActor` and also match the form's organisation.

A forged `pif_org` cookie selects nothing unless it names one of the user's own memberships. These
are re-read on every request.

### Password recovery and e-mail confirmation: **verified with caveats**

What holds:

- `safeNext` allows only `/dashboard` and `/reset-password`.
- Recovery links always lead to `/reset-password`.
- `signOut({ scope: 'others' })` runs after a password change.

Caveats:

- **Any session can use the reset form.** `/reset-password` and `updatePassword` accept any signed-in
  session, not only a recovery session, and ask for no current password (new issue N2).
- **Revoked sessions keep their access JWT for up to an hour.** Revocation refuses refresh tokens and
  `getUser()` immediately. An access JWT already issued stays valid at the Data API until it expires
  (`jwt_expiry` 3600 s). The security model said otherwise; it is now corrected.
- **Some e-mail templates are not customised.** Only the confirmation and recovery templates use
  token-hash links. The e-mail-change, magic-link and invite templates still use Supabase's default
  flow, and the app has no handler for them. Those flows are not offered yet, so this is a
  functional gap rather than a vulnerability. Recorded in the D51 checklist.
- **Links are verified on GET** (D50). This also enables login CSRF (N1).

### Platform-admin MFA: **verified with caveats — not yet reachable**

`platformAdminDecision` is sound: platform-admin membership, then `aal2` after `getUser()`. It is
tested in the DB tests.

However:

- **`requirePlatformAdmin` has no callers.** No admin route, action or MFA enrolment UI exists.
- **The database does not enforce aal2.** The DB admin functions (`admin_adjust_credits`, job admin
  functions) check `is_platform_admin(p_admin)` only, with the admin id supplied by the caller. They
  are safe today only because they are service-role-only.

The Stage 1 report and the security model presented this control as in force. Both are now
corrected. The Admin Console milestone must route every entry point through `requirePlatformAdmin`.

### Secure cookies: **verified**

Session cookies and `pif_org` are HttpOnly, Secure (outside `next dev`), SameSite=Lax and path `/`.
The browser upload client has no session.

### Upload size verification: **verified with caveats**

What holds:

- At completion, the stored size is compared with the declared size; a mismatch is rejected and
  audited.
- The scan checks the actual byte length again.
- Signed upload URLs use `upsert: false`, and there are no `storage.objects` client policies, so
  nothing can be overwritten after completion.

Caveat: an upload that is started but **never completed** can leave up to 25 MB in quarantine
while declaring 1 byte. It is never counted, and nothing cleans it up (N5).

### Safe download filenames: **verified with caveats**

All four download paths go through `signedDownloadUrl`, which applies `safeFilename`. No route
writes its own `Content-Disposition`. The four paths are:

- documents
- generated PDFs
- PIF packages
- data export (which uses a fixed name)

Caveat: `safeFilename` still allows Unicode bidirectional and format characters (e.g. U+202E). It
also keeps trailing dots and spaces, and can split a surrogate pair at 150 characters. That allows
filename spoofing such as `invoice‮fdp.exe` (N7).

### Action rate limiting: **verified with caveats**

What holds:

- Both limiters fail closed.
- Authentication keys are SHA-256 hashes of the e-mail address or IP.
- Action keys use user or organisation ids.

Caveats:

- **`clientIp` trusts forwarding headers.** It reads `x-vercel-forwarded-for`, then
  `x-forwarded-for`. That is correct on Vercel, which sets those headers. Elsewhere they can be
  forged, which bypasses the per-IP limits (N4).
- **Fixed windows allow bursts.** Up to twice the limit can pass at a window boundary.
- **`rate_limit_buckets` is never purged** (N9).
- **`export` is one bucket per organisation**, shared by PIF packages (viewer) and the GDPR data
  export (admin) (N6).

### Registration enumeration: **verified with caveats (one gap found and fixed, §3)**

Residual risks, unchanged and already known:

- Calling the Supabase Auth API directly with the anon key bypasses the app's masking and throttles
  (needs CAPTCHA, D12).
- There is a small timing difference: a new address sends an e-mail, an existing one does not.

## 3. Registration throttling end-to-end test

`tests/e2e/auth-security.spec.ts`, describe block "registration throttling (Stage 1 closure)".

**Test 1: same answers for existing and unknown addresses.**

1. A confirmed account is registered through the form. That is attempt 1 for its address.
2. That address then gets attempts 2–6. A never-registered address gets attempts 1–6.
3. All attempts are submitted back to back, alternating upper and lower case.

Assertions:

- Attempts 1–5 get the identical neutral answer ("Check your email…", `role=status`) for **both**
  addresses.
- Attempt 6 gets the identical refusal ("Too many attempts…", `role=alert`) for both.
- The shared limiter's bucket (`auth:register:email:<sha256(lower-cased address)>`, table
  `rate_limit_buckets`) holds exactly 6 for each address. This proves case variants hit the same
  bucket and that registration uses the same limiter as sign-in.
- A refused attempt never reaches Supabase Auth: no further message arrives in Mailpit.

**Test 2: legitimate registration still works.** After a different address has been throttled from
the same browser and IP, a new registration completes, the account is confirmed through Mailpit and
the dashboard opens. Its bucket holds 1.

**Gap found and fixed.** Supabase Auth answers differently by account state:

| Address state | Supabase Auth answer to a repeat sign-up | Form message before the fix |
|---|---|---|
| Confirmed account | `user_already_exists` | "Check your email" |
| Unconfirmed or just-registered address, inside the resend interval | 429 `over_email_send_rate_limit` (local 1 s, hosted 60 s) | "Too many attempts" |

So two quick submissions revealed whether an address belongs to a confirmed account. The same
probe works directly against the local Auth API (`200` then `429 over_email_send_rate_limit`
for a new address).

`register` now gives the neutral answer for that code too (`app/(auth)/actions.ts`). Our own
per-address limit still caps attempts, and only the error code is logged.

Side effect: when the **project-wide** e-mail quota is exhausted, Supabase Auth uses the same code.
A new user would then see "Check your email" with no e-mail sent. The log line makes this visible.
Hosted e-mail limits are in D51.

The per-IP limit cannot be exercised end to end, because the local setting is 1000 so that the
suite can run. It is covered by DB `rate-limit.test.ts`.

The test shares one property with the sign-in throttle test: if a run crosses an hourly window
boundary (about 1 % chance), the attempts split across two buckets and the test fails. A re-run
passes. Changing the fixed window to remove this would change limiter behaviour, so it is left for
D52.

## 4. Test results (executed)

Local, on this change:

| Check | Result |
|---|---|
| `npm run lint` | pass |
| `npm run format` | pass |
| `npm run typecheck` | pass |
| Unit | 287 / 287 |
| DB, storage and PDF integration (`test:db`, with ClamAV and stripe-mock) | 275 / 275 |
| `npm run build` | pass |
| End-to-end, new registration tests alone | 2 / 2 |
| End-to-end, full suite (production build, local Supabase, Mailpit) | 22 / 22 (was 20; +2 registration throttling) |
| `npm audit --audit-level=high` | 0 vulnerabilities (also a CI step) |

The first DB run had 16 failures, all in storage and PDF tests. The ClamAV and stripe-mock
containers had not restarted with the container. Started again, all 275 passed. This was not a code
fault.

## 5. Security issues requiring further work (new; none fixed here)

| # | Severity | Finding | Proposed fix | Proposed stage |
|---|---|---|---|---|
| N1 | **Medium** | **Login CSRF through `/auth/confirm` GET.** An attacker sends a victim a confirmation or recovery link for the attacker's own account; the victim is silently signed in to the attacker's organisation and may upload confidential formulations there | D50: confirm page with a POST button that names the account being signed in to | Before public sign-up |
| N2 | Low/Medium | **Password change from any session.** `/reset-password` and `updatePassword` accept any session without the current password; with `scope:'others'` a stolen session can take the account over and keep it | Require a recovery session (AMR `recovery`/`otp` within minutes) or the current password; also offer "sign out everywhere" | Stage 2 |
| N3 | Low | **Targeted sign-in lockout.** The per-address sign-in bucket counts attempts before the password check, so anyone can keep a known address out of password sign-in (reset still works) | Key on address + IP, plus a higher address-only ceiling (D52) | Stage 2 |
| N4 | Low | **Per-IP limits trust forwarding headers.** Off Vercel, `x-forwarded-for` can be forged; it also lets unauthenticated `/api/csp-report` grow `rate_limit_buckets` | Trust only `x-vercel-forwarded-for` in production; document this | Stage 2 |
| N5 | Low | **Abandoned quarantine uploads** escape the storage quota (25 MB × 60 per hour per organisation) | Count the reserved size at begin; clean-up job for stale quarantine objects (no customer data is deleted: only unfinished uploads) — needs owner approval as a deletion policy | Recovery and storage stage |
| N6 | Low | **Shared `export` bucket.** A viewer requesting packages can use up the organisation's quota and block the admin's GDPR data export | Separate `package` and `data-export` buckets (D52) | Stage 2 |
| N7 | Low | **`safeFilename` allows bidi/format characters**, trailing dots and spaces, and can split a surrogate pair | Strip `\p{Cf}`, trim trailing dots/spaces, cut on code points | Stage 2 |
| N8 | Info | **Duplicate open invitations** are possible when two are created at once (no unique open-invitation index) | Partial unique index `(organisation_id, lower(email)) where open` | With invitation UI |
| N9 | Info | **Rate-limit rows are never purged** | Periodic purge of expired windows (housekeeping job) | Stage 2 |
| N10 | Info | **DB admin functions trust the admin id they are given and do not check `aal`** | Admin Console: call `requirePlatformAdmin` at every entry; consider passing `aal` into the functions | Admin Console |

## 6. Documentation versus implementation (all corrected in this change)

1. `docs/security/security-model.md` had two `## 7` headings. The Stage 1 section is now **§10**.
2. The security model said revoked sessions' access tokens "stop working". Corrected: they last
   until their expiry (1 h).
3. The security model and the Stage 1 report presented platform-admin `aal2` as in force.
   Corrected: the decision function is implemented and tested, but there is no entry point yet, and
   the database does not check `aal`.
4. The `/reset-password` comment said the page serves only recovery. Corrected to state that it
   accepts any session (N2).
5. `docs/database/schema.md` listed `organisation_invitations` writes as "Admin+". Corrected:
   customers have no write grant; admins act only through service-role functions.
6. Registration throttling was not covered end to end. It now is.

## 7. Decisions D49–D52 (evidence and recommendations — nothing implemented)

### D49 — CSP architecture

Measured on the production build. Inline scripts are the React Server Components payload
(`self.__next_f.push(…)`).

| Page | Rendering | Scripts | External | Inline | With nonce |
|---|---|---|---|---|---|
| `/` | static | 16 | 8 | 8 | 0 |
| `/pricing` | static | 15 | 7 | 8 | 0 |
| `/register` | static/PPR shell | 19 | 9 | 10 | 0 |
| `/sign-in` | dynamic | 16 | 10 | 6 | 6 |
| dashboard pages (Stage 1, signed in) | PPR | 21–25 | — | — | 11–15 |

**Third-party scripts:** none. Stripe uses hosted Checkout by redirect, there are no analytics, and
there are no `<Script>` components.

**What Next.js 16 documents:**

- Nonces need the page to be **rendered per request**. Static pages "are generated at build time,
  when no request or response headers exist — so no nonce can be injected".
- The alternative is **experimental** Subresource Integrity (`experimental.sri`). Its stated
  limits: experimental, App Router only, build time only, and it "cannot handle dynamically
  generated scripts".
- SRI adds `integrity` hashes to **external** files. It does not produce hashes for the inline
  payload scripts, which are half the scripts on every page.
- A hash-based policy would therefore still need `'unsafe-inline'`, or hashes for every inline
  script of every build. Pages with streamed dynamic parts (dashboard, PPR) emit inline scripts
  whose content changes per request, so they **cannot be hashed at all**.

| Criterion | A. Nonce, every page rendered per request | B. Hash/SRI |
|---|---|---|
| Static pages | Covered (become dynamic) | External files covered; inline payload not covered without extra tooling |
| Prerendered and PPR pages | Covered (shell rendered per request) | Dynamic inline parts not hashable |
| Dynamic pages | Covered (already works) | Needs nonces anyway |
| Next.js support | Documented, stable | Experimental; may change or be removed |
| Third-party scripts | None today; `strict-dynamic` lets trusted loaders add more | Each would need a hash |
| Caching and performance | Static HTML no longer served from the CDN cache; each page view is a function call (fra1). JS/CSS assets stay cached. At this product's scale the extra function time is small, but it is a recurring cost | Keeps static caching |
| Security | Strong: per-response nonce plus `strict-dynamic`; blocks injected inline script and inline handlers | Weaker in practice: inline payload forces `'unsafe-inline'` or a fragile per-build hash list |
| Maintenance | One switch (`await connection()` in the root layout, or the dynamic marker pattern), the existing proxy, and an e2e assertion that every page carries the nonce | Experimental flag, a post-build hash extractor, and a hybrid with nonces for dynamic pages |

**Recommendation: A, nonce-based with per-request rendering for every HTML page.**

- It is the only option that covers all pages with a supported mechanism, and the proxy and report
  endpoint already exist.
- The cost is losing static HTML caching for marketing pages. That is acceptable at this scale, and
  can be revisited if traffic grows.

Sequence:

1. Render per request.
2. Extend the e2e test to require a nonce on **every** script of every page (including `/`,
   `/pricing`, `/register`).
3. Run report-only and collect zero violations through a full e2e run and a manual pass.
4. Only then switch the header to enforcing, behind a configuration flag so it can be reverted.

**Not done here; the policy stays report-only.**

### D50 — e-mail link verification

Proposal: `/auth/confirm` (GET) shows a page saying "Confirm your e-mail address for
`a•••@example.com`" or "Reset the password for …", with one button. Only the POST from that page
calls `verifyOtp`. The GET does not consume the token.

| Aspect | Effect |
|---|---|
| Token expiry | Unchanged: `otp_expiry` 3600 s, enforced by Supabase Auth at verification. The page can say "this link expires one hour after it was sent" but cannot read the expiry before verifying (verification consumes it) |
| Replay | Unchanged: `verifyOtp` is single use. The POST carries the token hash in the body (not logged or put in history), with Next.js server-action origin checks against cross-site posting |
| Automated mail scanners | Fixed: scanners fetch GET links but do not submit forms, so reset links stop being used up and confirmations happen only when the person acts |
| Login CSRF (N1) | Mitigated: a victim is no longer signed in silently. The page should state which account will be signed in. The masked address cannot be shown before verification, because the token hash does not reveal it. So the page shows a generic warning ("You are about to sign in to the account this link was sent to. If you did not ask for it, close this page") and, after verification, the dashboard shows the account address prominently |
| Account recovery | Slightly better: links survive scanners. One more click for users. No change to who can recover. N2 (require a recovery session for the password form) should ship with it |
| Supabase compatibility | Uses the same token-hash templates; only the route changes (GET renders, POST verifies) |

**Recommendation:** adopt, together with N2, before any public sign-up. This is Stage 2 work if
approved.

### D51 — hosted Supabase Auth configuration checklist (preparation only; nothing changed)

To apply to the hosted project (Frankfurt) when hosted testing is approved:

1. **URLs:** Site URL = production origin; redirect allow-list = exactly
   `<origin>/auth/confirm` (plus the preview origin only if preview is approved). No wildcards.
2. **Sign-up:** e-mail confirmations **on**; "secure e-mail change" (double confirm) **on**; "secure
   password change" **on**; anonymous sign-ins **off**; manual linking **off**.
3. **Passwords:** minimum length 12; leaked-password protection **on** (check plan availability; it
   is a paid-plan feature). If `password_requirements` is set, first test that an existing address
   and a new address with a weak password get the same answer. Otherwise the form leaks
   existence (§3 pattern).
4. **E-mail templates:** confirmation and recovery copied from `supabase/templates/*.html`
   (token-hash links). Also replace the email-change, magic-link, invite and reauthentication
   templates with token-hash links, or disable those flows.
5. **OTP and links:** expiry 3600 s; resend interval (`max_frequency`) 60 s.
6. **SMTP:** a production provider (paid; with D16) with an EU data location, SPF, DKIM and DMARC
   on the sending domain, and a project-level `email_sent` limit sized to sign-ups plus resets
   (start at 100/hour).
7. **Auth rate limits** (per IP): sign-ups and sign-ins 30 per 5 min; token verifications 30 per 5
   min; token refresh 150 per 5 min. Review with D52.
8. **MFA:** TOTP enrol and verify **on**; maximum factors 10. Platform admins enrol before the Admin
   Console goes live.
9. **Sessions:** JWT expiry 3600 s (or lower, e.g. 900 s, to shorten the post-revocation window
   noted in §2); refresh-token rotation **on** with a reuse interval of 10 s; consider a
   session time-box and an inactivity timeout.
10. **CAPTCHA:** leave **off** until D12 is approved. When approved, configure the same provider in
    Auth and set `CAPTCHA_PROVIDER`.
11. **Keys:** service-role (secret) key only in Vercel server environment variables; never in the
    browser, the repository or CI logs. Rotate the JWT secret and keys if they were ever exposed.
12. **Verification after applying:** run the Stage 1 e2e auth suite against a non-production hosted
    project with a test mailbox before any customer use.

### D52 — rate limits

Every configured limit:

- **Provisional:** the current value. Nothing is approved for production.
- **Recommended:** my proposal, which still needs owner approval.

| Limit (key) | Where | Current (provisional) | Expected legitimate use | Abuse prevented | Recommended |
|---|---|---|---|---|---|
| Sign-in per address `auth:signin:email` | `AUTH_LIMITS.signInPerEmail` | 10 / 15 min | 1–3 attempts | Password guessing on one account | 10 / 15 min per **address+IP**, plus 50 / hour per address (N3) |
| Sign-in per IP `auth:signin:ip` | `RATE_LIMIT_AUTH_PER_IP` | 60 / 15 min | A few users per office or NAT | Credential stuffing across accounts | 60 / 15 min (keep); trust only Vercel's header (N4) |
| Registration per address `auth:register:email` | `AUTH_LIMITS.registerPerEmail` | 5 / hour | 1, occasionally 2 | E-mail bombing a victim with confirmations | 3 / hour |
| Registration per IP `auth:register:ip` | `RATE_LIMIT_AUTH_PER_IP` | 60 / 15 min | Rare | Mass account creation | 20 / hour |
| Reset per address `auth:reset:email` | `AUTH_LIMITS.resetPerEmail` | 5 / hour | 1–2 | E-mail bombing, mail cost | 3 / hour |
| Reset per IP `auth:reset:ip` | `RATE_LIMIT_AUTH_PER_IP` | 60 / 15 min | Rare | Enumeration attempts, mail cost | 20 / hour |
| Password change per user | `AUTH_LIMITS.passwordUpdatePerUser` | 5 / hour | 1 | Abuse of a hijacked session | 5 / hour (keep) |
| CSP reports per IP | `app/api/csp-report` | 300 / 10 min | Bursts while report-only | Log and DB flooding | 300 / 10 min while report-only; 60 / 10 min once enforcing |
| Checkout per organisation | `CHECKOUT_ATTEMPTS_PER_HOUR` | 20 / hour | 1–3 | Stripe API abuse | 20 / hour (keep) |
| Uploads per organisation | `UPLOADS_PER_HOUR` | 60 / hour | 10–30 when preparing a PIF | Storage and scanner abuse | 60 / hour, plus a daily byte quota (N5) |
| Draft previews per organisation | `PREVIEWS_PER_HOUR` | 120 / hour | 5–20 | Chromium CPU | 60 / hour |
| Signed downloads per user | `DOWNLOADS_PER_HOUR` | 300 / hour | 10–50 | Repeated re-hashing of 25 MB files | 120 / hour |
| Completeness refreshes per user | `COMPLETENESS_REFRESHES_PER_HOUR` | 600 / hour | Tied to editing | CPU and DB load | Keep 600 until measured in Stage 2 load tests |
| Exports per organisation (packages **and** data export) | `EXPORTS_PER_DAY` | 20 / day | 1–5 | ZIP and storage cost | Split: packages 20 / day; GDPR data export 3 / day in a separate bucket (N6) |
| PIF package jobs per organisation | `PIF_EXPORTS_PER_HOUR` | 30 / hour | 1–5 | Job-queue flooding | 10 / hour |
| AI runs per organisation | `AI_RUNS_PER_HOUR` (plus monthly budgets) | 30 / hour | — (AI disabled) | Cost | Unchanged; decided with AI activation |
| Free re-renders per record | `FREE_GENERATIONS_PER_RECORD_PER_DAY` | 10 / day | — | — | **Out of scope:** charging-adjacent; not changed |
| Supabase Auth (hosted) | dashboard | see D51 item 7 | — | Direct Auth API abuse | D51 values |

All application windows are fixed windows, so twice a limit can pass across a boundary. A sliding
window or token bucket is a possible Stage 2 refinement. It is not needed for the values above.

## 8. Dependabot pull requests (reviewed; none merged)

Facts were taken from each PR's release notes, the CI check runs on its head commit (re-checked
here), the local `node_modules` peer ranges and `npm audit`.

- Node runtime is 22: CI `node-version: 22`, local v22.23.5, README.
- There is no `engines` field or `.nvmrc`, and `vercel.json` sets no Node version.
- Every current CI run warns that the v4 actions run on the deprecated Node 20.

| PR | Package / action | Current → proposed | CI | Security / maintenance benefit | Breaking changes | Compatibility risk here | Tests required | Recommendation |
|---|---|---|---|---|---|---|---|---|
| tanzfinity/pif-maker#1 | actions/checkout | v4 → v7 (7.0.1) | pass / pass | No advisory. Node 24 runtime; removes the deprecation warning | v6: credentials kept in a separate file. v7: blocks fork checkout for `pull_request_target` and `workflow_run`; ESM | Low: CI uses only `push` and `pull_request` | Full CI (green) | **Merge**. Separately consider `persist-credentials: false` |
| tanzfinity/pif-maker#2 | actions/upload-artifact | v4 → v7 (7.0.2) | pass / pass | No advisory. Node 24 runtime | v7: ESM and a new `archive` input (default unchanged) | Low: `pif-samples` directory upload, retention 30 days, unchanged by default | Full CI. Check that the artifact appears | **Merge** |
| tanzfinity/pif-maker#3 | actions/setup-node | v4 → v7 | push **fail** / PR pass | No advisory for us. Node 24 runtime; action's own undici override | v7: ESM. Earlier majors changed automatic caching (we set `cache: npm` explicitly) | Low. The push-event failure was `supabase start` "port 54322 already in use", after install, lint, typecheck and unit tests had passed: a runner flake, not this change (not proven) | Re-run; require green on both events | **Merge after a green re-run** |
| tanzfinity/pif-maker#4 | tailwindcss + @tailwindcss/turbopack | 4.3.3 → 4.3.5 | pass / pass | Bug fixes (color-mix crash, performance) | None (patch) | Low; lockfile dedupes lightningcss. Small visual differences possible | Full CI (green); visual check of the dashboard and PDF templates | **Merge** |
| tanzfinity/pif-maker#5 | @types/node | 22.20.8 → 26.6.12 | pass / pass | None (types only) | Types for Node 26 APIs | **Mismatch:** the runtime is Node 22, so typecheck would accept APIs that do not exist at runtime. Conflicts with #4 in the lockfile | — | **Reject**. Move only with a deliberate runtime upgrade; add a Dependabot ignore rule for `@types/node` majors |
| tanzfinity/pif-maker#6 | typescript | 5.9.3 → 7.0.2 | **fail / fail** | None | Major: native compiler (TS 7) | **Blocking:** `npm ci` fails with ERESOLVE. `eslint-config-next@16.5.1`, `typescript-eslint@8.76.0` and `@typescript-eslint/typescript-estree` require `typescript >=4.8.4 <6.1.0` | — | **Reject (defer)**. Revisit when those packages allow 7.x; add an ignore rule for `typescript` majors |

**Not verified:**

- the Vercel Node runtime version;
- checkout v7's `persist-credentials` default, beyond the release notes;
- setup-node v5/v6 notes (truncated in the PR body);
- TS 7 behaviour with Next's type checking.

**Proposed follow-up (not done; needs approval):** a separate change that pins Node 22 in
`engines` or `.nvmrc` and adds the two Dependabot ignore rules.

## 9. Remaining risks carried forward

- **CSP not enforced** (D49).
- **No CAPTCHA**, so enumeration and abuse through the Auth API remain (D12).
- **Login CSRF and link scanners** (N1, D50).
- **Password form accepts any session** (N2).
- **Platform-admin MFA not reachable until the Admin Console exists**, and not enforced in the
  database (N10).
- **Branch protection not configured** (D19).
- **Hosted Auth settings not applied** (D51).
- **Limits are provisional** (D52).
- **Low findings N3–N9.**
- SEC-L3, SEC-L4, SEC-L5 and SEC-I1–I6 remain as in the Milestone 6 security assessment.

## 10. Boundaries respected

Not done in this review:

- Stage 2 not started.
- No production or preview deployment.
- Hosted Supabase unchanged.
- CAPTCHA off.
- CSP report-only.
- No Dependabot pull request merged, approved or commented on.
- D37 off.
- Real AI off.
- Stripe in test mode only.
- No pricing, credit, eligibility or billing change.
- No data deletion.
- No purchases.

Only synthetic local accounts were used.
