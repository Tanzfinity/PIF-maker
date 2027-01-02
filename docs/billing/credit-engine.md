# Subscription, credit, tax and Stripe architecture

Status: **approved direction** (ADR 0002–0004, 2026-12-15).

> Where the switch `product_limits` is on, a final PIF needs a place in the product plan instead of a credit (migration
> 4020, `docs/architecture/product-places.md`). This document describes the rules where the switch is off.

## 1. Principles

1. Credits belong to the **organisation**. The acting user is recorded on every ledger row.
2. There are two balances that never mix: **subscription allowance credits** (expire at period end)
   and **purchased credits** (do not expire while the account exists).
3. Every credit change is **one Postgres transaction** in a `SECURITY DEFINER` function. That
   function first locks the organisation's `credit_balances` row (`SELECT … FOR UPDATE`), so all
   credit operations for one organisation are serialised. No credit arithmetic happens in TypeScript.
4. Every change carries an **idempotency key**. `credit_transactions.idempotency_key` is `UNIQUE`,
   so a replay returns the original result and changes nothing.
5. The ledger is **append-only**: a trigger rejects UPDATE and DELETE, including for `service_role`.
6. The frontend displays balances but never supplies them. Stripe is the source of truth for
   payment; the database is the source of truth for credits.

## 2. Customer routes

| | **Free customer** | **Subscription customer** |
|---|---|---|
| Price | £0 | £2.00 / month or £18.00 / year (advertised consumer prices) |
| Registration, product drafts, wizard, document storage, saved-document access | ✓ | ✓ |
| Monthly allowance (5 credits per allowance period) | **✗ never** | ✓ |
| Buy credit packs (1 / 5 / 10 / 25 at £1.29 / £6.45 / £12.90 / £32.25) | ✓ | ✓ |
| Generate PIFs | with purchased credits only | allowance first, then purchased |
| Download previously generated PIFs | ✓ free | ✓ free |
| AI assistance | not available | not available |

An organisation is **subscribed** when it has a subscription with `status = 'active'` (or
`trialing`, if trials are ever enabled) and `paid_through > now()`. Every other organisation is a
**free customer**, including former subscribers. The billing route is derived from this rule and
never stored as a flag the app could forget to update.

Free customers start in the same place as everyone else. There is no separate account type to
migrate when someone subscribes or cancels, and purchased credits carry across both changes.

## 3. Allowance periods: one model for monthly and annual

Stripe bills annual plans once a year, so Stripe invoices cannot drive monthly allocation. Both
plans use the same calendar:

```
period k = [ anchor + k months , anchor + (k+1) months )      -- k = 0,1,2,…
```

`anchor` is the subscription's `billing_cycle_anchor`. Month arithmetic always counts from the
original anchor day, clamped to month end (31 Jan → 28/29 Feb → 31 Mar). This matches how Stripe
advances monthly billing periods, so for monthly plans each allowance period equals the billing
period.

A period is **entitled** only when all of these hold:

- the organisation is subscribed (§2);
- `period_start < subscriptions.paid_through`, where `paid_through` is moved forward **only** by a
  paid invoice (`invoice.paid`) to that invoice's period end. A monthly invoice covers a month and
  an annual invoice a year. **A failed or unpaid invoice never moves `paid_through`, so it never
  produces credits.**
- `period_start >= subscriptions.entitlement_start`.

### `ensure_current_allowance(org_id)`: lazy, idempotent, with backstops

1. Lock `credit_balances`.
2. Expire every `active` allowance whose `period_end <= now()`, writing a `subscription_expiry`
   ledger row for its unused credits (`granted − consumed − held`).
3. If the organisation is subscribed, compute k for `now()`. If period k is entitled and no row
   exists for `(subscription_id, k)`, insert a `subscription_allowances` row with
   `granted = credits_per_period` (5, from plan config) and write a `subscription_allocation`
   ledger row with key `alloc:{subscription_id}:{k}`.
4. Free customers: steps 1–2 only. No allowance is ever created.

The function runs at the start of every credit operation and every balance read. It also runs from
`invoice.paid` and from a daily backstop job, so emails and admin views don't wait for a login. The
unique key `(subscription_id, period_index)` makes races between those callers harmless.

**Consequences:**

- Annual: 12 periods × 5 = 60 credits per year, 5 at a time. Nothing is granted up front: the
  insert only ever creates the period containing `now()`.
