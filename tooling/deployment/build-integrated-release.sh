#!/usr/bin/env bash
# Build a clean, pulled Git revision without changing live containers or tags.
set -Eeuo pipefail
umask 077
source="$HOME/kiosk-integrated-20261229"
sha=${1:?Specify the approved full Git revision}
[[ "$sha" =~ ^[a-f0-9]{40}$ ]] || exit 2
git -C "$source" pull --ff-only origin main > "$HOME/kiosk-backup/integrated-pull.log" 2>&1
[ "$(git -C "$source" rev-parse HEAD)" = "$sha" ] || { echo 'BLOCKED: remote advanced; review before building';exit 2; }
git -C "$source" diff --quiet HEAD
python3 - "$source" "$sha" <<'PY'
import pathlib,subprocess,hashlib,json,zipfile,sys
s=pathlib.Path(sys.argv[1]);sha=sys.argv[2];home=pathlib.Path.home()
for entry in subprocess.check_output(['git','-C',str(s),'ls-files','--stage','-z']).split(b'\0'):
 if not entry:continue
 meta,name=entry.decode().split('\t',1);p=s/name
 if p.is_file():p.chmod(0o755 if meta.startswith('100755') else 0o644)
base='1b0cfcb3';files=subprocess.check_output(['git','-C',str(s),'diff','--name-only','--diff-filter=ACMRT','-z',base,sha]).decode().strip('\0').split('\0')
deleted=subprocess.check_output(['git','-C',str(s),'diff','--name-only','--diff-filter=D','-z',base,sha]).decode().strip('\0').split('\0')
current=json.loads((home/'kiosk-backup/production-release-current.json').read_text())
m={'release':sha,'sourceGitCommit':sha,'baseline':current['sourceDirectory'],'baselineGitCommit':subprocess.check_output(['git','-C',str(s),'rev-parse',base],text=True).strip(),'overlay':{},'deletedPaths':[x for x in deleted if x]}
for f in files:
 if f:m['overlay'][f]=hashlib.sha256((s/f).read_bytes()).hexdigest()
manifest=s/'owner-login-manifest.json';manifest.write_text(json.dumps(m,indent=2))
archive=home/'kiosk-backup'/('integrated-release-'+sha[:12]+'.zip')
assert not archive.exists(),'Archive exists; refuse replacing release identity'
with zipfile.ZipFile(archive,'w',zipfile.ZIP_DEFLATED) as z:
 for f in m['overlay']:z.write(s/f,f)
 z.write(manifest,manifest.name)
m['archivePath']=str(archive);m['archiveSha256']=hashlib.sha256(archive.read_bytes()).hexdigest();manifest.write_text(json.dumps(m,indent=2))
print('PASS: pulled Git revision verified; tracked file permissions and independent recovery overlay prepared')
PY
mkdir -p "$source/build-results"
project="kiosk-integrated-${sha:0:12}"
export BACKEND_IMAGE="$project-backend:latest"
printf 'services:\n' > "$source/candidate-images.yml"
for app in backend frontend pos pos-admin captain kds kiosk-user qr-guest;do
 printf '  %s:\n    image: %s-%s:latest\n    build:\n      labels:\n        com.jamanvaar.source-revision: "%s"\n' "$app" "$project" "$app" "$sha" >> "$source/candidate-images.yml"
done
C=(docker compose --project-directory "$source" --env-file "$HOME/kiosk/.env" --env-file "$HOME/.config/jamanvaar/offsite.env" -f "$source/docker-compose.yml" -f "$source/candidate-images.yml" -p "$project")
"${C[@]}" config --quiet
docker inspect --format '{{.Id}} {{.Image}}' kiosk_backend kiosk_frontend kiosk_pos kiosk_pos_admin kiosk_captain kiosk_kds kiosk_kiosk_user kiosk_qr_guest kiosk_db kiosk_proxy > "$source/build-results/live-before"
for app in backend frontend pos pos-admin captain kds kiosk-user qr-guest;do
 free=$(df --output=avail -BM / | tail -1 | tr -dc 0-9);[ "$free" -ge 6144 ] || { echo 'BLOCKED: disk headroom too low; existing images and backups preserved';exit 2; }
 echo "BUILDING $app"
 "${C[@]}" build "$app" > "$source/build-results/$app.log" 2>&1 || { echo "FAIL: $app build; private log retained";exit 1; }
 if [ "$app" != backend ];then docker run --rm --network none --add-host backend:127.0.0.1 --entrypoint nginx "$project-$app:latest" -t > "$source/build-results/$app-nginx.log" 2>&1;fi
 curl -fsS --max-time 10 http://127.0.0.1:8010/api/v1/health >/dev/null
 echo "PASS: $app built; current production remains healthy"
done
docker inspect --format '{{.Id}} {{.Image}}' kiosk_backend kiosk_frontend kiosk_pos kiosk_pos_admin kiosk_captain kiosk_kds kiosk_kiosk_user kiosk_qr_guest kiosk_db kiosk_proxy > "$source/build-results/live-after"
cmp -s "$source/build-results/live-before" "$source/build-results/live-after"
python3 - "$source" "$project" "$sha" <<'PY'
import pathlib,sys,json,subprocess
s=pathlib.Path(sys.argv[1]);images={}
for app in ['backend','frontend','pos','pos-admin','captain','kds','kiosk-user','qr-guest']:
 tag=sys.argv[2]+'-'+app+':latest';images[app]={'tag':tag,'id':json.loads(subprocess.check_output(['docker','image','inspect',tag]))[0]['Id']}
(s/'build-results/images.json').write_text(json.dumps({'status':'PASS','sourceGitCommit':sys.argv[3],'productionUnchanged':True,'images':images},indent=2))
print('PASS: eight images verified at the reviewed Git revision; live containers unchanged')
PY
