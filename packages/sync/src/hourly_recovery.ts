import { db, protectRecovery } from '@jamanvaar/database';

const hour = 3600000;
type Labels = Record<number, { closing?: number; update?: boolean }>;
type State = { labels?: Labels; last?: number; message?: string; copies: number[] };
let state: State = { copies: [] };
const listeners = new Set<() => void>();
export const readLocalCopies = () => state;
export function subscribeLocalCopies(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
let currentScope: (() => string | null) | undefined;
function publish(next: State) {
  state = next;
  listeners.forEach((fn) => fn());
}
function openStore(scope: string) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('jamanvaar-hourly-v1-' + scope, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('copies');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function request<T>(op: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    op.onsuccess = () => resolve(op.result);
    op.onerror = () => reject(op.error);
  });
}
const aad = (scope: string, at: number) => new TextEncoder().encode(JSON.stringify([scope, at]));
// The profile-bound key cannot be exported. Only a passphrase-protected file leaves the device.
export async function exportLocalCopy(at: number, passphrase: string) {
  const getScope = currentScope;
  const scope = getScope?.();
  if (!scope || !state.copies.includes(at)) throw new Error('Select a current device copy.');
  const store = await openStore(scope);
  try {
    const item = await request(store.transaction('copies').objectStore('copies').get(at));
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: item.iv, additionalData: aad(scope, at) }, item.key, item.body);
    const snapshot = JSON.parse(new TextDecoder().decode(plain));
    if (snapshot.scope !== db.localRecoveryScope()) throw new Error('Branch changed.');
    const file = await protectRecovery(snapshot, passphrase);
    if (getScope !== currentScope || getScope?.() !== scope) throw new Error('Device changed.');
    return file;
  } finally {
    store.close();
  }
}
let captureUpdate: (() => Promise<boolean>) | undefined;
export async function beforeTerminalUpdate() {
  if (!captureUpdate) return false;
  if (!(await captureUpdate())) throw new Error('Update paused. Finish checkout and check local recovery storage before retrying.');
  return true;
}

export function startLocalCopies(device: () => string | null) {
  const scope = () => {
    const id = device();
    return id ? JSON.stringify([id, db.localRecoveryScope()]) : null;
  };
  currentScope = scope;
  let timer: ReturnType<typeof setTimeout>;
  let previous: string | null = null;
  const live = () => currentScope === scope;
  async function run(update: boolean) {
    clearTimeout(timer);
    let store: IDBDatabase | undefined;
    let delay = 60000;
    try {
      const id = scope();
      if (!live()) return false;
      if (id !== previous) {
        publish({ copies: [] });
        previous = id;
      }
      if (!id) return false;
      store = await openStore(id);
      const read = store.transaction('copies').objectStore('copies');
      const [keys, meta] = await Promise.all([request(read.getAllKeys()), request(read.get('retention'))]);
      if (!live() || id !== scope()) return false;
      const now = Date.now();
      const times = keys.filter((key): key is number => typeof key === 'number').sort((a, b) => b - a);
      const labels: Labels = meta || {};
      const copies = times.filter((at) => at <= now && now - at < (labels[at]?.update ? 720 : labels[at]?.closing ? 168 : 48) * hour);
      const last = copies[0];
      const closed = (db.businessDays || []).reduce((latest, d) => {
        const at = d.status === 'CLOSED' && d.closedAt ? Date.parse(d.closedAt) : 0;
        return at > latest && at <= now && at > now - 168 * hour ? at : latest;
      }, 0);
      const closing = closed && !copies.some((at) => labels[at]?.closing === closed) ? closed : undefined;
      publish({ copies, last, labels });
      if (!update && !closing && last && now - last < hour) {
        delay = hour - (now - last);
        return true;
      }
      const snapshot = await db.exportLocalRecoverySnapshotForAutomaticBackup();
      if (!live() || id !== scope()) return false;
      if (!snapshot) {
        publish({ copies, last, labels, message: 'Local recovery needs SQLite and an idle checkout. Cloud checks continue separately.' });
        return false;
      }
      const plain = new TextEncoder().encode(JSON.stringify(snapshot));
      if (plain.byteLength > 64 * 1024 * 1024) throw new Error('Snapshot exceeds recovery limit');
      const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(id, now) }, key, plain);
      if (!live() || scope() !== id || snapshot.scope !== db.localRecoveryScope()) return false;
      const tx = store.transaction('copies', 'readwrite');
      const bucket = tx.objectStore('copies');
      for (const at of times)
        if (!copies.includes(at)) {
          bucket.delete(at);
          delete labels[at];
        }
      labels[now] = { closing, update };
      bucket.put(labels, 'retention');
      bucket.put({ body, iv, key }, now);
      await new Promise<void>((ok, fail) => {
        tx.oncomplete = () => ok();
        tx.onabort = () => fail(tx.error);
      });
      if (!live() || scope() !== id) return false;
      publish({ last: now, copies: [now, ...copies], labels });
      delay = hour;
      return true;
    } catch {
      if (live()) publish({ ...state, message: 'Could not save a local copy. Check device storage. Retrying in one minute.' });
      return false;
    } finally {
      store?.close();
      if (live()) timer = setTimeout(wake, delay);
    }
  }
  let pending = Promise.resolve(true);
  function enqueue(update = false) {
    const id = scope();
    const capture = () => (live() && id === scope() ? run(update) : false);
    pending = pending.then(async ():Promise<boolean> => {
      if(!globalThis.navigator?.locks || !id) return capture();
      try {
        return await navigator.locks.request('jamanvaar-local-copy-' + id, async () => capture());
      } catch {
        if(live())publish({...state,message:'Device storage is busy. Retrying in one minute.'});
        if(live())timer=setTimeout(wake,60000);
        return false;
      }
    });
    return pending;
  }
  const wake = () => {
    void enqueue();
  };
  captureUpdate = () => enqueue(true);
  window.addEventListener('jamanvaar:day-closed', wake);
  window.addEventListener('pageshow', wake);
  wake();
  return () => {
    clearTimeout(timer);
    window.removeEventListener('jamanvaar:day-closed', wake);
    window.removeEventListener('pageshow', wake);
    if (live()) {
      currentScope = undefined;
      captureUpdate = undefined;
      publish({ copies: [] });
    }
  };
}
