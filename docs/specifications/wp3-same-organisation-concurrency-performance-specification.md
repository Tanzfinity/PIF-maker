# WP3: same-organisation concurrency performance specification

**Status: SPECIFICATION ONLY, revision 2, 27 December 2026, independently reviewed. Not approved for implementation.** No SQL was run, nothing was measured, and no migration, rollback, test, protocol or instrument was changed.

It adds to `permanent-charging-safeguards-specification.md` (revision 6), which stays in force and unchanged. Where that text says "not authorised" for OPT-7b, or lists a function as unchanged, it stays so until the owner approves an implementation.

**Labels:** **M** measured earlier, **E** estimate, **S** read in the source of PostgreSQL 17, **C** read in this repository.

---

## 1. Project state, recorded and unchanged

| Item | State |
|---|---|
| Branch | `work/wp3-charging-safeguards` |
| Frozen instrument commit | `f370f296f4748def2303d93e8c8b6c2790097f43` (local) |
| Migration 3930 | SHA-256 `adbfef3feabcf2277dde256a50df47483101a80151445b3e294e894ad0f48086`. **Not accepted for performance** |
| Rollback 3930 | SHA-256 `643e1031199c3c23f0381ccfc1258fd5692d20d81eb61e9b01ba4b855f322a8b` |
| Original performance result | **FAIL, 43 of 49** |
| Replacement official run 1 | **FAIL, 0 of 49 measured** |
| Official run 2 | **FAIL, 48 of 49** |
| Failing row | Eight simultaneous requests from one organisation, +6.501 ms at p95 |
| Charging reconciliation in run 2 | Passed |
| D37 (final generation) | OFF |
| WP2 charging check | On |

Nothing here overwrites or reclassifies a result.

## 2. The problem in short

- Requests of one organisation pass the credit lock one at a time. In run 2 one request completed every 2.940 ms before and 3.751 ms after (M). Every 0.1 ms saved under the lock saves about 0.8 ms at p95 (E).
- Several queries under the lock are **planned again on every request**, or on most. Planning often costs more than running them.

| Statement under the lock | One planning (M) | One run (M) | Plannings / calls | Option |
|---|---:|---:|---|---|
| `app.entitled_subscription` | 0.137 ms | 0.011 ms | 5,496 / 5,504 | B |
| "Documents unavailable" in `app.generation_ineligibility` | 0.085 ms | 0.010 ms | 1,128 / 1,120 | A |
| `app.refresh_allowance_cache` | 0.074 ms | 0.061 ms | 3,240 / 3,240 | B |
| Step 13 of `app.request_generation_impl` | 0.017 ms | 0.003 ms | 634 / 960 | A |
| Stranded-attempt condition in `app.classify_generation` | 0.010 ms | 0.001 ms | 3,704 / 3,696 | A |

Source: `diagnosis2/evidence/inside.json` (scratch folder), frozen 3930, eight sessions, averages over all kinds of calls. Diagnosis, not acceptance evidence. Step 13 is planned in about two of three calls, so about 0.011 ms per call. The 0.085 ms is the highest of three readings of the same unchanged text (0.059, 0.061 and 0.085 ms).

### 2.1 How PostgreSQL decides to keep a plan (S)

`choose_custom_plan` and `cached_plan_cost` in `src/backend/utils/cache/plancache.c`:

1. The first five executions on a connection are always planned.
2. After that it compares the estimated cost of one **general** plan with the average cost of the **specific** plans plus a planning charge of 2.5 × (number of entries in the table list of the query + 1), with default settings.
3. The general plan is kept only when it is cheaper.

A kept plan contains the **shape** of a query. It never contains values, rows or an answer. PostgreSQL discards it when a table, an index or the statistics change.

SQL-language functions like the two of option B do not keep plans between requests. PL/pgSQL functions can.

PostgreSQL 17 plans the body of such an SQL function **without** the real values (`functions.c`, `pg_plan_query` with no parameters). So the queries of option B **already always run with a general plan**. Option B keeps that plan instead of making it again. New are only the first few plans on each connection, which are made with the real values.

### 2.2 Correction to the investigation report

The report of 27 December said the "documents unavailable" query could copy step 9, which uses `unnest`. **That reason was wrong.** Step 9 keeps its plan because it finds the documents through the PIF, once, whatever the number of ids. A join by document id would have the same problem as today (section 3.1). Section 3.1 specifies a different form. The report's saving estimates do not change.

---

## 3. Option A

### 3.1 A1: "documents unavailable" in `app.generation_ineligibility`

**Existing** (`20261215001900_pdf_engine.sql`, lines 115 to 118):

```sql
  if exists (select 1 from public.pif_documents d where d.id = any (v_ids)
              and (d.sha256 is null or d.deletion_requested_at is not null)) then
    return 'documents_unavailable';
  end if;
```

**Proposed:**

```sql
  -- (select v_ids) hides the number of ids from the planner, so that the plan can be kept. Same ids, same answer.
  if exists (select 1 from public.pif_documents d where d.id = any ((select v_ids)::uuid[])
              and (d.sha256 is null or d.deletion_requested_at is not null)) then
    return 'documents_unavailable';
  end if;
```

Every other line of the function stays identical, word for word.

**Why it is planned again today (S).** For a specific plan PostgreSQL sees the real list, usually one or a few ids. For the general plan it does not, and assumes 10 (`estimate_array_length`, `selfuncs.c`). So with a short list the general plan always looks more expensive, by more than the planning charge.

