# Milestone 6 — Stage 3 proposal: PDF quality and rendering reliability

**Status:** proposal only. Nothing in the PDF pipeline has changed. Stage 3 starts only after the
owner approves this proposal **and** decides D43 and D44 (§3).

**Date:** 2026-12-16. **Source findings:** `milestone-6-quality-assessment.md` §4–§6 (PDF-M1 to
PDF-M4, PDF-L1 to PDF-L4) and `milestone-6-implementation-plan.md` Stage 3 items 3.1–3.7.

## 1. What Stage 3 must not change

These hold for every item below. A test guards each one, and each item's acceptance repeats it.

| Safeguard | How it is held |
|---|---|
| Original CPSRs and every upload stay byte-identical and immutable | No Stage 3 item reads or writes `documents`; originals never enter the PDF. The pipeline test keeps `sha256sum -c` and `openssl cms -verify` on the signed CPSR fixture |
| Source document hashes are preserved | The snapshot hashes are re-checked before rendering and export (unchanged); the new archive check (Stage 2 follow-up) compares every original in a package with the snapshot and the document record |
| Ingredient and formulation data unchanged | Template and post-processing only read the snapshot. No migration touches `ingredients` or `product_formulations` |
| Billing, credit reservation and consumption unchanged | No change to `request_generation`, reservation, commit or release functions. Render failures keep the existing no-charge path |
| Regulatory rules and market profiles unchanged | Template text that states requirements is not edited. Profiles stay drafts |
| D37 final generation stays off | Tests switch it on locally only, as today |
| Real AI stays off; Stripe stays in test mode | Not touched |
| No deployment or hosted infrastructure | Everything runs in CI and the local stack. Tools are free and open source (§5) |

**Integrity of the generated PDF.** Any post-processing (3.7) runs **inside the render job,
before** the PDF's SHA-256 is computed and recorded. A PDF that has been recorded is never rewritten.
Re-rendering an existing version stays the existing free technical re-render, which creates a new
rendition and leaves the earlier one untouched.

## 2. PDF/UA and PDF/A: what each standard is

They answer different questions and are validated separately.

| | **PDF/UA** (ISO 14289; PDF/UA-1) | **PDF/A** (ISO 19005; PDF/A-2b proposed) |
|---|---|---|
| Purpose | **Accessibility**: the file can be used with assistive technology (screen readers, reflow, keyboard navigation) | **Archival**: the file renders the same way decades from now, without external resources |
| Core requirements | Complete tag tree in logical reading order; every piece of content is tagged or marked as an artifact (headers and footers); standard structure types or a RoleMap; document language; title shown in the window; alternative text for figures; table headers; tagged links | Every font embedded; device-independent colour with an OutputIntent (sRGB); XMP metadata with the `pdfaid` identification that matches the Info dictionary; a trailer `/ID`; no JavaScript, external content, encryption or non-PDF/A attachments |
| What "b" / "-1" mean | PDF/UA-1 is the single current level for PDF 1.7 | "b" (basic) guarantees visual appearance only; "a" adds tagging; "u" adds Unicode mapping |
| Who benefits here | Customers and inspectors who use assistive technology; procurement checks | The 10-year PIF retention obligation; long-term readability of the generated file |
| Current state (verified) | Partly there: tags, headings, tables, `/Lang`, Title. Missing: footer not an artifact, `/Strong` without RoleMap, no XMP `dc:title` | Not achievable from Chromium output alone: no XMP, no OutputIntent, no trailer `/ID` |
| Validator | veraPDF, PDF/UA-1 profile (Matterhorn machine-checkable conditions) plus a manual check for what software cannot judge (reading order, meaning of alt text) | veraPDF, PDF/A-2b profile |

They are compatible: one file can conform to both. Conformance to one says nothing about the other.

**No claim before validation.** Until veraPDF passes in CI for the chosen level, and D43 is
approved, nothing (UI, PDF metadata, README, marketing, documentation) says the PIF is PDF/UA or PDF/A
conformant. The XMP `pdfaid`/`pdfuaid` identification is itself a claim, so it is written **only**
once the corresponding validation is blocking and green. Before that, veraPDF runs in information
mode and its report is kept as a CI artifact.

## 3. Decisions needed before implementation

### D43: PDF/A and PDF/UA target

| Option | Effect | Recommendation |
|---|---|---|
| A. PDF/A-2b **and** PDF/UA-1, by post-processing before the hash | Archival and accessibility targets; one additional library dependency; veraPDF blocking in CI | **Recommended** |
| B. PDF/UA-1 only | Accessibility without the archival profile; smaller change (no OutputIntent or ICC profile) | Acceptable fallback |
| C. PDF/A-2b only | Archival without accessibility | Not recommended |
| D. Neither for v1; fix the PDF-M3 defects only | Lowest effort; no conformance claim possible | Not recommended for a retention product |
| Not recommended under any option | PDF/A-3 with embedded originals (would embed signed CPSRs inside the generated file); Ghostscript `-dPDFA` (rewrites the file, can damage tags and fonts) | — |

