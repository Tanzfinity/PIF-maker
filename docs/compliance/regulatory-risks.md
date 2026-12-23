# Regulatory model and risk register

Status: **approved direction, awaiting qualified regulatory review** (ADR 0002, ADR 0003, 2026-12-15).
This is engineering guidance, not legal advice. Every regulatory profile, template and rule must be
reviewed by a qualified cosmetics regulatory professional before commercial launch.

## 1. Markets and profiles

| Profile | Legal basis (to be confirmed by reviewer) | Differences |
|---|---|---|
| `GB` | UK Cosmetics Regulation: Regulation (EC) 1223/2009 as retained and amended for GB (Schedule 34, Product Safety and Metrology etc. (Amendment etc.) (EU Exit) Regulations 2019) | RP established in the UK; SCPN notification; GB annex amendments; English |
| `NI` | Regulation (EC) 1223/2009 applies in Northern Ireland under the Windsor Framework | RP established in **NI or the EU**; CPNP notification; EU annex amendments |
| `EU` | Regulation (EC) 1223/2009 and implementing acts (e.g. Regulation (EU) 655/2013 on claims) | RP established in the EU; CPNP; PIF language understood by the competent authority |

A product sold in both GB and NI has **two `pif_records`**, validated separately. Profiles are
versioned. A PIF version pins the profile version it was checked against, and the PDF prints that
reference.

## 2. PIF content (Article 11(2) structure, applied per profile)

| Section | Source | Rule severity |
|---|---|---|
| (a) Product description allowing clear attribution | Step 1 plus formulation version | blocking |
| (b) CPSR (Annex I Part A + Part B) | **Uploaded** professional CPSR (step 5) | blocking if missing or not declared signed. The CPSR is never read by AI. |
| (c) Manufacturing method and GMP statement | Step 4 plus evidence | blocking |
| (d) Proof of claimed effects, where justified | Step 6 plus evidence | warning per unsupported claim |
| (e) Animal testing data | Step 6 declaration | blocking |
| Retention and access | Guidance and PDF cover note | info: keep for 10 years after the last batch is placed on the market, accessible at the RP address on the label |

## 3. Document status model

The system always shows exactly one documentation state, plus a separate CPSR state. Both are
derived by deterministic code from `regulatory_rules`; AI never sets them.

| State | Where | Meaning | Approved UI and PDF wording |
|---|---|---|---|
| **Draft** | `pif_records.lifecycle_status = draft` | Being prepared; nothing generated yet | "Draft — not generated" |
| **Incomplete PIF** | `documentation_status = incomplete` | At least one blocking rule fails | "Incomplete PIF — required documentation missing" plus the list of missing items. No final PDF is generated (ADR 0005); only the watermarked, unstored draft preview is available. |
| **All required documentation supplied** | `documentation_status = documentation_supplied` | Every blocking rule passes, meaning the required items are **present**. It does **not** mean their content is correct. | "All required documentation supplied — not a compliance or safety determination" |
| **Professional CPSR missing** | `cpsr_status = missing` or `uploaded_pending_declaration` | No CPSR, or one uploaded without the user's declaration that it is a complete assessment signed by a qualified safety assessor | "Professional CPSR assessment missing", shown as a separate, prominent banner |

Rules:

- `documentation_supplied` is impossible while `cpsr_status ≠ uploaded_declared_signed`. A
  missing CPSR always means an incomplete PIF.
- The CPSR declaration is the **customer's** statement, recorded with who made it, when, and the
  assessor's name.
- The app records a **technical** digital-signature integrity check (§4a). It never claims to
  have verified the assessor's qualification or the assessment's content.
- `pif_versions` freezes both states at generation time. The PDF cover shows the frozen state and
  the profile version.

## 4. Regulatory language controls (context-aware, ADR 0003)

