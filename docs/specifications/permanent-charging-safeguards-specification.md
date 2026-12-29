# PIF Studio: permanent charging safeguards

**Technical specification for charging migration 3930. WP3, Stage 2.** Revision 6, 25 December 2026. Revision 3 was checked by two independent reviews.

- **Revision 4** added section 19: the performance addendum for OPT-3 and OPT-7a.
- **Revision 5** adds section 20: OPT-2, a limited OPT-1, OPT-4 and the JSON part of OPT-5.
- The owner approved both as **specification changes only**, on 25 December 2026. Apart from references to them and points 11 to 18 of section 17, the text of revision 3 is unchanged.
- **Revision 6** corrects the text after the independent review of revision 5. It changes tests, estimates and descriptions only, not the six changes themselves. Section 21 lists every finding with its solution.
- **State on 25 December 2026:** after your separate approval, sections 19 to 21 are **implemented locally** (committed locally only on 26 December 2026) and not accepted. Section 22 records what was built and what differs. The performance result is still **FAIL** (section 19.4); no new acceptance measurement was made.
- Sentences in sections 19 to 21 such as "not implemented" or "not done now" describe the day on which revision 6 was approved. Section 22 replaces them.

Specification only. When revisions 1 to 3 were written, no code existed. Migration 3930 was then implemented locally from revision 3. Revisions 4 to 6 changed documents only; their changes were implemented locally afterwards (section 22). Labels such as INV-1, S-1 or T-01 belong to this document. They are not register IDs.

---

## 1. Executive summary

**The problem.** The database can take a second credit for product details that are already paid for. Stage 1 reproduced this in five ways. The WP2 check in the application stops some of them, but not all.

**The solution.** Migration 3930 moves the protection into the database:

| Safeguard | What it stops |
|---|---|
| The approved order: PDF exists, details already paid for, correction, then a charge | Failed content being charged again |
| One active version attempt per PIF, enforced by an index | Two tabs or a correction during a paid attempt |
| A failed version is reused only if the whole decision is the same | A failed paid attempt blocking a free correction |
| Product details can be paid for once per PIF, enforced by an index | Any second charge, even from faulty code |
| A paid PDF must have exactly one used credit, and a used credit must have its PDF | Free paid versions and lost credits |
| An attempt's credit can never be replaced | A staff requeue taking a new credit |
| A request key tied to what the customer confirmed | Repeated presses and lost replies |
| The credit source is shown, and checked again when used | A purchased credit spent without notice |
| All checks repeated after the locks are taken | Archived, deleted or incomplete PIFs being accepted |

**What stays the same.** Prices, credit rules, expiry, order of use, ledger, refunds, disputes, the job queue, D37 and all requeue functions.

**One visible effect outside charging.** Staff requeue of a failed *paid* attempt, whose credit was returned, will be refused. This is your decision 3, enforced by the database. No requeue code changes (section 11).

---

## 2. Approved owner decisions

| # | Decision | Where it is applied |
|---|---|---|
| 1 | One active version attempt per PIF | §6.3, INV-1 |
| 2 | A correction after a failed paid attempt may create a new version record when its charging decision or declaration changes | §4.3 |
| 3 | Staff never create a new charge without fresh customer confirmation | §11, INV-6 |
| 4 | The customer confirms again if the credit source changes after review | §4.5 |
| 5 | New generation requests are refused in the database for archived PIFs and deleted organisations | §4.6 |

**Not decided, and not assumed here:** what happens to accepted jobs when D37 is switched off, refunds and disputes of reserved credits, the retry limit, credits whose period ends during a failure, and Q5.

---

## 3. Current architecture and defects

### 3.1 Baseline, checked on 25 December 2026

| Item | Result |
|---|---|
| `main` | `acd709b7353f9d71a81c01633258df38658a8e8c`, unchanged since Stage 1 |
| CI on that commit | Run 51766634391 passed on the first attempt |
| WP1 — Reliable Autosave | PR #16 merged into main as `f823b15`. Automated post-merge CI passed. Manual cross-browser, mobile, network-interruption and accessibility acceptance remains outstanding. Merged implementation; not formally accepted for production. |
| WP2 — Generation Retry | PR #17 merged into main as `dcdb7e1`. Post-merge CI passed. Merged implementation accepted. Production generation remains disabled pending WP3 and other release blockers. |
| Migrations | 44 files; the latest is `20261223003920_job_recovery_isolation.sql` |
| Migration number | 3930 is free. 3900 stays reserved for OD-2b |
| Credit documentation | `docs/billing/credit-engine.md` §5 and §6; ADR 0003, 0004 and 0005 |
| Stage 1 evidence | Present: results and temporary tests from the isolated copy |

### 3.2 How a request works today

1. Step 7 builds the PIF content and asks `preview_generation` for a decision and a token.
2. The customer confirms. The server builds the content again and calls `request_generation`.
3. That function checks role, D37, documents and eligibility **before any lock**.
4. `app.request_generation_impl` locks the credit balance and the PIF, classifies again and compares the token. It then creates or reuses a version, reserves a credit and starts the job.
5. `commit_generation` stores the PDF record and uses the credit. A final failure returns it.

### 3.3 Defects this specification corrects

| Stage 1 finding | Cause in the code |
|---|---|
| 1. Failed content charged again after its details were paid for | `app.classify_generation` answers "identical" before it looks at paid details, even if no PDF was made |
| 2. Several credits for simultaneous requests | Only finished versions count. The only limit is one active attempt per *version* |
| 3. Correction refused as free after a failed paid attempt | The charge type is fixed on the version, and `UNIQUE (pif_record_id, content_hash)` allows no second row |
| 4a. Staff requeue takes a second credit | `app.requeue_job_impl` reserves again, without checking coverage |
| 6. Request key not tied to its content | Replay compares only the organisation. The page makes a new key on every press |
| 7. Source changed without notice; archived, deleted or newly ineligible PIFs accepted | The token has no source; checks run before the locks or not at all |
| X2. Paid PDF without a used credit; two used credits for one version | No constraint |

### 3.4 A further defect found while writing this

`versionHistory` in `lib/pdf/generate.ts` lists every earlier version in the PDF's revision history, **including versions that were never generated**. A failed 1.0 is printed as if it had been issued. Decision 2 creates more failed versions, so this must be corrected at the same time (§9). Found by reading; not reproduced.

---

## 4. Authoritative charging rules

### 4.1 Definitions

| Term | Meaning |
|---|---|
| **Generated** | `generated_at` is set. This happens only in the transaction that stores the PDF record |
| **Failed version** | A version row that was never generated and has no active attempt |
| **Paid details** | The material hash of a *generated* version of type `credit` or `free_correction` in the same PIF |
| **Base** | The latest generated version of the PIF (highest number) |
| **Decision** | Outcome, base and stored change items, including declarations and reasons |
| **Active attempt** | A `generation_jobs` row of kind `version` with status `queued` or `running` |

Every generated version's details are paid details: a free minor version always repeats details already paid for. So "latest covered version" in the documentation and "latest generated version" in the code are the same version. The documentation will say so.

### 4.2 The order

| Step | Condition | Outcome | Credit |
|---|---|---|---|
| 1 | A **generated** version has the same content | `identical`: that version is returned, nothing is created | None |
| 2 | The details are **paid details** | `free_minor_revision` on the base | None |
| 3 | A base exists, there is at least one change item, and every item is an automatic spelling correction or a valid declared correction | `free_correction` on the base | None |
| 4 | Anything else | `credit`: a new major version | 1, after confirmation |

- A failed version **never** decides the outcome. It matters only in §4.3, after the outcome is known.
- The rules for a valid declaration do not change: a reason of at least 10 characters, and the extra confirmation for formulation items.
- Step 1 looks at generation, not at whether the file can be downloaded now. A withheld PDF does not make the content chargeable again. The customer can ask for a new free copy.
- **Rules version.** If step 4 is reached and the PIF has a generated `credit` or `free_correction` version under **another** materiality rules version, the request is refused with `RULES_VERSION_CHANGED`. Old and new hashes cannot be compared, so "not paid for" would be a guess.
- The free daily limit applies to steps 2 and 3 when a **new** version row is created, as today. A retry limit is not decided and is not added.

### 4.3 Failed versions: reuse or new row

After steps 2 to 4, the function looks for a failed version of the same PIF that matches **all** of these:

- content hash and material hash (both already contain the materiality rules version);
- charge type equal to the new outcome;
- the same base version (none for `credit`);
- the same stored change items, including classification and reason;
- for `credit`: a major number higher than the base's major number.

| Result | Action |
|---|---|
| Match | **Reuse** it: same row, same number, new attempt |
| Several matches | The highest number |
| No match | **New row** with its own outcome, items, base and number |

The last condition stops an old failed 2.0 from being completed after 3.0, which would put versions out of order.

**Slightly wider than decision 2:** a new row is also created when only the *base* has changed. Example: 1.1 fails, 1.2 is generated, and the text of 1.1 then becomes 1.3. The printed base stays true.

**What this means for the customer:**

| Situation | Before | After |
|---|---|---|
| Paid 1.0 fails; same content again | 1.0, 1 credit | Same |
| Paid 2.0 fails; the customer then declares the change as a correction | 1 credit | New 1.1, free |
| A declared correction fails; same declaration again | Free | Same row, free |
| The same correction with a different reason | Old reason printed | New row with the new reason |
| 1.0 fails; 2.0 with the same details succeeds; first text again | 1 credit | New 2.1, free |

**History and honesty**

- Failed rows are never changed or deleted. Their attempts stay visible.
- The PDF prints the row that was really generated, so its charge type and corrections are true.
- Number gaps are normal, for example "2.0 failed, 1.1 generated". Numbers are never reused or renumbered. The versions page keeps showing failed versions as failed.
- `free_correction` on formulation resets the CPSR declaration when a **new row** is created, as today. It would not reset again for a reused row, but **reuse does not happen for this type**: declaring the CPSR again changes the content. After such a failure the customer declares the CPSR again and gets a new row, still free. This is today's behaviour.

### 4.4 An active attempt

Checked under the locks, before the token is compared. Content that already has a PDF is answered first (§4.2, step 1) and is never refused because of another attempt.

| New request | Answer |
|---|---|
| Same content **and** same decision as the active attempt | `in_progress`: the caller joins it. Nothing is created or charged, and no confirmation is needed |
| Same content, different decision (for example, now declared as a correction) | `GENERATION_IN_PROGRESS` |
| Different content, free or paid | `GENERATION_IN_PROGRESS` |

The second row is a choice made here. Joining would silently ignore the declaration and use the credit confirmed for the other request.

### 4.5 Credit source

- **Source** means the kind of credit: monthly (`subscription`), free signup (`signup`) or `purchased`. A different monthly period is not a different source.
- **Review.** `preview_generation` returns the source that would be used now. The page names it, for example: "This will use 1 of your purchased credits."
- With no credit available, the page offers no charge confirmation.
- **Confirmation.** The reviewed source is part of the token. After the credit is really reserved, its source is compared with the reviewed one.

| Between review and confirmation | Result |
|---|---|
| Same source available | Continue |
| Monthly credit gone, purchased credit available | `CREDIT_SOURCE_CHANGED`; nothing is reserved; the customer reviews and confirms again |
| Purchased credit reviewed, monthly credit now available | The same. Any change counts |
| No credit left | `INSUFFICIENT_CREDITS`, as today |
| The outcome became free or paid | `CLASSIFICATION_CHANGED`, as today |

The order of use and expiry do not change: `app.hold_credit` still decides, unmodified. The comparison runs on its real result, so a different credit cannot be spent silently.

### 4.6 Eligibility and lifecycle

All checked in the database after the locks, for every new request:

| Condition | Refusal |
|---|---|
| Organisation has `deleted_at` | `ORGANISATION_DELETED` |
| PIF is archived | `RECORD_ARCHIVED` |
| A document is not available | `INVALID_DOCUMENTS` |
| Existing eligibility rules (ADR 0005) | `NOT_ELIGIBLE` |

- An accepted attempt is not affected if the PIF is archived later.
- **New copies (re-renders)** are refused for the same two lifecycle conditions. The page already hides them for archived PIFs. Existing PDFs stay downloadable. Please confirm (C-1, section 16).
- Behaviour of accepted jobs when D37 is switched off does **not** change here.

---

## 5. Database invariants

| ID | Rule | Mechanism |
|---|---|---|
| **INV-1** | At most one active version attempt per PIF | Partial unique index on `generation_jobs (pif_record_id)` where kind is `version` and status is `queued` or `running` |
| **INV-2** | An attempt's PIF is its version's PIF | Composite foreign key |
| **INV-3** | Product details are paid for once per PIF | Partial unique index on `pif_versions (pif_record_id, material_hash)` where generated and type is `credit` or `free_correction` |
| **INV-4** | One generated version per content | Partial unique index on `pif_versions (pif_record_id, content_hash)` where generated. Replaces the present constraint |
| **INV-5** | One held or used credit per version | Partial unique index on `credit_reservations (pif_version_id)` where status is `held` or `consumed` |
| **INV-6** | The identity of an attempt never changes: organisation, PIF, version, kind, credit, key, fingerprint | Trigger that refuses the change |
| **INV-7** | A generated version of type `credit` has exactly one used credit; a free version has none | Check at the end of the transaction, for the version and whenever a used credit changes or is deleted |
| **INV-8** | A held or used credit belongs to a `credit` version of the same organisation and to an attempt of that version. A used one also needs the version to be generated | Check at the end of the transaction |

### 5.1 What guarantees what

| Level | Protects against | Covers |
|---|---|---|
| **Indexes and foreign keys** | Every writer, including the database owner, at any concurrency | INV-1 to INV-5 |
| **Triggers and end-of-transaction checks** | Every writer, except an owner who disables triggers | INV-6 to INV-8. One gap: an owner who deletes an *attempt* does not trigger INV-8 again |
| **Transaction logic under the locks** | Callers of the approved functions | Order, reuse, source, eligibility, lifecycle, request key |
| **Trusted application** | Nothing in the database can check it | That the hashes and the change list match the text |

**Why INV-7 and INV-8 wait until the end.** `commit_generation` first marks the version as generated and then uses the credit. An immediate check would refuse every valid PDF. A violation cancels the whole transaction: no PDF record, no used credit. The attempt then fails in the normal way and the credit is returned.

Both checks read the **current** rows at the end, not the values stored when the trigger fired. A credit reserved and returned in one transaction is then not refused by mistake.

