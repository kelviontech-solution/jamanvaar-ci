import { describe, it, expect, beforeEach } from 'vitest';
import { db, InventoryRepository, RecipeRepository, InventoryControl, DEFAULT_TOLERANCE_PERCENT } from '@jamanvaar/database';

/**
 * Give or take on recipe portions: a pizza uses 300 g of dough, but no dough ball is exactly 300 g.
 * Stock is still taken off at the exact recipe amount; the tolerance only decides when a gap is normal.
 */

const sell = (id: string, qty: number) =>
  InventoryRepository.reconcileOrder({ id, orderNumber: id, orderStatus: 'CONFIRMED', items: [{ id: `${id}-l`, menuItemId: 'pizza', name: 'Pizza', quantity: qty }] } as any);
const period = () => [new Date(Date.now() - 60000), new Date(Date.now() + 60000)] as const;

describe('give or take on recipe portions', () => {
  let dough: string;
  const recipe = (tolerancePercent?: number) =>
    RecipeRepository.createRecipe({
      menuItemId: 'pizza',
      menuItemName: 'Pizza',
      ingredients: [{ inventoryItemId: dough, inventoryItemName: 'Dough', quantityPerPortion: 300, unit: 'g', ...(tolerancePercent === undefined ? {} : { tolerancePercent }) }]
    });
  const avtRow = () => InventoryControl.getActualVsTheoretical(...period()).find((r) => r.itemId === dough)!;

  beforeEach(() => {
    InventoryRepository.startFresh();
    db.inventorySettings = [];
    dough = InventoryRepository.createItem({ name: 'Dough', sku: 'DGH-TOL', category: 'Bakery', unit: 'kg', currentStock: 10, minStockLevel: 0, reorderLevel: 0, costPerUnit: 40 })!.id;
  });

  it('uses 5% by default, the restaurant default when set, and a recipe line value over both', () => {
    recipe();
    expect(InventoryControl.tolerancePercentFor(dough)).toBe(DEFAULT_TOLERANCE_PERCENT);
    InventoryRepository.updateSettings({ defaultTolerancePercent: 8 });
    expect(InventoryRepository.getSettings().defaultTolerancePercent).toBe(8);
    expect(InventoryControl.tolerancePercentFor(dough)).toBe(8);
    recipe(2);
    expect(InventoryControl.tolerancePercentFor(dough)).toBe(2);
    expect(() => InventoryRepository.updateSettings({ defaultTolerancePercent: 60 })).toThrow(/0 and 50/);
    expect(() => InventoryRepository.updateSettings({ defaultTolerancePercent: NaN })).toThrow(/0 and 50/);
  });

  it('keeps the give or take on the saved recipe, clamps it to 50% and drops a bad value', () => {
    expect(recipe(3).ingredients[0].tolerancePercent).toBe(3);
    expect(RecipeRepository.getRecipeByMenuItemId('pizza')!.ingredients[0].tolerancePercent).toBe(3);
    expect(recipe(80).ingredients[0].tolerancePercent).toBe(50);
    expect('tolerancePercent' in recipe(NaN).ingredients[0]).toBe(false);
    // An old recipe without the field keeps working and has no field added.
    expect('tolerancePercent' in recipe().ingredients[0]).toBe(false);
  });

  it('still takes off exactly the recipe amount on a sale', () => {
    recipe(5);
    sell('o-tol-exact', 20);
    expect(InventoryRepository.getItemById(dough)!.currentStock).toBeCloseTo(4, 6); // 10 kg - 20 x 300 g
  });

  it('marks a small usage gap as WITHIN and a big one as OVER in actual vs theoretical', () => {
    recipe();
    sell('o-tol-avt', 20); // 6 kg used by recipe, allowed ±5% = 0.3 kg
    InventoryControl.recordStockCount({ countedBy: 'T', counts: [{ itemId: dough, countedQuantity: 3.8 }] }); // 0.2 kg more used
    expect(avtRow()).toMatchObject({ counted: true, variance: -0.2, tolerancePercent: 5, allowedVariance: 0.3, status: 'WITHIN', overBy: 0 });

    InventoryControl.recordStockCount({ countedBy: 'T', counts: [{ itemId: dough, countedQuantity: 3.5 }] }); // 0.5 kg more used in total
    const over = avtRow();
    expect(over).toMatchObject({ variance: -0.5, status: 'OVER' });
    expect(over.overBy).toBeCloseTo(0.2, 6);
  });

  it('uses the recipe line value for the usage band', () => {
    recipe(2);
    sell('o-tol-line', 20); // allowed ±2% of 6 kg = 0.12 kg
    InventoryControl.recordStockCount({ countedBy: 'T', counts: [{ itemId: dough, countedQuantity: 3.8 }] });
    const row = avtRow();
    expect(row).toMatchObject({ tolerancePercent: 2, allowedVariance: 0.12, status: 'OVER' });
    expect(row.overBy).toBeCloseTo(0.08, 6);
  });

  it('labels each stock count line normal or not, and still corrects stock to the count', () => {
    recipe();
    sell('o-tol-count', 20); // system says 4 kg, ±5% = 0.2 kg
    const normal = InventoryControl.recordStockCount({ countedBy: 'T', counts: [{ itemId: dough, countedQuantity: 3.85 }] });
    expect(normal.lines[0]).toMatchObject({ variance: -0.15, tolerancePercent: 5, withinTolerance: true });
    expect(InventoryRepository.getItemById(dough)!.currentStock).toBeCloseTo(3.85, 6);

    const check = InventoryControl.recordStockCount({ countedBy: 'T', counts: [{ itemId: dough, countedQuantity: 3 }] });
    expect(check.lines[0]).toMatchObject({ variance: -0.85, withinTolerance: false });
    expect(InventoryRepository.getItemById(dough)!.currentStock).toBe(3);
  });

  it('helper treats the band edge as normal', () => {
    expect(InventoryControl.isWithinTolerance(-0.2, 4, 5)).toBe(true);
    expect(InventoryControl.isWithinTolerance(0.21, 4, 5)).toBe(false);
    expect(InventoryControl.isWithinTolerance(0, 0, 5)).toBe(true);
  });
});
