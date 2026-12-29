#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
stamp=${1:?}; sha=${2:?}
[[ "$stamp" =~ ^[0-9]{8}T[0-9]{6}Z$ && "$sha" =~ ^[a-f0-9]{64}$ ]] || exit 2
source="$HOME/kiosk-owner-login-$stamp"
python3 - "$stamp" "$sha" "$source" <<'PY'
import pathlib,sys,hashlib,json,zipfile,shutil
stamp,sha,dest=sys.argv[1:];dest=pathlib.Path(dest);archive=pathlib.Path.home()/'kiosk-backup'/('login-release-'+stamp+'.zip')
assert hashlib.sha256(archive.read_bytes()).hexdigest()==sha
assert not dest.exists(),'Release directory exists; refuse overwrite'
baseline=pathlib.Path.home()/'kiosk-readiness-20261228T113907Z'
old=json.loads((baseline/'release-manifest.json').read_text())
for f,h in old['overlay'].items():assert hashlib.sha256((baseline/f).read_bytes()).hexdigest()==h,'Baseline source changed'
shutil.copytree(baseline,dest,ignore=shutil.ignore_patterns('build-results','candidate-images.yml','.verified-release'))
with zipfile.ZipFile(archive) as z:
 for f in z.namelist():
  p=pathlib.PurePosixPath(f.replace('\\','/'));assert not p.is_absolute() and '..' not in p.parts and ':' not in str(p)
  target=dest.joinpath(*p.parts)
  if f.endswith('/') or f.endswith('\\'):target.mkdir(parents=True,exist_ok=True)
  else:
   target.parent.mkdir(parents=True,exist_ok=True)
   with z.open(f) as incoming,open(target,'wb') as output:shutil.copyfileobj(incoming,output)
m=json.loads((dest/'owner-login-manifest.json').read_text())
for f,h in m['overlay'].items():assert hashlib.sha256((dest/f).read_bytes()).hexdigest()==h
assert not (dest/'.env').exists() and not (dest/'cloud/api/.env').exists()
for p in dest.rglob('*'):p.chmod(0o755 if p.is_dir() or p.suffix=='.sh' else 0o644)
print('PASS: deployed source baseline and explicit login overlay verified')
PY
mkdir -p "$source/build-results"
project="kiosk-owner-login-${stamp,,}"
export BACKEND_IMAGE="$project-backend:latest"
printf 'services:\n' > "$source/candidate-images.yml"
for app in backend frontend pos pos-admin captain kds kiosk-user; do printf '  %s:\n    image: %s-%s:latest\n' "$app" "$project" "$app" >> "$source/candidate-images.yml";done
C=(docker compose --project-directory "$source" --env-file "$HOME/kiosk/.env" --env-file "$HOME/.config/jamanvaar/offsite.env" -f "$source/docker-compose.yml" -f "$source/candidate-images.yml" -p "$project")
"${C[@]}" config --quiet
docker inspect --format '{{.Id}} {{.Image}}' kiosk_backend kiosk_frontend kiosk_pos kiosk_pos_admin kiosk_captain kiosk_kds kiosk_kiosk_user kiosk_qr_guest kiosk_db kiosk_proxy > "$source/build-results/live-before"
for app in backend frontend pos pos-admin captain kds kiosk-user;do
 free=$(df --output=avail -BM / | tail -1 | tr -dc 0-9);[ "$free" -ge 6144 ] || { echo 'BLOCKED: insufficient disk; preserved existing images/backups';exit 2; }
 echo "BUILDING $app"
 "${C[@]}" build "$app" > "$source/build-results/$app.log" 2>&1 || { echo "FAIL: $app build; private log retained";exit 1; }
 if [ "$app" != backend ];then docker run --rm --network none --add-host backend:127.0.0.1 --entrypoint nginx "$project-$app:latest" -t > "$source/build-results/$app-nginx.log" 2>&1;fi
 curl -fsS --max-time 10 http://127.0.0.1:8010/api/v1/health >/dev/null
 echo "PASS: $app image built; production healthy"
done
docker inspect --format '{{.Id}} {{.Image}}' kiosk_backend kiosk_frontend kiosk_pos kiosk_pos_admin kiosk_captain kiosk_kds kiosk_kiosk_user kiosk_qr_guest kiosk_db kiosk_proxy > "$source/build-results/live-after"
cmp -s "$source/build-results/live-before" "$source/build-results/live-after"
python3 - "$source" "$project" <<'PY'
import pathlib,sys,json,subprocess
s=pathlib.Path(sys.argv[1]);images={}
for app in ['backend','frontend','pos','pos-admin','captain','kds','kiosk-user']:
 tag=sys.argv[2]+'-'+app+':latest';images[app]={'tag':tag,'id':json.loads(subprocess.check_output(['docker','image','inspect',tag]))[0]['Id']}
(s/'build-results/images.json').write_text(json.dumps({'status':'PASS','productionUnchanged':True,'images':images},indent=2))
print('PASS: seven production-origin images built; all live containers unchanged')
PY
printf '%s\n' "$source" > "$HOME/kiosk-backup/owner-login-candidate-current.txt"
