# PIF Studio — Batch 2C Production Readiness Assessment and Implementation Blueprint

Phase 1: independent assessment (read-only). Prepared 2026-12-21.

**Revision 2 (Batch 2C-0, 2026-12-21; documentation only).** Revision 1 is the read-only assessment delivered to the owner (SHA-256 `0800f713f57418dccaaabe22e7c295c5f2e43c46a86117a4db312e11ba2ff93c`). Revision 2 changes only these parts:
- it records the owner's decisions D79–D88, the confirmation that migrations 3880 and 3890 are accepted in the implementation baseline, and the new requirement for administrator-granted credits (§3A.1);
- it adds a status for each risk (§4.1) and updates §5, §7, §9 and §10 to match.

**Revision 3 (2026-12-22; documentation only).** It updates facts that changed after Revision 2 and corrects errors:
- the repository is private and `main` exists (§1 item 11, §4.1, §5, §7, §9, §10); the original finding and risk rows R-10 and R-20 keep their Revision 1 wording;
- Batch 2C-0 is accepted and integrated, and stages 2C-0b, 2C-0c and 2C-0d are added to §7;
- the cost totals are recalculated from the items in §8; no price was re-checked;
- the migration 3890 row in §2 no longer says that the register calls it "not accepted";
- **errata, code references:** the refusal of a scanner on Vercel is at `lib/config.ts:182` (not 249-255), the production refusal of the mock AI provider is at `lib/config.ts:173` (not 240-246), and the report-only CSP header is at `proxy.ts:21,48` (not 22,49). "§3A" and "§3A.1" mean the headings "A." and "A.1" in section 3. The findings are unchanged.

**Revision 4 (2026-12-31; documentation only).** The owner approved London (`eu-west-2`) on the Free plan for the current staging Supabase project (ADR 0002, Amendment 1 to §3). Where this document places **staging** in Frankfurt or `eu-central-1`, or on a Pro plan (§3, §6, §7 stage 2C-1, §8, §9), that is superseded for this project. The text there is not changed. The production region is unchanged.

The evidence, findings and risk IDs R-01 to R-27 are unchanged. Where Revision 1 recommended something the owner has now decided, the text says so. The wording "I" refers to the assessor of Revision 1. The decisions are recorded in `docs/decisions/0001-open-decisions.md` ("Batch 2C-0 owner decisions"). **No decision here authorises implementation**: each stage needs its own authorisation.

Baseline: `Tanzfinity/PIF-maker`, branch `batch-2b-app-ui`, commit `fe5145123b2715eb91491df187ce3c3b721a0278`, CI run 50797731908. Inspected read-only in the existing worktree `/home/user/pif-batch2b`, which is clean at that commit. Nothing in the repository, GitHub, Supabase, Vercel or Stripe was changed. No infrastructure was started. No hosted system (Supabase, Vercel, Stripe dashboard) was inspected: I have no access, and none was requested.

Evidence labels used throughout:

| Label | Meaning |
|---|---|
| **VERIFIED** | Implemented in code and exercised by tests that ran in CI |
| **IMPL-UNVERIFIED** | Implemented in code, but never run in a hosted environment, or never tested |
| **DOC-ONLY** | Described in documentation, not implemented |
| **OPEN** | Unresolved decision or finding |
| **BLOCKER** | Must be resolved before production launch |

---

## 1. Executive summary

**PIF Studio is not production-ready, and is not close to it.** The core is unusually strong for its stage:

- organisation isolation and RLS, with a permission matrix for every table, role and command;
- an immutable credit ledger with idempotent, concurrency-safe consumption;
- verified Stripe webhooks with fetch-on-event;
- immutable, hashed originals;
- a hardened job queue;
- MFA-pinned platform-admin wrappers.

All of this is tested: unit 598, database 774, E2E 51, o1-migration 35, all in CI.

However, **every one of these controls has been verified only on local disposable stacks and in CI**. No hosted Supabase project, Vercel deployment, hosted cron, hosted Auth configuration, live email, hosted scanner or serverless Chromium has ever run.

**Launch blockers (headline):**

1. **There is no hosted environment at all.**
   - No staging or production Supabase project, and no Vercel project or deployment.
   - No hosted migration has ever been applied.
   - The 5-minute cron needs a paid Vercel plan (Hobby allows daily crons only and forbids commercial use).
2. **No backups and no disaster recovery** (REC-H1, D42). `docs/operations/backup-restore.md` does not exist.
3. **No error monitoring or alerting** (D47). Logging is `console.*` only.
4. **The Platform Admin Console does not exist.**
   - Only the database layer exists: five MFA-pinned privileged wrappers (migration 3880) and the Batch 1 least-privilege changes (migration 3890).
   - There is no `/admin` route, no admin roles, no read-access audit and no document-access grant.
   - N10 is open. The milestone documents call the console "mandatory before launch".
5. **Uploaded documents can never become available on a hosted deployment.**
   - Any scanner other than `none` is refused on Vercel (`lib/config.ts:249-255`).
   - No hosted scanner exists (D4).
   - Uploads are still accepted into quarantine, so they consume quota and never release.
   - There is no upload kill switch.
6. **PDF generation cannot run on Vercel.**
   - There is no serverless Chromium (no `@sparticuz/chromium`; D36 / REL-H1).
   - The switch is off (D37).
   - Templates and regulatory profiles have had no professional review.
   - There is a probable packaging defect: the ICC profile is read at run time but not traced into the function bundle.
7. **No live transactional email provider** (D31).
   - Only the `none` and `mailpit` transports exist.
   - Supabase Auth has no SMTP configured, so on hosted Supabase the default mailer is not usable for production.
8. **Billing is not live-ready.**
   - Stage 7.4b is **not accepted**.
   - F-14 is unresolved: a re-delivered `change_pending` invoice can grant an allowance, and refunds or lost disputes then leave those credits usable.
   - OD-2b and X-D0 to X-D13 are open.
   - D64-A live prices need re-approval.
   - T1–T10 (tax) and A1–A8 (accountant questions) are unanswered.
   - D30 legal wording is outstanding.
   - The live catalogue must be linked in a database with no test-mode history.
9. **Legal and company identity is entirely missing** (D30).
   - Terms, privacy, cookies and the regulatory disclaimer are placeholders.
   - There is no company name, number, registered address, support contact, ICO registration or VAT status anywhere.
10. **Security hardening is incomplete.**
    - The CSP is report-only.
    - CAPTCHA is off (D12), and public sign-up is blocked until it is on.
    - N3, N4, N8 and N9 are open.
    - The hosted Auth checklist (D51) and AV-4 have not been run.
    - No penetration test (D46).
11. **New finding: the GitHub repository is public.**
    - The repository's own documents still describe it as private (`docs/security/repository-protection.md:12`, `.github/workflows/soak.yml:5-10`).
    - The six owner-supplied reference composites in `docs/design/references/*.png` are therefore published. `docs/design/image-credits.md:15-17` says the crops taken from them have unknown origin and rights and are "not for publication".
    - The whole threat model, the open findings and the admin recovery procedure are public.
    - The default branch has no branch protection.
    - *Update 2026-12-22:* the repository is now **private** (D85 carried out on 2026-12-21). Copies made while it was public cannot be excluded. The default branch and `main` still have no protection.

**Overall:**

- **Realistic path:** 10 implementation stages after a documentation-only decision-closure stage.
- **Delivery estimate:** about 10–16 weeks of supervised Claude Code work. This depends heavily on how quickly the owner supplies decisions and legal, company and accountant inputs.
- **Recurring infrastructure (estimates; VAT excluded; current provider prices not re-checked):** about **£62–£115 per month** minimum, or **£146–£207 per month** with point-in-time recovery, or **£146–£228** if Sentry is added as well, plus Stripe transaction fees (section 8).
- **One-off professional costs dominate:** legal, accountant, regulatory template review and penetration test, roughly £4,300–£15,000 (section 8).

**Owner decisions recorded in 2C-0 (Revision 2):** D79–D88 (§5); migrations 3880 and 3890 accepted in the implementation baseline, with no hosted verification. *Update 2026-12-22:* the repository is private (D85 carried out).

**Recommended first implementation stage:** **2C-1, the hosted staging environment.** It needs owner approval of paid accounts. Most remaining verifications (AV-4, hosted Auth, hosted cron, serverless Chromium, scanner, email) cannot be done without it.

It should be preceded by **2C-0, decision closure and documentation reconciliation**. 2C-0 is documentation only and needs no infrastructure (section 10).

---

## 2. Existing architecture: what is actually implemented and verified

| Area | Status | Evidence |
|---|---|---|
| Organisation isolation, RLS on every customer table, permission matrix (table × role × command) | **VERIFIED** (CI) | Migrations 0500, 2200–2300; database suite 774/774 |
| Explicit organisation selection; owner/admin/editor/viewer roles | **VERIFIED** | M6 Stage 1; E2E |
| Auth flows: e-mail confirmation, reset, session revocation, enumeration-safe messages, throttling, cookie flags | **VERIFIED locally**; hosted Auth settings **DOC-ONLY** checklist (D51) | `supabase/config.jsonc` is local only; `docs/security/hosted-auth-checklist.md` |
| Credit engine: two balances, immutable ledger, reservation → commit, idempotency, lock order, lots (7.1/7.2) | **VERIFIED** | `docs/billing/credit-engine.md`; database suite; D-R3-4 22/22 |
| Stripe test mode: signed webhooks (300 s tolerance), `begin/finish_stripe_event` idempotency, fetch-on-event, server price check, D28 duplicate block, refunds (D6), disputes (D8), reconciliation, R-opt | **VERIFIED** with fakes and stripe-mock; one real test-mode run (M4, P14) | `lib/payments/*`, `docs/billing/stripe.md` |
| Plan changes at renewal (7.4b), O-1 invoice classification | **IMPL-UNVERIFIED for acceptance**: Stage 7.4b **NOT ACCEPTED**; switch `plan_changes` off | CLAUDE.md status entries |
| Uploads: quarantine → scan job → magic-byte type check → SHA-256 → server-side copy to `documents/{org}/{id}/{sha256}`; D20 overwrite guard; 60 s signed URLs; download re-hash | **VERIFIED locally** with ClamAV; **hosted scanning is impossible** (refused on Vercel) | `lib/documents/scan.ts`, `lib/storage/*`, migration 1100 |
| Job queue: leases, deadlines, inline reap, lanes, dead-letter with credit release | **VERIFIED locally** including soaks; **hosted cron never run** | Stage 4 acceptance record (conditions) |
| PDF engine: two-pass Chromium, PDF/A-2b + PDF/UA-1 post-processing, veraPDF in CI, export ZIP with byte-identical originals | **VERIFIED locally/CI**; **cannot run on Vercel** (no serverless Chromium); switch `pdf_generation` off | `lib/pdf/*`, `docs/architecture/pdf-engine.md` |
| AI core: gate default off, consent scopes, CPSR exclusion triggers, per-organisation cost ceiling, mock provider | **VERIFIED with mock**; OpenAI adapter **never called**; activation checklist items 1–8 "not started" | `lib/ai/*`, `docs/security/ai-data-processing.md` §9 |
| Platform admin identity: 5 `authenticated`-only wrappers, aal2 + pinned TOTP + live `auth.sessions`, `admin.privileged_call` audit, append-only `platform_admin_changes` | **VERIFIED locally** with real Auth/TOTP (N10-1 accepted) | Migration 3880 |
| Service-role least privilege (M-1), audit-row protection (M-2), M-3, L-1 page gate | **VERIFIED in CI**, included in the accepted Batch 2 and 2B baselines; the register records it as accepted in the implementation baseline (corrected in 2C-0); **no hosted verification** | Migration 3890 |
| Admin Console UI, admin roles, read audit, document-access grant | **DOC-ONLY** design (`milestone-6-implementation-plan.md` §3) | No `app/**/admin` |
| Invitations | **Database functions only** (service-role-only, caller-supplied actor). Acceptance works through the service client. **No create or revoke UI, no e-mail** | Migrations 0200/2100; `members/page.tsx:224-228` |
| Transactional e-mail | Jobs and templates exist; transport `none` (default) or `mailpit` (refused on Vercel) | `lib/email/transport.ts` |
| Rate limiting | **VERIFIED** (Postgres fixed-window, fails closed) for auth, uploads, downloads, checkout, exports, preview, CSP reports; **no edge or WAF layer** | `lib/security/rate-limit.ts` |
| CSP | Nonce CSP **report-only**; static headers enforced (HSTS, XFO, nosniff, etc.) | `proxy.ts:22,49`, `next.config.ts:5-16` |
| Observability | None beyond `console.*` | No Sentry, health check or alerting |
| Backups/DR | None | REC-H1, D42 open |
| Public site | Built (Batch 2), preview banner; legal pages are placeholders | `components/marketing/*` |

