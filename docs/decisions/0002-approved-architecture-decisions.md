# ADR 0002 — Approved architecture decisions

- **Status:** Accepted
- **Date:** 2026-12-15
- **Decided by:** product owner, after architecture review of the initial proposal
- **Supersedes:** items 1–4 of [0001](0001-open-decisions.md)
- **Amended by:** [Amendment 1 to §3](#amendment-1-to-3) at the end of this record. It sets the
  region of the current staging environment only; the original text of §3 is kept unchanged.

## Context

The initial architecture proposal (commit `d72bd35`, docs under `docs/`) was reviewed. The owner
approved the overall direction and made the decisions below. They are final unless replaced by a
later ADR.

## Decisions

### 1. Two customer routes; free customers may buy credits

- **Subscription customers:** £2/month or £18/year, 5 PIF generations per monthly allowance
  period, and extra credits available for purchase.
- **Free customers:** free registration, product drafts, document storage and access to saved
  documents. They can buy credit packs **without subscribing** and generate PIFs with purchased
  credits.
- Free customers **never** receive the monthly allowance. "Subscribed" is derived (active status
  and `paid_through > now()`), never a stored flag.

### 2. Full organisation and role model in the database from day one

Roles: owner, admin, editor and viewer, with organisation membership and RLS access control,
built in Milestone 1. The first customer UI stays simple (one organisation, no invitation
screens). `organisation_invitations` is created now, so team features later need no redesign.

### 3. Hosting region

Supabase **Frankfurt (`eu-central-1`)** is the primary database and storage region. Vercel
functions are pinned to **`fra1`**. All external service locations and transfers are documented in
`docs/security/security-model.md` §6. **Regional hosting alone is not treated as proof of GDPR
compliance.**

### 4. VAT and payments

- Configurable Stripe Tax integration, **with collection off by default** (`TAX_MODE=off`). No VAT
  registration status is assumed.
- Advertised UK consumer prices stay £2 / £18, and the GBP pack prices are unchanged. Stripe
  Prices are tax-inclusive, so the consumer price is the same whatever the tax setting.
- Billing country, B2B/B2C classification and VAT numbers are stored and synced to Stripe.
- The tax module is separate from pricing, and every payment records its tax details.
- Collection is activated only after professional confirmation of the UK and EU treatment. The
  outstanding questions are T1–T10 in ADR 0001.

### 5. Background jobs

The PostgreSQL queue is retained and strengthened: a single `jobs` table, immediate dispatch via
`after()`, chained draining, scheduled retries with backoff, idempotency keys, lease-based locking
with lease tokens, per-kind timeouts, `dead` (dead-letter) state with hooks, admin visibility and
requeue, and a configurable backstop tick. **Correctness does not depend on cron frequency.**
Built for Vercel Pro (commercial). `extraction_jobs` is replaced by `jobs`; `generation_jobs`
remains the customer-visible generation record.

### 6. Credit engine safeguards

- Two separate balances (allowance and purchased). **Allowance is always consumed first.**
- The required test matrix is in `docs/billing/credit-engine.md` §10a.
- PIF versions are content-addressed: `unique(pif_record_id, content_hash)`. Regenerating an
  identical version is free. Any change to the PIF content creates a new version that needs one
  credit. Downloads of existing PDFs never need credits or a subscription.

### 7. Regulatory status model

Separate GB, NI and EU profiles are retained. The system distinguishes **Draft**, **Incomplete
PIF**, **All required documentation supplied** (presence only, not a determination) and
**Professional CPSR missing** (a separate CPSR status). No output may call a document
safety-approved or legally compliant; a CI test and an output filter enforce this.

### 8. Additions to the brief's schema

`organisation_invitations`, `platform_admins`, `responsible_persons`, `stripe_events`, `jobs`,
`ai_usage_events` and `rate_limit_buckets`, plus the ledger type `subscription_expiry`, are
accepted as justified (30 tables in total; ADR 0003 adds `organisation_ai_consents`, making 31).

## Consequences

- Milestone 1 grows to include the job-queue core and tax fields. This avoids retrofitting
  migrations later.
- Tax plumbing ships in Milestone 4, but revenue is recorded gross with `tax_minor = 0` until tax
  collection is switched on.
- The content-hash rule is simple and predictable, but it charges for trivial edits. Revisit after
  launch (open decision D2).
- Application development waits for the owner's go-ahead on Milestone 1.

## Amendment 1 to §3

**Region of the staging environment: London**

| | |
|---|---|
| **Decided by** | Product owner |
| **Date** | 2026-12-31 |
| **Applies to** | The current staging environment only: the Supabase project "PIF Studio Staging" on the Free plan |
| **Effect on §3** | Supersedes it for that environment. §3 stays above, unchanged, as the record of what was decided on 2026-12-15 |

### A. Decision

1. **London, United Kingdom (`eu-west-2`)** is the approved Supabase region for the current staging
   environment.
2. Frankfurt is no longer required for this staging environment.
3. This does not change the approved production region. For production, §3 stands: Supabase
   Frankfurt (`eu-central-1`).
4. Any decision about the production region needs separate owner approval. The choice of London for
   staging is not a precedent for it.

### B. What this does not decide

- **Data residency and compliance.** No assumption changes, and none may be inferred from this
  amendment. §3 still applies: regional hosting alone is not treated as proof of GDPR compliance.
  Staging holds invented data only, never customer data. Transfers, processor terms and lawful
  bases stay as recorded in `docs/security/security-model.md` §6 and still need review before
  launch.
- **Vercel.** The function region stays `fra1` (`vercel.json`). No Vercel project for PIF Studio
  is created or approved here.
- **Implementation.** This is a documentation decision. It does not authorise access to the hosted
  database, hosted migrations, hosted Auth settings (D51), AV-4 or a deployment.

### C. Consequences

- If Vercel functions in `fra1` use this project, each database request travels between Frankfurt
  and London. Response times measured on staging therefore do not represent a production setup with
  both in Frankfurt. This must be stated wherever staging measurements are used, including the
  calibration of the A1 thresholds (`docs/operations/generation-monitoring.md`).
- Staging and production would run in different regions. Checks that depend on the region must be
  repeated for production.

### D. Effect on other records

| Record | Effect |
|---|---|
| [0001](0001-open-decisions.md), item 3 (hosting region) | Production unchanged; staging is London |
| D16 | Supabase staging part: the project exists. Vercel and Sentry stay open |
| Earlier review documents that place staging in Frankfurt | Superseded on that point only. They keep their wording as dated records |
