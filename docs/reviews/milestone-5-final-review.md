# Milestone 5 — final review items A–D

Date: 2026-12-15. This responds to the owner's final Milestone 5 review. The six earlier
corrections are in `milestone-5-corrections.md`. Details of the rules are in
`docs/compliance/market-specific-data.md`.

**Unchanged:**
- final generation stays **off** (D37);
- no change to pricing, credits, charging, eligibility, the materiality rules or job processing;
- no deployment, live payments, real AI or paid services;
- no data deleted.

Milestone 6 has not been started.

Commit: `100ac32`. CI: run 49651655218, success (see §9).

## 1. Notification references (item A)

**Review of the existing model.**
- The reference was one free-text field in wizard step 2 (`pif_sections.data.notification_reference`).
- The wizard already labelled it SCPN for GB and CPNP otherwise, but stored no type with it.
- The snapshot, the draft preview and the PIF printed it under a generic "Notification
  reference" label.
- The completeness rule only checked that something was present.
- The sample fixture used `SCPN-FICTIONAL-000123` for every market, which is why the NI and EU
  samples showed an SCPN reference.
- A record's market is fixed when the record is created; customers have no update grant on it.

**Changes.**

| Area | Change |
|---|---|
| Rules module | `lib/regulatory/notification.ts`: GB→SCPN, NI→CPNP, EU→CPNP. A reference is assessed as `none`, `confirmed`, `unconfirmed` or `conflict`, and gets market-specific labels, notes and completeness messages. |
| Data | Step 2 gains `notification_system`, the customer's explicit confirmation. The step schema accepts only `SCPN`, `CPNP` or empty. |
| Database (server-side) | Migration `20261215002000`: `app.notification_system(market)` and the trigger `pif_sections_notification` refuse a confirmation for the other market's system, or a newly entered reference naming it (`NOTIFICATION_MARKET_MISMATCH`, with a clear customer message). Unchanged existing values are never refused. |
| Wizard | The field is labelled "SCPN notification reference (if notified)" or "CPNP …" by market, with a hint that PIF Studio does not submit or check notifications. A checkbox reads "This is my SCPN/CPNP reference for this product in …". A notice flags unconfirmed or conflicting references. |
| Snapshot | A new optional `notification` assessment. Older snapshots are untouched and still render with their original label. The snapshot version is unchanged, so they remain renderable. |
| PIF and draft preview | "SCPN/CPNP notification reference" appears only when confirmed for the market. Otherwise the reference is shown as entered under "Notification reference (not confirmed for this market)" or "(does not match this market)". No wording implies that PIF Studio made or checked a notification. |
| Completeness | `BUSINESS.NOTIFICATION` becomes the custom check `notification_reference_market`. It is still **info** (non-blocking) and passes only when the reference is confirmed. The rules version is now `completeness-v2`. |
| Samples | Fictional references per market: GB `SCPN-FICTIONAL-000123`, NI `CPNP-FICTIONAL-000456`, EU `CPNP-FICTIONAL-000789`. |

**Existing customer data was neither converted nor relabelled.**
- In the local database, 12 references existed before the change, and none has been given a
  confirmation.
- They are flagged for confirmation in the wizard, the completeness record, the draft preview and
  the PIF.
- A fingerprint of every step-2 reference taken before the test runs was identical afterwards
  (22 rows).

## 2. D39 accepted syntax and validation (item B)

| Result | Rule | Examples |
|---|---|---|
| **supplied** | a stored numeric value, or a typed value matching the grammar with a usable unit and possible values | `70`, `0.5 %`, `4,5 % w/w`, `<0.03 %`, `≤0,1 % w/w`, `<=0.03 %`, `1-2 %`, `0,5–1,0 % w/w`, `1 to 2 %`, `120 ppm`, `15 mg/kg` |
| missing | empty | `""`, spaces |
| unquantified | anything outside the grammar | `trace`, `low`, `as required`, `q.s.`, `ad 100`, `>0.1 %`, `≥ 1 %`, `approx. 2 %`, `~2 %`, `-1 %`, `1e-3 %`, `0.5 % or 1 %`, `5 % m/m` |
| ambiguous | the unit is unknown or contradicts the recorded unit; a comma that could be a thousands separator; a unit on only the low end of a range, or two different units | `1,000 ppm`, `120 ppm` recorded as `%`, `0.5` with no unit, `1 % - 2` |
| invalid | above 100 %, or above 1 000 000 ppm or mg/kg; a zero limit; a reversed or empty range | `120 %`, `<0 %`, `2-1 %`, `1-1 %` |

