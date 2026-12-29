# WP3: permanent charging safeguards (migration 3930), implementation report

- **Date:** 25 December 2026
- **Status:** implemented and tested **locally only**. Committed on `work/wp3-charging-safeguards` (owner decision of
  26 December 2026). Its first version, `feb89f1`, is on GitHub (corrected on 29 December 2026). Not merged, not accepted, not deployed.
- **Approval:** owner decision "Approved for local implementation only", with C-1 to C-4.
- **Specification:** `docs/specifications/permanent-charging-safeguards-specification.md`. Sections 1 to 9 describe
  the implementation of **revision 3**. The approved performance changes of **revision 6** came afterwards; they are in
  **section 10**.
- **Baseline:** `main` at `acd709b7353f9d71a81c01633258df38658a8e8c`, CI run 51766634391.
- **Performance:** first measured on 25 December 2026. **Result: FAIL**, 43 of 49 rows passed and 6 failed (section 9). That result
  stays. Afterwards: official run 1 **FAIL**, nothing was measured; official run 2 **FAIL**, an earlier 3930; official run 3 with the present 3930
  **PASS, 49 of 49, fragile, accepted by the owner on 29 December 2026** (section 12). That does not accept the migration.

## 1. What changed

**Database (migration 3930).** The database itself now guarantees one charge for the same product details of a PIF.

- Six functions changed: `app.classify_generation`, `app.preview_generation_impl`, `app.request_generation_impl`,
  `app.request_rerender_impl`, `app.start_generation_job`, `public.request_generation`.
- Five functions added: `app.next_credit_source`, `app.guard_attempt_identity`, `app.check_generated_charge`,
  `app.check_live_credit`, `public.generation_request_result`.
- Rules INV-1 to INV-8 as unique indexes, keys and triggers (`docs/billing/credit-engine.md`).
- The migration stops, changing nothing, if existing data breaks a rule. `scripts/m3930-precheck.sql` asks the same
  questions beforehand and only reads.
- The rollback is for development only. It refuses once data exists that only 3930 can explain.

**Owner decisions**

| Decision | Result |
|---|---|
| C-1 | Archived PIFs and deleted organisations get no new version and no new copy. Existing PDFs stay available |
| C-2 | An attempt never takes a replacement credit. A requeue that needs one is refused; the requeue functions are unchanged |
| C-3 | An attempt whose charging decision differs from the request is not joined: `GENERATION_IN_PROGRESS` |
| C-4 (Q5) | An open free version attempt is closed only if its queue job has ended, it holds no credit and no live job names it, checked under the locks |

**Application.** The page names the kind of credit before the confirmation. Each press has a key made from the form and
everything the customer chose, so a lost reply leads to the first result. The PDF history lists generated versions
only. The WP2 check (`lib/pif/charge-guard.ts`) is unchanged and still on.

## 2. Deviations from the specification

| Point | Reason |
|---|---|
| The existing key from attempt to version was extended with the PIF, instead of adding a second key | Two keys between the same tables make the API's embedded queries ambiguous |
| The new-copy function locks the version `for no key update`, not `for update` | Review finding DB-1: a deadlock with a simultaneous export request |
| With a declared correction, the review without declarations is compared too | Review finding APP-3: text edited in another tab was not noticed |

## 3. Defects found and corrected on the way

- A declaration was ignored if a spelling change stood before it in the list of changes.
- A declaration of **two or more** changes was always refused in a real browser, because the browser changes line breaks
  in a hidden field. This existed before WP3.
- Exporting a package and making a new copy at the same time could end in a deadlock (new with 3930, corrected before
  completion).

## 4. Tests (revision 3)

The results of the present state are in section 10.2.

All on disposable local databases with the fake Stripe service, on 25 December 2026, in the order of CI and without a
database reset between the stages.

| Check | Result |
|---|---|
| Dependency audit, formatting, lint, TypeScript, production build, fault-switch check | Passed |
| Unit | 697 of 697 |
| Database, storage, jobs and PDF | 995 of 995 (61 files) |
| Browser (Chromium) | 79 of 79 |
| Migration set of CI (`o1-migration`) | 35 of 35 |
| Rollback of 3930 and of 3920 through the command line | 2 of 2; the schema after the rollback of 3930 is identical |
| Definitions compared with 3920 | 251 functions before, 256 after: exactly the six changed and five new ones |
| Performance instrument, tiny trial | Passed; no timing shown or kept |

**One failed run, disclosed.** In the first complete run all 995 database tests passed, but the stage ended as failed: a
new test dropped a copied database while a connection was still closing. The clean-up of that test was corrected, the
file passed five times, and the complete database stage was run again and passed. The browser stage ran before that
correction; no application code changed after it.

**Parallel connections (T-40 to T-46):**

