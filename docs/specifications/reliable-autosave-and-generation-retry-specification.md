# Reliable autosave and generation retry: specification

**Status, 25 December 2026:**

- **WP1 — Reliable Autosave:** PR #16 merged into main as f823b15. Automated post-merge CI passed. Manual cross-browser, mobile, network-interruption and accessibility acceptance remains outstanding. Merged implementation; not formally accepted for production.
- **WP2 — Generation Retry:** PR #17 merged into main as dcdb7e1. Post-merge CI passed. Merged implementation accepted. Production generation remains disabled pending WP3 and other release blockers.

**History:** both were approved by the owner on 24 December 2026 for local implementation and testing (sections 13 and 14). The corrections after the reviews of WP2 are in sections 15 to 17. Statements in the later sections describe the state on their own date.

**Packages:** WP1 reliable autosave; WP2 generation retry and honest status. Each is reviewed, merged and reverted on its own.
**Authority:** owner authorisation of 23 December 2026, for this specification only.
**Code read:** `main` at `99b85b57a8d6cce2c0ab8dfb1c403787d42dabc1`. Nothing was run. Every statement about behaviour comes from reading the code and has not been reproduced, unless a test is named.
**Short names:** "M2700" means the migration whose number ends in 2700.

## Summary

- **WP1.** One failed save can stop autosave without telling the customer. The fix recovers from every failure, keeps the text on screen, and never mistakes the customer's own save for a colleague's.
- **WP2.** After a failed generation the customer is told to try again, but no page offers it. The database already supports a correctly charged retry. The fix offers it and describes each state truthfully.
- **Neither package needs a migration, a new dependency, or a change to credits, prices or switches.**
- **The owner decided all WP2 questions** on 24 December 2026 (sections 12 and 14).
- **The database can ask for a second credit for product details already paid for.** WP2 blocks this in the application only; the database correction is separate and must come before D37 (section 4.7).
- **Conditions of the WP1 approval** (original identity, explicit outcomes, active requests) are in sections 3.2 to 3.7 and listed in section 13.

---

## 1. Baseline and sources

| Item | Verified |
|---|---|
| `main` | `99b85b57…`, the expected commit |
| Open pull requests | One, #7 (Dependabot, against the old default branch); no overlap with this work |
| R-1 specification | `docs/reviews/r1-job-isolation-specification.md`, SHA-256 `42f571e4…96fe`, unchanged |
| Final generation | Off (`pdf_generation`, M800; D37) |

| Source | Used for |
|---|---|
| `docs/reviews/milestone-6-quality-assessment.md`, QA-M2 | Original autosave finding and its test |
| `docs/reviews/milestone-6-implementation-plan.md`, item 7.2 | Original plan; never implemented |
| `docs/billing/credit-engine.md` §5.3c and §5.4 | Failed generations are free; a retry is charged once, on success |
| ADR 0004, ADR 0005 | Corrections; eligibility for final generation |
| `docs/reviews/r1-job-isolation-owner-decisions.md` | R-1 decisions, including deferred Q5 |
| `docs/design/visual-identity.md` | Existing components and tones |

## 2. Definitions

"G2" and "G5" come from an audit that is not in the repository. Similar labels already have other meanings here: Stripe gates G-1 to G-5, merge decision G-2, and review findings G-01 to G-10. **Use WP1, WP2 and the gap names below in commits, tests and pull requests, never a bare "G2" or "G5".** No register ID is assigned here.

**WP1 (audit label G2)** is QA-M2 plus:

| Gap | Meaning |
|---|---|
| A1 | A rejected save leaves autosave stopped |
| A2 | The save succeeded, its reply was lost, and the retry reports a false conflict |
| A3 | A failure after the save was committed is reported as "Nothing was changed" |
| A4 | A page refresh rebuilds the form and hides typing |
| A5 | An expired session gives a generic error |
| A6 | A last save that fails while the customer leaves the step is lost silently |

**WP2 (audit label G5)** is:

| Gap | Meaning |
|---|---|
| B1 | No retry is offered for a version that was never generated |
| B2 | Failed, cancelled, running and completed states are missing or wrong |
| B3 | Document integrity failures are called technical problems |
| B4 | A failed new copy of a generated version shows nothing |

---

## 3. WP1: reliable autosave

### 3.1 Root causes

| Gap | Cause | Evidence |
|---|---|---|
| A1 | The "in flight" marker is set before an unguarded `await`. A rejection skips the line that clears it, and every later save returns early | `components/pif/step-form.tsx:63-96` |
| A2 | The retry sends the old revision, which `app.enforce_revision` correctly refuses. Newer typing is also sent in place of the text whose fate is unknown | `step-form.tsx:73-74`; M1000 |
| A3 | `recomputeCompleteness` runs after the committed update, inside the same `try` | `_actions/pif.ts:98` |
| A4 | The form's React key contains the revision. The document panel refreshes the page every 3 seconds during a scan | `[step]/page.tsx:329`; `document-panel.tsx:175-183` |
| A5 | The `catch` in `saveSection` swallows the redirect from `requireUser` | `_actions/pif.ts:100`; `lib/auth/session.ts` |
| A6 | The save sent on leaving reports to a form that no longer exists | `step-form.tsx:117` |

### 3.2 Save engine and original identity

Move the save logic out of the component into a plain module with no React, so that Vitest can test it without a new dependency. The engines live **in the memory of the browser tab**, so they survive page refreshes, moves between pages and a new sign-in in the same tab.

**Every engine is bound for its whole life to four values:** the original user ID, the original organisation ID, the PIF record ID and the wizard step. Every attempt copies them. An engine is found only by all four, so another user or organisation gets a new, empty engine.

Each engine keeps:

- the latest text, and whether it is saved;
- the last confirmed revision;
- the **unconfirmed attempt**: the exact text, base revision and original identity of a save whose result is not known.

| # | Rule |
|---|---|
| S1 | One save at a time. The marker is cleared whatever happens |
| S2 | From the moment an attempt is handed over until its result arrives, it counts as unconfirmed. A rejected request or an unreadable answer leaves it unconfirmed |
| S3 | While an attempt is unconfirmed, the only thing sent is **exactly that attempt**, marked as a repeat. Newer typing is sent only after it is settled |
| S4 | No automatic retry loop. The next attempt starts on the next edit, when a field with newly typed text loses focus, when the browser is online again, or on "Try again" |
| S5 | A save that has not answered after 20 seconds shows the "slow" message. A second save is **not** sent while the first is open |
| S6 | Saving never reports "saved" while newer text is waiting |
| S7 | A conflict stops saving, as today, and keeps the text on screen |

**Why S5 does not cancel and resend:** in the installed Next.js 16.5.3, Server Actions run one after another, so a second save would wait behind the first (`next/dist/client/components/app-router-instance.js`, `dispatchAction`). The limit of 20 seconds is an engineering value, not a policy.

**Server check.** The browser sends the original user and organisation with every attempt. Before any write **and** before any reconciliation, the server compares them with the authenticated user and the selected organisation. A difference ends the request with an identity result: nothing is read, written or compared. These values can only cause a refusal; they never grant access. The role check, the organisation filter and RLS still apply to the authenticated user.

### 3.3 Save outcomes

`saveSection` returns exactly one of these. The type is a union on `outcome`, so an unhandled case is a type error.

| Outcome | Meaning | Is the attempt settled? | What the engine does |
|---|---|---|---|
| `saved`, completeness `updated` | Stored, or proved to be stored already | Yes | Take the new revision; send newer typing, if any |
| `saved`, completeness `pending` | Stored; the completeness check failed afterwards | Yes | As above, with the "check pending" text |
| `refused` | **This attempt was definitely not stored** | Yes | Keep the text; show the reason |
| `conflict` | Someone else's change, or one that cannot be proved to be this attempt | Yes | Stop; keep the text |
| `identity`: `signed_out`, `user_changed`, `organisation_changed` | Refused before any read or write | First attempt: yes, not stored. Repeat: **no** | Keep the text and the unconfirmed attempt |
| `unknown` | The write may have been committed | **No** | Keep the exact attempt; send nothing else |

