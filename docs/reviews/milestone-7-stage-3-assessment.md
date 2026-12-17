# Milestone 7, Stage 7.3: technical assessment (catalogue v2: "offered" versus "recognised")

- **Status:** Assessment reviewed. **Stage 7.3a** (mechanism only) authorised, implemented and **accepted and closed** 2026-12-17 (accepted commit `f3242d5`, CI run 50019126148): `docs/reviews/milestone-7-stage-3a-implementation-report.md`. ADR 0006 stays Proposed; D61 and D64 are outstanding. **Stage 7.3b is not authorised** (needs D61, D64 and the CLAUDE.md §3 amendment).
- **Date:** 2026-12-17
- **Branch:** `claude/trusting-newton-z6kose`.
- **Commits inspected:**
  - working tree at `fe03180b8d157cdebba44ce6b6ab52fdffe4dbe2` (the Stage 7.2 closure, documentation only);
  - implementation baseline `02181d0e95c110b6de4646939f9abfea5542c6bb` (Stage 7.2, accepted).
- **Accepted stages:** Stage 7.1 (`879d8d8`) and Stage 7.2 (`02181d0`, report §0). This document does not reopen either.
- **Nothing changed:** no code, migration, function, trigger, policy, grant, price, Stripe object or switch was touched. Nothing was run against a hosted database or Stripe. No tests were run: this is a read-only assessment. The one external lookup was Stripe's public documentation (Context7), on archived prices.

**Evidence labels used throughout.**
- **[V]** Verified in the repository at the commit above, with the file path given.
- **[D]** Stated in an existing project document; not re-derived from code.
- **[A]** Assumption.
- **[R]** Recommendation of this assessment.

---

## 1. Executive assessment

1. **The scope must be interpreted first.** The brief describes Stage 7.3 as "the offered-versus-recognised billing distinction" and asks about accounting recognition. In this repository the phrase means something narrower and different [V]:
   - **"Offered":** a product can still be **bought** at Checkout.
   - **"Recognised":** an existing Stripe price is still **mapped to a product** by the webhook, so existing subscriptions and payments keep working.
   - Source: `docs/reviews/milestone-7-stage-0-decision-report.md` finding F2 and §14.1 item 2; `docs/architecture/adr/0006-commercial-billing-revision.md` §9.3.
   - The roadmap's Stage 7.3 is **"Catalogue v2"**: the tier products, a `sellable` flag, and checkout keys (stage-0 report §14.2; proposal `docs/reviews/milestone-7-commercial-billing-proposal.md` §13).
   - **Revenue recognition for accounting** (when income from prepaid credits counts as revenue) is a separate, open accountant's question, **T10** (`docs/billing/tax-questions.md`). No document places it in Stage 7.3.
   - §2 sets out both readings, and §6.4 answers the brief's eight accounting questions. The safest interpretation [R]: Stage 7.3 is the catalogue offered/recognised separation. Accounting recognition stays an accounting workstream after T10 is answered, with no new financial tables now.
2. **Stage 7.3 is blocked by owner decisions, not by technology.** D61 (retire £2/£18 as not sellable but recognised), D64 (the tier catalogue) and D67 (the storage add-on) are all **"Awaiting owner approval"** and marked "blocks 7.3" [V: stage-0 report §4.2 and §15; register `docs/decisions/0001-open-decisions.md` line 173: "D61, D64–D77 are unchanged"].
   - CLAUDE.md §3 still states the approved model as £2/month and £18/year, "implement exactly" [V].
   - A tier catalogue would change the commercial model, which this brief forbids.
3. **The mechanism is small and does not touch the credit core.**
   - It adds a `sellable` column on `public.credit_products` with a constraint `sellable ⇒ active`.
   - Checkout refuses products that are not sellable. Webhook and reconciliation recognition stay keyed on `active` (`public.product_for_stripe_price`, migration 1700).
   - The application reads the offered list from the catalogue.
   - **No lot trigger, LOT_DRIFT check, ledger, reservation, refund, dispute or reconciliation function needs to change** [V: none of them reads `credit_products`, §3.3]. D-R3-4 performance therefore does not apply (§9.4).
4. **A safe split exists** [R]:
   - **7.3a "Offered/recognised mechanism":** the flag, the checkout guard and the tests. Every existing product stays `sellable = true`, so there is no commercial change and nothing is retired. It needs only owner approval of this design.
   - **7.3b "Catalogue v2 values":** the tier rows, retiring `plan_monthly`/`plan_annual` from sale, the v2 Stripe test prices and the CLAUDE.md §3 update. It needs D61, D64 and an amended §3.
   - The add-on product row should move to Stage 7.6 together with its handlers (§2.3).