The full grammar is in `lib/regulatory/concentration.ts` and `docs/compliance/market-specific-data.md`
§2.
- Only "supplied" counts as present. The other results are reported separately in the
  (non-blocking) warning, with "Values are kept as entered."
- Values are never changed and no number is derived. The check verified that the completeness
  input is unchanged after evaluation.
- Tests: 71 grammar and rule cases (`tests/unit/concentration.test.ts`).
- D39 is recorded in the decision register as approved and implemented.

## 3. Responsible Person market arrangements (item C): findings, nothing changed

`docs/compliance/market-specific-data.md` §3 and D41.
- A Responsible Person in any country can be selected for any market.
- `market_scope` is only a label in the selector ("— not set for this market").
- A new Responsible Person has **all three markets ticked by default**.
- The completeness rule checks only that a name, address and country are present.
- The PIF prints the person as recorded.

The NI and EU samples deliberately keep the GB fictional Responsible Person, so the issue stays
visible for review. No legal conclusion was drawn and no customer record or form default was
changed. Options for qualified review are listed in D41.

## 4. Test results (all run on the final code)

| Check | Result |
|---|---|
| ESLint, Prettier, TypeScript | passed |
| Unit | 21 files, **276 passed** (new: `notification.test.ts`, `concentration.test.ts`) |
| Database, storage, PDF and pipeline integration (real Postgres, Storage, ClamAV, Chromium) | 18 files, **252 passed** (new: `db/notification.test.ts`, `pdf/notification.test.ts`, for all three markets) |
| Production build | passed |
| E2E (Playwright) | **12 passed** (new: `notification.spec.ts`, which covers the GB, NI and EU labels, refusal of the other system, confirmation, preview, and an existing reference flagged and then confirmed) |

## 5. Samples and inspection

All samples in `docs/reviews/milestone-5-samples/` were regenerated from the final code.

**Visual check.** I inspected the NI section 1 page as an image (CPNP label, reference and note).

**Text extraction, all samples:**
- GB shows "SCPN" 3 times and "CPNP" never; NI and EU show "CPNP" 3 times and "SCPN" never.
- Contents page numbers match the section pages and every page has its "Page N of M" footer,
  including the long-name sample whose contents is on page 3.
- There is no doubled unit, and `<0.03 %` prints once.

**E2E PDF.**
- With no reference entered, it reads "SCPN notification reference: Not provided — No SCPN
  reference has been recorded. PIF Studio does not submit or check notifications."
- Under D39, LINALOOL `<0.03 %` now counts as present.

## 6. Integrity

All fingerprints were taken before the test runs and compared afterwards.

| Check | Result |
|---|---|
| Formulation values (268 ingredient rows) | identical fingerprint |
| Generated version snapshots (361) | identical fingerprint; no historical snapshot changed |
| CPSR in both packages | SHA-256 `fb14abc4293eaf982f0ba2cc67b1f3cd3ca9d3a9b707ef7ee72809e518fa3339`, byte-identical to the uploaded file |
| SHA256SUMS | 12/12 (e2e) and 13/13 (pipeline) verify; every original's hash matches its stored `pif_documents.sha256` |
| Credits, eligibility, charging, jobs | no code or migration change; all their database tests and the E2E generation journey pass |
| D37 | `pdf_generation` is false in migrations and in the local database |

## 7. Architecture changes reported

These are additive, with no table changes:
- a database trigger and function;
- a new optional snapshot field (the snapshot version is unchanged, so earlier versions remain
  renderable);
- the completeness rules version is now `completeness-v2`; results recorded earlier keep `v1`.

## 8. Remaining regulatory decisions and risks

- **D40:** qualified review of the SCPN/CPNP mapping and wording. Also decide whether an
  unconfirmed or conflicting reference should block final generation; it does not now. Reference
  formats are not validated, because there is no authoritative format.
- **D41:** Responsible Person establishment and market arrangements. Until decided, PIFs can show
  an arrangement that may not be valid for NI or the EU, with no warning.
- **D13:** all three profiles stay **draft** until professional review.
- **Still open:** D33–D38, the Platform Admin Console (mandatory before launch), and professional
  review of the templates.

## 9. Commit and CI

Implementation commit `100ac323cb7bd001829586c325085a4c947ba5ed`. GitHub Actions run **49651655218**: completed, **success**.
