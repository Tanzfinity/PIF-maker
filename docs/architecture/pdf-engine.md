# PDF engine and export packages (Milestone 5)

Status: implemented and tested locally and in CI. **Final generation stays switched off in the
database** (`app.feature_flags.pdf_generation`). Switching it on is the owner's decision (§9).

Related: ADR 0003 (charging and preservation), ADR 0004 (corrections),
[ADR 0005](../decisions/0005-final-generation-eligibility.md) (eligibility), `docs/billing/credit-engine.md`.

## 1. Flow

```
Step 7 (planGeneration)          read-only: completeness, snapshot, change items, preview_generation
   │  customer sees outcome, changes and charge; ticks "I confirm … 1 PIF credit"
   ▼
generatePif → confirmGeneration  rebuilds everything server-side, request_generation
   │  database: role → gate → idempotent replay → documents → ELIGIBILITY → classification
   │            → reserve 1 credit (only for a confirmed new major version) → enqueue job
   ▼
job pif_generation (45 s lease)  verify CPSR bytes → render (Chromium, 2 passes) → verify PDF
   │                             → write generated/{org}/{record}/{version}/{genId}.pdf (no overwrite)
   ▼
commit_generation                document row (sha256, size, render metadata), consume credit, audit
   │
   ▼
Versions page                    download PDF (re-hashed first), free re-render, export package
   │
   ▼
job pif_export (45 s lease)      re-hash PDF and EVERY original → build ZIP → verify ZIP
                                 → write generated/…/package-{exportId}.zip → record_pif_export
```

A failure at any point before `commit_generation` leaves no version charged: a dead job releases
the reservation (`app.on_job_dead`, unchanged from Milestone 1), and the customer can retry
without a second charge.

## 2. What the PIF PDF contains

Cover; contents page with page numbers; then 11 sections (`lib/pdf/template.ts`, `SECTIONS`):

1. Product identification and description
2. Responsible Person and manufacturer
3. Market and regulatory profile (selected market, profile name, version, **draft** status, legal basis)
4. Product formula (INCI, trade name, CAS, concentration **as entered with unit**, function, supplier)
5. Method of manufacture and GMP
6. CPSR and safety documentation: CPSR file name, assessor, declaration, signature detection,
   SHA-256, and its **location in the export package**; the CPSR itself is never reproduced
7. Proof of claimed effects (claim categories, claims, evidence documents)
8. Animal testing information
9. Supporting document index (every document: kind, file name, source, upload date, size,
   signature status, package path and SHA-256)
10. Documentation completeness record (presence only, with the explicit statement that it is not
    a review or verification)
11. Version and generation information (version, rendition, charge type, content and material
    hashes, rules, template, snapshot version, version history)

Every page has a footer: product, market, version, "Page N of M". The PDF has an outline
(bookmarks) and is tagged. Fixed wording (`PIF_FIXED_TEXT`) states that the platform checked
presence only, did not verify the product, formula, claims or CPSR, and is not a certificate; the
assertion detector (`findStatusAssertions`) runs over this text and over the rendered sample in
unit tests.

**Display rules (Milestone 5 corrections).**
- **Concentrations** print the customer's value exactly as typed. When the value already ends
  with the recorded unit ("<0.03 %" with unit "%", "5.00 % w/w" with "% w/w"), the unit is not
  printed again. When it ends with part of the unit ("4 %" with "% w/w"), only the rest is added.
  When it ends with a different unit, the recorded unit follows in brackets ("0.2 % (ppm)").
  Display only (`formatConcentration`): stored data and snapshots are never changed.
- **Cover status:** "Final PIF generated — required blocking documentation supplied. This is not
  a compliance or safety determination." Section 3 uses the same wording. It describes generation
  eligibility (ADR 0005) and nothing more; the detailed disclaimers are unchanged.
- **Identifiers:** the cover and section 11 show the **PIF reference** (the record; the same for
  every version) and the **Version identifier** (this version only) as separate rows, each with a
  one-line explanation.
- **Paths and check identifiers** may break only after "/", "_", "-" or "." (a zero-width
  `<wbr>`, which adds nothing to the text layer), so they are not cut mid-word and stay
  searchable. SHA-256 fingerprints may still break anywhere. The completeness table has fixed
  column widths so the longest identifiers fit on one line.
