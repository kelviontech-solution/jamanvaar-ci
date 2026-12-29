#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
source=${1:?}; backup=${2:?}
[[ ( "$source" == "$HOME"/kiosk-owner-login-* || "$source" == "$HOME"/kiosk-integrated-* ) && "$backup" == "$HOME"/backups/owner-login-*/*/db-*.dump.enc ]] || exit 2
work="$source/rehearsal";mkdir -p "$work"
c=owner_login_pg15;api=owner_login_pilot;net=owner_login_isolated
for x in "$c" "$api";do ! docker container inspect "$x" >/dev/null 2>&1 || exit 2;done
! docker network inspect "$net" >/dev/null 2>&1 || exit 2
cleanup(){ docker rm -f "$api" "$c" >/dev/null 2>&1 || true;docker network rm "$net" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker network create --internal "$net" >/dev/null
docker run -d --name "$c" --network "$net" --network-alias owner-login-db --memory 768m --tmpfs /var/lib/postgresql/data:size=1500m -e POSTGRES_HOST_AUTH_METHOD=trust postgres:15-alpine >/dev/null
for _ in $(seq 1 45);do docker exec "$c" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1&&break;sleep 1;done
docker exec "$c" psql -v ON_ERROR_STOP=1 -U postgres -qc 'CREATE ROLE jamanvaar_app NOLOGIN' -c 'CREATE ROLE jamanvaar_migrator NOLOGIN' -c 'CREATE DATABASE jamanvaar OWNER jamanvaar_migrator' > "$work/bootstrap.log" 2>&1
bash "$HOME/kiosk-backup/db-backup.sh" decrypt "$backup" | docker exec -i "$c" pg_restore -U postgres -d jamanvaar --exit-on-error > "$work/restore.log" 2>&1
cat > "$work/preservation.sql" <<'SQL'
BEGIN READ ONLY;
SELECT format('SELECT %L,count(*) FROM %I.%I;',tablename,schemaname,tablename) FROM pg_tables WHERE schemaname='public' AND tablename<>'_prisma_migrations' ORDER BY tablename
\gexec
SELECT 'devices',md5(coalesce(jsonb_agg(jsonb_build_array(id,"restaurantId","branchId",type,"publicKey","deviceTokenHash","activatedAt") ORDER BY id)::text,'[]')) FROM "Device";
SELECT 'users',md5(coalesce(jsonb_agg(jsonb_build_array(id,"restaurantId","passwordHash") ORDER BY id)::text,'[]')) FROM "User";
SELECT 'keys',md5(coalesce(jsonb_agg(jsonb_build_array(id,code,status,"redeemedByDeviceId") ORDER BY id)::text,'[]')) FROM "ActivationKey";
SELECT 'orders',coalesce(sum("totalAmount"),0) FROM "SyncedOrder";
SELECT 'payments',coalesce(sum(amount),0) FROM "OrderPaymentEntry";
COMMIT;
SQL
stats(){ docker exec -i "$c" psql -v ON_ERROR_STOP=1 -U postgres -d jamanvaar -Atq < "$work/preservation.sql"; }
stats > "$work/before"
export MIGRATION_DB_PASSWORD=$(openssl rand -hex 32) APP_DB_PASSWORD=$(openssl rand -hex 32)
docker exec -i -e MIGRATION_DB_PASSWORD "$c" psql -U postgres -d jamanvaar -q < "$source/tooling/deployment/split-database-roles.sql" > "$work/role-split.log" 2>&1
docker exec -i -e APP_DB_PASSWORD "$c" psql -v ON_ERROR_STOP=1 -U postgres -d jamanvaar -q > "$work/app-role.log" 2>&1 <<'SQL'
\getenv app_password APP_DB_PASSWORD
ALTER ROLE jamanvaar_app LOGIN PASSWORD :'app_password';
SQL
if [ -f "$source/build-results/images.json" ];then
 image=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["images"]["backend"]["id"])' "$source/build-results/images.json")
elif [ -n "${REHEARSAL_IMAGE:-}" ];then image=$REHEARSAL_IMAGE
else image=$(docker image inspect -f '{{.Id}}' "kiosk-owner-login-$(basename "$source" | sed 's/kiosk-owner-login-//' | tr '[:upper:]' '[:lower:]')-backend:latest");fi
export DATABASE_URL="postgresql://jamanvaar_migrator:${MIGRATION_DB_PASSWORD}@owner-login-db:5432/jamanvaar?schema=public"
docker run --rm --network "$net" --memory 512m -e DATABASE_URL -e NODE_ENV=production "$image" migrate > "$work/migrate.log" 2>&1
stats > "$work/after";cmp -s "$work/before" "$work/after"
echo 'PASS: PostgreSQL 15 migration preserves every existing table count, credential, registration, key and financial aggregate'
export DATABASE_URL="postgresql://jamanvaar_app:${APP_DB_PASSWORD}@owner-login-db:5432/jamanvaar?schema=public"
export JWT_ACCESS_SECRET=$(openssl rand -hex 32) BACKUP_ENCRYPTION_KEY_B64=$(openssl rand -base64 32)
docker run --rm --name "$api" --network "$net" --memory 512m -e DATABASE_URL -e JWT_ACCESS_SECRET -e BACKUP_ENCRYPTION_KEY_B64 -e NODE_ENV=production -e JOBS_DISABLED=true -e BACKUP_SCHEDULE=off -e CORS_ALLOWED_ORIGINS=https://system.kelviontech.in -v "$HOME/kiosk-backup/owner-login-image-pilot.cjs:/repo/cloud/api/owner-login-image-pilot.cjs:ro" --entrypoint node "$image" owner-login-image-pilot.cjs > "$work/image-pilot.jsonl" 2>&1
tail -1 "$work/image-pilot.jsonl"
docker run -d --name "$api" --network "$net" --memory 512m -e DATABASE_URL -e JWT_ACCESS_SECRET -e BACKUP_ENCRYPTION_KEY_B64 -e NODE_ENV=production -e JOBS_DISABLED=true -e BACKUP_SCHEDULE=off -e CORS_ALLOWED_ORIGINS=https://system.kelviontech.in "$image" > /dev/null
healthy=false
for _ in $(seq 1 30);do if docker exec "$api" node -e 'fetch("http://127.0.0.1:4000/api/v1/health").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' >/dev/null 2>&1;then healthy=true;break;fi;sleep 1;done
[ "$healthy" = true ]
printf '{"status":"PASS","engine":"PostgreSQL 15","preservation":"PASS","productionEntrypoint":"PASS"}\n' > "$work/result.json"
echo 'PASS: default production entrypoint boots with DML-only runtime credentials; no migration secret passed'
