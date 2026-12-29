"""Approved login release; pinned images, additive migration, preserved runtime secrets.
Never automatically downgrade session-bound Admin credentials to the legacy API.
"""
import pathlib,sys,json,hashlib,subprocess,datetime,time,os,tarfile,io
home=pathlib.Path.home();source=pathlib.Path(os.environ.get('OWNER_LOGIN_SOURCE',str(home/'kiosk-owner-login-20261228T174000Z'))).resolve()
assert source.parent==home and source.name.startswith(('kiosk-owner-login-','kiosk-integrated-'))
assert sys.argv[1:]==['--approved']
os.umask(0o077)
release_id=os.environ.get('OWNER_LOGIN_DEPLOYMENT_ID','20261229')
assert release_id and all(c.isalnum() or c=='-' for c in release_id)
recovery=home/('kiosk-backup/owner-login-deployment-'+release_id)
recovery.mkdir(exist_ok=False)
def run(args,log=None,input=None):
    if log:
        with open(recovery/log,'wb') as f:return subprocess.run(args,input=input,stdout=f,stderr=f,check=True)
    return subprocess.check_output(args,input=input)
manifest=json.loads((source/'owner-login-manifest.json').read_text())
archive_path=pathlib.Path(manifest.get('archivePath',str(home/'kiosk-backup/login-release-20261228T174000Z.zip'))).resolve()
assert archive_path.parent==home/'kiosk-backup'
if manifest.get('archiveSha256'):assert hashlib.sha256(archive_path.read_bytes()).hexdigest()==manifest['archiveSha256']
if manifest.get('sourceGitCommit'):
    assert subprocess.check_output(['git','-C',str(source),'rev-parse','HEAD'],text=True).strip()==manifest['sourceGitCommit']
    subprocess.run(['git','-C',str(source),'diff','--quiet','HEAD'],check=True)
for f,sha in manifest['overlay'].items():assert hashlib.sha256((source/f).read_bytes()).hexdigest()==sha,'Source changed'
assert json.loads((source/'rehearsal/result.json').read_text())['status']=='PASS'
pilot=json.loads((source/'rehearsal/image-pilot.jsonl').read_text().splitlines()[-1]);assert pilot['status']=='PASS'
images=json.loads((source/'build-results/images.json').read_text());assert images['status']=='PASS'
os.environ['BACKEND_IMAGE']=images['images']['backend']['id']
current_path=home/'kiosk-backup/production-release-current.json';current=json.loads(current_path.read_text())
assert current['sourceDirectory']==manifest['baseline'],'Production baseline changed'
names={'backend':'kiosk_backend','frontend':'kiosk_frontend','pos':'kiosk_pos','pos-admin':'kiosk_pos_admin','captain':'kiosk_captain','kds':'kiosk_kds','kiosk-user':'kiosk_kiosk_user'}
if 'qr-guest' in images['images']:names['qr-guest']='kiosk_qr_guest'
live={s:json.loads(run(['docker','inspect',n]))[0] for s,n in names.items()}
protected={n:json.loads(run(['docker','inspect',n]))[0] for n in ['kiosk_db','kiosk_proxy',*(['kiosk_qr_guest'] if 'qr-guest' not in names else [])]}
assert all(x['State']['Running'] for x in [*live.values(),*protected.values()])
(recovery/'private-live-inspect.json').write_text(json.dumps(live))
(recovery/'previous-release.json').write_text(json.dumps(current,indent=2))
new=['services:'];old=['services:']
for s,x in live.items():
    image=images['images'][s]['id'];assert run(['docker','image','inspect','-f','{{.Id}}',image]).decode().strip()==image
    run(['docker','tag',x['Image'],'kiosk-owner-login-rollback-'+release_id+'-'+s+':preserved'])
    new+=['  '+s+':','    image: '+image];old+=['  '+s+':','    image: '+x['Image']]
