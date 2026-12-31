# Testing approach

All tests run in the cloud development container or CI against a **local** Supabase stack
(`npx supabase start`). No test touches a hosted project; the database helpers refuse any
non-local connection string.

| Layer | Where | What it proves |
|---|---|---|
| Unit (`npm run test:unit`) | `tests/unit/` | Materiality rules v1 (normalisation, hashes, spelling rule, change items, declarations), pricing and tax records, the AI prohibition, config validation, job signing, customer error wording |
| Database (`npm run test:db`) | `tests/integration/db/` | RLS and organisation isolation for every organisation-scoped table, roles, anonymous denial, service-only functions, immutability (ledger, versions, documents, history, audit), credit allocation (monthly, annual 60/12), entitlements (invoice paid / failed / refunded), purchases, refunds, adjustments, reconciliation, the charging decision (identical, minor, revert, corrections, material), failures, retries, dead jobs, leases, concurrency |
| Generation switch (`generation-gate.test.ts`) | `tests/integration/db/` | Generation off by default: nothing created or charged; re-render and requeue refused; foreign or unscanned documents rejected |
| Auth policy (`auth-policy.test.ts`) | `tests/integration/db/` | The Auth API itself rejects passwords under 12 characters |
| Contract (`app-layer.test.ts`) | `tests/integration/db/` | The TypeScript job runner and materiality module against the real SQL functions through the Supabase API |
| Records (`records.test.ts`, M2) | `tests/integration/db/` | Record set-up (seven sections, step 1 pre-filled), autosave conflicts, server revision bumps, wizard link validation, direct-write denial, viewer denial, change history, formulations and atomic ingredient saves, membership audit, completeness storage and the 18 draft rules per market, immutable ownership columns (migration 12), job claim ordering (migration 13) |
| Reliable autosave, WP1 (`autosave.test.ts`, `save-section.test.ts`, e2e `autosave.spec.ts`) | unit; local stack; production build | Save engine: one request at a time, an unknown result keeps the exact attempt, no sending after an identity change or closing. The real action with real sessions: every outcome, conditions R1 to R5 one by one, other user or organisation refused. Browser: aborted requests, lost replies, typing during a document check, Back, session end, sign-out and change of organisation |
| Generation retry, WP2 (`tests/unit/generation-status.test.ts`, `tests/integration/pdf/generation-retry.test.ts`, e2e `generation-retry.spec.ts`) | unit; local stack; production build | Status and credit rules from stored facts, every error code assigned, approved texts; retry after failure, cancellation and isolation with one credit and one version; parallel, stale and viewer requests; other organisations; unknown results; a withheld CPSR uploaded again. Reproduces the incorrect second credit (cases C1 and C2) and tests the temporary application safeguard. Also covers integrity failures beside an existing copy, PDFs when other information cannot be read, withheld PDFs, histories longer than the API's row limit, refresh announcements and empty replies (specification §15), and the withheld notice for every role and state, its end after a new upload, two attempts in a row, no offers while generation is off and no retry on an incomplete history (§16). In the browser, a trigger limited to the test's own organisation in the local database keeps the real worker away from attempts that must fail; the trigger and the generation switch are restored afterwards |
| Charging safeguards, WP3, migration 3930 (`tests/integration/db/generation-charging*.test.ts`, `tests/integration/jobs/migration-3930.test.ts`, `tests/integration/jobs/charging-old-new.test.ts` and `charging-decisions.test.ts` (old and new functions compared in databases of their own), `tests/unit/migration-3930-static.test.ts`, the WP3 part of `generation-retry.test.ts`, T-100 and T-101 in `pipeline.test.ts`, T-102 in e2e `generation-retry.spec.ts`) | unit; local stack; parallel connections; browser | One charge for the same product details; INV-1 to INV-8 for every writer; request keys and lost replies; the kind of credit; archived PIFs and deleted organisations; requeue without a new credit; closing of a stranded free attempt; no deadlock; migration, rollback and pre-check |
| Documents (`documents.test.ts`, M2) | `tests/integration/db/` | Upload intents, type and size limits, quota, scan outcomes, CPSR declaration and replacement, rejected replacements, deletion requests and `RETAINED`, audited downloads and integrity failures, data export and closure requests, retention policies |
| Storage (`tests/integration/storage/`, M2) | local Storage API and ClamAV | Promotion and byte-identical download, one-time upload URLs, EICAR rejected, type mismatch rejected, no scanner keeps files quarantined, signed CPSR bytes kept, the D20 guard (blocks overwrite, move and referenced delete even with the service key; normal operations still work), replacement keeps the original, tamper detection at download and export, export contents and authorisation |
| Completeness and wording (`completeness.test.ts`, `status-wording.test.ts`, M2) | `tests/unit/` | Presence-only checker; "supplied" impossible without a declared CPSR; unknown rules never pass. The assertion detector on labelled examples, all fixed status, CPSR, error and rule-guidance texts, and the text of every page and component |
| AI policy (`ai-gate.test.ts`, `config.test.ts`) | `tests/unit/` | Every document refused; every formulation category and field protected, also when pasted elsewhere; ordinary text not protected because of its origin; known detection limits; no product code outside `lib/ai` imports the pipeline or a provider; no assistant route; the configuration schema rejects AI on, or a provider other than the mock, in development, preview and production |
| AI retained code (M3) | `tests/unit/ai-*.test.ts` | The disconnected pipeline's parts: strict schemas, quote verification, injection detection, the stateless request with a fake `fetch`, content-free logs, cost arithmetic, consistency checks and the regulatory corpus |
| AI prohibition (`tests/integration/storage/ai.test.ts`) | local Supabase | Every uploadable document kind × every task × mock and live adapter (fake transport), with earlier consents: refused, no provider call, no read. The database refuses runs, results, extractions, evidence, cache reuse, `ai_*` jobs, jobs that name a document (also when an existing job is edited), consent and acceptance by itself. Accepted values and history intact; replaced evidence marked; a document's kind cannot change; suggestions can be rejected in the database (no customer screen does so); only owners and admins can withdraw a consent. The migration 3910 rollback is guarded and restores the original function bodies, permissions, trigger set and column settings. Synthetic data only |
| Billing (`billing.test.ts`, M4) | `tests/integration/db/` | The real webhook handlers, checkout and reconciliation code against the local database with an in-memory Stripe that signs events with real signatures: verification, packs, subscriptions, renewal, failure, annual, cancellation, refunds, disputes, out-of-order events, reconciliation, checkout creation and roles, price checks, privileges (`docs/billing/stripe.md` §8) |
| Stripe contract (`tests/integration/stripe/`, M4) | stripe-mock | Every Stripe API call the application makes is accepted by Stripe's official mock, which validates requests against the OpenAPI specification |
| PDF engine unit (`pdf.test.ts`, M5) | `tests/unit/` | HTML escaping (no markup or script injection), every section, CPSR referenced by package path and SHA-256, the selected market only, no safety or compliance assertion in fixed text or the rendered sample, concentrations as entered, claim categories, document order, safe package paths, package build, determinism, CSV-injection safety, missing originals refused, tampering detected |
| PDF rendering (`tests/integration/pdf/render.test.ts`, M5) | real Chromium | Cover, contents page numbers matching the actual pages, footer "Page N of M", outline, special characters and percentages, long product names, 160 ingredients, 60 documents, missing information, GB, NI and EU profiles |
| PDF conformance (`tests/integration/pdf/conformance.test.ts`, M6 Stage 3, D43/D44) | real Chromium, veraPDF (`verapdf/cli` v1.30.4), poppler | 8 fixtures (GB, NI, EU, multilingual, glyph coverage, stress, repeated headings, missing data) validated against PDF/UA-1 and PDF/A-2b in separate veraPDF runs; metadata and XMP identification, language, embedded Inter fonts only, tags (headings, tables, lists with `LBody`, links), contents links and outline equal to the printed page numbers, every accepted character mapped to its own Unicode value. Fails in CI without veraPDF |
| PDF golden and visual (`tests/integration/pdf/golden.test.ts`, M6 Stage 3) | real Chromium, poppler | Page count, contents numbers, outline, links, fonts, metadata, tag summary and text of every page against `tests/golden/pdf/*.json`; five pages of three fixtures rasterised at 50 dpi against PNG baselines (≤ 0.25 % of pixels may differ). Update with `npm run test:pdf:update-golden` and review |
| Writing systems and download names (`writing-systems.test.ts`, `pdf-conformance.test.ts`, M6 Stage 3) | `tests/unit/` | D44 accepted and refused characters, messages, CSV import by row and column, grapheme-safe truncation, visible code points for legacy text; N7 bidi and invisible characters, matching extensions, traversal and header injection; content-stream tokenizer, artifact marking, XMP |
| Legacy unsupported text, S3-U4 (`tests/unit/text-check.test.ts`, `tests/integration/pdf/text-safeguard.test.ts`, S3-U4 test in `tests/e2e/pif.spec.ts`) | unit; local stack; production build | Every printed field found with where to correct it; stored values unchanged; `confirmGeneration` refuses with `UNSUPPORTED_TEXT` and creates no job, reservation or version; field-level message and `aria-invalid` on the wizard step; Step 7 list and links; document source correction; the block clears once corrected; D37 still off |
| Generation pipeline (`tests/integration/pdf/pipeline.test.ts`, M5) | local Storage, ClamAV, Chromium and SQL | Complete fictional record with real uploads and the signed sample CPSR; charge preview and refused unconfirmed request; the real generation job; credit consumed on commit; identical regeneration free; free re-render; minor revision free; material change needs confirmation; export package with byte-identical originals, `sha256sum -c` and CMS signature verification inside the package; tampering fails the export |
| Performance (`tests/integration/pdf/performance.test.ts`, M5, D21) | real Chromium | Render and package times for typical and very large PIFs; each must stay under 20 s (the job lease is 45 s) |
| Eligibility and exports (`pdf-engine.test.ts`, M5) | `tests/integration/db/` | Each eligibility refusal creates and charges nothing; foreign documents and viewers refused; the CPSR declaration reset; export idempotency, roles, rate limit, lease check, failure on a dead job, download authorisation, RLS, no direct writes |
| End-to-end (`npm run test:e2e`) | `tests/e2e/` | M1: register → organisation created → dashboard → sign out → sign in; unauthenticated redirect; signed job routes; security headers. **M2 (`pif.spec.ts`):** business and Responsible Person, product, formulation with ingredients (original text kept), GB PIF wizard through seven steps with autosave and resume, CPSR upload → scan → declaration, byte-identical download, review with all statuses and no generate button, watermarked preview, CPSR replacement keeping the original and requiring a new declaration, no credit movement, audit entries; stale autosave refused; viewer read-only; another organisation sees only the not-found page. **AI prohibition (`ai.spec.ts`):** the former assistant address shows the not-found page; no AI link, control or consent form in the wizard or Settings; an earlier consent can be withdrawn; a value saved before the amendment stays in the record; public pages advertise no AI feature. **M5 (`generation.spec.ts`):** a realistic fictional product through the wizard with real uploads and the signed sample CPSR, claim categories, the charge shown and refused until confirmed, background generation, 1 credit consumed, PDF download matching its fingerprint, export package built and downloaded, every original verified against `SHA256SUMS` and the database, identical regeneration free |

