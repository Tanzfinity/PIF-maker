# Milestone 6 assessment: quality assurance, security and launch readiness

Date: 2026-12-15. **Status: assessment and plan only, awaiting owner approval.**

Milestone 6 implementation has **not** started. This assessment did not change any application code, migration, configuration or deployment.

**Documents**

| Document | Contents |
|---|---|
| `milestone-6-security-assessment.md` | Security findings (SEC-*) |
| `milestone-6-quality-assessment.md` | Journeys, UX, accessibility and the PDF engine (QA-*, PDF-*) |
| `milestone-6-recovery-assessment.md` | Jobs, backup and recovery, performance, and Vercel Chromium (REL-*, REC-*, PERF-*) |
| `milestone-6-implementation-plan.md` | Stages 1–8 and the Platform Admin Console plan |
| `docs/decisions/0001-open-decisions.md` | Updated register (§ "Milestone 6 assessment") |

## 1. Executive summary

PIF Studio's core is in good shape. The strongest areas are:
- **Credit engine:** atomic, idempotent, append-only.
- **Organisation isolation:** RLS on all 37 tables, column-scoped grants, and 140 definer functions, all with a fixed `search_path`.
- **Original-document preservation:** byte-identical, re-hashed before every download and export.
- **Job queue:** leases, SKIP LOCKED, and dead jobs restore credits.
- **AI privacy gates:** off by default, with consent and CPSR exclusion.

Tests are broad. On the accepted Milestone 5 code:
- 276 unit tests passed.
- 252 database, storage and PDF tests passed.
- 12 end-to-end tests passed.
- CI run 49651655218 succeeded.
- `npm audit` reports 0 vulnerabilities.

The assessment found **no Critical issues** and **four High issues**:

1. **SEC-H1 (security, verified).**
   - Any signed-in user can add another user to their own organisation, without consent, through the database API.
   - Because the membership date can be backdated, the victim's dashboard then opens in the attacker's organisation. Anything the victim then creates or uploads, including formulations and CPSRs, lands where the attacker can read it.
   - **Precondition:** the attacker must know the victim's user id.
   - Proved in a rolled-back transaction on synthetic data. Fix first.
2. **QA-H1 / SEC-M4 (launch blocker).** There is no password reset, and nothing handles the e-mail confirmation link.
3. **REL-H1 / D36 (launch blocker for generation).** There is no Chromium build for Vercel yet, so hosted generation would fail safely (no charge) but would never succeed.
4. **REC-H1 (launch blocker).** There is no backup, no restore drill, and no RPO or RTO. Nothing at all covers Storage objects, which hold irreplaceable CPSRs.

**Medium findings** cover:
- a weak CSP;
- login abuse controls;
- admin MFA documented but not enforced;
- repository protection;
- docs that overstate implemented controls;
- job liveness that depends on the cron;
- a missing integrity sweep;
- the footer font coming from the host;
- writing-system coverage;
- PDF/UA and PDF/A gaps;
- missing error pages;
- autosave lock-up;
- a non-responsive layout;
- colour contrast;
- field-level errors;
- personal (per-member) data rights.

**Not launch-ready today**, as expected at this stage. Besides the High items, launch still needs:
- qualified regulatory review (D13, D40, D41);
- legal review (D30, D5);
- tax advice (T1–T10);
- the Platform Admin Console;
- the Milestone 7 public and legal pages;
- your approvals for staging, backups, D36 and D37.

## 2. Current system status

| Area | Status |
|---|---|
| Milestones | M0–M5 accepted. Latest M5 commit `100ac32` (CI 49651655218 success). |
| Final generation (D37) | **Off** (`app.feature_flags.pdf_generation = false`; customers and service role cannot change it). |
| AI | Mock provider only; platform gate off; no real documents sent. |
| Stripe | Test mode only; live keys refused in code. |
| Deployment | None. No staging project (D16). |
| Regulatory profiles | GB v1, NI v1, EU v1 are all **draft** (checked in the database). |
| Dependencies | `npm audit`: 0 vulnerabilities (full tree and production only). |
| Repository protection | No branch protection (needs a paid GitHub plan for a private repository); Dependabot alerts off; default branch is the development branch (D19). |

## 3. Findings by severity

