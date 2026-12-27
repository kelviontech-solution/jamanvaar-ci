import { describe, it, expect, beforeEach } from 'vitest';
import { db, ShiftRepository, OrderRepository, CustomerRepository } from '@jamanvaar/database';
import { usePosStore } from '../apps/restaurant-system/pos/src/store/posStore';

describe('adding a customer to a bill after Instant Bill', () => {
  beforeEach(() => {
    db.resetToDefaultSeed();
    db.shifts = []; ShiftRepository.openShift('qa-cashier', 'QA Cashier', 0);
    usePosStore.getState().clearCart();
  });

  it('records the customer and credits the bill once, and never moves it to someone else', async () => {
    usePosStore.getState().addItemToCart(db.menuItems[0], [], '', 3);
    const bill = (await usePosStore.getState().executeInstantBill('CASH'))!;
    expect(bill.customerPhone).toBeFalsy();

    const updated = OrderRepository.attachCustomerToBill(bill.id, '9000000451', 'QA Guest')!;
    expect(updated.customerPhone).toBe('9000000451');
    expect(updated.customerName).toBe('QA Guest');
    expect(updated.totalAmount).toBe(bill.totalAmount);
    const points = CustomerRepository.getOrCreateAccount('9000000451').loyaltyPoints;
    expect(points).toBe(50 + (updated.loyaltyPointsEarned ?? 0));

    expect(OrderRepository.attachCustomerToBill(bill.id, '9000000452', 'Other')).toBeNull();
    expect(CustomerRepository.getOrCreateAccount('9000000451').loyaltyPoints).toBe(points);
  });
});