- Twenty requests at once for the same details: one attempt, one credit.
- The same content twenty times: one attempt, nineteen join it.
- The same key twenty times: one attempt, nineteen get its answer.
- Requests that wait while a version is stored, fails, is archived or loses its eligibility see the new state.
- Twelve connections for twelve seconds with requests, commits, failures, recovery, sweeps, cancellations, copies,
  exports, refunds and disputes: no deadlock, no credit drift, balances reconcile.

Not tested: Safari, Firefox and real devices; CI; any hosted system.

## 5. Mutation tests

Each safeguard was removed in a copy of the database or application, and the tests had to fail.

- **Database: 35 mutations, 34 detected**, plus a control without a change (no failure).
  - Not detected: comparing only the *kind* of decision when a failed version is reused. The comparison of the base
    version and the change list already covers it; removing all three together is detected.
  - One mutation (PIF lock of a request) slipped through once after a test had been merged with another. The test was
    split again and the mutation is detected.
  - One control run in parallel with other copies failed because the local database had no connections left. Repeated
    alone, it passed.
- **Application: 7 mutations, 5 detected:** second look-up of the key, comparison of the credit kind, document-problem
  rule, history filter, and the comparison of the review without declarations.
  - Not detected: the *first* look-up of the key, and the handling of a failed look-up. In both cases another check
    gives the same result (the second look-up and the database; the handling of the membership check and the general
    message).

## 6. Independent review

Two fresh reviewers (database, application), then a third one for the corrections. No way was found to charge twice, to
charge without confirmation, to use another kind of credit silently or to reach another organisation's data.

| ID | Severity | Finding | Result |
|---|---|---|---|
| APP-1 | High | A correction of two or more changes was always refused in a browser | Corrected; browser test with two changes |
| APP-2 | Medium | "Nothing was charged" after an accepted request whose reply was lost | Corrected and tested |
| F2 | Medium | The same text in two rarer cases | Corrected: refusals now speak of "this request" only |
| F1 | High (test instrument) | The performance instrument would have stopped | Corrected; a trial with tiny sizes passes |
| DB-1 | Low | Deadlock between a new copy and an export | Corrected; the test fails without the correction |
| DB-2, DB-3 | Low | Two rules without a database test | Tests added; both mutations are now found |
| DB-4 | Low | `release_reservation` called by hand blocks the whole PIF | Runbook corrected. **Open**: closing paid attempts needs an owner decision |
| APP-3 | Low | Text edited after the review was not noticed with a declaration | Corrected and tested |
| APP-4, F3 | Low | Outdated page or a wrong message after some refusals | Corrected |
| APP-5 | Low | Three unclear texts | Corrected |
| APP-6, DB-6 | Low | Documentation did not match the code | Corrected |
| F4, F5 | Low | Protocol and instrument differed in two points | Corrected |
| F6 | Low | Test gaps: page refresh after two of the refusals; a changed organisation selection after a lost reply | **Open**, recorded |
| APP-7, DB-5 | Info | Tests that claimed more than they proved | Corrected |
| APP-8 | Info | The PDF history shows creation dates, which can be out of order once the WP2 check is removed | **Open**, for that later step |
| DB-7 | Info | A stranded *new copy* is not closed (C-4 covers versions only) | **Open**, in the runbook |
| DB-8 | Info | The rollback of 3920 does not check that 3930 is still applied | **Open**, development only |

The last corrections (F1 to F5) were tested but not reviewed again.

## 7. Known limits and release blockers

Migration 3930 closes none of the release blockers by itself. All of these stay open before final generation (D37) can
be switched on:

- a refund or dispute while a credit is held;
- accepted jobs that continue after D37 is switched off;
- staff requeue safeguards, including a second queue job that can stop the queue (T-33);
- unlimited free retries, and a credit whose period ends during a failure (D30);
- performance of 3930: the first measurement failed (D-R3-4: FAIL, section 9). The owner accepted the fragile PASS of official run 3 on
  29 December 2026 for one commit only (section 12). **For the risk of A1 the owner's conditions of section 11.4a are open;**
- a CI run, owner acceptance of 3930 and removal of the WP2 check;
- CPSR selection, very large PIFs, N10, D13, D36, G11 and legal review.

## 8. Boundaries

D37, `credit_rollover`, `signup_credits` and `plan_changes` are off in the local database after the tests. No hosted
system, live Stripe or AI service was used. Prices, plans, allowances, requeue, refunds, disputes, the job runner,
`.claude/` and the R-1 specification are unchanged.

## 9. Performance: FAIL

**Acceptance measurement, 25 December 2026.** One run, approved by the owner, with the frozen protocol
`docs/reviews/wp3-performance-protocol.md`. Local disposable databases only. Evidence:
`docs/reviews/evidence/wp3-perf/`. **43 of 49 rows passed, 6 failed.** The limits are 5 ms and 25 % added at p95.