- **A refused repeat is not always proof.** If the first attempt was stored and the customer then lost the editor role, the repeat is refused, but the first save exists. The server therefore returns `refused` for a repeat only when the reason also proves that the first attempt was not stored: the text itself is not acceptable, or the database refused it at the same revision. Missing permission, a missing record or a failure before the write gives `unknown`, with the reason added.
- **A failure before the write of a first attempt** is `refused`: nothing was stored. A failure during or after the write is `unknown`.
- **The text "Nothing was changed" is never used for `unknown`.**

### 3.4 Recognising the customer's own save

`app.enforce_revision` does not change, and the first write of every attempt goes through it. Only when that write is refused with `CONFLICT` **and** the browser marked it as a repeat does the server read the row once, with the customer's own database access (RLS), and compare.

The save counts as already stored only if **all** of these hold:

| # | Condition |
|---|---|
| R1 | The row belongs to the acting organisation, record and step |
| R2 | The stored revision is exactly the base revision + 1 |
| R3 | `updated_by` is the signed-in user (stamped by the database, M1000 `app.stamp_section`) |
| R4 | The stored data equals the validated text sent, compared by value and not by key order |
| R5 | `completed` was not sent, or equals the stored value |

Then the server returns the stored revision and time as a normal success. In every other case it returns the conflict. A failed read is `unknown`, never a success.

- **The browser's mark grants nothing.** It only allows the comparison, which the server makes on stored values. The signed-in user in R3 has already been proved to be the original user (section 3.2).
- **Limit, stated plainly:** if the same person saved identical text from another window, the two saves cannot be told apart. The stored content is the same either way, so nothing is lost or overwritten. Telling them apart would need a stored attempt ID and a migration, which is not recommended.
- **If a colleague saved after the lost reply,** the revision is base + 2 or more, and the customer sees a genuine conflict. The text then does not claim that the earlier change was never stored, because that is not known.

### 3.5 After the save is committed

`saveSection` handles the save and the completeness check separately:

- If the check fails, the result is still a **success**, with completeness `pending`.
- Only a code is logged, never customer text.
- The check also runs for a reconciled save, because the first attempt may have stopped before it.
- This cannot let an unchecked PIF through: generation requires a check newer than every change (M1900 `app.generation_ineligibility`).

### 3.6 Page refreshes

- The form's key holds the section ID and the identity, not the revision.
- A refresh with a **newer** revision replaces the form's text only when nothing is unsaved, unconfirmed or being saved. If a save is open, the decision waits until it is settled.
- With unsaved text, the text stays. If the newer revision is someone else's, the next save reports the conflict.
- A refresh with an **older** revision is ignored. This also covers the browser's Back button, which can show an older copy of the page.

### 3.7 Queued, dispatched, unknown and confirmed

| State | Meaning | Can it still be stopped? | What the customer is told |
|---|---|---|---|
| Queued | Typed, not handed over | Yes | "Unsaved changes…" |
| Dispatched | Handed to Next.js; no answer yet. It may be waiting in the browser, on its way, or already stored | **No.** Nothing in the application can recall it | "Saving…" |
| Unknown | The answer was lost or unclear | No | "We could not confirm…" |
| Confirmed | The server reported the stored revision | Not applicable | "All changes saved at…" |

**The application never says that a dispatched save was cancelled.** Leaving a page does not cancel it either: Next.js 16.5.3 only discards its page update, and the request continues.

| Action | Behaviour |
|---|---|
| Moving inside the dashboard, including Back | The engine finishes the save. If it fails, a notice names the step and offers "Return to the step", and "Try again" where that can help |
| Returning to the step | The unsaved text is shown again and saving continues under the same rules |
| Closing or reloading the tab | The browser's own warning appears while any text is not confirmed as saved, including during a conflict |
| "Reload the latest version" after a conflict | Discards the text by the customer's choice, without a second warning |
| Signing out or changing organisation | The application first tries to finish open saves for up to 5 seconds. If something is still unsaved or unconfirmed, it asks (section 5.1) |
| "Continue without saving" | Every engine is closed for good: its text is dropped and it can never send again. An already dispatched save is **not** recalled. It was sent under the original identity, and the sign-out request waits behind it |

### 3.8 When the identity changes

| Situation | What the customer sees | What can be stored |
|---|---|---|
| Session ended; the **same person** signs in again, in another tab or this one | The text is still there. "Try again" saves it | The original attempt, then newer typing |
| A **different person** in the same organisation is now signed in | The open form says that the text belongs to the earlier sign-in and was not saved by this one | Nothing. The text can be saved only after the original person signs in again |
| The **same person** now works for another organisation | The open form says that the organisation has changed, and how to go back | Nothing, until the original organisation is selected again |
| Different person **and** organisation | As for a different person | Nothing |
| A wizard step of the new identity is opened, or any page is fully loaded, in the same tab | The old text is removed from memory, and a notice says so without showing any of it | Nothing |

`saveSection` must not pass the sign-in redirect through, because that would leave the page.

Unsaved text is held in memory only: **never** in local storage, session storage, a URL or a log. A crashed, closed or reloaded tab loses text that was not yet saved. If the session ends on a shared computer, unsaved text stays in the memory of that tab until the tab is closed, reloaded or used by someone else; it is not displayed on the sign-in page.

---

## 4. WP2: generation retry and honest status

### 4.1 Root causes

| Gap | Cause | Evidence |
|---|---|---|
| B1 | Step 7 treats every "identical" version as already generated and returns before the form | `components/pif/generate-card.tsx:115` |
| B2 | "Generation finished" appears whenever nothing is running. Cancelled attempts have no text. Failed reads are shown as empty lists | `versions/page.tsx:87-203` |
| B3 | The page loads `error_code` but does not use it | `versions/page.tsx:201` |
| B4 | Failures are shown only for versions without a PDF | `versions/page.tsx:201` |

The database already classifies, reserves and charges a plain retry correctly (`tests/integration/db/generation.test.ts:297`). The exception is section 4.7.

### 4.2 One status, worked out in one place

A pure function turns stored facts into one status, used by step 7 and the versions page. It reads generation jobs, reservations and ledger entries through the customer's own access, always filtered by organisation.

| Status | Rule |
|---|---|
| Running | A job of the version is `queued` or `running` |
| Completed | `generated_at` is set. Later failed jobs of kind `version` do not change this. Whether its PDF can be downloaded is a separate fact, from the status of the stored file |
| Cancelled | Not generated, and the latest job is `cancelled` |
| Document problem | Not generated, latest job `failed` or `dead`, code `INTEGRITY_FAILED`, `DOCUMENT_CHANGED` or `NOT_ELIGIBLE` |
| Technical failure | Not generated, latest job `failed` or `dead`, any other code |
| New copy failed | Generated, and the latest job of kind `rerender` ended without a PDF |
| Not known | The stored facts could not be read. Never shown as a failure, and never with a retry |

Each version is read together with its own latest attempt, active attempt, latest new copy and available PDF, page by page. If the list cannot be read to its end, both pages say so in every state, no latest attempt is named, and no retry and no paid generation is offered (sections 15 and 16).

A unit test must check that every error code that can end a generation is assigned to a status, so that a future integrity code cannot silently become a technical one. This covers `lib/pdf/generate.ts` and `render.ts`, the job runner, deadline and handler codes, and the codes set in the database (`CANCELLED`, `LEASE_EXPIRED`, `RECOVERY_FAILED`, `RESERVATION_EXPIRED`).