- Unused allowance credits expire at period end and never roll over. Expiry is **lazy and
  idempotent**: every credit operation first runs `ensure_current_allowance`, which expires ended
  periods (ledger `subscription_expiry`) before allocating the current one, so the result never
  depends on a timer. A credit held across the period boundary and then released expires at once.
- `past_due`: credits already granted for the current period stay usable until that period ends.
  No new period is granted until payment succeeds.

## 4. Balances

| Store | Meaning |
|---|---|
| `subscription_allowances` (one row per subscription period) | `granted`, `consumed`, `held`, `expired`. `CHECK (consumed + held + expired <= granted)`. Available = `granted − consumed − held` while `status = 'active'` |
| `credit_balances` (one row per organisation) | `purchased_available`, `purchased_held` (both `>= 0`), and an `allowance_available` cache for display. Also the per-organisation lock row |

### Ledger-based reconciliation

`reconcile_balances()` runs nightly as a scheduled job. It recomputes every balance from
`SUM(credit_transactions)`, grouped by organisation, source and allowance, and compares the result
with `credit_balances` and `subscription_allowances`. Any drift writes an `audit_logs` row
(`credit.reconciliation_drift`); the *planned* admin console will show it (no Sentry or paid
alerting yet, D47). **It never
repairs anything automatically.** Corrections go through `admin_adjust_credits` with a reason.

## 5. What is free, what costs a credit, and how versions work (ADR 0003)

### 5.1 Charging rules

| Action | Cost |
|---|---|
| Create or edit product drafts and product information | Free |
| Save incomplete PIF records (wizard, autosave) | Free |
| Upload supporting documents and CPSRs | Free |
| Run completeness checks | Free |
| AI-assisted preparation | Not available (ADR 0003, Amendment 1 to §3). No credit rule depends on it |
| **Draft preview** of a PIF (watermarked "DRAFT PREVIEW", not stored, not a version) | Free (rate-limited) |
| **Generate a final PIF PDF** for a new major version | **1 credit** |
| Download any existing PIF or document | Free, no subscription needed |
| Correct a technical generation error (failed job, defective rendering) | Free |
| **Minor revision**: changes that don't touch material fields (§5.2) | Free |
| **Correction revision**: correcting spelling or data-entry errors in material fields (§5.3) | Free |
| **Material change**: a new major version (§5.2) | **1 credit** |

No ordinary document-management action is ever charged. The **only** chargeable event is
generating a new major PIF version.

### 5.2 Materiality: a deterministic, versioned rule set

When the user clicks Generate, the server (not the client) builds a canonical snapshot from the
database and computes two hashes:

- `content_hash`: the whole PIF content (all section data, attached document hashes, profile
  version). It excludes timestamps, autosave metadata and the PDF template version.
- `material_hash`: **only the material fields** below, after normalisation (Unicode NFC, case
  folding, collapsed whitespace and punctuation in names and INCI, numbers parsed to canonical
  decimal and unit).

**Materiality rules v1** (`lib/regulatory/materiality/v1.ts`; the version is stored on every PIF
version):

| Material (a change needs a new major version and 1 credit) | Minor (free revision) |
|---|---|
| Product name (normalised), product type, category, intended purpose/use | Product description and other narrative text, spelling and formatting fixes |
| Ingredient set by normalised INCI name (added, removed or replaced) | Ingredient trade names, functions, supplier names, CAS numbers, ordering |
| Any ingredient concentration value or unit (after normalisation) | INCI spelling differences that disappear under normalisation |
| Manufacturer legal identity or manufacturing site | Manufacturing method narrative, GMP evidence wording |
| Responsible Person legal identity (name + country) | RP address, email and phone corrections for the same legal entity |
| Set of claim **categories** (a claim type added or removed) | Claim wording within the same categories |
| Market (inherent: one PIF record per market) | **Any document added, replaced or removed, including CPSRs, test reports and evidence.** Completing an incomplete PIF is therefore free. Animal-testing declaration text. |

The rule set is configuration with unit tests. Changing it means a new rules version and an ADR.
Existing versions keep the rules version they were classified under.

### 5.3 Corrections versus actual changes (D17, ADR 0004)

A material-field difference is **not** automatically chargeable. The rules separate:

- **correcting** what was recorded (spelling mistakes, accidental data-entry errors, previously
  entered incorrect information), which is free; from