5. **Final recommendation: Revise** (§14).
   - Approve the scope interpretation and the 7.3a/7.3b split.
   - Authorise 7.3a if progress is wanted now.
   - Defer 7.3b until D61 and D64 (and the CLAUDE.md §3 amendment) are decided.
   - Do not start revenue-recognition engineering before T10.

---

## 2. Exact Stage 7.3 scope

### 2.1 What the documents say [V]

| Source | Stage 7.3 content |
|---|---|
| Proposal §13 (`milestone-7-commercial-billing-proposal.md` line 781) | "Catalogue v2: four tiers, add-on product, v1 retired; migration 3300; `pricing.ts`, `catalog.ts`, checkout; create v2 prices; archive v1; live guard; contract and unit tests; test catalogue matches §6.1 exactly; depends on 7.0, D61, D64" |
| Stage-0 report §14.1 item 2 | "The `sellable` flag moves into 7.3 (F2), so retiring old plans never breaks recognition" |
| Stage-0 report §14.2, row 7.3 | DB: `credit_products` kind `storage_addon`, `tier_rank`, `file_limit`, `sellable`; relax `credits > 0` for the add-on. App: `pricing.ts`, `catalog.ts`, checkout. Stripe: v2 test prices via the script, old prices untouched. Acceptance: test catalogue exactly per approved D64/D67, legacy prices still recognised. Needs D61, D64, D67 |
| ADR 0006 §9.3 | "Old prices stay recognised … separate 'offered at checkout' from 'recognised for existing subscriptions' (a `sellable` flag), rather than setting `active = false`" |
| Stage 7.2 specification §9 B5 | "Only 5-credit products exist until Stage 7.3 (tiers, D64)" |

### 2.2 Conflict and ambiguity found in the documents

| # | Finding | Safest interpretation [R] |
|---|---|---|
| A1 | Proposal §6.1 says v1 prices: "set `active=false` in `credit_products`". The later stage-0 report (F2) and ADR 0006 §9.3 replace this with `sellable`, because `active = false` makes `product_for_stripe_price` return null. The webhook would then send renewals of existing £2/£18 subscriptions to review ("price is not one of our plans", `lib/payments/webhook.ts` line 283) and **grant no credits** | Follow F2/ADR 0006: never set `active = false` on a product that any subscription, payment or checkout session references. Proposal §6.1 is superseded on this point |
| A2 | The proposal says migration **3300** for 7.3; 3300 is now Stage 7.2's migration (`20261216003300_credit_rollover_signup.sql`) | The next free number is **3400**. Later stages renumber |
| A3 | The roadmap row puts the **add-on product** (`storage_addon`, `file_limit`, relaxed `credits > 0`) in 7.3, but its handlers and entitlement come in 7.6. A sellable add-on price in 7.3 would be refused by the webhook, which routes on the `plan_`/`credits_` key prefixes (`webhook.ts` lines 220 and 283) | Move the add-on row, its enum value and the constraint changes into **7.6**. If the row must exist in 7.3, it is `sellable = false` |
| A4 | `tier_rank` serves plan changes (7.4: top-up cap and upgrade/downgrade direction) | Move to **7.4**. 7.3 needs no rank, because switching stays off (D7) |
| A5 | The brief's "offered versus recognised" reads as accounting recognition | §2.4 and §6.4 |

### 2.3 Proposed scope [R]

**7.3a: offered/recognised mechanism (no commercial change)**
- `credit_products.sellable boolean not null default true`, plus `check (not sellable or active)`.
- A server-side guard: checkout can start only for a sellable product, checked **before** any Stripe call, with defence in depth in `public.record_checkout_session`.
- The application derives the offered product list and the server-action allow-list from the catalogue, not from a hard-coded list (`app/(dashboard)/dashboard/_actions/billing.ts` lines 17–23).
- Recognition stays exactly as today: `product_for_stripe_price` filters on `active` only.
- Tests (§9).

**7.3b: catalogue v2 values (after D61, D64 and the CLAUDE.md §3 amendment)**
- Rows `plan_starter` / `plan_basic` / `plan_professional` / `plan_business` (amounts and credits as approved in D64).
- `plan_monthly` and `plan_annual` set to `sellable = false`, with `active = true` kept.
- `pricing.ts` and `catalog.ts` lookup keys `pif_<key>_v2`; the v2 prices created in the **Stripe test account** only through `scripts/stripe-setup.mts`.
- Whether the v1 prices are archived in the test account (§6.2, owner decision O6).
- Credits page text.

**Out of scope for 7.3**
- Plan switching, top-ups and `tier_rank` (7.4).
- The storage add-on (7.6).
- Refund/dispute extensions (7.7).
- The billing page v2 and e-mails (7.8).
- Admin functions (7.9).
- Revenue-recognition reporting (after T10).
- Any switch activation, hosted use or live mode.

