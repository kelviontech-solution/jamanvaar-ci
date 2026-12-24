import { z } from 'zod';

// STAFF_USER (BUG-019/034/035): a staff PIN issued in Restaurant Admin used to work only on the device
// that created it — POS, Captain, KDS and Kiosk each keep their own local-first `db.users`, and nothing
// synced staff records between them, despite the UI's promise that the PIN works on all of them. Carries
// the restaurant-keyed PIN hash (see packages/database/src/pin.ts), never a plaintext PIN.
//
// COMBO / COUPON / CUSTOMER_FEEDBACK (BUG-130/133/136): Kiosk Admin's combos and coupons, and the guests' ratings
// from the self-order kiosk - each lived on one device only. Combos and coupons are edited from several devices, so
// the newest change wins (see LAST_CHANGE_WINS_TYPES in the service).
//
// DINING_TABLE (BUG-096/097): the floor plan and each table's live state (seated, bill requested,
// free). Several devices edit the same table, so the server keeps the change with the newest
// `updatedAt` instead of the last one to arrive (see LAST_CHANGE_WINS_TYPES in the service).
//
// SHIFT / CASH_MOVEMENT (B2-056): a POS cash-drawer shift and its cash movements (payouts/cash
// drops) only ever lived on the POS device that opened them — Restaurant Admin's Shift & Cash
// Drawer Ledger, Reconciliation and EOD Z-Report never received them. Only POS edits its own
// shift, so this is push-from-POS, pull-everywhere-else, same shape as the menu.
//
// MODIFIER_GROUP (BUG-119): a dish's modifier options (size, extras, spice level) - MENU_ITEM only ever
// carried `modifierGroupIds`, referencing this collection, which nothing ever synced. Needed so a device that
// never had the local menu (e.g. the cloud pricing a QR order) can still resolve what a dish's own options and
// their prices actually are, not just its base price.
// CUSTOMER_COMPLAINT: a dining guest's complaint, raised and worked (assigned, resolved) from
// whichever device a staff member is on at the time -- the newest change wins, same shape as
// COMBO/COUPON above (see LAST_CHANGE_WINS_TYPES in the service).
// CUSTOMER_SEGMENT: a named, reusable audience filter (SegmentRepository) -- console-authored,
// same authority shape as LOYALTY_TIER/LOYALTY_REWARD above.
// PURCHASE_ORDER / GOODS_RECEIPT / STOCK_COUNT: purchasing records Restaurant Admin used to keep on one machine only
// (lost on reinstall, invisible on a second console). MARKETING_CAMPAIGN: campaigns and who was already messaged.
export const SYNCABLE_ENTITY_TYPES = ['CUSTOMER', 'LOYALTY_TIER', 'LOYALTY_REWARD', 'LOYALTY_PROGRAM_SETTINGS', 'INVENTORY_ITEM', 'RECIPE', 'SUPPLIER', 'WAREHOUSE', 'INVENTORY_SETTINGS', 'PAYMENT_TRANSACTION', 'MENU_ITEM', 'MENU_CATEGORY', 'MODIFIER_GROUP', 'TAX_GROUP', 'STAFF_USER', 'DINING_TABLE', 'SERVICE_MESSAGE', 'COMBO', 'COUPON', 'CUSTOMER_FEEDBACK', 'CUSTOMER_COMPLAINT', 'CUSTOMER_SEGMENT', 'SHIFT', 'CASH_MOVEMENT', 'RESERVATION', 'KIOSK_CONFIGURATION', 'PURCHASE_ORDER', 'GOODS_RECEIPT', 'STOCK_COUNT', 'MARKETING_CAMPAIGN', 'PURCHASE_RETURN', 'SUPPLIER_PAYMENT', 'CUSTOMER_CREDIT_PAYMENT'] as const;
export type SyncableEntityType = (typeof SYNCABLE_ENTITY_TYPES)[number];

export const entitySyncEventSchema = z.object({
  externalId: z.string().min(1).max(128),
  // Additive concurrency contract: legacy clients retain bounded timestamp handling.
  baseSyncVersion: z.number().int().nonnegative().optional(),
  // The shape genuinely differs per entityType (loyalty fields vs. stock
  // levels vs. tender breakdown) — validated by each domain's own local
  // repository before it ever reaches this bridge, not re-validated here.
  payload: z.record(z.string(), z.unknown())
});

export const pushEntitySyncSchema = z.object({
  events: z.array(entitySyncEventSchema).min(1).max(200)
});

export type EntitySyncEventDto = z.infer<typeof entitySyncEventSchema>;
export type PushEntitySyncDto = z.infer<typeof pushEntitySyncSchema>;