- **actually changing** the product or its regulatory identity (a genuine reformulation, new
  concentrations, a new purpose, manufacturer, RP legal entity or claim type), which costs
  1 credit.

The rules are deterministic, computed on the server, and never decided by AI.

**Covered material states.** For each PIF record, the server keeps the set of material states the
customer has already paid for. That is the `material_hash` of every **charged** version, plus every
**correction revision** derived from one (a corrected state replaces the erroneous record of the
same product, so it is covered too).

**Change items.** If the current `material_hash` is not covered, the materiality module computes a
field-level diff of the material fields against the **latest covered version** (the base). Each
item has a stable key (`sha256(path | old | new)`), the old and new values, and one classification:

| Classification | Rule (deterministic) | Charged? |
|---|---|---|
| `auto_spelling_correction` | Text material fields only (product name, INCI name, manufacturer name, RP legal name). After normalisation, Damerau–Levenshtein distance ≤ 2, value length ≥ 6, **no digit changed**, and the change is not an ingredient addition or removal. Example: GLYCERINE → GLYCERIN. Counter-example: CI 77491 → CI 77492 (a digit changed). | No |
| `declared_correction` | The customer marks the item, in the pre-generation review, as correcting an entry error in the base version, with a mandatory reason (≥ 10 characters). For concentration and ingredient-set items they also confirm: *"The product as made and sold has not changed; the previous version recorded it incorrectly."* | No |
| `material_change` | Any other material item | **Yes** |

**Decision when the user generates** (migration 3930, WP3; the first rule that applies decides, and only versions with
a stored PDF count as paid):

```
1. Same content_hash as an existing version with a stored PDF          → return that version              (free)
2. material_hash is a covered state (incl. returning to a paid state)  → new MINOR version vN.(m+1)        (free)
3. Every change item is auto_spelling_correction or declared_correction → new CORRECTION revision vN.(m+1) (free)
                                                                          its material state becomes covered
4. Any item is material_change, or there is no covered state yet       → new MAJOR version v(N+1).0       (1 credit)
   (first final PIF)
```

A failed version never decides what a new request costs. Its row is used again only when the new decision is the same:
the same content, kind of charge, base version, change items and reasons. A failed major version that is older than the
latest generated one stays history. Otherwise a new version row is made, and the failed one is kept unchanged.

If the PIF has details paid for under **other** materiality rules, a charge is refused with `RULES_VERSION_CHANGED`: the
stored values cannot be compared, so nobody is charged on a guess. A new rules version therefore needs its own migration
plan before it is released.

### 5.2a Availability switch

Final generation is switched off in the database (`app.feature_flags.pdf_generation`). The
Milestone 5 renderer exists and is tested, but switching it on is the owner's decision (D37). `request_generation` and `request_rerender` then refuse with
`GENERATION_UNAVAILABLE` **before** creating a version, reservation or job, so no customer can be
charged and no predictable failed jobs are created. `preview_generation` stays available and returns
`generation_available`. A job that fails after the switch is on is a genuine failure: it ends dead
and releases its credit. `request_generation` also rejects referenced documents that are not
available documents of the same organisation and record (`INVALID_DOCUMENTS`).

### 5.2b Eligibility (Milestone 5, ADR 0005)

Since migration 3930 the order is: role, switch, request key, credit lock, request key again, PIF lock, charging
decision, document checks, eligibility. A PIF version that already has its PDF is therefore answered with that PDF, and
an active attempt is joined or waited for, before eligibility is looked at. For everything else `request_generation`
refuses with `NOT_ELIGIBLE: <reason>`, before anything is created or reserved, unless all required documentation is supplied, the current
CPSR is declared and included, the completeness check is newer than every change, and the snapshot
matches the record's market, profile and documents (`docs/architecture/pdf-engine.md` §4). A
refusal creates no version, reservation or job. An idempotent replay of an already accepted
request is answered before the eligibility check, so a retried click never fails because the
record has since changed.

### 5.3a Confirmation flow (no credit reserved until the customer confirms)