### 2.4 The accounting interpretation (assessed, not proposed for 7.3)

Read as "credits or amounts offered to customers versus amounts recognised as revenue":
- No repository document schedules it for 7.3 [V].
- T10 asks exactly when revenue from prepaid credits, unused purchased credits and the annual plan is recognised, and is **Open** with an accountant [V: `docs/billing/tax-questions.md` line 34].
- Building recognition tables before that answer would encode an accounting policy nobody has approved.
- §6.4 shows that the existing immutable records already hold the inputs any recognition policy will need, so nothing is lost by waiting.

---

## 3. Current architecture and affected components

### 3.1 Catalogue and recognition today [V]

| Object | File | Behaviour relevant to 7.3 |
|---|---|---|
| `public.credit_products` | `supabase/migrations/20261215000400_billing_operations.sql` lines 5–18; `stripe_livemode` from 1700 | `key` unique; `kind` (`subscription`, `credit_pack`); `credits > 0`; `amount_minor`; `interval` (required iff subscription); `stripe_price_id` unique; `tax_behavior`; `active` |
| Seed rows | `20261215001700_billing_stripe.sql` lines 15–22 | `plan_monthly` 200/5/month, `plan_annual` 1800/5/year, `credits_1/5/10/25` |
| `public.sync_stripe_prices(jsonb)` | 1700 lines 32–71 | Links a Stripe price id to a product only if the amount, currency, interval, tax behaviour and `active` all match exactly; otherwise `PRICING_MISMATCH`. Audits `billing.price_linked` |
| `public.product_for_stripe_price(text)` | 1700 lines 74–78 | **Recognition:** returns `key` where `stripe_price_id = p_price and active` |
| `public.grant_purchased_credits` | `20261215000600_credit_functions.sql` line 382 | Requires `kind = 'credit_pack' and active` |
| `public.sync_subscription` | 0600 lines 228–270 | Requires `kind = 'subscription'` (not `active`). Copies `p.credits` into `subscriptions.credits_per_period`, including on update |
| `public.record_invoice_paid` | 0600 lines 317–349 | Uses `s.credit_product_id`; moves `paid_through`; calls `app.ensure_allowance_locked` |
| `public.record_pack_payment_pending/_failed` | 1700 lines 279–318 | `kind = 'credit_pack'` (not `active`) |
| `public.record_checkout_session` / `subscription_checkout_allowed` | 1700 lines 140–189 | Owner/admin only; one live subscription; one open subscription checkout. **No product check beyond the foreign key** (`checkout_sessions.product_key references credit_products(key)`) |
| RLS | `20261215000500_access_control.sql` lines 172–175 | `authenticated` may select `credit_products` where `active`. Permission matrix row `credit_products: '---- r--- r--- r--- r--- r---'` (`tests/integration/db/rls.test.ts` line 659) |
| `lib/payments/pricing.ts` | whole file | Hard-coded defaults with per-key environment overrides (`PRICE_<KEY>_MINOR`, `STRIPE_PRICE_<KEY>`); `ProductKey` union of six keys |
| `lib/payments/catalog.ts` | whole file | `ensureCatalog`: refuses live mode; lookup key `pif_<key>`; refuses to change a mismatched price; portal v1 (switching off) |
| `lib/payments/checkout.ts` | lines 143–205 | Server resolves the price; rate limit; `confirmStripePrice` → `sync_stripe_prices`; D28 checks; Stripe session; `record_checkout_session` |
| `lib/payments/webhook.ts` | lines 217–220, 280–283, 347–370, 405–413 | Recognition through `product_for_stripe_price`, with the kind decided by **key prefix**. The invoice amount is checked against `credit_products.amount_minor` by price id (`expectedAmount`, no `active` filter) |
| `app/(dashboard)/dashboard/_actions/billing.ts` | lines 17–23 | Hard-coded allow-list of the six keys |
| `app/(dashboard)/dashboard/credits/page.tsx` | lines 68, 197, 227 | Renders `loadPricing()`; "Annual/Monthly plan" labels |
| Live guard | `lib/config.ts` lines 190–199 | Live keys refused without `ALLOW_LIVE_PAYMENTS` |

There is no marketing pricing page in the repository (`app/(marketing)` does not exist) [V].

### 3.2 What "recognised" protects [V]

Recognition must survive retirement from sale. These events reach a product through `product_for_stripe_price`:
- subscription created, updated and deleted;
- `invoice.paid`, which grants the period allowance through `ensure_allowance_locked` → `allocate_current_allowance` → T-A writes the lot;
- `invoice.payment_failed`, for e-mail plan names (`webhook.ts` lines 396 and 435);
- pack checkout completion and asynchronous success or failure.

