# Label maker (stage 1)

Built on 2 January 2027 after the owner's "Yes go ahead and build stage 1". Great Britain only, for the
preview with invented products. **Not accepted, and the label rules have not been reviewed by a qualified
professional (D13).**

## What it does

A product page has a **Labels** section. A label takes the brand, name, formula version and Responsible
Person from the PIF data; the rest is typed in (contents, purpose, directions, warnings, time after opening
or best before date, allergens, origin, batch number). The page shows a live preview of the saved label, a
checklist and a PDF in the exact size. The text on the label is always English; the page around it follows
the chosen language.

Limits it keeps to:

- No AI, no reading of documents. The CPSR is never opened or changed: the customer copies the warnings and
  confirms that they compared them with the CPSR.
- Nothing is guessed. A missing amount, a mixture in one row or an unconfirmed allergen list stays "To do".
- The checklist says what is **filled in**, never that a label is correct, approved or compliant. Until it is
  complete **and the customer has finished it** (`docs/architecture/product-places.md`), the preview and the PDF
  carry the word DRAFT.
- No credit is used. A label PDF is not a PIF (ADR 0003 charges only for a new major PIF version).

## Parts

| Part | Where |
|---|---|
| Table `product_labels`, RLS, limits | migration 3990 (`20270102003990_product_labels.sql`, guarded rollback) |
| Rules: ingredient order, checklist, figure height | `lib/labels/label.ts` (pure) |
| One template for preview and PDF | `lib/labels/template.ts` (all text escaped) |
| Largest text size that fits | `lib/labels/fit.ts` (9 pt down to 5 pt; warning below 6 pt) |
| PDF | `lib/labels/pdf.ts` (Chromium, then cut to the exact size) |
| Page, actions, download | `app/(dashboard)/dashboard/products/[productId]/labels/`, `_actions/labels.ts` |

Text that does not fit at 5 pt is refused: the page says so and no PDF is made, so nothing is cut off
unseen. Downloads are limited to 60 an hour for each organisation. The label text is stored as JSON
(`details`, at most 20 kB) because stage 2 and other markets will add fields.

## Rules used

Source: Regulation (EC) No 1223/2009 as it applies in Great Britain, Article 19, as explained in the
[GOV.UK guidance](https://www.gov.uk/government/publications/cosmetic-products-enforcement-regulations-2013/regulation-20091223-and-the-cosmetic-products-enforcement-regulations-2013-great-britain)
(read on 2 January 2027).

| Item | Rule in the code |
|---|---|
| Responsible Person | Name and address in the UK. In an EU country: accepted with a note (only until 31 December 2027, with conditions). Any other country, or an archived person: to do |
| Ingredients | Headed "Ingredients", in descending order by weight, colourants (CI numbers) last, perfume and flavour as Parfum and Aroma. The same name in two rows is added up. A limit or range below 1% needs no exact amount, because any order is allowed there. A missing or zero amount, a wider range, a volume percentage or a blend in one row: to do |
| Allergens | Typed in by the customer and placed after the other ingredients. The limits (0.001% leave-on, 0.01% rinse-off) are shown, not calculated |
| Confirmations | The allergen and CPSR boxes count only for the formula they were ticked for (`formulaMark`). If an ingredient or amount changes, both are asked for again and the label is a DRAFT |
| Time limit | 30 months or less: "Best before the end of". Longer: open-jar symbol with months. A month that has passed: to do |
| Contents | Smallest figure height 2, 3, 4 or 6 mm by size (Weights and Measures (Packaged Goods) Regulations 2006, regulation 8) |
| Origin | Required for an imported product; "EU" is not accepted as a country |

**To confirm in the D13 review:** all rules above; the 4 mm figure height, which was inferred because the
legislation site was not available; the smallest text size (the law says "easily legible", without a number);
nanomaterials (a hint asks the customer to write "(nano)" in the ingredient name; nothing detects them); and very small packs, where the
law allows some information on a tag or card, which stage 1 does not make.

## Not in stage 1

Reading warnings from the CPSR, an alert when the formula changes after a label was printed, Northern
Ireland and EU labels, languages, logos and artwork, barcodes, and sheets with several labels. Labels are
part of every plan (`docs/architecture/product-places.md`).
