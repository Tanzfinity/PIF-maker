# Image credits (public website)

Every image used on the public marketing site is listed here with its source and licence before it
is used (Batch 2A, owner instruction). Images with uncertain rights, premium ("Plus") images, images
with visible third-party branding and anything taken from the design reference mock-ups
(`docs/design/references/`) are never used.

## 1. Product screenshots (own work)

| File | Content | Source | Licence |
|---|---|---|---|
| `public/images/product/overview.webp` | Dashboard overview | Screenshot of PIF Studio, captured on a local development stack | Own work |
| `public/images/product/wizard-product.webp` | PIF wizard, step 1 | as above | Own work |
| `public/images/product/formulation.webp` | Formulation version 1 | as above | Own work |
| `public/images/product/review-completeness.webp` | Review step, completeness list | as above | Own work |

Captured once on 2026-12-20 (owner decision Q1) with synthetic example data only: business
"Example Botanics Ltd", product "Lavender Night Cream", a synthetic `@example.test` account. No
customer data. Each screen is shown on the site with a visible "Example data" label. 1600×1000
WebP, quality 80.

## 2. Photographs (transparent cut-outs)

Both photographs on the site are cut from **one** licensed photograph, so the pair is coherent. They
are shown as transparent cut-outs directly on the ivory page, with a soft CSS shadow, no frame or
panel (owner brief "Replace Photography and Create Transparent Product Cut-outs", 2026-12-21).

| Slot | Web file | Master (PNG, transparent) | Photographer | Source page URL | Licence | Status |
|---|---|---|---|---|---|---|
| `hero` | `public/images/photos/lavender-jar-cutout.webp` | `docs/design/assets/photos/pif-hero-lavender-jar.png` | Vie Studio | https://www.pexels.com/photo/dried-lavender-flowers-beside-the-glass-cosmetic-jars-6167445/ | Pexels License | In use |
| `secondary` (audience section) | `public/images/photos/cream-jar-cutout.webp` | `docs/design/assets/photos/pif-secondary-jar.png` | Vie Studio | as above | Pexels License | In use |

### 2.1 Source: Vie Studio, Pexels photo 6167445

- Title on the source page (from the owner-supplied URL): "Dried lavender flowers beside the glass
  cosmetic jars". Source page and download link supplied by the owner on 2026-12-21.
- Original downloaded on 2026-12-21 from the Pexels image server
  (`images.pexels.com/photos/6167445/…?cs=srgb&dl=pexels-vie-studio-6167445.jpg&fm=jpg`): JPEG,
  6240×4160, 1,239,351 bytes, SHA-256
  `7fdc87d703d95e5a01d5eeacf76ea6850b41aaa8c63ef89db26eb54b2df5ed44`. The original is not stored
  in the repository and was never overwritten.
- Content checked by eye: two frosted glass jars of cream with dark lids beside a bundle of dried
  lavender tied with twine. No visible logos, labels or people.
- **Licence verification is based on the owner-supplied source, not independent access.** The
  photo page and the Pexels licence page answered HTTP 403 to the development environment on
  2026-12-21; the photographer, title and licence are recorded from the owner's information. In
  summary, the Pexels License allows free use, including commercial use and modification, with
  attribution appreciated but not required. It does not allow selling unaltered copies, implying
  endorsement by people or brands shown, or using the photo as a trademark. **Before the site is
  published, the owner should confirm on the photo page that the licence still applies.**
- Attribution: not required by the licence; credited here.

### 2.2 How the cut-outs were made

- Background removal ran locally with the open-source `rembg` library (MIT licence) and the
  BiRefNet general model (`birefnet-general`, MIT licence), in an isolated virtual environment
  outside the repository. Nothing was uploaded to an external service, and the tool is not an
  application dependency. The model produced an alpha mask that was applied to the photograph's own
  pixels (no colour changes, no generative fill). The ISNet model was also tried and rejected
  (marble shadow remnants).
- The mask was applied to a 2400×1600 downscale of the original. Two crops were then taken:
  the lavender bundle with the upright jar (1320×1600) and the tilted jar alone (665×640).
- Web files: WebP with alpha, quality 80 (alpha quality 90): hero 1000×1212, 158,962 bytes; secondary
  600×577, 24,382 bytes. Served from this site through `next/image` (no hotlink).
- SHA-256: masters `8d52f4c0…a9a193` (hero), `2189ebfa…c25f9c28` (secondary); web files
  `22faf103…923f3a65` (hero), `d15c9bf0…776c1fb1` (secondary).
- Known limitations: the lavender stems are cut by the original photograph's lower edge, so the hero
  is placed with that edge on the section's lower border; a faint pale fringe remains on a few
  flower tips, visible only against a dark background (the cut-outs are used on ivory only).

### 2.3 Candidates inspected and not used (2026-12-21)

| Candidate | Result |
|---|---|
| Pexels 7796160 (Alesia Kozik) | Original downloaded (3000×4500). The subject's cork tray and leaf run off the photo edges, so it cannot stand as a free cut-out. Not used. |
| Pexels 5911993 (Misolo) | Original downloaded (3416×5124). Visible third-party branding on the product. Not used. |
| Pexels 5911991 (Misolo) | Original downloaded (4076×2717). Visible third-party branding ("MASCARILLA" label). Not used. |
| Pixabay 1464295 | Page answered HTTP 403 (site bot protection); licence could not be verified. Not downloaded. |
| Pixabay 4967111 | Page answered HTTP 403; licence could not be verified. Not downloaded. |
| Unsplash xtO68tHFpRc (Alexandr Popadin) | Download answered with Unsplash's automated-client challenge (HTTP 401); not bypassed. Not obtained. |

The earlier rectangular hero (`lavender-cosmetic-jars.webp`, same Pexels photograph) was removed.

## 3. Logo

The PIF Studio logo files are not photographs; their source and construction are recorded in
`docs/design/visual-identity.md` §11.