Also to confirm under D43: whether existing renditions are left as they are (recommended: yes; a
customer can request the free technical re-render to get a conformant rendition) and whether any
customer-facing wording mentions the standards once validated (needs owner wording approval).

### D44: supported writing systems in PIF content

| Option | Effect | Recommendation |
|---|---|---|
| A. Latin, Greek and Cyrillic in v1, refused **at input** with a clear message for other scripts | Small, predictable; no larger function bundle; covers GB, NI and EU official languages (Bulgarian is Cyrillic, Greek is Greek) | **Recommended for v1** |
| B. A + bundled Noto subsets (Arabic, Hebrew, Devanagari, Thai, CJK) with `unicode-range`, `<bdi>` isolation for right-to-left text | Supports supplier and INCI names in more scripts; CJK fonts are large (several MB per weight) and raise function size and render time | Later, if customers need it |
| C. No restriction; rely on host fonts | Empty boxes on minimal hosts; generation can fail on every attempt (`verifyPdf`) | Not acceptable |

Option A needs one detail decided: where the check applies. Proposed: every free-text field that is
copied into the snapshot (product, business, Responsible Person, ingredient, supplier, claims,
document labels and filenames as shown). Filenames that contain other scripts are **not** refused at
upload (the original file is kept byte-identical); only their display in the PDF falls back to a
transliterated or escaped form. This needs owner confirmation because it changes what customers may
type (an input rule, not a regulatory rule).

## 4. Proposed items (in order)

Item numbers follow the implementation plan. Every item ends with lint, typecheck, unit, DB, build
and e2e, CI green, and a short entry in the Stage 3 report.

### 3.1 Embedded fonts and font consistency (PDF-M1) — no decision needed

- **Change:** inline the repository's Inter `@font-face` into Chromium's footer template (the body
  already uses it), so no host font is used anywhere.
- **Test:** for every sample PDF, `pdffonts` (or an equivalent in-process parser) lists only
  `Inter-*` fonts, all embedded, none Type 3. Fails if any other font appears.
- **Docs:** correct `milestone-5-report.md:46`, which says fonts are embedded from the repository.

### 3.2 Golden PIF tests — no decision needed

- **Fixtures:** fixed snapshots for GB, NI and EU with a fixed `generatedAt`; stress fixtures: 300
  ingredients, 200 supporting documents, long names, every documentation-status combination, a
  description that repeats a section heading (for 3.4), and, after D44, mixed-script names.
- **Compared:** page count; extracted text per page (normalised whitespace); outline; contents page
  numbers; font list; metadata fields; a tag-tree summary (counts per structure type). Creation dates
  and object ids are ignored.
- **Baseline updates** only through a reviewed command (`npm run test:pdf:update-golden`) that
  writes the new expectations to the repository, so every change appears in a diff.

### 3.3 Visual regression — no decision needed

- **Change:** rasterise the cover, contents, formula table, document index and final page at 72–100
  dpi with `pdftoppm`; compare to committed baselines with a small per-pixel tolerance; on failure,
  upload the diff images as a CI artifact.
- **Pinned renderer:** goldens and visual baselines are tied to one Chromium build (the CI one
  today; the serverless build once D36 is decided). A Chromium update is a reviewed baseline change.

### 3.4 Contents page numbers, navigation and internal links (PDF-L1, PDF-L2) — no decision needed

- **Change:** read section page numbers from the PDF outline Chromium emits (instead of searching
  for heading text); add internal anchors so each contents entry is a link; keep the outline
  (bookmarks) as it is.
- **Test:** the "heading repeated in the description" fixture gets the correct numbers; every
  contents entry has a link annotation with a `/Dest` on the expected page; links are tagged (`Link`
  with `OBJR`) for PDF/UA.

### 3.5 Grapheme-safe text and archive entry check (PDF-L3, PDF-L4) — no decision needed

- **Change:** truncate footer and other shortened values by grapheme cluster (`Intl.Segmenter`),
  never inside a character, an emoji sequence or a combining mark; NFC-normalise text for display
  only (stored values unchanged).
- **Test:** fixtures with combining accents, surrogate pairs, ZWJ emoji and Greek/Cyrillic.
- **Archive entry check:** **already done** as the Stage 2 follow-up (`lib/storage/archive.ts`):
  exact entry set, no duplicates or unsafe paths, SHA256SUMS coverage, originals against snapshot and
  record, re-checked before every download. Stage 3 keeps it and adds the stress fixtures to it.

### 3.6 Writing systems (PDF-M2) — **needs D44**

- **Under D44 option A:** a shared script check (Unicode script property) in the server-side
  validation of every snapshot field; a clear message naming the field; the same check in
  `buildSnapshot` as a backstop, so a refused value never reaches the render job (no failed jobs, no
  charge, nothing reserved). Existing saved values that would now be refused are reported, not
  changed.
- **Under option B:** Noto subsets bundled with `unicode-range`; `<bdi>` around every customer value;
  `dir="auto"` on table cells; size and render-time measurement recorded.
- **Test:** fixtures with Greek, Cyrillic, Polish, Bulgarian; and, depending on D44, either refusal
  of Arabic and Chinese names at input, or correct glyphs and order in the PDF.