**Why the new form can be kept (S).** `(select v_ids)` becomes a value that is only known when the query runs (`subselect.c`, "init plan"). PostgreSQL then assumes 10 ids in **both** cases. The estimates are equal, the planning charge decides, and the general plan wins after five executions.

**New risk: an old plan.** Today the plan always fits the present size of the table. A kept plan made while `pif_documents` was nearly empty could read the whole table until the next statistics run. The answer stays right, but it would be slow **under the credit lock**, and everyone in the queue would wait. Revision 6 records 70 ms with 60,000 documents for the same kind of case. T-212 must show that the kept plan uses the primary key at a realistic size. In such a full read the new form also compares long lists one by one (S); a read through the key is not affected.

**Status of this reasoning:** read in the source, **not executed**. Test T-212 must confirm it. If the plan is not kept, implementation stops and reports.

**Why the answer is the same**

- The list is the same value. `v_ids` is never empty in the sense of "unknown", because it is set with `coalesce(p_document_ids, '{}')`.
- `= any` treats an empty list, repeated ids, unknown ids and an empty element in the same way in both forms.
- The two document conditions are untouched.
- The cast `::uuid[]` is required. Without it, `any (select …)` compares an id with a whole list and is refused by PostgreSQL.

**Rejected forms**

| Form | Why not |
|---|---|
| Join with `unnest(v_ids)` | PostgreSQL sees the real length there too (`array_unnest_support`). With one id the general plan still looks more expensive |
| One query per id in a loop | Kept, but slower for PIFs with many documents, while the lock is held |
| Finding documents through the PIF | Adds a condition. The answer would then depend on step 9 having run |
| A forced plan setting | Would apply to every query of the function; excluded by section 19.3 of revision 6 |

### 3.2 A2: step 13 of `app.request_generation_impl`

**Existing** (`20261225003930_generation_charging.sql`):

```sql
    -- 13: a version created by this call is seen by nobody else and has no credit yet; INV-5 guards it.
    if not v_new and exists (select 1 from public.credit_reservations
                              where pif_version_id = v_version and status in ('held', 'consumed')) then
      raise exception 'CREDIT_SETTLING: the credit of the last attempt has not been returned yet' using errcode = 'P0001';
    end if;
```

**Proposed:**

```sql
    -- 13: a version created by this call is seen by nobody else and has no credit yet; INV-5 guards it.
    if not v_new then
      if exists (select 1 from public.credit_reservations
                  where pif_version_id = v_version and status in ('held', 'consumed')) then
        raise exception 'CREDIT_SETTLING: the credit of the last attempt has not been returned yet' using errcode = 'P0001';
      end if;
    end if;
```

**The rule already exists.** Today the result is also ignored for a new version, because `not v_new` is false. Only the needless preparation of the query disappears.

**When step 13 may be skipped.** Only when **this transaction has itself inserted the version row**. That is what `v_new` means, and all of these must stay true:

1. `v_new` is set once, at step 12, as `v_version is null`. `v_version` comes from `app.classify_generation`, which ran under the credit lock and the PIF lock.
2. When `v_new` is true, the only way to step 13 is through the `insert into public.pif_versions … returning id into v_version` directly before it. If the insert fails, everything is undone.
3. Nothing changes `v_new` or `v_version` in between.
4. `v_new` is never empty: `is null` gives only true or false.

A version number, a missing PDF or the outcome `credit` is **never** a reason to skip.

**Why no credit can be missed**

- The row has a random new id that no other transaction can see. A credit from another transaction cannot refer to it: the foreign key of `credit_reservations` would refuse it.
- No trigger on `pif_versions` creates a credit. The implementation must confirm this again.
- **INV-5** (`credit_reservations_one_live_per_version`) still refuses a second held or used credit for a version, for every writer. It does not depend on step 13.
- **INV-8** still checks at commit that the credit belongs to a paid version with an attempt.

### 3.3 A3: the stranded-attempt condition in `app.classify_generation`

**Existing:**

```sql
  if v_attempt.id is not null and v_attempt.reservation_id is null
     and exists (select 1 from public.pif_versions v where v.id = v_attempt.pif_version_id and v.charge_type <> 'credit')
     and not exists (select 1 from public.credit_reservations r
                      where r.pif_version_id = v_attempt.pif_version_id and r.status in ('held', 'consumed'))
     and exists (select 1 from public.jobs j
                  where j.id = v_attempt.job_id and j.status in ('succeeded', 'dead', 'cancelled'))
     and not exists (select 1 from public.jobs j
                      where j.status in ('queued', 'running', 'retry_scheduled') and j.kind = 'pif_generation'
                        and lower(j.payload ->> 'generation_job_id') = v_attempt.id::text) then
    v_stranded := v_attempt.id;
    v_attempt := null;
  end if;
```

**Proposed:** the first two conditions move into an outer `if`. The four queries stay word for word.

```sql
  if v_attempt.id is not null and v_attempt.reservation_id is null then
    if exists (select 1 from public.pif_versions v where v.id = v_attempt.pif_version_id and v.charge_type <> 'credit')
       and not exists (select 1 from public.credit_reservations r
                        where r.pif_version_id = v_attempt.pif_version_id and r.status in ('held', 'consumed'))
       and exists (select 1 from public.jobs j
                    where j.id = v_attempt.job_id and j.status in ('succeeded', 'dead', 'cancelled'))
       and not exists (select 1 from public.jobs j
                        where j.status in ('queued', 'running', 'retry_scheduled') and j.kind = 'pif_generation'
                          and lower(j.payload ->> 'generation_job_id') = v_attempt.id::text) then
      v_stranded := v_attempt.id;
      v_attempt := null;
    end if;
  end if;
```