**Why INV-3 includes corrections.** Once details are paid for, step 2 makes every later request a minor version. A second paid *or* corrected version for the same details can only come from an error.

---

## 6. Transaction and locking design

### 6.1 Lock order

**Credit balance, then PIF, then version, then generation job, then job.** This extends the approved order (balance, generation job, job) and matches what the request function already does. No existing order is reversed.

- `commit_generation` takes the balance first, then the job rows, and touches the version and PIF last. It holds the balance throughout, and every function in this specification takes the balance first. They therefore cannot wait for each other in a circle.
- `request_rerender` locks only the version today. It will lock the balance, the PIF and then the version, so an archive cannot slip in between. The version is locked with `for no key update`, not `for update`: an export package reads the version first and the PIF second, and the two could otherwise wait for each other.
- The organisation row is read, not locked. Locking it could meet the owner-change and Stripe customer functions in the opposite order.
- **Isolation level.** The design needs `READ COMMITTED`, the PostgreSQL default. Only there does each statement after a lock see what the other transaction has just saved. With a stricter level, step 3 could miss a key; the unique key would still refuse a second attempt, but with a technical error. No function changes the level. Migration 3860 already refuses to run at another level, 3930 does not check it. The implementation must confirm the level in a test (T-112). The hosted setting is not verified.

### 6.2 Steps of a request

| Step | Action | Refusal |
|---|---|---|
| 1 | Role; D37 | `FORBIDDEN`, `GENERATION_UNAVAILABLE` |
| 2 | Lock the credit balance | |
| 3 | Look up the request key **under the lock**. If known, compare the fingerprint and return the original result. **Section 19.2 adds an earlier look-up before step 2; this step stays** | `REQUEST_KEY_REUSED` |
| 4 | Lock the PIF | `NOT_FOUND` |
| 5 | Organisation and PIF lifecycle | `ORGANISATION_DELETED`, `RECORD_ARCHIVED` |
| 6 | Classify (§4.2) | |
| 7 | `identical`: return the generated version, also while another attempt runs, and also for an old token: nothing is created or charged | |
| 8 | Active attempt: join or refuse (§4.4) | `GENERATION_IN_PROGRESS` |
| 9 | Documents and eligibility | `INVALID_DOCUMENTS`, `NOT_ELIGIBLE` |
| 10 | Compare the decision part of the token. For `credit`: the rules version | `CLASSIFICATION_CHANGED`, `RULES_VERSION_CHANGED` |
| 11 | For `credit`: the confirmation | `CONFIRMATION_REQUIRED` |
| 12 | Reuse a failed version or create a new row (§4.3), with the free limit for new free rows | `RATE_LIMITED` |
| 13 | For `credit`: refuse if this version still has a held credit | `CREDIT_SETTLING` |
| 14 | For `credit`: update the allowance, reserve through `app.hold_credit`, compare the source | `INSUFFICIENT_CREDITS`, `CREDIT_SOURCE_CHANGED` |
| 15 | CPSR reset and correction flag, for a new correction row | |
| 16 | Create the attempt and its job; write the audit row | |

- Every refusal cancels the whole transaction. No version, credit, limit count, job or audit row remains.
- Each check after a lock must be a **new statement**, so that it sees what the other transaction committed.
- **Step 13.** A failed version with a held credit and no active attempt should not exist: since R-1, such an attempt stays open until the sweep returns the credit. If it ever happens, the request is refused until the sweep has settled it. Nothing is linked, charged or made free.

### 6.3 Which job states are active

| Queue job | Generation status | Active? |
|---|---|---|
| Queued | `queued` | Yes |
| Running | `running` | Yes |
| Waiting for an automatic retry | `queued` | **Yes**: same attempt, same credit |
| Finished | `succeeded` | No |
| Final failure or cancelled | `dead`, `cancelled`, `failed` | No |
| Ended by R-1 recovery, credit still held | `queued` or `running` | Yes, until the sweep returns the credit |

- **Automatic retries** are not new requests. The attempt keeps its row, version and credit, so the index never blocks them.
- **Waiting time.** With a working worker, an attempt that keeps failing ends after three tries, normally within a few minutes. In the R-1 case the PIF waits until the reservation has expired (30 minutes by default) and the next sweep has run.
- **Afterwards** the customer reviews again. The new review sees the result of the first attempt, so a correction or text edit is then free.

### 6.4 Re-renders stay separate

A new copy concerns a version that already exists, has no credit and changes no paid details. It stays limited to one active attempt per *version* by the present index, and may run beside a version attempt of the same PIF. It is not counted by INV-1.

---

## 7. Proposed schema changes

### 7.1 `generation_jobs`

| Change | Details |
|---|---|
| New column `pif_record_id` | UUID, required after the backfill |
| New column `request_fingerprint` | 64-character hash, empty for older rows |
| Changed foreign key | The existing key (version, organisation) gets a third column: `(pif_version_id, organisation_id, pif_record_id)` to `pif_versions (id, organisation_id, pif_record_id)`. One key, not two, because two keys between the tables make some queries of the application ambiguous |
| New partial unique index | INV-1 |
| New trigger | INV-6 |
| Kept | `generation_jobs_one_active_per_version`, still needed for new copies |

### 7.2 `pif_versions`

| Change | Details |
|---|---|
| New unique key | `(id, organisation_id, pif_record_id)`, target of the foreign key |
| Removed | Constraint `UNIQUE (pif_record_id, content_hash)` |
| New partial unique indexes | INV-3 and INV-4 |
| New ordinary index | `(pif_record_id, content_hash)`, to find failed versions |
| New end-of-transaction check | INV-7, when a row is inserted as generated or becomes generated |
| Kept | Immutability trigger, numbering constraint and both charge-type checks |

### 7.3 `credit_reservations`

| Change | Details |
|---|---|
| Replaced index | `credit_reservations_one_held_per_version` becomes INV-5 |
| New end-of-transaction checks | INV-8, on insert and on change of status or version, for held and used credits. INV-7 again, when a credit leaves `consumed` or is deleted |

No table, enum value, policy or grant for customers is added. The two new columns are readable by members of the organisation under the existing policy; neither holds product data.

---

## 8. Database function changes

### 8.1 Changed

| Function | Change | Signature |
|---|---|---|
| `app.classify_generation` | Order of §4.2. Also returns the reusable failed version and the active attempt | Same |
| `app.preview_generation_impl` | Updates the allowance first, then classifies. Returns the new fields | Same |
| `public.request_generation` | Keeps role and D37; all other checks move behind the locks | **Same** |
| `app.request_generation_impl` | Steps of §6.2 | Same |
| `app.start_generation_job` | Stores PIF id and fingerprint | One added parameter; owner-only. Section 20.4 adds the PIF id as a second one |
| `app.request_rerender_impl` | Locks balance, PIF and version; lifecycle checks; organisation and version tied to the key | Same |
| `app.current_cpsr` | Only how its unchanged query is run, so that its plan can be kept (section 19.3) | Same |

### 8.2 New

| Function | Purpose | Who may call it |
|---|---|---|
| `app.next_credit_source` | Which kind of credit would be used now. Same order as `app.hold_credit` | Owner only |
| `public.generation_request_result` | Read-only: the original result for a key, if organisation, person and PIF match | Service role |
| Three trigger functions | INV-6, INV-7 and INV-8 | Nobody directly |

All functions use security definer with an empty search path and revoke access from `public`, `anon` and `authenticated`, as today.

### 8.3 Preview result

Existing fields keep their names. Changes:

| Field | Meaning |
|---|---|
| `existing_version_id` | The generated identical version; otherwise the failed version that would be reused; otherwise empty |
| `existing_generated` | True only for the first case |
| `credit_required` | True only for outcome `credit`, and false when the request would join an active attempt |
| `credit_source` (new) | `subscription`, `signup`, `purchased`, or empty when no credit is available |
| `active_attempt` (new) | Version id and whether this request would join it |
| `failed_version_id` (new) | The failed version with the same content whose **last attempt is the most recent** (not the highest number), whether or not it would be reused |
| `paid_rules_versions` (new) | The rules versions of the PIF's paid details. The page compares them with its own and offers no charge if another one is present |

### 8.4 Token

- **First part:** a hash of PIF, base version, both hashes, outcome and change items, as today.
- **Second part, after a dot:** the reviewed credit source, or `none`.
- The function compares the parts separately, so the customer gets the right message.
- The token is not a secret or a signature. A customer who edits it can only confirm a different source for their own credit.

### 8.5 Not changed

`app.hold_credit`, `app.release_reservation_locked`, `app.consume_reservation_locked`, `commit_generation`, `claim_jobs`, `fail_job`, `app.fail_job_internal`, `app.lock_job_ordered`, `app.on_job_dead`, the R-1 recovery and sweep functions, both requeue functions, `cancel_job`, `refund_purchase`, the dispute functions, all lot triggers and `PL001`.

---

## 9. Application changes

| Area | Change |
|---|---|
| `lib/regulatory/materiality/v1.ts` | None |
| `lib/pif/generation.ts` | Read the new preview fields. Look up the key before the content is built again |
| `_actions/generation.ts` | Request key (§9.1). Compare the source the customer saw, also when declarations cause a new plan |
| `components/pif/generate-card.tsx` | Name the credit source. Show the active attempt, taken from `active_attempt`: `existing_version_id` no longer names a running version. Offer a retry for a reusable failed version. **If the last attempt for the same content (`failed_version_id`) failed because of a document problem, or its state is unknown, offer nothing, whatever the outcome.** Put the key and source in the form |
| `lib/credits/errors.ts` | The seven new codes, with plain messages |
| `lib/pif/generation-status.ts`, versions page | A failed version replaced by another decision is history: no retry button |
| `lib/pdf/generate.ts` (`versionHistory`) | List only versions that were generated, plus the one being made. For a new copy, only versions generated no later than it |
| `lib/pif/charge-guard.ts` | **Kept** in this work. It can still refuse some requests that are now correct, for example T-09 (`CHARGE_UNRESOLVED`). Removal is a later pull request |
| Documentation | `credit-engine.md` §5.3, §5.5 and §6; `schema.md`; `pdf-engine.md`; `docs/operations/jobs.md` (it still recommends requeueing generations) |

### 9.1 Request key

1. When the plan is shown, the server puts a random value in the form.
2. When the form is sent, the server builds the key from that value and a hash of what the customer sent: token, shown items, declarations and reasons, confirmation and source.
3. The same press sent again gives the same key. A changed choice gives a different key.
4. The server first calls `generation_request_result`, before it builds the plan again, also when declarations were sent. If the key is known, the customer gets the original result, **even if the PIF was edited since**.
5. Otherwise the request continues normally.

**Fingerprint in the database:** organisation, person, PIF, kind, both hashes, rules version, change items with declarations, confirmation and reviewed source. A known key with another fingerprint is refused with `REQUEST_KEY_REUSED`.

**Two presses at the same moment.** The second press can look up the key just before the first is saved, and then build content that has changed since. The database refuses it, or the application itself does so earlier (for example the WP2 check, or a changed correction list). After **any** refusal that follows an unsuccessful first lookup, the application must look up the key **again**. If it now finds the key, it shows the original result instead of the refusal. If the first request is not yet saved at that moment, the refusal is shown; that press creates and charges nothing. This is safe: the key already contains the token and every choice the customer sent.

`generation_request_result` requires the `editor` role and the same organisation, person and PIF. It works while D37 is off, because it only reads.

### 9.2 Lost replies

| What happened | The customer sends again | Result |
|---|---|---|
| Request never arrived | Same form | Accepted once |
| Accepted, still running | Same form | Original attempt |
| Accepted, PDF ready | Same form | Original attempt, now with its PDF |
| Accepted, then failed | Same form | The original, failed attempt. **No automatic new charge**: the customer reviews again |
| Any of these, page reloaded | New form and key | Content rules: join, existing PDF, or a new review |
| Joined another tab's attempt, reply lost | Same form | Evaluated again. A new paid attempt starts only if that attempt failed, and only with the confirmation already given for this content and source |

A refused request stores nothing, so its key can be used again.

---

## 10. Concurrency analysis

| Race | Outcome | Protected by |
|---|---|---|
| 20 requests, different text, same details | One attempt; 19 get `GENERATION_IN_PROGRESS`; one credit | Balance lock, INV-1, INV-3 |
| 20 requests, same content | One attempt; 19 join | Step 8 |
| Same key twice at once | One attempt; the second gets the original result | Step 3 under the lock. The earlier look-up of section 19.2 does not replace it |
| Correction requested during a paid attempt | Refused; free after the attempt has finished | Step 8, then §4.2 |
| Request while the first PDF is committed | Before the commit: refused. After it: sees the paid details | Balance lock |
| Request while the attempt finally fails | Before: refused. After: decided again. If the review named another source because the credit was held then: `CREDIT_SOURCE_CHANGED`. If it named none, no confirmation was offered: `CONFIRMATION_REQUIRED` | Balance lock |
| Request while an automatic retry is scheduled | Refused or joined | Status stays `queued` |
| Edit committed while the request waits | `NOT_ELIGIBLE` | Step 9 after the locks |
| Edit committed after step 9 | Accepted with the reviewed text, as if the edit came later | See below |
| PIF archived at the same time | Archive first: refused. Request first: accepted, then archived | PIF lock |
| Two people in one organisation, two PIFs, one credit | One accepted; the other `INSUFFICIENT_CREDITS` | Balance lock |
| Credit source changes while waiting | `CREDIT_SOURCE_CHANGED` | Step 14 on the real credit |
| Staff requeue and customer retry | One wins; the other is refused | INV-1, INV-6 |
| New copy during a version attempt | Both run | §6.4 |

**Residual timing gap, already present.** Completeness is compared by time. An edit that *started* before the check but was *saved* after it can carry an earlier time. The request is then accepted with the text the customer reviewed. The PDF matches the review, and the charge is correct.

**Existing possible deadlock.** A formulation correction updates the PIF and then its CPSR document. A CPSR declaration updates the document and then the PIF. PostgreSQL would stop one of them, and nothing is saved for it. This exists today, does not affect credits, and is not changed.

**Performance.** The request adds the look-up of the request key, several indexed reads in the decision function, and the checks at the end of the transaction. A commit adds up to two such checks. The approved D-R3-4 comparison must be repeated before acceptance. Its first result is **FAIL**: see sections 19.4 and 20.6.

