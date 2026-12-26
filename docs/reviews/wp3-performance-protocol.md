# WP3: performance protocol for migration 3930

- **Status:** prepared, **not approved, not run**. No timing has been taken or looked at. The instrument was only tried
  with tiny sizes (`WP3_PERF=validation`), which checks the rows and sample counts and shows no timing.
- **Question:** does migration 3930 keep every affected database call within the approved D-R3-4 limits?
- **Instrument:** `tests/migration/perf-3930.test.ts`. It refuses to measure unless the owner approved exactly this file
  (its SHA-256) and every file listed in §9 is unchanged.
- **Rule of change (FR-Q2):** any change to this protocol, the instrument or the analysis stops the run until the owner
  approves it in writing.

## 1. What is compared

| Side | Schema |
|---|---|
| Before | All migrations up to 3920 (what is on `main`) |
| After | The same, plus 3930 |

Both databases are copies of one database with the same history, then migrated by the Supabase CLI. Everything runs on
one computer, in the local disposable Supabase stack, with invented data. No hosted system, no Stripe, no AI.

## 2. Data

- 1,000 organisations with 24 months of history (free, packs, monthly and annual), made by `tests/migration/scale.ts` with
  a fixed seed: allowances, packs, generations, failures, refunds and disputes.
- In each batch, one PIF per session with 20 generated versions, for the calls on a long history.
- Final generation is switched on only inside these two disposable databases.

## 3. What is measured

One sample is the time from the application's side for one call as the service role, in its own transaction **including
the commit**, because 3930 checks rules at commit.

**A. The eleven D-R3-4 operations**, the same calls as in earlier stages: grant, admin adjustment, purchased hold, commit,
release, dispute hold, dispute release, refund, allocation, subscription hold, expiry.

**B. The calls that 3930 rewrites or guards** (twelve that exist on both sides, on a new PIF or on the long history):

| On a new PIF | On a PIF with 20 versions |
|---|---|
| preview; request for one credit; joining the active attempt; the same key again; commit with a credit; request for existing content; free revision; commit of a free revision; new copy; failure of a new copy | preview; request for one credit |

**C. Only with several sessions:** requests for different PIFs of **one** organisation at the same time.

**D. Only after 3930:** the new look-up of a request key (`generation_request_result`). It has no "before", so its whole
time counts as added and only the 5 ms limit applies.

## 4. Sizes

| | One session | Eight sessions |
|---|---|---|
| Cycles per batch | 400 | 50 per session, 400 in total |
| Warm-up, not recorded | first 10 | first 10 per session |
| Rounds | 4 | 4 |
| Samples per call and side, all rounds | 1,560 | 1,280 |

Purchased hold is timed twice per cycle, so it has twice as many.

## 5. Order and conditions

- Order of the sides in the four rounds: before–after, after–before, after–before, before–after. In each round, one
  session first, then eight.
- Before every batch: new connections and `vacuum analyze` on the measured database.
- Before every batch the computer must be quiet: at most 15 % processor use over two seconds, no other test, build or
  browser, no other active database query. It is checked up to six times, ten seconds apart. If it never is, the run stops.
- Cleaning and preparing between calls is never timed. That includes what the page does before a request: the
  completeness check and a new preview.

## 6. Analysis

- All recorded samples of the four rounds are taken together. Nothing is removed, including extreme values.
- p95 is the nearest-rank 95th percentile. p50 and p99 are reported for information.
- **Added time** = p95 after minus p95 before. **Added share** = added time divided by p95 before.

## 7. Decision

| Rule | Limit |
|---|---|
| Added time at p95 | at most 5 ms |
| Added share at p95 | at most 25 % (not for D) |

- **Pass:** every row of A, B, C and D is within its limits, with one and with eight sessions (49 rows), and the credit
  balances and credit lots reconcile on both sides.
- **Fail:** any row is outside. Every row is reported, also those that pass.
- **One run only.** A failed run is not repeated, and no row is measured again, without a written owner decision. If the
  run stops for a technical reason, it is reported as invalid, and a new one also needs the owner's approval.

Many calls take only a few milliseconds, so 25 % can be less than one millisecond. The limit is still applied unchanged.

## 8. What it does not show

- The time of the web application, the network, PostgREST or a hosted database. Each press of "Generate" now makes one
  more request for the look-up in D (two if the first attempt fails); only its database time is measured. A press that
  declares a correction also reads and reviews the PIF once more, with one more completeness check and preview.
- The time to apply the migration to a large database.
- Waiting of several people for the **same** PIF: 3930 changes that behaviour on purpose.

## 9. Frozen files

| File | SHA-256 |
|---|---|
| `tests/migration/perf-3930.test.ts` | `3d836487c263d5df9e9cd7747a2dfb06d65597e6b0a2115a71282918d66ad6ee` |
| `tests/migration/harness.ts` | `af88045bfbb0334400954641fd80f6ee3829a2c72a58446b86b3d65871a5fd09` |
| `tests/migration/scale.ts` | `02cb55338ce48e1dce8f297959bc0449396867547d11bfe7b0cf3ae03c6aad93` |
| `scripts/m7-template.sh` | `1608003ef237e852beacb727e4cfd43978d22679b6c1d84dd60d45bdb9db2daf` |
| `package-lock.json` | `24744de737f2c77994b8d0316436368a84644ee106ab226f7f115d7be2734075` |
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
| `supabase/migrations/20261225003930_generation_charging.sql` | `764940fc0f77162b455abe1077973900b194cf2637cbea1e8e0e0ef492396478` |

## 10. How it is run, after approval

```bash
bash scripts/m7-template.sh
```

```bash
WP3_PERF=measure WP3_PERF_APPROVED=<approved SHA-256 of this file> WP3_PERF_OUT=docs/reviews/evidence/wp3-perf M7_MIGRATION=1 npx vitest run --project migration tests/migration/perf-3930.test.ts
```

It stores `started.json`, every raw sample (`raw.json`) and `result.json`. A second run into the same place is refused.
