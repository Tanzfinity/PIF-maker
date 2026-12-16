# Milestone 6 — Stage 3 report: PDF quality, standards and writing systems

**Date:** 2026-12-16. **Authorisation:** "PIF Studio — Stage 3 Authorisation and Decisions D43/D44"
(proposal `milestone-6-stage-3-proposal.md` approved; D43, D44 and N7 decided).
**Status:** implemented and verified in CI. **Stage 4 not started; awaiting owner review.**

## 1. Summary

| | Result |
|---|---|
| PDF/UA-1 (veraPDF 1.30.4, separate run) | **8 of 8 fixtures compliant**, 106 rules, 0 failed checks each |
| PDF/A-2b (veraPDF 1.30.4, separate run) | **8 of 8 fixtures compliant**, 144 rules, 0 failed checks each |
| Fonts | Only the four embedded Inter faces (CID TrueType); no Type 3, no host fonts |
| Golden tests | 7 fixtures, page text, contents numbers, outline, links, fonts, metadata, tags |
| Visual regression | 15 page baselines (3 fixtures × 5 pages), stable across local and CI machines |
| D44 | Latin, Greek and Cyrillic only; refused at the field, nothing stripped; CPSRs never refused |
| N7 | Download names only; archive paths and file bytes unchanged |
| CI | Run **49701848148** on `ab231b0`: success (unit 338, database/storage/PDF 362, e2e 27, audit 0) |

Nothing was claimed: the product and the PDF text say nothing about PDF/A or PDF/UA conformance.
The XMP identification that the standards require is written into the file (§4, deviation 7).

## 2. What did not change

- **Restrictions held:**
  - D37 final generation is still off. Tests switch it on only in their own local runs.
  - Real AI is still off.
  - Stripe is still in test mode; there are no live payments.
  - Nothing was deployed and no hosted Supabase was touched.
  - Nothing was purchased. veraPDF and poppler are free tools that run only in CI and locally.
- **Business rules:** no change to pricing, credit rules, eligibility, billing, regulatory rules
  or market profiles. No migration was added.
- **Original CPSRs and uploads:**
  - They are never read or written by any Stage 3 code.
  - Post-processing touches only the PDF that PIF Studio renders.
  - The pipeline test still checks `sha256sum -c` and CMS signature verification of the signed
    CPSR inside the export package.
- **Export package:** structure, entry names and archive paths are unchanged (N7 scope).
- **Hash timing:** the generated PDF's SHA-256 is still taken by the render job, now after
  post-processing (`lib/pdf/generate.ts`). A recorded PDF is never rewritten.

## 3. Sub-stages: changes and test results

### 3.1 Embedded fonts

- **Footer:** it used a host font, written as Type 3. It now embeds Inter Regular with ligatures
  off. Correction noted in `milestone-5-report.md`.
- **One glyph per character:** Inter draws 19 characters with a glyph it shares with another
  character, for example Greek ι with Latin ɩ, and ’ with ʼ. Chromium writes one Unicode value per
  glyph, so a Greek ι was extracted as ɩ and every ’ as ʼ. Found by the multilingual fixture.
  - `scripts/fonts-unique-glyphs.py` (idempotent) gives the second character an identical copy
    of the glyph. Outlines and widths are unchanged.
  - Each font's version string records the change. Licence: SIL OFL 1.1, no Reserved Font Name.
- **Tests:**
  - Every fixture contains only embedded `Inter-*` fonts.
  - Every one of the 2,105 accepted characters maps to its own Unicode value (`pdftotext`).

### 3.2 Golden PDF tests

- **Test:** `tests/integration/pdf/golden.test.ts`, expectations in `tests/golden/pdf/*.json`.
- **Compared:** page count, contents page numbers, outline, links (page, target, description),
  fonts, Info and XMP metadata, tag counts, and the text of every page.
- **Fixtures:** GB, NI, EU, multilingual, repeated headings, missing data, and stress (stress
  checks the first 160 characters per page).
- **Updating:** `npm run test:pdf:update-golden`, then review the diff.
- **Bytes are not compared:** Chromium output is not byte-identical between runs. Measured: two
  renders of the same snapshot gave different SHA-256 values. This was already the case;
  each rendition keeps its own hash.

### 3.3 Visual regression tests

- **Method:** `pdftoppm` at 50 dpi, greyscale. Pages: cover, contents, formula table, document
  index and last page of GB, multilingual and missing data. Baselines are PNG files in
  `tests/golden/pdf/visual/`, viewable on GitHub.
- **Tolerance:** at most 0.25 % of pixels may differ by more than 48 of 255 grey levels.
- **On failure:** the actual page and a difference image are written to the sample directory,
  which CI uploads.
