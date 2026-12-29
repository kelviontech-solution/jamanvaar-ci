// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SecurityCenter } from '../cloud/super-admin-web/src/pages/SecurityCenter';
import { areaForRoute } from '../cloud/super-admin-web/src/auth/access';

const { get, can, revoke } = vi.hoisted(() => ({ revoke: vi.fn(), get: vi.fn(), can: vi.fn() }));
vi.mock('../cloud/super-admin-web/src/api/client', () => ({ api: { get, delete: revoke }, ApiError: Error }));
vi.mock('../cloud/super-admin-web/src/auth/AuthContext', () => ({ useAuth: () => ({ can, user: { id: 'fixture', role: 'PLATFORM_OWNER' } }) }));
const host = document.createElement('div');
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(host);
  can.mockReturnValue(true);
  revoke.mockReset();
  get.mockReset().mockImplementation(async (url: string) => {
    if (url.endsWith('/sessions/team')) return [{ id: 'sample', name: 'Test operator', role: 'SUPPORT', device: 'Sample browser' }];
    if (url.includes('sessions')) return [];
    if (url.includes('devices')) throw Error('offline');
    if (url.includes('backups')) return [{ protected: true, alerts: [] }, { deletedAt: 'old' }];
    const actions = url.includes('TEAM') ? ['PLATFORM_TEAM_ROLE_CHANGED'] :
      ['PLATFORM_LOGIN', 'PLATFORM_LOGIN_OTP_SENT', 'PLATFORM_LOGIN_FAILED'];
    return { rows: actions.map(action => ({ id: action, action, createdAt: '2026-01-01' })) };
  });
});
afterEach(() => { act(() => root.unmount()); vi.unstubAllGlobals(); });
async function render() {
  await act(async () => root.render(<MemoryRouter><SecurityCenter /></MemoryRouter>));
}
it('requires audit permission before requesting data', async () => {
  expect(areaForRoute('/security')).toBe('audit');
  can.mockReturnValue(false);
  await render();
  expect(get).not.toHaveBeenCalled();
});
it('skips restricted reports and separates sign-ins from OTP messages', async () => {
  can.mockImplementation(area => area === 'audit');
  await render();
  expect(get.mock.calls.flat().join()).not.toMatch(/devices|backups/);
  expect(host.textContent).toContain('Successful sign-ins (1)');
  expect(host.textContent).toContain('Platform role changed');
  const alerts = [...host.querySelectorAll('button')].find(b => b.textContent === 'Alerts (1)');
  act(() => alerts!.click());
  expect(host.textContent).toContain('Failed sign-in');
  expect(host.textContent).not.toContain('Signed in');
});
it('excludes archived restaurants and distinguishes unavailable device counts', async () => {
  await render();
  expect(host.textContent).toContain('1 of 1 protected');
  expect(host.textContent).toContain('Unavailable');
});

it('requests confirmation before revoking another browser', async () => {
  can.mockImplementation(area => area === 'audit');
  get.mockResolvedValueOnce([{ id: 'fixture', current: false, device: 'Test browser' }]);
  revoke.mockResolvedValue({ current: false });
  document.body.append(host);
  try {
    await render();
    const button = (label: string) => Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === label)!;
    await act(async () => button('Revoke').click());
    expect(revoke).not.toHaveBeenCalled();
    await act(async () => button('Revoke session').click());
    expect(revoke).toHaveBeenCalledWith('/api/v1/platform/sessions/fixture');
  } finally { host.remove(); }
});

it('allows owners to confirm a single team device sign-out', async () => {
  document.body.append(host);
  try {
    await render();
    const button = (label: string) => Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === label)!;
    await act(async () => button('Sign out device').click());
    expect(revoke).not.toHaveBeenCalled();
    await act(async () => button('Confirm sign-out').click());
    expect(revoke).toHaveBeenCalledWith('/api/v1/platform/sessions/team/sample');
    expect(host.textContent).toContain('No active team sessions');
  } finally { host.remove(); }
});