The headline test numbers are real (CI run 50797731908). They show the code behaves as designed on a local Postgres and Chromium. They say nothing about hosted configuration, provider behaviour, operations, or legal and commercial completeness.

---

## 3. Workstream assessments (A–M)

### A. Platform Admin Console

**Current state**

- **Database layer.** Five privileged wrappers are granted to `authenticated` only (migration 3880:315-389):
  - `admin_adjust_credits`, `cancel_job`, `requeue_job`, `resolve_subscription_change`, `resolve_stalled_plan_change`.
- **Admin identity checks.** The identity comes from `app.require_platform_admin_session`. It requires:
  - JWT `aal2` and a live `auth.sessions` row whose `factor_id` equals the pinned TOTP factor;
  - for credit adjustments, a TOTP claim within the last 15 minutes.
  - Every refusal returns the same `42501` error; the reason is logged as `N10_DENY`.
- **Audit.** `admin.privileged_call` rows in `audit_logs`, and append-only `platform_admin_changes`.
- **Registry management.** Owner-only functions with a required reason: grant, revoke, pin and unpin.
- **Application layer.** `lib/admin/rpc.ts` is used only in tests. `requirePlatformAdmin()` has no callers. There is **no admin UI**. Operations today are raw SQL run by the owner (`docs/operations/admin-recovery.md`).

**Gaps against the documented design** (`milestone-6-implementation-plan.md` §3, D45):

- no admin roles: `platform_admins` is a flat list;
- nothing prevents an admin from also being an organisation member;
- no read-access audit;
- no time-limited document-access grant;
- no organisation lookup or suspension function;
- no IP allow-list;
- no re-authentication window.
- N10 items outstanding:
  - AV-4 on the hosted database;
  - clock skew;
  - MFA recovery-code behaviour;
  - audit of Supabase-owned schemas (`graphql`, `storage`, `extensions`);
  - wrapper rate limits;
  - hosted session timebox;
  - untested helper branches.

**Recommended architecture** (an owner decision under existing D45, which is still open; no new ID needed). The owner has since added administrator-granted credits to the scope (§3A.1):

1. **Separation**
   - A separate `app/(admin)/admin/**` route group.
   - Return **404** (not 403) unless `platform_admin_session_status()` is true. The check runs server-side on every request, never only in the proxy.
   - A separate layout, with no shared navigation with the customer app.
2. **Identities**
   - Dedicated admin accounts, never used as customers.
   - Enforce in the database that a `platform_admins` user cannot hold `organisation_members` rows, with a trigger on both tables.
3. **Roles in SQL** (new column with a CHECK constraint, or a role table):
   - `platform_owner`: everything, including admin registry changes and break-glass;
   - `support`: read-only organisation and user metadata, job requeue and cancel, no credits;
   - `finance`: subscription and payment views, credit adjustments with reason, billing-review resolution.
   - Each wrapper checks the role.
4. **Read paths**
   - Every admin read goes through `authenticated` SECURITY DEFINER **read wrappers** that call `require_platform_admin_session` and write an `admin.read` audit row: subject organisation, view and row count.
   - The service-role key is never used for admin reads. This preserves N10's "no service-role path".
5. **Customer documents**
   - Metadata only by default: name, kind, size, status, hash, dates.
   - Byte access only through a **document-access grant**: requester, organisation, document ids, justification text, expiry of 24 hours or less.
   - The grant is approved by a second `platform_owner` **or** by recorded customer consent.
   - Signed URLs last 60 s, and every access is audited.
   - No bulk export of customer documents.
6. **Modules for the first release** (plus §3A.1 administrator-granted credits, owner-confirmed)
   - **Read-only:**
     - Health (queue health, dead jobs, `stripe_events` failed or needs-review, integrity sweep results);
     - Organisations (lookup by id or name, members by role, plan, balances, storage use);
     - Subscriptions and payments, read-only;
     - Audit log viewer.
   - **Write**, all through the existing wrappers plus new role-checked ones:
     - credit adjustment, with a 15-minute fresh MFA check;
     - job requeue and cancel;
     - billing-review resolution;
     - organisation suspension (new, needs a migration).
7. **Defer:** AI cost views (AI is off), feature-flag editing (keep it SQL-only with two-person review), regulatory-profile editing.
8. **Security controls**
   - `aal2` on every request;
   - a re-authentication window of about 12 hours;
   - Vercel Firewall IP allow-list for `/admin` (optional, available on the Pro plan);
   - rate limits on wrappers;
   - CSP enforced on admin pages first;
   - no admin page cached.

**Dependencies**
- Staging (2C-1), so AV-4 and hosted Auth MFA can be verified.
- D45 approval.
- A new migration. Its number must not be 3900.

**Estimate.** The design document says size L, 3–4 weeks. Two stages are realistic:
- foundations: roles, read wrappers, audit, layout, Health and Organisations, read-only;
- operations: write modules, document grant.

### A.1 Administrator-granted credits (owner-confirmed requirement, added in Revision 2)

This is a requirement for the Admin Console. It is not implemented, and no table or function names are decided: they are chosen after inspecting the credit engine in the implementing stage.

**Functions:**
- **Individual grants:** an authorised platform administrator grants credits to one customer organisation.
- **Bulk promotional campaigns:** an authorised platform administrator creates a campaign that grants credits to several organisations.
- **Expiry:** optional. A grant or campaign either has an expiry date or does not expire.

**Mandatory preview and confirmation (campaigns):**
- Before execution the administrator sees:
  - the selected organisations;
  - the credits per organisation;
  - the total credits to be issued;
  - the campaign category and reason;
  - the expiry policy;
  - every excluded or ineligible organisation, with the reason.
- Execution requires explicit confirmation of that preview. The confirmation is bound to the previewed details, for example by a hash of the preview.
- Any change to a material detail (organisations, quantity, category, reason or expiry) invalidates the confirmation. It needs a new preview and a new confirmation.

**Accounting and audit:**
- Every grant goes through the existing credit ledger and accounting architecture, and is consistent with the lot model of Stages 7.1 and 7.2. Balances are never edited directly.
- Each grant records:
  - the administrator;
  - the organisation;
  - the quantity;
  - the timestamp;
  - the category;
  - the reason;
  - the expiry, where applicable.
- Campaign grants also record the campaign id and the result for each organisation (granted, skipped and why, or failed).
- Corrections are compensating ledger entries. A grant is never deleted or silently changed.

**Security:**
- Only platform administrators can grant, through `authenticated` wrappers that use the N10-1 identity checks: live `aal2` session, pinned factor, and fresh MFA as for `admin_adjust_credits`. The administrator role is checked (§3A item 3).
- Authorisation is server-side and organisation isolation is preserved.
- Every call and campaign writes audit entries.
- Execution is idempotent and protected against duplicates: an idempotency key per grant, and per campaign and organisation, so that a retried or concurrent execution cannot issue twice.
- There is no credit-minting path a customer can reach.

**Boundaries:**
- `signup_credits` stays **off**.
- No automatic free signup credits and no new free-plan entitlement.
- Only final PDF generation for a new major version consumes a credit, once generation is authorised (D37).
- **The spending priority between promotional, subscription and purchased credits is an open owner decision.** It is not decided here, and it affects the credit-engine consumption order (`docs/billing/credit-engine.md`).
- Whether promotional credits are a separate source type or reuse an existing one is also for the implementing stage, after inspection and owner decision.

**Verification required:**
- database tests for refusal to non-administrators, customers and `service_role`;
- idempotent retry;
- concurrent duplicate execution;
- cross-organisation isolation;
- expiry and no-expiry;
- compensating correction;
- campaign preview mismatch refused;
- ledger and lot invariants unchanged (LOT_DRIFT);
- the D-R3-4 performance check if the credit hot path changes.

### B. Invitations and member management (Batch 2 brief "D1")

**What exists** (migrations 0200 and 2100)

- **Table `organisation_invitations`:**
  - stores a SHA-256 token hash (a CHECK constraint, `NOT VALID`) and the lowercase e-mail;
  - roles exclude `owner`;
  - expiry between 15 minutes and 30 days, default 7 days;
  - `accepted_*` and `revoked_*` columns;
  - token hash hidden by a column grant;
  - admins can read through RLS.
- **Functions** `create_invitation`, `accept_invitation` and `revoke_invitation`:
  - they lock rows, check expiry, revocation, e-mail match and confirmation, refuse existing members, and audit `invitation.created`, `invitation.accepted` and `invitation.revoked`;
  - they are **service-role only** and take a **caller-supplied actor or user id**, which is the pattern N10 removed for admins.
- **Application:**
  - `lib/auth/invitations.ts` generates 32-byte base64url tokens;
  - acceptance runs through `serviceClient()` (`_actions/organisation.ts:45-55`);
  - there is no create or revoke caller, no UI and no invitation e-mail template.
- **Open findings:**
  - N8: duplicate open invitations under concurrency, because the index is not unique;
  - no invitation rate-limit keys;
  - no expiry clean-up.

**Required database changes** (one new migration; **not 3900**)

1. Three wrappers `invite_member`, `revoke_member_invitation` and `accept_member_invitation`, granted to `authenticated`:
   - the actor comes from `auth.uid()`;
   - they re-check `has_org_role(admin)` and the selected organisation;
   - the token hash is computed in the database from the raw token, or the hash is passed in. Either way the token must never be logged.
2. A unique partial index on `(organisation_id, email) WHERE accepted_at IS NULL AND revoked_at IS NULL`. This closes N8. Existing duplicates must be checked first, with a read-only pre-check.
3. `VALIDATE CONSTRAINT` on the `token_hash` CHECK, after a pre-check.
4. `consume_rate_limit` keys:
   - creation: per organisation and per actor, for example 20 per hour;
   - acceptance attempts: per user and per IP.
