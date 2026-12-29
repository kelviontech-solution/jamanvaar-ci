import {afterEach,describe,it,expect} from 'vitest';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {NodeSqliteDriver} from '../packages/database/src/durable/node_driver';
import {SqlKvEngine,type SqlDriver,type DurableCommand} from '../packages/database/src/durable/sql_kv_engine';
import {TransactionCipher,openEncryptedEngine,storageEncryptionFormat} from '../packages/database/src/durable/storage_encryption';

const dirs:string[]=[],drivers:SqlDriver[]=[];
function fixture(){const dir=mkdtempSync(join(tmpdir(),'jv-encrypted-storage-'));dirs.push(dir);const file=join(dir,'store.sqlite3'),driver=new NodeSqliteDriver(file);drivers.push(driver);return{file,driver};}
const cipher=(scope='scope')=>new TransactionCipher(randomBytes(32),randomUUID(),scope);
const save=async(body:string)=>body;
const operation:DurableCommand={operationId:'cash-collection',requestFingerprint:'a'.repeat(64),expected:[{key:'orders',value:null}],ops:[{op:'set',key:'orders',value:JSON.stringify([{id:'order-one',note:'PRIVATE_TRANSACTION_BODY_987'}])}],result:JSON.stringify({receipt:'PRIVATE_RECEIPT_BODY_654'})};
afterEach(()=>{for(const d of drivers.splice(0))try{d.close();}catch{}for(const dir of dirs.splice(0)){if(!resolve(dir).startsWith(resolve(tmpdir())+sep+'jv-encrypted-storage-'))throw Error('Unexpected test directory');rmSync(dir,{recursive:true,force:true});}});

