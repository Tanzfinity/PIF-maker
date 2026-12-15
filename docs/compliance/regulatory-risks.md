# Regulatory model and risk register

Status: **proposed, awaiting qualified review** (2026-12-15). This document is engineering
guidance, not legal advice. Every regulatory profile, template and rule must be reviewed by a
qualified cosmetics regulatory professional before commercial launch (CLAUDE.md §6).

## 1. Markets and profiles

| Profile | Legal basis (to be confirmed by reviewer) | Things that differ |
|---|---|---|
| `GB` | UK Cosmetics Regulation: Regulation (EC) 1223/2009 as retained/assimilated and amended by Schedule 34 of the Product Safety and Metrology etc. (Amendment etc.) (EU Exit) Regulations 2019 | RP established in the UK. Notification via the OPSS Submit Cosmetic Product Notifications (SCPN) service. GB-specific annex amendments over time. PIF in English. |
| `NI` | Regulation (EC) 1223/2009 applies in Northern Ireland under the Windsor Framework | RP established in **NI or the EU**. Notification via the EU CPNP. EU annex amendments apply. |
| `EU` | Regulation (EC) 1223/2009 and implementing acts, e.g. Regulation (EU) 655/2013 on claims criteria | RP established in the EU. CPNP. PIF language must be easily understood by the competent authority of the member state where it is kept. |

A product sold in both GB and NI needs **two `pif_records`** (one per market), each pinned to its
own profile version. The UI can prefill the second from the first, but they are validated
separately.

Profiles are versioned (`GB v1`, `GB v2`…). A `pif_version` pins the profile version it was
validated against, and the PDF prints that reference. When the law changes, a new profile version
is added. Old generated PIFs keep their reference, and drafts show "profile updated, re-check".

## 2. PIF content, Article 11(2)-style structure (all profiles)

| Section | Source in the app | Rule severity |
|---|---|---|
| (a) Product description allowing clear attribution | Wizard step 1, plus formulation version | blocking if absent |
| (b) CPSR, Annex I Part A + Part B | **Uploaded** professional CPSR (step 5) | blocking if absent. A warning when the CPSR's product name or formula version doesn't match (AI-assisted comparison, human-confirmed). |
| (c) Manufacturing method + GMP statement (ISO 22716 reference) | Step 4 plus uploaded evidence | blocking if absent |
| (d) Proof of claimed effect, where justified by nature or effect | Step 6 plus evidence | warning per unsupported claim |
| (e) Animal testing data | Step 6 declaration | blocking if no declaration |
| Retention and access | Guidance plus PDF cover note | info. "Keep for 10 years after the last batch is placed on the market, accessible at the RP address on the label." |

**What PIF Studio generates:** a structured, indexed PIF dossier that assembles the customer's
data and **attaches** their documents. It does not generate a CPSR, a safety assessment or a
compliance determination.

## 3. Hard product rules (enforced in code and tests)

1. No code path produces CPSR Part B text, a safety conclusion or the words "safe",
   "approved" or "compliant" about a product. A test greps templates and AI prompts for these, and
   output filters check drafted text.
2. An incomplete PIF carries **"INCOMPLETE — NOT SUITABLE FOR SUBMISSION OR INSPECTION"**
   on the cover and on every page footer, plus a list of missing items. The customer can still
   generate it (useful as a working draft), but it uses a credit only if they confirm in a dialog
   that it is incomplete. *Decision needed:* should incomplete PIFs be generatable at all? See the
   open decisions.
3. An uploaded CPSR is embedded byte-for-byte. The app never edits, re-paginates its contents or
   OCR-replaces it. The PDF index lists its SHA-256.
4. The cover page carries the disclaimer: prepared from customer-supplied information, not
   reviewed by PIF Studio, not a certificate, the RP remains responsible.
5. No "certificate", "compliance badge" or similar output exists anywhere.

## 4. Risk register

| # | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| R1 | Customers treat the generated PIF as proof of compliance | High | High (consumer harm, liability) | Rules 2–5. Onboarding acknowledgement. Regulatory Disclaimer page. Marketing copy reviewed so it never says "compliant PIF". Professional indemnity insurance. |
| R2 | Regulatory templates are wrong or outdated | Medium | High | Qualified review gate (`regulatory_profiles.status = approved` needed in prod). Versioning. Review cadence. Changelog. |
| R3 | AI extraction error (wrong concentration or INCI) lands in the PIF | Medium | High | Original value and source quote kept. Confidence. Mandatory human confirmation. Diff view against the source. Deterministic sanity checks (sum ≈ 100 %, unit parsing). |
| R4 | Handmade sellers assume they can skip a safety assessor | High | High | Strong guidance in step 5. The "missing CPSR" warning is blocking. FAQ explains Article 10. An optional directory of assessors (later, not in scope). |
| R5 | GB/NI confusion (wrong RP location, wrong notification portal) | Medium | Medium | Separate profiles. RP-location rule. Market-specific guidance text. |
| R6 | Retention: the customer cancels and assumes the files are gone, or deletes them within 10 years | Medium | Medium | Free continued storage after cancellation. Deletion flow warns about the 10-year duty and forces an export first. |
| R7 | Consumer-law exposure on subscriptions and digital credits | Medium | Medium | See §5 |
| R8 | Data protection: trade-secret formulations sent to a US AI processor | Medium | High (trust) | DPA, sub-processor list, transfer mechanism, opt-in before first AI use, no training on data, consider EU residency |
| R9 | EU AI Act transparency | Low | Low | Label AI-drafted text and extracted values in the UI and the audit trail |

## 5. Consumer and commercial law items for legal review before launch

- **Cancellation rights for digital content and services** (UK Consumer Contracts Regulations
  2013, EU Consumer Rights Directive): 14-day withdrawal. Supply of digital content or services
  can start in the window only with express request and acknowledgement. Checkout needs that
  consent captured and stored.
- **UK DMCC Act 2024 subscription contract regime**: pre-contract information, reminder notices,
  easy online cancellation and cooling-off rules. **Check commencement dates at the time of
  launch.** The annual plan's renewal reminder is likely in scope.
- **Purchased credit expiry policy**: "no expiry while the account is active" must define
  "active", what happens on account deletion or dormancy, and refund of unused credits.
- **Pricing display**: VAT-inclusive consumer prices, B2B invoices with VAT numbers, EU OSS.
- Terms, Privacy, Cookie Policy, DPA and Regulatory Disclaimer are drafted in Milestone 7
  **for legal review**. They are not final text.
