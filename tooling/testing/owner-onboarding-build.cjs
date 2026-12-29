// Typecheck and build reviewed browser apps; no deployment or native packaging.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),dir=fs.readFileSync(path.join(root,'.jamanvaar/owner-onboarding-current.txt'),'utf8').trim(),results=[];
for(const [name,relative]of Object.entries({pos:'apps/restaurant-system/pos',admin:'apps/restaurant-system/pos-admin',captain:'apps/restaurant-system/captain',kds:'apps/restaurant-system/kds',kiosk:'apps/kiosk-system/kiosk-user',superAdmin:'cloud/super-admin-web'})){
 const cwd=path.join(root,relative),fd=fs.openSync(path.join(dir,`final-build-${name}.log`),'w',0o600);
 let r=spawnSync(process.execPath,[path.join(root,'node_modules/typescript/bin/tsc'),'--noEmit','-p',path.join(cwd,'tsconfig.json')],{cwd,windowsHide:true,stdio:['ignore',fd,fd]});const typecheck=r.status===0;
 if(typecheck)r=spawnSync(process.execPath,[path.join(root,'node_modules/vite/bin/vite.js'),'build'],{cwd,env:{...process.env,VITE_CLOUD_API_BASE_URL:'http://localhost:4010',VITE_API_BASE_URL:'http://localhost:4010'},windowsHide:true,stdio:['ignore',fd,fd]});fs.closeSync(fd);
 const pass=typecheck&&r.status===0;results.push({application:name,status:pass?'PASS':'FAIL',typecheck,build:pass,indexSha256:pass?crypto.createHash('sha256').update(fs.readFileSync(path.join(cwd,'dist/index.html'))).digest('hex'):null,apiTarget:'Isolated loopback QA; not a production release image'});console.log(`${pass?'PASS':'FAIL'}: ${name} typecheck and browser build`);if(!pass)process.exitCode=1;
}
fs.writeFileSync(path.join(root,'docs/reports/owner-onboarding-2026-12-28/build-checks.json'),JSON.stringify(results,null,2));
