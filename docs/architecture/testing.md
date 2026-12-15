# Testing approach

All tests run in the cloud development container or CI against a **local** Supabase stack
(`npx supabase start`). No test touches a hosted project; the database helpers refuse any
non-local connection string.

| Layer | Where | What it proves |
|---|---|---|
| Unit (`npm run test:unit`) | `tests/unit/` | Materiality rules v1 (normalisation, hashes, spelling rule, change items, declarations), pricing and tax records, the AI gate, config validation, job signing, customer error wording |
| Database (`npm run test:db`) | `tests/integration/db/` | RLS and organisation isolation for every organisation-scoped table, roles, anonymous denial, service-only functions, immutability (ledger, versions, documents, history, audit), credit allocation (monthly, annual 60/12), entitlements (invoice paid / failed / refunded), purchases, refunds, adjustments, reconciliation, the charging decision (identical, minor, revert, corrections, material), failures, retries, dead jobs, leases, concurrency |
| Generation switch (`generation-gate.test.ts`) | `tests/integration/db/` | Generation off by default: nothing created or charged; re-render and requeue refused; foreign or unscanned documents rejected |
| Auth policy (`auth-policy.test.ts`) | `tests/integration/db/` | The Auth API itself rejects passwords under 12 characters |
| Contract (`app-layer.test.ts`) | `tests/integration/db/` | The TypeScript job runner and materiality module against the real SQL functions through the Supabase API |
| End-to-end (`npm run test:e2e`) | `tests/e2e/` | Register → organisation created → dashboard → sign out → sign in; unauthenticated redirect; signed job routes; security headers |

Database tests impersonate roles the way PostgREST does: `set local role authenticated` with
`request.jwt.claims`, or `service_role`. Time-dependent tests (allowance periods) use
`app.clock_override`, writable only by the database owner; database test files therefore run
one at a time. Suites that exercise generation switch `app.feature_flags.pdf_generation` on for
their run and off afterwards. pgTAP is not used: a single runner covers SQL, the TypeScript contracts and real
concurrency (parallel connections).

Local setup:

```bash
npm ci
npx supabase start
./scripts/local-env.sh
npm run lint && npm run format && npm run typecheck && npm test && npm run build && npm run test:e2e
```

In containers with a preinstalled Chromium that differs from the project's Playwright version, set
`PW_CHROMIUM_PATH` to its executable. CI installs its own browser.
