# Background work on a protected staging deployment

29 December 2026. **Nothing hosted was created, changed or deployed.** The code was tested locally with a stand-in for Vercel's protection. The real Vercel protection
has **not** been tested.

## 1. Two separate limits

| | Limit | Solved here? |
|---|---|---|
| A | Vercel's deployment protection blocks the application's **own** background request | Code ready; needs the hosted steps in section 5 |
| B | Vercel runs scheduled jobs (`vercel.json`) **only on production deployments**, so a preview never calls `/api/cron/tick` | Yes on London staging, since 2 January 2027: a timer in the staging database calls it. See section 6 |

## 2. Which paths are affected

| Path | Who calls it | On a protected preview |
|---|---|---|
| `POST /api/jobs/run` | The server itself, `dispatchWorker()`: after an upload, a data export, a PIF export and a generation request, and for retries | Was blocked (A). With the change it passes, then its signature is checked as before |
| `GET /api/cron/tick` | Vercel's scheduler, with `CRON_SECRET` | Not called by Vercel (B); called by the staging timer (section 6) |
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

## 4. What does not happen on a preview without a timer (limit B)

*State of 29 December 2026. On 2 January 2027 the owner approved option 3 for London staging (section 6), and uploads are now scanned (`docs/security/security-model.md` §9).*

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

## 6. The timer on London staging (2 January 2027)

Owner approval: "Yes go ahead", for a free timer in the London test database. **Staging only.** It is not a migration and is not part of the product's schema: it was added by hand in its own schema, `staging_ops`, with the extensions `pg_cron` and `pg_net`.

- Every minute the database checks for due work. It calls `/api/cron/tick` only when a job is due or a worker stopped half-way, and otherwise every 15 minutes for upkeep. This keeps the use of Vercel's free allowance low.
- The address, `CRON_SECRET` and the bypass secret are in Supabase Vault, not in this repository. `anon` and `authenticated` cannot read them; no application role can run the function or see the schedule.
- While a call waits to be sent, `pg_net` keeps its headers in `net.http_request_queue`. That schema is not in the API, and the two public roles cannot log in to the database.
- Each call handles about one scan, so a backlog clears at about one file a minute.

```sql
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
create schema if not exists staging_ops;
revoke all on schema staging_ops from public;
create or replace function staging_ops.call_tick() returns bigint
language plpgsql set search_path = '' as $fn$
declare v_url text; v_cron text; v_bypass text;
begin
  if extract(minute from now())::int % 15 <> 0
     and not exists (select 1 from public.jobs where status in ('queued', 'retry_scheduled') and run_after <= now())
     and not exists (select 1 from public.jobs where status = 'running' and locked_until < now()) then
    return null;
  end if;
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'staging_tick_url';
  select decrypted_secret into v_cron from vault.decrypted_secrets where name = 'staging_tick_cron_secret';
  select decrypted_secret into v_bypass from vault.decrypted_secrets where name = 'staging_tick_bypass';
  if v_url is null or v_cron is null or v_bypass is null then
    raise exception 'STAGING_TICK_NOT_CONFIGURED';
  end if;
  return net.http_get(
    url := v_url,
    headers := jsonb_build_object('authorization', 'Bearer ' || v_cron, 'x-vercel-protection-bypass', v_bypass),
    timeout_milliseconds := 60000);
end $fn$;
revoke all on function staging_ops.call_tick() from public, anon, authenticated, service_role;
-- The three Vault secrets are created by hand with vault.create_secret(value, name).
select cron.schedule('staging-tick', '* * * * *', 'select staging_ops.call_tick()');
select cron.schedule('staging-tick-history', '17 3 * * *',
  $$delete from cron.job_run_details where end_time < now() - interval '2 days'$$);
```

**To see the last calls:** `select created, status_code, error_msg from net._http_response order by created desc limit 10;`

**To stop:** `select cron.unschedule('staging-tick');`

**After changing `CRON_SECRET` or the bypass secret in Vercel:** deploy again and update the Vault copy at the same time, or the calls are refused with 401 or a redirect.
