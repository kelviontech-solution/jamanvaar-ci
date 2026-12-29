// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bootDurableStorage } from '../packages/database/src/durable/browser_boot';
import { db, JamanvaarDatabase } from '../packages/database/src/db';
import { KeyValueStore } from '../packages/database/src/key_value_store';

// This suite tests branch boot/import rules above the encrypted worker boundary.
// Real cipher/OPFS migration is covered by transaction_storage_encryption and browser pilots.
const workerStores = vi.hoisted(() => new Map<string, Record<string, string>>());
vi.mock('../packages/database/src/durable/cluster_backend', () => ({
  ClusterBackend: class {
    isLeader = true;
    constructor(private options: { name: string }) {}
    attach() {}
    async load() { return { ...(workerStores.get(this.options.name) || {}) }; }
    async write(ops: Array<{ op: string; key: string; value?: string }>) {
      const data = workerStores.get(this.options.name) || {};
      for (const op of ops) if (op.op === 'set') data[op.key] = op.value!; else delete data[op.key];
      workerStores.set(this.options.name, data);
    }
    close() {}
  }
}));

beforeEach(() => {
  localStorage.clear();
  workerStores.clear();
  vi.stubGlobal('Worker', class {});
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => ({}) } });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {} });
});
afterEach(async () => {
  await (window as any).__jamanvaarStorage?.flush();
  (window as any).__jamanvaarStorage?.close();
  vi.unstubAllGlobals();
  KeyValueStore.setBrowserNamespace('');
  (db as any).store = null;
});

it('an empty selected branch never imports legacy tables or creates demo tables', async () => {
  for (const prefix of JamanvaarDatabase.knownPrefixes()) localStorage.setItem(`${prefix}tables`, JSON.stringify([{ id: 'foreign-table', tableNumber: 'OTHER' }]));
  localStorage.setItem('jamanvaar_tenant_id', 'restaurant');
  await bootDurableStorage({ appId: 'pos-admin-restaurant-branch-a', restaurantId: 'restaurant', migrateLegacy: false });
  expect(db.tables).toEqual([]);
  expect(localStorage.getItem('jamanvaar_app_pos-admin-restaurant-branch-a:__app_scope_migrated')).toBe('1');
});

it('switching branch caches preserves existing tables and isolates pending edits', async () => {
  const key = JamanvaarDatabase.knownPrefixes()[0];
  localStorage.setItem(`jamanvaar_app_pos-admin-restaurant-branch-a:${key}tables`, JSON.stringify([{ id: 'table-a', tableNumber: 'A1' }]));
  await bootDurableStorage({ appId: 'pos-admin-restaurant-branch-a', migrateLegacy: false });
  expect(db.tables.map(t => t.id)).toEqual(['table-a']);
  KeyValueStore.set('branch-unsent-edit', 'queue-a');
  await (window as any).__jamanvaarStorage.flush();
  await bootDurableStorage({ appId: 'pos-admin-restaurant-branch-b', migrateLegacy: false });
  expect(db.tables).toEqual([]);
  expect(KeyValueStore.get('branch-unsent-edit')).toBeNull();
  await bootDurableStorage({ appId: 'pos-admin-restaurant-branch-a', migrateLegacy: false });
  expect(db.tables.map(t => t.id)).toEqual(['table-a']);
  expect(KeyValueStore.get('branch-unsent-edit')).toBe('queue-a');
});
