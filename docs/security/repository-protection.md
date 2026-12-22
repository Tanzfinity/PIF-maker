# Repository protection settings (D19)

## Current status (re-checked 2026-12-21, Batch 2C-0; read-only)

Checked through the GitHub REST API (repository-scoped calls only; nothing was changed):

| Setting | Result on 2026-12-21 |
|---|---|
| Visibility | **public** (`private: false`). The 2026-12-15 record below said private; that is no longer true |
| Owner | a personal account (`owner.type: User`); the session token has admin permission on the repository |
| Default branch | `claude/trusting-newton-z6kose`, at `0cbccae` (accepted Batch 2). The accepted Batch 2B commit `fe51451` is on `batch-2b-app-ui`, one commit ahead |
| Branch protection on the default branch | none ("Branch not protected") |
| Secret scanning, push protection, Dependabot security updates | all `disabled` (`security_and_analysis`) |

**Consequences of the public status (blueprint risk R-10):** the six owner-supplied reference
images in `docs/design/references/*.png`, whose publication rights are unknown, are published;
so are the threat model, the open security findings and the administrator recovery procedure.

**Owner decisions (register D85, D86; 2026-12-21). Not carried out; each needs a separately
authorised action:**

1. **D85: make the repository private** (urgent). Do not publish or redistribute the reference
   images; do not delete them or rewrite history (a rewrite needs its own assessment and explicit
   approval). Making the repository private does not remove copies already made while it was
   public.
2. **D86: a protected `main`** based on `fe5145123b2715eb91491df187ce3c3b721a0278`, made the
   default branch; milestone branches merge through pull requests with required CI.
3. **Plan dependency:** on GitHub Free, branch protection and rulesets are not available for
   private repositories (the 2026-12-15 check below returned HTTP 403, "Upgrade to GitHub Pro or
   make this repository public"). D85 and D86 together therefore need GitHub Pro or an
   equivalent paid plan, which needs the owner's approval. Secret scanning and push protection
   for a private repository likewise need a paid product; the per-account push protection in
   personal settings (item 3 below) is the free alternative.

## Record of 2026-12-15 (kept for the record; superseded where the table above differs)

**Status on 2026-12-15:** none of the protections below could be verified as enabled. Nothing in
this repository claims they are.

## What was checked, and how

Checked through the GitHub REST API with the development session's access token:

| Setting | API call | Result |
|---|---|---|
| Visibility | `GET /repos/Tanzfinity/PIF-maker` | `private` |
| Default branch | same | `claude/trusting-newton-z6kose` (the only branch; there is no `main` yet) |
| Secret scanning and push protection | same, field `security_and_analysis` | `null`: not visible to this token, so the status is **unknown** |
| Branch protection | `GET /repos/…/branches/{branch}/protection` | HTTP 403: "Upgrade to GitHub Pro or make this repository public to enable this feature." |
| Repository rulesets | `GET /repos/…/rulesets` | HTTP 403 with the same message |

Branch protection and rulesets are therefore **not available** on the repository's current plan.
For private repositories, GitHub secret scanning and repository push protection are part of a paid
security product. Enabling any of them may need a paid plan, which requires the owner's approval
(D16). They cannot be turned on from the development session.

## What the owner needs to verify or decide

1. **Default branch.** Create `main` from the approved milestone, make it the default branch, and
   keep feature work on branches.
2. **Branch protection on `main`** (needs GitHub Pro, Team, or a public repository): require a pull
   request, require the `CI / quality` check to pass, block force-pushes and deletion.
3. **Secret scanning and push protection.** For private repositories this needs GitHub's paid
   secret protection. Alternatively, enable *push protection for yourself* in the personal account
   settings (Settings → Code security), which covers pushes made by that account.
4. **Dependabot alerts and security updates:** check under Settings → Code security.
5. **Actions permissions:** the workflow already sets `permissions: contents: read`. Keep the
   default workflow token read-only.

## Controls in place that do not depend on these settings

- `.gitignore` excludes `.env*` files except `.env.example`, which contains no values.
- `scripts/local-env.sh` writes only local demo keys and fresh random secrets, and refuses to run
  against a non-local stack.
- The service-role key, the jobs signing secret and the cron secret are server-only (no
  `NEXT_PUBLIC_` prefix). Configuration validation refuses live Stripe keys without explicit
  approval.
- CI uses only the local Supabase stack and a local ClamAV container. It holds no hosted
  credentials.
