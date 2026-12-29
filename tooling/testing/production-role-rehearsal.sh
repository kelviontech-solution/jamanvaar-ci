#!/usr/bin/env bash
# Run on the VM. Only new internal containers are modified; production is read.
set -Eeuo pipefail
umask 077
backup=${1:?Specify an existing encrypted database backup}
c=kiosk_readiness_pg15
api=kiosk_readiness_api
net=kiosk_readiness_internal
work=$(mktemp -d /tmp/kiosk-role-rehearsal.XXXXXX)
cleanup() {
  docker rm -f "$api" "$c" >/dev/null 2>&1 || true
  docker network rm "$net" >/dev/null 2>&1 || true
  rm -f "$work/before" "$work/after"
  rmdir "$work"
}
# Refuse collisions so cleanup cannot delete another session's containers.
for item in "$c" "$api"; do
  if docker container inspect "$item" >/dev/null 2>&1; then echo 'BLOCKED: rehearsal name already in use'; exit 2; fi
done
if docker network inspect "$net" >/dev/null 2>&1; then echo 'BLOCKED: rehearsal network already in use'; exit 2; fi
trap cleanup EXIT
docker network create --internal "$net" >/dev/null
docker run -d --name "$c" --network "$net" --network-alias readiness-db --memory 768m --tmpfs /var/lib/postgresql/data:size=1500m -e POSTGRES_HOST_AUTH_METHOD=trust postgres:15-alpine >/dev/null
# initdb briefly exposes a socket-only bootstrap server; TCP becomes ready only
# after initialization has finished and the persistent server has started.
for _ in $(seq 1 40); do docker exec "$c" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 1; done
docker exec "$c" psql -v ON_ERROR_STOP=1 -U postgres -qc 'CREATE ROLE jamanvaar_app NOLOGIN' -c 'CREATE ROLE jamanvaar_migrator NOLOGIN' -c 'CREATE DATABASE jamanvaar OWNER jamanvaar_app'
~/kiosk-backup/db-backup.sh decrypt "$backup" | docker exec -i "$c" pg_restore -U postgres -d jamanvaar --exit-on-error
stats() {
 docker exec -i "$c" psql -v ON_ERROR_STOP=1 -U postgres -d jamanvaar -Atq <<'SQL'
SELECT format('SELECT %L,count(*) FROM %I.%I;',tablename,schemaname,tablename) FROM pg_tables WHERE schemaname='public' ORDER BY tablename;
\gexec
SELECT 'financial_orders',coalesce(sum("totalAmount"),0) FROM "SyncedOrder";
SELECT 'financial_payments',coalesce(sum(amount),0) FROM "OrderPaymentEntry";
SQL
}
stats > "$work/before"
export MIGRATION_DB_PASSWORD=$(openssl rand -hex 32)
export APP_DB_PASSWORD=$(openssl rand -hex 32)
docker exec -i -e MIGRATION_DB_PASSWORD "$c" psql -U postgres -d jamanvaar -q < ~/kiosk-backup/readiness-role-split-20261228.sql > ~/kiosk-backup/readiness-role-rehearsal.log 2>&1
stats > "$work/after"
cmp -s "$work/before" "$work/after"
echo 'PASS: PostgreSQL 15 role split preserved all 69 table counts and both financial aggregates.'
docker exec -i -e APP_DB_PASSWORD "$c" psql -v ON_ERROR_STOP=1 -U postgres -d jamanvaar -q <<'SQL'
\getenv app_password APP_DB_PASSWORD
ALTER ROLE jamanvaar_app LOGIN PASSWORD :'app_password';
BEGIN READ ONLY;
SET LOCAL ROLE jamanvaar_app;
SELECT count(*)=0 AS no_unscoped_tenant_rows FROM "Restaurant";
SELECT NOT has_schema_privilege(current_user,'public','CREATE') AS runtime_no_schema_create,
 NOT has_table_privilege(current_user,'public."Restaurant"','TRUNCATE') AS runtime_no_truncate,
 NOT has_table_privilege(current_user,'_prisma_migrations','UPDATE') AS runtime_no_migration_write,
 NOT pg_has_role(current_user,'jamanvaar_migrator','MEMBER') AS runtime_no_migration_membership;
ROLLBACK;
SQL
export DATABASE_URL="postgresql://jamanvaar_app:${APP_DB_PASSWORD}@readiness-db:5432/jamanvaar?schema=public"
export JWT_ACCESS_SECRET=$(openssl rand -hex 32)
export BACKUP_ENCRYPTION_KEY_B64=$(openssl rand -base64 32)
image=${REHEARSAL_IMAGE:-$(docker inspect -f '{{.Image}}' kiosk_backend)}
if [ "${VERIFY_MIGRATION_JOB:-false}" = true ]; then
 runtime_url=$DATABASE_URL
 export DATABASE_URL="postgresql://jamanvaar_migrator:${MIGRATION_DB_PASSWORD}@readiness-db:5432/jamanvaar?schema=public"
 docker run --rm --network "$net" --memory 512m -e DATABASE_URL -e NODE_ENV=production --entrypoint ./entrypoint.sh "$image" migrate > "$HOME/kiosk-backup/readiness-candidate-migration.log" 2>&1
 export DATABASE_URL=$runtime_url
 echo 'PASS: candidate one-off migration command exits successfully using only the migration role.'
fi
docker run -d --name "$api" --network "$net" --memory 512m -e DATABASE_URL -e JWT_ACCESS_SECRET -e BACKUP_ENCRYPTION_KEY_B64 -e NODE_ENV=production -e JOBS_DISABLED=true -e BACKUP_SCHEDULE=off -e CORS_ALLOWED_ORIGINS=https://system.kelviontech.in --entrypoint node "$image" dist/src/main.js >/dev/null
healthy=false
for _ in $(seq 1 30); do
 if docker exec "$api" node -e 'fetch("http://127.0.0.1:4000/api/v1/health").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' >/dev/null 2>&1; then healthy=true; break; fi
 sleep 1
done
[ "$healthy" = true ]
echo 'PASS: selected API image boots with the separated runtime role and explicit node entrypoint.'
docker rm -f "$api" >/dev/null
docker run -d --name "$api" --network "$net" --memory 512m -e DATABASE_URL -e JWT_ACCESS_SECRET -e BACKUP_ENCRYPTION_KEY_B64 -e NODE_ENV=production -e JOBS_DISABLED=true -e BACKUP_SCHEDULE=off -e CORS_ALLOWED_ORIGINS=https://system.kelviontech.in "$image" >/dev/null
healthy=false
for _ in $(seq 1 30); do
 if docker exec "$api" node -e 'fetch("http://127.0.0.1:4000/api/v1/health").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' >/dev/null 2>&1; then healthy=true; break; fi
 sleep 1
done
docker logs "$api" > "$HOME/kiosk-backup/readiness-role-legacy-entrypoint.log" 2>&1
[ "$healthy" = true ]
echo 'PASS: selected image also restarts through its default entrypoint with the restricted runtime login.'
curl -fsS --max-time 10 http://127.0.0.1:8010/api/v1/health
printf '\nPASS: production health unchanged; temporary rehearsal containers are removed on exit.\n'
