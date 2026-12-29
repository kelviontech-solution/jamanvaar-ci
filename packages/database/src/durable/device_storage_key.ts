// Keys and encrypted migration recovery files are separate from the SQLite file.
// Never replace a missing key for a database that already has an encrypted format.
const DATABASE='jamanvaar-transaction-keys-v1';
export interface DeviceStorageKey { id: string; bytes: Uint8Array }
function open(): Promise<IDBDatabase> {
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open(DATABASE,1);
    request.onupgradeneeded=()=>{request.result.createObjectStore('keys');request.result.createObjectStore('migration-recovery');};
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(new Error('LOCAL_STORAGE_KEY_STORE_UNAVAILABLE: Existing storage was preserved.'));
    request.onblocked=()=>reject(new Error('LOCAL_STORAGE_KEY_STORE_BLOCKED: Close older application windows.'));
  });
}
export async function deviceStorageKey(scope: string, allowCreate: boolean): Promise<DeviceStorageKey> {
  const db=await open();
  try {
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction('keys',allowCreate?'readwrite':'readonly',allowCreate?{durability:'strict'}:undefined), store=tx.objectStore('keys');
      let result: DeviceStorageKey | undefined;
      const request=store.get(scope);
      request.onsuccess=()=>{
        result=request.result;
        if(!result&&allowCreate) {
          result={id:crypto.randomUUID(),bytes:crypto.getRandomValues(new Uint8Array(32))};
          store.add(result,scope);
        }
      };
      tx.oncomplete=()=>{
        if(!result || typeof result.id!=='string' || !(result.bytes instanceof Uint8Array) || result.bytes.length!==32) reject(new Error('LOCAL_STORAGE_KEY_MISSING: Restore the matching IndexedDB key. Do not clear or replace this database.'));
        else resolve(result);
      };
      tx.onerror=tx.onabort=()=>reject(new Error('LOCAL_STORAGE_KEY_STORE_FAILED: Existing storage was preserved.'));
    });
  } finally { db.close(); }
}
export async function saveMigrationRecovery(scope: string, keyId: string, encrypted: string): Promise<string> {
  const db=await open(), id=scope+':'+crypto.randomUUID();
  try {
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction('migration-recovery','readwrite',{durability:'strict'});
      tx.objectStore('migration-recovery').add({scope,keyId,encrypted,createdAt:Date.now()},id);
      tx.oncomplete=()=>resolve();tx.onerror=tx.onabort=()=>reject(new Error('LOCAL_STORAGE_RECOVERY_SAVE_FAILED: Migration did not start.'));
    });
    return await new Promise<string>((resolve,reject)=>{
      const tx=db.transaction('migration-recovery','readonly');
      const request=tx.objectStore('migration-recovery').get(id);
      tx.oncomplete=()=>request.result?.encrypted?resolve(request.result.encrypted):reject(new Error('LOCAL_STORAGE_RECOVERY_READBACK_FAILED: Migration did not start.'));
      tx.onerror=tx.onabort=()=>reject(new Error('LOCAL_STORAGE_RECOVERY_READBACK_FAILED: Migration did not start.'));
    });
  } finally { db.close(); }
}