Refunds and disputes reach payments **by charge** (`app.payment_for_charge`, 1700 line 334), not through the product, so they are unaffected.

### 3.3 Credit core: confirmed unaffected [V]

`grep` over all migrations finds `credit_products` only in 0400, 0500, 0600 and 1700. The following do **not** read it:
- the 7.1 lot triggers (T-A, T-L1, T-L2, T-R) and LOT_DRIFT (`PL001`) in `20261216003100_credit_lots.sql`;
- T-S, `expire_*`, `hold_credit`, reconciliation and the summaries in `20261216003300_credit_rollover_signup.sql`;
- refund and dispute (`20261215001800_disputes_and_billing_email.sql`).

Allowance size comes from `subscriptions.credits_per_period`, not from the product at allocation time (3300 lines 576 and 581).

### 3.4 Components potentially affected, by stage [R]

| Component | 7.3a | 7.3b | Not touched |
|---|---|---|---|
| `public.credit_products` (column, constraint, comment) | ✓ | rows | — |
| `public.record_checkout_session` (add sellable check) | ✓ | — | — |
| New `public.product_offered(text)` (stable, `service_role` only), or an extended check inside `sync_stripe_prices` | ✓ | — | — |
| `public.product_for_stripe_price` | — | — | **unchanged** (recognition stays `active`) |
| `sync_stripe_prices`, `sync_subscription`, `grant_purchased_credits`, `record_invoice_paid` | — | — | unchanged |
| All lot triggers, LOT_DRIFT, ledger, reservations, refunds, disputes, reconciliation, RLS policies | — | — | unchanged |
| `lib/payments/pricing.ts` (`sellable`; v2 entries) | ✓ | ✓ | — |
| `lib/payments/catalog.ts` (`_v2` lookup keys; `livemode: false` assertion) | — | ✓ | — |
| `lib/payments/checkout.ts` (refuse not-sellable before Stripe) | ✓ | — | — |
| `_actions/billing.ts` allow-list from the catalogue | ✓ | — | — |
| `credits/page.tsx` (offered list; tier names) | ✓ | ✓ | — |
| `webhook.ts` | — | — | unchanged (prefix routing still correct for `plan_*` keys; move to kind-based routing in 7.6) |

---

## 4. Proposed technical design [R]

### 4.1 Two properties, one direction

- **`active`** means "recognised": events, invoices and payments referring to this product's Stripe price are mapped and processed. Unchanged meaning, unchanged readers.
- **`sellable`** means "offered": a new Checkout may be started for it. It is read only by the checkout path and the UI.
- **Invariant:** `sellable ⇒ active`. A product cannot be bought if it would not be recognised when its webhook arrives.
- **Retirement sets only `sellable = false`.** Setting `active = false` stays reserved for a product with no subscription, payment or open checkout referencing it, and is not used in Stage 7.3.

### 4.2 Enforcement points

1. `createCheckout` (`lib/payments/checkout.ts`) calls `product_offered(key)` immediately after the in-memory lookup and **before** the rate-limit consumption and any Stripe call. If the product is not offered, the result is `PRODUCT_UNAVAILABLE`.
2. `public.record_checkout_session` refuses a product that is not sellable with `PRODUCT_UNAVAILABLE`. This is defence in depth, for a request that raced a retirement.
   - The Stripe session created in that window is never recorded, so the webhook's `close_checkout_session` reports it as unknown. It is refused today ("Unknown sessions (not created by this server) are reported so the handler can refuse them", 1700 line 191).
   - [V] `webhook.ts` line 204 sends such a completion to review ("checkout session was not created by this application") and grants nothing **for the checkout event**.
   - For a subscription, the later `customer.subscription.*` and `invoice.paid` events do not consult checkout sessions. The subscription is therefore still synced and its paid invoices still grant credits, because the product remains recognised (`active`). The customer paid, so this is the correct outcome. The review item tells an administrator that a retired plan was sold in the race window.
   - Test C5 in §9.
3. The UI and the server-action allow-list come from the same catalogue reader, so the browser can never offer a key the server refuses. The server never trusts the browser either way.
4. **Recognition (webhooks, reconciliation, e-mails) does not consult `sellable`.** A retired price keeps renewing and granting its 5 credits per period exactly as today.

### 4.3 Interaction with the credit types [V/R]

