import { describe, it, expect, beforeEach } from 'vitest';
import { db, InventoryRepository, InventoryControl } from '@jamanvaar/database';

/**
 * Second round of inventory suggestions: an "already ordered" flag on Reorder Suggestions, a
 * negative-stock alert (same shape as the existing low-stock alert), a one-time expiry
 * notification per batch, and a lightweight Purchase Order stage bridging "what to buy" and
 * "what arrived" (GoodsReceipt already existed; this links the two).
 */
describe('Inventory suggestions, round 2', () => {
  let paneer: string;
  let supplierId: string;

  beforeEach(() => {
    InventoryRepository.startFresh();
    db.notifications = [];
    paneer = InventoryRepository.createItem({ name: 'Paneer', sku: 'PAN', category: 'Dairy', unit: 'kg', currentStock: 1, minStockLevel: 2, reorderLevel: 5, costPerUnit: 300 })!.id;
    supplierId = InventoryControl.addSupplier({ name: 'Ahmedabad Dairy' }).id;
  });

  describe('"already ordered" flag on Reorder Suggestions', () => {
    it('marks and unmarks an item as already ordered', () => {
      expect(InventoryControl.getReorderSuggestions().find((s) => s.itemId === paneer)?.alreadyOrderedAt).toBeNull();
      InventoryRepository.markReorderOrdered(paneer);
      expect(InventoryControl.getReorderSuggestions().find((s) => s.itemId === paneer)?.alreadyOrderedAt).toBeTruthy();
      InventoryRepository.unmarkReorderOrdered(paneer);
      expect(InventoryControl.getReorderSuggestions().find((s) => s.itemId === paneer)?.alreadyOrderedAt).toBeNull();
    });

    it('clears the mark automatically once the delivery actually arrives (RESTOCK/PURCHASE), not on an unrelated movement', () => {
      InventoryRepository.markReorderOrdered(paneer);
      InventoryRepository.recordMovement({ itemId: paneer, itemName: 'Paneer', type: 'ADJUSTMENT', quantityDelta: 1, unit: 'kg', reason: 'count', performedBy: 'Manager' });
      expect(InventoryRepository.getItemById(paneer)?.reorderMarkedAt).toBeTruthy();
      InventoryRepository.recordMovement({ itemId: paneer, itemName: 'Paneer', type: 'RESTOCK', quantityDelta: 5, unit: 'kg', reason: 'arrived', performedBy: 'Manager' });
      expect(InventoryRepository.getItemById(paneer)?.reorderMarkedAt).toBeUndefined();
    });

    it('marking an unknown item id is a safe no-op', () => {
      expect(() => InventoryRepository.markReorderOrdered('nope')).not.toThrow();
      expect(() => InventoryRepository.unmarkReorderOrdered('nope')).not.toThrow();
    });
  });

  describe('negative-stock alert', () => {
    it('raises a notification only the first time an item crosses below zero, not on every further oversell', () => {
      InventoryRepository.recordMovement({ itemId: paneer, itemName: 'Paneer', type: 'SALE', quantityDelta: -2, unit: 'kg', reason: 'oversold', performedBy: 'Cashier' });
      expect(db.notifications.filter((n) => n.type === 'NEGATIVE_STOCK')).toHaveLength(1);
      InventoryRepository.recordMovement({ itemId: paneer, itemName: 'Paneer', type: 'SALE', quantityDelta: -1, unit: 'kg', reason: 'oversold again', performedBy: 'Cashier' });
      expect(db.notifications.filter((n) => n.type === 'NEGATIVE_STOCK')).toHaveLength(1);
    });

    it('does not alert when stock merely drops to (not below) zero', () => {
      InventoryRepository.recordMovement({ itemId: paneer, itemName: 'Paneer', type: 'SALE', quantityDelta: -1, unit: 'kg', reason: 'sold out exactly', performedBy: 'Cashier' });
      expect(db.notifications.filter((n) => n.type === 'NEGATIVE_STOCK')).toHaveLength(0);
    });

    it('alerts again on a fresh crossing after the balance recovered to zero or above in between', () => {
      InventoryRepository.recordMovement({ itemId: paneer, itemName: 'Paneer', type: 'SALE', quantityDelta: -2, unit: 'kg', reason: 'oversold', performedBy: 'Cashier' });
      InventoryRepository.recordMovement({ itemId: paneer, itemName: 'Paneer', type: 'RESTOCK', quantityDelta: 5, unit: 'kg', reason: 'restocked', performedBy: 'Manager' });
      InventoryRepository.recordMovement({ itemId: paneer, itemName: 'Paneer', type: 'SALE', quantityDelta: -10, unit: 'kg', reason: 'oversold again', performedBy: 'Cashier' });
      expect(db.notifications.filter((n) => n.type === 'NEGATIVE_STOCK')).toHaveLength(2);
    });
  });

  describe('expiry alerts', () => {
    it('raises one notification per batch nearing expiry, and never raises it twice for the same batch', () => {
      InventoryControl.receiveGoods({ supplierId, receivedBy: 'Manager', lines: [{ itemId: paneer, quantity: 5, unitCost: 300, expiryDate: new Date(Date.now() + 2 * 86_400_000).toISOString() }] });
      InventoryControl.checkExpiryAlerts(3);
      expect(db.notifications.filter((n) => n.type === 'EXPIRING_STOCK')).toHaveLength(1);
      InventoryControl.checkExpiryAlerts(3);
      expect(db.notifications.filter((n) => n.type === 'EXPIRING_STOCK')).toHaveLength(1);
    });

    it('does not alert for a batch outside the expiry window', () => {
      InventoryControl.receiveGoods({ supplierId, receivedBy: 'Manager', lines: [{ itemId: paneer, quantity: 5, unitCost: 300, expiryDate: new Date(Date.now() + 30 * 86_400_000).toISOString() }] });
      InventoryControl.checkExpiryAlerts(3);
      expect(db.notifications.filter((n) => n.type === 'EXPIRING_STOCK')).toHaveLength(0);
    });
  });

  describe('purchase orders', () => {
    it('creates an order, and marks every ordered item "already ordered"', () => {
      const order = InventoryControl.createPurchaseOrder({ supplierId, orderedBy: 'Manager', lines: [{ itemId: paneer, quantity: 10, expectedUnitCost: 300 }] });
      expect(order.status).toBe('ORDERED');
      expect(order.lines[0]).toMatchObject({ itemId: paneer, quantityOrdered: 10, quantityReceived: 0 });
      expect(InventoryRepository.getItemById(paneer)?.reorderMarkedAt).toBeTruthy();
    });

    it('rejects an order with no lines, an unknown item, a zero quantity, or an inactive supplier', () => {
      expect(() => InventoryControl.createPurchaseOrder({ supplierId, orderedBy: 'Manager', lines: [] })).toThrow(/at least one/i);
      expect(() => InventoryControl.createPurchaseOrder({ supplierId, orderedBy: 'Manager', lines: [{ itemId: 'nope', quantity: 1, expectedUnitCost: 1 }] })).toThrow(/stock list/i);
      expect(() => InventoryControl.createPurchaseOrder({ supplierId, orderedBy: 'Manager', lines: [{ itemId: paneer, quantity: 0, expectedUnitCost: 1 }] })).toThrow(/more than zero/i);
      InventoryControl.updateSupplier(supplierId, { isActive: false });
      expect(() => InventoryControl.createPurchaseOrder({ supplierId, orderedBy: 'Manager', lines: [{ itemId: paneer, quantity: 1, expectedUnitCost: 1 }] })).toThrow(/inactive/i);
    });

    it('receiving goods against a PO advances its received quantities and status (partial, then full)', () => {
      const order = InventoryControl.createPurchaseOrder({ supplierId, orderedBy: 'Manager', lines: [{ itemId: paneer, quantity: 10, expectedUnitCost: 300 }] });
      InventoryControl.receiveGoods({ supplierId, receivedBy: 'Manager', purchaseOrderId: order.id, lines: [{ itemId: paneer, quantity: 4, unitCost: 300 }] });
      let updated = InventoryControl.getPurchaseOrders().find((o) => o.id === order.id)!;
      expect(updated.status).toBe('PARTIALLY_RECEIVED');
      expect(updated.lines[0].quantityReceived).toBe(4);

      InventoryControl.receiveGoods({ supplierId, receivedBy: 'Manager', purchaseOrderId: order.id, lines: [{ itemId: paneer, quantity: 6, unitCost: 300 }] });
      updated = InventoryControl.getPurchaseOrders().find((o) => o.id === order.id)!;
      expect(updated.status).toBe('RECEIVED');
      expect(updated.lines[0].quantityReceived).toBe(10);

      const grn = InventoryControl.getGoodsReceipts().find((g) => g.purchaseOrderId === order.id);
      expect(grn).toBeTruthy();
    });

    it('rejects receiving against an unknown, cancelled, or already-fully-received purchase order', () => {
      expect(() => InventoryControl.receiveGoods({ supplierId, receivedBy: 'Manager', purchaseOrderId: 'nope', lines: [{ itemId: paneer, quantity: 1, unitCost: 1 }] })).toThrow(/not found/i);

      const cancelled = InventoryControl.createPurchaseOrder({ supplierId, orderedBy: 'Manager', lines: [{ itemId: paneer, quantity: 1, expectedUnitCost: 1 }] });
      InventoryControl.cancelPurchaseOrder(cancelled.id, 'Manager');
      expect(() => InventoryControl.receiveGoods({ supplierId, receivedBy: 'Manager', purchaseOrderId: cancelled.id, lines: [{ itemId: paneer, quantity: 1, unitCost: 1 }] })).toThrow(/cancelled/i);

      const full = InventoryControl.createPurchaseOrder({ supplierId, orderedBy: 'Manager', lines: [{ itemId: paneer, quantity: 1, expectedUnitCost: 1 }] });
      InventoryControl.receiveGoods({ supplierId, receivedBy: 'Manager', purchaseOrderId: full.id, lines: [{ itemId: paneer, quantity: 1, unitCost: 1 }] });
      expect(() => InventoryControl.receiveGoods({ supplierId, receivedBy: 'Manager', purchaseOrderId: full.id, lines: [{ itemId: paneer, quantity: 1, unitCost: 1 }] })).toThrow(/already been fully received/i);
    });

    it('cancels an order, but refuses to cancel one already fully received', () => {
      const order = InventoryControl.createPurchaseOrder({ supplierId, orderedBy: 'Manager', lines: [{ itemId: paneer, quantity: 1, expectedUnitCost: 1 }] });
      InventoryControl.cancelPurchaseOrder(order.id, 'Manager');
      expect(InventoryControl.getPurchaseOrders().find((o) => o.id === order.id)?.status).toBe('CANCELLED');

      const received = InventoryControl.createPurchaseOrder({ supplierId, orderedBy: 'Manager', lines: [{ itemId: paneer, quantity: 1, expectedUnitCost: 1 }] });
      InventoryControl.receiveGoods({ supplierId, receivedBy: 'Manager', purchaseOrderId: received.id, lines: [{ itemId: paneer, quantity: 1, unitCost: 1 }] });
      expect(() => InventoryControl.cancelPurchaseOrder(received.id, 'Manager')).toThrow(/fully received/i);
    });
  });
});