| Row that failed | Before | After | Added |
|---|---:|---:|---:|
| Preview, long history, one session | 2.99 ms | 4.00 ms | 1.01 ms, 33.8 % |
| Preview, first version, eight sessions | 6.03 ms | 7.69 ms | 1.66 ms, 27.6 % |
| Request, same key again, eight sessions | 4.46 ms | 5.77 ms | 1.31 ms, 29.4 % |
| Preview, long history, eight sessions | 5.44 ms | 7.09 ms | 1.64 ms, 30.2 % |
| Request, long history, eight sessions | 7.72 ms | 9.72 ms | 2.00 ms, 26.0 % |
| Request, one organisation, eight sessions | 30.48 ms | 37.57 ms | **7.09 ms**, 23.3 % |

The result is valid and final. It was not repeated, and the limits did not change.

**Local diagnosis, 25 December 2026 (completed).** It explains the result and is not an acceptance measurement.

- Previews: PostgreSQL plans the question for the next kind of credit again on every call. The additional reads of the
  decision function come second.
- Same key again: taking the credit lock makes the commit wait for the disk.
- One organisation: the eligibility check now runs inside the credit lock, on purpose. Much of its time is the repeated
  planning of the CPSR look-up.
- The books check of the 3930 copy listed two fictional organisations with a signup difference. The test setup had
  inserted two grants without a ledger entry. Migration 3930 did not cause it.

**Specification changes approved by the owner** (now implemented locally, section 10; not accepted):

| Revision | Content |
|---|---|
| 4 (section 19) | OPT-3, a known request key before the credit lock; OPT-7a, kept plan for `app.current_cpsr` |
| 5 (section 20) | OPT-2, kept plan for `app.next_credit_source`; limited OPT-1; OPT-4; the JSON part of OPT-5 |
| 6 (sections 19 to 21) | No new change. Corrections after the independent review of revision 5: tests, estimates, descriptions |

OPT-6 is rejected and OPT-7b is not authorised. Whether the approved changes are enough is unknown until a new
measurement. Revision 6 lowers the estimates; rows 1, 4 and 6 are **uncertain**. The fourth round of the measurement was
materially slower, and its cause is unknown. Two rows passed narrowly: request with long history, one session (24.6 %),
and stored PDF with one credit, eight sessions (21.4 %). A new measurement needs a replacement protocol with the same 49 rows and limits, approved separately (section 10.7).

## 10. Revision 6: the approved performance changes

**25 December 2026. Owner decision: approved for local implementation only.** Nothing is accepted. The
performance result stays **FAIL**.

### 10.1 What changed in migration 3930

| Change | Effect |
|---|---|
| OPT-3 | A request key that is already known gets its answer before the credit lock. A new key is looked up again under the lock |
| OPT-7a | `app.current_cpsr` keeps its query plan. Its query and its rules are the same |
| OPT-2 | `app.next_credit_source` keeps its query plan. `app.hold_credit` still decides |
| OPT-1 | The decision function reads less (O1-a, O1-b). O1-c is left out: it was not faster (specification section 22) |
| OPT-4 | Fewer statements in the request function. The credit lock stays a separate statement before the PIF lock |
| OPT-5 | JSON part only. The reads of INV-8 are unchanged |

- Compared with the first version of 3930, **exactly seven functions differ** (T-173). Tables, indexes, keys and triggers are
  the same. The rollback was adapted: it also restores `app.current_cpsr` and removes the new parameter list of
  `app.start_generation_job`.
- The first version is kept in `docs/reviews/evidence/wp3-reference/` with checksums: migration `764940fc…`, rollback
  `f3df1e33…`. The present migration has SHA-256 `adbfef3f…`, its rollback
  `643e1031…`.
- No application code changed.

### 10.2 Tests

| Check | Result |
|---|---|
| Unit | 699 of 699 |
| Database, storage, jobs and PDF, one complete run on a fresh database | **1,067 of 1,067** |
| Browser (Chromium), directly afterwards on the same database, without a reset | 79 of 79 |
| Migration set of CI (35) and rollback of 3920 and 3930 | 37 of 37 |
| Audit, lint, formatting, TypeScript, build, fault-switch check | Passed |

**Failures on the way, all disclosed:**

| Run | Failure | Cause |
|---|---|---|
| Complete run 1 | 1 of 1,048: `plan-changes-db.test.ts`, "creating request: owns its schedule" | An older test weakness. Three rows have the same time and the query does not order them further. Not changed. The file passed six of six repeats |
| Complete run 2 | 9 of 1,057 tests, and four files stopped in their setup or clean-up | My new test for T-27 left a held credit without a ledger entry. Later tests found it when they checked the books. The test now leaves nothing |
| Complete run 3 | One test, and one file that did not start | A loose pattern in a PDF test read a time as version "3.0": corrected. The file: next row |
| Complete run 4 | The same file (62 tests) did not start, and the test of run 1 failed again | My local preparation script cuts all connections to copy the database, and the sign-in service kept a dead one. Only the script was corrected; it is not part of the project |
| Complete run 5 | 103 tests failed. **Invalid** | The copy of the database failed without a message, so migration 3930 was missing. The script now checks this and stops |
| Separate run of the decision comparison | T-140 failed: T-45 inside it did not reach its minimum number of stored PDFs | A weakness of the test (it depended on the speed of the computer), corrected. The comparison itself had no difference |
| Complete run 6 | None: 1,064 of 1,064 | Afterwards the last review corrections changed tests, so everything was run once more |
| Complete run 7 | 1 of 1,066: the test of run 1 failed again | Same cause. The file passed three of three repeats (22 of 22 each) |
| Complete run 8, the final gate of 26 December | None: 1,067 of 1,067, then 79 of 79 in the browser | The final code and tests |

