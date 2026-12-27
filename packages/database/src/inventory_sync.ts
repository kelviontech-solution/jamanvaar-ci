import type { InventoryItem, Recipe, Supplier, Warehouse, InventorySettings, GoodsReceipt, PurchaseOrder, StockCount, PurchaseReturn, SupplierPayment } from '@jamanvaar/types';
import { CollectionSync } from './collection_sync';
import { db } from './db';

function movementTotal(id: string): number {
  return db.stockMovements.filter(m => m.itemId === id).reduce((sum, m) => sum + m.quantityDelta, 0);
}

/** Stock definitions carry an opening balance, never an overwrite of another terminal's live ledger balance. */
export const InventoryItemSync = new CollectionSync<InventoryItem>(
  'jamanvaar_inventory_master_sync_v1', () => db.inventoryItems,
  r => typeof r.name === 'string' && typeof r.unit === 'string' && Number.isFinite(r.openingStock ?? r.currentStock),
  'id',
  item => {
    item.openingStock ??= item.currentStock - movementTotal(item.id);
    return { ...item, currentStock: item.openingStock, status: item.openingStock <= 0 ? 'OUT_OF_STOCK' : item.openingStock <= item.minStockLevel ? 'LOW_STOCK' : 'IN_STOCK' };
  },
  item => {
    const openingStock = item.openingStock ?? item.currentStock;
    const currentStock = Math.round((openingStock + movementTotal(item.id)) * 1e6) / 1e6;
    return { ...item, openingStock, currentStock, status: currentStock <= 0 ? 'OUT_OF_STOCK' : currentStock <= item.minStockLevel ? 'LOW_STOCK' : 'IN_STOCK' };
  }
);
export const RecipeSync = new CollectionSync<Recipe & { updatedAt?: string }>(
  'jamanvaar_recipe_sync_v1', () => db.recipes, r => typeof r.menuItemId === 'string' && Array.isArray(r.ingredients)
);
export const SupplierSync = new CollectionSync<Supplier>(
  'jamanvaar_supplier_sync_v1', () => db.suppliers, r => typeof r.name === 'string' && r.name.length > 0
);
export const WarehouseSync = new CollectionSync<Warehouse>(
  'jamanvaar_warehouse_sync_v1', () => db.warehouses, r => typeof r.name === 'string' && r.name.length > 0
);
/** A single-row "collection" (id is always 'default'), reusing CollectionSync's diffing and conflict resolution -- see LoyaltyProgramSettingsSync. */
export const InventorySettingsSync = new CollectionSync<InventorySettings>(
  'jamanvaar_inventory_settings_sync_v1', () => db.inventorySettings, r => Array.isArray(r.categories) && Array.isArray(r.units)
);

/** Purchasing records (goods received, purchase orders, stock counts) used to exist on one Restaurant Admin machine
 *  only, so a reinstall or a second console lost the purchase history, supplier price history and count history.
 *  Their stock effect is never synced through these records -- that travels once, through the movement ledger. Batches
 *  (expiry tracking) stay per device on purpose: every selling device consumes them, so a last-change-wins copy would
 *  corrupt the remaining quantities. */
export const GoodsReceiptSync = new CollectionSync<GoodsReceipt & { updatedAt?: string }>(
  'jamanvaar_goods_receipt_sync_v1', () => db.goodsReceipts as Array<GoodsReceipt & { updatedAt?: string }>, r => typeof r.number === 'string' && Array.isArray(r.lines)
);
export const PurchaseOrderSync = new CollectionSync<PurchaseOrder & { updatedAt?: string }>(
  'jamanvaar_purchase_order_sync_v1', () => db.purchaseOrders as Array<PurchaseOrder & { updatedAt?: string }>, r => typeof r.number === 'string' && Array.isArray(r.lines) && typeof r.status === 'string'
);
export const StockCountSync = new CollectionSync<StockCount & { updatedAt?: string }>(
  'jamanvaar_stock_count_sync_v1', () => db.stockCounts as Array<StockCount & { updatedAt?: string }>, r => typeof r.number === 'string' && Array.isArray(r.lines)
);
export const PurchaseReturnSync = new CollectionSync<PurchaseReturn>(
  'jamanvaar_purchase_return_sync_v1', () => db.purchaseReturns, r => typeof r.number === 'string' && Array.isArray(r.lines) && typeof r.receiptId === 'string'
);
export const SupplierPaymentSync = new CollectionSync<SupplierPayment>(
  'jamanvaar_supplier_payment_sync_v1', () => db.supplierPayments, r => typeof r.supplierId === 'string' && typeof r.amount === 'number'
);