5. Revoke `service_role` EXECUTE on the three old functions once the application stops using them. Acceptance must stop using `serviceClient()`.
6. Update the 3880/3890 postcondition allow-lists, which will otherwise refuse the new `authenticated` functions.
7. **Decided (D79):** only organisation owners may invite administrators.
8. Optional: an expiry sweep in the cron tick that only marks rows and deletes nothing.

**Migration numbering.**
- In use: 3850, 3860, 3880, 3890. Reserved: 3900 (OD-2b).
  *Update, 2026-12-31:* also in use: 3910, 3920, 3925 (`20261224003925_service_role_explicit_reads.sql`; local implementation, not accepted) and 3930 (not accepted). The full file name decides the order, not the last four digits.
- Supabase CLI refuses to apply a migration timestamped **before** the latest applied one unless `--include-all` is used.
- Invitations will very likely ship before OD-2b, whose R-D4b is not approved. **Recommendation: a timestamp version between 3890 and 3900, for example `2026122x003895_invitation_wrappers.sql`.** 3900 then stays later in order.
- Owner decision required.

**E-mail dependency.** None strictly. Recommended v1: the inviter **copies a one-time link** shown once after creation, so the feature does not wait for D31. Add the e-mail send in 2C-5.

**Audit events.** Existing ones plus `invitation.rate_limited` and `invitation.accept_refused` (reason code only).

### C. Member e-mail visibility (Batch 2 brief "D2")

**Current state.**
- The members list shows `profiles.full_name`, or "Member" when there is none, with role and date. It says e-mails are not shown (`members/page.tsx:56-80,185`).
- `profiles` has no e-mail column, and `auth.users` is not exposed.
- The only function that returns e-mails is `billing_email_recipients`, which is service-role only.
- Pending **invitation** e-mails *are* shown to admins (`members/page.tsx:244`).

**Assessment.**
- Hiding e-mails is the safest default.
- Usability is poor when `full_name` is empty: several "Member" rows cannot be told apart, which is a real risk when removing someone or changing a role.
- Showing e-mails to admins is consistent with the invitation list they already see.

**Options**

| Option | What admins see | Consequences |
|---|---|---|
| **A** | No e-mails (status quo) | No exposure. Ambiguous rows, so removal mistakes are possible. |
| **B (recommended)** | Owners and admins see members' e-mails through an `authenticated` SECURITY DEFINER read function. It checks `has_org_role(admin)`, returns e-mails only for members of that organisation, and is audited. Editors and viewers see names only. | Needs a migration and a test of cross-organisation refusal. Matches common B2B SaaS practice and the existing invitation list. |
| **C** | Require `full_name` at sign-up or first login. No e-mails shown. | Fixes the ambiguity without exposure. Weak against impersonation, because names are self-declared. |

**Recommendation: B combined with C.** It is privacy-proportionate: admins already manage these people, and organisation data is a lawful basis for team management. **Decided (D80):** Options B and C approved.

### D. Public pricing and commercial presentation (Batch 2 brief "D3")

**Current state**

- **Where prices come from.** `/pricing` shows prices from **configuration defaults** in `lib/payments/pricing.ts:37-53`: 500, 700, 1000 and 1400 pence; packs 129, 645, 1290 and 3225. Each can be overridden by `PRICE_*_MINOR`. It does not read the `credit_products` table.
  - A unit test pins the defaults to the catalogue migrations, so the values match D64-A today.
  - An environment override could make the page disagree with Stripe. The server-side price check still protects checkout.
- **What it shows:**
  - a hardcoded "Free / £0" card;
  - the four tiers "/ month", with "Monthly billing only. Annual plans are not offered.";
  - no legacy plans;
  - test-price notice at `:120-123`;
  - one call to action: "Register for free" → `/register`.
- **Indexing:**
  - Only the legal pages and `not-found` are `noindex`.
  - **Home, pricing, features, FAQ, about, contact and the UK/EU PIF pages are indexable**, although the banner says "not published".
  - There is no `robots.ts`, no `sitemap.ts`, no `metadataBase`, Open Graph or JSON-LD.
- **No VAT statement anywhere.** UK consumer price display requires prices to be VAT-inclusive where VAT is charged. Because VAT registration is undecided (T1–T10), the wording cannot be finalised.

**Recommendations** (**decided as D81** for the pre-launch phase; the launch-phase rows stay recommendations)

| Phase | Recommendation |
|---|---|
| **Pre-launch (now)** | `noindex, nofollow` for the **whole marketing site and the app**: root `metadata.robots` plus an `X-Robots-Tag` header in production previews. Add `robots.ts` disallowing everything until launch. Keep the test-price notice. Do **not** add JSON-LD `Offer` markup with test prices, because search engines may display them. |
| **At launch** | Flip to index only after D64-A live re-approval, D30 terms and the T-decisions. Add `sitemap.ts`, `metadataBase` and Open Graph. Add JSON-LD `Organization`, and `Product`/`Offer` only with live prices. |
| **Wording** | Add a VAT line once T1 is decided: either "Prices include VAT" or "No VAT is charged; [company] is not VAT-registered". Add "Credits renew monthly; included credits expire at period end; purchased credits do not expire while your account is active (subject to [policy])", per D5 wording. Add "Cancel any time; cancellation takes effect at the end of the paid period". Add a link to terms and refund policy. |
| **CTAs** | Keep "Register" (wording per F). Add "Buy credits" and "Subscribe" only after sign-in, as now. No public checkout. |
| **Price source** | Recommend that `/pricing` reads the sellable catalogue from the database (anon-safe view) or verifies against it at build time, so marketing never disagrees with the catalogue. This is low priority while the unit-test pin exists. |

### E. Company, legal and contact information (Batch 2 brief "D4")

**Current state.**
- Terms, privacy, cookies and regulatory disclaimer are `LegalPlaceholder` stubs (D30).
- Contact says details are "to be confirmed".
- About says company details are to be confirmed.
- The footer has no legal entity.
- There is no analytics or tracking, so a cookie banner is not currently needed beyond strictly necessary auth cookies.

**The owner must supply.** I have not invented any of these.

**Legally required (UK) before taking payments or publishing:**

1. **Legal identity.**
   - **Limited company:** full registered name, company number, registered office address, place of registration (England & Wales, Scotland or NI). These go on the website and in e-mails (Companies Act 2006 and the Company, LLP and Business (Names and Trading Disclosures) Regulations 2015).
   - **Sole trader:** name and a geographic address for service.
2. **Contact details for consumers:**
   - a geographic address;
   - an e-mail address for rapid, direct, effective contact (Electronic Commerce Regulations 2002, reg. 6).
   - Under the Consumer Contracts Regulations 2013 (CCR), trader identity, address, phone or e-mail must be given before a consumer contract.
3. **VAT number**, if VAT-registered (T1).
4. **ICO data protection fee registration** (Data Protection (Charges and Information) Regulations 2018), unless exempt. Expect tier 1. Owner to confirm.
5. **Privacy notice** (UK GDPR Arts 13/14):
   - controller identity and contact;
   - purposes and lawful bases;
   - recipients and sub-processors (Supabase, Vercel, Stripe, the e-mail provider, the scanner, OpenAI only if AI is ever activated);
   - international transfers and safeguards;
   - retention;
   - data subject rights;
   - the right to complain to the ICO.
   - Plus EU representative (GDPR Art. 27) if offering to EU customers without an EU establishment. **This affects the EU market**: owner and legal decision.
6. **Terms and conditions:**
   - subscription terms, auto-renewal and cancellation;
   - the **14-day cancellation right for consumers**, and the express request and acknowledgement needed to supply digital content or services within it (CCR regs 36/37);
   - refund policy consistent with D6;
   - credit expiry and dormancy (D5);
   - limitation-of-liability wording that does not exclude consumer rights;
   - governing law.
   - Recent UK subscription-contract rules (DMCC Act 2024 Part 4, commencement expected in 2026): pre-contract information, reminder notices, easy exit. **Legal review must confirm the timing and the requirements.**
7. **Cookie disclosure** (PECR). Strictly necessary cookies only today, so no consent banner is needed. A cookie policy must still list them. Any analytics added later needs consent.
8. **Regulatory disclaimer:** the platform does not replace the Responsible Person or safety assessor and gives no safety or compliance determination. Required by the product's own rules and regulatory-risks.md §4. The wording needs professional review.
9. **Responsible Person information:** PIF Studio is not the Responsible Person. Customers supply their own RP details (already in the product). No PIF Studio RP details are needed, but the disclaimer must say so.

**Recommended commercial practice (not strictly legal):**
- a support e-mail on its own domain (`support@…`);
- service status page;
- accessibility statement;
- an "About" page with real people or company history;
- complaints process;
- security contact (`security.txt`).

**Professional inputs needed:**
- a solicitor for terms, privacy, cookie policy, subscription and consumer-rights wording (D30);
- an accountant for VAT and tax (T1–T10, A1–A8).

### F. Free-plan wording (Batch 2 brief "D5")

**Findings**

| File:line | Text | Assessment |
|---|---|---|
| `app/(dashboard)/dashboard/credits/page.tsx:332-337` | "New verified accounts receive 3 one-time signup credits, valid for 12 months, when the signup offer is active; any you have are shown in your balance above." | **Correct now.** Shown to every non-subscriber. It is **not** gated on the `signup_credits` switch, which is off, so it implies a free-credit offer that does not exist. |
| `app/(marketing)/pricing/page.tsx:39-45,126` | "Free / £0" card; "Register for free" | Describes a no-subscription account. Acceptable if the owner accepts "free account" terminology. **Correct the card text** so it never implies free PIF generation: "Generating a final PIF needs a credit". |
| `app/(marketing)/page.tsx:46` | "Create a free account" | Acceptable, same condition. |
| `app/(marketing)/faq/page.tsx:22` | "A free account can create product drafts… and can buy credit packs…" | Accurate. |
| `credits/page.tsx:263`, `components/dashboard/credit-summary.tsx:23` | "Free account" label | Accurate. |
| `credits/page.tsx:36-37,43`; `credit-summary.tsx:46-49` | Ledger and summary signup labels | Shown only when rows or balance exist. Accurate. |
| `lib/email/templates.ts:119,128` | Account continues "as a free account" | Accurate. Covered by G. |
| "Free" actions (drafts, downloads, corrections, minor revisions, retries) in pricing, FAQ, home, dashboard, versions, generate card, `lib/credits/errors.ts:52` | Describe non-chargeable actions per ADR 0003 | Accurate. Keep. |

**Recommended corrections** (**decided as D83**: keep "Free account", state that no credits are included, remove the signup-credit sentence; not edited in 2C-0)

1. **`credits/page.tsx:334-336`.** Either remove the signup sentence, or render it **only when the `signup_credits` switch is on**. The second needs a server read of `app.feature_enabled('signup_credits')` through an existing or new read function.
   - **Recommended now:** remove it.
   - Replacement text: "No subscription and no monthly credits. Buy credit packs whenever you need them; generating a final PIF uses one credit."
2. **Pricing "Free" card:** add "No credits are included. Generating a final PIF uses one purchased credit."
3. **Terminology decision:** keep "free account", or rename to "Pay as you go".
   - **Recommendation:** "Free account" for registration, with the explicit "no credits included" line. It is accurate and familiar. "Pay as you go" is the alternative if the owner wants to avoid any "free" framing.