**Milestone 6 Stage 1 (security):** `tests/integration/db/membership.test.ts` (SEC-H1 reproduction refused, no customer membership inserts, server-set ids and timestamps, invitations: hashed, admin-only, single use, expiry, revocation, intended confirmed user only, isolation); `tests/integration/db/rate-limit.test.ts` (limits, concurrency, no customer access); `tests/integration/db/auth-security.test.ts` (against local Supabase Auth: platform admin needs `aal2` via a real TOTP enrolment; other sessions revoked after a password change); storage tests for declared-versus-stored size and download filenames; unit tests `selection.test.ts`, `security-stage1.test.ts`; e2e `auth-security.spec.ts` (confirmation and reset through Mailpit, single-use links, no enumeration, session revocation, sign-in throttling, registration throttling with identical answers for existing and unknown addresses (closure review), cookie flags, organisation selection and invitation acceptance, CSP report-only header, nonces and violation reporting). E-mail confirmation is on, so every e2e registration confirms through Mailpit (`tests/e2e/support/auth.ts`).

**Stage 1 closure decisions (N1, N2, D49–D53):** e2e `auth-security.spec.ts` adds mail-scanner GETs that must not consume a link or sign anyone in, login CSRF (an attacker's confirmation and reset links opened by a signed-in victim), password change from an ordinary session (current password required, other sessions revoked), and a stolen session with a forged or copied `pif_recovery` marker; the CSP test now checks 22 public, error and signed-in pages for a nonce on every script and zero violations. Links are followed with `followLink` (open the confirm page, press the button, wait until the browser has left it). Unit `recovery-session.test.ts` (marker, AMR method and age); DB `action-limits.test.ts` (PIF package and GDPR data-export buckets separate, per organisation); `foundation.spec.ts` checks that a failed sign-in keeps the e-mail address but not the password.

**Milestone 6 Stage 2 (data integrity):** DB `integrity-guards.test.ts` (TRUNCATE refused for the server and, by trigger, the owner; audit, history and ledger rows unchangeable; two-session owner races; no PUBLIC EXECUTE in `app`, also for a new function; every foreign key indexed); `rls.test.ts` permission matrix (every table × six actors × four commands, probed in rolled-back transactions, compared with a declared matrix); `reconciliation.test.ts` (balances, ledger, reservations, settlement entries, purchased chain and generation outputs agree after a concurrent workload); storage `integrity-sweep.test.ts` (corrupted, missing and intact objects, rotation, orphan and stale-quarantine report, organisation scope, daily enqueue; D54 tiers, flagged-report-only, metrics, deadline). Archive integrity (Stage 2 follow-up): unit `archive-integrity.test.ts` (unexpected, missing, changed and forged files, SHA256SUMS, manifest, unsafe and duplicate paths, data-export layout) and the download checks in the pipeline and storage tests. Destructive probes always run inside a transaction that is rolled back.

**Explicit server reads (migration 3925, `20261224003925_service_role_explicit_reads.sql`):** unit `migration-3925-static.test.ts` (place in the order, the recorded checksums of the 45 other migrations, one REVOKE and one GRANT) and `service-role-reads-static.test.ts` (every public table, and every table that application code reads, has a stated `service_role` access; the closed tables are not named in application code); DB `migration-3925.test.ts` (effective, direct and column rights, grant options, PUBLIC and memberships; both known starting states; refused wrong states; nothing outside the scope changes; the guarded rollback; real reads through the Data API) and the `service_role` part of `rls.test.ts`. The manual test `tests/migration/clean-install-3925.test.ts` starts a second, disposable local project without automatic grants on ports 553xx, applies the 44 accepted migrations and then 3925 with the Supabase tool, and removes the project again. It needs no template and leaves the ordinary local database alone:

```bash
M7_MIGRATION=1 npx vitest run --project migration tests/migration/clean-install-3925.test.ts
```

Database tests impersonate roles the way PostgREST does: `set local role authenticated` with
`request.jwt.claims`, or `service_role`. Time-dependent tests (allowance periods) use
`app.clock_override`, writable only by the database owner; database test files therefore run
one at a time. Suites that exercise generation switch `app.feature_flags.pdf_generation` on for
their run and off afterwards. pgTAP is not used: a single runner covers SQL, the TypeScript contracts and real
concurrency (parallel connections).

Storage and E2E tests need the local malware scanner (development and CI only, D4):

```bash
docker run -d --name pif-clamav -p 127.0.0.1:3310:3310 clamav/clamav:stable
```

The Stripe contract test needs stripe-mock (no account, key or network):

```bash
docker run -d --name pif-stripe-mock -p 127.0.0.1:12111:12111 stripe/stripe-mock:latest
```

The billing email tests and every e2e registration (e-mail confirmation, Milestone 6 Stage 1) need
Supabase's Mailpit container (started by `npx supabase start`; do not exclude `mailpit`). They read delivered messages from its HTTP API on `127.0.0.1:54324`.

Local setup:

```bash
npm ci
npx supabase start
./scripts/local-env.sh
npm run lint && npm run format && npm run typecheck && npm test && npm run build && npm run test:e2e
```

PDF tests render with Chromium: CI installs Playwright's Chromium before the database tests, pulls the pinned veraPDF image and installs poppler-utils (`pdftotext`, `pdftoppm`). Set
`PDF_SAMPLE_DIR` to keep the sample PDFs, packages and `performance.json`; CI uploads them as the
`pif-samples` artifact. Playwright runs one worker, because some tests switch database-wide flags.

In containers with a preinstalled Chromium that differs from the project's Playwright version, set
`PW_CHROMIUM_PATH` to its executable. CI installs its own browser.

## Job reliability scenarios (Milestone 6 Stage 4)

The fault hooks in `lib/jobs/faults.ts` (`JOB_FAULTS`, refused at build time by
`scripts/check-no-faults.mjs`) drive real handlers against the local stack. Every scenario ends with
`assertJobInvariants()` (`tests/chaos/invariants.ts`): I1 no lost document, I2 no duplicate output,
I3 correct credit balances. Storage that cannot be reached is reported as an error, never as a
missing object.

| Scenario | Where | Runs |
|---|---|---|
| B2 worker killed before upload, after upload, after commit; upload killed after copy | `tests/integration/chaos/recovery.test.ts` | CI |
| B3 claim budget (30 s and 45 s jobs in a 50 s budget) | `tests/integration/jobs/claim-deadlines.test.ts` | CI |
| B4 lease expiry during commit; lock order, 200 concurrent iterations | `tests/integration/jobs/lock-order.test.ts` | CI |
| B5 Storage container stopped during generation, sweep and export | `tests/integration/chaos/recovery.test.ts` | CI |
| B6 REST paused while the runner reports | `tests/integration/chaos/recovery.test.ts`, `tests/integration/jobs/liveness.test.ts` | CI |
| B7 webhook storm, 50 events × 10 deliveries | `tests/integration/db/billing.test.ts` | CI |
| B9 recovery through ordinary dispatch, no cron | `tests/integration/jobs/liveness.test.ts` | CI |
| B10 hanging print, Chromium killed, `/tmp` full | `tests/integration/chaos/deadline.test.ts` | CI |
| R-1 recovery isolation: T1 to T21 of the specification and the ownership checks (Option A) | `tests/integration/jobs/recovery-isolation.test.ts`, `tests/unit/migration-3920-static.test.ts` | CI |
| B1 30-minute soak with random retryable faults | `tests/soak/b1-soak.test.ts` | manual |
| B8 generation storm, 100 organisations × 5 requests | `tests/soak/b8-generation-storm.test.ts` | manual |
| B11 export at the size cap | `tests/soak/b11-export-cap.test.ts` | manual |
| B12 billing at 5,000 organisations | `tests/soak/b12-billing-scale.test.ts` | manual |

`assertJobInvariants(orgs, { beforeSweep: true })` allows one temporary state, and only for a job recorded in
`app.job_recovery_failures`: its credit is still held and its generation still open. Every check after a sweep uses
the strict default. R-1 timing is manual: `M7_MIGRATION=1 npx vitest run --project migration
tests/migration/perf-r1-recovery.test.ts` (claim, recovery, sweep) and, with `M7_PERF_R1=1`, `perf-rev3.test.ts`
(the credit operations), after `scripts/m7-template.sh`.

The manual scenarios form the `soak` Vitest project, which only runs with `SOAK=1`
(`SOAK=1 npx vitest run --project soak tests/soak/<file>`). In GitHub they run only from the
`Soak and scale (manual)` workflow (`.github/workflows/soak.yml`, `workflow_dispatch`, no schedule, D58);
its header explains the expected Actions minutes. They switch final generation on in the local
test database only and switch it off afterwards (D37).
The workflow step sets `pipefail`, so a failing test run fails the step although its output is piped
through `tee` (S4-03).

B1 classifies every worker invocation (`classifyRun`, `addRun` in `tests/chaos/harness.ts`):
`ok`, `result_with_abnormal_exit`, `timeout`, `signal`, `abnormal_exit`, `no_result` or
`invalid_result`. Counters come only from a valid result line. A failed handler is counted as
`failed`, never as a broken invocation. A missing result line alone is not called a crash: the
outcome says why it is missing. Every unreported outcome is attributed to the runner log line that
explains it (`complete_failed`, `fail_failed`, `fail_stale_lease`), or counted as unexplained.
Invocations without a valid result are listed with a bounded, redacted stderr excerpt, and the test
fails if there are any (S4-04).

## Model evaluation (D26, not part of CI)

`tests/eval/model-eval.test.ts` scores the in-process mock on the synthetic documents in
`tests/fixtures/ai/eval` (regenerate with `node tests/fixtures/ai/eval/generate.mjs`) using the
production prompts, schemas and verification. The `eval` project exists only when `AI_EVAL` is set:

```bash
AI_EVAL=1 AI_EVAL_OUT=/tmp/eval.json npx vitest run --project eval   # in-process mock, no network
```

Live providers are blocked: the file has no live branch (ADR 0003, Amendment 1 to §3), and a unit
test checks that it imports only the mock.

## Stripe test mode (M4, not part of CI)

`tests/stripe-test-mode/run.test.ts` runs against a real Stripe **test-mode** account with test
clocks and test cards, and feeds the resulting events through the webhook handler
(`docs/billing/stripe.md` §9). The `stripe` project exists only when `STRIPE_TEST_MODE_RUN` is
set, and live keys are refused:

```bash
STRIPE_TEST_MODE_RUN=1 NODE_USE_ENV_PROXY=1 STRIPE_SECRET_KEY=sk_test_... npx vitest run --project stripe
```
