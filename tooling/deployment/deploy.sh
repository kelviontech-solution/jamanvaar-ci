#!/usr/bin/env bash
# Puts what is on GitHub main onto this server: the API and the seven web apps. Run it ON THE SERVER.
# From your own computer (see docs/DEPLOY_GUIDE.md):
#   ssh om "cd ~/kiosk && git fetch -q && git show origin/main:tooling/deployment/deploy.sh > ~/deploy.sh && bash ~/deploy.sh"
#
#   deploy.sh             deploy if GitHub main differs from what is running
#   deploy.sh --rebuild   build and restart again even if nothing is new
#   deploy.sh rollback    put back the programs that ran before the last deploy (database changes stay)
#
# It takes a database backup first, builds everything before swapping anything, and puts the old programs back if
# a new one does not answer. It never recreates kiosk_proxy or kiosk_db: the proxy also serves other websites.
set -uo pipefail
umask 077

# Carry on if the connection drops: run in the background and just follow the log.
if [ -z "${DEPLOY_DETACHED:-}" ]; then
  LOG=$HOME/deploy-latest.log
  DEPLOY_DETACHED=1 nohup bash "$0" "$@" > "$LOG" 2>&1 < /dev/null &
  pid=$!
  tail -n +1 -f --pid=$pid "$LOG"   # not exec: this shell must stay to collect the finished deploy, or tail never ends
  wait $pid
  exit $?
fi

REPO=${KIOSK_DIR:-$HOME/kiosk}
STATE=$HOME/deploys
CONF=nginx/oracle-testing-proxy.conf
APPS="pos pos-admin captain kds kiosk-user qr-guest frontend"
C=(docker compose --env-file "$REPO/.env")
if [ -f "$HOME/.config/jamanvaar/offsite.env" ]; then
  C+=(--env-file "$HOME/.config/jamanvaar/offsite.env")
fi
C+=(--profile oracle)
MODE=${1:-}
T=$STATE/$(date -u +%Y%m%d-%H%M%S)

fail() { echo "FAILED: $*"; exit 1; }
cname() { echo "kiosk_${1//-/_}"; }
mkdir -p "$T"
cd "$REPO" || fail "no folder $REPO"
exec 8> "$STATE/.lock"
flock -n 8 || fail "another deploy is running"