### 4.3 What happened to the credit

This is read from the reservation of the latest attempt, never assumed:

| Stored fact | Credit text |
|---|---|
| Free version, no reservation | No credit was used |
| Reservation released, no expiry entry for it | Returned |
| Reservation released, with a `subscription_expiry` or `grant_expiry` ledger entry for **that reservation** | Not returned: no longer usable |
| Anything else: reservation still held, a charged version without its own reservation, or facts unavailable | Neutral text |

The expiry entry is written in the same transaction as the release (M3300 `app.release_reservation_locked`), so a returned credit can be told apart without a database change.

**The entry does not prove an expiry.** The same function writes it when the allowance was voided by a refund while the credit was held, with the same reason text (reproduced). The text therefore says only that the credit could no longer be used, and names no cause.

### 4.4 Retry journey

1. The versions page explains the failure and links to step 7.
2. Step 7 checks the PIF again, as it does today.
3. If the content is unchanged, was never generated, is eligible and has no active attempt, step 7 shows the reason for the last failure, the credit needed, and a retry button.
4. The button uses the **existing** `generatePif` action, preview token and charge confirmation. No new server entry point is added.
5. The versions page shows the running state.

| Situation on step 7 | Shown |
|---|---|
| Unchanged, never generated, eligible | Failure or cancellation text, then the retry form |
| Unchanged, attempt active | Running text and a link; no button |
| Unchanged, last attempt ended with a document problem | Document problem text; no button |
| Charge cannot be worked out reliably (section 4.7) | The restriction text; no button |
| Earlier attempts could not be read, or not completely | "Status could not be read" or "full history" text; no retry button and no paid generation |
| Unchanged, already generated | The version that holds this content, and its download link if its PDF is available. If the latest attempt did not succeed, its text is shown as well |
| An original is withheld after a failed integrity check, and nothing available stands in for it (section 4.5) | The withheld file is named above everything else, in every situation in this table, for every role, for an archived PIF, and when the plan cannot be loaded. Only someone who can edit the PIF is asked to upload |
| The plan or the charge preview could not be loaded | "Could not check" text and a reload link; no button |
| Archived PIF | "Archived" text; no button |
| Content changed since the failure | Failure text, then the ordinary form. This is a new version, not a retry |
| Not eligible | Failure text, then the existing list of missing items; no button |
| Final generation switched off | The existing "not available yet" text; no button |
| Viewer | The existing viewer text; no button |

**Declared formula corrections.** The first request resets the CPSR declaration (ADR 0004). After the customer confirms it again, the content is no longer identical, so step 7 shows the ordinary form and the correction must be declared again. It stays free. This package does not change that.

### 4.5 Document problems

- They never show a retry button for the same content.
- An integrity failure withholds the document (M1100 `record_integrity_check`). For the CPSR, the PIF becomes ineligible until a CPSR is available and declared again, unless an earlier CPSR becomes current again (see below).
- For any other document, the withheld file is left out of the next version, which is existing behaviour. The document problem text must therefore stay visible above the ordinary form.

**Finding: a withheld CPSR has no way forward today.** The screen hides the upload control (`document-panel.tsx:191-192`), replacement needs an available document (M1100), and deletion is refused because the failed version refers to the file (`RETAINED`). The database itself would accept a new CPSR upload. Without a small screen fix, WP2 would tell the customer to do something the page does not allow. See decision 1.

**Implemented under decision 1.** A withheld CPSR no longer hides the upload control. The withheld row stays in the list, unchanged. The new file is uploaded without a link to the withheld one, because the database accepts replacement of an available document only; it is scanned and must be declared as usual.

**Changed by migration 3980 (section 18): the next paragraphs describe WP2 as it was merged.**

**A withheld replacement.** If the withheld CPSR had replaced an earlier one, the database uses the earlier CPSR again (existing rule, unchanged), and the PIF can stay eligible. The documents panel now says so and points to Replace. Whether final generation should stop until the customer confirms the earlier CPSR is a separate question for the owner.

**When the notice on step 7 ends.** The stored row, its file and its status never change, and the documents step always shows them. The notice on step 7 ends when something available stands in for the withheld file:

- **CPSR:** the only current CPSR was uploaded after the withheld one. An earlier CPSR that is used again does not end the notice. If several CPSRs are current, it stays: which one is used is the open defect of section 15, and this rule does not decide it.
- **Any other document:** it was replaced, also through a replacement that was withheld in turn, or the same file (same SHA-256) is in use again as the same kind of document. It stays ended if that new upload is replaced later.
- **Limit:** a *different* file of the same kind does not end it, because a PIF can hold several and the database does not accept a replacement link to a withheld file. If a generated version refers to the withheld file, a deletion request is refused too, so the notice then stays until the original file is uploaded again. Ending it in another way needs a database change.
- **Limit:** a file that already failed while it was being stored has no recorded SHA-256, so uploading it again does not end the notice either. No version refers to such a file, so it can be deleted.
- **Limit:** if a replacement in the middle of a chain is withheld later, two CPSRs are current and nothing the customer can upload changes that. The notice then stays until the CPSR defect is corrected. It makes no promise about when it ends.

### 4.6 Waiting

- The versions page refreshes itself every 5 seconds for 2 minutes while an attempt is active, then stops and shows "Check again". A new attempt or "Check again" starts one new period of 2 minutes.
- A result is announced for the version that ended, not for the latest version.
- Every attempt is told apart by its own job, also two in a row for the same version. If one ends and the next starts before the page is read again, the page says so and starts a new period.
- An attempt older than 5 minutes gets the "longer than usual" text. No finishing time is promised.
- Step 7 does not refresh itself, because each load recalculates completeness.

**Final generation switched off.** The versions page asks the server whether generation is available. If not, or if that cannot be read, it offers no new copy and no retry, and says why. The question is asked with `preview_generation`, for editors only, and can record a monthly allowance that is due, as step 7 does; it uses no credit. PDFs and export packages stay available.

### 4.7 Temporary safeguard against an incorrect second credit

**The defect, in the database.** `app.classify_generation` looks for identical content before it applies the free-revision and correction rules, and it looks only at versions that were already generated. Two cases follow. Both conflict with ADR 0003 and `credit-engine.md` §5.3, and both are reproduced in `tests/integration/pdf/generation-retry.test.ts`.

| Case | Example | What the database asks for |
|---|---|---|
| C1: an intervening version | v1.0 fails. The customer edits only the description and generates v2.0 for 1 credit. They change the description back | A second credit for v1.0, for product details already paid for |
| C2: an attempt still running | v1.0 is being generated. The customer edits only the description, or corrects a spelling error, and requests that too | A second credit for v2.0, and both are consumed. After v1.0 has finished, the same edit is free |

**The safeguard, in the application.** When the database asks for a credit, `lib/pif/charge-guard.ts` refuses in these situations:

| Situation | Result |
|---|---|
| The content belongs to a version never generated, and another version of the PIF was generated after that version was created | Blocked |
| The same product details (`material_hash`) are in a charged or corrected version that is already generated | Blocked |
| Any other version of this PIF has an active attempt | Blocked until that attempt ends. A genuine paid change also waits |
| The versions or attempts needed for the comparison cannot be read | Blocked |

It is applied twice: in the plan shown on step 7, and again in `confirmGeneration` on the server, from facts read again at that moment. A free generation is never blocked.

**The first row is wider than C1, on purpose.** After an intervening version, returning to older content may be free, a free correction the customer could declare, or a genuine paid change. The database cannot tell these apart for content it has already seen, and offers no declaration. The safeguard therefore stops all three. A customer whose change is genuine cannot generate that exact content until the database is corrected.

