# WP3: replacement performance protocol for migration 3930

**INSTRUMENT STATUS: FROZEN — NOT APPROVED FOR ACCEPTANCE RUN**

- **Status, 26 December 2026:** the owner approved the method. The instrument is written and was tried only with tiny
  sizes and invented times. **The replacement acceptance measurement has not been executed.** The owner
  authorised the freeze and one local commit; the frozen files are in section 8.2. **A run needs its own owner
  authorisation** (section 13, step 7). Section 14 shows the corrections after the independent review, section 14.2
  those after the instrument was written.
- **It does not replace the first result.** `docs/reviews/wp3-performance-protocol.md` and its evidence stay frozen,
  and the original acceptance result of migration 3930 stays **FAIL — 43/49**.
- **State of WP3:** revision 6 is committed locally as `feb89f1aac14d142c95c38795b6803d2a27088c6`. It is not pushed,
  has no pull request, is not merged and not deployed, and no hosted migration was applied or verified. The WP2 check
  stays on and D37 stays off.
- **Question:** does migration 3930, with the approved changes of specification revision 6, keep every affected
  database call within the approved D-R3-4 limits?
- **Rule of change (FR-Q2), in force since the freeze:** any change to this protocol, the instrument, its checks, the
  analysis or a listed file stops the run until the owner approves the change in writing.

**What stays as in the first protocol:** the 49 rows, the sample numbers, four rounds, 1,000 organisations, the data
and history, the meaning of every call, the load with one and with eight sessions, the calculation of p95, the limits
(5 ms **and** 25 % added at p95; 5 ms only for the look-up of a request key), and one run only.

**What changes in the method:** short alternating blocks, unrecorded cycles around them, one fixed connection per
session, more checks and records, and clear outcomes. Section 5 lists every change with its reason.

## 1. What is compared

| Side | Schema |
|---|---|
| Before | All migrations up to 3920 (what is on `main`) |
| After | The same, plus the present 3930 |

Both databases are copies of one database with the same history, then migrated by the Supabase CLI. Everything runs on
one computer, in the local disposable Supabase stack, with invented data. No hosted system, no Stripe, no AI. Final
generation (D37) is switched on only inside disposable databases of this run, and stays off everywhere else.

## 2. Data and sizes: as in the first protocol

- 1,000 organisations with 24 months of history, made by `tests/migration/scale.ts` with the seed `20261216`. The seed
  repeats the **distribution**, not every value: identifiers are random and the history ends in the month of the run.
  The resulting counts are stored and shown beside those of the first run.
- A PIF with a long history has 20 generated versions when its phase begins.

| | One session | Eight sessions |
|---|---|---|
| Recorded cycles per round and side | 390 | 40 per session, 320 in total |
| Warm-up, not recorded | first 10 | first 10 per session |
| Rounds | 4 | 4 |
| Samples per call and side, all rounds | 1,560 | 1,280 |

Purchased hold is timed twice per cycle, so it has 3,120 and 2,560.

## 3. What is measured: the same 49 rows

| Group | Calls | Rows |
|---|---|---:|
| A | The eleven D-R3-4 operations | 22 |
| B | The twelve calls that 3930 rewrites or guards | 24 |
| C | Requests for different PIFs of one organisation, eight sessions only | 1 |
| D | The new look-up of a request key, only after 3930; only the 5 ms limit applies | 2 |

**The first instrument is the definition.** The calls, their arguments and order, the untimed steps, the claiming of
jobs one after another and the transactions are those of `tests/migration/perf-3930.test.ts` (SHA-256
`3d836487c263d5df9e9cd7747a2dfb06d65597e6b0a2115a71282918d66ad6ee`), lines 49 to 250. All sessions run in one Node
process. The only differences are those listed in section 5. If this text and that file disagree on a call, that file
is right.

**One sample** is the time from the application's side for one call in its own transaction: begin, role and claims,
the call, and the commit. Every call runs as the service role, **except the staff adjustment**, which calls the
internal function as the database owner, as in the first run.

### 3.1 The cycles

Untimed steps are in *italics*.

| Phase | One cycle |
|---|---|
| 1. Purchased credits | *New organisation.* Grant of 10 credits. *Link the charge.* Staff adjustment +1. Purchased hold, *claim*, commit. Purchased hold, *claim*, release (failure). Dispute hold. Dispute release (won). Refund of 1 credit |
| 2. New PIF | *New PIF with its completeness check and preview.* Preview. Request for one credit. *Review.* Joining the active attempt. The same key again. **After side only: look-up of that key.** *Claim.* Commit with a credit. *Review.* Request for existing content. *New text, review.* Free revision. *Claim.* Commit of the free revision. New copy. *Claim.* Failure of the new copy |
| 3. Long history | Preview. *Review.* Request for one credit. *Claim, failure.* The same content is requested again in the next cycle |
| 4. One organisation (eight sessions only) | Request for one credit on a prepared PIF. All sessions use **one** organisation. The attempts stay open |
| 5. Subscription credits | *New organisation and subscription.* Allocation. *New PIF.* Subscription hold |
| 6. Expiry | One month later: expiry for one organisation of phase 5 |

“Review” is the completeness check and a new preview, as on the page.

**The look-up of a request key stays where it was:** in phase 2, on the “after” side only, directly after “the same
key again”, with the key of the attempt just made. The other seven sessions request, store and fail attempts
meanwhile.

### 3.2 Who shares what

Per round, part and side:

- **Phases 2 and 3:** one organisation per session for **all** blocks.
- **Phase 3:** one long-history PIF per session for **all** blocks. Its failed attempts grow during the phase, as in
  the first run.
- **Phase 4:** one shared organisation for **all** blocks. Its open attempts grow, as in the first run.
- **Credits:** bought in packs of 25 before the phase, as in the first run: 17 packs per organisation with one
  session, 3 packs per session with eight, and 16 packs for the shared organisation. More packs, and more PIFs for
  phase 4, are added only for the additional unrecorded cycles, between blocks and untimed.
- **Clock:** the local test clock is 10 March 2026, 12:00 UTC, in phase 5, and one month and one hour later in phase
  6. It is off in all other phases.

## 4. Order of a run

Each round has two parts: first one session, then eight sessions. Each part has the phases of section 3.1, one after
another. Phase 4 exists only with eight sessions.

| | One session | Eight sessions |
|---|---|---|
| Blocks per side and phase | 10 blocks of 39 recorded cycles | 4 blocks of 10 recorded cycles per session |
| Order in rounds 1 and 4 | before, after, after, before, repeated | the same |
| Order in rounds 2 and 3 | after, before, before, after, repeated | the same |

The two sides never run at the same time.

**Unrecorded cycles**

- **Warm-up:** before the first block of a phase, each side runs its 10 unrecorded cycles, in the order of that round.
  The clock, the connections and the organisations are those of the blocks.
- **Start of a block:** every block begins with 2 unrecorded cycles per session.
- **End of a block:** with eight sessions, a session that has finished its recorded cycles continues with unrecorded
  cycles until all eight have finished theirs. So every recorded call runs while all eight sessions are working, as in
  the middle of a batch of the first run.
- Unrecorded cycles are complete cycles of the same kind. Their answers are checked like all others.
- **Spare cycles** are the cycles that a session adds at the end of a block while another session still works. Where a
  cycle needs prepared data, their number is limited, per session and block:

  | Phase | At most |
  |---|---|
  | 2 and 4 (credits, PIFs), and SP-2 | 20 |
  | **6, expiry** (subscriptions, made untimed at the clock of phase 5) | **100** |

  - This is a maximum, not a number to reach. A session stops as soon as all sessions have finished their recorded
    cycles. This condition is the same for every phase and is not changed by the number.
  - **The allowance is identical for 3920 and 3930**, and so are the rules of preparation. The number of subscriptions
    that is made again depends on the spares that a side has really used.
  - **The numbers of recorded samples are unchanged.** Spare cycles are never recorded, and never replace, discard or
    exclude a recorded sample. Their answers and their effect on the books are checked like all others.
  - **The instrument records the spare cycles really used:** per session in `blocks.jsonl`, and per phase and side in
    `result.json` and `result.md` (SP-2: `supplementary.json`).
  - **If the allowance is used up and a session has still not finished, the planned load was not reached: FAIL**
    (FC-15). The reason names the side, the session, the allowance and the number used.
  - For phase 6 each session gets the subscriptions for all planned cycles and one full allowance. Spares that are not
    used stay for the next block. Used ones are made again, untimed, before the next block of that side.

