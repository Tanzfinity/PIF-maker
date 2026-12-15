# Repository protection settings (D19)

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
