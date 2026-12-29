# Background work on a protected staging deployment

29 December 2026. **Nothing hosted was created, changed or deployed.** The code was tested locally with a stand-in for Vercel's protection. The real Vercel protection
has **not** been tested.

## 1. Two separate limits

| | Limit | Solved here? |
|---|---|---|
| A | Vercel's deployment protection blocks the application's **own** background request | Code ready; needs the hosted steps in section 5 |
| B | Vercel runs scheduled jobs (`vercel.json`) **only on production deployments**, so a preview never calls `/api/cron/tick` | **No.** The bypass header does not change this. See section 4 |

## 2. Which paths are affected

| Path | Who calls it | On a protected preview |
|---|---|---|
| `POST /api/jobs/run` | The server itself, `dispatchWorker()`: after an upload, a data export, a PIF export and a generation request, and for retries | Was blocked (A). With the change it passes, then its signature is checked as before |
| `GET /api/cron/tick` | Vercel's scheduler, with `CRON_SECRET` | Never called (B) |
| `POST /api/stripe/webhook` | Stripe | Stays blocked. Staging has no Stripe key |
| `POST /api/csp-report` and all pages | The browser of a signed-in reviewer | Unchanged |

## 3. What the code does

`lib/jobs/protection-bypass.ts` adds the header `x-vercel-protection-bypass` to the request of `dispatchWorker()` only when **all** of these hold:

- `VERCEL_ENV` is `preview`: never in production, never locally;
- the address in `APP_URL` is one of this deployment's own addresses (`VERCEL_URL` or `VERCEL_BRANCH_URL`), over HTTPS;
- Vercel has provided `VERCEL_AUTOMATION_BYPASS_SECRET`.

Otherwise the request is exactly as before. Further rules:

- A request with the header never follows a redirect, so the secret cannot travel to another address.
- The secret is read on the server only, is never logged, and is never put in an address or a cookie.
- Callers cannot pass a destination.
- The routes still check their own secrets. The bypass header alone starts nothing (401).
- Quarantine, scanner rules, organisation isolation and `noindex` are untouched.

## 4. What still does not happen on a preview (limit B)

New work starts at once, and a retry that is due soon starts from the running request. Without the scheduled call, these wait:

- retries that are due later, and work whose server stopped half-way;
- return of expired credit reservations;
- the daily billing check, the plan-change check and the daily file check;
- the queue health report.

Uploaded files stay in quarantine either way, because no hosted scanner exists.

**Options, each needs a separate owner decision**

| Option | Note |
|---|---|
| 1. Call the route by hand during a review session (section 5, step 6) | No cost, no new service. **Recommended for a first review** |
| 2. A scheduled GitHub Actions job that makes the same call | Stores both secrets in GitHub |
| 3. A scheduled job inside the staging database | Stores both secrets in the database |
| 4. A protected **production** deployment of a separate staging project | The schedule then runs. This code sends no bypass header there, and how the plan protects it must be checked first |

## 5. Later steps in Vercel (not done)

1. Create the separate staging project with deployment protection on, before the first deployment.
2. In the project's deployment protection settings, create a secret under "Protection Bypass for Automation". Vercel then provides it as `VERCEL_AUTOMATION_BYPASS_SECRET`.
3. Check that the project exposes Vercel's system variables, so that `VERCEL_ENV`, `VERCEL_URL` and `VERCEL_BRANCH_URL` exist at run time.
4. Set `APP_URL` to the fixed **branch** address of the preview. A custom domain is not recognised by this code.
5. Deploy again after creating or replacing the secret: a running deployment keeps the old one.
6. Check, with invented data:
   - an ordinary request without signing in is still stopped by Vercel, on pages and on `/api/jobs/run`;
   - after requesting a data export, the log shows `POST /api/jobs/run` with status 202, and the export finishes;
   - `/api/jobs/run` with the bypass header but no signature answers 401;
   - this call, made on a private computer, answers 200:

```bash
curl -sS -o /dev/null -w '%{http_code}\n' -H "x-vercel-protection-bypass: $BYPASS" -H "authorization: Bearer $CRON_SECRET" "$APP_URL/api/cron/tick"
```

**To withdraw:** delete the secret in Vercel and deploy again. The application then behaves as before this change.

Sources (Vercel documentation, read through its search on 29 December 2026): `deployment-protection/methods-to-bypass-deployment-protection/protection-bypass-automation`,
`deployment-protection/automated-agent-access`, `schedules/cron-jobs/quickstart`. Steps 2, 3 and 5 rest partly on general knowledge of Vercel and must be checked when they are done.
