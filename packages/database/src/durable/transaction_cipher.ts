import { gcm } from '@noble/ciphers/aes';
import type { SqlDriver } from './sql_kv_engine';

const utf8 = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const prefix = 'jv1:';

function base64(bytes: Uint8Array) {
  let result = '';
  for (let i = 0; i < bytes.length; i += 16384) result += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(result);
}

// Index columns remain queryable. Bind encrypted payloads to their database and row.
export class TransactionCipher {
  constructor(private readonly scope: string, private readonly key: Uint8Array) {}

  seal(value: string, ...address: string[]): string {
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const aad = utf8.encode(JSON.stringify([this.scope, ...address]));
    return prefix + base64(nonce) + base64(gcm(this.key, nonce, aad).encrypt(utf8.encode(value)));
  }

  open(value: string, ...address: string[]): string {
    if (!value.startsWith(prefix)) throw new Error('Encrypted record required');
    const bytes = Uint8Array.from(atob(value.slice(prefix.length)), c => c.charCodeAt(0));
    const aad = utf8.encode(JSON.stringify([this.scope, ...address]));
    return decoder.decode(gcm(this.key, bytes.subarray(0, 12), aad).decrypt(bytes.subarray(12)));
  }

  initialize(db: SqlDriver) {
    db.exec('PRAGMA secure_delete = ON');
    db.exec('CREATE TABLE IF NOT EXISTS storage_protection (id INTEGER PRIMARY KEY, check_value TEXT NOT NULL)');
    const marker = db.all('SELECT check_value FROM storage_protection WHERE id = 1')[0];
    if (marker) {
      if (this.open(String(marker.check_value), 'marker') !== 'v1') throw new Error('Storage key mismatch');
      return;
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const row of db.all('SELECT key, value FROM kv')) {
        db.run('UPDATE kv SET value = ? WHERE key = ?', [this.seal(String(row.value), 'kv', String(row.key)), row.key]);
      }
      for (const row of db.all('SELECT coll, id, json FROM rows')) {
        db.run('UPDATE rows SET json = ? WHERE coll = ? AND id = ?',
          [this.seal(String(row.json), 'rows', String(row.coll), String(row.id)), row.coll, row.id]);
      }
      for (const row of db.all('SELECT id, result FROM local_commands')) {
        db.run('UPDATE local_commands SET result = ? WHERE id = ?', [this.seal(String(row.result), 'commands', String(row.id)), row.id]);
      }
      db.run('INSERT INTO storage_protection (id, check_value) VALUES (1, ?)', [this.seal('v1', 'marker')]);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}

type Wrapped = { wrappingKey: CryptoKey; iv: Uint8Array<ArrayBuffer>; body: ArrayBuffer };

// The synchronous SQL transaction needs a working key in worker memory. Keep only
// its wrapped form and a non-exportable wrapping key in a separate IndexedDB.
export async function transactionCipher(scope: string): Promise<TransactionCipher> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('jamanvaar-transaction-keys-v1', 1);
    req.onupgradeneeded = () => { req.result.createObjectStore('keys'); req.result.createObjectStore('migration-recovery'); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = req.onblocked = () => reject(new Error('Key store unavailable'));
  });
  const aad = utf8.encode(scope);
  try {
    const get = () => new Promise<Wrapped | undefined>((resolve, reject) => {
      const req = db.transaction('keys').objectStore('keys').get(scope);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    let entry = await get();
    if (entry && !entry.wrappingKey) throw new Error('Use the deployed storage format with its matching device key; no replacement key was generated');
    if (!entry) {
      const wrappingKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, wrappingKey, crypto.getRandomValues(new Uint8Array(32)));
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('keys', 'readwrite', { durability: 'strict' });
        tx.objectStore('keys').add({ wrappingKey, iv, body }, scope);
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
      entry = await get();
    }
    if (!entry) throw new Error('Could not verify device key');
    const raw = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: entry.iv, additionalData: aad }, entry.wrappingKey, entry.body);
    return new TransactionCipher(scope, new Uint8Array(raw));
  } finally { db.close(); }
}
