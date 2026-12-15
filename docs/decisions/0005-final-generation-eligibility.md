# ADR 0005 — Final PIF generation eligibility and export packages

- **Status:** Implemented; awaiting owner acceptance with Milestone 5
- **Date:** 2026-12-15
- **Source:** the owner's Milestone 5 instruction ("An incomplete PIF must not be presented as a
  final PIF"; "Enforce all generation conditions server-side"; "include the original CPSR as a
  separate, byte-identical file in the ZIP package")
- **Refines:** [ADR 0003](0003-generation-charging-privacy-and-preservation.md) and
  `docs/compliance/regulatory-risks.md` §2

## Decision

1. **Only eligible records produce a final PIF.** A final PIF is generated only when all required
   documentation is supplied, the current professional CPSR is uploaded and its declaration
   confirmed, the completeness check is newer than every change to the record, and the version's
   snapshot matches the record's market, regulatory profile and documents. The database decides
   (`app.generation_ineligibility`, called by `request_generation`); a refusal creates nothing and
   charges nothing.
2. **No "incomplete" final PDF.** The earlier design allowed a final PDF of an incomplete record
   with an "INCOMPLETE" watermark on every page. That is withdrawn: incomplete records use the
   watermarked, unstored **draft preview** only. The four statuses (Draft, Incomplete PIF, All
   required documentation supplied, Professional CPSR missing) are unchanged.
3. **Originals go in the export package, not into the PDF.** The PIF PDF references every
   document (package path and SHA-256) and never reproduces or embeds the CPSR. The export
   package (ZIP) carries the final PDF, every original byte-identical, a document index,
   metadata, `manifest.json` and `SHA256SUMS`. Embedding originals as PDF file attachments,
   mentioned in ADR 0003 and the implementation plan, is not done (D35).
4. **Export integrity.** Every original and the PDF are re-hashed before packaging; a mismatch
   fails the export, marks the document `integrity_failed` and is audited.
5. **Execution limits (D21).** Rendering and packaging are separate background jobs with a
   45-second lease each, inside the 50-second worker budget.

## Consequences

- The generate button appears only for eligible records; otherwise step 7 lists what is missing.
- Credit rules, prices and allocations are unchanged.
- A CPSR declaration reset (declared formulation correction, ADR 0004) now also clears the
  document's declaration, so the customer must confirm it again before the next generation.
  Before this fix the reset left the document declared, the re-declaration was refused, and the
  record could not become eligible again.
- Customers who want a single file get the ZIP; anyone can verify it with `sha256sum -c SHA256SUMS`.

## Open

- D35: whether PDF file attachments are still wanted in addition to the package.
- Professional review of the PIF template wording and the regulatory profiles (still drafts).
