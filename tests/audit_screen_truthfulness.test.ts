import { describe, it, expect, beforeEach, vi } from 'vitest';
import { db, OrderRepository, KOTRepository, paidKitchenLabel } from '@jamanvaar/database';
import type { ComboDeal, MenuItem, Order, OrderItem } from '@jamanvaar/types';
import { menuItemHints } from '../apps/restaurant-system/pos/src/components/menu/menuItemHints';
import { seatUsage, describeDevice } from '../cloud/super-admin-web/src/pages/Restaurants/deviceSeats';

/** Audit POS-06, POS-20, SA-04/05/09: what the screens say must match what is true. */
describe('a paid order whose food is still due (POS-20)', () => {
  const line: OrderItem = { id: 'l1', orderId: '', menuItemId: 'm1', name: 'Pizza', sku: 'p', quantity: 1, unitPrice: 149, totalPrice: 149, modifiers: [], kitchenStatus: 'PREPARING' };
  let order: Order;
  beforeEach(() => {
    db.resetToDefaultSeed();
    db.kots = [];
    db.orders = [];
    order = OrderRepository.createOrder({ orderType: 'DINE_IN', tableNumber: '1', items: [{ ...line }], subtotal: 149, taxAmount: 0, totalAmount: 149, paymentMethod: 'CASH', paymentStatus: 'PENDING', orderStatus: 'PREPARING' });
    KOTRepository.generateKOT({ orderId: order.id, orderNumber: order.orderNumber, tokenNumber: order.tokenNumber, tableNumber: '1', orderType: 'DINE_IN', cashierName: 'Asha', items: [{ id: 'k1', menuItemId: 'm1', name: 'Pizza', quantity: 1, modifiers: [], kitchenStation: 'Main Kitchen', status: 'PREPARING' }] });
  });

  it('says nothing extra while unpaid', () => expect(paidKitchenLabel(order, db.kots)).toBeNull());

  it('reads Paid · Cooking, then Paid · Ready to serve, then nothing', () => {
    order.paymentStatus = 'SUCCESS';
    expect(paidKitchenLabel(order, db.kots)).toBe('Paid · Cooking');
    order.items[0].kitchenStatus = 'READY';
    expect(paidKitchenLabel(order, db.kots)).toBe('Paid · Ready to serve');
    order.items[0].kitchenStatus = 'SERVED';
    expect(paidKitchenLabel(order, db.kots)).toBeNull();
  });
});

describe('tiles with the same name and price (POS-06)', () => {
  const item = (id: string, name: string, price: number, description = ''): MenuItem => ({ id, name, price, description, sku: id.toUpperCase() }) as MenuItem;
  const bread = item('bread', 'Garlic Bread', 99);
  const soup = item('soup', 'Soup', 80);

  it('are told apart by what is in each deal', () => {
    const items = [item('combo-a', 'Meal Deal', 214), item('combo-b', 'Meal Deal', 214)];
    const combos = [
      { id: 'a', mainItemIds: ['bread'], sideItemIds: [], drinkItemIds: [], dessertItemIds: [] },
      { id: 'b', mainItemIds: ['soup'], sideItemIds: [], drinkItemIds: [], dessertItemIds: [] }
    ] as unknown as ComboDeal[];
    const hints = menuItemHints(items, combos, [...items, bread, soup]);
    expect([hints.get('combo-a'), hints.get('combo-b')]).toEqual(['Garlic Bread', 'Soup']);
  });

  it('fall back to the code when contents and description are identical, and unique dishes get nothing', () => {
    const items = [item('x1', 'Tea', 20, 'Hot'), item('x2', 'Tea', 20, 'Hot'), bread];
    const hints = menuItemHints(items, [], items);
    expect([hints.get('x1'), hints.get('x2'), hints.get('bread')]).toEqual(['X1', 'X2', undefined]);
  });
});

describe('device seats (SA-04/05/09)', () => {
  it('does not count a revoked device as in use', () => {
    expect(seatUsage([{ status: 'ACTIVE' }, { status: 'PENDING' }, { status: 'REVOKED' }])).toEqual({ inUse: 2, revoked: 1, text: '2 registered · 1 revoked' });
  });

  it('names a terminal well enough to lock or revoke the right one', () => {
    const text = describeDevice({ id: 'abcdef123456', type: 'KDS', name: 'Grill screen', branchId: 'b1', lastSeenAt: null }, [{ id: 'b1', name: 'Main Branch' }]);
    expect(text).toBe('Grill screen (ID …123456, Main Branch, never seen)');
  });
});
