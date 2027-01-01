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
  - **Footer too (Stage 3):** the page footer embeds Inter Regular, so the PDF contains only the
    four embedded Inter faces (no Type 3 or host fonts). The product name in the footer is
    shortened by grapheme (`lib/text/graphemes.ts`), never inside a character.
  - **One glyph per character (Stage 3):** Inter draws 19 pairs of characters with one glyph
    (for example Greek ι and Latin ɩ, ’ and ʼ). The bundled faces give the second character an
    identical copy (`scripts/fonts-unique-glyphs.py`), so the PDF text layer maps every
    character to its own Unicode value. Outlines and widths are unchanged.
  - **Characters a PIF cannot print (D44):** input is refused (§3a). Text that did not pass that
    check (uploaded file names, values saved before it) is printed with each such character
    shown visibly as `[U+XXXX]` (`printableName`), never dropped and never drawn in a host font.
  - **Empty optional cells** print "–", so every table row has the same number of cells
    (PDF/UA table structure).
- **Contents page (Stage 3):** each entry is a link to its section. Page numbers are read from
  the PDF outline that Chromium writes from the section headings (`outlineSectionPages`), not from
  a text search, so customer text that repeats a heading cannot move them (PDF-L1). Verification
  checks that every section's heading is on the outline's page and that pages run in order.
- **Chromium** via `playwright-core` (`lib/pdf/render.ts`): JavaScript disabled, offline context,
  every network request aborted, and a CSP of `default-src 'none'`. A4, fixed margins, print CSS
  with controlled page breaks (`break-inside: avoid` on rows and document entries, repeated table
  headers).
- **Two passes:** the first render finds the page on which each section starts (searching after
  the contents page, which is page 3 when a very long product name makes the cover two pages);
  the second prints those numbers in the contents page. Numbers use fixed-width digits, so pagination does not
  move; if it ever did, a third pass settles it.
- **Conformance post-processing (Stage 3, D43; `lib/pdf/conformance.ts`, `pif-conformance-v1`):**
  a deterministic step with `@cantoo/pdf-lib` (MIT) after Chromium and **before** verification and
  the SHA-256 is taken. It preserves the content and tag structure and adds only what the
  standards require:
  - untagged page content (footer, rules, backgrounds) is marked as artifacts; tagged content is
    left byte-identical;
  - list items get an `LBody`; non-standard tags (`Strong`, `Em`, …) are role-mapped to `Span`;
  - links get a description ("Go to page N") and pages with links get tab order `/S`;
  - document title, author, subject, creator, producer, dates, language `en-GB` and display of the
    title; XMP metadata with PDF/A-2b and PDF/UA-1 identification; an sRGB output intent
    (`templates/pif/icc`, CC0); a document ID.
  - **No conformance claim** is made anywhere in the product or the PDF text. The XMP
    identification is required by the validators. Conformance is established only by the veraPDF
    tests (§10).
  - Original CPSRs and every uploaded original are never touched: the step only processes the
    PDF that PIF Studio itself rendered.
- **Verification before storage:** `%PDF-` header, at least 3 pages, cover text, every section
  heading on the outline's page, in order, and the contents numbers equal to the outline.
  Otherwise the job fails permanently (no charge).
- **Render metadata** is stored on the document: template, snapshot version, renderer and
  Chromium version, conformance version, time, pages, passes, duration. Rendering is not
  byte-identical between runs, which is why every rendition has its own SHA-256 (§6).

### 3a. Writing systems (D44)

Version 1 supports **Latin, Greek and Cyrillic** text. No other writing system is claimed.

- **Accepted characters** are the 2,105 code points that all four bundled Inter faces can draw
  and that belong to the Latin, Greek, Cyrillic, Common or Inherited script. That includes
  accented letters, combining marks, punctuation, symbols and scientific notation (µ ° ± × ≤ ‰ ²
  ₂ ⁻ ℓ €). Control and format characters are excluded, except tab, line feed and carriage return.
  The table is generated from the fonts
  (`python3 scripts/writing-systems-data.py && node scripts/writing-systems-data.mjs`).
- **Where it is checked:** server-side, before anything is written, in every action that stores
  text that can appear in a PIF:
  - product information and the wizard sections (manufacturing, safety, claims, declarations,
    notes);
  - formulations and ingredients, including CSV import, checked by row and column;
  - the business name, the Responsible Person, and manufacturer and supplier details;
  - document source and reference, and the CPSR assessor name.
  Pasted text goes through the same checks.
