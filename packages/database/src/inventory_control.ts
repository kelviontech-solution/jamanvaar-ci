import type { GoodsReceipt, InventoryBatch, StockCount, Supplier, PurchaseOrder, PurchaseOrderLine } from '@jamanvaar/types';
import { db } from './db';
import { AuditRepository, convertQuantity, InventoryRepository, NotificationRepository } from './repositories';

/**
 * Purchasing and control on top of the stock engine (BUG-046): suppliers, goods received with the
 * supplier's price (weighted-average costing), shelf life (batches sold first-expiry-first-out),
 * stock counts with variance and manager approval, dish costing, reorder suggestions and reports.
 *
 * Every operation checks everything before it changes anything, so a rejected receipt or count leaves
 * stock exactly as it was.
 */
const DAY_MS = 86_400_000;
/** A stock count whose total difference is worth more than this needs a manager (rupees). */
export const DEFAULT_ADJUSTMENT_APPROVAL_LIMIT = 5000;

const round2 = (n: number) => Math.round(n * 100) / 100;
const uid = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const sequence = (prefix: string, existing: string[]) => {
  const highest = existing.reduce((max, n) => Math.max(max, Number(n.slice(prefix.length + 1)) || 0), 0);
  return `${prefix}-${String(highest + 1).padStart(6, '0')}`;
};

export interface ReceiveGoodsInput {
  supplierId: string;
  invoiceNumber?: string;
  receivedBy: string;
  notes?: string;
  lines: Array<{ itemId: string; quantity: number; unitCost: number; expiryDate?: string }>;
  /** When this delivery is against an existing Purchase Order, links the two and advances the PO's own received quantities/status. */
  purchaseOrderId?: string;
}

export interface CreatePurchaseOrderInput {
  supplierId: string;
  orderedBy: string;
  notes?: string;
  lines: Array<{ itemId: string; quantity: number; expectedUnitCost: number }>;
}

export interface StockCountInput {
  countedBy: string;
  approvedBy?: string;
  note?: string;
  counts: Array<{ itemId: string; countedQuantity: number }>;
}

export class InventoryControl {
  // ---- suppliers ---------------------------------------------------------------------------------

  static getSuppliers(options: { includeInactive?: boolean } = {}): Supplier[] {
    return db.suppliers.filter((s) => options.includeInactive || s.isActive).sort((a, b) => a.name.localeCompare(b.name));
  }

  static addSupplier(data: Pick<Supplier, 'name'> & Partial<Omit<Supplier, 'id' | 'name' | 'createdAt' | 'updatedAt' | 'isActive'>>): Supplier {
    const name = (data.name || '').trim();
    if (!name) throw new Error('A supplier needs a name.');
    if (db.suppliers.some((s) => s.name.trim().toLowerCase() === name.toLowerCase())) {
      throw new Error(`A supplier called "${name}" already exists.`);
    }
    const now = new Date().toISOString();
    const supplier: Supplier = { ...data, name, id: uid('sup'), isActive: true, createdAt: now, updatedAt: now };
    db.suppliers.push(supplier);
    db.notify();
    return supplier;
  }

  static updateSupplier(id: string, updates: Partial<Omit<Supplier, 'id' | 'createdAt'>>): Supplier {
    const supplier = db.suppliers.find((s) => s.id === id);
    if (!supplier) throw new Error('Supplier not found.');
    if (updates.name !== undefined) {
      const name = updates.name.trim();
      if (!name) throw new Error('A supplier needs a name.');
      if (db.suppliers.some((s) => s.id !== id && s.name.trim().toLowerCase() === name.toLowerCase())) {
        throw new Error(`A supplier called "${name}" already exists.`);
      }
      updates = { ...updates, name };
    }
    Object.assign(supplier, updates, { updatedAt: new Date().toISOString() });
    db.notify();
    return supplier;
  }

  // ---- goods received ------------------------------------------------------------------------------

  static getGoodsReceipts(): GoodsReceipt[] {
    return [...db.goodsReceipts];
  }