| Credit type | Effect of 7.3 |
|---|---|
| Subscription allowance (including rollover lots, switch off) | None. A legacy subscriber keeps `credits_per_period = 5` from their product. A new tier subscriber gets the tier's credits through the same `sync_subscription` copy and the same T-A lot. Rollover remains governed by `credit_rollover` (off) |
| Purchased credits (`purchased_pool`, T-L2) | None. Packs stay `credits_1/5/10/25`, sellable and recognised. T-L2 untouched |
| Signup credits (T-S) | None. Not a product; never sold; never in the catalogue |
| Annual plan (`plan_annual`) | Recognised; not sellable after 7.3b (D61). Its existing 12 × 5 monthly lots continue unchanged |

### 4.4 Known pre-existing behaviour to record, not change in 7.3

- `sync_subscription` updates `credits_per_period` on **every** sync (0600 line 261) [V]. If a subscription's price were changed in the Stripe dashboard, the **next** period's allowance would use the new product's credits. Portal switching is off (`catalog.ts`, `subscription_update: { enabled: false }`).
- The invoice amount check refuses a proration invoice to review (`webhook.ts` lines 366–370).
- This is Stage 7.4's subject (top-up and cap rules, D65). [R] 7.3 adds a regression test that documents today's behaviour and leaves the function unchanged.

---

## 5. Database changes [R]

All changes are proposed, not created.

### 5.1 7.3a: migration `…003400_catalogue_offered.sql` (one transaction)

1. `alter table public.credit_products add column sellable boolean not null default true;`
   - This is a constant default: a metadata-only change in PostgreSQL 11 and later.
   - Every existing row stays sellable: no behaviour change.
2. `alter table public.credit_products add constraint credit_products_sellable_recognised check (not sellable or active);`
3. A comment on the column, stating the meaning in §4.1.
4. `create function public.product_offered(p_key text) returns boolean`:
   - `language sql stable security definer set search_path = ''`;
   - `select exists (select 1 from public.credit_products where key = p_key and sellable)`;
   - `revoke all … from public, anon, authenticated; grant execute … to service_role`. This follows the SEC-L5 posture: no default PUBLIC EXECUTE.
5. `create or replace function public.record_checkout_session(...)`: identical body, plus a `sellable` check before the insert.
   - This is the only function body replaced.
   - It is a checkout function, not a credit function: the 7.1 "no credit function replaced" rule (D-R3-2) is not engaged.
6. Postconditions:
   - every row has `sellable = true`;
   - the constraint is valid;
   - `authenticated` has no EXECUTE on `product_offered`;
   - `product_for_stripe_price` is byte-identical to 1700 (checked with `pg_get_functiondef`);
   - the five lot triggers are unchanged.

**RLS.** The `credit_products_select` policy stays `using (active)`. The table is non-sensitive reference data, and the UI reads pricing server-side. The permission matrix row is unchanged.

### 5.2 7.3b: migration `…003500_catalogue_v2.sql` (one transaction; only after D61 and D64)

1. Insert the four tier rows with the D64-approved amounts and credits, `kind = 'subscription'`, `interval = 'month'`, `tax_behavior = 'inclusive'`, `sellable = true`. `stripe_price_id` stays null until `sync_stripe_prices` links it; no Stripe identifiers are invented.
2. `update public.credit_products set sellable = false where key in ('plan_monthly', 'plan_annual');` with an `app.audit` row (`billing.product_retired`).
3. Postconditions:
   - `plan_monthly`/`plan_annual` are `active` and not sellable;
   - packs unchanged;
   - exactly the approved amounts are present.

**No new financial table, ledger type, enum value, trigger or column on `credit_transactions`, `credit_grants`, `payments` or `subscriptions` is needed for 7.3.**

---

## 6. Stripe and billing implications

### 6.1 Test mode only [V]
- `scripts/stripe-setup.mts` refuses keys other than `sk_test_`/`rk_test_`.
- `ensureCatalog` refuses `balance.livemode`.
- `lib/config.ts` refuses live keys without `ALLOW_LIVE_PAYMENTS`.
- 7.3b creates new **test-mode** prices with lookup keys `pif_<key>_v2`, so they never collide with the immutable v1 prices (proposal §6.1).

Running the setup script against the test account is a Stripe call and needs explicit owner authorisation at that time.

### 6.2 Archiving v1 prices in Stripe (owner decision O6)

Stripe's documentation on archived prices (checked through Context7, `docs.stripe.com/products-prices/manage-prices`): "If you archive a price, any existing subscriptions that use the price remain active until they're cancelled and any existing payment links that use the product are deactivated." `active` on a price means "whether the price can be used for new purchases".
- Archiving is therefore compatible with recognition.
- However, `sync_stripe_prices` requires a Stripe price's `active = true` (1700 line 52). It is called only from the checkout path for the product being bought [V: `checkout.ts` line 155], so an archived v1 price is simply never re-synced. That is correct once v1 is not sellable.
- [R] Archive only after 7.3b is applied and verified, and keep the database's `stripe_price_id` link.