The older test of run 1 failed in three of these eight runs, so it can also fail in CI. A reviewer confirmed the cause and found the same failure in
evidence saved on 20 December, before WP3. Correcting it needs a separate decision.

**The WP2 check on and off** (repeated on 26 December). On: 62 of 62. Off, with the switch of the test file in a separate
copy: 57 pass. Four of the other five test that check itself; the fifth (T-60) failed only because of credits left by them,
and passed when run alone. With the check removed from a copy of the application instead, two more cases failed, only
because the database refuses with another message; the credit was not charged twice.

### 10.3 Old and new decisions compared

| Comparison | Size | Differences |
|---|---|---:|
| T-140, generated situations | 187,393 answers | 0 |
| T-141, random histories | 2,000 histories, 18,969 states, 910,512 questions | 0 |
| Independent reviewer, own program | 330,000 answers on 2,750 states; 9,027 request steps | 0 |

Nine deliberate errors were built in as a control. All nine were found.

### 10.4 Mutation tests

- **Database: 81 of 81 detected, after corrections.** In the first run six were not detected by the test named for them.
  In one case the test itself was weak (T-44, eligibility read before the lock) and was corrected. In the other five the
  mutation or the test named for it was changed. Ten mutations were run again, and all ten were detected.
- **A reviewer's own 18:** six were missed at first. Tests were added, and those six are now detected. One (N10) changes
  nothing that can be observed, and one (N18) changes only a text.
- **Eight more after the corrections** (N03b, N05b, N20, N21, N30 to N33): all detected.
- **Application: 5 of 7.** The same two as in section 5; another check gives the same result.

### 10.5 Independent review

Three new reviewers, then a fourth one for the corrections. **No Critical or High finding, and no finding in the
migration itself.**

| ID | Severity | Finding | Result |
|---|---|---|---|
| RC-1 | Medium | Parallel tests did not cover second attempts and new copies | Tests added |
| RC-2 | Medium | No test that a *held* credit is not enough for a generated version | Test added |
| RC-3 | Medium | One disturbed batch can decide a row of the first performance method | Changed in the replacement protocol only, which is a draft |
| D-1 | Medium | T-45 could pass without a second attempt or a new copy | Both now always take part |
| RC-4 to RC-7, D-2 to D-5 | Low | Smaller test gaps, and a connection left open after a failure | Corrected |
| RA-2, RB-3, RB-4 | Info | Limits of T-112, T-173 and the plan tests | Recorded (specification section 22), or checked by the reviewer |

**Two more reviewers** then checked the last test corrections and the documents.

- Documents: two High and five Medium findings in the **draft protocol**. The most important: wrong books or a database
  error could have been reported as an "invalid run" instead of a FAIL. In this report, one statement was wrong (the
  rollback) and some results were missing. The same reviewer checked the
  corrections: both High findings are resolved. One more Medium finding (this report claimed too much about the causes of
  the slowness) and small ones followed, and are corrected.
- Tests: no Critical or High finding, no wrong result about charging, two Medium and nine Low findings. (1) T-40 did
  not prove that a failed version is used again. It now does, and finds a mutation for it (N30). (2) T-45 could not see a
  deadlock that the recovery functions skip. It now compares the deadlock counter of the database. Of the Low findings,
  one is accepted: T-45 does not prove that a second attempt was *requested* during its parallel part, only that such
  attempts were open in it. The others are corrected. A fresh reviewer then checked them (next paragraph).

**Final review, 26 December 2026.** A fresh reviewer read the last test corrections and the tests as a whole: **no Critical,
High or Medium finding**, three Low.

- T-40 now fixes which request comes first and waits until all twenty overlap.
- A new test proves that the PIF or version of another organisation is not found with a new key. Before it, no test of the
  two files that were checked noticed the loss of that check; no credit could cross in any case.
- T-10 names the exact refusal and compares one more organisation's books.

The reviewer checked these three as well and accepts the tests, with no open finding above informational.

### 10.6 Short performance diagnosis

**Diagnostic evidence only. Not an acceptance measurement; it does not change the FAIL.** One complete run with 420
samples per call and side with one session, and 960 with eight, in six rounds (SP-2: 90 and 720). It compares 3920, the first 3930 and the present 3930 in
turns. The first attempt stopped before it recorded anything: the instrument had bought one credit too few.

