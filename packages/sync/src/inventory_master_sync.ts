import { InventoryItemSync, RecipeSync, SupplierSync, WarehouseSync, InventorySettingsSync, GoodsReceiptSync, PurchaseOrderSync, StockCountSync, PurchaseReturnSync, SupplierPaymentSync } from '@jamanvaar/database';
import { EntitySyncEngine } from './entity_sync';
import { syncCollection } from './menu_sync';

let inFlight: Promise<void> | null = null;
let again = false;
let pushNext = false;
/** The same delta/tombstone protocol as menu sync; masters arrive before their ledger movements. */
export function syncInventoryMasters(opts: { push: boolean }): Promise<void> {
  pushNext ||= opts.push;
  if (inFlight) { again = true; return inFlight; }
  inFlight = (async () => {
    do {
      again = false; const push = pushNext; pushNext = false;
      for (const [type, collection] of [['INVENTORY_ITEM', InventoryItemSync], ['RECIPE', RecipeSync], ['SUPPLIER', SupplierSync], ['WAREHOUSE', WarehouseSync], ['INVENTORY_SETTINGS', InventorySettingsSync], ['PURCHASE_ORDER', PurchaseOrderSync], ['GOODS_RECEIPT', GoodsReceiptSync], ['STOCK_COUNT', StockCountSync], ['PURCHASE_RETURN', PurchaseReturnSync], ['SUPPLIER_PAYMENT', SupplierPaymentSync]] as const) {
        EntitySyncEngine.registerWakeUp(type, () => syncInventoryMasters(opts));
        if (collection.isEmpty()) EntitySyncEngine.restartFromBeginning(type);
        // Each collection has its own accepted shape and handles deletions and baseline projection.
      }
      await syncCollection('INVENTORY_ITEM', InventoryItemSync, push);
      await syncCollection('RECIPE', RecipeSync, push);
      await syncCollection('SUPPLIER', SupplierSync, push);
      await syncCollection('WAREHOUSE', WarehouseSync, push);
      await syncCollection('INVENTORY_SETTINGS', InventorySettingsSync, push);
      // Purchasing history last, and isolated: a server that predates these types must not stop the masters above.
      await syncCollection('PURCHASE_ORDER', PurchaseOrderSync, push).catch(() => undefined);
      await syncCollection('GOODS_RECEIPT', GoodsReceiptSync, push).catch(() => undefined);
      await syncCollection('STOCK_COUNT', StockCountSync, push).catch(() => undefined);
      await syncCollection('PURCHASE_RETURN', PurchaseReturnSync, push).catch(() => undefined);
      await syncCollection('SUPPLIER_PAYMENT', SupplierPaymentSync, push).catch(() => undefined);
    } while (again);
  })().finally(() => { inFlight = null; });
  return inFlight;
}
export function pendingInventoryMasterChanges(): number {
  return InventoryItemSync.collectSyncRecords().length + RecipeSync.collectSyncRecords().length + SupplierSync.collectSyncRecords().length
    + WarehouseSync.collectSyncRecords().length + InventorySettingsSync.collectSyncRecords().length
    + PurchaseOrderSync.collectSyncRecords().length + GoodsReceiptSync.collectSyncRecords().length + StockCountSync.collectSyncRecords().length
    + PurchaseReturnSync.collectSyncRecords().length + SupplierPaymentSync.collectSyncRecords().length;
}