"A and B" equals "if A, then if B", because neither part changes data. With no active attempt, or one that holds a credit, the queries were never able to change the result.

The preview also uses this function. Decision, token and all other fields stay the same.

### 3.4 What option A does not touch

- The order of steps 1 to 16, all refusal codes and their order.
- The complete eligibility check stays at step 9, under the credit lock and the PIF lock.
- Step 9's own document check stays word for word.
- `app.now`, `app.hold_credit`, `app.check_live_credit`, all indexes and triggers.

---

## 4. Option B (OPT-7b, reopened for specification only)

### 4.1 `app.entitled_subscription`

**Existing** (`20261215000600_credit_functions.sql`, line 85):

```sql
create or replace function app.entitled_subscription(p_org uuid) returns public.subscriptions
language sql stable security definer set search_path = ''
as $$
  select s.* from public.subscriptions s
  where s.organisation_id = p_org
    and s.status in ('active', 'trialing')
    and s.paid_through is not null and s.paid_through > app.now()
  order by s.created_at desc limit 1;
$$;
```

**Proposed:**

```sql
create or replace function app.entitled_subscription(p_org uuid) returns public.subscriptions
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_subscription public.subscriptions;
begin
  select s.* from public.subscriptions s
  where s.organisation_id = p_org
    and s.status in ('active', 'trialing')
    and s.paid_through is not null and s.paid_through > app.now()
  order by s.created_at desc limit 1
    into v_subscription;
  if not found then
    return null; -- as the SQL function did, and not a row of empty fields
  end if;
  return v_subscription;
end;
$$;
```

### 4.2 `app.refresh_allowance_cache`

**Existing** (last definition, `20261215001800_disputes_and_billing_email.sql`, line 34):

```sql
create or replace function app.refresh_allowance_cache(p_org uuid)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
  update public.credit_balances b
     set allowance_available = coalesce((
       select sum(a.granted - a.consumed - a.held - a.expired - a.restricted)
       from public.subscription_allowances a
       where a.organisation_id = p_org and a.status = 'active'), 0)
   where b.organisation_id = p_org;
$$;
```

**Proposed:**

```sql
create or replace function app.refresh_allowance_cache(p_org uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  update public.credit_balances b
     set allowance_available = coalesce((
       select sum(a.granted - a.consumed - a.held - a.expired - a.restricted)
       from public.subscription_allowances a
       where a.organisation_id = p_org and a.status = 'active'), 0)
   where b.organisation_id = p_org;
end;
$$;
```

The version of migration 600 without `restricted` must **not** be used, neither here nor in the rollback. It would ignore credits on hold for a dispute.

### 4.3 Conditions

| # | Condition |
|---|---|
| 1 | Both queries stay word for word. No condition, order, column or table changes |
| 2 | Name, parameter, result type, volatility (`stable` / volatile), security definer, empty search path, owner and permissions stay the same. Only the language and the wrapper change |
| 3 | No forced plan setting, no new index, no stored result |
| 4 | "No subscription" stays a completely empty value |
| 5 | Callers, their order and their locks do not change |
| 6 | The two functions stay closed to customers and to the service role |

### 4.4 Every caller (C)

Last definition of each function after all migrations up to 3930.

**`app.entitled_subscription`**

| Caller | Uses | Effect of the change |
|---|---|---|
| `app.allocate_current_allowance` (3300, line 545) | `id`, anchor, entitlement start, `paid_through`, `credits_per_period`, Stripe id | None on the answer. It returns at once when `id` is empty |
| `public.ensure_current_allowance` (3300, line 799) | Whether `id` is empty | None on the answer |

**`app.refresh_allowance_cache`** (all ignore the result)

| Caller | When |
|---|---|
| `app.ensure_allowance_locked` (3300, line 589) | Every paid request, preview, credit page, renewal, subscription change |
| `app.hold_credit` (3300, line 609) | A monthly credit is held |
| `app.release_reservation_locked` (3300, line 683) | A monthly credit is returned |
| `app.consume_reservation_locked` (3300, line 740) | A monthly credit is used |
| `public.void_allowance_for_refund` (3700, line 514) | Subscription invoice refunded |
| `app.dispute_hold` (3700, line 567) | Dispute opened |
| `app.dispute_release` (3700, line 628) | Dispute won or lost |

`public.refund_purchase` does **not** call it: it changes purchased credits only.

**Reached indirectly** through `ensure_allowance_locked` or `ensure_current_allowance`: `app.request_generation_impl`, `app.preview_generation_impl`, `public.get_credit_summary`, `public.observe_subscription`, `public.record_invoice_paid`, `public.sync_subscription`, `app.requeue_job_impl`, `public.record_subscription_invoice_paid` (3860, through `record_invoice_paid`).

**Reached indirectly** through hold, return or use of a credit: `app.request_generation_impl`, `app.requeue_job_impl`, `public.commit_generation`, `app.on_job_dead`, `public.release_reservation`, `public.sweep_expired_reservations`.

These lists name the next level only. Failing jobs and job recovery, for example, arrive through `app.on_job_dead`.

**Reached indirectly** through refunds and disputes: `public.record_charge_refund`, `public.record_dispute`.

No application code calls either function directly. The implementation must repeat this search in the catalogue of a database.

The older definitions named in the rollbacks of 3300 and 3700 call the two functions by name and work with either language.

### 4.5 Behaviour in every situation

Both forms run the same query, so the expected answer is the same. The table states **what** that answer is, so that a test can check it against fixed values and not only old against new.

