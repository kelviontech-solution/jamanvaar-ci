import { gcm } from '@noble/ciphers/aes';
import { SqlKvEngine, type SqlDriver, type StorageCipher } from './sql_kv_engine';

const PREFIX = 'jvtx1:';
const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8', { fatal: true });
function encode(bytes: Uint8Array): string {
  let text='';
  for(let i=0;i<bytes.length;i+=16384) text+=String.fromCharCode(...bytes.subarray(i,i+16384));
  return btoa(text);
}
function decode(text: string): Uint8Array {
  return Uint8Array.from(atob(text), c=>c.charCodeAt(0));
}

/** Record bodies are encrypted; lookup keys, row IDs/order and request hashes
 * remain structural metadata. The device key lives in IndexedDB, not SQLite.
 * Full-profile theft still requires OS disk/profile protection. */
export class TransactionCipher implements StorageCipher {
  constructor(private readonly key: Uint8Array, readonly keyId: string, private readonly scope: string) {
    if(key.length!==32 || !keyId || !scope) throw new Error('LOCAL_STORAGE_KEY_INVALID: A matching 32-byte device key is required.');
  }
  private aad(context: string[]) { return encoder.encode(JSON.stringify(['jamanvaar-transactions',1,this.scope,...context])); }
  encode(text: string, context: string[]): string {
    const iv=globalThis.crypto.getRandomValues(new Uint8Array(12));
    const sealed=gcm(this.key,iv,this.aad(context)).encrypt(encoder.encode(text));
    const bytes=new Uint8Array(iv.length+sealed.length);bytes.set(iv);bytes.set(sealed,iv.length);
    return PREFIX+encode(bytes);
  }
  decode(text: string, context: string[]): string {
    try {
      if(!text.startsWith(PREFIX)) throw Error();
      const raw=decode(text.slice(PREFIX.length));
      if(raw.length<28) throw Error();
      return decoder.decode(gcm(this.key,raw.subarray(0,12),this.aad(context)).decrypt(raw.subarray(12)));
    } catch { throw new Error('LOCAL_STORAGE_AUTHENTICATION_FAILED: Matching keys and intact records are required. Existing data was preserved.'); }
  }
}

export function storageEncryptionFormat(driver: SqlDriver): Record<string,unknown> | undefined {
  if(driver.all("SELECT name FROM sqlite_master WHERE type='table' AND name='storage_protection'").length && driver.all('SELECT id FROM storage_protection WHERE id=1').length) throw new Error('LOCAL_STORAGE_LEGACY_FORMAT_REQUIRES_RECOVERY: Preserve the original key and database. Automatic format replacement was stopped.');
  const exists=driver.all("SELECT name FROM sqlite_master WHERE type='table' AND name='local_storage_format'").length;
  const format=exists?driver.all('SELECT version,key_id,scrubbed FROM local_storage_format WHERE id=1')[0]:undefined;
  if(!format){
    for(const [table,column]of [['kv','value'],['rows','json'],['local_commands','result']]){
      if(driver.all("SELECT name FROM sqlite_master WHERE type='table' AND name=?",[table]).length&&driver.all(`SELECT 1 FROM ${table} WHERE substr(${column},1,6)=? LIMIT 1`,[PREFIX]).length)throw new Error('LOCAL_STORAGE_FORMAT_MISSING: Encrypted records exist. Preserve the matching keys and database; migration was stopped.');
    }
  }
  return format;
}

/** The caller owns the exclusive database lock. Persist and read back an encrypted
 * complete recovery file before this function writes any transaction bodies. */
export async function openEncryptedEngine(driver: SqlDriver, cipher: StorageCipher, scope: string, saveBackup: (body: string)=>Promise<string>): Promise<SqlKvEngine> {
  driver.exec('PRAGMA secure_delete=ON');
  let format=storageEncryptionFormat(driver);
  if(!format) {
    const legacy=new SqlKvEngine(driver);legacy.init();
    const snapshot=legacy.exportRecovery(scope);
    const serialized=JSON.stringify(snapshot);
    const backup=cipher.encode(serialized,['pre-migration-recovery']);
    const readBack=await saveBackup(backup);
    if(cipher.decode(readBack,['pre-migration-recovery'])!==serialized) throw new Error('LOCAL_STORAGE_RECOVERY_UNVERIFIED: Migration stopped before changing existing records.');
    driver.exec('BEGIN IMMEDIATE');
    try {
      // Recheck under the write lock: an out-of-band writer invalidates the
      // protected snapshot, so conversion must stop rather than lose its writes.
      const commands=driver.all('SELECT id,fingerprint,result FROM local_commands ORDER BY id').map(r=>({operationId:String(r.id),requestFingerprint:String(r.fingerprint),result:String(r.result)}));
      if(JSON.stringify(legacy.loadAll())!==JSON.stringify(snapshot.values)||JSON.stringify(commands)!==JSON.stringify(snapshot.commands)) throw new Error('LOCAL_STORAGE_CHANGED_DURING_MIGRATION: Close older app windows and retry.');
      for(const r of driver.all('SELECT key,value FROM kv')) driver.run('UPDATE kv SET value=? WHERE key=?',[cipher.encode(String(r.value),['kv',String(r.key)]),r.key]);
      for(const r of driver.all('SELECT coll,id,json FROM rows')) driver.run('UPDATE rows SET json=? WHERE coll=? AND id=?',[cipher.encode(String(r.json),['row',String(r.coll),String(r.id)]),r.coll,r.id]);
      for(const r of driver.all('SELECT id,result FROM local_commands')) driver.run('UPDATE local_commands SET result=? WHERE id=?',[cipher.encode(String(r.result),['command',String(r.id)]),r.id]);
      driver.run('INSERT INTO local_storage_format(id,version,key_id,scrubbed) VALUES(1,1,?,0)',[cipher.keyId]);
      driver.exec('COMMIT');
    } catch(error) { try{driver.exec('ROLLBACK');}catch{} throw error; }
    format=storageEncryptionFormat(driver);
  }
  if(format?.version!==1 || format.key_id!==cipher.keyId) throw new Error('LOCAL_STORAGE_KEY_MISMATCH: Keep the matching IndexedDB key with this SQLite database.');
  const engine=new SqlKvEngine(driver,cipher);engine.init();
  // Authenticate scalars and replay records too before exposing a usable store.
  engine.exportRecovery(scope);
  if(!format.scrubbed) {
    driver.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    driver.exec('VACUUM');
    driver.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    driver.run('UPDATE local_storage_format SET scrubbed=1 WHERE id=1');
  }
  return engine;
}