---

## 11. Staff requeue boundary

No requeue function changes. The new invariants alone give these results:

| Requeue of | Result with 3930 | Charge |
|---|---|---|
| **A.** An attempt whose original credit is still held | Reachable only after a failed R-1 recovery and before the sweep. It continues | The original credit only |
| **B.** A failed paid attempt whose credit was returned | The function tries to reserve a new credit. **Refused by INV-6** (or earlier, for example without a credit); everything is undone | None |
| **C.** An old attempt while a newer one is active | Refused by INV-1, or as in B if it would need a new credit | None |
| **D.** A paid attempt after the customer's retry succeeded | Accepted as today; the commit fails because its credit is gone | None |
| **E.** A failed *free* attempt | Accepted as today | None |
| **F1.** A failed free attempt whose **own version** was generated by a later retry | Accepted; makes one extra copy, as today | None |
| **F2.** A failed free **minor** version, after other content with the same details | Accepted and generated, as today | None |
| **F3.** A failed free version whose content now exists as another version, or a failed correction whose details are now paid for | Accepted, then refused at commit by INV-4 or INV-3 | None |

**Known limits until the requeue migration (3940):**

- B and C show staff a technical error, not a helpful message.
- D and F3 waste up to three renders; F1 makes an unrequested copy. While they run, the customer's new requests for that PIF are refused.
- E does not check eligibility.
- The procedure stays: **staff must not requeue generations**, and D37 stays off.

**Interface for 3940.** It must reuse the existing attempt only while its original credit is held. For anything else it must ask the customer to confirm. It can rely on INV-1, INV-6, the fingerprint and `app.classify_generation`. `generation.test.ts` contains one test that expects case B to succeed. That expectation contradicts your decision 3 and must change with 3930.

---

## 12. Migration and rollback plan

### 12.1 Migration rules

- One file, `…3930_generation_charging.sql`, without its own transaction commands. The Supabase tool then applies it completely or not at all.
- It starts with one block that sets a five-second lock limit and then locks `credit_balances`, `pif_versions`, `credit_reservations` and `generation_jobs`, in this order, in the strongest mode (`ACCESS EXCLUSIVE`). A lock command outside a block is refused by the Supabase tool. A weaker mode would have to be raised later, with a risk of deadlock.
- **No single order suits every function**: some read the generation table before the balance. The migration is therefore applied with the worker paused and little traffic. A timeout or a deadlock undoes one side completely; if it is the migration, it is simply run again.
- Order inside the file: checks, columns, backfill, required column and foreign key, indexes, functions, and triggers last.
- `app.start_generation_job` gets a new parameter, so the old version is removed, not left beside it. The rollback restores it.
- It refuses to run unless the present functions and indexes are exactly those of level 3920. Section 19.3 adds `app.current_cpsr` to this check.
  - **Limit of this check:** it compares schema, name, number of parameters and text of each listed function. It does **not** see a different language, owner, permission, security setting, search path or other attribute. T-127 and T-173 compare those, but only for local databases built from our own files. For a hosted database, the read-only checks before the migration must compare them separately.

### 12.2 Checks before anything changes

| Check | The migration stops if it finds |
|---|---|
| DD-1 | Two generated paid or corrected versions with the same details in one PIF |
| DD-2 | A generated paid version without exactly one used credit, or a generated free version with one |
| DD-3 | A used credit whose version is not generated or not of type `credit` |
| DD-4 | More than one held or used credit for a version |
| DD-5 | More than one active version attempt in a PIF |
| DD-6 | A held or used credit without a matching attempt, or on a version that is not of type `credit` |
| DD-7 | An attempt whose credit belongs to another version (existing foreign keys already exclude another organisation) |

It then stops with a clear code, the number of cases and up to 20 internal ids. **It repairs and deletes nothing.** A read-only version of the same checks is used beforehand on every database.

### 12.3 Backfill

`pif_record_id` is copied from each attempt's version. This is exact and touches no other value, except that the table's own trigger updates `updated_at`. Fingerprints of old rows stay empty; replaying an old key compares organisation, person and PIF only.

### 12.4 Existing customer data

- D37 is off in every migration, so a hosted database should have no versions, reservations or attempts. **This has not been verified.**
- If DD-1 to DD-7 find real cases, you decide each remedy. An extra credit, if owed, uses the existing audited staff adjustment.
- Old versions, PDFs, numbers, ledger rows and payments do not change.

### 12.5 Order of deployment

| Step | Combination | Safe? |
|---|---|---|
| 1 | D37 off, worker paused, read-only checks clean | Required |
| 2 | Apply 3930 with the old application | Safe. The old page works; new codes appear as "could not confirm", and it does not name the source |
| 3 | Deploy the new application | Target state |
| Never | New application with the old database | The page finds no credit source and must offer no generation |

### 12.6 Rollback

For development databases only, as one guarded statement, like the rollbacks of 3910 and 3920. It refuses if:

- the development setting is missing;
- a later migration that depends on 3930 is applied;
- a version attempt is active;
- any PIF has two versions with the same content, because the old constraint could not return. **Normal use of decision 2 creates such pairs.**

It restores the previous functions word for word, including `app.current_cpsr` (section 19.3), and removes the new objects. **After real use, the only safe direction is a forward correction.** Roll the application back first.

---

## 13. Detailed test matrix

**Rules for all tests.** Local disposable database, fake Stripe, no hosted system. "Reconciled" means that balance, ledger and lots agree. "Nothing created" means no new version, reservation, attempt, job, ledger row or limit count.

### 13.1 Stage 1 defects

| ID | Test | Expected |
|---|---|---|
| T-01 | 1.0 fails; edited text succeeds as 2.0 (1 credit); first text again | `free_minor_revision`, 2.1; 1 credit used in total |
| T-02 | Second request, same details, during the first | `GENERATION_IN_PROGRESS`; nothing created; after success the same edit is free |
| T-03 | Spelling correction during a paid attempt | Refused; after success `free_correction`, no credit |
| T-04 | Paid 2.0 fails; same content with a valid declaration | New 1.1 `free_correction`; 2.0 unchanged and not generated; 1 credit used in total |
| T-05 | As T-04 without a declaration | 2.0 reused; 1 credit after confirmation |
| T-06 | As T-04 with a 9-character reason, or a formulation item without the extra confirmation | Still `credit` |
| T-07 | Failed correction, same reason; then another reason | Same row; then a new row; both free |
| T-08 | 1.0 (details A) generated; 2.0 (B) fails; 3.0 (C) generated; 3.1 returns to A; content of 2.0 again, with the same change list | New 4.0, 1 credit; 2.0 stays failed |
| T-09 | 1.0 generated, 2.0 fails, 1.1 generated as a **minor** version, content of 2.0 again | 2.0 reused, 1 credit. (After a *correction* 1.1 the change list differs: new 3.0) |
| T-10 | Requeue cases A to F3 | As in section 11, case by case; no credit used beyond the customer's own |
| T-11 | First generation, minor revision, revert, new product details | Same charges as today. The outcome of a retry is no longer `identical` but `credit`, `free_correction` or `free_minor_revision` |
| T-12 | Formulation correction fails; CPSR declared again; same reason (through the page, with real hashes) | New row, free; CPSR reset once more |
| T-13 | Content of generated 1.0 requested while 1.1 runs | `identical`, 1.0 returned |
| T-14 | Failed because an original changed; same content again. Also: 2.0 fails technically, then 1.1 with the same content fails because an original changed | No retry offered; no request sent |
| T-15 | Generated paid version under another rules version, then a paid request | `RULES_VERSION_CHANGED`; nothing created; no charge offered on the page |
| T-16 | Failed version that still has a held credit but no active attempt (constructed) | `CREDIT_SETTLING`; works after the sweep |

### 13.2 Direct violations, as database owner

Each test breaks **one** rule only (except T-28) and checks the name of the index or the code of the check that refused it.

| ID | Attempt | Expected |
|---|---|---|
| T-20 | Second active version attempt for a PIF, on another version; also by two parallel owner connections | Refused by INV-1 |
| T-21 | Attempt with another PIF's id | Refused by INV-2 |
| T-22 | Mark a second paid version with the same details as generated, with its own used credit | Refused by INV-3 |
| T-23 | The same with paid plus corrected version | Refused by INV-3 |
| T-24 | Second generated version with the same content, both free minor versions | Refused by INV-4 |
| T-25 | Held plus used credit, and two used credits, for one version | Refused by INV-5 |
| T-26 | Change each identity field of an attempt | Refused by INV-6; status changes still work |
| T-27 | Paid version generated without a used credit (Stage 1 X2) | Commit refused by INV-7; no PDF record |
| T-28 | Free version generated with a used credit | Refused by INV-7 or INV-8. Each is also proven alone with the other switched off |
| T-29 | Credit used for a version that is not generated | Refused by INV-8 |
| T-30 | Credit reserved without an attempt, or for a free version | Refused by INV-8 |
| T-30a | Credit for another organisation's version | Refused by the existing foreign key |
| T-30b | Used credit changed to returned while its paid version is generated | Refused by INV-7 |
| T-30c | The same credit deleted | Refused by the existing foreign keys. INV-7 is proven with a constructed row that nothing else refers to |
| T-31 | T-20 to T-30 through the service role | Permission denied, as today |
| T-32 | Service role adds a second queue job for a running generation and lets it fail (Stage 1 X1) | Known limit: attempt ends without a charge. Recorded, not corrected here |
| T-33 | The same for an **ended** generation while another version of the PIF is active | Known limit (§16.3): the claim fails. Recorded, not corrected here |

### 13.3 Real parallel connections

| ID | Test | Expected |
|---|---|---|
| T-40 | 20 connections, different text, same details, 20 credits | 1 accepted, 19 `GENERATION_IN_PROGRESS`, 1 held |
| T-41 | 20 connections, same content, different keys | 1 attempt, 19 joined |
| T-42 | 20 connections, same key; then the same key with other content while the first request holds the lock | 1 attempt; the other 19 answer `duplicate`, not `in_progress`; the changed request gets `REQUEST_KEY_REUSED` |
| T-43 | Request waits while a commit runs; then while a final failure runs | Sees paid details. After the failure: accepted if the reviewed source matches, otherwise `CREDIT_SOURCE_CHANGED` or, without a confirmation, `CONFIRMATION_REQUIRED` |
| T-44 | Request waits while the PIF becomes incomplete, is archived, or the organisation is marked deleted | `NOT_ELIGIBLE`, `RECORD_ARCHIVED`, `ORGANISATION_DELETED`; nothing created. The last two also for a new copy |
| T-45 | Requests, commits, failures, recovery, sweep, cancel, copies, refunds and disputes together on few organisations | No deadlock, no `PL001`, reconciled |
| T-46 | T-40 in a test copy without the balance lock, the PIF lock and step 8 | Still one attempt; every other request fails with a constraint or drift error. INV-1 itself is proven by T-20, also with two parallel owner connections |

### 13.4 Page action, with the WP2 check disabled by a test double

| ID | Test | Expected |
|---|---|---|
| T-50 | Two tabs, edit between them, both past the application checks | One accepted, one refused; 1 credit |
| T-51 | Declared correction after a failed paid attempt | Free |
| T-52 | All WP2 cases C1 and C2 | Correct without the WP2 check |
| T-53 | T-50 to T-52 with the check enabled | Never a wrong charge |

The double exists only in tests. No setting may disable the check in the application.

### 13.5 Request key and lost replies

| ID | Test | Expected |
|---|---|---|
| T-60 | Reply lost after acceptance; same form again | Original attempt; one credit |
| T-61 | The same after the PIF was edited | Original attempt |
| T-62 | The same after the attempt failed | Failed attempt shown; no new attempt, no charge |
| T-63 | Known key with other content, PIF, person, declaration, source or confirmation, sent directly to the database function | `REQUEST_KEY_REUSED`; nothing created |
| T-64 | Known key in another organisation, for requests and copies | Refused; no id returned |
| T-65 | Refused request, corrected, same form value | Accepted |
| T-66 | Formulation correction accepted and reply lost (the CPSR declaration was reset) | Original attempt |
| T-67 | Two parallel presses; the second looks up the key before the first is saved and builds changed content; the first is saved before the second lookup | Both show the original attempt; one attempt, at most one credit. Run with and without the WP2 check, and with and without a declaration |

### 13.6 Credit source

| ID | Test | Expected |
|---|---|---|
| T-70 | Monthly reviewed, period ends, purchased available | `CREDIT_SOURCE_CHANGED`; nothing reserved; accepted after a new review |
| T-71 | Purchased reviewed, monthly credit granted | The same |
| T-72 | Monthly reviewed, new period with monthly credit | Accepted |
| T-73 | Signup and monthly credits in both orders of expiry | Preview and reservation name the same source |
| T-74 | Last credit used by another PIF | `INSUFFICIENT_CREDITS` |
| T-75 | Declaration that leaves the charge, with a changed source | New review required |
| T-76 | `next_credit_source` against `hold_credit` for all combinations of sources, holds, restrictions and expiry | Always equal |

### 13.7 Lifecycle, accounting and boundaries

| ID | Test | Expected |
|---|---|---|
| T-80 | New request and new copy for an archived PIF and a deleted organisation | Refused; existing PDFs downloadable |
| T-81 | PIF archived after acceptance | Attempt finishes |
| T-82 | D37 switched off with queued, retrying and running jobs | **Unchanged** from today: they finish |
| T-83 | Refund and dispute while a credit is held | **Unchanged** from today |
| T-84 | Automatic retries, then success; then final failure | One credit used; then returned |
| T-85 | R-1 recovery with a held credit | PIF blocked until the sweep, then a new request works |
| T-86 | Violation found at commit | Worker reports a failure, never success; after the last try the credit is returned |
| T-87 | New copy during a version attempt | Both finish; no credit for the copy |
| T-88 | After every scenario above | Reconciled; `PL001` still stops on real drift |

### 13.8 Migration and rollback

| ID | Test | Expected |
|---|---|---|
| T-90 | Clean and populated consistent database | Applied; all existing rows keep their values except `updated_at` |
| T-91 | One database for each of DD-1 to DD-7 | Refused with its code and ids; nothing changed |
| T-92 | Error injected at four points | Complete undo; a second run works |
| T-93 | Another connection holds a lock, or a commit runs at the same moment | Refused after five seconds, or one side ended by deadlock detection; in both cases that side is undone completely |
| T-94 | Rollback without the setting, with an active attempt, with equal content twice | Refused each time |
| T-95 | Allowed rollback, compared with a fresh 3920 database, then 3930 again | Same definitions and permissions |
| T-96 | Old application code against 3930 | T-50 has at most one credit; no wrong success message |

