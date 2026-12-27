import type { GoodsReceipt, InventoryBatch, StockCount, Supplier, PurchaseOrder, PurchaseOrderLine, PurchaseReturn, SupplierPayment } from '@jamanvaar/types';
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
/** Give or take on a recipe portion (percent) when neither the recipe line nor the restaurant has set one. */
export const DEFAULT_TOLERANCE_PERCENT = 5;

const round2 = (n: number) => Math.round(n * 100) / 100;
const round2Qty = (n: number) => Math.round(n * 1e6) / 1e6;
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
  lines: Array<{ itemId: string; quantity: number; unitCost: number; expiryDate?: string; taxPercent?: number; purchaseQuantity?: number; purchaseUnit?: string }>;
  /** When this delivery is against an existing Purchase Order, links the two and advances the PO's own received quantities/status. */
  purchaseOrderId?: string;
  /** I-04: freight/packing charges and a discount on the whole invoice, shared across the lines by value. */
  charges?: number;
  discount?: number;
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
      if (line.taxPercent !== undefined && (!Number.isFinite(line.taxPercent) || line.taxPercent < 0 || line.taxPercent > 40)) throw new Error(`${where}: GST for ${item.name} must be between 0 and 40%.`);
      if (line.expiryDate) {
        const expiry = Date.parse(line.expiryDate);
        if (Number.isNaN(expiry)) throw new Error(`${where}: the expiry date for ${item.name} is not a valid date.`);
        if (expiry < now) throw new Error(`${where}: ${item.name} has already expired, so it cannot be received.`);
      }
      return { line, item };
    });

    const charges = input.charges ?? 0;
    const discount = input.discount ?? 0;
    if (!Number.isFinite(charges) || charges < 0) throw new Error('Charges cannot be negative.');
    if (!Number.isFinite(discount) || discount < 0) throw new Error('Discount cannot be negative.');
    const taxRecoverable = InventoryRepository.getSettings().purchaseTaxRecoverable === true;
    const goodsTotal = checked.reduce((sum, { line }) => sum + line.quantity * line.unitCost, 0);
    const taxTotal = checked.reduce((sum, { line }) => sum + line.quantity * line.unitCost * ((line.taxPercent ?? 0) / 100), 0);
    if (discount > goodsTotal + taxTotal + charges + 1e-9) throw new Error('The discount is more than the whole invoice.');
    // What one unit really cost the restaurant: the supplier's price, plus GST when it cannot be claimed back, plus its
    // share of charges less discount (shared by line value). Drives weighted-average cost, batches and returns.
    const landed = (line: ReceiveGoodsInput['lines'][number]) => {
      const value = line.quantity * line.unitCost;
      const share = goodsTotal > 0 ? value / goodsTotal : 1 / checked.length;
      const tax = taxRecoverable ? 0 : value * ((line.taxPercent ?? 0) / 100);
      return line.quantity > 0 ? (value + tax + (charges - discount) * share) / line.quantity : line.unitCost;
    };

    const receiptedAt = new Date().toISOString();
    const number = sequence('GRN', db.goodsReceipts.map((g) => g.number));
    const receiptId = uid('grn');
    const lines: GoodsReceipt['lines'] = [];

    for (const { line, item } of checked) {
      const lineTotal = round2(line.quantity * line.unitCost);
      const taxAmount = round2(lineTotal * ((line.taxPercent ?? 0) / 100));
      const landedUnitCost = landed(line);
      const heldValue = Math.max(0, item.currentStock) * item.costPerUnit;
      const heldQty = Math.max(0, item.currentStock);
      const newCost = heldQty <= 0 ? round2(landedUnitCost) : round2((heldValue + line.quantity * landedUnitCost) / (heldQty + line.quantity));

      InventoryRepository.recordMovement({
        itemId: item.id,
        itemName: item.name,
        type: 'PURCHASE',
        quantityDelta: line.quantity,
        unit: item.unit,
        costImpact: round2(line.quantity * landedUnitCost),
        reason: `Goods received ${number} from ${supplier.name}${input.invoiceNumber ? ` (invoice ${input.invoiceNumber})` : ''}`,
        performedBy: input.receivedBy
      });
      InventoryRepository.updateItem(item.id, { costPerUnit: newCost, supplierName: supplier.name }, input.receivedBy);

      const batch: InventoryBatch = {
        id: uid('batch'),
        itemId: item.id,
        receiptId,
        receivedAt: receiptedAt,
        expiryDate: line.expiryDate,
        quantityReceived: line.quantity,
        quantityRemaining: line.quantity,
        unitCost: round2(landedUnitCost)
      };
      db.inventoryBatches.push(batch);
      lines.push({
        itemId: item.id, itemName: item.name, unit: item.unit, quantity: line.quantity, unitCost: line.unitCost, expiryDate: line.expiryDate, lineTotal,
        ...(line.taxPercent ? { taxPercent: line.taxPercent, taxAmount } : {}),
        ...(line.purchaseQuantity && line.purchaseUnit ? { purchaseQuantity: line.purchaseQuantity, purchaseUnit: line.purchaseUnit } : {})
      });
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
      totalCost: round2(goodsTotal + taxTotal + charges - discount),
      notes: input.notes,
      purchaseOrderId: purchaseOrder?.id,
      goodsTotal: round2(goodsTotal),
      taxTotal: round2(taxTotal),
      ...(charges ? { charges: round2(charges) } : {}),
      ...(discount ? { discount: round2(discount) } : {})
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

  // ---- purchase returns (I-05) -------------------------------------------------------------------------
  // Short, damaged or wrong goods sent back against a delivery: stock goes down through the ledger (PURCHASE_RETURN),
  // taken from that delivery's own batch first, and what is owed to the supplier goes down by the same value.

  static getPurchaseReturns(): PurchaseReturn[] {
    return [...db.purchaseReturns].sort((a, b) => b.returnedAt.localeCompare(a.returnedAt));
  }

  /** How much of a delivery line can still be returned (received minus what was already sent back). */
  static returnableQuantity(receiptId: string, itemId: string): number {
    const receipt = db.goodsReceipts.find((g) => g.id === receiptId);
    const received = receipt?.lines.filter((l) => l.itemId === itemId).reduce((sum, l) => sum + l.quantity, 0) ?? 0;
    const returned = db.purchaseReturns.filter((r) => r.receiptId === receiptId).flatMap((r) => r.lines).filter((l) => l.itemId === itemId).reduce((sum, l) => sum + l.quantity, 0);
    return round2(received - returned);
  }

  static returnToSupplier(input: { receiptId: string; returnedBy: string; lines: Array<{ itemId: string; quantity: number; reason: string }> }): PurchaseReturn {
    const receipt = db.goodsReceipts.find((g) => g.id === input.receiptId);
    if (!receipt) throw new Error('That delivery was not found.');
    if (!input.lines?.length) throw new Error('Choose at least one item to send back.');
    const checked = input.lines.map((line, index) => {
      const received = receipt.lines.find((l) => l.itemId === line.itemId);
      const where = `Line ${index + 1}`;
      if (!received) throw new Error(`${where}: that item was not on delivery ${receipt.number}.`);
      if (!(line.quantity > 0) || !Number.isFinite(line.quantity)) throw new Error(`${where}: quantity for ${received.itemName} must be more than zero.`);
      const left = this.returnableQuantity(receipt.id, line.itemId);
      if (line.quantity > left + 1e-9) throw new Error(`${where}: only ${left} ${received.unit} of ${received.itemName} from ${receipt.number} can still be returned.`);
      if (!line.reason?.trim()) throw new Error(`${where}: say why ${received.itemName} is going back.`);
      // Valued at what that delivery really cost per unit (its batch keeps the landed cost; older receipts fall back to the invoice price).
      const batch = db.inventoryBatches.find((b) => b.receiptId === receipt.id && b.itemId === line.itemId);
      const unitCost = batch?.unitCost ?? received.unitCost;
      return { line, received, unitCost };
    });
    const number = sequence('RTN', db.purchaseReturns.map((r) => r.number));
    const now = new Date().toISOString();
    return db.transaction(() => {
      const lines: PurchaseReturn['lines'] = [];
      for (const { line, received, unitCost } of checked) {
        const lineTotal = round2(line.quantity * unitCost);
        InventoryRepository.recordMovement({
          itemId: received.itemId, itemName: received.itemName, type: 'PURCHASE_RETURN', quantityDelta: -line.quantity, unit: received.unit,
          costImpact: -lineTotal, reason: `Returned to ${receipt.supplierName} (${number}, against ${receipt.number}): ${line.reason.trim()}`,
          performedBy: input.returnedBy, batchReceiptId: receipt.id
        });
        lines.push({ itemId: received.itemId, itemName: received.itemName, unit: received.unit, quantity: line.quantity, unitCost: round2(unitCost), lineTotal, reason: line.reason.trim() });
      }
      const ret: PurchaseReturn = {
        id: uid('rtn'), number, receiptId: receipt.id, receiptNumber: receipt.number, supplierId: receipt.supplierId, supplierName: receipt.supplierName,
        lines, totalValue: round2(lines.reduce((sum, l) => sum + l.lineTotal, 0)), returnedAt: now, returnedBy: input.returnedBy, updatedAt: now
      };
      db.purchaseReturns.unshift(ret);
      AuditRepository.log({ action: 'PURCHASE_RETURNED', category: 'INVENTORY', details: `${number} to ${receipt.supplierName}: ${lines.length} item(s), ₹${ret.totalValue}`, username: input.returnedBy });
      db.notify();
      return ret;
    });
  }

  // ---- supplier ledger (I-04) ----------------------------------------------------------------------------
  // What is owed to each supplier: every delivery's invoice total, less returns, less payments made.

  static recordSupplierPayment(input: { supplierId: string; amount: number; method: SupplierPayment['method']; reference?: string; note?: string; paidBy: string; paidAt?: string }): SupplierPayment {
    const supplier = db.suppliers.find((s) => s.id === input.supplierId);
    if (!supplier) throw new Error('Choose the supplier you paid.');
    if (!(input.amount > 0) || !Number.isFinite(input.amount)) throw new Error('Enter an amount greater than zero.');
    if (!['CASH', 'UPI', 'BANK', 'CHEQUE', 'OTHER'].includes(input.method)) throw new Error('Choose how it was paid.');
    const now = new Date().toISOString();
    const payment: SupplierPayment = {
      id: uid('spay'), supplierId: supplier.id, supplierName: supplier.name, amount: round2(input.amount), method: input.method,
      reference: input.reference?.trim() || undefined, note: input.note?.trim() || undefined, paidAt: input.paidAt ?? now, paidBy: input.paidBy, updatedAt: now
    };
    db.supplierPayments.unshift(payment);
    AuditRepository.log({ action: 'SUPPLIER_PAID', category: 'INVENTORY', details: `Paid ${supplier.name} ₹${payment.amount} by ${payment.method}${payment.reference ? ` (${payment.reference})` : ''}`, username: input.paidBy });
    db.notify();
    return payment;
  }

  static getSupplierBalance(supplierId: string) {
    const billed = db.goodsReceipts.filter((g) => g.supplierId === supplierId).reduce((sum, g) => sum + g.totalCost, 0);
    const returned = db.purchaseReturns.filter((r) => r.supplierId === supplierId).reduce((sum, r) => sum + r.totalValue, 0);
    const paid = db.supplierPayments.filter((p) => p.supplierId === supplierId).reduce((sum, p) => sum + p.amount, 0);
    const lastPayment = db.supplierPayments.filter((p) => p.supplierId === supplierId).sort((a, b) => b.paidAt.localeCompare(a.paidAt))[0];
    return { billed: round2(billed), returned: round2(returned), paid: round2(paid), outstanding: round2(billed - returned - paid), lastPaidAt: lastPayment?.paidAt ?? null };
  }

  /** Every bill, return and payment for one supplier, oldest first, with the running amount owed. */
  static getSupplierStatement(supplierId: string) {
    const entries = [
      ...db.goodsReceipts.filter((g) => g.supplierId === supplierId).map((g) => ({ at: g.receivedAt, kind: 'BILL' as const, reference: `${g.number}${g.invoiceNumber ? ` / ${g.invoiceNumber}` : ''}`, amount: g.totalCost })),
      ...db.purchaseReturns.filter((r) => r.supplierId === supplierId).map((r) => ({ at: r.returnedAt, kind: 'RETURN' as const, reference: `${r.number} (against ${r.receiptNumber})`, amount: -r.totalValue })),
      ...db.supplierPayments.filter((p) => p.supplierId === supplierId).map((p) => ({ at: p.paidAt, kind: 'PAYMENT' as const, reference: `${p.method}${p.reference ? ` ${p.reference}` : ''}`, amount: -p.amount }))
    ].sort((a, b) => a.at.localeCompare(b.at));
    let balance = 0;
    return entries.map((e) => ({ ...e, amount: round2(e.amount), balance: (balance = round2(balance + e.amount)) }));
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

  /**
   * I-10: turn reorder suggestions into purchase orders, one per supplier, for items not already marked as ordered.
   * Items with no known active supplier are skipped and named, so nothing is silently dropped.
   */
  static createPurchaseOrdersFromSuggestions(input: { orderedBy: string; itemIds?: string[] }): { orders: PurchaseOrder[]; skipped: string[] } {
    const wanted = this.getReorderSuggestions().filter((sg) => !sg.alreadyOrderedAt && sg.suggestedQuantity > 0 && (!input.itemIds || input.itemIds.includes(sg.itemId)));
    const bySupplier = new Map<string, typeof wanted>();
    const skipped: string[] = [];
    for (const sg of wanted) {
      if (!sg.supplierId) { skipped.push(sg.itemName); continue; }
      bySupplier.set(sg.supplierId, [...(bySupplier.get(sg.supplierId) ?? []), sg]);
    }
    const orders = [...bySupplier.entries()].map(([supplierId, list]) =>
      this.createPurchaseOrder({ supplierId, orderedBy: input.orderedBy, notes: 'From reorder suggestions', lines: list.map((sg) => ({ itemId: sg.itemId, quantity: sg.suggestedQuantity, expectedUnitCost: sg.lastUnitCost })) })
    );
    return { orders, skipped };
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

  // ---- production of prepared items (I-02) ---------------------------------------------------------------
  // Bulk prep: making 10 kg of makhani gravy uses its raw ingredients (PRODUCTION_OUT) and adds 10 kg of gravy
  // (PRODUCTION_IN), priced at what the inputs cost. Two linked ledger movements per ingredient, like a transfer, so
  // both sides appear in history, the AvT report treats them as internal moves, and other devices receive them once.

  static getPreparedItems() {
    return InventoryRepository.getAllItems().filter((i) => i.production && i.production.yieldQuantity > 0 && i.production.ingredients.length > 0);
  }

  static setProductionRecipe(itemId: string, production: { yieldQuantity: number; ingredients: Array<{ inventoryItemId: string; quantityPerPortion: number; unit?: string }> } | null, actor: string) {
    const item = InventoryRepository.getItemById(itemId);
    if (!item) throw new Error('That stock item was not found.');
    if (production === null) return InventoryRepository.updateItem(itemId, { production: undefined }, actor);
    if (!(production.yieldQuantity > 0)) throw new Error(`Enter how much one batch makes, in ${item.unit}.`);
    if (!production.ingredients.length) throw new Error('Add at least one ingredient.');
    const ingredients = production.ingredients.map((ing, index) => {
      const input = InventoryRepository.getItemById(ing.inventoryItemId);
      if (!input) throw new Error(`Ingredient ${index + 1} is not in your stock list.`);
      if (input.id === item.id) throw new Error(`${item.name} cannot be an ingredient of itself.`);
      if (input.production?.ingredients.some((x) => x.inventoryItemId === item.id)) throw new Error(`${input.name} is itself made from ${item.name}.`);
      if (!(ing.quantityPerPortion > 0)) throw new Error(`Enter how much ${input.name} one batch uses.`);
      const unit = ing.unit || input.unit;
      if (convertQuantity(ing.quantityPerPortion, unit, input.unit) === null) throw new Error(`${unit} cannot be converted to ${input.name}'s unit (${input.unit}).`);
      return { inventoryItemId: input.id, inventoryItemName: input.name, quantityPerPortion: ing.quantityPerPortion, unit };
    });
    return InventoryRepository.updateItem(itemId, { production: { yieldQuantity: production.yieldQuantity, ingredients } }, actor);
  }

  /** Books one production run of `quantity` (in the prepared item's unit). Inputs may go negative, like a sale. */
  static produce(input: { itemId: string; quantity: number; producedBy: string; note?: string }): { productionId: string; cost: number } {
    const item = InventoryRepository.getItemById(input.itemId);
    if (!item?.production) throw new Error('Set up what this item is made from first.');
    if (!(input.quantity > 0) || !Number.isFinite(input.quantity)) throw new Error('Enter how much was made.');
    const factor = input.quantity / item.production.yieldQuantity;
    const uses = item.production.ingredients.map((ing) => {
      const stock = InventoryRepository.getItemById(ing.inventoryItemId);
      const qty = stock ? convertQuantity(ing.quantityPerPortion * factor, ing.unit, stock.unit) : null;
      if (!stock || qty === null) throw new Error(`${ing.inventoryItemName} is no longer in your stock list or its unit changed. Update the production recipe.`);
      return { stock, qty };
    });
    const productionId = uid('prod');
    const cost = round2(uses.reduce((sum, u) => sum + u.qty * u.stock.costPerUnit, 0));
    return db.transaction(() => {
      for (const { stock, qty } of uses) {
        InventoryRepository.recordMovement({
          id: `${productionId}:out:${stock.id}`, itemId: stock.id, itemName: stock.name, type: 'PRODUCTION_OUT', quantityDelta: -round2Qty(qty), unit: stock.unit,
          costImpact: round2(qty * stock.costPerUnit), transferId: productionId, transferPeerItemId: item.id,
          reason: `Used to make ${input.quantity} ${item.unit} of ${item.name}${input.note ? ` (${input.note})` : ''}`, performedBy: input.producedBy
        });
      }
      // The new batch is valued at what went into it, blended with what is already on the shelf (weighted average).
      const held = Math.max(0, item.currentStock);
      const newCost = held + input.quantity > 0 ? round2((held * item.costPerUnit + cost) / (held + input.quantity)) : item.costPerUnit;
      InventoryRepository.recordMovement({
        id: `${productionId}:in`, itemId: item.id, itemName: item.name, type: 'PRODUCTION_IN', quantityDelta: input.quantity, unit: item.unit,
        costImpact: cost, transferId: productionId, reason: `Made in-house${input.note ? `: ${input.note}` : ''}`, performedBy: input.producedBy
      });
      InventoryRepository.updateItem(item.id, { costPerUnit: newCost }, input.producedBy);
      AuditRepository.log({ action: 'PRODUCTION_RECORDED', category: 'INVENTORY', details: `Made ${input.quantity} ${item.unit} of ${item.name} (inputs ₹${cost})`, username: input.producedBy });
      return { productionId, cost };
    });
  }

  /** Production runs in a period, newest first, from the ledger. */
  static getProductionRuns(from: Date, to: Date) {
    return db.stockMovements
      .filter((m) => m.type === 'PRODUCTION_IN' && this.inPeriod(m.timestamp, from, to))
      .map((m) => ({ productionId: m.transferId ?? m.id, itemId: m.itemId, itemName: m.itemName, quantity: m.quantityDelta, unit: m.unit, cost: Math.abs(m.costImpact ?? 0), at: m.timestamp, by: m.performedBy }));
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
    // The cost travels with the stock: the receiving item's rate becomes the average of what it held and what arrived.
    const heldQty = Math.max(0, toItem.currentStock);
    const newCost = round2((heldQty * toItem.costPerUnit + input.quantity * fromItem.costPerUnit) / (heldQty + converted));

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
      InventoryRepository.updateItem(toItem.id, { costPerUnit: newCost }, input.performedBy);
      AuditRepository.log({
        action: 'STOCK_TRANSFERRED',
        category: 'INVENTORY',
        details: `Transferred ${input.quantity} ${fromItem.unit} of ${fromItem.name} to ${toItem.name}`,
        username: input.performedBy
      });
      return { transferId };
    });
  }

  // ---- give or take -------------------------------------------------------------------------------------

  /**
   * How much a real portion of this item may differ from the recipe, in percent: the value set on the recipe
   * lines that use it (the largest, if recipes differ), else the restaurant default, else 5%. Dough is never
   * exactly 300 g a pizza; a gap inside this band is normal, not a problem.
   */
  static tolerancePercentFor(itemId: string): number {
    const own = db.recipes
      .filter((r) => r.isActive !== false)
      .flatMap((r) => [...r.ingredients, ...(r.modifierIngredients ?? [])])
      .filter((ing) => ing.inventoryItemId === itemId && typeof ing.tolerancePercent === 'number' && Number.isFinite(ing.tolerancePercent))
      .map((ing) => ing.tolerancePercent as number);
    if (own.length > 0) return Math.min(50, Math.max(0, ...own));
    return InventoryRepository.getSettings().defaultTolerancePercent ?? DEFAULT_TOLERANCE_PERCENT;
  }

  /** True when a counted difference is no bigger than the give-or-take on the stock the system expected. */
  static isWithinTolerance(variance: number, expectedQuantity: number, tolerancePercent: number): boolean {
    return Math.abs(variance) <= (Math.abs(expectedQuantity) * tolerancePercent) / 100 + 1e-9;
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
      const tolerancePercent = this.tolerancePercentFor(item.id);
      return {
        itemId: item.id,
        itemName: item.name,
        unit: item.unit,
        systemQuantity: item.currentStock,
        countedQuantity: c.countedQuantity,
        variance,
        varianceValue: round2(variance * item.costPerUnit),
        tolerancePercent,
        withinTolerance: this.isWithinTolerance(variance, item.currentStock, tolerancePercent)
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
        // Net of give-backs (FX-15): a voided sale was never really used.
        const used = Math.max(0, db.stockMovements
          .filter((m) => m.itemId === item.id && (m.type === 'SALE' || m.type === 'SALE_REVERSAL') && Date.parse(m.timestamp) >= since)
          .reduce((sum, m) => sum - m.quantityDelta, 0));
        const averageDailyUse = round2(used / days);
        const daysOfStockLeft = averageDailyUse > 0 ? round2(Math.max(0, item.currentStock) / averageDailyUse) : null;
        const last = db.goodsReceipts.flatMap((g) => g.lines.filter((l) => l.itemId === item.id).map((l) => ({ g, l }))).sort((a, b) => b.g.receivedAt.localeCompare(a.g.receivedAt))[0];
        // I-10: buy up to the item's par level (or the old rule), plus what will be used while the order is on its way.
        const supplier = db.suppliers.find((sp) => sp.id === last?.g.supplierId) ?? db.suppliers.find((sp) => sp.name === item.supplierName);
        const leadTime = supplier?.leadTimeDays && supplier.leadTimeDays > 0 ? supplier.leadTimeDays : 0;
        const target = (item.parLevel && item.parLevel > 0 ? item.parLevel : Math.max(item.reorderLevel * 2, Math.ceil(averageDailyUse * 7))) + averageDailyUse * leadTime;
        const needs = item.currentStock <= 0 || (item.reorderLevel > 0 && item.currentStock <= item.reorderLevel) || (daysOfStockLeft !== null && daysOfStockLeft <= Math.max(3, leadTime));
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
          supplierId: supplier?.isActive ? supplier.id : null,
          leadTimeDays: leadTime,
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

  /**
   * Actual vs theoretical usage (I-06): for each item that moved in the period, what the recipes and recorded waste
   * say should have been used, against what the shelf says was used. The difference is exactly the stock-count and
   * manual corrections booked in the period -- unrecorded waste, over-portioning, theft, or a wrong recipe. It is
   * only meaningful for an item that was counted in the period, so each row says whether it was.
   */
  static getActualVsTheoretical(from: Date, to: Date) {
    const counted = new Set(db.stockCounts.filter((c) => this.inPeriod(c.countedAt, from, to)).flatMap((c) => c.lines.map((l) => l.itemId)));
    const rows = new Map<string, { itemId: string; itemName: string; unit: string; opening: number; purchased: number; transfers: number; theoreticalUse: number; soldUse: number; corrections: number }>();
    for (const m of db.stockMovements) {
      const t = Date.parse(m.timestamp);
      if (t > to.getTime()) continue;
      const row = rows.get(m.itemId) ?? { itemId: m.itemId, itemName: m.itemName, unit: m.unit, opening: 0, purchased: 0, transfers: 0, theoreticalUse: 0, soldUse: 0, corrections: 0 };
      rows.set(m.itemId, row);
      if (t < from.getTime()) continue;
      if (m.type === 'PURCHASE' || m.type === 'RESTOCK' || (m.type as string) === 'PURCHASE_RETURN') row.purchased += m.quantityDelta;
      else if (m.type === 'TRANSFER_IN' || m.type === 'TRANSFER_OUT' || (m.type as string) === 'PRODUCTION_IN' || (m.type as string) === 'PRODUCTION_OUT') row.transfers += m.quantityDelta;
      else if (m.type === 'SALE' || m.type === 'SALE_REVERSAL' || m.type === 'WASTE' || m.type === 'SPOILAGE') {
        row.theoreticalUse -= m.quantityDelta;
        if (m.type === 'SALE' || m.type === 'SALE_REVERSAL') row.soldUse -= m.quantityDelta;
      }
      else if (m.type === 'ADJUSTMENT') row.corrections += m.quantityDelta;
    }
    return [...rows.values()]
      .map((r) => {
        const item = InventoryRepository.getItemById(r.itemId);
        // Stock at the end of the period is today's stock less what moved after it; opening is that less the period's moves.
        const after = db.stockMovements.filter((m) => m.itemId === r.itemId && Date.parse(m.timestamp) > to.getTime()).reduce((sum, m) => sum + m.quantityDelta, 0);
        const closing = (item?.currentStock ?? 0) - after;
        const opening = closing - (r.purchased + r.transfers - r.theoreticalUse + r.corrections);
        const actualUse = opening + r.purchased + r.transfers - closing;
        const variance = -(actualUse - r.theoreticalUse); // negative = more went out than recipes and waste explain
        const cost = item?.costPerUnit ?? 0;
        // Give or take: portions sold by recipe vary a little (dough 300 g ± 5%); waste is weighed, so it gets none.
        const tolerancePercent = this.tolerancePercentFor(r.itemId);
        const allowedVariance = (Math.max(0, r.soldUse) * tolerancePercent) / 100;
        const status: 'WITHIN' | 'OVER' = Math.abs(variance) <= allowedVariance + 1e-9 ? 'WITHIN' : 'OVER';
        return {
          itemId: r.itemId, itemName: item?.name ?? r.itemName, unit: item?.unit ?? r.unit, counted: counted.has(r.itemId),
          opening: round2(opening), purchased: round2(r.purchased), transfers: round2(r.transfers), closing: round2(closing),
          theoreticalUse: round2(r.theoreticalUse), actualUse: round2(actualUse), variance: round2(variance), varianceValue: round2(variance * cost),
          tolerancePercent, allowedVariance: round2Qty(allowedVariance), status,
          overBy: status === 'OVER' ? round2Qty(Math.abs(variance) - allowedVariance) : 0
        };
      })
      .filter((r) => r.purchased || r.transfers || r.theoreticalUse || r.actualUse)
      .sort((a, b) => Number(b.counted) - Number(a.counted) || a.varianceValue - b.varianceValue);
  }

  /** How much of each item went out in a period: sold, wasted, and net counted adjustments. */
  static getConsumptionReport(from: Date, to: Date) {
    const rows = new Map<string, { itemId: string; itemName: string; unit: string; sold: number; wasted: number; adjusted: number; recordedValue: number; unvaluedQty: number }>();
    for (const m of db.stockMovements) {
      if (!this.inPeriod(m.timestamp, from, to)) continue;
      const row = rows.get(m.itemId) ?? { itemId: m.itemId, itemName: m.itemName, unit: m.unit, sold: 0, wasted: 0, adjusted: 0, recordedValue: 0, unvaluedQty: 0 };
      if (m.type === 'SALE' || m.type === 'SALE_REVERSAL' || m.type === 'WASTE' || m.type === 'SPOILAGE') {
        // Valued at the cost recorded when it happened (FX-14); older movements without one use today's cost below.
        // costImpact's sign is not consistent across movement types (wastage stores it positive), so take its size
        // from the record and its direction from the quantity.
        if (typeof m.costImpact === 'number') row.recordedValue += (m.quantityDelta < 0 ? 1 : -1) * Math.abs(m.costImpact);
        else row.unvaluedQty += -m.quantityDelta;
      }
      if (m.type === 'SALE') row.sold += -m.quantityDelta;
      else if (m.type === 'SALE_REVERSAL') row.sold -= m.quantityDelta;
      else if (m.type === 'WASTE' || m.type === 'SPOILAGE') row.wasted += -m.quantityDelta;
      else if (m.type === 'ADJUSTMENT') row.adjusted += m.quantityDelta;
      rows.set(m.itemId, row);
    }
    return [...rows.values()].map((r) => {
      const item = InventoryRepository.getItemById(r.itemId);
      const cost = item?.costPerUnit ?? 0;
      const { recordedValue, unvaluedQty, ...rest } = r;
      return { ...rest, sold: round2(r.sold), wasted: round2(r.wasted), adjusted: round2(r.adjusted), valueConsumed: round2(recordedValue + unvaluedQty * cost), warehouseName: item ? this.warehouseName(item) : null };
    });
  }
}