1. **Review.** `preview_generation` (read-only) returns:
   - the outcome (identical, free revision, free correction or 1 credit);
   - every change item with old → new value and its classification;
   - a plain-language reason for any charge, for example: *"1 credit required: GLYCERIN
     concentration changed 3 % → 5 % (formulation change). If this corrects an entry error in
     v1.0, mark it as a correction below."*;
   - a `classification_token`, computed by the database as `sha256(record | latest generated
     version | content_hash | material_hash | outcome | change items incl. declarations)`. The
     rules version is part of both hashes, so a rules change also changes the token;
   - since migration 3930, `credit_source`: the kind of credit that would be used now (monthly,
     sign-up or purchased). It is also the second part of the token.
2. **Declare.** The customer may mark items as corrections and give reasons. The preview is
   recomputed on the server.
3. **Confirm or cancel.** Cancel writes nothing. Confirm calls `request_generation` with the
   declarations and the token.
4. **Server re-check.** The server recomputes from the database. If the result no longer matches
   the token (the data changed meanwhile), it returns `CLASSIFICATION_CHANGED` and nothing is
   reserved. The customer reviews again.
5. Only then is a credit reserved (case 4) or a free job queued (cases 2–3). If the credit taken is
   of another kind than the one shown, the whole request is undone with `CREDIT_SOURCE_CHANGED`, and
   the customer confirms again.

### 5.3b Accountability (deterrents, not charges)

- **Change history:** every insert, update and delete on products, formulations, ingredients,
  PIF records, PIF sections and responsible persons is written by database triggers to the
  append-only `change_history` table: who, when, table, row, and changed fields with old and new
  values.
- **Revision log in the PIF:** correction revisions print the corrected items, the old and new
  values, the reason and who declared them, for example "v1.1 corrects data-entry errors recorded
  in v1.0". Declarations are stored immutably in `pif_versions.material_changes`.
- **CPSR coverage check:** a correction to formulation items sets the record's CPSR status back to
  `uploaded_pending_declaration`. The customer must re-confirm that the attached CPSR covers the
  corrected formulation. This protects the documentation's integrity and is never a charge.
- **Abuse review:** organisations whose declared formulation corrections exceed a configured
  threshold (for example more than 3 per PIF record in 90 days) are flagged for admin review. There
  is no automatic charge. Misusing corrections to avoid charges breaches the Terms (legal review in
  M7).

### 5.3c Never charged

Failed generation (the reservation is released), technical corrections and identical re-rendering
(§5.4), minor revisions, correction revisions, returning to a covered state, and every
document-management action in §5.1.

- Free minor and correction revisions and re-renders are **rate-limited** (config, e.g. 10 per PIF
  record per day) to bound PDF compute cost. The limit never blocks a charged generation.

### 5.4 Technical error corrections (free)

- **Failed generation:** the reservation is released automatically when the job dies (§6). A retry
  of the same version reserves again and is charged only once, on success.
- **Defective PDF** (rendering bug, or a template fixed later): "Regenerate this version" re-renders
  the **same** version from its immutable snapshot as a new **rendition**. There is no new version
  and no credit. Previous renditions are kept (`pif_documents.supersedes_id`). Users are limited by
  the rate limit; admins can trigger it in bulk after a template fix.

### 5.5 Versions are never overwritten

Every generated major and minor version and every rendition is kept. Downloads of any of them are
free. `pif_versions` has `UNIQUE (pif_record_id, major_no, minor_no)`. Since migration 3930 the same
content may stand on several rows, but only one of them can have a PDF (partial unique index).

## 6. Generation lifecycle: reserve, then commit or release

```
        request_generation()  (charged versions only)
  available ───────────────────────────────────► held
      ▲                                           │
      │ release_reservation()                     │ commit_generation()
      │ (job dead / cancelled / reservation       ▼
      │  expired with no live lease)           consumed   (ledger: pif_generation)
      └───────────────────────────────────────────┘
```

### `request_generation(org_id, actor_id, pif_record_id, snapshot, content_hash, material_hash, material_changes, idempotency_key)`

Since migration 3930 (WP3). Every check that decides something runs after the lock that protects it, in a statement of
its own. A refusal undoes everything.

1. Check the actor is a member with role `editor` or higher, and that generation is switched on.
2. Look for the request key: the same press sent again gets its first answer without waiting for a lock. The same key
   with another content, declaration, confirmation or person is refused (`REQUEST_KEY_REUSED`). Otherwise lock
   `credit_balances` and look for the key **again**: only this second look decides that the request is new.
