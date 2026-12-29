// Read-only HTTPS checks and fresh, unregistered browser profiles on the release.
const fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'../..'),origin='https://system.kelviontech.in';
const report=process.env.JAMANVAAR_LIVE_SMOKE_REPORT || path.join(root,'docs/reports/production-readiness-2026-12-28/post-deployment-smoke.json');
const privateDir=path.join(root,'.jamanvaar','production-smoke-'+Date.now());fs.mkdirSync(privateDir,{recursive:true});
const checks=[];let browser;
function check(name,pass,evidence={}){checks.push({name,status:pass?'PASS':'FAIL',evidence});if(!pass)throw Error(name);}
async function main(){
 for(const [route,status,method,body,token]of[
  ['/api/v1/health',200,'GET'],['/api/v1/platform/me',401,'GET'],['/api/v1/tenant/me',401,'GET'],
  ['/api/v1/platform/me',401,'GET',null,'invalid-readiness-token'],
  ['/api/v1/platform-auth/refresh',401,'POST',{}],['/api/v1/tenant-auth/refresh',401,'POST',{}],
  ['/api/v1/platform-auth/login',400,'POST',{}],['/api/v1/platform-auth/verify-otp',400,'POST',{}]
 ]){
  const r=await fetch(origin+route,{method,headers:{...(body?{'Content-Type':'application/json'}:{}),...(token?{Authorization:'Bearer '+token}:{})},body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(15000)});
  check(`${method} ${route}${token?' rejects invalid token':''}`,r.status===status,{status:r.status,expected:status});await r.arrayBuffer();
 }
 const redirect=await fetch('http://system.kelviontech.in/',{redirect:'manual',signal:AbortSignal.timeout(15000)});
 check('Plain HTTP redirects to HTTPS',[301,302,307,308].includes(redirect.status)&&redirect.headers.get('location')?.startsWith(origin),{status:redirect.status});
 browser=await chromium.launch({headless:true});
 for(const [app,route,storage]of[['super-admin','/',false],['pos','/pos/',true],['pos-admin','/restaurant-admin/',true],['captain','/captain/',true],['kds','/kds/',true],['kiosk','/kiosk/',true],['qr-guest','/q/readiness-invalid-token',false]]){
  const context=await browser.newContext({viewport:{width:1440,height:960}});const p=await context.newPage();const errors=[];
  p.on('pageerror',e=>errors.push(e.name));
  await p.addInitScript(()=>{window.__readinessCsp=[];addEventListener('securitypolicyviolation',e=>window.__readinessCsp.push(e.effectiveDirective));});
  try{
   const response=await p.goto(origin+route,{waitUntil:'domcontentloaded',timeout:45000});
   check(`${app}: deployed route loads`,response?.status()===200,{status:response?.status()});
   const headers=await response.allHeaders();
   check(`${app}: nosniff response header`,!!headers['x-content-type-options']&&headers['x-content-type-options'].split(',').every(value=>value.trim()==='nosniff'));
   if(storage){
    check(`${app}: deployed CSP includes SQLite WASM and worker rules`,headers['content-security-policy']?.includes("'wasm-unsafe-eval'")&&headers['content-security-policy']?.includes('worker-src'));
    await p.waitForFunction(()=>!!window.__jamanvaarStorage,null,{timeout:35000});
    const state=await p.evaluate(async()=>{
     await window.__jamanvaarStorage.flush();
     const healthy=window.__jamanvaarStorage.health().ok;
     const db=await new Promise((ok,no)=>{const r=indexedDB.open('jamanvaar-transaction-keys-v1',1);r.onsuccess=()=>ok(r.result);r.onerror=()=>no(Error('Key database unavailable'));});
     const keyCount=await new Promise((ok,no)=>{const r=db.transaction('keys','readonly').objectStore('keys').count();r.onsuccess=()=>ok(r.result);r.onerror=no;});db.close();
     return{healthy,keyCount,cspViolations:window.__readinessCsp.filter(x=>/script-src|worker-src/.test(x)).length};
    });
    check(`${app}: actual production SQLite worker and encrypted key store open`,state.healthy&&state.keyCount>0&&state.cspViolations===0,{storageHealthy:state.healthy,keyCount:state.keyCount,scriptOrWorkerViolations:state.cspViolations});
   }
   await p.waitForTimeout(1200);
   check(`${app}: browser has no uncaught JavaScript errors`,errors.length===0,{uncaughtErrors:errors.length});
   await p.screenshot({path:path.join(privateDir,app+'.png'),fullPage:true});
  }finally{await context.close();}
 }
}
main().catch(()=>{process.exitCode=1;}).finally(async()=>{if(browser)await browser.close();const result={status:checks.some(x=>x.status==='FAIL')||process.exitCode?'FAIL':'PASS',origin,checkedAt:new Date().toISOString(),scope:'Unauthenticated HTTPS/guard checks and fresh unregistered production browser profiles; no existing device profiles or customer data modified',checks};fs.writeFileSync(report,JSON.stringify(result,null,2));console.log(JSON.stringify({status:result.status,passed:checks.filter(x=>x.status==='PASS').length,failed:checks.filter(x=>x.status==='FAIL').map(x=>x.name)}));});