### 13.9 PDF and browser

| ID | Test | Expected |
|---|---|---|
| T-100 | PDF of 1.1 after a failed 2.0 | Type "correction", its reason, history without 2.0 |
| T-101 | Copy of 1.0 after 2.0 was generated | History without 2.0 |
| T-102 | Browser: source named, wait message, retry after failure, correction after failure, changed source | Correct text, keyboard use and accessibility |

### 13.10 Regression and proof that the tests work

- All unit, database, migration and browser suites, including R-1, WP1 and WP2.
- **Existing tests whose expectation or fixture must change.** This list comes from reading; the first full run decides. Each change is listed and explained in the pull request, and no assertion about credits may become weaker:

| File | Test | Reason |
|---|---|---|
| `generation.test.ts` | Staff requeue re-reserves a credit | Decision 3 |
| `generation.test.ts` | Retry of the same content after a final failure | Outcome name |
| `generation.test.ts` | Free generations are rate limited | Must finish each version before the next |
| `recovery-isolation.test.ts` (R-1) | Two retries after recovery | Outcome name |
| `generation-retry.test.ts` (WP2) | P1, P5, P8, C1 and the "intervening version" case | Outcome name; C1 becomes free |
| `generation-retry.test.ts` (WP2) | P6 and P27 | An old token for existing content returns the PDF; the running version comes from `active_attempt` |
| `tests/e2e/generation-retry.spec.ts` (WP2) | The C1 case; the "being generated" text | C1 is free and no longer blocked; same change of source |
| Fixtures that insert attempts directly | Several | Need a PIF id |

- The additional tests of sections 19.5 and 20.7 belong to this matrix.
- **The WP2 charging check in tests.** The check stays on in the application. It has no switch, and none may be added. Tests replace it only with the existing double in `generation-retry.test.ts`.

| Suite | Check on | Check off |
|---|---|---|
| `generation-retry.test.ts`, complete | Yes | Yes, except the cases that test the check itself; each exception is listed |
| T-50 to T-52, T-60 to T-67 where they use the application | Yes (T-53) | Yes |
| Database suites that call the functions directly, including all of sections 13.1 to 13.4, 19.5 and 20.7 | Not involved: the check is above the database | The same run counts for both |
| All other unit, integration, migration and browser suites | Yes | No. A running application has no "off" |
- **Mutation tests.** Remove one safeguard at a time; at least one named test must fail:

| Removed | Must fail |
|---|---|
| Order of §4.2 | T-01 |
| Decision comparison for reuse | T-04, T-07 |
| Major-number condition | T-08 |
| PDF-exists step before the active-attempt step | T-13 |
| Active-attempt step | T-02, T-41 |
| Each of INV-1 to INV-8 | T-20 to T-30, one by one |
| Key lookup under the lock | T-42, T-150 |
| Each comparison under the lock: organisation, person, PIF, kind, fingerprint | T-150, one by one (section 20.7). T-63 and T-64 no longer reach it, because the early look-up answers them |
| Source comparison | T-70 |
| Checks moved back before the locks | T-44 |
| Each lifecycle check | T-80 |
| Rules-version check | T-15 |
| Held-credit check (step 13) | T-16 |
| Second key lookup in the application | T-67 |
| Document-problem rule on the page | T-14 |
| History filter in the PDF | T-100 |

---

## 14. Security and trust boundaries

| Actor | Can | Cannot |
|---|---|---|
| Customer in the browser | Send a form for their own PIF | Supply content, hashes, prices or balances; write any of these tables |
| Server with the service role | Call the approved functions; supply hashes and change items | Write the tables directly; break INV-1 to INV-8 |
| Staff | Requeue or cancel, with a reason and an audit row | Take a new credit for an old attempt (INV-6) |
| Database owner | Everything, including disabling triggers | |

**What the database cannot check.** Whether the hashes and the change list match the text. A person with the service key could present a different product as a "spelling correction" and get it free (Stage 1, X1). The rules exist once, in TypeScript. A second copy in SQL would drift, so this specification does not propose one. The service key and staff access remain the boundary (N10).

**Materiality rules.** Both hashes contain the rules version. A future version would make paid details look unpaid. To fail safely, §4.2 refuses a paid request in that case (`RULES_VERSION_CHANGED`), and the page does not offer it. Moving paid details to new rules needs its own approved change. Only one version exists today.

**Privacy.** Fingerprints and keys are hashes and random values. Errors, audit rows and migration messages contain codes and internal ids, never product data.

---

## 15. Independent review findings

### 15.1 First review

A fresh reviewer, without knowledge of how the design was made, checked revision 1 against the code. Verdict: **approve with conditions**. No Critical or High finding, no way found through the approved functions to a second credit for paid details, and no new deadlock.

| ID | Severity | Finding | Result in revision 2 |
|---|---|---|---|
| R-01 | Medium | The rules-version refusal had no place in the steps or tests | Added to §4.2, §6.2, §8.3 and T-15 |
| R-02 | Medium | A double press could show an error for an accepted request | Second key lookup, §9.1, T-67 |
| R-03 | Medium | Changed outcome of retries: affected tests not listed; a retry that cannot succeed could be offered | §8.3, §9, §13.10, T-14 |
| R-04 | Medium | Several tests would not notice a removed safeguard | T-08, T-22, T-24, T-28, T-30, T-42, T-46 and the mutation list corrected |
| R-05 | Medium | Requeue of failed free attempts described wrongly | §11, cases F1 to F3 |
| R-06 | Low | Existing PDF refused while another attempt runs | Steps 7 and 8 exchanged, T-13 |
| R-07 | Low | Source message after a waiting attempt fails | §4.5, §10, T-43 |
| R-08 | Low | Failed formulation corrections are never reused | Stated in §4.3, T-12 |
| R-09 | Low | Used credit could be changed later without a check | INV-7 widened, T-30b |
| R-10 | Low | INV-1 widens an existing way to stop the queue | **Open**: known limit, §16.3, T-33 |
| R-11 | Low | Migration lock mode, order and one missing data check | §12.1, DD-6 |
| R-12 | Low | Archive could race with a new copy | §6.1, §8.1, T-44 |
| R-13 | Low | Fingerprint left out the declaration | §9.1, T-63 |
| R-14 | Informational | Six clarifications | Added where they belong |

### 15.2 Check of the corrections

A second fresh reviewer checked revision 2 against the code. Verdict: **approve with conditions**. No Critical or High finding; again no way found to a second credit for paid details or a charge without confirmation. Most corrections were confirmed; seven points were incomplete or wrongly described.

| ID | Severity | Finding | Result in revision 3 |
|---|---|---|---|
| V-01 | Medium | The second key lookup ran only after a database refusal, not after one by the application | §9.1, T-67 |
| V-02 | Low | More existing tests need changes | §13.10, §9, step 7 |
| V-03 | Low | T-46 expected the wrong error | T-46 |
| V-04 | Low | Deleting a used credit is refused by a foreign key first | T-30b, T-30c |
| V-05 | Low | Requeue case C can be refused by two rules | §11 |
| V-06 | Low | No lock order suits all functions; the migration could meet a deadlock | §12.1, §12.5, T-93 |
| V-07 | Low | "Latest" failed version was ambiguous | §8.3, T-14 |
| V-08 | Informational | Four small inaccuracies | §5.1, §10, §12.2, §13.2 |

### 15.3 Status

- **Open after review:** R-10 only, plus the risks in section 16.
- The second reviewer then checked the changes of revision 3: V-01 to V-08 are resolved, with no new finding above informational. Its two small notes (§9.1, and tests T-20 and T-67) were added afterwards.
- Both reviews were done by reading. Nothing was run, so behaviour, timing and commit-time errors must be proven by the tests in section 13.

---

## 16. Remaining risks and owner decisions

### 16.1 To confirm with this specification

| # | Point | Recommendation |
|---|---|---|
| C-1 | Also refuse **new copies** for archived PIFs and deleted organisations? | Yes |
| C-2 | INV-6 makes the database refuse a requeue that needs a new credit, before the requeue migration exists | Yes: it is your decision 3 |
| C-3 | Same content with a different declaration during an attempt: wait instead of joining | Yes |

### 16.2 Q5 now has a wider effect

Q5 is the rare case, deferred in R-1, in which damaged job data ends a **free** job but leaves its attempt open for ever. Today that blocks one version. With INV-1 it would block the **whole PIF**, and no staff function can close it.

It needs damaged data and is very unlikely. This specification does not correct it, because you deferred it. **Recommendation (C-4):** authorise one narrow addition: under the locks, close an open free attempt whose queue job has already ended and which holds no credit. Without it, T-85 has a free twin that stays blocked.

### 16.3 Remaining risks

| Risk | Level |
|---|---|
| Refund or dispute while a credit is held returns a usable credit (Stage 1, 5a and 5b) | Release blocker, later migration |
| Accepted jobs continue after D37 is switched off | Release blocker, later migration |
| Requeue shows technical errors and can waste work | Release blocker, migration 3940 |
| Unlimited free retries; credit whose period ends during a failure (D30) | Owner decisions |
| A customer waits while any version of the PIF is being made | Accepted with decision 1 |
| Rollback is not possible after normal use | Accepted if you approve §12.6 |
| A coding error or the service key could add a second queue job for an ended generation. While another version of that PIF is active, claiming it fails and **stops the whole queue**. Possible today for the same version; INV-1 widens it to the PIF. Fix: one queue job per generation, in migration 3940 | Low likelihood, high effect; close before D37 |
| Trust in the service key | N10 |
| Revision 3 is built locally and tested, and its performance measurement is **FAIL**. The changes of sections 19 and 20 are not built, and their effect is not measured | Resolved only by implementation, tests and a new, separately approved measurement |

---

## 17. Implementation acceptance criteria

1. Every test in section 13 has run, with its result reported, and the mutation tests fail as listed.
2. T-50 to T-52 pass with the WP2 check disabled, and the suites of the table in section 13.10 pass with both settings.
3. All suites pass locally and in CI on the first attempt, or every rerun is explained.
4. No function listed in §8.5 differs from `main`, shown by a comparison of definitions.
5. No change to prices, credit rules, D37, `.claude/` or the R-1 specification.
6. Migration, refusal on bad data and guarded rollback are proven on disposable databases.
7. D-R3-4 is measured with a protocol frozen beforehand and approved by you: at most 5 ms and 25 % added at p95.
8. Documentation matches the code.
9. A fresh reviewer finds nothing Critical, High or Medium left open.
10. D37 stays off. Acceptance of 3930 does not close the other release blockers.

**Added in revisions 4 to 6, for the implementation and the independent review of the approved performance changes:**

11. **OPT-3:** every condition of section 19.2 is met, and T-110 to T-117 and T-150 pass.
12. **OPT-7a:** every condition of section 19.3 is met, every caller was reviewed again on the final code, and T-120 to T-129 pass.
13. A fresh independent reviewer has checked **all six** changes against sections 19.2, 19.3 and 20.2 to 20.5 **before** the implementation is accepted, using the checklists in sections 19.6 and 20.8.
14. The limits of point 7 are unchanged. All 49 rows of the original measurement pass in **one** new measurement that you approved separately. The original result stays FAIL and its evidence is unchanged.
15. **OPT-2:** every condition of section 20.2 is met, and T-130 to T-137 pass.
16. **OPT-1, limited:** only the changes O1-a to O1-c of section 20.3 were made, and T-140 to T-147 pass. **Zero differences count only if every control difference of T-147 was found.**
17. **OPT-4:** only the removals O4-1 to O4-3 of section 20.4 were made, and T-150 to T-155 pass.
18. **OPT-5, JSON part:** every condition of section 20.5 is met, and T-160 to T-165 pass. T-170 to T-175 pass for the changes together.
19. Exactly the seven functions of section 20.1 differ from the reference copy (T-173).
20. T-172 has run against a 3920 database that the rollback did not produce, and its result is part of the acceptance evidence.

---

## 18. Proposed implementation sequence

| Step | Content | Stop for you |
|---|---|---|
| 1 | Tests of section 13.1 to 13.3, shown failing on today's code | |
| 2 | Migration 3930 and guarded rollback; database, migration and mutation tests | |
| 3 | Application changes of section 9; page, PDF and browser tests | |
| 4 | Full regression, performance protocol, documentation | **Protocol approval** |
| 5 | Independent review, corrections, report | **Before commit and push** |
| 6 | Draft pull request and CI | **Before merge** |

**Exact scope of an implementation approval:** one migration (3930) with its rollback, the six changed and five new functions of section 8, the application files of section 9, tests and documentation. (Revision 4 adds `app.current_cpsr` as a seventh changed function. All changes of sections 19 and 20 need their own implementation approval, section 20.13.) Local databases and fake Stripe only.

**Outside it:** requeue, refunds and disputes, switch-off, the daily check, removal of the WP2 check, hosted migration and deployment.

---

## 19. Performance addendum: OPT-3 and OPT-7a

### 19.1 Approval and limits

| Point | Decision of 25 December 2026 |
|---|---|
| Specification change | Approved for **OPT-3** and **OPT-7a** only |
| Implementation | **Not authorised** |
| OPT-6 (part of the eligibility check before the lock) | **Rejected** |
| OPT-7b (kept plans in `app.entitled_subscription` and `app.refresh_allowance_cache`) | **Not authorised** |
| Eligibility | No part of it may move outside the credit lock |
| Charging rules, prices, retry rules, INV-1 to INV-8 | None may be weakened |
| Limits | Unchanged: at most 5 ms **and** at most 25 % added at p95 |
| Original performance result | Stays **FAIL** |

OPT-2, a limited OPT-1, OPT-4 and the JSON part of OPT-5 were approved later as specification changes (section 20). The names OPT-1 to OPT-7b come from the WP3 performance investigation and diagnosis. They are not register IDs.

Where this section and an earlier section differ, this section applies, but only to the two points below.

### 19.2 OPT-3: a known request key before the credit lock

**Text added to section 6.2, between step 1 and step 2:**

