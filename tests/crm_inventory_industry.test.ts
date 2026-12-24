import { describe, it, expect, beforeEach } from 'vitest';
import { db, InventoryRepository, RecipeRepository, InventoryControl, CustomerRepository, MarketingRepository, FeedbackRepository, ComplaintRepository, CustomerCreditRepository, MarketingCampaignSync, GoodsReceiptSync, PurchaseOrderSync, StockCountSync } from '@jamanvaar/database';
import { planAllowsNavItem, filterNavSectionsByPlan } from '../apps/restaurant-system/pos-admin/src/navigation/navAccess';
import { ReportDataEngine } from '../apps/restaurant-system/pos-admin/src/components/reports/reportDataEngine';
import type { Order } from '@jamanvaar/types';

/**
 * Regression tests for docs/reports/CRM_INVENTORY_FIX_LIST.md and the industry gap work in
 * docs/reports/CRM_INVENTORY_INDUSTRY_GAP_ANALYSIS.md. Each describe() names the item it covers.
 */

const order = (id: string, qty: number, status: Order['orderStatus'] = 'CONFIRMED'): Order =>
  ({ id, orderNumber: id, orderStatus: status, paymentStatus: 'PENDING', items: [{ id: `${id}-l1`, menuItemId: 'dish-1', name: 'Paneer Tikka', quantity: qty }] }) as unknown as Order;

describe('FX-02 stock give-back on cancel is counted once across devices', () => {
  let paneer: string;
  beforeEach(() => {
    InventoryRepository.startFresh();
    paneer = InventoryRepository.createItem({ name: 'Paneer', sku: 'PAN-FX02', category: 'Dairy', unit: 'kg', currentStock: 10, minStockLevel: 1, reorderLevel: 2, costPerUnit: 300 })!.id;
    RecipeRepository.createRecipe({ menuItemId: 'dish-1', menuItemName: 'Paneer Tikka', ingredients: [{ inventoryItemId: paneer, inventoryItemName: 'Paneer', quantityPerPortion: 200, unit: 'g' }] });
  });
  const stock = () => InventoryRepository.getItemById(paneer)!.currentStock;

  it('deducts on sale and gives back exactly once, even when restore is called twice', () => {
    const o = order('o-fx02-a', 2);
    InventoryRepository.reconcileOrder(o);
    expect(stock()).toBeCloseTo(9.6);
    InventoryRepository.restoreForOrder(o, 'Order cancelled');
    InventoryRepository.restoreForOrder(o, 'Order cancelled');
    expect(stock()).toBeCloseTo(10);
  });

  it('uses a deterministic id, so the same give-back already received from another device is not booked again', () => {
    const o = order('o-fx02-b', 2);
    InventoryRepository.reconcileOrder(o);
    // The cancelling device's give-back arrives through the ledger first (mirror row + stock change).
    const id = `restore:${o.id}:${o.items[0].id}:${paneer}:2>0`;
    db.stockMovements.unshift({ id: `remote:${id}`, itemId: paneer, itemName: 'Paneer', type: 'SALE_REVERSAL', quantityDelta: 0.4, unit: 'kg', reason: 'x', performedBy: 'Another device', timestamp: new Date().toISOString(), remote: true });
    InventoryRepository.getItemById(paneer)!.currentStock += 0.4;
    InventoryRepository.restoreForOrder(o, 'Order cancelled');
    expect(stock()).toBeCloseTo(10);
    expect(db.stockMovements.filter((m) => m.id.endsWith(id))).toHaveLength(1);
  });
});

describe('FX-13/14/15/16 inventory accuracy', () => {
  let paneer: string;
  let supplier: string;
  beforeEach(() => {
    InventoryRepository.startFresh();
    db.menuItems = db.menuItems.filter((m) => m.id !== 'dish-1');
    db.menuItems.push({ id: 'dish-1', name: 'Paneer Tikka', price: 300, isAvailable: true, categoryId: 'c1' } as any);
    paneer = InventoryRepository.createItem({ name: 'Paneer', sku: 'PAN-ACC', category: 'Dairy', unit: 'kg', currentStock: 0, minStockLevel: 0, reorderLevel: 0, costPerUnit: 0 })!.id;
    supplier = InventoryControl.addSupplier({ name: 'Dairy Co ACC' }).id;
    RecipeRepository.createRecipe({ menuItemId: 'dish-1', menuItemName: 'Paneer Tikka', ingredients: [{ inventoryItemId: paneer, inventoryItemName: 'Paneer', quantityPerPortion: 200, unit: 'g' }] });
  });
  const item = () => InventoryRepository.getItemById(paneer)!;

  it('FX-16 switches the dish off when less than one portion is left, and back on when restocked', () => {
    InventoryControl.receiveGoods({ supplierId: supplier, receivedBy: 'T', lines: [{ itemId: paneer, quantity: 0.5, unitCost: 300 }] });
    const dish = () => db.menuItems.find((m) => m.id === 'dish-1')!;
    expect(dish().isAvailable).toBe(true);
    InventoryRepository.reconcileOrder(order('o-acc-1', 2)); // 0.5 - 0.4 = 0.1 kg left, less than one 200 g portion
    expect(item().currentStock).toBeCloseTo(0.1);
    expect(dish().isAvailable).toBe(false);
    InventoryControl.receiveGoods({ supplierId: supplier, receivedBy: 'T', lines: [{ itemId: paneer, quantity: 1, unitCost: 300 }] });
    expect(dish().isAvailable).toBe(true);
  });

  it('FX-13 a reversed sale goes back into its batch, never above what the batch received', () => {
    InventoryControl.receiveGoods({ supplierId: supplier, receivedBy: 'T', lines: [{ itemId: paneer, quantity: 1, unitCost: 300, expiryDate: new Date(Date.now() + 5 * 86400000).toISOString() }] });
    const o = order('o-acc-2', 2);
    InventoryRepository.reconcileOrder(o);
    expect(db.inventoryBatches[0].quantityRemaining).toBeCloseTo(0.6);
    InventoryRepository.restoreForOrder(o);
    expect(db.inventoryBatches[0].quantityRemaining).toBeCloseTo(1);
  });

  it('FX-14 values consumption at the cost when it was sold, even after the price changes', () => {
    InventoryControl.receiveGoods({ supplierId: supplier, receivedBy: 'T', lines: [{ itemId: paneer, quantity: 2, unitCost: 300 }] });
    InventoryRepository.reconcileOrder(order('o-acc-3', 5)); // 1 kg at Rs 300
    InventoryRepository.updateItem(paneer, { costPerUnit: 500 });
    const from = new Date(Date.now() - 60000), to = new Date(Date.now() + 60000);
    expect(InventoryControl.getConsumptionReport(from, to).find((r) => r.itemId === paneer)!.valueConsumed).toBeCloseTo(300);
  });

  it('FX-15 reorder usage is net of voided sales', () => {
    InventoryControl.receiveGoods({ supplierId: supplier, receivedBy: 'T', lines: [{ itemId: paneer, quantity: 14, unitCost: 300 }] });
    const o = order('o-acc-4', 35); // 7 kg sold
    InventoryRepository.reconcileOrder(o);
    InventoryRepository.restoreForOrder(o); // all given back
    InventoryRepository.updateItem(paneer, { reorderLevel: 100 });
    const s = InventoryControl.getReorderSuggestions().find((r) => r.itemId === paneer)!;
    expect(s.averageDailyUse).toBe(0);
  });
});