### G. E-mail template wording (`lib/email/templates.ts`)

**Findings**

- **`:110` (`renewal_failed`):** "…on the Credits and Subscription page." The current label is **Billing & Credits**. The route `/dashboard/credits` is unchanged.
- **`:83` (`subscription_started`), a new content defect:** "5 PIF generation credits are included for each monthly period" is hardcoded. It is **wrong for Basic (10), Professional (20) and Business (40)**. It is legacy wording, and no test checks it. This would mis-state the contract for three of four tiers, which matters for consumer information.
- **E-mails use the old palette:** consistent with CLAUDE.md §13, so no action.

**Why it was not fixed: what O-T6 pins.**
- O-T6 is the Option O-1 differential replay. Its validity depends on `tests/unit/o1-static.test.ts:246-264`.
- That test requires `lib/payments/emails.ts` and **every module it imports transitively** to be byte-identical to pin commit `39e04bec…`. The modules are `lib/email/templates.ts`, `lib/email/transport.ts` and `lib/payments/pricing.ts`.
- So any edit to these files fails CI.

**Safe approach** (**decided as D84**: a structural pin for `lib/email/templates.ts` only; the full manual differential is required before acceptance; no template changed in 2C-0)

1. **Owner approves an amendment to the O-1 static pin rule**:
   - narrowest form: exempt `lib/email/templates.ts` from byte identity;
   - and replace it with a **structural pin**: same exported names and signatures, and same template keys.
   - Rationale: template *wording* cannot affect invoice classification or ledger rows, which O-T6 compares. The amendment must be documented beside the O-1 report, never replacing it.
2. Then, in one change:
   - fix `:110` to "Billing & Credits page";
   - make `:83` use the subscriber's own included credits from the plan row (data the job payload must carry: check `subscription_started` payload fields);
   - add unit tests asserting both.
3. Run the manual `o1-differential.yml` once after the change to show no differences, and the full CI.
4. **Alternative:** move wording into a new module not imported by `lib/payments/emails.ts`. This is more invasive and changes the import graph, so it is not recommended.

### H. Hosted malware scanning and document security

**Current controls** (code; verified locally):

- **Upload path:**
  - MIME allow-list on upload intent;
  - one-time signed upload into private `quarantine` (25 MiB limit);
  - size match on finish;
  - scan job (45 s lease, 5 attempts).
- **Scan job checks:** magic-byte type detection (PDF, PNG, JPEG, DOCX/XLSX, CSV); declared and detected types must match; SHA-256 hash; scanner call.
- **Promotion:**
  - only when the verdict is `clean` and the path equals `{org}/{id}/{sha256}`;
  - quarantine copy removed afterwards;
  - audit events `promoted`, `rejected`, `awaiting_scanner` and `integrity_failed`.
- **Failure handling:**
  - scanner exceptions are retried;
  - a dead job is marked `verdict=unavailable`;
  - a daily rescan runs when a scanner is configured;
  - the D57 alert fires after 7 days;
  - **nothing unscanned is ever promoted**.
- **Downloads:** `authorise_document_download` (access check and audit), byte re-hash, 60 s signed URL, served as an attachment with a sanitised filename.
- **Integrity:** a daily sweep re-hashes stored files and deletes nothing.

**Gaps**

- **BLOCKER:** no hosted scanner. Non-`none` scanners are refused on Vercel. D4 is open.
- **No upload kill switch.** With `MALWARE_SCANNER=none`, uploads still enter quarantine and count against quota.
- **No deletion at all** (D18 open). `request_document_deletion` only flags. Abandoned quarantine objects escape quota and are never cleaned (N5). This conflicts with UK GDPR erasure and storage limitation, and with `ai-data-processing.md` §7, which describes deletion that does not exist.
- **Doc/code mismatch:** a "page cap" is claimed in `overview.md:252` but not implemented.
- `documents` bucket has no MIME list. The server-side copy makes this low risk.
- **S4-06:** recovery covers only `SCANNER_ERROR`, and the rescan order is undefined.

**Recommended architecture**

- **Interface.** Keep the existing synchronous `MalwareScanner.scan(bytes)` interface (`lib/storage/scanner.ts`). Add one HTTPS-API implementation. A job holds at most 25 MiB in memory within a 45 s lease, which fits a synchronous API.
- **Provider requirements (D4):**
  - EU processing and storage, with no retention of file content;
  - a DPA and sub-processor disclosure;
  - synchronous API for files up to 25 MiB;
  - multi-engine or ClamAV-plus-signatures;
  - a clear error model;
  - per-scan pricing.
- **Candidates** (owner to evaluate; I have not verified current terms or regions):
  - a managed scanning API with an EU endpoint, for example Scanii (offers an EU region);
  - **or** a dedicated EU-hosted ClamAV service run as a managed container (Google Cloud Run in `europe-west3` Frankfurt, or Fly.io Frankfurt) behind mTLS or a bearer secret.
    - ClamAV needs about 2–3 GB of memory for signatures and has slow cold starts, so it must be kept warm with min-instances = 1, at a cost.
    - It adds operational burden: signature updates and patching.
- **Must not use:** public multi-AV services that share uploads with third parties, such as VirusTotal's public API. They would disclose confidential formulation documents.
- **Code changes:**
  - new `MALWARE_SCANNER` value and implementation;
  - relax the Vercel refusal **only** for that value;
  - new secret environment variables;
  - timeouts below the lease minus margin;
  - map provider "unable to scan" (for example, encrypted archives) to `rejected` with reason `unscannable`, or to `unavailable` (owner decision: recommend **reject with clear message**).
- **Upload switch (decided, D87).** Add an `uploads` feature flag, seeded **false** in the new migration, checked in `beginUpload`. Hosted uploads stay off until the scanner is verified on staging. Unscannable files are rejected with a user-facing message, and an unscanned file is never promoted.
- **Deletion (D18).** Recommend a separate stage. It needs a legally reviewed retention policy, because PIFs carry a 10-year retention requirement that conflicts with erasure. Minimum for launch:
  - quarantine clean-up of abandoned uploads after N days;
  - deletion of rejected files;
  - account-closure deletion after the retention period.
  - The D20 trigger rules must be respected.
- **Monitoring.** Scanner verdict counts, `unavailable` backlog and integrity failures are shown in the Admin Console Health module.

### I. Transactional e-mail

**Current state.**
- Billing e-mails are queued as `billing_email` jobs. They are at-least-once, and a duplicate is recorded as `possible_duplicate`.
- The only transports are `none` and `mailpit`.
- There is no invitation template.
- Supabase Auth templates exist locally: confirmation and recovery.
- D31 (provider and wording) is open. D78 (billing notifications) has its scope approved, but content is open and customer delivery is disabled until D30, D31 and privacy are settled. D73 (expiry reminder) is open.

**Recommended architecture**

1. **Provider: Resend (D31; already named in the project brief)**, with its **EU sending region** if available on the chosen plan. Alternatives: Postmark, or Amazon SES in `eu-west-2`.
   - Requirements: DPA; EU processing where possible; Idempotency-Key support (Resend supports it, and `transport.ts:14-19` already requires it); webhook events for bounces and complaints.
2. **Two channels from one domain:**
   - **Supabase Auth e-mails** (confirmation, recovery, e-mail change, MFA) through **Supabase custom SMTP** pointing at the provider's SMTP.
   - **Application e-mails** (billing, invitations) through the provider's HTTPS API, from the job runner, with idempotency key = the job/e-mail record id.
3. **Domain authentication:**
   - a sending subdomain, for example `mail.<domain>`;
   - SPF include;
   - DKIM (provider CNAMEs);
   - DMARC starting `p=none` with `rua` reporting, then `quarantine` after 2–4 weeks of clean reports;
   - a custom Return-Path or bounce domain.
4. **Bounces and complaints:**
   - a signed provider webhook to a new `/api/email/webhook`, verified the same way as the Stripe webhook;
   - it marks the address as suppressed, and the job runner skips suppressed addresses with an audit entry;
   - optionally shown in the admin console.
5. **Enumeration protection:**
   - already handled for auth flows (neutral messages);
   - invitation acceptance must not reveal whether an address has an account;
   - rate limits per address remain.
6. **Logging:** store template key, recipient hash, provider message id and status. **No bodies**, and no raw addresses in logs.
7. **Content (D78/D73):** legal review (D30) of billing notices. Plain-text alternative. Company identity in the footer (E).
8. **Costs:** see section 8. Free tier or about £16/month at launch volumes.

### J. Payments and Stripe production readiness

**Verified controls:**
- signature verification;
- event idempotency;
- fetch-on-event;
- server-side price and amount check before checkout;
- `sellable`/`active` enforcement;
- price-link guard (`PRICE_LINKED`);
- duplicate-subscription block;
- checkout expiry and retirement race;
- live-key refusal without `ALLOW_LIVE_PAYMENTS`;
- refunds and disputes;
- reconciliation and R-opt;
- the 7.4a change-safety holds.

**Production-readiness checklist** (all must be complete; source in brackets)

1. **Billing integrity:**
   - **F-14 resolved** (`record_invoice_paid` `billing_class` guard; restoration per OD-2b/X-D decisions) [register :577];
   - F-13 decided;
   - R5 resolved or accepted.
2. **Stage 7.4b accepted** by the owner (currently NOT ACCEPTED). Otherwise, ship with `plan_changes` off and the 7.4b code proven inert. This option needs an explicit owner decision.
3. **OD-2b and R-D4b** decision (migration 3900), or an explicit "launch without restoration".
4. **D64-A live price re-approval**; Business tier benchmarking.
5. **T1–T10 and A1–A8** answered by the accountant. Set `TAX_MODE` accordingly. RF-13 (Stripe Tax and F-14 restoration) noted.
6. **D30 legal:** terms, refund wording, the 14-day right and waiver capture at checkout, the cancellation statement, and the DMCC subscription rules.
7. **Live Stripe account:**
   - business verification, 2FA for all users;
   - **restricted API key** with minimum permissions;
   - statement descriptor;
   - Radar rules;
   - payout bank account.
8. **Live catalogue:**
   - run `scripts/stripe-setup.mts` in live mode under approval;
   - link the live prices **in a production database with no test-mode billing history**. This is required by the `PRICE_LINKED` guard, and it means **production starts from a fresh database**, never a promoted staging one.
9. **Portal configuration:** **make `STRIPE_PORTAL_CONFIGURATION` mandatory in production.** Today `createPortal` falls back to Stripe's *default* portal, which may allow plan switching (`checkout.ts:270`). A config guard must refuse an empty value when `ALLOW_LIVE_PAYMENTS=true`. **Code change.**
10. **`ALLOW_LIVE_PAYMENTS`:** document it in `.env.example`, with a warning. It is currently missing.
11. **Live webhook endpoint:**
    - subscribe exactly the handled event types; `subscription_schedule.*` only if plan changes are activated (gate G-1);
    - a separate `STRIPE_WEBHOOK_SECRET` per environment;
    - confirm the 30 s `maxDuration` is enough for inline handling with 8–9 PostgREST requests at production latency (U-4 unmeasured).
12. **Monitoring:**
    - `stripe_events` failed or needs-review counts, billing review alerts and reconciliation differences in the Admin Console;
    - an error-monitoring alert on webhook 5xx;
    - Stripe's own webhook failure e-mails to the owner.
