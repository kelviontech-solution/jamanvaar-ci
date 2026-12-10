// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const api = vi.hoisted(() => ({ patch: vi.fn() }));
vi.mock('../cloud/super-admin-web/src/api/client', () => ({
  api,
  ApiError: class ApiError extends Error {}
}));

import {
  ExtendSubscriptionModal,
  clampExtendDays,
  projectedExpiry,
  EXTEND_MAX_DAYS
} from '../cloud/super-admin-web/src/pages/Subscriptions/ExtendSubscriptionModal';

const DAY = 86400000;
let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  api.patch.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const sub = (over: Partial<{ status: string; expiresAt: string }> = {}) => ({
  id: 'sub-1',
  status: 'PAST_DUE',
  expiresAt: new Date(Date.now() - 10 * DAY).toISOString(),
  plan: { name: 'KIOSK PRO', tier: 'PRO' },
  ...over
});

function render(subscription = sub(), onSaved = vi.fn()) {
  act(() => {
    root.render(<ExtendSubscriptionModal subscription={subscription} restaurantName="the restaurant" onClose={() => {}} onSaved={onSaved} />);
  });
  return onSaved;
}
const button = (text: RegExp) => [...document.body.querySelectorAll('button')].find((b) => text.test(b.textContent ?? ''))!;

describe('ExtendSubscriptionModal', () => {
  it('clamps days to the server limit (1-365) and counts from the later of expiry and now', () => {
    expect(clampExtendDays(0)).toBe(1);
    expect(clampExtendDays(-5)).toBe(1);
    expect(clampExtendDays(9999)).toBe(EXTEND_MAX_DAYS);
    expect(clampExtendDays(NaN)).toBe(1);
    expect(clampExtendDays(30.9)).toBe(30);
    const now = 1_000_000_000_000;
    expect(projectedExpiry(new Date(now - 5 * DAY), 30, now).getTime()).toBe(now + 30 * DAY);
    expect(projectedExpiry(new Date(now + 100 * DAY), 30, now).getTime()).toBe(now + 130 * DAY);
  });

  it('the +365 preset sends days: 365 to the extend endpoint and reports success', async () => {
    api.patch.mockResolvedValue({});
    const onSaved = render();
    act(() => button(/\+365 Days/).click());
    await act(async () => button(/Confirm \(\+365 Days\)/).click());
    expect(api.patch).toHaveBeenCalledWith('/api/v1/subscriptions/sub-1/extend', { days: 365 });
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onSaved.mock.calls[0][0]).toMatch(/365 days/);
  });

  it('tells the operator a PAST_DUE subscription will be restored', () => {
    render(sub({ status: 'PAST_DUE' }));
    expect(document.body.textContent).toMatch(/past due; extending it will/);
  });

  it('blocks extending a suspended subscription', () => {
    render(sub({ status: 'SUSPENDED' }));
    expect(document.body.textContent).toMatch(/Reactivate it first/);
    expect((button(/Confirm/) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the server error and does not report success when the call fails', async () => {
    api.patch.mockRejectedValue(new Error('boom'));
    const onSaved = render();
    await act(async () => button(/Confirm/).click());
    expect(onSaved).not.toHaveBeenCalled();
    expect(document.body.textContent).toMatch(/Failed to extend subscription/);
  });
});
