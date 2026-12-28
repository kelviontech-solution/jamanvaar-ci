import { describe, it, expect, beforeEach } from 'vitest';
import { StaffSession, STAFF_SESSION_RENEW_WHEN_LEFT_MS } from '@jamanvaar/sync';

const memory = () => {
  const store: Record<string, string> = {};
  return { store, getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; }, removeItem: (k: string) => { delete store[k]; } };
};
const local = memory();
const session = memory();
(globalThis as { localStorage?: unknown }).localStorage = local;
(globalThis as { sessionStorage?: unknown }).sessionStorage = session;
type Fetcher = (p: string, i?: RequestInit) => Promise<Response>;
const ok = (body: unknown) => (async () => new Response(JSON.stringify(body), { status: 201 })) as unknown as Fetcher;
const denied = (async () => new Response('{}', { status: 403 })) as unknown as Fetcher;
const offline = (async () => { throw new Error('offline'); }) as unknown as Fetcher;
const future = (ms = 3600_000) => new Date(Date.now() + ms).toISOString();
const KEY = 'jamanvaar_staff_session';

describe('per-staff sign-in proof held by the terminal', () => {
  beforeEach(() => StaffSession.clear());

  it('keeps the signed session after the server accepts the PIN, and drops it on sign-out', async () => {
    expect(await StaffSession.signIn('1234', ok({ sessionToken: 'tok', expiresAt: future(), staffId: 'u1', staffName: 'A', roleId: 'role-cashier' }))).toBe(true);
    expect(StaffSession.sessionToken()).toBe('tok');
    StaffSession.clear();
    expect(StaffSession.sessionToken()).toBeUndefined();
  });

  it('holds no proof when the server refuses or is unreachable, and never throws', async () => {
    expect(await StaffSession.signIn('1234', denied)).toBe(false);
    expect(await StaffSession.signIn('1234', offline)).toBe(false);
    expect(StaffSession.sessionToken()).toBeUndefined();
  });

  it('a new sign-in replaces the previous person, and an expired proof is not used', async () => {
    await StaffSession.signIn('1', ok({ sessionToken: 'first', expiresAt: future(), staffId: 'u1', staffName: 'A', roleId: 'r' }));
    await StaffSession.signIn('2', ok({ sessionToken: 'second', expiresAt: future(), staffId: 'u2', staffName: 'B', roleId: 'r' }));
    expect(StaffSession.sessionToken()).toBe('second');
    await StaffSession.signIn('3', ok({ sessionToken: 'old', expiresAt: new Date(Date.now() - 1000).toISOString(), staffId: 'u3', staffName: 'C', roleId: 'r' }));
    expect(StaffSession.sessionToken()).toBeUndefined();
  });

  it('a manager approval is kept separately from the session', async () => {
    await StaffSession.signIn('1', ok({ sessionToken: 'sess', expiresAt: future(), staffId: 'u1', staffName: 'A', roleId: 'r' }));
    expect(await StaffSession.approve('9', ok({ approvalToken: 'appr', approvalExpiresAt: future(), staffName: 'M' }))).toBe(true);
    expect(StaffSession.approvalToken()).toBe('appr');
    expect(local.getItem(KEY)).toBeNull();
    expect(session.getItem(KEY)).toBeNull();
    expect(StaffSession.sessionToken()).toBe('sess');
  });
});