> **Step 1a.** Calculate the request fingerprint. Look up the request key **without a lock**.
>
> - **Key not found:** continue with step 2. This answer proves nothing, because another request may not be saved yet.
> - **Key found, but the attempt has no stored fingerprint** (rows older than 3930): **always** continue with step 2, whatever else differs. This rule comes before the next two. Step 3 decides, as before.
> - **Key found, but organisation, kind, person, PIF or fingerprint differ:** refuse, by the rules and codes of step 3.
> - **Key found and everything matches:** return the original result and stop. Nothing is locked or written.
>
> **Step 3 stays unchanged.** Every request that continues looks up the key again, in a new statement, after it holds the credit lock.

**Conditions**

| # | Condition |
|---|---|
| 1 | Step 1 comes first, unchanged: membership and role of the person, and D37 |
| 2 | Both look-ups compare the same details: organisation, kind, person, PIF and fingerprint |
| 3 | The order of refusals stays the same. A key of another organisation gives `FORBIDDEN`; any other difference gives `REQUEST_KEY_REUSED`. No id of another organisation is returned |
| 4 | The early look-up only reads. It never reserves, uses, refunds or releases a credit, updates an allowance, changes a limit count or writes an audit row |
| 5 | It takes no row lock. The lock order of section 6.1 stays the same |
| 6 | Only step 3 allows a request to continue towards a new or changed attempt |
| 7 | Steps 4 to 16 stay complete and in the same order, including the checks for deleted organisations, archived PIFs, documents and eligibility |

**Why this is safe**

- Only a saved attempt can be found without the lock. INV-6 prevents its organisation, PIF, version, kind, key and fingerprint from changing.
- **The person is not covered by INV-6** (`requested_by`). No function changes it. Only deleting the person's account empties it, and an empty value never matches, so the key is then refused. The implementation must confirm this again on the final code.
- Two presses at the same moment still meet at the credit lock. The second one finds the first in step 3.
- If the first request is undone, its key was never visible. The second is treated as new.

**Behaviour that stays the same**

- A repeated request for a PIF that was archived later, or for an organisation deleted later, still gets its first answer, because step 3 already comes before step 5. It creates and charges nothing. Every **new** request is still refused.
- While D37 is off, a repeated request is still refused. `generation_request_result` still works, because it only reads.

**Not changed by OPT-3:** `app.request_rerender_impl` (new copies; section 20.4 changes one argument of its last call), `generation_request_result` and the key look-ups of the application (section 9.1).

### 19.3 OPT-7a: kept plan for `app.current_cpsr`

**Text added to section 8.1:**

> `app.current_cpsr` keeps its query, word for word. It may be written in PL/pgSQL instead of SQL, so that PostgreSQL can keep the plan of the query for the rest of a database connection. Name, parameter, result type, `stable`, security definer, empty search path, owner and permissions stay the same.

**Conditions**

| # | Condition |
|---|---|
| 1 | The query and its rules do not change: the newest available CPSR of the PIF, not requested for deletion, and not replaced by an available CPSR. Same order for equal dates |
| 2 | The complete eligibility check, including this look-up, stays inside the credit lock |
| 3 | No forced plan setting, no new index, no stored result. **Only the plan is kept, never a document, a PIF or an answer** |
| 4 | With no current CPSR, every caller must behave as today. PL/pgSQL returns an empty row in a different way, so this must be tested, not assumed |
| 5 | The function stays closed to customers and to the service role |
| 6 | The start check of migration 3930 also covers `app.current_cpsr`. The rollback restores the old function word for word |

**Callers, reviewed by reading on 25 December 2026**

| Caller | Purpose | Who limits access | What it needs from the result |
|---|---|---|---|
| `app.generation_ineligibility` | May this PIF be generated? | `app.request_generation_impl`, which has checked the role and locked the PIF of that organisation | `id`, declaration |
| `app.refresh_cpsr_status` | CPSR status after a document change | The document functions and trigger that call it | `id`, declaration |
| `public.create_upload_intent` | Refuse a second CPSR without "Replace" | The function itself: role, and PIF of that organisation | Whether `id` is empty |
| `app.on_cpsr_declaration_reset` | Reset the declaration after a formulation correction | Trigger on the PIF row itself | `id`, declaration |

- All four use only fields of the result. None tests the whole row for "empty".
- A test helper (`tests/integration/db/helpers.ts`) also uses `id`. `lib/pif/documents.ts` repeats the rule in the application, but does not call the function.
- **Organisations stay separate as today.** The function receives a PIF id and never checked the organisation itself. Its callers do. A kept plan contains the shape of the query, not the values of an earlier call.
- This is a review by reading. The independent reviewer must repeat it on the final code.

### 19.4 Performance: what is measured, estimated and unverified

**A. The acceptance measurement (valid result: FAIL).** 43 of 49 rows passed, 6 failed. Protocol `docs/reviews/wp3-performance-protocol.md`; evidence `docs/reviews/evidence/wp3-perf/`. Neither is changed by this addendum.

| Row that failed | Before (p95) | After (p95) | Added | Must become faster by |
|---|---:|---:|---:|---:|
| 1. Preview, long history, one session | 2.99 ms | 4.00 ms | 33.8 % | 0.26 ms |
| 2. Preview, first version, eight sessions | 6.03 ms | 7.69 ms | 27.6 % | 0.16 ms |
| 3. Same key again, eight sessions | 4.46 ms | 5.77 ms | 29.4 % | 0.19 ms |
| 4. Preview, long history, eight sessions | 5.44 ms | 7.09 ms | 30.2 % | 0.28 ms |
| 5. Request, long history, eight sessions | 7.72 ms | 9.72 ms | 26.0 % | 0.08 ms |
| 6. One organisation, eight sessions | 30.48 ms | 37.57 ms | 7.09 ms | 2.09 ms |

**The rows that passed narrowly** are part of the same result:

| Row | Before (p95) | After (p95) | Added | Room left |
|---|---:|---:|---:|---:|
| Request, long history, one session | 4.56 ms | 5.68 ms | **24.6 %** | 0.02 ms |
| Stored PDF with one credit, eight sessions | 8.24 ms | 10.00 ms | **21.4 %** | 0.29 ms |

**The four rounds differ strongly.** The fourth round was materially slower. **The cause is unknown**; the diagnosis did not explain it.

| Row that failed | Round 1 | Round 2 | Round 3 | Round 4 |
|---|---:|---:|---:|---:|
| 1 | 19 % | 7 % | 11 % | **58 %** |
| 2 | 17 % | 23 % | 31 % | 31 % |
| 3 | 28 % | 29 % | 25 % | 41 % |
| 4 | 17 % | 46 % | 16 % | 31 % |
| 5 | −2 % | 73 % | 13 % | 40 % |
| 6 | 2.3 ms | 5.1 ms | 4.8 ms | **10.0 ms** |

These are details of the measurement. They do not replace the result over all rounds.

**B. Measured diagnostic timings.** They come from a separate local diagnosis. They explain the causes and are **not** acceptance results. "Inside" means measured inside the running request, one session.

| Measured | Result (typical time) |
|---|---:|
| Commit of a repeated key, one session, 3920 → 3930 | 0.10 → 0.31 ms |
| The same repeated request without waiting for the disk, 3920 → 3930 | 1.34 → 1.34 ms |
| `app.current_cpsr` inside a request, 3930: first version / long history | 0.28 / 0.31 ms |
| Of this, planning the query | 0.18 ms |
| Of this, running the query | 0.01 to 0.02 ms |
| `app.current_cpsr` inside a request, eight sessions | 0.34 to 0.37 ms. Planning was not recorded separately |
| `app.current_cpsr` called alone | 0.35 to 0.36 ms |
| Its bare query with a kept plan, called alone, without the function | 0.09 ms |
| Eligibility check inside the lock, eight sessions of one organisation | 0.62 ms |

**C. Estimated savings.** Nothing was built.

- **Basis, corrected in revision 6.** A kept plan avoids planning, so the lower value is the **planning time measured inside the request**. The upper value is the time inside the request less the bare query. It is too optimistic, because the new function still costs a function call. Both values are for one session. Under load all times are longer, and the saving there was not measured.
- Revisions 4 and 5 used the difference between the function called alone and its bare query. That was too high.

| Change | Estimate |
|---|---|
| OPT-3, repeated key | 0.2 to 0.4 ms (from the measured commit times) |
| OPT-7a, for each request | 0.18 to 0.21 ms |
| OPT-7a, row 6 (eight requests waiting for each other) | 1.4 to 1.7 ms |

**D. Unverified expectations.** With only OPT-3 and OPT-7a, rows 1, 2 and 4 would not improve, because a preview uses neither. Section 20.6 gives the expectations for all six changes. Only a new acceptance measurement can prove any of them.

**E. Two signup differences in the diagnosis.** At the end, the books check of the disposable 3930 copy listed two fictional organisations with a signup difference. The diagnosis had inserted two signup grants without their ledger entry. The test setup caused this, not migration 3930. The 3920 copy and all other organisations had no difference. This diagnosis finding does not change any reconciliation requirement of the acceptance measurement.

**F. Limits of kept plans**

- A plan is kept for one database connection. A **new** connection has none and plans the query again. The result is the same, only the saving is missing.
- By default, PostgreSQL plans the first five calls individually. It then decides whether to keep a general plan.
- PostgreSQL may also discard a plan, for example after a change to the table or new statistics.
- The saving was measured on a reused connection, for one PIF. New connections, PIFs with very many documents and hosted connection pools were not measured.
- **Connections are recycled.** The API layer (PostgREST) closes idle connections, by default after 30 seconds, and every connection after 30 minutes. With little traffic, many calls are therefore first calls and save nothing. This affects speed only, never a result. The hosted settings were not checked.
- The acceptance measurement also reuses its connections. It therefore does not show the time of the first calls.

**Source of B, C, E and F:** WP3 performance diagnosis, 25 December 2026, SHA-256 `21e22192eca340a3399b4225f61ae37ce2fd1dc46bf2d122ee0259b835539717`. The report and its evidence are kept outside this repository.

### 19.5 Additional tests

The rules at the start of section 13 apply.

**OPT-3**

| ID | Test | Expected |
|---|---|---|
| T-110 | Known, matching key while another connection holds the credit lock **for the whole test** | Original result while the lock is still held, so it came from the early look-up; nothing written; no lock on any row or balance |
| T-111 | Known key with another organisation, person, PIF, kind, content, declaration, source or confirmation, while the lock is held. Person, PIF and kind also with a constructed row whose stored fingerprint matches | Refused while the lock is still held, with the same code as today; no id returned |
| T-112 | Two parallel requests with one key; the second looks up the key before the first is saved. The test also reads the isolation level | One attempt, one credit; the second gets the original result in step 3. `READ COMMITTED` |
| T-113 | As T-112, but the first request is undone | The second is treated as new and passes every check |
| T-114 | Key of an attempt without a fingerprint, matching or with another organisation, person, PIF or kind, **while another connection holds the lock** | The request **waits**. After the lock is free, step 3 decides, as today |
| T-115 | Repeated key after the PIF was archived or the organisation was deleted; then a new key | First: original result, nothing created. Second: refused |
| T-116 | Balance, allowance, reservations, ledger, lots, limit counts, jobs and audit rows before and after a repeated key | Identical |
| T-117 | Known key by a person who lost the editor role; known key while D37 is off; both also with a key of another organisation | Refused by the role or D37 check, as today, before any look-up |

**OPT-7a.** T-120 to T-127 compare the old and the new function field by field, and run on a **fresh** connection (first call) and a **reused** one (at least ten calls).

| ID | Test | Expected |
|---|---|---|
| T-120 | No CPSR; one; several; equal upload dates; withheld; deletion requested; replaced; replacement not available; **a newer available document of another kind; a replacement whose own deletion was requested** | Same result, or empty in both |
| T-121 | Each of the four callers with and without a current CPSR | Same behaviour and codes |
| T-122 | PIFs of two organisations in turn on one connection | Each gets only its own CPSR |
| T-123 | On one connection: read, then replace, withhold or request deletion of the CPSR, then read again. Also inside one transaction, as in the document trigger | The new state is seen at once |
| T-124 | A request waits for the lock while its CPSR changes. (a) **Withheld**, and the CPSR is in the document list of the request. (b) **Replaced**, so the reviewed PIF is no longer eligible | (a) `INVALID_DOCUMENTS` from the document check in step 9. (b) `NOT_ELIGIBLE`. Nothing created. The order of refusals must **not** be changed to satisfy this test |
| T-125 | Direct call as customer, visitor and service role | Permission denied, as today |
| T-126 | New statistics and a harmless table change between two calls on one connection | Same result, no error |
| T-127 | Definition compared with 3920; then after the rollback | Only the language and what it requires differ. After the rollback: identical |
| T-128 | **Plan is kept.** Method P below, for `app.current_cpsr` | Planning stops after the selection period; the result stays current |
| T-129 | **Plan is suitable.** Method S below: a PIF with one document first, then on the same connection a PIF with at least 500 documents, among at least 20,000 documents spread over at least 2,000 other PIFs | The kept plan finds the documents through the PIF index (`pif_documents_record_idx`) and never reads the whole table; same result as the present function |

**Method P: is the plan really kept?** In a disposable database, PostgreSQL counts how often it plans and runs each statement (`pg_stat_statements` with planning and nested statements on).

1. Switch automatic statistics off for the tables used. Open a new connection and call the function 20 times, **each call as its own statement**. PostgreSQL plans the first five calls individually and may then keep a general plan.
2. Note both counts for the query **inside** the function. Call it 20 more times, in the same way.
3. **Expected:** 20 more runs, **no** more planning. The small function `app.now()` is counted separately and does not matter here.
4. Change the data during step 2 (T-123, T-132). The new result appears at once, still without planning.
5. A second new connection plans again. This is expected and recorded.
6. **Control:** the present SQL function must show 20 more plans (PostgreSQL 17, the version of the project; a later version may behave differently). Otherwise the method proves nothing.

If PostgreSQL keeps planning individually, the test fails. This is then reported to you; no setting is forced (section 19.3, condition 3).

**Method S: is the kept plan suitable?** Fill the tables, update the statistics, repeat method P until the plan is kept, then record the plan that is really used (`auto_explain` with nested statements). **There is no time limit in either method.** They check counts and the kind of access only.

**Additional mutation tests**