restore_image() {
  local target
  target=$("${C[@]}" config --format json | python3 -c 'import json,sys; d=json.load(sys.stdin); s=sys.argv[1]; print(d["services"][s].get("image") or d["name"]+"-"+s)' "$1") || return 1
  docker tag "kiosk-rollback:$1" "$target" && "${C[@]}" up -d --no-deps "$1" 2>&1 | tail -1
}
api_healthy() {
  for _ in $(seq 1 45); do
    [ "$(curl -s -m 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:8010/api/v1/health)" = 200 ] && return 0
    sleep 2
  done
  return 1
}
web_healthy() {
  local addr
  for _ in $(seq 1 20); do
    addr=$(docker port "$(cname "$1")" 80/tcp 2>/dev/null | head -1)
    [ "$(curl -s -m 3 -o /dev/null -w '%{http_code}' "http://$addr/")" = 200 ] && return 0
    sleep 1
  done
  return 1
}

if [ "$MODE" = rollback ]; then
  for s in backend $APPS; do
    docker image inspect "kiosk-rollback:$s" > /dev/null 2>&1 || fail "no saved copy of $s to go back to"
  done
  for s in backend $APPS; do echo "putting back $s"; restore_image "$s" || fail "could not put back $s"; done
  api_healthy || fail "the API is not answering: docker logs --tail 50 kiosk_backend"
  [ -f "$STATE/previous_commit" ] && cp "$STATE/previous_commit" ~/.deployed_commit
  echo "ALL_DONE: the programs from before the last deploy are running again. Database changes were not undone."
  exit 0
fi

git fetch -q origin main || fail "cannot reach GitHub"
NEW=$(git rev-parse origin/main)
OLD=$(cat ~/.deployed_commit 2> /dev/null || git rev-parse HEAD)
if [ "$OLD" = "$NEW" ] && [ "$MODE" != --rebuild ]; then echo "Nothing new: ${NEW:0:8} is already running."; exit 0; fi
echo "running ${OLD:0:8}, deploying ${NEW:0:8}:"
git log --oneline "$OLD..$NEW" | head -20
git merge-base --is-ancestor HEAD "$NEW" || fail "the server has commits that GitHub does not. Ask a developer."
edited=$(git status --porcelain --untracked-files=no | grep -v " $CONF\$" || true)
[ -z "$edited" ] || fail "files were edited by hand on the server: $edited"

echo "backing up the database"
DB_BACKUP_DIR="$T/recovery" "$HOME/kiosk-backup/db-backup.sh" daily > /dev/null 2>&1 || fail "the full backup did not work. See $T/recovery/backup.log"
for s in backend $APPS; do
  docker tag "$(docker inspect -f '{{.Image}}' "$(cname "$s")")" "kiosk-rollback:$s" || fail "could not save a copy of $s"
done
echo "$OLD" > "$STATE/previous_commit"

# The proxy file has extra blocks on the server for the other websites. Keep them and add only what changed on GitHub.
cp "$CONF" "$T/proxy.before"
git show "$OLD:$CONF" > "$T/base" && git show "$NEW:$CONF" > "$T/theirs" || fail "cannot read the proxy file from git"
cp "$T/proxy.before" "$T/merged"
git merge-file "$T/merged" "$T/base" "$T/theirs" || fail "the proxy file changed in the same place on the server and on GitHub. Ask a developer."

ln -f "$CONF" "$T/live-inode"   # the running proxy is bound to this exact file, so it must stay the same one
git checkout -q -- "$CONF" && git merge -q --ff-only "$NEW"
merged=$?
ln -f "$T/live-inode" "$CONF"
[ $merged = 0 ] && [ "$(git rev-parse HEAD)" = "$NEW" ] || fail "could not update the code. Nothing was changed."

for s in backend $APPS; do
  free=$(df --output=avail -BG / | tail -1 | tr -dc 0-9)
  [ "$free" -ge 6 ] || fail "only ${free} GB of disk free. Nothing was swapped."
  echo "building $s ($(date +%T), ${free} GB free)"
  "${C[@]}" build "$s" > "$T/$s.log" 2>&1 || { tail -25 "$T/$s.log"; fail "$s did not build. Nothing was swapped, the old version is still running."; }
done

# Roles must first be separated through the rehearsed, approved cutover. Never
# fall back to running migrations with the API's runtime credential.
MIGRATION_ENV="$HOME/.config/jamanvaar/migration.env"
[ -f "$MIGRATION_ENV" ] || fail "separate migration credential file is missing; see the security release plan"
"${C[@]}" --env-file "$MIGRATION_ENV" -f docker-compose.yml -f docker-compose.migrate.yml --profile migration run --rm --no-deps migrate > "$T/migration.log" 2>&1 || fail "the separate migration job failed; inspect its private log. Existing services are still running."

SWAPPED=""
give_up() {
  echo "Putting the old version back..."
  for s in $SWAPPED; do restore_image "$s"; done
  fail "$*"
}
for s in backend $APPS; do
  echo "starting new $s ($(date +%T))"
  SWAPPED="$SWAPPED $s"
  if ! "${C[@]}" up -d --no-deps "$s" 2>&1 | tail -1; then
    give_up "could not start the new $s"
  fi
  if [ "$s" = backend ]; then
    api_healthy || { docker logs --tail 40 kiosk_backend 2>&1; give_up "the new API did not answer"; }
  else
    web_healthy "$s" || give_up "the new $s did not answer"
  fi
done

if ! cmp -s "$T/merged" "$CONF"; then
  cat "$T/merged" > "$CONF"   # written into the same file
  if docker exec kiosk_proxy nginx -t > "$T/nginx-t.log" 2>&1; then
    docker exec kiosk_proxy nginx -s reload 2> /dev/null && echo "proxy settings reloaded"
  else
    cat "$T/proxy.before" > "$CONF"; cat "$T/nginx-t.log"; fail "new proxy settings were refused. The old ones are kept."
  fi
fi
rm -f "$T/live-inode"

install -m 755 tooling/deployment/db-backup.sh "$HOME/kiosk-backup/db-backup.sh"
install -m 644 tooling/deployment/db-backup-helper.cjs "$HOME/kiosk-backup/db-backup-helper.cjs"
echo "$NEW" > ~/.deployed_commit
echo "ALL_DONE $(date +%T): ${NEW:0:8} is live."
