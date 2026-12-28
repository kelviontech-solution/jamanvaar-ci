// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { StaffModal } from '../apps/restaurant-system/pos-admin/src/components/StaffModal';
import { StaffRepository, db } from '@jamanvaar/database';

const push = vi.hoisted(() => vi.fn());
vi.mock('@jamanvaar/sync', async importOriginal => ({ ...await importOriginal<typeof import('@jamanvaar/sync')>(), syncStaffUsers: push, pendingStaffChanges: () => 0 }));

it('checks confirmation and saves a custom PIN without showing it on the success screen', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  db.resetToDefaultSeed();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const saved = vi.fn();
  const fill = (input: HTMLInputElement, value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  try {
    await act(async () => root.render(<StaffModal isOpen staffToEdit={null} onClose={() => {}} onSaved={saved} />));
    fill(host.querySelector<HTMLInputElement>('input[type=text]')!, 'Test Employee');
    act(() => host.querySelectorAll<HTMLInputElement>('input[type=radio]')[1].click());
    const fields = host.querySelectorAll<HTMLInputElement>('input[type=password]');
    fill(fields[0], '0482');
    fill(fields[1], '0483');
    const submit = () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    act(() => { submit(); });
    expect(host.textContent).toContain('same four digits');
    expect(db.users).toHaveLength(0);
    fill(fields[1], '0482');
    await act(async () => {
      submit();
      await vi.waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    });
    expect(host.textContent).toContain('Custom PIN saved');
    expect(host.textContent).not.toContain('0482');
    expect(push).toHaveBeenCalledWith({ push: true });
    expect((await StaffRepository.verifyPin('0482'))?.user.fullName).toBe('Test Employee');
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
