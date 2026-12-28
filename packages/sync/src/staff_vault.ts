// Only an opaque version marker goes into Web Storage. Removing it synchronously
// invalidates a pending save, even if the window closes before IDB cleanup.
type Envelope = { key: CryptoKey; iv: Uint8Array<ArrayBuffer>; body: ArrayBuffer; version: string };
const encode = (text: string) => new TextEncoder().encode(text);

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('jamanvaar-staff-v1', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('proofs');
    request.onblocked = request.onerror = () => reject(new Error('Local vault unavailable'));
    request.onsuccess = () => resolve(request.result);
  });
}

async function access(scope: string, write?: Envelope | null): Promise<Envelope | undefined> {
  const db = await database();
  try {
    return await new Promise<Envelope | undefined>((resolve, reject) => {
      const tx = db.transaction('proofs', write === undefined ? 'readonly' : 'readwrite');
      const store = tx.objectStore('proofs');
      const request = store.get(scope);
      request.onsuccess = () => {
        if (write === undefined) return;
        const marker = localStorage.getItem(scope);
        if (write && marker === write.version) store.put(write, scope);
        else if (!write && !marker) store.delete(scope);
      };
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

export async function persistProof(scope: string, value: string | undefined): Promise<void> {
  localStorage.removeItem(scope);
  if (!value) { await access(scope, null); return; }
  const version = crypto.randomUUID();
  localStorage.setItem(scope, version);
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encode(scope + version) }, key, encode(value));
  await access(scope, { version, key, iv, body });
}

export async function restoreProof(scope: string): Promise<string | undefined> {
  const version = localStorage.getItem(scope);
  if (!version) return;
  const item = await access(scope);
  if (!item || item.version !== version) return;
  const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: item.iv, additionalData: encode(scope + version) }, item.key, item.body);
  if (localStorage.getItem(scope) === version) return new TextDecoder().decode(bytes);
}