describe('FX-11 / FX-18 customer lookups', () => {
  beforeEach(() => { db.customerAccounts = []; });
  it('finds, updates and deletes a customer saved as +91 by its plain number', () => {
    db.customerAccounts.push({ phone: '+91 98765 11111', name: 'Old Format', loyaltyPoints: 0, favoriteItemIds: [], recentOrderIds: [] });
    expect(CustomerRepository.updateCustomer('9876511111', { notes: 'x' })?.notes).toBe('x');
    expect(CustomerRepository.addFollowup('9876511111', 'called', 'u1')).not.toBeNull();
    expect(CustomerRepository.deleteCustomer('9876511111')).toBe(true);
    expect(db.customerAccounts).toHaveLength(0);
  });
  it('a placeholder "Valued Guest" takes the first real name it is given, but a real name is never overwritten', () => {
    CustomerRepository.getOrCreateAccount('9876522222');
    expect(CustomerRepository.getOrCreateAccount('9876522222', 'Meera').name).toBe('Meera');
    expect(CustomerRepository.getOrCreateAccount('9876522222', 'Someone Else').name).toBe('Meera');
  });
});

describe('FX-06 plan feature flags', () => {
  const sections = [{ section: 'A', items: [{ id: 'CUSTOMERS' }, { id: 'INVENTORY' }, { id: 'INVENTORY_CONTROL' }, { id: 'MENU' }] }];
  it('hide a section only when the plan explicitly switches it off', () => {
    expect(filterNavSectionsByPlan(sections, undefined)[0].items).toHaveLength(4);
    expect(filterNavSectionsByPlan(sections, { inventoryManagement: true })[0].items).toHaveLength(4);
    expect(filterNavSectionsByPlan(sections, { inventoryManagement: false })[0].items.map((i) => i.id)).toEqual(['CUSTOMERS', 'MENU']);
    expect(planAllowsNavItem('CUSTOMERS', { customerManagement: false })).toBe(false);
    expect(planAllowsNavItem('MENU', { customerManagement: false, inventoryManagement: false })).toBe(true);
  });
});

describe('FX-04 report tiles get real data', () => {
  const range = { startDate: new Date(Date.now() - 3600000), endDate: new Date(Date.now() + 3600000), preset: 'TODAY', label: 'Today' } as any;
  it('food cost summary only costs dishes with a recipe and says how much was left out', () => {
    const summary = ReportDataEngine.getFoodCostSummary([
      { id: 'a', name: 'A', sku: '', categoryName: '', quantitySold: 2, grossRevenue: 600, avgSellingPrice: 300, revenueSharePercent: 0, foodCostEstimate: 90, grossMarginPercent: 70 },
      { id: 'b', name: 'B', sku: '', categoryName: '', quantitySold: 1, grossRevenue: 200, avgSellingPrice: 200, revenueSharePercent: 0, foodCostEstimate: null, grossMarginPercent: null }
    ]);
    expect(summary).toMatchObject({ costedRevenue: 600, costedFoodCost: 180, foodCostPercent: 30, grossMarginPercent: 70, uncostedDishes: 1, uncostedRevenue: 200 });
  });
  it('loyalty report reads the ledger for the period and the balance owed now', () => {
    db.customerAccounts = [];
    const c = CustomerRepository.getOrCreateAccount('9876533333', 'Ravi');
    CustomerRepository.earnPointsForOrder('9876533333', 1000, 'ord-loy-1');
    CustomerRepository.redeemPoints('9876533333', 30);
    const r = ReportDataEngine.getLoyaltyReport(range);
    expect(r.pointsIssued).toBe(100);
    expect(r.pointsRedeemed).toBe(30);
    expect(r.outstandingPoints).toBe(c.loyaltyPoints);
  });
});