**Limits.**

- This is an application-level protection. It is **not a database correction and must not be relied on as the permanent production safeguard.** A direct call of `request_generation` by the service role is not covered, and a small interval remains between the check and the request.
- **Release blocker:** the database charging functions must be corrected under a separate specification, approval and migration authorisation **before D37 is enabled**.
- Customers are not told to make a small edit to get past the restriction.

---

## 5. Customer-facing wording

All texts are fixed strings in one place per package. They contain no error code, database text, job ID or file path, and they pass the existing assertion detector (`findStatusAssertions`).

### 5.1 WP1

| State | Text |
|---|---|
| Unsaved, saving, saved | Unchanged: "Unsaved changes…", "Saving…", "All changes saved at {time}" |
| Slow | "Saving is taking longer than usual. Keep this page open. Your text is still here." |
| Unknown result | "We could not confirm that your last change was saved. Your text is still here." [Try again]. If the server gave a reason, it is added |
| Definite refusal | The existing message for that reason, then [Try again] |
| Signed out | "You are not signed in, so saving is paused. Keep this page open, sign in with the same account in a new tab, then choose Try again. Your text is still here." [Sign in (new tab)] [Try again] |
| Different user | "A different account is now signed in, so these changes cannot be saved from here. They belong to the account that typed them. Sign in with that account in a new tab, then choose Try again." [Try again] |
| Different organisation | "You are not working for the organisation of this PIF at the moment, so these changes cannot be saved. Choose that organisation in a new tab, then choose Try again. Your text is still here." [Try again] |
| Old text removed | "Unsaved changes made under a different account or organisation were removed from this tab. They were not saved under the current one." [Dismiss] |
| Saved, check pending | "All changes saved at {time}. The list of missing items could not be updated. It is checked again on the review step." |
| Conflict | Unchanged |
| Conflict after an unknown result | "This was changed in another window or by a colleague. We could not confirm whether your last change was stored before that. Reload to see the latest version." The rest is unchanged |
| Left the step, not saved | "Your last changes to step {n}, {title}, are not saved." [Try again] [Return to the step] |
| Left the step, unknown | "We could not confirm that your last changes to step {n}, {title}, were saved." [Try again] [Return to the step] |
| Leaving, finishing a save | "Finishing your last save…" |
| Leaving, unsaved text | "You have changes that are not saved. If you continue, they will be lost." [Stay] [Continue without saving] |
| Leaving, unconfirmed save | "A save was sent, but we have not received confirmation. It cannot be recalled and may still be stored. If you continue, any changes typed after it will be lost." [Stay] [Continue without saving] |
| Form closed after "Continue without saving" | "This form is closed. Reload the page to continue editing." |

### 5.2 WP2: status

`{credit}` is one text from section 5.3.

| State | Text |
|---|---|
| Running | "Version {v} is being generated. This page updates by itself." |
| Running, longer than usual | "Version {v} is taking longer than usual. You can leave this page and check again later. The result will be shown here." [Check again] |
| Completed, PDF available | "Version {v} has been generated. You can download it below." |
| Completed, PDF not available | "Version {v} has been generated, but its PDF cannot be downloaded at the moment." |
| Completed, availability not known | "Version {v} has been generated. We could not check whether its PDF can be downloaded." |
| Technical failure | "Version {v} was not generated because of a technical problem on our side. Your PIF and documents are unchanged. {credit}" |
| Cancelled | "Generation of version {v} was cancelled before a PDF was produced. Your PIF and documents are unchanged. {credit}" |
| Integrity failure (`INTEGRITY_FAILED`) | "Version {v} was not generated. A stored document no longer matches the file you uploaded, so we stopped and withheld that document. {credit}" Editors also read: "Open the documents of this PIF to check which files are available now. If the withheld document is still needed, upload the original file again." only while a document of that version is still withheld and unresolved (section 17). If that cannot be checked: "We could not check whether that document is still withheld. The documents of this PIF show which files are available now." |
| Document changed (`DOCUMENT_CHANGED`, `NOT_ELIGIBLE`) | "Version {v} was not generated, because a document it refers to was not available or could not be verified. {credit}" Editors also read: "Check the documents, then review the PIF again." |
| New copy running | "A new copy of version {v} is being prepared. No credit is used." |
| New copy failed, technical | "The new copy of version {v} could not be made. Existing copies are unchanged. No credit was used." If a new copy can be requested now: "You can request a new copy of this version. It does not use a credit." |
| New copy failed, document problem | "The new copy of version {v} could not be made, because a stored document did not pass its check. Existing copies are unchanged. No credit was used." |
| New copy ready | "The new copy of version {v} is ready. You can download it below." |
| New copy ready, PDF not available | The text for "Completed, PDF not available" |
| An attempt ended and another one for the same version started | "An earlier attempt for version {v} has ended, and another one is in progress. Its result will be shown here." |
| Page is refreshing, or has stopped | "This page updates by itself." or "This page has stopped updating by itself." [Check again] |
| Status not known | "We cannot show what happened to version {v}. {credit}" with the "not known" credit text; label "Status not known" |
| Generation switched off | "New PDFs and new copies cannot be generated at the moment. PDFs that are available can be downloaded." |
| Switch could not be read | "We could not check whether new PDFs or new copies can be generated at the moment." |
| PDFs of versions whose status is missing | "The status of these versions could not be loaded. Copies that are available can still be downloaded." |
| History incomplete | "We could not load the full history of this PIF, so some versions or their status may be missing here. Please try again." |
| PDFs not read | "We could not load the complete list of generated PDFs, so some copies may be missing here. Please try again." |
| Export packages not read | "We could not load the details of the export packages. PDFs that are available can still be downloaded. Please try again later for the packages." Label beside a PDF: "Export package details not available" |
| Status could not be read | "We could not load the versions of this PIF. Please try again." |

In the two "new copy failed" texts, "Existing copies are unchanged." appears only while a copy can be downloaded. Otherwise it reads "No copy can be downloaded at the moment." or "We could not check whether an existing copy can be downloaded."

Links after a technical failure or cancellation:

- **Owner, administrator or editor:** "Open the review step to see whether you can try again."
- **Viewer:** nothing in addition. The facts above are enough; whether anyone can try again is not known to a viewer (section 17)

**Amended under decision 4.** "Longer than usual" no longer promises automatic handling.

### 5.3 WP2: credit

| Case | Text |
|---|---|
| Returned | "The credit held for this attempt has been returned." |
| Not returned | "No PDF was produced. The credit held for this attempt could no longer be used when the attempt ended, so it was not returned to your balance." |
| No credit involved | "No credit was used." |
| Not known | "We cannot confirm here what happened to the credit for this attempt. Your credit balance shows what is available now." |

**Legal review.** The "Not returned" text describes a lost credit. It needs legal review under D30 before customers can see it. The rule itself is unchanged.

### 5.4 WP2: step 7