- **What the user sees:** a field-level message naming the field and the character, e.g.
  "INCI name: contains a character that cannot be printed in a PIF: “字” (U+5B57). Version 1
  supports Latin, Greek and Cyrillic text. Nothing was saved; please change the text."
  Characters are never stripped or replaced silently.
- **Not checked:** uploaded files, including CPSRs, and their file names. Originals are stored
  byte-identical whatever scripts they contain. In the PIF PDF, a file name character outside the
  set is printed as `[U+XXXX]`.
- **Values saved before the check (S3-U4, approved 2026-12-16):** a document-quality safeguard,
  not a change to pricing, credits or billing. `lib/pif/text-check.ts` checks every field printed
  in the PIF (business name, product information, manufacturer, notification reference,
  Responsible Person, formulation label and notes, ingredients, manufacturing, safety notes,
  claims and declarations, document source details and the CPSR assessor name).
  - Nothing is changed or deleted: the values stay exactly as stored.
  - While any such value remains, the record is not eligible for final generation:
    `planGeneration` reports it, and `confirmGeneration` refuses with `UNSUPPORTED_TEXT` before
    `request_generation` is called, so nothing is reserved, created or charged.
  - The customer sees a field-level message at the field (wizard steps, with `aria-invalid`) and,
    on Step 7, a list of every affected field with a link to where it is edited. Document source
    details get a "Correct source details" form under the document. A recorded CPSR declaration is
    not edited: the message says to upload the CPSR again (the original stays stored unchanged) and
    declare it with the name in a supported script.
  - Viewing records, the draft preview, downloads, re-renders of versions already generated, and
    uploading originals are not blocked. D37 (final generation switched off) is unchanged.
  - Tests: `tests/unit/text-check.test.ts`, `tests/integration/pdf/text-safeguard.test.ts`, and
    the S3-U4 test in `tests/e2e/pif.spec.ts`.
  - If such a value reached the renderer anyway, the PDF would show the character as `[U+XXXX]`.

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
inside the worker budget of a 60-second Vercel function (50 s until Stage 4.1; now 55 s measured
from the start of the invocation, with a 5 s claim margin, so a lease ends by 50 s at the latest).
Since Stage 4.2 (D55) each job also has one execution deadline, its lease minus 5 s, passed as an
AbortSignal through the renderer (Chromium launch, each print, post-processing, verification) and
the export builder; at the deadline the browser is closed and the worker reports a retryable
`DEADLINE_EXCEEDED` while its lease is still valid. There is no heartbeat. Neither job depends on cron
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