**Before each part, on both databases:** the check of correctness (section 6.4), then one checkpoint and `vacuum
analyze`, then new session connections. **No checkpoint is forced between blocks.** At the end of a part, queued jobs
are set aside as in the first run, so that they never compete.

**Before each block:** prepare the data, wait a fixed five seconds, check that the computer is quiet (section 7). None
of this is timed.

**Connections:** each session has one connection of its own for its timed calls and for the untimed steps inside a
cycle. A separate control connection per database does everything between blocks. The process number of each
connection is recorded and must not change within a part. The instrument opens these connections itself, without a
time limit for idle connections. The pools of `harness.ts` close idle connections after some seconds, so they are not
used for sessions.

**No other limits:** the instrument sets no time limit for statements or locks. The test runner repeats nothing (its
retry setting is 0), and its own time limit is 24 hours, so the watchdog of section 6.5 acts first.

## 5. Every change of method, and why it does not make the work easier

An independent review of the first instrument found that one disturbed batch can decide a row: each side ran in one
long batch. Leaving out one round at a time moved one row that failed between +13 % and +41 %. **That changes nothing
in the first result.**

| Change | Why it is more reliable | Why the measured work is not reduced |
|---|---|---|
| Short alternating blocks instead of one long batch per side | A slow minute of the computer meets both sides | Same calls, sample numbers, organisations and PIFs. The data grow over all blocks of a phase as before |
| 2 unrecorded cycles at the start of every block | The cold start after a pause is not recorded in every block | They are added. No recorded cycle is lost |
| Sessions continue until all eight have finished | No recorded call runs with fewer than eight working sessions | It keeps full competition; in the first run the last calls of a batch had less |
| One fixed connection per session instead of a shared pool of eight | Each connection's plans and process can be followed | Same number of connections, same transactions |
| One checkpoint per part, together with `vacuum analyze` | Both sides start a part in the same state | Checkpoints that PostgreSQL starts itself still happen and are recorded |
| Five seconds of waiting before the check for quiet | Fewer false alarms caused by the preparation itself | Not timed |
| A reserve of credits, PIFs and subscriptions for the unrecorded cycles | The planned load can always be reached | Made untimed on both sides. No recorded call is removed. The data per organisation become slightly larger, not smaller. The higher allowance of phase 6 adds 60 subscriptions per side and round (1,784 instead of 1,724) if no spare is used, and one more for each that is made again |
| Automatic maintenance paused while a database is copied (section 8.1) | The copy cannot end a maintenance worker, which would be a false FAIL | Before all timing and the same for both sides. It is confirmed to be on again before the first block |
| Answers compared after every call, books after every part | A wrong charge is seen, and seen early | Done outside the timed interval |
| Load figures for every block | A slow round can be explained | Read between blocks, not timed |

**Not kept from the earlier draft:** the look-up in a phase of its own, a new long-history PIF for each block, a
forced checkpoint before each block, and recorded cycles while sessions start or stop.

**What cannot be promised:** that the load is identical in every detail. Pauses between blocks exist that the first
run did not have. They are the same for both sides, and the 2 unrecorded cycles reduce their effect. The size of this
effect was not measured.

**About growth:** in the first run the added share of “request, long history” with one session was higher at the start
of a batch than later. One PIF per session for all blocks keeps the first run's mixture of start and growth.

## 6. Outcomes

A run begins when its start marker is written (section 8), and has exactly one of three outcomes: **PASS**, **FAIL**
or **INVALID**.

### 6.1 FAIL takes precedence over INVALID

**FAIL always takes precedence over INVALID.** Once one of the cases of section 6.2 has occurred, no other condition
can make the run invalid. If a FAIL reason and an INVALID reason both apply, the result is FAIL and both reasons are
reported.

Whenever a run stops, also as invalid, the instrument first performs the check of correctness (section 6.4) on both
databases and stores the result. If it finds a difference, or cannot be completed, the result is FAIL.

If all planned samples exist when an INVALID reason is found, the analysis is still made, and a row outside its limits
makes the run a FAIL (FC-16). Only a run without any FAIL case can be INVALID.

### 6.2 These cases are always a FAIL

The names FC-1 to FC-16 and IV-1 to IV-2 are used only in this protocol. They are not register IDs.

| # | Case |
|---|---|
| FC-1 | A wrong charging outcome |
| FC-2 | A wrong generation eligibility or decision |
| FC-3 | A broken charging rule (INV-1 to INV-8, or `PL001`) |
| FC-4 | A credit ledger, balance or credit lot that does not reconcile, on either side |
| FC-5 | A wrong answer of the database (section 6.3) |
| FC-6 | An unexpected database error, for example a deadlock, or a lock or statement time-out, also if a function caught it |
| FC-7 | A database or execution failure without an explanation, or any case with an unclear cause |
| FC-8 | A crash or restart of the database server or its container, or an out-of-memory event |
| FC-9 | An unexpected loss of a connection, whatever its cause |
| FC-10 | A suspected or proven fault of the instrument, its analysis or the watchdog |
| FC-11 | No recorded progress for 15 minutes (section 6.5) |
| FC-12 | A run that a person or the environment interrupts or ends, or that has no final result for any other reason |
| FC-13 | A check of correctness that cannot be completed. The reason is recorded |
| FC-14 | At the end, a listed file, the commit or the checkout differs from the start, apart from new files in the folder of this run (section 8) |
| FC-15 | Missing, additional or wrongly ordered samples, blocks or rows (section 9) |
| FC-16 | A row outside its limits (section 9) |

- These rules cover every database call after the start marker: building the data (with the one exception in section
  6.3), applying the migrations, preparation, warm-up, untimed and timed calls, and all checks. **A failed call is
  never repeated.** Putting automatic maintenance back (section 8.1) is no such call: it is tried again for safety, and
  the run stays a FAIL.
- FC-1 to FC-15 stop the run as soon as they are found. The report names the side, phase, block, call and message. The
  rows measured so far are listed as incomplete, without a pass or fail of their own.
- To find FC-6 and FC-8, the instrument reads at the start, after each part and at the end or any stop: the deadlock
  counter of each database, the server's start time, the container's restart count and out-of-memory mark, and the
  server log (crash, PANIC, FATAL, terminated process, deadlock, time-out). If one of these cannot be read, FC-13
  applies. Log lines from before the start marker do not count. The trial must show that a normal run writes no such
  line.
- **No automatic rerun, and no selective replacement of a failed or any other measurement.** Every recorded sample
  counts (section 9).
- **A suspected fault of the instrument does not make a run invalid.** The run is a FAIL with the suspected cause.
  Only an explicit written owner decision permits another run, and the FAIL stays on record.

### 6.3 Expected answers

Every answer of the cycles, the warm-up and the preparation is compared with these two tables, recorded or not,
outside the timed interval. A different answer is FC-5, and also FC-1 or FC-2 if it concerns a charge or a decision.

**Building the history is the one exception.** `scale.ts` is unchanged and gives no single answers. Its refusals for a
missing credit are part of the invented history (133 `INSUFFICIENT_CREDITS` errors in the first run); it catches and
counts them, and the counts are stored. Any other error is a FAIL. Afterwards its totals and both reconcile functions
are checked.

Timed calls:

| Call | Expected answer |
|---|---|
| Grant | 10 credits, a new payment, not a duplicate |
| Staff adjustment | +1 credit, not a duplicate |
| Purchased hold | `credit`, charged, a new version and attempt, source purchased credits |
| Subscription hold | The same, source subscription credits |
| Commit (all) | The identifier of a new stored PDF |
| Release; failure of a new copy; failure in phase 3 | `dead`. An empty answer means that the lease was no longer valid: FAIL |
| Dispute hold | `applied`, dispute open, all 10 available credits of the purchase held back |
| Dispute release | `applied`, dispute won, the same 10 credits free again, none removed |
| Refund | 1 credit removed, no shortfall, not a duplicate |
| Allocation | 5 subscription credits available, with a payment |
| Expiry | No subscription credit available any more |
| Preview, first version | `credit`, one credit required, not generated yet |
| Request, one credit | `credit`, charged, a new version and attempt |
| Joining the active attempt | `in_progress`, not charged, the **same** version and attempt |
| The same key again | `duplicate`, the **same** version and attempt |
| Look-up of that key | `duplicate`, the **same** version and attempt |
| Request, content already generated | `identical`, not charged, the generated version, no attempt |
| Request, free revision | `free_minor_revision`, not charged, a new version and attempt |
| New copy | `rerender`, not charged, a new attempt |
| Preview, long history | First cycle: `credit`. Later cycles: before 3930 `identical` but not generated yet, after 3930 `credit`. One credit required on both sides |
| Request, long history | Charged, a new attempt. The first cycle creates one version and later cycles use it again. The outcome is as in the preview |
| Request, one organisation | `credit`, charged, a new version and attempt |

Untimed calls:

| Call | Expected answer |
|---|---|
| Pack for the preparation | 25 credits, not a duplicate |
| Preview while a new PIF is prepared | `credit`, one credit required |
| Review before joining | No credit required. Before 3930 `identical` but not generated; after 3930 `credit`, with the active attempt to join |
| Review after the paid commit | `identical`, generated, no credit required |
| Review of the free revision | `free_minor_revision`, no credit required |
| Review, long history | As “preview, long history” |
| Building the 20 versions | `credit`, charged, a new version and attempt; then the identifier of a new stored PDF |
| Claim | Exactly the job of this attempt |
| All other untimed calls | No error, and the effect that the check of correctness expects |

The tables come from reading the functions of both sides; nothing was run for it. The person who writes the instrument
and the independent check (section 13, step 3) confirm them against the code. The trial must agree with them. If they
need a change, they are changed **before** this protocol is frozen. After that, a difference is a FAIL.

### 6.4 The check of correctness

It is not timed and only reads. It runs on both databases before the first sample, after each part, at the end, and at
**any** stop, also an early one. It uses new connections.

1. `reconcile_balances` and `reconcile_lots` return no row.
2. **The books say what should have happened.** The instrument notes every call and its answer. From these follow, for
   each organisation made after the history, the numbers of credits granted, held, used, returned, restricted, expired
   and refunded, and of versions, attempts and stored PDFs. The database must show exactly these numbers. For the
   organisations of the history, the totals of `scale.ts` count, and they must not change during the run. This finds a
   consistent double or missing charge, which the first point cannot see.
3. On the “after” side, one query for each of INV-1 to INV-8 finds no violation. For INV-6, the identity of each
   attempt is compared with the note of the call that made it.
4. The counters and logs of section 6.2.

| Per complete cycle | Expected effect |
|---|---|
| Purchased credits | 10 granted, 1 added, 1 used, 1 held and returned, 1 refunded: 9 available, 0 held, 0 restricted. 2 versions, 2 attempts, 1 PDF |
| New PIF | 1 credit used. 2 generated versions, 3 attempts (paid, free, failed copy), 2 PDFs |
| Long history | 1 credit held and returned, 1 failed attempt. Per PIF: 20 credits used, 20 generated versions and **one** more version that is not generated |
| One organisation | 1 credit held, 1 version and 1 open attempt |
| Subscription and expiry | 5 allocated, 1 held. After the expiry 4 expired and 1 still held |

Every result of this check is stored in `checks.json` as soon as it exists. **If the run stops early, the check is
attempted and its outcome or the reason why it was impossible is recorded.** Impossible means FAIL (FC-13).

### 6.5 Runs that hang or are interrupted

**The watchdog** is a separate process that is started before the start marker is written. It reads `progress.jsonl`.

- **Recorded progress** is only the completion of a new step of the plan: the finished history (72 seconds in the
  first run), one copied or migrated database, one prepared block, one finished block, one check of correctness, the
  analysis. A sign of life, a repeated check for quiet, a finished single call or a line of output is **not**
  progress.
- **15 minutes without recorded progress end the run as FAIL.** The watchdog writes `watchdog.json` with the time, the
  last step and the waiting queries and locks of both databases. It then ends the calls, attempts the check of
  correctness on new connections, stores its outcome and stops the instrument.
- If the watchdog is missing or stops, the result is FAIL (FC-10). The instrument checks this before each block.

**An interruption** (Ctrl-C, a stop signal, a closed session, a computer that is switched off or taken away) is a
FAIL. A signal that can be caught is written to `interrupted.json`, and the check of correctness is attempted. If
nothing could be written, the start marker without `result.json` is the proof: the run is a FAIL. The check of
correctness is then attempted afterwards if the databases still exist. Its outcome does not change the FAIL.

**Nobody may stop a run,** also not because it looks slow or wrong. The screen shows only round, part, phase and
block, never a time.

**Partial results** are kept. After each block the samples are added to `raw.jsonl`; earlier lines are never
rewritten. Nobody opens this file before the outcome is stored. For a run without a complete set of samples no p95 is
calculated.

**No automatic repeat.** A failed, hung, interrupted or invalid run counts as the approved run. Another run needs an
explicit written owner decision that names the earlier run and its cause.

### 6.6 INVALID: only two reasons

Both lie outside the database and the instrument, are measured by the instrument between blocks, while no session is
working, and are recognised by it alone, without reading a time.

| # | Reason | How the instrument recognises it |
|---|---|---|
| IV-1 | Another program uses the computer | Before a block the computer is not quiet after six checks, or a program of the list in section 7 is found before or after a block. The instrument stores the processor time of four groups: the database (all containers of the local Supabase stack and Docker itself), the instrument and watchdog, all other programs, and the host. IV-1 applies only if a listed program is found, or if the other programs caused more than half of the use at the last check |
| IV-2 | The host takes the processor away | More than 5 % of the processor time of a whole part, read from the system's own counter |

- **IV-1 and IV-2 apply only if the check of correctness is complete and without a difference.** Otherwise: FAIL.
- If the computer is not quiet because of the database or the instrument, or the cause is not clear, it is a FAIL. One
  exception avoids a false alarm: while the database's own automatic maintenance or checkpoint is the only cause, the
  instrument keeps waiting. This is not progress, so the 15 minutes apply.
- An open query of a connection that the instrument did not open counts as “not quiet”. If it is still open after six
  checks, the result is FAIL, in whichever local database it runs. In one of the two measured databases it is a FAIL
  at once.
- For IV-1 the instrument stores the command, start time, user account, session and parent of each other program
  found. If such a program belongs to the user account or session that started the run, or its origin cannot be read,
  the result is FAIL as an interruption (FC-12). The instrument decides this from the stored facts. **Consequence:**
  on a computer with one user account, such as the present test computer, IV-1 will almost always become a FAIL.
- **Nobody may turn a FAIL into INVALID,** at any time and for any reason. A later finding can only change INVALID to
  FAIL.
- An INVALID run is never a pass and says nothing about 3930. It needs a new approval like any other.

**After the second INVALID run** all measuring stops. The protocol and the method are reviewed. There is no automatic
third run. Any further measurement needs a separate owner decision.

**Not a run:** if the instrument refuses to start (section 8), neither the start marker nor `started.json` exists and
nothing was measured. The refusal and its reason are still reported.

## 7. Quiet computer

Before every block: at most 15 % processor use over two seconds; no other test, build or browser (the program list of
the first instrument); no active database query except the instrument's own reading. It is checked up to six times,
ten seconds apart. Directly after every block the list of programs is read again. If a connection of a session is
still working between two blocks, the result is FAIL.

A checkpoint or automatic maintenance during a block is recorded and changes nothing.

## 8. Approval, start and evidence

**The instrument refuses to start,** before the start marker, unless all of these are true:

- the approved SHA-256 equals this file, and every listed file has its listed SHA-256;
- the checkout is at the frozen commit, which contains the instrument, and this commit equals the approved one;
- `git status` shows no change except files in `docs/reviews/evidence/wp3-perf-2/`, and the folders of earlier runs
  are unchanged according to their `SHA256SUMS`;
- the checkout is a worktree of the project repository: the absolute path of its common Git directory equals the path
  named in the approval, and that directory holds no start marker for this or a later number;
- fewer than two earlier runs ended as INVALID, unless the approval names the completed review of the method;
- the approval names the number of this run. Its folder does not exist, and the folders of all earlier numbers exist,
  each with a stored outcome;
- no program of the list in section 7 is running;
- automatic maintenance of the server is on (section 8.1), and no database of an earlier run is left.

**Start marker:** before `started.json`, the instrument writes the run number and time to the common Git directory,
which all worktrees share. So the same approval cannot start a second run from another worktree. A marker without
`started.json` is a FAIL (FC-12); its run folder is then made with `closure.json`. A marker is never deleted or
changed. A start from any other copy of the project breaks this protocol: it is reported and its result is a FAIL.

**At the end** the listed files, the commit and `git status` are checked again. Only new files in the folder of this
run are allowed. Any other difference is a FAIL (FC-14).

**Command,** after approval, from that checkout. The names of the instrument and its settings are fixed when it is
written:

```bash
bash scripts/m7-template.sh
```

```bash
WP3_PERF2=measure WP3_PERF2_RUN=<approved run number> WP3_PERF2_APPROVED=<approved SHA-256 of this file> WP3_PERF2_COMMIT=<approved commit> WP3_PERF2_GIT_DIR=<approved path> M7_MIGRATION=1 npx vitest run --project migration tests/migration/perf-3930-2.test.ts
```

**Folder:** `docs/reviews/evidence/wp3-perf-2/run-<number>/`, fixed in the instrument. It cannot be given another
path. No run folder is deleted, renamed or used again. The final report lists every start, also refused and invalid
ones, with its outcome.

**Every file that the instrument or its watchdog writes** is in this folder, except the start marker. “Kept” means: part
of the evidence, never deleted.

**A. Required acceptance evidence.** A complete run, PASS or FAIL (FC-16), has all of these. If a run stops early, as FAIL
or INVALID, it has those that were reached; none is removed.

| File | Content |
|---|---|
| Start marker `wp3-perf-2-run-<number>.json` in the common Git directory | Run number, time, checkout |
| `started.json` | Time, run number, approval, commit, start marker, checksums of all listed files, sizes |
| `environment.json` | Processor, number of cores, memory, system and kernel; versions of Node, npm, `pg`, Vitest, Docker, the Supabase tool; database image with its digest and the PostgreSQL version; **all** database settings that differ from the default |
| `progress.jsonl` | Finished steps with time, and the SHA-256 of the closed `result.json` |
| `maintenance.jsonl` | The original configuration, and every pause and confirmed restoration of automatic maintenance, in order, with the last confirmation before the first block (section 8.1). A line that was cut off counts as missing. After an early end the watchdog adds its restoration |
| `raw.jsonl` | Every recorded sample of every finished block, unrounded, with round, part, phase, block, side, session and position. The block in which a run stops is not stored; the reason is in `result.json` or `closure.json` |
| `blocks.jsonl` | Per finished block: order, start and end, number of unrecorded cycles, spare cycles allowed and used, connections, check for quiet, processor time by group and host, checkpoints, automatic maintenance, WAL and full page images |
| `calls.jsonl` | Expected effect of every call on the books, and every attempt with its identity, end and PDF. The ledger and charging reconciliation compares the databases with this file |
| `checks.json` | Every check of correctness with its numbers: ledger and charging reconciliation of both databases, deadlock counters, server state |
| `server.log` | Log of the database server from the start marker to the decision |
| `console.log` | Screen output |
| `result.json`, `result.md` | Outcome with all reasons, counts of the data, spare cycles used, the 49 rows with unrounded and rounded values; the same readable |
| `SHA256SUMS` | Checksums of all files of the folder, written last |

**B. Conditional failure evidence.** Only if it applies, then kept.

| File | When | Content |
|---|---|---|
| `interrupted.json` | A signal, or the test runner has ended | Kind, time, last step (FC-12) |
| `watchdog.json` | 15 minutes without progress | Time, last step, waiting queries and locks of both databases (FC-11) |
| `closure.json` | The instrument ended or was ended by the watchdog without a final `result.json` | FAIL with all known reasons. The watchdog also adds its check to `checks.json` and writes `server.log` if it is missing |
| `supplementary-closure.json` | The instrument ended or was ended after `result.json`, but before `SHA256SUMS` | The supplementary cases or the plans are incomplete; blocks acceptance |
| `server-supplementary.log` | As before | Log of the database server up to that moment |

**C. Supplementary evidence.** Sections 10 and 11, written after `result.json`; kept, but never part of the 49 rows.

| File | Content |
|---|---|
| `supplementary.jsonl` | Every sample, block and check of SP-1 and SP-2, stored at once, so that nothing is lost in an interruption |
| `supplementary.json` | SP-1 and SP-2: result, reasons, checks, spare cycles used, SHA-256 of the main result. After an early end the watchdog writes a short one if none exists |
| `plans.json` | Number of plans, the check of correctness after counting them, and whether it blocks acceptance |

**D. Temporary, not kept as evidence.**

| File | Use |
|---|---|
| `<file>.part` | A file while it is written, then renamed. If one is left after a kill, it is incomplete; it stays in the folder and in `SHA256SUMS`, but proves nothing |
| `m7-cli-…` in the temporary folder of the system | Copies of the migrations and settings for the Supabase tool, made by `harness.ts` |
| Databases `m7_wp3p2_…` | Removed after a complete run whose supplementary cases and plans have no failure; otherwise kept until the report is delivered |

- **An INVALID run** has the files of A that were reached, with `result.json`, and no file of C.
- **If files disagree, FAIL wins:** a `closure.json` makes the run a FAIL, also beside a `result.json`. A
  `supplementary-closure.json` decides for the supplementary part, also beside a `supplementary.json` or `plans.json`
  that says otherwise.
- After a kill or a hang, the last lines of `calls.jsonl` can be missing. The watchdog's check may then name charging
  cases for this reason only, and says so. The result is a FAIL in any case.
- After any FAIL of FC-1 to FC-15 both databases are kept until the report is delivered.
- **Database settings:** those of the local stack, unchanged, except for the short pauses of section 8.1. `fsync` and `synchronous_commit` must be on; otherwise
  the instrument refuses to start.
- A faster computer makes the 5 ms limit easier. The report therefore names the computer beside that of the first run
  (four processors, Intel Xeon 2.10 GHz).
- **Trials** use tiny sizes in a folder outside the repository. They neither show nor store a time. They report only
  the number of samples, the answers, the checks, the spare cycles used and the total duration.

**The first protocol and its evidence**, at commit `feb89f1aac14d142c95c38795b6803d2a27088c6`:

| File | SHA-256 |
|---|---|
| `docs/reviews/wp3-performance-protocol.md` | `c304c03de78e070ada93ceaac6c75196bc09aba066301d717add91f6df1b2894` |
| `tests/migration/perf-3930.test.ts` | `3d836487c263d5df9e9cd7747a2dfb06d65597e6b0a2115a71282918d66ad6ee` |
| `docs/reviews/evidence/wp3-perf/started.json` | `bbfb0d848c6fe04203c2ad441741521d4c2144ba35b7b49e18c4605cc8479d6f` |
| `docs/reviews/evidence/wp3-perf/raw.json` | `130bfb3fc9acbcaa02059aa5b46d550876604e4db405458b3ca37b2f61c0f3d3` |
| `docs/reviews/evidence/wp3-perf/result.json` | `aafe577fec23c8da914ec092d30ab517f307d80565b3ce48ad021a425769f883` |

The first `result.json` does not contain the outcome of its check of the books. This gap cannot be closed afterwards
and does not affect the FAIL.

### 8.1 Automatic maintenance while a database is copied