**The six rows that failed, added time at p95 compared with 3920:**

| Row | Acceptance run, first 3930 | Diagnosis, first 3930 | Diagnosis, present 3930 | Range with one round left out |
|---|---:|---:|---:|---:|
| 1. Preview, long history, one session | +33.8 % | +0.63 ms, +18.7 % | +0.49 ms, **+14.6 %** | 9.1 to 19.6 % |
| 2. Preview, first version, eight | +27.6 % | +1.06 ms, +16.7 % | +0.32 ms, **+5.0 %** | −1.0 to 6.5 % |
| 3. Same key again, eight | +29.4 % | +0.82 ms, +17.2 % | −0.17 ms, **−3.5 %** | −5.8 to 1.0 % |
| 4. Preview, long history, eight | +30.2 % | +1.67 ms, +29.4 % | +0.80 ms, **+14.1 %** | 11.2 to 17.8 % |
| 5. Request, long history, eight | +26.0 % | +1.41 ms, +16.2 % | −0.14 ms, **−1.6 %** | −4.1 to 0.5 % |
| 6. Request, one organisation, eight | +7.09 ms, +23.3 % | +13.29 ms, +38.3 % | +2.58 ms, **+7.4 %** | −1.0 to 21.7 % |

**How to read it**

- All six are inside 5 ms and 25 % here, and the present version is faster than the first one in all six.
- **The evidence is limited.** In this run the first 3930 itself was outside the limits in only two of the six rows. So
  the conditions were easier than in the acceptance run, and "inside the limits" here predicts little.
- Single rounds vary widely: row 1 between −17 % and +49 %, row 6 between −21 % and +44 %. With one round left out, row 6
  varies most.
- The two rows that passed narrowly before: request with long history, one session, +0.63 ms or 12.3 % (6.3 to 17.5 %);
  stored PDF with one credit, eight sessions, +1.00 ms or 10.8 % (7.0 to 11.8 %).
- The cause of the slow fourth round of the acceptance run was **not found**.
- **A row to watch:** preview of a first version, one session, added 0.72 ms or **22.6 %** (20.3 to 25.5 % with one round
  left out). It passed the acceptance run, but it is now the narrowest. Next: same key again, one session, 18.5 %. The
  look-up of a key with eight sessions has only the 5 ms limit and reached 4.20 ms here, 4.55 ms in the acceptance run.
- The eleven older D-R3-4 calls (22 rows) were not part of this diagnosis.
- **Is a new measurement justified?** Technically yes: the main causes that were found are reduced, and all six rows improved
  against the first version. A pass is **not certain**.

**Are plans kept inside the real calls?** Counted in PostgreSQL after the timing, on the same kind of connections:

| Query | Version | One session: calls / plans | Eight sessions: calls / plans |
|---|---|---:|---:|
| Next credit | First 3930 | 442 / 442 | 2,256 / 2,256 |
| Next credit | Present 3930 | 442 / **6** | 2,256 / **48** |
| CPSR | 3920 | 362 / 362 | 2,096 / 2,096 |
| CPSR | Present 3930 | 282 / **6** | 1,776 / **48** |

That is six plans per connection. One plan costs about 0.2 to 0.3 ms, about ten times its query.

**SP-1 and SP-2 (information only):**

| Case | One session | Eight sessions |
|---|---:|---:|
| SP-1, preview with a monthly credit | +0.56 ms, +16.3 % | +0.71 ms, +9.3 % |
| SP-2, stored PDF, 14 KB of text | +0.08 ms, +1.5 % | +0.05 ms, +0.4 % |
| SP-2, stored PDF, 130 KB of text | +1.64 ms, +18.2 % | +2.41 ms, +11.9 % |

### 10.7 What is still needed

- Your acceptance of this implementation, and separate decisions to push it and to run CI.
- Your decision on the replacement protocol, `docs/reviews/wp3-performance-protocol-2.md` (prepared, not approved), then
  one new measurement.
- All release blockers of section 7. None is closed.

D37, `credit_rollover`, `signup_credits` and `plan_changes` are off. No hosted system, live Stripe or AI service was used.
That 3930 is absent from every hosted database still needs your confirmation. Section 11.1 has the check of 27 December 2026. The text here first said that
3930 was never pushed; that was wrong, `feb89f1` is on GitHub (corrected on 29 December 2026).

## 11. Options A and B: less work under the credit lock

**27 December 2026. Owner decision: approved together, conditionally, for local implementation and tests.** Committed locally with the freeze for
official Run 3 (owner decision of 27 December 2026). That version was not pushed then, and is not accepted. On that date there was **no official measurement** of it; run 3 followed (section 12). The three earlier official results stay: 43 of 49 (FAIL), 0 of 49 measured (FAIL), 48 of 49 (FAIL).
Specification: `docs/specifications/wp3-same-organisation-concurrency-performance-specification.md`, revision 2.

### 11.1 Is 3930 in a hosted database?

