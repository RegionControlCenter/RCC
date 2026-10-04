#!/usr/bin/env bash
set -euo pipefail

repo_root=$(cd "$(dirname "$0")/../.." && pwd)
kubectl="$repo_root/deploy/rcc/kubectl-cc1"

if ! "$kubectl" get namespace sigmadrive >/dev/null 2>&1; then
  "$kubectl" create namespace sigmadrive >/dev/null
fi

if "$kubectl" -n sigmadrive get secret sigmadrive-db >/dev/null 2>&1; then
  password=$("$kubectl" -n sigmadrive get secret sigmadrive-db -o json | jq -r '.data.password' | base64 -d)
else
  password=$(openssl rand -hex 32)
  printf %s "$password" | "$kubectl" -n sigmadrive create secret generic sigmadrive-db --from-file=password=/dev/stdin >/dev/null
fi

"$kubectl" -n directus exec -i deploy/directus-postgres -- psql -v ON_ERROR_STOP=1 -q -U directus -d directus <<SQL
SELECT 'CREATE ROLE sigmadrive_public LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sigmadrive_public') \gexec
ALTER ROLE sigmadrive_public PASSWORD '$password';
ALTER ROLE sigmadrive_public SET default_transaction_read_only = on;
CREATE OR REPLACE VIEW public.sd_public_pages WITH (security_barrier = true) AS
  SELECT slug, title, subtitle, body FROM public.sd_pages WHERE status = 'published';
CREATE OR REPLACE VIEW public.sd_public_features WITH (security_barrier = true) AS
  SELECT title, description, sort FROM public.sd_features WHERE status = 'published';
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM sigmadrive_public;
GRANT CONNECT ON DATABASE directus TO sigmadrive_public;
GRANT USAGE ON SCHEMA public TO sigmadrive_public;
GRANT SELECT ON public.sd_public_pages, public.sd_public_features TO sigmadrive_public;
SQL

unset password
"$kubectl" -n directus exec deploy/directus-postgres -- psql -U directus -d directus -Atc "SELECT has_table_privilege('sigmadrive_public', 'sd_pages', 'SELECT'), has_table_privilege('sigmadrive_public', 'sd_public_pages', 'SELECT');"
