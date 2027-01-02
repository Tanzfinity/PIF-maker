# Scents, finished labels and the product counter

Built on 2 January 2027 after the owner approved the pricing rules below ("Yes go ahead and start building on
the preview"). Preview only, invented products, **not accepted**. Nothing is sold with these rules yet: no
Stripe product, price, subscription or credit rule changed.

## Rules approved by the owner (2 January 2027)

| | Free | Maker | Studio | Brand |
|---|---|---|---|---|
| Month / year | £0 | £7 / £70 | £15 / £150 | £29 / £290 |
| Includes | 5 PIFs and 5 labels in total | 30 products | 70 products | 300 products |

- "Products" are products kept at one time, not products per month.
- One product includes all its scents, also when each scent has its own PIF and label. At most 20 scents, and
  only scents of the same product: a cream cannot be a scent of a soap.
- A product counts when its first PIF or label is **finished**. Everything after that (the other document, new
  versions, changes, downloads, its scents) uses no other place.
- Free account: each finished PIF and each finished label counts once, for good.
- Archiving frees a place after 30 days on a paid plan. Finished PIFs can always be downloaded; a label PDF is made from the saved label each
  time, so it shows DRAFT again if something changed or its best before month passed.
- Later stages, each needing its own go-ahead: selling the plans, yearly payment, upgrades at once with the
  difference paid, and the end of credit packs. Until then the credit rules of `docs/billing/credit-engine.md`
  stay as they are, and a final PIF still needs a credit as well.

## How it works

Everything is in migration 4000 (`20270102004000_product_places.sql`, guarded development rollback).

| Part | Where |
|---|---|
| A scent is a product with `products.scent_of`; own formula, PIFs and labels | `add_scent` (copies details and the newest formula), `detach_scent` |
| Finished label: `product_labels.finished_at`, `finished_mark` | `finish_label`; `lib/labels/finish.ts` |
| Every label ever finished, also after it is deleted | `app.label_finishes` |
| Plan of an organisation; no row means free | `app.organisation_plans` (database owner only) |
| What is used | `app.product_usage`, `app.product_places`, `product_allowance` |
| Limits | `app.require_product_place`, called by `finish_label` and by a trigger on new final-PIF attempts |
| Switch `product_limits`, **off** in every new database | `app.feature_flags` |

- The counter is worked out from the PIF versions and finished labels each time. There is no number to drift.
- A PIF that is being made holds its place; a failed attempt gives it back by itself.
- One advisory lock for each organisation: two people cannot both take the last place.
- While the switch is off nothing is refused and no counter is shown. Credit functions are not replaced; the
  trigger runs inside the same transaction, so a refusal reserves no credit and leaves no version.
- The mark of a finished label covers everything printed on it. After any change, in the label or in the
  product, formula or Responsible Person, the label is a DRAFT again until it is finished again.
- The same-product check compares the scent's formula with every version of the main product's formula when its label or PIF is
  finished: at most 15% of the
  amount and at most 10 ingredients on each side may differ. An amount that is not known is not held against
  the customer. A scent that differs more can be made a separate product.
- The server sets the archive date, so the 30 days cannot be shortened. A restored product needs a free place
  again. Scents are archived and restored with their main product.

To switch the limits on for one environment, or to give an organisation a plan (database owner only):

```sql
update app.feature_flags set enabled = true, updated_at = now() where key = 'product_limits';
insert into app.organisation_plans (organisation_id, plan) values ('…', 'maker');
```

## Open

- **Professional review (D13):** whether scents may share one PIF. PIF Studio keeps one PIF for each scent,
  which is the cautious reading. The counter says nothing about the law.
- The 15% and 10 ingredients are commercial limits chosen for this build, not legal ones; the owner may change them.
- A product can be renamed and given another formula after it was counted. Nothing detects that yet.
- An existing product cannot yet be turned into a scent of another one.