3. Lock the PIF. Refuse a deleted organisation (`ORGANISATION_DELETED`) and an archived PIF (`RECORD_ARCHIVED`).
   Existing PDFs stay available for download.
4. Apply the §5.3 decision.
   - Case 1 returns the existing version with `charged = false`, also while another version is being made.
   - If a version of this PIF is being made: the same request joins it (`in_progress`, nothing more is charged); any
     other content, declaration or decision is refused with `GENERATION_IN_PROGRESS`.
   - A PIF that is not eligible is refused (`NOT_ELIGIBLE`).
   - A token that no longer matches is refused (`CLASSIFICATION_CHANGED`).
   - Cases 2 and 3 create the version and a `generation_jobs` + `jobs` row with **no reservation**.
   - Case 4 needs the customer's confirmation and continues below.
5. Pick the source: **the active allowance first**, if it has an available credit; otherwise
   `purchased_available`; otherwise return `INSUFFICIENT_CREDITS`. Free customers can only reach
   the purchased branch. The UI then offers credit packs, and a subscription for free customers.
6. Move one credit from available to held. Insert a `credit_reservations` row, a `generation_jobs`
   row and a `jobs` queue row (kind `pif_generation`) in the same transaction, and write a
   `reservation` ledger row.

### Charging invariants (migration 3930)

The database refuses these for every role that writes through it, whichever function is used:

| Rule | Enforced by |
|---|---|
| INV-1 At most one version attempt of a PIF is open | Partial unique index on `generation_jobs` |
| INV-2 An attempt belongs to the PIF and organisation of its version | Foreign key over three columns |
| INV-3 The same details are paid for by at most one generated version | Partial unique index on `pif_versions` |
| INV-4 The same content has at most one generated version | Partial unique index on `pif_versions` |
| INV-5 A version has at most one held or used credit | Partial unique index on `credit_reservations` |
| INV-6 An attempt keeps its organisation, version, PIF, kind, request key and credit; it can never take another credit | Trigger, `ATTEMPT_IDENTITY` |
| INV-7 A generated major version has one used credit; every other generated version has none | Checked at commit, `CHARGE_INVARIANT` |
| INV-8 A held or used credit belongs to the paid attempt that names it, of the same version and organisation | Checked at commit, `CHARGE_INVARIANT` |

Because of INV-6, a staff requeue can no longer take a new credit for a paid attempt: it is refused, and the customer
generates again with a new confirmation. The requeue functions themselves are unchanged and stay unauthorised for use
with generation switched on.

An open **free** attempt whose queue job has ended (specification Q5) is closed by the next generation request of that
PIF, under the locks, when it holds no credit and no other live job names it.

The application check of WP2 (`lib/pif/charge-guard.ts`) stays on as a second barrier. Details and every test:
`docs/specifications/permanent-charging-safeguards-specification.md` and
`docs/reviews/wp3-generation-charging-implementation-report.md`.

### `commit_generation(generation_job_id, lease_token, storage_path, sha256, size_bytes, render)`

The worker calls this **only after the PDF is uploaded**. For free minor versions and re-renders,
there is no reservation and only the document row is written. In one transaction it:

- verifies the job lease (`overview.md` §4) and, for charged versions, that the reservation is
  still `held`;
- inserts the `pif_documents` row (`kind = generated_pif`);
- links it to the `pif_version`;
- marks the reservation `consumed` (allowance `held−1, consumed+1`, or `purchased_held−1`);
- writes a `pif_generation` ledger row;
- stores the render metadata (template, renderer, pages, duration) and audits `pif.generated`.

If this transaction fails, the uploaded file is an orphan. *Correction (2026-12-21, Batch 2C-0):*
an earlier version said "the storage sweeper removes it". No code deletes it: the integrity sweep
only reports orphans and never deletes (`lib/documents/integrity.ts`), and deletion and retention
are open (D18, D38). A customer is never charged for a PDF they can't see.

Stage 4.4 (migration 2700) guards:

- the lease must still be valid in time as well as by token: an expired lease that has not been
  reaped yet is refused with `LEASE_EXPIRED` (retryable; the next attempt reuses the stored object);
- a replay after a successful commit with the same storage path and SHA-256 returns the existing
  document id and charges, inserts and audits nothing again; any other object is refused
  (`STALE_LEASE`); the unique index on `(storage_bucket, storage_path)` stays;