| Severity | Security | Quality and PDF | Reliability, recovery, performance |
|---|---|---|---|
| Critical | — | — | — |
| High | SEC-H1 | QA-H1 (auth recovery), QA-H2 (legal pages, already M7) | REL-H1 (D36 Chromium), REC-H1 (backups) |
| Medium | SEC-M1 CSP, M2 login abuse, M3 admin MFA, M4 auth recovery, M5 repository protection, M6 docs vs code | QA-M1 error pages, M2 autosave, M3 ingredient editor, M4 responsive, M5 contrast, M6 field errors, M7 personal data rights; PDF-M1 footer font, M2 scripts, M3 PDF/UA, M4 PDF/A | REL-M1 claim overrun, M2 render deadline, M3 cron liveness, M4 billing fan-out; REC-M5 integrity sweep |
| Low | SEC-L1–L10 | QA-L1–L3, PDF-L1–L4 | REL-L1–L4, PERF-L1–L5 |
| Info | SEC-I1–I6 | PDF-I1 | REL-I1–I4 |

Each finding has its evidence, affected files, remediation and tests in its own document.

## 4. Existing controls that work (summary)

- **Tenancy.**
  - RLS on every table; composite organisation foreign keys.
  - No client writes to balances, ledger, payments, versions, hashes, jobs or audit.
  - Every action re-checks the role.
  - Every definer function checks the actor and organisation.
- **Credits.**
  - Reservation, commit and consume happen in one transaction.
  - Lease-checked commit; dead jobs release credits; the ledger is append-only.
  - Reconciliation runs; the monthly allowance is applied lazily, so it never depends on the cron.
- **Stripe.** Signed webhooks with de-duplication; objects re-fetched; live events refused; 72 h reconciliation.
- **Files.**
  - Quarantine, magic-byte checks and malware scanning (local ClamAV).
  - Objects are never overwritten (enforced by a database trigger).
  - SHA-256 is checked before every download and export.
  - Signed URLs last 60 s.
  - Export packages are verified with byte-identical originals and SHA256SUMS.
- **PDF.**
  - Escaped template, JavaScript off, offline, every request aborted.
  - Tagged output with `/Lang` and an outline.
  - Contents page numbers are correct.
  - CPSRs are never merged into the PDF.
- **AI.** Platform gate, consent per scope, per-document exclusion, CPSRs always excluded, injection defences, schema validation, `store:false`.
- **Wording.** Presence-only statuses, with an automated assertion detector over pages and PDFs.

## 5. Missing controls (summary)

- Membership by invitation only (SEC-H1).
- A script-restricting CSP.
- Login throttling and CAPTCHA.
- `httpOnly` cookies.
- Admin `aal2`.
- Auth recovery and confirmation.
- Dependency alerts and branch protection.
- TRUNCATE guards.
- The integrity sweep.
- Error boundaries.
- Accessibility tests.
- Golden and visual PDF tests.
- veraPDF.
- Chaos and soak tests.
- Any backup or replication, and a restore drill.
- Error monitoring.
- A hosted malware scanner (D4).
- The Admin Console.

## 6. Privacy and regulatory readiness (section H of the brief)

| Topic | Finding | Needs |
|---|---|---|
| GB, NI and EU profile separation | Separate versioned profiles and rules; a record's market is fixed; all three profiles are **draft** | Qualified cosmetics regulatory professional (D13) |
| SCPN/CPNP notification | Market-specific, confirmed by the customer, refused server-side, non-blocking (M5 final review) | Qualified review of the mapping and wording; decide whether to block generation (D40) |
| Responsible Person market arrangements | A Responsible Person in any country can be used for any market; nothing changed (D41) | Qualified regulatory review |
| PIF retention | 10-year guidance in the docs; nothing is deleted; a `retention_policies` table exists; deletion and export requests are recorded only | Privacy specialist and lawyer: retention periods, dormant accounts (D10, D18) |
| Customer data export | Organisation export (admin and above) as a ZIP with JSON | Per-member personal data rights (D48) |
| Account closure and deletion | Requests are recorded; nothing is deleted (by design until D18) | Approved deletion process, reconciled with 10-year PIF retention (D18; privacy and legal) |
| Confidential formulation data | Visible only to organisation members; never in logs; AI excluded unless consented | Admin access procedure (D45) |
| CPSR exclusion from AI | Always excluded, at database and job level (tested) | D24 recommends "never"; please confirm it stays never |
| AI consent and withdrawal | Consent per scope with withdrawal in Settings; withdrawal blocks new runs (tested) | D11 (OpenAI DPA, retention, residency) before any activation |
| Data-processing safeguards | Service locations and transfers listed (`security-model.md` §6); `store:false` | DPAs, SCCs or UK Addendum, sub-processor list, privacy notice (privacy specialist; M7) |
| Audit logging | `audit_logs` and `change_history`, append-only for UPDATE; admin audit to come with the console | Truncate and delete guards (SEC-L3); audit log retention (D18) |

