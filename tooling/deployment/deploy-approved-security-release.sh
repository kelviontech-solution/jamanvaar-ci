#!/usr/bin/env bash
# Deploy only the explicitly approved, already-built security release.
set -Eeuo pipefail
umask 077
source="$HOME/kiosk-readiness-20261228T113907Z"
recovery="$HOME/kiosk-backup/deployment-20261228T122000Z"
expected=3edfdc6c4673e1071ab6f2caaa3c09cda578e415c5df2c26bf1d1d9cdef003a8
[ "${1:-}" = --approved ] || { echo 'Explicit deployment approval required'; exit 2; }
mkdir -p "$recovery"
exec 9>"$recovery/.lock"; flock -n 9
[ ! -f "$recovery/deployed.json" ] || { echo 'Already deployed; use the saved result'; exit 2; }
export BACKEND_IMAGE
BACKEND_IMAGE=$(python3 - "$source" "$recovery" "$expected" <<'PY'
import pathlib,sys,json,subprocess,hashlib
s,r=map(pathlib.Path,sys.argv[1:3]);expected=sys.argv[3]
m=json.loads((s/'build-results/images.json').read_text())
assert m['status']=='PASS' and m['sourceOverlaySha256']==expected
manifest=json.loads((s/'release-manifest.json').read_text())
for f,sha in manifest['overlay'].items():assert hashlib.sha256((s/f).read_bytes()).hexdigest()==sha,'Reviewed source changed'
before=json.loads((s/'build-results/rollback-images.json').read_text())
mapping={'backend':'kiosk_backend','frontend':'kiosk_frontend','pos':'kiosk_pos','pos-admin':'kiosk_pos_admin','captain':'kiosk_captain','kds':'kiosk_kds','kiosk-user':'kiosk_kiosk_user','qr-guest':'kiosk_qr_guest'}
lines=['services:'];old=['services:'];saved={}
for service,container in mapping.items():
 image=m['images'][service]['id']
 assert subprocess.check_output(['docker','image','inspect','-f','{{.Id}}',image],text=True).strip()==image
 live=json.loads(subprocess.check_output(['docker','inspect',container]))[0]
 assert live['Image']==before[service]['imageId'] and live['Id']==before[service]['containerId'],'Live application changed since verification'
 saved[service]=live
 subprocess.run(['docker','tag',live['Image'],'kiosk-rollback-20261228t122000z-'+service+':preserved'],check=True)
 lines+=['  '+service+':','    image: '+image]
 old+=['  '+service+':','    image: '+live['Image']]
 if service=='backend':old+=['    entrypoint: [node, dist/src/main.js]']
protected=json.loads(subprocess.check_output(['docker','inspect','kiosk_db','kiosk_proxy']))
(r/'private-live-inspect.json').write_text(json.dumps(saved))
(r/'protected-containers.json').write_text(json.dumps([{'name':x['Name'],'id':x['Id'],'image':x['Image']} for x in protected],indent=2))
(r/'approved-images.yml').write_text('\n'.join(lines)+'\n')
(r/'rollback-images.yml').write_text('\n'.join(old)+'\n')
print(m['images']['backend']['id'])
PY
)
C=(docker compose --project-directory "$source" --env-file "$HOME/kiosk/.env" --env-file "$HOME/.config/jamanvaar/offsite.env" -f "$source/docker-compose.yml" -f "$recovery/approved-images.yml" -p kiosk)
"${C[@]}" config --format json > "$recovery/private-approved-config.json"
python3 - "$recovery" <<'PY'
import json,pathlib,sys
r=pathlib.Path(sys.argv[1]);m=json.loads((r/'private-approved-config.json').read_text());old=json.loads((r/'private-live-inspect.json').read_text())
new=m['services']['backend']['environment'];before=dict(x.split('=',1) for x in old['backend']['Config']['Env'] if '=' in x)
for k in ['DATABASE_URL','JWT_ACCESS_SECRET','BACKUP_ENCRYPTION_KEY_B64','PAYMENT_CREDENTIAL_ENCRYPTION_KEY','QR_SESSION_SECRET','LICENSE_SIGNING_PRIVATE_KEY_B64','RAZORPAY_KEY_SECRET','RAZORPAY_WEBHOOK_SECRET']:
 assert str(new.get(k) or '')==before.get(k,''),'Existing critical secret/config changed'