Read-only check on 27 December 2026, before any file was changed. **No hosted PIF Studio database was found, and 3930 was found nowhere.**

- Supabase, connected account: two projects, both of another product. Neither has 3930.
- Vercel, connected account: two projects, neither linked to this repository.
- GitHub: no deployments, and no hosted database named in the workflows. The lists of environments and secrets could not be read (403).
- Limit: accounts that are not connected to the session cannot be seen.

### 11.2 What changed

| Change | Effect |
|---|---|
| A1, `app.generation_ineligibility` | The query for unavailable documents hides the length of the list, so its plan can be kept |
| A2, `app.request_generation_impl` | Step 13 is skipped only when this request inserted the version itself |
| A3, `app.classify_generation` | Two simple conditions are tested before the four queries |
| B1, `app.entitled_subscription`; B2, `app.refresh_allowance_cache` | PL/pgSQL instead of SQL. The queries are the same word for word |
| Start check `M3930_LEVEL` | Also covers both functions of B, and language, volatility, rights and search path of three functions |
| Rollback | Also restores three functions, from migrations 600, **1800** and 1900 |

- Exactly five functions differ from the 3930 before this change, and ten from the first version (T-251, T-164). Tables, indexes, keys, triggers,
  permissions and owners are the same (T-251, T-252). After the rollback the database equals level 3920 (T-254).
- SHA-256: migration `db5a03eafe1a609f0cbbf5419c21aca49424e27f09f20f64d27b6ae74d02be08`, rollback
  `e479907cbce6f83b1ac3538e251d47015e19270559f29d15ac9d0ee5b353c927`. The versions before are kept in
  `docs/reviews/evidence/wp3-reference-frozen/`.
- No application code, price, credit rule, lock or older migration changed.
- The checksums in the replacement protocol and instrument name the earlier 3930. They need a new freeze with written owner approval.

**Deviation from the specification:** its section 9.1 also lists the permanent charging specification as a file to update. That file has other uncommitted
changes that must stay as they are, so it was not touched. No deviation in the database code.

### 11.3 Tests

| Check | Result |
|---|---|
| Unit | 783 of 783 |
| Database, storage, jobs and PDF, one complete run on a fresh database | **1,133 of 1,133** |
| Afterwards T-232 was corrected and, after the owner's decision, split into several cases; its complete file | 19 of 19 |
| T-232 alone in its final form, 10 repetitions | 5 of 5 each |
| Browser (Chromium) | 79 of 79 |
| Migration set of CI (35) and rollback of 3920 and 3930 | 37 of 37 |
| Audit, lint (one old warning), formatting, TypeScript, build, fault-switch check | Passed |

New files: `same-org-decisions`, `same-org-credits`, `same-org-parallel` and `same-org-migration` in `tests/integration/jobs/`, 64 tests. Only
the expectations listed in section 6.4 changed in older tests.

**Failures on the way:** the first complete run was started without the path of the browser. PDF tests failed, and so did chaos tests
(among them B5, storage outage). It was stopped and does not count. In the two complete runs after it, everything passed. All other failures
were mistakes in new tests, corrected there.

### 11.4 Accepted exception: the plan of `app.refresh_allowance_cache`

T-212 and T-230 pass: both functions of B and the query of A1 keep their plans. In T-232 the independent recheck found one exception.

**Owner decision, 27 December 2026: accepted**, for `app.refresh_allowance_cache` alone and only within these limits. The same
day it was extended to certain new connections (section 11.4b).

| The accepted case | In the test |
|---|---|
| The connection was already open and had used the function | 40 calls |
| The tables were small | 8 organisations |
| One organisation has very many credit periods | One with 300 periods before the growth and one after it; all others one or none |
| The tables then grow strongly | 20,000 more organisations |
| The statistics are renewed only after PostgreSQL has made a general plan for the grown tables | Both functions used for six organisations before `analyze` |