describe('transaction storage migration and recovery',()=>{
  it('verifies a protected snapshot before conversion, preserves values/replay and removes plaintext from SQLite bytes',async()=>{
    const {file,driver}=fixture(),old=new SqlKvEngine(driver);old.init();old.applyCommand(operation);
    old.applyBatch([{op:'set',key:'outbox',value:'PRIVATE_PENDING_SALE_321'}]);
    const before=old.exportRecovery('scope'),key=cipher();let protectedFile='';
    const current=await openEncryptedEngine(driver,key,'scope',async body=>{
      expect(old.loadAll()).toEqual(before.values);expect(storageEncryptionFormat(driver)).toBeUndefined();protectedFile=body;return body;
    });
    expect(JSON.parse(key.decode(protectedFile,['pre-migration-recovery']))).toEqual(before);
    expect(current.exportRecovery('scope')).toEqual(before);
    expect(current.applyCommand(operation).outcome).toBe('REPLAYED');
    expect(driver.all('SELECT value FROM kv')[0].value).toMatch(/^jvtx1:/);
    expect(driver.all('SELECT json FROM rows')[0].json).toMatch(/^jvtx1:/);
    expect(driver.all('SELECT result FROM local_commands')[0].result).toMatch(/^jvtx1:/);
    driver.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const raw=readFileSync(file);
    for(const text of ['PRIVATE_TRANSACTION_BODY_987','PRIVATE_RECEIPT_BODY_654','PRIVATE_PENDING_SALE_321'])expect(raw.includes(Buffer.from(text))).toBe(false);
  });
  it('keeps legacy data untouched if writing the protected recovery file fails',async()=>{
    const {driver}=fixture(),old=new SqlKvEngine(driver);old.init();old.applyCommand(operation);
    const before=old.exportRecovery('scope');
    await expect(openEncryptedEngine(driver,cipher(),'scope',async()=>{throw Error('disk full');})).rejects.toThrow('disk full');
    expect(old.exportRecovery('scope')).toEqual(before);expect(storageEncryptionFormat(driver)).toBeUndefined();
  });
  it('refuses unverified read-back before writing any transaction body',async()=>{
    const {driver}=fixture(),old=new SqlKvEngine(driver);old.init();old.applyCommand(operation);
    await expect(openEncryptedEngine(driver,cipher(),'scope',async()=> 'damaged')).rejects.toThrow(/AUTHENTICATION_FAILED/);
    expect(storageEncryptionFormat(driver)).toBeUndefined();expect(old.applyCommand(operation).outcome).toBe('REPLAYED');
  });
  it('rolls back a partial conversion on write failure and can retry without losing replay history',async()=>{
    const {driver}=fixture(),old=new SqlKvEngine(driver);old.init();old.applyCommand(operation);old.applyBatch([{op:'set',key:'config',value:'retained'}]);
    const before=old.exportRecovery('scope');let fail=true;
    const broken:SqlDriver={exec:s=>driver.exec(s),all:(s,p)=>driver.all(s,p),close:()=>driver.close(),run:(s,p)=>{if(fail&&s.startsWith('UPDATE rows'))throw Error('interrupted conversion');driver.run(s,p);}};
    const key=cipher();await expect(openEncryptedEngine(broken,key,'scope',save)).rejects.toThrow('interrupted conversion');
    expect(storageEncryptionFormat(driver)).toBeUndefined();expect(old.exportRecovery('scope')).toEqual(before);
    fail=false;const current=await openEncryptedEngine(driver,key,'scope',save);expect(current.exportRecovery('scope')).toEqual(before);
  });
  it('blocks reopening with a missing, wrong or unsupported key instead of creating a plaintext database',async()=>{
    const {driver}=fixture(),key=cipher();const current=await openEncryptedEngine(driver,key,'scope',save);current.applyCommand(operation);
    expect(()=>new SqlKvEngine(driver).init()).toThrow(/KEY_MISMATCH/);
    await expect(openEncryptedEngine(driver,cipher(),'scope',save)).rejects.toThrow(/KEY_MISMATCH/);
    expect((await openEncryptedEngine(driver,key,'scope',save)).applyCommand(operation).outcome).toBe('REPLAYED');
    driver.run('UPDATE local_storage_format SET version=99 WHERE id=1');
    await expect(openEncryptedEngine(driver,key,'scope',save)).rejects.toThrow(/KEY_MISMATCH/);
  });
  it('authenticates record context and refuses swapped row ciphertext',async()=>{
    const {driver}=fixture(),key=cipher(),current=await openEncryptedEngine(driver,key,'scope',save);
    current.applyBatch([{op:'set',key:'orders',value:JSON.stringify([{id:'one',note:'first'},{id:'two',note:'second'}])}]);
    const rows=driver.all('SELECT id,json FROM rows ORDER BY id');driver.run('UPDATE rows SET json=? WHERE id=?',[rows[0].json,rows[1].id]);
    await expect(openEncryptedEngine(driver,key,'scope',save)).rejects.toThrow(/AUTHENTICATION_FAILED/);
  });
  it('refuses missing format metadata instead of double-encrypting existing ciphertext',async()=>{
    const {driver}=fixture(),key=cipher(),current=await openEncryptedEngine(driver,key,'scope',save);current.applyCommand(operation);
    const before=driver.all('SELECT json FROM rows')[0].json;
    driver.run('DELETE FROM local_storage_format WHERE id=1');
    expect(()=>storageEncryptionFormat(driver)).toThrow(/FORMAT_MISSING/);
    await expect(openEncryptedEngine(driver,cipher(),'scope',save)).rejects.toThrow(/FORMAT_MISSING/);
    expect(driver.all('SELECT json FROM rows')[0].json).toBe(before);
  });
  it('restores logical records and operation history into a new encrypted target with its own key',async()=>{
    const source=fixture(),original=await openEncryptedEngine(source.driver,cipher('source'),'scope',save);original.applyCommand(operation);
    const snapshot=original.exportRecovery('scope'),target=fixture(),replacement=await openEncryptedEngine(target.driver,cipher('replacement'),'scope',save);
    replacement.restoreRecovery(snapshot,'scope');expect(replacement.exportRecovery('scope')).toEqual(snapshot);expect(replacement.applyCommand(operation).outcome).toBe('REPLAYED');
    expect(target.driver.all('SELECT json FROM rows')[0].json).toMatch(/^jvtx1:/);
  });
  it('preserves incremental writes and encrypts new values and new operation results',async()=>{
    const {driver}=fixture(),current=await openEncryptedEngine(driver,cipher(),'scope',save);current.applyCommand(operation);
    const before=driver.all('SELECT json FROM rows')[0].json;
    current.applyBatch(operation.ops);expect(current.lastRowWrites).toBe(0);expect(driver.all('SELECT json FROM rows')[0].json).toBe(before);
    current.applyBatch([{op:'set',key:'orders',value:JSON.stringify([{id:'order-one',note:'edited'}])}]);expect(current.lastRowWrites).toBe(1);expect(driver.all('SELECT json FROM rows')[0].json).not.toBe(before);
  });
});
