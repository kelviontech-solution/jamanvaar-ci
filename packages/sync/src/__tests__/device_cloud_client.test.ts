// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDeviceCloudClient, type DeviceCloudClientOptions } from '../device_cloud_client';
import { EndpointResolver } from '../endpoint_resolver';

/**
 * POS audit Phase 1 #3: the device token used to live as plaintext JSON in localStorage,
 * readable by any script, indefinitely. These tests pin the invariants the fix depends on:
 * localStorage never receives a fresh token write, "is this device activated" stays true
 * across a simulated reload even with no token in memory, and primeDeviceToken both migrates
 * an already-activated (legacy) device and recovers a new-style activation's token after a
 * reload -- via a mocked transport standing in for the real network/cookie, so these stay
 * fast, deterministic unit tests rather than needing a live server.
 */
function freshOptions(): DeviceCloudClientOptions {
  return { keyPrefix: 'jamanvaar_test', apiBase: 'http://cloud.test', appVersion: '1.0.0' };
}

type MockFetch = (url: string, init?: RequestInit) => Promise<Response>;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('createDeviceCloudClient — device token storage (POS audit Phase 1 #3)', () => {
  beforeEach(() => {
    localStorage.clear();
    EndpointResolver.reset();
    EndpointResolver.configure({ cloudBase: 'http://cloud.test' });
  });

  afterEach(() => {
    EndpointResolver.setTransport(null);
  });

  it('a never-activated device is not connected and deviceFetch rejects', async () => {
    const client = createDeviceCloudClient(freshOptions());
    expect(client.isDeviceConnected()).toBe(false);
    await expect(client.deviceFetch('/api/v1/orders/sync')).rejects.toThrow('Device not activated');
  });

  it('setDeviceTokenInMemory never writes to localStorage, but the client is connected and usable', async () => {
    const client = createDeviceCloudClient(freshOptions());
    localStorage.setItem(client.keys.deviceId, 'device-1'); // what a real activation writes (non-secret)
    client.setDeviceTokenInMemory('real-secret-token');

    expect(localStorage.getItem(client.keys.deviceToken)).toBeNull();
    expect(client.isDeviceConnected()).toBe(true);
    expect(client.getDeviceToken()).toBe('real-secret-token');

    let sentAuth: string | undefined;
    EndpointResolver.setTransport(async (url, init) => {
      sentAuth = (init?.headers as Record<string, string>)?.Authorization;
      return jsonResponse(200, { results: [], serverTime: new Date().toISOString() });
    });
    await client.pushOrderSync([]);
    expect(sentAuth).toBe('Bearer real-secret-token');
  });

  it('survives a simulated reload (fresh closure, no token in memory) by falling back on DEVICE_ID_KEY alone', () => {
    const options = freshOptions();
    const first = createDeviceCloudClient(options);
    localStorage.setItem(first.keys.deviceId, 'device-1');
    first.setDeviceTokenInMemory('real-secret-token');

    // A reload throws away every module-level variable, but not localStorage.
    const second = createDeviceCloudClient(options);
    expect(second.isDeviceConnected()).toBe(true); // still activated
    expect(second.getDeviceToken()).toBe(''); // but the real value is gone from memory, as intended
  });

  it('primeDeviceToken recovers the real value via the cookie-authenticated token-echo endpoint', async () => {
    const options = freshOptions();
    localStorage.setItem(options.keyPrefix + '_device_id', 'device-1');
    const client = createDeviceCloudClient(options);
    expect(client.getDeviceToken()).toBe('');

    let calledPath: string | undefined;
    EndpointResolver.setTransport(async (url) => {
      calledPath = url;
      return jsonResponse(200, { deviceToken: 'recovered-from-cookie' });
    });

    await client.primeDeviceToken();

    expect(calledPath).toContain('/api/v1/devices/me/token');
    expect(client.getDeviceToken()).toBe('recovered-from-cookie');
  });

  it('primeDeviceToken migrates an already-activated (legacy) device: sets memory from the legacy value and clears localStorage on success', async () => {
    const options = freshOptions();
    localStorage.setItem(options.keyPrefix + '_device_id', 'device-1');
    localStorage.setItem(options.keyPrefix + '_device_token', 'legacy-plaintext-token');
    const client = createDeviceCloudClient(options);

    let calledPath: string | undefined;
    let calledAuth: string | undefined;
    EndpointResolver.setTransport(async (url, init) => {
      calledPath = url;
      calledAuth = (init?.headers as Record<string, string>)?.Authorization;
      return jsonResponse(201, { ok: true });
    });

    await client.primeDeviceToken();

    expect(calledPath).toContain('/api/v1/devices/me/migrate-token-cookie');
    expect(calledAuth).toBe('Bearer legacy-plaintext-token');
    expect(client.getDeviceToken()).toBe('legacy-plaintext-token'); // usable this session regardless
    expect(localStorage.getItem(options.keyPrefix + '_device_token')).toBeNull(); // and now actually gone
  });

  it('primeDeviceToken keeps the legacy token in memory (but does not clear storage) if the migration call fails', async () => {
    const options = freshOptions();
    localStorage.setItem(options.keyPrefix + '_device_id', 'device-1');
    localStorage.setItem(options.keyPrefix + '_device_token', 'legacy-plaintext-token');
    const client = createDeviceCloudClient(options);

    EndpointResolver.setTransport(async () => { throw new Error('offline'); });

    await client.primeDeviceToken();

    expect(client.getDeviceToken()).toBe('legacy-plaintext-token'); // this session still works via the header
    expect(localStorage.getItem(options.keyPrefix + '_device_token')).toBe('legacy-plaintext-token'); // retried later
  });

  it('resetTerminal-style clearing (setDeviceTokenInMemory(null)) makes the client disconnected again once localStorage is also cleared', () => {
    const client = createDeviceCloudClient(freshOptions());
    localStorage.setItem(client.keys.deviceId, 'device-1');
    client.setDeviceTokenInMemory('real-secret-token');
    expect(client.isDeviceConnected()).toBe(true);

    client.setDeviceTokenInMemory(null);
    localStorage.removeItem(client.keys.deviceId);
    expect(client.isDeviceConnected()).toBe(false);
  });
});