  /**
   * Books a delivery: adds the stock, keeps a batch per line for expiry, updates each item's
   * weighted-average cost and remembers the price paid. All lines are checked first.
   */
  static receiveGoods(input: ReceiveGoodsInput): GoodsReceipt {
    const supplier = db.suppliers.find((s) => s.id === input.supplierId);
    if (!supplier) throw new Error('Choose the supplier this delivery came from.');
    if (!supplier.isActive) throw new Error(`${supplier.name} is inactive. Reactivate the supplier to receive goods from them.`);
    if (!input.lines || input.lines.length === 0) throw new Error('Add at least one item to the delivery.');
    let purchaseOrder: PurchaseOrder | undefined;
    if (input.purchaseOrderId) {
      purchaseOrder = db.purchaseOrders.find((p) => p.id === input.purchaseOrderId);
      if (!purchaseOrder) throw new Error('That purchase order was not found.');
      if (purchaseOrder.status === 'CANCELLED') throw new Error('This purchase order was cancelled.');
      if (purchaseOrder.status === 'RECEIVED') throw new Error('This purchase order has already been fully received.');
    }

    const now = Date.now();
    const checked = input.lines.map((line, index) => {
      const item = InventoryRepository.getItemById(line.itemId);
      const where = `Line ${index + 1}`;
      if (!item) throw new Error(`${where}: that item is not in your stock list.`);
      if (!(line.quantity > 0)) throw new Error(`${where}: quantity for ${item.name} must be more than zero.`);
      if (!(line.unitCost >= 0) || !Number.isFinite(line.unitCost)) throw new Error(`${where}: the cost for ${item.name} cannot be negative.`);
      if (line.expiryDate) {
        const expiry = Date.parse(line.expiryDate);
        if (Number.isNaN(expiry)) throw new Error(`${where}: the expiry date for ${item.name} is not a valid date.`);
        if (expiry < now) throw new Error(`${where}: ${item.name} has already expired, so it cannot be received.`);
      }
      return { line, item };
    });

    const receiptedAt = new Date().toISOString();
    const number = sequence('GRN', db.goodsReceipts.map((g) => g.number));
    const receiptId = uid('grn');
    const lines: GoodsReceipt['lines'] = [];

    for (const { line, item } of checked) {
      const lineTotal = round2(line.quantity * line.unitCost);
      const heldValue = Math.max(0, item.currentStock) * item.costPerUnit;
      const heldQty = Math.max(0, item.currentStock);
      const newCost = heldQty <= 0 ? line.unitCost : round2((heldValue + line.quantity * line.unitCost) / (heldQty + line.quantity));

      InventoryRepository.recordMovement({
        itemId: item.id,
        itemName: item.name,
        type: 'PURCHASE',
        quantityDelta: line.quantity,
        unit: item.unit,
        costImpact: lineTotal,
        reason: `Goods received ${number} from ${supplier.name}${input.invoiceNumber ? ` (invoice ${input.invoiceNumber})` : ''}`,
        performedBy: input.receivedBy
      });
      InventoryRepository.updateItem(item.id, { costPerUnit: newCost, supplierName: supplier.name });

      const batch: InventoryBatch = {
        id: uid('batch'),
        itemId: item.id,
        receiptId,
        receivedAt: receiptedAt,
        expiryDate: line.expiryDate,
        quantityReceived: line.quantity,
        quantityRemaining: line.quantity,
        unitCost: line.unitCost
      };
      db.inventoryBatches.push(batch);
      lines.push({ itemId: item.id, itemName: item.name, unit: item.unit, quantity: line.quantity, unitCost: line.unitCost, expiryDate: line.expiryDate, lineTotal });
    }

    const receipt: GoodsReceipt = {
      id: receiptId,
      number,
      supplierId: supplier.id,
      supplierName: supplier.name,
      invoiceNumber: input.invoiceNumber,
      receivedAt: receiptedAt,
      receivedBy: input.receivedBy,
      lines,
      totalCost: round2(lines.reduce((sum, l) => sum + l.lineTotal, 0)),
      notes: input.notes,
      purchaseOrderId: purchaseOrder?.id
    };
    db.goodsReceipts.unshift(receipt);
    AuditRepository.log({
      action: 'GOODS_RECEIVED',
      category: 'INVENTORY',
      details: `${number} from ${supplier.name}: ${lines.length} item(s), ₹${receipt.totalCost}`,
      username: input.receivedBy
    });

    if (purchaseOrder) {
      for (const { line } of checked) {
        const poLine = purchaseOrder.lines.find((l) => l.itemId === line.itemId);
        if (poLine) poLine.quantityReceived = round2(poLine.quantityReceived + line.quantity);
      }
      purchaseOrder.status = purchaseOrder.lines.every((l) => l.quantityReceived >= l.quantityOrdered) ? 'RECEIVED' : 'PARTIALLY_RECEIVED';
    }

    db.notify();
    return receipt;
  }