- **Notification reference** (section 1) is labelled with the market's system (SCPN for GB, CPNP
  for NI and EU) only when the customer has confirmed it; otherwise it is shown as entered under a
  neutral label. Snapshots taken earlier keep the generic label
  (`docs/compliance/market-specific-data.md` §1).
- **Completeness messages** use singular and plural correctly ("1 ingredient", "2 ingredients")
  and, under D39, count recognised quantified concentrations such as "<0.03 %" as supplied
  (`docs/compliance/market-specific-data.md` §2).

Missing optional information is shown as "Not provided", never invented. Incomplete records
cannot be generated at all (§4); the watermarked **draft preview** remains for them.

## 3. Rendering approach

- **Input:** an immutable, versioned snapshot (`pif-snapshot-v1`, `lib/pif/snapshot.ts`) stored on
  the `pif_versions` row when the version is requested. The renderer reads nothing else about the
  product, so a re-render of an old version is identical in content.
- **HTML template** (`lib/pdf/template.ts`, `pif-template-v1`): every value is escaped by the `h`
  tagged template (`lib/pdf/html.ts`). Fonts (Inter 4.1, OFL) are embedded as data URIs from
  `templates/pif/fonts`; OpenType alternates that break text extraction are disabled.
- **Chromium** via `playwright-core` (`lib/pdf/render.ts`): JavaScript disabled, offline context,
  every network request aborted, and a CSP of `default-src 'none'`. A4, fixed margins, print CSS
  with controlled page breaks (`break-inside: avoid` on rows and document entries, repeated table
  headers).
- **Two passes:** the first render finds the page on which each section starts (searching after
  the contents page, which is page 3 when a very long product name makes the cover two pages);
  the second prints those numbers in the contents page. Numbers use fixed-width digits, so pagination does not
  move; if it ever did, a third pass settles it.
- **Verification before storage:** `%PDF-` header, at least 3 pages, cover text, every section
  heading found. Otherwise the job fails permanently (no charge).
- **Render metadata** is stored on the document: template, snapshot version, renderer and
  Chromium version, time, pages, passes, duration.

## 4. Eligibility (server-side, ADR 0005)

`request_generation` refuses with `NOT_ELIGIBLE: <reason>` and creates nothing when:

| Reason | Meaning |
|---|---|
| `stale_completeness` | The record, a section, the formulation, an ingredient, the RP or a document changed after the last completeness check |
| `documentation_incomplete` | Not "All required documentation supplied" (which already requires a declared CPSR) |
| `cpsr_not_declared` | The CPSR declaration is not confirmed |
| `cpsr_not_included` | The current declared CPSR is not among the version's documents |
| `snapshot_mismatch` | The snapshot's market, regulatory profile or version, or its document list, differs from the record and the request |
| `documents_unavailable` | A referenced document has no fingerprint or has a deletion request |

Also enforced: organisation ownership and role (editor or above), documents belonging to the
record (`INVALID_DOCUMENTS`), the generation gate, the classification token and explicit charge
confirmation (`CONFIRMATION_REQUIRED`), and the CPSR bytes re-hashed by the job before rendering.

## 5. CPSR and originals

- Originals are never modified, merged, re-saved or embedded into the PIF PDF. The PDF references
  them; the export package carries them as separate files.
- **Package layout** (`lib/pdf/package.ts`, `pif-package-v1`):

```
PIF-v1.0-<product>.pdf
originals/cpsr/<id8>-<original filename>       byte-identical signed CPSR
originals/<kind>/<id8>-<original filename>     every other referenced document
document-index.csv                             one line per file (CSV-injection safe)
metadata.json                                  version, generation, market, profile, hashes, CPSR path
README.txt                                     what the package is and how to check it
manifest.json                                  path, SHA-256, size, role and source of every file
SHA256SUMS                                     `sha256sum -c SHA256SUMS` format
```

- Before packaging, the job re-reads and re-hashes the PDF and **every** original and compares
  them with the database and the snapshot; any mismatch fails the export permanently, marks the
  document `integrity_failed` and records an integrity check. After building, the ZIP is unpacked
  and checked (`lib/storage/archive.ts`) before it is stored: every manifest file present and
  matching, nothing unlisted, no duplicate or unsafe paths, SHA256SUMS covering every other entry,
  and the PDF and every original carrying exactly the snapshot's SHA-256. The same check runs on the
  stored bytes, with the snapshot compared to each document record, before every download link.