13. **Billing e-mails live** (I, D78) or an explicit decision to launch with in-app notices only.
14. **Live smoke test** with a real low-value card, then refund. Separate owner authorisation.
15. **Runbooks:** failed webhook replay, dispute handling, refund procedure, reconciliation differences.

### K. PDF generation and credits

**Lifecycle (implemented and verified locally):**
1. `request_generation`: role, switch, eligibility (6 reasons, ADR 0005), reserve 1 credit; one held reservation per version.
2. `pif_generation` job.
3. Verify CPSR bytes.
4. Two Chromium passes, with JS off, offline and `default-src 'none'`.
5. PDF/A-2b and PDF/UA-1 post-processing.
6. Verify, then write to `generated/` without overwrite.
7. `commit_generation`, the **only** consumption. Idempotent.
8. On failure, a dead job releases the reservation. The sweeper releases expired reservations only without a live lease.
9. Lock order: balance → generation job → job.

Free actions match ADR 0003: drafts, edits, uploads, checks, previews, downloads, minor revisions, technical re-renders and corrections (ADR 0004).

**Production blockers:**
1. **Serverless Chromium (D36 / REL-H1).**
   - `playwright-core` ships no browser, and there is no `@sparticuz/chromium`.
   - A preview spike is needed to measure the function bundle size limit, cold start, memory and render time (S3-U5).
   - The fallback is a separate EU render service; that is an owner decision.
2. **Probable packaging defect.**
   - `outputFileTracingIncludes` traces only fonts (`next.config.ts:23-26`).
   - But `lib/pdf/conformance.ts:503` reads `templates/pif/icc/sRGB-v2-micro.icc` at run time.
   - Likely failure on Vercel. Verify in the spike and add it to tracing.
3. **Time budgets.**
   - Route `maxDuration` is 60 s with 45 s leases. Generation renders 1.3–3.7 s locally; export memory at 50 MiB is unmeasured (D34).
   - With Fluid compute, Vercel Pro allows longer durations (the documented fallback is up to 300 s). Verify.
4. **Professional review** of the templates and the GB/EU/NI regulatory profiles (D13 draft). This is required by CLAUDE.md §6 before commercial launch.
5. **Open items:**
   - D33 claim categories (provisional);
   - D34 export limits;
   - D38 package retention (a storage cost factor);
   - D15 professional sample CPSR;
   - S3-U1 manual screen-reader check;
   - S3-U2, S3-U3, S3-U6, S3-U7.
6. **Doc overstatement:** `credit-engine.md:313-314` says an orphan "storage sweeper removes it". In code the sweep only reports orphans. Correct the doc.
7. **Admin visibility:** failed and dead generation and export jobs (Admin Console Health).
8. **D37 owner approval** to switch on, ideally per organisation at first. A per-organisation allow-list would need a migration, so it is optional.

**Launch consequence (decided, D88: no paid launch before D37 and the professional review).** Without generation, customers cannot obtain the product's core output. A launch with PDF generation off would be a "documentation preparation only" soft launch. That is commercially weak, and selling credits that cannot be used would be misleading. **Recommendation: no paid launch before D37.**

### L. AI processing

**Controls (code):**
- `AI_EXTERNAL_PROCESSING_ENABLED`, an environment variable defaulting to false, is checked first in `runAiTask`.
- OpenAI is used only when `AI_PROVIDER=openai`, `AI_LIVE_PROVIDER_APPROVED=true`, a key and a model are all set.
- The OpenAI call sends `store:false`, a strict schema and no identifiers.
- Consent scopes and versioned disclosure.
- Database triggers exclude CPSRs and generated PIFs from every AI table.
- Only `available` (scanned) documents are eligible, so AI is also blocked by D4.
- Per-organisation cost ceiling, reserved before the call; runs per month and per hour.
- Content-free logs; `ai_usage_events`; audit of consent and suggestions.

**Gaps:**
- the gate is environment-only, with no database switch;
- there is **no platform-wide spend cap in code** (the docs rely on an OpenAI project hard limit);
- in a preview deployment with the gate open, the mock runs on real data, because the config refuses that combination only in `VERCEL_ENV=production`;
- the disclosure is a draft;
- activation checklist items 1–8 are "not started" (DPA, ZDR/retention, EU residency, transfer assessment, privacy notice, deletion paths (blocked by D18), logging review, prompt-injection test);
- D11, D24, D25 and D26 are open.

**Recommendation:**
- **AI stays off and outside the launch critical path.**
- Before any future activation:
  - a separate authorised stage completing the §2 checklist;
  - a platform-wide spend cap in code (database counter);
  - a database kill switch;
  - refuse the mock with the gate open on any `VERCEL` environment, not only production;
  - D24 = "never" for CPSRs.
- The non-negotiable rules in the brief are already enforced by code, but have only been exercised with the mock.

### M. Infrastructure and deployment

**Current state.**
- No hosted environment exists.
- `vercel.json`: region `fra1`, and a cron every 5 minutes (needs a paid plan).
- The documents already require Vercel **Pro** (Hobby forbids commercial use) and Supabase on a paid plan with PITR (`overview.md:62-65`).
- Three environments are planned: local, staging (preview with a staging Supabase project in Frankfurt and Stripe test mode) and production. D16 is open: nothing has been created.

**Production plan**

| Area | Recommendation |
|---|---|
| **Hosting** | Vercel Pro, one seat, region `fra1`, Fluid compute. Separate Vercel project environments: Preview maps to staging Supabase and Stripe test; Production maps to production Supabase and Stripe live. Protect previews (Vercel deployment protection) so staging is not public. |
| **Supabase** | Two projects, staging and production, both `eu-central-1`, both on the Pro organisation plan. Production compute Small or larger if PITR is enabled (PITR requires at least Small). Enable: network restrictions where feasible, SSL enforcement, leaked-password protection, MFA (TOTP), custom SMTP, session timebox and inactivity timeout (D51). Apply all migrations by CLI from a clean checkout of the accepted commit (owner-authorised, staging first). Run AV-4 and the Supabase-owned-schema audit on staging. |
| **Backups and PITR (D42, REC-H1)** | Minimum: Pro daily backups (7-day retention) **plus** a nightly encrypted logical dump to an EU object store outside Supabase. Recommended: PITR 7 days (RPO ≈ minutes). **Storage objects are not covered by database backups.** Replicate the `documents`/`generated`/`exports` buckets nightly to a separate EU bucket, append-only. **A restore drill into staging before launch is mandatory.** Write `docs/operations/backup-restore.md`. |
| **Secrets** | Vercel environment variables (encrypted), scoped per environment. Never in GitHub. Restricted Stripe key. Service-role key only in server environment variables. Rotation runbook for every secret (missing today). `JOBS_SIGNING_SECRET` and `CRON_SECRET` ≥ 32 characters, distinct per environment. |
| **Auth** | Production `site_url` and redirect URLs for the real domain only; e-mail confirmation on; minimum password length 12 plus leaked-password check; CAPTCHA (Turnstile; D12) on sign-up, sign-in and reset; session timebox. |
| **Domain, DNS, TLS** | Register `<domain>` (owner). DNS at the registrar or Cloudflare (DNS only). Apex and `www` to Vercel (automatic TLS). Mail subdomain records (I). Consider CAA records. HSTS preload only after the domain is stable (already sent with `preload`). |
| **Storage** | Private buckets, as now. Size limits as now. Quarantine clean-up (H). Monitor quota. |
| **Monitoring and errors (D47)** | Sentry, EU region, Next.js SDK. PII scrubbing; no request bodies; `sendDefaultPii: false`. Alert rules on webhook 5xx, job dead-letter, `PL001`, integrity failure and scanner unavailable. External uptime check on a new `/api/health` (no secrets, database ping). Vercel log drains are optional. |
| **Logging** | Keep the content-free `console.*` convention. Add a request id. Check that Vercel runtime logs never contain document content or tokens (AI checklist item 8). |
| **Rate limiting** | Keep the database limiter. Add Vercel Firewall rules: rate limit `/sign-in`, `/register`, `/api/*`; bot protection. N4 is resolved on Vercel by its header handling; confirm. Add a purge job for rate-limit rows (N9). |
| **Availability** | Single-region (fra1 plus Supabase eu-central-1), accepted for launch. No multi-region. Status page optional. |
| **Disaster recovery** | Targets per D42: RPO ≤ 5 min (with PITR) or ≤ 24 h (without), RTO ≤ 4 h. Runbook: restore database to a new project, re-point Vercel environment variables, restore storage from the replica, re-register the Stripe webhook, rotate secrets. |
| **Incident response** | New `docs/operations/incident-response.md`: severity levels, contact, Stripe/Supabase/Vercel status pages, customer communication, ICO 72-hour breach notification (UK GDPR Art. 33), evidence preservation. |
| **Deployment and rollback** | Git-based. Production deploys only from a protected branch after CI passes, plus manual promotion. Rollback: Vercel instant rollback for code. **Database migrations are forward-only in production.** Every migration needs a tested rollback script (project convention) and must be backwards-compatible with the previous deployment (expand → migrate → contract). Hosted migrations only with owner approval, staging first. |
| **Environment separation** | Distinct Supabase projects, Vercel environments, Stripe modes, e-mail streams (staging sends only to allow-listed addresses), scanner keys and Sentry environments. Production data never copied to staging. |
| **GitHub** | Decide public or private (new decision). Branch protection or rulesets on the default branch: required CI checks, no force-push, PR required (D19). Secret scanning and push protection (free for public repositories). Pin Actions to commit SHAs and pin container images (`clamav:stable`, `stripe-mock:latest` are floating). Set the default branch to the accepted line (see R-20). |

**Hosting plan suitability.**
- **Vercel Hobby is unsuitable:** it does not allow commercial use, and crons run at most daily, so the job backstop would break.
- **Supabase Free is unsuitable:** projects pause when inactive, there are no backups, and no PITR.

Both Pro plans are mandatory for commercial production.

---

## 4. Security and operational risk register

Severity reflects production impact if launched as-is.