  // ---- purchase orders ------------------------------------------------------------------------------
  // The bridge between "what to buy" and "what arrived": a record that stock was actually ordered,
  // so Reorder Suggestions doesn't get ordered twice, and a delivery can be received against what
  // was expected. Deliberately simple -- one order, one supplier, no approval workflow.

  static getPurchaseOrders(): PurchaseOrder[] {
    return [...db.purchaseOrders].sort((a, b) => b.orderedAt.localeCompare(a.orderedAt));
  }

  static createPurchaseOrder(input: CreatePurchaseOrderInput): PurchaseOrder {
    const supplier = db.suppliers.find((s) => s.id === input.supplierId);
    if (!supplier) throw new Error('Choose the supplier to order from.');
    if (!supplier.isActive) throw new Error(`${supplier.name} is inactive. Reactivate the supplier to order from them.`);
    if (!input.lines || input.lines.length === 0) throw new Error('Add at least one item to the order.');

    const lines: PurchaseOrderLine[] = input.lines.map((line, index) => {
      const item = InventoryRepository.getItemById(line.itemId);
      const where = `Line ${index + 1}`;
      if (!item) throw new Error(`${where}: that item is not in your stock list.`);
      if (!(line.quantity > 0)) throw new Error(`${where}: quantity for ${item.name} must be more than zero.`);
      if (!(line.expectedUnitCost >= 0) || !Number.isFinite(line.expectedUnitCost)) throw new Error(`${where}: the expected cost for ${item.name} cannot be negative.`);
      return { itemId: item.id, itemName: item.name, unit: item.unit, quantityOrdered: line.quantity, quantityReceived: 0, expectedUnitCost: line.expectedUnitCost };
    });

    const order: PurchaseOrder = {
      id: uid('po'),
      number: sequence('PO', db.purchaseOrders.map((p) => p.number)),
      supplierId: supplier.id,
      supplierName: supplier.name,
      status: 'ORDERED',
      lines,
      orderedBy: input.orderedBy,
      orderedAt: new Date().toISOString(),
      notes: input.notes
    };
    db.purchaseOrders.unshift(order);
    // Marks every ordered item so it stops showing up as "needs reorder" without an "already ordered" tag.
    for (const line of lines) InventoryRepository.markReorderOrdered(line.itemId);
    AuditRepository.log({
      action: 'PURCHASE_ORDER_CREATED',
      category: 'INVENTORY',
      details: `${order.number} to ${supplier.name}: ${lines.length} item(s)`,
      username: input.orderedBy
    });
    db.notify();
    return order;
  }

  static cancelPurchaseOrder(id: string, cancelledBy: string): PurchaseOrder {
    const order = db.purchaseOrders.find((p) => p.id === id);
    if (!order) throw new Error('Purchase order not found.');
    if (order.status === 'RECEIVED') throw new Error('A fully received purchase order cannot be cancelled.');
    order.status = 'CANCELLED';
    order.cancelledAt = new Date().toISOString();
    AuditRepository.log({ action: 'PURCHASE_ORDER_CANCELLED', category: 'INVENTORY', details: `${order.number} cancelled`, username: cancelledBy });
    db.notify();
    return order;
  }

  /** What each supplier charged for an item, newest first, with how much the price moved since the purchase before. */
  static getSupplierPriceHistory(itemId: string) {
    const entries = db.goodsReceipts
      .flatMap((g) => g.lines.filter((l) => l.itemId === itemId).map((l) => ({ date: g.receivedAt, supplierName: g.supplierName, unitCost: l.unitCost, quantity: l.quantity, receiptNumber: g.number })))
      .sort((a, b) => b.date.localeCompare(a.date));
    return entries.map((e, i) => {
      const previous = entries[i + 1];
      return { ...e, changePercent: previous && previous.unitCost > 0 ? round2(((e.unitCost - previous.unitCost) / previous.unitCost) * 100) : null };
    });
  }

