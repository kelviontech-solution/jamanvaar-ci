import { beforeEach, describe, expect, it } from 'vitest';
import { CustomerRepository, db, OrderRepository, ShiftRepository } from '@jamanvaar/database';

/** The counter that refunds a bill is often not the one that sold it, and may hold the bill without its points. */
describe('refund at another counter', () => {
  const phone = '9822233344';
  const guest = () => CustomerRepository.getByPhone(phone)!;
  const sale = (total: number) => {
    const order = OrderRepository.createOrder({ orderType: 'TAKEAWAY', items: [{ id: 'l1', menuItemId: 'none', name: 'Dish', quantity: 1, unitPrice: total, totalPrice: total, modifiers: [] }], subtotal: total, totalAmount: total, customerPhone: phone, customerName: 'Asha' } as any);
    CustomerRepository.recordLoyaltyEvent(guest(), `redeem:${order.id}`, -150);
    OrderRepository.settleOrder(order.id, 'CASH', total);
    // What the second counter holds: the bill without what it earned or used, and the guest's synced ledger.
    order.loyaltyPointsEarned = undefined; order.loyaltyPointsRedeemed = undefined;
    return order;
  };
  beforeEach(() => {
    db.resetToDefaultSeed(); db.orders = []; db.customerAccounts = []; db.shifts = [];
    ShiftRepository.openShift('cashier', 'Cashier', 0);
    CustomerRepository.createCustomer({ phone, name: 'Asha', loyaltyPoints: 200 });
    CustomerRepository.updateProgramSettings({ earnPoints: 1, perRupeesSpent: 10, enabled: true });
  });

  it('a full refund gives back the points spent, takes back the points earned, and only once', () => {
    const order = sale(300);
    expect(guest().loyaltyPoints).toBe(200 - 150 + 30);
    OrderRepository.refundOrder(order.id, 300, 'Returned', 'Manager');
    expect(guest().loyaltyPoints).toBe(200);
    expect(guest().totalSpend).toBe(0);
    expect(guest().totalVisits).toBe(0);
    expect(() => OrderRepository.refundOrder(order.id, 300, 'Again', 'Manager')).toThrow();
    expect(guest().loyaltyPoints).toBe(200);
  });

  it('a partial refund takes back only its share of the points earned', () => {
    const order = sale(300);
    OrderRepository.refundOrder(order.id, 150, 'One dish cold', 'Manager');
    expect(guest().loyaltyPoints).toBe(200 - 150 + 15);
  });
});
