#!/usr/bin/env bash
# Whole-database backups of the kiosk stack: logins, billing, payment history, everything the per-restaurant
# snapshots in Super Admin deliberately leave out. Reads the live database; never writes to it.
#
#   db-backup.sh hourly         encrypted dump without kiosk welcome videos, kept 48 hours
#   db-backup.sh daily          encrypted dump + configuration bundle, kept 30 days
#   db-backup.sh restore-test   restores the newest dump into a throwaway, network-less Postgres and checks it
#   db-backup.sh decrypt FILE   writes the decrypted file to stdout (for a real recovery)
#   db-backup.sh migrate-objects   copies existing restaurant snapshots from disk to the bucket (once, before switching)
#
# Dumps are encrypted with BACKUP_ENCRYPTION_KEY_B64 from .env. Keep a copy of that key somewhere other than this
# server: without it no backup can be opened. When BACKUP_S3_* is set, every file is also uploaded and read back.
# On failure the active Platform Owners are emailed (existing SMTP settings).
set -Eeuo pipefail
umask 077
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO=${KIOSK_DIR:-$HOME/kiosk}
OUT=${DB_BACKUP_DIR:-$HOME/backups/db}
DB=${DB_CONTAINER:-kiosk_db}
IMAGE=${BACKEND_IMAGE:-kiosk-backend:latest}
NET=${S3_NETWORK:-bridge}
OBJECTS=${OBJECTS_VOLUME:-kiosk_backend_backups}
MODE=${1:-}
MIN_TABLES=60
# Welcome videos (up to 40 MB each) live in the database and rarely change. 48 hourly copies of them would fill the disk.
HOURLY_SKIP='public."KioskWelcomeVideo"'
MIN_FREE_MB=${MIN_FREE_MB:-4096}
VARS="BACKUP_ENCRYPTION_KEY_B64 BACKUP_S3_ENDPOINT BACKUP_S3_REGION BACKUP_S3_BUCKET BACKUP_S3_ACCESS_KEY_ID BACKUP_S3_SECRET_ACCESS_KEY BACKUP_S3_FORCE_PATH_STYLE SMTP_HOST SMTP_PORT SMTP_SECURE SMTP_USER SMTP_PASSWORD SMTP_FROM_NAME SMTP_FROM_EMAIL"
mkdir -p "$OUT/hourly" "$OUT/daily"