- when a retry commits the object an earlier attempt stored, `render_metadata` records
  `reused_object: true` with the stored SHA-256 and size instead of the discarded render's details;
- locks are always taken in the order **credit balance → generation job → job** (see
  `docs/architecture/overview.md`, Locking). Since migration 3930 a request also locks the PIF and the version, between
  the balance and the generation job.

### `release_reservation(reservation_id, reason, idempotency_key)`

Called when a generation job moves to `dead` or `cancelled`. Also called by the sweeper when a
reservation's `expires_at` has passed **and** its job holds no live lease. D56 (migration 2700): the
public function and the sweeper refuse while the generation's queue job is `queued`, `running` or
`retry_scheduled` (`RESERVATION_IN_USE`; the sweeper skips it); only the dead-letter path
(`app.on_job_dead`) releases a credit a live job was using. A job that ended outside the queue does
not keep its credit: the sweeper releases it and closes the stale generation row as failed. It moves the credit from
held back to available and writes a `release` ledger row. The failed attempt stays on
`generation_jobs` with its error code.

If a subscription-sourced hold is released after its allowance period ended, the credit returns to
that period and expires immediately (`subscription_expiry`). The retry then uses the current
period, which keeps the no-accumulation rule consistent.

## 7. Ledger (`credit_transactions`)

| Column | Notes |
|---|---|
| `id`, `created_at` | |
| `organisation_id`, `actor_user_id` (null for system/Stripe) | |
| `type` | `subscription_allocation`, `subscription_expiry`, `purchase_allocation`, `reservation`, `release`, `pif_generation`, `refund`, `admin_adjustment` |
| `source` | `subscription` or `purchased` |
| `quantity` | Signed change to **available** (allocation +n, expiry −n, reservation −1, release +1, generation 0, refund −n) |
| `available_before/after`, `held_before/after` | For that source |
| `allowance_id`, `reservation_id`, `pif_version_id`, `payment_id`, `stripe_object_id` | Where applicable |
| `idempotency_key` | `UNIQUE NOT NULL` |
| `reason` | Required (CHECK) for `admin_adjustment` and `refund` |

## 8. Purchased credits

- Granted only through the verified webhook path (§9), never by the Checkout success page, which
  only polls `credit_balances`.
- Available to free and subscription customers alike.
- Never touched by subscription cancellation, expiry, payment failure or plan change.
- Refund: `refund_purchase(payment_id, credits, reason, key)` removes
  `min(credits, purchased_available)`. The balance never goes negative; any shortfall is recorded
  on the payment and flagged for admin review.

## 9. Stripe integration

Implemented in Milestone 4 (test mode only). Implementation detail, refund and dispute rules,
tests and the live-activation checklist: `docs/billing/stripe.md`.

### Objects and checkout

- One Stripe **Customer per organisation** (`organisations.stripe_customer_id`). It is created
  lazily at the first checkout, for free and subscription customers alike, and synced with the
  organisation's billing country, address, customer type and VAT number (§10).
- Six Prices, created by a script and with IDs held in env: monthly, annual, and packs 1/5/10/25.
  The client sends only a **product key** (`credits_5`); the server resolves the price ID, credit
  quantity and expected amount from the central pricing config.
- Checkout: `mode=subscription` for plans and `mode=payment` for packs.
  `client_reference_id = organisation_id`, and metadata carries `organisation_id`, `product_key`
  and `initiated_by`. Tax parameters come from the tax module (§10), not from the pricing module.
- Pack checkout is allowed **without** a subscription, so free customers can buy. Subscription
  checkout is refused if the organisation already has a non-terminal subscription; the user is sent
  to the Customer Portal instead.
- Customer Portal handles card updates, invoices and **cancel at period end**.
- Only payment methods that confirm synchronously (cards and wallets) are enabled in v1, so
  "paid" is known at `checkout.session.completed`. The async events are still handled, in case
  that changes.

### Webhook route `/api/stripe/webhook`

1. Read the **raw body** and verify it with `stripe.webhooks.constructEvent` and the endpoint
   secret. Return 400 on failure.
2. `INSERT INTO stripe_events … ON CONFLICT (id) DO NOTHING`. If the event is already
   `processed`, return 200.
3. **Fetch-on-event**: retrieve the current Subscription, Invoice or Checkout Session from the
   Stripe API instead of trusting the payload. This makes processing independent of event order.