| Removed or changed | Must fail |
|---|---|
| Second look-up under the lock | T-42, T-112, T-150 |
| Early look-up takes a lock, or comes after the balance lock | T-110 |
| Early look-up before the role check or the D37 check | T-117 |
| Fingerprint comparison in the early look-up | T-111 |
| Person or PIF comparison in the early look-up, tested with a matching fingerprint | T-111 |
| Rule for attempts without a fingerprint | T-114 |
| Each condition of the CPSR query | T-120 |
| Eligibility moved before the lock | T-44, T-124 |

Existing tests that count the changed functions ("exactly six") must expect `app.current_cpsr` as the seventh.

### 19.6 Checklist for the independent review

The reviewer must be new to the work and answer each point from the final code, not from this document.

| # | Question |
|---|---|
| 1 | Is the early look-up read-only and without a row lock? |
| 2 | Does every request that continues repeat the look-up under the lock, in a new statement? |
| 3 | Do both look-ups compare the same details and refuse with the same codes? |
| 4 | Can anything change the identity or the person of a saved attempt? |
| 5 | Are the lock order and steps 2 to 16 unchanged? |
| 6 | Is the CPSR query the same, word for word? |
| 7 | Were all callers of `app.current_cpsr` found again and checked, also for an empty result? |
| 8 | Is the complete eligibility check still inside the credit lock? |
| 9 | Are permissions, search path and separation of organisations unchanged? |
| 10 | Were the tests run on fresh **and** reused connections? |
| 11 | Are OPT-6 and OPT-7b absent, and is there no other change that you did not approve? |
| 12 | Are both limits, all 49 rows and the original FAIL evidence unchanged? |

### 19.7 Open points of revision 4

| # | Point | State in revision 5 |
|---|---|---|
| 1 | OPT-2, OPT-1, OPT-4 and OPT-5 | Approved as specification changes, within the limits of section 20 |
| 2 | Where the changes are made | Decided: in the uncommitted migration 3930 itself (section 20.9) |
| 3 | Replacement performance protocol | **Open.** Needs separate approval before any measurement (section 20.13) |
| 4 | Implementation | **Open.** Not authorised (section 20.13) |

---

## 20. Performance addendum: OPT-2, limited OPT-1, OPT-4 and OPT-5 (JSON part)

### 20.1 Approval and limits

| Change | State |
|---|---|
| OPT-3 and OPT-7a (section 19) | Approved specification changes, kept as written |
| OPT-2, limited OPT-1, OPT-4, JSON part of OPT-5 | Approved specification changes, only within sections 20.2 to 20.5 |
| OPT-6 | **Rejected** |
| OPT-7b | **Not authorised** |
| Implementation and performance measurement | **Not authorised** |

**For every change in this section:**

- Prices, credit rules, retry rules, INV-1 to INV-8, all refusal codes and their order stay the same.
- The lock order of section 6.1 and the steps of section 6.2 stay the same.
- The complete eligibility check stays inside the credit lock.
- What is not listed as permitted is not permitted. If an implementation needs more, it stops and asks.

**Exactly these seven functions may differ from the present migration 3930:**

| Function | Change |
|---|---|
| `app.request_generation_impl` | OPT-3, O4-1, O4-2, argument for O4-3 |
| `app.request_rerender_impl` | Argument for O4-3 only |
| `app.start_generation_job` | O4-3: one added parameter |
| `app.classify_generation` | O1-a to O1-c |
| `app.next_credit_source` | OPT-2 |
| `app.check_generated_charge` | OPT-5 |
| `app.current_cpsr` | OPT-7a. The present 3930 does not contain it; the reference is migration 1100 |

- **Every other function stays identical** in definition, language, attributes, owner, security setting, search path and permissions. This includes **`app.preview_generation_impl`, `app.hold_credit`, `app.check_live_credit` and `app.generation_ineligibility`**.
- For the seven, too, owner, security setting, search path, volatility and permissions stay the same.
- This list compares with the **present 3930**. The "seven changed functions" of section 8.1 compare with **3920** and are a different list.

**"Present function"** below means the function in the local migration 3930 that follows revision 3 (SHA-256 of the file: `764940fc0f77162b455abe1077973900b194cf2637cbea1e8e0e0ef492396478`).

### 20.2 OPT-2: kept plan for `app.next_credit_source`

**Text added to section 8.2:**

> `app.next_credit_source` keeps its query, word for word. It may be written in PL/pgSQL instead of SQL, so that PostgreSQL can keep the plan of the query for the rest of a database connection. Name, parameter, result type, `stable`, security definer, empty search path, owner and permissions stay the same.

| # | Condition |
|---|---|
| 1 | The query, the order of the kinds of credit and the results do not change |
| 2 | **No shortcut:** the preview always calls the function, also when only purchased credits seem to be available |
| 3 | `app.hold_credit` stays unchanged and alone decides which credit is reserved. The preview only names it |
| 4 | `CREDIT_SOURCE_CHANGED`, `INSUFFICIENT_CREDITS` and `CONFIRMATION_REQUIRED` stay as in sections 4.5 and 6.2 |
| 5 | The preview still updates the allowance first, then decides, then asks for the kind of credit |
| 6 | No forced plan setting and no stored result. Only the plan is kept, never a balance or an answer |

**Only caller:** `app.preview_generation_impl`, checked by reading. It stays unchanged. The limits of kept plans in section 19.4 F apply here too.

### 20.3 OPT-1: fewer reads for the decision, limited

**Only these three changes in `app.classify_generation` are permitted:**

| ID | Change | Why the result is the same |
|---|---|---|
| **O1-a** | If the PIF has **no generated version**, skip three reads: generated version with the same content, paid details, and rules versions of paid details | The first read has just shown that there is none. All three look only at generated versions of the same PIF. Their results are: none, no, and an empty list |
| **O1-b** | Search for the last failed version **before** the search for a reusable version, but **after** the active attempt was read and the check for a stranded attempt has run. Skip the search for a reusable version only if that search found nothing **and** there is no active attempt | The failed-version search leaves out only the version of the active attempt. Without an active attempt it covers every version with this content that was never generated. If it finds none, there is nothing to reuse or join |
| **O1-c** | On a PIF with generated versions, the reads for paid details and rules versions may be combined into one statement | Same table, PIF and charge types. **Optional:** leave it out if the combined read is not faster on a long history, and record that |

**Details that must be written this way**

- Under O1-a, the list of rules versions is an empty JSON list `[]`, never a JSON null and never missing.
- For identical content, the search for a reusable version is skipped today. This stays, independent of O1-b.
- An active attempt that turned out to be stranded no longer counts as active, but its version then counts as failed. The search therefore runs.

**Trap in O1-b.** With an active attempt, the search for a reusable version must always run. The only version with this content can be the active one, which the failed-version search leaves out. Skipping it there would refuse a request that must join.

**Why combining is safe.** The function is `stable`. All its statements already see the same state of the database.

**Must stay exactly the same**

- The order: PDF exists, details paid for, correction, credit. The outcomes and the rules for a valid declaration.
- Every condition and the order of both searches, including the major-number rule for reuse.
- The active attempt, joining, and the stranded free attempt (C-4). After a stranded attempt is found, it no longer counts as active, also for O1-b.
- **Every returned field**, its name, its type and whether it is empty or missing. `paid_rules_versions` is still returned for every outcome, because the page needs it. So it may be skipped only under O1-a.
- The token: same parts in the same order.

### 20.4 OPT-4: less repeated work inside the lock

**Only these three removals are permitted:**

| ID | Removed from inside the lock | Equivalent protection |
|---|---|---|
| **O4-1** | Calculating the request fingerprint a second time in step 3. The value of step 1a is used | It depends only on the submitted values, which cannot change during the call. Step 3 still looks up the key again and compares this value |
| **O4-2** | The read for a held credit (step 13), **only** when this call has just created the version row | The version id is random and was created in this transaction, so no other transaction can see it. The foreign key requires the version before a credit, and nothing in this function reserves one before step 14. INV-5 refuses a second one. **For a reused version the check stays** |
| **O4-3** | Reading the PIF of the version in `app.start_generation_job`. The caller passes the PIF it has locked | INV-2: the foreign key refuses an attempt whose PIF is not that of its version. The column is required |

For O4-3, a request passes the PIF of step 4, and a new copy passes the PIF row that it has locked. A PIF id from anywhere else is not permitted. The old parameter list is removed, not left beside the new one, and the rollback removes the new one.

**Not permitted.** These look repeated, but each has its own purpose:

| Kept | Reason |
|---|---|
| Key look-up in step 3 | Two presses at the same moment |
| Locks on balance, PIF, version, attempt and job | Lock order and concurrency |
| Role check in both request functions | Protects each function on its own |
| Deleted organisation, archived PIF, documents, eligibility | They must see the state under the lock |
| Second decision after a stranded attempt | The first one was made before that attempt was locked |
| Token, rules version, confirmation, comparison of the credit source | Charge only what the customer confirmed |
| Allowance update before the credit is reserved | A new monthly credit must be seen |

### 20.5 OPT-5: no JSON conversion of the whole version

**Only the way in which `app.check_generated_charge` finds the version id may change:**

> For `pif_versions` the function uses `new.id`. For `credit_reservations` it uses `old.pif_version_id`. It no longer converts the row to JSON.

| # | Condition |
|---|---|
| 1 | Both tables share this function. The two cases must be **separate branches with separate statements**. One expression with both fields fails, because each table has only one of them. **Warning:** both tables have a column `id`. Using it for the credit gives no error, but finds no version and silently switches INV-7 off. T-161 and T-30b find this |
| 2 | For a deleted credit there is no new row. The branch uses only the old one |
| 3 | The triggers, their conditions and their moment (end of the transaction) stay the same |
| 4 | The function still reads the **current** version and counts the used credits. Same condition, same `CHARGE_INVARIANT` message |
| 5 | `app.check_live_credit` (INV-8) stays completely unchanged, with all its reads |

### 20.6 Performance: measured, estimated and unverified

**A. Acceptance result: FAIL.** 43 of 49 rows passed, 6 failed (section 19.4 A). Nothing in this section changes that. The acceptance limits are 5 ms **and** 25 % added at p95, for all 49 rows.

**B. Measured diagnostic timings.** Typical times from the local diagnosis, not acceptance results. Same source as section 19.4. "Inside" means measured inside the running request, one session.

| Measured | Result |
|---|---:|
| Added to a preview by 3930, one session | 0.43 to 0.46 ms |
| `app.next_credit_source` inside a preview, purchased credits: first version / long history | 0.31 / 0.30 ms |
| Of this, planning the query | 0.19 ms |
| Of this, running the query | 0.02 ms |
| `app.next_credit_source` inside a preview, eight sessions | 0.43 to 0.55 ms. Planning was not recorded separately |
| Its bare query with a kept plan, called alone, without the function: purchased / monthly | 0.05 / 0.13 to 0.15 ms |
| Decision function, PIF **without** a generated version, 3920 → 3930 | 0.05 → 0.15 ms |
| Decision function, PIF with **one** generated version, 3920 → 3930 | 0.08 → 0.18 ms |
| Decision function, 20 generated versions, 3920 → 3930 | 0.10 → 0.21 ms |
| One read inside the decision function | 0.002 to 0.011 ms, plus the fixed cost of a statement |
| JSON conversion of one version: 14 KB / 43 KB / 132 KB | 0.05 / 0.11 / 0.25 ms |
| Reading the id directly, any size | 0.01 ms |
| The three reads of INV-8, compared with one read | 0.010 and 0.008 ms |

Revision 5 named the line "one generated version" wrongly "first version".

**C. Estimated savings.** Nothing was built.

| Change | Estimate | Basis |
|---|---|---|
| OPT-2, for each preview | 0.19 to 0.26 ms | **Calculated.** Lower value: planning measured inside the preview. Upper value: too optimistic by the cost of the function call (section 19.4 C). Revision 5 said 0.28 to 0.33 ms, which was too high |
| OPT-7a, for each request | 0.18 to 0.21 ms | **Calculated,** the same way. Revision 5 said about 0.26 ms |
| OPT-3, for each repeated key | 0.2 to 0.4 ms | **Calculated** from measured commit times |
| OPT-5, for each stored PDF: very small / 14 KB / 43 KB / 132 KB | 0.01 / 0.04 / 0.10 / 0.24 ms | **Calculated:** conversion less direct reading |
| OPT-1 limited, PIF without a generated version | 0.04 to 0.06 ms | **Engineering judgement:** three statements fewer |
| OPT-1 limited, long history | 0.02 to 0.05 ms | **Engineering judgement:** one or two statements fewer |
| OPT-4, for each request, inside the lock | 0.01 to 0.03 ms | **Engineering judgement:** two or three small steps fewer |

**D. Unverified expectations with all six changes**

| Row | Must become faster by | Estimate | Expectation |
|---|---:|---:|---|
| 1. Preview, long history, one session | 0.26 ms | 0.21 to 0.30 ms | **Uncertain** |
| 2. Preview, first version, eight sessions | 0.16 ms | 0.23 to 0.32 ms | Estimate above the need. Not proven |
| 3. Same key again, eight sessions | 0.19 ms | 0.2 to 0.4 ms | Estimate above the need, with almost no room at the low end. Not proven |
| 4. Preview, long history, eight sessions | 0.28 ms | 0.21 to 0.30 ms | **Uncertain** |
| 5. Request, long history, eight sessions | 0.08 ms | 0.21 to 0.29 ms | Estimate above the need. Not proven |
| 6. One organisation, eight sessions | 2.09 ms | 1.8 to 2.4 ms | **Uncertain** |

- **How row 6 was calculated again:** OPT-7a 0.18 to 0.21, OPT-1 0.04 to 0.06 and OPT-4 0.01 to 0.03 ms for each request, multiplied by eight waiting requests. Under load the functions take longer, so the saving can be larger too. This was not measured.
- **No change is claimed to make any row pass.** The estimates are typical times. The limits apply to the slowest 5 %, and the four rounds differed more than the room that is left.
- **The slow fourth round is unexplained** (section 19.4 A). If it happens again, rows can fail for a reason that none of the six changes touches.
- **OPT-7a speeds up a query that is older than 3930.** It partly offsets the cost that 3930 added; it does not remove it. This matters when a later PASS is judged.
- **The two rows that passed narrowly stay a risk.** "Request, long history, one session" (24.6 %) should gain from OPT-7a, by estimate. "Stored PDF with one credit, eight sessions" (21.4 %) gains **almost nothing** from the six changes: about 0.01 ms through OPT-5, because its version texts are very small.
- **Only a new acceptance measurement, approved separately, can prove a PASS.** All 49 rows and both limits stay as they are.

