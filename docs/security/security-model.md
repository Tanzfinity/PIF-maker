# Security model

Status: **proposed, awaiting review** (2026-12-15).

## 1. Organisations and permissions

Every customer belongs to one or more **organisations**. All data, credits and subscriptions belong to an organisation. At signup, an organisation is created with the user as `owner`. The active organisation is chosen in the UI, stored in a cookie, and **re-verified on every request**. The cookie is a preference, not a credential.

| Capability | viewer | editor | admin | owner |
|---|:-:|:-:|:-:|:-:|
| Read products, PIFs, documents, balances | ✓ | ✓ | ✓ | ✓ |
| Edit products, wizard, uploads, run AI extraction | | ✓ | ✓ | ✓ |
| Generate PIF (spends a credit) | | ✓ | ✓ | ✓ |
| Buy credits, manage subscription, business profile | | | ✓ | ✓ |
| Manage members | | | ✓ | ✓ (only an owner can add or remove owners) |
| Delete organisation, export all data | | | | ✓ |

**Platform administrators** are a separate axis (`platform_admins` table). The admin console:

- lives under `app/(admin)/` and is gated by `requirePlatformAdmin()`, which checks the table
  through the service client **and** requires an MFA session (`aal2`);
- uses the service client for reads, because admins need cross-org visibility, but every admin
  read of customer documents writes an `audit_logs` entry;
- can adjust credits only through `admin_adjust_credits(…, reason)`, which writes both the ledger
  and the audit log.

## 2. Defence layers

1. **RLS** on every customer table (`app.has_org_role`). This is the primary IDOR defence: a
   guessed UUID returns nothing.
2. **Server Actions** re-check the role with `requireOrgRole` for clear errors and for anything
   done with the service client.
3. **SQL functions** for money and credits re-check membership internally, so a bug in TypeScript
   cannot spend another org's credits.
4. **Storage policies** on `storage.objects`: the first path segment must be an `organisation_id`
   the user belongs to. Buckets are private. Downloads use **signed URLs valid for 60 s**,
   generated server-side after an RLS-checked lookup of the `pif_documents` row.

## 3. Threats and controls

| Threat | Control |
|---|---|
| Cross-tenant access (IDOR) | RLS, org checks in functions, storage path policy. pgTAP isolation tests for **every** table. |
| Credit double-spend and replay | Per-org row lock, idempotency keys, unique partial indexes, concurrency tests |
| Forged payment or credits from the client | Credits come only from verified webhooks plus fetch-on-event. Price and credits derived server-side from the price ID. Amount checked. |
| Webhook spoofing or replay | Signature verification on the raw body, Stripe's timestamp tolerance, `stripe_events` dedupe |
| Service-role key leak | `server-only` module, lint ban, never in `NEXT_PUBLIC_*`, Vercel env scoped per environment, key rotation runbook |
| Malicious uploads | Signed upload URL into a **quarantine** bucket. Size cap (25 MB proposed), MIME sniffing (magic bytes, not the extension), allow-list (PDF, PNG, JPEG, DOCX, XLSX, CSV), malware scan before promotion, PDFs parsed in a sandboxed worker, page cap. Files are never rendered inline as HTML, and downloads use `Content-Disposition: attachment`. |
| Prompt injection in documents | Model has no tools. Document text is passed as data. Schema-constrained output. Results are proposals that need human confirmation. AI output never authorises anything. Output is escaped when rendered. Red-team fixtures in tests. |
| XSS | React escaping. No `dangerouslySetInnerHTML` except sanitised markdown from our own regulatory guidance. Strict CSP with nonces. PDF templates escape all user values, and Chromium runs with JS disabled and network blocked during rendering. |
| SSRF via PDF rendering | The renderer loads only inline HTML plus local assets. All network requests are intercepted and blocked. |
| CSRF | Server Actions' Origin check. Route handlers verify Origin and use POST only. SameSite=Lax auth cookies. |
| SQL injection | Supabase query builder and parameterised RPCs only. No string-built SQL. Functions use `search_path = ''`. |
| Brute force and abuse | Supabase Auth rate limits, CAPTCHA on signup (Turnstile or hCaptcha, decision pending), app rate limits on AI, upload and checkout actions. Free-tier AI budget. |
| Account takeover | Email confirmation, optional TOTP MFA for customers, mandatory MFA for platform admins, leaked-password protection on |
| Information leakage | Errors map to generic messages and a correlation ID. Details go to Sentry with PII scrubbing and no document contents in breadcrumbs. |
| Data loss | Supabase PITR (paid plan) plus a weekly logical dump to separate storage. Storage objects are versioned by never overwriting. Restore drill before launch. |

## 4. Rate limiting

There is no Redis in the stack. Proposal: a Postgres `rate_limit_buckets` table with an atomic
`consume_rate_limit(key, limit, window)` function, used only on expensive endpoints (AI, upload
intents, checkout creation, invitations). Vercel Firewall rules cover IP-level abuse. If traffic
grows, swap in Upstash behind the same `lib/security/rateLimit.ts` interface.

## 5. Privacy and GDPR

- Controller/processor split: PIF Studio is the **controller** for account data and a
  **processor** for customers' document contents. This needs a DPA in the Terms.
- Sub-processors: Supabase, Vercel, Stripe, OpenAI, Resend, Sentry and the malware-scan vendor.
  All must be listed, with transfer mechanisms (UK IDTA / EU SCCs) for any US processing.
- Formulations are **trade secrets**. Use an OpenAI organisation with API data not used for
  training (the API default), consider zero-data-retention or EU data residency eligibility, and
  disclose clearly before the first AI use.
- Data subject requests: self-serve export (zip) and deletion request flow (see the schema doc §9).
- Cookies: strictly necessary cookies only by default. Analytics only after consent.

## 6. Secrets

`.env.example` lists names only. Production secrets live in Vercel env vars per environment.
Rotation runbook for Stripe webhook secret, Stripe secret key, OpenAI key and Supabase keys.
Secret scanning is enabled on the GitHub repository.