| Situation | `entitled_subscription` | `allowance_available` after the refresh |
|---|---|---|
| No subscription | Empty | 0 |
| Active monthly subscription (`active` or `trialing`) | The row | What is left of active periods |
| Annual subscription (legacy) | The row, until `paid_through` | What is left of the active monthly period; never 60 at once |
| Signup allowance | Not affected: signup credits are another table | Not included. Signup credits are reported separately |
| Monthly renewal | The row; `paid_through` has moved | Includes the new period after `allocate_current_allowance`; no second allocation |
| Rollover switched on | The row | Sum of **all** active periods, also the carried one |
| Expired allowance | Depends on the subscription only | Excluded once `expire_allowances` has marked it. In `ensure_allowance_locked` that runs before the refresh. The other callers refresh without it, so a period past its end but still `active` is counted until then |
| Cancelled at period end | The row until `paid_through` | Unchanged until expiry |
| Status `canceled`, `past_due`, `unpaid`, `paused`, `incomplete`, `incomplete_expired` | Empty | Still counts a period that is `active` |
| Pending plan change or payment | Depends on status and `paid_through` only | Unchanged |
| Disputed subscription payment | The row, unless `paid_through` was shortened by a lost dispute | Without `restricted` credits |
| Refunded subscription invoice | Empty when `paid_through` is no longer in the future | Voided periods excluded |
| Refund or lost dispute of an **older** invoice after a renewal | Empty at once: `paid_through` is set to now or earlier | The newer period stays active and counted |
| Refund or dispute of a non-standard invoice | Not affected | Not affected |
| Credit returned after its period was voided | Not affected | Not included; the credit expires on return |
| Refunded purchase | Not affected | Not affected; purchased credits are another column |
| No usable credits | As above | 0 |
| Archived PIF | A new request is refused at step 5, before either function. A **preview** does run both, today and after | As without archiving |
| Deleted organisation | As for an archived PIF. Neither function reads `deleted_at`, today or after, so a preview or billing event can still allocate a period that is due | Same |
| No `credit_balances` row | Not affected | No row changed, no error |

This table describes **today's** behaviour. This document does not judge or change it.

### 4.6 Could a kept plan give another answer, or be slower?

| Question | Assessment |
|---|---|
| **Another answer?** | No. A plan decides how rows are found, not which rows count. PostgreSQL gives the same rows for either plan |
| **An old time?** | No. `app.now()` is evaluated each time the query runs. Only functions marked `immutable` are calculated once in a plan, and `app.now` is `stable` |
| **Old data?** | No. In both languages a `stable` function reads with the caller's snapshot, and a volatile one sees the changes made earlier in the same transaction (S). `refresh_allowance_cache` depends on the second point; T-227 tests it |
| **Two subscriptions with the same `created_at`?** | The order between them is not defined, today or after. The index `subscriptions_one_live_per_org` allows one live subscription per organisation, so two entitled ones cannot exist |
| **An unsuitable plan for a large organisation?** | Unlikely, since both already use a general plan today (2.1). Subscriptions are found through the one-live-per-organisation index or a small scan; allowances through `subscription_allowances_org_idx` (organisation, status). The number of active periods is small |
| **A plan made while a table was almost empty?** | Possible: a full read is kept until the next statistics run, **under the credit lock**. This risk is new for both queries. All other PL/pgSQL functions have it today. T-230 and T-232 check the plan itself, not only the answer |
| **Slower first calls?** | Yes, slightly: a new connection prepares each function and plans the first five calls. T-233 measures nothing but checks correctness on a new connection. The cost is **unknown** |
| **Memory?** | A few more kept plans per connection. Not measured |

### 4.7 Why B carries more risk than A

- It is credit code that also runs for billing, refunds and disputes, not only for generation.
- It makes older code faster. It does **not** remove what 3930 added. The comparison "before 3930 against after 3930" would then include an improvement that has nothing to do with charging safeguards. OPT-2 and OPT-7a already do this to a degree.

---

## 5. Safeguards that must not change

| Safeguard | How this specification keeps it |
|---|---|
| Who holds the credit lock, lock order, when it is taken and released | No lock statement is added, moved or removed. The lock is taken at step 2 and released at commit |
| Eligibility under the lock | A1 changes one expression inside the check. The check does not move |
| Reservation and consumption | `app.hold_credit`, `consume_reservation_locked`, `release_reservation_locked` stay identical |
| Idempotency | Steps 1a and 3, fingerprints and INV-6 stay identical |
| Charging decisions | A3 changes no outcome; T-217 compares every field |
| Organisation isolation | Every query keeps its organisation, PIF or version condition. Permissions stay the same. A kept plan holds no value of another organisation |
| INV-1 to INV-8, PL001 | Not touched |
| WP2 check, D37, recovery, requeue | Not touched |

**Stop conditions for an implementation.** Stop and ask when: a query text would need another change than stated; an answer differs in any comparison; a plan is not kept (T-212, T-230); a kept plan reads a whole table at a realistic size (T-212, T-230, or T-232 after the statistics run); another function must change; or a lock, step or refusal code would move.

---

## 6. Tests

Numbers continue after T-202. "Old" is the frozen migration 3930, kept as an unchanged reference copy with its checksum. "New" is the changed one. All run on local disposable databases.

### 6.1 Option A