- **Result:** the baselines made locally passed unchanged in CI.

### 3.4 Contents page numbering and navigation

- **Page numbers:** read from the PDF outline that Chromium builds from the section headings
  (`outlineSectionPages`), no longer from a text search. Customer text that repeats a heading
  can no longer move them (PDF-L1, the heading-echo fixture).
- **Verification before storage:** each section heading is on its outline page, pages run in
  order, and the printed numbers equal the outline.
- **Tests:** links and outline equal the printed numbers in all 8 fixtures.

### 3.5 Internal links

- **Links:** each contents entry links to its section.
- **Post-processing adds:**
  - a description ("Go to page N"), resolved through named destinations;
  - the `/F 4` flag;
  - `/Tabs /S` on the page.
- **Tagging:** links are tagged (`Link`, with `StructParent`).
- **Tests:** 11 links per fixture, each with its target page and description.

### 3.6 Grapheme-safe text handling

- `lib/text/graphemes.ts` (`Intl.Segmenter`) is used for the footer product name (60 graphemes)
  and the CSV import limits (300 and 100). A base letter is never separated from its combining
  mark, and a surrogate pair is never split.
- Download names (N7) are shortened by code point.
- **Tests:** unit tests; combining marks survive in the PDF text (`pdftotext`).

### 3.7 D44 writing-system validation

- **Accepted set:** 2,105 code points that all four Inter faces draw, in the Latin, Greek,
  Cyrillic, Common or Inherited script.
  - Included: accents, combining marks, punctuation, symbols, scientific notation.
  - Excluded: control and format characters, except tab, LF and CR.
  - The set is generated from the fonts (`scripts/writing-systems-data.*`).
- **Server-side checks** run in every action that stores text that can be printed:
  - products, wizard steps, formulations;
  - ingredients, including CSV import (by row and column);
  - the business name, the Responsible Person;
  - manufacturer and supplier fields, document source and reference;
  - the CPSR assessor name, accepted AI suggestions, and registration.
- **Message:** names the field and the character. It says nothing was saved. The wizard shows it
  under the field with `aria-invalid`. Nothing is stripped or replaced.
- **Uploaded files and file names are never refused.** In the PDF, an unsupported character is
  printed visibly as `[U+XXXX]`.
- **Values saved earlier:** they do not block generation. Step 7 lists them.
- **Tests:**
  - 20 unit tests in `writing-systems.test.ts` (the file also holds the 6 N7 tests);
  - e2e: a refused character at the field with nothing saved, then Greek, Cyrillic, a combining
    mark and scientific notation saved exactly;
  - glyph coverage in the PDF.

### 3.8 PDF/A-2b and PDF/UA-1 validation

- **Post-processing:** `lib/pdf/conformance.ts`, `pif-conformance-v1`, with `@cantoo/pdf-lib`
  2.11.1 (MIT, exact pin). It runs inside the render job, before verification and the hash.
- **For PDF/UA-1:**
  - untagged content (footer, rules, backgrounds) becomes artifacts; tagged content stays
    byte-identical;
  - list items get `LBody`; `Strong`/`Em` are role-mapped;
  - language `en-GB`, displayed title, link descriptions and tab order.
- **For PDF/A-2b:**
  - XMP metadata matching the Info dictionary;
  - sRGB output intent (`templates/pif/icc`, CC0, 456 bytes);
  - document ID; no object streams.
- **Template:** empty optional table cells print "–", so rows have equal cells (veraPDF 7.2-43).
- **Validation:** veraPDF validates each standard in its own run
  (`tests/integration/pdf/conformance.test.ts`). CI pulls `verapdf/cli:v1.30.4`. Without the
  validator the test fails in CI.
- **Tests:** 51 in `conformance.test.ts`; 7 unit tests for the tokenizer, the artifact marking
  (including inline images) and the XMP.

### 3.9 N7 download filename security

- **New:** `downloadFilename(name, mime)` is used only in `signedDownloadUrl`. Its callers pass the
  verified MIME type: documents from `authorise_document_download`; PIF and data exports as ZIP.
- **What it does:**
  - removes every format character, which includes the bidirectional controls (U+202A–202E,
    U+2066–2069, U+200E/F, U+061C) and zero-width characters;
  - removes line and paragraph separators and variation selectors;
  - trims trailing dots and spaces;
  - appends the extension of the verified type when the last extension does not match
    (`report.exe` stored as a PDF is offered as `report.exe.pdf`).
- **Unchanged:** `safeFilename` and its path-traversal and header protections, stored names,
  bytes, hashes and archive entry names.
