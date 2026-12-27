import { describe, it, expect, vi, afterEach } from 'vitest';
import { api } from '../cloud/super-admin-web/src/api/client';

/** Audit SA-18: after sign-out, pressing Back sent a row of platform requests that could only be refused. */
describe('platform requests when there is no session', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks once whether a session exists, then sends no platform request', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(String(url));
      return new Response(JSON.stringify({ message: 'Missing refresh token' }), { status: 401, headers: { 'content-type': 'application/json' } });
    }));

    await expect(api.get('/api/v1/platform/me')).rejects.toMatchObject({ status: 401 });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('/platform-auth/refresh');
  });
});
