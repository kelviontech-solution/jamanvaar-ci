import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SessionPersistence as sessions, TERMINAL_IDLE_LOCK_MS } from '../packages/business/src/session_persistence';

const key = 'jamanvaar:session:pos:v1';
const data = { userId: 'staff', roleId: 'staff', restaurantId: 'test', fullName: 'Test', locked: true };
beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k)
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

it('keeps only restore metadata and migrates old records without unlocking', () => {
  const input = { ...data, password: 'fixture', sessionToken: 'old' };
  const saved = sessions.save('pos', input);
  expect(saved).not.toHaveProperty('password');
  expect(saved).not.toHaveProperty('sessionToken');
  localStorage.setItem(key, JSON.stringify({ ...saved, ...input }));
  expect(sessions.load('pos')).toEqual(saved);
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual(saved);
  expect(saved.locked).toBe(true);
});

it('does not revive stale or malformed records on activity', () => {
  const saved = sessions.save('pos', data);
  for (const lastActiveAt of [null, Date.now() - TERMINAL_IDLE_LOCK_MS - 1]) {
    localStorage.setItem(key, JSON.stringify({ ...saved, lastActiveAt }));
    sessions.touch('pos');
    expect(localStorage.getItem(key)).toBeNull();
  }
});