### 20.7 Additional tests

The rules at the start of section 13 apply. "Fresh" is the first call on a new connection, "reused" at least the tenth.

**Comparison method (used by T-130, T-140, T-141, T-146, T-147, T-161, T-163 and T-173)**

1. **Reference.** Calculate the SHA-256 of the reference files and compare it with section 20.9 before each run. A difference stops the run.
2. **One database where possible.** For `app.classify_generation` and `app.next_credit_source`, take the present definition from the reference file, change **only its name**, and install it beside the new one in a disposable database. The stored text of both reference functions must equal that in the file.
3. **Two databases for trigger functions.** One is built with the reference 3930, one with the changed 3930. The same actions run in both, and results, codes and stored rows are compared, without random ids and times.
4. **One statement.** Both decision functions are called in the **same** SQL statement with the same arguments, so they see the same state. The comparison uses the function itself, not the preview, because the preview removes fields.
5. **Complete result.** The two `jsonb` results must be equal as values **and** as text. This covers every field and nested value, data types, "missing" against null, the order in lists, and the token. The 12 fields are also listed one by one in the report, so that a new or lost field is seen.
6. **Several questions for each state.** Each state is asked with every content, every set of details and every change list of the test, not only with the last one.
7. **Proof that the comparison works:** T-147. **Zero differences alone are not a pass.**

**OPT-2**

| ID | Test | Expected |
|---|---|---|
| T-130 | Present and new function for monthly, signup, purchased and no credit; mixtures; held, restricted, blocked by a dispute, ended and future periods; equal expiry dates; fresh and reused; by the comparison method | Always equal |
| T-131 | T-73 and T-76 again on a reused connection: preview against the credit that `app.hold_credit` takes | Always equal |
| T-132 | On one connection: read, then use, grant, expire or refund the credit, then read again | The new state is seen at once |
| T-133 | Two organisations in turn on one connection | Each gets only its own kind of credit |
| T-134 | T-70, T-71 and T-74 on a reused connection; only purchased credits, and a monthly credit granted between review and confirmation | Same refusals; nothing reserved |
| T-135 | **No shortcut.** In a disposable database, `app.next_credit_source` is replaced by a control function that always answers `signup`. Then a preview for an organisation with only purchased credits, one with a monthly credit and one with none | All three previews name `signup`. A preview with a shortcut would name another kind. The confirmation is then still refused with `CREDIT_SOURCE_CHANGED` or `INSUFFICIENT_CREDITS`, because `app.hold_credit` decides |
| T-136 | **Plan is kept.** Method P of section 19.5, for purchased, monthly, signup and no credit | Planning stops after the selection period; the result stays current |
| T-137 | **Plan is suitable.** Method S: an organisation with one allowance first, then on the same connection one with at least 300 past allowances and one current one, among at least 20,000 allowances spread over at least 2,000 other organisations. Each has a balance and a signup grant, so that all three tables are large enough for an index | The kept plan reaches allowances, signup grant and balance through an index on the organisation and never reads the whole allowance table; same result as the present function |

**OPT-1, limited**

| ID | Test | Expected |
|---|---|---|
| T-140 | **Field-by-field comparison** of the present and the new function, by the comparison method, in every scenario of T-01 to T-16, T-41, T-63, T-80 to T-87, T-146 and the C-3 and C-4 tests, before and after each step | Zero differences, and T-147 passed |
| T-141 | The same comparison on at least 2,000 generated histories with a fixed seed (construction and minimum counts below) | Zero differences, every minimum count reached, and T-147 passed |
| T-142 | O1-b: only version with this content is the active one; the same with a second failed version | Joined in both cases |
| T-143 | O1-b: stranded free attempt with the same content | Not joined; closed as in C-4 |
| T-144 | O1-a: only failed versions; then the first PDF; same content again | `credit`, then `identical` |
| T-145 | O1-a: failed versions under other rules only; then a generated one under other rules | Empty list; then `RULES_VERSION_CHANGED` |
| T-146 | A failed 1.1, then a generated 1.2, then the text of 1.1 again (the existing test "a failed 1.1 is not completed after 1.2") | A new free 1.3 with base 1.2; the failed 1.1 stays history. Same answer from both functions |
| T-147 | **Control.** The reference function in the disposable database is changed on purpose, one change at a time (list below). The reference **file** is never changed | The comparison reports **each** change. If one is missed, T-140 and T-141 do not count |

**How the 2,000 histories are built (T-141)**

- **Steps:** each history has 3 to 25 steps, chosen with the fixed seed, on one PIF with three contents, two sets of details and several change lists. At least 20 histories have 100 to 200 versions.
- **With the real functions:** request, finished PDF, final failure, automatic retry, recovery, sweep, declared and spelling correction, a request with another declaration, other rules version, new copy, archive. All constraints and triggers stay on. The invariants INV-1 to INV-8 are checked after each history.
- **Built directly by the database owner, with all constraints and triggers on**, because the functions do not produce these states:
  - a stranded free attempt, by ending its queue job as in the C-4 tests;
  - a failed version whose credit is still held, as in T-16;
  - an attempt without a fingerprint, as before 3930;
  - the long histories, if the real functions are too slow.
- **A state that a constraint refuses is not a valid history.** It is left out and never forced by switching a protection off.

**Minimum counts.** The report shows each count. A count below its minimum fails the test.

| What | Minimum |
|---|---:|
| Each outcome: `identical`, `free_minor_revision`, `free_correction`, `credit` | 100 each |
| Failed version with this content: **no**, with: no attempt; matching active attempt; active attempt with the same content and another decision; active attempt with other content; stranded attempt with other content | 25 each |
| Failed version with this content: **yes**, with the same five states, and with a stranded attempt of the same content | 25 each |
| Failed version is reused | 100 |
| Reuse refused: older major number; different base version; different change list or reason; different kind of charge | 25 each |
| O1-a used / not used; O1-b search skipped / kept because of a failed version / kept only because of an active attempt | 100 each |
| Rules versions: none; the current one; another one; both | 25 each |

"No failed version" with a stranded attempt of the **same** content cannot exist, because its version then counts as failed. Its count must be zero.

**Control differences (T-147).** Each must be reported:

1. Another outcome in one case.
2. One field missing instead of null.
3. A number as text in a nested field (at least one change list of the test contains a constructed item with a number, because real items have none), and `null` instead of `[]` for the rules versions.
4. One part of the token left out.
5. O1-b added to the reference copy **without** its condition on the active attempt.
6. The major-number rule removed.
7. The comparison of the base version removed.
8. The stranded attempt still counted as active.

**OPT-4**

| ID | Test | Expected |
|---|---|---|
| T-150 | **The comparison under the lock, on its own.** Procedure and cases below | Each case is decided in step 3, with the stated code; no id in any refusal; nothing created or charged |
| T-151 | O4-2: T-16 again for a **reused** version | `CREDIT_SETTLING`, not the technical error of INV-5 |
| T-152 | O4-2, as database owner: a second held or used credit for a new version, also by two parallel connections; a credit for a version id that does not exist; a credit from a second connection for a version that is **not saved yet** | Refused by INV-5; refused by the foreign key in the last two cases |
| T-153 | O4-3, as database owner: `app.start_generation_job` with the PIF of another version, of another organisation, and without a PIF | Refused by INV-2, INV-2 and the required column |
| T-154 | T-40 to T-45 completely, with new versions, reused versions and new copies | Same results; no deadlock; reconciled |
| T-155 | Old parameter list of `app.start_generation_job` after the migration; permissions of the new one | Does not exist; closed to customers and service role |

**T-150, procedure.** It must prove that the answer comes from step 3 and not from the early look-up.

1. Connection L starts a transaction and locks the balance of organisation A.
2. Connection R sends its request for organisation A with a new key K.
3. The test waits until PostgreSQL reports that **R is blocked by L** (`pg_blocking_pids`), not for a fixed time. The balance lock is the first lock of the function, and the early look-up stands before it. R has therefore finished the early look-up and found nothing.
4. The test confirms that K is still not saved. Only then is the attempt with key K saved: by L itself for organisation A, or by a third connection for organisation B, which has another balance.
5. L ends its transaction. R continues with step 3.
6. The answer of R is compared. Attempts, versions, reservations, ledger, limits, jobs and audit rows are compared with the state directly **after** the attempt with key K was saved.

A static check also confirms the order in the function: role and D37, early look-up, balance lock, second look-up. T-110 and T-111 show the opposite: an answer **while** the lock is still held comes from the early look-up.

| Case | Saved attempt with key K | Answer of R | Which comparison this isolates |
|---|---|---|---|
| a | Everything matches | Original result, `duplicate` | The look-up itself |
| b | Organisation B, saved by the third connection | `FORBIDDEN` | Organisation. Without it, the code would be `REQUEST_KEY_REUSED` |
| c | Another person, **no fingerprint** | `REQUEST_KEY_REUSED` | Person |
| d | Another PIF, **no fingerprint** | `REQUEST_KEY_REUSED` | PIF |
| e | A new copy (other kind) of the same PIF by the same person, **no fingerprint** | `REQUEST_KEY_REUSED` | Kind |
| f | Same organisation, person, PIF and kind; other content, declaration, source or confirmation | `REQUEST_KEY_REUSED` | Fingerprint |
| g | Everything matches, no fingerprint | Original result, as today | Rule for older rows |

**Why c, d and e need a row without a fingerprint.** The fingerprint already contains organisation, person, PIF and kind. With a fingerprint, removing one of these comparisons would change nothing visible, and the mutation would survive. The rows are built by the database owner as attempts that ended before 3930, with all constraints on.

**OPT-5, JSON part**

| ID | Test | Expected |
|---|---|---|
| T-160 | INV-7 with small (0.3 KB), ordinary (14 KB) and large (at least 130 KB) version records, correct and violated | Same acceptance and same refusal for each size |
| T-161 | Insert as generated; update to generated; update of another field; used credit returned; used credit deleted (constructed as in T-30c) | Same behaviour as the present function in each case |
| T-162 | A violation that is corrected before the end of the transaction; one that is undone to a savepoint; one that stays | Accepted; accepted; everything undone |
| T-163 | T-27 to T-30c with both functions | Same refusals |
| T-164 | Definition of `app.check_live_credit` and of all three end-of-transaction triggers | Identical to the present ones |
| T-165 | INV-8, as database owner: a credit whose only attempt belongs to **another version** of the same PIF and organisation | Refused by INV-8 with `CHARGE_INVARIANT` |

**All changes together**

| ID | Test | Expected |
|---|---|---|
| T-170 | All tests of sections 13, 19.5 and 20.7, on the final code, with the WP2 check as in the table of section 13.10 | Passed |
| T-171 | T-90 to T-96 again with the changed migration and rollback, including errors injected after each changed function | As in section 13.8 |
| T-172 | Rollback, compared with a 3920 database that was built **only from the migration files up to 3920** and never had 3930 or its rollback; then 3930 again. Functions with all attributes, permissions, triggers, constraints and indexes | Identical; `app.next_credit_source` is gone; `app.current_cpsr` and the old `app.start_generation_job` are restored word for word. **Required acceptance evidence.** T-95 does not replace it, because its 3920 state comes from the rollback itself |
| T-173 | List of **all** functions in `app` and `public` compared with the present 3930: parameters, result, text, language, volatility, strictness, security setting, search path and other settings, cost, parallel and leakproof attributes, owner and permissions. Also all triggers, constraints and indexes | **Exactly the seven functions of section 20.1 differ**, each only as stated there. All others are identical, explicitly checked by name: `app.preview_generation_impl`, `app.hold_credit`, `app.check_live_credit`, `app.generation_ineligibility`. An eighth difference fails, and so does a missing one. Functions are matched by schema and name, so the new parameter list of `app.start_generation_job` counts as one difference |
| T-174 | Static check of the reference copy: both files exist, their SHA-256 equals section 20.9 and `SHA256SUMS`, and neither stands in the folders for migrations or rollbacks | Passed in every run |
| T-175 | T-173 with one control change: a different search path, then a removed permission, for a function outside the list | Both are reported |

**Additional mutation tests.** Each change must make at least one named test fail:

| Change | Must fail |
|---|---|
| Different order or a missing kind in `next_credit_source` | T-130 |
| Purchased credit answered in the preview without calling the function | T-135, T-173 |
| O1-a also applied to a PIF with generated versions | T-140, T-144 |
| O1-b without its condition on the active attempt | T-142 |
| O1-b skips the search although a failed version exists | T-05, T-140 |
| O1-b placed before the check for a stranded attempt | T-140, T-143 |
| `paid_rules_versions` left out for free outcomes, or null instead of `[]` | T-140 |
| Major-number rule removed | T-08, T-140 |
| Base comparison removed | T-146, T-140 |
| Step 13 skipped for reused versions too | T-151 |
| Look-up in step 3 removed | T-42, T-150 a |
| Organisation comparison in step 3 removed | T-150 b |
| Person comparison in step 3 removed | T-150 c |
| PIF comparison in step 3 removed | T-150 d |
| Kind comparison in step 3 removed | T-150 e |
| Fingerprint comparison in step 3 removed | T-150 f, T-42 |
| Rule for rows without a fingerprint in step 3 replaced by a refusal (`is distinct from` instead of the comparison with `coalesce`) | T-150 g |
| Wrong PIF passed for a request or for a new copy | T-154, T-153 |
| A kept-plan function written so that it plans on every call | T-128, T-136 |
| INV-2 or INV-5 removed | T-153; T-152 |
| Wrong field (also `id` of the credit), or only one branch, in the INV-7 check | T-161, T-30b |
| INV-7 check made immediate | T-162 |
| INV-8: a used credit needs a generated version | T-29 |
| INV-8: the version must be a paid one; an attempt must exist | T-30 |
| INV-8: the attempt must belong to the same version | T-165 |

**Not testable alone:** the organisation condition of INV-8. The foreign key from the credit to the version already guarantees it (T-30a). It stays as a second protection and is not listed as a mutation.

Existing tests that must change with the implementation:

- "exactly six" changed functions becomes seven, and the count of fixed search paths follows;
- the static rollback test must also read migration 1100 for `app.current_cpsr`, and must **fail** when it finds no original for a function. Today it skips such a function silently;
- the direct call of `app.start_generation_job` in T-31 gets the new parameter.

No assertion about credits may become weaker.

### 20.8 Independent review checklist, continued from section 19.6

