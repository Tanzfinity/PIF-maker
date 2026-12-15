# D20 — Compatibility assessment: database guard on `storage.objects`

**Date:** 2026-12-15 · **Milestone:** 2 · **Outcome:** guard adopted (migration
`20261215000900_storage_object_guard.sql`), with a kill switch and a permanent CI test. One residual
risk remains: hosted Supabase behaviour could not be tested (D16, no staging project).

## 1. Question

ADR 0003 makes uploaded originals immutable. The application never overwrites them: there is no
`upsert: true` (an ESLint rule bans it), keys come from the server, and originals are promoted by
copy and re-hash. D20 asked whether a **database trigger** on the Supabase-managed
`storage.objects` table can also block overwrite and delete for every API role, the service role
included, **without interfering with Supabase-managed operations**. The owner's instruction:
"Do not implement the trigger if it risks interfering with Supabase-managed operations."

## 2. Method

A spike ran on the local Supabase stack (CLI 3.6.0, Postgres 17, Storage API v1.106.5, file
backend). Temporary observer triggers recorded every row change that Storage makes on
`storage.objects`, together with `current_user`, `session_user` and the `role` setting, for each
Storage operation. Then the guard was installed and every operation was repeated. All temporary
objects (`zz_*` triggers, functions and buckets) were dropped afterwards.

## 3. What Storage does to `storage.objects`

| Storage operation | Row change | `role` setting during the change |
|---|---|---|
| Upload (new key), signed upload | `INSERT` | the API role (`service_role`, `authenticated` or `anon`) |
| Upload with `upsert: true` to an existing key | `INSERT … ON CONFLICT DO UPDATE`; `version` changes | API role |
| `update()` (replace bytes) | `UPDATE`; `version` changes | API role |
| `move()` / rename | `UPDATE` of `name` (and `bucket_id`), new `version` | API role |
| `copy()` | `INSERT` of the destination | API role |
| `remove()` | `DELETE` | API role |
| Download, `info`, `list`, signed URL creation | no row change | — |
| Storage start-up migrations and internal maintenance | various | `none` (no API role) |

A blocked upsert leaves no orphaned bytes. Storage writes the file under a new version and
records it only if the database row succeeds.

## 4. The guard

`app.guard_storage_object()`, `BEFORE UPDATE OR DELETE` on `storage.objects`:

- applies only when the `role` setting is `anon`, `authenticated` or `service_role`, and the
  owner-only flag `app.feature_flags.storage_object_guard` is on;
- blocks an `UPDATE` in the `documents` or `generated` buckets that changes `version`, `name` or
  `bucket_id` (overwrite, replace, move, rename): `IMMUTABLE_OBJECT`;
- blocks moving any object **into** a protected bucket (this would bypass scan and promotion):
  `IMMUTABLE_OBJECT`;
- blocks `DELETE` of a protected object that a `pif_documents` row still points at:
  `OBJECT_REFERENCED`. Unreferenced objects (for example a failed promotion) can still be removed;
- reads rows through `to_jsonb`, so a column that Storage adds or renames later does not break it;
- does not touch the `quarantine` or `exports` buckets.

## 5. Results (all executed locally, and kept as CI tests in `tests/integration/storage/storage.test.ts`)

| Check | Result |
|---|---|
| Overwrite (`upsert`) of a stored original with the **service key** | refused; bytes unchanged |
| `update()` / `move()` of a stored original with the service key | refused; bytes unchanged |
| `remove()` of a referenced original with the service key | refused; object still there |
| Customer (`authenticated`) direct Storage access to any bucket | refused by Storage RLS (no policies grant it) |
| New uploads, signed uploads into quarantine | work |
| Promotion: `copy()` quarantine → documents, re-read and re-hash | works |
| Removal of the quarantine staging copy after promotion | works |
| Signed download URLs, `info`, `list` | work |
| Removal of an unreferenced object in a protected bucket | works |
| Replacement of a CPSR (new object, new key) | works; the original's bytes and SHA-256 are unchanged |
| Storage restart with the trigger installed (its start-up migrations ran) | works |
| Internal Storage connection (`role = none`) updating and deleting rows | not affected |
| Tamper detection when the guard is switched off by the owner and an object is overwritten | detected at download and at export (`integrity_failed`, audit entry, download refused) |

## 6. Decision and safeguards

The guard is compatible with every Storage operation the platform uses and with Storage's own
maintenance in the local stack. It has been **adopted**, with these safeguards:

1. **Scope:** only API roles, so Supabase's internal operations are never blocked.
2. **Kill switch:** `storage_object_guard` in `app.feature_flags`, writable only by the database
   owner. If a future Storage upgrade proves incompatible, the owner can switch it off without a
   deployment. The application-layer controls (no upsert, server keys, copy and re-hash, integrity
   check before every download and export) still apply.
3. **Permanent tests:** the CI suite checks both that the guard blocks and that the operations we
   rely on still work, so an incompatible Storage version fails CI before it reaches users.

## 7. Residual risk and what remains to verify

- **Hosted Supabase was not tested.** No staging project exists (D16: no paid accounts without
  approval). Before production, repeat §5 against a staging project in Frankfurt, including a
  Storage version upgrade.
- **Supabase may change Storage internals** (for example, how upsert is implemented). The CI tests
  catch this for the local stack version. Pin and review the Storage version when upgrading.
- The guard does not protect the storage backend itself (for example, S3 objects changed outside
  Storage). The SHA-256 integrity check at download and export covers that case.
