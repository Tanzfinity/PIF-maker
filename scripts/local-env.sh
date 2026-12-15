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
# AI stays off unless LOCAL_AI_MOCK=true: then the IN-PROCESS mock provider is used with synthetic
# test documents (development and CI only; nothing leaves the machine; refused on Vercel production).
AI_EXTERNAL_PROCESSING_ENABLED=${LOCAL_AI_MOCK:-false}
AI_PROVIDER=mock
TAX_MODE=off
# Per-address auth throttling is generous locally: every test request comes from 127.0.0.1.
RATE_LIMIT_AUTH_PER_IP=1000
# Local scanner for development and CI only (D4). Hosted environments keep MALWARE_SCANNER=none.
MALWARE_SCANNER=clamav
ENV
echo "wrote .env.local"
