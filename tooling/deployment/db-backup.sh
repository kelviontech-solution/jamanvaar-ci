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
OFFSITE_CONFIG_FILE=${OFFSITE_CONFIG_FILE:-$HOME/.config/jamanvaar/offsite.env}
MODE=${1:-}
MIN_TABLES=60
# Welcome videos (up to 40 MB each) live in the database and rarely change. 48 hourly copies of them would fill the disk.
HOURLY_SKIP='public."KioskWelcomeVideo"'
MIN_FREE_MB=${MIN_FREE_MB:-4096}
VARS="BACKUP_ENCRYPTION_KEY_B64 BACKUP_S3_ENDPOINT BACKUP_S3_REGION BACKUP_S3_BUCKET BACKUP_S3_ACCESS_KEY_ID BACKUP_S3_SECRET_ACCESS_KEY BACKUP_S3_FORCE_PATH_STYLE AWS_REQUEST_CHECKSUM_CALCULATION SMTP_HOST SMTP_PORT SMTP_SECURE SMTP_USER SMTP_PASSWORD SMTP_FROM_NAME SMTP_FROM_EMAIL"
mkdir -p "$OUT/hourly" "$OUT/daily"

log() { echo "$(date -u +%FT%TZ) [$MODE] $*" | tee -a "$OUT/backup.log" >&2; }
envval() { sed -n "s/^$1=//p" "${2:-$REPO/.env}" | tail -1 | sed -e 's/\r$//' -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"; }
for v in $VARS; do
  if [ -z "${!v:-}" ]; then
    value=$(envval "$v")
    # Independent storage credentials live outside the checkout. Never read an
    # encryption key from that file: all existing recovery keys remain in place.
    case "$v" in
      BACKUP_S3_*|AWS_REQUEST_CHECKSUM_CALCULATION)
        if [ -f "$OFFSITE_CONFIG_FILE" ]; then
          external=$(envval "$v" "$OFFSITE_CONFIG_FILE")
          [ -z "$external" ] || value=$external
        fi ;;
    esac
    export "$v=$value"
  fi
done
export ALERT_TO=${ALERT_TO:-}

# helper <docker network> <command> [args]: names only on the command line, values stay in the environment.
helper() {
  local net=$1 v flags=() input=(); shift
  for v in $VARS ALERT_TO; do flags+=(-e "$v"); done
  # A no-input command must not drain a caller's SSH script from stdin.
  case "$1" in encrypt|decrypt|put|mail|verify-catalog) input=(-i) ;; esac
  docker run --rm "${input[@]}" --network "$net" --memory 512m "${flags[@]}" ${EXTRA_MOUNT:+-v "$EXTRA_MOUNT"} \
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
  if offsite; then
    helper "$NET" put "database/$kind/$2" < "$file" 2>>"$OUT/backup.log"
    # Stable last-good copies sit outside expiring prefixes. This lets provider
    # lifecycle expire dated objects without losing the final recovery point.
    case "$2" in
      db-*.dump.enc) helper "$NET" put "database/latest/$kind/db.dump.enc" < "$file" 2>>"$OUT/backup.log" ;;
      config-*.tar.gz.enc) helper "$NET" put "database/latest/$kind/config.tar.gz.enc" < "$file" 2>>"$OUT/backup.log" ;;
    esac
  fi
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
  if offsite; then
    helper "$NET" prune "database/$kind/" "$hours" 2>>"$OUT/backup.log"
    # Protect new local API snapshots while the application's direct R2 cutover
    # is pending, and retain a checked mirror afterward. This deletes nothing.
    EXTRA_MOUNT="$OBJECTS:/objects:ro" helper "$NET" migrate-objects /objects >>"$OUT/backup.log" 2>&1
  fi
  log "OK $kind/$name $(stat -c %s "$OUT/$kind/$name") bytes, $tables tables, off-site: $(offsite && echo yes || echo NO)"
}
restore_test() {
  local latest c=kiosk_restore_test_$$ t live restored check_dir started=$SECONDS
  latest=$(ls -1t "$OUT"/hourly/db-*.dump.enc "$OUT"/daily/db-*.dump.enc 2>/dev/null | head -1 || true)
  [ -n "$latest" ] || { log "no dump to test"; false; }
  if docker container inspect "$c" >/dev/null 2>&1; then log 'restore container name already in use'; return 2; fi
  trap "docker rm -f '$c' >/dev/null 2>&1 || true" EXIT
  docker run -d --name "$c" --network none --memory 768m --tmpfs /var/lib/postgresql/data:size=1500m -e POSTGRES_HOST_AUTH_METHOD=trust postgres:15-alpine >/dev/null
  for _ in $(seq 1 60); do docker exec "$c" psql -h 127.0.0.1 -U postgres -Atc 'select 1' >/dev/null 2>&1 && break; sleep 1; done
  docker exec "$c" psql -v ON_ERROR_STOP=1 -U postgres -qc 'CREATE ROLE jamanvaar_app NOLOGIN' -c 'CREATE ROLE jamanvaar_migrator NOLOGIN' -c 'CREATE DATABASE jamanvaar OWNER jamanvaar_app'
  helper none decrypt < "$latest" | docker exec -i "$c" pg_restore -U postgres -d jamanvaar --exit-on-error
  check_dir=$(mktemp -d "$OUT/restore-counts.XXXXXX")
  recovery_stats "$DB" > "$check_dir/live"
  recovery_stats "$c" > "$check_dir/restored"
  if cmp -s "$check_dir/live" "$check_dir/restored"; then
    log 'PASS all public table counts and both financial aggregates match current production'
  else
    # Production stays live. A retention job or a new sale can legitimately make
    # it differ from the earlier backup; do not claim exact reconciliation.
    log 'NOTE current production differs from this snapshot; exact aggregate reconciliation is not established'
  fi
  rm -f -- "$check_dir/live" "$check_dir/restored"
  rmdir "$check_dir"
  for t in Restaurant User SyncedOrder SyncedEntity PaymentTransaction OrderPaymentEntry Subscription Invoice Backup _prisma_migrations; do
    live=$(docker exec "$DB" psql -U postgres -d jamanvaar -Atc "select count(*) from \"$t\"")
    restored=$(docker exec "$c" psql -U postgres -d jamanvaar -Atc "select count(*) from \"$t\"")
    log "  $t live=$live restored=$restored"
    if [ "$live" -gt 0 ] && [ "$restored" -eq 0 ]; then log "$t came back empty"; false; fi
  done
  log "OK restore test of $(basename "$latest") in $((SECONDS - started))s"
}