describe('FX-09 purchasing records and campaigns now sync', () => {
  it('a new goods receipt, purchase order, stock count and campaign each become a record to push', () => {
    InventoryRepository.startFresh();
    db.marketingCampaigns = [];
    for (const s of [GoodsReceiptSync, PurchaseOrderSync, StockCountSync, MarketingCampaignSync]) { s.stampChanges(); }
    const before = [GoodsReceiptSync, PurchaseOrderSync, StockCountSync, MarketingCampaignSync].map((s) => s.collectSyncRecords().length);
    const item = InventoryRepository.createItem({ name: 'Rice', sku: 'RICE-SYNC', category: 'Grains', unit: 'kg', currentStock: 5, minStockLevel: 1, reorderLevel: 2, costPerUnit: 60 })!.id;
    const sup = InventoryControl.addSupplier({ name: 'Grain Co SYNC' }).id;
    InventoryControl.createPurchaseOrder({ supplierId: sup, orderedBy: 'T', lines: [{ itemId: item, quantity: 10, expectedUnitCost: 60 }] });
    InventoryControl.receiveGoods({ supplierId: sup, receivedBy: 'T', lines: [{ itemId: item, quantity: 10, unitCost: 60 }] });
    InventoryControl.recordStockCount({ countedBy: 'T', counts: [{ itemId: item, countedQuantity: 15 }] });
    MarketingRepository.createCampaign({ name: 'Diwali', messageTemplate: 'Hi {{name}}', segmentFilter: {} });
    const after = [GoodsReceiptSync, PurchaseOrderSync, StockCountSync, MarketingCampaignSync].map((s) => { s.stampChanges(); return s.collectSyncRecords().length; });
    after.forEach((n, i) => expect(n).toBe(before[i] + 1));
  });
});

describe('C-01 loyalty rules and expiry', () => {
  const base = { earnPoints: 1, perRupeesSpent: 10, enabled: true };
  beforeEach(() => { db.customerAccounts = []; CustomerRepository.updateProgramSettings({ ...base, pointsExpiryMonths: 0, minBillToEarn: 0, minBillToRedeem: 0, maxRedeemPercentOfBill: 0, redemptionApprovalAbovePoints: 0 }); });
  const line = (price: number) => ({ item: { id: 'i', categoryId: 'c' } as any, unitPrice: price, itemTotal: price });

  it('a bill under the minimum earns no points but still counts the visit and spend', () => {
    CustomerRepository.updateProgramSettings({ ...base, minBillToEarn: 500 });
    CustomerRepository.getOrCreateAccount('9876544444', 'A');
    expect(CustomerRepository.earnPointsForOrder('9876544444', 300, 'o-min-1')).toBe(0);
    expect(CustomerRepository.earnPointsForOrder('9876544444', 800, 'o-min-2')).toBe(80);
    expect(CustomerRepository.getByPhone('9876544444')).toMatchObject({ totalVisits: 2, totalSpend: 1100 });
  });

  it('a reward needs the minimum bill, and never covers more than the allowed share of it', () => {
    const reward = { id: 'r', name: 'R', description: '', pointsCost: 100, isActive: true, discountKind: 'FIXED' as const, discountAmount: 200 };
    expect(CustomerRepository.rewardDiscount(reward, [line(300)], 300)).toBe(200);
    CustomerRepository.updateProgramSettings({ ...base, minBillToRedeem: 500, maxRedeemPercentOfBill: 25 });
    expect(CustomerRepository.rewardDiscount(reward, [line(300)], 300)).toBe(0);
    expect(CustomerRepository.rewardDiscount(reward, [line(600)], 600)).toBe(150);
  });

  it('rejects nonsense rules', () => {
    expect(() => CustomerRepository.updateProgramSettings({ ...base, maxRedeemPercentOfBill: 150 })).toThrow();
    expect(() => CustomerRepository.updateProgramSettings({ ...base, pointsExpiryMonths: -1 })).toThrow();
  });

  it('expires only what is left of old points, oldest first, once per day', () => {
    CustomerRepository.updateProgramSettings({ ...base, pointsExpiryMonths: 6 });
    const c = CustomerRepository.getOrCreateAccount('9876555555', 'Old');
    c.createdAt = '2025-01-01T00:00:00.000Z'; // the 50 welcome points are old
    c.loyaltyLedger!['earn:old'] = { points: 100, spend: 1000, visits: 1, at: '2025-02-01T00:00:00.000Z' };
    c.loyaltyLedger!['earn:new'] = { points: 30, spend: 300, visits: 1, at: new Date().toISOString() };
    c.loyaltyLedger!['redeem:x'] = { points: -40, spend: 0, visits: 0, at: new Date().toISOString() };
    CustomerRepository.recordLoyaltyEvent(c, 'noop', 0); // refresh the balance: 50 + 100 + 30 - 40 = 140
    expect(c.loyaltyPoints).toBe(140);
    expect(CustomerRepository.pointsExpiringSoon(c)).toBe(110);
    expect(CustomerRepository.expirePoints()).toBe(110); // old 150, minus the 40 already spent
    expect(c.loyaltyPoints).toBe(30); // the recent points are kept
    expect(CustomerRepository.expirePoints()).toBe(0); // idempotent the same day
  });

  it('does nothing when no expiry is set', () => {
    const c = CustomerRepository.getOrCreateAccount('9876566666');
    c.createdAt = '2020-01-01T00:00:00.000Z';
    expect(CustomerRepository.expirePoints()).toBe(0);
    expect(c.loyaltyPoints).toBe(50);
  });
});