| # | Test |
|---|---|
| T-211 | `generation_ineligibility`, old against new and against fixed answers, for **every** result: `stale_completeness`, `documentation_incomplete`, `cpsr_not_declared`, `cpsr_not_included`, `snapshot_mismatch` (market, profile, profile version, documents), `documents_unavailable`, and eligible |
| T-212 | The plan is kept, by **Method P** of revision 6 (section 19.5): counts of plannings and runs, with 1, 3, 10, 11 and 120 documents and changing lengths. The old text is the control and must be planned again with short lists. The plan is suitable, by **Method S**: the primary key is used among at least 60,000 documents, also with 120 ids; no full read |
| T-213 | Lists: missing, empty, one id, repeated ids, unknown id, an empty element, 120 ids. The bad document in the first, middle and last place. Missing and empty lists stop earlier in the function (`cpsr_not_included`), so the changed **expression alone** is compared as well |
| T-214 | Documents in every state, through the complete request with the exact code of the table below, and through the function alone |
| T-215 | A document of another organisation, and one of another PIF of the same organisation: refused at step 9 with `INVALID_DOCUMENTS`; nothing written, nothing charged |
| T-216 | Step 13: new version; failed version used again after its credit was returned; failed version whose credit is still held (`CREDIT_SETTLING`); free outcome |
| T-217 | `classify_generation`, old against new, every field, in the existing mixtures plus: no attempt, active paid attempt, active free attempt, stranded free attempt, and each of the four stranded conditions false in turn |
| T-218 | Step 13 removed on purpose: INV-5 still refuses the second credit |
| T-219 | A document without a PIF (`pif_record_id` empty) is marked for deletion **while the request waits for the lock**. The request must end with exactly `NOT_ELIGIBLE: documents_unavailable`, also on a connection that already keeps the plan. Any other code is a failed test |

**Expected codes for T-214.** List and snapshot name the same documents. Each code is first confirmed on the frozen 3930; a difference from this table is reported, not adjusted silently.

| Document in the list | Complete request |
|---|---|
| Quarantined, rejected, integrity failed, generated PDF, unknown id, empty element, other organisation, other PIF | `INVALID_DOCUMENTS` (step 9) |
| Belongs to the PIF; deletion requested; completeness not checked again | `NOT_ELIGIBLE: stale_completeness` |
| Belongs to the PIF, not a CPSR; deletion requested; completeness then recorded again | `NOT_ELIGIBLE: documents_unavailable` |
| Belongs to no PIF; deletion requested | `NOT_ELIGIBLE: documents_unavailable` |
| CPSR replaced; new one not declared; completeness recorded again as incomplete | `NOT_ELIGIBLE: documentation_incomplete` |
| CPSR replaced; new one declared; completeness recorded again; only the old one in the list | `NOT_ELIGIBLE: cpsr_not_included` |
| CPSR replaced; new one declared; completeness recorded again; both in list and snapshot | Eligible, as today |
| Current CPSR, no other; deletion requested; completeness recorded again as incomplete | `NOT_ELIGIBLE: documentation_incomplete` |
| No checksum | Not possible for an available document (table check), so `INVALID_DOCUMENTS`. The checksum condition is tested through the function alone |

### 6.2 Option B

| # | Test |
|---|---|
| T-221 | `entitled_subscription`, old against new, at least 1,500 random mixtures of status, `paid_through` (empty, past, exactly now, future) and age. All columns compared |
| T-222 | No subscription: the value is completely empty in both. `is null` **cannot** show this, because a row of empty fields passes it too. Compare with `is not distinct from null`, `::text` and `to_jsonb`, as T-120 does. Also `(…).id is null` and the assignment in `allocate_current_allowance` |
| T-223 | `refresh_allowance_cache`, old against new, at least 1,500 mixtures of periods, with held, expired and **restricted** credits. The complete `credit_balances` row compared, apart from the change time |
| T-224 | Every row of the table in 4.5, against fixed values, through the public functions |
| T-225 | Monthly and legacy annual renewal, a late and a repeated invoice event, and the change of a month exactly at its limit |
| T-226 | Rollover off and on, signup credits off and on, all four combinations. Both switches are off again afterwards |
| T-227 | The refresh sees changes made earlier in the same transaction: after hold, return, use, expiry and allocation |
| T-228 | Dispute opened, won and lost; subscription refund; purchase refund; refund during a dispute; non-standard invoice; an older invoice refunded or lost after a renewal; an annual period that falls due during a dispute; a held credit returned after its period was voided. Balance, ledger and lots compared |
| T-229 | A subscription change, a plan change at renewal and a pending review: allocation held back or given exactly as before |
| T-230 | Both plans are kept, by **Method P**, for organisations with and without a subscription; control: the SQL functions are planned on every call. Both are suitable, by **Method S**: index reads for subscriptions, allowances and `credit_balances` at a realistic size, for organisations with few and with many periods |
| T-231 | One connection, many organisations in turn, after the plan is kept: each gets only its own answer |
| T-232 | A plan kept on almost empty tables; then many rows; then new statistics: same answers, and after the statistics run the kept plan uses the indexes. The slow phase in between is recorded and reported |
| T-233 | First call on a new connection, and a call after a table change: same answers, no error |

### 6.3 Concurrency and charging

Real parallel connections, repeated at least 20 times each. Connections are used until plans are kept, then the test counts.