4. Dispatch to an idempotent handler, which writes through SQL functions keyed on Stripe object
   IDs. Mark the event `processed`. On error, mark it `failed`, return 500 so Stripe retries, and
   keep the event for the *planned* admin console.
5. Pin the Stripe API version in code and on the endpoint. Version-dependent fields (the
   invoice→subscription link, tax totals) are read through one helper module.

| Event | Action |
|---|---|
| `checkout.session.completed`, mode=payment, `payment_status = paid` | `grant_purchased_credits`. Credits come from the **line-item price ID** matched to active `credit_products`, never from metadata. The subtotal before tax and the currency are checked against config. Tax details are recorded on `payments`. Key: `purchase:{session_id}` |
| `checkout.session.completed`, payment not yet `paid` | Record a pending payment. **No credits.** |
| `checkout.session.async_payment_succeeded` / `_failed` | Grant as above / mark the payment failed (no credits) |
| `checkout.session.completed`, mode=subscription | Link the subscription to the organisation and upsert `subscriptions`. **No credits here.** |
| `customer.subscription.created` / `updated` | Sync status, price, interval, `cancel_at_period_end`, current period and `billing_cycle_anchor` |
| `customer.subscription.deleted` | Status `canceled`. Allowances stop at `paid_through`. Purchased credits and documents are untouched. The organisation becomes a free customer. |
| `invoice.paid` / `invoice.payment_succeeded` | Upsert `payments` with tax details, move `paid_through` forward, call `ensure_current_allowance` |
| `invoice.payment_failed` | Record a failed payment. **No credits; `paid_through` unchanged.** Queues the `renewal_failed` email (`stripe.md` §11). |
| `charge.refunded` | Pack: `refund_purchase`. Subscription invoice: void the unused allowance of the refunded period (`subscription_expiry`, reason `refund`). |
| `charge.dispute.created` / `closed` | Flag the payment for admin review and put the payment's unused credits on hold (`dispute_hold`); won releases them (`dispute_release`), lost removes them; consumed credits are never reversed (approved D8, `stripe.md` §6). A dispute or refund for a payment not yet recorded fails so Stripe retries it. |

**Reconciliation:** a scheduled job lists the last 72 h of paid Checkout Sessions and Invoices
from Stripe and re-runs the handler for any without a matching `payments` row (safe because
handlers are idempotent). Webhook outages heal themselves.

**Plan changes (proposed for v1):** monthly ↔ annual switches take effect **at renewal**, with no
proration. Immediate switching stays disabled in the Portal.

## 10. Tax architecture (built, but collection stays off until confirmed)

Pricing and tax are separate modules.

- `lib/payments/pricing.ts` holds **list prices** in minor units: the approved GBP figures. It
  knows nothing about tax.
- `lib/payments/tax.ts` decides Checkout's tax parameters from configuration:

| Config | Values | Default |
|---|---|---|
| `TAX_MODE` | `off` \| `stripe_tax` | **`off`** |
| `TAX_PRICE_BEHAVIOR` | `inclusive` \| `exclusive` | `inclusive` |
| `TAX_ID_COLLECTION` | `true` \| `false` | `false` |
| `TAX_REQUIRE_BILLING_ADDRESS` | `true` \| `false` | `true` |

- Stripe Prices are created with `tax_behavior = inclusive`, so the advertised £2 / £18 and pack
  prices are the amounts a consumer pays whether or not tax is later collected. Stripe does not
  allow `tax_behavior` to change once set on a Price. If professional advice requires another
  treatment (for example ex-VAT B2B prices), new Prices are created and the config switched; old
  payments keep pointing at their old prices.
- While `TAX_MODE = off`, Checkout sends `automatic_tax.enabled = false` and the full amount is
  recorded as gross revenue with `tax_minor = 0` and `tax_mode = off`. No registration status is
  assumed. Setting `stripe_tax` only after registrations are configured in Stripe is an
  **operational decision**, recorded in `docs/decisions`.
- **Customer data:** `organisations.billing_country` (ISO 3166-1 alpha-2),
  `customer_type` (`consumer` \| `business`), `vat_number`, `vat_number_status`
  (`none`, `unverified`, `valid`, `invalid`), and billing address. These are synced to the Stripe
  Customer (address, `tax_ids`). Stripe's own tax ID verification result is stored when it is
  available.