  // ---- shelf life ------------------------------------------------------------------------------------

  /** Batches with stock left that expire within `withinDays` (or already have), soonest first. */
  static getExpiringBatches(withinDays: number, now: Date = new Date()) {
    return db.inventoryBatches
      .filter((b) => b.expiryDate && b.quantityRemaining > 1e-9)
      .map((b) => {
        const item = InventoryRepository.getItemById(b.itemId);
        const msLeft = Date.parse(b.expiryDate as string) - now.getTime();
        return {
          batchId: b.id,
          itemId: b.itemId,
          itemName: item?.name ?? 'Unknown item',
          unit: item?.unit ?? '',
          quantityRemaining: round2(b.quantityRemaining),
          expiryDate: b.expiryDate as string,
          daysLeft: Math.ceil(msLeft / DAY_MS),
          expired: msLeft < 0
        };
      })
      .filter((b) => b.expired || b.daysLeft <= withinDays)
      .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
  }

  /**
   * Raises one notification per batch the first time it comes within `withinDays` of expiring (or
   * has already expired) -- the same "tell them once, not on every check" shape as alertIfLow,
   * but time-based rather than triggered by a stock movement, so something has to actually call
   * this (the Inventory pages call it once on load) instead of it firing from recordMovement.
   */
  static checkExpiryAlerts(withinDays = 3): void {
    for (const batch of this.getExpiringBatches(withinDays)) {
      const stored = db.inventoryBatches.find((b) => b.id === batch.batchId);
      if (!stored || stored.notifiedExpiringAt) continue;
      NotificationRepository.createNotification({
        type: 'EXPIRING_STOCK',
        title: batch.expired ? `Expired: ${batch.itemName}` : `Expiring soon: ${batch.itemName}`,
        message: `${batch.quantityRemaining} ${batch.unit} of ${batch.itemName} ${batch.expired ? 'has already expired' : `expires in ${batch.daysLeft} day${batch.daysLeft === 1 ? '' : 's'}`}.`,
        priority: batch.expired ? 'HIGH' : 'NORMAL',
        targetRoles: ['POS_ADMIN'],
        meta: { itemId: batch.itemId, batchId: batch.batchId }
      });
      stored.notifiedExpiringAt = new Date().toISOString();
    }
    db.notify();
  }

  // ---- warehouse transfers -------------------------------------------------------------------------------
  // A transfer moves quantity (and its cost) between two existing item rows -- typically the same
  // ingredient kept separately at two locations (e.g. "Paneer @ Main Kitchen" and "Paneer @ Bar").
  // Posted as two linked, idempotent ledger movements (TRANSFER_OUT/TRANSFER_IN), never as a silent
  // edit to either item's currentStock, so it shows up in both items' history and in the audit log
  // exactly like every other stock change.

  /**
   * Moves `quantity` of fromItem's unit from fromItem to toItem. Both ends are real InventoryItem
   * rows (the owner creates each location's own row for a shared ingredient); this does not assume
   * they're the same ingredient, only that the quantity makes sense in both items' units.
   */
  static transferStock(input: { fromItemId: string; toItemId: string; quantity: number; reason?: string; performedBy: string }): { transferId: string } {
    if (input.fromItemId === input.toItemId) throw new Error('Choose two different stock items to transfer between.');
    const fromItem = InventoryRepository.getItemById(input.fromItemId);
    const toItem = InventoryRepository.getItemById(input.toItemId);
    if (!fromItem || !toItem) throw new Error('One of the chosen stock items was not found.');
    if (!Number.isFinite(input.quantity) || input.quantity <= 0) throw new Error('Enter a quantity greater than zero.');
    if (fromItem.currentStock < input.quantity) throw new Error(`Only ${fromItem.currentStock} ${fromItem.unit} of ${fromItem.name} is available to transfer.`);
    const converted = convertQuantity(input.quantity, fromItem.unit, toItem.unit);
    if (converted === null) throw new Error(`${fromItem.name} (${fromItem.unit}) and ${toItem.name} (${toItem.unit}) use units that cannot be converted between each other.`);

    const transferId = uid('xfer');
    const reason = input.reason?.trim() || `Transfer: ${fromItem.name} (${fromItem.unit}) to ${toItem.name}`;
    const costImpact = round2(input.quantity * fromItem.costPerUnit);

    return db.transaction(() => {
      InventoryRepository.recordMovement({
        id: `${transferId}:out`,
        itemId: fromItem.id,
        itemName: fromItem.name,
        type: 'TRANSFER_OUT',
        quantityDelta: -input.quantity,
        unit: fromItem.unit,
        costImpact,
        transferId,
        transferPeerItemId: toItem.id,
        reason: `${reason} (out)`,
        performedBy: input.performedBy
      });
      InventoryRepository.recordMovement({
        id: `${transferId}:in`,
        itemId: toItem.id,
        itemName: toItem.name,
        type: 'TRANSFER_IN',
        quantityDelta: converted,
        unit: toItem.unit,
        costImpact,
        transferId,
        transferPeerItemId: fromItem.id,
        reason: `${reason} (in)`,
        performedBy: input.performedBy
      });
      AuditRepository.log({
        action: 'STOCK_TRANSFERRED',
        category: 'INVENTORY',
        details: `Transferred ${input.quantity} ${fromItem.unit} of ${fromItem.name} to ${toItem.name}`,
        username: input.performedBy
      });
      return { transferId };
    });
  }

