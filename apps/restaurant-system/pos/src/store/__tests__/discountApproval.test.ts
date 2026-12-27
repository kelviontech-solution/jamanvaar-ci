import { describe, it, expect } from 'vitest';
import { isHighDiscount, computeDiscountImpactRupees, isManagerOrAboveRole } from '../posStore';
import { CartItem, MenuItem } from '@jamanvaar/types';

function makeItem(id: string, price: number, qty: number): CartItem {
  return {
    cartItemId: id,
    menuItemId: `menu-${id}`,
    item: {
      id: `menu-${id}`,
      name: id,
      price,
      categoryId: 'cat-1',
      sku: `SKU-${id}`,
      dietaryType: 'VEG',
      isAvailable: true
    } as MenuItem,
    quantity: qty,
    unitPrice: price,
    selectedModifiers: [],
    itemTotal: price * qty
  };
}

describe('JAMANVAAR POS — SEC-013/MED-08 discount manager-approval threshold', () => {
  // POS audit Phase 1 #1: "Block a 100% (or any out-of-policy) discount without a
  // manager PIN... check it server-side, not just in the dialog." This app has no
  // network server round-trip for cart mutations; the store action itself
  // (applyDiscount) is the real boundary, and it calls isHighDiscount before ever
  // touching cart state — these tests pin that gate, not just the UI dialog.

  it('does not flag a small bill-level percentage discount', () => {
    const items = [makeItem('a', 300, 2)]; // 600 subtotal
    expect(isHighDiscount({ scope: 'BILL', type: 'PERCENTAGE', value: 10 }, items)).toBe(false);
  });

  it('flags any bill-level percentage discount over 25%, regardless of rupee value', () => {
    const items = [makeItem('a', 10, 1)]; // tiny subtotal, but % itself is the trigger
    expect(isHighDiscount({ scope: 'BILL', type: 'PERCENTAGE', value: 26 }, items)).toBe(true);
    expect(isHighDiscount({ scope: 'BILL', type: 'PERCENTAGE', value: 25 }, items)).toBe(false);
  });

  it('flags a 100% discount (the exact zero-the-bill case from the audit)', () => {
    const items = [makeItem('a', 300, 2)];
    expect(isHighDiscount({ scope: 'BILL', type: 'PERCENTAGE', value: 100 }, items)).toBe(true);
  });

  it('flags a fixed bill-level discount over ₹500', () => {
    const items = [makeItem('a', 2000, 1)];
    expect(isHighDiscount({ scope: 'BILL', type: 'FIXED', value: 501 }, items)).toBe(true);
    expect(isHighDiscount({ scope: 'BILL', type: 'FIXED', value: 500 }, items)).toBe(false);
  });

  it('flags a fixed discount worth more than a quarter of the bill: the cloud refuses that sale without an approval', () => {
    const items = [makeItem('a', 200, 1)];
    expect(isHighDiscount({ scope: 'BILL', type: 'FIXED', value: 100 }, items)).toBe(true);
    expect(isHighDiscount({ scope: 'BILL', type: 'FIXED', value: 50 }, items)).toBe(false);
  });

  it('MED-08: catches an ITEMS-scope discount that stays under ₹500 per item but exceeds ₹500 in total impact', () => {
    // Five items at ₹499 FIXED each: no single application crosses the ₹500
    // threshold, but the real cash impact (₹2,495) clearly should.
    const items = [makeItem('a', 600, 1), makeItem('b', 600, 1), makeItem('c', 600, 1), makeItem('d', 600, 1), makeItem('e', 600, 1)];
    const params = {
      scope: 'ITEMS' as const,
      type: 'FIXED' as const,
      value: 499,
      itemIds: items.map((i) => i.cartItemId)
    };
    expect(computeDiscountImpactRupees(params, items)).toBe(2495);
    expect(isHighDiscount(params, items)).toBe(true);
  });

  it('does not flag a genuinely small ITEMS-scope discount', () => {
    const items = [makeItem('a', 600, 1), makeItem('b', 600, 1)];
    const params = { scope: 'ITEMS' as const, type: 'FIXED' as const, value: 50, itemIds: items.map((i) => i.cartItemId) };
    expect(isHighDiscount(params, items)).toBe(false);
  });

  it('isManagerOrAboveRole recognizes only manager/owner/super-admin roles', () => {
    expect(isManagerOrAboveRole({ roleId: 'role-manager' })).toBe(true);
    expect(isManagerOrAboveRole({ roleId: 'role-owner' })).toBe(true);
    expect(isManagerOrAboveRole({ roleId: 'role-super-admin' })).toBe(true);
    expect(isManagerOrAboveRole({ roleId: 'role-cashier' })).toBe(false);
    expect(isManagerOrAboveRole(null)).toBe(false);
    expect(isManagerOrAboveRole(undefined)).toBe(false);
  });
});