| ID | Risk | Severity | Impact | Evidence | Mitigation |
|---|---|---|---|---|---|
| R-01 | No backups or DR (REC-H1) | **Critical** | Permanent loss of customers' regulatory records (10-year retention duty) | `milestone-6-recovery-assessment.md:43-47`; no `backup-restore.md` | Backups, PITR, storage replica, restore drill (2C-7) |
| R-02 | No hosted environment; nothing verified hosted | **Critical** | Unknown configuration and behaviour in production | No Vercel or Supabase project; Stage 4 condition "hosted cron not run" | 2C-1 staging; hosted verification of every control |
| R-03 | Uploads can never be released on hosted infrastructure; no upload kill switch | **High** | Core workflow broken; quota consumed | `lib/config.ts:249-255`; no upload flag | Hosted scanner plus `uploads` flag off until verified (2C-4) |
| R-04 | PDF generation cannot run on Vercel (no serverless Chromium; ICC not traced) | **High** | Core paid feature unavailable; credits unusable | `package.json`; `next.config.ts:23-26`; `conformance.ts:503` | D36 spike; tracing fix; D37 gate (2C-9) |
| R-05 | F-14: re-delivered `change_pending` invoice grants allowance; refunds and disputes leave credits usable | **High** (billing integrity) | Unpaid credits granted | Register :577; `f14-targeted.test.ts` | Guard in `record_invoice_paid` per decision pack (2C-8) |
| R-06 | Admin Console absent; operations by raw SQL with owner credentials | **High** | Error-prone operations; no audited support access; service-role key used ad hoc | No `/admin`; `admin-recovery.md` | 2C-2/2C-3 console; ban ad hoc service-role use |
| R-07 | No error monitoring or alerting | **High** | Silent failures (webhooks, jobs, drift) | D47; no Sentry | Sentry EU plus alerts (2C-7) |
| R-08 | Legal identity and policies missing | **High** (legal) | Unlawful trading disclosures; unenforceable terms; consumer-law exposure | Placeholders; D30 | Owner and solicitor inputs (2C-6) |
| R-09 | No document deletion or retention mechanism (D18); abandoned quarantine never cleaned (N5) | **High** (GDPR) | Cannot honour erasure or storage limitation; storage growth | `documents_lifecycle.sql:420-475` | Retention policy decision plus deletion stage |
| R-10 | Repository public; reference composites of unknown rights published; docs state "private" | **High** (legal/IP), Medium (security) | Copyright exposure; public threat model and open findings | `gh api` `private:false`; `docs/design/references/*.png`; `image-credits.md:15-17` | Owner decision: make private, or remove the images and accept a public repo (2C-0) |
| R-11 | CSP report-only | Medium | XSS impact not contained by CSP | `proxy.ts:22,49` | Enforce after staging verification (2C-10) |
| R-12 | CAPTCHA off; sign-up enumeration via Auth API; per-account lockout (N3) | Medium | Abuse, enumeration, denial of sign-in | D12; N3 | Turnstile; Vercel Firewall (2C-10) |
| R-13 | Stripe portal falls back to the default configuration when the environment variable is empty | Medium | Live portal could allow unsupported plan switching | `checkout.ts:270` | Config guard: required in live (2C-8) |
| R-14 | `subscription_started` e-mail says "5 credits" for every tier | Medium (consumer information) | Mis-stated contract for 3 of 4 tiers | `templates.ts:83` | Fix under the O-T6 pin amendment (2C-6) |
| R-15 | Signup-credit sentence shown while `signup_credits` is off | Medium | Misleading offer | `credits/page.tsx:332-337` | Remove or gate (2C-6) |
| R-16 | Marketing site indexable while "not published", with test prices | Medium | Search engines show test prices and draft pages | No robots/noindex on most pages | Site-wide noindex now (2C-6) |
| R-17 | Invitation functions trust a caller-supplied actor; acceptance uses the service client; N8 duplicates | Medium | Privilege confusion if misused; duplicates | Migration 2100:76-226; `_actions/organisation.ts:45-55` | Authenticated wrappers (2C-3) |
| R-18 | Service role can still read every table and run billing and grant functions; no key-rotation runbook. *Update, 2026-12-31: with migration 3925 (local implementation, not accepted) it can read 39 of 44 public tables; the risk stays open* | Medium | Key leak equals full read and credit grant | `security-model.md:156` | Restricted usage, rotation runbook, secret hygiene (2C-1/2C-7) |
| R-19 | AI gate environment-only; no platform spend cap; mock allowed with gate open on preview | Low (AI off) | Cost or confidentiality if misconfigured | `lib/config.ts:240-246` | Before activation only |
| R-20 | Default branch `claude/trusting-newton-z6kose` at `0cbccae`; accepted baseline on `batch-2b-app-ui`; no branch protection | Medium | Future work branched from the wrong base; unreviewed pushes possible | `gh api` compare: ahead 1; protection 404 | Owner decision: fast-forward the default branch to `fe51451`; protection (2C-0/2C-1) |
| R-21 | Documentation drift on acceptance status (3880, 3890 "not accepted"; register :146; `security-model.md:74,95`; `admin-recovery.md:3`; `repository-protection.md`; `credit-engine.md:313`; `overview.md:252`; `tax-questions.md` uses £2/£18) | Medium | Wrong decisions taken from stale docs | Cited files | 2C-0 reconciliation |
| R-22 | CI Actions and container images unpinned | Low–Medium | Supply-chain compromise of CI | `ci.yml` `@v7`, `stripe-mock:latest`, `clamav:stable` | Pin SHAs and digests (2C-1) |
| R-23 | Hosted job fairness, e-mail at-least-once, S4-05 flags seeded on by migrations, S4-06 | Medium | Duplicates; untested hosted behaviour | Stage 4 acceptance record | Verify on staging; decide S4-05 before hosted migrations |
| R-24 | D-R3-5 / M-R2: no recovery for persistent LOT_DRIFT; no PL001 alerting (S10, S11) | Medium | Credit operations blocked without alert | Register :191; `credit-lots.md:47-48` | Runbook plus alert (2C-7) |
| R-25 | Regulatory templates and profiles not professionally reviewed (D13) | **High** (regulatory/commercial) | Incorrect PIF structure sold to customers | CLAUDE.md §6; `milestone-5-report.md` §11 | Professional review before D37 |
| R-26 | Records of processing, sub-processor list and transfer assessment missing | Medium (GDPR) | Accountability failure | `security-model.md:196-197` | 2C-6 with the privacy notice |
| R-27 | No penetration test (D46) | Medium | Unknown vulnerabilities | D46 | After the Admin Console, before launch (2C-10) |


### 4.1 Risk status after Batch 2C-0 (Revision 2)

The status levels are:
1. Identified
2. Owner decision recorded
3. Documented
4. Implemented
5. Tested
6. Hosted-verified
7. Owner-accepted

**Every risk R-01 to R-27 is still open.** None is closed. A mitigation approved in principle, or documented, is not an implemented one. "Documented" means the mitigation is described in this blueprint or in a cited repository document. A level is reached only by the item named in the "Decision" column, not by the risk as a whole.

| ID | Highest level reached | Decision | Not yet done |
|---|---|---|---|
| R-01 | 3 Documented | D42 **open** | Decision, implementation, restore drill, hosted verification |
| R-02 | 3 Documented | D16 **open** | Staging environment (2C-1) |
| R-03 | 3 Documented; switch design decided | D87 approved; D4 **open** | Scanner, switch, migration, tests, hosted verification |
| R-04 | 3 Documented; launch scope decided | D88 approved; D36, D37, D13 **open** | Serverless Chromium, tracing fix, professional review |
| R-05 | 3 Documented (F-14 decision pack and specification Rev. 6) | F14-Q3 approved; X-D0–X-D13, R-D4b **open** | Guard and restoration not implemented; F-14 tests reproduce the defect, they do not mitigate it |
| R-06 | 3 Documented; scope extended (§3A.1) | Administrator-granted credits requirement recorded; D45 **open** | Console, roles, read audit, document grant |
| R-07 | 3 Documented | D47 **open** | Monitoring and alerts |
| R-08 | 2 Decision recorded (inputs outstanding) | D82 recorded as outstanding; D30 **open** | Owner inputs; legal texts |
| R-09 | 3 Documented | D18 **open** | Retention policy; deletion |
| R-10 | 4 Implemented (in part): repository private, verified 2026-12-22 | D85 carried out | Copies made while public cannot be excluded; image rights unknown; images stay in the history |
| R-11 | 3 Documented | None | Enforcement after staging verification |
| R-12 | 3 Documented | D12 **open** | CAPTCHA; firewall |
| R-13 | 3 Documented | None | Configuration guard (2C-8) |
| R-14 | 2 Decision recorded | D84 approved | Pin amendment, template fix, differential |
| R-15 | 2 Decision recorded | D83 approved | Wording change |
| R-16 | 2 Decision recorded | D81 approved | noindex implementation |
| R-17 | 2 Decision recorded | D79 approved | Wrappers, migration, tests |
| R-18 | 5 Tested (in part) | Migration 3890 (M-1 table writes) accepted in the implementation baseline | Hosted verification; service-role read and function powers remain; key-rotation runbook |
| R-19 | 3 Documented | None (AI off) | Before any AI activation only |
| R-20 | 2 Decision recorded; first step done (`main` created 2026-12-21) | D86 approved | `main` as default branch; branch protection (GitHub plan decision; separately authorised) |
| R-21 | 4 Implemented (in part): stale statements corrected in 2C-0 (accepted 2026-12-21, on `main` since 2026-12-22) and in Revision 3 | 3880/3890 status confirmed | Not edited in 2C-0: the `soak.yml` comment ("private repository"), because it is CI configuration; `.env.example` (`ALLOW_LIVE_PAYMENTS`), because it is configuration; dated history entries and historical reports, kept as point-in-time records |
| R-22 | 3 Documented | None | Pin Actions and images |
| R-23 | 3 Documented | S4-05, S4-06 **open** | Hosted verification |
| R-24 | 3 Documented | D-R3-5 **open** | Runbook; alert |
| R-25 | 2 Decision recorded | D88 approved; D13 **open** | Professional review |
| R-26 | 3 Documented | Part of D82 inputs | Records of processing; sub-processor list; transfer assessments |
| R-27 | 3 Documented | D46 **open** | Penetration test |

---

## 5. Owner decision register

**IDs.** I checked the register (`docs/decisions/0001-open-decisions.md`).
- **The Batch 2 labels D1–D5 collide with existing register entries:**
  - register D1: incomplete PIF generation;
  - D2: free corrections;
  - D3: quotas as configuration;
  - D4: hosted malware scanner;
  - D5: purchased-credit dormancy.
- The highest existing D-number is **D78**.
- Revision 1 proposed D79–D88 for the new decisions.

**Revision 2 status (2026-12-21):** the owner approved the IDs and decided them. The register entries are in `docs/decisions/0001-open-decisions.md`, "Batch 2C-0 owner decisions".

| ID | Outcome |
|---|---|
| D79 | Approved. Authenticated wrappers; link-copy first, e-mail deferred; only owners invite administrators |
| D80 | Approved: Options B and C |
| D81 | Approved |
| D82 | Recorded as owner-supplied inputs, all outstanding |
| D83 | Approved |
| D84 | Approved. Structural pin for `templates.ts` only; full manual differential before acceptance |
| D85 | Approved: make the repository private. **Carried out 2026-12-21.** GitHub Pro is needed for D86 on a private repository |
| D86 | Approved as the target state. **Not implemented:** `main` exists, but it is neither the default branch nor protected |
| D87 | Approved as the design |
| D88 | Approved |

The "Batch 1 (migration 3890) acceptance status" row is resolved: the owner confirmed that 3880 and 3890 are accepted in the implementation baseline, with no hosted verification. The table below is Revision 1's proposal, kept for the reasoning.
- Existing IDs are reused where the topic already has one.

