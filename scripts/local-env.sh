#!/usr/bin/env bash
# Writes .env.local for the LOCAL Supabase stack (git-ignored). Uses the stack's local demo keys
# and fresh random secrets. Never use this for a hosted environment.
set -euo pipefail
eval "$(SUPABASE_TELEMETRY_DISABLED=1 npx supabase status -o env 2>/dev/null | grep -E '^(API_URL|ANON_KEY|SERVICE_ROLE_KEY)=')"
case "$API_URL" in http://127.0.0.1:*|http://localhost:*) ;; *) echo "refusing: not a local stack" >&2; exit 1;; esac
cat > .env.local <<ENV
NEXT_PUBLIC_SUPABASE_URL=$API_URL
NEXT_PUBLIC_SUPABASE_ANON_KEY=$ANON_KEY
SUPABASE_SERVICE_ROLE_KEY=$SERVICE_ROLE_KEY
APP_URL=http://localhost:3000
JOBS_SIGNING_SECRET=$(openssl rand -hex 32)
CRON_SECRET=$(openssl rand -hex 32)
# AI is prohibited in every environment (ADR 0003, Amendment 1 to §3); lib/config.ts rejects "true" on first use.
AI_EXTERNAL_PROCESSING_ENABLED=false
TAX_MODE=off
# Per-address auth throttling is generous locally: every test request comes from 127.0.0.1.
RATE_LIMIT_AUTH_PER_IP=1000
# Local scanner for development and CI only (D4). Hosted environments keep MALWARE_SCANNER=none.
MALWARE_SCANNER=clamav
ENV
# Uploads are switched off in every new database (D87). On for local development and tests only.
docker exec supabase_db_pif-studio psql -qU postgres -v ON_ERROR_STOP=1 \
  -c "update app.feature_flags set enabled = true where key = 'uploads'"
echo "wrote .env.local; uploads are on in the local database (run again after a database reset)"