describe('C-03 low ratings open a follow-up', () => {
  beforeEach(() => { db.feedbacks = []; db.complaints = []; });
  it('opens one complaint per low rating, never twice, and never for a good one or a deleted one', () => {
    db.feedbacks.push({ id: 'f1', kioskId: 'K', rating: 1, tags: ['Food Quality'], comments: 'cold', createdAt: new Date().toISOString() });
    db.feedbacks.push({ id: 'f2', kioskId: 'K', rating: 5, tags: [], createdAt: new Date().toISOString() });
    db.feedbacks.push({ id: 'f3', kioskId: 'K', rating: 2, tags: ['Speed'], createdAt: new Date().toISOString() });
    expect(FeedbackRepository.raiseLowRatingFollowUps()).toBe(2);
    expect(FeedbackRepository.raiseLowRatingFollowUps()).toBe(0);
    const c1 = ComplaintRepository.getById('fb-f1')!;
    expect(c1).toMatchObject({ category: 'FOOD_QUALITY', priority: 'HIGH', status: 'NEW' });
    expect(ComplaintRepository.getById('fb-f3')!.category).toBe('SERVICE');
    ComplaintRepository.delete('fb-f1');
    expect(FeedbackRepository.raiseLowRatingFollowUps()).toBe(0);
  });
  it('ignores old ratings, so the first run does not flood the console', () => {
    db.feedbacks.push({ id: 'old', kioskId: 'K', rating: 1, tags: [], createdAt: '2025-01-01T00:00:00.000Z' });
    expect(FeedbackRepository.raiseLowRatingFollowUps()).toBe(0);
  });
});

describe('I-06 actual vs theoretical usage', () => {
  it('shows recipe and waste use against the shelf, with the count gap as variance', () => {
    InventoryRepository.startFresh();
    const flour = InventoryRepository.createItem({ name: 'Flour', sku: 'FLR-AVT', category: 'Dry', unit: 'kg', currentStock: 0, minStockLevel: 0, reorderLevel: 0, costPerUnit: 0 })!.id;
    const sup = InventoryControl.addSupplier({ name: 'Mill AVT' }).id;
    RecipeRepository.createRecipe({ menuItemId: 'naan', menuItemName: 'Naan', ingredients: [{ inventoryItemId: flour, inventoryItemName: 'Flour', quantityPerPortion: 100, unit: 'g' }] });
    InventoryControl.receiveGoods({ supplierId: sup, receivedBy: 'T', lines: [{ itemId: flour, quantity: 10, unitCost: 50 }] });
    InventoryRepository.reconcileOrder({ id: 'o-avt', orderNumber: 'o-avt', orderStatus: 'CONFIRMED', items: [{ id: 'l', menuItemId: 'naan', name: 'Naan', quantity: 20 }] } as any); // 2 kg
    InventoryRepository.recordMovement({ itemId: flour, itemName: 'Flour', type: 'WASTE', quantityDelta: -0.5, unit: 'kg', reason: 'spill', performedBy: 'T' });
    InventoryControl.recordStockCount({ countedBy: 'T', counts: [{ itemId: flour, countedQuantity: 7 }] }); // expected 7.5, shelf 7
    const row = InventoryControl.getActualVsTheoretical(new Date(Date.now() - 60000), new Date(Date.now() + 60000)).find((r) => r.itemId === flour)!;
    expect(row).toMatchObject({ counted: true, opening: 0, purchased: 10, theoreticalUse: 2.5, actualUse: 3, closing: 7, variance: -0.5, varianceValue: -25 });
  });
});

describe('I-01 modifiers and sizes consume ingredients', () => {
  let dough: string, cheese: string, onion: string;
  const pizza = (id: string, qty: number, optionIds: string[]) =>
    ({ id, orderNumber: id, orderStatus: 'CONFIRMED', items: [{ id: `${id}-l`, menuItemId: 'pizza', name: 'Pizza', quantity: qty, modifiers: optionIds.map((optionId) => ({ groupId: 'g', groupName: 'g', optionId, optionName: optionId, priceDelta: 0 })) }] }) as any;
  beforeEach(() => {
    InventoryRepository.startFresh();
    const mk = (name: string, sku: string) => InventoryRepository.createItem({ name, sku, category: 'X', unit: 'kg', currentStock: 10, minStockLevel: 0, reorderLevel: 0, costPerUnit: 100 })!.id;
    dough = mk('Dough', 'D-MOD'); cheese = mk('Cheese', 'C-MOD'); onion = mk('Onion', 'O-MOD');
    RecipeRepository.createRecipe({
      menuItemId: 'pizza', menuItemName: 'Pizza',
      ingredients: [
        { inventoryItemId: dough, inventoryItemName: 'Dough', quantityPerPortion: 200, unit: 'g' },
        { inventoryItemId: cheese, inventoryItemName: 'Cheese', quantityPerPortion: 50, unit: 'g' },
        { inventoryItemId: onion, inventoryItemName: 'Onion', quantityPerPortion: 20, unit: 'g' }
      ],
      modifierIngredients: [
        { optionId: 'extra-cheese', optionName: 'Extra cheese', inventoryItemId: cheese, inventoryItemName: 'Cheese', quantityPerPortion: 30, unit: 'g' },
        { optionId: 'no-onion', optionName: 'No onion', inventoryItemId: onion, inventoryItemName: 'Onion', quantityPerPortion: -20, unit: 'g' }
      ],
      sizeMultipliers: { large: 1.5 }
    });
  });
  const stock = (id: string) => InventoryRepository.getItemById(id)!.currentStock;

  it('a plain pizza uses the base recipe', () => {
    InventoryRepository.reconcileOrder(pizza('p1', 1, []));
    expect([stock(dough), stock(cheese), stock(onion)].map((n) => +n.toFixed(3))).toEqual([9.8, 9.95, 9.98]);
  });
  it('extra cheese adds, no onion removes, and a large size scales the base', () => {
    const o = pizza('p2', 2, ['large', 'extra-cheese', 'no-onion']);
    InventoryRepository.reconcileOrder(o);
    // per portion: dough 300 g, cheese 75 + 30 = 105 g, onion 30 - 20 = 10 g; two portions
    expect([stock(dough), stock(cheese), stock(onion)].map((n) => +n.toFixed(3))).toEqual([9.4, 9.79, 9.98]);
    InventoryRepository.restoreForOrder(o);
    expect([stock(dough), stock(cheese), stock(onion)].map((n) => +n.toFixed(3))).toEqual([10, 10, 10]);
  });
  it('a removal never takes an ingredient below zero for a portion', () => {
    RecipeRepository.createRecipe({ menuItemId: 'pizza', menuItemName: 'Pizza', ingredients: [{ inventoryItemId: onion, inventoryItemName: 'Onion', quantityPerPortion: 20, unit: 'g' }], modifierIngredients: [{ optionId: 'no-onion', optionName: 'No onion', inventoryItemId: onion, inventoryItemName: 'Onion', quantityPerPortion: -50, unit: 'g' }] });
    InventoryRepository.reconcileOrder(pizza('p3', 1, ['no-onion']));
    expect(stock(onion)).toBe(10);
  });
  it('shortage warnings include the modifiers', () => {
    InventoryRepository.updateItem(cheese, { currentStock: 0.1 });
    expect(InventoryRepository.getShortages([{ menuItemId: 'pizza', quantity: 1, modifiers: [{ optionId: 'extra-cheese' }] }])).toHaveLength(0);
    expect(InventoryRepository.getShortages([{ menuItemId: 'pizza', quantity: 2, modifiers: [{ optionId: 'extra-cheese' }] }])[0]).toMatchObject({ itemName: 'Cheese' });
  });
});

