# Milestone 5 — PDF corrections after owner review

Date: 2026-12-15. Scope: the six required corrections from the owner's Milestone 5 review, plus
one defect found while checking them (§7). No change to migrations, credit rules, pricing,
eligibility, charging, the materiality rules or the job pipeline. Final generation (D37) stays
**off**. Milestone 6 has not been started.

Commit `6c092eb`; CI run 49646560751 succeeded (§9).

## 1. Formula concentration shown with the unit twice (page 4)

**Before.** The PDF printed the stored original value followed by the stored unit. LINALOOL is
stored as typed, `concentration_original = "<0.03 %"`, with unit `%`, so it printed
**"<0.03 % %"**. The same fault affected any value typed with its unit. The local database already
held rows such as `5.00 % w/w` with unit `% w/w`, which would have printed "5.00 % w/w % w/w".

**After.** `formatConcentration` (`lib/pdf/template.ts`) still prints the customer's value exactly
as typed. It adds the unit only when the value does not already end with it:

| Stored value | Unit | Printed |
|---|---|---|
| `<0.03 %` | `%` | `<0.03 %` |
| `<0.03` | `%` | `<0.03 %` |
| `0.5%` | `%` | `0.5%` |
| `4 %` | `% w/w` | `4 % w/w` (only the missing part is added) |
| `120` | `ppm` | `120 ppm` |
| `0.2 %` | `ppm` | `0.2 % (ppm)` (conflict: nothing is hidden) |

This is a display rule only. Stored formulation data and the immutable version snapshots are not
changed (§8). All three market profiles use the same formatter.

**Tests.**
- 13 unit cases cover values with and without the symbol.
- A unit test renders the GB, NI and EU templates with both forms and asserts that no unit is
  printed twice and every ingredient's printed value starts with its stored value.
- The Chromium test renders all three markets with an extra ingredient stored as `<0.03 %`. It
  asserts the PDF text has no "% %" or "ppm ppm".
- The E2E journey (LINALOOL `<0.03 %`) now prints `<0.03 %` once.

## 2. Completeness record (page 7)

**Wording, before.** "1 ingredient(s) have no concentration.", "You list 1 claim(s) …".

**Wording, after.** These now use the singular and plural correctly: "1 ingredient has …",
"2 ingredients have …", "1 claim", "2 claims". The concentration message also tells apart an
empty concentration from one entered as text that is not a single number. The e2e record now
reads: "1 ingredient has a concentration entered as text rather than a single number (kept as
entered)." This is wording only: the rule outcome is unchanged (see D39). The same "(s)" wording
was also replaced in the dashboard messages that showed counts: step 3, the AI assistant, the
completeness check, AI usage and the generate card.

**Layout, before.** Identifiers used `word-break: break-all`, so BUSINESS.RESPONSIBLE_PERSON and
similar codes were cut mid-word across lines.

**Layout, after.**
- The completeness table has fixed column widths: Check 31 %, Section 16 %, Level 10 %,
  Result 12 %, Note 31 %.
- Identifiers may break only after "." or "_", and only if a code is ever wider than its column.
- All six identifiers named in the review, and every other code, now print on one line.
- A Chromium test reads the PDF text line by line (by position) and asserts this. It also asserts
  the same for section names. A first attempt at narrower widths cut "manufacturing"; the test now
  guards against that too.

## 3. Supporting document paths (pages 4–6)

**Before.** Package paths used `break-all`, so words inside file names were split at the column
edge.

**After.**
- Paths break only at the spaces in the file name, or after "/", "_", "-" or ".". The break
  points after separators are zero-width `<wbr>`, which add no character to the PDF text layer.
- A path that fits on one line is never broken. On the cover and in section 6, the CPSR path
  starts on its own line.
- SHA-256 fingerprints keep breaking anywhere, since they contain no words.
- Tests assert that every package path in the sample appears whole on one line of the PDF text.
  They also assert that a path too long for one line wraps only after a separator and is still
  found whole by text search.

## 4. PIF reference and version identifier (page 1)

**Before.** One "PIF reference" row held two UUIDs (record and version) with no explanation.

**After.** The cover and section 11 show two rows; neither identifier was removed:
- **PIF reference** — the record UUID. "Identifies this product's PIF. It stays the same for every
  version of this PIF."
- **Version identifier** — the version UUID. "Identifies this version only. Each generated
  version has its own identifier."

## 5. Status wording (pages 1 and 3)

**Before.** "Final PIF version — All required documentation supplied — not a compliance or safety
determination".

**After.**
- Cover: "Final PIF generated — required blocking documentation supplied. This is not a
  compliance or safety determination."
- Section 3, Documentation status: "Required blocking documentation supplied. This is not a
  compliance or safety determination."