log() { echo "$(date -u +%FT%TZ) [$MODE] $*" | tee -a "$OUT/backup.log" >&2; }
envval() { sed -n "s/^$1=//p" "$REPO/.env" | tail -1 | sed -e 's/\r$//' -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"; }
for v in $VARS; do [ -n "${!v:-}" ] || export "$v=$(envval "$v")"; done
export ALERT_TO=${ALERT_TO:-}

# helper <docker network> <command> [args]: names only on the command line, values stay in the environment.
helper() {
  local net=$1 v flags=(); shift
  for v in $VARS ALERT_TO; do flags+=(-e "$v"); done
  docker run --rm -i --network "$net" --memory 512m "${flags[@]}" ${EXTRA_MOUNT:+-v "$EXTRA_MOUNT"} \
    -v "$HERE/db-backup-helper.cjs:/repo/cloud/api/db-backup-helper.cjs:ro" --entrypoint node "$IMAGE" db-backup-helper.cjs "$@"
}
offsite() { [ -n "$BACKUP_S3_BUCKET" ] && [ -n "$BACKUP_S3_ACCESS_KEY_ID" ] && [ -n "$BACKUP_S3_SECRET_ACCESS_KEY" ]; }

on_error() {
  # Inside a pipeline or $(...) just fail; the main shell reports it once.
  [ "$BASH_SUBSHELL" -eq 0 ] || exit 1
  local line=$1; trap - ERR
  log "FAILED at line $line"
  [ -n "$ALERT_TO" ] || ALERT_TO=$(docker exec "$DB" psql -U postgres -d jamanvaar -AtqR, -c "select email from \"PlatformUser\" where role='PLATFORM_OWNER' and status='ACTIVE'" 2>/dev/null || true)
  local action='Review the backup job logs and confirm the latest verified off-site copy. Keep the previous good copy.'
  if [ "$MODE" = restore-test ]; then
    action='Recovery test failed. Keep all existing copies and investigate the test restore before relying on this backup.'
  fi
  printf 'JAMANVAAR / Infrastructure alert\n\nDatabase job failed: %s\nServer: %s\nTime: %s UTC\nStep: line %s\n\n%s\n\nThis alert covers the platform database. Restaurant sync and device backups have separate checks.\n' "$MODE" "$(hostname)" "$(date -u +%F' '%T)" "$line" "$action" \
    | helper "$NET" mail "JAMANVAAR: platform database $MODE failed - action required" 2>>"$OUT/backup.log" || log "could not send the alert email"
  exit 1
}

store() { # store <kind> <name>: encrypts stdin to disk, then uploads and reads back when a bucket is configured
  local kind=$1 file="$OUT/$1/$2"
  helper none encrypt > "$file.tmp"
  mv "$file.tmp" "$file"
  if offsite; then helper "$NET" put "database/$kind/$2" < "$file" 2>>"$OUT/backup.log"; fi
}
prune_local() { # keeps the newest file of each type however old it is
  local kind=$1 minutes=$2 pattern
  for pattern in 'db-*.dump.enc' 'config-*.tar.gz.enc'; do
    find "$OUT/$kind" -name "$pattern" -mmin "+$minutes" | sort | while read -r f; do
      [ "$f" = "$(ls -1 "$OUT/$kind"/$pattern | tail -1)" ] || rm -f -- "$f"
    done
  done
}
dump() {
  local kind=$1 hours=$2 name tables free skip=()
  free=$(df --output=avail -BM "$OUT" | tail -1 | tr -dc 0-9)
  [ "$free" -ge "$MIN_FREE_MB" ] || { log "only ${free} MB free on the disk, not writing another backup"; false; }
  [ "$kind" = hourly ] && skip=(--exclude-table-data="$HOURLY_SKIP")
  name="db-$(date -u +%Y%m%dT%H%M%SZ).dump.enc"
  docker exec "$DB" pg_dump -U postgres -d jamanvaar -Fc "${skip[@]}" | store "$kind" "$name"
  # pg_restore -l stops reading after the table of contents, so the rest is drained to keep the pipe intact.
  tables=$(helper none decrypt < "$OUT/$kind/$name" | docker exec -i "$DB" sh -c 'pg_restore -l; cat >/dev/null' | grep -c 'TABLE DATA')
  [ "$tables" -ge "$MIN_TABLES" ] || { log "only $tables tables in $name"; false; }
  prune_local "$kind" $((hours * 60))
  if offsite; then helper "$NET" prune "database/$kind/" "$hours" 2>>"$OUT/backup.log"; fi
  log "OK $kind/$name $(stat -c %s "$OUT/$kind/$name") bytes, $tables tables, off-site: $(offsite && echo yes || echo NO)"
}
restore_test() {
  local latest c=kiosk_restore_test t live restored started=$SECONDS
  latest=$(ls -1t "$OUT"/hourly/db-*.dump.enc "$OUT"/daily/db-*.dump.enc 2>/dev/null | head -1 || true)
  [ -n "$latest" ] || { log "no dump to test"; false; }
  docker rm -f "$c" >/dev/null 2>&1 || true
  trap 'docker rm -f kiosk_restore_test >/dev/null 2>&1 || true' EXIT
  docker run -d --name "$c" --network none --memory 768m --tmpfs /var/lib/postgresql/data:size=1500m -e POSTGRES_HOST_AUTH_METHOD=trust postgres:15-alpine >/dev/null
  for _ in $(seq 1 60); do docker exec "$c" psql -h 127.0.0.1 -U postgres -Atc 'select 1' >/dev/null 2>&1 && break; sleep 1; done
  docker exec "$c" psql -U postgres -qc 'CREATE ROLE jamanvaar_app NOLOGIN' -c 'CREATE DATABASE jamanvaar OWNER jamanvaar_app'
  helper none decrypt < "$latest" | docker exec -i "$c" pg_restore -U postgres -d jamanvaar --exit-on-error
  for t in Restaurant User SyncedOrder SyncedEntity PaymentTransaction OrderPaymentEntry Subscription Invoice Backup _prisma_migrations; do
    live=$(docker exec "$DB" psql -U postgres -d jamanvaar -Atc "select count(*) from \"$t\"")
    restored=$(docker exec "$c" psql -U postgres -d jamanvaar -Atc "select count(*) from \"$t\"")
    log "  $t live=$live restored=$restored"
    if [ "$live" -gt 0 ] && [ "$restored" -eq 0 ]; then log "$t came back empty"; false; fi
  done
  log "OK restore test of $(basename "$latest") in $((SECONDS - started))s"
}

trap 'on_error $LINENO' ERR
exec 9>"$OUT/.lock"
case "$MODE" in
  hourly) flock -w 300 9; dump hourly 48 ;;
  daily)
    flock -w 300 9; dump daily 720
    (cd "$REPO" && tar czf - .env nginx docker-compose.yml) | store daily "config-$(date -u +%Y%m%dT%H%M%SZ).tar.gz.enc" ;;
  restore-test) flock -w 300 9; restore_test ;;
  # No alert email here: this is a person recovering by hand, and a reader that stops early is not a failed backup.
  decrypt) trap - ERR; helper none decrypt < "$2" ;;
  migrate-objects) offsite || { echo "Set BACKUP_S3_* first" >&2; exit 2; }; EXTRA_MOUNT="$OBJECTS:/objects:ro" helper "$NET" migrate-objects /objects ;;
  *) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