describe('I-03/I-04/I-05 purchasing: GST, charges, returns and what is owed', () => {
  let oil: string, rice: string, sup: string;
  beforeEach(() => {
    InventoryRepository.startFresh();
    InventoryRepository.updateSettings({ purchaseTaxRecoverable: false });
    oil = InventoryRepository.createItem({ name: 'Oil', sku: 'OIL-P', category: 'Oils', unit: 'l', currentStock: 0, minStockLevel: 0, reorderLevel: 0, costPerUnit: 0, purchaseUnit: 'tin', purchaseUnitFactor: 15 })!.id;
    rice = InventoryRepository.createItem({ name: 'Rice', sku: 'RICE-P', category: 'Grains', unit: 'kg', currentStock: 0, minStockLevel: 0, reorderLevel: 0, costPerUnit: 0 })!.id;
    sup = InventoryControl.addSupplier({ name: 'Wholesale P' }).id;
  });
  const item = (id: string) => InventoryRepository.getItemById(id)!;

  it('GST that cannot be claimed back becomes part of the ingredient cost; the bill owed includes it', () => {
    const g = InventoryControl.receiveGoods({ supplierId: sup, receivedBy: 'T', lines: [{ itemId: rice, quantity: 10, unitCost: 50, taxPercent: 5 }] });
    expect(g).toMatchObject({ goodsTotal: 500, taxTotal: 25, totalCost: 525 });
    expect(g.lines[0]).toMatchObject({ unitCost: 50, taxPercent: 5, taxAmount: 25 });
    expect(item(rice).costPerUnit).toBe(52.5);
  });

  it('GST that is claimed back stays out of the cost, but is still owed to the supplier', () => {
    InventoryRepository.updateSettings({ purchaseTaxRecoverable: true });
    const g = InventoryControl.receiveGoods({ supplierId: sup, receivedBy: 'T', lines: [{ itemId: rice, quantity: 10, unitCost: 50, taxPercent: 18 }] });
    expect(g.totalCost).toBe(590);
    expect(item(rice).costPerUnit).toBe(50);
  });

  it('charges and discount are shared across lines by value', () => {
    const g = InventoryControl.receiveGoods({ supplierId: sup, receivedBy: 'T', charges: 100, discount: 40, lines: [{ itemId: rice, quantity: 10, unitCost: 30 }, { itemId: oil, quantity: 15, unitCost: 20 }] });
    expect(g.totalCost).toBe(660); // 300 + 300 + 100 - 40
    expect(item(rice).costPerUnit).toBe(33); // (300 + 30) / 10
    expect(item(oil).costPerUnit).toBe(22); // (300 + 30) / 15
  });

  it('keeps the pack quantity typed by the user for the delivery record', () => {
    const g = InventoryControl.receiveGoods({ supplierId: sup, receivedBy: 'T', lines: [{ itemId: oil, quantity: 30, unitCost: 120, purchaseQuantity: 2, purchaseUnit: 'tin' }] });
    expect(g.lines[0]).toMatchObject({ quantity: 30, purchaseQuantity: 2, purchaseUnit: 'tin' });
    expect(item(oil).currentStock).toBe(30);
  });

  it('rejects silly GST and a discount bigger than the bill', () => {
    expect(() => InventoryControl.receiveGoods({ supplierId: sup, receivedBy: 'T', lines: [{ itemId: rice, quantity: 1, unitCost: 10, taxPercent: 90 }] })).toThrow(/GST/);
    expect(() => InventoryControl.receiveGoods({ supplierId: sup, receivedBy: 'T', discount: 50, lines: [{ itemId: rice, quantity: 1, unitCost: 10 }] })).toThrow(/discount/i);
    expect(item(rice).currentStock).toBe(0);
  });

  it('a return takes stock out of that delivery batch, reduces what is owed, and cannot exceed what came in', () => {
    InventoryControl.receiveGoods({ supplierId: sup, receivedBy: 'T', lines: [{ itemId: rice, quantity: 5, unitCost: 40, expiryDate: new Date(Date.now() + 2 * 86400000).toISOString() }] });
    const g2 = InventoryControl.receiveGoods({ supplierId: sup, receivedBy: 'T', lines: [{ itemId: rice, quantity: 10, unitCost: 50, taxPercent: 5, expiryDate: new Date(Date.now() + 30 * 86400000).toISOString() }] });
    const r = InventoryControl.returnToSupplier({ receiptId: g2.id, returnedBy: 'T', lines: [{ itemId: rice, quantity: 4, reason: 'damaged bags' }] });
    expect(r.totalValue).toBe(210); // 4 x 52.50 landed
    expect(item(rice).currentStock).toBe(11);
    expect(db.inventoryBatches.find((b) => b.receiptId === g2.id)!.quantityRemaining).toBe(6);
    expect(db.inventoryBatches.find((b) => b.receiptId !== g2.id)!.quantityRemaining).toBe(5);
    expect(db.stockMovements[0]).toMatchObject({ type: 'PURCHASE_RETURN', quantityDelta: -4 });
    expect(() => InventoryControl.returnToSupplier({ receiptId: g2.id, returnedBy: 'T', lines: [{ itemId: rice, quantity: 7, reason: 'x' }] })).toThrow(/only 6/);
    expect(() => InventoryControl.returnToSupplier({ receiptId: g2.id, returnedBy: 'T', lines: [{ itemId: rice, quantity: 1, reason: ' ' }] })).toThrow(/why/);
    expect(InventoryControl.getSupplierBalance(sup)).toMatchObject({ billed: 725, returned: 210, outstanding: 515 });
  });

  it('payments reduce the balance and the statement runs in order', () => {
    InventoryControl.receiveGoods({ supplierId: sup, receivedBy: 'T', lines: [{ itemId: rice, quantity: 10, unitCost: 50 }] });
    InventoryControl.recordSupplierPayment({ supplierId: sup, amount: 300, method: 'UPI', reference: 'UTR123', paidBy: 'T' });
    expect(() => InventoryControl.recordSupplierPayment({ supplierId: sup, amount: 0, method: 'UPI', paidBy: 'T' })).toThrow();
    expect(InventoryControl.getSupplierBalance(sup).outstanding).toBe(200);
    const st = InventoryControl.getSupplierStatement(sup);
    expect(st.map((e) => [e.kind, e.balance])).toEqual([['BILL', 500], ['PAYMENT', 200]]);
  });
});