| # | Question |
|---|---|
| 13 | **OPT-2:** is the query of `app.next_credit_source` the same, word for word, and is there no shortcut? |
| 14 | Does `app.hold_credit` still decide alone, and is it unchanged? |
| 15 | **OPT-1:** were only O1-a to O1-c changed, and is the order of decisions the same? |
| 16 | Is the reuse search skipped only without a failed version **and** without an active attempt? |
| 17 | Did the comparison reach every minimum count, with zero differences in every field and the token, **and were all control differences found**? |
| 18 | **OPT-4:** were only O4-1 to O4-3 removed? Is each named protection really present in the final database? |
| 19 | Does the check for a held credit still run for every reused version? |
| 20 | Does every caller pass the PIF that it has locked? |
| 21 | **OPT-5:** are there two separate branches, and is the deleted credit covered? |
| 22 | Are `app.check_live_credit` and all trigger conditions unchanged? |
| 23 | Do the migration and the rollback together restore 3920 exactly? |
| 24 | Do the documents keep measured, estimated and unverified figures apart, and is the original result still FAIL? |
| 25 | Do exactly the seven functions of section 20.1 differ, and did the control changes of T-175 fail? |
| 26 | Does each comparison in step 3 have its own failing mutation, with proof that the request was already waiting? |
| 27 | Do T-128 and T-136 show that planning really stops, and do the controls show planning on every call? |
| 28 | Did T-172 use a 3920 database that the rollback did not produce? |
| 29 | Were the reference checksums verified before each comparison, and are the three evidence files unchanged? |

### 20.9 Migration 3930

**Decision of 25 December 2026.** A later implementation changes the existing, uncommitted migration 3930 and its rollback directly. No additional migration is made. The migration is **not changed now**.

- This is possible because 3930 is not committed and was applied only to local databases. Before the work starts, this must be checked again.
- A local database that already has the present 3930 must be rebuilt.
- The start check of the migration also covers `app.current_cpsr` (section 19.3).
- **Reference copy, before the first change.** It has **not** been created yet.

| Requirement | Value |
|---|---|
| Folder | `docs/reviews/evidence/wp3-reference/`. Not in `wp3-perf/`, which stays closed |
| Migration | `20261225003930_generation_charging.sql.txt`, SHA-256 `764940fc0f77162b455abe1077973900b194cf2637cbea1e8e0e0ef492396478` |
| Rollback | `20261225003930_generation_charging.down.sql.txt`, SHA-256 `f3df1e338e48f0c1ac73aaa665449070fe2683a3fbb9b82f48ea66ce8ce510f5` |
| Checksums | `SHA256SUMS` in the same folder, with the same values |
| Protection | T-174 checks them in every run; each comparison checks them before use. The ending `.sql.txt` and the folder keep every tool from running them as a migration |

- **Before the first change,** someone with access must confirm that 3930 is on **no hosted database**. If it is, the work stops, and a new migration is needed instead.
- Afterwards the frozen file list of the present performance protocol no longer matches. This is intended: that protocol can then no longer be run. The protocol and its evidence stay unchanged.

### 20.10 Frozen evidence and formatting

The three evidence files of the FAIL must stay byte for byte as they are:

| File in `docs/reviews/evidence/wp3-perf/` | SHA-256 |
|---|---|
| `raw.json` | `130bfb3fc9acbcaa02059aa5b46d550876604e4db405458b3ca37b2f61c0f3d3` |
| `result.json` | `aafe577fec23c8da914ec092d30ab517f307d80565b3ce48ad021a425769f883` |
| `started.json` | `bbfb0d848c6fe04203c2ad441741521d4c2144ba35b7b49e18c4605cc8479d6f` |

**The format check in CI refuses all three today** (`npm run format`, confirmed). They must **never** be reformatted. Before any commit that contains them, these lines must be added to `.prettierignore`, as was done for N10-1:

```
# WP3 frozen performance evidence (result FAIL): hash-pinned, must stay byte-identical and is not reformatted.
docs/reviews/evidence/wp3-perf/raw.json
docs/reviews/evidence/wp3-perf/result.json
docs/reviews/evidence/wp3-perf/started.json
```

**Not done now.** It needs its own authorisation. After the change, the three checksums are checked again.

### 20.11 Supplementary performance cases

Two cases for the replacement protocol. They stand **beside** the 49 rows, are reported in a table of their own, and never count towards "49 of 49". The 49 rows and both limits do not change.

| ID | Case | Customer behaviour | Technical risk |
|---|---|---|---|
| SP-1 | Preview by an organisation with a **monthly** credit, one and eight sessions | A subscriber opens step 7. The 49 rows preview with purchased credits | The monthly query does more work, also with a kept plan, and the allowance is updated first |
| SP-2 | **Stored PDF** with version texts of about 14 KB and about 130 KB, one and eight sessions | A customer generates a PIF with many ingredients and documents | The INV-7 check grows with the text. The 49 rows use about 0.3 KB |

**No limit applies to SP-1 and SP-2.** If they are to have one, you must approve it **before** the measurement. Without that, they are information only.

### 20.12 Short local diagnosis before the new protocol

A separate stage, **not authorised by this document**. It comes after the implementation and the full regression, and before the replacement protocol is frozen.

| It must | Purpose |
|---|---|
| Confirm that kept plans exist, on connections as the measurement uses them | T-128 and T-136 prove it for single functions only |
| Time the real, final functions inside the running request | Replaces the estimates of section 20.6 |
| Examine rows 1, 4 and 6 | Uncertain by estimate |
| Examine the two rows that passed narrowly (24.6 % and 21.4 %) | They can fail next time |
| Look for the cause of the slow fourth round | Unexplained until now |
| Say whether a new acceptance run is technically justified | You decide about it |

**It never replaces the acceptance measurement,** and its figures are never reported as PASS or FAIL.

### 20.13 Decisions still open

| # | Decision | Recommendation |
|---|---|---|
| 1 | Implementation of the six changes, including the reference copy as its first step | **Approved and done locally** (section 22). Committed as `feb89f1aac14d142c95c38795b6803d2a27088c6` and pushed to `work/wp3-charging-safeguards` (corrected on 29 December 2026); no pull request, not merged, not deployed, no hosted migration applied or verified. The first performance result stays FAIL; the replacement protocol is a draft and was not run. The WP2 check stays on and D37 stays off |
| 2 | Confirmation that 3930 is on no hosted database | **Open.** The check of 27 December 2026 found no hosted database of this project (report, section 11.1); accounts that are not connected were not visible |
| 3 | Change of `.prettierignore` (section 20.10) | **Approved and done**; the three checksums are unchanged |
| 4 | Short local diagnosis (section 20.12) | **Approved**; result in the implementation report, section 10 |
| 5 | Replacement performance protocol and one new measurement | Separate approval. Same 49 rows, sizes and limits |
| 6 | Limits for SP-1 and SP-2, or information only | Information only for the first run |
| 7 | What happens if rows 1, 4 or 6 fail again | Decide after the diagnosis. No limit is changed in advance |

**None of these decisions is taken by this document.** The order of checks in `docs/billing/credit-engine.md` is corrected: in 3930 the charging decision comes before eligibility.

---

## 21. Independent review of revision 5 and its solution

**Review of 25 December 2026, read-only, by two reviewers who were new to the work.** Recommendation: B, ready subject to documentation corrections. No Critical and no High finding. Neither reviewer found a way in which the six changes, made as written, alter a charge, a lock or an invariant.

| Report (kept outside this repository) | SHA-256 |
|---|---|
| Combined report, WR-01 to WR-20 | `2a80ae8cce2d1d253d6a867716bd18da5f3147556545490938b6d4de0da3e8e3` |
| Reviewer A, charging and database | `76d366c1f25b6a0fec658ec67345c8eb31d8ae522270fbdce1bf2995ca6b2872` |
| Reviewer B, performance and rollback | `f37e3bd5e51da4d00c712b6521c82fea9a067c9c25551a8e54c7031824686f99` |

The findings below keep the severity of the combined report. "Closed in the text" means that the specification is corrected. **The proof comes only with the implementation and its tests.**

| ID | Severity | Finding | Solution in revision 6 | State |
|---|---|---|---|---|
| WR-01 | Medium | The tests would not notice lost comparisons in the look-up under the lock | T-150 with seven cases, proof of waiting, one mutation for each comparison; section 13.10 corrected | Closed in the text |
| WR-02 | Medium | T-173 allowed too many differences; the shortcut mutation was not detected | Exact list of seven (20.1), T-173 with all attributes, control T-175, new T-135 | Closed in the text |
| WR-03 | Medium | No comparison method, no minimum counts, no proof that differences are found | Comparison method, construction of the histories, minimum counts, T-146, control T-147 (20.7) | Closed in the text |
| WR-04 | Medium | Savings too high; "likely to pass" not supported | 19.4 and 20.6 rewritten from times inside the request; rows 1, 4 and 6 uncertain; rounds and narrow rows named | Closed in the text |
| WR-05 | Medium | No proof that plans are kept or suitable | Methods P and S; T-128, T-129, T-136, T-137 | Closed in the text |
| WR-06 | Low | Wrong code for a withheld CPSR in T-124 | Withheld `INVALID_DOCUMENTS`, replaced `NOT_ELIGIBLE` | Closed in the text |
| WR-07 | Low | Two conditions of the CPSR query not tested | Two cases added to T-120 | Closed in the text |
| WR-08 | Low | Two rules fitted old rows without a fingerprint | One rule: always continue (19.2). T-114 runs while the lock is held | Closed in the text |
| WR-09 | Low | Four mutations missing | Added in 19.5 and 20.7 | Closed in the text |
| WR-10 | Low | INV-8: attempt of another version not tested | T-165 and its mutation; the organisation condition is named as redundant | Closed in the text |
| WR-11 | Low | Order in OPT-1 and empty list ambiguous | Stated in 20.3 | Closed in the text |
| WR-12 | Low | Static rollback check skips silently; T-95 is not independent | Requirement in 20.7; T-172 is required evidence | Closed in the text; test change with the implementation |
| WR-13 | Low | CI would refuse the frozen evidence | Exact lines in 20.10 | Closed: the approved lines are added |
| WR-14 | Low | Suites with the WP2 check on and off not named | Table in 13.10 | Closed in the text |
| WR-15 | Low | Wrong label; estimates without a calculation | 20.6 corrected; judgement marked | Closed in the text |
| WR-16 | Low | Old text on key, version lock, state and OPT-3 | Introduction, 6.1, 7.1, 7.2, 10, 16.3 and 19.2 corrected | Closed in the text |
| WR-17 | Low | Outdated status of WP1 and WP2 | Your approved wording in 3.1, the decision register, `CLAUDE.md` and the WP1/WP2 specification | Closed |
| WR-18 | Low | Limit of the start check not stated | 12.1 | Closed in the text |
| WR-19 | Informational | Silent error with the column `id`; old order in `credit-engine.md` | Warning in 20.5. `credit-engine.md` corrected with the implementation | Closed |
| WR-20 | Informational | Isolation level and recycled connections | 6.1, T-112 and 19.4 F | Closed in the text |

**Disagreements between the reviewers** concerned severity and coverage, not charging, locking or rollback: WR-01 (Medium or Low), WR-03 (Low or Medium), WR-02 and WR-05 (each raised by one reviewer), question 24, and WR-17. The combined report took the stricter view for the blocking findings.

### 21.1 Independent check of revision 6

**25 December 2026, read-only, by another reviewer who was new to the work.** Recommendation: B, ready after text corrections. No Critical, High or Medium finding. The reviewer confirmed the seven-function boundary, the unchanged meaning of the six changes, the figures and the frozen files.

| ID | Severity | Finding | Correction |
|---|---|---|---|
| RV-01 | Low | T-129 and T-137 could fail on small tables although the plan is good | Test data spread over at least 2,000 PIFs or organisations |
| RV-02 | Low | One mutation for T-150 g would not be noticed | Mutation described so that it refuses |
| RV-03 | Low | Two control differences of T-147 were unclear | Controls 3 and 5 made exact |
| RV-04 | Low | `docs/reviews/milestone-6-quality-assessment.md` line 74 still says that WP1 is not committed | Corrected with the implementation |
| RV-05 | Informational | Unclear sentence in section 9 of the implementation report | Corrected there |
| RV-06 | Informational | Method P: separate statements, automatic statistics, PostgreSQL version | Added |
| RV-07 | Informational | T-150: starting point of the comparison missing | Added |
| RV-08 | Informational | T-173: a changed parameter list could count twice | Counting rule added |

**This check authorised nothing.** The approval of the implementation came separately (section 22).

---

## 22. Local implementation of sections 19 to 21

**25 December 2026, after your approval "for local implementation only".** Committed locally only on 26 December 2026; not accepted. Tests, review findings and the diagnosis are in `docs/reviews/wp3-generation-charging-implementation-report.md`, section 10.

| Change | State |
|---|---|
| OPT-3, OPT-7a, OPT-2, OPT-4, OPT-5 (JSON part) | Built as written |
| OPT-1 | O1-a and O1-b built. **O1-c left out**, as section 20.3 permits |
| OPT-6, OPT-7b, the purchased-credit shortcut, anything else | Not built |

**Why O1-c was left out.** The combined read is not faster on a long history (200 versions, one session, 25 December 2026):

| Median | Two reads (kept) | One read (O1-c) |
|---|---:|---:|
| First series | 0.095 ms | 0.102 ms |
| Repeated | 0.165 ms | 0.178 ms |

With 1 and 21 versions the times are about equal. So the text of `app.classify_generation` keeps two statements, and "O1-a to O1-c" in sections 17, 20.1 and 20.8 means O1-a and O1-b.

**Differences from the test list**

| Test | Difference |
|---|---|
| T-154 | Not one test but cases inside T-40 to T-45: new versions, failed versions tried again and new copies. T-45 starts with one second attempt and one new copy in each organisation, so that both always take part |
| T-42 | Its case with other content does not prove that the comparison happened under the lock. T-150 f proves that |
| T-112 | Reads the settings of the roles and the level of its own connection. It does not read the level of a request through the API |
| T-128, T-129, T-136, T-137 | Connect as the database administrator. A reviewer checked the path of the service role separately |

**One more limit of kept plans** (section 19.4 F): a connection that kept its plan while a table was nearly empty can read the whole table until the next automatic statistics run. The answer stays correct. A reviewer measured 70 ms with 60,000 documents.