There is **no blanket ban** on words such as *safe*, *compliant*, *approved* or *certified*.
PIF Studio must be able to explain the law ("Article 3 requires a cosmetic product made available
on the market to be safe for human health"; "the CPSR must be signed by a qualified safety
assessor"). What is prevented is an **unsupported assertion that a specific product or PIF is
safe, compliant, approved or certified**.

| Statement type | Example | Allowed? |
|---|---|---|
| Explanation of a legal requirement | "The Regulation requires a safety assessment before a product is placed on the market." | ✓ |
| Guidance on what is missing | "A PIF must include proof of claimed effects. No evidence has been uploaded for the claim 'hydrating'." | ✓ |
| Attributed quotation from the customer's own document | "The uploaded CPSR (assessor: J. Smith, 12 Mar 2026) states: '…the product is safe for human health…'" (quoted, attributed, linked) | ✓ |
| Deterministic status wording from §3 | "All required documentation supplied — not a compliance or safety determination" | ✓ |
| Platform or AI assertion about this product | "Your product is safe." / "This PIF is compliant with EU law." / "Approved for sale in GB." / "Certified PIF." | ✗ |
| Implied verdict | "Everything checks out — you're ready to sell." | ✗ |

### Controls

PIF Studio has no AI feature (ADR 0003, Amendment 1 to §3). Controls 1, 3 and 5 therefore apply to
retained, disconnected code, and would be conditions for any future AI text. Controls 2 and 4 apply today.

1. **Structural (primary).** AI output schemas have **no field** for a product safety or
   compliance verdict. Status is set only by the deterministic state machine (§3) using fixed
   wording. The model cannot return a verdict that the app would display as one.
2. **Attribution model.** Text taken from customer documents (for example a CPSR conclusion) is
   stored and shown as a **quotation** with source document, page and date. It is never re-voiced
   as PIF Studio's statement.
3. **Claim-assertion check on AI free text** (Drafting Assistant, explanations). This is a
   two-stage check:
   - (a) A deterministic detector flags sentences where the **subject is the customer's product,
     PIF, formula or documentation**, the predicate asserts **status** (is/are safe, compliant,
     approved, certified, meets all requirements, ready for market), and the sentence is not
     negated, conditional, a quotation or about legal requirements in general.
   - (b) Flagged or borderline text goes to a cheap classification call with a fixed rubric. A
     positive result **blocks** the text, and the assistant regenerates with a corrective
     instruction or shows "suggestion withheld". If AI is unavailable, stage (b) fails closed:
     flagged text is withheld.
   Every block is logged, without content, to `ai_usage_events` (outcome `blocked_assertion`).
4. **Human-written content** (templates, UI strings, emails, marketing) is governed by **editorial
   review**, not by automated bans. It goes through a regulatory copy checklist in pull requests,
   plus legal review before launch. The detector runs over template strings in CI as a
   **warning**, so reviewers see candidate issues without legitimate explanations being blocked.
   **Milestone 2 implementation:** `findStatusAssertions` in `lib/regulatory/status.ts` (stage (a)).
   CI **fails** if any fixed platform wording asserts status: the four status labels, CPSR
   details, the "supplied" explanation, the disclaimer, the preview watermark, error messages and
   the guidance of every seeded rule. Page and component text is scanned and candidates are
   **reported as warnings** (control 4). Stage (b) and the 200-sentence corpus belong to
   Milestone 3, when AI free text first appears; Milestone 2 has a small labelled set in
   `tests/unit/status-wording.test.ts`.
   **Milestone 3 implementation:** `findAiAssertions` in `lib/ai/language.ts` extends stage (a) for
   AI-written text (claims of professional verification, produced assessments, "safe for use",
   "meets all requirements", "ready for market", implied completion). Stage (b) is **not built**:
   flagged text is always withheld (fail-closed). The labelled corpus
   (`tests/fixtures/regulatory/assertion-corpus.ts`, over 200 sentences) runs in CI against the
   targets in control 5. Verbatim status wording in a customer document is kept as an attributed,
   flagged quotation (control 2).
   **Before Milestone 4:** exemptions are clause-scoped. A negation, condition or attribution
   removes only the words it governs ("not approved", "must be safe", "by your safety assessor");
   the rest of the sentence is still checked, which closes bypasses such as "The product is
   approved, no doubt." The corpus has **429 sentences**: 204 of 204 disallowed blocked, 1 of 225
   allowed wrongly withheld ("Nothing here means the product is approved."), pinned in the test as
   the only known false positive and kept withheld on purpose
   (`docs/reviews/pre-milestone-4-decisions.md` §6).
5. **Evaluation set.** A labelled corpus (≥ 200 sentences, allowed and disallowed, including
   negations, quotations, conditionals and legal explanations) runs in CI. Targets: ≥ 99 % of
   disallowed assertions blocked and ≤ 5 % of allowed sentences wrongly blocked. The thresholds
   are reviewed with the regulatory reviewer.

### Other hard rules (enforced in code and tests)

1. **No CPSR content is generated.** The Drafting Assistant is barred from producing CPSR Part A or
   Part B text, safety conclusions and claims-substantiation outcomes.
2. **Cover disclaimer on every PDF:** prepared from customer-supplied information; not reviewed by
   PIF Studio; not a certificate or a safety or compliance determination; the Responsible Person
   remains responsible.
3. **No certificate or badge output** exists anywhere.
4. **AI-derived values:** none can be created. Any accepted before Amendment 1 keep their history in
   `ai_suggestions` and the audit log.

### Draft profiles and rules seeded in Milestone 2 (D13)

GB, NI and EU profiles v1 are seeded with `status = 'draft'` and 18 rules each. The rules check
**presence only**: blocking for product name, category and intended purpose, Responsible Person
details, manufacturer, ingredients, manufacturing method, GMP statement, a declared CPSR and animal
testing information; warnings for description, concentrations, GMP evidence, stability,
microbiology, packaging and claims evidence (migration 14 aligned claims evidence with §2);
information for the notification reference. The wizard labels every profile "draft, awaiting
professional review". None of this has been reviewed by a qualified professional.

## 4a. CPSR and original-document preservation (ADR 0003)

Uploaded professional CPSRs, and in fact all uploaded originals, are **immutable original files**.

| Preserved | How |
|---|---|
| Original file | The exact bytes are stored once in the private `documents` bucket. The storage policy forbids update and overwrite, and no code path writes to an existing object. Quarantine promotion re-hashes the promoted object and rejects any mismatch. |
| File hash | SHA-256 computed at the scan step, stored on `pif_documents.sha256`, and re-verified on every download and export and by the daily integrity sweep (a rotating batch, Milestone 6 Stage 2) (mismatch → alert, file marked `integrity_failed`). |
| Upload date | `uploaded_at` set by the server (database time), never by the client |
| Source information | `original_filename`, `uploaded_by`, `source_type` (`safety_assessor`, `manufacturer`, `supplier`, `laboratory`, `customer`, `other`), `source_name` (for example the assessor or lab), `source_reference` (report number), CPSR declaration fields |
| Original digital signature | At upload, a **read-only** parser detects PDF signature fields and records `signature_present`, `signature_info` (signer certificate subject, signing time, covered byte range, whether the signature covers the whole file) and `signature_integrity` (`not_signed`, `intact`, `broken`, `unknown`). This is a technical integrity check, not legal validation of the signer. The file is never re-saved, so the original signature stays exactly as received. |

**Processing never modifies a CPSR.** Malware scanning and
previews read the original or work on a derived temporary copy. Derived copies are never stored as
the original or exported in its place.

**Export without compromising integrity:**

- The **PIF package** (zip) contains the original CPSR byte-for-byte in `/originals/`, with
  `manifest.json` / `SHA256SUMS`. Anyone can verify the hash, and a signed PDF still validates in a
  PDF reader.
- The **PIF PDF** embeds the original CPSR as an unchanged file attachment. Its CPSR section shows
  the filename, SHA-256, upload date, source, declaration and signature status, and tells the
  reader that the original is attached and included in the package. CPSR pages are **never**
  merged into the PIF PDF.
- The original is also downloadable on its own from the PIF Library.

## 5. Risk register

| # | Risk | L | I | Mitigation |
|---|---|---|---|---|
| R1 | The PDF is treated as proof of compliance | High | High | §3 status model, §4 rules, onboarding acknowledgement, Regulatory Disclaimer page, marketing copy review, professional indemnity insurance |
| R2 | Templates or rules are wrong or outdated | Med | High | Only `approved` profiles in production; versioning; review cadence; changelog |
| R3 | An AI extraction error reaches the PIF | Low | High | No AI extraction exists, and no stored suggestion can be accepted (ADR 0003, Amendment 1 to §3) |
| R4 | Handmade sellers skip the safety assessor | High | High | Blocking CPSR rule, separate CPSR banner, guidance on Article 10 |
| R5 | GB/NI confusion | Med | Med | Separate profiles, RP-location rule, market-specific guidance |
| R6 | 10-year retention neglected | Med | Med | Free storage after cancellation; deletion warns and forces an export |
| R7 | Consumer-law exposure (subscriptions, digital credits) | Med | Med | §6 |
| R8 | Trade secrets sent to an AI processor | Low | High | Prohibited and refused in configuration, code and database (`ai-data-processing.md` §1) |

## 6. Consumer, commercial and tax law items for professional review before launch

- 14-day withdrawal rights for digital services and content (UK CCRs 2013, EU CRD); express
  consent and acknowledgement captured at checkout.
- UK DMCC Act 2024 subscription contract rules; **check commencement dates at launch**.
- Purchased-credit expiry, dormancy and refund policy wording.
- VAT treatment. The architecture supports it, but tax collection stays **off** until the
  treatment is confirmed. The list of questions is in `docs/decisions/0001-open-decisions.md`
  §Tax.
- Terms, Privacy, Cookie Policy, DPA and Regulatory Disclaimer are drafted in Milestone 7
  **for legal review**.