recovery_stats() {
  docker exec -i "$1" psql -v ON_ERROR_STOP=1 -U postgres -d jamanvaar -Atq <<'SQL'
BEGIN READ ONLY;
SELECT format('SELECT %L,count(*) FROM %I.%I;',tablename,schemaname,tablename) FROM pg_tables WHERE schemaname='public' ORDER BY tablename
\gexec
SELECT 'financial_orders',coalesce(sum("totalAmount"),0) FROM "SyncedOrder";
SELECT 'financial_payments',coalesce(sum(amount),0) FROM "OrderPaymentEntry";
COMMIT;
SQL
}

offsite_restore_test() {
  # Fetch one explicit remote recovery point, authenticate it during decryption,
  # and use the existing network-isolated restore workflow. Never writes live DB.
  local object=${2:-} dir
  offsite || { log "off-site storage is not configured"; return 2; }
  [[ "$object" =~ ^database/(hourly|daily)/db-[0-9]{8}T[0-9]{6}Z\.dump\.enc$ ]] || { log "expected an explicit database backup object"; return 2; }
  dir=$(mktemp -d "$OUT/offsite-check.XXXXXX")
  mkdir -p "$dir/daily" "$dir/hourly"
  helper "$NET" get "$object" > "$dir/daily/$(basename "$object")"
  log "downloaded remote backup; sha256=$(sha256sum "$dir/daily/$(basename "$object")" | cut -d' ' -f1)"
  (OUT="$dir"; restore_test)
  # Preserve the isolated test log before removing its temporary directory.
  if [ -f "$dir/backup.log" ]; then
    cat "$dir/backup.log" >> "$OUT/backup.log"
    rm -f -- "$dir/backup.log"
  fi
  # Remove only the disposable download after the test succeeds. Failed downloads
  # remain encrypted for investigation; existing recovery points are untouched.
  rm -f -- "$dir/daily/$(basename "$object")"
  rmdir "$dir/daily" "$dir/hourly" "$dir"
}

trap 'on_error $LINENO' ERR
exec 9>"$OUT/.lock"
case "$MODE" in
  hourly) flock -w 300 9; dump hourly 48 ;;
  daily)
    flock -w 300 9; dump daily 720
    (cd "$REPO" && tar czf - .env nginx docker-compose.yml) | store daily "config-$(date -u +%Y%m%dT%H%M%SZ).tar.gz.enc" ;;
  restore-test)
    flock -w 300 9
    if offsite; then
      object=$(helper "$NET" latest-full)
      offsite_restore_test "$MODE" "$object"
    else
      restore_test
    fi ;;
  offsite-restore-test) flock -w 300 9; offsite_restore_test "$@" ;;
  upload-existing)
    flock -w 300 9
    offsite || { log "off-site storage is not configured"; exit 2; }
    count=0
    for kind in hourly daily; do
      while IFS= read -r file; do
        helper "$NET" put "database/$kind/$(basename "$file")" < "$file" 2>>"$OUT/backup.log"
        count=$((count + 1))
      done < <(find "$OUT/$kind" -maxdepth 1 -type f -name '*.enc' | sort)
    done
    log "OK uploaded and read back $count existing encrypted recovery files; nothing deleted" ;;
  audit-store|retention-check) offsite || { log 'off-site storage is not configured'; exit 2; }; helper "$NET" "$MODE" ;;
  verify-catalog)
    offsite || { log 'off-site storage is not configured'; exit 2; }
    docker exec -i "$DB" psql -v ON_ERROR_STOP=1 -U postgres -d jamanvaar -Atq <<'SQL' | helper "$NET" verify-catalog
SELECT coalesce(json_agg(json_build_object('key',"storageKey",'sha',"checksumSha256",'encrypted',encrypted)), '[]'::json) FROM "Backup" WHERE status='COMPLETED' AND "storageKey"<>'';
SQL
    ;;
  # No alert email here: this is a person recovering by hand, and a reader that stops early is not a failed backup.
  decrypt) trap - ERR; helper none decrypt < "$2" ;;
  migrate-objects) offsite || { echo "Set BACKUP_S3_* first" >&2; exit 2; }; EXTRA_MOUNT="$OBJECTS:/objects:ro" helper "$NET" migrate-objects /objects 2>>"$OUT/backup.log" ;;
  *) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
