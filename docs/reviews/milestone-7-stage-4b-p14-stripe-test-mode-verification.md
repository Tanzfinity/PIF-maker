# Milestone 7, Stage 7.4b — P14: Stripe test-mode verification report

**Status: EXECUTED — REPORT FOR INDEPENDENT AUDIT. Not accepted.** This report is evidence. It is not an acceptance, a specification or an implementation.

| Item | Value |
|---|---|
| Authorisation | Owner instruction "Stage 7.4b P14: Stripe Test-Mode Verification Authorisation", 2026-12-17 (P14 only) |
| Branch / base commit | `claude/trusting-newton-z6kose` / `da15cad` |
| Run date (wall clock) | 2026-12-17, 18:56–19:06 UTC |
| Stripe API version | `2026-11-18.endive` (the application's pinned version), SDK 23.3.0 |
| Mode | Test mode only; every object and event checked `livemode:false` |
| Repository changes | This report, one register note, one `CLAUDE.md` status line. No application code, migration, rollback script, database, switch or Stripe configuration changed. No tests or CI run. |

The commercial assessment (`milestone-7-stage-4b-commercial-decision-assessment.md`) and the owner decisions P1–P13 are not changed by this report.

---

## 1. Pre-flight verification

| Check | Result |
|---|---|
| Integration inspected | `lib/payments/stripe.ts`, `catalog.ts`, `checkout.ts`, `webhook.ts`; `docs/billing/stripe.md` §9, §12 |
| Credential | The test key stored as the network secret for `api.stripe.com` on the personal cloud environment `PIF-maker` (`docs/billing/stripe.md` §12). Requests used the placeholder `sk_test_proxyinjected`; the proxy adds the key. The key value was never read, printed or stored. |
| Read-only mode check | `GET /v1/balance` → **`livemode: false`** |
| Account | Read-only `GET /v1/account`: the project's GB test account (the same account whose price IDs are in `docs/billing/stripe.md`). |
| Prices used | `price_1UnbxV…Hh7` Starter £5/month, `price_1UnbxW…MJ` Business £14/month, `price_1Un0n8…9if` legacy annual £18/year: all `livemode:false`, `active:true`, read-only retrieval |
| Portal configuration | `bpc_1Un0nA5XA7S7R0Q06KK8pcUh` (metadata `pif_studio_portal=v1`, the application's configuration): `livemode:false`; cancellation enabled, mode `at_period_end`, proration `none`; `subscription_update.enabled = false`. Read only, never modified (its `updated` timestamp is still 2026-12-15 after the run). |
| Live objects | None accessed. Every fixture was created by this run under a dedicated **test clock**; no existing customer, subscription, product, price or payment was read for change or modified. |

**Pre-flight passed.** Mutations began only after `livemode:false` was established.

## 2. Method and fixtures

- Each scenario used its own Stripe **test clock** and a synthetic customer ("P14 synthetic A1/A2/B1/B2", description "P14 synthetic test-mode fixture", no e-mail, test card `pm_card_visa`). No real customer data.
- Each subscription was created on an existing approved test-mode price. Creating a test-mode subscription on the retired legacy annual price does not change the catalogue: `sellable = false` exists only in the application database, which this run did not touch.
- Schedule (the Stage 7.4b mechanism from assessment §9): `subscription_schedules.create({from_subscription})`, then `update`:
  - phase 1: the current price, from the existing phase start to the current period end;
  - phase 2: the new price for one interval (`duration`), `proration_behavior: none`;
  - `end_behavior: release`; request-level `proration_behavior: none`;
  - phase `billing_cycle_anchor` left at its default (not set).
- Billing-cycle transitions came from advancing the test clock (Stripe's supported mechanism). A pass required an observed renewal and invoice, not just a created schedule.
- The application database and webhook handler were **not** involved. The run checks Stripe's behaviour only (see §8 limitations).
- Scratch scripts and raw JSON evidence were kept outside the repository. They contain no secret.

**Failed first attempt (disclosed).** The first A2 run (clock `clock_1Unjra5XA7S7R0Q04RVIsxau`, subscription `sub_1Unjrb5XA7S7R0Q0Dvmrf6WB`, schedule `sub_sched_1Unjre5XA7S7R0Q0XDe6ckr5`) stopped at the first clock advance. Stripe refused a six-month advance because a test clock may advance only two intervals of the shortest recurring interval on the clock, and the schedule's phase 2 is monthly. This is a test-helper limit, not a billing finding. The script was changed to advance in steps of at most 50 days and A2 was re-run on a new fixture. The abandoned fixture was never advanced and was deleted at cleanup.

## 3. Test A — monthly to monthly (A1: Starter → Business)

| Item | Evidence |
|---|---|
| Clock / customer | `clock_1Unjqt5XA7S7R0Q0bHAxE5Vc` / `cus_VpOe9WmUmoJ2WB` |
| Subscription | `sub_1Unjqu5XA7S7R0Q0H4SrGBri` |
| Schedule | `sub_sched_1Unjqx5XA7S7R0Q0SdRhxI5g` |
| Initial state | `active`, Starter £5/month, period 2026-12-17 18:56:31 → 2027-01-17 18:56:31 |
| Initial `billing_cycle_anchor` | **1797533791** (2026-12-17T18:56:31Z) |
| Phases | P1 Starter 2026-12-17 18:56:31 → 2027-01-17 18:56:31; P2 Business 2027-01-17 18:56:31 → 2027-02-17 18:56:31, proration `none`; `end_behavior: release` |
| Expected transition | 2027-01-17T18:56:31Z (current period end) |

| Clock time | Subscription | Anchor | Schedule | Invoices |
|---|---|---|---|---|
| Start, after attach | active, Starter, period Dec 17 → Jan 17 | 1797533791 | `active` | only `in_1Unjqv…NTZ` `subscription_create` £5.00 (paid) |
| Preview after attach | — | — | — | next invoice £14.00, one Business line Jan 17 → Feb 17, `proration: false` |
| Mid-period (2027-01-02) | unchanged | 1797533791 | `active` | **no new invoice** |
| Boundary + 1 h (2027-01-17 19:56) | active, **Business**, period **Jan 17 → Feb 17** | **1797533791** | `active` (in phase 2) | `in_1Unjr65XA7S7R0Q0B2qbP3z8` `subscription_cycle` £14.00 paid; one line, Business, `proration: false` |
| Next renewal + 1 h (2027-02-17 19:56) | active, Business, period Feb 17 → Mar 17 | **1797533791** | **`released`** at 2027-02-17 18:56:31; subscription's `schedule` = null | `in_1UnjrI5XA7S7R0Q0wGlKCjTq` `subscription_cycle` £14.00, `proration: false` |

Events, in order:
1. `customer.subscription.created` `evt_1Unjqx5XA7S7R0Q0WjdfBWDy`; `invoice.paid` `evt_1Unjqx5XA7S7R0Q04NDdlXt0`.
2. `subscription_schedule.created` `evt_1Unjqy5XA7S7R0Q0XQ1d7sPq`; `customer.subscription.updated` `evt_1Unjqy5XA7S7R0Q0N41hLoGo` (schedule attached); `subscription_schedule.updated` `evt_1Unjqz5XA7S7R0Q0tOYPGq9A`.
3. At the boundary:
   - `customer.subscription.updated` `evt_1Unjr75XA7S7R0Q0kY1aBA8j` (price change), **before** `invoice.paid` `evt_1UnjrD5XA7S7R0Q063NPWXcO`;
   - `subscription_schedule.expiring` `evt_1UnjrH5XA7S7R0Q0Vx2qKLYe`.
4. At the following renewal: `subscription_schedule.released` `evt_1UnjrJ5XA7S7R0Q0yvgf6dnl`; `customer.subscription.updated` `evt_1UnjrJ5XA7S7R0Q0rbJAFuwS`; `invoice.paid` `evt_1UnjrO5XA7S7R0Q0bNIWt3Kk`.

**A1 result: PASS.**
- The anchor is identical at every observation.
- Business took effect exactly at the renewal boundary.
- There was no mid-period invoice and no proration line.
- The new period started at the old period end, so the credit period did not reset.

## 4. Test A — legacy annual to monthly (A2: £18/year → Starter £5/month)

| Item | Evidence |
|---|---|
| Clock / customer | `clock_1Unjrv5XA7S7R0Q0kQmyqxxf` / `cus_VpOfEQzRM8Ft2x` |
| Subscription | `sub_1Unjrw5XA7S7R0Q0Ez3k01iG` |
| Schedule | `sub_sched_1Unjrz5XA7S7R0Q0Y87mWFtJ` |
| Initial state | `active`, legacy annual £18/year, period 2026-12-17 18:57:34 → 2027-12-17 18:57:34 |
| Initial `billing_cycle_anchor` | **1797533854** (2026-12-17T18:57:34Z) |
| Phases | P1 annual 2026-12-17 → 2027-12-17; P2 Starter monthly 2027-12-17 → 2028-01-17, proration `none`; `end_behavior: release` |
| Expected transition | 2027-12-17T18:57:34Z (annual renewal) |

| Clock time | Subscription | Anchor | Schedule | Invoices |
|---|---|---|---|---|
| Start, after attach | active, annual, period 2026-12-17 → 2027-12-17 | 1797533854 | `active` | only `in_1Unjrw…hpAq` `subscription_create` £18.00 |
| Preview after attach | — | — | — | next invoice £5.00, one Starter line 2027-12-17 → 2028-01-17, `proration: false` (the preview's own `period_start/end` fields read 2027-11-17 → 2027-12-17; the line period is correct) |
| Mid-year (2027-06-18) | unchanged | 1797533854 | `active` | **no new invoice** |
| Anniversary + 1 h (2027-12-17 19:57) | active, **Starter, interval month**, period **2027-12-17 → 2028-01-17** | **1797533854** | `active` (phase 2) | `in_1UnjsR5XA7S7R0Q04p2sGB0V` `subscription_cycle` £5.00, one Starter line, `proration: false` |
| Next monthly renewal + 1 h (2028-01-17 19:57) | active, Starter, period 2028-01-17 → 2028-02-17 | **1797533854** | **`released`** at 2028-01-17 18:57:34 | `in_1Unjsd5XA7S7R0Q0AoUxdbfc` `subscription_cycle` £5.00, `proration: false` |

Events:
1. Creation: `customer.subscription.created` `evt_1Unjry5XA7S7R0Q0dmATQAhN`.
2. Schedule attached: `subscription_schedule.created` `evt_1Unjrz5XA7S7R0Q04NS3vbqQ`; `customer.subscription.updated` `evt_1Unjrz5XA7S7R0Q0y2dqbq7M`; `subscription_schedule.updated` `evt_1Unjs05XA7S7R0Q0ZdX1DU3S`.
3. At the anniversary: `customer.subscription.updated` `evt_1UnjsS5XA7S7R0Q0iNGIqJaJ` (price and interval change), **before** `invoice.paid` `evt_1UnjsX5XA7S7R0Q0weQQnjpa`.
4. At the next monthly renewal: `subscription_schedule.expiring` `evt_1Unjsc5XA7S7R0Q0dwAXng9B`; `subscription_schedule.released` `evt_1Unjsd5XA7S7R0Q00pR4flV4`; `customer.subscription.updated` `evt_1Unjse5XA7S7R0Q03tszfrRx`; `invoice.paid` `evt_1Unjsi5XA7S7R0Q0zpvMP4s6`.

**A2 result: PASS.**
- The anchor is unchanged across the interval change from year to month.
- Starter took effect at the anniversary.
- There was no proration and no mid-period invoice.
- Monthly periods continue on the same day and time as the original anchor. 2027-12-17 is monthly period index 12 counted from the anchor, so the application's anchor-based period counting (`app.allocate_current_allowance`) stays aligned.

## 5. Test B — Customer Portal cancellation with a schedule attached

Two fixtures, each Starter £5/month with the same schedule as A1 (phase 2 Business from the period end):

| Fixture | Clock | Customer | Subscription | Schedule |
|---|---|---|---|---|
| B1 | `clock_1Unjsq5XA7S7R0Q0TWF644Ft` | `cus_VpOgJNmeXktYfI` | `sub_1Unjsr5XA7S7R0Q0p6VreEp2` | `sub_sched_1Unjsv5XA7S7R0Q0FCOPVU2j` |
| B2 | `clock_1Unjsx5XA7S7R0Q0V1HCw5OR` | `cus_VpOglusWayYaoP` | `sub_1Unjsy5XA7S7R0Q0bXtoctSC` | `sub_sched_1Unjt15XA7S7R0Q013PViwfS` |

Initial state (both): `active`, Starter, period 2026-12-17 18:58:32 → 2027-01-17 18:58:32, anchor 1797533912, schedule `active`, `cancel_at` null.

**How the portal was exercised.**
- Real test-mode portal sessions were created with the application's configuration `bpc_1Un0nA…pcUh`, and the hosted portal pages were driven with headless Chromium.
- This needed the session's network to allow `billing.stripe.com`, `js.stripe.com` and `a300.stripecdn.com`. The owner approved these on approval cards during the run; see §9.
- Stripe telemetry and hCaptcha hosts stayed blocked. The portal still rendered and every action completed.
- A session with the `subscription_cancel` deep link for the scheduled subscription was also accepted by the API (`bps_1Unjt45XA7S7R0Q0uzdESsac`, flow `subscription_cancel`).

### 5.1 What the portal shows before cancellation

- **Overview:** "PIF Studio Starter plan — Plan updates to PIF Studio Business plan on Jan 17, 2027 — £14.00 due Jan 17, 2027".
- **Plan page:**
  - "Updates to PIF Studio Business plan on Jan 17, 2027";
  - a **Cancel plan** button;
  - "Upcoming payment: PIF Studio Business plan, Jan 17 – Feb 17, 2027, £14.00".
- **Cancellation review page:** "Your plan stays active until January 17, 2027", with optional reasons, then **Cancel plan**. It does **not** say that the scheduled change to Business will be dropped.

### 5.2 B1 — portal cancellation (customer outcome: ends at period end)

| Item | Before | After portal confirmation |
|---|---|---|
| Portal result page | — | "Plan canceled — Access ends on January 17, 2027 — You still have access until then and can reactivate anytime." |
| Subscription status | `active` | `active` |
| `cancel_at` | null | **2027-01-17T18:58:32Z** (= period end) |
| `cancel_at_period_end` | false | **false** (Stripe set `cancel_at`, not the flag) |
| `cancellation_details.reason` | null | `cancellation_requested` |
| `schedule` on the subscription | `sub_sched_1Unjsv…U2j` | **null** |
| Schedule status | `active` | **`released`** (released_at = cancellation time; `released_subscription` = B1; `canceled_at` null) |
| Price | Starter | Starter |
| Anchor | 1797533912 | 1797533912 |
| New invoices | — | none |

Clock advanced to period end + 1 h (2027-01-17 19:58):
- the subscription is **`canceled`**, `ended_at` 2027-01-17T18:58:32Z, still on Starter;
- **no Business invoice** and no further invoice of any kind;
- `customer.subscription.deleted` `evt_1Unjy75XA7S7R0Q0dBw2lTKk`.

Events at the cancellation: `subscription_schedule.updated` `evt_1Unjw65XA7S7R0Q0YxOk8L5r`; `subscription_schedule.released` `evt_1Unjw65XA7S7R0Q00tyyoLWh`; **two** `customer.subscription.updated` events, `evt_1Unjw65XA7S7R0Q0ancHIe5Z` (schedule detached) and `evt_1Unjw65XA7S7R0Q0eHt1vQ1Z` (`cancel_at` set).

### 5.3 B2 — portal cancellation, then portal reactivation

- **Direct API control first.** `subscriptions.update(cancel_at_period_end=true)` on the scheduled subscription was **refused**: "The subscription is managed by the subscription schedule `sub_sched_1Unjt15XA7S7R0Q013PViwfS`, and updating any cancelation behavior directly is not allowed. Please update the schedule instead." Nothing changed.
- **Portal cancellation.** It behaved exactly as for B1: the schedule became `released` and `cancel_at` was set to the period end. Events: `subscription_schedule.released` `evt_1Unjwo5XA7S7R0Q0W2s5WUmQ`; `customer.subscription.updated` `evt_1Unjwo5XA7S7R0Q0BAUmvj7F` and `evt_1Unjwp5XA7S7R0Q0q9mXY7zV`.
- **Portal plan page after cancellation:** "Canceled — Ends Jan 17, 2027 — **Reactivate plan** — Upcoming payment: No charges scheduled".
- **Reactivation screen:** "You will be charged **£5.00** on January 17, 2027", the Starter price, not Business. After confirmation:
  - the subscription is `active`, Starter, `cancel_at` null, `schedule` **null**;
  - the schedule stays `released`;
  - the overview reads "Monthly — £5.00 due Jan 17, 2027".
- **At the period end + 1 h:** the subscription renewed on **Starter**, `subscription_cycle` invoice `in_1UnjyD5XA7S7R0Q0Wlo87z0d` £5.00, `proration: false`; anchor unchanged at 1797533912. The Business change was permanently dropped.

### 5.4 Test B result: **PASS, with architectural findings (§7)**

| Criterion | Finding |
|---|---|
| Cancellation behaves predictably with a schedule attached | Yes. Accepted; cancels at period end (the configured mode); same result in both runs. |
| No conflicting schedule/subscription state remains | Yes, in Stripe. The schedule is released (not cancelled, not left active); the subscription carries only `cancel_at`. Nothing is left that could still change the plan. |
| Cancellation cannot trigger an unintended plan transition | Yes. B1 ended on Starter with no Business invoice. B2's reactivation restored Starter; the dropped change did not come back. |
| Can be reconciled with 7.4a protections and 7.4b rules | Yes, with conditions the 7.4b specification must cover (§7: F-P14-1 to F-P14-4). Stripe's behaviour is safe for money and credits; the gap is application-side bookkeeping and customer wording. |

## 6. Billing-anchor evidence (summary)

| Scenario | Anchor (unix) | After attach | Mid-period | After transition | After next renewal |
|---|---|---|---|---|---|
| A1 monthly → monthly | 1797533791 | 1797533791 | 1797533791 | 1797533791 | 1797533791 |
| A2 annual → monthly | 1797533854 | 1797533854 | 1797533854 | 1797533854 | 1797533854 |
| B1 portal cancel | 1797533912 | 1797533912 | — | (cancelled at period end) | — |
| B2 cancel + reactivate | 1797533912 | 1797533912 | — | 1797533912 (Starter renewal) | — |

With the phase `billing_cycle_anchor` left at its default, a schedule transition at the period end **preserves the anchor**, including the change from yearly to monthly. Stage 7.4a's D76-A rule (never move the stored anchor) is therefore compatible with the approved mechanism: an accepted change never presents an anchor change.

## 7. Unexpected behaviour and architectural implications (recorded, not fixed)

No fix or workaround was implemented. These findings are for the 7.4b specification, if and when it is authorised.

- **F-P14-1. A portal cancellation silently drops a pending plan change.**
  - The portal *releases* the schedule (it does not cancel it), and its review page does not tell the customer the scheduled change is lost. A later "Reactivate plan" restores the **current** plan, not the requested one.
  - An open in-app change request (P1/P7) would therefore outlive its Stripe schedule unless the application acts on `subscription_schedule.released` (or on `customer.subscription.updated` with `schedule = null` before the phase boundary) and withdraws the request, with an audit row.
  - Customer wording for this case needs the D30 legal review and the notification policy (as for P12).
- **F-P14-2. The portal sets `cancel_at`, not `cancel_at_period_end`.** The current webhook already treats `cancel_at !== null` as a scheduled cancellation (`lib/payments/webhook.ts` lines 393 and 403–404), so no gap was found. The 7.4b specification should keep that condition and cover it in a test.
- **F-P14-3. Direct API cancellation is refused while a schedule is attached.** Any future in-app cancellation, or any code path that sets cancellation fields while a request is open, must go through the schedule (end the schedule with `end_behavior: cancel`, or release it first). Today the application has no API cancellation path: there is no `subscriptions.update` or cancel call in `lib/` or `app/`, and cancellation is portal-only. The approved P8 refusal ("a request is refused while a cancellation is scheduled") still applies in the other direction.
- **F-P14-4. Event order at the transition.** In both A runs, the `customer.subscription.updated` carrying the new price (and, in A2, the new interval) arrived **before** the renewal `invoice.paid`. Under the current 7.4a code:
  - that update would be recorded as a pending change and hold credits (C-rules, D76-A);
  - the renewal invoice would be classified `change_pending` (or `price_not_stored_product`), so no credits until resolved.
  
  This is the expected 7.4a behaviour, and the reason the assessment (§9) plans an acceptance branch in `observe_subscription` for a reported price that matches an open request. Stripe does not guarantee event order, so that branch must also handle the invoice arriving first (the "Ordering" paragraph of `docs/billing/stripe.md` §5 already records one real out-of-order case). For A2 the branch must cover an **interval** change (year → month) as well as a price change, with the anchor unchanged.
- **F-P14-5. Schedule events the application does not handle today.**
  - The transition produced `subscription_schedule.created`, `.updated`, `.expiring` and `.released`, and attaching a schedule produced an extra `customer.subscription.updated` (only the `schedule` field changes). The current handler ignores `subscription_schedule.*` events.
  - Whether attaching a schedule produces a 7.4a review was **not** tested against the application (see §8). The 7.4b specification should include a test that a schedule-only update records no change.
- **F-P14-6. Schedule lifetime.** With `end_behavior: release`, the schedule stays attached through phase 2 and is released only at the **following** renewal (A1: one month after the switch; A2: one month after the anniversary). During that time the subscription is still schedule-managed, so F-P14-3 applies: the portal can still cancel (B1 shows it releases the schedule), but the API cannot set cancellation fields directly. A phase 2 that ends immediately is not possible (every phase needs a duration or end date). The specification should decide whether to release the schedule right after the transition is observed.

Stripe behaved as the assessment expected on the two open questions: **the anchor is preserved, and portal cancellation with a schedule attached is safe.** It differed in one respect the assessment had left open: the schedule is *released* rather than cancelled, and the customer is not told the change is dropped (F-P14-1).

## 8. Limitations (honest scope)

- **Stripe only.** Events were not fed through `handleStripeWebhook`, and the local database was not used. How 7.4a code classifies these exact events (F-P14-4, F-P14-5) is inferred from the code, not executed.
- **One run per scenario.** There was no failed-payment path at the boundary, no portal cancellation *after* the phase transition, no cancellation during an annual phase, and no `subscription_cancel` deep link completed in the browser (the session was created; the cancellation was done through the normal plan page).
- **Partial portal rendering.** Telemetry (`r.stripe.com`, `stripe.com`, `m.stripe.network`) and hCaptcha were blocked. All portal actions completed, but the pages were not rendered with every resource.
- **Wall clock versus clock time.** Times in tables are test-clock times. Event creation times are wall-clock times (18:56–19:04 UTC on 2026-12-17).

## 9. Test-fixture cleanup

| Object | Result |
|---|---|
| Test clocks A1, A2, A2 attempt 1, B1, B2 | **Deleted** (`testClocks.del` → `deleted: true`). Retrieval now returns `resource_missing`. |
| Their customers | Deleted with the clocks (`deleted: true` on retrieval). |
| Their subscriptions | `canceled` (deleted with the clocks). |
| Their schedules | Released during the run (A1, A2, B1, B2). The attempt-1 schedule was removed with its clock. |
| Shared objects | **Not changed:** the Starter, Business and legacy-annual prices (still `active`, same amounts), all products, and portal configuration `bpc_1Un0nA…` (last `updated` 2026-12-15). |
| Not removable (Stripe keeps them) | Test-mode events (147 related events, all `livemode:false`), portal session records (`bps_…`, short-lived and expired), and invoice/charge history of the deleted test customers. All are test-mode only. |
| Live objects | **None accessed or affected.** 0 of 147 related events have `livemode:true`. |
| Cloud environment network | Three hosts were added to the personal environment `PIF-maker` for the portal run (owner-approved cards): `billing.stripe.com`, `js.stripe.com`, `a300.stripecdn.com`. They stay until the owner removes them (environment settings → network); nothing else depends on them. The Stripe test credential is unchanged. |

## 10. Conclusion

| Item | Result |
|---|---|
| Pre-flight (`livemode:false`) | **PASSED** |
| Test A — monthly (A1) | **PASSED** |
| Test A — legacy annual → monthly (A2) | **PASSED** (after the disclosed test-clock advance correction) |
| Test B — portal cancellation with a schedule (B1, B2) | **PASSED, with findings F-P14-1 to F-P14-6** |
| Cleanup | **Done.** Disposable fixtures deleted; shared and live objects untouched. |
| **P14 overall** | **PASSED.** No acceptance criterion failed. |
| Further Stripe investigation before the 7.4b specification? | **Not required for the two questions P14 was set to answer.** The specification must address F-P14-1 (request withdrawal and customer wording on portal cancellation), F-P14-4 (acceptance-branch ordering, interval change) and F-P14-5/6 (schedule events and lifetime). A later implementation test run should feed these events through the application's webhook handler and the 7.4a database. That is part of a future implementation stage, not P14. |

**Authorisation status (unchanged):**
- The Stage 7.4b specification and implementation are **not authorised**.
- The switches `credit_rollover` and `signup_credits` stay off; AI is disabled; final PDF generation is disabled.
- Stripe stays in test mode only. There is no live payment and no production deployment.
- ADR 0006 stays Proposed.
- This report awaits independent technical audit.