| Proposed ID | Decision | Options | Recommendation | Consequences |
|---|---|---|---|---|
| **D79** (Batch 2 "D1") | Invitation wrappers | (a) authenticated wrappers, link-copy v1, e-mail later; (b) wait for e-mail | **(a)**, migration timestamp between 3890 and 3900; owners only invite admins | Unblocks team use without D31; closes N8; removes service-client acceptance |
| **D80** (Batch 2 "D2") | Member e-mail visibility | A hidden / B admins see via audited function / C require names | **B and C** | Migration plus a cross-organisation test |
| **D81** (Batch 2 "D3") | Public pricing before live | Preview noindex / indexed preview / hide page | **Preview, site-wide noindex, keep test notice, no JSON-LD until live** | No search exposure of test prices |
| **D82** (Batch 2 "D4") | Company, contact, legal identity | Owner supplies items in §3E | Supply all legal-required items before 2C-6 | Blocks launch until supplied |
| **D83** (Batch 2 "D5") | Free-plan wording | Remove signup sentence / gate on switch; "Free account" vs "Pay as you go" | **Remove sentence; keep "Free account" plus "no credits included"** | Removes a misleading statement |
| **D84** | O-T6 static pin amendment for e-mail templates | Exempt `templates.ts` with a structural pin / relocate wording / leave | **Exempt with a structural pin; re-run the manual differential** | Allows `:110` and `:83` fixes |
| **D85** | Repository visibility and published reference images | Make private / stay public and remove images / stay as is | **Make private now**, or at minimum remove `docs/design/references/*.png` from the public tree (history keeps them; full removal needs a history rewrite, which is irreversible and needs separate approval) | IP risk; private repositories lose free secret scanning and push protection (paid) unless public |
| **D86** | Default branch and baseline | Fast-forward `claude/trusting-newton-z6kose` to `fe51451` / set the default branch to `batch-2b-app-ui` / new `main` | **Create a protected `main` at `fe51451` as the default branch**; stage branches merge by PR | Clear source of truth; protection possible |
| **D87** | Upload kill switch and unscannable files | Add `uploads` flag (off) / none; unscannable → reject or hold | **Add flag seeded off; reject unscannable with a message** | Migration; safe hosted rollout |
| **D88** | Launch scope | Paid launch with generation / soft launch without generation / delay | **No paid launch before D37 and the professional template review** | Sets the critical path |
| D4 (existing) | Hosted scanner provider | Managed EU API / EU ClamAV container | Managed EU API, subject to DPA and pricing check | See H |
| D16 (existing) | Staging project, Vercel Pro, Sentry EU | — | **Approve: staging Supabase plus Vercel Pro** (first paid step) | About £40–£60 per month from 2C-1 |
| D31 (existing) | E-mail provider | Resend / Postmark / SES | Resend, EU region if available | See I |
| D42 (existing) | Backup targets | Pro daily plus dump / plus PITR | PITR 7 days plus nightly dump plus storage replica | About +£80 per month |
| D45 (existing) | Admin identity model | — | Approve design in §3A | Admin stages |
| D46 / D47 / D12 / D19 / D30 / D18 / D36 / D37 / D13 / D64-A / T1–T10 / A1–A8 / OD-2b, R-D4b / X-D0–X-D13 / F-13 / F-14 / R5 / Stage 7.4b acceptance | (existing, open) | — | As in sections 3J and 3K | Launch blockers |
| — | Batch 1 (migration 3890) acceptance status | Confirm accepted (it is in the accepted Batch 2/2B baselines) / not | **Owner confirms in writing; 2C-0 updates the register and docs** | Removes contradiction R-21 |

---

## 6. Production dependencies

**Accounts and services (owner to create or approve; none created):**
- Vercel Pro team;
- Supabase Pro organisation with staging and production projects in `eu-central-1`;
- Stripe live account, activated and verified;
- e-mail provider (D31);
- hosted malware scanner (D4);
- Sentry EU (D47);
- domain registrar and DNS;
- Cloudflare Turnstile (free) for CAPTCHA;
- uptime monitor (free tier);
- EU object storage for backup dumps and the storage replica (for example a separate Supabase project bucket, Cloudflare R2 EU jurisdiction, or AWS S3 `eu-central-1`);
- a support mailbox (Google Workspace or Microsoft 365).

**Credentials (stored only in Vercel or Supabase secret settings; never in the repository or chat):**
- Supabase service-role key and anon key, per project;
- database password;
- `JOBS_SIGNING_SECRET` and `CRON_SECRET`, per environment;
- restricted Stripe key and webhook secret, per environment;
- e-mail API key, SMTP credentials and webhook signing secret;
- scanner API key;
- Sentry DSN and auth token;
- Turnstile secret;
- backup bucket credentials.

**Legal and company (owner, solicitor):**
- legal entity details;
- registered address and contact;
- ICO fee registration;
- VAT status;
- terms, privacy notice, cookie policy, refund policy, regulatory disclaimer;
- DMCC subscription-rules review;
- EU representative decision;
- DPAs with every sub-processor;
- records of processing;
- sub-processor list;
- transfer assessments.

**Commercial and financial (owner, accountant):**
- D64-A live prices;
- Business tier benchmarking;
- T1–T10 and A1–A8;
- revenue recognition for credits;
- refund and dormancy policy (D5, D6).

**Regulatory (qualified professional):** review of GB/EU/NI profiles and PIF templates (D13); sample CPSR (D15).

**Access needed for later stages, not now:**
- Vercel and Supabase dashboard or CLI tokens for staging (2C-1);
- GitHub admin for branch protection;
- hosted database access for AV-4.

---

## 7. Implementation roadmap

Each stage is separately authorised, ends with a report, CI on its own commit, and owner acceptance. Hosted changes are always staging first, then production only in 2C-11.

| Stage | Scope | Depends on | Acceptance criteria and verification |
|---|---|---|---|
| **2C-0 Decision closure and doc reconciliation** (docs only, no infrastructure) | Record D79–D88. Fix stale statuses (R-21). Update `repository-protection.md`. Correct `credit-engine.md` (orphan sweeper), `overview.md` (page cap), `tax-questions.md`. Write production checklists (this document). **Done:** accepted by the owner 2026-12-21 (`9896c62`); on `main` since 2026-12-22. The `soak.yml` comment and the `ALLOW_LIVE_PAYMENTS` entry in `.env.example` are configuration and were left for a stage that may change configuration. | Owner decisions | Docs consistent; CI green on the commit (met 2026-12-22, run 51033398827). No code or configuration change. |
| **2C-0a Repository privacy** | Make the repository private (D85). Decide GitHub Pro for D86 branch protection. No history rewrite. **Visibility done 2026-12-21**, followed by a read-only assessment. GitHub Pro is approved in principle; its purchase is not verified. | D85; plan decision | Visibility verified `private` through the API (met). Reference images no longer publicly served (met). Existing clones and caches are outside control (recorded). |
| **2C-0b External exposure and repository housekeeping** (read-only) | Investigate forks, clones and copies from the public period, the unexpected remote branch and pull request 7. **Reported to the owner 2026-12-21; report not stored in the repository; no acceptance recorded.** | 2C-0a | Findings reported. Copies outside GitHub cannot be excluded. Any clean-up needs separate authorisation. |
| **2C-0c External archive verification** (read-only) | Check public archives and search indexes. **Reported to the owner 2026-12-21; report not stored in the repository; no acceptance recorded.** The main archives could not be reached. | 2C-0b | Partly met: a search-engine entry for the landing page was confirmed. The exposure question stays open. |
| **2C-0d Next.js 16.5.3 security update** | `next` and `eslint-config-next` 16.5.1 → 16.5.3 only. **Done:** accepted by the owner 2026-12-21 (`6282ba9`); on `main` since 2026-12-22. | 2C-0 baseline `fe51451` | CI green (met, run 50958848600). GHSA-7v27-pfr2-q832 and GHSA-ccxq-p9j9-rxm5 NOT VERIFIED; hosted verification outstanding, to be done in or after 2C-1. |
| **2C-1 Hosted staging environment** | Vercel Pro project (Preview = staging, protected). Supabase staging project (`eu-central-1`). Apply migrations by CLI from the accepted commit. Hosted Auth checklist (D51). AV-4 and Supabase-schema audit. Hosted cron run. Branch protection and `main` (D86). Pin CI Actions and images. Secrets per environment. | 2C-0; D16, D86 | Staging deploys from protected `main`. All migrations applied with no differences. Cron observed for 24 h. AV-4 report. Switches verified **off** on staging. |
| **2C-2 Admin Console foundations** | Admin route group (404 gate). Roles (migration). Read wrappers with `admin.read` audit. Admin/member exclusivity trigger. Health, Organisations, Audit viewer (read-only). Complete N10 items (clock skew, recovery codes, wrapper rate limits, session timebox). | 2C-1; D45 | Cross-organisation and non-admin refusal tests (database, E2E). AV-4 on staging. Audit rows for every read. N10 closure report. |
| **2C-3 Admin operations and invitations** | Write modules via wrappers (credits with fresh MFA, jobs, billing review, organisation suspension). **Administrator-granted credits: individual grants and campaigns with preview and confirmation (§3A.1).** Document-access grant. Invitation wrappers (D79; migration number chosen in the stage, never 3900). Member e-mail visibility (D80). Upload switch migration if it is combined (D87). | 2C-2; D79, D80; credit spending-priority decision before campaigns go live | Two-person or consent grant tested. Grant and campaign tests per §3A.1 (idempotency, duplicate execution, preview mismatch, isolation, compensating correction, ledger and lot invariants). Invitation create, revoke and accept as `authenticated` only. N8 closed. Rate limits tested. Old service-role path revoked. |
| **2C-4 Hosted document security** | Scanner implementation (D4). `uploads` flag (D87). Unscannable handling. Quarantine clean-up. S4-06. Retention policy and minimum deletion (D18, needs legal input). | 2C-1; D4, D87, D18 | Staging: EICAR rejected, clean promoted, outage → unavailable → rescan. Integrity sweep clean. No unscanned promotion (test). |
| **2C-5 Transactional e-mail** | Provider transport with idempotency. Bounce and complaint webhook and suppression. Supabase custom SMTP. Domain SPF/DKIM/DMARC. Invitation e-mail. D78 content (after D30). | 2C-1; D31; domain; D30 for billing content | Staging: auth e-mails delivered, DMARC aligned, bounce suppression, no bodies in logs, enumeration tests. |
| **2C-6 Commercial and public site corrections** | Site-wide noindex now (D81). Free wording (D83). E-mail template fixes under D84. Company and legal pages with supplied text (D82, D30). VAT line (T1). Sub-processor list. Records of processing. | D81–D84; legal texts | Wording tests. O-1 differential re-run with no differences. Legal pages reviewed by solicitor. |
| **2C-7 Production readiness of operations** | Sentry EU and alerts (D47). `/api/health`. Uptime check. Backups, PITR, storage replica (D42). Restore drill. Incident-response, secret-rotation, LOT_DRIFT recovery (D-R3-5) and PL001 alert runbooks. Rate-limit purge (N9). Vercel Firewall rules. | 2C-1; D42, D47 | Documented restore drill into staging with measured RPO and RTO. Alert fired and received for each rule. |
| **2C-8 Billing live-readiness** | F-14 guard and restoration decisions. Stage 7.4b acceptance or inert proof. Portal-config guard. Webhook latency (U-4) on staging. D64-A, T-decisions, D30 checkout wording. Live account set-up (no live charge). | 2C-1, 2C-6, 2C-7; F-14 decisions; accountant; solicitor | Full billing suite plus F-14 tests green. Staging end-to-end with Stripe test mode on hosted infrastructure. Live set-up checklist complete except the smoke test. |
| **2C-9 PDF generation production-readiness** | Serverless Chromium (D36) spike then implementation. ICC tracing fix. Hosted timing and memory (S3-U5, D34). Professional template and profile review (D13). D33, D38. Generation Admin Health. | 2C-1, 2C-2; professional reviewer | Staging: generation and export succeed within limits. veraPDF on hosted output. Failure releases credit. D37 decision pack. |
| **2C-10 Security and release verification** | CSP enforce. CAPTCHA (D12). Penetration test (D46). Full regression on staging. Release checklist (§9) signed off. | 2C-2 to 2C-9 | Pen test findings fixed or accepted. CSP violations zero over a soak period. |
| **2C-11 Controlled production launch** | Production Supabase (fresh database, no test history). Migrations. Live Stripe catalogue. Live webhook. Live smoke test and refund. Switches per approvals. Invite-only first customers. | All above; explicit launch approval | Smoke tests. Monitoring green for 72 h. Rollback plan rehearsed. |
| **2C-12 Post-launch stabilisation** | Error budget review. Reconciliation results. Backup verification. Support process. Decide public sign-up (CAPTCHA, D63). | 2C-11 | 30-day report. |