(recovery/'approved-images.yml').write_text('\n'.join(new)+'\n');(recovery/'rollback-images.yml').write_text('\n'.join(old)+'\n')
envfiles=current['environmentFiles'];base=['docker','compose','--project-directory',str(source)]
for f in envfiles:base+=['--env-file',f]
base+=['-f',str(source/'docker-compose.yml'),'-f',str(recovery/'approved-images.yml'),'-p','kiosk']
config=json.loads(run(base+['config','--format','json']));(recovery/'private-compose.json').write_text(json.dumps(config))
before=dict(x.split('=',1) for x in live['backend']['Config']['Env'] if '=' in x);after=config['services']['backend']['environment']
for k in ['DATABASE_URL','JWT_ACCESS_SECRET','BACKUP_ENCRYPTION_KEY_B64','PAYMENT_CREDENTIAL_ENCRYPTION_KEY','QR_SESSION_SECRET','LICENSE_SIGNING_PRIVATE_KEY_B64','RAZORPAY_KEY_SECRET','RAZORPAY_WEBHOOK_SECRET','BACKUP_S3_ACCESS_KEY_ID','BACKUP_S3_SECRET_ACCESS_KEY']:
    assert str(after.get(k) or '')==before.get(k,''),'Critical configuration differs: '+k
assert 'MIGRATION_DB_PASSWORD' not in after
for s,x in live.items():
    expected={v['target']:config['volumes'][v['source']]['name'] for v in config['services'][s].get('volumes',[]) if v['type']=='volume'}
    actual={v['Destination']:v['Name'] for v in x['Mounts'] if v['Type']=='volume'}
    assert expected==actual,'Persistent volumes differ: '+s
backup_log=pathlib.Path(os.environ.get('OWNER_LOGIN_BACKUP_LOG',str(home/'kiosk-backup/owner-login-final-backup.log'))).read_text();assert 'OK restore test' in backup_log
backup_dir=pathlib.Path(os.environ.get('OWNER_LOGIN_BACKUP_DIR',str(home/'backups/owner-login-release-20261229'))).resolve()
assert backup_dir.parent==home/'backups' and backup_dir.name.startswith('owner-login-')
backup=sorted((backup_dir/'daily').glob('db-*.dump.enc'))[-1]
assert time.time()-backup.stat().st_mtime<3600,'Recovery point too old'
# Recovery archive is encrypted before leaving memory and uploaded/read back using existing key.
envfile=recovery/'private-backup.env'
envfile.write_text('\n'.join(k+'='+v for k,v in before.items() if k.startswith('BACKUP_S3_') or k in ['BACKUP_ENCRYPTION_KEY_B64','AWS_REQUEST_CHECKSUM_CALCULATION'])+'\n')
helper=['docker','run','--rm','-i','--env-file',str(envfile),'-v',str(home/'kiosk-backup/db-backup-helper.cjs')+':/repo/cloud/api/db-backup-helper.cjs:ro','--entrypoint','node']
archive=io.BytesIO()
with tarfile.open(fileobj=archive,mode='w:gz') as t:
    for p in [recovery/'private-live-inspect.json',recovery/'previous-release.json',recovery/'approved-images.yml',recovery/'rollback-images.yml',recovery/'private-compose.json',source/'owner-login-manifest.json',archive_path,*[pathlib.Path(f) for f in envfiles],pathlib.Path(current['migrationEnvironmentFile'])]:
        t.add(p,arcname=str(p.relative_to(home)))
