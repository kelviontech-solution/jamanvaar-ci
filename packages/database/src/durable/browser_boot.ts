import { transactionCipher } from './transaction_cipher';
import { KeyValueStore } from '../key_value_store';
import { db, JamanvaarDatabase, type DbStorage } from '../db';
import { DurableStorage, migrateFromLocalStorage } from './durable_storage';
import { ClusterBackend, type Locks } from './cluster_backend';
import { WorkerBackend } from './worker_backend';

export type DurableBootResult =
  | { mode: 'sqlite'; role: 'leader' | 'follower'; migrated: number }
  | { mode: 'legacy'; reason: string };

const DB_NAME = 'jamanvaar';

/**
 * Switches the app's database from localStorage to SQLite (in the browser's private file system). Call it
 * once before rendering. A new app can use protected browser storage without OPFS. Once
 * SQLite holds the active data, never continue against a stale fallback after a failed open.
 */
export async function bootDurableStorage(opts: { appId?: string; restaurantId?: string | null; migrateLegacy?: boolean } = {}): Promise<DurableBootResult> {
  const app = opts.appId?.toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const name = app ? `${DB_NAME}-${app}` : DB_NAME;
  let cluster: ClusterBackend | null = null;
  // App-specific browser storage also isolates the fallback on browsers without OPFS.
  const prefix = app ? `jamanvaar_app_${app}:` : '';
  KeyValueStore.setBrowserNamespace(prefix);
  const unavailable = (): never => {
    const root = document.getElementById('root');
    if (root) {
      const message = document.createElement('p');
      message.setAttribute('role', 'alert');
      message.textContent = 'Cannot open protected local records. Check site storage and retry. Do not clear application data.';
      const retry = document.createElement('button');
      retry.textContent = 'Retry';
      retry.onclick = () => location.reload();
      root.replaceChildren(message, retry);
    }
    throw new Error('Protected local storage is unavailable');
  };
  const sqliteFlag = 'jv:sqlite:protected:' + name;
  const usingSqlite = () => {
    try { return localStorage.getItem(sqliteFlag) === '1'; } catch { return true; }
  };
  const cipher = typeof indexedDB !== 'undefined' && app
    ? await transactionCipher('fallback:' + name).catch(unavailable) : undefined;
  if (app && !cipher && import.meta.env?.MODE !== 'test') unavailable();
  const tag = 'jv:protected:';
  const fallback: DbStorage & { keys(): string[] } = {
    getItem: (key) => {
      const value = localStorage.getItem(prefix + key);
      if (value === null || !value.startsWith(tag)) return value;
      if (!cipher) return unavailable();
      return cipher.open(value.slice(tag.length), 'fallback', key);
    },
    setItem: (key, value) => localStorage.setItem(prefix + key, cipher ? tag + cipher.seal(value, 'fallback', key) : value),
    removeItem: (key) => localStorage.removeItem(prefix + key),
    keys: () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter((k) => k?.startsWith(prefix)).map((k) => k.slice(prefix.length))
  };
  if (cipher) {
    try {
      for (const key of fallback.keys()) {
        const raw = localStorage.getItem(prefix + key);
        if (raw !== null && !raw.startsWith(tag)) fallback.setItem(key, raw);
        if (raw !== null && raw.startsWith(tag)) fallback.getItem(key);
      }
    } catch { unavailable(); }
  }
  const initializeEmptyScope = (target: DbStorage) => {
    if (opts.migrateLegacy !== false) return;
    // An empty branch is a real empty floor plan, never a request for demo
    // tables. Persist both markers before loadFromStorage can seed them.
    for (const prefix of JamanvaarDatabase.knownPrefixes()) {
      if (!target.getItem(`${prefix}tables`)) {
        target.setItem(`${prefix}tables`, '[]');
        target.setItem(`${prefix}floor_plan_started_empty`, 'true');
      }
    }
  };
  const attachFallback = () => {
    if (!app) return;
    if (!fallback.getItem('__app_scope_migrated')) {
      let owner: string | null = null;
      try { owner = localStorage.getItem('jamanvaar_tenant_id') ?? JSON.parse(localStorage.getItem('jamanvaar_db_restaurant') || 'null')?.id; } catch { /* legacy store unreadable */ }
      if (opts.migrateLegacy !== false && opts.restaurantId && owner === opts.restaurantId) {
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i)!;
          if (key?.startsWith('jamanvaar_') && !key.startsWith('jamanvaar_app_') && !key.includes('_device_token')) fallback.setItem(key, localStorage.getItem(key)!);
        }
      }
      fallback.setItem('__app_scope_migrated', '1');
    }
    initializeEmptyScope(fallback);
    db.discardUnscopedCache();
    JamanvaarDatabase.attachDurableStorageToAll(fallback);
    KeyValueStore.attach(fallback, { migrateLegacy: false });
    db.refreshLocalCoreConnection();
  };
  try {
    const nav = navigator as Navigator & { locks?: Locks };
    if (typeof Worker === 'undefined') { if (usingSqlite()) unavailable(); attachFallback(); return { mode: 'legacy', reason: 'WORKERS_UNSUPPORTED' }; }
    if (!nav.storage?.getDirectory) { if (usingSqlite()) unavailable(); attachFallback(); return { mode: 'legacy', reason: 'OPFS_UNSUPPORTED' }; }
    if (!nav.locks) { if (usingSqlite()) unavailable(); attachFallback(); return { mode: 'legacy', reason: 'WEB_LOCKS_UNSUPPORTED' }; }

    // Ask the browser not to evict the database under storage pressure.
    void nav.storage.persist?.().catch(() => undefined);

    cluster = new ClusterBackend({
      name, snapshotTimeoutMs: 24000,
      windowId: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      locks: nav.locks,
      makeChannel: () => new BroadcastChannel(`jamanvaar-db-${name}`) as never,
      makeLeaderBackend: () =>
        new WorkerBackend(new Worker(new URL('./sqlite_worker.ts', import.meta.url), { type: 'module' }) as never, name, 120000)
    });
    // Write the guard before the worker can commit migration. Even interrupted
    // opens must retry SQLite rather than accepting writes to an old copy.
    localStorage.setItem(sqliteFlag, '1');
    const storage = await DurableStorage.open(cluster);
    initializeEmptyScope(storage);

    let migrated = 0;
    if (app && opts.migrateLegacy !== false && !storage.getItem('__app_scope_migrated')) {
      // Copy legacy data only when its ownership matches this app's existing activation.
      // Keep the original database untouched so unsent records remain recoverable.
      const legacyCluster = new ClusterBackend({
        name: DB_NAME, windowId: `migration-${app}-${Date.now()}`, locks: nav.locks,
        makeChannel: () => new BroadcastChannel(`jamanvaar-db-${DB_NAME}`) as never,
        makeLeaderBackend: () => new WorkerBackend(new Worker(new URL('./sqlite_worker.ts', import.meta.url), { type: 'module' }) as never, DB_NAME, 120000)
      });
      let legacy: DurableStorage | null = null;
      try {
        legacy = await DurableStorage.open(legacyCluster);
        const snapshotOwner = legacy.getItem('jamanvaar_tenant_id') ?? (() => { try { return JSON.parse(legacy!.getItem('jamanvaar_db_restaurant') || 'null')?.id; } catch { return null; } })();
        if (opts.restaurantId && snapshotOwner === opts.restaurantId) {
          for (const key of legacy.keys()) if (key.startsWith('jamanvaar_') && !key.includes('_device_token')) {
            storage.setItem(key, legacy.getItem(key)!); migrated++;
          }
        }
      } catch (error) {
        if (opts.restaurantId || String(error).includes('PROTECTED_STORAGE_UNAVAILABLE')) throw error;
        console.warn('Legacy storage unavailable on an unbound terminal');
      }
      finally { legacy?.close(); legacyCluster.close(); }
      storage.setItem('__app_scope_migrated', '1');
      await storage.flush();
    }
    if (app) attachFallback();
    for (const prefix of JamanvaarDatabase.knownPrefixes()) {
      migrated += (await migrateFromLocalStorage(storage, app ? { ...fallback, length: fallback.keys().length, key: (i: number) => fallback.keys()[i] ?? null } : localStorage, prefix)).migrated;
    }

    if (app) db.discardUnscopedCache();
    JamanvaarDatabase.attachDurableStorageToAll(storage);
    KeyValueStore.attach(storage, { migrateLegacy: !app });
    db.refreshLocalCoreConnection();

    // Best effort: push anything still queued when the window goes away.
    window.addEventListener('pagehide', () => void storage.flush().catch(() => undefined));
    (window as unknown as { __jamanvaarStorage?: DurableStorage }).__jamanvaarStorage = storage;
    return { mode: 'sqlite', role: cluster.isLeader ? 'leader' : 'follower', migrated };
  } catch (err) {
    cluster?.close();
    if (usingSqlite() || String(err).includes('PROTECTED_STORAGE_UNAVAILABLE')) unavailable();
    try { attachFallback(); } catch { /* unavailable browser storage: repositories remain in memory */ }
    console.warn('SQLite storage unavailable, using the browser fallback');
    return { mode: 'legacy', reason: err instanceof Error ? err.message : String(err) };
  }
}
