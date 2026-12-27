import { describe, it, expect, beforeEach } from 'vitest';
import { db, InventoryRepository } from '@jamanvaar/database';
import type { Order } from '@jamanvaar/types';

/**
 * An ice-cream parlour or a café sells things bought ready-made (cones, cold drinks, water bottles) that are not cooked
 * from ingredients. The owner's request of 2026-12-27: track those too, without building recipes.
 */
const sale = (id: string, menuItemId: string, qty: number): Order =>
  ({ id, orderNumber: id, orderStatus: 'CONFIRMED', paymentStatus: 'PENDING', items: [{ id: `${id}-l1`, menuItemId, name: 'x', quantity: qty }] }) as unknown as Order;

describe('ready-to-sell items (bought and sold as they are)', () => {
  beforeEach(() => InventoryRepository.startFresh());

  it('one step puts the item on the menu and in stock, linked one piece per sale', () => {
    const r = InventoryRepository.createReadyToSellItem({ name: 'Chocolate Cone', price: 60, newCategoryName: 'Ice Creams', openingStock: 24, costPerUnit: 32, reorderLevel: 6 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.menuItem).toMatchObject({ name: 'Chocolate Cone', price: 60 });
    expect(db.categories.find((c) => c.id === r.menuItem.categoryId)?.name).toBe('Ice Creams');
    expect(r.item).toMatchObject({ name: 'Chocolate Cone', unit: 'pcs', currentStock: 24, costPerUnit: 32, reorderLevel: 6, soldAsIs: { menuItemId: r.menuItem.id } });
    const recipe = db.recipes.find((x) => x.menuItemId === r.menuItem.id)!;
    expect(recipe.ingredients).toEqual([expect.objectContaining({ inventoryItemId: r.item.id, quantityPerPortion: 1, unit: 'pcs' })]);
  });

  it('each one sold takes one off stock, and it goes sold out at zero', () => {
    const r = InventoryRepository.createReadyToSellItem({ name: 'Coke 300 ml', price: 40, newCategoryName: 'Cold Drinks', unit: 'bottles', openingStock: 3, costPerUnit: 22, reorderLevel: 1 });
    if (!r.ok) throw Error(r.message);
    InventoryRepository.reconcileOrder(sale('o-rts-1', r.menuItem.id, 2));
    expect(InventoryRepository.getItemById(r.item.id)!.currentStock).toBe(1);
    InventoryRepository.reconcileOrder(sale('o-rts-2', r.menuItem.id, 1));
    expect(InventoryRepository.getItemById(r.item.id)!.currentStock).toBe(0);
    expect(db.menuItems.find((m) => m.id === r.menuItem.id)!.isAvailable).toBe(false);
  });

  it('refuses a missing price, a negative stock and a name already in stock, in plain words', () => {
    expect(InventoryRepository.createReadyToSellItem({ name: 'Water', price: 0, newCategoryName: 'Drinks', openingStock: 1, costPerUnit: 5, reorderLevel: 0 })).toMatchObject({ ok: false, message: expect.stringContaining('selling price') });
    expect(InventoryRepository.createReadyToSellItem({ name: 'Water', price: 20, newCategoryName: 'Drinks', openingStock: -1, costPerUnit: 5, reorderLevel: 0 })).toMatchObject({ ok: false });
    expect(InventoryRepository.createReadyToSellItem({ name: 'Water', price: 20, newCategoryName: 'Drinks', openingStock: 10, costPerUnit: 5, reorderLevel: 0 }).ok).toBe(true);
    expect(InventoryRepository.createReadyToSellItem({ name: 'water', price: 20, newCategoryName: 'Drinks', openingStock: 10, costPerUnit: 5, reorderLevel: 0 })).toMatchObject({ ok: false, message: expect.stringContaining('already in your stock') });
  });
});