**Chromium on Vercel (D36):** measured on the preview site on 1 January 2027 with invented data and
`@sparticuz/chromium`: about 2 s for a 9-page PDF, 4 to 6 s for the first PDF of a new instance, same
content as the golden files ([results](../reviews/milestone-6-recovery-assessment.md#results-of-the-preview-test-1-january-2027)).
On Vercel the job worker uses the package, one PDF at a time per instance (`lib/pdf/browser.ts`). One real
job ran on London staging the same day. D36 stays open: the export at the cap and failures inside the browser
are not tested there.

## 7. Charging (unchanged rules)

Exactly the approved rules: a new eligible **major** version costs 1 credit after explicit
confirmation; identical content creates nothing and costs nothing; minor revisions and declared
or automatic corrections are free; re-renders of a generated version are free (subject to the
existing daily fair-use limit); downloads and export packages are always free; a technical failure
releases the reservation. Credits are consumed only in `commit_generation`.

**Known defect of the merged database (WP2, 2026-12-24); corrected by migration 3930 (WP3), which is implemented locally and not yet accepted, merged or applied to a hosted database.** Before 3930, the database can ask for a second credit for product details already paid for: when content that failed is requested after another version was generated, or while another version is still being generated (even for a spelling correction). `lib/pif/charge-guard.ts` refuses both, in the plan and on the server, and refuses when it cannot check. This check is **not a database correction** and must not be the permanent production safeguard. Migration 3930 corrects `app.classify_generation` and adds database rules (`docs/billing/credit-engine.md` §6); the application check stays on as a second barrier. Details: `docs/specifications/reliable-autosave-and-generation-retry-specification.md` §4.7.

**Version history in the PDF.** Section 11 lists only versions that have a PDF, and the version being made. A copy of an
older version lists what was generated up to that version, never a later one.

## 8. Code map

| Area | Files |
|---|---|
| Snapshot | `lib/pif/snapshot.ts`, `lib/pif/claims.ts` |
| Plan and confirm | `lib/pif/generation.ts`, `app/(dashboard)/dashboard/_actions/generation.ts`, `components/pif/generate-card.tsx` |
| Template and render | `lib/pdf/html.ts`, `lib/pdf/template.ts`, `lib/pdf/render.ts`, `lib/pdf/conformance.ts`, `templates/pif/fonts/`, `templates/pif/icc/` |
| Writing systems (D44) | `lib/validation/writing-systems.ts`, `lib/validation/writing-systems-data.ts` (generated), `lib/validation/pif-text.ts`, `lib/pif/text-check.ts`, `scripts/writing-systems-data.*`, `scripts/fonts-unique-glyphs.py` |
| Jobs | `lib/pdf/generate.ts`, `lib/pdf/package.ts`, `lib/pdf/jobs.ts`, `lib/jobs/handlers.ts` |
| Database | `supabase/migrations/20261215001900_pdf_engine.sql`, `supabase/migrations/20261225003930_generation_charging.sql` |
| UI | step 7, `app/(dashboard)/dashboard/pifs/[recordId]/versions/page.tsx`, PIF Library |
| Tests | `tests/unit/pdf.test.ts`, `tests/unit/pdf-conformance.test.ts`, `tests/unit/writing-systems.test.ts`, `tests/integration/pdf/*` (incl. `conformance.test.ts`, `golden.test.ts`), `tests/golden/pdf/`, `tests/integration/db/pdf-engine.test.ts`, `tests/e2e/generation.spec.ts` |
| Fixtures | `tests/fixtures/pif/` (fictional; `make-fixtures.mjs` regenerates the signed sample CPSR with a throwaway certificate) |

## 9. Switching generation on

**Release blockers from WP2 (all before D37):** the database correction of the charging defect in section 7; the decision on a retry limit; legal review (D30) of the text for a credit that could not be returned; which CPSR is used when several are current or a replacement is withheld; requests for different versions at the same time; a declared correction after a failed paid attempt. Also needed before D37: G11, Q5, D13 and D36. The full list is in the specification, §15. Attempts already queued when the switch is turned off still finish and use their credit.

Generation remains off in every migration (a test enforces that no migration after 0800 mentions
the switch). Tests switch it on only for their own run against the local stack. Switching it on
in any hosted environment requires: owner approval; D36 (Chromium on Vercel) resolved;
regulatory templates reviewed by a qualified professional (profiles are drafts); and the
remaining launch items. It is one row: `app.feature_flags.pdf_generation`.

## 10. Standards validation and regression tests (Stage 3, D43)

Targets approved in D43: **PDF/A-2b** (archival preservation) and **PDF/UA-1** (accessibility).
They are validated, not claimed.

- **veraPDF** (official `verapdf/cli` image, pinned to v1.30.4) validates every Stage 3 fixture
  against each standard in a **separate run** (`tests/integration/pdf/conformance.test.ts`,
  `tests/helpers/verapdf.ts`). Fixtures: GB, NI, EU, multilingual (Greek, Cyrillic, Polish,
  Bulgarian, combining marks, scientific notation), glyph coverage (every accepted printable
  character), stress (long name, 300 ingredients, 60 documents), a description repeating
  section headings (PDF-L1), and missing optional data. In CI the test fails if veraPDF is
  missing; locally it skips the veraPDF part only. `VERAPDF_CMD` may name a local CLI instead.
- The same test checks metadata, language, embedded fonts (Inter only, no Type 3), headings,
  tables, lists (`LBody`), links and outline against the printed page numbers, and (with poppler's
  `pdftotext`) that every accepted character maps to its own Unicode value.
- **Golden tests** (`tests/integration/pdf/golden.test.ts`): page count, contents page numbers,
  outline, links, fonts, metadata, tag summary and the text of every page, compared with reviewed
  files in `tests/golden/pdf/`.
- **Visual regression:** cover, contents, formula table, document index and last page of three
  fixtures are rasterised with `pdftoppm` (50 dpi, greyscale) and compared with reviewed PNG
  baselines in `tests/golden/pdf/visual/`. At most 0.25 % of pixels may differ by more than 48 of
  255 grey levels. Failing pages are written with a difference image to the sample directory,
  which CI uploads.
- **Updating:** after an intended template change, run `npm run test:pdf:update-golden`, review
  the JSON and PNG diff, and commit it with the change. The expectations depend on the pinned
  Playwright Chromium and poppler versions; a version update is reviewed the same way.