encrypted=run(helper+['--network','none',live['backend']['Image'],'db-backup-helper.cjs','encrypt'],input=archive.getvalue())
(recovery/'release-recovery.tar.gz.enc').write_bytes(encrypted)
obj='releases/owner-login-'+release_id+'/release-recovery.tar.gz.enc'
run(helper+['--network','bridge',live['backend']['Image'],'db-backup-helper.cjs','put',obj],log='recovery-upload.log',input=encrypted)
(recovery/'recovery.json').write_text(json.dumps({'status':'PASS','object':obj,'checksumSha256':hashlib.sha256(encrypted).hexdigest(),'backup':str(backup.relative_to(home))},indent=2))
print('PASS: immutable images, existing secrets, persistent volumes and encrypted off-site release recovery verified',flush=True)
sql='''BEGIN READ ONLY;
SELECT 'devices',md5(coalesce(jsonb_agg(jsonb_build_array(id,"restaurantId","branchId",type,"publicKey","deviceTokenHash","activatedAt") ORDER BY id)::text,'[]')) FROM "Device";
SELECT 'users',md5(coalesce(jsonb_agg(jsonb_build_array(id,"restaurantId","passwordHash") ORDER BY id)::text,'[]')) FROM "User";
SELECT 'keys',md5(coalesce(jsonb_agg(jsonb_build_array(id,code,status,"redeemedByDeviceId") ORDER BY id)::text,'[]')) FROM "ActivationKey";
SELECT 'orders',count(*),coalesce(sum("totalAmount"),0) FROM "SyncedOrder";
SELECT 'payments',count(*),coalesce(sum(amount),0) FROM "OrderPaymentEntry";
COMMIT;'''
def snapshot():return run(['docker','exec','-i','kiosk_db','psql','-v','ON_ERROR_STOP=1','-U','postgres','-d','jamanvaar','-Atq'],input=sql.encode())
pre=snapshot();(recovery/'private-before').write_bytes(pre)
run(base+['--env-file',current['migrationEnvironmentFile'],'-f',str(source/'docker-compose.migrate.yml'),'--profile','migration','run','--rm','--no-deps','-T','migrate'],log='migration.log')
assert pre==snapshot(),'Unexpected protected data change during migration; stop before application replacement'
print('PASS: production additive migration completed; protected data and credentials unchanged',flush=True)
run(base+['up','-d','--no-deps','--no-build','--pull','never','backend'],log='backend-up.log')
healthy=False
for _ in range(40):
    if subprocess.run(['curl','-fsS','--max-time','3','http://127.0.0.1:8010/api/v1/health'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0:healthy=True;break
    time.sleep(2)
assert healthy,'New API failed health; no unsafe automatic legacy downgrade performed'
run(base+['up','-d','--no-deps','--no-build','--pull','never',*[s for s in names if s!='backend']],log='frontends-up.log')
deployed={}
for s,n in names.items():
    x=json.loads(run(['docker','inspect',n]))[0];assert x['State']['Running'] and x['Image']==images['images'][s]['id']
    deployed[s]={'imageId':x['Image'],'containerId':x['Id'],'running':True}
for n,old in protected.items():
    x=json.loads(run(['docker','inspect',n]))[0];assert x['Id']==old['Id'] and x['Image']==old['Image'] and x['State']['Running'],'Protected service changed'
post=snapshot();(recovery/'private-after').write_bytes(post)
checks=[{'name':a.decode().split('|')[0],'status':'PASS' if a==b else 'REVIEW'} for a,b in zip(pre.splitlines(),post.splitlines())]
result={'status':'PASS' if all(c['status']=='PASS' for c in checks) else 'REVIEW','deployedAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'release':manifest['release'],'sourceGitCommit':manifest.get('sourceGitCommit'),'services':deployed,'databaseAndProxyUnchanged':True,'qrGuestUpdated':'qr-guest' in names,'preservation':checks,'functionalSmoke':'PENDING'}
(recovery/'deployed.json').write_text(json.dumps(result,indent=2))
next={**current,'sourceDirectory':str(source),'composeFiles':[str(source/'docker-compose.yml'),str(recovery/'approved-images.yml')],'sourceOverlaySha256':hashlib.sha256(archive_path.read_bytes()).hexdigest(),'sourceGitCommit':manifest.get('sourceGitCommit'),'manifest':str(recovery/'deployed.json')}
tmp=current_path.with_suffix('.tmp');tmp.write_text(json.dumps(next,indent=2));tmp.replace(current_path)
(home/'kiosk-backup/production-release-current.txt').write_text(str(source)+'\n')
print(json.dumps({'status':result['status'],'protectedServicesUnchanged':True,'preservation':checks,'smoke':'PENDING'}),flush=True)