describe('C-04 House Account: what customers owe', () => {
  const bill = (id: string, phone: string, total: number, over: Record<string, unknown> = {}) =>
    db.orders.push({ id, orderNumber: id, customerPhone: phone, totalAmount: total, orderStatus: 'COMPLETED', paymentStatus: 'SUCCESS', paymentMethod: 'CREDIT', createdAt: new Date().toISOString(), items: [], ...over } as any);
  beforeEach(() => {
    db.customerAccounts = []; db.customerCreditPayments = [];
    db.orders = db.orders.filter((o) => !o.id.startsWith('ha-'));
    CustomerRepository.createCustomer({ phone: '9876577777', name: 'Office Co' });
  });

  it('counts House Account bills and split parts, never cancelled/refunded ones or other tenders', () => {
    bill('ha-1', '9876577777', 1000);
    bill('ha-2', '+91 98765 77777', 600, { paymentMethod: 'SPLIT', paymentSplits: [{ method: 'CASH', amount: 200 }, { method: 'HOUSE_ACCOUNT', amount: 400 }] });
    bill('ha-3', '9876577777', 500, { orderStatus: 'CANCELLED' });
    bill('ha-4', '9876577777', 500, { orderStatus: 'REFUNDED', paymentStatus: 'REFUNDED' });
    bill('ha-5', '9876577777', 300, { paymentMethod: 'CASH' });
    expect(CustomerCreditRepository.getBalance('9876577777')).toMatchObject({ charged: 1400, settled: 0, outstanding: 1400 });
    expect(CustomerCreditRepository.getDebtors()[0]).toMatchObject({ phone: '9876577777', outstanding: 1400 });
  });

  it('payments reduce what is owed, cannot overpay, and the statement runs in order', () => {
    bill('ha-6', '9876577777', 1000);
    CustomerCreditRepository.recordPayment({ phone: '9876577777', amount: 400, method: 'UPI', reference: 'UTR9', receivedBy: 'T' });
    expect(() => CustomerCreditRepository.recordPayment({ phone: '9876577777', amount: 700, method: 'CASH', receivedBy: 'T' })).toThrow(/only owes/);
    expect(CustomerCreditRepository.getBalance('9876577777').outstanding).toBe(600);
    expect(CustomerCreditRepository.getStatement('9876577777').map((e) => [e.kind, e.balance])).toEqual([['BILL', 1000], ['PAYMENT', 600]]);
  });

  it('a credit limit blocks a bill that would exceed it; no limit means no block', () => {
    bill('ha-7', '9876577777', 800);
    expect(CustomerCreditRepository.canCharge('9876577777', 5000).ok).toBe(true);
    CustomerRepository.updateCustomer('9876577777', { creditLimit: 1000 });
    expect(CustomerCreditRepository.canCharge('9876577777', 150).ok).toBe(true);
    expect(CustomerCreditRepository.canCharge('9876577777', 250)).toMatchObject({ ok: false });
    expect(CustomerCreditRepository.canCharge('9800000000', 1).ok).toBe(false);
  });
});