**Parallelism.**
- After 2C-1: 2C-2, 2C-4, 2C-5 and 2C-7 can proceed in any order. They are independent except for shared migrations, which must be ordered and must never use 3900.
- 2C-6 legal content waits for external inputs, but its noindex and wording parts can be done any time after decisions.
- 2C-8 and 2C-9 wait on professional and commercial inputs and are likely the critical path.

---

## 8. Cost model (GBP, estimates)

Prices are from my knowledge of published plans and **have not been checked live**. All must be confirmed on the providers' pricing pages before purchase. Conversion assumption: US$1 ≈ £0.79. Excludes VAT on the services themselves.

**Recurring, monthly**

| Item | Mandatory? | Estimate |
|---|---|---|
| Vercel Pro (1 seat; includes usage allowance) | **Mandatory** | ~£16 (+ usage overage, likely £0 at launch volume) |
| Supabase Pro organisation (includes $10 compute credit) | **Mandatory** | ~£20 |
| Supabase production compute Small (needed for PITR) | Mandatory if PITR | ~£4–12 net of credit |
| Supabase staging project (Micro) | **Mandatory** (separation) | ~£8 |
| Supabase PITR, 7 days | Recommended (D42) | ~£80 |
| Backup dumps and storage replica (EU object store) | **Mandatory** (D42 minimum) | ~£1–5 |
| E-mail provider (free tier ≈ 3,000/month and a daily cap; paid tier ≈ 50,000/month) | **Mandatory** (free tier may suffice initially) | £0–16 |
| Hosted malware scanner | **Mandatory** for uploads | ~£10–40 (API per-scan pricing or a warm EU container) |
| Sentry (free developer tier possible; Team plan) | Recommended | £0–21 |
| Uptime monitoring | Recommended | £0 (free tier) |
| CAPTCHA (Turnstile) | **Mandatory** before public sign-up | £0 |
| Domain (annual ≈ £10–15) | **Mandatory** | ~£1 |
| Support mailbox (Workspace or M365, 1 user) | **Mandatory** (contact duty) | ~£6–9 |
| GitHub (private repository; GitHub Pro for branch protection, D86) | Conditional (D86) | Price not confirmed; **not included in the totals**. GitHub Pro does not include secret scanning or push protection; for this user-owned private repository their availability is NOT VERIFIED (`docs/security/repository-protection.md`) |
| **Total 1: mandatory, no PITR** (e-mail £0–16) | | **≈ £62–115 per month** (£744–1,380 per year) |
| **Total 2: Total 1 plus PITR and the compute it needs** | | **≈ £146–207 per month** |
| **Total 3: Total 2 plus Sentry (£0–21)** | | **≈ £146–228 per month** |
| *Total 3 if the paid e-mail and Sentry plans are both bought (£16 + £21)* | | *≈ £183–228 per month* |

*Recalculated 2026-12-22 (Revision 3) from the items above. Revision 2 showed £65–115 and £150–200, and £75–115 in section 1. The ICO fee (about £52 per year, or £4 per month) is not included. VAT is excluded, and current provider prices were not re-checked.*

*Hypothetical scenario without a scanner: Total 1 would be about £52–75 per month. It applies only if the D87 upload switch is implemented and verified disabled. D87 is an approved design, not an implemented control, so this figure must not be used as the current minimum.*

**Transaction costs (Stripe).**
- No monthly fee.
- Standard UK cards about 1.5% + 20p; EEA cards about 2.5% + 20p; international about 3.25% + 20p.
- **Stripe Billing about 0.7% of recurring volume.**
- Stripe Tax about 0.5% per transaction if enabled.
- Example: the £5 Starter tier costs about 1.5% + 20p + 0.7% ≈ **31p per month (≈6%)**. The 20p fixed fee is material at these price points; consider for D64-A.
- Disputes about £20 each.

**AI:** £0 while off. The internal target is £0.05–£0.08 per completed PIF, if ever enabled.

**One-off (indicative ranges; obtain quotes):**

| Item | Range |
|---|---|
| Solicitor: terms, privacy, cookies, consumer-rights and subscription review (D30) | £1,000–£3,500 |
| Accountant: VAT/OSS, revenue recognition (T1–T10, A1–A8) | £300–£1,500 |
| Regulatory professional review of templates and profiles (D13) | £1,000–£4,000 |
| Penetration test (D46), small web application | £2,000–£6,000 |
| **Total one-off** | **≈ £4,300–£15,000** |

Recurring yearly: ICO data protection fee (tier 1), about £52 per year. It is not a one-off cost.

---

## 9. Release-readiness checklist (production launch)

Every item must be ticked with evidence. "Verified" means demonstrated on staging and, where stated, production.

**Governance**
- [ ] Owner decisions recorded: D79–D88 (IDs approved), D4, D12, D13, D16, D18, D19, D30, D31, D36, D37, D42, D45, D46, D47, D64-A, T1–T10, Stage 7.4b, F-14 and OD-2b handling.
- [ ] Documentation consistent with code (2C-0); this checklist signed by the owner.
- [x] Repository made private (D85; verified 2026-12-22).
- [ ] Reference images not republished; `main` protected and made the default branch (D86; `main` exists since 2026-12-21); GitHub plan for private branch protection confirmed.

**Infrastructure**
- [ ] Vercel Pro production and preview environments; deployment protection on preview.
- [ ] Supabase production (fresh database) and staging in `eu-central-1`; all migrations applied; switches as approved.
- [ ] Hosted Auth checklist (D51) done; AV-4 and Supabase-schema audit done.
- [ ] Cron running every 5 minutes, observed; job health green.
- [ ] Secrets per environment; rotation runbook; no secrets in Git (secret scanning on).

**Data protection and recovery**
- [ ] Backups, PITR or dump, storage replica; **restore drill completed** with measured RPO and RTO.
- [ ] Retention and deletion policy implemented to the agreed minimum (D18).
- [ ] Records of processing, sub-processor list, DPAs, transfer assessments, ICO registration.

**Security**
- [ ] CSP enforced; CAPTCHA on; Vercel Firewall rules; N3, N4 and N9 handled.
- [ ] Admin Console live with roles, audit and document grants; N10 closed.
- [ ] Administrator-granted credits (§3A.1): individual grants and campaigns, optional expiry, mandatory preview and explicit confirmation, ledger-only accounting with compensating corrections, per-organisation campaign results, audit, idempotency and duplicate protection, no customer-reachable minting path. Hosted-verified on staging. Credit spending priority decided by the owner.
- [ ] Invitations via authenticated wrappers; N8 closed.
- [ ] Hosted scanner verified (EICAR); uploads flag on only after verification.
- [ ] Penetration test done; findings resolved or accepted.
- [ ] Sentry and alerts verified for each rule; uptime check.

**Billing**
- [ ] F-14 resolved; F-13 and R5 decided; Stage 7.4b accepted or proven inert with `plan_changes` off.
- [ ] D64-A live prices approved; Stripe live account verified; restricted key; live catalogue linked in production; portal configuration mandatory and set; live webhook with exact event types.
- [ ] Tax mode per accountant; VAT wording on site and invoices.
- [ ] Checkout consumer wording and 14-day waiver capture approved by the solicitor.
- [ ] Live smoke purchase and refund completed.

**Product**
- [ ] Serverless Chromium verified; ICC tracing fixed; hosted timings within limits.
- [ ] Templates and regulatory profiles professionally reviewed; D37 approved.
- [ ] E-mail live: auth via SMTP, billing (D78) and invitations; SPF, DKIM and DMARC aligned; bounce suppression.
- [ ] Wording: signup sentence removed or gated; e-mail templates fixed (`:83`, `:110`); no "compliant", "approved" or "safe" claims (existing detector).
- [ ] Legal pages final; company identity in footer and e-mails; contact live; VAT line.
- [ ] Indexing switched on only at launch; sitemap and robots.
- [ ] AI remains **off**; mock refused on all Vercel environments with the gate open.

**Operations**
- [ ] Runbooks: incident response (with ICO 72-hour notification), backup/restore, secret rotation, webhook replay, disputes and refunds, LOT_DRIFT, scanner outage, job dead-letter.
- [ ] Support mailbox monitored; complaints process.
- [ ] Rollback rehearsed (Vercel instant rollback; forward-only migration plan).

---

## 10. Recommended next milestone

**Revision 3 (2026-12-22).** Items 1 and 2 of Revision 2 below are done: the repository is private, and 2C-0 is accepted and on `main`. Next, each with its own authorisation:
1. Complete D86: confirm the GitHub plan and price, protect `main`, and make it the default branch.
2. Decide the open R-1 finding (job-recovery isolation for errors other than a genuine `LOT_DRIFT`; `docs/operations/jobs.md` §1).
3. **2C-1 (hosted staging)** stays the first implementation stage. It needs D16 and is not authorised.

**Revision 2 (after 2C-0):**
1. **Urgent:** a separately authorised action to make the repository private (D85, stage 2C-0a). With it, decide on GitHub Pro, so that D86 branch protection is available on a private repository.
2. **Owner review and acceptance of 2C-0**, then an authorised documentation-only commit. The branch for that commit needs the owner's choice, because D86 (protected `main`) is not yet in place.
3. **2C-1 (hosted staging)** stays the first implementation stage. It needs D16 approval. It is not authorised.

The Revision 1 text follows, kept for the record.

1. **First, 2C-0: Decision closure and documentation reconciliation.** Documentation only, no infrastructure, no cost.
   - Approve or amend the proposed IDs D79–D88 and the decisions in §5. **D85 (public repository and published images) is urgent.**
   - Confirm in writing the acceptance status of Batch 1 (migration 3890).
   - Then authorise a documentation-only commit that records them and fixes the stale statements (R-21).
2. **Then, as the first implementation stage: 2C-1, Hosted staging environment.**
   - It is the prerequisite for verifying almost everything else: AV-4, hosted Auth, cron, scanner, e-mail, Chromium and restore drills.
   - It needs owner approval of D16 (Vercel Pro and Supabase staging; about £40–£60 per month from the start) and D86 (protected `main` at `fe51451`).
   - It also needs the owner to create the accounts, or to provide scoped access tokens through the platform's secret settings, never in chat.
   - It changes no application behaviour and keeps every switch off.

No Batch 2C implementation has been started. I am stopping here for owner instructions.
