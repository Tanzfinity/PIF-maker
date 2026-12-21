# Image records

## Prototype reference imagery (Batch 2B, internal review only)

| File (in `public/prototype-reference/`, git-ignored) | Extracted from | Used in |
|---|---|---|
| `welcome-banner.jpg` | Reference R5 ("Welcome to PIF Studio"), panel 1: jar and lavender | Dashboard welcome banner |
| `product-detail.jpg` | Reference R1 ("Radiant Botanicals"), panel 3: jar with leaves | Product page |
| `pif-workspace-botanical.jpg` | Reference R6 ("Radiance Face Cream"): botanical photo, lower left | PIF workspace, sections column |
| `product-thumbnail.jpg` | Reference R4 ("Botanical Luxuries"), panel 2: first product thumbnail | Shared decorative thumbnail on lists and headers |

- These images are crops of the reference composites the owner supplied as the visual
  specification. They are **for internal review of the prototype only and not for publication**.
- They are **not licensed stock photography**, and nothing here claims they are. Their origin and
  rights are unknown.
- They are not committed: `public/prototype-reference/` is in `.gitignore`.
- They render only when `NEXT_PUBLIC_PROTOTYPE_REFERENCE_IMAGERY=1`. With any other value, or none,
  no prototype photograph renders. There is no default that turns them on.
- Each rendered photograph carries the visible label "Prototype reference image". Product
  thumbnails are too small for a legible label: they carry it as screen-reader text, and a visible
  notice above every dashboard page says that prototype reference images are shown.
- The same thumbnail crop is used for every product. Products have no image field and no image
  upload.
- Before any public use, replace them with owner-supplied, licensed photography.