describe('I-02 prepared items and production', () => {
  let onion: string, butter: string, gravy: string;
  beforeEach(() => {
    InventoryRepository.startFresh();
    onion = InventoryRepository.createItem({ name: 'Onion', sku: 'ON-PR', category: 'Veg', unit: 'kg', currentStock: 20, minStockLevel: 0, reorderLevel: 0, costPerUnit: 30 })!.id;
    butter = InventoryRepository.createItem({ name: 'Butter', sku: 'BU-PR', category: 'Dairy', unit: 'kg', currentStock: 5, minStockLevel: 0, reorderLevel: 0, costPerUnit: 500 })!.id;
    gravy = InventoryRepository.createItem({ name: 'Makhani gravy', sku: 'GR-PR', category: 'Prep', unit: 'kg', currentStock: 0, minStockLevel: 0, reorderLevel: 0, costPerUnit: 0 })!.id;
    InventoryControl.setProductionRecipe(gravy, { yieldQuantity: 10, ingredients: [{ inventoryItemId: onion, quantityPerPortion: 6 }, { inventoryItemId: butter, quantityPerPortion: 500, unit: 'g' }] }, 'T');
  });
  const stockOf = (id: string) => InventoryRepository.getItemById(id)!;

  it('a run uses the raw ingredients, adds the prepared item, and prices it at what went in', () => {
    const r = InventoryControl.produce({ itemId: gravy, quantity: 5, producedBy: 'T' }); // half a batch: 3 kg onion, 0.25 kg butter
    expect(r.cost).toBe(215); // 3 x 30 + 0.25 x 500
    expect(stockOf(onion).currentStock).toBe(17);
    expect(stockOf(butter).currentStock).toBe(4.75);
    expect(stockOf(gravy).currentStock).toBe(5);
    expect(stockOf(gravy).costPerUnit).toBe(43);
    expect(InventoryControl.getProductionRuns(new Date(Date.now() - 60000), new Date(Date.now() + 60000))).toHaveLength(1);
  });

  it('a dish made with the prepared item deducts the gravy, not the raw ingredients again', () => {
    InventoryControl.produce({ itemId: gravy, quantity: 10, producedBy: 'T' });
    RecipeRepository.createRecipe({ menuItemId: 'pbm', menuItemName: 'Paneer Butter Masala', ingredients: [{ inventoryItemId: gravy, inventoryItemName: 'Makhani gravy', quantityPerPortion: 150, unit: 'g' }] });
    InventoryRepository.reconcileOrder({ id: 'o-pr', orderNumber: 'o-pr', orderStatus: 'CONFIRMED', items: [{ id: 'l', menuItemId: 'pbm', name: 'PBM', quantity: 4 }] } as any);
    expect(stockOf(gravy).currentStock).toBeCloseTo(9.4);
    expect(stockOf(onion).currentStock).toBe(14);
    expect(InventoryControl.getDishCosts().find((d) => d.menuItemId === 'pbm')!.cost).toBeCloseTo(0.15 * 43);
  });

  it('refuses a recipe that uses itself, a loop, or an unconvertible unit', () => {
    expect(() => InventoryControl.setProductionRecipe(gravy, { yieldQuantity: 1, ingredients: [{ inventoryItemId: gravy, quantityPerPortion: 1 }] }, 'T')).toThrow(/itself/);
    InventoryControl.setProductionRecipe(onion, { yieldQuantity: 1, ingredients: [{ inventoryItemId: butter, quantityPerPortion: 1 }] }, 'T');
    expect(() => InventoryControl.setProductionRecipe(butter, { yieldQuantity: 1, ingredients: [{ inventoryItemId: onion, quantityPerPortion: 1 }] }, 'T')).toThrow(/made from/);
    expect(() => InventoryControl.setProductionRecipe(gravy, { yieldQuantity: 1, ingredients: [{ inventoryItemId: onion, quantityPerPortion: 1, unit: 'ml' }] }, 'T')).toThrow(/converted/);
    expect(() => InventoryControl.produce({ itemId: onion + 'x', quantity: 1, producedBy: 'T' })).toThrow();
  });
});

describe('C-08 guest snapshot / C-09 erase and export', () => {
  beforeEach(() => {
    db.customerAccounts = []; db.complaints = []; db.customerCreditPayments = [];
    db.orders = db.orders.filter((o) => !o.id.startsWith('gs-'));
    CustomerRepository.createCustomer({ phone: '9876588888', name: 'Priya', tags: ['VIP', 'JAIN'], notes: 'Less spicy' });
    const push = (id: string, items: Array<[string, number]>, over: Record<string, unknown> = {}) => db.orders.push({ id, orderNumber: id, customerPhone: '+91 98765 88888', customerName: 'Priya', totalAmount: 500, orderStatus: 'COMPLETED', paymentStatus: 'SUCCESS', paymentMethod: 'CASH', createdAt: new Date().toISOString(), items: items.map(([name, quantity], i) => ({ id: `${id}-${i}`, menuItemId: name, name, quantity })), ...over } as any);
    push('gs-1', [['Paneer Tikka', 2], ['Lassi', 1]]);
    push('gs-2', [['Paneer Tikka', 1], ['Dal', 1]], { paymentMethod: 'CREDIT' });
    ComplaintRepository.create({ customerPhone: '9876588888', category: 'SERVICE', description: 'slow' });
  });

  it('C-08 tells the counter who this is: favourites, diet, notes, open complaints and credit due', () => {
    const g = CustomerRepository.getGuestSnapshot('9876588888')!;
    expect(g.favourites[0]).toBe('Paneer Tikka');
    expect(g.dietary).toEqual(['JAIN']);
    expect(g.notes).toBe('Less spicy');
    expect(g.openComplaints).toBe(1);
    expect(g.houseAccountDue).toBe(500);
    expect(CustomerRepository.getGuestSnapshot('9000000000')).toBeNull();
  });

  it('C-09 export holds the profile, orders and complaints; erase removes the profile and identity from orders', () => {
    const data = CustomerRepository.exportCustomerData('9876588888')!;
    expect(data.orders).toHaveLength(2);
    expect(data.complaints).toHaveLength(1);
    const r = CustomerRepository.eraseCustomer('9876588888', 'Owner');
    expect(r.ordersScrubbed).toBe(2);
    expect(CustomerRepository.getByPhone('9876588888')).toBeUndefined();
    const left = db.orders.filter((o) => o.id.startsWith('gs-'));
    expect(left.every((o) => !o.customerPhone && !o.customerName)).toBe(true);
    expect(left.map((o) => o.totalAmount)).toEqual([500, 500]); // amounts stay
    expect(db.complaints[0].customerPhone).toBeUndefined();
  });
});

