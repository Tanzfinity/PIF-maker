# Milestone 5 report — PDF generation engine

- **Date:** 2026-12-15
- **Branch:** `claude/trusting-newton-z6kose`
- **Status:** implemented and tested; **awaiting your review**. Milestone 6 has not been started.
- **Final generation is still switched off** in the database (D37). Tests switch it on only for
  their own run against the local stack and switch it off afterwards.

Design reference: `docs/architecture/pdf-engine.md`. Decision record:
`docs/decisions/0005-final-generation-eligibility.md`.

## 1. Restrictions kept

| Restriction | How it was kept |
|---|---|
| Stripe test mode only, no live payments | Milestone 5 makes no Stripe calls. Credits in tests come from the existing test-mode grant path. |
| AI disabled for real documents | Nothing in Milestone 5 calls AI. The renderer and packager read only stored data. |
| No production deployment | Nothing was deployed. Everything ran in the cloud container and GitHub Actions. |
| No paid infrastructure or services | No new service. Chromium, Inter (OFL font), fflate and unpdf are free. The CI artifact with sample outputs (about 3 MB a run, kept 30 days) uses the repository's included Actions storage. |
| No irreversible deletion | Nothing is deleted. Generated PDFs and packages are written without overwrite and protected by the D20 guard. |
| Prices and credit rules unchanged | No change to pricing, allocation or charging rules. The only charging-path change is an extra eligibility refusal before anything is charged. |
| Regulatory profiles remain drafts | The PIF prints the profile's draft status and a statement that its rules await professional review. |

## 2. Implementation summary

| Area | What was built |
|---|---|
| Snapshot | `pif-snapshot-v1`. An immutable copy of everything a PIF shows, built from the database at request time and stored on the version. Re-renders reproduce the same content. |
| Template | `pif-template-v1`. Cover, contents page with real page numbers, and 11 sections (product; RP and manufacturer; market and profile; formula; manufacture and GMP; CPSR and safety documents; claims; animal testing; document index; completeness record; version information). Footer "Page N of M", PDF outline, tagged PDF, embedded fonts. |
| Renderer | Chromium through `playwright-core`. JavaScript off, offline, every request blocked, strict CSP. Two passes so the contents page numbers are exact. The PDF is checked (header, pages, cover, all sections) before it is stored. |
| Eligibility | Enforced in `request_generation` (ADR 0005): fresh completeness check, documentation supplied, CPSR declared and included, snapshot matching the market, profile and documents, all documents fingerprinted. A refusal creates and charges nothing. |
| Generation job | Re-hashes the CPSR, renders, stores immutably, commits with render metadata. Retries reuse an already stored PDF. Failures release the credit (existing engine). |
| Export package | ZIP with the PDF, every original byte-identical (the CPSR as its own file), document index (CSV-injection safe), metadata, README, `manifest.json` and `SHA256SUMS`. Every original is re-hashed first. The ZIP is unpacked and verified before storage. 50 MiB limit (D34). |
| UI | **Step 7:** shows the server's plan (what is missing, outcome, itemised changes, optional correction declarations, an explicit "I confirm … 1 PIF credit" box). **New Versions and downloads page:** each version and rendition, PDF download, export package request and download, free re-render, and messages for failures in progress. **Step 6:** claim-category checkboxes (D33). **Library:** link to versions. |
| Fix (existing bug) | A CPSR declaration reset after a declared formulation correction left the document marked as declared. The customer could not re-declare and the record could never become eligible again. Fixed with a trigger in migration 1900. |
| Fix (existing UX bug) | Download buttons stayed disabled after a download because the action redirected to the file. Download actions now return the signed link and the browser opens it. |

## 3. PDF architecture and rendering approach

Full detail is in `docs/architecture/pdf-engine.md` §§1–5. In short:

- **HTML to PDF in headless Chromium:**
  - Chosen for reliable typography, tables, repeated table headers, controlled page breaks, a
    tagged PDF and an outline.
  - The template is plain server-generated HTML. Every customer value is escaped by construction.
  - Fonts are embedded from the repository, so output does not depend on the host.
    *Correction (M6 Stage 3, 2026-12-16): this was true for the page body only. The page footer
    used a host font, written as Type 3. Since Stage 3 the footer embeds Inter too, and a test
    checks that only embedded Inter fonts occur.*
- **Two jobs, not one:**
  - Rendering and packaging are separate background jobs, each with a 45-second lease.
  - Both are dispatched immediately; correctness does not depend on cron.