### 6.3 Webhooks, idempotency and signature verification
- Unchanged: fetch-on-event, signature verification, `livemode` refusal, idempotent handlers, and reconciliation fan-out (2900).
- New tier prices route through the existing `plan_` prefix path.
- [R] Kind-based routing (proposal §6.4) is introduced in 7.6, when a third product family exists.

### 6.4 The brief's accounting questions, answered (accounting reading, §2.4)

| # | Question | Assessment |
|---|---|---|
| 1 | Offered versus recognised amounts | The offered price is `credit_products.amount_minor` at purchase. The **charged** amount is recorded per payment (`payments.amount_total_minor`, refunds, tax fields, Stripe ids) [V: `app.upsert_payment`, 0600 line 272]. "Recognised revenue" is an accounting policy that T10 has not decided |
| 2 | Interaction with credit types | Allowances are bundled with a subscription fee; purchased credits are prepaid; signup and rollover credits carry **no consideration**. A recognition policy would allocate the fee or prepayment across lots. The lots already record grant, consumption, expiry and refund per source [V: `credit_grants`, ledger types] |
| 3 | Stripe events | `invoice.paid` and pack `checkout.session.completed` create the payment rows; refunds and disputes adjust them by charge. The data exists; no new event is needed |
| 4 | New fields or tables | **Not now.** A recognition schedule table would encode an unapproved policy. If T10 later requires one, it should be a **derived, append-only** export built from payments plus the ledger, never written by the credit triggers |
| 5 | Refunds, disputes, cancellations | Already in the ledger and `payments` (D6, D8) [V]. Any later recognition export reads them |
| 6 | Historical records | Immutable ledger; payments keep `credit_product_id` [V]. Nothing to migrate |
| 7 | Double or missing recognition | Prevented structurally by deriving from immutable sources with one key per source row, not by a second balance that could drift |
| 8 | Trigger or function changes | None justified before T10 |

---

## 7. Security and data-integrity assessment

| Protection | Effect of the proposal | Evidence or test |
|---|---|---|
| Stage 7.1 lot architecture; T-L2; LOT_DRIFT `PL001` | Untouched; no credit function or trigger replaced | Static test: 3400/3500 contain no `credit_grants`, `credit_transactions` or trigger DDL; the 3100/3300 static tests stay green |
| Append-only ledger | Untouched | Existing guards |
| RLS and organisation isolation | Policy unchanged; one new `service_role`-only function | Permission matrix; EXECUTE check |
| Reservation locking and idempotency | Untouched; `record_checkout_session` keeps `require_role` and `lock_balance` | Billing suite |
| Signup separation; soonest-expiring first; subscription expiry rules | Untouched | `credits` suite, Stage 7.2 suite T5/T11 (local) |
| Webhook signature and idempotency | Untouched | Existing webhook tests |
| Refund, dispute, reconciliation safeguards | Untouched (by charge, not by product) | Billing and reconciliation suites |
| **New risk R1:** retiring by `active = false` stops renewals granting credits | Prevented by `check (not sellable or active)` and by retiring with `sellable` only | C3, C4 |
| **New risk R2:** the browser offers a retired key | Server refuses before any Stripe call | C1, C2 |
| **New risk R3:** a race with retirement leaves a paid Checkout unrecorded | `record_checkout_session` refusal plus the existing unknown-session review path. A subscription sold in the window is still recognised and served | C5 |
| **New risk R4:** a catalogue drift between `pricing.ts`, the database and Stripe | Existing exact-match `sync_stripe_prices`; contract test against stripe-mock | C7 |
| Privilege | No new grant to `anon`/`authenticated`; SEC-L5 posture kept | Static test |

---

## 8. Migration and rollback strategy [R]

| Item | 7.3a (3400) | 7.3b (3500) |
|---|---|---|
| Sequence | After 3300. One transaction | After 3400. One transaction |
| Dependencies | 3300 applied | 3400; D61 and D64 approved; CLAUDE.md §3 amended |
| Backward compatibility | Full: every row sellable; recognition unchanged; old application code still works (it ignores the column) | The application must be deployed with 3500, because `pricing.ts` lists the new keys. Old application code would still sell v1 if it bypassed the guard; the database guard in `record_checkout_session` blocks that |
| Existing data | None migrated; default `true` | No existing row changed except two `sellable` flags |
| Failure behaviour | Any error rolls back the whole migration | Same |
| Rollback | Pre-activation script `supabase/rollback/…003400….down.sql`: restore the 1700 body of `record_checkout_session`, drop `product_offered`, the constraint and the column. Refused if any row has `sellable = false` (that would silently re-offer a retired product) | Re-offer v1 (`sellable = true`), audited. Delete the tier rows **only if** no `subscriptions`, `payments` or `checkout_sessions` row references them (the foreign keys enforce this); otherwise refuse |
| Recovery after activation | Forward migration flipping `sellable`; no data loss possible, because the flag gates only new checkouts | Same. Credits are never affected: lots, ledger and allowances do not read the flag |
| Maintenance window | Not needed: constant-default column on a table of about 6–10 rows, a brief lock | Not needed |
| Hosted application | Not authorised. Blocked by S11 (§10) | Same |

