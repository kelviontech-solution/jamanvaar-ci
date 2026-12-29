// Test the built terminal bundles with the exact candidate nginx CSP applied to
// documents AND worker assets. Fresh loopback profiles never reach production.
const http=require('node:http'),crypto=require('node:crypto');
const {chromium}=require('playwright');
const q=require('../qa/browser-audit-lib.cjs');
const apps={pos:['/pos/','apps/restaurant-system/pos'],admin:['/restaurant-admin/','apps/restaurant-system/pos-admin'],captain:['/captain/','apps/restaurant-system/captain'],kds:['/kds/','apps/restaurant-system/kds'],kiosk:['/kiosk/','apps/kiosk-system/kiosk-user']};
const policy=q.fs.readFileSync(q.path.join(q.root,'nginx/terminal-security-headers.conf'),'utf8');
const headers=Object.fromEntries([...policy.matchAll(/add_header ([\w-]+) "([^"]+)" always;/g)].map(m=>[m[1],m[2]]));
const adminHeaders=Object.fromEntries([...require('../deployment/render-admin-csp.cjs').renderAdminHeaders().matchAll(/add_header ([\w-]+) "([^"]+)" always;/g)].map(m=>[m[1],m[2]]));
const mime={'.html':'text/html','.js':'application/javascript','.css':'text/css','.wasm':'application/wasm','.svg':'image/svg+xml','.woff2':'font/woff2','.ttf':'font/ttf','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg'};
let current;
const server=http.createServer((req,res)=>{
  const [prefix,relative]=apps[current],root=q.path.resolve(q.root,relative,'dist');
  let pathname;try{pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);}catch{res.writeHead(400);return res.end();}
  let part=pathname.startsWith(prefix)?pathname.slice(prefix.length):pathname.replace(/^\//,'');
  if(current==='admin'&&part.startsWith('pos-admin/'))part=part.slice(10);
  let file=q.path.resolve(root,part||'index.html');
  if(!file.startsWith(root+q.path.sep)){res.writeHead(403);return res.end();}
  if(!q.fs.existsSync(file)||q.fs.statSync(file).isDirectory())file=q.path.join(root,'index.html');
  res.writeHead(200,{...(current==='admin'?adminHeaders:headers),'Content-Type':mime[q.path.extname(file)]||'application/octet-stream'});q.fs.createReadStream(file).pipe(res);
});
async function main(){
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;
 try{for(const app of Object.keys(apps)){
   current=app;
   const ctx=await chromium.launchPersistentContext(q.path.join(q.privateDir,`profile-csp-${app}-${Date.now()}`),{headless:true,viewport:{width:1440,height:960}});
   try{
    const page=ctx.pages()[0]||await ctx.newPage();page._audit={app,role:'production-csp'};
    await ctx.route('**/*',route=>{const u=new URL(route.request().url());return u.hostname==='127.0.0.1'&&u.port===String(port)?route.continue():route.abort();});
    await page.addInitScript(()=>{window.__cspViolations=[];addEventListener('securitypolicyviolation',e=>window.__cspViolations.push(e.effectiveDirective));});
    await page.goto(`http://127.0.0.1:${port}${apps[app][0]}`,{waitUntil:'domcontentloaded'});
    await q.test(page,'Production CSP permits the built SQLite worker, WASM and encrypted storage startup',async()=>{
      await page.waitForFunction(()=>!!window.__jamanvaarStorage,null,{timeout:30000});
      const result=await page.evaluate(async()=>{await window.__jamanvaarStorage.flush();return{healthy:window.__jamanvaarStorage.health().ok,violations:window.__cspViolations.filter(d=>/script-src|worker-src|font-src|style-src/.test(d))};});
      q.expect(result.healthy).toBe(true);q.expect(result.violations).toEqual([]);await q.snap(page,`production-csp-${app}`);
      return{encryptedStoreOpened:true,scriptOrWorkerViolations:0,policySha256:crypto.createHash('sha256').update(headers['Content-Security-Policy']).digest('hex'),externalRequestsBlocked:true};
    });
   }finally{await ctx.close();}
 }}finally{await new Promise(r=>server.close(r));await q.close();}
}
main().catch(async()=>{await q.close();server.close();console.error('FAIL: built terminal CSP check; inspect sanitized evidence');process.exitCode=1;});
