// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from '../cloud/super-admin-web/src/auth/AuthContext';
import { api, setAccessToken } from '../cloud/super-admin-web/src/api/client';

vi.mock('../cloud/super-admin-web/src/api/client', () => ({
  api: { get: vi.fn(), post: vi.fn() }, setAccessToken: vi.fn(), onSessionEnded: vi.fn()
}));

it('discards a late profile response after another tab signs out', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const view = document.createElement('div');
  const root = createRoot(view);
  let resolve!: (v: unknown) => void;
  vi.mocked(api.get).mockReturnValue(new Promise(r => { resolve = r; }));
  function Status() { return <span>{useAuth().status}</span>; }
  try {
    await act(async () => root.render(<AuthProvider><Status /></AuthProvider>));
    expect(view.textContent).toBe('loading');
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'jamanvaar:platform:logout', newValue: '1' }));
      resolve({ id: 'fixture' });
    });
    expect(setAccessToken).toHaveBeenCalledWith(null);
    expect(view.textContent).toBe('unauthenticated');
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
