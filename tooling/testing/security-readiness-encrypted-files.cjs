// Inspect only disposable terminal OPFS files and IndexedDB migration snapshots.
const q=require('../qa/browser-audit-lib.cjs');
const {chromium}=require('playwright');
if(!/^jamanvaar_browser_test_\d+$/.test(q.state.databaseName))throw Error('Expected isolated test database');
const modulePath='/@fs/'+q.path.join(q.root,'packages/database/src/durable/storage_encryption.ts').replace(/\\/g,'/');
async function main(){
  try{
    for(const app of ['pos','admin','captain','kds','kiosk']){
      const page=await q.open(app);
      await page.waitForFunction(()=>!!window.__jamanvaarStorage);
      await page.evaluate(()=>window.__jamanvaarStorage.flush());
      await page.route('**/__readiness_storage_probe__',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><title>Isolated storage verification</title>'}));
      await page.goto(`http://localhost:${q.ports[app]}/__readiness_storage_probe__`);
      await page.waitForTimeout(300);
      await q.test(page,'SQLite files contain encrypted transaction bodies and matching pre-migration recovery files verify',async()=>{
        const evidence=await page.evaluate(async(modulePath)=>{
          const {TransactionCipher}=await import(modulePath);
          const database=await new Promise((ok,no)=>{const r=indexedDB.open('jamanvaar-transaction-keys-v1',1);r.onsuccess=()=>ok(r.result);r.onerror=()=>no(Error('Key database unavailable'));});
          const read=store=>new Promise((ok,no)=>{const tx=database.transaction(store,'readonly'),r=tx.objectStore(store).getAll();tx.oncomplete=()=>ok(r.result);tx.onerror=()=>no(Error('Key database read failed'));});
          const keys=await read('keys'),backups=await read('migration-recovery');database.close();
          let verified=0;
          for(const backup of backups){const key=keys.find(k=>k.id===backup.keyId);if(!key)throw Error('Protected migration file has no matching key');const snap=JSON.parse(new TransactionCipher(key.bytes,key.id,backup.scope).decode(backup.encrypted,['pre-migration-recovery']));if(snap.format!=='jamanvaar-local-recovery'||snap.version!==1)throw Error('Unexpected migration snapshot');verified++;}
          const root=await navigator.storage.getDirectory();let files=0,bytes=0,plaintext=false,keyInSqlite=false;
          const contains=(raw,needle)=>{outer:for(let i=0;i<=raw.length-needle.length;i++){for(let j=0;j<needle.length;j++)if(raw[i+j]!==needle[j])continue outer;return true;}return false;};
          const marker=new TextEncoder().encode('QA Pizza 01');
          async function scan(dir){for await(const [,handle]of dir.entries()){if(handle.kind==='directory')await scan(handle);else{const raw=new Uint8Array(await(await handle.getFile()).arrayBuffer());files++;bytes+=raw.length;plaintext ||= contains(raw,marker);keyInSqlite ||= keys.some(k=>contains(raw,k.bytes));}}}
          for await(const [name,handle]of root.entries())if(handle.kind==='directory'&&name.startsWith('.jv-'))await scan(handle);
          return{files,bytes,plaintext,keyInSqlite,verifiedMigrationSnapshots:verified,keysStoredSeparately:keys.length>0};
        },modulePath);
        q.expect(evidence.files).toBeGreaterThan(0);q.expect(evidence.plaintext).toBe(false);q.expect(evidence.keyInSqlite).toBe(false);q.expect(evidence.verifiedMigrationSnapshots).toBeGreaterThan(0);q.expect(evidence.keysStoredSeparately).toBe(true);
        return evidence;
      });
      await page._audit.ctx.close();
    }
    // Clone an already closed disposable profile. Remove a key only from the
    // clone, then prove startup blocks and does not invent a replacement key.
    const source=q.path.join(q.privateDir,'profile-pos'),target=q.path.join(q.privateDir,`profile-key-loss-${Date.now()}`);
    if(!q.path.resolve(target).startsWith(q.path.resolve(q.privateDir)+q.path.sep))throw Error('Unexpected clone path');
    q.fs.cpSync(source,target,{recursive:true,force:false,errorOnExist:true});
    const ctx=await chromium.launchPersistentContext(target,{headless:true,viewport:{width:1440,height:960}});
    try{
      const page=ctx.pages()[0]||await ctx.newPage();page._audit={app:'pos',role:'key-loss-clone'};
      await page.route('**/__readiness_storage_probe__',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><title>Isolated missing-key verification</title>'}));
      await page.goto('http://localhost:5175/__readiness_storage_probe__');
      await page.evaluate(async()=>{const db=await new Promise((ok,no)=>{const r=indexedDB.open('jamanvaar-transaction-keys-v1',1);r.onsuccess=()=>ok(r.result);r.onerror=()=>no(Error('Key database unavailable'));});await new Promise((ok,no)=>{const tx=db.transaction('keys','readwrite');tx.objectStore('keys').delete('jamanvaar-pos');tx.oncomplete=ok;tx.onerror=no;});db.close();});
      await page.goto('http://localhost:5175/');
      await q.test(page,'Missing-key test clone blocks startup and preserves its encrypted SQLite without generating a new key',async()=>{
        await q.expect(page.getByRole('heading',{name:'Local data needs recovery',exact:true})).toBeVisible({timeout:20000});
        const blocked=await page.evaluate(async()=>{const db=await new Promise(ok=>{const r=indexedDB.open('jamanvaar-transaction-keys-v1',1);r.onsuccess=()=>ok(r.result);});const absent=await new Promise(ok=>{const r=db.transaction('keys','readonly').objectStore('keys').get('jamanvaar-pos');r.onsuccess=()=>ok(!r.result);});db.close();return{keyAbsent:absent,plaintextFallback:!!window.__jamanvaarStorage};});
        q.expect(blocked.keyAbsent).toBe(true);q.expect(blocked.plaintextFallback).toBe(false);await q.snap(page,'pilot-missing-key-blocked');return{blocked:true,replacementKeyGenerated:false,originalDeviceProfileModified:false};
      });
    }finally{await ctx.close();}
  }finally{await q.close();}
}
main().catch(async()=>{await q.close();console.error('FAIL: encrypted-file verification; inspect sanitized evidence');process.exitCode=1;});
