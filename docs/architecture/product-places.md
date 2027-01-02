# Scents, finished labels and the product counter

Built on 2 January 2027 after the owner approved the pricing rules below ("Yes go ahead and start building on
the preview"). Preview only, invented products, **not accepted**. The plans are sold in Stripe test mode
only: `docs/billing/product-plans.md`.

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
- A final PIF needs a place and no credit wherever `product_limits` is on (owner go-ahead of 2 January 2027, migration
  4020, below). Where it is off, the credit rules of `docs/billing/credit-engine.md` apply unchanged.

## How it works

The counter is in migration 4000 (`20270102004000_product_places.sql`, guarded development rollback).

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
- While the switch is off nothing is refused and no counter is shown. The trigger runs inside the same transaction
  as the request, so a refusal reserves no credit and leaves no version.
- The mark of a finished label covers everything printed on it. After any change, in the label or in the
  product, formula or Responsible Person, the label is a DRAFT again until it is finished again.
- The same-product check compares the scent's formula with every version of the main product's formula when its label or PIF is
  finished: at most 15% of the
  amount and at most 10 ingredients on each side may differ. An amount that is not known is not held against
  the customer. A scent that differs more can be made a separate product.
- The server sets the archive date, so the 30 days cannot be shortened. A restored product needs a free place
  again. Scents are archived and restored with their main product.

## Final PIFs in the plan (migration 4020)

`20270102004020_plan_generation.sql`, with a guarded development rollback that refuses while a version in a plan
exists. Not accepted. Final PDF generation itself stays off (`pdf_generation`, D37).

- While `product_limits` is on, a new major version is stored with `charge_type = 'plan'`, not `'credit'`: no credit is
  looked at, held or used, and the allowance and the ledger do not change. The place is checked by the triggers of 4000.
- Three functions of migration 3930 are replaced: the decision, the review and the request. Holding, using and returning
  credits, commit, recovery, requeue, cancel, new copies and the job queue are unchanged. While the switch is off the
  decisions and answers are those of 3930.
- A version in the plan settles its product details, like a paid one. Later minor revisions and corrections are free, and
  so are those of versions made with credits, whichever way the switch stands then.
- The review's token contains the decision. If the switch is turned between the review and the button, the request is
  refused and the customer reviews again. An attempt that is running ends under the decision it was accepted with.
- A failed version is used again only for the same decision. A failed version in the plan that is tried while the switch is
  off becomes a new version number that needs a credit.
- Without a credit the daily limit of 10 new versions for each PIF applies, as for free revisions.
- Staff can queue a failed attempt again. While the switch is on it needs a free place. While it is off, an attempt that was
  accepted in the plan runs without a place or a credit: it was covered when the customer asked for it.
- Step 7, the versions page and their messages say when a product counts, or that no place is free with a link to Plan and
  billing. They mention a credit only for an older attempt that held one.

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
