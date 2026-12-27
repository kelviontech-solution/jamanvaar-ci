// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, BusinessDayRepository, KeyValueStore, ShiftRepository } from '@jamanvaar/database';
import { PosCloseDayModal } from '../apps/restaurant-system/pos/src/components/days/PosCloseDayModal';
import { PosShiftAndCashView } from '../apps/restaurant-system/pos/src/components/shift/PosShiftAndCashView';
import { usePosStore } from '../apps/restaurant-system/pos/src/store/posStore';

let root: Root, container: HTMLDivElement;
const PRINTER = { ...db.configuredPrinters[0], id: 'p1', name: 'Counter printer', role: 'REPORT' } as (typeof db.configuredPrinters)[number];
const MANAGER = { id: 'mgr', fullName: 'Meera Manager', roleId: 'role-manager' } as never;
const CASHIER = { id: 'cash', fullName: 'Chirag Cashier', roleId: 'role-cashier' } as never;
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes(text))!;
const type = (label: string, value: string) => act(() => {
  const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  KeyValueStore.reset(); localStorage.clear();
  db.resetToDefaultSeed(); db.orders = []; db.shifts = []; db.kots = []; db.cashMovements = [];
  BusinessDayRepository.getActiveBusinessDay();
  usePosStore.setState({ currentUser: MANAGER, posTerminalId: 'this-counter', pendingOverride: null });
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); });

const openChecklist = () => {
  act(() => root.render(<PosCloseDayModal businessDay={BusinessDayRepository.getActiveBusinessDay()} isOpen onClose={() => {}} onClosedSuccess={() => {}} />));
  act(() => button('Step 2').click());
};

describe('A register whose computer no longer works does not block the day close', () => {
  it('a manager counts its drawer, gives a reason and closes it from another counter', () => {
    const dead = ShiftRepository.openShift('cash', 'Chirag Cashier', 500, 'dead-counter');
    const mine = ShiftRepository.openShift('mgr', 'Meera Manager', 0, 'this-counter');
    ShiftRepository.closeShift(mine.id, 0);
    openChecklist();
    expect(button('Step 3').disabled).toBe(true);
    act(() => button('That computer cannot be used').click());
    expect(document.body.textContent).toContain('Expected in that drawer: ₹500');
    expect(button('Close this register').disabled).toBe(true);
    type('Cash counted in that drawer', '480');
    expect(button('Close this register').disabled).toBe(true); // a reason is always required
    type('What happened to that computer', 'Power supply burnt');
    act(() => button('Close this register').click());
    expect(dead).toMatchObject({ status: 'CLOSED', actualCash: 480, cashVariance: -20 });
    expect(dead.notes).toContain('Power supply burnt');
    expect(db.auditLogs.some((l) => l.action === 'SHIFT_CLOSE' && l.username === 'Meera Manager' && l.details.includes(dead.id))).toBe(true);
    expect(button('Step 3').disabled).toBe(false);
  });
  it('a cashier needs a manager PIN first', () => {
    usePosStore.setState({ currentUser: CASHIER });
    const dead = ShiftRepository.openShift('x', 'Other', 0, 'dead-counter');
    ShiftRepository.openShift('cash', 'Chirag Cashier', 0, 'this-counter');
    openChecklist();
    act(() => button('That computer cannot be used').click());
    type('Cash counted in that drawer', '0'); type('What happened to that computer', 'Stolen');
    act(() => button('Close this register').click());
    expect(dead.status).toBe('OPEN');
    const pending = usePosStore.getState().pendingOverride!;
    expect(pending.title).toMatch(/another register/i);
    act(() => { void pending.onApprove!('Meera Manager'); });
    expect(dead.status).toBe('CLOSED');
  });
  it('is never offered for this counter\'s own open shift, which has its own count screen', () => {
    ShiftRepository.openShift('mgr', 'Meera Manager', 0, 'this-counter');
    openChecklist();
    expect(button('That computer cannot be used')).toBeUndefined();
  });
});

describe('Closing a shift on a counter with no printer', () => {
  const close = () => {
    const shift = ShiftRepository.openShift('mgr', 'Meera Manager', 0, 'this-counter');
    act(() => root.render(<PosShiftAndCashView />));
    act(() => button('Close Shift').click());
    act(() => document.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
    act(() => button('Finalize & Close Shift').click());
    return shift;
  };
  it('finishes: the dialog closes and says no report was printed', () => {
    db.configuredPrinters = [];
    const jobs = db.printJobs.length;
    expect(close().status).toBe('CLOSED');
    expect(button('Finalize & Close Shift')).toBeUndefined();
    expect(document.body.textContent).toContain('No printer is set up');
    expect(db.printJobs.length).toBe(jobs);
  });
  it('still sends the report when there is a printer', () => {
    db.configuredPrinters = [PRINTER];
    const jobs = db.printJobs.length;
    close();
    expect(db.printJobs.length).toBe(jobs + 1);
    expect(document.body.textContent).toContain('Closing report sent to');
  });
});