| # | Test |
|---|---|
| T-241 | **Eight requests, one organisation, eight different PIFs, enough credits:** eight versions, attempts and held credits; ledger, lots and balance agree exactly |
| T-242 | The same with three **purchased** credits, which every request confirmed: exactly three accepted, five `INSUFFICIENT_CREDITS`, nothing left from the refused ones |
| T-243 | The same with one monthly and several purchased credits, each request having confirmed the monthly one: one uses it, the others get `CREDIT_SOURCE_CHANGED` and are not charged |
| T-244 | Eight organisations at once: each correct, no credit crosses |
| T-245 | Eight requests for the **same PIF**: same key, same content with other keys, and different content. At most one active attempt and one credit |
| T-246 | Requests together with renewal, expiry, refund and dispute of the same organisation: correct in either order, no deadlock |
| T-247 | One request fails in the PDF step while others wait; the credit returns; a retry charges once |
| T-248 | New statistics and a harmless table change while eight requests queue; eight completely new connections at once: same answers, no error |
| T-249 | Requests together with re-render, cancel, finishing and claiming of jobs of the same organisation: correct in either order, no deadlock |

After each: `reconcile_balances`, `reconcile_lots`, the charging queries of the replacement protocol and `PL001`, all without a finding.

### 6.4 Catalogue, permissions, rollback, regression

| # | Test |
|---|---|
| T-251 | List of all functions, triggers, constraints and indexes, **frozen 3930** against new. Only the five functions differ: A1 to A3 in text only; B in text and language |
| T-252 | Neither customers nor the service role can call the changed `app` functions; owner, security definer and search path unchanged |
| T-253 | Migration start check: refuses a database where the **text** of a listed function, or an attribute of the two functions of option B or of `generation_ineligibility`, differs from level 3920 (section 9.3); nothing changes |
| T-254 | Rollback restores all functions of level 3920 exactly, compared by the complete definition, **including `restricted` in the refresh** |
| T-255 | Migrate, use credits of every kind, roll back, use credits, migrate again: books correct each time. No active version attempt and no two versions with the same content at the rollback; each of these is tested separately and must be refused |
| T-256 | Open connections with kept plans continue correctly after migration and after rollback. Also a request that is **waiting for the lock** while the migration starts, with the worker paused as revision 6 requires. Request or migration may then end with an error (lock timeout or deadlock), if it is undone completely, nothing is charged twice and a repeat works |
| T-257 | Deliberate faults, each of which must be found: `restricted` left out; `>` changed to `>=` for `paid_through`; `status` condition removed; `return null` replaced by the empty row; `stable` removed; A1 without the deletion condition; A2 with the condition inverted; A3 with one condition removed |

**Two baselines.** The existing reference copy of revision 6 stays **unchanged**; T-174 pins it. A **second** copy, of the frozen 3930 and its rollback, is added with its own checksums (section 1).

| Compared with | Changed functions expected |
|---|---:|
| Reference copy of revision 6 (T-164, T-173) | 10 (the present seven, plus `generation_ineligibility` and the two of B) |
| Frozen 3930 (T-251) | 5 |

With option A alone the numbers are 8 and 3.

**Existing tests whose expectation must change, openly and only here**

| File | Expectation |
|---|---|
| `tests/integration/jobs/charging-old-new.test.ts` (T-164, T-173) | List of seven functions becomes ten; `generation_ineligibility` is no longer in the "unchanged" list |
| `tests/unit/migration-3930-static.test.ts` | List of changed functions, for migration and rollback; number of fixed search paths (12 becomes 15); list of written tables, which gains `public.credit_balances`; sources of the rollback, which gain 600 and 1800, with 1800 as the last definition of the refresh |
| `tests/integration/jobs/migration-3930.test.ts` (T-171) | Three more points at which the migration is interrupted: after each added function |
| Replacement protocol and instrument | Checksums of 3930, only with a new freeze approved by the owner |

If another existing test must change, stop and report it first. No test may be skipped or weakened to pass.

**Regression:** the complete unit, database, job, billing, plan-change, reconciliation, PDF and browser suites, the migration tests, and the o1 tests, because `record_invoice_paid` reaches both functions of option B. Application tests for WP1 and WP2 run with the WP2 check on.

---

## 7. Performance expectations

**Every saving in this section is an estimate. Only a new official run can show a pass.**

| Official run 2, failing row | Result (M) |
|---|---:|
| Before migration 3930, p95 | 27.043 ms |
| With migration 3930, p95 | 33.545 ms |
| Added | 6.501 ms |
| Needed to reach the 5 ms limit | at least 1.501 ms |
| 95 % interval of the added time | 4.997 to 7.268 ms |

| | Saving per request under the lock (E) | At eight requests (E) | Added p95 afterwards (E) | Expectation |
|---|---:|---:|---:|---|
| A | 0.08 to 0.11 ms | 0.6 to 0.9 ms | 5.6 to 5.9 ms | Probably still fails |
| B (upper value is an upper bound) | 0.21 to 0.31 ms | 1.7 to 2.5 ms | 4.0 to 4.8 ms | Could pass, small margin |
| A and B | 0.29 to 0.42 ms | 2.3 to 3.4 ms | 3.1 to 4.2 ms | Likely to pass, not certain |

**Basis:** planning times of section 2 for A and the lower values of B; the earlier comparison of fresh and kept plans, first 3930, one session, for the higher values of B (0.10 to 0.16 and 0.14 to 0.15 ms). That comparison used a bare query instead of a PL/pgSQL call, so the higher value is optimistic. Eight requests: multiplied by 8, supported by run 2, where 0.811 ms per request became 6.501 ms.

**Reasons for caution**

- The previous estimate for this row was 1.8 to 2.4 ms. Between the two official runs the added time fell by only 0.59 ms. The runs are not directly comparable, but the estimate was clearly not a safe forecast.
- About 0.09 to 0.25 ms of the added time per request is still unexplained.
- PL/pgSQL has a small cost of its own.
- **Option A alone is not expected to pass.** Both options together are needed for a realistic chance.
- The estimate concerns this row. All 49 must pass again.