/** Closing the app used to lose the proof (sessionStorage), and a manager's cancel or refund then failed to sync (2026-12-25). */
describe('the proof survives closing and reopening the app, and stays with the right person', () => {
  beforeEach(() => StaffSession.clear());

  it('keeps staff proof only in memory when durable secure storage is unavailable', async () => {
    local.store.jamanvaar_pos_restaurant_id = 'fixture';
    await StaffSession.initialize('pos', 'fixture');
    await StaffSession.signIn('1', ok({ sessionToken: 'kept', expiresAt: future(), staffId: 'u1', staffName: 'A', roleId: 'role-manager' }));
    expect(StaffSession.sessionToken()).toBe('kept');
    expect(local.store[KEY]).toBeUndefined();
    expect(session.store[KEY]).toBeUndefined();
  });

  it('migrates legacy records only for the restored employee and clears plaintext', async () => {
    local.store['jamanvaar:session:pos:v1'] = JSON.stringify({ userId: 'u1', restaurantId: 'fixture', appType: 'pos', lastActiveAt: Date.now() });
    session.store[KEY] = JSON.stringify({ session: { token: 'older', expiresAt: future(), staffId: 'u1', staffName: 'A', roleId: 'r' } });
    await StaffSession.initialize('pos', 'fixture');
    expect(StaffSession.sessionToken()).toBe('older');
    expect(session.store[KEY]).toBeUndefined();
    expect(local.store[KEY]).toBeUndefined();
  });

  it('discards a delayed staff sign-in after logout', async () => {
    const request = StaffSession.signIn('1', ok({ sessionToken: 'late', expiresAt: future(), staffId: 'u1' }));
    StaffSession.clear();
    expect(await request).toBe(false);
    expect(StaffSession.sessionToken()).toBeUndefined();
  });

  it('keepOnlyFor drops a proof that names someone other than the person restored on screen, or when nobody is', async () => {
    await StaffSession.signIn('1', ok({ sessionToken: 'u1-proof', expiresAt: future(), staffId: 'u1', staffName: 'A', roleId: 'r' }));
    StaffSession.keepOnlyFor('u1');
    expect(StaffSession.sessionToken()).toBe('u1-proof');
    StaffSession.keepOnlyFor('u2');
    expect(StaffSession.sessionToken()).toBeUndefined();
    await StaffSession.signIn('1', ok({ sessionToken: 'u1-proof', expiresAt: future(), staffId: 'u1', staffName: 'A', roleId: 'r' }));
    StaffSession.keepOnlyFor(null);
    expect(StaffSession.sessionToken()).toBeUndefined();
  });
});

describe('a long shift never runs out of proof (12-hour sessions are renewed while in use)', () => {
  beforeEach(() => StaffSession.clear());
  const calls: { path: string; body: unknown }[] = [];
  const recording = (status: number, body: unknown): Fetcher => (async (path: string, init?: RequestInit) => {
    calls.push({ path, body: JSON.parse(String(init?.body ?? '{}')) });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as Fetcher;

  it('does nothing while plenty of time is left', async () => {
    calls.length = 0;
    await StaffSession.signIn('1', ok({ sessionToken: 'fresh', expiresAt: future(STAFF_SESSION_RENEW_WHEN_LEFT_MS + 3600_000), staffId: 'u1', staffName: 'A', roleId: 'r' }));
    await StaffSession.renewIfDue(recording(201, {}));
    expect(calls).toEqual([]);
    expect(StaffSession.sessionToken()).toBe('fresh');
  });

  it('swaps it for a fresh one once less than the renewal margin is left', async () => {
    calls.length = 0;
    await StaffSession.signIn('1', ok({ sessionToken: 'ageing', expiresAt: future(3600_000), staffId: 'u1', staffName: 'A', roleId: 'role-manager' }));
    await StaffSession.renewIfDue(recording(201, { sessionToken: 'renewed', expiresAt: future(12 * 3600_000), staffId: 'u1', staffName: 'A', roleId: 'role-manager' }));
    expect(calls).toEqual([{ path: '/api/v1/staff/session/renew', body: { sessionToken: 'ageing' } }]);
    expect(StaffSession.sessionToken()).toBe('renewed');
    expect(StaffSession.staffId()).toBe('u1');
  });

  it('drops it when the server refuses (the person was deactivated or changed role)', async () => {
    await StaffSession.signIn('1', ok({ sessionToken: 'ageing', expiresAt: future(3600_000), staffId: 'u1', staffName: 'A', roleId: 'r' }));
    await StaffSession.renewIfDue(denied);
    expect(StaffSession.sessionToken()).toBeUndefined();
  });

  it('keeps the current one offline or on a server without renewal, and keeps the manager approval either way', async () => {
    await StaffSession.signIn('1', ok({ sessionToken: 'ageing', expiresAt: future(3600_000), staffId: 'u1', staffName: 'A', roleId: 'r' }));
    await StaffSession.approve('9', ok({ approvalToken: 'appr', approvalExpiresAt: future(), staffName: 'M' }));
    await StaffSession.renewIfDue(offline);
    await StaffSession.renewIfDue((async () => new Response('{}', { status: 404 })) as unknown as Fetcher);
    expect(StaffSession.sessionToken()).toBe('ageing');
    expect(StaffSession.approvalToken()).toBe('appr');
  });

  it('never revives an expired proof', async () => {
    calls.length = 0;
    await StaffSession.signIn('1', ok({ sessionToken: 'gone', expiresAt: new Date(Date.now() - 1000).toISOString(), staffId: 'u1', staffName: 'A', roleId: 'r' }));
    await StaffSession.renewIfDue(recording(201, { sessionToken: 'x', expiresAt: future() }));
    expect(calls).toEqual([]);
  });
});