**Why.** PostgreSQL ends a worker of its automatic maintenance (autovacuum) that is connected to a database it copies.
The worker writes a FATAL line, and the instrument rightly reports FC-9. Waiting for the worker first was not enough:
in one trial a new worker began between the last look and the copy.

**Mechanism.** The PostgreSQL setting `autovacuum`, changed with `ALTER SYSTEM` and a reload of the configuration, both
documented ways that need no restart. **It is a setting of the whole server; PostgreSQL has none for one database.** It
may be used here only because the server is the container of the disposable local stack; the instrument accepts no other
address and refuses another container. No hosted database is reached.

**When.** Only while one of the three copies is made: the history database from the template, then the 3920 side and the
3930 side from the history database. It is on again while the history is built, while the migrations are applied, and
during everything that is timed. The steps are the same function, in the same order, for each copy:

1. The original is stored in `maintenance.jsonl` before anything is changed: value and source of `autovacuum`, whether
   `postgresql.auto.conf` names it, and a fingerprint of every server setting and of that file. If maintenance is not on,
   nothing is changed and the run is a FAIL.
2. It is switched off. The instrument then **waits** until the launcher and all workers of the whole server have ended
   by themselves, in five readings in a row. It never ends a worker or a session of somebody else. A wait without end
   is ended by the watchdog (FC-11).
3. The database is copied, once.
4. The original is put back at once, also after an error or a stop signal: an entry that was there is set again,
   otherwise the entry is removed. **Confirmed** means: the value is on, its launcher runs, and every setting and the
   file are as before. Otherwise: FC-10.

**Gate before timing.** Before the first block, and before the first check of correctness, the instrument looks again on
a new connection: all three pauses have a confirmed restoration, and the present configuration equals the one before the
first copy. It stores “confirmed before the first block” in `maintenance.jsonl` and in `progress.jsonl`. **Without this
no block begins.** Every later check of correctness, after each part and at the end, also reads the setting and the
time at which the server last read its configuration. If the setting is not on, or the configuration was read again since
the gate, the run is a FAIL (FC-10). So a change that was taken back between two checks is found too.

| If | Then |
|---|---|
| The copy fails | FAIL by its own cause (FC-6, FC-8, FC-9 or FC-10). The original is put back. The copy is not repeated. The last check then also reports the missing or unfinished database; these reasons are consequences, not the cause |
| A stop signal arrives | FC-12. The original is put back |
| The restoration is not confirmed | FC-10, no block. One more attempt to put it back is made at the end; it does not change the result |
| The instrument is killed or hangs during a copy | FC-12 or FC-11. The watchdog puts the original back from `maintenance.jsonl` and confirms it, or adds FC-10. PostgreSQL may finish a copy that has begun; the run is a FAIL in any case |
| The server is gone, or the watchdog was killed too | `maintenance.jsonl` has no “restored” line, or says that it is not confirmed. The databases are kept. No other run can start: automatic maintenance that is off, and left databases, are both reasons to refuse |

**Same for both sides.** Both sides are copied from the same database by the same function, and the setting belongs to
the server, not to a side. Before every part both databases also get `vacuum analyze` (section 4).

**It hides nothing.** No rule of section 6 and no search of the server log is changed, and no line is excepted: a FATAL
line, a lost connection, a crash or a database error during a copy is still a FAIL. A preparation failure is never
INVALID. No sample exists at this time, and none of these steps is timed.

**What remains.** PostgreSQL may start a worker against transaction ID wraparound even while the setting is off. That is
very unlikely in a new local stack. If a copy ended such a worker, the run would be a visible FAIL, not a pass.

### 8.2 Frozen files and versions

**INSTRUMENT STATUS: FROZEN — NOT APPROVED FOR ACCEPTANCE RUN.** Frozen on 26 December 2026 with the authorisation of the
owner. The frozen set has 71 files: this protocol, the five files of the first protocol listed at the end of section 8,
and the 65 files below. The instrument refuses to start if one of them differs.

**This protocol does not contain its own checksum,** because writing it here would change it. Its SHA-256 is reported
outside this file, in the freeze report, and must be named in the approval of a run.

**What is frozen with it, unchanged by the freeze:**

- 49 measured rows, four rounds, 1,000 organisations, the sample numbers of section 2 and the limits of section 9 (5 ms
  and 25 % added at p95; 5 ms only for the look-up of a request key);
- at most 100 spare cycles for the expiry, the same for both sides, and at most 20 for the other limited steps
  (section 4);
- the pause of automatic maintenance only while a database is copied, with its confirmed restoration before the first
  block (section 8.1).

**The original result of migration 3930 stays FAIL — 43/49. The replacement acceptance measurement has not been
executed.** A run needs its own authorisation by the owner, which names the run number, the final SHA-256 of this
protocol, the commit and the common Git directory (section 13, step 7).

**Instrument, trial scripts and tests of the rules (9):**

| File | SHA-256 |
|---|---|
| `tests/migration/perf-3930-2.test.ts` | `05d52481c711f69ef225b7f0ff76f409904e9610f1d9d6fd70b8ec843e79932b` |
| `scripts/wp3-perf-2/core.mjs` | `a79a43db30ec385be825b7b5112335617d3bb3b8aea3f4b51a8f1bf864e8939c` |
| `scripts/wp3-perf-2/check.mjs` | `db71b8762090b6d4e599e025ecf08717ea5760915015aa26b5f66968d16536dd` |
| `scripts/wp3-perf-2/host.mjs` | `75704b7d80fe11b10f9ad9b6e8c7b05c306b3597b59cbe701fd1a98d848d2170` |
| `scripts/wp3-perf-2/maintenance.mjs` | `70b66b2cf0ad301a7af22d84ac6ddd394f2a7fd5a3a0ef39b0705ce888299c82` |
| `scripts/wp3-perf-2/watchdog.mjs` | `d0f3ce2f988aee65775fcb88cb6515f59e15834fe7c4b877fc630f4f46e570c7` |
| `scripts/wp3-perf-2/trial.mjs` | `d3755fbf1ba10721b7b68274ca59c6e059bee2e124fe8e3d8394d3449c4d4242` |
| `scripts/wp3-perf-2/trial-faults.mjs` | `32b38afe19a14098cbb2e743398eb76bf76631e2a9a7151973cefc672aeb680d` |
| `tests/unit/wp3-perf-2.test.ts` | `0b25d2d6bba008f9a215210ae9773e3177eafa7db5ee4d0718f85e09cbbb2878` |

**Supporting files (11):**

| File | SHA-256 |
|---|---|
| `tests/migration/harness.ts` | `af88045bfbb0334400954641fd80f6ee3829a2c72a58446b86b3d65871a5fd09` |
| `tests/migration/scale.ts` | `02cb55338ce48e1dce8f297959bc0449396867547d11bfe7b0cf3ae03c6aad93` |
| `scripts/m7-template.sh` | `1608003ef237e852beacb727e4cfd43978d22679b6c1d84dd60d45bdb9db2daf` |
| `package.json` | `75c58609e831d2fc0e11024f121391c5a25e887acc7de9c3a9b8beb3fcdb5ebf` |
| `package-lock.json` | `24744de737f2c77994b8d0316436368a84644ee106ab226f7f115d7be2734075` |
| `.nvmrc` | `f14b4987904bcb5814e4459a057ed4d20f58a633152288a761214dcd28780b56` |
| `vitest.config.mts` | `45cfea0fd0ff2f523428bb5dcc1877353eb5e381cee705e04090e7620fbb256b` |
| `supabase/config.jsonc` | `d3e7f052839cc138073eeeb4366451f3262ac663e68e29a1c24eae815c60b99e` |
| `supabase/seed.sql` | `a9894e15f09eb9b51e30c322cab59996e92a9b42fde2247adac76904af598aef` |
| `supabase/templates/confirmation.html` | `d05f93909733639d25149a409c324c5f35a01893c1c344def5ad546a0b336ca1` |
| `supabase/templates/recovery.html` | `811163bc908d1b36b0cfd2038ae3ffd5861daad46123f9d8a652514691ec5b4f` |

**All migrations (45):**

