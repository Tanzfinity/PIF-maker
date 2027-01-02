# PIF Studio visual identity

Owner decision, 2027-01-02: two pictures from the owner (a dashboard and a landing page) replace the look of
1 January 2027. PDF and e-mail templates are unchanged. Sections 1 to 4 describe this look; earlier versions are
in the Git history.

## 1. What the pictures decide

- Dashboard: dark sidebar with icons, a white bar with breadcrumb and title, a dark "Next step" panel with a violet
  glow and a ring, white cards on a pale page, violet main buttons, a lilac card for the safety assessor.
- Public pages: cream page, floating white navigation, a violet gradient on one phrase of the home page title, white
  bands between cream ones, four plan cards, deep purple footer.
- One dark panel for each page at most. Gradients only on the main button, the dark panel and that one phrase.
- No photographs. Illustrations are drawn in HTML and SVG and show words of the app itself. Initials, never faces.

**Deliberately not copied from the pictures**

| In the picture | Instead | Reason |
|---|---|---|
| "Compliant with…", "secure compliance", "Ready / Fully documented", badges, seal | The approved status words, and "Preparing a PIF is free" | PIF Studio checks presence only |
| "(60%)" | "6 of 10 required items present" | Counts, not percentages |
| Notification bell, newsletter, demo video, assessor portal, supplier requests | Left out | They do not exist |
| Faces, "Urgent" | Initials, icons, "Missing" | No real people or deadlines behind them |
| "Most popular" | "Recommended" | There are no sales figures |
| Five credit plans | The four plans of `lib/plans/catalogue.ts` | Owner approval of 2 January 2027 |
| Progress bars on the market cards | Three true facts for each market | The bars measured nothing |
| Older Northern Ireland banner | Union Flag | The banner has no official status |
| Redrawn logo | The approved logo files | Section 6 |

## 2. Tokens (`app/globals.css`)

The names `plum`, `lavender` and `sage` stay from the earlier look; their values are new.

| Token | Value | Use | Contrast |
|---|---|---|---|
| `canvas` / `sand` | #F8F9FB / #F6F5F1 | Dashboard / public page background | |
| `surface` | #FFFFFF | Cards, inputs, top bar | |
| `ink` | #262B38 | Body text | 13.4:1 on canvas |
| `muted` | #596072 | Secondary text | 6.0:1 on canvas, 5.8:1 on sand |
| `line` / `line-mid` | #E5E7EC / #D5D9E1 | Dividers / secondary button edges | decorative |
| `line-strong` | #868D9D | Edges of form controls | 3.3:1 on white |
| `plum-900` | #0F1524 | Headings | |
| `plum-700` | #7638E2 | Main button, links | 6.1:1 on white, 5.8:1 on canvas |
| `plum-600` | #8B5CF6 | Ring, bar, focus (never small text) | 4.2:1 on white |
| `plum-800` on `lavender-100` | #5A24B8 on #F4ECFD | Chosen tab | 7.7:1 |
| `lavender` | #C9A8F5 | Accent on dark | 8.8:1 on night |
| `night`, `night-raised` | #111827, #1E2638 | Sidebar, dark panel | |
| `night-text` / `night-muted` | #D3D8E4 / #A0A8BA | Text on night | 12.4:1 / 7.4:1 |
| `grape` / `grape-text` | #381B53 / #DCCFE8 | Footer | 9.7:1 |
| `sage-800` on `sage-100` | #14603F on #DBF8E7 | Items present (always with text) | 6.7:1 |

Amber is for "Incomplete PIF" and warnings; red for errors, destructive actions and a missing CPSR.

## 3. Type

Inter (variable, self-hosted through next/font) for everything, also for Greek and Cyrillic. Headings weight 600.
Page title 24 px in the dashboard, 34 to 56 px on public pages; section title 18 px; body 15 to 16 px. Small text
is 13 px, with 12 px only for the sidebar details. Sentence case everywhere.

## 4. Shapes and layout

Radius: controls 8 px, cards 12 px, tags fully round. Each section is a white card (`.card`). Lists of records are
tables from `md` up and stacked rows below it. Content fills the shared frame (maximum 1720 px); running text and
simple forms are narrower. One progress display and one status tag per PIF on a page.

Sidebar 248 px from 1024 px; below that, a drawer. Check 390, 1024, 1280, 1440 and 1920 px.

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