assert 'MIGRATION_DB_PASSWORD' not in new
assert new.get('BACKUP_KEEP_LOCAL_MIRROR')=='true'
for v in ['BACKUP_S3_BUCKET','BACKUP_S3_ACCESS_KEY_ID','BACKUP_S3_SECRET_ACCESS_KEY']:assert new.get(v)
for service,obj in old.items():
 expected={}
 for v in m['services'][service].get('volumes',[]):
  assert v['type']=='volume','Unexpected application bind mount; review before deployment'
  expected[v['target']]=m['volumes'][v['source']]['name']
 actual={v['Destination']:v['Name'] for v in obj['Mounts'] if v['Type']=='volume'}
 assert expected==actual,'Application persistent volume mapping changed: '+service
print('PASS: pinned images, critical secrets, R2 and local mirror checked; rollback references saved privately')
PY
# Migration credentials are loaded only by this one-off service, never the API.
"${C[@]}" --env-file "$HOME/.config/jamanvaar/migration.env" -f "$source/docker-compose.migrate.yml" --profile migration run --rm --no-deps -T migrate > "$recovery/migration.log" 2>&1
echo 'PASS: approved one-off migration completed'
"${C[@]}" up -d --no-deps --no-build --pull never backend > "$recovery/backend-up.log" 2>&1
healthy=false
for _ in $(seq 1 40); do
 if curl -fsS --max-time 3 http://127.0.0.1:8010/api/v1/health > /dev/null; then healthy=true;break;fi
 sleep 2
done
if [ "$healthy" != true ]; then
 echo 'FAIL: API health; restoring previous compatible API image'
 "${C[@]}" -f "$recovery/rollback-images.yml" up -d --no-deps --no-build --pull never backend > "$recovery/backend-rollback.log" 2>&1
 exit 1
fi
echo 'PASS: approved API healthy; replacing only approved frontend services'
"${C[@]}" up -d --no-deps --no-build --pull never pos pos-admin captain kds kiosk-user frontend qr-guest > "$recovery/frontends-up.log" 2>&1
python3 - "$source" "$recovery" <<'PY'
import pathlib,json,subprocess,sys,datetime
s,r=map(pathlib.Path,sys.argv[1:]);m=json.loads((s/'build-results/images.json').read_text())
names={'backend':'kiosk_backend','frontend':'kiosk_frontend','pos':'kiosk_pos','pos-admin':'kiosk_pos_admin','captain':'kiosk_captain','kds':'kiosk_kds','kiosk-user':'kiosk_kiosk_user','qr-guest':'kiosk_qr_guest'}
rows={}
for service,name in names.items():
 obj=json.loads(subprocess.check_output(['docker','inspect',name]))[0]
 assert obj['State']['Running'] and obj['Image']==m['images'][service]['id'],service+' image/state mismatch'
 rows[service]={'imageId':obj['Image'],'running':True,'containerId':obj['Id']}
for row in json.loads((r/'protected-containers.json').read_text()):
 obj=json.loads(subprocess.check_output(['docker','inspect',row['name']]))[0]
 assert obj['Id']==row['id'] and obj['Image']==row['image'] and obj['State']['Running'],'Protected container changed'
result={'status':'PASS','deployedAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'candidate':'20261228T113907Z','sourceOverlaySha256':m['sourceOverlaySha256'],'databaseAndProxyContainersUnchanged':True,'services':rows,'functionalSmokeTests':'PENDING'}
(r/'deployed.json').write_text(json.dumps(result,indent=2))
print('PASS: all eight approved images running; database and shared proxy identities unchanged')
PY
printf '%s\n' "$source" > "$HOME/kiosk-backup/production-release-current.txt"
curl -fsS --max-time 10 http://127.0.0.1:8010/api/v1/health
printf '\nDeployment complete; functional smoke verification follows.\n'