| File | SHA-256 |
|---|---|
| `supabase/migrations/20261215000100_foundation.sql` | `c933c623def81a54dcfd7449256553fba1c0cf770800333deb830cd50d0d871d` |
| `supabase/migrations/20261215000200_tenancy.sql` | `ae926572e69e6ad6176c0cf9331c5c570e2be3122b8475479816ac44f289e885` |
| `supabase/migrations/20261215000300_products_pif.sql` | `fe91d0b785a6253b35d8a6d9948602a0f139e2ac4e068f00d551e919477a3c53` |
| `supabase/migrations/20261215000400_billing_operations.sql` | `dd74b97214c4044562b11df076cbf71292af0a1ff23c23e2c674803ffb017880` |
| `supabase/migrations/20261215000500_access_control.sql` | `25a5cab428b0cc175e3cd5c911b98784337d10d756569174371bb42d8b1c6ed1` |
| `supabase/migrations/20261215000600_credit_functions.sql` | `b73ba7157a74cc78a72b41be3d8c3ad794af6745d27088222ea3cb830e3e5b90` |
| `supabase/migrations/20261215000700_jobs_generation.sql` | `f6701121100d01f104a3adbb558a1ac049c92431c3633c00fe1f1e48146fa787` |
| `supabase/migrations/20261215000800_generation_gate.sql` | `4811dc2f5ec05a3dc841b7f70c762d5052d079692e9fd785b68c8258b68e2165` |
| `supabase/migrations/20261215000900_storage_object_guard.sql` | `d8e4fc87410b81baf59d890e67303eab373c7c135fd8257e8aa3cf61f0b82bde` |
| `supabase/migrations/20261215001000_records_concurrency_audit.sql` | `f9717047dc3d287f9ea860f3513fd5d7cc60912f265aeac5b89f37e891600f43` |
| `supabase/migrations/20261215001100_documents_lifecycle.sql` | `be1543106f0fd286f3708467a96abf2b670811b6580a9915500638d7a1efea6f` |
| `supabase/migrations/20261215001200_column_grants.sql` | `897f698101e9a2eeb13c49f4698a35be3da0471676d6d8c6ec5fbda5b60c6364` |
| `supabase/migrations/20261215001300_claim_jobs_budget.sql` | `1447e132681e1bbdb6a8ced6a0dd92c4fb94c4ea03c2e58809627a5879425c87` |
| `supabase/migrations/20261215001400_claims_rule_severity.sql` | `858e57585dbbbb0b2ca339109474ceb0e8335f0b4c493b979fe10d39b42b2602` |
| `supabase/migrations/20261215001500_ai_core.sql` | `75a4ed4bc0ecc943990c8210e17d633bdc4b1927ecfbe813f7bb884f986a97c4` |
| `supabase/migrations/20261215001600_ai_safeguards.sql` | `140ee5a089a70864f0b4dbce9417e89cc72ba877042f6a33cca267a8e13a6b18` |
| `supabase/migrations/20261215001700_billing_stripe.sql` | `3b9e44c1fb766a09b9462bd6678b9e1c69f9fbfa7e217bf77629e54657cdab12` |
| `supabase/migrations/20261215001800_disputes_and_billing_email.sql` | `381234f1437d6ebefc010f30e0cac6c490467b0928d3c559c03d96e34023e024` |
| `supabase/migrations/20261215001900_pdf_engine.sql` | `018a7aa7e74ccc2bae7ba4bcdd51efd410a24e989abfb5ceaa1a799461d6f9e7` |
| `supabase/migrations/20261215002000_market_notification_reference.sql` | `6dba053442dac500a8144af279317b084ea95f705b55a815a74f48228e620a53` |
| `supabase/migrations/20261215002100_membership_invitations_security.sql` | `1547bb8d726312ffcabd7d35868371d54dcd9c9add508b0b706f68a0bc84d133` |
| `supabase/migrations/20261216002200_data_integrity_guards.sql` | `748d71aec72b74416a9c7947376261bc73a456e10dcc4dede513c59d72d785d7` |
| `supabase/migrations/20261216002300_integrity_sweep.sql` | `dbe8821dd3ff90e50d6fea3c0d3419f676e7f4cc651e72747b6821fa464a6607` |
| `supabase/migrations/20261216002400_integrity_sweep_priority.sql` | `e47f705a64d0df88f9cee50955a223372f7798068fd89c9e978bf72ec1f1d8e2` |
| `supabase/migrations/20261216002500_claim_deadlines.sql` | `1bcc264b862f7c7df94fa68971a0db2e1c4ef1c0eb5dda9437936ec9410caf94` |
| `supabase/migrations/20261216002600_liveness_queue_health.sql` | `dff3f0b739e4052fd55e07855393565e6c7f3325ec955d14122c3fae37e4a660` |
| `supabase/migrations/20261216002700_lock_order.sql` | `19acaedcf0a2fddf2bc9aa35a267fce3ec7b3d34dd2f34efd779403f00fdbc91` |
| `supabase/migrations/20261216002800_job_kinds_recovery.sql` | `e79474095f9a9c5cfc027d71a51d00a168078ebaa1e5bcad4b7aa3359ed02edc` |
| `supabase/migrations/20261216002900_billing_fanout_lanes.sql` | `f22b0e2f803dc943674ec86a1942592bf69ed41e71c047ebc6a0dc06e1afc460` |
| `supabase/migrations/20261216003000_claim_head_of_line.sql` | `9f6e10c9ff3369b47efafdad093071046fd53d49b21c6209b7a721f241fcc29c` |
| `supabase/migrations/20261216003100_credit_lots.sql` | `76ff889b77dfe168a9f7d8c6e0b2d8c3ef93dee5f831da657a50dd383494afc8` |
| `supabase/migrations/20261216003200_credit_rollover_signup_enums.sql` | `de146ee755f2737768435eec6e5dab439306dbb87b4c4667a089245b484808c3` |
| `supabase/migrations/20261216003300_credit_rollover_signup.sql` | `f95bca5f54989af1ac635908283c8849a1825f9a337f2565882f56695967da81` |
| `supabase/migrations/20261217003400_catalogue_offered.sql` | `9e9d1d27037bfadcecaee4c77def44c056c6f0aa34935c2de8000c818ab604de` |
| `supabase/migrations/20261217003500_catalogue_tiers.sql` | `4a55af7957798bcaa3cb31121f6c9e96d159cf6a67508db67b1c8000b706e2ac` |
| `supabase/migrations/20261217003600_price_link_guard.sql` | `51081775220328892b35a69970cd38dfeeb89ffbcaa9fef63a46d681108312db` |
| `supabase/migrations/20261217003700_subscription_change_safety.sql` | `305b609efeb67f93e68546c2c0c33bb63e903492085e7e9916dc9cb068084db6` |
| `supabase/migrations/20261217003800_plan_changes.sql` | `d32c5b99e200bf59c7cbf247ec7e4707bdd68236f011c1b1c4488c161fcbf56d` |
| `supabase/migrations/20261218003850_invoice_read_context.sql` | `e5216bcb9754d2b2cd226a356c0e5fb4535ba7385ef143c157c941368dd7ca20` |
| `supabase/migrations/20261218003860_invoice_write_classification.sql` | `849115ba62cdea91ddf54a18c0ecea3914b9b32f25906ad61ed26c740514298e` |
| `supabase/migrations/20261219003880_platform_admin_identity.sql` | `4a91d3ec634413553101e9141a66eaf7a2e57685f9bf96dccc7e2a37076138bf` |
| `supabase/migrations/20261220003890_service_role_least_privilege.sql` | `fb0d711c876fd591804468baaa976036ff34bb13c80e724f128d313b4d1efb27` |
| `supabase/migrations/20261223003910_ai_processing_prohibited.sql` | `47526eb24a5d78fe05b87a216ce741f8d19945549e237ee0c77cece4bab10e4b` |
| `supabase/migrations/20261223003920_job_recovery_isolation.sql` | `a5ac3d7cfb56b07e7482b01f3ddb9437f604fb6bb97ae19a4d67ce010b148e94` |
| `supabase/migrations/20261225003930_generation_charging.sql` | `adbfef3feabcf2277dde256a50df47483101a80151445b3e294e894ad0f48086` |

