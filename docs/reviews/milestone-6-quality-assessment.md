# Milestone 6: quality assessment (application and PDF engine)

Date: 2026-12-15. Baseline commit: `100ac32` (CI run 49651655218 passed). Assessment HEAD: `600090d`.

This is an assessment only. It changes no code or configuration.

## 1. Method

I mapped every domain, screen and journey against:
- CLAUDE.md §5 (journeys, navigation, the seven-step wizard);
- CLAUDE.md §12 (PIF contents);
- CLAUDE.md §13 (visual design and accessibility).

For each one I checked the code (`app/`, `components/`, `lib/`) and the tests (`tests/unit`, `tests/integration`, `tests/e2e`). I inspected the committed sample PDFs and packages in `docs/reviews/milestone-5-samples/` with `pdfinfo`, `pdffonts`, `pdftotext`, `pypdf` and `sha256sum`. I computed palette contrast ratios in sRGB; Tailwind mixes colours in oklab, so treat the ratios as approximate.

**Test baseline (executed on the M5 final code, 2026-12-15):**

| Suite | Result |
|---|---|
| Unit | 21 files, 276 tests passed |
| Database, storage and PDF integration | 18 files, 252 tests passed |
| End-to-end | 12 tests passed |
| lint, format, typecheck, build | passed |
| CI run 49651655218 | success |

## 2. Journey coverage

| Domain | State | Tests | Gaps |
|---|---|---|---|
| Registration, sign-in, sign-out | Built; Zod validation; 12-character minimum enforced by Auth | e2e `foundation.spec.ts`, db `auth-policy.test.ts` | **No password reset; no e-mail confirmation handler** (QA-H1) |
| Organisation creation | At sign-up | e2e | — |
| Organisation switching | Cookie selection used for AI only; everything else uses the first membership | AI integration | QA-L1, linked to SEC-H1 |
| Roles and invitations | Database role model complete; no member-management UI or invitation function (planned for later) | db `rls.test.ts` | Direct member insert is open (SEC-H1) |
| Responsible Person | Create, edit, archive, restore | e2e `pif.spec.ts` | Market arrangements are D41 (regulatory) |
| Products, formulations, ingredients | Create, update, archive; versions and locking; CSV import (300 rows) | e2e, db `records.test.ts` | QA-M3 (no unsaved-changes guard) |
| Uploads, downloads, CPSR | Quarantine → scan → available; CPSR replacement keeps the original; signed URLs | storage, documents, e2e | QA-L3; hosted scanner D4 |
| Wizard and autosave | 7 steps, revision-checked autosave, conflict UI, resume | e2e, db | QA-M2 (autosave can get stuck) |
| Completeness | Presence-only checker, wording detector, D39 grammar, market notification check | unit, db | — |
| AI assistance (mock only) | Consent, organisation selection, suggestions, human confirmation | unit, integration, e2e `ai.spec.ts` | Real AI stays off (D11, D25, D26) |
| Subscriptions and credits | Credits page, Checkout, Billing Portal, payments, ledger | db `billing.test.ts`, stripe-mock contract, e2e `billing.spec.ts`, real test-mode run (M4) | Live payments blocked on D30 |
| PDF generation, export, versions | Step 7 card, versions page, packages | unit, render, pipeline, e2e `generation.spec.ts` | D37 off; PDF items in §4 |
| Data export and account closure | Organisation export (admin and above); closure request recorded (owner) | db `documents.test.ts` | QA-M7 (no rights for an individual member) |
| Public pages (§5) | Only `app/page.tsx` | — | All other public and legal pages are Milestone 7 (QA-H2) |
| Dashboard navigation | All 7 items present (`components/dashboard/nav.tsx`) | e2e | No `aria-current` |

## 3. Application findings

### High

**QA-H1. No password reset, and no handler for the confirmation link (verified; launch blocker).**
- **Evidence:** there is no recovery route or "Forgot password" link. `resetPasswordForEmail`, `verifyOtp` and `exchangeCodeForSession` do not appear anywhere, and `signUp` sets no `emailRedirectTo` (`app/(auth)/actions.ts:27-31`).
- **Impact:** a user who forgets their password is locked out permanently. Once hosted confirmation is turned on, new users cannot finish signing up.
- **Fix:** `/auth/confirm`, forgot-password and set-new-password pages, all with responses that do not reveal whether an account exists.
- **Test:** e2e through the local Inbucket mailbox for both sign-up and recovery.
- See also SEC-M4.