| Case | Text |
|---|---|
| Retry, credit needed | "Version {v} has not been generated yet. Trying again uses 1 PIF credit, and only if the PDF is generated successfully." |
| Charge confirmation | "I confirm that generating version {v} uses 1 PIF credit. The credit is only used if the PDF is generated successfully." |
| Retry, no credit | "Version {v} has not been generated yet. Trying again does not use a credit." |
| Button | "Try again (1 credit)" or "Try again (no credit)" |
| Already generated | "This content was already generated as version {v}. No credit is used." [Download it] |
| Already generated, PDF not available | "This content was already generated as version {v}. No credit is used. Its PDF cannot be downloaded at the moment." [Versions and downloads] |
| Already generated, with a current problem | In addition: "The PIF as it is now has the same content as that version, so there is nothing new to generate." |
| Original withheld | "A stored document no longer matches the file you uploaded, so it is withheld and not used for a new PIF: “{file}”." Editors also read: "If it is still needed, upload the original file again." Everyone: "The documents of this PIF show which files are available now:" [step] |
| Several originals withheld | "Stored documents no longer match the files you uploaded, so they are withheld and not used for a new PIF: “{file}”, “{file}”." The rest is the same |
| Documents read only in part (every step and the draft preview, every role) | "We could not load all documents of this PIF. Documents and warnings about withheld documents may be missing here, and the completeness shown may not be right. Please try again." [Try again on the steps] |
| The PIF or its documents could not be read (every step) | "We could not load this PIF. This does not mean that it is missing. Please try again." [Try again] [Versions and downloads] |
| Plan could not be loaded | "We could not check whether this PIF can be generated. This check does not start a generation or use a credit." [Try again] |
| Credit balance could not be loaded | "We could not load your credit balance. Please try again later." |
| Archived | "This PIF is archived, so a new version is not offered here." |
| Running | "Version {v} is being generated." [Follow it in Versions and downloads] |
| Blocked, charge not reliable (4.7) | "PIF Studio cannot work out reliably whether generating this content should use a credit, because another version of this PIF was generated after this content was first tried. To avoid charging you by mistake, it cannot be generated at the moment. No credit has been reserved for this request." |
| Blocked, attempt active (4.7) | "Another version of this PIF is still being generated. Please wait until it has finished, then review this PIF again, so that a credit is not used by mistake. No credit has been reserved for this request." |
| Blocked, check failed (4.7) | "We could not check whether generating this content should use a credit, so it was not started. No credit has been reserved for this request. Please try again later." |
| Result of the request not known | "We could not confirm whether generation started. Open Versions and downloads and check there before you try again." |

**Documents step.**

| Case | Text |
|---|---|
| CPSR withheld, none available (editors) | "The stored CPSR no longer matches the file you uploaded, so it is withheld and kept unchanged. Upload the original CPSR file again. It is checked like any other upload and needs a new declaration." |
| Newer CPSR withheld, earlier one in use | "The newer CPSR no longer matches the file you uploaded, so it is withheld and kept unchanged. The earlier CPSR is used for this PIF again." Editors also read: "If it is not the right one, use Replace to upload the correct CPSR file." |

**Facts and instructions are separate.** What happened is said to everyone. What to do about it is said only to someone who can do it now: not to a viewer and not in an archived PIF. A retry or a new copy is not mentioned while generation is switched off; uploading a document is, because it still works.

**The existing confirmation also needs a correction.** It says that a held credit "is returned automatically" if generation fails, which is not true for an expired credit. Replace that sentence with: "The credit is only used if the PDF is generated successfully." The same correction applies to the general notice at the top of the versions page.

**Unknown result of a request.** The generic text "Something went wrong. Nothing was charged. Please try again." stays only for errors before the request is sent. Once `request_generation` or `request_rerender` has been called, an unrecognised error, an empty reply or a reply without the expected job gets the "not known" text. A worker that cannot be woken after the request was accepted is not reported as a failure.

**Avoided claim.** These texts do not say "Our team has been alerted". An integrity failure is written to the audit log, but no active alert exists yet. Existing messages that make this claim are outside this specification.

---

## 6. Security, isolation and concurrency

| # | Requirement |
|---|---|
| X1 | Every write still checks the editor role and organisation on the server; every read is filtered by organisation and by RLS |
| X2 | `app.enforce_revision` is unchanged. No path writes a section without it |
| X3 | Reconciliation only reads. It never writes, merges or raises a revision |
| X4 | No new use of the service role for section text |
| X5 | No customer text in logs, browser storage, URLs or error reports |
| X6 | The database remains the judge of eligibility, charge and duplicate attempts. The page only presents its answer |
| X7 | A retry is offered to editors and above, and refused by the server for anyone else |
| X8 | Repeated clicks: the form is disabled while sending. Parallel requests are serialised by the balance lock, and the unique index `generation_jobs_one_active_per_version` allows one active attempt |
| X9 | R-1 stays as implemented. An isolated job whose credit is still held appears as "running" until the sweep closes it, and is never offered for retry before that |
| X10 | `PL001` still stops the affected database work. It is never mapped to a retryable customer failure: a refused request shows the existing generic message, and a job left open shows "longer than usual" |

## 7. Credit and retry invariants

1. A credit is consumed only in `commit_generation`, together with the generated PDF.
2. A version consumes at most one credit, however many attempts it takes.
3. A retry reserves a credit only if the earlier reservation was released, and only after explicit confirmation.
4. A retry of unchanged content creates no new version number.
5. A free version stays free on retry.
6. A failed, cancelled or interrupted attempt is never charged.
7. A credit that expires while held is not restored. This approved rule does not change; only its description does.
8. D64, prices, allowances and the consumption order do not change.

---

## 8. Files

### 8.1 WP1

| File | Change |
|---|---|
| `components/pif/step-form.tsx` | Use the engine; new messages |
| `lib/pif/autosave.ts` (new) | Outcome type, fixed texts, save engine; no React |
| `lib/pif/autosave-registry.ts` (new) | Engines of this browser tab, by identity |
| `lib/pif/save-section.ts` (new) | Server part: identity check, write, reconciliation, completeness |
| `components/pif/unsaved-changes.tsx` (new) | Notice after leaving; question before leaving |
| `app/(dashboard)/dashboard/_actions/pif.ts` | `saveSection` only: calls the server part |
| `app/(dashboard)/dashboard/pifs/[recordId]/[step]/page.tsx` | Form key; pass the identity |
| `app/(dashboard)/dashboard/layout.tsx` | Place the notice |
| `next.config.ts` | No Server Action arguments in the development log |
| `components/dashboard/account.tsx`, `components/ai/org-selector.tsx`, `components/forms/action-form.tsx`, `app/(dashboard)/dashboard/organisation/page.tsx` | Question before leaving; current identity |

**Review, change only if needed:** `lib/documents/errors.ts`, `components/pif/document-panel.tsx`, `components/dashboard/shell.tsx`, `lib/auth/session.ts`.

### 8.2 WP2

| File | Change |
|---|---|
| `lib/pif/generation-status.ts` (new) | Status and credit rules; fixed texts |
| `lib/pif/generation.ts` | `planGeneration` also returns the existing version's label and last attempt |
| `components/pif/generate-card.tsx` | Retry form and states |
| `app/(dashboard)/dashboard/pifs/[recordId]/versions/page.tsx` | States, read errors, waiting |
| `components/pif/generation-refresh.tsx` (new) | Limited refresh |
| `components/pif/document-panel.tsx` | Allow a new CPSR upload when the current one was withheld (decision 1) |
| `lib/pif/charge-guard.ts` (new) | Temporary safeguard (section 4.7) |
| `_actions/generation.ts`, `lib/credits/errors.ts` | Texts for the safeguard and for an unknown result |
| `lib/pif/generated-files.ts` (new, section 15) | Generated PDFs and export packages, read separately |
| `lib/pif/refresh-state.ts` (new, section 15) | What the versions page waits for and announces |
| `lib/database/read-all.ts` (new, section 15) | Reads a list page by page, and says when it is incomplete |
| `lib/pif/snapshot.ts` | The list of withheld originals, and when one no longer needs attention |
| `app/(dashboard)/dashboard/pifs/[recordId]/[step]/page.tsx` (section 16) | Shows the withheld notice; a failed plan or credit balance no longer replaces the page |

**Review, no change expected:** `lib/pdf/generate.ts`, `app/(dashboard)/dashboard/page.tsx` ("Generation history").

**Documentation with each package:** `docs/architecture/testing.md`, the QA-M2 entry (WP1), `docs/architecture/pdf-engine.md` (WP2), and the status in `CLAUDE.md`.