- **What happens:** that connection plans the refresh again on every call (200 of 200 in the test, 5,000 of 5,000 in a reviewer's run), also after
  further statistics. How long this can last is not known.
- **Effect:** the gain of B2 is lost on that connection. The function before this change was planned on every call too.
- **What stays right:** answers and balances are those of the former function and of fixed values, before and after. Every plan uses the
  indexes. A connection opened **after** the new statistics keeps its plan. For one opened earlier, see 11.4b.
- **Likely reason:** PostgreSQL goes on comparing with the high cost of the last general plan. This was derived from the behaviour, not checked in
  the source.

**Conditions of the owner**

- Charging decisions, balances, isolation, database integrity and rollback stay unchanged.
- No forced plan: no `force_custom_plan`, `force_generic_plan`, `plan_cache_mode` or session setting.
- The exception covers no other function and weakens no other test.

**How T-232 is built now**

| Case | Required |
|---|---|
| Evenly spread periods | The open connection keeps both plans after the new statistics: no planning in 200 calls. Both use the indexes |
| 300 periods, statistics renewed before the next use | The same |
| Accepted exception | The refresh is planned in 200 of 200 calls; answers, balances and index use are right; `app.entitled_subscription` keeps its plan; a connection opened after the new statistics keeps both plans |
| Accepted exception, connection opened after the growth, 20 calls before the new statistics (11.4b) | The same as the accepted exception above, on the new connection |
| The same with 4 calls before the new statistics | Both plans are kept, and both use the indexes |

If the exception stops occurring, its test fails on purpose, so that the exception is withdrawn and not forgotten.

### 11.4a Not covered: the document query of A1

**This stays a separate, open performance risk.** After strong growth, a reviewer saw this query planned 36 times and then no more. With an old
full-read plan and 60,000 new rows, single readings were 16 to 33 ms **under the credit lock**, until the statistics were renewed.

**Both functions with this weakness**

| Function | Single readings, about 60,000 documents |
|---|---|
| `app.generation_ineligibility` (the query of A1) | 33 ms with 1 id, 16 ms with 120 ids |
| `app.current_cpsr` | 70 ms |

- **These were constructed cases:** the plan was made with about 20 documents, automatic maintenance was off, and the rows were added at once. After `analyze` an index was used
  again. That it happens with normal growth has not been shown.
- **Only time is affected.** The answers stay right; charging, balances and isolation do not depend on the plan. The credit lock holds one organisation, so its own
  requests wait.

**Owner direction, 29 December 2026: Option A.** The residual performance risk of **both** functions may be accepted, subject to:

1. both queries being named (done here);
2. monitoring and alerts implemented and validated on staging before D37 is switched on (**open**);
3. documented criteria for returning to Option B, a correction (below);
4. the proposed thresholds calibrated on staging (**open**);
5. a separate owner decision before hosted deployment or D37 (**open**).

The direction does not accept migration 3930 and authorises no change to it.

**Proposed thresholds, not calibrated**

| Metric | Warning | Critical |
|---|---|---|
| `pif_documents`: changes since the last statistics | Over 20 % of the rows and over 500, for 10 minutes | Over 50 % and over 5,000, for 10 minutes |
| Full reads of `pif_documents` above 5,000 rows | Repeated rise within 15 minutes | Rise continues 15 minutes after `analyze` |
| `request_generation`, p95 over 15 minutes, at least 20 requests | 50 % above the staging value | Twice the staging value and over 250 ms |
| Longest wait for a credit lock | Over 250 ms | Over 1 second, or a request ends with a timeout |
| Automatic maintenance | — | Off for the database or the table |

**Escalation**

- Warning: look within one working day, run `analyze public.pif_documents`, record the numbers.
- Critical: the same at once. If times do not recover within 15 minutes, the owner decides whether to switch new generation off.
- **Return to Option B** after two critical events in 30 days, after one failed customer request with this cause, or before `pif_documents` reaches 50,000 rows.
- Always run `analyze` after a restore, a bulk import or a migration that fills tables.

### 11.4b Extension of the exception: connections opened after the growth

The focused review found, after the first decision, that a new connection can be affected too.

**Owner decision, 27 December 2026: the exception of 11.4 is extended to this case.** It now covers `app.refresh_allowance_cache` only, when all of these
are true:

1. The credit periods are spread very unevenly.
2. The tables have grown strongly, and their statistics are out of date.
3. The function is called often enough before the statistics are renewed to cause the repeated planning.

It covers connections that were open before the growth, and connections opened after the growth but before the statistics are renewed.

**Evidence** (T-232, 20,000 added organisations, one of them with 300 periods)

| Connection | Refresh planned again |
|---|---|
| Open before the growth | 200 of 200 calls |
| Opened after the growth, 20 calls before the new statistics | 200 of 200 calls; 1,000 of 1,000 in the reviewer's run |
| Opened after the growth, 4 calls before the new statistics | 0 of 200 calls |
| Opened after the new statistics | At most 6 of 200 calls, then none |
| Open before the growth, evenly spread periods | 0 of 200 calls |

The exact number of calls between 4 and 20 at which it starts was not determined. In every case the answers and balances were right and the plans used the indexes.
Only the time saved by B2 is lost.

**Not covered, and still tested strictly**

- Every other function. `app.entitled_subscription` keeps its plan in all these cases.
- Every case in which `app.refresh_allowance_cache` keeps its plan: evenly spread periods, statistics renewed before the next use, few calls before the renewal,
  and connections opened after it.
- The document query of A1 (section 11.4a), which has its own conditions.

The owner's conditions of 11.4 apply here too: nothing about charging, balances, isolation, integrity or rollback changes, and no plan setting is
forced. Migration 3930 and its rollback were not changed for either decision.

### 11.5 Independent review

| Reviewer | Critical | High | Medium | Low | Result |
|---|---:|---:|---:|---:|---|
| A: plans, locks, concurrency | 0 | 0 | 0 | 4 | Approve with conditions |
| B: credits, billing, rollback | 0 | 0 | 0 | 2 | Approve with conditions |
| C: recheck of the corrections | 0 | 0 | 1 | 2 | Corrected test checked: no Medium or higher finding left |

- A and B found no defect in the migration or the rollback. All findings of A and B concerned tests and were corrected: connections are warmed up first, a queue that
  does not form is an error, T-227 uses a credit through the real function, and T-232 counts plannings.
- The Medium finding of C: T-232 as first corrected hid the case of 11.4. The test now records it. After its last check one Low point was
  added to the test: the index use of a new connection.
- **Focused review after the owner's decision (T-232 in its final form, with that addition):** approve with conditions. No
  Critical or High finding, one Medium, three Low, one information point. The Medium one is section 11.4b, decided afterwards. The Low ones are corrected: a balance
  changed meanwhile is checked, the phase before the new statistics is printed again, and the number of large organisations is stated right.
  **Final check of these corrections: approve**, no finding left. After the extension, the new-connection test was renamed and
  extended (index use, all kinds of organisation, the other function). Those additions were run, but not reviewed again.

### 11.6 What is still needed

- The owner's acceptance of this implementation. Sections 11.4 and 11.4b are decided; section 11.4a has open conditions.
- Done: the freeze (owner decision of 27 December 2026) and official run 3, whose PASS the owner accepted on 29 December 2026 (section 12).
- Separate approval for a push.
- All release blockers of section 7. None is closed.

D37, `credit_rollover`, `signup_credits` and `plan_changes` are off. The saving was an estimate until run 3 measured the whole of 3930 (section 12); the share of A and B alone was not measured officially.

## 12. Official run 3: PASS, 49 of 49, fragile, accepted by the owner

**Owner decision, 29 December 2026:** official run 3 is accepted as **PASS, 49 of 49, despite its fragile classification.** The decision applies only to
the frozen implementation named here. **It does not accept migration 3930, a hosted deployment or production.**

| Item | Value |
|---|---|
| Accepted commit | `a5f2c76b664a2cc0d4b76f240665ea7138ca993e` |
| Migration 3930, SHA-256 | `db5a03eafe1a609f0cbbf5419c21aca49424e27f09f20f64d27b6ae74d02be08` |
| Protocol, SHA-256 | `5e9a5e54dd976091830a1f513e3372f1aaef7ecdb5deeab1993415456dcd061a` |
| Official attempts | One; 27 December 2026, 22:53 UTC. Official result closed on 28 December 2026, 00:32 UTC; supplementary cases ended at 01:02 UTC |
| Rows within the limits | 49 of 49; 141,720 samples, none removed |
| Charging correctness checks | 20 of 20 passed |
| Eight simultaneous requests of one organisation, p95 | 29.570 to 30.489 ms: **+0.919 ms, +3.1 %** |
| `SHA256SUMS` of the evidence, SHA-256 | `25e36e5fe0aea1653184f7be69d0e7d6a20fc3a25ecc92b70d0230a3cc1baf3c` |
| `result.json`, SHA-256 | `1abe56f7a8405718695d216a20d0047f3e788e681fba37047539e6529962c7e9` |

**Why it is fragile.** In three of 148 short groups of blocks only the “before” side was unusually slow, which makes a pass easier: round 1, expiry, eight
sessions; round 3, long history, one session; round 4, generation, eight sessions. In eight other groups only the “after” side was slow. No row depends on
one or two rounds.

**Sensitivity analysis,** outside the protocol and without effect on the result: the 13 affected rows were calculated again without these three groups,
and with the slow “before” times reduced to their usual level. All 13 stayed within the limits, at most +0.63 ms and +7.8 %.

**What the result does not say**

- It is one measurement on one local computer, not an unconditional performance guarantee.
- The same-organisation row varies between rounds (-3.4 to +2.1 ms). Its median rose by 2.15 ms and its p99 by 5.13 ms; the protocol has no limit for these.
- **The risk of A1 and of `app.current_cpsr` (section 11.4a) is not covered.**
- OPT-7a and option B also make older queries faster, which offsets part of the cost of 3930.

**All official results, kept as audit history**

| Measurement | Result |
|---|---|
| First measurement | **FAIL**, 43 of 49 |
| Run 1 | **FAIL**, 0 of 49 measured, because of a defect of the instrument |
| Run 2 | **FAIL**, 48 of 49, with an earlier 3930 |
| Run 3 | **PASS**, 49 of 49, fragile, accepted by the owner |

The raw evidence of runs 1, 2 and 3 is private. The folder of run 1 that the frozen protocol names is not published, because it holds a server log and settings; its
checksum is in the protocol. Commit `a5f2c76` is kept privately for the same reason. Whether this acceptance also applies to a published commit without these files is a separate
owner decision, not taken here. The status line of the frozen protocol (“not run”) describes the day of the freeze and is
not changed. D37, `credit_rollover`, `signup_credits` and `plan_changes` stay off, and the WP2 check stays on.
