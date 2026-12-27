import { describe, it, beforeEach, afterEach, vi, expect } from 'vitest';
import { readProtection, requestDeviceBackup, startAutomaticBackup } from '../packages/sync/src/automatic_backup';
describe('automatic terminal backup', () => {
  let stop: () => void;
  const state = new Map<string, string>();
  const now = new Date().toISOString();
  let saved: any,
    fail = false,
    count = 0;
  const reports: Array<{ issue?: string }> = [];
  function start() {
    stop = startAutomaticBackup({
      device: () => 'device1',
      scope: () => 'restaurant1',
      pending: () => 2,
      snapshot: async () => ({ name: 'private record' }),
      fetch: async (path, init) => {
        if (path.endsWith('/status')) reports.push(JSON.parse(String(init.body)));
        if (path.endsWith('/status')) return Response.json({ deviceId: 'device1', device: saved });
        count++;
        if (fail) return new Response(null, { status: 503 });
        saved = { id: '1', createdAt: now, status: 'COMPLETED' };
        return Response.json(saved);
      }
    });
  }
  beforeEach(() => {
    reports.length = 0;
    state.clear();
    saved = null;
    fail = false;
    count = 0;
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('document', new EventTarget());
    vi.stubGlobal('localStorage', { getItem: (k: string) => state.get(k), setItem: (k: string, v: string) => state.set(k, v) });
    vi.stubGlobal('navigator', { onLine: true });
  });
  afterEach(() => {
    stop();
    vi.unstubAllGlobals();
  });
  it('waits 24 hours after the confirmed upload even with an empty local cache', async () => {
    saved = { createdAt: new Date(Date.now() - 23 * 3600000).toISOString() };
    start();
    await vi.waitFor(() => expect(readProtection().phase).toBe('saved'));
    expect(count).toBe(0);
    stop();
    saved = { createdAt: new Date(Date.now() - 24 * 3600000).toISOString() };
    start();
    await vi.waitFor(() => expect(count).toBe(1));
  });
  it('does not claim success on HTTP errors and retries after restart', async () => {
    fail = true;
    start();
    await vi.waitFor(() => expect(readProtection().phase).toBe('retry'));
    expect(readProtection().status?.device).toBeFalsy();
    expect([...state.values()].join()).not.toContain('private record');
    stop();
    fail = false;
    start();
    await vi.waitFor(() => expect(readProtection().phase).toBe('saved'));
    expect(count).toBe(2);
  });
  it('retries on reconnection and avoids duplicate uploads on restart', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    start();
    expect(readProtection().phase).toBe('offline');
    expect(count).toBe(0);
    vi.stubGlobal('navigator', { onLine: true });
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(readProtection().phase).toBe('saved'));
    stop();
    start();
    await vi.waitFor(() => expect(readProtection().phase).toBe('saved'));
    expect(count).toBe(1);
    expect(readProtection().pending).toBe(2);
  });
  it('retries an explicit copy even when the previous digest is unchanged and reports the failure', async () => {
    start();
    await vi.waitFor(() => expect(readProtection().phase).toBe('saved'));
    fail = true;
    requestDeviceBackup();
    await vi.waitFor(() => expect(readProtection().phase).toBe('retry'));
    expect(count).toBe(2);
    stop();
    fail = false;
    start();
    await vi.waitFor(() => expect(readProtection().phase).toBe('saved'));
    expect(reports[reports.length - 1].issue).toBe('UPLOAD');
    expect(count).toBe(3);
    stop();
    start();
    await vi.waitFor(() => expect(readProtection().phase).toBe('saved'));
    expect(reports[reports.length - 1].issue).toBeNull();
    expect(count).toBe(3);
  });
});
