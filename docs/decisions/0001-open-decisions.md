# 0001 — Decisions needed from the product owner

Status: **open** (2026-12-15). Each item has a recommendation. Milestone 1 can start once items
1–4 are answered. The rest are needed by the milestone shown.

| # | Question | Recommendation | Needed by |
|---|---|---|---|
| 1 | Can a free (never-subscribed) account buy credit packs and generate PIFs without subscribing? | **Yes.** It lowers the barrier, and the brief says purchased credits work after cancellation anyway. | M1 (entitlement rule) |
| 2 | Multi-user organisations in v1, or one user per business? | Build the org and role model now (cheap, hard to retrofit). Ship the **invite UI later**. | M1 |
| 3 | Hosting region | Supabase **London (eu-west-2)** or Frankfurt. Vercel functions pinned to `lhr1`/`fra1`. | M1 |
| 4 | Are prices VAT-inclusive? Is VAT collected via Stripe Tax? | VAT-inclusive consumer prices, Stripe Tax on. Accountant to confirm OSS. | M1 (stored fields) / M4 |
| 5 | Can an **incomplete** PIF be generated (watermarked) and does it cost a credit? | Allow it, watermarked, **free preview** (low-res, watermarked, not stored as a version). A credit only for the final, stored PIF. | M5 |
| 6 | Fair-use limits: AI documents per month (free / subscriber), storage quota | Free: 5 AI document runs a month, 250 MB. Subscriber: 100 runs a month, 2 GB. Configurable. | M2/M3 |
| 7 | Malware scanning vendor | A managed scanning API, or ClamAV in the same worker container if M5 chooses one | M2 |
| 8 | Purchased credit dormancy and expiry policy wording | No expiry while the account exists. Unused credits refundable within 14 days if unused. Lawyer to confirm. | M4 |
| 9 | Refund policy for partially used packs | Pro-rata refund of unused credits only | M4 |
| 10 | Plan switching | Only at renewal (no proration) in v1 | M4 |
| 11 | Background worker location | Decided by the M5 spike (Vercel vs small container) | M5 |
| 12 | Regulatory reviewer: who, and when | Engage before M6. Profiles stay `draft` until then. | M6 |
| 13 | CAPTCHA provider | Cloudflare Turnstile | M1/M7 |

## Deviations from the brief, for approval

1. **Added tables:** `responsible_persons`, `organisation_invitations`, `platform_admins`,
   `stripe_events`, `extraction_jobs`, `ai_usage_events`, `rate_limit_buckets`.
2. **Added ledger type** `subscription_expiry`, so balances can be rebuilt from the ledger.
3. **Credit SQL core moved into Milestone 1** (DB layer only). Stripe and UI stay in Milestone 4.
4. **Unified allowance calendar** for monthly and annual plans (anchor + k months), with lazy
   allocation and a cron backstop instead of relying on Stripe events alone.