---

## 9. Testing and performance acceptance criteria

### 9.1 Functional and database tests (CI: `tests/integration/db/billing.test.ts` and `tests/unit`)

| ID | Test |
|---|---|
| C1 | Checkout for a product that is not sellable fails with `PRODUCT_UNAVAILABLE` and makes **no** Stripe call (the mock records zero calls) and consumes no rate-limit slot |
| C2 | `record_checkout_session` refuses a product that is not sellable, even when called directly by the service role |
| C3 | A legacy plan made non-sellable is still recognised: `product_for_stripe_price` returns `plan_monthly`; `invoice.paid` for the next period grants 5 credits through T-A; ledger, lots and both reconciliations are clean |
| C4 | `sellable = true and active = false` is rejected by the constraint |
| C5 | A Checkout completed for a session the server never recorded goes to review. For a pack, no credits are granted. For a subscription, the subscription events still sync it and `invoice.paid` still grants its allowance, because the product is recognised |
| C6 | Packs: a pending asynchronous pack payment that completes after its product was retired from sale is still granted (`grant_purchased_credits` reads `active`) |
| C7 | Contract (stripe-mock, `tests/integration/stripe/contract.test.ts`): `ensureCatalog` creates the `_v2` lookup keys, refuses a mismatched price and refuses live mode (7.3b) |
| C8 | Unit: `loadPricing` exposes `sellable`; the server-action allow-list equals the offered set; formatting is unchanged |
| C9 | 7.3b only: the catalogue exact-match test (`billing.test.ts` line 1238) is updated to the D64-approved rows. This is a justified change of expected values: the approved reference data changes, not a test made to pass |
| C10 | Documents §4.4: a price change on sync updates `credits_per_period` for the next period only; the current lot is unchanged |

### 9.2 RLS and permission tests
- Permission matrix unchanged for `credit_products`.
- New assertion: `anon` and `authenticated` cannot execute `product_offered`.

### 9.3 Regression (only the relevant suites)
- `billing`, `credits`, `reconciliation`, `rls` (database), plus the webhook and payments unit tests, in CI.
- The local-only migration harness (`tests/migration/`, `M7_MIGRATION=1`) runs the 3400/3500 rollback tests and re-runs the Stage 7.2 suite once against 3400 to confirm nothing in the credit core moved. **Not CI.**

### 9.4 Performance
- D-R3-4 (`docs/decisions/0001-open-decisions.md`: p95 ≤ 25 % relative **and** ≤ 5 ms absolute) governs the credit **trigger** operations.
- 7.3 changes none of them, and the checkout path is not a measured D-R3-4 operation.
- [R] No performance run. If the implementation unexpectedly touches any credit-path function, the accepted harness (`tests/migration/perf-rev3.test.ts`) is run once against a twin at the accepted 7.2 schema (3300), under D-R3-4 unchanged.

### 9.5 CI
- One CI run per stage on the branch (`.github/workflows/ci.yml`: audit, lint, format, typecheck, unit, `test:db`, build, no-faults, e2e).
- The ClamAV rule from earlier stages applies: an infrastructure failure is reported as blocked, never bypassed.

### 9.6 Stripe test-mode run (`tests/stripe-test-mode/run.test.ts`)
- Opt-in and outside CI.
- Only with explicit owner authorisation, because it creates objects in the test account.

---

## 10. Dependencies and outstanding blockers