  // ---- stock counts ------------------------------------------------------------------------------------

  static getStockCounts(): StockCount[] {
    return [...db.stockCounts];
  }

  /**
   * Sets stock to what was physically counted and records each difference. A count whose total
   * difference is worth more than the approval limit needs a manager's name.
   */
  static recordStockCount(input: StockCountInput): StockCount {
    if (!input.counts || input.counts.length === 0) throw new Error('Count at least one item.');
    const seen = new Set<string>();
    const lines: StockCount['lines'] = input.counts.map((c) => {
      const item = InventoryRepository.getItemById(c.itemId);
      if (!item) throw new Error('One of the counted items is not in your stock list.');
      if (seen.has(c.itemId)) throw new Error(`${item.name} is counted twice. Enter one count per item.`);
      seen.add(c.itemId);
      if (!Number.isFinite(c.countedQuantity) || c.countedQuantity < 0) throw new Error(`The count for ${item.name} cannot be negative.`);
      const variance = round2(c.countedQuantity - item.currentStock);
      return {
        itemId: item.id,
        itemName: item.name,
        unit: item.unit,
        systemQuantity: item.currentStock,
        countedQuantity: c.countedQuantity,
        variance,
        varianceValue: round2(variance * item.costPerUnit)
      };
    });

    const totalVarianceValue = round2(lines.reduce((sum, l) => sum + l.varianceValue, 0));
    const absoluteValue = lines.reduce((sum, l) => sum + Math.abs(l.varianceValue), 0);
    const limit = InventoryRepository.getSettings().stockAdjustmentApprovalLimit ?? DEFAULT_ADJUSTMENT_APPROVAL_LIMIT;
    if (absoluteValue > limit && !input.approvedBy) {
      throw new Error(`These differences are worth ₹${round2(absoluteValue)}, which is over the ₹${limit} limit. A manager needs to approve this count.`);
    }

    const number = sequence('COUNT', db.stockCounts.map((c) => c.number));
    for (const line of lines) {
      if (line.variance === 0) continue;
      InventoryRepository.recordMovement({
        itemId: line.itemId,
        itemName: line.itemName,
        type: 'ADJUSTMENT',
        quantityDelta: line.variance,
        unit: line.unit,
        costImpact: line.varianceValue,
        reason: `Stock count ${number}${input.note ? `: ${input.note}` : ''}`,
        performedBy: input.countedBy
      });
    }

    const count: StockCount = {
      id: uid('count'),
      number,
      countedAt: new Date().toISOString(),
      countedBy: input.countedBy,
      approvedBy: input.approvedBy,
      lines,
      totalVarianceValue,
      note: input.note
    };
    db.stockCounts.unshift(count);
    AuditRepository.log({
      action: 'STOCK_COUNT_RECORDED',
      category: 'INVENTORY',
      details: `${number}: ${lines.filter((l) => l.variance !== 0).length} of ${lines.length} item(s) differed, net ₹${totalVarianceValue}${input.approvedBy ? `, approved by ${input.approvedBy}` : ''}`,
      username: input.countedBy
    });
    db.notify();
    return count;
  }