**QA-H2. No Terms, Privacy, Cookie or Regulatory Disclaimer pages, and the registration form gives no notice (verified; planned for M7).**
- **Impact:** personal data is collected without a privacy notice link.
- **Fix:** the M7 legal pages after legal review (D30), plus a notice and links on the registration form.

### Medium

**QA-M1. No `error.tsx`, `global-error.tsx` or `not-found.tsx` anywhere in `app/` (verified).**
- Every `notFound()` shows Next's default 404 outside the dashboard look.
- An unexpected exception goes to the generic error screen with no way back. Examples: `getMemberships` "Could not load memberships" (`lib/auth/session.ts:39`), or `currentOrg` FORBIDDEN when the user has no membership (`lib/pif/context.ts:14`).
- **Fix:** branded boundaries (a client error boundary with reset and no error details shown, plus not-found pages).
- **Test:** an unknown record UUID shows the branded 404 inside the layout.

**QA-M2. Autosave can stay stuck on "Saving…" (verified in code; runtime failure suspected).**
- In `components/pif/step-form.tsx:66-87`, `await saveSection(...)` is not wrapped in try/finally.
- If the server action rejects (network drop, deployment version skew), `inFlight.current` stays `true`. Every later save then returns early, and the user's edits go unsaved while the page shows "Saving…".
- **Fix:** try/catch/finally that moves to the error state with "Try again".
- **Test:** Playwright aborts the action request once, then the next edit must save.
- **Update, 24 December 2026:** fixed locally in WP1 (`docs/specifications/reliable-autosave-and-generation-retry-specification.md`, `tests/e2e/autosave.spec.ts`).
- **Update, 25 December 2026:** WP1 — Reliable Autosave. PR #16 merged into main as f823b15. Automated post-merge CI passed. Manual cross-browser, mobile, network-interruption and accessibility acceptance remains outstanding. Merged implementation; not formally accepted for production.

**QA-M3. The ingredient editor has no unsaved-changes guard (verified).**
- `components/pif/ingredient-editor.tsx` saves only when the user clicks, and has no `beforeunload` handler, unlike `StepForm`.
- Leaving the page can lose up to 300 edited rows.
- **Fix:** add a `beforeunload` handler while there are unsaved changes.

**QA-M4. The dashboard is not responsive (verified).**
- The sidebar is a fixed `w-60` with no breakpoint (`app/(dashboard)/dashboard/layout.tsx:19`), and the header is a single row.
- At 375 px, about 135 px is left for content. CLAUDE.md §13 requires a responsive layout.
- **Fix:** collapse the navigation below `md` behind a disclosure button.
- **Test:** viewport 375×812 with no horizontal scroll.

**QA-M5. Colour contrast fails WCAG 2.2 AA in several places (verified by calculation).**

| Text or element | Ratio | AA result |
|---|---:|---|
| Ink #303C35 on white, paper or sage | 9.7–11.5 | passes |
| `text-ink/70` on paper or sage | 4.45 / 4.26 | fails (needs 4.5) |
| `text-ink/60` on white or paper (78 uses, mostly hints) | 3.53 / 3.44 | fails |
| `text-ink/50` (6 uses) | 2.73 | fails |
| Moss #728575 as small text on white, paper or sage (success messages, labels) | 3.94 / 3.65 / 3.33 | fails |
| Input border `ink/20` | 1.43 | fails non-text contrast (1.4.11) |
| Focus ring `moss/30` | 1.42 | weak |

