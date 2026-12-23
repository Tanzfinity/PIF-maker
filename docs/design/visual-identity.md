# PIF Studio visual identity: "Editorial Luxury"

**Status:** approved direction (owner decision, 2026-12-20). Implemented in the web UI in Batch 2
(customer product shell). It supersedes the palette in CLAUDE.md §13 (warm off-white #F7F6F2, soft
sage #E9EDE6, muted green #728575, deep charcoal #303C35) **for the web UI only**. CLAUDE.md §13
records this direction. E-mail and PDF are unchanged (see §8).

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
   Documents library, CPSR, Compliance, Approvals, Audit trail are not added). Batch 2B (owner
   decision) renames the labels to match the references, with the route paths unchanged: Dashboard,
   Create PIF, PIFs, Products | Organisation, Users, Billing & Credits | Settings (flat list, groups
   separated by dividers; `components/dashboard/nav-items.ts`, unit-tested).
4. **Imagery.** No stock photography, and the reference images are never published. Batch 2B
   (owner decision) allows crops of the reference composites as **internal prototype imagery only**:
   they live in `public/prototype-reference/` (git-ignored), render only when
   `NEXT_PUBLIC_PROTOTYPE_REFERENCE_IMAGERY=1`, and each carries the visible label "Prototype
   reference image" (`components/ui/prototype-image.tsx`; records in `docs/design/image-credits.md`).
   With the flag off (the default) no photograph renders. Real photography needs owner-supplied,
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
- **Navigation:** 240 px plum sidebar with the reverse compact logo (`components/ui/logo.tsx`, from
  `public/brand/`), a flat list with icons in three groups separated by thin dividers, active item =
  a filled lighter-plum pill and `aria-current="page"`. Below 1024 px
  the same navigation opens as a modal drawer (focus moved in and trapped, Escape closes, focus
  returns to the menu button). One navigation in the DOM.
- **Top bar:** right-aligned organisation pill (a link to "Choose organisation" when there are
  several organisations), initials avatar (links to the account page; e-mail in its tooltip), and a
  visible "Sign out" button. On small screens: menu button, emblem, then the same controls.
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
| Other dashboard pages (products, wizard, versions, preview, assistant (since removed), credits, business, settings, organisation, invitations) and their components (`components/pif/*`, `components/ai/*`, `components/billing/*`) | — | Token re-map only; layout unchanged |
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

## 10. Batch 2B: application screens (implementation brief approved, 2026-12-21; accepted by the owner, 2026-12-21)

The authenticated screens follow the reference proportions more closely. Presentation only: no
route, query, action, permission check, database, billing, PDF or AI change.

| Screen | References | Layout |
|---|---|---|
| Shell | R4.1, R5 | 240 px plum sidebar with logo; header pill, avatar, sign-out; drawer below 1024 px |
| Dashboard | R5.1, R4.1, R1.1 | Welcome banner (`welcome-banner.tsx`), four stat cards, completeness ring + recent PIFs, subscription + generation history |
| Products, PIFs | R4.2, R2.2 | Header with primary action; bordered data table (`DataTableCard`, flush `Table`); cards below 768 px |
| Product | R1.3, R5.3 | Breadcrumb, anchor tabs (`tabs.tsx`), optional prototype photo, details, PIF status, formulations |
| PIF workspace | R6, R2.4 | Three columns: sections with ticks, the step, completeness and versions; on small screens a step strip, the form, then completeness |
| Review step | R2.8 | "Completeness check" with percentage, bar and icon list (approved wording only) |
| Formulation | R2.5, R1.5 | "Ingredients (n)", Add / Import CSV at top right, bordered table with sticky row number and INCI columns |
| Versions | R3.7, R2.9 | Version cards with status pill and Version / Created / Generated / Notes from stored fields |
| Billing & Credits | R1.8, R3.8 | Anchor tabs, Current plan + Credits cards, plans, packs, payment and credit history tables |
| Organisation, Users | R3.9, R1.9 | Organisation / Users route tabs; Users table with initials, role pill and the existing controls |
| Settings | R3.9 | Organisation settings / Your account route tabs; existing cards |
| Sign in, register, password | Owner decision (Centred Luxury, Option A) | One centred column on ivory: compact logo, white card, Responsible Person notice below; the same layout on every screen size |

Authentication pages use the owner-approved Centred Luxury design (Option A), which replaced the
earlier plum-panel split layout. The shared layout (`app/(auth)/layout.tsx`) is one centred column
on a warm ivory (`ivory`) page: the approved compact PIF Studio logo (`components/ui/logo.tsx`,
never redrawn) centred above a single white (`surface`) card. The card is at most 460 px wide on
desktop and spans the width less 16 px margins on mobile, with a subtle `line` border, rounded
corners and a light plum-tinted shadow. The short Responsible Person notice ("PIF Studio organises
your documents. It does not replace your Responsible Person or a qualified safety assessor.") sits
below the card. Fields and the full-width primary button use the existing design-system styles
(`controlClass`, `buttonClass`); links are plum with a light underline, so they do not rely on colour
alone. Sign-in ("Welcome back"), registration ("Create your account") and forgot password ("Reset
your password") were redesigned in this style, each with a centred serif heading and a short
supporting line; sign-in shows "Forgot password?" under the password field. The reset-password and
email-confirmation pages inherit the shared layout (logo, card and notice); their own content was
not redesigned and keeps its earlier left-aligned heading and button.

Tab rows come in two kinds. Between routes (Organisation / Users, Settings) the page's own tab is
marked current. Within one page (product, Billing & Credits) the tabs are section links and none is
marked current, because nothing tracks which section is in view.

While the prototype imagery flag is on, a visible notice above every dashboard page says that
prototype reference images are shown; product thumbnails are too small to carry the label legibly
and keep it as screen-reader text.

Figures shown are only those the pages already read. The overall completeness percentage on the
workspace is "required items present ÷ required items" from the deterministic checker that already
drives the step ticks; it is not a safety or compliance figure. Lists do not show a per-record
completeness bar, because no stored figure exists and computing one per row would need new queries.

## 11. Logo

The logo files in `public/brand/` and `components/ui/logo.tsx` come from the owner-approved master
artwork. Batch 2B copied them byte-identical (verified by SHA-256) from the Batch 2A worktree,
together with `app/icon.svg`, `app/favicon.ico` and `app/apple-icon.png`. Never redraw, recolour
or re-letter the mark. The dashboard uses the reverse compact lockup in the sidebar and the emblem
in the small-screen header.
