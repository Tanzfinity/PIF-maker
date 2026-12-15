# ADR 0004 — Corrections versus material changes (D17)

- **Status:** Accepted
- **Date:** 2026-12-15
- **Decided by:** product owner
- **Refines:** [ADR 0003](0003-generation-charging-privacy-and-preservation.md) §1

## Decision

The material and minor field categories of materiality rules v1 stay as they are. Within material
fields, the system now separates **correcting the record** (free) from **changing the product**
(1 credit):

- **Free:**
  - automatic spelling corrections (a strict deterministic rule: edit distance ≤ 2, no digit
    changed);
  - customer-declared corrections of data-entry errors, with a mandatory reason;
  - returning to any already-covered material state;
  - minor revisions, failed generations, technical re-renders and identical re-rendering.
- **1 credit:** any material change not classified as a correction. That means a genuine
  formulation change, new concentrations, product purpose, manufacturer or site, RP legal
  identity, or claim types.

## Safeguards

1. An append-only `change_history` table, filled by database triggers, records every change to
   product, formulation, ingredient, PIF and RP data.
2. A server-side itemised diff identifies the exact changes that trigger a credit.
3. The customer is told in plain language why a credit is needed.
4. A confirm-or-cancel step comes before any reservation. A classification token protects against
   stale confirmations.
5. Declared corrections are free, and they are printed in the PIF revision log.
6. Covered states include paid versions and correction revisions, so returning to them is free.
7. Failed, technical and identical generations are never charged.
8. Everything is deterministic TypeScript and SQL on the server. AI plays no part.

## Consequences

- Corrections rely partly on the customer's own declaration. The deterrents are the visible
  revision log in the regulatory document, the CPSR re-confirmation, admin abuse review and the
  Terms. This was preferred over hard limits, which could charge for genuine corrections.
- Schema: adds `change_history` (32 tables in total). `pif_versions.charge_type` gains
  `free_correction`. New function `preview_generation`.
