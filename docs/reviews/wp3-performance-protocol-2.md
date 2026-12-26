# WP3: replacement performance protocol for migration 3930

**DRAFT — NOT APPROVED — NOT RUN**

- **Status:** draft, not approved, not run. This is the method for your review. The instrument is not written yet
  and no file is frozen (section 10).
- **It does not replace the first result.** `docs/reviews/wp3-performance-protocol.md` and its evidence stay frozen, and
  that result stays **FAIL** (43 of 49 rows).
- **Unchanged:** the 49 rows, the sample numbers, the limits (5 ms **and** 25 % added at p95), the calculation of p95 and
  the one-run rule. **New:** how the two sides alternate, and when a run is invalid (sections 4 and 5).
- **Question:** does migration 3930, with the approved changes of specification revision 6, keep every affected database
  call within the approved D-R3-4 limits?

## 1. What is compared

| Side | Schema |
|---|---|
| Before | All migrations up to 3920 (what is on `main`) |
| After | The same, plus the present 3930 |

Both databases are copies of one database with the same history, then migrated by the Supabase CLI. Everything runs on
one computer, in the local disposable Supabase stack, with invented data. No hosted system, no Stripe, no AI. Final
generation is switched on only inside these two databases.

## 2. Data and sizes: as in the first protocol

- 1,000 organisations with 24 months of history (`tests/migration/scale.ts`, fixed seed).
- The PIF with a long history has 20 generated versions.

| | One session | Eight sessions |
|---|---|---|
| Recorded cycles per round and side | 390 | 40 per session, 320 in total |
| Warm-up, not recorded | first 10 | first 10 per session |
| Rounds | 4 | 4 |
| Samples per call and side, all rounds | 1,560 | 1,280 |

Purchased hold is timed twice per cycle, so it has twice as many.

## 3. What is measured: the same 49 rows

The calls and their names are those of section 3 of the first protocol. One sample is the time from the application's side for one call as the service role, in its own transaction, including
the commit.

| Group | Calls | Rows |
|---|---|---:|
| A | The eleven D-R3-4 operations | 22 |
| B | The twelve calls that 3930 rewrites or guards | 24 |
| C | Requests for different PIFs of one organisation, eight sessions only | 1 |
| D | The new look-up of a request key, only after 3930; only the 5 ms limit applies | 2 |

## 4. Method

An independent review of the first instrument found that one disturbed batch can decide a row: it ran each side in one
long batch. Leaving out one round at a time moved one row that failed between +13 % and +41 %. **That changes nothing in
the first result.** The new method makes the next one less dependent on chance.

### 4.1 Order

Each round has two parts: one session, then eight sessions. Each part has these phases, one after another:

| Phase | Calls |
|---|---|
| 1 | Purchased credits (D-R3-4) |
| 2 | New PIF (group B, without long history) |
| 3 | Long history (group B) |
| 4 | One organisation (group C), eight sessions only |
| 5 | Subscription credits (D-R3-4) |
| 6 | Expiry (D-R3-4) |
| 7 | Look-up of a request key (group D), only after 3930 |

Every phase has blocks of its own:

| | One session | Eight sessions |
|---|---|---|
| Blocks per side and phase | 10 blocks of 39 cycles | 4 blocks of 10 cycles per session |
| Order | before, after, after, before, repeated | the same |

- The next round begins with the other side. Phase 7 has only blocks of the "after" side.
- The two sides never run at the same time. All eight sessions start a block together.
- **Warm-up:** before the first block of a phase, each side runs its 10 unrecorded cycles, in the order of that round.

### 4.2 Connections, clock and preparation

- **Each session has one connection of its own** for the timed calls and for the untimed steps inside a cycle. The
  instrument does not use the shared pool of the first one for this. The process number is recorded and must not change
  within a part.
- **A separate control connection** per database does everything between the blocks: clock, new credits and PIFs,
  `vacuum analyze`, checkpoint and load figures.
- The local test clock applies to the whole database. It changes only while no session is running.
- Before each part: `vacuum analyze` on both databases, then new session connections on both.
- Before each block: prepare the data, checkpoint, check that the computer is quiet. None of this is timed.
- Each long-history PIF is used for one block only, because every cycle adds a failed attempt. In the first run this
  growth had no visible effect.

### 4.3 What is recorded besides the times

For each block: processor load, time taken by the host, checkpoints, automatic maintenance and WAL. The first run could
not explain its slow fourth round.

After all times are taken, a separate and untimed part counts on **new connections of the same kind** how often the plans
for the CPSR and the next credit are made. This needs the local database administrator and is off during the timing. It
is information only.