---

## 8. Proposed local diagnostic and stop rule

**Not authorised. It needs its own owner approval, after implementation and independent review.**

| Item | Proposal |
|---|---|
| Purpose | Decide whether a new official run is sensible. It is **not** an acceptance measurement and can never give a PASS |
| Compared | Frozen 3930 (`adbfef3f…`), the proposed 3930, and 3920 for orientation. Three copies of one invented database. A and B are changed together, so the result **cannot** be divided between them |
| Workload | Exactly that of the failing row: eight sessions, one organisation, eight different prepared PIFs, new first versions, purchased credits |
| Order | Short alternating blocks, order changed in every round, warm connections |
| Part 1, without tracking | Time per completed request, p50 and p95. While all eight sessions are waiting in line, the time per completed request is a good measure of the lock-hold time (the first diagnosis: 2.70 ms calculated, 2.87 ms observed) |
| Part 2, separately, with tracking | Time of `app.lock_balance` (waiting), of the rest of the call, of the commit, and planning and running time of the statements in section 2. Tracking slows calls down, so part 2 only explains part 1 |
| Correctness | Reconciliation of balances and lots, all charging queries, no deadlock, on every copy, after every round. **Any finding ends the diagnostic as a failure** |
| Evidence | Own new folder with checksums. No folder of an official run is read for writing or changed |
| Size | At least **32 blocks for each copy**, one complete run, about 15 to 30 minutes (E). Order and calculation are fixed in writing before it starts. The uncertainty is calculated from whole blocks, not single requests |
| Precision | In run 2 the time per completed request varied between blocks by 0.12 ms (before) and 0.18 ms (after). With 16 blocks a difference between two copies is known to about ±0.12 ms, with 32 to about ±0.09 ms (E) |
| Clean-up | Disposable databases removed after the evidence is saved; D37 was on only inside them |

**Proposed stop rule**

The deciding value is the reduction of the **time per completed request, part 1**: proposed 3930 against frozen 3930, all blocks.

1. **Below 0.3 ms: do not proceed directly to another official acceptance run.** Report to the owner. This is the owner's rule, unchanged.
2. At or above 0.3 ms, but the lower end of the 95 % interval is below 0.19 ms (what the row needs): also do not proceed directly. *Proposed addition.*
3. At or above 0.3 ms **and** lower end at or above 0.19 ms: a new run may be **recommended**. The owner decides.
4. The added time and p95 against 3920 are always reported too.

The expected saving of A and B together (0.29 to 0.42 ms) starts just below this limit. The rule may therefore stop the work even if both changes function as intended.

**If only option A is approved:** its expected saving is 0.08 to 0.11 ms, so it cannot reach 0.3 ms. Then neither a diagnostic nor an official run makes sense.

This rule is a proposed decision gate. It gives no permission and changes no acceptance limit.

---

## 9. Migration and rollback

### 9.1 What would change

| File | Change |
|---|---|
| `supabase/migrations/20261225003930_generation_charging.sql` | A2 and A3 in place; `app.generation_ineligibility` (A1) and the two functions of B added; the start check extended |
| `supabase/rollback/20261225003930_generation_charging.down.sql` | The three added functions restored; its header names the additional source migrations |
| Tests, a **second** reference copy (the existing one stays unchanged), the two specifications, the implementation report | As in section 6 |
| Replacement protocol and instrument | New checksums and a new freeze, by written owner approval |

**Not changed:** every older migration, application code, prices, credit rules, `scripts/m3930-precheck.sql`, tables, columns, indexes, triggers.

### 9.2 Is changing 3930 directly safe?

**Yes, on one condition that is not yet confirmed: 3930 must not be applied in any hosted database.** That confirmation is an open release blocker. The migration tool records a number, not the content. A database that already has 3930 would silently keep the old functions.

| Case | Way |
|---|---|
| 3930 confirmed absent from every hosted database | Change 3930 and its rollback in a new normal commit. No history is rewritten. Local databases with the old 3930 are made again |
| 3930 present anywhere hosted, or not confirmed | **Do not change it.** A later forward migration with a number the owner assigns. 3900 stays reserved; 3940 to 3960 are not authorised |

**Recommendation:** change 3930, after the confirmation. The acceptance question "does 3930 stay within the limits?" then covers everything in one comparison.

### 9.3 Start check

The check `M3930_LEVEL` already covers `generation_ineligibility` and the functions replaced by A2 and A3. `entitled_subscription` and `refresh_allowance_cache` must be added to its list, and its expected value calculated again. Text checksums of the present definitions (MD5 of the function text, calculated from the files):

| Function | Source | MD5 |
|---|---|---|
| `app.generation_ineligibility` | 1900 | `68edb66ff6567767bb253cfb4b39e6ac` |
| `app.entitled_subscription` | 600 | `34912f6fc19d28c3a4e637d8ff00096b` |
| `app.refresh_allowance_cache` | **1800**, not 600 | `a2c824b7ca3801985911391200f12bb6` |

With the two functions added, the expected value of the list calculated from the migration files is `f64ac069929c0432da4960a5661a7fd5`. It must be confirmed in a database of level 3920.

The present check compares names, numbers of parameters and texts only. The implementation adds a second condition for the three functions above: language, volatility, security definer and search path. T-253 tests both.

### 9.4 Rollback

