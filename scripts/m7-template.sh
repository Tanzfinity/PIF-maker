#!/usr/bin/env bash
# Milestone 7, Stage 7.1 dry-run: creates the template database `m7_base`, an exact copy of the
# LOCAL Supabase database at migration 20261216003000 (before credit lots), for the migration tests
# in tests/migration (spec §10). Local stack only; synthetic data only; nothing hosted is touched.
#
#   1. reset the local database to 3000 without the seed: seed.sql describes the current catalogue
#      (Stage 7.3b, sellable), which does not exist at 3000; up to 3000 the seed only repeated the
#      products migration 1700 inserts, so the data is the same as before;
#   2. stop the services that hold connections to it, copy it with CREATE DATABASE ... TEMPLATE,
#      and start them again;
#   3. apply the remaining migrations (3100) to the local database again with the CLI.
#
# Usage: bash scripts/m7-template.sh
set -euo pipefail

ADMIN_URL="${M7_ADMIN_URL:-postgresql://supabase_admin:postgres@127.0.0.1:54322/postgres}"
case "$ADMIN_URL" in
  *@127.0.0.1:*|*@localhost:*) ;;
  *) echo "refusing: M7_ADMIN_URL must point at the local stack" >&2; exit 1 ;;
esac
BASE_VERSION=20261216003000
SERVICES=(supabase_auth_pif-studio supabase_rest_pif-studio supabase_storage_pif-studio)

npx supabase db reset --local --no-seed --version "$BASE_VERSION"

running=()
for c in "${SERVICES[@]}"; do
  if docker ps --format '{{.Names}}' | grep -qx "$c"; then running+=("$c"); docker stop "$c" >/dev/null; fi
done
restart() { for c in "${running[@]}"; do docker start "$c" >/dev/null; done; }
trap restart EXIT

psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -q <<SQL
select pg_terminate_backend(pid) from pg_stat_activity
 where datname in ('postgres', 'm7_base') and pid <> pg_backend_pid();
drop database if exists m7_base;
create database m7_base template postgres owner postgres;
SQL
restart
trap - EXIT

version=$(psql "${ADMIN_URL%/postgres}/m7_base" -Atc "select max(version) from supabase_migrations.schema_migrations")
if [ "$version" != "$BASE_VERSION" ]; then
  echo "m7_base is at $version, expected $BASE_VERSION" >&2
  exit 1
fi
echo "m7_base ready at $version"

# Wait for the restarted services, then bring the local database back to the latest migration.
for i in $(seq 1 60); do
  if npx supabase migration up --local >/dev/null 2>&1; then break; fi
  sleep 2
done
psql "$ADMIN_URL" -Atc "select 'local database at ' || max(version) from supabase_migrations.schema_migrations"