- **Tests:** 6 unit tests in `writing-systems.test.ts`, including traversal, header injection and an
  unchanged archive name.

### 3.10 Full regression

The whole suite ran locally and in CI (§5). Document-integrity checks are part of it:
- pipeline: byte-identical originals, `SHA256SUMS`, CMS verification, tampering detected;
- archive integrity before storage and download (Stage 2);
- the integrity sweep tests.

## 4. Deviations and decisions taken during implementation (for review)

1. **Visible template changes:**
   - empty optional cells show "–" (needed for table structure);
   - the contents leader is a solid rule instead of dots, and entries are links.
2. **Bundled Inter files are modified.** Glyph copies only (§3.1), with the change recorded in
   the fonts.
3. **The soft hyphen (U+00AD) is refused.** Not every Inter face maps it, so it is outside the
   generated set.
4. **The organisation form:** only the business name is checked, because it is the only
   organisation field printed in a PIF.
5. **Values saved before D44** are not migrated and do not block generation. They are listed in
   step 7 and printed visibly as code points. Changing eligibility was out of scope.
6. **New dependency** `@cantoo/pdf-lib` (runtime, MIT). New CI-only tools: the veraPDF image and
   poppler-utils.
7. **XMP identification:** the file metadata carries `pdfaid` (2B) and `pdfuaid` (1). The
   standards require it, so validation cannot pass without it. The product and the PDF text make
   no conformance claim. Whether to say anything to customers is your decision.

## 5. Test counts

| Suite | Local | CI 49701848148 |
|---|---|---|
| Lint, format, typecheck | clean | clean |
| Unit | 338 passed (27 files) | 338 passed |
| Database, storage and PDF (incl. conformance 51, golden 7, performance 6) | 362 passed (27 files) | 362 passed |
| End-to-end | 27 passed | 27 passed |
| Production build | passed | passed |
| `npm audit --audit-level=high` | 0 vulnerabilities | 0 vulnerabilities |

**Render time after post-processing:** the performance test passed, all under the 20 s limit.
Local timings, 4 CPUs:

| Case | Pages | Time |
|---|---|---|
| Typical | 9 | 1.3 s |
| 160 ingredients | 18 | 1.6 s |
| 60 documents | 16 | 1.5 s |
| 300 ingredients and 120 documents | 40 | 3.2 s |

The first local e2e run failed because the local Docker daemon reached its 2-hour limit during
the run. After a restart and a rebuild, all 27 passed. CI was not affected.

## 6. Unresolved findings

| # | Finding | Proposed handling |
|---|---|---|
| S3-U1 | veraPDF checks only machine-checkable PDF/UA conditions. The human checks have not been done: reading order as heard, sensibility of headings and link text, a screen-reader pass (NVDA, VoiceOver) | Manual accessibility review before launch, by a person using assistive technology |
| S3-U2 | Golden and visual baselines depend on Playwright Chromium 1243 and poppler 24.02. A Playwright update (Dependabot) will fail them until reviewed | Intended. Review and update the baselines in the same PR as the update |
| S3-U3 | Archive entry names (`originals/…/<id>-<filename>`) can still contain bidirectional characters. N7 covered download names only | Separate proposal if wanted: neutralise them in a new package version. Needs your approval (package structure) |
| S3-U4 | Text stored before D44 may contain unsupported characters. Shown visibly; generation not blocked | Decide whether to block generation or keep the warning |
| S3-U5 | Post-processing adds work inside the render job on Vercel. Not measured there (D36 is still open) | Measure with D36 |
| S3-U6 | Rendering is not byte-deterministic | No action needed: each rendition has its own SHA-256. Noted for audits |
| S3-U7 | Other writing systems are not supported | By decision (D44). Future release only |

## 7. Commits

| Commit | Content |
|---|---|
| `2b425e9` | Embedded fonts, outline page numbers, links, conformance post-processing, graphemes |
| `cf3d7e6` | D44 writing-system validation and N7 download filenames |
| `c37fa8e` | veraPDF conformance, golden and visual tests, one glyph per character, CI steps |
| `ab231b0` | Field-level D44 message in the wizard; documentation |
| this report | Stage 3 report and status |

**Documentation updated:**
- `docs/architecture/pdf-engine.md` §3, §3a and §10;
- `docs/decisions/0001-open-decisions.md` (D43 and D44 approved and implemented, N7 done);
- `docs/security/security-model.md` (N7);
- `docs/architecture/testing.md`;
- the correction in `milestone-5-report.md`;
- the `CLAUDE.md` status line.

**Stop:** Stage 3 is complete. Stage 4 is not started and waits for your review.
