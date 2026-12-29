// A small, checksummed overlay on the already transferred source archive. Avoids
// retransferring the unchanged large menu/image library for a config-only fix.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),privateDir=fs.readFileSync(path.join(root,'.jamanvaar/security-readiness-current.txt'),'utf8').trim();
const manifestPath=path.join(root,'docs/reports/production-readiness-2026-12-28/candidate-source.json');
const old=JSON.parse(fs.readFileSync(manifestPath));
const stamp=new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z'),source=path.join(privateDir,'release-patch-source-'+stamp),archive=path.join(privateDir,'release-patch-'+stamp+'.zip');fs.mkdirSync(source);
const files=[...new Set([...Object.keys(old.overlay),'cloud/api/Dockerfile','tooling/deployment/render-admin-csp.cjs','tooling/testing/production-role-rehearsal.sh',...['setup','run','build','email','terminal-pilot','offline-pilot','encrypted-files','csp','package','patch','kiosk-pilot'].map(x=>`tooling/testing/security-readiness-${x}.cjs`)])];
const hashes={};for(const file of files){const target=path.join(source,file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(path.join(root,file),target);hashes[file]=crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex');}
const next={...old,createdAt:new Date().toISOString(),overlay:hashes,patchArchive:path.basename(archive)};delete next.patchSha256;
fs.writeFileSync(path.join(source,'release-manifest.json'),JSON.stringify(next,null,2));
execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',"Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory($env:READINESS_SOURCE_PATH,$env:READINESS_ARCHIVE_PATH,[System.IO.Compression.CompressionLevel]::Fastest,$false)"],{env:{...process.env,READINESS_SOURCE_PATH:source,READINESS_ARCHIVE_PATH:archive},windowsHide:true,stdio:['ignore','ignore','pipe']});
next.patchSha256=crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
fs.writeFileSync(manifestPath,JSON.stringify(next,null,2));fs.writeFileSync(path.join(privateDir,'release-patch-current.txt'),archive);
console.log(`PASS: release overlay prepared (${fs.statSync(archive).size} bytes), sha256=${next.patchSha256}`);
