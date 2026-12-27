// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { localName, translateStaff } from '../packages/ui/src/StaffLanguage';
import { db } from '../packages/database/src';
import { usePosStore } from '../apps/restaurant-system/pos/src/store/posStore';

describe('dish names follow the staff language', () => {
  const dish = { name: 'Garlic Bread', translations: { gu: { name: 'લસણ બ્રેડ' } } };
  it('uses the name entered in Restaurant Admin, and English when none was entered', () => {
    expect(localName(dish, 'gu')).toBe('લસણ બ્રેડ');
    expect(localName(dish, 'hi')).toBe('Garlic Bread');
    expect(localName(dish, 'en')).toBe('Garlic Bread');
  });
  it('translates counter labels', () => {
    expect(translateStaff('SEND KOT', 'gu')).not.toBe('SEND KOT');
    expect(translateStaff('Hold Order', 'hi')).not.toBe('Hold Order');
  });
});

describe('Tables opens the billing table choice without losing dishes', () => {
  beforeEach(() => usePosStore.getState().startNewBill('DINE_IN'));

  it('keeps unsent dishes with their table and brings them back', () => {
    const [table] = db.tables;
    const item = db.menuItems.find((m) => m.isAvailable)!;
    table.status = 'AVAILABLE';
    table.currentOrderId = undefined;
    usePosStore.getState().setSelectedTable(table);
    usePosStore.getState().addItemToCart(item);

    usePosStore.getState().showTablePicker();
    const picking = usePosStore.getState();
    expect(picking.activeTab).toBe('MENU');
    expect(picking.selectedTable).toBeNull();
    expect(picking.cart.items).toHaveLength(0);

    usePosStore.getState().setSelectedTable(table);
    expect(usePosStore.getState().cart.items.map((l) => l.menuItemId)).toEqual([item.id]);
  });

  it('leaves an unsaved counter cart as it is', () => {
    usePosStore.getState().setOrderType('TAKEAWAY');
    usePosStore.getState().addItemToCart(db.menuItems.find((m) => m.isAvailable)!);
    usePosStore.getState().showTablePicker();
    expect(usePosStore.getState().cart.items).toHaveLength(1);
    expect(usePosStore.getState().orderType).toBe('DINE_IN');
  });
});
