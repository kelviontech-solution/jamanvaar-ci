// Build an immutable source archive from the base commit plus only this release's
// reviewed files. User worktree edits and ignored QA secrets are not swept in.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),privateDir=fs.readFileSync(path.join(root,'.jamanvaar/security-readiness-current.txt'),'utf8').trim();
const stamp=new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z');
const reuse=process.argv.includes('--reuse');
const previous=reuse?fs.readdirSync(privateDir).filter(n=>/^release-source-\d{8}T\d{6}Z$/.test(n)).sort().at(-1):null;
const source=previous?path.join(privateDir,previous):path.join(privateDir,'release-source-'+stamp);if(!previous)fs.mkdirSync(source,{recursive:false});
const baseline=path.join(privateDir,'release-baseline-'+stamp+'.tar'),archive=path.join(privateDir,'release-'+stamp+'.zip');
if(!previous){execFileSync('git',['archive','--format=tar','--output',baseline,'HEAD','.dockerignore','.gitignore','package.json','package-lock.json','tsconfig.json','vitest.config.ts','apps','assets','cloud','nginx','packages','tooling','tests'],{cwd:root,windowsHide:true,stdio:['ignore','ignore','pipe']});
execFileSync('tar',['-xf',baseline,'-C',source],{windowsHide:true,stdio:['ignore','ignore','pipe']});}
const overlay=[
 '.dockerignore','vitest.config.ts','docker-compose.yml','docker-compose.migrate.yml','cloud/api/entrypoint.sh','cloud/api/src/modules/notifications/email.service.ts',
 ...['pos','pos-admin','captain','kds'].map(x=>`apps/restaurant-system/${x}/src/main.tsx`),'apps/kiosk-system/kiosk-user/src/main.tsx',
 ...['apps/restaurant-system/pos','apps/restaurant-system/pos-admin','apps/restaurant-system/captain','apps/restaurant-system/kds','apps/kiosk-system/kiosk-user'].flatMap(x=>['Dockerfile','nginx.conf','index.html'].map(f=>x+'/'+f)),
 'nginx/terminal-security-headers.conf','nginx/qr-security-headers.conf',
 ...['sql_kv_engine','storage_encryption','device_storage_key','sqlite_worker','worker_backend','browser_boot'].map(x=>`packages/database/src/durable/${x}.ts`),
 ...['db-backup.sh','db-backup-helper.cjs','deploy.sh','split-database-roles.sql','configure-r2-secrets.ps1'].map(x=>'tooling/deployment/'+x),
 ...['browser-audit-activate-terminals.cjs','browser-audit-cross-app.cjs','browser-audit-lib.cjs','browser-audit-runtime.cjs','browser-audit-server.cjs'].map(x=>'tooling/qa/'+x),
 'tests/transaction_storage_encryption.test.ts','tests/database_backup_storage.test.ts'
];
const hashes={};
for(const file of overlay){const target=path.join(source,file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(path.join(root,file),target);hashes[file]=crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex');}
if(fs.existsSync(path.join(source,'.jamanvaar'))||fs.existsSync(path.join(source,'.env'))||fs.existsSync(path.join(source,'cloud/api/.env')))throw Error('Private state must never enter the release archive');
const manifest={baseCommit:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),createdAt:new Date().toISOString(),overlay:hashes,sourceArchive:path.basename(archive)};
fs.writeFileSync(path.join(source,'release-manifest.json'),JSON.stringify(manifest,null,2));
execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',"Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory($env:READINESS_SOURCE_PATH,$env:READINESS_ARCHIVE_PATH,[System.IO.Compression.CompressionLevel]::Fastest,$false)"],{env:{...process.env,READINESS_SOURCE_PATH:source,READINESS_ARCHIVE_PATH:archive},windowsHide:true,stdio:['ignore','ignore','pipe']});
manifest.archiveSha256=crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
fs.writeFileSync(path.join(root,'docs/reports/production-readiness-2026-12-28/candidate-source.json'),JSON.stringify(manifest,null,2));
fs.writeFileSync(path.join(privateDir,'release-archive-current.txt'),archive);
console.log(`PASS: immutable release archive prepared (${fs.statSync(archive).size} bytes), sha256=${manifest.archiveSha256}`);