- The pipeline test proves byte identity with the uploaded fixture, runs `sha256sum -c`, and
  verifies the sample CPSR's CMS signature with `openssl cms -verify` inside the package.
- Packages are stored in the private `generated` bucket (no overwrite or delete), downloaded only
  through a 60-second signed URL issued after re-hashing (`authorise_pif_package_download`).

## 6. D21: execution limits (resolved, proposal for approval)

**Problem:** the original generation job timeout (120 s) exceeded the worker run budget (50 s).

**Resolution:** generation and packaging are two separate jobs, each with a **45-second lease**,
inside the 50-second worker budget of a 60-second Vercel function. Neither job depends on cron
frequency: both are dispatched immediately on request; the five-minute backstop only recovers
expired leases. A job that overruns loses its lease, is retried (3 attempts), and a dead job
releases the reserved credit or marks the export failed.

**Measured** (`tests/integration/pdf/performance.test.ts`, local container; CI repeats it):

| Case | Pages | 4 CPUs | 1 CPU (`taskset -c 0`) |
|---|---:|---:|---:|
| Typical (18 ingredients, 10 documents) | 9 | 1.3 s | 2.1 s |
| 160 ingredients | 18 | 1.5 s | 2.3 s |
| 60 documents | 16 | 1.4 s | 2.1 s |
| 300 ingredients, 120 documents | 40 | 2.8 s | 3.7 s |
| Package: 40 × 1 MiB originals (42 MB ZIP) | — | 0.26 s | 0.28 s |
| Full generation job (load, verify CPSR, render, store, commit) | 9 | 1.5 s | 2.7 s |

Times include Chromium start-up. The test fails above 20 s, leaving over half the lease free.
Package size is capped at 50 MiB (D34, provisional), the per-object limit of Supabase Storage.

**Not yet measured:** Chromium on Vercel itself (D36). A serverless Chromium build
(for example `@sparticuz/chromium`) is the usual route and is free, but it needs a preview
deployment spike, which needs your approval. If cold starts were too slow, the fallback within
current infrastructure is a longer `maxDuration` for the job route (up to 300 s on all plans),
not a paid queue.

## 7. Charging (unchanged rules)

Exactly the approved rules: a new eligible **major** version costs 1 credit after explicit
confirmation; identical content creates nothing and costs nothing; minor revisions and declared
or automatic corrections are free; re-renders of a generated version are free (subject to the
existing daily fair-use limit); downloads and export packages are always free; a technical failure
releases the reservation. Credits are consumed only in `commit_generation`.

## 8. Code map

| Area | Files |
|---|---|
| Snapshot | `lib/pif/snapshot.ts`, `lib/pif/claims.ts` |
| Plan and confirm | `lib/pif/generation.ts`, `app/(dashboard)/dashboard/_actions/generation.ts`, `components/pif/generate-card.tsx` |
| Template and render | `lib/pdf/html.ts`, `lib/pdf/template.ts`, `lib/pdf/render.ts`, `templates/pif/fonts/` |
| Jobs | `lib/pdf/generate.ts`, `lib/pdf/package.ts`, `lib/pdf/jobs.ts`, `lib/jobs/handlers.ts` |
| Database | `supabase/migrations/20261215001900_pdf_engine.sql` |
| UI | step 7, `app/(dashboard)/dashboard/pifs/[recordId]/versions/page.tsx`, PIF Library |
| Tests | `tests/unit/pdf.test.ts`, `tests/integration/pdf/*`, `tests/integration/db/pdf-engine.test.ts`, `tests/e2e/generation.spec.ts` |
| Fixtures | `tests/fixtures/pif/` (fictional; `make-fixtures.mjs` regenerates the signed sample CPSR with a throwaway certificate) |

## 9. Switching generation on

Generation remains off in every migration (a test enforces that no migration after 0800 mentions
the switch). Tests switch it on only for their own run against the local stack. Switching it on
in any hosted environment requires: owner approval; D36 (Chromium on Vercel) resolved;
regulatory templates reviewed by a qualified professional (profiles are drafts); and the
remaining launch items. It is one row: `app.feature_flags.pdf_generation`.
