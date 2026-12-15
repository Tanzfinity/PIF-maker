# PIF Studio: technical architecture

Status: **proposed, awaiting review** (2026-12-15). No application code exists yet.

## 1. Shape of the system

One Next.js 16 application on Vercel, backed by one Supabase project (Postgres, Auth, Storage).
There are no extra services in v1 apart from Stripe, OpenAI, Resend and Sentry. Long-running
work (AI extraction, PDF generation) runs as **database-queued jobs** executed by server
routes, so there is no extra queue vendor.

```
Browser ──► Next.js (Vercel)
             ├─ Server Components / Server Actions  (user-scoped Supabase client, RLS enforced)
             ├─ Route handlers  /api/stripe/webhook, /api/jobs/run, /api/cron/*
             └─ lib/* domain services  ──► Supabase Postgres (RLS + SECURITY DEFINER functions)
                                       ──► Supabase Storage (private buckets, signed URLs)
                                       ──► OpenAI (extraction only, no tools)
                                       ──► Stripe (Checkout, Billing, Customer Portal)
                                       ──► Resend (transactional email)
```

### Two Supabase clients, strictly separated

| Client | Key | Used for | Where |
|---|---|---|---|
| User client | publishable/anon key + user JWT | All customer reads/writes; RLS decides access | Server Components, Server Actions |
| Service client | service-role key | Webhooks, job workers, credit mutations, admin console | `lib/database/service.ts`, imported only from `server-only` modules |

The service client is in a module that begins with `import 'server-only'`. A lint rule bans
importing it from `app/(marketing)`, `app/(dashboard)` client components and `components/`.

## 2. Domain modules (`lib/`)

| Module | Responsibility | Notes |
|---|---|---|
| `lib/auth` | Session, `requireUser()`, `requireOrgRole(orgId, role)`, `requirePlatformAdmin()` (MFA/aal2) | Every Server Action starts with one of these |
| `lib/database` | Supabase clients, generated types, RPC wrappers | Types come from `supabase gen types` |
| `lib/credits` | Thin TypeScript wrappers around the SQL credit functions | **All credit logic lives in SQL**, so it is transactional |
| `lib/payments` | Pricing config, Checkout session creation, webhook dispatch, Stripe→DB sync | |
| `lib/regulatory` | Loads versioned regulatory profiles; deterministic rule evaluator | Pure functions, unit-tested |
| `lib/ai` | One file per engine (A–F); shared `callStructured()` with zod schema, cost metering, budget checks | |
| `lib/pdf` | HTML templates → Chromium PDF; merges attachments with `pdf-lib`; hashes output | |
| `lib/storage` | Path builders (`{org_id}/...`), upload intents, signed URLs, quarantine promotion | |
| `lib/validation` | zod schemas shared by forms, actions and AI outputs | |
| `lib/security` | Rate limiting, audit log writer, safe error mapping | |

## 3. Request patterns

- **Reads**: Server Components with the user client. RLS is the authorisation boundary.
- **Writes**: Server Actions validate with zod, call `requireOrgRole`, then write with the user
  client. Next.js Server Actions check the Origin header, which covers CSRF for actions. Route
  handlers that change state accept only POST and check the Origin themselves.
- **Money and credits**: never a direct table write. A Server Action or webhook calls a
  `SECURITY DEFINER` SQL function with the service client. The function re-checks membership
  and runs in one transaction.

## 4. Background jobs

`generation_jobs` (PDF) and `extraction_jobs` (AI) are Postgres-backed queues.

1. The action inserts a job row (`status = queued`) and, for PDFs, reserves a credit in the same RPC.
2. After the response is sent, Next.js `after()` calls the worker route `/api/jobs/run`,
   authenticated with an internal secret.
3. The worker claims jobs with `UPDATE … WHERE id = (SELECT … FOR UPDATE SKIP LOCKED LIMIT 1)`.
4. Vercel Cron calls the same route every minute. It picks up anything missed, retries with
   backoff (max 3 attempts), and releases reservations whose jobs died (`expires_at` passed).

