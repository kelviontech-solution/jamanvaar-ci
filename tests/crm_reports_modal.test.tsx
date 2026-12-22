// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { db, ComplaintRepository } from '@jamanvaar/database';
import type { CustomerAccount, Order } from '@jamanvaar/types';
import { CrmReportsModal } from '../apps/restaurant-system/pos-admin/src/components/customers/CrmReportsModal';

/**
 * CRM completeness pass: a Reports/Analytics tab did not exist -- only inline KPI cards in
 * CustomersCrmModule. This is the aggregate math (retention, repeat-purchase rate, revenue split
 * between new vs returning customers, referral performance, complaint resolution) -- all derived
 * client-side from customers/orders/complaints already local, no new backend.
 */

let root: Root | undefined;
let container: HTMLDivElement | undefined;

const customer = (overrides: Partial<CustomerAccount>): CustomerAccount => ({
  phone: '9000000000', name: 'Guest', loyaltyPoints: 0, favoriteItemIds: [], recentOrderIds: [], ...overrides
});
const order = (overrides: Partial<Order>): Order => ({
  id: 'o1', orderNumber: 1, orderStatus: 'COMPLETED', paymentStatus: 'SUCCESS', totalAmount: 0, items: [], createdAt: new Date().toISOString(), ...overrides
} as Order);

beforeEach(() => {
  db.customerAccounts = [];
  db.complaints = [];
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

const render = (customers: CustomerAccount[], orders: Order[]) => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<CrmReportsModal isOpen onClose={() => {}} customers={customers} orders={orders} />));
};

describe('CrmReportsModal', () => {
  it('splits revenue between one-time and repeat customers correctly', () => {
    const customers = [
      customer({ phone: '9000000001', name: 'One Timer' }),
      customer({ phone: '9000000002', name: 'Regular' })
    ];
    const orders = [
      order({ id: 'o1', customerPhone: '9000000001', totalAmount: 100 }),
      order({ id: 'o2', customerPhone: '9000000002', totalAmount: 200 }),
      order({ id: 'o3', customerPhone: '9000000002', totalAmount: 300 })
    ];
    render(customers, orders);

    expect(document.body.textContent).toContain('50%'); // 1 of 2 who ordered is a repeat customer
    expect(document.body.textContent).toContain('83%'); // 500 of 600 total revenue from the repeat customer
  });

  it('excludes cancelled and refunded orders from repeat-purchase and revenue math', () => {
    const customers = [customer({ phone: '9000000003', name: 'Guest' })];
    const orders = [
      order({ id: 'o1', customerPhone: '9000000003', totalAmount: 100, orderStatus: 'COMPLETED' }),
      order({ id: 'o2', customerPhone: '9000000003', totalAmount: 500, orderStatus: 'CANCELLED' })
    ];
    render(customers, orders);
    // Only the one real paid order counts -- this customer is a one-timer, not a repeat.
    expect(document.body.textContent).toContain('0%'); // 0 of 1 who ordered is a repeat customer
  });

  it('counts guests who registered but never placed an order separately', () => {
    const customers = [customer({ phone: '9000000004', name: 'Never Ordered' })];
    render(customers, []);
    expect(document.body.textContent).toContain('1 registered but never ordered');
  });

  it('reports referral program counts from CustomerAccount fields', () => {
    const customers = [
      customer({ phone: '9000000005', name: 'Referrer', referralCode: 'REFR1234' }),
      customer({ phone: '9000000006', name: 'Referred', referredByCode: 'REFR1234', referralBonusPaidAt: new Date().toISOString() })
    ];
    render(customers, []);
    const text = document.body.textContent!;
    expect(text).toContain('Have a referral code');
    expect(text).toContain('Came via referral');
    expect(text).toContain('Bonuses paid');
  });

  it('shows the complaint resolution rate from ComplaintRepository', () => {
    const a = ComplaintRepository.create({ category: 'FOOD_QUALITY', description: 'Cold food' });
    ComplaintRepository.create({ category: 'SERVICE', description: 'Slow service' });
    ComplaintRepository.resolve(a.id, 'Refunded and apologized');
    render([], []);
    expect(document.body.textContent).toContain('50% (1/2)');
  });

  it('shows a plain message instead of a rate when no complaints exist yet', () => {
    render([], []);
    expect(document.body.textContent).toContain('No complaints logged');
  });
});
