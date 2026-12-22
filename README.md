# PIF Studio

AI-assisted cosmetics Product Information File (PIF) preparation and storage for Great Britain, Northern Ireland and the EU.

**Status (2026-12-22):** in development; not deployed and **not production-ready**. Milestones 1–5 are accepted, with later stages recorded in `CLAUDE.md` §20. Subscriptions and credits run in **Stripe test mode only**; there are no live payments. AI processing is disabled; only an in-process mock provider has run, on synthetic documents. Final PDF generation is switched off.

## Local development

Requires Node 22 and Docker. Everything runs against a local Supabase stack; no hosted services.

```bash
npm ci
npx supabase start          # applies supabase/migrations and supabase/seed.sql
./scripts/local-env.sh      # writes .env.local with local keys and random secrets (AI off)
# LOCAL_AI_MOCK=true ./scripts/local-env.sh   # AI on with the in-process mock provider (synthetic data only)
docker run -d --name pif-clamav -p 127.0.0.1:3310:3310 clamav/clamav:stable   # local scanner (dev/CI only)
docker run -d --name pif-stripe-mock -p 127.0.0.1:12111:12111 stripe/stripe-mock:latest   # Stripe API mock (tests)
npm run dev
```

Quality gate: `npm run lint && npm run format && npm run typecheck && npm test && npm run build && npm run test:e2e`.
See [`docs/architecture/testing.md`](docs/architecture/testing.md).

- Project instructions: [`CLAUDE.md`](CLAUDE.md)
- Architecture: [`docs/architecture/overview.md`](docs/architecture/overview.md)
- Credits, subscriptions and Stripe: [`docs/billing/credit-engine.md`](docs/billing/credit-engine.md); Stripe integration: [`docs/billing/stripe.md`](docs/billing/stripe.md)
- Database: [`docs/database/schema.md`](docs/database/schema.md)
- Security: [`docs/security/security-model.md`](docs/security/security-model.md)
- Regulatory model and risks: [`docs/compliance/regulatory-risks.md`](docs/compliance/regulatory-risks.md)
- Plan: [`docs/architecture/implementation-plan.md`](docs/architecture/implementation-plan.md)
- Testing: [`docs/architecture/testing.md`](docs/architecture/testing.md)
- Milestone 4 report: [`docs/reviews/milestone-4-report.md`](docs/reviews/milestone-4-report.md)
- Milestone 3 report: [`docs/reviews/milestone-3-report.md`](docs/reviews/milestone-3-report.md); AI architecture: [`docs/architecture/ai-core.md`](docs/architecture/ai-core.md); decision assessment: [`docs/reviews/milestone-3-decision-assessment.md`](docs/reviews/milestone-3-decision-assessment.md)
- Milestone 2 report: [`docs/reviews/milestone-2-report.md`](docs/reviews/milestone-2-report.md); D20 storage guard assessment: [`docs/reviews/d20-storage-trigger-assessment.md`](docs/reviews/d20-storage-trigger-assessment.md); repository protection (D19): [`docs/security/repository-protection.md`](docs/security/repository-protection.md)
- Milestone 1 technical review: [`docs/reviews/milestone-1-technical-review.md`](docs/reviews/milestone-1-technical-review.md)
- Approved decisions: [ADR 0002](docs/decisions/0002-approved-architecture-decisions.md), [ADR 0003](docs/decisions/0003-generation-charging-privacy-and-preservation.md), [ADR 0004](docs/decisions/0004-corrections-versus-material-changes.md)
- AI data processing: [`docs/security/ai-data-processing.md`](docs/security/ai-data-processing.md)
- Open decisions: [`docs/decisions/0001-open-decisions.md`](docs/decisions/0001-open-decisions.md)

PIF Studio organises documentation. It does not produce safety assessments or compliance certificates, and does not replace a Responsible Person or qualified safety assessor.