- **Per transaction** (`payments`): `amount_subtotal_minor`, `amount_tax_minor`,
  `amount_total_minor`, `currency`, `tax_mode`, `tax_behavior`, `customer_country`,
  `customer_type`, `customer_vat_number`, `tax_breakdown jsonb` (jurisdiction, rate,
  taxability reason as returned by Stripe), and the Stripe invoice or session ID. Values are taken
  from the Stripe object at the time of payment and never recomputed.
- Location evidence for B2C digital services (billing country, card country if Stripe provides
  it, and an IP country code captured at checkout creation) is stored on the payment, for the
  accountant's assessment.

The outstanding accounting questions are listed in `docs/decisions/0001-open-decisions.md` §Tax.

## 10a. Required tests (Vitest integration against the local Postgres; written in Milestone 1 and extended in Milestone 4)

The tests live in `tests/integration/db/` and impersonate roles exactly as PostgREST does
(`set local role authenticated` plus `request.jwt.claims`). pgTAP was not needed: one TypeScript
test runner covers SQL, TypeScript-to-SQL contracts and concurrency (see `docs/architecture/testing.md`).

| Requirement | Test |
|---|---|
| Five monthly subscription credits | Monthly subscriber: period 0 gets exactly 5. Renewal paid: period 1 gets exactly 5. |
| Annual allocation, no 60 up front | Annual subscriber simulated over 13 months with the test clock: allowance after month 0 is 5; total allocated after 12 periods is 60; nothing in month 13 without renewal |
| No duplicate allocations | `ensure_current_allowance` run concurrently from 10 connections, plus duplicate `invoice.paid`: one row, one ledger entry |
| No credits for failed payments | `invoice.payment_failed`, unpaid checkout and async failure all leave balances and `paid_through` unchanged |
| Free customers never receive allowance | Free organisation with purchased credits: `ensure_current_allowance` creates nothing, and generation uses purchased credits |
| Purchased credit retention | Buy pack, subscribe, cancel, subscription deleted: purchased balance unchanged and still spendable |
| Subscription credit expiry | Unused allowance expires at the period boundary with an expiry ledger row; purchased is unchanged |
| Allowance before purchased | Organisation with both balances: the first generation uses allowance |
| Restoration after failed generation | Job reaches `dead`: credit released. Retry succeeds: net consumption 1. |
| Atomic reservations | 20 concurrent reserves with 1 credit: exactly 1 succeeds |
| Identical regeneration is free | Generate, then generate again with no change: same version, no new ledger rows |
| Minor revision is free | Fix description text, add a missing CPSR, change RP phone: version 1.1, no credit ledger rows |
| Material change charges | Change one ingredient concentration, then generate: version 2.0, exactly one credit |
| Revert to a previously paid material state is free | v1.0 (A), v2.0 (B), edit back to A: minor version, no credit |
| Spelling correction is free | GLYCERINE → GLYCERIN on a paid version: auto correction, v1.1, no credit |
| Digit change is not auto | CI 77491 → CI 77492 without declaration: 1 credit |
| Declared correction is free | Concentration 50 % → 5 % declared as an entry error with a reason: v1.1, no credit, CPSR re-confirmation required |
| Mixed changes charge | One declared correction plus one undeclared concentration change: 1 credit |
| Stale confirmation | Data changed after preview: `CLASSIFICATION_CHANGED`, nothing reserved |
| Change history | Every material-field edit appears in `change_history` with old and new values |
| Normalisation | INCI case and whitespace change only: minor |
| Re-render is free | "Regenerate this version": new rendition, same version, no credit; previous rendition kept |
| Ordinary document management is free | Upload, delete, edit, autosave, completeness check, preview: zero credit ledger rows |
| Idempotent webhooks | Every handled event type replayed twice and out of order: same final state |
| Ledger reconciliation | Corrupt a cached balance in a test: the reconciler reports drift and changes nothing |
| Ledger immutability | UPDATE and DELETE on `credit_transactions` fail for every role |
| Organisation isolation | Organisation A cannot read, reserve against or see the ledger of organisation B |

## 11. Unit economics (for the owner's information)

These are estimates to confirm with Stripe and an accountant. If £2.00 is VAT-inclusive and VAT
applies, about £0.33 is VAT. UK card fees on £2 are roughly 20p + 1.5%. Margin per subscriber is
therefore thin before storage and hosting costs. There is no AI cost.