- **Originals:**
  - Originals are never opened for rendering, rewritten, merged or embedded.
  - The PDF lists each one with its package path and SHA-256.
  - The package carries the bytes.

## 4. Database migrations

One migration: `supabase/migrations/20261215001900_pdf_engine.sql`.

| Change | Purpose |
|---|---|
| `app.completeness_checks` (internal) and redefined `record_completeness` | Record when completeness was checked, for the freshness rule |
| `app.generation_ineligibility(...)` | The eligibility rules (six reasons) |
| `request_generation` (redefined wrapper) | Order: role → switch → idempotent replay → documents → eligibility → existing charging logic (unchanged) |
| `app.on_cpsr_declaration_reset` trigger | The declaration-reset fix above |
| `app.start_generation_job` | Generation lease 120 s → **45 s** (D21) |
| `pif_documents.render_metadata`; `commit_generation(..., p_render)` | Render metadata; audit `pif.generated` |
| `export_status` enum, `public.pif_exports` table (RLS: members read; only the worker writes) | Export packages. One live package per PDF rendition. |
| `request_pif_export`, `record_pif_export`, `authorise_pif_package_download` | Request (viewer or above, idempotent, rate limited), record (lease-checked), download (re-hashed, audited) |
| `app.on_job_dead` (extended) | A dead export job marks its export failed |

All new functions are `SECURITY DEFINER` with `search_path = ''` and can be executed by the
service role only. The migration does not touch the generation switch; a test enforces this.

The schema now has **37 public tables** (`docs/database/schema.md`). The RLS sweep covers
`pif_exports`.

## 5. Generation and credit-engine test results

All results below were **executed**: locally in this container and in CI (§9).

| Suite | Result |
|---|---|
| Unit (`npm run test:unit`) | **167 passed** (19 files), including 15 new PDF tests |
| Database, storage and PDF (`npm run test:db`) | **237 passed** (16 files), including 15 new eligibility and export tests, 7 renderer tests, 7 pipeline tests and the performance test |
| End-to-end (`npm run test:e2e`) | **11 passed**, including the new acceptance journey |
| Lint, format, typecheck, production build | Pass |

How each credit rule is proven:

| Approved rule | Test |
|---|---|
| New eligible major version costs 1 credit, only after confirmation | `pipeline.test.ts` ("a new major version needs explicit confirmation…"), `generation.spec.ts` (unconfirmed click refused, balance unchanged), `generation.test.ts` ("First generation needs explicit confirmation and one credit") |
| Credit consumed only when the PDF is committed | `pipeline.test.ts` (held 1 until the job commits, then consumed), `generation.test.ts` ("a commit with a stale lease is rejected and does not consume") |
| Identical regeneration is free and creates nothing | `pipeline.test.ts`, `generation.spec.ts`, `generation.test.ts` |
| Minor revisions are free | `pipeline.test.ts` (description change → v1.1, no credit), `generation.test.ts` |
| Corrections are free | `generation.test.ts` ("corrections (automatic spelling or declared with a reason) are free…") |
| A material change needs a new confirmation | `pipeline.test.ts` (new claim category → `credit`, refused without confirmation) |
| Previously paid versions re-render free | `pipeline.test.ts` (rendition 2, no credit), `generation.test.ts` |
| Technical failures restore reserved credits | `generation.test.ts` ("a dead job restores the credit…", "a non-retryable failure goes straight to dead and releases the credit") |
| No double charge under concurrency | `generation.test.ts` (20 parallel requests with 1 credit → exactly one; the same request 10 times → one reservation) |
| Ineligible records charge nothing | `pdf-engine.test.ts`: six refusal tests, each asserting no version and an unchanged balance |

One existing test was corrected, not weakened: "the same request submitted 10 times". Its helper
attached a new CPSR on each of the 10 parallel calls, so the requests were no longer identical.
The record is now prepared once before the parallel calls. The assertion (exactly one
reservation) is unchanged.

## 6. Sample final PDF and export

Fictional data only. The files are in the repository at `docs/reviews/milestone-5-samples/`, and
CI uploads the same kinds of file as the `pif-samples` artifact on every run.

