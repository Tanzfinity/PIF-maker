# PIF Studio visual identity: Modern

Owner decision, 2027-01-01: the web UI moves from "Editorial Luxury" to a modern design based on the
approved Dashboard A and Landing A layouts, without pictures. This file replaces the Editorial Luxury
document (see Git history). PDF and e-mail templates are unchanged.

## 1. Principles

1. **The next action comes first.** A page opens with what the customer can do, not with totals.
2. **Say things once.** One progress display and one status tag per PIF on a page.
3. **Use the width.** Content fills the shared frame (maximum 1720 px). Pages do not set their own
   narrower page width. Only running text (`max-w-[70ch]`) and simple forms (`max-w-3xl`) are limited,
   and a form page uses the remaining space for related information when there is any.
4. **Quiet surroundings, one strong element.** At most one solid plum panel per page.
5. **No pictures.** No photographs, illustrations, botanical drawings or product thumbnails. Only the
   approved logo files and small functional icons.

Not used: gradients, drop shadows on content, card grids for unrelated text, small capital labels above
headings, serif type, middle dots to join facts, decorative arrows, animation that the user did not start.

## 2. Tokens (`app/globals.css`)

| Token | Value | Use |
|---|---|---|
| `canvas` | #FAF9FB | Page background |
| `surface` | #FFFFFF | Sidebar, inputs, raised areas |
| `ink` / `muted` | #3A2E3D / #6A5F6E | Body / secondary text |
| `line` / `line-strong` | #E7E2EA / #94848F | Dividers / control borders and table header rule |
| `plum-900` | #2A1B2C | Headings |
| `plum-700` / `plum-800` | #593A59 / #48304A | Primary button, next-step panel / hover |
| `plum-50`, `plum-100` | #F7F2F9, #E9DEEF | Hover, quiet fills |
| `lavender-100` / `lavender` | #EFE8F4 / #CDB8D6 | Active navigation, side panels / outlines on plum |
| `sage`, `sage-100`, `sage-800` | #8FA07F, #E6ECDF, #3E4D33 | Items present (always with text) |

Amber is for "Incomplete PIF" and warnings; red only for errors and destructive actions.

## 3. Type

Hanken Grotesk (variable) for everything. Manrope is the fallback for Greek and Cyrillic only.
Page title 28 to 34 px, section title 19 to 20 px, body 15 px, small text never below 13 px.
Weight and size show importance; no second typeface. Sentence case everywhere.

## 4. Shapes and layout

Radius follows size: tags 6 px, controls 8 to 10 px, panels 16 px, the plum panel 20 px.
Prefer open sections (heading, then content on the canvas, separated by space) to boxed cards. Lists of
records are tables from `md` up and simple stacked rows below it. Long sets of input rows never cut off
their text: give text columns the width, short numbers little.

Sidebar 232 px from 1024 px; below that, a drawer. Check 390, 1024, 1280, 1440 and 1920 px.

## 5. Languages

All interface text goes through `t()` (`lib/i18n/`), with the English text as the key. Text can become 40 %
longer in translation, so buttons, tabs and table headers must be able to wrap or grow. Customer data is
never translated. Translations need a native and, for regulatory wording, a professional review before launch.

## 6. Logo

The owner-approved SVG files in `public/brand/` are the only source. Never redraw, recolour, re-letter or
set the logo in text. Public website: the horizontal logo with the tagline where it is readable, otherwise
compact. Signed-in application: the compact logo.

## 7. Accessibility

WCAG 2.2 AA: text contrast 4.5:1, controls 3:1, visible focus, full keyboard use, reduced motion, colour
never the only signal. Automated checks: `tests/e2e/a11y.spec.ts`.