---

## 9. Acceptance criteria and tests

Tests that force a failure must also be seen to **fail on the code before the change**. Existing tests are not weakened or skipped.

### 9.1 WP1

| # | Criterion | Test |
|---|---|---|
| W1 | After one aborted save, a message appears, the text stays, and the next save stores every edit | Browser |
| W2 | The save is stored but its reply is dropped: "Try again" succeeds, with no conflict | Browser and engine unit test |
| W3 | As W2, with more typing before the retry: both edits are stored, in order | Browser and engine unit test |
| W4 | As W2, but a colleague saved in between: conflict, and the colleague's text is untouched | Browser or database |
| W5 | Reconciliation is refused when any one of R1 to R5 fails | Database, one case per condition |
| W6 | An unmarked stale save is refused even if its content is identical | Database |
| W7 | The completeness check fails after the save: shown as saved, and the next edit has no conflict | Integration |
| W8 | Typing during a document scan is neither hidden nor lost, and focus stays | Browser |
| W9 | Back after an autosave shows the newer text, and the next edit has no conflict | Browser |
| W10 | Session ends while typing: text stays; after the original user signs in elsewhere, "Try again" saves it | Browser |
| W10a | Different user, same organisation: nothing is written, compared or displayed as saved, for a first attempt and for a repeat | Database and browser |
| W10b | Same user, different organisation: as W10a | Database and browser |
| W10c | Different user and organisation: as W10a | Database |
| W10d | An unconfirmed attempt survives an identity refusal unchanged, and is settled after the original user returns | Engine unit test |
| W11 | A failed save while leaving shows the notice, and returning shows the text | Browser |
| W12 | Sign-out and change of organisation ask first; the text is gone afterwards and never saved elsewhere | Browser |
| W13 | No unsaved text appears in browser storage or server logs | Browser and code check |
| W14 | A slow save shows its message and never overlaps with a second save | Engine unit test |
| W15 | Every outcome in section 3.3 is produced by the server for its cause, and handled by the engine | Database and engine unit test |
| W16 | A repeat refused for a reason that proves nothing (permission, missing record) stays unknown | Database |
| W17 | A closed engine never sends again, and a result that arrives late changes nothing | Engine unit test |

**Must stay green:** "a stale autosave is refused instead of overwriting newer changes", autosave and resume, viewer and organisation isolation, D44 and S3-U4 (`tests/e2e/pif.spec.ts`).

### 9.2 WP2

| # | Criterion | Test |
|---|---|---|
| P1 | Two failed attempts and one success, all started from the screen, use exactly one credit and keep one version number | Browser, with ledger check |
| P2 | Every status and credit row in section 4 produces its text | Unit |
| P3 | Every error code of the generation path is assigned to a status | Unit |
| P4 | An expired held credit is never described as returned | Database and unit |
| P5 | Integrity and document-change failures show their own text and no retry for the same content | Browser and unit |
| P6 | Double click, two tabs and a stale tab create one active attempt and at most one consumed credit | Browser and existing database tests |
| P7 | A viewer sees the status without a retry, and a direct request is refused | Browser and database |
| P8 | A failed free version is retried without a credit | Database and browser |
| P9 | A cancelled attempt, a failed new copy and a failed read each show the right text | Browser or unit |
| P10 | An isolated job with a held credit shows as running, without a button, until the sweep closes it | Database and unit |
| P11 | With the switch off, no page offers a retry and the server refuses one | Browser and existing gate test |
| P12 | Another organisation's attempts, reservations and ledger entries are never read | Database |
| P13 | All texts pass the assertion detector | Unit |
| P14 | C1 and C2 are reproduced in the database; the plan and the server both block them; nothing is created or reserved | Database, with the real plan and action code |
| P15 | A failed comparison blocks a charged generation and never a free one | Database |
| P16 | A credit lost because its allowance was voided is not described as expired or returned | Database |
| P17 | A lost reply to an accepted request is reported as not known, never as "nothing was charged" | Database, with the real action code |
| P18 | A withheld CPSR can be followed by a new upload; the withheld file stays | Browser and database |
| P19 | Refresh announcements name the version that ended; a stopped message disappears when updating resumes; every period is limited | Unit and browser |
| P20 | More than 1,000 attempts or versions hide nothing; an incomplete list is reported and allows no paid generation | Unit and database, with the real pages |
| P21 | A current integrity failure is shown although the same content was generated before, and while generation is off | Database, with the real step; browser for the withheld notice |
| P22 | A PDF stays downloadable when export packages or attempts cannot be read | Database, with the real page |
| P23 | A generated version whose PDF is withheld is not called downloadable | Unit and database, with the real pages |

**Added after the final review (section 16):**

| # | Criterion | Test |
|---|---|---|
| P24 | The withheld notice ends after a successful new upload and stays ended after a generation and a reload; the withheld file is kept. It stays while nothing stands in for the file, or while several CPSRs are current | Unit; database, with the real step; browser |
| P25 | The notice is shown to editors and viewers, in an archived PIF, with generation off and when the charge preview really fails. Nobody is told to do what they cannot do | Database, with the real pages; browser for archived |
| P26 | With generation off, or its state unknown, the versions page offers no new copy or retry, keeps the PDFs available, and the server refuses | Database, with the real page and action; browser |
| P27 | An incomplete history is said and offers no retry, paid or free, also while an attempt runs and when the content was already generated | Database, with the real step |

P2 compares every text with the approved wording typed out in the test. P12 also covers withheld documents, and P19 also covers two attempts in a row for one version.

**Must stay green:** `generation.test.ts`, `generation-gate.test.ts`, `recovery-isolation.test.ts`, `lock-order.test.ts`, the chaos tests and `tests/e2e/generation.spec.ts`.

**Failing a generation in a browser test:** `JOB_FAULTS` is read from the server's environment, so it cannot change between attempts. The test should end attempts through the existing database job functions on the local stack, and must prevent the real worker from taking those jobs first. The browser test turns `pdf_generation` on locally and off again, as the existing test does.

### 9.3 Manual checks, outstanding until done

Safari, Firefox, a real phone, a real network drop, and a screen reader on the new messages. Passing CI does not replace them.

---

## 10. Risks, dependencies and rollback

| Risk | Control |
|---|---|
| Reconciliation hides a genuine conflict | All of R1 to R5 are required; W4 to W6 |
| Text is kept but looks saved | S6; "saved" appears only after confirmation |
| Text reaches another user on a shared computer | Memory only; cleared on sign-out; bound to the original identity; W10a to W10c, W12 and W13 |
| A dispatched save is stored after the customer chose to leave | Stated before leaving; it can only be stored under the original identity |
| WP1 changes the main editing component | Engine tested on its own; existing browser tests kept |
| Retry looks like a second charge | Credit text from stored facts; explicit confirmation |
| Repeated free attempts use computing time | Decision 2: no limit in WP2; decide before D37 |
| The application safeguard is mistaken for the correction | Section 4.7 and the decision register name the database correction as a release blocker |
| WP2 is taken as approval to switch generation on | The pull request must state that D37 is unchanged |

**Dependencies:** none between the packages, and no hosted system is needed. While D37 is off, most of WP2 stays invisible to customers. Visible at once: the withheld notice on step 7, the upload control and notices for a withheld CPSR, and the warnings on the versions page.

**Rollback:** revert the package's merge commit. There is no migration or stored format to undo. After reverting WP1, saved text remains valid; after reverting WP2, versions, credits and jobs remain valid.

### 10.1 Separate technical debt: staff requeue after a customer retry

Documented here at the owner's request; **not changed by either package**.

