// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { interpretOwnerLogin, TerminalOwnerAuthError } from '@jamanvaar/sync';
import { SessionPersistence, startTerminalIdleLock, TERMINAL_IDLE_LOCK_MS } from '@jamanvaar/business';
import { TerminalOwnerSignIn, TerminalConnectingTo, TerminalLogoutButton } from '@jamanvaar/ui';

/**
 * Terminal sign-in redesign (2026-12-24): POS/KDS/Captain/Kiosk ask for Restaurant ID + owner/manager password once, show
 * WHICH restaurant they are connecting to (with a way back), offer "Log out of this restaurant" on the PIN screen, and ask
 * for the staff PIN again only after 2 hours with nobody using the screen.
 */

describe('owner sign-in answers from the cloud', () => {
  it('a not-yet-connected terminal gets the restaurant name to show', () => {
    expect(interpretOwnerLogin(200, { status: 'ACTIVATION_REQUIRED', restaurant: { id: 'r1', name: 'Spice Route', city: 'Ahmedabad' }, user: { fullName: 'Asha' } }))
      .toEqual({ kind: 'NEW_TERMINAL', restaurant: { id: 'r1', name: 'Spice Route', city: 'Ahmedabad', restaurantCode: null }, user: { fullName: 'Asha' } });
  });
  it('a connected terminal of the same restaurant gets a one-use access token', () => {
    const r = interpretOwnerLogin(200, { status: 'LOGIN_SUCCESS', accessToken: 'tok', restaurant: { id: 'r1', name: 'Spice Route' }, user: { fullName: 'Asha', role: 'MANAGER' } });
    expect(r).toMatchObject({ kind: 'THIS_TERMINAL', accessToken: 'tok', user: { role: 'MANAGER' } });
  });
  it('refuses wrong credentials and roles that cannot manage terminals', () => {
    expect(() => interpretOwnerLogin(401, { message: 'Invalid Restaurant ID or password' })).toThrow('Invalid Restaurant ID or password');
    expect(() => interpretOwnerLogin(200, { status: 'LOGIN_SUCCESS', accessToken: 't', user: { role: 'ACCOUNTANT' } })).toThrow(TerminalOwnerAuthError);
    expect(interpretOwnerLogin(200, { status: 'SOMETHING_ELSE' })).toEqual({ kind: 'OTHER_RESTAURANT' });
  });
});

describe('2-hour idle lock for staff terminals', () => {
  beforeEach(() => { localStorage.clear(); });
  const saveWithIdle = (app: 'pos' | 'kds' | 'captain' | 'admin', idleMs: number) => {
    SessionPersistence.save(app, { userId: 'u1', fullName: 'Ravi', roleId: 'role-cashier', restaurantId: 'fixture' });
    const key = Object.keys(localStorage).find((k) => k.includes(`session:${app}:`))!;
    const s = JSON.parse(localStorage.getItem(key)!);
    s.lastActiveAt = Date.now() - idleMs;
    localStorage.setItem(key, JSON.stringify(s));
  };
  it('keeps the staff member signed in for up to 2 hours of no use', () => {
    saveWithIdle('pos', 90 * 60_000);
    expect(SessionPersistence.load('pos')?.fullName).toBe('Ravi');
  });
  it('asks for the PIN again after 2 hours of no use, on POS, KDS and Captain', () => {
    for (const app of ['pos', 'kds', 'captain'] as const) {
      saveWithIdle(app, TERMINAL_IDLE_LOCK_MS + 60_000);
      expect(SessionPersistence.load(app)).toBeNull();
    }
  });
  it('does not change Restaurant Admin, which has its own owner sign-in', () => {
    saveWithIdle('admin', TERMINAL_IDLE_LOCK_MS + 60_000);
    expect(SessionPersistence.load('admin')).not.toBeNull();
  });
  it('a terminal in constant use is never asked for the PIN on a clock: no 24-hour limit on POS, KDS and Captain', () => {
    const signedInAgo = (app: 'pos' | 'kds' | 'captain' | 'admin', ms: number) => {
      saveWithIdle(app, 5 * 60_000); // last tap 5 minutes ago
      const key = Object.keys(localStorage).find((k) => k.includes(`session:${app}:`))!;
      const s = JSON.parse(localStorage.getItem(key)!);
      s.expiresAt = Date.now() - ms; // the old fixed end, long passed
      localStorage.setItem(key, JSON.stringify(s));
    };
    for (const app of ['pos', 'kds', 'captain'] as const) {
      signedInAgo(app, 6 * 60 * 60_000);
      expect(SessionPersistence.load(app)?.fullName).toBe('Ravi');
    }
    signedInAgo('admin', 60_000); // Admin now uses seven-day inactivity, independently of staff PIN locks.
    expect(SessionPersistence.load('admin')).not.toBeNull();
  });
  it('locks a running screen once it has been idle long enough, and activity keeps it open', async () => {
    saveWithIdle('pos', 0);
    const onIdle = vi.fn();
    const stop = startTerminalIdleLock('pos', onIdle, { idleMs: 200, checkEveryMs: 50 });
    await new Promise((r) => setTimeout(r, 120));
    expect(onIdle).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 300));
    expect(onIdle).toHaveBeenCalled();
    stop();
  });
  it('locks an open screen whose idle session was already removed by a read (KDS shows the chef name), but never one that had none', async () => {
    saveWithIdle('kds', 0);
    const onIdle = vi.fn();
    const stop = startTerminalIdleLock('kds', onIdle, { checkEveryMs: 40 });
    await new Promise((r) => setTimeout(r, 100));
    expect(onIdle).not.toHaveBeenCalled();
    saveWithIdle('kds', TERMINAL_IDLE_LOCK_MS + 60_000);
    expect(SessionPersistence.load('kds')).toBeNull(); // the read removes it
    await new Promise((r) => setTimeout(r, 100));
    expect(onIdle).toHaveBeenCalled();
    stop();
    localStorage.clear(); // a device that could not store a session at all is not locked over and over
    const never = vi.fn();
    const stop2 = startTerminalIdleLock('kds', never, { checkEveryMs: 40 });
    await new Promise((r) => setTimeout(r, 150));
    expect(never).not.toHaveBeenCalled();
    stop2();
  });
});