  // ---- costing -----------------------------------------------------------------------------------------

  /** Cost of one portion of each dish from its recipe, with food-cost percent and margin. */
  static getDishCosts() {
    return db.recipes
      .filter((r) => r.isActive)
      .map((recipe) => {
        let cost = 0;
        let incomplete = false;
        for (const ing of recipe.ingredients) {
          const item = InventoryRepository.getItemById(ing.inventoryItemId);
          const qty = item ? convertQuantity(ing.quantityPerPortion, ing.unit, item.unit) : null;
          if (!item || qty === null) {
            incomplete = true;
            continue;
          }
          cost += qty * item.costPerUnit;
        }
        const dish = db.menuItems.find((m) => m.id === recipe.menuItemId);
        const price = dish?.price ?? 0;
        return {
          menuItemId: recipe.menuItemId,
          name: recipe.menuItemName,
          price,
          cost: round2(cost),
          foodCostPercent: price > 0 ? round2((cost / price) * 100) : null,
          marginAmount: round2(price - cost),
          incomplete
        };
      });
  }

  // ---- reordering -----------------------------------------------------------------------------------------

  /** The owner's own name for an item's stock location, or null when it isn't assigned to one -- the
   *  restaurant's single implicit default location, not a missing/broken state. */
  private static warehouseName(item: { warehouseId?: string }): string | null {
    if (!item.warehouseId) return null;
    return db.warehouses.find((w) => w.id === item.warehouseId)?.name ?? null;
  }

  /** Items to buy: at or below their reorder level, running out within three days, or already out. */
  static getReorderSuggestions(options: { days?: number; now?: Date } = {}) {
    const days = options.days ?? 14;
    const since = (options.now ?? new Date()).getTime() - days * DAY_MS;
    return InventoryRepository.getAllItems()
      .map((item) => {
        const used = db.stockMovements
          .filter((m) => m.itemId === item.id && m.type === 'SALE' && Date.parse(m.timestamp) >= since)
          .reduce((sum, m) => sum + Math.abs(m.quantityDelta), 0);
        const averageDailyUse = round2(used / days);
        const daysOfStockLeft = averageDailyUse > 0 ? round2(Math.max(0, item.currentStock) / averageDailyUse) : null;
        const target = Math.max(item.reorderLevel * 2, Math.ceil(averageDailyUse * 7));
        const last = db.goodsReceipts.flatMap((g) => g.lines.filter((l) => l.itemId === item.id).map((l) => ({ g, l }))).sort((a, b) => b.g.receivedAt.localeCompare(a.g.receivedAt))[0];
        const needs = item.currentStock <= 0 || (item.reorderLevel > 0 && item.currentStock <= item.reorderLevel) || (daysOfStockLeft !== null && daysOfStockLeft <= 3);
        return {
          needs,
          itemId: item.id,
          itemName: item.name,
          unit: item.unit,
          warehouseName: this.warehouseName(item),
          currentStock: item.currentStock,
          reorderLevel: item.reorderLevel,
          averageDailyUse,
          daysOfStockLeft,
          suggestedQuantity: Math.max(round2(target - item.currentStock), item.currentStock <= 0 ? 1 : 0),
          lastSupplierName: last?.g.supplierName ?? item.supplierName ?? null,
          lastUnitCost: last?.l.unitCost ?? item.costPerUnit,
          alreadyOrderedAt: item.reorderMarkedAt ?? null
        };
      })
      .filter((s) => s.needs)
      .map(({ needs: _needs, ...rest }) => rest)
      .sort((a, b) => (a.daysOfStockLeft ?? Infinity) - (b.daysOfStockLeft ?? Infinity));
  }

  // ---- reports ------------------------------------------------------------------------------------------------

