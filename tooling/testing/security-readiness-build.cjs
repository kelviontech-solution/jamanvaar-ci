// Build/typecheck the five affected browser terminals without running unrelated
// prebuild asset-generation scripts. Build logs stay in the private QA directory.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..');
const dir=fs.readFileSync(path.join(root,'.jamanvaar/security-readiness-current.txt'),'utf8').trim();
const results=[];
for(const [name,relative]of Object.entries({pos:'apps/restaurant-system/pos',admin:'apps/restaurant-system/pos-admin',captain:'apps/restaurant-system/captain',kds:'apps/restaurant-system/kds',kiosk:'apps/kiosk-system/kiosk-user'})){
  const fd=fs.openSync(path.join(dir,`build-${name}.log`),'w',0o600),cwd=path.join(root,relative);
  let result=spawnSync(process.execPath,[path.join(root,'node_modules/typescript/bin/tsc'),'-p',path.join(cwd,'tsconfig.json'),'--pretty','false'],{cwd,windowsHide:true,stdio:['ignore',fd,fd]});
  const typecheck=result.status===0;
  if(typecheck)result=spawnSync(process.execPath,[path.join(root,'node_modules/vite/bin/vite.js'),'build'],{cwd,env:{...process.env,VITE_CLOUD_API_BASE_URL:'http://localhost:4010',VITE_API_BASE_URL:'http://localhost:4010'},windowsHide:true,stdio:['ignore',fd,fd]});
  fs.closeSync(fd);
  const pass=typecheck&&result.status===0;
  results.push({application:name,status:pass?'PASS':'FAIL',typecheck,build:pass,indexSha256:pass?crypto.createHash('sha256').update(fs.readFileSync(path.join(cwd,'dist/index.html'))).digest('hex'):null,testApi:'loopback isolated QA'});
  console.log(`${pass?'PASS':'FAIL'}: ${name} typecheck and browser build`);
  if(!pass)process.exitCode=1;
}
fs.writeFileSync(path.join(root,'docs/reports/production-readiness-2026-12-28/build-checks.json'),JSON.stringify(results,null,2));