**Versions:**

| Part | Version |
|---|---|
| Database image | `ghcr.io/supabase/postgres:17.12.0.006` |
| Digest of the image | `sha256:1fe65f6411963e7aee04b9bbf4dbec784879cf179e447ca54b040454bb01e6a7` |
| PostgreSQL | 17.12 |
| Supabase tool | 3.6.0 |
| Node; npm | v22.23.5; 10.9.9 |
| Vitest; `pg` | 5.1.2; 8.23.1 |
| Docker | 29.9.3 |

## 9. Analysis and decision

- All recorded samples of the four rounds are taken together. Nothing is removed, including extreme values.
- p95 is the nearest-rank 95th percentile. **Added time** = p95 after minus p95 before. **Added share** = added time
  divided by p95 before. For the look-up of a request key, which has no “before”, its whole time counts as added. No
  rounding before the comparison with the limits.

| Rule | Limit |
|---|---|
| Added time at p95 | at most 5 ms |
| Added share at p95 | at most 25 % (not for D) |

**PASS** needs all of these:

1. none of the cases FC-1 to FC-16;
2. exactly the 49 named rows, all within their limits;
3. for every row and side exactly the planned number of samples (section 2), and the planned order of blocks;
4. every planned check of correctness completed without a difference, on both sides.

**FAIL:** any case of section 6.2. If the books of the “before” side are wrong too, this is stated; it is still a
FAIL. In a complete run every row is reported, also those that pass. A negative added time passes, but never offsets
another row.

**One run only.** No repeat and no single row again without an explicit written owner decision.

**For information only, never for the decision:** p50, p99, each round, each row with one round left out, and a 95 %
interval for the added time and share (10,000 random selections of whole blocks within each round and side, fixed
seed). If a row passes but would exceed a limit with one round left out, the report says so.

**A pass alone does not accept migration 3930.** Section 10 and the other release blockers still apply. A report of a
pass also says that OPT-7a makes a query faster that is older than 3930, and so offsets part of the cost of 3930.

## 10. Supplementary cases SP-1 and SP-2

They are reported separately and **never count towards the 49 rows**. Their times are for information only. If the
owner ever sets a limit for them, it does not enter “49 of 49” either.

**When:** only after a complete run, when `result.json` is closed and its SHA-256 is recorded. Their files are
in section 8, table C; they do not change `result.json`. They do not run after an INVALID run or an early stop.

| ID | Case | Samples per side |
|---|---|---|
| SP-1 | **Preview with a monthly credit.** Per round, part and side: one organisation per session on the legacy monthly plan with 5 unused credits, clock of phase 5 (the month is current), one new complete PIF. The preview is repeated; nothing is requested | 1,560 and 1,280 |
| SP-2 | **Stored PDF with a large version text.** Each cycle: a new PIF, its text enlarged by 14,000 or 130,000 characters of random identifiers that differ in every cycle, a request for one credit, a claim, and the timed commit of this first, paid version. The size is reported as bytes of the stored JSON, and as stored after compression | 200 and 256 for each size |

Rounds, order, warm-up, unrecorded cycles and checks are those of sections 4 to 7. SP-1 has the blocks of section 4.
SP-2 has, per size and round, 2 blocks of 25 cycles with one session and 2 blocks of 4 cycles with eight. With 200
samples only ten lie above the p95, so SP-2 is uncertain.

**Charging and correctness**

- Answers, books, errors, the watchdog and interruptions follow the rules of section 6.
- **A charging or correctness failure in SP-1 or SP-2 blocks the acceptance of migration 3930** until the owner has
  reviewed it and decided. This covers FC-1 to FC-13.
- It does not change the 49 rows or their result, and is reported on the first page beside them.
- An interruption, a hang or a disturbance here does not change the main result. It leaves the supplementary case
  incomplete, and this also blocks acceptance until the owner has decided. The check of correctness is attempted and
  recorded as in section 6.4.
- A supplementary case is not repeated without an explicit owner decision.

## 11. Other information, not for the decision

**Plans.** After the supplementary cases, a separate untimed part counts on new connections **of the same kind**, not
on the timed ones, how often the plans for the CPSR and the next credit are made. It needs the local database
administrator and is off during all timing. Its cycles use credits, so a check of correctness of both databases follows.
**A charging failure, or any other case of FC-1 to FC-13, that is found while the plans are counted blocks the
acceptance of migration 3930** until the owner has reviewed it and decided. `plans.json` and `result.md` say so. The 49
rows and their result do not change.

**Comparison with the first 3930. Approved in principle by the owner, not authorised to run.** The first version of
3930 (`764940fc0f77162b455abe1077973900b194cf2637cbea1e8e0e0ef492396478`) failed the first measurement. Measured with
the present method on the six rows that failed, it could show whether this method detects a version that is known to
fail.

- It is an informational control only. It cannot replace an official measurement, change the official result, offset a
  failed measurement or justify a change of a limit.
- It would have its own databases, folder and report, after the official result is final.
- **It needs a separate measurement authorisation** and is not part of the approval of this protocol.

## 12. What the result does not show

- The web application, the network, the API layer or a hosted database.
- The first calls on a **new** connection, while its plans are still being made. The warm-up leaves them out on both
  sides, as in the first protocol. The approved changes save time by keeping plans, and with little traffic
  connections are often new.
- The time to apply the migration to a large database.
- Several people waiting for the **same** PIF: 3930 changes that behaviour on purpose.
- **Certainty near a limit.** One run cannot reliably separate an added share of 23 % from 27 %. For one row the
  reviewer estimated a chance of roughly 22 to 33 % for a false fail at a true 22.6 %, and 26 to 35 % for a false pass
  at a true 27 %. The limits and the decision by the measured value stay as they are.
- **That the method always detects a small excess.** In the diagnosis, which also alternated the versions, the first
  version of 3930 stayed within the limits in four of the six rows that it had failed. A pass therefore shows that the
  limits were met in this run.
- Four rounds are taken together, so one slow round can still decide a p95. This is the original rule and treats both
  sides alike.

## 13. What must happen before a run

| Step | Who |
|---|---|
| 1. Approve or change this method | Owner |
| 2. Authorise writing the instrument, then write it as a new file with its watchdog; `tests/migration/perf-3930.test.ts` stays as it is. Trial with tiny sizes, without any time. The trial must also show that each case of section 6 is recognised, for example by a wrong answer, a lost connection, a hang and a stop signal | Owner; Claude |
| 3. Independent check of the instrument against this text and against the first instrument | A new reviewer |
| 4. Add the frozen file list with SHA-256: the instrument, its watchdog, `maintenance.mjs` and analysis, `tests/migration/harness.ts`, `tests/migration/scale.ts`, `scripts/m7-template.sh`, `package-lock.json`, `vitest.config.mts`, `supabase/config.jsonc`, `supabase/seed.sql` and **every** migration; also the trial scripts and the tests of the calculation and the rules (`trial.mjs`, `trial-faults.mjs`, `tests/unit/wp3-perf-2.test.ts`). Add the versions of the database image, the Supabase tool and Node | Claude |
| 5. Exclude the evidence folder `wp3-perf-2/` in `.prettierignore`, so that no evidence is ever reformatted | Claude, with the authorisation of step 6 |
| 6. Authorise the commit of the instrument, this protocol and `.prettierignore`. The frozen commit is the one that contains them | Owner |
| 7. Approve **one** run, naming its number, the SHA-256 of the frozen protocol, the commit and the path of the common Git directory | Owner |

The present migration 3930 has the SHA-256 `adbfef3feabcf2277dde256a50df47483101a80151445b3e294e894ad0f48086`.

## 14. Correction register

Findings of the independent review of 26 December 2026. “Corrected” means corrected in this text. Nothing is
implemented or measured. The names PP-01 to PP-24 are not register IDs.

