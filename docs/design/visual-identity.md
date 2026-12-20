# PIF Studio visual identity: "Editorial Luxury"

**Status:** approved direction (owner decision, 2026-12-20). Implemented in the web UI in Batch 2
(customer product shell). It supersedes the palette in CLAUDE.md §13 (warm off-white #F7F6F2, soft
sage #E9EDE6, muted green #728575, deep charcoal #303C35) **for the web UI only**. CLAUDE.md is not
edited by Batch 2; its §13 needs updating by the owner or the next documentation change. E-mail and
PDF are unchanged (see §8).

## 1. The decision

The owner supplied six reference images as the visual source of truth:

| File | Shows |
|---|---|
| `references/01-plum-sidebar-nine-screens-dashboard-products-billing-users.png` | Plum sidebar; dashboard, products, product, create PIF, ingredients, documents, PIF completeness, billing, users |
| `references/02-four-screens-welcome-product-library-pif-overview.png` | Welcome hero, product library, PIF overview, compliance overview |
| `references/03-pif-workspace-light-sidebar-detail.png` | Large detail: PIF workspace, sections list, evidence table, side panels |
| `references/04-nine-screens-pif-contents-versions-billing-roles.png` | Lighter variant: PIF contents, version history, billing, organisation roles |
| `references/05-nine-screens-pif-sections-cpsr-completeness.png` | PIF sections, CPSR, completeness check, approval workflow |
| `references/06-four-screens-org-selector-tasks-subscription-card.png` | Organisation selector in the sidebar, tasks, subscription card |

Character: warm ivory backgrounds, aubergine/plum navigation and primary actions, lavender accents,
muted sage for positive and progress indicators, elegant serif headings, clean sans-serif
interface text, spacious layouts, white cards with subtle borders and small radii, thin dividers,
refined tables, pill badges. No gradients, no decorative clutter, no animation beyond subtle hover
and focus transitions.

## 2. Guardrails (the references are mock-ups)

1. **Wording.** The mock-ups' labels "Compliant", "Approved", "Approval workflow", "Mark as
   reviewed", "Compliance Overview" are **not** used. Status wording is only the approved
   vocabulary in `lib/regulatory/status.ts`: "Draft", "Incomplete PIF", "All required
   documentation supplied" (presence only, not a determination) and "Professional CPSR missing"
   (CLAUDE.md §6; `docs/compliance/regulatory-risks.md` §4). Same layout, compliant wording.
2. **Data.** The mock-ups' numbers, product names, people, photos and the "Annual £18/year, 5 PIF
   files" plan card are illustrative. The product shows real data from the back end or an honest
   empty state. Pricing shows the real D61/D64 catalogue (monthly tiers and packs; legacy plans
   never advertised).
3. **Navigation.** No sections without a backing page (the mock-ups' Ingredients library,
   Documents library, CPSR, Compliance, Approvals, Audit trail are not added). The seven customer
   sections (CLAUDE.md §5) keep their labels and routes; Members is added under the organisation
   group. They are grouped as Workspace / Organisation / Account to match the reference structure.
4. **Imagery.** No stock photography, and the reference images are never embedded in the product.
   Where the references use cosmetic photography, an in-house SVG botanical line illustration
   (`components/ui/botanical.tsx`) is used, or nothing. Real photography needs owner-supplied,
   licensed assets.

## 3. Tokens (`app/globals.css`, Tailwind v4 `@theme`)

| Token | Value | Use |
|---|---|---|
| `ivory` | #F6F1EF | Page background (owner value) |
| `surface` | #FFFFFF | Cards, tables, inputs |
| `ink` | #2E2330 | Body text |
| `muted` | #6B5B68 | Secondary text (replaces every `ink/50–70` opacity text) |
| `line` | #E8DEDA | Card borders, dividers (decorative) |
| `line-strong` | #94848F | Form control and secondary-button borders (≥ 3:1, WCAG 1.4.11) |
| `plum-50` | #F5EEF4 | Hover surfaces, soft panels |
| `plum-100` | #EADCE8 | Progress track, avatar |
| `plum-600` | #8A5C89 | Focus outline on light backgrounds |
| `plum-700` | #593A59 | Brand (owner value): sidebar, primary buttons, active marker |
| `plum-800` | #48304A | Primary hover, text on lavender |
| `plum-900` | #3A2639 | Headings |
| `lavender` | #CDB8D6 | Accents (owner value): active nav marker, focus on plum, ring |
| `lavender-100` | #F0E8F3 | Soft badges, preview banner |
| `sage` | #A9B39A | Positive/progress indicators (owner value); decorative only |
| `sage-100` | #EDF0E8 | "Documentation supplied" badge background |
| `sage-800` | #4A563F | Text on sage-100; success messages |

Warnings and alerts keep Tailwind's amber and red scales (unchanged meaning).

Old-to-new mapping applied to every web file: `paper`→`ivory`, `ink/50–70`→`muted`,
`ink/80`→`ink`, `ink/5–15` borders→`line`, `ink/20` borders→`line-strong`, `bg-ink`→`plum-700`,
`hover:bg-ink/90`→`plum-800`, `text-paper`→`white`, `sage` surfaces→`plum-50`,
`moss` text→`sage-800`, `moss` focus→`plum-600`/`lavender`. No old token remains in `app/` or
`components/`.

## 4. Typography

- **Playfair Display** (serif; weights 400, 500, 600) for page titles and section headings: a base
  rule styles every `h1` and `h2`, plus `.font-serif` for figures and the wordmark. Lining figures
  are forced (`font-variant-numeric: lining-nums`), because Playfair's default old-style "0" reads
  as the letter "O".
- **Inter** for all interface and body text.
- Both through `next/font/google` (self-hosted at build time; no request to Google at run time, so
  the CSP `font-src 'self'` holds). Geist is removed.

## 5. Contrast (WCAG 2.1 AA), measured

Computed with the WCAG relative-luminance formula. Text needs 4.5:1 (3:1 for large text);
non-text UI boundaries and focus indicators need 3:1. Amber and red are Tailwind v4 OKLCH values,
measured at their nearest sRGB hex (approximate).

| Pair | Ratio | Requirement |
|---|---:|---|
| ink on ivory | 13.40 | text ✓ |
| ink on white | 15.01 | text ✓ |
| muted on ivory | 5.64 | text ✓ |
| muted on white | 6.32 | text ✓ |
| muted on plum-50 | 5.55 | text ✓ |
| plum-900 on ivory / white | 12.36 / 13.85 | text ✓ |
| plum-700 (links) on ivory / white | 8.62 / 9.66 | text ✓ |
| white on plum-700 (buttons, sidebar, footer) | 9.66 | text ✓ |
| white on plum-800 (button hover) | 11.68 | text ✓ |
| white at 80 % on plum-700 (inactive nav) | 6.89 | text ✓ |
| white on active nav (lavender 20 % over plum-700, #735675) | 6.33 | text ✓ |
| lavender on plum-700 (nav group labels) | 5.25 | text ✓ |
| plum-800 on lavender-100 (accent badge, banner) | 9.76 | text ✓ |
| plum-800 on plum-100 (avatar initials) | 8.85 | text ✓ |
| sage-800 on sage-100 ("supplied" badge) | 6.77 | text ✓ |
| sage-800 on white (success messages) | 7.79 | text ✓ |
| amber-900 on amber-50 (warning) | ≈ 8.75 | text ✓ |
| red-900 on red-50 (alert) | ≈ 9.16 | text ✓ |
| red-700 on white (form errors) | ≈ 6.47 | text ✓ |
| line-strong on white (control borders) | 3.53 | non-text ✓ |
| plum-600 focus outline on ivory / white | 4.72 / 5.29 | non-text ✓ |
| lavender focus outline on plum-700 | 5.25 | non-text ✓ |
| sage on white (progress fill) | 2.19 | **decorative only**: every progress ring/bar shows the same figure as text and is `aria-hidden` (WCAG 1.4.1, 1.4.11) |

## 6. Component conventions

- Primitives: `components/ui/form.tsx` (Field, Input, Textarea, Select, Button, `buttonClass`,
  Card, Badge, PageTitle, ReadOnlyNotice), `button-link.tsx`, `breadcrumbs.tsx`, `table.tsx`,
  `progress.tsx`, `stat.tsx`, `icons.tsx` (in-house line icons), `botanical.tsx`. No UI library
  is added (shadcn/ui is the documented intent but is not installed; nothing here needed it).
- **Page header:** optional breadcrumbs, one serif `h1`, a muted subtitle, the primary action at top
  right (`PageTitle`).
- **Cards:** white, 1 px `line` border, 8 px radius, 20–24 px padding, serif `h2` title.
- **Buttons:** primary plum-700 with white text; secondary white with `line-strong` border; danger
  red text on white; ghost plum text. Radius 6 px.
- **Badges:** pills. Tone mapping for the approved statuses: Draft = neutral, Incomplete PIF =
  warning, All required documentation supplied = info (sage), Professional CPSR missing = alert;
  accent (lavender) for roles and open invitations.
- **Tables:** small muted header, thin `line` dividers, no zebra striping; wide tables scroll inside
  a focusable, labelled region.
- **Navigation:** dark plum sidebar with the serif "PIF Studio" wordmark, grouped items with icons,
  active item = lavender tint plus a lavender left marker and `aria-current="page"`. Below 1024 px
  the same navigation opens as a modal drawer (focus moved in and trapped, Escape closes, focus
  returns to the menu button). One navigation in the DOM.
- **Top bar:** organisation name (and "Switch organisation" when there are several), e-mail,
  initials avatar (links to the account page), sign out.
- **Focus:** a 2 px `plum-600` outline on every focusable element (`lavender` on plum).
- **Motion:** colour transitions only; disabled under `prefers-reduced-motion`.

## 7. Visual surface inventory

| Surface | Files | Batch 2 |
|---|---|---|
| Root layout, skip link, fonts | `app/layout.tsx`, `app/globals.css` | Re-themed |
| Error and not-found pages | `app/error.tsx`, `app/global-error.tsx`, `app/not-found.tsx`, `app/(dashboard)/dashboard/error.tsx` | New |
| Public site | `app/(marketing)/**`, `components/marketing/**` | New |
| Authentication pages | `app/(auth)/**`, `components/forms/auth-form.tsx` | Re-themed |
| Dashboard shell | `app/(dashboard)/dashboard/layout.tsx`, `components/dashboard/{shell,nav,account}.tsx` | Rebuilt (responsive) |
| Overview | `app/(dashboard)/dashboard/page.tsx`, `components/dashboard/credit-summary.tsx` | Rebuilt (representative page) |
| Members, account | `app/(dashboard)/dashboard/members/page.tsx`, `.../settings/account/page.tsx` | New |
| Other dashboard pages (products, wizard, versions, preview, assistant, credits, business, settings, organisation, invitations) and their components (`components/pif/*`, `components/ai/*`, `components/billing/*`) | — | Token re-map only; layout unchanged |
| Draft preview page | `app/(dashboard)/dashboard/pifs/[recordId]/preview/page.tsx` | Token re-map; inherits serif headings |
| Billing and plan-change e-mails | `lib/email/templates.ts` | **Unchanged** (assessment §8) |
| Supabase Auth e-mails | `supabase/templates/{confirmation,recovery}.html` | **Unchanged** (plain, no palette) |
| PIF PDF | `lib/pdf/template.ts`, `templates/pif/fonts/*` | **Unchanged** (assessment §8) |

## 8. Re-theme assessment: e-mail and PDF (not implemented)

### 8.1 Billing e-mails (`lib/email/templates.ts`)

- Today: one inline-styled wrapper in `renderBillingEmail` using the old palette (#303C35 text,
  #F7F6F2 background, #E9EDE6 border, #728575 footer) and `Inter, Arial` (Inter is not embedded;
  clients fall back to Arial).
- Change: swap five hex values (ink #2E2330, ivory #F6F1EF, line #E8DEDA, muted #6B5B68 for the
  footer) and optionally a serif wordmark line using a web-safe fallback stack
  (`'Playfair Display', Georgia, serif`), since e-mail clients do not load `next/font`.
- Tests: `tests/unit/email-templates.test.ts` checks content, not colours (verified by search: no
  hex value appears in `tests/`), so no test change is expected; a snapshot of the HTML, if added,
  would need updating.
- Constraint: customer e-mail delivery is disabled until D31/D78. A re-theme can wait for the
  e-mail provider and the D78 content decision, so the design is reviewed once.

### 8.2 Supabase Auth e-mails (`supabase/templates/*.html`)

Plain HTML with no colour values. Any branding would be a change under `supabase/**` (owned by the
database workstream) and must also be configured on the hosted project (D51). No change proposed
now.

### 8.3 PIF PDF (`lib/pdf/template.ts`)

- Today: about 20 colour uses of the old palette in the embedded CSS (headings and rules #728575,
  table header #E9EDE6, callouts #F7F6F2, text #303C35, muted #5d6a62, borders #d6dbd3), and only
  the embedded **Inter** faces (`templates/pif/fonts`, OFL), all inside the hashed render.
- What would change: colour constants (plum for rules and the cover brand line, ivory for callouts,
  lavender-100 or plum-50 for table headers); optionally Playfair Display for the cover title and
  section headings.
- Constraints:
  - **PDF/A-2b and PDF/UA-1 (D43)**: every font must be embedded with a licence that permits
    embedding; Playfair Display is OFL, so it would be allowed, but it must be added as local
    `woff2` files under `templates/pif/fonts` with its licence, subset and embedded like Inter.
    No external font fetch is possible at render time.
  - **D44 writing systems**: the PDF must render Latin, Greek and Cyrillic. Playfair Display's
    coverage of Greek and Cyrillic must be verified before use; otherwise headings in those
    scripts would fall back or fail validation. Inter already covers all three.
  - **Contrast**: the PDF is a document for authorities; text contrast must stay at least AA
    (plum-700 on white is 9.66:1, so headings are fine).
  - **Output intent and colour**: the sRGB ICC profile (`templates/pif/icc`) is unaffected by a
    colour change.
- Tests that would need updating: the golden JSON expectations and visual baselines in
  `tests/golden/pdf/` (`EU`, `GB`, `NI`, `heading-echo`, `multilingual`, `sparse`, `stress`, and the
  PNGs in `visual/`) via `npm run test:pdf:update-golden`, which runs against the local database;
  then veraPDF in CI (PDF/A-2b and PDF/UA-1, 8 fixtures) and `tests/unit/pdf*.test.ts`. A font
  change also changes text widths, so page counts and contents-page numbers in the golden files
  would change.
- Recommendation: keep the PDF neutral and conservative (it is a regulatory document, not
  marketing). If the owner wants alignment, change colours only (no new font), in a separate,
  reviewed change after D13 professional review of the templates. Owner decision required.

## 9. How the direction was validated (Batch 2)

The dashboard cannot render live without a database, so a non-shipped harness (kept outside the
repository) served the real production build against a local stand-in for Supabase that returns one
preview user, one preview organisation and empty data. Screenshots of the real pages were taken at
1440×900 and 390×844 (device scale factor 2) and compared with the references; corrections made
after the first comparison: full-height sidebar, lining figures, card alignment on the overview,
mobile top bar, botanical colour on plum. No fictional data ships: the harness and the screenshots
are not part of the repository.
