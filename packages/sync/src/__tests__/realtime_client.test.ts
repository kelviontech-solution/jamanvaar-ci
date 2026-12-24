import { describe, it, expect } from 'vitest';
import { RealtimeClient } from '../realtime_client';

/**
 * POS audit Phase 1 #3 regression: this connection used the raw global fetch directly,
 * bypassing DeviceGate.gatedFetch (and so never got the `credentials: 'include'` fix applied
 * there) -- an empty in-memory deviceToken right after a reload meant no usable credential
 * reached the server at all (no Bearer value, no cookie either), a genuine 401 that
 * DeviceGate's "identity invalid" handler reacted to by resetting and reactivating the whole
 * terminal. Pinned here directly against the fetch call, not just by reasoning about it.
 */
describe('RealtimeClient — credentials on the stream connection (POS audit Phase 1 #3)', () => {
  it('always sends credentials: include, so the httpOnly device-token cookie can cover a missing/empty Bearer value', async () => {
    let capturedInit: RequestInit | undefined;
    const client = new RealtimeClient({
      apiBase: 'http://cloud.test',
      deviceToken: '', // the exact condition that triggered the regression
      onChange: () => {},
      onCommand: () => {},
      onDenied: () => { client.stop(); },
      fetchImpl: async (_input, init) => {
        capturedInit = init;
        return new Response(null, { status: 401 });
      }
    });

    client.start();
    await new Promise((resolve) => setTimeout(resolve, 10));
    client.stop();

    expect(capturedInit?.credentials).toBe('include');
  });
});