### 4.4 Does this favour one side?

Both sides get the same treatment, but the load is not exactly that of the first run:

- Eight sessions compete less at the start and the end of a block. This can lower the added time of "one organisation",
  which failed at 7.09 ms.
- The look-up of a key now runs alone. In the first run it was mixed with other calls and reached 4.55 ms of 5 ms.

If you prefer the load of the first run for these two, say so before the instrument is written.

## 5. Before and during the run

**Quiet computer.** Before every block: at most 15 % processor use over two seconds, no other test, build or browser, no
other active database query. It is checked up to six times, ten seconds apart. The list of other programs is checked again
directly after the block.

**The run is invalid only for these reasons:**

- a listed file differs from its checksum;
- the computer is not quiet after six checks, or another program of that kind is found after a block;
- the host takes more than 5 % of the processor time over a whole part of a round;
- a connection is lost without an error of the database;
- a fault that is proven to be in the instrument.

**These are never "invalid". They are a FAIL:**

- an error or an unexpected answer from a database function, for example a deadlock or a broken charging rule;
- books that do not agree at the end, on either side;
- any case with an unclear cause.

After a database error the run stops. The result is FAIL, with the side, the call and the message. The rows measured so
far are listed as incomplete, without a pass or fail of their own.

**Protection against choosing a result**

- The instrument alone decides that a run is invalid. Nobody may do so afterwards.
- It shows no time before the end. The partial samples of an invalid run are kept and marked; no p95 is calculated from
  them.
- Every run is reported, also an invalid one. A new run needs your approval.
- The instrument sets no time limit for statements or locks.

A checkpoint or automatic maintenance during a block is recorded and changes nothing.

## 6. Analysis

- All recorded samples of the four rounds together. Nothing is removed, including extreme values.
- p95 is the nearest-rank 95th percentile. **Added time** = p95 after minus p95 before. **Added share** = added time
  divided by p95 before. No rounding before the comparison with the limits.
- For information only, never for the decision: p50, p99, each round, and each row with one round left out.
- The books are checked first and their outcome is stored in `result.json`. The rows are always reported, after an early stop as incomplete.

## 7. Decision

| Rule | Limit |
|---|---|
| Added time at p95 | at most 5 ms |
| Added share at p95 | at most 25 % (not for D) |

- **Pass:** all 49 rows are within both limits, and balances and credit lots reconcile on both sides.
- **Fail:** any row is outside, or the books do not agree on either side, or a case of section 5. If the books of the
  "before" side are wrong too, this is stated; it is still not a pass. Every row is reported, also those that pass.
- **One run only.** No repeat and no single row again without a written owner decision.

## 8. Supplementary cases: information only

They start after the 49 rows and `result.json` are final, so nothing in them can change that result. They have a table of
their own and never count towards "49 of 49". Rounds, order and warm-up are as in section 4. SP-1 has the block sizes of
section 4. SP-2 has, per size and round, 2 blocks of 25 cycles with one session and 2 blocks of 4 cycles with eight.

| ID | Case | Samples per side |
|---|---|---|
| SP-1 | Preview by an organisation with a **monthly** credit, one and eight sessions | 1,560 and 1,280 |
| SP-2 | **Stored PDF** with version texts of about 14 KB and about 130 KB, one and eight sessions | 200 and 256 for each size |

**No limit applies to them** unless you set one in writing before the run.

## 9. What it does not show

- The web application, the network, the API layer or a hosted database.
- The first calls on a **new** connection, while its plans are still being made. The warm-up leaves them out on both
  sides, as in the first protocol.
- The time to apply the migration to a large database.
- Several people waiting for the **same** PIF: 3930 changes that behaviour on purpose.

## 10. What must happen before a run

| Step | Who |
|---|---|
| 1. Approve or change this method | You |
| 2. Write the instrument as a new file; `tests/migration/perf-3930.test.ts` stays as it is. Trial with tiny sizes that shows no timing | Claude |
| 3. Independent check of the instrument against this text | A new reviewer |
| 4. Add the frozen file list with SHA-256 (instrument, harness, `scale.ts`, `m7-template.sh`, lock file, every migration from 3100 to the present 3930), the Git commit, and the versions of the database image, the Supabase tool and Node. Then freeze this protocol | Claude |
| 5. Approve one run, naming the SHA-256 of the frozen protocol | You |

The present migration 3930 has the SHA-256 `adbfef3feabcf2277dde256a50df47483101a80151445b3e294e894ad0f48086`. New
evidence goes into `docs/reviews/evidence/wp3-perf-2/`. The instrument refuses to write into a folder that already holds a
run.