1. Attempt 1 ends dead, and its credit is released.
2. The customer retries. Attempt 2 reserves a credit and succeeds.
3. Staff requeue attempt 1. A credit was already consumed for this version, so no new one is held, and attempt 1 keeps its old, released reservation (M2700 `app.requeue_job_impl`).
4. Its commit fails with `RESERVATION_NOT_HELD` (M3300) and is rolled back. After three attempts the job is dead again.

**Effect:** no second charge and no damage to the generated PDF, but wasted work and a misleading dead job. This was found by reading; no test covers it. WP2 makes the sequence more likely, because customers can then retry.

**Release dependency:** settle this before staff requeue is used on any system where final generation is on. Until then, staff should not requeue an attempt whose version has already been generated. WP2 shows such a version as completed (section 4.2).

---

## 11. Order, pull requests and non-goals

1. **Pull request 1: WP1.** It is a live defect and needs none of the open decisions.
2. **Pull request 2: WP2,** from the updated `main`, after decisions 1 to 4.

Each needs its own authorisation, review, green CI and owner acceptance. Neither may include the other's changes.

**Not included:**

- the ingredient editor and interrupted uploads (deferred WP3 and WP4);
- PDF content, including the version history that lists versions never generated (deferred B5);
- the CPSR declaration after a real formula change (G11), and R-1 deferred case Q5;
- staff requeue, `requeue_job`, `cancel_job`, `claim_jobs`, the job runner and any R-1 code;
- migrations, credit rules, prices, Stripe, AI, feature switches, D37, hosted systems and deployment;
- redesign, archiving, completeness after ingredient or Responsible Person edits, field-level validation.

**Still needed before final generation is enabled,** outside this document: the database correction of section 4.7, the retry-limit decision (section 12, no. 2), G11, Q5, D13, D36, D37 and section 10.1. Attempts already queued when the switch is turned off can still finish and use their credit; the switch-off procedure must check for them.

---

## 12. Owner decisions

**All four were decided on 24 December 2026** as recommended; decision 4 was approved with amendments. See section 14.

These labels are local to this document and are not register IDs.

| # | Question | Options | Recommendation |
|---|---|---|---|
| 1 | May WP2 let the customer upload a new CPSR when the current one was withheld after an integrity failure (section 4.5)? | (a) Yes, a screen change only; the withheld file is kept, and the new file is scanned and declared as usual. (b) No; the text then says only that the document is withheld, and the customer has no way forward | **(a)** |
| 2 | Should customer retries of a failed version have their own limit? Today the database does not limit them, although one attempt at a time applies | (a) No limit in WP2; decide before D37. (b) A limit now, which needs a number from you and must respect the rule that the free limit never blocks a charged generation | **(a)** |
| 3 | May the customer retry after staff cancelled the attempt? The database allows it | (a) Yes. (b) No, which needs another way forward for the customer | **(a)** |
| 4 | Do you approve the wording in section 5, in particular the expired-credit text in 5.3? | Approve, or amend. The rule itself does not change. Whether the text needs legal review with D30 is also yours to decide | **Approve,** and add the expired-credit text to the D30 review |

WP1 needs none of these.

---

## 13. Record of the WP1 approval

**24 December 2026:** the owner approved WP1 with conditions, for local implementation and testing only: no branch, commit, push, pull request, migration, dependency or switch change. The mandatory clarifications were added before any implementation code:

| Condition | Where |
|---|---|
| A. Original identity binding | Sections 3.2 and 3.8; W10 to W10d |
| B. Explicit save outcomes | Section 3.3; W15 and W16 |
| C. Navigation and active requests | Section 3.7; W12, W14 and W17 |

**Details corrected during implementation and its independent review (same day):**

- S4: leaving a field sends only newly typed text. Repeating a failed save at that moment replaced the message while its sign-in link was being clicked.
- Section 5.1, different organisation: the text now also fits when no organisation is chosen.
- Section 3.3, `refused`: if a correction was typed while the refused save was open, it is sent at once.
- A form that became read-only (role changed, PIF archived) still shows that its text is not saved.
- A conflict that settles an unknown attempt is never described as "not saved" in the notice or the leave question.
- Section 3.8, old text of another identity: removed on a wizard step or a full page load, not on every move inside the dashboard. Until then it is never displayed or sent; the notice names only the step.
- `next dev` no longer prints Server Action arguments, which contain customer text.

This is not acceptance of the implementation. WP1 was later merged into `main` (`f823b15`).

---

## 14. Record of the WP2 approval

**24 December 2026:** the owner approved WP2 for local implementation and testing only, from `main` at `f823b15515fe370c9f567eadc8f46562a186fc6d`: no branch, commit, push, pull request, migration, dependency, deployment or permanent switch change.

| Decision | Approved | Where |
|---|---|---|
| 1. Withheld CPSR | A new upload is allowed: a screen change only, with no new permission or storage policy. The withheld file is retained | Section 4.5; P18 |
| 2. Retry limit | None in WP2. Deferred until before final generation goes live. Existing limits are unchanged | Section 10 |
| 3. Staff cancellation | An eligible customer may retry. Normal database checks apply | Section 4.4; P9 |
| 4. Wording | Section 5 approved with amendments: a lost credit names no cause, unknown results are neutral, no unverified claim about alerts or returns, and the lost-credit text needs legal review (D30) | Sections 4.3 and 5 |
| 5. Incorrect additional charge | Temporary block in the plan and on the server; fail closed; no migration. The database correction is a release blocker before D37 | Section 4.7; P14, P15 |

This is not acceptance of the implementation.

---

## 15. Corrections after the independent review of WP2

**24 December 2026:** the owner authorised a limited local correction pass on the draft pull request: no commit, push, merge, migration, dependency, deployment or switch change. Finding numbers are those of the review.

| Finding | Before | Corrected |
|---|---|---|
| 7. Hidden integrity failure | When the content had been generated before, step 7 showed only the existing copy | The failure, the existing copy and whether there is anything new to generate are three separate statements. A withheld original is named in every state |
| 8. Misleading wording | A document that could not be verified was called "changed, replaced or withdrawn" | Neutral text (section 5.2) |
| 9. Hidden downloads | An error in reading export packages hid every PDF | PDFs, export packages and attempts are read separately; each failure has its own warning |
| 10. Promised downloads | "You can download it below" for every completed version | Only when the stored file has the status `available` |
| 11. Incomplete history | At most 1,000 jobs of a PIF were read, so older versions lost their state | Each version brings its own latest attempt; lists are read page by page; an incomplete list is reported and fails closed |
| 12. Announcements | The latest version was announced whichever attempt ended; "stopped updating" stayed | Results belong to the attempt that ended; the message follows the actual state |
| 17. Lost reply | An empty reply led to "Nothing was charged" | Reported as not known |

**Tests:** P5 now uses content that could otherwise be retried, P8 has its browser scenario, P12 covers attempts, reservations, ledger entries and PDFs, P17 covers empty replies, and P19 to P23 are new. In a separate copy of the code, 23 parts of the corrections were removed one at a time: 21 removals made a test fail. The other two repeat a condition that a foreign key already enforces. Texts were mostly compared with their own constants, which the final review found (section 16).

**Not corrected here, by the owner's instruction.** No database rule, CPSR selection rule or charging classification was changed.