| Finding | Severity | Correction made | Protocol section | Owner decision required |
|---|---|---|---|---|
| PP-01 No precedence of FAIL | High | FAIL always wins. The check of correctness runs at any stop; impossible means FAIL | 6.1, 6.2, 6.4 | Decided (decision 1) |
| PP-02 Unsafe invalid reasons | High | Both removed. Lost connection, crash, restart and suspected instrument fault are FAIL. Two objective reasons remain | 6.2 (FC-8 to FC-10), 6.6 | Decided (decision 2). Stricter than the reviewers' text, which still allowed some lost connections |
| PP-03 Killed or hung runs | High | Watchdog of 15 minutes, definition of progress, interruption is FAIL, partial samples kept and not opened | 6.5 | Decided (decision 3). “Not completed” of the reviewers is replaced by FAIL |
| PP-04 Look-up under an easier load | High | Back in the cycle of phase 2, at its first place, with seven other sessions working | 3.1, 5 | Decided (decision 4) |
| PP-05 Cold start and ramps recorded | Medium | 2 unrecorded cycles per block; all eight sessions work until the last recorded cycle ends | 4, 5 | No. Restores the first load (decision 4) |
| PP-06 Cycle and data not defined | Medium | First instrument named as the definition, with its checksum; cycles, sharing and credit packs written down | 3, 3.1, 3.2 | No |
| PP-07 Checkpoint before every block | Medium | One per part, none forced between blocks; WAL and page images recorded | 4, 5, 8 | No |
| PP-08 Weak detection not disclosed | Medium | Disclosed. Comparison with the first 3930 described as information only | 11, 12 | **Yes, later:** approved in principle (decision 7); the measurement needs its own authorisation |
| PP-09 Expected answers not defined | Medium | Tables of answers for timed and untimed calls, expected effect per cycle, INV-1 to INV-8. Building the history is a stated exception | 6.3, 6.4 | No |
| PP-10 Books checked only at the end | Medium | Before the first sample, after each part, at the end and at any stop | 6.4 | No |
| PP-11 Hidden deadlocks and preparation errors | Medium | Rules cover every call; counters and server log are read; nothing is repeated | 6.2 | No |
| PP-12 Approval controls missing | Medium | FR-Q2, refusal without approved checksums and clean commit, exact command with the approved commit, trials without times, commit as a step | Header, 8, 13 | **Yes, later:** the commit and the run need their own authorisation |
| PP-13 Incomplete record | Medium | List of evidence files, environment, settings, seed and its limits | 2, 8, 13 | No |
| PP-14 Pass without complete data | Medium | A pass needs exactly 49 rows, all samples and the planned order | 6.2 (FC-15), 9 | No |
| PP-15 Folder and history can be bypassed | Medium | Fixed numbered folders, a start marker shared by all worktrees, all starts reported, refusal and review after the second invalid run | 6.6, 8 | Decided (decision 5) |
| PP-16 Failure in a supplementary case | Medium | It blocks acceptance of 3930 until the owner decides; the 49 rows do not change | 10 | Decided (decision 6) |
| PP-17 SP-1 and SP-2 too thin | Low | Plan, clock, data, varied text and size defined; plan count last, in its own file | 10, 11 | No. No limit is set |
| PP-18 Uncertainty near 25 % | Low | Stated; interval and one-round-left-out as information | 9, 12 | No |
| PP-19 Wrong statement about growth | Low | Removed and replaced by the fact. One PIF for all blocks, as in the first run | 3.2, 5 | No |
| PP-20 Wrong statement about the role | Low | Staff adjustment runs as the database owner | 3 | No |
| PP-21 Many checks for quiet | Low | Five seconds of waiting; own maintenance of the database is waited for; the trial reports checks and duration | 4, 6.6, 8 | No |
| PP-22 First checksum not recorded | Low | Checksums of the first protocol, instrument and evidence, with the commit; the missing outcome of the books is stated | 8 | No |
| PP-23 Outdated status lines | Low | Three lines corrected in the decision register and the specification; `.prettierignore` is step 5 | 13 | **Yes, later:** the change of `.prettierignore`, with step 6 |
| PP-24 First calls on a new connection | Low | Disclosed. **The gap itself stays open:** no SP-3 is added | 12 | **Yes, optional:** whether to add an SP-3 for information |

### 14.1 Recheck of the corrected text

An independent reviewer checked the first corrected version on 26 December 2026, reading only. Limits, rows, samples,
workload and checksums were confirmed. The reviewer found twelve further problems (1 High, 5 Medium, 6 Low), which are
corrected above:

| Finding | Severity | Correction made | Protocol section | Owner decision required |
|---|---|---|---|---|
| N-1 The evidence of a run made the checkout “different”, so every run would fail | High | New files of this run are allowed; everything else must be unchanged | 6.2, 8 | No |
| N-2 Tables did not cover untimed calls and the history | Medium | Second table; stated exception for the history | 6.3 to 6.5 | No |
| N-3 A complete, unfavourable run could end as INVALID | Medium | With complete samples the rows are calculated first; FAIL wins | 6.1 | No |
| N-4 IV-1 needed a person to decide | Medium | Decided by the instrument from stored facts | 6.6 | No, but note the stated consequence |
| N-5 A second worktree could repeat a run | Medium | Start marker shared by all worktrees | 8 | No |
| N-6 The approved commit was not passed on | Medium | Part of the command and of the refusal list | 8 | No |
| N-7 Pools close idle connections | Low | Own connections without an idle limit | 4 | No |
| N-8 Interruption of SP-1 or SP-2 unclear | Low | It blocks acceptance until the owner decides | 10 | No |
| N-9 Reserve missing from the list of changes | Low | Added | 5 | No |
| N-10 No refusal after two invalid runs | Low | Added | 8 | No |
| N-11 Log lines of other times | Low | Rule and trial check added | 6.2 | No |
| N-12 Status of WP3 incomplete | Low | Added to the header | Header | No |

A second check found four smaller points, also corrected:

| Finding | Severity | Correction made | Protocol section | Owner decision required |
|---|---|---|---|---|
| R-1 An open query in another local database could make a run INVALID | Medium | It is a FAIL | 6.6 | No |
| R-2 A stop between start marker and `started.json` had no outcome | Medium | The run begins with the marker; such a stop is a FAIL | 6, 8 | No |
| R-3 The project repository was not identified | Low | Its path is part of the approval and the command | 8, 13 | No |
| R-4 An interrupted run had no `SHA256SUMS` | Low | Written with `closure.json` | 8 | No |

The names N-1 to N-12 and R-1 to R-4 are used only here. They are not the project's N10 or R-1.

### 14.2 Corrections after the instrument was written

Made on 26 December 2026, authorised by the owner. The 49 rows, four rounds, 1,000 organisations, workload, sample
numbers and limits are unchanged.

| Correction | Reason | Protocol section |
|---|---|---|
| Spare cycles for the expiry: at most 100 instead of 20 | An expiry takes only a few milliseconds. In a simulation of the reviewer, one delay of 100 ms in one session used up 20 spares in most blocks. That would be a FAIL about the size of the reserve, not about the limits. **Consequence:** such a block now finishes, and its slow sample counts like every other. A rare single delay no longer ends the run as FC-15; it remains visible in the evidence. The limits, samples and calculation are unchanged | 4, 5 |
| Unused spares stay for the next block | Otherwise the database would grow by about 3,360 subscriptions per side and round that nobody uses | 4, 5 |
| List of evidence completed and divided | The instrument writes `calls.jsonl`, `supplementary.jsonl` and, after an early end, two more files that were not listed | 8 |
| A charging failure while plans are counted blocks acceptance | It was only implied | 11 |
| The state of the server is read before the first copy, not after the last | A stop during the copies was reported as a restart of the server as well, without one | 6.2 |
| Automatic maintenance is paused while a database is copied, put back and confirmed before the first block; a new file `maintenance.jsonl`. New FAIL (FC-10): it is off, or the server read its configuration again, after the confirmation | In 1 of 88 trials a copy ended a maintenance worker: a false FAIL (FC-9) before the first sample | 5, 6.2, 8, 8.1 |
| Rule for files that disagree | Two outcomes in one folder are possible for a few milliseconds | 8 |

**INSTRUMENT STATUS: FROZEN — NOT APPROVED FOR ACCEPTANCE RUN. The replacement acceptance measurement has not been
executed.**