  /** What the stock on the shelves is worth at cost. Negative balances count as zero and are listed separately. */
  static getStockValuation() {
    const byCategory = new Map<string, number>();
    const byWarehouse = new Map<string, number>();
    const negativeItems: Array<{ itemId: string; itemName: string; currentStock: number; unit: string; warehouseName: string | null }> = [];
    let total = 0;
    for (const item of InventoryRepository.getAllItems()) {
      const warehouseLabel = this.warehouseName(item) ?? 'Unassigned';
      if (item.currentStock < 0) negativeItems.push({ itemId: item.id, itemName: item.name, currentStock: item.currentStock, unit: item.unit, warehouseName: this.warehouseName(item) });
      const value = Math.max(0, item.currentStock) * item.costPerUnit;
      total += value;
      byCategory.set(item.category, (byCategory.get(item.category) ?? 0) + value);
      byWarehouse.set(warehouseLabel, (byWarehouse.get(warehouseLabel) ?? 0) + value);
    }
    return {
      total: round2(total),
      byCategory: [...byCategory.entries()].map(([category, value]) => ({ category, value: round2(value) })).sort((a, b) => b.value - a.value),
      // Only worth showing once a restaurant actually uses locations -- otherwise it's a single
      // "Unassigned" row that duplicates the total for no reason.
      byWarehouse: db.warehouses.length === 0 ? [] : [...byWarehouse.entries()].map(([warehouseName, value]) => ({ warehouseName, value: round2(value) })).sort((a, b) => b.value - a.value),
      negativeItems
    };
  }

  private static inPeriod(timestamp: string, from: Date, to: Date) {
    const t = Date.parse(timestamp);
    return t >= from.getTime() && t <= to.getTime();
  }

  /** Waste and spoilage in a period, by reason, with what it cost. */
  static getWastageReport(from: Date, to: Date) {
    const byReason = new Map<string, { quantity: number; cost: number }>();
    const byWarehouse = new Map<string, number>();
    let totalCost = 0;
    for (const m of db.stockMovements) {
      if ((m.type !== 'WASTE' && m.type !== 'SPOILAGE') || !this.inPeriod(m.timestamp, from, to)) continue;
      const item = InventoryRepository.getItemById(m.itemId);
      const cost = m.costImpact !== undefined ? Math.abs(m.costImpact) : Math.abs(m.quantityDelta) * (item?.costPerUnit ?? 0);
      const reason = m.wastageReasonCode ?? (m.type === 'SPOILAGE' ? 'EXPIRED_SPOILED' : 'OTHER');
      const entry = byReason.get(reason) ?? { quantity: 0, cost: 0 };
      entry.quantity += Math.abs(m.quantityDelta);
      entry.cost += cost;
      byReason.set(reason, entry);
      totalCost += cost;
      const warehouseLabel = (item ? this.warehouseName(item) : null) ?? 'Unassigned';
      byWarehouse.set(warehouseLabel, (byWarehouse.get(warehouseLabel) ?? 0) + cost);
    }
    return {
      totalCost: round2(totalCost),
      byReason: [...byReason.entries()].map(([reason, v]) => ({ reason, quantity: round2(v.quantity), cost: round2(v.cost) })).sort((a, b) => b.cost - a.cost),
      byWarehouse: db.warehouses.length === 0 ? [] : [...byWarehouse.entries()].map(([warehouseName, cost]) => ({ warehouseName, cost: round2(cost) })).sort((a, b) => b.cost - a.cost)
    };
  }

  /** How much of each item went out in a period: sold, wasted, and net counted adjustments. */
  static getConsumptionReport(from: Date, to: Date) {
    const rows = new Map<string, { itemId: string; itemName: string; unit: string; sold: number; wasted: number; adjusted: number }>();
    for (const m of db.stockMovements) {
      if (!this.inPeriod(m.timestamp, from, to)) continue;
      const row = rows.get(m.itemId) ?? { itemId: m.itemId, itemName: m.itemName, unit: m.unit, sold: 0, wasted: 0, adjusted: 0 };
      if (m.type === 'SALE') row.sold += -m.quantityDelta;
      else if (m.type === 'SALE_REVERSAL') row.sold -= m.quantityDelta;
      else if (m.type === 'WASTE' || m.type === 'SPOILAGE') row.wasted += -m.quantityDelta;
      else if (m.type === 'ADJUSTMENT') row.adjusted += m.quantityDelta;
      rows.set(m.itemId, row);
    }
    return [...rows.values()].map((r) => {
      const item = InventoryRepository.getItemById(r.itemId);
      const cost = item?.costPerUnit ?? 0;
      return { ...r, sold: round2(r.sold), wasted: round2(r.wasted), adjusted: round2(r.adjusted), valueConsumed: round2((r.sold + r.wasted) * cost), warehouseName: item ? this.warehouseName(item) : null };
    });
  }
}