**Risk:** Chromium on Vercel functions needs `playwright-core` with a serverless Chromium
build, enough memory (~2 GB) and a function timeout that covers large merged PDFs. If this is
unreliable in a spike, the fallback is one small container worker (Fly.io, Railway or Cloud
Run) that polls the same job table. The design doesn't change, only where the worker runs.
This is decided in the Milestone 5 spike, not now.

## 5. Document flow

```
upload intent (server) → signed upload URL → bucket `quarantine/{org}/{doc}`
  → scan job (malware + MIME sniff + size + page count)
  → clean: copy to `documents/{org}/{doc}`, pif_documents.status = 'available'
  → infected/invalid: status = 'rejected', file deleted, audit entry
  → classification + extraction job (optional, user-triggered, budget-checked)
  → document_extractions rows (status 'proposed') → user confirms/edits → 'confirmed'
  → confirmed values written into pif_sections / ingredients with provenance
```

Originals are never modified. A PIF PDF is generated from an immutable `pif_versions`
snapshot, then stored at `generated/{org}/{pif_record}/{version_no}.pdf` with its SHA-256 hash.

## 6. AI Core

- One entry point, `callStructured({ engine, schema, input, orgId })`. It (1) checks the org's
  AI budget, (2) checks a cache keyed by `sha256(file) + engine + prompt_version + model`,
  (3) calls OpenAI with Structured Outputs (JSON schema), (4) validates again with zod,
  (5) records tokens and cost in `ai_usage_events`.
- Model tiering: a small, cheap model for classification and extraction from text. A stronger
  model only when a document has no text layer (vision) or low confidence triggers one
  escalation. Model names live in configuration, not code.
- Text first: PDF text extraction runs locally (no AI cost). Vision runs only for scanned pages,
  capped per document.
- Prompt-injection posture: document content goes into a delimited data field. The model has
  **no tools and no actions**. Output is constrained to a schema with no free-text "instructions"
  field. Nothing the model returns is executed or used for authorisation. Every value needs a user
  to confirm it before it reaches a PIF. Each extracted field carries `source_document_id`,
  `page`, `quote`, `confidence`, `original_value`, `original_unit`.
- The Completeness Checker (E) is **deterministic code** over `regulatory_rules`. AI may only
  add plain-language explanations of rule results. It never decides pass or fail.
- The Drafting Assistant (D) may draft product descriptions and the manufacturing-method text
  from user-confirmed facts. Drafts are marked "AI draft — review required" until edited or
  accepted. It is barred from drafting CPSR Part B, safety conclusions or claims substantiation
  outcomes. A test suite asserts that.

## 7. Configuration

All configuration is env-based and validated at boot by a zod schema in `lib/config.ts`. The
build fails fast if a variable is missing.

- Pricing: `PRICE_*_AMOUNT_MINOR`, `STRIPE_PRICE_*` (plans and credit packs), currency `GBP`.
  `credit_products` rows are synced from this config by a seed script, so the DB keeps a
  historical catalogue for payments to reference.
- AI: model names per engine, per-plan monthly budgets, file size and page limits.
- Storage: per-org fair-use quota.

## 8. Project layout

As in CLAUDE.md §15, plus:

- `supabase/tests/` — pgTAP tests (RLS isolation, credit functions, concurrency harness).
- `tests/integration/` — Vitest against a local Supabase (`supabase start`), including a Stripe
  webhook replay suite built from recorded fixture events.
- `lib/config.ts` — single typed configuration entry point.

## 9. Environments

`local` (Supabase CLI and Stripe CLI forwarding), `preview` (Vercel preview with a Supabase
branch or staging project, Stripe test mode), `production` (needs explicit approval). Supabase
and OpenAI in an EU/UK region where available. See the open decisions.
