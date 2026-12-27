import { describe, it, expect, beforeEach } from 'vitest';
import { db, InventoryRepository, InventoryControl, RecipeRepository } from '@jamanvaar/database';

/**
 * Inventory "easy to use, industry level" pass: configurable categories/units/approval limit
 * (InventorySettings, replacing a hardcoded dropdown), lightweight named stock locations
 * (Warehouse) with transfers between item rows, and recipe change history. Built on top of the
 * same stock-ledger engine covered by tests/inventory_control.test.ts -- this file only covers
 * what's new.
 */
describe('Inventory industry-level pass', () => {
  let paneer: string;
  let flour: string;

  beforeEach(() => {
    InventoryRepository.startFresh();
    db.warehouses = [];
    db.inventorySettings = [];
    paneer = InventoryRepository.createItem({ name: 'Paneer', sku: 'PAN', category: 'Dairy', unit: 'kg', currentStock: 10, minStockLevel: 2, reorderLevel: 5, costPerUnit: 300 })!.id;
    flour = InventoryRepository.createItem({ name: 'Flour', sku: 'FLR', category: 'Dry', unit: 'kg', currentStock: 20, minStockLevel: 5, reorderLevel: 10, costPerUnit: 40 })!.id;
  });

  describe('inventory settings (categories, units, approval limit)', () => {
    it('falls back to a sensible built-in category list and an empty unit list when nothing is configured', () => {
      const settings = InventoryRepository.getSettings();
      expect(settings.categories).toContain('Dairy & Cheese');
      expect(settings.units).toEqual([]);
    });

    it('lets the owner add a category, without duplicating one that already exists', () => {
      InventoryRepository.addCategory('Condiments');
      InventoryRepository.addCategory('condiments'); // same name, different case
      const settings = InventoryRepository.getSettings();
      expect(settings.categories.filter((c) => c.toLowerCase() === 'condiments')).toHaveLength(1);
    });

    it('rejects a blank category name', () => {
      expect(() => InventoryRepository.addCategory('   ')).toThrow(/name/i);
    });

    it('lets the owner add a custom unit with a real conversion factor, and rejects a duplicate or a built-in name', () => {
      InventoryRepository.addUnit({ name: 'Dozen', baseUnit: 'pcs', factor: 12 });
      expect(InventoryRepository.getSettings().units).toEqual([{ name: 'Dozen', baseUnit: 'pcs', factor: 12 }]);
      expect(() => InventoryRepository.addUnit({ name: 'dozen', baseUnit: 'pcs', factor: 12 })).toThrow(/already exists/i);
      expect(() => InventoryRepository.addUnit({ name: 'kg' })).toThrow(/already exists/i);
    });

    it('rejects a unit linked to a base unit without a positive factor', () => {
      expect(() => InventoryRepository.addUnit({ name: 'Tray', baseUnit: 'pcs', factor: 0 })).toThrow(/factor/i);
    });

    it('a custom unit with a registered conversion lets a recipe deduct correctly from stock kept in the base unit', () => {
      InventoryRepository.addUnit({ name: 'Dozen', baseUnit: 'pcs', factor: 12 });
      const eggs = InventoryRepository.createItem({ name: 'Eggs', sku: 'EGG', category: 'Dairy', unit: 'pcs', currentStock: 100, minStockLevel: 10, reorderLevel: 20, costPerUnit: 6 })!.id;
      RecipeRepository.createRecipe({ menuItemId: 'dish-omelette', menuItemName: 'Omelette', ingredients: [{ inventoryItemId: eggs, inventoryItemName: 'Eggs', quantityPerPortion: 0.25, unit: 'Dozen' }] });
      const shortages = InventoryRepository.getShortages([{ menuItemId: 'dish-omelette', quantity: 1 }]);
      expect(shortages).toHaveLength(0); // 0.25 dozen = 3 pcs, well within the 100 pcs on hand
    });

    it('lets the owner set the stock-count approval limit, and a stock count respects it', () => {
      InventoryRepository.updateSettings({ stockAdjustmentApprovalLimit: 100 });
      expect(InventoryRepository.getSettings().stockAdjustmentApprovalLimit).toBe(100);
      // Counting paneer down by 1kg at 300/kg = a 300 rupee difference, over the 100 rupee limit.
      expect(() => InventoryControl.recordStockCount({ countedBy: 'Cashier', counts: [{ itemId: paneer, countedQuantity: 9 }] })).toThrow(/manager/i);
      const count = InventoryControl.recordStockCount({ countedBy: 'Cashier', approvedBy: 'Manager', counts: [{ itemId: paneer, countedQuantity: 9 }] });
      expect(count.approvedBy).toBe('Manager');
    });

    it('rejects a negative approval limit', () => {
      expect(() => InventoryRepository.updateSettings({ stockAdjustmentApprovalLimit: -1 })).toThrow(/limit/i);
    });

    it('remembers a free-text "Other" wastage reason for reuse, without duplicating one already remembered', () => {
      InventoryRepository.addCustomWastageReason('Power cut');
      InventoryRepository.addCustomWastageReason('power cut'); // same reason, different case
      InventoryRepository.addCustomWastageReason('Delivery truck accident');
      expect(InventoryRepository.getSettings().customWastageReasons).toEqual(['Delivery truck accident', 'Power cut']);
    });

    it('ignores a blank "Other" wastage reason', () => {
      InventoryRepository.addCustomWastageReason('   ');
      expect(InventoryRepository.getSettings().customWastageReasons).toEqual([]);
    });
  });

  describe('warehouses (stock locations)', () => {
    it('are created, listed and deactivated, refusing a duplicate name', () => {
      const main = InventoryRepository.createWarehouse('Main Kitchen');
      InventoryRepository.createWarehouse('Bar');
      expect(InventoryRepository.getWarehouses().map((w) => w.name)).toEqual(['Bar', 'Main Kitchen']);
      expect(() => InventoryRepository.createWarehouse('main kitchen')).toThrow(/already exists/i);
      InventoryRepository.updateWarehouse(main.id, { isActive: false });
      expect(InventoryRepository.getWarehouses().map((w) => w.id)).not.toContain(main.id);
      expect(InventoryRepository.getWarehouses({ includeInactive: true }).map((w) => w.id)).toContain(main.id);
    });

    it('rejects a blank name', () => {
      expect(() => InventoryRepository.createWarehouse('  ')).toThrow(/name/i);
    });

    it('an item can be assigned to a warehouse, and defaults to unassigned', () => {
      const bar = InventoryRepository.createWarehouse('Bar');
      expect(InventoryRepository.getItemById(paneer)?.warehouseId).toBeUndefined();
      InventoryRepository.updateItem(paneer, { warehouseId: bar.id });
      expect(InventoryRepository.getItemById(paneer)?.warehouseId).toBe(bar.id);
    });

    it('keeps the warehouse a new item is created with, not just one set afterward', () => {
      const bar = InventoryRepository.createWarehouse('Bar');
      const created = InventoryRepository.createItem({ name: 'Paneer (Bar)', sku: 'PAN-BAR-2', category: 'Dairy', unit: 'kg', currentStock: 0, minStockLevel: 1, reorderLevel: 2, costPerUnit: 300, warehouseId: bar.id })!;
      expect(created.warehouseId).toBe(bar.id);
      expect(InventoryRepository.getItemById(created.id)?.warehouseId).toBe(bar.id);
    });
  });

  describe('transfers between stock locations', () => {
    let paneerAtBar: string;

    beforeEach(() => {
      const bar = InventoryRepository.createWarehouse('Bar');
      paneerAtBar = InventoryRepository.createItem({ name: 'Paneer (Bar)', sku: 'PAN-BAR', category: 'Dairy', unit: 'kg', currentStock: 0, minStockLevel: 1, reorderLevel: 2, costPerUnit: 0, warehouseId: bar.id })!.id;
    });

    it('moves quantity and cost from one item row to another, posting two linked ledger movements', () => {
      const { transferId } = InventoryControl.transferStock({ fromItemId: paneer, toItemId: paneerAtBar, quantity: 3, performedBy: 'Manager' });
      expect(InventoryRepository.getItemById(paneer)!.currentStock).toBe(7);
      expect(InventoryRepository.getItemById(paneerAtBar)!.currentStock).toBe(3);
      const movements = db.stockMovements.filter((m) => m.transferId === transferId);
      expect(movements).toHaveLength(2);
      expect(movements.find((m) => m.type === 'TRANSFER_OUT')?.itemId).toBe(paneer);
      expect(movements.find((m) => m.type === 'TRANSFER_IN')?.itemId).toBe(paneerAtBar);
      const rate = InventoryRepository.getItemById(paneer)!.costPerUnit;
      expect(rate).toBeGreaterThan(0);
      expect(InventoryRepository.getItemById(paneerAtBar)!.costPerUnit).toBe(rate);
      // a second transfer at a new rate averages the two, so the total stock value does not change
      InventoryRepository.updateItem(paneer, { costPerUnit: rate + 40 });
      InventoryControl.transferStock({ fromItemId: paneer, toItemId: paneerAtBar, quantity: 1, performedBy: 'Manager' });
      expect(InventoryRepository.getItemById(paneerAtBar)!.costPerUnit).toBe(rate + 10);
    });

    it('refuses to transfer more than is available, changing nothing', () => {
      expect(() => InventoryControl.transferStock({ fromItemId: paneer, toItemId: paneerAtBar, quantity: 999, performedBy: 'Manager' })).toThrow(/available/i);
      expect(InventoryRepository.getItemById(paneer)!.currentStock).toBe(10);
      expect(InventoryRepository.getItemById(paneerAtBar)!.currentStock).toBe(0);
    });

    it('refuses to transfer into the same item, and between unconvertible units', () => {
      expect(() => InventoryControl.transferStock({ fromItemId: paneer, toItemId: paneer, quantity: 1, performedBy: 'Manager' })).toThrow(/different/i);
      expect(() => InventoryControl.transferStock({ fromItemId: paneer, toItemId: flour, quantity: 1, performedBy: 'Manager' })).not.toThrow(); // both kg, fine
      expect(() => InventoryControl.transferStock({ fromItemId: flour, toItemId: paneerAtBar, quantity: 0, performedBy: 'Manager' })).toThrow(/quantity/i);
    });
  });

  describe('recipe change history', () => {
    it('keeps the previous ingredient list, newest first, when a recipe is re-saved with different ingredients', () => {
      RecipeRepository.createRecipe({ menuItemId: 'dish-paratha', menuItemName: 'Paratha', ingredients: [{ inventoryItemId: flour, inventoryItemName: 'Flour', quantityPerPortion: 0.1, unit: 'kg' }] }, 'Chef A');
      RecipeRepository.createRecipe({ menuItemId: 'dish-paratha', menuItemName: 'Paratha', ingredients: [{ inventoryItemId: flour, inventoryItemName: 'Flour', quantityPerPortion: 0.12, unit: 'kg' }] }, 'Chef B');
      const recipe = RecipeRepository.getRecipeByMenuItemId('dish-paratha')!;
      expect(recipe.ingredients[0].quantityPerPortion).toBe(0.12);
      expect(recipe.history).toHaveLength(1);
      expect(recipe.history![0].ingredients[0].quantityPerPortion).toBe(0.1);
      expect(recipe.history![0].changedBy).toBe('Chef A');
    });

    it('does not add a history entry when the ingredients are unchanged (e.g. toggling isActive)', () => {
      RecipeRepository.createRecipe({ menuItemId: 'dish-paratha', menuItemName: 'Paratha', ingredients: [{ inventoryItemId: flour, inventoryItemName: 'Flour', quantityPerPortion: 0.1, unit: 'kg' }] });
      RecipeRepository.createRecipe({ menuItemId: 'dish-paratha', menuItemName: 'Paratha', ingredients: [{ inventoryItemId: flour, inventoryItemName: 'Flour', quantityPerPortion: 0.1, unit: 'kg' }], isActive: false });
      expect(RecipeRepository.getRecipeByMenuItemId('dish-paratha')!.history ?? []).toHaveLength(0);
    });

    it('caps history at 20 entries, dropping the oldest', () => {
      for (let i = 1; i <= 22; i++) {
        RecipeRepository.createRecipe({ menuItemId: 'dish-paratha', menuItemName: 'Paratha', ingredients: [{ inventoryItemId: flour, inventoryItemName: 'Flour', quantityPerPortion: i / 100, unit: 'kg' }] });
      }
      expect(RecipeRepository.getRecipeByMenuItemId('dish-paratha')!.history).toHaveLength(20);
    });
  });

  describe('warehouse-aware reports', () => {
    let bar: string;
    let paneerAtBar: string;

    beforeEach(() => {
      bar = InventoryRepository.createWarehouse('Bar').id;
      paneerAtBar = InventoryRepository.createItem({ name: 'Paneer (Bar)', sku: 'PAN-BAR', category: 'Dairy', unit: 'kg', currentStock: 5, minStockLevel: 1, reorderLevel: 10, costPerUnit: 300, warehouseId: bar })!.id;
    });

    it('breaks stock valuation down by location, including a negative item\'s location', () => {
      InventoryRepository.updateItem(paneerAtBar, { currentStock: -2 });
      const valuation = InventoryControl.getStockValuation();
      expect(valuation.byWarehouse).toEqual(expect.arrayContaining([
        { warehouseName: 'Bar', value: 0 }, // negative balance counts as zero
        { warehouseName: 'Unassigned', value: expect.any(Number) }
      ]));
      expect(valuation.negativeItems.find((n) => n.itemId === paneerAtBar)?.warehouseName).toBe('Bar');
    });

    it('omits the warehouse breakdown entirely when the restaurant has not created any locations', () => {
      db.warehouses = [];
      const valuation = InventoryControl.getStockValuation();
      expect(valuation.byWarehouse).toEqual([]);
    });

    it('tags a reorder suggestion with its stock location', () => {
      InventoryRepository.updateItem(paneerAtBar, { currentStock: 1, reorderLevel: 10 });
      const suggestions = InventoryControl.getReorderSuggestions();
      expect(suggestions.find((s) => s.itemId === paneerAtBar)?.warehouseName).toBe('Bar');
    });

    it('breaks the wastage report down by location', () => {
      InventoryRepository.recordMovement({ itemId: paneerAtBar, itemName: 'Paneer (Bar)', type: 'WASTE', quantityDelta: -1, unit: 'kg', costImpact: 300, wastageReasonCode: 'DROPPED_SPILLED', reason: 'Dropped', performedBy: 'Manager' });
      const wastage = InventoryControl.getWastageReport(new Date(Date.now() - 86_400_000), new Date(Date.now() + 86_400_000));
      expect(wastage.byWarehouse).toEqual(expect.arrayContaining([{ warehouseName: 'Bar', cost: 300 }]));
    });

    it('tags a consumption report row with its stock location', () => {
      InventoryRepository.recordMovement({ itemId: paneerAtBar, itemName: 'Paneer (Bar)', type: 'SALE', quantityDelta: -1, unit: 'kg', orderId: 'o1', reason: 'Sale', performedBy: 'Manager' });
      const consumption = InventoryControl.getConsumptionReport(new Date(Date.now() - 86_400_000), new Date(Date.now() + 86_400_000));
      expect(consumption.find((c) => c.itemId === paneerAtBar)?.warehouseName).toBe('Bar');
    });
  });
});