### 3.7 PDF/UA and PDF/A (PDF-M3, PDF-M4) — **needs D43**

- **Change:** a post-processing step in the render job, between `page.pdf()` and hashing:
  1. mark the footer and page furniture as artifacts (or move the footer into the flow);
  2. add a RoleMap (`Strong` → `Span`, any other non-standard type);
  3. write XMP metadata (`dc:title`, `dc:creator`, `xmp:CreateDate`, `pdf:Producer`) that matches
     the Info dictionary, with an Author;
  4. add a trailer `/ID`;
  5. for PDF/A, embed an sRGB ICC OutputIntent;
  6. write the `pdfuaid`/`pdfaid` identification **only** for levels whose validation is blocking.
- **Library:** one maintained, permissively licensed PDF library that edits the object structure
  without re-rendering (candidates: `pdf-lib`, or `qpdf` as a binary). The choice and its licence go
  into the Stage 3 report; no paid library.
- **Validation:** veraPDF (open source, Java) in CI on every sample: information-only until D43 is
  approved, then blocking for the approved levels. Reports kept as CI artifacts.
- **Hashing:** the job computes SHA-256 after post-processing, records it, and the existing
  verification (`verifyPdf`, text and outline checks) runs on the post-processed bytes.

### 3.8 Download and package filenames (N7) — needs owner confirmation of the visible effect

- **Finding N7:** `safeFilename` allows Unicode bidirectional and format characters (for example
  U+202E), which can make a filename display differently from what it is (a name ending in `U+202E` + `fdp.exe` displays as one ending in `exe.pdf`).
- **Change:** strip bidi controls (U+202A–U+202E, U+2066–U+2069, U+200E, U+200F, U+061C) and other
  format characters from the **displayed and downloaded** filename only. The stored original and its
  recorded `original_filename` are not changed.
- **Effect on the export structure:** package paths (`originals/<kind>/<id8>-<filename>`) are built
  with `safeFilename`, so a **new** package for a document whose name contains such characters gets a
  slightly different path. Existing packages and their manifests are unchanged. Because the user's
  instruction is not to change the PIF export structure without approval, this item is listed for
  explicit confirmation; the alternative is to apply it to download filenames only and leave package
  paths as they are.
- **Test:** filenames with U+202E, zero-width joiners and combining marks.

### Accessibility testing of the application (Stage 7, for information)

The quality assessment's application accessibility plan (axe-core in e2e, keyboard-only journey,
200 % zoom at 375 px, a manual screen-reader pass) belongs to Stage 7 of the implementation plan.
Stage 3 covers the PDF only; the PDF accessibility tools are veraPDF (machine-checkable PDF/UA
conditions) plus a manual reading-order and screen-reader check of one sample per market, recorded
in the Stage 3 report.

## 5. Implementation dependencies

| Dependency | Use | Cost and source | Status |
|---|---|---|---|
| veraPDF (CLI, Java) | PDF/UA-1 and PDF/A-2b validation | Free, open source (GPL/MPL); installed in CI from its release or Maven Central | Not installed. Java is present locally |
| poppler-utils (`pdftoppm`, `pdffonts`, `pdfinfo`) | Visual regression, font list | Free; apt in CI | Present locally; to add to CI |
| A PDF object library (`pdf-lib` or `qpdf`) | 3.7 post-processing | Free, permissive licence | Not added; choice in 3.7 |
| sRGB ICC profile | PDF/A OutputIntent | Free (ICC/Ghostscript-licensed sRGB profile), committed with its licence | Only under D43 A or C |
| Noto font subsets | Only under D44 option B | Free (OFL) | Not added |
| Pinned Chromium for goldens | 3.2 and 3.3 | Free; CI build now, serverless build after D36 | D36 (preview spike) still open; goldens can start on the CI build |

No paid services, no hosted infrastructure, no deployment. Every new dependency is added with its
lockfile entry and an `npm audit` check.

**Ordering:** 3.1, 3.2, 3.4 and 3.5 can start immediately after approval (no decision needed); 3.3
after 3.1 (fonts must be stable before baselines); 3.6 after D44; 3.7 after D43 and after 3.1 and 3.4
(the footer artifact and the links are part of PDF/UA); 3.8 after the owner confirms its scope.

## 6. Acceptance for Stage 3

- Golden and visual tests pass in CI on the pinned Chromium.
- Every sample PDF uses only embedded Inter fonts; no Type 3.
- veraPDF results are recorded for every sample; blocking only for approved D43 levels.
- No conformance is claimed anywhere unless veraPDF passes and D43 is approved.
- Original CPSRs and uploads stay byte-identical; `sha256sum -c SHA256SUMS` passes; archive checks
  pass before storage and before download.
- Billing, credits, regulatory rules and profiles unchanged; D37, AI and live payments stay off.

## 7. What happens next

Stage 3 implementation does **not** start until the owner has:
1. approved this proposal (or amended it);
2. decided D43 (§3);
3. decided D44 (§3), including where the input check applies;
4. confirmed the scope of 3.8 (package paths included, or download filenames only).