This describes what generation eligibility actually checks (ADR 0005). Every detailed disclaimer
is unchanged. All fixed text passes the assertion detector (`findStatusAssertions`), and so does
the rendered PDF. The dashboard label "All required documentation supplied" is unchanged; it was
not part of the review.

## 6. Regression and visual testing (all executed on the final code)

| Check | Result |
|---|---|
| ESLint | passed |
| Prettier | passed |
| TypeScript | passed |
| Unit | 19 files, **187 passed** |
| Database, storage and PDF integration (real Postgres, Storage, ClamAV, Chromium) | 16 files, **239 passed** |
| Production build | passed |
| E2E (Playwright, 1 worker) | **11 passed**, including the generation journey |

The E2E suite failed once during the work. A test expected the old "suggestion(s)" wording as an
escaped regular expression, which my search missed. The expectation was updated (`ai.spec.ts`),
and the suite was then re-run on the final code.

Visual inspection: I rendered pages to images and inspected the cover, contents, formula,
document index, completeness record and version pages of the GB sample, the cover of the EU
sample and the e2e PDF. I checked the remaining pages of every sample by text extraction:
- the contents page number of each section equals the page where its heading appears;
- every page has "Page N of M";
- there is no "% %" and no old status wording;
- the paths and identifiers are whole.

The PDFs remain text-based: text is selectable and searchable, fonts are embedded, and there is
no rasterisation.

## 7. Defect found and fixed during the checks: contents page numbers

The long-name sample committed with Milestone 5 had a very long product name, which made the cover
two pages. Its contents page then showed **page 3 for every section**. The section search assumed
the contents was page 2, so it matched the headings listed on the contents page itself.

`findSectionPages` (`lib/pdf/render.ts`) now starts after the page that begins with "Contents".
A regression test confirmed the fault: it failed on the old code with "expected 3 to be greater
than 3" and passes now. The long-name sample now lists sections on pages 4, 4, 5, 5, 15, 15, 16,
17, 17, 18, 18. Ordinary PDFs are unaffected.

## 8. Data integrity

- **Formulation values unchanged.** Before the test runs, I fingerprinted the 121 existing
  ingredient rows (value, unit and original as typed). After every suite had run, the fingerprint
  was identical: `121 | 1340dbdc95c0e5faa542c1e89e430b5a`. The e2e LINALOOL row is still stored as
  value NULL, unit `%`, original `<0.03 %`.
- **CPSR and originals byte-identical.**
  - In both regenerated packages (e2e and pipeline), the CPSR has SHA-256
    `fb14abc4293eaf982f0ba2cc67b1f3cd3ca9d3a9b707ef7ee72809e518fa3339`.
  - The CPSR is byte-identical to the uploaded fixture (`cmp`).
  - Every SHA256SUMS entry verifies: 12 of 12 (e2e), 13 of 13 (pipeline).
  - Each original's hash matches the `pif_documents.sha256` recorded at upload.
- **Credit charging and eligibility unchanged.** No migration, credit, payment, materiality,
  eligibility or generation code changed. The database tests for charging, eligibility,
  concurrency, failure restoration and generation all passed, and so did the E2E generation
  journey.
- **D37.** `pdf_generation` is false in the migrations and false in the local database after the
  test runs.

## 9. Samples, commit and CI

The samples in `docs/reviews/milestone-5-samples/` were regenerated from the final code:
`sample-GB.pdf`, `sample-NI.pdf`, `sample-EU.pdf` (each now includes an ingredient stored as
`<0.03 %`), `sample-long-formula-and-names.pdf`, `e2e-PIF-v1.0-GB.pdf`,
`e2e-PIF-package-v1.0.zip`, `pipeline-PIF-v1.0-GB.pdf` and `pipeline-PIF-package-v1.0.zip`. The
performance JSON files were not re-measured.

Commit `6c092eb`. CI run [49646560751](https://github.com/Tanzfinity/PIF-maker/actions/runs/49646560751): **success** (quality job: lint, format, typecheck, unit, database and storage, build, E2E). The `pif-samples` artifact (1.3 MB) holds the samples CI rendered.

## 10. Remaining items and decisions

- **D39 (new, your decision).** A concentration typed as text, such as "<0.03 %", is kept and
  printed as typed. The `FORMULATION.CONCENTRATIONS` warning still counts it as not supplied,
  because no single number can be read from it. It is a warning, not blocking, so it does not
  affect eligibility. The message now says this plainly. Should recognised forms such as
  "<0.03 %" count as supplied?
- **Template version.** These are corrections to the unaccepted `pif-template-v1`, so the label
  was kept. Once a template is accepted, later visual changes should get a new template version,
  because render metadata records it.
- Unchanged open items: D33–D38, the Platform Admin Console (mandatory pre-launch milestone), and
  professional review of templates and regulatory profiles.
