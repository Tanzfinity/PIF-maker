# Milestone 3 — assessment of open decisions before implementation

Date: 2026-12-15. Written before any Milestone 3 code, as the owner asked: identify which of
D5–D12 directly affect Milestone 3, assess D23, and make no business, commercial, regulatory or
architectural decision silently.

## 1. D5–D12

| # | Topic | Affects M3? | Why |
|---|---|---|---|
| D5 | Purchased-credit dormancy | No | Credits are M4. AI use never moves credits (ADR 0003: AI help is included within fair use). |
| D6 | Refunds of partly used packs | No | M4. |
| D7 | Plan switching | No | M4. |
| D8 | Disputes freezing credit use | No | M4. |
| D9 | PDF worker location | No | M5. AI runs do not use the PDF worker. |
| D10 | Dormant free-account storage | No | M7. AI outputs are small rows, not files. |
| **D11** | **OpenAI DPA, zero data retention, EU residency, `ai-data-processing.md` §2 checklist** | **Yes, directly** | It decides whether real customer content may ever be sent. It is still open, so M3 is built and tested with a **mock provider and synthetic fixtures only**. The live provider is refused by configuration until the owner sets an explicit approval switch (§3). |
| D12 | CAPTCHA | Indirectly only | It limits sign-up abuse of free AI budgets. M3 adds per-organisation AI budgets and rate limits instead. The CAPTCHA itself stays M7. |

Other open items that touch M3:

- **D3 (AI run limits):** still open. M3 needs numbers to enforce budgets. See §3, P2.
- **D13 (regulatory reviewer):** profiles stay `draft`. Every explanation of a requirement says
  that the guidance is a draft awaiting professional review.
- **D16 (no paid accounts):** no OpenAI account or key is created and no paid usage occurs.

## 2. D23 — organisation selection

Today `currentOrg()` uses the user's **first membership**. For AI work that is not acceptable: a
user in two organisations could send one organisation's documents under the other's consent and
budget. Assessment:

- With **one** membership, the organisation is unambiguous.
- With **several**, an AI operation must name the organisation **explicitly**, and the server must
  check that the user belongs to it. No fallback to the first membership.

Implemented design (provisional, P1 below): an explicit selected-organisation cookie, set only
through a server action that checks membership. Every AI action also carries the organisation id
from the page that rendered it. The server refuses the action when that id differs from the
selected organisation, for example after a switch in another tab. With several memberships and no
valid selection, AI actions return `ORGANISATION_SELECTION_REQUIRED`. A full switcher for the
whole dashboard stays with the invitation UI (D23 remains open for the non-AI pages, which still
show the first membership).

## 3. Provisional, reversible choices made to build M3 (for owner confirmation)

None of these is a commercial or regulatory commitment. Each is configuration or a conservative
default that can change without a data migration. Each is listed again in the M3 report.

| # | Choice | Why provisional |
|---|---|---|
| P1 | Explicit organisation selection for AI actions (§2) | D23 design choice |
| P2 | AI fair-use limits as **PLACEHOLDER** settings: runs per organisation per month (free 20, subscriber 100), runs per hour 30, a monthly AI cost ceiling per organisation (£0.50) and a maximum input size | D3 values are the owner's decision |
| P3 | No model chosen. Model names and per-token prices are configuration, required only by the live provider. The mock provider records simulated token counts and a cost computed from placeholder prices | D11 and the activation decision |
| P4 | AI runs synchronously inside the server action (no queued AI jobs). The consent gate is checked before the provider call **and again before any result is stored** | Architecture; the simplest way to make withdrawal take effect immediately |
| P5 | Explanations of documentation requirements are **fixed, curated text** per rule, marked draft, not AI-generated | Avoids unreviewed AI legal statements; regulatory decision for the reviewer (D13) |
| P6 | Missing-information detection and cross-document consistency checks are **deterministic code** over confirmed data and AI proposals. Nothing is sent to AI for them | Matches "regulatory validation is deterministic" |
| P7 | **CPSR documents are never sent to AI in M3**, even with consent and a per-document opt-in | Stricter than `ai-data-processing.md` §5, which allows CPSRs under the formulation scope. Owner to confirm (new D24) |
| P8 | AI reads only PDFs with a text layer and CSV files. Images, Word and Excel files are shown as "not readable by the assistant" (no OCR or vision) | Scope and cost; vision would be a later decision |
| P9 | Disclosure text version `ai-disclosure-v1-draft`, marked as awaiting legal review | Wording needs D11 and legal review |

## 4. New open decisions raised

- **D24:** may a CPSR ever be sent to AI (formulation scope plus per-document opt-in), or never?
- **D25:** AI fair-use values and the per-organisation cost ceiling (part of D3).
- **D26:** model selection and price table for activation, after D11.