| File | What it is |
|---|---|
| `e2e-PIF-v1.0-GB.pdf` | The PIF produced by the end-to-end journey through the real wizard (8 pages) |
| `e2e-PIF-package-v1.0.zip` | Its export package |
| `pipeline-PIF-v1.0-GB.pdf`, `pipeline-PIF-package-v1.0.zip` | The PIF and package from the integration pipeline (all 8 supporting documents) |
| `sample-GB.pdf`, `sample-NI.pdf`, `sample-EU.pdf` | The same fictional product under each market profile |
| `sample-long-formula-and-names.pdf` | A very long product name, 160 ingredients and special characters (pagination stress) |
| `performance-*.json`, `pipeline-timings-*.json` | Measured times (§8) |

Checked by eye at page level: the cover, the contents and the document index and completeness
pages are clean, aligned and printable on A4. The samples are for your review and for review by a
qualified professional. The template wording has **not** had professional review yet.

## 7. CPSR preservation evidence

On `pipeline-PIF-package-v1.0.zip` in this repository:

```
$ sha256sum -c SHA256SUMS                       → all 13 files: OK
$ sha256sum originals/cpsr/…CPSR — Calendula & Oat Night Balm (signed).pdf
  fb14abc4293eaf982f0ba2cc67b1f3cd3ca9d3a9b707ef7ee72809e518fa3339
$ sha256sum tests/fixtures/pif/sample-cpsr-signed.pdf   (the uploaded original)
  fb14abc4293eaf982f0ba2cc67b1f3cd3ca9d3a9b707ef7ee72809e518fa3339   identical
$ openssl cms -verify … (signature extracted from the packaged CPSR)
  CMS Verification successful
```

- **The signed byte ranges** cover the whole file except the signature placeholder, so any
  change to the CPSR would break the signature. The signer is a fictional test certificate
  ("Dr Imogen Vale (fictional test assessor)"). It was generated by
  `tests/fixtures/pif/make-fixtures.mjs`, and its key was discarded.
- **The same checks run automatically:**
  - `pipeline.test.ts` checks byte identity of every original, runs `sha256sum -c` and the
    `openssl cms -verify` check above, and confirms a tampered original fails the export with
    `INTEGRITY_FAILED`.
  - `generation.spec.ts` checks every downloaded file against `SHA256SUMS` and against the
    fingerprints in the database.
- **The PIF PDF** names the CPSR's package location and SHA-256 on the cover and in section 6, and
  states that the CPSR is not reproduced. No CPSR content appears in the PDF.
- **The CPSR is never modified, re-saved, merged or embedded.** The code only reads, hashes and
  copies it.

## 8. Performance and execution time (D21)

D21 is **resolved, for your acceptance**: two jobs with 45-second leases inside the 50-second
worker budget (`docs/architecture/pdf-engine.md` §6).

The cloud container has 4 CPUs; "1 CPU" means the process was pinned to one core with `taskset`.

| Case | Pages | 4 CPUs | 1 CPU |
|---|---:|---:|---:|
| Typical PIF (18 ingredients, 10 documents) | 9 | 1.3 s | 2.1 s |
| 160 ingredients | 18 | 1.5 s | 2.3 s |
| 60 documents | 16 | 1.4 s | 2.1 s |
| 300 ingredients and 120 documents | 40 | 2.8 s | 3.7 s |
| Package build, 40 × 1 MiB originals (42 MB ZIP) | — | 0.26 s | 0.28 s |
| Whole generation job (load, CPSR re-hash, render, store, commit) | 9 | 1.5 s | 2.7 s |
| Whole export job (re-hash all, build, verify, store) | — | 0.2 s | 0.2 s |

Times include Chromium start-up. The performance test fails any render over 20 s.

**Not yet measured: Chromium on Vercel (D36).** It needs a preview deployment, which needs your
approval.

## 9. GitHub CI evidence