describe('I-08 cooked-then-cancelled food is waste when the restaurant says so', () => {
  let paneer: string;
  beforeEach(() => {
    InventoryRepository.startFresh();
    paneer = InventoryRepository.createItem({ name: 'Paneer', sku: 'PAN-I08', category: 'Dairy', unit: 'kg', currentStock: 10, minStockLevel: 0, reorderLevel: 0, costPerUnit: 300 })!.id;
    RecipeRepository.createRecipe({ menuItemId: 'dish-1', menuItemName: 'Paneer Tikka', ingredients: [{ inventoryItemId: paneer, inventoryItemName: 'Paneer', quantityPerPortion: 200, unit: 'g' }] });
  });
  const cookedOrder = (id: string) => { const o = order(id, 2); (o.items[0] as any).kitchenStatus = 'READY'; return o; };

  it('off (default): everything goes back on the shelf', () => {
    InventoryRepository.updateSettings({ cancelledAfterPrepIsWaste: false });
    const o = cookedOrder('o-i08-a');
    InventoryRepository.reconcileOrder(o);
    InventoryRepository.restoreForOrder(o, 'Order cancelled');
    expect(InventoryRepository.getItemById(paneer)!.currentStock).toBeCloseTo(10);
  });

  it('on: a cooked dish stays used and shows as waste; an uncooked one goes back', () => {
    InventoryRepository.updateSettings({ cancelledAfterPrepIsWaste: true });
    const cooked = cookedOrder('o-i08-b');
    InventoryRepository.reconcileOrder(cooked);
    InventoryRepository.restoreForOrder(cooked, 'Order cancelled');
    expect(InventoryRepository.getItemById(paneer)!.currentStock).toBeCloseTo(9.6);
    const w = InventoryControl.getWastageReport(new Date(Date.now() - 60000), new Date(Date.now() + 60000));
    expect(w.totalCost).toBeCloseTo(120);
    const fresh = order('o-i08-c', 1);
    InventoryRepository.reconcileOrder(fresh);
    InventoryRepository.restoreForOrder(fresh, 'Order cancelled');
    expect(InventoryRepository.getItemById(paneer)!.currentStock).toBeCloseTo(9.6);
    InventoryRepository.updateSettings({ cancelledAfterPrepIsWaste: false });
  });
});

describe('I-10 par levels, lead time and purchase orders from suggestions', () => {
  it('buys up to par plus what is used during the lead time, and makes one order per supplier', () => {
    InventoryRepository.startFresh();
    const a = InventoryControl.addSupplier({ name: 'Veg Co I10', leadTimeDays: 2 }).id;
    const b = InventoryControl.addSupplier({ name: 'Dairy I10' }).id;
    const tom = InventoryRepository.createItem({ name: 'Tomato', sku: 'TOM-I10', category: 'Veg', unit: 'kg', currentStock: 0, minStockLevel: 1, reorderLevel: 5, parLevel: 20, costPerUnit: 0 })!.id;
    const milk = InventoryRepository.createItem({ name: 'Milk', sku: 'MLK-I10', category: 'Dairy', unit: 'l', currentStock: 0, minStockLevel: 1, reorderLevel: 4, costPerUnit: 0 })!.id;
    InventoryRepository.createItem({ name: 'Salt', sku: 'SLT-I10', category: 'Dry', unit: 'kg', currentStock: 0, minStockLevel: 0, reorderLevel: 1, costPerUnit: 20 });
    InventoryControl.receiveGoods({ supplierId: a, receivedBy: 'T', lines: [{ itemId: tom, quantity: 3, unitCost: 40 }] });
    InventoryControl.receiveGoods({ supplierId: b, receivedBy: 'T', lines: [{ itemId: milk, quantity: 2, unitCost: 60 }] });
    RecipeRepository.createRecipe({ menuItemId: 'soup', menuItemName: 'Soup', ingredients: [{ inventoryItemId: tom, inventoryItemName: 'Tomato', quantityPerPortion: 1, unit: 'kg' }] });
    InventoryRepository.reconcileOrder({ id: 'o-i10', orderNumber: 'o-i10', orderStatus: 'CONFIRMED', items: [{ id: 'l', menuItemId: 'soup', name: 'Soup', quantity: 2 }] } as any); // 2 kg in 14 days
    const s = InventoryControl.getReorderSuggestions().find((x) => x.itemId === tom)!;
    // par 20 + (2/14 per day x 2 days lead) - 1 in stock
    expect(s.suggestedQuantity).toBeCloseTo(20 + (Math.round((2 / 14) * 100) / 100) * 2 - 1, 1);
    expect(s.leadTimeDays).toBe(2);
    const r = InventoryControl.createPurchaseOrdersFromSuggestions({ orderedBy: 'T' });
    expect(r.orders.map((o) => o.supplierName).sort()).toEqual(['Dairy I10', 'Veg Co I10']);
    expect(r.skipped).toEqual(['Salt']);
    expect(InventoryControl.createPurchaseOrdersFromSuggestions({ orderedBy: 'T' }).orders).toHaveLength(0); // already marked ordered
  });
});
