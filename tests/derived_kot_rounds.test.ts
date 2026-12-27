import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { db, OrderRepository } from '@jamanvaar/database';
import { SyncOutboxEngine } from '@jamanvaar/sync';
import type { OrderItem } from '@jamanvaar/types';

/**
 * Audit POS-12/13: a device that first saw a table's bill after its second round built one ticket holding both rounds,
 * so it showed one cooking ticket where the counter had two.
 */
describe('tickets a device builds from a synced order', () => {
  const line = (id: string, sentAt?: string): OrderItem => ({
    id, orderId: '', menuItemId: `dish-${id}`, name: id, sku: id, quantity: 1, unitPrice: 100, totalPrice: 100, modifiers: [], kitchenStatus: 'PREPARING', ...(sentAt ? { sentAt } : {})
  });
  const rebuild = () => SyncOutboxEngine.configureTransport({ pushOrders: async () => ({ accepted: [] }), pullOrders: async () => ({ orders: [], cursor: 0 }) } as never);
  const seed = (items: OrderItem[]) =>
    OrderRepository.createOrder({ orderType: 'DINE_IN', tableNumber: '1', items, subtotal: 200, taxAmount: 0, totalAmount: 200, paymentMethod: 'CASH', paymentStatus: 'PENDING', orderStatus: 'PREPARING' });

  beforeEach(() => {
    db.resetToDefaultSeed();
    db.kots = [];
    db.orders = [];
  });
  afterEach(() => SyncOutboxEngine.configureTransport(null));

  it('keeps each round the counter sent as its own ticket, with the time it was sent', () => {
    seed([line('bread', '2026-12-27T10:00:00.000Z'), line('pizza', '2026-12-27T10:05:00.000Z')]);

    rebuild();

    const tickets = [...db.kots].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    expect(tickets.map((k) => k.items.map((i) => i.name))).toEqual([['bread'], ['pizza']]);
    expect(tickets.map((k) => k.type)).toEqual(['FIRST', 'ADDITIONAL']);
    expect(tickets[0].createdAt).toBe('2026-12-27T10:00:00.000Z');
  });

  it('dishes sent together stay on one ticket, and rebuilding again adds nothing', () => {
    seed([line('bread', '2026-12-27T10:00:00.000Z'), line('soup', '2026-12-27T10:00:00.000Z')]);

    rebuild();
    rebuild();

    expect(db.kots).toHaveLength(1);
    expect(db.kots[0].items).toHaveLength(2);
  });
});