| Run | Commit | Result | Notes |
|---|---|---|---|
| [49639328038](https://github.com/tanzfinity/pif-maker/actions/runs/49639328038) | `de6d019` (all Milestone 5 code and tests) | **success** | Every step passed: lint, format, typecheck, unit, Chromium install, database/storage/PDF tests, build, E2E, sample upload |
| 49640558533 | `27b4f15` (docs) | cancelled | Replaced by the next push (format fix to four JSON sample files) |
| 49640629171 | `9fb32b3` | cancelled | Replaced by the push of this report |
| [49641031240](https://github.com/tanzfinity/pif-maker/actions/runs/49641031240) | `0d05fd3` (all of Milestone 5, report included) | **success** | Final run, see §9a |

### 9a. Final run

Run [49641031240](https://github.com/tanzfinity/pif-maker/actions/runs/49641031240) on `0d05fd3`:
**success**. Every step passed: lint, format and typecheck; unit tests; local Supabase with all
migrations; ClamAV; Chromium install; database, storage and PDF tests (including the pipeline
and performance tests); production build; end-to-end tests (including the acceptance journey);
and the `pif-samples` artifact upload (1.3 MB of synthetic sample PDFs, packages and timings
from that run). Later documentation-only commits are covered by their own runs.

## 10. Defects found and fixed during the milestone

| Defect | Fix |
|---|---|
| CPSR declaration reset left the document declared (re-declaration refused; record stuck) | Trigger in migration 1900; test in `pdf-engine.test.ts` |
| Download buttons stuck disabled after a download (Milestone 2 behaviour) | Download actions return the link; the form opens it |
| Document-set comparison in eligibility mismatched (column aliasing) | Rewritten with explicit aliases; covered by the snapshot-mismatch tests |
| Renderer: OpenType alternates and automatic hyphenation broke the PDF text layer (search and copy) | Alternates disabled, manual hyphenation; renderer tests extract and check text |
| A function name clashed with the existing data-export download | Renamed to `authorise_pif_package_download` |
| Concurrency test helper raced (see §5) | Test set-up corrected; assertion unchanged |

## 11. Outstanding decisions and risks

**Decisions (none made on your behalf):**

| # | Question | Recommendation | Blocks |
|---|---|---|---|
| D21 | Generation time vs worker budget | Accept the two-job design (§8) | — |
| D33 | Claim categories (material) | Confirm or edit the provisional list of 10 | Launch |
| D34 | Package size limit | Confirm 50 MiB | Launch |
| D35 | PDF file attachments | Keep originals in the package only | — |
| D36 | Chromium on Vercel | Approve a preview-deployment spike | Switching generation on in a hosted environment |
| D37 | Switching final generation on | After D36, professional review of the template and profiles, and the launch items | Launch |
| D38 | Export package retention | Expire packages after about 30 days; they can be rebuilt | Launch (storage cost) |
| D15 | Licensed professional sample CPSR | Still open; the fictional self-signed sample is used as instructed | Milestone 6 golden PIF |

Earlier open items are unchanged: D30, D31 and T1–T10 (live payments), D5, D7, D29, D25, D11 and
D26 (AI activation).

**Risks:**

- **Serverless Chromium is unproven here (D36).** Cold start and the function size limit are the
  usual problems. The fallback (a longer `maxDuration`) is free, but untested.
- **Chromium's process sandbox is off** (normal in containers). The mitigations are JavaScript off,
  offline, all requests blocked, escaped input and a strict CSP. The D36 spike should recheck it.
- **Signatures are detected, not validated.** The PIF says a signature "was detected" and that its
  validity was not checked. Validating signatures would need trust lists and a separate decision.
- **The template wording and regulatory profiles have no professional review yet.** The PIF says so
  on its pages. A qualified professional must review the template before launch.
- **Visual regression and PDF/A** are not tested yet. Structure, text, page numbers and the
  outline are. Both move to Milestone 6.
- **Text-layer quirk:** with Inter, a right double quote (”) can extract as ˮ when the text is
  copied. The printed glyph is correct.
- **Storage growth from packages** (D38).
- **Admin visibility of failed generation and export jobs** is not built yet. It belongs to the
  Platform Admin Console (§12).

## 12. Launch roadmap

1. **Milestone 6: Quality assurance.** Includes the golden PIF across all markets, visual snapshot
   tests and PDF/A, the D36 spike if approved, OWASP review, soak and chaos tests, and a backup
   restore drill.
2. **Platform Admin Console: mandatory before launch.** Users and organisations, subscriptions,
   payments, refunds and disputes, purchased credits and audited adjustments, generation volume,
   failed and dead generation and export jobs with retry, integrity failures, AI usage and cost,
   storage, billing review flags, data requests and application errors. Recorded in
   `docs/architecture/implementation-plan.md`.
3. **Milestone 7: Commercial launch.** Requires the admin console, legal review (D30), emails
   (D31), the tax decisions (T1–T10), professional regulatory review, and your explicit approval
   for live payments, AI activation, switching generation on (D37) and any production deployment.

## 13. Stop

Milestone 5 is complete. Milestone 6 will not start until you have reviewed and explicitly
approved Milestone 5.