- **Fix:** a darker "moss-text" token (about #56695A or darker); helper text at `ink/75` or darker; input borders around `ink/45`; full-moss `focus-visible` rings with an offset. The palette in CLAUDE.md is kept; only the text and border tones change.
- **Test:** axe-core scans of every main page in e2e. There are no axe, keyboard or visual tests today.

**QA-M6. Validation errors lose their detail (verified).**
- Every Zod failure becomes "Please check the information you entered.", so a useful message such as the Responsible Person country hint (`_actions/business.ts:21`) never reaches the user.
- Responsible Person e-mail is accepted as free text (`business.ts:73`).
- No field is marked `aria-invalid` or linked to its error.
- **Fix:** return field errors from actions, show each one next to its field, and link it with `aria-describedby`.

**QA-M7. Data rights exist only at organisation level (verified).**
- Export needs admin or above, and closure needs owner (`settings/page.tsx`, `_actions/settings.ts`).
- An editor or viewer cannot request their **own** personal data or erasure.
- There is no account page to change e-mail or password, or to delete the user.
- Closure is recorded and nothing is deleted, which is intended (D18).
- **Fix:** a personal-data request for any member and profile settings. Privacy specialist input is needed (D48).

### Low

| # | Finding | Fix |
|---|---|---|
| QA-L1 | Organisation choice differs between features. The wizard, settings and account badge use the first membership; AI uses the cookie selection. Unreachable today (no invitations) | One selection helper (with SEC-H1) |
| QA-L2 | Accessibility details: no skip link; no `aria-current` in the dashboard navigation; CSV import input is hidden with no visible focus (`ingredient-editor.tsx:221-228`); long accessible names because hints sit inside labels | Fix each; covered by the axe and keyboard e2e |
| QA-L3 | Small UX issues: versions page asks the user to "refresh this page" while generating; document scan polling stops after 60 s (`document-panel.tsx:166`); the ingredient header says "Concentration (%)" although other units are kept (D39); no size check in the browser before upload; an exception inside `startTransition` in `UploadControl` is not caught (suspected) | Fix each |

### What works well

- The server re-checks authority on every action.
- Error messages are safe.
- Sequential, revision-checked autosave with a visible conflict state (apart from QA-M2).
- Careful status wording with an automated assertion detector.
- Every dashboard navigation item exists.
- Form semantics: labels wrap their controls, `fieldset`/`legend`, `role="alert"`, an `aria-live` autosave status, and headings that go h1 → h2 → h3.
- Broad tests: unit, real Postgres, Storage with ClamAV, stripe-mock, real Chromium, e2e and timings.

## 4. PDF engine findings

### Facts established from the committed samples (verified)

| Property | Result |
|---|---|
| Body fonts | Inter Regular, SemiBold, Bold and Italic embedded from the repository as subset CID TrueType with ToUnicode |
| Footer font | **Host system font.** `footerTemplate` uses `font-family:sans-serif` (`lib/pdf/template.ts:588-592`). Here it resolved to the system Inter and was embedded as **six Type 3 fonts** (`pdffonts sample-GB.pdf`) |
| Text | Selectable and searchable; Unicode correct (dashes, quotation marks, CO₂, α, °) |
| Metadata | Title set; **no Author**; Creator HeadlessChrome, Producer Skia; `/Lang en-GB`; DisplayDocTitle; **no XMP, no OutputIntent, no trailer `/ID`**; PDF 1.4 |
| Tagging | Marked, with a structure tree (H1, H2, H3, tables with header scope, lists, paragraphs). **`/Strong` has no RoleMap**; the footer is **neither tagged nor marked as an artifact**; about 738 NonStruct wrappers |
| Outline and contents | Outline correct and nested, matching the contents page numbers; **no link annotations** on the contents page |
| Long names | Cover wraps; contents moves to page 3; footer truncated with an ellipsis |
| Package | Entries stored uncompressed with a fixed mtime; `sha256sum -c SHA256SUMS` passes; CPSR byte-identical to the fixture (`fb14abc4…`); manifest records role, source, signature flag and CPSR declaration |

### Findings

**PDF-M1. The footer depends on the host's fonts (Medium, verified).**
- This contradicts `milestone-5-report.md:46` ("fonts are embedded from the repository").
- Output differs between this container, CI and Vercel, and on a minimal serverless Chromium the footer could lose its glyphs. The Type 3 fonts are also poor for accessibility and extraction.
- **Fix:** an inline Inter `@font-face` inside the footer template.
- **Test:** every font in every sample is `Inter-*` and none is Type 3.

**PDF-M2. Writing systems outside Latin, Greek and Cyrillic (Medium, suspected until rendered on the target runtime).**
- Inter has no Arabic, Hebrew, Devanagari, Thai or CJK glyphs, and the fallback is the host's `sans-serif`.
- On Vercel such characters may render as empty boxes. If the product name loses its text, `verifyPdf` rejects the cover (`render.ts:91-93`) on every attempt. The customer is not charged, but can never generate.
- There is no right-to-left handling.
- **Decision D44:** which scripts to support. Then either bundle Noto subsets with `unicode-range` and isolate customer values with `<bdi>`, or refuse unsupported characters at input with a clear message, not in the job.
- **Test:** fixtures with Greek, Cyrillic, Polish, Arabic and Chinese names.

**PDF-M3. Accessibility (PDF/UA) is incomplete (Medium, verified).**
- The footer is not an artifact (veraPDF PDF/UA-1 rule 7.1-3).
- `/Strong` has no RoleMap.
- There is no XMP `dc:title`.
- There is no Author.
- **Positives:** `/Lang`, Title, DisplayDocTitle, headings, and table header scope.
- **Fix:** post-process to add XMP, a RoleMap (`Strong` → `Span`) and artifact marking; or move the footer into the document flow.
- **Test:** veraPDF PDF/UA-1 in CI, which is open source and free.
- Do not claim accessibility conformance before it passes (D43).

**PDF-M4. PDF/A is not achievable from Chromium output alone (Medium; feasibility verified).**
- **Missing for PDF/A-2b:** an XMP packet with `pdfaid`, an sRGB OutputIntent, a trailer `/ID`, and metadata that matches the Info dictionary.
- **Favourable:** no transparency groups, and the body fonts are fully usable.
- **Routes:**
  1. Post-process with a PDF library that adds XMP, an OutputIntent and an ID without re-rendering, then validate with veraPDF. This is recommended.
  2. Ghostscript `-dPDFA=2`, which rewrites the file and can damage the structure tree and fonts. Not recommended.
- **Originals stay out of the PDF.** PDF/A-2 forbids non-PDF/A attachments, and PDF/A-3 would mean embedding signed files. The separate package (D35) remains right.
- **No PDF/A claim until veraPDF passes in CI.** The target conformance level is D43.
- **Integrity:** post-processing changes the generated PDF's bytes. It must happen **before** the hash is recorded and never touches a customer original.

**PDF-L1. Contents page numbers come from text search (Low, verified).** `findSectionPages` (`render.ts:44-59`) searches for heading text, so customer text that repeats a later heading (for example "see 5. Method of manufacture") could give a wrong page number, and verification would still pass. **Fix:** read the page numbers from the PDF outline, which Chromium emits correctly. **Test:** a fixture whose description contains a heading.

**PDF-L2. The contents page has no links (Low).** **Fix:** internal anchors.

**PDF-L3. Footer truncation can split a character (Low).** It uses `slice(0, 57)` (`template.ts:589`). **Fix:** truncate by grapheme (`Intl.Segmenter`).

**PDF-L4. `verifyPackage` does not reject extra ZIP entries (Low).** **Fix:** assert that the set of entries equals the manifest files plus `manifest.json` and `SHA256SUMS`.

**PDF-I1. Page breaks are well handled (Info).** Rows avoid breaking, table headers repeat, and headings avoid breaking after themselves. A single very tall cell (for example a 5,000-character description) cannot split. The cover's `overflow-wrap: anywhere` breaks very long unbroken words in the text layer.

### CPSR and originals (verified working)

- Originals are never placed inside the PDF.
- The CPSR is re-hashed before rendering, and every original before export, with integrity checks recorded (`lib/pdf/generate.ts:72-106`).
- The ZIP is unpacked and verified against the manifest and SHA256SUMS before storage.
- Downloads are re-hashed.
- The pipeline test runs `sha256sum -c` and `openssl cms -verify` on the signed CPSR fixture.

## 5. Golden and visual regression tests (designed, not built)

1. **Pin one Chromium build** for golden runs, preferably the serverless build chosen in D36.
2. **Use only repository fonts** (after PDF-M1).
3. **Fix the inputs:** a fixed `generatedAt` and fixed snapshots for GB, NI and EU, plus the stress cases (long names, a 300-ingredient formula, 200 supporting documents, mixed scripts, every status combination).
4. **Golden comparison:** extracted text per page, page count, outline, contents numbers, font list (Inter only, no Type 3), metadata fields and tag-tree summary. Ignore creation dates and object ids.
5. **Visual regression:** rasterise selected pages (cover, contents, formula table, document index, final page) at 72–100 dpi with `pdftoppm` and diff them with a small tolerance. Update baselines only through a reviewed command.
6. **ZIP:** keep byte-level determinism (already tested) and add the extra-entry check (PDF-L4).
7. **veraPDF:** PDF/UA-1 and the D43 PDF/A level as a CI step. It is informational until D43 is approved, then blocking.

## 6. Accessibility test plan (application)

- **axe-core in e2e:** sign-in, register, overview, product, formulation, every wizard step, credits, settings and versions. Zero serious or critical violations.
- **Keyboard-only journey:** register, create a product, fill the wizard, upload and review, using no mouse. Focus must always be visible.
- **Zoom:** 200 % zoom and 375 px width with no loss of content.
- **Screen reader:** a manual pass with NVDA or VoiceOver on the wizard and upload before launch. This is recorded as a manual check, not automated.

## 7. Items needing external input

- **D13, D40, D41:** content of the regulatory profiles, notification wording and Responsible Person arrangements (qualified cosmetics regulatory professional).
- **D30, QA-H2:** legal pages and consumer disclosures (lawyer).
- **D48:** scope of personal-data rights per member (privacy specialist).
- **D43:** whether PDF/A or PDF/UA conformance is a product promise (owner decision, technical feasibility above).