- `app.classify_generation` and `app.request_generation_impl`: restored to level 3920 as today. Nothing new.
- `app.generation_ineligibility`: restored word for word from migration 1900.
- `app.entitled_subscription`: word for word from migration 600, language SQL.
- `app.refresh_allowance_cache`: word for word from migration **1800**, language SQL.
- `create or replace` keeps the owner and permissions. Parameter names and result types are equal, so no function is dropped and no dependent object is affected.
- The rollback stays **development only**, one statement, with all present refusals. Rollbacks of older migrations follow after it, newest first, and find the functions as they expect them.
- The three functions store no data themselves, so restoring correct functions needs no data change. After a **faulty** version of option B, section 9.6 applies.

### 9.5 Attributes that must stay

| Function | Volatility | Security definer | Search path | Who may call it |
|---|---|---|---|---|
| `app.generation_ineligibility` | stable | yes | empty | owner only |
| `app.classify_generation` | stable | yes | empty | owner only |
| `app.request_generation_impl` | volatile | yes | empty | as in the frozen 3930 |
| `app.entitled_subscription` | stable | yes | empty | owner only |
| `app.refresh_allowance_cache` | volatile | yes | empty | owner only |

The permissions are read from the migrations. T-251 and T-252 must confirm them in a database, before and after.

### 9.6 Forward recovery

A normal rollback of 3930 is not safe after real use: it refuses when a PIF has two versions with the same content, and it re-opens charging defects.

Each function of this specification can then be corrected **alone**, by a new forward migration that puts back its earlier text. That migration must: change only the named function; check first that the present text is the expected one; keep all attributes; and run with the same tests.

| Function | Earlier text |
|---|---|
| A1 `generation_ineligibility` | Migration 1900 |
| A2 and A3 | **Frozen 3930**, never 3920 |
| `entitled_subscription` | Migration 600 |
| `refresh_allowance_cache` | Migration **1800**, never 600 |

**If option B was faulty, restoring the text is not enough.** It writes the shown allowance and decides whether a period is allocated. Then, in this order:

1. Reconcile balances and lots of all organisations, read-only.
2. Compare the allocated periods with the paid subscriptions, read-only.
3. A wrong shown allowance: calculate it again under the credit lock, with the restored function.
4. A wrong, missing or double allocation, or a wrong charge: report it. The ledger is never changed; every correction needs a separate owner decision.

---

## 10. Exclusions

Not part of this specification and not permitted by it: eligibility outside the lock; OPT-6; any other optimisation, including `app.now`, step 9 and `app.check_live_credit`; other limits than 5 ms and 25 %; new indexes; plan settings; changes to `app.hold_credit`, recovery, requeue, refunds, disputes, prices or credit rules; implementation; any measurement; commit, push or deployment.

---

## 11. Independent review

Two independent reviewers read revision 1, the code, the saved evidence and the PostgreSQL 17 source, read-only.

| Reviewer | Result for revision 1 | Critical | High | Medium | Low / information |
|---|---|---:|---:|---:|---:|
| A: performance, plans, locks, concurrency | Approve with conditions | 0 | 0 | 6 | 5 |
| B: charging, subscriptions, isolation, rollback | Approve with conditions | 0 | 0 | 6 | 6 |

Both found the proposed SQL equivalent, no change of locks, and no weakening of WP2 or WP3.

| Finding (severity) | Correction in revision 2 |
|---|---|
| A-1, B-01 (Medium) Wrong checksum of `generation_ineligibility` | 9.3 |
| A-2 (Medium) Old, unsuitable plan under the lock not covered | 3.1, 4.6, T-212, T-230, T-232 |
| A-3, B-05 (Medium) List of tests that must change was incomplete; two baselines needed | 6.4 |
| A-4, B-03 (Medium) T-214 and T-219 could pass without reaching the changed line | Table of expected codes, T-213, T-214, T-219 |
| A-5 (Medium) Diagnostic not precise enough for the 0.3 ms limit | 8: 32 blocks, lower limit added |
| A-6 (Medium) One combined measurement, but two separate decisions | 7, 8, 12 |
| B-02 (Medium) `refund_purchase` is not a caller; indirect callers missing | 4.4 |
| B-04 (Medium) T-222 could not find an empty row | T-222 |
| B-06 (Medium) Recovery after a faulty option B missing | 9.4, 9.6 |
| A-7 to A-11, B-07 to B-12 (Low, information) | 2, 2.1, 3.1, 4.5, 6, 7, 9.3 |

**Second check, by the same two reviewers, of revision 2:** all findings of the first round are resolved. Both approve the text **as a specification**. Open: **0 Critical, 0 High, 0 Medium.** Seven new Low or information points were then corrected in this text (codes for the CPSR cases in T-214, a stop condition for unsuitable plans, T-171, T-256, the second reference copy, the indirect callers). As both reviewers agreed, these last wording corrections were not reviewed again.

**Not verified by anyone, because nothing was run:** that the plans are really kept and suitable, the real saving, and that 3930 is absent from every hosted database.

---

## 12. Recommendation and open owner decisions

**Recommendation:** authorise the **local implementation** of A and B together, with the tests of section 6, after decision 4. The diagnostic and any official run stay separate decisions. A pass is plausible, not assured.

1. Approve options A **and** B for local implementation? A alone is not expected to pass, so approving only A is not recommended.
2. Is it acceptable that option B changes credit code that is older than 3930 and also serves billing?
3. Is it acceptable that a later pass would partly come from faster older code (section 4.7)?
4. Who confirms that 3930 is absent from every hosted database, and how? Needed before 3930 is changed.
5. Accept the stop rule of section 8, including the added lower limit?