I have drawn no legal or regulatory conclusion. Regulatory profiles remain **draft**.

## 7. Recommended implementation sequence

This follows your priority order. Details, tests and acceptance criteria are in `milestone-6-implementation-plan.md`.

1. **Critical security and authentication** (SEC-H1 first, then CSP, cookies, throttling, auth recovery, admin `aal2`, upload size, dependency audit, docs correction).
2. **Data integrity and isolation** (append-only guards, owner lock, default privileges, RLS fuzz matrix, integrity sweep, foreign-key indexes).
3. **PDF quality** (footer font, golden and visual tests, outline-based contents, scripts per D44, PDF/UA and PDF/A post-processing per D43, veraPDF).
4. **Job reliability** (strict claim, render deadline, inline reap and dispatch, lock order, billing fan-out, chaos tests).
5. **Backup and recovery** (local drill and runbook now; staging drill after approval).
6. **Performance** (RLS evaluated once per query, pagination, pruning, export memory; D36 spike only with approval).
7. **Accessibility and UX** (error pages, autosave, responsive, contrast, field errors, personal data rights, axe tests).
8. **Final regression and release readiness** (full gate, chaos and soak, goldens, veraPDF, security re-check, launch checklist, report).

The **Platform Admin Console** is a separate mandatory pre-launch milestone. It depends on Stages 1, 2 and 4 and on D45, and can run alongside Stages 5–7.

**Estimated overall complexity:**
- Stages 1–8: about 5–7 weeks of focused work (estimate).
- Admin Console: about 3–4 weeks (estimate).
- External reviews run in parallel and are not included.

## 8. Acceptance criteria for Milestone 6 as a whole

- No open Critical or High finding, apart from those waiting for an external decision, each named with its blocker.
- No open Medium security finding without a documented reason or decision.
- The full gate is green, plus:
  - chaos tests in CI;
  - one recorded soak run;
  - an RLS permission matrix covering every table and role.
- Golden GB, NI and EU PDFs and visual tests pass on a pinned Chromium. veraPDF results are recorded, with no conformance claim unless D43 is approved and validation passes.
- The local backup and restore drill passes with zero hash mismatches and zero ledger drift, and its timings are recorded.
- The docs match the code.
- The decision register is up to date.
- The restrictions still hold:
  - D37 off;
  - AI off;
  - no live payments;
  - no deployments other than an approved D36 preview.

## 9. Items requiring external professional review

| Reviewer | Items |
|---|---|
| Qualified cosmetics regulatory professional | D13 profiles, rules and templates; D40 notification wording and blocking; D41 Responsible Person arrangements; D33 claim categories; the PIF template contents |
| Privacy specialist | D18 deletion and retention; D10 dormant accounts; D48 personal data rights; D45 admin access to confidential documents; D11 AI processing; transfer assessments and the privacy notice |
| Lawyer | D30 consumer law for live payments; D5 credit dormancy wording; Terms, Privacy and Cookie pages |
| Accountant | T1–T10 (VAT, OSS, invoices, revenue recognition) |
| Independent security tester (recommended) | Penetration test of the hosted staging environment and the Admin Console before launch |

## 10. Items requiring your approval

1. **This plan** and the stage order, before any Milestone 6 implementation.
2. **D36:** the Vercel Chromium preview deployment spike.
3. **D16 and D42:** a staging Supabase project and the backup services and targets (paid).
4. **D19:** a GitHub plan for branch protection (paid). Switching on Dependabot alerts and secret scanning is free but has to be done by you.
5. **D12:** the CAPTCHA provider.
6. **D43 and D44:** the PDF/A or PDF/UA target and the supported writing systems.
7. **D45:** the admin identity model and the confidential-document access procedure.
8. **D48:** personal data rights per member.
9. Whether to commission an **independent penetration test** (paid).
10. Unchanged from before: D37, AI activation (D11, D25, D26), live payments (D30, D31, D5, D7, T1–T10).

## 11. What could prevent a successful launch

- **Regulatory review (D13, D40, D41).** It may require template or rule changes, and profiles cannot leave draft without it.
- **Chromium on Vercel (D36).** If it is infeasible, the fallback is a separate EU rendering service (D9), which adds infrastructure and cost.
- **Backups.** Without paid backups and object replication, the platform cannot honestly support 10-year PIF retention.
- **Legal and tax (D30, T1–T10).** These may change checkout, disclosures or prices. Prices change only with your approval.
- **A hosted malware scanner (D4).** Without one, hosted uploads stay quarantined, so customers cannot use their documents.
- **The Admin Console.** It is a mandatory pre-launch milestone of its own.