| Item | Status [V] | Classification |
|---|---|---|
| Stage 7.1 and 7.2 architecture | Accepted | Not a blocker (preserved, §7) |
| ADR 0006 | Proposed (`docs/architecture/adr/0006-commercial-billing-revision.md` line 3) | **Before 7.3b implementation:** its catalogue section (§9.3) must at least be approved as direction. 7.3a needs approval of this assessment's §4–§5 only |
| D61 (retire £2/£18: not sellable, still recognised; no annual tiers) | Awaiting owner | **Before 7.3b implementation** |
| D64 (tier catalogue £5/5, £7/10, £10/20, £14/40) | Awaiting owner; accounting T1–T5 noted | **Before 7.3b implementation** |
| CLAUDE.md §3 commercial model (£2/£18 "implement exactly") | Current text | **Before 7.3b implementation** (owner amends) |
| D67 (add-on) | Awaiting owner | Not a blocker for 7.3 if the add-on moves to 7.6 (A3) |
| D7, D65, D76 (switching, proration, anchors) | Open | Not a blocker (7.4) |
| D-R3-5 / M-R2 recovery specification | Open | **Before hosted testing** |
| S10 / D47 alerting implementation and verified delivery | Open | **Before hosted testing** (alerting on integrity incidents) and before production |
| S11 hosted-use blocker | Open | **Before hosted testing** |
| T1–T10 (VAT, OSS, B2B, revenue recognition) | Open; `TAX_MODE=off` | **Before production launch.** T5 (ex-VAT business prices) could require separate prices, so a catalogue change after 7.3b remains possible |
| Legal: consumer subscription law, terms, retirement and grandfathering wording (L-items), privacy, e-mail provider (D31), customer disclosures | Open | **Before production launch** |
| CAPTCHA (D12) | Open | **Before public signup** (production); not a 7.3 blocker |
| Stripe test-account actions (v2 prices, archiving v1) | Not authorised | **Before 7.3b completion:** explicit owner authorisation for the test-mode script run |
| Live payments, paid services | Not authorised | **Before production launch** |

No real customers exist: live payments were never enabled [V: `lib/config.ts`; D: stage-0 report §8]. Grandfathering is therefore a policy for the future, not a data migration.

---

## 11. Implementation sequence (if authorised) [R]

1. **7.3a.**
   1. Migration 3400 and its rollback.
   2. `product_offered`, the `record_checkout_session` guard.
   3. `pricing.ts` `sellable`; the checkout pre-check; the allow-list from the catalogue.
   4. Tests C1–C6, C8 and C10; static and permission checks.
   5. Relevant database suites; lint, typecheck, format, build.
   6. One CI run; report. Stop for review.
2. **7.3b (after D61, D64 and the §3 amendment).**
   1. Migration 3500 and its rollback.
   2. `pricing.ts` v2 entries; `catalog.ts` `_v2` keys and the `livemode: false` assertion; credits page labels.
   3. C7 and C9; the relevant suites; one CI run.
   4. Optional, separately authorised: the test-mode script run and v1 archiving.
   5. Report. Stop for review.

---

## 12. Estimated complexity and risk

| Part | Size | Risk | Main risk |
|---|---|---|---|
| 7.3a | Small: about 1 migration, 1 rollback, 4 application files, about 10 tests | Low | R3 (race at retirement), mitigated by the existing unknown-session review |
| 7.3b | Small to medium: reference rows, catalogue script, UI text | Medium, **commercial rather than technical** | Wrong amounts (prevented by exact-match sync and the C9 test); premature commitment before T1–T5 or T5 |
| Accounting recognition (not proposed) | Medium to large once T10 is answered | High if started early | Encoding an unapproved accounting policy |

---

## 13. Decisions requiring owner approval

| # | Decision | Recommendation |
|---|---|---|
| O1 | Stage 7.3 means the catalogue offered/recognised separation (`sellable` versus `active`), **not** revenue recognition | Approve |
| O2 | Split into 7.3a (mechanism, no commercial change) and 7.3b (catalogue values) | Approve |
| O3 | D61: no annual tiers; `plan_monthly`/`plan_annual` not sellable but recognised; grandfather any legacy subscription until it changes or cancels | Owner's commercial decision (stage-0 recommendation: a) |
| O4 | D64: tier amounts and credits, and the CLAUDE.md §3 amendment | Owner's commercial decision; accountant input T1–T5 noted |
| O5 | Move the add-on product row, enum value and constraint changes to 7.6, and `tier_rank` to 7.4 | Approve |
| O6 | Whether, and when, to archive the v1 prices in the Stripe **test** account, and authorisation for the test-mode script run | After 7.3b is verified; separate authorisation |
| O7 | Revenue recognition handled as an accounting workstream after T10, with no financial tables before then | Approve |
| O8 | 7.3 needs no D-R3-4 performance run unless a credit-path function is touched | Approve |

---

## 14. Final recommendation

**Revise.**
- Approve O1, O2, O5, O7 and O8.
- 7.3a can then be authorised on its own. It is low-risk, changes no commercial term and leaves the accepted credit core untouched.
- **Defer 7.3b** until D61 and D64 are decided and CLAUDE.md §3 is amended; its Stripe test-account actions need a separate authorisation.
- Hosted testing remains blocked by D-R3-5/M-R2, S10/D47 and S11.
- Production remains blocked by T1–T10, the legal items and CAPTCHA.

Nothing in this assessment authorises implementation, Stripe calls, hosted operations, switch changes or deployment.
