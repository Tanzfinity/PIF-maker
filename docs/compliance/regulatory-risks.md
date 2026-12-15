# Regulatory model and risk register

Status: **approved direction, awaiting qualified regulatory review** (ADR 0002, 2026-12-15).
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
| (b) CPSR (Annex I Part A + Part B) | **Uploaded** professional CPSR (step 5) | blocking if missing or not declared signed. A warning if the CPSR's product or formula reference looks mismatched (AI-assisted, human-confirmed). |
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
| **Incomplete PIF** | `documentation_status = incomplete` | At least one blocking rule fails | "Incomplete PIF — required documentation missing" plus the list of missing items. The PDF watermark on every page reads **"INCOMPLETE — NOT SUITABLE FOR SUBMISSION OR INSPECTION"**. |
| **All required documentation supplied** | `documentation_status = documentation_supplied` | Every blocking rule passes, meaning the required items are **present**. It does **not** mean their content is correct. | "All required documentation supplied — not a compliance or safety determination" |
| **Professional CPSR missing** | `cpsr_status = missing` or `uploaded_pending_declaration` | No CPSR, or one uploaded without the user's declaration that it is a complete assessment signed by a qualified safety assessor | "Professional CPSR assessment missing", shown as a separate, prominent banner |

Rules:

- `documentation_supplied` is impossible while `cpsr_status ≠ uploaded_declared_signed`. A
  missing CPSR always means an incomplete PIF.
- The CPSR declaration is the **customer's** statement, recorded with who made it, when, and the
  assessor's name. The app does not verify signatures and never claims it has.
- `pif_versions` freezes both states at generation time. The PDF cover shows the frozen state and
  the profile version.

## 4. Hard rules (enforced in code and tests)

1. **Forbidden wording.** No template, UI string, email or AI output may describe a product or
   document as "compliant", "approved", "certified", "safe", "safety-approved", "legally
   compliant" or similar. A CI test scans templates, i18n strings and AI prompts, and an output
   filter blocks drafted text containing these terms.
2. **No CPSR content is generated.** The Drafting Assistant is barred from CPSR Part A and Part B,
   safety conclusions and claims-substantiation outcomes.
3. **Uploaded CPSRs are embedded byte-for-byte**, and their SHA-256 is listed in the document index.
4. **Cover disclaimer on every PDF:** prepared from customer-supplied information; not reviewed by
   PIF Studio; not a certificate or a safety or compliance determination; the Responsible Person
   remains responsible.
5. **No certificate or badge output** exists anywhere.
6. **AI-derived values** are labelled in the UI and audit trail (supports EU AI Act transparency
   expectations).

## 5. Risk register

| # | Risk | L | I | Mitigation |
|---|---|---|---|---|
| R1 | The PDF is treated as proof of compliance | High | High | §3 status model, §4 rules, onboarding acknowledgement, Regulatory Disclaimer page, marketing copy review, professional indemnity insurance |
| R2 | Templates or rules are wrong or outdated | Med | High | Only `approved` profiles in production; versioning; review cadence; changelog |
| R3 | An AI extraction error reaches the PIF | Med | High | Provenance, confidence, mandatory confirmation, diff view, deterministic sanity checks |
| R4 | Handmade sellers skip the safety assessor | High | High | Blocking CPSR rule, separate CPSR banner, guidance on Article 10 |
| R5 | GB/NI confusion | Med | Med | Separate profiles, RP-location rule, market-specific guidance |
| R6 | 10-year retention neglected | Med | Med | Free storage after cancellation; deletion warns and forces an export |
| R7 | Consumer-law exposure (subscriptions, digital credits) | Med | Med | §6 |
| R8 | Trade secrets sent to an AI processor | Med | High | `security-model.md` §6, opt-in, DPA |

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