describe('terminal sign-in screens', () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); });
  const setInput = (el: HTMLInputElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };

  it('step 1: owner sign-in reports the verified restaurant', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ status: 'ACTIVATION_REQUIRED', restaurant: { id: 'r1', name: 'Spice Route' }, user: { fullName: 'Asha' } }), { status: 200, headers: { 'content-type': 'application/json' } }));
    const onVerified = vi.fn();
    await act(async () => root.render(<TerminalOwnerSignIn apiBase="http://api" deviceType="POS" onVerified={onVerified} />));
    await act(async () => { setInput(host.querySelector('input[aria-label="Email or Jaman ID"]')!, 'JM9876543210'); setInput(host.querySelector('input[type=password]')!, 'secret'); });
    await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(onVerified).toHaveBeenCalledWith({ restaurant: expect.objectContaining({ id: 'r1', name: 'Spice Route' }), ownerName: 'Asha' });
    const body = JSON.parse((vi.mocked(fetch).mock.calls[0][1] as RequestInit).body as string);
    expect(body).toMatchObject({ restaurantCode: 'JM9876543210', deviceType: 'POS', adminOnly: true });
  });

  it('step 2 names the restaurant and its Log out goes back', async () => {
    const onLogout = vi.fn();
    await act(async () => root.render(<TerminalConnectingTo restaurant={{ id: 'r1', name: 'Spice Route', city: 'Ahmedabad' }} ownerName="Asha" onLogout={onLogout} />));
    expect(host.textContent).toContain('Spice Route, Ahmedabad');
    expect(host.textContent).toContain('Signed in as Asha');
    await act(async () => (host.querySelector('button[aria-label="Log out"]') as HTMLButtonElement).click());
    expect(onLogout).toHaveBeenCalled();
  });

  it('PIN-screen log out needs that restaurant\u2019s own owner details, then releases the terminal', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'ACTIVATION_REQUIRED', restaurant: { id: 'other' }, user: {} }), { status: 200, headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'LOGIN_SUCCESS', accessToken: 'tok', restaurant: { id: 'r1', name: 'Spice Route' }, user: { fullName: 'Asha', role: 'OWNER' } }), { status: 200, headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }));
    const onLoggedOut = vi.fn();
    await act(async () => root.render(<TerminalLogoutButton apiBase="http://api" deviceType="POS" restaurantName="Spice Route" deviceId="dev-1" onLoggedOut={onLoggedOut} />));
    await act(async () => (host.querySelector('[data-testid="terminal-logout"]') as HTMLButtonElement).click());
    const fill = async () => { await act(async () => { setInput(host.querySelector('input[aria-label="Restaurant ID"]')!, 'JM1'); setInput(host.querySelector('input[type=password]')!, 'pw'); }); await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); }); await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
    await fill(); // another restaurant's details: refused
    expect(host.textContent).toContain('Wrong Restaurant ID or password for Spice Route');
    expect(onLoggedOut).not.toHaveBeenCalled();
    await fill(); // this restaurant's owner: released
    expect(fetchMock.mock.calls[2][0]).toBe('http://api/api/v1/tenant/me/devices/dev-1/release');
    expect(JSON.parse(String((fetchMock.mock.calls[2][1] as RequestInit).body)).reason.length).toBeGreaterThanOrEqual(3); // the server requires a reason
    expect(onLoggedOut).toHaveBeenCalled();
  });
});
