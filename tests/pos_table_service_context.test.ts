import { describe, it, expect, beforeEach } from 'vitest';
import { db, ShiftRepository, TableRepository, OrderRepository, HeldOrderRepository, KOTRepository } from '@jamanvaar/database';
import { usePosStore } from '../apps/restaurant-system/pos/src/store/posStore';

/**
 * Audit POS-03/04 (switching service type carried a table's bill into Takeaway) and POS-15/21
 * (a table was offered to the next party while the paid food was still being cooked).
 */
describe('POS table and service-type context', () => {
  const pos = () => usePosStore.getState();
  const itemA = () => db.menuItems[0];
  const itemB = () => db.menuItems[1];
  const table = () => db.tables[0];
  const names = (items: { name: string }[]) => items.map((i) => i.name);
  const cartNames = () => pos().cart.items.map((i) => i.item.name);

  beforeEach(() => {
    db.resetToDefaultSeed();
    db.menuItems = db.menuItems.map((item) => ({ ...item, modifierGroupIds: [] }));
    db.shifts = [];
    ShiftRepository.openShift('qa-cashier', 'QA Cashier', 0);
    pos().startNewBill('TAKEAWAY');
  });

  /** Table 1, one dish already in the kitchen. */
  const seatAndSend = () => {
    pos().setOrderType('DINE_IN');
    pos().setSelectedTable(table());
    pos().addItemToCart(itemA());
    pos().sendKOT();
    return OrderRepository.getOrderById(table().currentOrderId!)!;
  };

  it('switching to Takeaway opens an empty bill and leaves the table order as sent', () => {
    const order = seatAndSend();

    expect(pos().setOrderType('TAKEAWAY').ok).toBe(true);

    expect(pos().cart.items).toEqual([]);
    expect(pos().cart.totalPayable).toBe(0);
    expect(pos().selectedTable).toBeNull();
    expect(names(OrderRepository.getOrderById(order.id)!.items)).toEqual([itemA().name]);
    expect(OrderRepository.getOrderById(order.id)!.orderType).toBe('DINE_IN');
    expect(table().currentOrderId).toBe(order.id);
  });

  it('a new takeaway after the switch is its own order, not an addition to the table', () => {
    const order = seatAndSend();
    pos().setOrderType('TAKEAWAY');
    pos().addItemToCart(itemB());
    const paid = pos().completePayment('CASH', pos().cart.totalPayable, 'TXN-TA')!;

    expect(paid.id).not.toBe(order.id);
    expect(paid.tableId).toBeUndefined();
    expect(names(OrderRepository.getOrderById(order.id)!.items)).toEqual([itemA().name]);
  });

  it('with unsent dishes, switching asks first and changes nothing until answered', () => {
    seatAndSend();
    pos().addItemToCart(itemB());

    const result = pos().setOrderType('TAKEAWAY');

    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ needsUnsentChoice: true });
    expect(pos().orderType).toBe('DINE_IN');
    expect(cartNames()).toEqual([itemA().name, itemB().name]);
  });

  it('SAVE keeps the unsent dish with the table, and reopening brings it back unsent', () => {
    const order = seatAndSend();
    pos().addItemToCart(itemB());

    expect(pos().setOrderType('TAKEAWAY', 'SAVE').ok).toBe(true);
    expect(pos().cart.items).toEqual([]);

    expect(pos().loadOrderFromTable(table()).ok).toBe(true);
    expect(cartNames()).toEqual([itemA().name, itemB().name]);

    const addOn = pos().sendKOT()!;
    expect(addOn.flatMap((k) => names(k.items))).toEqual([itemB().name]);
    expect(names(OrderRepository.getOrderById(order.id)!.items).sort()).toEqual([itemA().name, itemB().name].sort());
  });

  it('DISCARD drops only the unsent dish', () => {
    const order = seatAndSend();
    pos().addItemToCart(itemB());

    expect(pos().setOrderType('TAKEAWAY', 'DISCARD').ok).toBe(true);
    pos().loadOrderFromTable(table());

    expect(cartNames()).toEqual([itemA().name]);
    expect(names(OrderRepository.getOrderById(order.id)!.items)).toEqual([itemA().name]);
  });

  it('paying while the food is cooking holds the table and gives the counter a clean bill', () => {
    const order = seatAndSend();
    const total = pos().cart.totalPayable;

    pos().completePayment('CASH', total, 'TXN-HELD');

    expect(table().status).toBe('CLEANING');
    expect(table().currentOrderId).toBe(order.id);
    expect(pos().cart.items).toEqual([]);
    expect(pos().selectedTable).toBeNull();
    expect(pos().setSelectedTable(table()).ok && pos().selectedTable?.id === table().id && cartNames().length > 0).toBe(false);
    expect(pos().loadOrderFromTable(table()).ok).toBe(false);
    TableRepository.releaseSettledTables();
    expect(table().status).toBe('CLEANING');

    TableRepository.updateTableStatus(table().id, 'AVAILABLE');
    expect(table().status).toBe('AVAILABLE');
    expect(table().currentOrderId).toBeUndefined();
  });

  it('a table whose food was served is free as soon as it is paid', () => {
    const order = seatAndSend();
    for (const kot of KOTRepository.getKOTsForOrder(order.id)) KOTRepository.updateKOTStatus(kot.id, 'SERVED');

    pos().completePayment('CASH', pos().cart.totalPayable, 'TXN-SERVED');

    expect(table().status).toBe('AVAILABLE');
    expect(table().currentOrderId).toBeUndefined();
  });

  it('a second payment attempt for the settled bill records nothing', () => {
    const order = seatAndSend();
    const total = pos().cart.totalPayable;
    pos().completePayment('CASH', total, 'TXN-1');
    const orders = db.orders.length;

    const again = pos().completePayment('CASH', total, 'TXN-2');

    expect(again).toBeNull();
    expect(db.orders.length).toBe(orders);
    expect(OrderRepository.getOrderById(order.id)!.paymentStatus).toBe('SUCCESS');
  });

  it('a saved table draft recalled from the held list rejoins the same bill, not a second one', () => {
    const order = seatAndSend();
    pos().addItemToCart(itemB());
    pos().setOrderType('TAKEAWAY', 'SAVE');
    const orders = db.orders.length;

    expect(pos().recallHeldOrder(HeldOrderRepository.getAllHeld()[0].id).ok).toBe(true);
    pos().sendKOT();

    expect(db.orders.length).toBe(orders);
    expect(HeldOrderRepository.getAllHeld()).toEqual([]);
    expect(names(OrderRepository.getOrderById(order.id)!.items).sort()).toEqual([itemA().name, itemB().name].sort());
  });
});