| Open point | Finding | Status |
|---|---|---|
| Which CPSR is used is not decided in the same way everywhere, and several CPSRs can be current | 1 | Release blocker before D37; separate workstream |
| Other documents too: if a replacement is withheld later, the file it replaced counts as current again beside the newer one | 4.5 | Same workstream |
| "Archived" is applied by the pages, not by the server | 4.4 | Earlier behaviour; owner decision |
| An earlier CPSR is used again, with its earlier declaration, when its replacement is withheld | 6 | Release blocker before D37; separate workstream |
| Incorrect second credit: permanent database correction | 2, 4.7 | Release blocker before D37; needs its own migration |
| Requests for different versions at the same time | 4 | Release blocker before D37; same workstream |
| Staff requeue after a customer retry | 3, 10.1 | Before staff requeue is used with generation on |
| A failed paid attempt followed by a declared correction | 5 | Release blocker before D37; charging workstream |
| Duplicate ingredients are not compared reliably | 15 | Separate workstream |
| No retry limit | 14, decision 2 | Decide before D37 |
| Attempts already queued when D37 is switched off still finish | Section 11 | Switch-off procedure before D37 |
| Legal review of the text for a credit that was not returned | D30, 5.3 | Before customers can see it; status unchanged |
| CPSR declaration after a real formula change | G11 | Needed before D37 (section 11); status unchanged |
| R-1 deferred case | Q5 | Needed before D37 (section 11); status unchanged |
| Decisions D13 and D36 | Section 11 | Needed before D37; status unchanged |

**Remaining limits.** A list is read up to 10,000 rows; beyond that it is reported as incomplete. A PIF whose charge cannot be worked out stays blocked (finding 13), and an interrupted CPSR upload is unchanged (finding 16). Safari, Firefox, real devices and screen readers were not tested.

These corrections are commit `40e6d84`. Their independent review led to section 16.

---

## 16. Corrections after the final review of WP2

**24 December 2026:** the final review of `40e6d84` found findings 7 and 12 only partly corrected (M1 and L2) and named six further points. The owner authorised their correction locally: no commit, push, merge, migration, dependency, deployment or switch change. This section does not say whether they have been committed since; the pull request shows that.

| Finding | Before | Corrected |
|---|---|---|
| M1. Withheld notice hidden | Viewers and archived PIFs did not see it | The step page shows it from the documents it reads itself, for every role (4.4) |
| L1. Notice never ended | It stayed after the correct file was uploaded | It ends when something available stands in for the file (4.5). **Limit:** a different file for a supporting document does not end it |
| L2. Second attempt | Two attempts in a row for one version looked like one | Each attempt has its own key and its own period (4.6) |
| L3. Failed plan | A failed charge preview replaced the whole page | Only the card says that it could not be checked. The same for a failed credit balance |
| L4. Impossible offer | A new copy was offered while generation was off | Offered only if the server accepts it now (4.6) |
| L5. Incomplete history | A free retry was still offered; two states did not mention it | Said in every state; no retry (4.4) |
| L6. Wording | Instructions for viewers; "Nothing has been deleted" after a failed read | Facts and instructions are separate; the claim is removed (5.2, 5.4) |
| L7. Documentation | Open points and texts missing; statements out of date | Sections 4, 5, 9, 10 and 15 |

**Not changed:** the CPSR selection, the charging rules, the retry limit and every other open point in section 15. They keep their status. Safari, Firefox, real devices, screen readers and hosted systems were not tested.

This is not acceptance of WP2.

---

## 17. Low-severity corrections after the final independent review

The final independent review of `260a881` found no blocking regression and named nine findings. The owner authorised five Low ones (F4, F5, F6, F8, F9 of that review) on 25 December 2026, locally. The pull request shows what has been committed.

| Finding | Before | Corrected |
|---|---|---|
| F4. Long document list | More than 1,000 documents: the API cut the list off, and an older withheld document was no longer named | `loadDocuments` (`lib/pif/records.ts`) reads in pages, up to 10,000 rows. A list that is not complete is said on the page, and nothing is planned, generated or stored from it (`DOCUMENTS_INCOMPLETE`) |
| F5. Old upload instruction | A failed version kept asking for the original after it had been replaced | Asked for only while a document **of that version** (its snapshot) is withheld and unresolved by the rules of 4.5, which are unchanged. What happened stays |
| F6. Failed read | Shown as "Page not found" | "Not found" only when the organisation has no such PIF. Any other failed read has its own message |
| F8. `CLAUDE.md` | Said that committed corrections were not committed | Corrected |
| F9. Viewer wording | A viewer read that an editor could check for a retry, also with generation off | The sentence is removed, whatever the switch |

**Tests:** P28 (F4), P29 (F6) and P30 (F5); P26 now covers F9 with the switch on, off and not readable.

**Limits.**

- Above 10,000 documents a PIF is reported as incomplete and cannot be generated or rechecked until this limit is raised. The scan of a new upload still finishes, but the job that recalculates completeness after it fails.
- A PIF with several hundred documents can already fail to generate, before that limit: the check of the originals (`lib/pdf/generate.ts`) asks for all of them in one request (200 worked locally, 400 did not). It ends as a technical failure and any held credit is released by the existing rule. This existed before WP2 and is not corrected here; it needs its own correction before D37.
- A document added while a long list is being read can make that one reading incomplete. Reading again corrects it.
- "Check the documents, then review the PIF again." (document changed) is unchanged: it is not an upload instruction, and stored facts do not show which document it concerns.
- The draft preview still shows "Page not found" when a read fails. The authorisation covered the wizard steps.

F1, F2 and F3 and every open point of section 15 are unchanged. This is not acceptance of WP2.

## 18. Work on the open points of section 15 (1 January 2027)

Built at the owner's request in migration 20270101003980 (`..._cpsr_selection_and_generation_limits.sql`, needs 3930) and the application. Tested locally. Applied to London staging only (1 January 2027). Not accepted; final generation stays off (D37). No open point is closed by this section.

| Open point | What was built |
|---|---|
| Which CPSR is used | One rule in the database (`app.current_cpsr`) and the application (`lib/pif/documents.ts`): the newest CPSR that was ever in use. Only that one can be in a new PIF |
| A withheld replacement brings the earlier file back | No longer: while the newest CPSR is withheld, no CPSR counts. The customer uploads one, or asks for the withheld one to be deleted. The same for other documents |
| Declaration after a real formula change (G11) | The declaration belongs to a fingerprint of the formula (ingredient names, concentrations, units). When the formula differs, the declaration is cleared and the customer confirms again, also after a spelling correction. Free |
| Declaration for a formula the customer did not see | The step 5 form names the formula it showed. If a colleague saved another one meanwhile, the declaration is refused and the page asks to reload |
| No retry limit | At most five attempts for the same version in 24 hours (`ATTEMPT_LIMIT`). **Provisional number, for the owner.** It does not count towards the daily limit for free generations |
| Attempts already queued at switch-off | The worker asks before it starts and again before the commit. If generation is off, the attempt ends without a PDF and the credit is returned |
| More than about 400 documents in one PIF | The worker reads the document list in parts; before, the request was too long and the generation failed |

**Existing PIFs.** When 3980 is applied, a CPSR declared before the last save of its formula must be confirmed once more, and a PIF whose newest CPSR is withheld shows the CPSR as missing.

**Not measured.** 3980 replaces `app.current_cpsr` and `app.generation_ineligibility` and adds triggers. The performance results for 3930 (A1, D-R3-4) do not cover them.

**Still open:** acceptance of 3930 and A1; staff requeue after a customer retry; a deletion request for a CPSR that a version refers to is refused, so there only a new upload helps; Chromium on the hosting platform (D36); D13; D30; a credit refunded or disputed while it is held.

**Independent review.** A separate read-only review found no Critical or High problem. Its three Medium findings (an earlier declaration coming back during a formula save, a declaration for a formula the customer did not see, a deadlock between a formula save and a deletion or integrity check) are corrected and tested. Its Low finding stays: on a database without 3980, a withheld replacement CPSR must be deleted before a new one can be uploaded.

Tests: `tests/integration/db/release-blockers.test.ts`, `tests/integration/pdf/pipeline.test.ts`, `tests/unit/current-documents.test.ts`, `tests/unit/migration-3975-3980-static.test.ts`.
