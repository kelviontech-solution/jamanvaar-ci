import { orderPaymentPosition } from './payment_position';
import { KitchenStationRepository } from './kitchen_stations';
import { resolveOperatingProfile, localDateKey } from './operating_profile';
import { configureRestaurantTimezone } from '@jamanvaar/utils';
import { initializeLoyaltyLedger, refreshLoyaltyBalance } from '@jamanvaar/types';
import { normalizeMenuText } from './menu_identity';
import { scanMenuDuplicates, archiveConfirmedDuplicates } from './menu_cleanup';
import { KioskConfigurationRepository } from './kiosk_configuration';
import { KeyValueStore } from './key_value_store';
import { PaymentPolicy } from './payment_policy';
import { getTerminalId } from './terminal_identity';
import { NumberAllocator } from './number_allocator';
import { CustomerCreditPayment, Restaurant, AppNotification, PaymentSplit, NotificationRole, AuditLog, BusinessDay, BusinessDaySnapshot, CashMovement, Category, ComboDeal, Coupon, CustomerAccount, CustomerFeedback, CustomerComplaint, ComplaintStatus, ComplaintPriority, ComplaintCategory, SavedCustomerSegment, DiningTable, HeldOrder, InventoryItem, KioskDevice, KOTItem, KOTRecord, KOTType, LicenseInfo, PlatformQrControl, LoyaltyTier, LoyaltyReward, LoyaltyProgramSettings, StaffShiftSchedule, AttendanceRecord, AttendanceStatus, MarketingCampaign, CustomerSegmentFilter, DeliveryRider, DeliveryStatus, PlanTier, PlanEntitlements, ManagerOverrideAction, ManagerOverrideRequest, MenuItem, ModifierGroup, Order, OrderItem, OrderStatus, OrderType, PaymentMethod, PrinterDevice, PrintJob, PrintJobStatus, ReceiptConfig, ReceiptRecord, Recipe, Reservation, Role, ServiceRequest, ShiftRecord, StockMovement, KioskDisplaySettings, WelcomeScreenSettings, User, FoodReadyItem, Warehouse, InventorySettings, InventoryUnitDefinition } from '@jamanvaar/types';
import { getOrderTenders, splitsMatchTotal } from './tender';
import { generateUUID, normalizeIndianPhone, formatINR, formatRestaurantDate, getRestaurantHour, getBusinessDayDisplayDate, menuDishImage, resolveDefaultTaxGroup } from '@jamanvaar/utils';
import { db } from './db';
import { crossedOrderHistoryThreshold } from './order_history_size';
import { resetEntitySyncCursors } from './sync_cursors';
import { kitchenRank, resolveKitchenState, deriveTicketStatus } from './kitchen_status';
import { TableSync } from './table_sync';
import { freeTableAfterPayment } from './table_settlement';
import { canMoveTable } from './table_state';
import { MenuItemSync, CategorySync, ComboSync, CouponSync, CustomerSync, LoyaltyTierSync, LoyaltyRewardSync } from './collection_sync';
import { InventoryItemSync, RecipeSync, SupplierSync, GoodsReceiptSync, PurchaseOrderSync, StockCountSync, PurchaseReturnSync, SupplierPaymentSync } from './inventory_sync';
import { DEFAULT_KIOSK_DISPLAY_SETTINGS, DEFAULT_WELCOME_SCREEN_SETTINGS, SEED_ROLES, SEED_RESTAURANT } from './seed';
import { hashPin, verifyPinHash, weakStaffPin, generateUniquePin, pinFingerprint } from './pin';

export class MenuRepository {
  /**
   * BUG-013: called once, right when a terminal first activates against a real restaurant.
   * Every terminal's local db starts pre-loaded with the demo seed menu (needed for local
   * dev/testing), so a brand-new real restaurant "already had a menu without anyone loading
   * one". Tables, tax groups, coupons and offers are deliberately left alone — the owner only
   * asked for the menu itself; whether those should also start empty is still an open question
   * (see BUG-013's note in BUG_LIST.md). Whatever's cleared here is naturally re-filled by the
   * entity-sync pull once a real menu is uploaded (BUG-014/016).
   */
  public static startFreshMenu(): void {
    db.categories = [];
    db.menuItems = [];
    db.modifierGroups = [];
    // The demo menu is not this restaurant's: forget its sync bookkeeping so the next sync starts from a
    // fresh baseline and nothing is uploaded or deleted on account of it (BUG-149).
    MenuItemSync.reset();
    CategorySync.reset();
    // The cursors must restart too, or re-activating a tablet for the restaurant it already served never re-downloads the menu.
    resetEntitySyncCursors(['MENU_ITEM', 'MENU_CATEGORY', 'MODIFIER_GROUP']);
    AuditRepository.log({
      action: 'MENU_CLEARED_ON_ACTIVATION',
      category: 'MENU',
      details: 'Demo seed menu cleared on first device activation — this restaurant has no menu until one is uploaded or loaded.',
      username: 'System'
    });
    db.notify();
  }

  public static getAllCategories(): Category[] {
    return db.categories.filter((c) => c.isActive).sort((a, b) => a.sortOrder - b.sortOrder);
  }

  public static getCategoryById(id: string): Category | undefined {
    return db.categories.find((c) => c.id === id);
  }

  public static createCategory(category: Partial<Category>): Category {
    const newCat: Category = {
      id: category.id || `cat-${Date.now().toString(36)}-${globalThis.crypto.getRandomValues(new Uint32Array(1))[0].toString(36)}`,
      name: category.name || 'New Category',
      slug: category.slug || `cat-${Date.now().toString(36)}`,
      description: category.description || '',
      iconName: category.iconName || 'Utensils',
      imageUrl: category.imageUrl,
      sortOrder: category.sortOrder ?? db.categories.length + 1,
      isActive: category.isActive ?? true,
      ...(category.qrVisible !== undefined ? { qrVisible: category.qrVisible } : {}),
      translations: category.translations, updatedAt: new Date().toISOString()
    };
    db.categories.push(newCat);
    db.notify();
    return newCat;
  }

  public static updateCategory(id: string, updates: Partial<Category>): Category | null {
    const idx = db.categories.findIndex((c) => c.id === id);
    if (idx === -1) return null;
    db.categories[idx] = { ...db.categories[idx], ...updates, updatedAt: new Date().toISOString() };
    db.notify();
    return db.categories[idx];
  }

  /** Moves a category one place earlier (-1) or later (+1) in the menu and renumbers every category so the order is exact. */
  public static moveCategory(id: string, delta: -1 | 1): boolean {
    const ordered = [...db.categories].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
    const i = ordered.findIndex((c) => c.id === id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= ordered.length) return false;
    [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
    ordered.forEach((c, idx) => { c.sortOrder = idx + 1; });
    db.notify();
    return true;
  }

  public static deleteCategory(id: string): boolean {
    const idx = db.categories.findIndex((c) => c.id === id);
    if (idx === -1) return false;
    db.categories.splice(idx, 1);
    CategorySync.recordDeletion(id);
    db.notify();
    return true;
  }

  /**
   * Intelligently merges duplicate categories that share the same semantic name/canonical group,
   * reassigning dishes to the primary category.
   */
  public static consolidateDuplicateCategories(): { mergedCount: number; reassignedItemsCount: number } {
    let mergedCount = 0;
    let reassignedItemsCount = 0;

    const getCanonicalKey = (name: string): string => {
      const upper = (name || '').trim().toUpperCase();
      if (
        upper.includes('MAIN COURSE') ||
        upper.includes('CURR') ||
        upper.includes('GRAV') ||
        upper.includes('SABZI') ||
        upper.includes('DAL') ||
        upper.includes('PANEER SPECIAL')
      ) {
        return 'MAIN_COURSE';
      }
      if (
        upper.includes('NAAN') ||
        upper.includes('ROTI') ||
        upper.includes('BREAD') ||
        upper.includes('PARATHA') ||
        upper.includes('KULCHA')
      ) {
        return 'BREADS';
      }
      if (
        upper.includes('TANDOOR') ||
        upper.includes('KEBAB') ||
        upper.includes('TIKKA') ||
        upper.includes('PLATTER')
      ) {
        return 'TANDOOR';
      }
      if (
        upper.includes('STARTER') ||
        upper.includes('QUICK BITE') ||
        upper.includes('APPETIZER') ||
        upper.includes('SNACK')
      ) {
        return 'STARTERS';
      }
      if (
        upper.includes('BIRYANI') ||
        upper.includes('RICE') ||
        upper.includes('PULAO') ||
        upper.includes('KHICHDI')
      ) {
        return 'BIRYANI_RICE';
      }
      if (
        upper.includes('BEVERAGE') ||
        upper.includes('DRINK') ||
        upper.includes('SHAKE') ||
        upper.includes('JUICE') ||
        upper.includes('TEA') ||
        upper.includes('COFFEE') ||
        upper.includes('LASSI') ||
        upper.includes('CHAAS')
      ) {
        return 'BEVERAGES';
      }
      if (
        upper.includes('DESSERT') ||
        upper.includes('SWEET') ||
        upper.includes('MITHAI') ||
        upper.includes('ICE CREAM') ||
        upper.includes('HALWA') ||
        upper.includes('KHEER')
      ) {
        return 'DESSERTS';
      }
      if (upper.includes('PIZZA') || upper.includes('PASTA') || upper.includes('ITALIAN')) {
        return 'PIZZA_PASTA';
      }
      if (
        upper.includes('BURGER') ||
        upper.includes('SANDWICH') ||
        upper.includes('WRAP') ||
        upper.includes('FRIES')
      ) {
        return 'BURGERS_SNACKS';
      }
      if (upper.includes('GUJARATI') || upper.includes('KATHIYAWADI') || upper.includes('THALI')) {
        return 'GUJARATI';
      }
      if (
        upper.includes('SOUTH INDIAN') ||
        upper.includes('DOSA') ||
        upper.includes('IDLI') ||
        upper.includes('VADA') ||
        upper.includes('UTTAPAM')
      ) {
        return 'SOUTH_INDIAN';
      }
      if (
        upper.includes('CHINESE') ||
        upper.includes('NOODLE') ||
        upper.includes('MOMO') ||
        upper.includes('MANCHURIAN') ||
        upper.includes('FRIED RICE')
      ) {
        return 'CHINESE';
      }
      if (
        upper.includes('CHAAT') ||
        upper.includes('PANI PURI') ||
        upper.includes('SEV PURI') ||
        upper.includes('BHEL') ||
        upper.includes('PAV BHAJI') ||
        upper.includes('SAMOSA')
      ) {
        return 'CHAAT';
      }
      if (upper.includes('SOUP') || upper.includes('SALAD')) {
        return 'SOUPS_SALADS';
      }
      return upper.replace(/[^A-Z0-9]/g, '') || 'GENERAL';
    };

    const groups = new Map<string, Category[]>();

    db.categories.forEach((cat) => {
      const key = getCanonicalKey(cat.name);
      const list = groups.get(key) || [];
      list.push(cat);
      groups.set(key, list);
    });

    groups.forEach((cats) => {
      if (cats.length > 1) {
        // Pick primary category (prefer original seed ids or lowest sortOrder)
        cats.sort((a, b) => {
          if (a.id.startsWith('cat-') && !a.id.includes('-1') && !b.id.startsWith('cat-')) return -1;
          if (b.id.startsWith('cat-') && !b.id.includes('-1') && !a.id.startsWith('cat-')) return 1;
          return a.sortOrder - b.sortOrder;
        });

        const primary = cats[0];
        const duplicates = cats.slice(1);

        duplicates.forEach((dup) => {
          // Reassign all menu items in this duplicate category to primary category
          db.menuItems.forEach((item) => {
            if (item.categoryId === dup.id) {
              item.categoryId = primary.id;
              reassignedItemsCount++;
            }
          });

          // Remove duplicate category from db.categories
          const idx = db.categories.findIndex((c) => c.id === dup.id);
          if (idx !== -1) {
            db.categories.splice(idx, 1);
            CategorySync.recordDeletion(dup.id);
            mergedCount++;
          }
        });
      }
    });

    if (mergedCount > 0) {
      db.notify();
    }

    return { mergedCount, reassignedItemsCount };
  }

  public static getAllMenuItems(): MenuItem[] {
    return db.menuItems.filter(item => !item.archivedAt).map((item) => ({
      ...item,
      imageUrl: menuDishImage(item.imageUrl, item.name),
      modifierGroups: (item.modifierGroupIds || [])
        .map((gId) => db.modifierGroups.find((g) => g.id === gId))
        .filter(Boolean) as ModifierGroup[]
    }));
  }

  public static getMenuItemById(id: string): MenuItem | undefined {
    const item = db.menuItems.find((i) => i.id === id);
    if (!item) return undefined;
    return {
      ...item,
      imageUrl: menuDishImage(item.imageUrl, item.name),
      modifierGroups: (item.modifierGroupIds || [])
        .map((gId) => db.modifierGroups.find((g) => g.id === gId))
        .filter(Boolean) as ModifierGroup[]
    };
  }

  public static createMenuItem(itemData: Partial<MenuItem>): MenuItem {
    // A dish that is already on the menu is never added a second time; the existing one is returned.
    const already = this.findDuplicateDish(itemData.name || 'New Dish', { sku: itemData.sku, categoryId: itemData.categoryId });
    if (already) return already;
    const newItem: MenuItem = {
      id: itemData.id || generateUUID(),
      categoryId: itemData.categoryId || db.categories[0]?.id || '',
      sku: itemData.sku || `SKU-${Math.floor(100 + Math.random() * 900)}`,
      name: itemData.name || 'New Dish',
      description: itemData.description || '',
      translations: itemData.translations,
      price: itemData.price ?? 100,
      imageUrl: itemData.imageUrl,
      dietaryType: itemData.dietaryType || 'VEG',
      spiceLevel: itemData.spiceLevel || 'NONE',
      isPopular: !!itemData.isPopular,
      isNew: !!itemData.isNew,
      isFeatured: !!itemData.isFeatured,
      isAvailable: itemData.isAvailable ?? true,
      prepTimeMinutes: itemData.prepTimeMinutes || 15,
      allergens: itemData.allergens || [],
      modifierGroupIds: itemData.modifierGroupIds || [],
      // The restaurant chooses the tax on a dish. When it has exactly one active tax group that is the obvious choice; with several
      // (or none) nothing is guessed and the dish carries no tax group until one is picked.
      taxGroupId: itemData.taxGroupId ?? (db.taxGroups.filter((t) => t.isActive).length === 1 ? db.taxGroups.find((t) => t.isActive)!.id : undefined),
      ...(itemData.isQrOrderingEnabled !== undefined ? { isQrOrderingEnabled: itemData.isQrOrderingEnabled } : {}),
      ...(itemData.salesChannels ? { salesChannels: itemData.salesChannels } : {}),
      ...(itemData.branchIds ? { branchIds: itemData.branchIds } : {}),
      ...(itemData.minQuantity !== undefined ? { minQuantity: itemData.minQuantity } : {}),
      ...(itemData.maxQuantity !== undefined ? { maxQuantity: itemData.maxQuantity } : {}),
      ...(itemData.allowInstructions !== undefined ? { allowInstructions: itemData.allowInstructions } : {}),
      sortOrder: itemData.sortOrder ?? db.menuItems.length + 1,
      kitchenStation: itemData.kitchenStation || 'Main Kitchen',
      subcategory: itemData.subcategory, tags: itemData.tags, updatedAt: new Date().toISOString()
    };
    db.menuItems.push(newItem);
    db.notify();
    return newItem;
  }

  public static updateMenuItem(id: string, updates: Partial<MenuItem>): MenuItem | null {
    const idx = db.menuItems.findIndex((i) => i.id === id);
    if (idx === -1) return null;
    db.menuItems[idx] = { ...db.menuItems[idx], ...updates, updatedAt: new Date().toISOString() };
    const linkedCombo = db.combos.find(combo => `combo-${combo.id}` === id);
    if (linkedCombo) {
      const item = db.menuItems[idx];
      Object.assign(linkedCombo, { name: item.name, description: item.description, basePrice: item.price, imageUrl: item.imageUrl, translations: item.translations, isAvailable: item.isAvailable, featured: item.isFeatured, savingsAmount: Math.max(0, Math.round((linkedCombo.originalPrice - item.price) * 100) / 100), updatedAt: new Date().toISOString() });
    }
    db.notify();
    return db.menuItems[idx];
  }

  /** Dish names compare without case, spaces or punctuation, so "Paneer Tikka Angara" and "paneer-tikka  angara!" are one dish. */
  public static normalizeDishName(name: string): string {
    return normalizeMenuText(name);
  }

  /** The dish already on the menu with this name (or, when given, the same SKU in the same category), if any. */
  public static findDuplicateDish(name: string, opts: { excludeId?: string; sku?: string; categoryId?: string } = {}): MenuItem | undefined {
    const norm = this.normalizeDishName(name);
    return db.menuItems.find(
      (i) =>
        !i.archivedAt && i.id !== opts.excludeId &&
        ((norm !== '' && this.normalizeDishName(i.name) === norm && (!opts.categoryId || i.categoryId === opts.categoryId)) || (!!opts.sku && !!i.sku && i.sku === opts.sku && i.categoryId === opts.categoryId))
    );
  }

  /**
   * Removes dishes that are the same dish twice (same name once case and punctuation are ignored, or the same SKU in one category).
   * Of each group the best copy stays: the one with a photo, then the one that is available, then the oldest. Combos that pointed
   * at a removed copy are re-pointed at the one that stays, and every removal is recorded so other devices drop it too.
   */
  public static removeDuplicateDishes(): { removed: number; kept: number } {
    // Legacy callers must opt in; opening a page never runs destructive cleanup.
    const report = scanMenuDuplicates();
    const groups = report.groups.filter(g => g.confirmed).map(g => g.id);
    const result = archiveConfirmedDuplicates(report, groups);
    return { removed: result.archived, kept: db.menuItems.filter(i => !i.archivedAt).length };
  }

  public static deleteMenuItem(id: string): boolean {
    const item = db.menuItems.find(i => i.id === id);
    if (!item || item.archivedAt) return false;
    item.archivedAt = new Date().toISOString(); item.archiveReason = 'Archived by restaurant admin'; item.isAvailable = false; item.updatedAt = item.archivedAt;
    const combo = db.combos.find(c => `combo-${c.id}` === id); if (combo) combo.isAvailable = false;
    for (const related of db.combos) if ([...related.mainItemIds, ...related.sideItemIds, ...related.drinkItemIds, ...related.dessertItemIds].includes(id)) {
      related.isAvailable = false; related.updatedAt = item.archivedAt;
      const bundle = db.menuItems.find(i => i.id === `combo-${related.id}`); if (bundle) { bundle.isAvailable = false; bundle.updatedAt = item.archivedAt; }
    }
    db.notify(); return true;
  }

  public static toggleItemAvailability(
    id: string,
    isAvailable?: boolean,
    reason?: string,
    username?: string
  ): MenuItem | null {
    const item = db.menuItems.find((i) => i.id === id);
    if (!item) return null;
    item.isAvailable = isAvailable !== undefined ? isAvailable : !item.isAvailable;
    item.soldOutReason = !item.isAvailable ? reason || 'Out of stock' : undefined;

    AuditRepository.log({
      action: 'ITEM_AVAILABILITY_CHANGED',
      category: 'MENU',
      details: `Dish "${item.name}" (SKU: ${item.sku}) marked as ${item.isAvailable ? 'AVAILABLE' : 'UNAVAILABLE'}${reason ? ` (Reason: ${reason})` : ''}`,
      username: username || 'Cashier'
    });

    db.notify();
    return item;
  }

  public static bulkToggleAvailability(
    ids: string[],
    isAvailable: boolean,
    reason?: string,
    username?: string
  ): number {
    let count = 0;
    ids.forEach((id) => {
      const item = db.menuItems.find((i) => i.id === id);
      if (item) {
        item.isAvailable = isAvailable;
        item.soldOutReason = !isAvailable ? reason || 'Bulk out of stock' : undefined;
        count++;
      }
    });

    if (count > 0) {
      AuditRepository.log({
        action: 'ITEM_AVAILABILITY_CHANGED',
        category: 'MENU',
        details: `Bulk updated ${count} dishes to ${isAvailable ? 'AVAILABLE' : 'UNAVAILABLE'}${reason ? ` (Reason: ${reason})` : ''}`,
        username: username || 'Cashier'
      });
      db.notify();
    }
    return count;
  }

  public static getAllModifierGroups(): ModifierGroup[] {
    return db.modifierGroups;
  }
}

/**
 * An order that is still open and has not been paid: sent to the kitchen, bill requested, or a self-order
 * kiosk guest who chose "pay at the counter". It is not a sale and not collected money yet (BUG-151/161), so
 * sales, order counts and payment totals leave it out until the payment is settled.
 */
export function isUnpaidOpenOrder(o: Pick<Order, 'orderStatus' | 'paymentStatus'>): boolean {
  if (o.orderStatus === 'CANCELLED' || o.orderStatus === 'REFUNDED') return false;
  return o.paymentStatus !== 'SUCCESS' && o.paymentStatus !== 'REFUNDED';
}

/**
 * Sends an order to the local relay service on this network (port 5178), if this browser has been let in. The
 * relay needs a one-time pairing that no screen performs yet, so every call was refused with 401 and each order
 * action added another rejection to the log (BUG-156). Once it has refused this browser, calls stop until the
 * connection is re-established; the cloud sync is what carries orders between devices.
 */
function postToLocalService(path: string, method: 'POST' | 'PATCH', body: unknown): void {
  const frozen = structuredClone(body);
  db.afterTransaction(() => {
    // Creating and settling inside one durable command queues both deliveries.
    // Send the final acknowledged order for each, so a slower creation request
    // cannot overwrite the paid state with its earlier pending snapshot.
    const id = (frozen as { id?: string } | null)?.id;
    const current = path === '/api/orders' && id ? db.orders.find(order => order.id === id) : undefined;
    dispatchToLocalService(path, method, current ? structuredClone(current) : frozen);
  });
}

function dispatchToLocalService(path: string, method: 'POST' | 'PATCH', body: unknown): void {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return;
  if (db.isLocalCoreUnauthorized()) return;
  // The relay replicates already-priced app orders. Its legacy create endpoint
  // recalculates totals and must not replace amounts validated by the cloud.
  const snapshot = method === 'POST' && path === '/api/orders';
  db.localCoreFetch(snapshot ? '/api/sync' : path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(snapshot ? { orders: [body] } : body)
  })
    .then((res) => {
      if (res.status === 401) db.markLocalCoreUnauthorized();
    })
    .catch(() => {});
}

export class OrderRepository {
  public static getAllOrders(): Order[] {
    return [...db.orders].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  public static getOrderById(id: string): Order | undefined {
    return db.orders.find((o) => o.id === id);
  }

  public static getOrderByToken(token: string): Order | undefined {
    return db.orders.find((o) => o.tokenNumber === token);
  }

  /**
   * The next token for a business day: 101, 102 ... A device that numbers on its own passes a prefix
   * ('K' for the self-order kiosk gives K-101), so its tokens can never equal another device's (BUG-160): the
   * kiosk and the counter each used to hand out #101 on the same day, and neither knew about the other.
   *
   * An admin-triggered reset (TokenSequenceRepository.reset) makes orders placed before the reset
   * invisible to this scan for that one prefix, so the sequence can restart at 101 without deleting
   * any order history — see that class's own doc comment for the tradeoff this implies.
   */
  public static nextTokenNumber(prefix: string = '', businessDayId?: string): string {
    const dayId = businessDayId || BusinessDayRepository.getActiveBusinessDay().id;
    const tag = prefix ? `${prefix}-` : '';
    const resetAt = db.tokenSequenceResets[prefix];
    const resetAtMs = resetAt ? Date.parse(resetAt) : null;
    let beforeReset = new Set<string>();
    try {
      const marker = JSON.parse(KeyValueStore.get(`token-reset-boundary:${prefix}`) || 'null');
      if (marker?.at === resetAt && Array.isArray(marker.orderIds)) beforeReset = new Set(marker.orderIds);
    } catch { /* legacy timestamp boundary */ }
    let highest = 100;
    for (const o of db.orders) {
      if (o.businessDayId !== dayId) continue;
      if (beforeReset.has(o.id)) continue;
      // <=, not <: this is only reached when the precise boundary marker above is unavailable
      // (no durable KeyValueStore backend attached, as in a plain unit-test environment), and
      // millisecond-resolution timestamps cannot tell an order and a reset in the same
      // millisecond apart -- on a fast enough machine both land on the same tick, so treating
      // them as strictly "not before" the reset would wrongly keep counting pre-reset orders.
      if (resetAtMs !== null && new Date(o.createdAt).getTime() <= resetAtMs) continue;
      const t = String(o.tokenNumber ?? '');
      if (!t.startsWith(tag)) continue;
      const rest = t.slice(tag.length);
      if (!/^\d+$/.test(rest)) continue;
      highest = Math.max(highest, parseInt(rest, 10));
    }
    return `${tag}${highest + 1}`;
  }

  /**
   * The guest gave their number after the bill was already settled (Instant Bill has no customer step).
   * A bill that already names a customer is left alone, so points and credit never move between people.
   */
  public static attachCustomerToBill(id: string, phone: string, name?: string): Order | null {
    return db.transaction(() => {
      const order = db.orders.find((o) => o.id === id);
      if (!order || order.customerPhone) return null;
      const account = CustomerRepository.getOrCreateAccount(phone, name);
      const updated = this.updateOrder(id, { customerPhone: account.phone, customerName: account.name });
      if (!updated) return null;
      if (!updated.serverQrLoyalty && updated.paymentStatus === 'SUCCESS' && updated.loyaltyPointsEarned === undefined) {
        updated.loyaltyPointsEarned = CustomerRepository.earnPointsForOrder(account.phone, updated.totalAmount, updated.id);
        db.notify();
      }
      postToLocalService(`/api/orders`, 'POST', updated);
      return updated;
    });
  }

  public static updateOrder(id: string, updates: Partial<Order>): Order | null {
    const idx = db.orders.findIndex((o) => o.id === id);
    if (idx === -1) return null;
    const previous = db.orders[idx];
    db.orders[idx] = { ...previous, ...updates, updatedAt: new Date().toISOString(), syncStatus: 'SAVED_LOCALLY', isSynced: false };
    if (previous.orderStatus === 'DRAFT' && db.orders[idx].orderStatus !== 'DRAFT') {
      InventoryRepository.reconcileOrder(db.orders[idx]);
      const table = db.tables.find(t => t.id === db.orders[idx].tableId);
      if (table && db.orders[idx].orderStatus === 'CONFIRMED') { table.status = 'OCCUPIED'; table.currentOrderId = id; }
    }
    db.notify();
    return db.orders[idx];
  }

  /**
   * The guest picked how they will pay on the payment screen (BUG-134). The self-order kiosk creates the order
   * before that screen is shown, with the default method, so the choice has to be written onto the order or
   * a cash-at-counter order is recorded (and printed) as paid by UPI. A cash choice leaves the payment PENDING:
   * nothing has been collected until the cashier takes the money.
   */
  public static choosePaymentMethod(id: string, method: PaymentMethod): Order | null {
    const order = db.orders.find((o) => o.id === id);
    if (!order) return null;
    const settled = order.paymentStatus === 'SUCCESS';
    if (settled || order.paymentMethod === method) return order;
    return OrderRepository.updateOrder(id, {
      paymentMethod: method,
      paymentStatus: 'PENDING',
      updatedAt: new Date().toISOString(),
      syncStatus: 'SAVED_LOCALLY'
    });
  }

  /**
   * Data-integrity fix: `subtotal` must equal the sum of what the order's own
   * items actually cost (unit price × quantity) — discounts are tracked
   * separately in `discountAmount`/`totalAmount` and never shrink `subtotal`
   * itself (see packages/business/src/pricing.ts's calculateCart, the shared
   * trusted calculator every UI already uses). A `subtotal` far below that sum
   * is either a caller bug or a fabricated total from a caller bypassing the
   * UI's own cart computation — this doesn't replicate every app's full
   * tax/discount/round-off pipeline (each already has its own tested one),
   * it only rejects the one thing no legitimate order can ever produce.
   */
  private static validateOrderSubtotal(orderData: Partial<Order>): number {
    const items = orderData.items || [];
    const expectedSubtotal = items.reduce((sum, it) => {
      const lineTotal = typeof it.totalPrice === 'number' ? it.totalPrice : (it.unitPrice || 0) * (it.quantity || 0);
      const menuItem = db.menuItems.find(m => m.id === it.menuItemId);
      const group = db.taxGroups.find(g => g.id === menuItem?.taxGroupId && g.isActive);
      const inclusive = it.snapshot?.taxInclusive ?? (typeof orderData.subtotal === 'number' && (orderData.taxAmount ?? 0) > 0 && group?.isInclusive);
      const rate = it.snapshot?.taxRateBp ?? Math.round(((group?.cgstPercent ?? 0) + (group?.sgstPercent ?? 0)) * 100);
      const embedded = inclusive ? it.snapshot?.lineTax !== undefined ? it.snapshot.lineTax / 100 : Math.round(lineTotal * 100 * rate / (10000 + rate)) / 100 : 0;
      return sum + lineTotal - embedded;
    }, 0);

    if (items.length === 0) {
      return orderData.subtotal || 0;
    }

    const TOLERANCE = 1; // paise/rupee rounding slack across independently-rounded line items
    if (typeof orderData.subtotal === 'number' && orderData.subtotal < expectedSubtotal - TOLERANCE) {
      throw new Error(
        `Order subtotal (₹${orderData.subtotal}) is lower than the actual cost of its items (₹${expectedSubtotal}) — rejected.`
      );
    }

    return typeof orderData.subtotal === 'number' ? orderData.subtotal : expectedSubtotal;
  }

  /** Atomic: if anything inside fails, no half-created order (or its side effects) is left behind. */
  public static createOrder(orderData: Partial<Order>): Order {
    return db.transaction(() => this.createOrderInner(orderData));
  }

  private static createOrderInner(orderData: Partial<Order>): Order {
    // An order created already-paid by UPI is a UPI payment being recorded: same rule as settleOrder.
    if ((orderData.paymentStatus ?? 'PENDING') === 'SUCCESS') PaymentPolicy.assertAllowed(orderData.paymentMethod ?? '');
    // Idempotency fix: a key was generated and stored on every order, but never
    // looked up before insert — a retried/duplicated submit (network retry, a
    // double-tapped "place order" button re-firing the same request) created a
    // second order with a fresh id, not a no-op. Now genuinely deduplicated.
    if (orderData.idempotencyKey) {
      const existing = db.orders.find((o) => o.idempotencyKey === orderData.idempotencyKey);
      if (existing) return existing;
    }

    const validatedSubtotal = this.validateOrderSubtotal(orderData);
    const businessDayId = orderData.businessDayId || BusinessDayRepository.getActiveBusinessDay().id;

    // Reset daily token counter per business day
    const tokenNumber = orderData.tokenNumber || OrderRepository.nextTokenNumber('', businessDayId);
    // Hard uniqueness guarantee, not just a low-probability random draw.
    let orderNumber = orderData.orderNumber;
    if (!orderNumber) {
      // An activated device numbers from server-leased blocks (collision-free across offline terminals).
      orderNumber = NumberAllocator.next('ORDER') ?? undefined;
    }
    if (!orderNumber) {
      do {
        orderNumber = NumberAllocator.nextLocal('ORDER');
      } while (db.orders.some((o) => o.orderNumber === orderNumber));
    }

    const nowIso = new Date().toISOString();
    const resolvedSourceType = orderData.source_type || 'KIOSK';

    const resolvedKioskId: string =
      orderData.kioskId ||
      (resolvedSourceType === 'POS'
        ? getTerminalId('POS')
        : resolvedSourceType === 'CAPTAIN'
        ? getTerminalId('CAPTAIN')
        : getTerminalId('KIOSK_USER'));

    const creatorActor =
      resolvedSourceType === 'CAPTAIN'
        ? 'Captain App'
        : resolvedSourceType === 'POS'
        ? `POS Terminal (${resolvedKioskId})`
        : (resolvedKioskId || 'Self-Order Kiosk');

    const newOrder: Order = {
      id: orderData.id || `ord-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      orderNumber,
      tokenNumber,
      businessDayId,
      shiftId: orderData.shiftId ?? (resolvedSourceType === 'POS' ? ShiftRepository.getActiveShift(resolvedKioskId)?.id : undefined),
      restaurantId: orderData.restaurantId || db.restaurant.id,
      outletId: orderData.outletId || db.outlet.id,
      kioskId: resolvedKioskId,
      sessionId: orderData.sessionId || generateUUID(),
      idempotencyKey: orderData.idempotencyKey || generateUUID(),
      orderType: orderData.orderType || 'DINE_IN',
      tableId: orderData.tableId,
      tableNumber: orderData.tableNumber,
      cashierName: orderData.cashierName,
      captainName: orderData.captainName,
      guestCount: orderData.guestCount,
      customerPhone: orderData.customerPhone,
      customerName: orderData.customerName,
      loyaltyRedemption: orderData.loyaltyRedemption,
      // security-audit HIGH kiosk-loyalty-02: this hand-picked field list was silently dropping
      // loyaltyPointsRedeemed from orderData -- settleOrder()'s deduction never had anything to
      // read, so a kiosk redemption request never actually cost the guest any points.
      loyaltyPointsRedeemed: orderData.loyaltyPointsRedeemed,
      items: orderData.items || [],
      subtotal: validatedSubtotal,
      discountAmount: orderData.discountAmount || 0,
      discountType: orderData.discountType,
      discountValue: orderData.discountValue,
      discountScope: orderData.discountScope,
      discountReason: orderData.discountReason,
      discountCode: orderData.discountCode,
      discountAppliedBy: orderData.discountAppliedBy,
      discountAppliedAt: orderData.discountAppliedAt,
      discountApprovalStatus: orderData.discountApprovalStatus,
      couponCode: orderData.couponCode,
      cgstAmount: orderData.cgstAmount || 0,
      sgstAmount: orderData.sgstAmount || 0,
      taxAmount: orderData.taxAmount || 0,
      serviceChargeAmount: orderData.serviceChargeAmount || 0,
      tipAmount: orderData.tipAmount || 0,
      roundOffAmount: orderData.roundOffAmount || 0,
      totalAmount: orderData.totalAmount || 0,
      paymentMethod: orderData.paymentMethod || 'UPI_QR',
      paymentStatus: orderData.paymentStatus || 'PENDING',
      paymentTransactionId: orderData.paymentTransactionId,
      paymentSplits: orderData.paymentSplits,
      paymentConfirmation: orderData.paymentConfirmation,
      orderStatus: orderData.orderStatus || 'CONFIRMED',
      estimatedWaitMinutes: orderData.estimatedWaitMinutes || 15,
      pickupCounter: orderData.pickupCounter || 'Counter 1',
      source_type: resolvedSourceType,
      acknowledgementStage:
        orderData.acknowledgementStage ||
        ((orderData.syncStatus || 'SAVED_LOCALLY') === 'SAVED_LOCALLY' ? 'ORDER_CREATED_LOCALLY' : 'ORDER_SENT_TO_KDS'),
      timeline: orderData.timeline || [
        {
          status: 'NEW',
          title: `Order Created by ${creatorActor}`,
          timestamp: nowIso,
          actor: creatorActor
        },
        {
          status: orderData.paymentStatus === 'SUCCESS' ? 'CONFIRMED' : 'PENDING',
          title: orderData.paymentStatus === 'SUCCESS' ? `Payment Confirmed (${orderData.paymentMethod || 'UPI_QR'})` : 'Awaiting payment or cash acceptance',
          timestamp: nowIso
        }
      ],
      // A locally created order has, by definition, not reached the cloud yet.
      // It used to default to 'SYNCED', which made the outbox (it only pushes
      // SAVED_LOCALLY / FAILED orders) skip every order paid directly from POS.
      // Callers that mirror an already-synced order pass 'SYNCED' explicitly.
      syncStatus: orderData.syncStatus || 'SAVED_LOCALLY',
      isSynced: orderData.isSynced ?? (orderData.syncStatus === 'SYNCED'),
      createdAt: nowIso,
      updatedAt: nowIso
    };

    if (newOrder.paymentStatus === 'SUCCESS' && newOrder.loyaltyRedemption) CustomerRepository.commitOrderRedemption(newOrder);
    const orderCountBeforeThisOrder = db.orders.length;
    db.orders.unshift(newOrder);
    const crossedThreshold = crossedOrderHistoryThreshold(orderCountBeforeThisOrder, db.orders.length);
    if (crossedThreshold) {
      console.warn(`[JAMANVAAR] Local order history has reached ${crossedThreshold.toLocaleString()} orders. Reports scan this in-memory list on every view (see docs/reports/robustness-scalability-audit-2026-10-11/REPORT.md) — plan a retention/archival strategy before this grows much further.`);
    }
    BusinessDayRepository.recalculateMetrics(businessDayId);

    // If dine in, update table occupancy
    if (newOrder.tableId && newOrder.orderStatus !== 'DRAFT') {
      const tbl = db.tables.find((t) => t.id === newOrder.tableId || t.tableNumber === newOrder.tableNumber);
      if (tbl) {
        tbl.status = 'OCCUPIED';
        tbl.currentOrderId = newOrder.id;
      }
    }

    // Auto-deduct stock via recipes (idempotent per order line - see reconcileOrder)
    InventoryRepository.reconcileOrder(newOrder);

    // Update active shift stats if payment is already successful (e.g. Counter instant bill / kiosk order)
    if (newOrder.paymentStatus === 'SUCCESS') {
      if (newOrder.customerPhone) {
        CustomerRepository.getOrCreateAccount(newOrder.customerPhone, newOrder.customerName);
        newOrder.loyaltyPointsEarned = CustomerRepository.earnPointsForOrder(newOrder.customerPhone, newOrder.totalAmount, newOrder.id);
      }
      // getActiveShift() derives the shift totals from the orders themselves, so
      // refreshing it is enough. Adding the amounts again here double-counted
      // every settlement until the next read.
      ShiftRepository.getActiveShift();
    }

    db.notify();

    postToLocalService(`/api/orders`, 'POST', newOrder);

    return newOrder;
  }

  public static updateOrderStatus(id: string, status: OrderStatus, actor: string = 'Admin'): Order | null {
    return db.transaction(() => this.applyOrderStatus(id, status, actor));
  }

  private static applyOrderStatus(id: string, status: OrderStatus, actor: string): Order | null {
    const order = db.orders.find((o) => o.id === id);
    if (!order) return null;
    const prevStatus = order.orderStatus;
    order.orderStatus = status;
    if (status === 'CANCELLED' && prevStatus !== 'CANCELLED') InventoryRepository.restoreForOrder(order, 'Order cancelled');
    order.updatedAt = new Date().toISOString();
    // A locally-made status change (POS/Restaurant Admin advancing an order)
    // needs to reach the cloud mirror again — without this, only the order's
    // initial creation would ever get pushed and every status change after
    // that would be invisible to other devices relying on the sync bridge's
    // catch-up pull. (This was mistakenly added only to QrOrderingRepository's
    // separate updateOrderStatus below, not here, in an earlier pass.)
    order.syncStatus = 'SAVED_LOCALLY';

    if (!order.timeline) order.timeline = [];
    order.timeline.push({
      status,
      title: status === 'CONFIRMED' ? 'Order Acknowledged by Admin' : `Status advanced to ${status}`,
      timestamp: order.updatedAt,
      actor
    });

    if (status === 'COMPLETED' || status === 'COLLECTED' || status === 'CANCELLED') {
      if (order.tableId) {
        const tbl = db.tables.find((t) => t.id === order.tableId);
        if (tbl && tbl.currentOrderId === id) {
          tbl.status = 'AVAILABLE';
          tbl.currentOrderId = undefined;
        }
      }
    }

    db.notify();

    postToLocalService(`/api/orders/${id}/status`, 'PATCH', { status, actor });

    return order;
  }

  public static settleOrder(
    id: string,
    paymentMethod: PaymentMethod,
    tenderedAmount?: number,
    transactionId?: string,
    actor: string = 'Cashier',
    splits?: PaymentSplit[]
  ): Order | null {
    return db.transaction(() => this.applySettlement(id, paymentMethod, tenderedAmount, transactionId, actor, splits));
  }

  private static applySettlement(id: string, paymentMethod: PaymentMethod, tenderedAmount: number | undefined, transactionId: string | undefined, actor: string, splits?: PaymentSplit[]): Order | null {
    const order = db.orders.find((o) => o.id === id);
    if (!order) return null;
    if (order.orderStatus === 'REFUNDED' || order.orderStatus === 'CANCELLED' || order.paymentStatus === 'REFUNDED' || order.paymentStatus === 'CANCELLED') throw new Error('A cancelled or refunded bill cannot be settled again');

    // Settling is idempotent: the same payment again changes nothing; a different one is refused.
    if (order.paymentStatus === 'SUCCESS') {
      if (transactionId && order.paymentTransactionId && transactionId !== order.paymentTransactionId) {
        throw new Error(`ORDER_ALREADY_PAID: this order was already paid (${order.paymentTransactionId})`);
      }
      return order;
    }
    // No screen and no sync path may record a UPI payment as taken while the internet is unverified.
    PaymentPolicy.assertAllowed(paymentMethod);

    const outstanding = order.paymentAllocationSummary?.outstandingPaise === undefined ? order.totalAmount : order.paymentAllocationSummary.outstandingPaise / 100;
    if (splits && splits.length > 0 && !splitsMatchTotal(splits, outstanding)) {
      throw new Error(`Payment lines do not add up to the bill total (₹${order.totalAmount})`);
    }

    // A coupon used at the counter counts one use per paid bill, so its limit holds (the kiosk counts its own couponCode).
    const usedCoupon = !(order as { couponCode?: string }).couponCode && order.discountCode && order.discountAmount > 0 ? db.coupons.find((c) => c.code.toUpperCase() === order.discountCode!.toUpperCase()) : undefined;
    if (usedCoupon) CouponRepository.incrementUsage(usedCoupon.code);

    if (!order.serverQrLoyalty && order.loyaltyRedemption && !order.loyaltyPointsRedeemed) {
      CustomerRepository.commitOrderRedemption(order);
    }
    // Compatibility with older local kiosk drafts that carried a point request
    // without a catalog reward. Debit before earning, using the order ledger key.
    // Configured rewards were already debited by commitOrderRedemption above.
    if (!order.serverQrLoyalty && !order.loyaltyRedemption && order.loyaltyPointsRedeemed !== undefined && order.loyaltyPointsRedeemed !== 0) {
      const customer = CustomerRepository.getByPhone(order.customerPhone ?? '');
      const key = `redeem:${order.id}`;
      if (!customer?.loyaltyLedger?.[key]) {
        if (!customer || !Number.isSafeInteger(order.loyaltyPointsRedeemed) || order.loyaltyPointsRedeemed < 0 || customer.loyaltyPoints < order.loyaltyPointsRedeemed) throw new Error('Not enough loyalty points for this reward');
        CustomerRepository.recordLoyaltyEvent(customer, key, -order.loyaltyPointsRedeemed);
      }
    }
    const now = new Date().toISOString();
    const collectingShift = ShiftRepository.getActiveShift();
    if (collectingShift) order.shiftId = collectingShift.id;
    if (order.paymentAllocationSummary) order.counterSettlementAmountPaise = Math.round(outstanding * 100);
    order.paymentMethod = paymentMethod;
    if (splits && splits.length > 0) {
      const previouslyCollected = (order.paymentAllocationSummary?.collectedPaise ?? 0) / 100;
      const priorLines = previouslyCollected > 0 ? order.paymentSplits && splitsMatchTotal(order.paymentSplits,previouslyCollected)
        ? order.paymentSplits.map(line => ({...line}))
        : [{method:'OTHER' as const,amount:previouslyCollected}] : [];
      // A ledger balance without known tender lines is unattributed, never invented cash.
      order.paymentSplits = [...priorLines, ...splits.map((l) => ({ ...l }))];
    }
    order.paymentStatus = 'SUCCESS';
    order.orderStatus = 'COMPLETED';
    order.paymentTransactionId = transactionId || `TXN-${Date.now()}`;
    if (tenderedAmount !== undefined) {
      order.tenderedAmount = tenderedAmount;
      order.changeAmount = Math.max(0, Number((tenderedAmount - outstanding).toFixed(2)));
    }
    order.updatedAt = now;
    // The paid state must reach the cloud too, not just the KOT-time copy.
    order.syncStatus = 'SAVED_LOCALLY';
    order.isSynced = false;

    if (!order.timeline) order.timeline = [];
    order.timeline.push({
      status: 'PAID',
      title: `Settled via ${paymentMethod} (₹${order.totalAmount})`,
      timestamp: now,
      actor
    });

    // Release table if dine-in -- unless food for this bill is still due (see table_settlement.ts).
    if (order.tableId) {
      const tbl = db.tables.find((t) => t.id === order.tableId || t.tableNumber === order.tableNumber);
      if (tbl && tbl.currentOrderId === id) freeTableAfterPayment(tbl, order, db.kots);
    }

    // Update Shift stats if active shift exists
    // Shift totals are derived from the orders (see getActiveShift); refresh only.
    ShiftRepository.getActiveShift();

    // Automated loyalty earn — previously nothing credited points or
    // advanced totalSpend/totalVisits on an actual paid order; only a
    // manual addPoints() call existed, never wired to checkout.
    // The loyaltyPointsEarned check makes this safe on a re-settlement attempt of the same order
    // (settleOrder is itself idempotent above, but this block previously was not): without it, a
    // retried settle — the same real-world path a flaky sync or a double-tap can produce — credited
    // the account a second time for one purchase.
    if (!order.serverQrLoyalty && order.customerPhone && order.loyaltyPointsEarned === undefined) {
      CustomerRepository.getOrCreateAccount(order.customerPhone, order.customerName);
      order.loyaltyPointsEarned = CustomerRepository.earnPointsForOrder(order.customerPhone, order.totalAmount, order.id);
    }

    db.notify();

    postToLocalService(`/api/orders`, 'POST', order);

    return order;
  }

  public static voidOrder(id: string, reason: string, managerName: string): Order | null {
    return db.transaction(() => this.applyVoidOrder(id, reason, managerName));
  }

  private static applyVoidOrder(id: string, reason: string, managerName: string): Order | null {
    const order = db.orders.find((o) => o.id === id);
    if (!order) return null;
    // A paid order's revenue is already booked into shift/business-day
    // totals — cancelling its status here without reversing those would
    // silently corrupt cash-drawer reconciliation. refundOrder() below does
    // that reversal; void is only for a bill that was never actually paid.
    if (['SUCCESS', 'PARTIALLY_PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(order.paymentStatus) || (order.paymentAllocationSummary?.collectedPaise ?? 0) > 0) {
      throw new Error('This order has already been paid — use Refund instead of Void.');
    }
    if (order.orderStatus === 'CANCELLED' || order.orderStatus === 'REFUNDED') {
      throw new Error('This order has already been voided or refunded.');
    }

    if (!reason.trim() || !managerName.trim()) throw new Error('A cancellation reason and actor are required.');
    const now = new Date().toISOString();
    InventoryRepository.restoreForOrder(order, `Void: ${reason}`);
    order.orderStatus = 'CANCELLED';
    order.paymentStatus = 'CANCELLED';
    order.items.forEach(item => { item.kitchenStatus = 'CANCELLED'; });
    KOTRepository.reconcileWithOrders();
    order.updatedAt = now;
    order.syncStatus = 'SAVED_LOCALLY';

    if (!order.timeline) order.timeline = [];
    order.timeline.push({
      status: 'CANCELLED',
      title: `Order Voided by ${managerName}`,
      note: `Reason: ${reason}`,
      timestamp: now,
      actor: managerName
    });

    if (order.tableId) {
      const tbl = db.tables.find((t) => t.id === order.tableId);
      if (tbl && tbl.currentOrderId === id) {
        tbl.status = 'AVAILABLE';
        tbl.currentOrderId = undefined;
      }
    }

    db.notify();

    postToLocalService(`/api/orders`, 'POST', order);

    AuditRepository.log({
      action: 'ORDER_VOID',
      category: 'ORDER',
      details: `Order #${order.orderNumber} voided by ${managerName}. Reason: ${reason}`,
      username: managerName
    });

    db.notify();
    return order;
  }

  public static refundOrder(id: string, refundAmount: number, reason: string, managerName: string, options?: { idempotencyKey: string; payingShiftId: string; method: 'CASH' | 'UPI_TO_CUSTOMER' }): Order | null {
    return db.transaction(() => this.applyRefundOrder(id, refundAmount, reason, managerName, options));
  }

  private static applyRefundOrder(id: string, refundAmount: number, reason: string, managerName: string, options?: { idempotencyKey: string; payingShiftId: string; method: 'CASH' | 'UPI_TO_CUSTOMER' }): Order | null {
    const order = db.orders.find((o) => o.id === id);
    if (!order) return null;
    const previous = options ? order.refundEvents?.find(event => event.idempotencyKey === options.idempotencyKey) : undefined;
    if (previous) {
      if (previous.amountPaise !== Math.round(refundAmount * 100) || previous.method !== options?.method || previous.payingShiftId !== options?.payingShiftId) throw new Error('Refund retry does not match the original return.');
      return order;
    }
    if (order.paymentStatus !== 'SUCCESS') {
      throw new Error('Only a paid order can be refunded.');
    }
    if (order.orderStatus === 'REFUNDED' || (!options && (order.refundAmount ?? 0) > 0)) {
      throw new Error('This order has already been refunded.');
    }
    if (!Number.isFinite(refundAmount) || Math.round(refundAmount * 100) / 100 !== refundAmount || refundAmount <= 0 || refundAmount > order.totalAmount - (order.refundAmount ?? 0)) {
      throw new Error(`Refund amount must be between ₹1 and the order total (₹${order.totalAmount}).`);
    }

    if (!reason.trim() || !managerName.trim()) throw new Error('A refund reason and actor are required.');
    const originalShift = order.shiftId ? db.shifts.find(s => s.id === order.shiftId) : undefined;
    if (originalShift && originalShift.status !== 'OPEN' && !options) throw new Error('The collecting register is already closed. Record this return in the payment ledger with a new cash-out reconciliation.');
    if (refundAmount < order.totalAmount && Object.values(getOrderTenders(order)).filter(n => n > 0).length > 1) throw new Error('Use the payment ledger for a partial mixed-tender refund so its return method is recorded.');
    const payingShift = options ? db.shifts.find(shift => shift.id === options.payingShiftId && shift.status === 'OPEN') : originalShift;
    if (options && payingShift && !ShiftRepository.getShiftOrders(payingShift, db.orders).length && payingShift.returnBaseSales === undefined) payingShift.returnBaseSales = payingShift.totalSales;
    if (options && (!options.idempotencyKey.trim() || !payingShift || !['CASH', 'UPI_TO_CUSTOMER'].includes(options.method))) throw new Error('Choose an open register and a valid return method.');
    if (options && options.method === 'CASH') {
      payingShift!.expectedCash = ShiftRepository.getShiftMetrics(payingShift).expectedCash;
      const movement = ShiftRepository.addCashMovement(payingShift!.id, 'CASH_OUT', refundAmount, `Return of ${order.orderNumber}: ${reason}`, managerName, managerName);
      if (!movement) throw new Error('The paying register does not have enough cash for this return.');
      movement.id = `refund-cash-${options.idempotencyKey}`;
    }
    const previousRefund = order.refundAmount ?? 0;
    const cumulativeRefund = Math.round((previousRefund + refundAmount) * 100) / 100;
    const now = new Date().toISOString();
    const isFullRefund = cumulativeRefund === order.totalAmount;
    // A full refund gives the stock back; a partial refund cannot say which items were returned, so it leaves stock alone.
    if (isFullRefund) InventoryRepository.restoreForOrder(order, `Refund: ${reason}`);
    if (isFullRefund) order.orderStatus = 'REFUNDED';
    order.refundAmount = cumulativeRefund;
    if (options) (order.refundEvents ??= []).push({ ...options, amountPaise: Math.round(refundAmount * 100), originalShiftId: originalShift?.id, businessDayId: payingShift?.businessDayId ?? BusinessDayRepository.getActiveBusinessDay().id, at: now, actor: managerName, reason });
    // A partial refund settles a lesser amount back to the guest but the
    // order itself was still genuinely paid — only a full refund reverses
    // paymentStatus itself, matching the same distinction createOrder's own
    // paymentStatus/orderStatus split already makes elsewhere.
    order.paymentStatus = isFullRefund ? 'REFUNDED' : order.paymentStatus;
    order.updatedAt = now;
    order.syncStatus = 'SAVED_LOCALLY';

    if (!order.timeline) order.timeline = [];
    order.timeline.push({
      status: 'REFUNDED',
      title: `Refund Processed ₹${refundAmount} by ${managerName}`,
      note: `Reason: ${reason}`,
      timestamp: now,
      actor: managerName
    });

    // Reverses the same shift counters createOrder/completePayment
    // incremented — without this, a processed refund leaves the cash
    // drawer's expected-vs-actual reconciliation silently wrong for the
    // rest of the shift.
    if (originalShift?.status === 'OPEN') {
      const metrics = ShiftRepository.getShiftMetrics(originalShift, db.orders);
      originalShift.totalSales = metrics.totalSales;
      originalShift.totalCashSales = metrics.totalCashSales;
      originalShift.totalUpiSales = metrics.totalUpiSales;
      originalShift.totalCardSales = metrics.totalCardSales;
      originalShift.expectedCash = metrics.expectedCash;
    }
    if (order.businessDayId && BusinessDayRepository.getBusinessDayById(order.businessDayId)?.status !== 'CLOSED') {
      BusinessDayRepository.recalculateMetrics(order.businessDayId);
    }

    if (order.customerPhone && (!order.loyaltyRefundApplied || options)) {
      const customer = CustomerRepository.getByPhone(order.customerPhone);
      // The guest's own ledger knows what this bill earned and used even when another counter took the payment.
      const earned = order.loyaltyPointsEarned ?? customer?.loyaltyLedger?.[`earn:${order.id}`]?.points;
      const redeemed = order.loyaltyPointsRedeemed || -(customer?.loyaltyLedger?.[`redeem:${order.id}`]?.points ?? 0);
      if (!order.serverQrLoyalty && customer && (earned !== undefined || redeemed)) {
        const reversed = Math.floor((earned ?? 0) * cumulativeRefund / order.totalAmount) - Math.floor((earned ?? 0) * previousRefund / order.totalAmount);
        CustomerRepository.recordLoyaltyEvent(customer, `refund:${order.id}${options ? `:${options.idempotencyKey}` : ''}`, -reversed + (isFullRefund ? redeemed : 0), -refundAmount, isFullRefund ? -1 : 0);
        order.loyaltyRefundApplied = true;
      }
    }

    AuditRepository.log({
      action: 'REFUND',
      category: 'PAYMENT',
      details: `Refund ₹${refundAmount} on order #${order.orderNumber} approved by ${managerName}. Reason: ${reason}`,
      username: managerName
    });

    db.notify();
    return order;
  }

  public static transferTable(orderId: string, toTableId: string, toTableNumber: string, reason?: string): Order | null {
    const order = db.orders.find((o) => o.id === orderId);
    if (!order) return null;

    const oldTableId = order.tableId;
    const oldTableNumber = order.tableNumber;

    // Free old table
    if (oldTableId) {
      const oldTbl = db.tables.find((t) => t.id === oldTableId || t.tableNumber === oldTableNumber);
      if (oldTbl && oldTbl.currentOrderId === orderId) {
        oldTbl.status = 'AVAILABLE';
        oldTbl.currentOrderId = undefined;
      }
    }

    // Occupy new table
    order.tableId = toTableId;
    order.tableNumber = toTableNumber;
    order.updatedAt = new Date().toISOString();

    const newTbl = db.tables.find((t) => t.id === toTableId || t.tableNumber === toTableNumber);
    if (newTbl) {
      newTbl.status = 'OCCUPIED';
      newTbl.currentOrderId = orderId;
    }

    if (!order.timeline) order.timeline = [];
    order.timeline.push({
      status: 'TABLE_TRANSFER',
      title: `Transferred from Table ${oldTableNumber || '?'} to Table ${toTableNumber}`,
      note: reason,
      timestamp: order.updatedAt
    });

    db.notify();
    return order;
  }

  public static mergeTables(sourceTableId: string, targetTableId: string): boolean {
    const sourceTable = db.tables.find((t) => t.id === sourceTableId);
    const targetTable = db.tables.find((t) => t.id === targetTableId);
    if (!sourceTable || !targetTable) return false;

    const sourceOrder = db.orders.find((o) => o.id === sourceTable.currentOrderId);
    const targetOrder = db.orders.find((o) => o.id === targetTable.currentOrderId);

    if (sourceOrder && targetOrder) {
      // Merge items from sourceOrder into targetOrder
      targetOrder.items.push(...sourceOrder.items);
      targetOrder.subtotal += sourceOrder.subtotal;
      targetOrder.taxAmount += sourceOrder.taxAmount;
      targetOrder.totalAmount += sourceOrder.totalAmount;
      targetOrder.updatedAt = new Date().toISOString();

      // Cancel source order
      sourceOrder.orderStatus = 'CANCELLED';
      sourceTable.status = 'OCCUPIED';
      sourceTable.currentOrderId = targetOrder.id;

      db.notify();
      return true;
    } else if (sourceOrder && !targetOrder) {
      targetTable.status = 'OCCUPIED';
      targetTable.currentOrderId = sourceOrder.id;
      sourceOrder.tableNumber = `${sourceTable.tableNumber}+${targetTable.tableNumber}`;
      db.notify();
      return true;
    }

    return false;
  }
}

/**
 * Lets an admin restart a device type's token sequence at 101 without deleting order history —
 * see OrderRepository.nextTokenNumber's own comment for how the reset is applied. Deliberately not
 * exposed as "delete today's orders": that would erase real sales data just to renumber tickets.
 *
 * Tradeoff an admin should know before using this: if orders were already placed today with this
 * prefix, a reset can hand out a token number that's already in use today (e.g. two different
 * orders both showing "K-101" on their kitchen tickets) — the UI surfaces this plainly rather than
 * silently allowing it.
 */
export class TokenSequenceRepository {
  public static getLastReset(prefix: string): string | null {
    return db.tokenSequenceResets[prefix] ?? null;
  }

  public static reset(prefix: string, actor: string = 'Kiosk Admin'): void {
    const at = new Date().toISOString();
    // A timestamp alone cannot distinguish an order and reset in the same millisecond.
    KeyValueStore.set(`token-reset-boundary:${prefix}`, JSON.stringify({ at, orderIds: db.orders.filter(o => String(o.tokenNumber ?? '').startsWith(prefix ? `${prefix}-` : '')).map(o => o.id) }));
    db.tokenSequenceResets = { ...db.tokenSequenceResets, [prefix]: at };
    AuditRepository.log({
      action: 'SETTINGS_UPDATE',
      category: 'BUSINESS',
      details: `Reset the token counter for "${prefix || 'default'}" — next order restarts at 101`,
      username: actor
    });
    db.notify();
  }
}

/**
 * Delivery rider roster + dispatch tracking — previously a DELIVERY order
 * had an orderType and nothing else: no address capture beyond whatever was
 * typed as a note, no rider roster, no way to know if an order was ever
 * actually handed to a rider or delivered.
 */
export class RiderRepository {
  public static getAllRiders(): DeliveryRider[] {
    return db.deliveryRiders;
  }

  public static getActiveRiders(): DeliveryRider[] {
    return db.deliveryRiders.filter((r) => r.isActive);
  }

  public static createRider(data: Omit<DeliveryRider, 'id' | 'createdAt'>): DeliveryRider {
    const rider: DeliveryRider = { id: `rider-${Date.now()}`, createdAt: new Date().toISOString(), ...data };
    db.deliveryRiders.push(rider);
    AuditRepository.log({ action: 'RIDER_CREATED', category: 'STAFF', details: `Added rider ${rider.name} (${rider.phone})`, username: 'Manager' });
    db.notify();
    return rider;
  }

  public static updateRider(id: string, updates: Partial<DeliveryRider>): DeliveryRider | null {
    const idx = db.deliveryRiders.findIndex((r) => r.id === id);
    if (idx === -1) return null;
    db.deliveryRiders[idx] = { ...db.deliveryRiders[idx], ...updates };
    db.notify();
    return db.deliveryRiders[idx];
  }

  public static deleteRider(id: string): boolean {
    const idx = db.deliveryRiders.findIndex((r) => r.id === id);
    if (idx === -1) return false;
    db.deliveryRiders.splice(idx, 1);
    db.notify();
    return true;
  }

  public static assignRider(orderId: string, riderId: string): Order | null {
    const order = db.orders.find((o) => o.id === orderId);
    const rider = db.deliveryRiders.find((r) => r.id === riderId);
    if (!order || !rider) return null;

    order.riderId = rider.id;
    order.riderName = rider.name;
    order.deliveryStatus = 'ASSIGNED';
    order.updatedAt = new Date().toISOString();

    AuditRepository.log({ action: 'DELIVERY_RIDER_ASSIGNED', category: 'ORDER', details: `Assigned ${rider.name} to order ${order.orderNumber}`, username: 'Manager' });
    db.notify();
    return order;
  }

  public static updateDeliveryStatus(orderId: string, status: DeliveryStatus): Order | null {
    const order = db.orders.find((o) => o.id === orderId);
    if (!order) return null;

    order.deliveryStatus = status;
    order.updatedAt = new Date().toISOString();
    if (status === 'OUT_FOR_DELIVERY' && !order.dispatchedAt) order.dispatchedAt = new Date().toISOString();
    if (status === 'DELIVERED') order.deliveredAt = new Date().toISOString();

    AuditRepository.log({ action: 'DELIVERY_STATUS_UPDATED', category: 'ORDER', details: `Order ${order.orderNumber} marked ${status}`, username: 'Manager' });
    db.notify();
    return order;
  }
}

export class TableRepository {
  public static getAllTables(): DiningTable[] {
    return db.tables;
  }

  public static getTableById(id: string): DiningTable | undefined {
    return db.tables.find((t) => t.id === id);
  }

  /** True when another table already has this number (BUG-120: the same number could be created twice). */
  public static isTableNumberTaken(tableNumber: string, exceptTableId?: string): boolean {
    const wanted = tableNumber.trim();
    return db.tables.some((t) => t.tableNumber === wanted && t.id !== exceptTableId);
  }

  /** The dining zones this restaurant's tables use, each once, in floor-plan order (BUG-116). */
  public static getZones(): string[] {
    const zones: string[] = [];
    for (const t of db.tables) {
      const zone = (t.zone || '').trim();
      if (zone && !zones.includes(zone)) zones.push(zone);
    }
    return zones;
  }

  public static createTable(tableData: Partial<DiningTable>): DiningTable {
    const newTable: DiningTable = {
      // Two devices (or two clicks in one millisecond) must never mint the same table id: it keys the table's QR code.
      id: tableData.id || `tbl-${Date.now().toString(36)}-${globalThis.crypto.getRandomValues(new Uint32Array(1))[0].toString(36)}`,
      outletId: tableData.outletId || db.outlet.id,
      tableNumber: tableData.tableNumber || `${db.tables.length + 1}`,
      capacity: tableData.capacity || 4,
      zone: tableData.zone || TableRepository.getZones()[0] || 'Main Hall',
      floor: tableData.floor || 1,
      status: tableData.status || 'AVAILABLE',
      isActive: tableData.isActive ?? true
    };
    db.tables.push(newTable);
    // From now on the owner manages this floor: an empty list means "no tables", never "missing data, use the demo tables".
    db.floorPlanStartedEmpty = true;
    AuditRepository.log({
      action: 'TABLE_CREATED',
      category: 'SETTINGS',
      details: `Created table T-${newTable.tableNumber} (${newTable.capacity} Pax, Zone: ${newTable.zone})`,
      username: 'Manager'
    });
    db.notify();
    return newTable;
  }

  public static updateTable(id: string, updates: Partial<DiningTable>): DiningTable | null {
    const idx = db.tables.findIndex((t) => t.id === id);
    if (idx === -1) return null;
    db.tables[idx] = { ...db.tables[idx], ...updates };
    AuditRepository.log({
      action: 'TABLE_UPDATED',
      category: 'SETTINGS',
      details: `Updated table T-${db.tables[idx].tableNumber}`,
      username: 'Manager'
    });
    db.notify();
    return db.tables[idx];
  }

  public static updateTableStatus(id: string, status: DiningTable['status']): DiningTable | null {
    const tbl = db.tables.find((t) => t.id === id);
    if (!tbl) return null;
    // A move the table cannot legally make (for example free -> billing, or anything out of BLOCKED but AVAILABLE) is refused.
    if (!canMoveTable(tbl.status, status)) return null;
    tbl.status = status;
    if (status === 'AVAILABLE') {
      const order = db.orders.find(o => o.id === tbl.currentOrderId);
      if (order) {
        order.tableReleasedAt = new Date().toISOString();
        order.updatedAt = order.tableReleasedAt;
        order.syncStatus = 'SAVED_LOCALLY';
        order.isSynced = false;
        order.timeline = [...(order.timeline ?? []), { status: 'TABLE_RELEASED', title: order.paymentStatus === 'SUCCESS' ? 'Table released' : 'Table released; bill remains outstanding', timestamp: order.tableReleasedAt }];
      }
      tbl.currentOrderId = undefined;
      tbl.currentGuests = undefined;
      tbl.openedById = undefined;
      tbl.openedByName = undefined;
    }
    db.notify();
    return tbl;
  }

  /**
   * Frees every table whose running order has already been completed or cancelled — typically
   * settled at the POS counter, so this device only learns of it through order sync. Without it a
   * waiter's table stayed "bill requested" for ever after the guest had paid (BUG-097). A table
   * whose order has not reached this device yet is left alone.
   */
  public static releaseSettledTables(): number {
    let released = 0;
    for (const table of db.tables) {
      // CLEANING with an order is a paid table waiting for staff to release it.
      if (!table.currentOrderId || table.status === 'CLEANING') continue;
      const order = db.orders.find((o) => o.id === table.currentOrderId);
      if (!order || (order.orderStatus !== 'COMPLETED' && order.orderStatus !== 'CANCELLED')) continue;
      freeTableAfterPayment(table, order, db.kots);
      released += 1;
    }
    if (released > 0) db.notify();
    return released;
  }

  /**
   * A guest can place a dine-in order without a captain ever seating them — scanning the table's QR
   * code, or choosing "Dine In" + a table on the self-order kiosk. Neither of those flows touches
   * `db.tables` itself (a QR order is created purely server-side with no local device to update it;
   * the kiosk's own checkout never did either), so without this, the table stayed "Available" on
   * every other screen — POS, Restaurant Admin, Captain — while a guest was actually sitting there
   * with an open order, and the next party or a captain seating a walk-in could be sent to the same
   * table. This associates any such order with the table's existing floor lifecycle instead.
   */
  public static reconcileQrTableOrders(): number {
    let changed = 0;
    const closed = new Set(['DRAFT', 'COMPLETED', 'COLLECTED', 'CANCELLED', 'REFUNDED', 'VOID', 'VOIDED']);
    const selfService = new Set(['QR_TABLE', 'KIOSK']);
    for (const table of db.tables) {
      if (table.status === 'BLOCKED' || table.isActive === false) continue;
      const current = db.orders.find(order => order.id === table.currentOrderId);
      if (current && !closed.has(current.orderStatus)) continue;
      const next = db.orders.filter(order => !order.tableReleasedAt && selfService.has(order.source_type ?? '') && order.orderType === 'DINE_IN' && order.tableId === table.id && !closed.has(order.orderStatus))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0];
      if (!next) continue;
      table.status = 'OCCUPIED';
      table.currentOrderId = next.id;
      changed++;
    }
    if (changed) db.notify();
    return changed;
  }

  public static deleteTable(id: string): boolean {
    const idx = db.tables.findIndex((t) => t.id === id);
    if (idx === -1) return false;
    const num = db.tables[idx].tableNumber;
    const deletedId = db.tables[idx].id;
    db.tables.splice(idx, 1);
    TableSync.recordDeletion(deletedId);
    db.floorPlanStartedEmpty = true; // deleting the last table leaves an empty floor, not a reason to bring the demo tables back
    AuditRepository.log({
      action: 'TABLE_DELETED',
      category: 'SETTINGS',
      details: `Deleted table T-${num}`,
      username: 'Manager'
    });
    db.notify();
    return true;
  }
}

export class CouponRepository {
  public static getAllCoupons(): Coupon[] {
    return db.coupons.filter((c) => c.isActive);
  }

  /**
   * B2-064: previously returned any active coupon regardless of `usageCount`/`usageLimit` or
   * `validFrom`/`validUntil` — those fields existed on the type and `incrementUsage` wrote to
   * one of them, but nothing ever read them back, so a capped or expired coupon still redeemed
   * forever. Now enforces both.
   */
  public static getByCode(code: string): Coupon | undefined {
    const coupon = db.coupons.find((c) => c.code.toUpperCase() === code.toUpperCase() && c.isActive);
    if (!coupon) return undefined;
    const now = Date.now();
    if (coupon.validFrom && now < new Date(coupon.validFrom).getTime()) return undefined;
    if (coupon.validUntil && now > new Date(coupon.validUntil).getTime()) return undefined;
    if (typeof coupon.usageLimit === 'number' && coupon.usageCount >= coupon.usageLimit) return undefined;
    return coupon;
  }

  public static incrementUsage(code: string): void {
    const cpn = db.coupons.find((c) => c.code.toUpperCase() === code.toUpperCase());
    if (cpn) {
      cpn.usageCount = (cpn.usageCount || 0) + 1;
      cpn.updatedAt = new Date().toISOString(); // so the count reaches the other devices
      db.notify();
    }
  }

  /** Live coupons made for this guest, to offer at the counter. */
  public static forCustomer(phone: string): Coupon[] {
    const key = normalizeIndianPhone(phone) || phone;
    return db.coupons.filter((c) => c.customerPhone && (normalizeIndianPhone(c.customerPhone) || c.customerPhone) === key && this.getByCode(c.code) !== undefined);
  }

  /**
   * What a typed or tapped code takes off this bill. The cashier never works out the amount by hand: it comes from the
   * coupon the owner made. A coupon made for one guest needs that guest attached to the bill.
   */
  public static checkForBill(code: string, subtotal: number, customerPhone?: string | null): { ok: true; coupon: Coupon; discountAmount: number; message: string } | { ok: false; message: string } {
    const typed = code.trim().toUpperCase();
    if (!typed) return { ok: false, message: 'Type the coupon code.' };
    const any = db.coupons.find((c) => c.code.toUpperCase() === typed);
    if (!any) return { ok: false, message: `No coupon called ${typed}. Check the spelling.` };
    const coupon = this.getByCode(typed);
    if (!coupon) {
      const now = Date.now();
      if (!any.isActive) return { ok: false, message: `${typed} is switched off.` };
      if (any.validUntil && now > new Date(any.validUntil).getTime()) return { ok: false, message: `${typed} has expired.` };
      if (any.validFrom && now < new Date(any.validFrom).getTime()) return { ok: false, message: `${typed} is not valid yet.` };
      return { ok: false, message: `${typed} has been used the maximum number of times.` };
    }
    if (coupon.customerPhone) {
      const owner = normalizeIndianPhone(coupon.customerPhone) || coupon.customerPhone;
      if (!customerPhone) return { ok: false, message: `${typed} is for one customer (${coupon.customerPhone}). Attach that customer to the bill first.` };
      if ((normalizeIndianPhone(customerPhone) || customerPhone) !== owner) return { ok: false, message: `${typed} belongs to another customer.` };
    }
    if (subtotal < (coupon.minOrderValue || 0)) return { ok: false, message: `${typed} needs a bill of at least ${formatINR(coupon.minOrderValue)}.` };
    // Same maths as validateCoupon (@jamanvaar/business), which this package cannot import.
    const raw = coupon.discountType === 'PERCENTAGE' ? (subtotal * coupon.discountValue) / 100 : coupon.discountValue;
    const capped = coupon.discountType === 'PERCENTAGE' && coupon.maxDiscountAmount ? Math.min(raw, coupon.maxDiscountAmount) : raw;
    const discountAmount = Math.round(Math.min(capped, subtotal) * 100) / 100;
    if (discountAmount <= 0) return { ok: false, message: `${typed} takes nothing off this bill.` };
    return { ok: true, coupon, discountAmount, message: `${typed}: ${formatINR(discountAmount)} off` };
  }

  public static createCoupon(coupon: Coupon): Coupon {
    db.coupons.push(coupon);
    db.notify();
    return coupon;
  }

  public static deleteCoupon(id: string): boolean {
    const idx = db.coupons.findIndex((c) => c.id === id);
    if (idx === -1) return false;
    db.coupons.splice(idx, 1);
    CouponSync.recordDeletion(id); // so the deletion reaches the kiosks instead of the coupon coming back (BUG-133)
    db.notify();
    return true;
  }
}

export class KioskRepository {
  public static getAllKiosks(): KioskDevice[] {
    return db.kiosks;
  }

  public static getKioskById(id: string): KioskDevice | undefined {
    return db.kiosks.find((k) => k.id === id || k.kioskCode === id);
  }

  public static updateKioskStatus(id: string, status: KioskDevice['status'], isLocked: boolean = false): void {
    const k = db.kiosks.find((item) => item.id === id || item.kioskCode === id);
    if (k) {
      k.status = status;
      k.isLocked = isLocked;
      k.updatedAt = new Date().toISOString();
      db.notify();
    }
  }

  /**
   * Upserts a fleet entry from a real, currently-connected Kiosk mesh
   * heartbeat, so the Kiosk Terminal Fleet screen reflects devices that
   * actually activated and joined the mesh, instead of a fabricated
   * fixture list. Fields the browser genuinely cannot know (ipAddress,
   * macAddress) are left unset rather than faked.
   */
  public static upsertFromHeartbeat(peer: { deviceId: string; name: string; appVersion: string; lastHeartbeat: string }): void {
    const existing = db.kiosks.find((k) => k.id === peer.deviceId || k.kioskCode === peer.deviceId);
    if (existing) {
      existing.name = peer.name || existing.name;
      existing.appVersion = peer.appVersion;
      existing.lastHeartbeat = peer.lastHeartbeat;
      if (!existing.isLocked) existing.status = 'ONLINE';
      existing.updatedAt = new Date().toISOString();
    } else {
      db.kiosks.push({
        id: peer.deviceId,
        outletId: db.restaurant.id,
        kioskCode: peer.deviceId,
        name: peer.name || peer.deviceId,
        status: 'ONLINE',
        orderTypesAllowed: ['DINE_IN', 'TAKEAWAY'],
        allowCashAtCounter: true,
        defaultLanguage: 'en',
        idleTimeoutSeconds: 60,
        appVersion: peer.appVersion,
        lastHeartbeat: peer.lastHeartbeat,
        isLocked: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
    }
    db.notify();
  }

  /** Marks any kiosk not seen recently as OFFLINE, mirroring the mesh's own staleness window. */
  public static markStaleOffline(activeDeviceIds: Set<string>): void {
    let changed = false;
    db.kiosks.forEach((k) => {
      if (!activeDeviceIds.has(k.id) && k.status !== 'OFFLINE') {
        k.status = 'OFFLINE';
        changed = true;
      }
    });
    if (changed) db.notify();
  }
}

export class ServiceRequestRepository {
  public static getAll(): ServiceRequest[] {
    return [...db.serviceRequests].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  public static create(req: Partial<ServiceRequest>): ServiceRequest {
    const newReq: ServiceRequest = {
      id: req.id || `srv-${Date.now()}`,
      kioskId: req.kioskId || 'KIOSK-01',
      tableNumber: req.tableNumber,
      sessionId: req.sessionId,
      type: req.type || 'CALL_STAFF',
      notes: req.notes,
      status: 'PENDING',
      createdAt: new Date().toISOString()
    };
    db.serviceRequests.unshift(newReq);
    db.notify();
    return newReq;
  }

  public static resolve(id: string): void {
    const req = db.serviceRequests.find((r) => r.id === id);
    if (req) {
      req.status = 'RESOLVED';
      req.resolvedAt = new Date().toISOString();
      db.notify();
    }
  }
}

export class AuditRepository {
  public static log(entry: Omit<AuditLog, 'id' | 'timestamp'>): AuditLog {
    const newLog: AuditLog = {
      id: `aud-${Date.now()}-${Math.random().toString(36).substring(2, 5)}`,
      timestamp: new Date().toISOString(),
      ...entry
    };
    db.auditLogs.unshift(newLog);
    db.notify();
    return newLog;
  }

  public static getAll(): AuditLog[] {
    return db.auditLogs;
  }
}

export class CustomerRepository {
  public static getAll(): CustomerAccount[] {
    return db.customerAccounts;
  }

  public static getAccount(phone: string): CustomerAccount | undefined {
    return this.getByPhone(phone);
  }

  // B2-043: matched by exact string, so "+91 92222 22223" (kiosk guest self-signup) and
  // "9222222223" (the same guest, registered by a staff member in the CRM) became two separate
  // accounts with two separate loyalty balances and two separate kiosk logins for one phone
  // number. Normalising here — the shared lookup/creation choke point every caller (kiosk login,
  // POS quick-add, the CRM) ultimately goes through — means every *new* record is keyed
  // consistently, without having to fix every call site individually.
  public static getByPhone(phone: string): CustomerAccount | undefined {
    const normalized = normalizeIndianPhone(phone);
    return db.customerAccounts.find((a) => a.phone === phone || a.phone === normalized) ?? (normalized ? db.customerAccounts.find((a) => normalizeIndianPhone(a.phone) === normalized) : undefined);
  }

  public static getOrCreate(phone: string, name?: string): CustomerAccount {
    return this.getOrCreateAccount(phone, name);
  }

  public static getOrCreateAccount(phone: string, name?: string): CustomerAccount {
    const normalized = normalizeIndianPhone(phone);
    let account = db.customerAccounts.find((a) => a.phone === phone || a.phone === normalized);
    if (!account) {
      account = {
        phone: normalized || phone,
        name: name || 'Valued Guest',
        loyaltyPoints: 50, // Welcome 50 points
        favoriteItemIds: [],
        recentOrderIds: []
      };
      initializeLoyaltyLedger(account);
      db.customerAccounts.push(account);
      db.notify();
    } else if (name && name.trim() && (!account.name || account.name === 'Valued Guest')) {
      // A profile created before anyone typed a name (kiosk, quick attach) takes the first real one it is given.
      account.name = name.trim();
      account.updatedAt = new Date().toISOString();
      db.notify();
    }
    return account;
  }

  public static recordLoyaltyEvent(account: CustomerAccount, key: string, points: number, spend = 0, visits = 0): boolean {
    initializeLoyaltyLedger(account);
    if (account.loyaltyLedger![key]) return false;
    account.loyaltyLedger![key] = { points, spend, visits, at: new Date().toISOString() };
    refreshLoyaltyBalance(account);
    account.updatedAt = new Date().toISOString();
    return true;
  }

  public static addPoints(phone: string, points: number): void {
    const account = this.getByPhone(phone);
    if (account && Number.isSafeInteger(points) && points > 0) {
      this.recordLoyaltyEvent(account, `adjust:${generateUUID()}`, points);
      db.notify();
    }
  }

  public static addLoyaltyPoints(phone: string, points: number): void { this.addPoints(phone, points); }

  public static redeemPoints(phone: string, points: number): boolean {
    const account = this.getByPhone(phone);
    if (!account || !Number.isSafeInteger(points) || points <= 0 || account.loyaltyPoints < points) return false;
    this.recordLoyaltyEvent(account, `adjust:${generateUUID()}`, -points);
    db.notify();
    return true;
  }

  public static createCustomer(cust: Partial<CustomerAccount> & { phone: string; name: string }): CustomerAccount {
    // B2-043: match a normalized phone too (defense in depth — CustomerModal.tsx already
    // normalizes before calling this, but any other caller passing a raw "+91 …" string must
    // still find the same existing record, not create a duplicate).
    const normalizedPhone = normalizeIndianPhone(cust.phone);
    const existing = db.customerAccounts.find((c) => c.phone === cust.phone || c.phone === normalizedPhone);
    if (existing) {
      existing.name = cust.name || existing.name;
      if (cust.loyaltyPoints !== undefined && cust.loyaltyPoints !== existing.loyaltyPoints) {
        this.recordLoyaltyEvent(existing, `adjust:${generateUUID()}`, cust.loyaltyPoints - existing.loyaltyPoints);
      }
      // Was silently dropping every other field the CRM "Add Customer" form
      // collects (email, address, dob, anniversary, notes, tags) on repeat
      // calls — a staff member re-attaching an existing phone number with
      // updated details would see them vanish.
      if (cust.email !== undefined) existing.email = cust.email;
      if (cust.address !== undefined) existing.address = cust.address;
      if (cust.dob !== undefined) existing.dob = cust.dob;
      if (cust.anniversary !== undefined) existing.anniversary = cust.anniversary;
      if (cust.notes !== undefined) existing.notes = cust.notes;
      if (cust.tags !== undefined) existing.tags = cust.tags;
      db.notify();
      return existing;
    }
    const newCust: CustomerAccount = {
      phone: normalizedPhone || cust.phone,
      name: cust.name,
      email: cust.email,
      address: cust.address,
      dob: cust.dob,
      anniversary: cust.anniversary,
      notes: cust.notes,
      tags: cust.tags || [],
      loyaltyPoints: cust.loyaltyPoints ?? 50,
      favoriteItemIds: cust.favoriteItemIds || [],
      recentOrderIds: cust.recentOrderIds || [],
      createdAt: cust.createdAt || new Date().toISOString(),
      // First-touch attribution only: a referral is who brought in a brand-new customer, so this
      // is set once, here, on creation — never on the "existing" branch above, since an account
      // that already exists wasn't referred by this call.
      referredByCode: cust.referredByCode && this.isValidReferralCode(cust.referredByCode) ? cust.referredByCode : undefined
    };
    initializeLoyaltyLedger(newCust);
    db.customerAccounts.push(newCust);
    AuditRepository.log({
      action: 'CUSTOMER_CREATED',
      category: 'CUSTOMER',
      details: `Created customer record for ${newCust.name} (${newCust.phone})`,
      username: 'Manager'
    });
    db.notify();
    return newCust;
  }

  /** Index of a customer by phone, matching both the stored form and the normalised one (FX-11). */
  private static indexOfPhone(phone: string): number {
    const normalized = normalizeIndianPhone(phone);
    return db.customerAccounts.findIndex((c) => c.phone === phone || (normalized !== '' && (c.phone === normalized || normalizeIndianPhone(c.phone) === normalized)));
  }

  public static updateCustomer(phone: string, updates: Partial<CustomerAccount>): CustomerAccount | null {
    const idx = this.indexOfPhone(phone);
    if (idx === -1) return null;
    const prior = db.customerAccounts[idx];
    if (updates.loyaltyPoints !== undefined && updates.loyaltyPoints !== prior.loyaltyPoints) {
      this.recordLoyaltyEvent(prior, `adjust:${generateUUID()}`, updates.loyaltyPoints - prior.loyaltyPoints);
    }
    db.customerAccounts[idx] = { ...prior, ...updates };
    AuditRepository.log({
      action: 'CUSTOMER_UPDATED',
      category: 'CUSTOMER',
      details: `Updated customer profile ${db.customerAccounts[idx].name} (${phone})`,
      username: 'Manager'
    });
    db.notify();
    return db.customerAccounts[idx];
  }

  /**
   * A dated, attributed note -- distinct from the single free-text `notes` field (which has no
   * history: editing it overwrites whatever was there). Mirrors the cloud QR CRM's own
   * `followup` endpoint (qr-crm.service.ts), capped at 200 entries there; kept uncapped locally
   * since a restaurant's own device has no such storage pressure.
   */
  public static addFollowup(phone: string, note: string, actorId: string, branchId: string | null = null): CustomerAccount | null {
    const idx = this.indexOfPhone(phone);
    if (idx === -1) return null;
    const entry = { id: generateUUID(), note, at: new Date().toISOString(), actorId, branchId };
    const prior = db.customerAccounts[idx];
    db.customerAccounts[idx] = { ...prior, followups: [...(prior.followups ?? []), entry], updatedAt: new Date().toISOString() };
    db.notify();
    return db.customerAccounts[idx];
  }

  public static deleteCustomer(phone: string): boolean {
    const idx = this.indexOfPhone(phone);
    if (idx === -1) return false;
    const name = db.customerAccounts[idx].name;
    const storedPhone = db.customerAccounts[idx].phone;
    db.customerAccounts.splice(idx, 1);
    CustomerSync.recordDeletion(storedPhone);
    AuditRepository.log({
      action: 'CUSTOMER_DELETED',
      category: 'CUSTOMER',
      details: `Deleted customer record ${name} (${phone})`,
      username: 'Manager'
    });
    db.notify();
    return true;
  }

  /**
   * C-09 (DPDP): erase a customer on this device -- the profile is deleted (a tombstone syncs the deletion) and their
   * phone number and name are removed from local orders, which keep their amounts. The cloud side is done by
   * cloud/api's erase endpoint; this mirrors it locally so the console stops showing the person at once.
   */
  public static eraseCustomer(phone: string, actor: string): { ordersScrubbed: number } {
    const account = this.getByPhone(phone);
    const key = normalizeIndianPhone(account?.phone ?? phone) || phone;
    let ordersScrubbed = 0;
    for (const order of db.orders) {
      if (!order.customerPhone || (normalizeIndianPhone(order.customerPhone) || order.customerPhone) !== key) continue;
      order.customerPhone = undefined;
      order.customerName = undefined;
      order.loyaltyRedemption = undefined;
      ordersScrubbed++;
    }
    for (const c of db.complaints) {
      if (c.customerPhone && (normalizeIndianPhone(c.customerPhone) || c.customerPhone) === key) { c.customerPhone = undefined; c.customerName = undefined; c.updatedAt = new Date().toISOString(); }
    }
    if (account) this.deleteCustomer(account.phone);
    AuditRepository.log({ action: 'CUSTOMER_ERASED', category: 'CUSTOMER', details: `Erased customer ••••${key.slice(-4)} on request; identity removed from ${ordersScrubbed} order(s)`, username: actor });
    db.notify();
    return { ordersScrubbed };
  }

  /** C-09 (DPDP): everything this restaurant holds about one customer, for a data-access request. */
  public static exportCustomerData(phone: string) {
    const account = this.getByPhone(phone);
    if (!account) return null;
    const key = normalizeIndianPhone(account.phone) || account.phone;
    const same = (p?: string) => !!p && (normalizeIndianPhone(p) || p) === key;
    return {
      exportedAt: new Date().toISOString(),
      restaurant: db.restaurant.name,
      profile: account,
      orders: db.orders.filter((o) => same(o.customerPhone)).map((o) => ({ id: o.id, number: o.orderNumber, at: o.createdAt, total: o.totalAmount, status: o.orderStatus, items: (o.items ?? []).map((i) => ({ name: i.name, quantity: i.quantity })) })),
      complaints: db.complaints.filter((c) => !c.deleted && same(c.customerPhone)),
      houseAccountPayments: db.customerCreditPayments.filter((p) => same(p.phone))
    };
  }

  /**
   * C-08: what the counter or the waiter should know the moment a guest is attached -- tier, points, how regular they
   * are, what they usually order, dietary tags, an open complaint, and any House Account balance due.
   */
  public static getGuestSnapshot(phone: string) {
    const account = this.getByPhone(phone);
    if (!account) return null;
    const key = normalizeIndianPhone(account.phone) || account.phone;
    const theirs = db.orders.filter((o) => o.customerPhone && (normalizeIndianPhone(o.customerPhone) || o.customerPhone) === key && o.orderStatus !== 'CANCELLED');
    const counts = new Map<string, { name: string; qty: number }>();
    for (const o of theirs) for (const it of o.items ?? []) {
      const k = it.menuItemId || it.name;
      const e = counts.get(k) ?? { name: it.name, qty: 0 };
      e.qty += it.quantity || 1;
      counts.set(k, e);
    }
    const favourites = [...counts.values()].sort((a, b) => b.qty - a.qty).slice(0, 3).map((e) => e.name);
    const DIETARY = ['VEGAN', 'JAIN', 'VEG', 'NO ONION', 'NO GARLIC', 'GLUTEN FREE', 'NUT ALLERGY', 'DAIRY FREE'];
    const dietary = (account.tags ?? []).filter((t) => DIETARY.includes(t.toUpperCase()) || /allerg|free|jain|vegan/i.test(t));
    return {
      name: account.name || 'Valued Guest',
      tier: this.getTierForAccount(account)?.name ?? null,
      points: account.loyaltyPoints,
      expiringSoon: this.pointsExpiringSoon(account),
      visits: account.totalVisits ?? 0,
      lastVisitAt: account.lastVisitAt ?? null,
      favourites,
      dietary,
      notes: account.notes ? account.notes.slice(0, 120) : null,
      // Notes the office logged on this guest (Restaurant Admin's follow-up log), newest first, so the counter sees them too.
      followups: [...(account.followups ?? [])].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 3).map((f) => ({ note: f.note.slice(0, 160), at: f.at, by: f.actorId })),
      coupons: CouponRepository.forCustomer(account.phone).map((c) => ({ code: c.code, off: c.discountType === 'PERCENTAGE' ? `${c.discountValue}% off` : `${formatINR(c.discountValue)} off` })),
      openComplaints: ComplaintRepository.forCustomer(account.phone).filter((c) => c.status !== 'RESOLVED' && c.status !== 'CLOSED').length,
      houseAccountDue: CustomerCreditRepository.getBalance(account.phone).outstanding
    };
  }

  public static toggleFavorite(phone: string, itemId: string): boolean {
    const account = this.getOrCreateAccount(phone);
    const idx = account.favoriteItemIds.indexOf(itemId);
    if (idx !== -1) {
      account.favoriteItemIds.splice(idx, 1);
    } else {
      account.favoriteItemIds.push(itemId);
    }
    db.notify();
    return account.favoriteItemIds.includes(itemId);
  }

  // ── Loyalty Tiers ──────────────────────────────────────────────────────

  /** The base rate every tier's multiplier is applied on top of — the admin's direct answer to "how many points do I give". */
  public static getProgramSettings(): LoyaltyProgramSettings {
    return db.loyaltyProgramSettings[0] ?? { id: 'default', earnPoints: 1, perRupeesSpent: 10 };
  }

  public static updateProgramSettings(updates: {
    earnPoints: number;
    perRupeesSpent: number;
    enabled?: boolean;
    referralEnabled?: boolean;
    referrerBonusPoints?: number;
    refereeBonusPoints?: number;
    pointsExpiryMonths?: number;
    minBillToEarn?: number;
    minBillToRedeem?: number;
    maxRedeemPercentOfBill?: number;
    redemptionApprovalAbovePoints?: number;
  }): LoyaltyProgramSettings {
    if (!Number.isFinite(updates.earnPoints) || updates.earnPoints < 0 || !Number.isFinite(updates.perRupeesSpent) || updates.perRupeesSpent <= 0) throw new Error('Invalid loyalty earn rate');
    for (const key of ['pointsExpiryMonths', 'minBillToEarn', 'minBillToRedeem', 'redemptionApprovalAbovePoints'] as const) {
      const v = updates[key];
      if (v !== undefined && (!Number.isFinite(v) || v < 0)) throw new Error('Loyalty rules must be zero or a positive number');
    }
    if (updates.maxRedeemPercentOfBill !== undefined && (!Number.isFinite(updates.maxRedeemPercentOfBill) || updates.maxRedeemPercentOfBill < 0 || updates.maxRedeemPercentOfBill > 100)) throw new Error('The most a reward can cover must be between 0 and 100% of the bill');
    const current = this.getProgramSettings();
    const updated: LoyaltyProgramSettings = {
      ...current,
      enabled: updates.enabled ?? current.enabled,
      id: 'default',
      earnPoints: updates.earnPoints,
      perRupeesSpent: updates.perRupeesSpent,
      referralEnabled: updates.referralEnabled ?? current.referralEnabled,
      referrerBonusPoints: updates.referrerBonusPoints ?? current.referrerBonusPoints,
      refereeBonusPoints: updates.refereeBonusPoints ?? current.refereeBonusPoints,
      pointsExpiryMonths: updates.pointsExpiryMonths ?? current.pointsExpiryMonths,
      minBillToEarn: updates.minBillToEarn ?? current.minBillToEarn,
      minBillToRedeem: updates.minBillToRedeem ?? current.minBillToRedeem,
      maxRedeemPercentOfBill: updates.maxRedeemPercentOfBill ?? current.maxRedeemPercentOfBill,
      redemptionApprovalAbovePoints: updates.redemptionApprovalAbovePoints ?? current.redemptionApprovalAbovePoints,
      updatedAt: new Date().toISOString()
    };
    db.loyaltyProgramSettings = [updated];
    AuditRepository.log({
      action: 'LOYALTY_PROGRAM_RATE_CHANGED',
      category: 'CUSTOMER',
      details: `Loyalty earn rate set to ${updated.earnPoints} point(s) per ₹${updated.perRupeesSpent} spent`,
      username: 'Manager'
    });
    db.notify();
    return updated;
  }

  // ── Referral Program ──────────────────────────────────────────────────
  // Built on the existing loyalty ledger (CustomerAccount.referralCode/referredByCode,
  // LoyaltyProgramSettings.referralEnabled/referrerBonusPoints/refereeBonusPoints) rather than a
  // separate referral-ledger entity, since a referral is just a one-time bonus paid through the
  // same earn mechanism everything else here already uses.

  public static isValidReferralCode(code: string): boolean {
    return db.customerAccounts.some((a) => a.referralCode === code);
  }

  /** Short, memorable, unique — not cryptographically significant, since nothing of value is gated by guessing it (it only attributes a signup, never authenticates one). */
  private static generateUniqueReferralCode(account: CustomerAccount): string {
    const base = (account.name || 'GUEST').replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 4) || 'JAMN';
    let code: string;
    do {
      code = `${base}${Math.floor(1000 + Math.random() * 9000)}`;
    } while (this.isValidReferralCode(code));
    return code;
  }

  public static getOrCreateReferralCode(phone: string): string {
    const account = this.getOrCreateAccount(phone);
    if (!account.referralCode) {
      account.referralCode = this.generateUniqueReferralCode(account);
      account.updatedAt = new Date().toISOString();
      db.notify();
    }
    return account.referralCode;
  }

  /** Everyone this customer's own referral code has successfully attributed a signup to. */
  public static getReferrals(phone: string): CustomerAccount[] {
    const account = this.getByPhone(phone);
    if (!account?.referralCode) return [];
    return db.customerAccounts.filter((a) => a.referredByCode === account.referralCode);
  }

  /** Who has brought in the most customers whose referral bonus has actually been paid out
   *  (i.e. a real completed referral, not just a code someone was given but never used), newest
   *  activity first within a tie. `since` (default: all time) lets a caller ask for "this month". */
  public static getReferralLeaderboard(since?: string): Array<{ phone: string; name: string; referralCount: number; lastReferralAt: string }> {
    const sinceMs = since ? Date.parse(since) : 0;
    const byReferrer = new Map<string, { phone: string; name: string; referralCount: number; lastReferralAt: string }>();
    for (const referee of db.customerAccounts) {
      if (!referee.referredByCode || !referee.referralBonusPaidAt) continue;
      if (Date.parse(referee.referralBonusPaidAt) < sinceMs) continue;
      const referrer = db.customerAccounts.find((a) => a.referralCode === referee.referredByCode);
      if (!referrer) continue;
      const entry = byReferrer.get(referrer.phone) ?? { phone: referrer.phone, name: referrer.name || 'Valued Guest', referralCount: 0, lastReferralAt: referee.referralBonusPaidAt };
      entry.referralCount += 1;
      if (referee.referralBonusPaidAt > entry.lastReferralAt) entry.lastReferralAt = referee.referralBonusPaidAt;
      byReferrer.set(referrer.phone, entry);
    }
    return [...byReferrer.values()].sort((a, b) => b.referralCount - a.referralCount || b.lastReferralAt.localeCompare(a.lastReferralAt));
  }

  /**
   * Pays the one-time referral bonus to both sides, idempotently (referralBonusPaidAt gates it —
   * so a cancelled/refunded first order, replayed through earnPointsForOrder again, or a second
   * completed order, never pays it twice). Called only from earnPointsForOrder, on a referred
   * customer's very first completed, paid order.
   */
  private static payReferralBonus(referee: CustomerAccount): void {
    if (referee.referralBonusPaidAt || !referee.referredByCode) return;
    const settings = this.getProgramSettings();
    if (settings.referralEnabled === false) return;
    const referrer = db.customerAccounts.find((a) => a.referralCode === referee.referredByCode);
    if (!referrer || referrer.phone === referee.phone) return;
    const refereeBonus = settings.refereeBonusPoints ?? 0;
    const referrerBonus = settings.referrerBonusPoints ?? 0;
    if (refereeBonus > 0) this.recordLoyaltyEvent(referee, 'referral-bonus:self', refereeBonus);
    if (referrerBonus > 0) this.recordLoyaltyEvent(referrer, `referral-bonus:${referee.phone}`, referrerBonus);
    referee.referralBonusPaidAt = new Date().toISOString();
    AuditRepository.log({
      action: 'REFERRAL_BONUS_PAID',
      category: 'CUSTOMER',
      details: `${referrer.name || referrer.phone} referred ${referee.name || referee.phone} — ${referrerBonus} pt(s) to referrer, ${refereeBonus} pt(s) to new customer`,
      username: 'System'
    });
  }

  /**
   * C-01: points expire `pointsExpiryMonths` after they were earned, oldest first. Every point spent (redeemed,
   * reversed or already expired) is taken from the oldest credit, so only what is genuinely left of old credits
   * expires. Booked as one `expire:<YYYY-MM-DD>` ledger event per customer per day, so running it again the same day,
   * or on two consoles, changes nothing. Returns how many points expired in total.
   */
  public static expirePoints(now: Date = new Date()): number {
    const months = this.getProgramSettings().pointsExpiryMonths;
    if (!months || months <= 0) return 0;
    const cutoff = new Date(now);
    cutoff.setMonth(cutoff.getMonth() - months);
    const cutoffMs = cutoff.getTime();
    const key = `expire:${now.toISOString().slice(0, 10)}`;
    let total = 0;
    for (const account of db.customerAccounts) {
      initializeLoyaltyLedger(account);
      if (account.loyaltyLedger![key] || account.loyaltyPoints <= 0) continue;
      const entries = Object.values(account.loyaltyLedger!);
      const openingIsOld = account.loyaltyBaseline!.points > 0 && (!account.createdAt || Date.parse(account.createdAt) < cutoffMs);
      const oldCredits = (openingIsOld ? account.loyaltyBaseline!.points : 0) + entries.filter((e) => e.points > 0 && Date.parse(e.at) < cutoffMs).reduce((sum, e) => sum + e.points, 0);
      const debits = entries.filter((e) => e.points < 0).reduce((sum, e) => sum - e.points, 0);
      const toExpire = Math.min(account.loyaltyPoints, Math.max(0, oldCredits - debits));
      if (toExpire <= 0) continue;
      this.recordLoyaltyEvent(account, key, -toExpire);
      total += toExpire;
    }
    if (total > 0) {
      AuditRepository.log({ action: 'LOYALTY_POINTS_EXPIRED', category: 'CUSTOMER', details: `${total} loyalty point(s) older than ${months} month(s) expired`, username: 'System' });
      db.notify();
    }
    return total;
  }

  /** Points that will expire within `days` (default 30) for one customer, under the current expiry rule. */
  public static pointsExpiringSoon(account: CustomerAccount, days = 30, now: Date = new Date()): number {
    const months = this.getProgramSettings().pointsExpiryMonths;
    if (!months || months <= 0) return 0;
    const future = new Date(now.getTime() + days * 86_400_000);
    const cutoff = new Date(future);
    cutoff.setMonth(cutoff.getMonth() - months);
    initializeLoyaltyLedger(account);
    const entries = Object.values(account.loyaltyLedger!);
    const openingIsOld = account.loyaltyBaseline!.points > 0 && (!account.createdAt || Date.parse(account.createdAt) < cutoff.getTime());
    const oldCredits = (openingIsOld ? account.loyaltyBaseline!.points : 0) + entries.filter((e) => e.points > 0 && Date.parse(e.at) < cutoff.getTime()).reduce((sum, e) => sum + e.points, 0);
    const debits = entries.filter((e) => e.points < 0).reduce((sum, e) => sum - e.points, 0);
    return Math.min(account.loyaltyPoints, Math.max(0, oldCredits - debits));
  }

  public static getTiers(): LoyaltyTier[] {
    return [...db.loyaltyTiers].sort((a, b) => a.minLifetimeSpend - b.minLifetimeSpend);
  }

  /** The highest tier whose spend threshold the account's lifetime spend clears. Bronze (0) always matches, so this never returns undefined when at least one tier exists. */
  public static getTierForAccount(account: CustomerAccount): LoyaltyTier | undefined {
    const spend = account.totalSpend || 0;
    return this.getTiers()
      .filter((t) => spend >= t.minLifetimeSpend)
      .pop();
  }

  public static createTier(tier: Omit<LoyaltyTier, 'id'>): LoyaltyTier {
    const newTier: LoyaltyTier = { id: `tier-${Date.now()}`, ...tier };
    db.loyaltyTiers.push(newTier);
    AuditRepository.log({ action: 'LOYALTY_TIER_CREATED', category: 'CUSTOMER', details: `Created loyalty tier "${newTier.name}"`, username: 'Manager' });
    db.notify();
    return newTier;
  }

  public static updateTier(id: string, updates: Partial<LoyaltyTier>): LoyaltyTier | null {
    const idx = db.loyaltyTiers.findIndex((t) => t.id === id);
    if (idx === -1) return null;
    db.loyaltyTiers[idx] = { ...db.loyaltyTiers[idx], ...updates };
    db.notify();
    return db.loyaltyTiers[idx];
  }

  public static deleteTier(id: string): boolean {
    const idx = db.loyaltyTiers.findIndex((t) => t.id === id);
    if (idx === -1) return false;
    db.loyaltyTiers.splice(idx, 1);
    LoyaltyTierSync.recordDeletion(id);
    db.notify();
    return true;
  }

  // ── Rewards Catalog ────────────────────────────────────────────────────

  public static getRewards(): LoyaltyReward[] {
    return db.loyaltyRewards;
  }

  public static createReward(reward: Omit<LoyaltyReward, 'id'>): LoyaltyReward {
    const newReward: LoyaltyReward = { id: `reward-${Date.now()}`, ...reward };
    db.loyaltyRewards.push(newReward);
    AuditRepository.log({ action: 'LOYALTY_REWARD_CREATED', category: 'CUSTOMER', details: `Added reward "${newReward.name}" (${newReward.pointsCost} pts)`, username: 'Manager' });
    db.notify();
    return newReward;
  }

  public static updateReward(id: string, updates: Partial<LoyaltyReward>): LoyaltyReward | null {
    const idx = db.loyaltyRewards.findIndex((r) => r.id === id);
    if (idx === -1) return null;
    db.loyaltyRewards[idx] = { ...db.loyaltyRewards[idx], ...updates };
    db.notify();
    return db.loyaltyRewards[idx];
  }

  public static deleteReward(id: string): boolean {
    const idx = db.loyaltyRewards.findIndex((r) => r.id === id);
    if (idx === -1) return false;
    db.loyaltyRewards.splice(idx, 1);
    LoyaltyRewardSync.recordDeletion(id);
    db.notify();
    return true;
  }

  public static rewardDiscount(reward: LoyaltyReward, items: Array<{ item: MenuItem; unitPrice: number; itemTotal: number }>, subtotal: number): number {
    if (reward.expiresAt && !(Date.parse(reward.expiresAt) > Date.now())) return 0;
    const amount = reward.discountAmount ?? (reward.id === 'reward-100off' ? 100 : 0);
    if (!Number.isFinite(amount) || amount <= 0) return 0;
    // Cart.subtotal excludes embedded GST. Discounts use gross line prices, otherwise
    // a reward covering the full dish price incorrectly leaves a small payable balance.
    const grossSubtotal = items.reduce((sum, line) => sum + line.itemTotal, 0);
    // C-01 program rules: a minimum bill to use a reward, and a cap on how much of the bill one reward may cover.
    const rules = this.getProgramSettings();
    if (rules.minBillToRedeem && grossSubtotal < rules.minBillToRedeem) return 0;
    const cap = rules.maxRedeemPercentOfBill && rules.maxRedeemPercentOfBill > 0 ? Math.floor((grossSubtotal * rules.maxRedeemPercentOfBill) / 100) : Infinity;
    if (reward.discountKind === 'ITEM') {
      const eligible = items.filter(line => !reward.categoryId || line.item.categoryId === reward.categoryId);
      return Math.min(amount, grossSubtotal, cap, Math.max(0, ...eligible.map(line => Math.min(line.unitPrice, line.itemTotal))));
    }
    return Math.min(grossSubtotal, amount, cap);
  }

  public static validateOrderRedemption(order: Pick<Order, 'loyaltyRedemption' | 'customerPhone' | 'discountAmount'>): void {
    const redemption = order.loyaltyRedemption;
    if (!redemption) return;
    const account = this.getByPhone(order.customerPhone ?? '');
    const reward = this.getRewards().find(r => r.id === redemption.rewardId && r.isActive && (!r.expiresAt || Date.parse(r.expiresAt) > Date.now()));
    if (this.getProgramSettings().enabled === false) throw new Error('Loyalty program is paused');
    if (!account || account.phone !== redemption.customerPhone || !reward || !Number.isSafeInteger(reward.pointsCost) || reward.pointsCost <= 0 || reward.pointsCost !== redemption.pointsCost) throw new Error('Loyalty reward has changed. Select the reward again.');
    if (account.loyaltyPoints < redemption.pointsCost) throw new Error('Not enough loyalty points for this reward');
    if (order.discountAmount !== redemption.discountAmount || redemption.discountAmount <= 0) throw new Error('Loyalty reward discount does not match the bill');
    const amount = reward.discountAmount ?? (reward.id === 'reward-100off' ? 100 : 0);
    if (redemption.discountAmount > amount) throw new Error('Loyalty reward value has changed. Select the reward again.');
  }

  public static commitOrderRedemption(order: Order): void {
    const redemption = order.loyaltyRedemption;
    if (!redemption || order.loyaltyPointsRedeemed) return;
    const customer = this.getByPhone(order.customerPhone ?? '');
    if (customer?.loyaltyLedger?.[`redeem:${order.id}`]) {
      order.loyaltyPointsRedeemed = redemption.pointsCost;
      return;
    }
    this.validateOrderRedemption(order);
    this.recordLoyaltyEvent(customer!, `redeem:${order.id}`, -redemption.pointsCost);
    order.loyaltyPointsRedeemed = redemption.pointsCost;
  }

  /** Redeems a catalog reward against the customer's points balance — replaces the previous flat "any point = ₹1" assumption. */
  /**
   * R07: this only ever deducts points — it is a manual back-office adjustment, not an order
   * redemption (that flow is POS checkout applying a bill discount), and it never recorded why or
   * for what the points were actually given up. `fulfillmentNote` is now required by the UI below
   * and stored on the audit entry, so there's a real record of what the staff member says they
   * handed over in exchange — distinct from (and never a substitute for) a checkout bill discount.
   */
  public static redeemReward(phone: string, rewardId: string, fulfillmentNote?: string): { ok: boolean; reason?: string } {
    const account = this.getByPhone(phone);
    if (!account) return { ok: false, reason: 'Customer not found' };
    const reward = db.loyaltyRewards.find((r) => r.id === rewardId && r.isActive && (!r.expiresAt || Date.parse(r.expiresAt) > Date.now()));
    if (!reward) return { ok: false, reason: 'Reward not found or inactive' };
    if (account.loyaltyPoints < reward.pointsCost) return { ok: false, reason: 'Not enough points' };

    if (!Number.isSafeInteger(reward.pointsCost) || reward.pointsCost <= 0 || this.getProgramSettings().enabled === false) return { ok: false, reason: 'Loyalty program or reward is invalid' };
    this.recordLoyaltyEvent(account, `adjust:${generateUUID()}`, -reward.pointsCost);
    AuditRepository.log({
      action: 'LOYALTY_REWARD_REDEEMED',
      category: 'CUSTOMER',
      details: `${account.name || phone} redeemed "${reward.name}" for ${reward.pointsCost} pts (manual fulfilment, not a POS bill discount)${fulfillmentNote ? ` — ${fulfillmentNote}` : ''}`,
      username: 'Manager'
    });
    db.notify();
    return { ok: true };
  }

  /**
   * Automated earn rule, called on order settlement: the restaurant's own configured base rate
   * (getProgramSettings — an admin setting, not a fixed number), multiplied by the customer's current
   * tier. Also advances totalSpend/totalVisits/lastVisitAt, which previously were seed-only fields
   * nothing ever updated — a customer's tier could never actually change from real activity.
   */
  public static earnPointsForOrder(phone: string, orderTotal: number, orderId?: string): number {
    if (!Number.isFinite(orderTotal) || orderTotal < 0) throw new Error('Invalid loyalty order amount');
    const account = this.getOrCreateAccount(phone);
    const eventKey = orderId ? `earn:${orderId}` : `earn:${generateUUID()}`;
    if (account.loyaltyLedger?.[eventKey]) return account.loyaltyLedger[eventKey].points;
    const isFirstOrder = !Object.keys(account.loyaltyLedger ?? {}).some((k) => k.startsWith('earn:'));
    const tierBefore = this.getTierForAccount(account);
    const tier = this.getTiers().filter(t => (account.totalSpend ?? 0) + orderTotal >= t.minLifetimeSpend).pop() ?? tierBefore;
    const rate = this.getProgramSettings();
    const meetsMinimum = !rate.minBillToEarn || orderTotal >= rate.minBillToEarn;
    const basePoints = rate.enabled !== false && rate.perRupeesSpent > 0 && meetsMinimum ? Math.floor(orderTotal / rate.perRupeesSpent) * rate.earnPoints : 0;
    const earned = Math.max(0, Math.floor(basePoints * (tier?.pointsMultiplier ?? 1)));
    this.recordLoyaltyEvent(account, eventKey, earned, orderTotal, 1);
    account.lastVisitAt = new Date().toISOString();
    if (orderId) account.recentOrderIds = [orderId, ...(account.recentOrderIds ?? []).filter(id => id !== orderId)].slice(0, 20);
    if (isFirstOrder) this.payReferralBonus(account);

    if (tierBefore && tier && tier.id !== tierBefore.id) {
      AuditRepository.log({
        action: 'LOYALTY_TIER_UPGRADED',
        category: 'CUSTOMER',
        details: `${account.name || phone} upgraded from ${tierBefore.name} to ${tier.name}`,
        username: 'System'
      });
    }

    db.notify();
    return earned;
  }
}

/**
 * Marketing campaigns — evolves the previous one-at-a-time, un-saved
 * WhatsApp deep-link button into a real segment + reusable message template
 * + tracked send queue. There is still no WhatsApp Business API/SMS gateway
 * anywhere in this system, so sending is still one wa.me link per recipient
 * — that's a real external constraint, not something faked away here; what
 * changes is that the audience and message are computed and saved once,
 * and the queue tracks who's already been sent to.
 */
/**
 * C-04: House Account (customer credit). What a customer owes is derived from the bills themselves -- every paid order
 * settled fully or partly on HOUSE_ACCOUNT -- so it can never drift from what POS actually recorded; only the money they
 * later pay back is stored here (CustomerCreditPayment, synced). A fully refunded or cancelled bill owes nothing.
 */
export class CustomerCreditRepository {
  private static samePhone(a: string | undefined, b: string): boolean {
    if (!a) return false;
    return a === b || normalizeIndianPhone(a) === normalizeIndianPhone(b);
  }

  /** The House Account part of one order (₹), 0 when none. */
  public static creditOnOrder(order: Order): number {
    if (order.orderStatus === 'CANCELLED' || order.orderStatus === 'REFUNDED' || order.paymentStatus === 'REFUNDED') return 0;
    if (order.paymentStatus !== 'SUCCESS' && order.paymentStatus !== 'PARTIALLY_REFUNDED' && order.paymentStatus !== 'PARTIALLY_PAID') return 0;
    const split = (order.paymentSplits ?? []).filter((s) => s.method === 'HOUSE_ACCOUNT').reduce((sum, s) => sum + s.amount, 0);
    if (split > 0) return Math.round(split * 100) / 100;
    return order.paymentMethod === 'CREDIT' && !(order.paymentSplits?.length) ? order.totalAmount : 0;
  }

  public static getBalance(phone: string) {
    const charges = db.orders.filter((o) => this.samePhone(o.customerPhone, phone)).map((o) => ({ o, amount: this.creditOnOrder(o) })).filter((c) => c.amount > 0);
    const payments = db.customerCreditPayments.filter((p) => this.samePhone(p.phone, phone));
    const charged = charges.reduce((sum, c) => sum + c.amount, 0);
    const settled = payments.reduce((sum, p) => sum + p.amount, 0);
    const account = CustomerRepository.getByPhone(phone);
    const lastPayment = [...payments].sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))[0];
    const oldestOpen = charges.map((c) => c.o.createdAt).sort()[0];
    const r2 = (n: number) => Math.round(n * 100) / 100;
    return { charged: r2(charged), settled: r2(settled), outstanding: r2(charged - settled), creditLimit: account?.creditLimit, lastSettledAt: lastPayment?.receivedAt ?? null, oldestBillAt: oldestOpen ?? null };
  }

  /** Every House Account bill and payment for one customer, oldest first, with the running amount owed. */
  public static getStatement(phone: string) {
    const entries = [
      ...db.orders.filter((o) => this.samePhone(o.customerPhone, phone)).map((o) => ({ at: o.createdAt, kind: 'BILL' as const, reference: `Bill #${o.orderNumber || o.tokenNumber || o.id}`, amount: this.creditOnOrder(o) })).filter((e) => e.amount > 0),
      ...db.customerCreditPayments.filter((p) => this.samePhone(p.phone, phone)).map((p) => ({ at: p.receivedAt, kind: 'PAYMENT' as const, reference: `${p.method}${p.reference ? ` ${p.reference}` : ''}`, amount: -p.amount }))
    ].sort((a, b) => a.at.localeCompare(b.at));
    let balance = 0;
    return entries.map((e) => ({ ...e, balance: (balance = Math.round((balance + e.amount) * 100) / 100) }));
  }

  /** Customers who owe something, largest first. */
  public static getDebtors(): Array<{ phone: string; name?: string; outstanding: number; oldestBillAt: string | null }> {
    const phones = new Set<string>();
    for (const o of db.orders) if (o.customerPhone && this.creditOnOrder(o) > 0) phones.add(normalizeIndianPhone(o.customerPhone) || o.customerPhone);
    return [...phones]
      .map((phone) => { const b = this.getBalance(phone); return { phone, name: CustomerRepository.getByPhone(phone)?.name, outstanding: b.outstanding, oldestBillAt: b.oldestBillAt }; })
      .filter((d) => d.outstanding > 0.005)
      .sort((a, b) => b.outstanding - a.outstanding);
  }

  /** Whether `amount` more may go on this customer's House Account, given their credit limit (none means no limit). */
  public static canCharge(phone: string, amount: number): { ok: boolean; reason?: string } {
    const account = CustomerRepository.getByPhone(phone);
    if (!account) return { ok: false, reason: 'Attach a saved customer before using House Account.' };
    if (account.creditLimit === undefined || account.creditLimit === null) return { ok: true };
    const { outstanding } = this.getBalance(phone);
    if (outstanding + amount > account.creditLimit + 0.005) {
      return { ok: false, reason: `${account.name || phone} already owes ₹${outstanding}; this bill would take them over their ₹${account.creditLimit} credit limit.` };
    }
    return { ok: true };
  }

  public static recordPayment(input: { phone: string; amount: number; method: CustomerCreditPayment['method']; reference?: string; note?: string; receivedBy: string }): CustomerCreditPayment {
    const account = CustomerRepository.getByPhone(input.phone);
    if (!account) throw new Error('Customer not found.');
    if (!(input.amount > 0) || !Number.isFinite(input.amount)) throw new Error('Enter an amount greater than zero.');
    const { outstanding } = this.getBalance(account.phone);
    if (input.amount > outstanding + 0.005) throw new Error(`${account.name || account.phone} only owes ₹${outstanding}.`);
    const now = new Date().toISOString();
    const payment: CustomerCreditPayment = {
      id: generateUUID(), phone: account.phone, customerName: account.name, amount: Math.round(input.amount * 100) / 100, method: input.method,
      reference: input.reference?.trim() || undefined, note: input.note?.trim() || undefined, receivedAt: now, receivedBy: input.receivedBy, updatedAt: now
    };
    db.customerCreditPayments.unshift(payment);
    AuditRepository.log({ action: 'HOUSE_ACCOUNT_PAYMENT', category: 'CUSTOMER', details: `${account.name || account.phone} paid ₹${payment.amount} towards House Account by ${payment.method}${payment.reference ? ` (${payment.reference})` : ''}`, username: input.receivedBy });
    db.notify();
    return payment;
  }
}

export class MarketingRepository {
  public static getCampaigns(): MarketingCampaign[] {
    return [...db.marketingCampaigns].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  public static createCampaign(data: { name: string; messageTemplate: string; segmentFilter: CustomerSegmentFilter }): MarketingCampaign {
    const campaign: MarketingCampaign = {
      id: `camp-${Date.now()}`,
      name: data.name,
      messageTemplate: data.messageTemplate,
      segmentFilter: data.segmentFilter,
      status: 'DRAFT',
      sentToPhones: [],
      createdAt: new Date().toISOString()
    };
    db.marketingCampaigns.unshift(campaign);
    AuditRepository.log({ action: 'CAMPAIGN_CREATED', category: 'CUSTOMER', details: `Created campaign "${campaign.name}"`, username: 'Manager' });
    db.notify();
    return campaign;
  }

  public static updateCampaign(id: string, updates: Partial<MarketingCampaign>): MarketingCampaign | null {
    const idx = db.marketingCampaigns.findIndex((c) => c.id === id);
    if (idx === -1) return null;
    db.marketingCampaigns[idx] = { ...db.marketingCampaigns[idx], ...updates };
    db.notify();
    return db.marketingCampaigns[idx];
  }

  public static deleteCampaign(id: string): boolean {
    const idx = db.marketingCampaigns.findIndex((c) => c.id === id);
    if (idx === -1) return false;
    db.marketingCampaigns.splice(idx, 1);
    db.notify();
    return true;
  }

  /** Real segment matching against actual CustomerAccount data — every filter field is optional and ANDs together. */
  /**
   * Only guests who said yes to WhatsApp offers: a guest who was never asked has not agreed. The same
   * opt-in rule as QR CRM (qr-crm.service.ts).
   */
  public static getMatchingCustomers(filter: CustomerSegmentFilter): CustomerAccount[] {
    const tiers = CustomerRepository.getTiers();
    const minTierRank = filter.minTierId ? tiers.findIndex((t) => t.id === filter.minTierId) : -1;
    const now = Date.now();
    const thisMonth = new Date().getMonth();

    return db.customerAccounts.filter((cust) => {
      if (cust.marketingConsent?.whatsapp !== true) return false;
      if (filter.tags && filter.tags.length > 0) {
        if (!cust.tags || !filter.tags.some((t) => cust.tags!.includes(t))) return false;
      }
      if (filter.minLifetimeSpend !== undefined && (cust.totalSpend || 0) < filter.minLifetimeSpend) {
        return false;
      }
      if (filter.maxLifetimeSpend !== undefined && (cust.totalSpend || 0) > filter.maxLifetimeSpend) {
        return false;
      }
      if (filter.minVisits !== undefined && (cust.totalVisits || 0) < filter.minVisits) return false;
      if (filter.maxVisits !== undefined && (cust.totalVisits || 0) > filter.maxVisits) return false;
      if (filter.minLoyaltyPoints !== undefined && (cust.loyaltyPoints || 0) < filter.minLoyaltyPoints) return false;
      if (filter.hasEmail && !cust.email) return false;
      if (minTierRank >= 0) {
        const custTier = CustomerRepository.getTierForAccount(cust);
        const custRank = custTier ? tiers.findIndex((t) => t.id === custTier.id) : -1;
        if (custRank < minTierRank) return false;
      }
      if (filter.inactiveForDays !== undefined) {
        const lastVisit = cust.lastVisitAt ? new Date(cust.lastVisitAt).getTime() : 0;
        const daysSince = lastVisit === 0 ? Infinity : (now - lastVisit) / (1000 * 60 * 60 * 24);
        if (daysSince < filter.inactiveForDays) return false;
      }
      if (filter.birthdayThisMonth) {
        if (!cust.dob || new Date(cust.dob).getMonth() !== thisMonth) return false;
      }
      if (filter.anniversaryThisMonth) {
        if (!cust.anniversary || new Date(cust.anniversary).getMonth() !== thisMonth) return false;
      }
      return true;
    });
  }

  /** Customers with a birthday or anniversary on exactly today's month+day -- a tighter match than
   *  birthdayThisMonth/anniversaryThisMonth (built for campaign targeting across the whole month),
   *  for a daily "who to greet today" list a staff member actually acts on right now. */
  public static getTodaysCelebrations(now: Date = new Date()): Array<{ customer: CustomerAccount; occasion: 'BIRTHDAY' | 'ANNIVERSARY' }> {
    const month = now.getMonth();
    const date = now.getDate();
    const isToday = (iso?: string) => {
      if (!iso) return false;
      const d = new Date(iso);
      return d.getMonth() === month && d.getDate() === date;
    };
    const results: Array<{ customer: CustomerAccount; occasion: 'BIRTHDAY' | 'ANNIVERSARY' }> = [];
    for (const customer of db.customerAccounts) {
      if (isToday(customer.dob)) results.push({ customer, occasion: 'BIRTHDAY' });
      if (isToday(customer.anniversary)) results.push({ customer, occasion: 'ANNIVERSARY' });
    }
    return results;
  }

  /** Renders {{name}} in the message template for one recipient. */
  public static renderMessage(template: string, customer: CustomerAccount): string {
    return template.replace(/\{\{\s*name\s*\}\}/gi, customer.name || 'Valued Guest');
  }

  public static markSent(campaignId: string, phone: string): void {
    const campaign = db.marketingCampaigns.find((c) => c.id === campaignId);
    if (!campaign) return;
    if (!campaign.sentToPhones.includes(phone)) {
      campaign.sentToPhones.push(phone);
    }
    if (campaign.status === 'DRAFT') campaign.status = 'ACTIVE';
    db.notify();
  }
}

export class FeedbackRepository {
  public static submit(feedback: Partial<CustomerFeedback>): CustomerFeedback {
    const fb: CustomerFeedback = {
      id: feedback.id || `fb-${Date.now()}`,
      orderId: feedback.orderId,
      kioskId: feedback.kioskId || 'KIOSK-01',
      rating: feedback.rating || 5,
      tags: feedback.tags || [],
      comments: feedback.comments,
      createdAt: new Date().toISOString()
    };
    db.feedbacks.unshift(fb);
    db.notify();
    return fb;
  }

  public static getAll(): CustomerFeedback[] {
    return db.feedbacks;
  }

  /**
   * C-03: a low kiosk rating (2 stars or fewer, in the last `withinDays`) opens a complaint for a manager to follow up,
   * and tells the console. The complaint's id is derived from the feedback (`fb-<id>`), so a second console or a
   * repeat call never opens it twice, and one a manager already deleted is never re-opened.
   */
  public static raiseLowRatingFollowUps(options: { maxRating?: number; withinDays?: number; now?: Date } = {}): number {
    const maxRating = options.maxRating ?? 2;
    const since = (options.now ?? new Date()).getTime() - (options.withinDays ?? 3) * 86_400_000;
    let raised = 0;
    for (const fb of db.feedbacks) {
      if (!(fb.rating <= maxRating) || Date.parse(fb.createdAt) < since) continue;
      const id = `fb-${fb.id}`;
      if (db.complaints.some((c) => c.id === id)) continue;
      const tags = fb.tags ?? [];
      const category: ComplaintCategory = tags.some((t) => /food|taste|quality/i.test(t)) ? 'FOOD_QUALITY' : tags.some((t) => /clean/i.test(t)) ? 'CLEANLINESS' : tags.some((t) => /speed|service|staff|wait/i.test(t)) ? 'SERVICE' : 'OTHER';
      ComplaintRepository.create({
        id,
        orderId: fb.orderId,
        category,
        priority: fb.rating <= 1 ? 'HIGH' : 'MEDIUM',
        description: `Kiosk rating ${fb.rating}/5${tags.length ? ` (${tags.join(', ')})` : ''}${fb.comments ? `: "${fb.comments}"` : ''}`,
        createdByName: 'Kiosk feedback'
      });
      NotificationRepository.createNotification({
        type: 'LOW_RATING',
        title: `Low rating: ${fb.rating}/5`,
        message: `A guest rated their order ${fb.rating}/5${fb.comments ? `: "${fb.comments.slice(0, 120)}"` : ''}. A complaint was opened for follow-up.`,
        priority: fb.rating <= 1 ? 'HIGH' : 'NORMAL',
        targetRoles: ['POS_ADMIN'],
        meta: { feedbackId: fb.id, complaintId: id }
      });
      raised++;
    }
    return raised;
  }
}

/**
 * A dining guest's complaint -- raised by staff on a customer's behalf (counter, phone call, a bad
 * kiosk review followed up on), not submitted by the guest directly the way CustomerFeedback is.
 * Durably persisted and synced (CUSTOMER_COMPLAINT, see collection_sync.ts), so a complaint raised
 * at one branch's device is visible, and workable, from Restaurant Admin and every other branch.
 */
export class ComplaintRepository {
  public static getAll(): CustomerComplaint[] {
    return db.complaints.filter((c) => !c.deleted);
  }

  public static getById(id: string): CustomerComplaint | undefined {
    return db.complaints.find((c) => c.id === id && !c.deleted);
  }

  public static create(input: {
    /** Optional caller-chosen id, for a complaint derived from another record (see raiseLowRatingFollowUps). */
    id?: string;
    customerPhone?: string;
    customerName?: string;
    orderId?: string;
    branchId?: string | null;
    category: ComplaintCategory;
    description: string;
    priority?: ComplaintPriority;
    createdByName?: string;
  }): CustomerComplaint {
    const nextNumber = db.complaints.reduce((max, c) => Math.max(max, c.number || 0), 0) + 1;
    const now = new Date().toISOString();
    const complaint: CustomerComplaint = {
      id: input.id ?? generateUUID(),
      number: nextNumber,
      customerPhone: input.customerPhone,
      customerName: input.customerName,
      orderId: input.orderId,
      branchId: input.branchId ?? null,
      category: input.category,
      description: input.description,
      priority: input.priority || 'MEDIUM',
      status: 'NEW',
      createdByName: input.createdByName,
      createdAt: now,
      updatedAt: now
    };
    db.complaints.unshift(complaint);
    db.notify();
    return complaint;
  }

  private static touch(id: string, patch: Partial<CustomerComplaint>): CustomerComplaint | null {
    const complaint = db.complaints.find((c) => c.id === id && !c.deleted);
    if (!complaint) return null;
    Object.assign(complaint, patch, { updatedAt: new Date().toISOString() });
    db.notify();
    return complaint;
  }

  public static setStatus(id: string, status: ComplaintStatus): CustomerComplaint | null {
    return this.touch(id, { status, ...(status === 'RESOLVED' || status === 'CLOSED' ? { resolvedAt: new Date().toISOString() } : {}) });
  }

  public static setPriority(id: string, priority: ComplaintPriority): CustomerComplaint | null {
    return this.touch(id, { priority });
  }

  public static assign(id: string, userId: string, userName: string): CustomerComplaint | null {
    return this.touch(id, { assignedToUserId: userId, assignedToName: userName, status: 'OPEN' });
  }

  public static resolve(id: string, resolutionNotes: string): CustomerComplaint | null {
    return this.touch(id, { status: 'RESOLVED', resolutionNotes, resolvedAt: new Date().toISOString() });
  }

  public static update(id: string, patch: { category?: ComplaintCategory; description?: string; priority?: ComplaintPriority }): CustomerComplaint | null {
    return this.touch(id, patch);
  }

  public static delete(id: string): void {
    this.touch(id, { deleted: true });
  }

  public static forCustomer(phone: string): CustomerComplaint[] {
    return db.complaints.filter((c) => c.customerPhone === phone && !c.deleted);
  }
}

/**
 * Named, reusable audience filters -- built on the same MarketingRepository.getMatchingCustomers
 * evaluator a campaign already uses, so a saved segment and an ad-hoc campaign filter never
 * disagree about who's in it. Always dynamic: matching() re-runs the filter against live customer
 * data every call, never a frozen member list captured at creation time.
 */
export class SegmentRepository {
  public static getAll(): SavedCustomerSegment[] {
    return db.savedSegments.filter((s) => !s.deleted);
  }

  public static getById(id: string): SavedCustomerSegment | undefined {
    return db.savedSegments.find((s) => s.id === id && !s.deleted);
  }

  public static create(name: string, filter: CustomerSegmentFilter, description?: string): SavedCustomerSegment {
    const now = new Date().toISOString();
    const segment: SavedCustomerSegment = { id: generateUUID(), name, description, filter, createdAt: now, updatedAt: now };
    db.savedSegments.push(segment);
    db.notify();
    return segment;
  }

  public static update(id: string, patch: { name?: string; description?: string; filter?: CustomerSegmentFilter }): SavedCustomerSegment | null {
    const idx = db.savedSegments.findIndex((s) => s.id === id && !s.deleted);
    if (idx === -1) return null;
    db.savedSegments[idx] = { ...db.savedSegments[idx], ...patch, updatedAt: new Date().toISOString() };
    db.notify();
    return db.savedSegments[idx];
  }

  public static delete(id: string): void {
    const idx = db.savedSegments.findIndex((s) => s.id === id);
    if (idx === -1) return;
    db.savedSegments[idx] = { ...db.savedSegments[idx], deleted: true, updatedAt: new Date().toISOString() };
    db.notify();
  }

  /** Who is actually in this segment right now -- re-evaluated live, every call. */
  public static matching(segmentOrFilter: SavedCustomerSegment | CustomerSegmentFilter): CustomerAccount[] {
    const filter = 'filter' in segmentOrFilter ? segmentOrFilter.filter : segmentOrFilter;
    return MarketingRepository.getMatchingCustomers(filter);
  }
}

export class LicenseRepository {
  public static getLicense(): LicenseInfo {
    return db.license;
  }

  public static updateLicense(updates: Partial<LicenseInfo>): LicenseInfo {
    db.license = { ...db.license, ...updates };
    db.notify();
    return db.license;
  }

  /**
   * ENT-001 fix: the only license write path a production UI should ever call.
   * Takes data that has ALREADY been cryptographically verified elsewhere
   * (see @jamanvaar/business's applyLicenseCertificate, which verifies an
   * ECDSA-signed certificate issued by cloud/api before ever calling this) —
   * this method itself performs no verification, it only records where the
   * data came from so a support engineer can audit it later.
   */
  public static setVerifiedLicense(
    payload: { tier: PlanTier; entitlements: PlanEntitlements; expiresAt: string },
    meta: { source: 'cloud-sync' | 'offline-certificate' }
  ): LicenseInfo {
    const isPro = payload.tier === 'PRO';
    db.license = {
      ...db.license,
      tier: payload.tier,
      planName: isPro ? 'JAMANVAAR PRO' : 'JAMANVAAR CORE',
      price: isPro ? 7000 : 5000,
      status: 'ACTIVE',
      activatedAt: new Date().toISOString(),
      // security-audit LOW-04: the certificate's verified expiry used to be
      // accepted as a parameter and then silently dropped — the caller
      // cryptographically verified it, but nothing ever recorded it, so the
      // one piece of state that should have made an offline grant actually
      // time-limited never did anything.
      validUntil: payload.expiresAt,
      entitlements: payload.entitlements,
      verifiedAt: new Date().toISOString(),
      verificationSource: meta.source
    };
    db.notify();
    return db.license;
  }

  /**
   * Unverified, direct tier setter. Kept for test setup (exercising
   * EntitlementService logic in isolation needs a fast way to flip tiers) and
   * as the internal primitive `setVerifiedLicense` used to build on — but no
   * production UI should call this directly any more (see SEC-002/ENT-001:
   * this used to be reachable from three unauthenticated button handlers).
   */
  /**
   * Records the platform's (Super Admin's) operational QR controls locally.
   *
   * This is the missing half of the QR entitlement chain: the PLAN decides
   * whether QR ordering was sold to this restaurant, this decides whether the
   * platform is currently allowing it and within what limits. Every guest scan
   * is checked against it in QrOrderingRepository.verifyQrToken, so a Super
   * Admin disabling QR ordering blocks guests here even though the plan tier
   * is untouched.
   *
   * Only a verified cloud sync should call this. There is deliberately no
   * restaurant-facing write path — a restaurant admin cannot widen its own
   * limits, which is the whole point of the control block.
   */
  public static applyPlatformQrControl(
    control: Omit<PlatformQrControl, 'syncedAt'>,
    meta: { source: 'cloud-sync' | 'offline-certificate' }
  ): LicenseInfo {
    if (!Number.isFinite(control.maxActiveTables) || control.maxActiveTables < 0) {
      throw new Error('Platform QR control rejected: maxActiveTables must be a non-negative number.');
    }
    if (
      control.maxOrdersPerDay !== null &&
      (!Number.isFinite(control.maxOrdersPerDay) || control.maxOrdersPerDay < 0)
    ) {
      throw new Error('Platform QR control rejected: maxOrdersPerDay must be null or a non-negative number.');
    }

    db.license = {
      ...db.license,
      platformQrControl: {
        ...control,
        maxActiveTables: Math.floor(control.maxActiveTables),
        maxOrdersPerDay:
          control.maxOrdersPerDay === null ? null : Math.floor(control.maxOrdersPerDay),
        syncedAt: new Date().toISOString()
      },
      verificationSource: meta.source
    };
    db.notify();
    return db.license;
  }

  /** The platform control block currently in force, or undefined if never synced. */
  public static getPlatformQrControl(): PlatformQrControl | undefined {
    return db.license?.platformQrControl;
  }

  public static activatePlan(tier: 'CORE' | 'PRO', licenseKey?: string): LicenseInfo {
    const isPro = tier === 'PRO';
    const key = licenseKey || (isPro ? 'JAMAN-PRO-2026-AHM-8842-X' : 'JAMAN-CORE-2026-AHM-1104-X');

    db.license = {
      ...db.license,
      // POS audit Phase 1 #5: this is the UNVERIFIED setter -- verifiedAt/verificationSource
      // must be cleared, not carried over from a previous real setVerifiedLicense() write,
      // or a UI that trusts "verifiedAt present" as its only "this was actually checked"
      // signal could keep showing a stale real-looking verification after this ran.
      verifiedAt: undefined,
      verificationSource: undefined,
      tier,
      planName: isPro ? 'JAMANVAAR PRO' : 'JAMANVAAR CORE',
      price: isPro ? 7000 : 5000,
      licenseKey: key,
      status: 'ACTIVE',
      activatedAt: new Date().toISOString(),
      entitlements: {
        posTerminal: true,
        offlineBilling: true,
        dineInTakeawayDeliveryToken: true,
        menuManagement: true,
        foodCustomization: true,
        discountsAndGst: true,
        multiPaymentTenders: true,
        tableManagement: true,
        customerManagement: true,
        kotKdsRouting: true,
        receiptPrinting: true,
        shiftAndCashDrawer: true,
        salesAndGstReports: true,
        inventoryManagement: true,
        posAssistant: isPro,
        restaurantAdmin: true,
        captainApp: isPro,
        advancedCaptainReports: isPro,
        advancedServiceWorkflow: isPro,
        qrTableOrdering: isPro,
        selfOrderKiosk: isPro
      }
    };
    db.notify();
    return db.license;
  }
}

export class ComboRepository {
  public static getAllCombos(): ComboDeal[] {
    return db.combos;
  }

  public static getComboById(id: string): ComboDeal | undefined {
    return db.combos.find((c) => c.id === id);
  }

  public static createCombo(combo: Omit<ComboDeal, 'id'>): ComboDeal {
    const newCombo: ComboDeal = {
      id: `combo-${Date.now()}`,
      ...combo
    };
    db.combos.push(newCombo);
    db.notify();
    return newCombo;
  }

  public static updateCombo(id: string, updates: Partial<ComboDeal>): ComboDeal | null {
    const idx = db.combos.findIndex((c) => c.id === id);
    if (idx === -1) return null;
    db.combos[idx] = { ...db.combos[idx], ...updates };
    db.notify();
    return db.combos[idx];
  }

  public static toggleAvailability(id: string): boolean {
    const combo = db.combos.find((c) => c.id === id);
    if (combo) {
      combo.isAvailable = !combo.isAvailable;
      db.notify();
      return combo.isAvailable;
    }
    return false;
  }

  public static deleteCombo(id: string): boolean {
    const idx = db.combos.findIndex((c) => c.id === id);
    if (idx !== -1) {
      MenuRepository.deleteMenuItem(`combo-${id}`);
      db.combos.splice(idx, 1);
      ComboSync.recordDeletion(id); // so the deletion reaches the kiosks (BUG-130)
      db.notify();
      return true;
    }
    return false;
  }
}

/**
 * BUG-021/028: what a terminal adopts from the cloud when it activates against a real
 * restaurant. It REPLACES the seeded demo identity field by field — a restaurant with no
 * GSTIN ends up with none, rather than silently keeping the seed's fake 24ABCDE1234F1Z5 and
 * printing it on tax invoices.
 */
export class RestaurantIdentityRepository {
  /**
   * A real restaurant starts with none of the demo install's operations data (BUG-115): combos built
   * from dishes it does not have, demo coupon codes that would give real discounts, and a twelve-table
   * floor that is not its own. Called on first activation next to the menu/printer/inventory clears.
   */
  public static startFreshOperations(): void {
    db.combos = [];
    db.coupons = [];
    db.offers = [];
    db.tables = [];
    db.floorPlanStartedEmpty = true;
    // The demo combos and coupons were never this restaurant's: nothing about them is uploaded or deleted.
    ComboSync.reset();
    CouponSync.reset();
    // The tables are cleared too: without this reset each one would read as "deleted here" and be deleted for every device.
    TableSync.reset();
    resetEntitySyncCursors(['COMBO', 'COUPON', 'DINING_TABLE']);
    AuditRepository.log({
      action: 'DEMO_OPERATIONS_CLEARED_ON_ACTIVATION',
      category: 'SETTINGS',
      details: 'Demo combos, coupons, offers and tables cleared on first device activation.',
      username: 'System'
    });
    db.notify();
  }

  /**
   * For screens that only learn the restaurant's id and name (Restaurant Admin at sign-in): replaces
   * the demo branch once for this restaurant, and never touches the legal details already saved, or
   * a branch name the owner has since changed (BUG-110).
   */
  public static adoptBranch(restaurantId: string, name: string): void {
    if (db.outlet.restaurantId === restaurantId) return;
    db.outlet = { ...db.outlet, restaurantId, name, code: '', address: '', city: '', phone: '' };
    db.notify();
  }

  /**
   * Restaurant Admin at sign-in (BUG-158): takes the profile the platform holds for this restaurant. A detail is
   * replaced when it is blank or still the demo install's value (or when the restaurant itself changed); a detail
   * the owner has entered by hand is never overwritten. A detail the platform has none of stays blank, so a demo
   * GSTIN, address or phone can never be printed on a tax invoice.
   */
  public static syncProfile(profile: {
    id: string;
    name: string;
    legalName?: string | null;
    gstin?: string | null;
    fssaiNumber?: string | null;
    address?: string | null;
    city?: string | null;
    state?: string | null;
    phone?: string | null;
    showJamanAI?: boolean;
    businessDayCutoffHour?: number;
    digestEnabled?: boolean;
    digestHour?: number;
    operatingProfile?: Restaurant['operatingProfile'];
    branchOperatingProfile?: Restaurant['operatingProfile'] | null;
    branchId?: string | null;
    profileRevision?: string;
    branding?: Partial<Restaurant>;
  }): void {
    // Freeze missing historical attribution before a scheduled profile can change it.
    if (profile.operatingProfile || profile.branchOperatingProfile) {
      const historicalDay = (at: string) => { const canonical = BusinessDayRepository.getCanonicalBusinessDate(new Date(at)); return db.businessDays.find(day => day.businessDate === canonical.dateKey)?.id ?? canonical.dayId; };
      for (const order of db.orders) if (!order.businessDayId && Number.isFinite(new Date(order.createdAt).getTime())) {order.businessDayId = historicalDay(order.createdAt); order.syncStatus = 'SAVED_LOCALLY';}
      for (const shift of db.shifts) if (!shift.businessDayId && Number.isFinite(new Date(shift.openedAt).getTime())) shift.businessDayId = historicalDay(shift.openedAt);
    }
    const r = db.restaurant;
    const restaurantChanged = r.id !== profile.id;
    r.id = profile.id;
    if (profile.name) r.name = profile.name;
    // The owner's choice lives in the cloud and is the same on every terminal.
    if (typeof profile.showJamanAI === 'boolean') r.showJamanAI = profile.showJamanAI;
    if (Number.isInteger(profile.businessDayCutoffHour) && profile.businessDayCutoffHour! >= 0 && profile.businessDayCutoffHour! <= 23) r.businessDayCutoffHour = profile.businessDayCutoffHour;
    else if (restaurantChanged) r.businessDayCutoffHour = 5;
    if (typeof profile.digestEnabled === 'boolean') r.digestEnabled = profile.digestEnabled;
    if (Number.isInteger(profile.digestHour) && profile.digestHour! >= 0 && profile.digestHour! <= 23) r.digestHour = profile.digestHour;

    if (profile.operatingProfile) r.operatingProfile = profile.operatingProfile;
    if (profile.branchId && [db.outlet.id, KeyValueStore.get('jamanvaar_bound_branch_id')].includes(profile.branchId) && profile.branchOperatingProfile !== undefined) db.outlet.operatingProfile = profile.branchOperatingProfile ?? undefined;
    if (profile.profileRevision) r.profileRevision = profile.profileRevision;
    configureRestaurantTimezone(() => resolveOperatingProfile(db.restaurant, db.outlet).timezone);
    if (profile.branding) for (const key of ['tagline','logoUrl','phone','email','pincode','website','ownerName','managerName','footerText','primaryColor','secondaryColor','msmeNumber'] as const) {
      if (typeof profile.branding[key] === 'string') r[key] = profile.branding[key];
    }
    const fields: Array<'legalName' | 'gstin' | 'fssaiNumber' | 'address' | 'city' | 'state' | 'phone'> = ['legalName', 'gstin', 'fssaiNumber', 'address', 'city', 'state', 'phone'];
    for (const f of fields) {
      const current = r[f] ?? '';
      const isDemo = current !== '' && current === (SEED_RESTAURANT[f] ?? '');
      if ((profile.profileRevision && f in profile) || restaurantChanged || current === '' || isDemo) r[f] = profile[f] ?? '';
    }
    // Demo-only fields that have no platform counterpart: never leave another business's values behind.
    for (const f of ['email', 'website', 'tagline', 'msmeNumber', 'pincode', 'ownerName', 'managerName', 'footerText'] as const) {
      const current = r[f] ?? '';
      if (!profile.branding && (restaurantChanged ? current !== '' : current !== '' && current === (SEED_RESTAURANT[f] ?? ''))) r[f] = '';
    }

    db.outlet = { ...db.outlet, restaurantId: profile.id, address: r.address ?? '', city: r.city ?? '', state: r.state ?? '', phone: r.phone ?? '' };
    db.receiptConfig = {
      ...db.receiptConfig,
      restaurantName: r.name,
      address: r.address ?? '',
      phone: r.phone ?? '',
      gstin: r.gstin ?? '',
      fssaiNumber: r.fssaiNumber ?? ''
    };
    db.notify();
  }

  public static adopt(
    restaurantId: string,
    identity: { name?: string; gstin?: string | null; address?: string | null; phone?: string | null; fssaiNumber?: string | null }
  ): void {
    db.restaurant.id = restaurantId;
    if (identity.name) db.restaurant.name = identity.name;
    db.restaurant.gstin = identity.gstin || '';
    db.restaurant.address = identity.address || '';
    db.restaurant.phone = identity.phone || '';
    db.restaurant.fssaiNumber = identity.fssaiNumber || '';
    // B2-042: the cloud Restaurant record has no email/ownerName/managerName fields at all (checked
    // the schema — nothing to adopt a real value from), but the local seed's demo placeholders
    // ('hello@jamanvaar.com', 'Ramesh Patel', 'Pooja Shah') were surviving activation untouched and
    // ending up as real-looking prepared-by/approved-by signatory names on EOD/Z reports. Same
    // "blank rather than invent" treatment as gstin/address/phone above: there is no real value to
    // adopt, so these go empty until the restaurant's own owner types a real one in Settings.
    db.restaurant.email = '';
    db.restaurant.ownerName = '';
    db.restaurant.managerName = '';
    // The branch is the restaurant's own too: it used to stay the demo "Ahmedabad Flagship Store"
    // (with a demo code, address and phone) in every screen header (BUG-110). The id is kept so
    // tables and orders that point at it stay linked.
    db.outlet = {
      ...db.outlet,
      restaurantId,
      name: db.restaurant.name,
      code: '',
      address: db.restaurant.address,
      city: '',
      phone: db.restaurant.phone
    };
    db.notify();
    // ReceiptRepository.getConfig falls back to receiptConfig, which is seeded with the demo
    // identity too — blank it, or a missing field would resurface the demo value.
    db.receiptConfig = {
      ...db.receiptConfig,
      restaurantName: db.restaurant.name,
      address: db.restaurant.address,
      phone: db.restaurant.phone,
      gstin: db.restaurant.gstin,
      fssaiNumber: db.restaurant.fssaiNumber,
      // The demo install's footer thanked guests on behalf of the demo brand (BUG-125). A footer the
      // restaurant wrote itself is kept.
      thankYouMessage: /JAMANVAAR/i.test(db.receiptConfig.thankYouMessage ?? '')
        ? `Thank you for dining at ${db.restaurant.name}! Please visit again.`
        : db.receiptConfig.thankYouMessage,
      footerMessage: /Heritage|JAMANVAAR/i.test(db.receiptConfig.footerMessage ?? '') ? '' : db.receiptConfig.footerMessage
    };
    db.notify();
  }
}

export class ReceiptRepository {
  public static getConfig(): ReceiptConfig {
    // Restaurant Settings (db.restaurant) is the canonical source for
    // legal/branding fields — overlay them live so a receipt can never
    // print a stale/independently-seeded GSTIN, address or phone that
    // disagrees with what the owner actually saved (the "third
    // independently-hardcoded GSTIN" bug the QA audit found on the Kiosk).
    const restaurantName = db.restaurant.name || db.receiptConfig.restaurantName;
    // A stored "Thank you for dining at <name>!" that names some other restaurant is stale (left over from another
    // install's settings): it follows the restaurant's current name instead of printing a stranger's name on the bill.
    const thankYou = db.receiptConfig.thankYouMessage ?? '';
    const named = thankYou.match(/^Thank you for dining at (.+?)!/);
    const staleThankYou = Boolean(named && restaurantName && named[1].trim() !== restaurantName.trim());
    return {
      ...db.receiptConfig,
      restaurantName,
      address: db.restaurant.address || db.receiptConfig.address,
      phone: db.restaurant.phone || db.receiptConfig.phone,
      gstin: db.restaurant.gstin || db.receiptConfig.gstin,
      fssaiNumber: db.restaurant.fssaiNumber || db.receiptConfig.fssaiNumber,
      ...(resolveDefaultTaxGroup(db.taxGroups)?.isComposition ? { compositionScheme: true } : {}),
      thankYouMessage: staleThankYou ? `Thank you for dining at ${restaurantName}! Please visit again.` : db.receiptConfig.thankYouMessage
    };
  }

  public static updateConfig(updates: Partial<ReceiptConfig>): ReceiptConfig {
    // Derived from the GST setting on every read; storing it would make the synced settings invalid.
    const { compositionScheme: _derived, ...stored } = updates;
    db.receiptConfig = { ...db.receiptConfig, ...stored };
    KioskConfigurationRepository.markChanged();
    db.notify();
    return db.receiptConfig;
  }

  public static getAllRecords(): ReceiptRecord[] {
    return db.receiptRecords;
  }

  public static addRecord(record: ReceiptRecord): ReceiptRecord {
    db.receiptRecords.unshift(record);
    db.notify();
    return record;
  }

  /**
   * F21: a PRINT receipt record used to be written as `deliveryStatus: 'SENT'` the moment the
   * print job was queued, before the printer actually accepted it — a queue dispatch is not
   * hardware success. Call this once the print job's own real outcome ('PRINTED' or 'FAILED') is
   * known, so the receipt history reconciles with what actually happened at the printer.
   */
  public static updateRecordStatus(id: string, status: ReceiptRecord['deliveryStatus'], errorMessage?: string): ReceiptRecord | null {
    const record = db.receiptRecords.find((r) => r.id === id);
    if (!record) return null;
    record.deliveryStatus = status;
    if (status === 'SENT') record.sentAt = new Date().toISOString();
    if (errorMessage) record.errorMessage = errorMessage;
    db.notify();
    return record;
  }
}

export class ShiftRepository {
  public static getShiftOrders(shift?: ShiftRecord, orders: Order[] = db.orders): Order[] {
    if (!shift) return [];
    const openTime = new Date(shift.openedAt).getTime();
    const closeTime = shift.closedAt ? new Date(shift.closedAt).getTime() : Infinity;

    return orders.filter((o) => {
      // 1. Direct shift ID tagging
      if (o.shiftId) return o.shiftId === shift.id;
      // Legacy untagged orders may only fall back to time within the same register.
      if (o.kioskId && o.kioskId !== shift.posId) return false;

      // 2. Timestamp within shift window AND matching same calendar day
      const orderTime = new Date(o.createdAt).getTime();
      if (isNaN(orderTime)) return false;

      const inWindow = orderTime >= openTime && orderTime <= closeTime;
      if (!inWindow) return false;

      return true;
    });
  }

  public static getShiftMetrics(shift?: ShiftRecord, orders: Order[] = db.orders) {
    if (!shift) {
      return {
        totalOrders: 0,
        totalSales: 0,
        totalDiscounts: 0,
        totalCashSales: 0,
        totalUpiSales: 0,
        totalCardSales: 0,
        expectedCash: 0,
        completedOrders: [] as Order[]
      };
    }

    if (shift.status === 'CLOSED') return { totalOrders: shift.totalOrders, totalSales: shift.totalSales, totalDiscounts: shift.totalDiscounts ?? 0, totalCashSales: shift.totalCashSales, totalUpiSales: shift.totalUpiSales, totalCardSales: shift.totalCardSales, expectedCash: shift.expectedCash, completedOrders: this.getShiftOrders(shift, orders) };
    const shiftOrders = this.getShiftOrders(shift, orders);
    const completedOrders = shiftOrders.filter(o => orderPaymentPosition(o).collectedPaise > 0);

    let totalSales = 0;
    let totalDiscounts = 0;
    let totalCashSales = 0;
    let totalUpiSales = 0;
    let totalCardSales = 0;

    if (completedOrders.length > 0) {
      completedOrders.forEach((o) => {
        const journalRefunds = (o.refundEvents ?? []).reduce((sum, event) => sum + event.amountPaise / 100, 0);
        const refunded = Math.max(0, Math.min(o.totalAmount, (o.refundAmount ?? (o.paymentStatus === 'REFUNDED' ? o.totalAmount : 0)) - journalRefunds));
        const position = orderPaymentPosition({ ...o, refundAmount: refunded });
        totalSales += position.netCollectedPaise / 100;
        totalDiscounts += o.discountAmount || 0;

        const tenders = position.netTenders;
        totalCashSales += tenders.cash;
        totalUpiSales += tenders.upi;
        totalCardSales += tenders.card;
      });
    } else if (shiftOrders.length === 0 && (shift.totalSales > 0 || shift.totalCashSales > 0 || shift.totalOrders > 0)) {
      // Preserve shift's manually assigned / historical totals if order array is empty
      totalSales = shift.returnBaseSales ?? shift.totalSales ?? 0;
      totalDiscounts = shift.totalDiscounts || 0;
      totalCashSales = shift.totalCashSales || 0;
      totalUpiSales = shift.totalUpiSales || 0;
      totalCardSales = shift.totalCardSales || 0;
    }

    const movements = this.getCashMovements(shift.id);
    const registerReturns = orders.flatMap(order => order.refundEvents ?? []).filter(event => event.payingShiftId === shift.id);
    totalSales = Math.round((totalSales - registerReturns.reduce((sum,event) => sum + event.amountPaise / 100,0)) * 100) / 100;
    const totalCashIn = movements.filter((m) => m.type === 'CASH_IN').reduce((sum, m) => sum + m.amount, 0);
    const totalCashOut = movements.filter((m) => m.type === 'CASH_OUT').reduce((sum, m) => sum + m.amount, 0);

    const expectedCash = (shift.openingCash || 0) + totalCashSales + totalCashIn - totalCashOut;

    return {
      totalOrders: shiftOrders.length > 0 ? completedOrders.length : shift.totalOrders || 0,
      totalSales,
      totalDiscounts,
      totalCashSales,
      totalUpiSales,
      totalCardSales,
      expectedCash,
      completedOrders
    };
  }

  public static getActiveShift(posId?: string): ShiftRecord | undefined {
    const terminal = posId ?? (typeof localStorage !== 'undefined' ? getTerminalId('POS') : undefined);
    const shift = db.shifts.find((s) => s.status === 'OPEN' && (!terminal || s.posId === terminal))
      ?? (posId === undefined && db.shifts.filter(s => s.status === 'OPEN').length === 1 ? db.shifts.find(s => s.status === 'OPEN' && s.posId === 'POS-01') : undefined);
    if (shift) {
      const metrics = this.getShiftMetrics(shift, db.orders);
      shift.totalOrders = metrics.totalOrders;
      shift.totalSales = metrics.totalSales;
      shift.totalDiscounts = metrics.totalDiscounts;
      shift.totalCashSales = metrics.totalCashSales;
      shift.totalUpiSales = metrics.totalUpiSales;
      shift.totalCardSales = metrics.totalCardSales;
      shift.expectedCash = metrics.expectedCash;
    }
    return shift;
  }

  public static getAllShifts(): ShiftRecord[] {
    return [...db.shifts].sort((a, b) => new Date(b.openedAt).getTime() - new Date(a.openedAt).getTime());
  }

  public static openShift(cashierId: string, cashierName: string, openingCash: number, posId: string = getTerminalId('POS'), notes?: string): ShiftRecord {
    if (!cashierId || !Number.isFinite(openingCash) || openingCash < 0) throw new Error('Enter an authenticated cashier and a valid opening cash amount.');
    const current = this.getActiveShift(posId);
    if (current) throw new Error('Count and close this register’s current shift before opening another.');

    const newShift: ShiftRecord = {
      businessDayId: BusinessDayRepository.getActiveBusinessDay().id,
      id: `shift-${generateUUID()}`,
      // B2-046: the header/shift views used to display `activeShift.id.slice(-2)` — the last two
      // digits of this millisecond timestamp — as "Active Shift #58", which looks like a
      // sequence number but is really just whatever the clock happened to read. This is a real
      // count: this device's Nth shift ever opened, starting at #1 on a fresh restaurant.
      shiftNumber: db.shifts.filter(s => s.posId === posId).length + 1,
      posId,
      cashierId,
      cashierName,
      openedAt: new Date().toISOString(),
      status: 'OPEN',
      openingCash,
      expectedCash: openingCash,
      totalCashSales: 0,
      totalUpiSales: 0,
      totalCardSales: 0,
      totalSales: 0,
      totalDiscounts: 0,
      totalOrders: 0,
      notes: notes || `Shift opened with float ₹${openingCash}`
    };

    db.shifts.unshift(newShift);
    const day = db.businessDays.find(d => d.id === newShift.businessDayId);
    if (day) {
      const registerFloats = new Map<string,number>();
      const shifts = db.shifts.filter(s => s.businessDayId === day.id).sort((a,b) => a.openedAt.localeCompare(b.openedAt) || (a.shiftNumber ?? 0) - (b.shiftNumber ?? 0));
      for (const shift of shifts) if (!registerFloats.has(shift.posId)) registerFloats.set(shift.posId,shift.openingCash);
      day.openingCash = [...registerFloats.values()].reduce((sum,cash) => sum+cash,0);
    }
    AuditRepository.log({
      action: 'SHIFT_OPEN',
      category: 'AUTH',
      details: `Shift opened by ${cashierName} on ${posId} with opening cash ₹${openingCash}`,
      username: cashierName
    });

    db.notify();
    return newShift;
  }

  public static closeShift(shiftId: string, actualCash: number, notes?: string, closedBy?: string): ShiftRecord | null {
    const shift = db.shifts.find((s) => s.id === shiftId);
    if (!shift) return null;
    if (shift.status !== 'OPEN') throw new Error('This register shift is already closed.');
    if (!Number.isFinite(actualCash) || actualCash < 0) throw new Error('Enter a valid counted cash amount.');
    const metrics = this.getShiftMetrics(shift, db.orders);
    if (Math.abs(actualCash - metrics.expectedCash) >= 0.005 && !notes?.trim()) throw new Error('Explain the cash discrepancy before closing.');
    shift.status = 'CLOSED';
    shift.closedAt = new Date().toISOString();
    shift.totalOrders = metrics.totalOrders;
    shift.totalSales = metrics.totalSales;
    shift.totalDiscounts = metrics.totalDiscounts;
    shift.totalCashSales = metrics.totalCashSales;
    shift.totalUpiSales = metrics.totalUpiSales;
    shift.totalCardSales = metrics.totalCardSales;
    shift.expectedCash = metrics.expectedCash;
    shift.actualCash = actualCash;
    shift.closingCash = actualCash;
    shift.cashVariance = actualCash - shift.expectedCash;
    if (notes) shift.notes = `${shift.notes || ''} | Closing: ${notes}`;

    AuditRepository.log({
      action: 'SHIFT_CLOSE',
      category: 'AUTH',
      details: `Shift ${shiftId} closed by ${closedBy || shift.cashierName}. Expected ₹${shift.expectedCash}, Actual ₹${actualCash}, Variance ₹${shift.cashVariance}`,
      username: closedBy || shift.cashierName
    });

    db.notify();
    return shift;
  }

  /**
   * B2-046: a Cash Out used to be applied unconditionally, with nothing checking it against what
   * was actually in the drawer — a cashier could record taking out ₹9,000 against a ₹6,000
   * drawer with no warning, no manager approval, and no "exceeds drawer" refusal, driving
   * `expectedCash` negative. That negative expected figure then made the Close Shift variance
   * ("counted − expected") look backwards — an empty drawer read as "+₹3,000 OVER" — even though
   * that formula is arithmetically correct; the real bug was letting the input go negative in
   * the first place. Capping Cash Out at the current drawer balance here means `expectedCash`
   * can never go negative, so the variance calculation downstream never produces a nonsensical
   * reading again — one root-cause fix instead of patching the display math separately.
   * Returns null (nothing recorded, nothing mutated) on a rejected movement — never negative,
   * never zero/blank, never CASH_OUT beyond the drawer's current expected cash — so the caller
   * can show a real error instead of a silent no-op.
   */
  public static addCashMovement(shiftId: string, type: 'CASH_IN' | 'CASH_OUT', amount: number, reason: string, cashierName: string, authorizedBy?: string): CashMovement | null {
    if (!Number.isFinite(amount) || amount <= 0) return null;
    const shift = db.shifts.find((s) => s.id === shiftId);
    if (!shift || shift.status !== 'OPEN') return null;
    if (type === 'CASH_OUT' && amount > shift.expectedCash) return null;

    const movement: CashMovement = {
      id: `csh-${Date.now()}`,
      shiftId,
      type,
      amount,
      reason,
      cashierName,
      authorizedBy,
      timestamp: new Date().toISOString()
    };

    db.cashMovements.unshift(movement);

    if (type === 'CASH_IN') {
      shift.expectedCash += amount;
    } else {
      shift.expectedCash -= amount;
    }

    AuditRepository.log({
      action: type,
      category: 'PAYMENT',
      details: `${type} ₹${amount} by ${cashierName}. Reason: ${reason} (Authorized: ${authorizedBy || 'Self'})`,
      username: cashierName
    });

    db.notify();
    return movement;
  }

  public static getCashMovements(shiftId?: string): CashMovement[] {
    if (shiftId) {
      return db.cashMovements.filter((m) => m.shiftId === shiftId);
    }
    return db.cashMovements;
  }
}

const KOT_STATUS_RANK: Record<KOTRecord['status'], number> = { PENDING: 0, ACCEPTED: 1, PREPARING: 1, READY: 2, SERVED: 3, CANCELLED: 4 };

const PRE_READY_ORDER_STATUSES: ReadonlyArray<OrderStatus> = ['NEW', 'DRAFT', 'CREATED', 'ACCEPTED', 'CONFIRMED', 'ACKNOWLEDGED', 'KITCHEN_ACCEPTED', 'PREPARING'];

/**
 * The order's own status follows the kitchen (BUG-152): once every dish on an open order is ready (or already
 * served) the order reads READY instead of staying PREPARING until it is paid, and it goes back to PREPARING
 * if a new round of dishes is added. Paid, cancelled and refunded orders are never touched.
 */
function followKitchenStage(order: Order): void {
  const status = order.orderStatus;
  // A cancelled dish is not waiting for the kitchen.
  const lines = order.items.filter((i) => i.kitchenStatus !== 'CANCELLED');
  if (lines.length === 0) return;
  const allReady = lines.every((i) => i.kitchenStatus === 'READY' || i.kitchenStatus === 'SERVED');
  if (allReady && PRE_READY_ORDER_STATUSES.includes(status)) order.orderStatus = 'READY';
  else if (!allReady && status === 'READY') order.orderStatus = 'PREPARING';
}

/** The order moves forward to READY when every live dish is ready. It is never moved back: the cloud refuses an order going backwards. */
function advanceOrderStage(order: Order): void {
  const lines = order.items.filter((i) => i.kitchenStatus !== 'CANCELLED');
  if (lines.length === 0) return;
  const allReady = lines.every((i) => i.kitchenStatus === 'READY' || i.kitchenStatus === 'SERVED');
  if (allReady && PRE_READY_ORDER_STATUSES.includes(order.orderStatus)) order.orderStatus = 'READY';
}

/** The order line(s) a ticket line cooks: the exact line when the ticket knows it, otherwise every line of that dish. */
function linesForKotItem(order: Order, item: KOTItem): OrderItem[] {
  if (item.orderItemId) {
    const line = order.items.find((i) => i.id === item.orderItemId);
    return line ? [line] : [];
  }
  return order.items.filter((oi) => oi.menuItemId === item.menuItemId);
}

const ORDER_SETTLED: ReadonlyArray<string> = ['COMPLETED', 'CANCELLED', 'REFUNDED'];

/** Tickets made before per-dish status kept every dish at the ticket's own status; bring the dishes in line before working per dish. */
function normalizeTicketItems(kot: KOTRecord): void {
  const floor = kitchenRank(kot.status);
  if (floor < 2 || floor > 3) return;
  kot.items.forEach((i) => {
    if (kitchenRank(i.status) < floor) i.status = kot.status;
  });
}

/** Sets the ticket's own status (and timestamps) from what its dishes say. */
function refreshTicketFromItems(kot: KOTRecord): void {
  const derived = deriveTicketStatus(kot.items.map((i) => i.status));
  if (!derived) return;
  const now = new Date().toISOString();
  kot.status = derived;
  if (derived === 'PREPARING') {
    kot.readyAt = undefined;
    kot.servedAt = undefined;
  } else if (derived === 'READY') {
    if (!kot.readyAt) kot.readyAt = now;
    kot.servedAt = undefined;
  } else if (derived === 'SERVED') {
    if (!kot.readyAt) kot.readyAt = now;
    if (!kot.servedAt) kot.servedAt = now;
  }
}

export class KOTRepository {
  public static getAllKOTs(): KOTRecord[] {
    return [...db.kots].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  public static getKOTsForOrder(orderId: string): KOTRecord[] {
    return db.kots.filter((k) => k.orderId === orderId);
  }

  public static generateKOT(params: {
    orderId: string;
    orderNumber: string;
    tokenNumber: string;
    tableNumber?: string;
    orderType: OrderType;
    items: KOTItem[];
    station?: string;
    type?: KOTType;
    cashierName: string;
    serverName?: string;
    orderNotes?: string;
    pickupAt?:string;pickupTimezone?:string;
    /** When set, ticket ids and numbers derive from these instead of the clock and local counters (see qrKotIdentity). */
    idBase?: string;
    numberBase?: string;
  }): KOTRecord[] {
    return db.transaction(() => this.generateKOTInner(params));
  }

  private static generateKOTInner(params: {
    orderId: string;
    orderNumber: string;
    tokenNumber: string;
    tableNumber?: string;
    orderType: OrderType;
    items: KOTItem[];
    station?: string;
    type?: KOTType;
    cashierName: string;
    serverName?: string;
    orderNotes?: string;
    pickupAt?:string;pickupTimezone?:string;
    /** When set, ticket ids and numbers derive from these instead of the clock and local counters (see qrKotIdentity). */
    idBase?: string;
    numberBase?: string;
  }): KOTRecord[] {
    const existingKots = this.getKOTsForOrder(params.orderId);
    const isFirst = existingKots.length === 0;
    const kotType: KOTType = params.type || (isFirst ? 'FIRST' : 'ADDITIONAL');

    // Group items by Kitchen Station (e.g., 'Main Kitchen', 'Tandoor', 'Bar', 'Dessert')
    const stationMap: Record<string, KOTItem[]> = {};
    params.items.forEach((item) => {
      const rawStation = item.kitchenStation || 'Main Kitchen';
      const st = KitchenStationRepository.resolve(rawStation)?.name || rawStation;
      if (!stationMap[st]) stationMap[st] = [];
      stationMap[st].push(item);
    });

    const generated: KOTRecord[] = [];
    const highestKotNum = db.kots.reduce((max, k) => {
      const num = parseInt(k.kotNumber.replace(/\D/g, ''), 10);
      return !isNaN(num) && num > max ? num : max;
    }, 0);

    let nextKotSeq = highestKotNum + 1;

    const stationNames = Object.keys(stationMap).sort();
    Object.entries(stationMap).forEach(([stationName, stationItems]) => {
      const stationSlug = stationName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const fixedId = params.idBase ? (stationNames.length > 1 ? `${params.idBase}-${stationSlug}` : params.idBase) : undefined;
      // Deterministic tickets are idempotent: a device that already has this exact ticket does not make another.
      if (fixedId && db.kots.some((k) => k.id === fixedId)) return;
      const kotRecord: KOTRecord = {
        id: fixedId ?? `kot-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
        kotNumber: (() => {
          if (params.numberBase) return stationNames.length > 1 ? `${params.numberBase}-${stationNames.indexOf(stationName) + 1}` : params.numberBase;
          const allocated = NumberAllocator.next('KOT');
          if (allocated) return allocated;
          return `KOT-${String(nextKotSeq).padStart(2, '0')}`;
        })(),
        orderId: params.orderId,
        orderNumber: params.orderNumber,
        tokenNumber: params.tokenNumber,
        tableNumber: params.tableNumber,
        orderType: params.orderType,
        station: stationName,
        stationId: KitchenStationRepository.resolve(stationName)?.id,
        type: kotType,
        items: stationItems,
        cashierName: params.cashierName,
        serverName: params.serverName,
        createdAt: new Date().toISOString(),
        printed: true,
        status: 'PREPARING',
        pickupAt:params.pickupAt,pickupTimezone:params.pickupTimezone,
        orderNotes: params.orderNotes
      };

      nextKotSeq++;
      db.kots.unshift(kotRecord);
      generated.push(kotRecord);
      // The real send time lives on the order line too, so it reaches every device and the prep-time report.
      const sentOrder = db.orders.find((o) => o.id === params.orderId);
      if (sentOrder) stationItems.forEach((item) => linesForKotItem(sentOrder, item).forEach((l) => { if (!l.sentAt) l.sentAt = kotRecord.createdAt; }));
    });

    AuditRepository.log({
      action: 'KOT_GENERATED',
      category: 'ORDER',
      details: `Generated ${generated.length} KOTs for Order #${params.orderNumber} (Table ${params.tableNumber || 'Token #' + params.tokenNumber})`,
      username: params.cashierName
    });

    db.notify();
    return generated;
  }

  public static updateKOTStatus(kotId: string, status: KOTRecord['status']): KOTRecord | null {
    const kot = db.kots.find((k) => k.id === kotId);
    if (!kot) return null;
    kot.status = status;
    // Stamp real completion timestamps so kitchen-performance reports can
    // compute an actual average prep time instead of guessing one.
    if (status === 'READY' && !kot.readyAt) {
      kot.readyAt = new Date().toISOString();
    }
    if (status === 'SERVED' && !kot.servedAt) {
      kot.servedAt = new Date().toISOString();
    }

    // Mirror onto the parent Order so the cloud sync bridge — which reads
    // Order.items[].kitchenStatus, not db.kots — actually sees a kitchen-side
    // status change. KOT items and Order items are separate id spaces (see
    // posStore.ts's sendKOT, which mints them independently), so the match
    // has to go through menuItemId rather than id.
    // Keep the ticket's dishes in step with the ticket (a cancelled dish stays cancelled).
    kot.items.forEach((i) => {
      if (i.status !== 'CANCELLED') i.status = status;
      if (status === 'READY' && !i.readyAt && i.status === 'READY') i.readyAt = new Date().toISOString();
    });

    const order = db.orders.find((o) => o.id === kot.orderId);
    if (order) {
      kot.items.forEach((item) => {
        linesForKotItem(order, item).forEach((oi) => {
          if (oi.kitchenStatus !== 'CANCELLED') {
            oi.kitchenStatus = status as OrderItem['kitchenStatus'];
            if ((status === 'READY' || status === 'SERVED') && !oi.readyAt) oi.readyAt = kot.readyAt ?? new Date().toISOString();
          }
        });
      });
      followKitchenStage(order);
      order.updatedAt = new Date().toISOString();
      order.syncStatus = 'SAVED_LOCALLY';
    }

    db.notify();
    return kot;
  }

  /**
   * The cook marks ONE dish on a ticket. When it is the last dish to reach a stage the ticket follows (READY, SERVED).
   * Moving a dish backwards (undo) is allowed until the order is settled; it carries a higher revision so it beats any
   * older copy on other devices. A cancelled dish cannot be changed.
   */
  public static setItemStatus(kotId: string, kotItemId: string, status: 'PREPARING' | 'READY' | 'SERVED'): boolean {
    const kot = db.kots.find((k) => k.id === kotId);
    const item = kot?.items.find((i) => i.id === kotItemId);
    if (!kot || !item || item.status === 'CANCELLED' || kot.status === 'CANCELLED') return false;
    const order = db.orders.find((o) => o.id === kot.orderId);

    normalizeTicketItems(kot);
    const backwards = kitchenRank(status) < kitchenRank(item.status);
    if (backwards && order && ORDER_SETTLED.includes(order.orderStatus)) return false;
    if (status === item.status) return true;

    const lines = order ? linesForKotItem(order, item) : [];
    let rev = item.rev ?? 0;
    if (backwards) rev = Math.max(rev, ...lines.map((l) => l.statusRev ?? 0)) + 1;

    const now = new Date().toISOString();
    item.status = status;
    item.rev = rev;
    if (status === 'READY') item.readyAt = now;
    else if (status === 'PREPARING') item.readyAt = undefined;
    lines.forEach((l) => {
      if (l.kitchenStatus === 'CANCELLED') return;
      l.kitchenStatus = status;
      if (backwards) l.statusRev = rev;
      if (status === 'READY') l.readyAt = now;
      else if (status === 'PREPARING') l.readyAt = undefined;
    });

    refreshTicketFromItems(kot);
    if (order) {
      advanceOrderStage(order);
      order.updatedAt = now;
      order.syncStatus = 'SAVED_LOCALLY';
    }
    db.notify();
    return true;
  }

  /** Brings a whole ticket back to cooking (Ready or Served by mistake). Refused once the order is settled or the ticket cancelled. */
  public static recallKot(kotId: string): boolean {
    const kot = db.kots.find((k) => k.id === kotId);
    if (!kot || kot.status === 'CANCELLED') return false;
    const order = db.orders.find((o) => o.id === kot.orderId);
    if (order && ORDER_SETTLED.includes(order.orderStatus)) return false;
    normalizeTicketItems(kot);
    let moved = false;
    kot.items.forEach((i) => {
      if (i.status !== 'CANCELLED' && kitchenRank(i.status) >= 2 && KOTRepository.setItemStatus(kot.id, i.id, 'PREPARING')) moved = true;
    });
    if (!moved && (kot.status === 'READY' || kot.status === 'SERVED')) {
      // A ticket with no dishes to move still comes back.
      kot.status = 'PREPARING';
      kot.readyAt = undefined;
      kot.servedAt = undefined;
      db.notify();
      return true;
    }
    return moved;
  }

  /**
   * Cancels one dish that was already sent. The line stays on the order at no charge (so the kitchen screen and the bill agree
   * and nothing can bring it back), marked CANCELLED with its reason. The caller re-prices the order from the live lines.
   * Returns the order, or null when the dish is unknown, already served or already cancelled.
   */
  public static cancelOrderLine(orderId: string, orderItemId: string, reason: string, actorName?: string): Order | null {
    const order = db.orders.find((o) => o.id === orderId);
    const line = order?.items.find((i) => i.id === orderItemId);
    if (!order || !line || line.kitchenStatus === 'CANCELLED' || line.kitchenStatus === 'SERVED') return null;
    if (ORDER_SETTLED.includes(order.orderStatus)) return null;

    const was = { name: line.name, quantity: line.quantity, amount: line.totalPrice };
    const rev = (line.statusRev ?? 0) + 1;
    line.kitchenStatus = 'CANCELLED';
    line.statusRev = rev;
    line.cancelReason = reason.slice(0, 120);
    line.cancelledAmount = was.amount;
    line.cancelledBy = (actorName || 'Staff').slice(0, 120);
    line.cancelledAt = new Date().toISOString();
    line.unitPrice = 0;
    line.totalPrice = 0;

    for (const kot of db.kots.filter((k) => k.orderId === order.id)) {
      const item = kot.items.find((i) => i.orderItemId === line.id) ?? (kot.items.every((i) => !i.orderItemId) ? kot.items.find((i) => i.menuItemId === line.menuItemId && i.status !== 'SERVED' && i.status !== 'CANCELLED') : undefined);
      if (!item) continue;
      item.status = 'CANCELLED';
      item.rev = rev;
      item.cancelReason = line.cancelReason;
      refreshTicketFromItems(kot);
    }

    if (order.items.every((i) => i.kitchenStatus === 'CANCELLED')) order.orderStatus = 'CANCELLED';
    order.updatedAt = new Date().toISOString();
    order.syncStatus = 'SAVED_LOCALLY';
    AuditRepository.log({
      action: 'ORDER_ITEM_CANCELLED',
      category: 'ORDER',
      details: `Cancelled ${was.quantity} x ${was.name} (₹${was.amount}) on order #${order.orderNumber}: ${line.cancelReason}`,
      username: actorName || 'Staff'
    });
    db.notify();
    return order;
  }

  /**
   * Kitchen tickets are kept per device, but the order they belong to is synced. When an order
   * arrives with its dishes marked ready or served — or the whole order was completed or cancelled
   * at another terminal — this brings this device's tickets in line (BUG-098/113). Tickets only ever
   * move forward, so an older copy of an order cannot un-cook a dish. Returns how many changed.
   */
  public static reconcileWithOrders(): number {
    let changed = 0;
    const now = new Date().toISOString();
    for (const kot of db.kots) {
      if (kot.status === 'CANCELLED') continue;
      const order = db.orders.find((o) => o.id === kot.orderId);
      if (!order) continue;

      if (order.orderStatus === 'CANCELLED') {
        kot.status = 'CANCELLED';
        kot.items.forEach((i) => { i.status = 'CANCELLED'; });
        changed += 1;
        continue;
      }
      // A paid counter bill can be financially completed while its submitted dishes are still cooking.
      // Kitchen completion comes from item-level served states, not from payment settlement.
      const submittedUnserved = order.items.some(item => item.sentAt && !['SERVED', 'CANCELLED'].includes(item.kitchenStatus ?? 'PENDING'));
      if ((order.orderStatus === 'COMPLETED' && !submittedUnserved) || order.orderStatus === 'REFUNDED') {
        if (kot.status !== 'SERVED') {
          kot.status = 'SERVED';
          if (!kot.readyAt) kot.readyAt = now;
          if (!kot.servedAt) kot.servedAt = now;
          kot.items.forEach((i) => { if (i.status !== 'CANCELLED') i.status = 'SERVED'; });
          changed += 1;
        }
        continue;
      }

      // Each dish takes the state of the order line it cooks. A line with a higher revision (an undo or a cancellation on
      // another device) replaces the ticket's copy even when that moves it backwards; otherwise dishes only move forward.
      let touched = false;
      let movedBack = false;
      for (const item of kot.items) {
        const lines = linesForKotItem(order, item);
        if (lines.length === 0) continue;
        let remote: { status?: string; rev?: number };
        if (item.orderItemId) {
          remote = { status: lines[0].kitchenStatus, rev: lines[0].statusRev };
        } else {
          // Older tickets: all lines of the dish must agree before the ticket line moves (and only ever forward).
          const every = (pred: (s: string | undefined) => boolean) => lines.every((l) => pred(l.kitchenStatus));
          remote = { status: every((s) => s === 'CANCELLED') ? 'CANCELLED' : every((s) => s === 'SERVED') ? 'SERVED' : every((s) => s === 'READY' || s === 'SERVED') ? 'READY' : undefined };
        }
        if (!remote.status) continue;
        const merged = resolveKitchenState({ status: item.status, rev: item.rev }, remote);
        if (merged.status === item.status && merged.rev === (item.rev ?? 0)) continue;
        if (kitchenRank(merged.status) < kitchenRank(item.status)) movedBack = true;
        item.status = merged.status as KOTItem['status'];
        item.rev = merged.rev;
        if (item.status === 'READY' && !item.readyAt) item.readyAt = lines[0].readyAt ?? now;
        if (item.status === 'PREPARING') item.readyAt = undefined;
        if (item.status === 'CANCELLED' && lines[0].cancelReason) item.cancelReason = lines[0].cancelReason;
        touched = true;
      }
      if (!touched) continue;
      const before = kot.status;
      const derived = deriveTicketStatus(kot.items.map((i) => i.status));
      if (derived && derived !== before && (movedBack || KOT_STATUS_RANK[derived] > KOT_STATUS_RANK[before])) {
        refreshTicketFromItems(kot);
        if (kot.status === 'SERVED') kot.items.forEach((i) => { if (i.status !== 'CANCELLED') i.status = 'SERVED'; });
      }
      changed += 1;
    }
    if (changed > 0) db.notify();
    return changed;
  }

  /** Dishes the kitchen has finished and nobody has taken to the table yet, one entry per dish. */
  public static getFoodReadyItems(): FoodReadyItem[] {
    const nowMs = Date.now();
    const ready: FoodReadyItem[] = [];
    for (const kot of db.kots) {
      if (!kot.tableNumber || kot.status === 'CANCELLED' || kot.status === 'SERVED') continue;
      for (const item of kot.items) {
        if (item.status === 'SERVED' || item.status === 'CANCELLED') continue;
        // A dish counts as ready when the cook marked it, or when its whole ticket is ready (older tickets).
        if (item.status !== 'READY' && kot.status !== 'READY') continue;
        const readyAt = item.readyAt || kot.readyAt || kot.createdAt;
        ready.push({
          id: `${kot.id}:${item.id}`,
          kotId: kot.id,
          kotNumber: kot.kotNumber,
          orderId: kot.orderId,
          orderNumber: kot.orderNumber,
          tableNumber: kot.tableNumber,
          itemId: item.id,
          dishName: item.name,
          quantity: item.quantity,
          modifiers: (item.modifiers || []).map((m) => m.optionName),
          specialInstructions: item.specialInstructions,
          station: kot.station,
          readyAt,
          elapsedSeconds: Math.max(0, Math.round((nowMs - new Date(readyAt).getTime()) / 1000)),
          isServed: false
        });
      }
    }
    return ready;
  }

  /** The waiter took one dish to the table. When it was the last dish the whole ticket is served. */
  public static markItemServed(kotId: string, kotItemId: string): boolean {
    const kot = db.kots.find((k) => k.id === kotId);
    const item = kot?.items.find((i) => i.id === kotItemId);
    if (!kot || !item) return false;
    if (item.status === 'CANCELLED') return false;
    return KOTRepository.setItemStatus(kotId, kotItemId, 'SERVED');
  }

  public static markKotServed(kotId: string): boolean {
    const kot = db.kots.find((k) => k.id === kotId);
    if (!kot) return false;
    kot.items.forEach((i) => { if (i.status !== 'CANCELLED') i.status = 'SERVED'; });
    KOTRepository.updateKOTStatus(kot.id, 'SERVED');
    return true;
  }
}

export class HeldOrderRepository {
  public static getAllHeld(): HeldOrder[] {
    return [...db.heldOrders].sort((a, b) => new Date(b.heldAt).getTime() - new Date(a.heldAt).getTime());
  }

  public static holdOrder(order: Partial<HeldOrder>): HeldOrder {
    const held: HeldOrder = {
      id: `held-${Date.now()}`,
      label: order.label || `Held Cart #${db.heldOrders.length + 1}`,
      orderType: order.orderType || 'DINE_IN',
      tableNumber: order.tableNumber,
      ...(order.tableDraft ? { tableDraft: true } : {}),
      ...(order.runningOrderId ? { runningOrderId: order.runningOrderId } : {}),
      customerName: order.customerName,
      customerPhone: order.customerPhone,
      cart: order.cart!,
      totalAmount: order.totalAmount || order.cart?.totalPayable || 0,
      itemCount: order.itemCount || order.cart?.items?.length || 0,
      heldAt: new Date().toISOString(),
      cashierName: order.cashierName || 'Cashier',
      notes: order.notes
    };

    db.heldOrders.unshift(held);
    AuditRepository.log({
      action: 'ORDER_HOLD',
      category: 'ORDER',
      details: `Order held (${held.label}) with ${held.itemCount} items amounting to ₹${held.totalAmount}`,
      username: held.cashierName
    });

    db.notify();
    return held;
  }

  public static recallOrder(id: string): HeldOrder | null {
    const idx = db.heldOrders.findIndex((h) => h.id === id);
    if (idx === -1) return null;
    const [recalled] = db.heldOrders.splice(idx, 1);
    AuditRepository.log({
      action: 'ORDER_RECALL',
      category: 'ORDER',
      details: `Recalled held order ${recalled.label}`,
      username: recalled.cashierName
    });
    db.notify();
    return recalled;
  }

  public static deleteHeldOrder(id: string): boolean {
    const idx = db.heldOrders.findIndex((h) => h.id === id);
    if (idx === -1) return false;
    db.heldOrders.splice(idx, 1);
    db.notify();
    return true;
  }
}

export class ManagerOverrideRepository {
  public static async verifyPin(pin: string): Promise<{ success: boolean; user?: User; isManager: boolean }> {
    const result = await StaffRepository.verifyPin(pin);
    if (!result) return { success: false, isManager: false };
    return { success: true, user: result.user, isManager: result.isManager };
  }

  public static requestOverride(params: {
    action: ManagerOverrideAction;
    reason: string;
    requestedBy: string;
    approvedBy: string;
    details?: Record<string, any>;
  }): ManagerOverrideRequest {
    const req: ManagerOverrideRequest = {
      id: `ovr-${Date.now()}`,
      action: params.action,
      reason: params.reason,
      requestedBy: params.requestedBy,
      approvedBy: params.approvedBy,
      approved: true,
      details: params.details,
      timestamp: new Date().toISOString()
    };

    db.managerOverrides.unshift(req);
    AuditRepository.log({
      action: `OVERRIDE_${params.action}`,
      category: 'STAFF_OVERRIDE',
      details: `Manager override for ${params.action} approved by ${params.approvedBy} for ${params.requestedBy}. Reason: ${params.reason}`,
      username: params.approvedBy
    });

    db.notify();
    return req;
  }
}

export class ReservationRepository {
  public static getAll(): Reservation[] {
    return [...db.reservations].sort((a, b) => new Date(a.reservationTime).getTime() - new Date(b.reservationTime).getTime());
  }

  public static create(res: Partial<Reservation>): Reservation {
    const newRes: Reservation = {
      id: `res-${Date.now()}`,
      customerName: res.customerName || 'Guest',
      customerPhone: res.customerPhone || '',
      guestCount: res.guestCount || 2,
      tableNumber: res.tableNumber,
      tableId: res.tableId,
      reservationTime: res.reservationTime || new Date().toISOString(),
      status: res.status || 'CONFIRMED',
      specialRequests: res.specialRequests,
      depositAmount: res.depositAmount || 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    db.reservations.unshift(newRes);
    db.notify();
    return newRes;
  }

  public static updateStatus(id: string, status: Reservation['status']): Reservation | null {
    const r = db.reservations.find((res) => res.id === id);
    if (!r) return null;
    r.status = status;
    r.updatedAt = new Date().toISOString();
    db.notify();
    return r;
  }

  /**
   * Frees the tables of guests who did not come. A booking past its grace time is marked NO_SHOW, unless the table has an
   * order on it (the guests came and were seated without anyone pressing "seated"), in which case it is marked SEATED.
   * Returns how many bookings changed.
   */
  public static releaseOverdue(now: Date = new Date(), graceAfterMinutes = 20): number {
    let changed = 0;
    for (const r of db.reservations) {
      if (r.status !== 'CONFIRMED') continue;
      const late = (now.getTime() - new Date(r.reservationTime).getTime()) / 60000;
      if (late <= graceAfterMinutes) continue;
      const table = db.tables.find((t) => (r.tableId ? t.id === r.tableId : !!r.tableNumber && t.tableNumber === r.tableNumber));
      r.status = table?.currentOrderId ? 'SEATED' : 'NO_SHOW';
      r.updatedAt = now.toISOString();
      changed += 1;
    }
    if (changed > 0) db.notify();
    return changed;
  }
}

export class PrintQueueRepository {
  public static getAllJobs(): PrintJob[] {
    return [...db.printJobs].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  public static getJobById(id: string): PrintJob | undefined {
    return db.printJobs.find((j) => j.id === id);
  }

  public static addJob(params: {
    type: PrintJob['type'];
    printerId?: string;
    printerName?: string;
    targetStation?: string;
    orderId?: string;
    orderNumber?: string;
    tokenNumber?: string;
    kotId?: string;
    kotNumber?: string;
    rawPayload: string;
    qrPayload?: string;
    paperSize?: PrintJob['paperSize'];
  }): PrintJob {
    const defaultPrinter = db.configuredPrinters.find((p) => p.isDefault) || db.configuredPrinters[0];
    const job: PrintJob = {
      id: `job-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      type: params.type,
      printerId: params.printerId || defaultPrinter?.id || 'prn-kiosk-01',
      printerName: params.printerName || defaultPrinter?.name || 'JAMANVAAR Thermal 80mm',
      targetStation: params.targetStation,
      orderId: params.orderId,
      orderNumber: params.orderNumber,
      tokenNumber: params.tokenNumber,
      kotId: params.kotId,
      kotNumber: params.kotNumber,
      rawPayload: params.rawPayload,
      qrPayload: params.qrPayload,
      paperSize: params.paperSize || defaultPrinter?.paperSize || '80mm',
      // BUG-024: this used to be created as SUCCESS before any hardware was ever contacted,
      // so a printer that never actually printed still looked like it had. A job is PENDING
      // until whatever dispatches it (PosPrinterService / PrinterService) confirms a real
      // transport delivered the bytes, via updateJobStatus.
      status: 'PENDING',
      attempts: 0,
      maxAttempts: 3,
      lastAttemptAt: new Date().toISOString(),
      createdAt: new Date().toISOString()
    };

    db.printJobs.unshift(job);
    AuditRepository.log({
      action: params.type === 'KOT_TICKET' ? 'KOT_PRINT' : 'RECEIPT_PRINT',
      category: 'HARDWARE',
      details: `Dispatched ${job.type} print job (${job.id}) to ${job.printerName}`,
      username: 'POS Terminal'
    });

    db.notify();
    return job;
  }

  public static updateJobStatus(id: string, status: PrintJobStatus, errorMessage?: string): PrintJob | null {
    const job = db.printJobs.find((j) => j.id === id);
    if (!job) return null;
    job.status = status;
    if (errorMessage) job.errorMessage = errorMessage;
    if (status === 'SUCCESS' || status === 'PRINTED') job.completedAt = new Date().toISOString();
    job.lastAttemptAt = new Date().toISOString();
    db.notify();
    return job;
  }

  public static retryJob(id: string): PrintJob | null {
    const job = db.printJobs.find((j) => j.id === id);
    if (!job) return null;
    // BUG-024: this used to flip the job straight to SUCCESS without sending anything, so
    // "Retry" on a failed print told the cashier it had printed. It now only re-queues the job
    // (PENDING); whatever dispatches it (PosPrinterService.retryJob) decides the real outcome.
    job.status = 'PENDING';
    job.lastAttemptAt = new Date().toISOString();
    job.completedAt = undefined;
    job.errorMessage = undefined;
    AuditRepository.log({
      action: 'PRINT_RETRY',
      category: 'HARDWARE',
      details: `Retried print job ${job.id} on ${job.printerName}`,
      username: 'POS Terminal'
    });
    db.notify();
    return job;
  }

  public static clearCompleted(): void {
    db.printJobs = db.printJobs.filter((j) => j.status !== 'SUCCESS');
    db.notify();
  }
}

let stockIdCounter = 0;
/** Unique even for many records created in the same millisecond (BUG-045: they used to share `Date.now()`). */
function uniqueStockId(prefix: string): string {
  stockIdCounter = (stockIdCounter + 1) % 1_000_000;
  return `${prefix}-${Date.now()}-${stockIdCounter}-${Math.random().toString(36).slice(2, 6)}`;
}

/** Convertible unit families. Returns null when the two units cannot be converted (e.g. pcs to kg). */
const UNIT_FACTORS: Record<string, { family: 'mass' | 'volume' | 'count'; toBase: number }> = {
  kg: { family: 'mass', toBase: 1000 }, kgs: { family: 'mass', toBase: 1000 },
  g: { family: 'mass', toBase: 1 }, gm: { family: 'mass', toBase: 1 }, gms: { family: 'mass', toBase: 1 }, gram: { family: 'mass', toBase: 1 }, grams: { family: 'mass', toBase: 1 },
  l: { family: 'volume', toBase: 1000 }, ltr: { family: 'volume', toBase: 1000 }, litre: { family: 'volume', toBase: 1000 }, liter: { family: 'volume', toBase: 1000 }, litres: { family: 'volume', toBase: 1000 },
  ml: { family: 'volume', toBase: 1 },
  pcs: { family: 'count', toBase: 1 }, pc: { family: 'count', toBase: 1 }, piece: { family: 'count', toBase: 1 }, pieces: { family: 'count', toBase: 1 }, nos: { family: 'count', toBase: 1 }
};
/** A tenant-defined unit (InventorySettings.units) registers a real conversion only once it names an
 *  existing base unit and a factor -- e.g. "dozen" with baseUnit "pcs", factor 12. Without those it is
 *  a label only: usable for stock-keeping, but a recipe written in it can't be converted. */
function unitFactor(unitName: string): { family: 'mass' | 'volume' | 'count'; toBase: number } | undefined {
  const name = unitName.trim().toLowerCase();
  const builtIn = UNIT_FACTORS[name];
  if (builtIn) return builtIn;
  const custom = db.inventorySettings[0]?.units.find((u) => u.name.trim().toLowerCase() === name);
  if (!custom?.baseUnit || !custom.factor || custom.factor <= 0) return undefined;
  const base = UNIT_FACTORS[custom.baseUnit.trim().toLowerCase()];
  if (!base) return undefined;
  return { family: base.family, toBase: base.toBase * custom.factor };
}

export function convertQuantity(quantity: number, fromUnit: string, toUnit: string): number | null {
  const from = fromUnit.trim().toLowerCase();
  const to = toUnit.trim().toLowerCase();
  if (from === to) return quantity;
  const a = unitFactor(from);
  const b = unitFactor(to);
  if (!a || !b || a.family !== b.family) return null;
  return (quantity * a.toBase) / b.toBase;
}

export class InventoryRepository {
  public static getAllItems(): InventoryItem[] {
    return [...db.inventoryItems];
  }

  public static getItemById(id: string): InventoryItem | undefined {
    return db.inventoryItems.find((i) => i.id === id);
  }

  /** A sane ceiling on a single stock item's quantity — anything past this is a data-entry mistake, not a real pantry. */
  private static readonly MAX_STOCK_QUANTITY = 1_000_000;

  /**
   * B2-044: this used to accept anything — negative stock, negative or zero cost, a
   * 1,000,000,000,000-unit quantity, and a duplicate SKU — with no check at all, either here or
   * in the UI. Defense in depth: even if a future caller skips `InventoryModal.tsx`'s own
   * pre-submit validation, corrupt data can't reach the database through this choke point.
   * Returns null (nothing changed) on a rejected item rather than silently clamping the value,
   * so the caller can show a real error instead of guessing what got changed.
   *
   * `currentStock < 0` is only rejected on **create** (`requireNonNegativeStock`): a brand-new
   * item starting negative is always a data-entry mistake, but an *existing* item legitimately
   * goes negative once it's been oversold — `InventoryRepository.recordMovement` (the real
   * sale-deduction path, bypasses this method entirely) and `InventoryControl.getStockValuation`
   * both treat a negative balance as a real, reportable state, not an error — confirmed by two
   * existing tests in `tests/inventory_control.test.ts` that call `updateItem` with a negative
   * `currentStock` on purpose to simulate exactly that. Blocking it here would have silently
   * broken that intentional design instead of fixing a bug — caught by running the existing
   * suite before, not after, calling this fix done.
   */
  private static validateItemInput(data: { currentStock: number; minStockLevel: number; costPerUnit: number; sku: string; excludeId?: string }, requireNonNegativeStock: boolean): boolean {
    if (!Number.isFinite(data.currentStock) || data.currentStock > this.MAX_STOCK_QUANTITY) return false;
    if (requireNonNegativeStock && data.currentStock < 0) return false;
    if (!Number.isFinite(data.minStockLevel) || data.minStockLevel < 0) return false;
    if (!Number.isFinite(data.costPerUnit) || data.costPerUnit < 0) return false;
    if (data.sku && db.inventoryItems.some((i) => i.sku === data.sku && i.id !== data.excludeId)) return false;
    return true;
  }

  public static createItem(data: Omit<InventoryItem, 'id' | 'updatedAt' | 'status'> & { id?: string }, actor: string = 'Manager'): InventoryItem | null {
    if (!this.validateItemInput(data, true)) return null;
    const newItem: InventoryItem = {
      id: data.id || uniqueStockId('inv'),
      name: data.name,
      sku: data.sku,
      category: data.category || 'General',
      unit: data.unit || 'kg',
      warehouseId: data.warehouseId,
      currentStock: data.currentStock,
      openingStock: data.currentStock,
      minStockLevel: data.minStockLevel,
      reorderLevel: data.reorderLevel,
      costPerUnit: data.costPerUnit,
      supplierName: data.supplierName,
      ...(data.parLevel !== undefined ? { parLevel: data.parLevel } : {}),
      ...(data.purchaseUnit !== undefined ? { purchaseUnit: data.purchaseUnit, purchaseUnitFactor: data.purchaseUnitFactor } : {}),
      ...(data.production !== undefined ? { production: data.production } : {}),
      ...(data.soldAsIs !== undefined ? { soldAsIs: data.soldAsIs } : {}),
      status: data.currentStock <= 0 ? 'OUT_OF_STOCK' : data.currentStock <= data.minStockLevel ? 'LOW_STOCK' : 'IN_STOCK',
      updatedAt: new Date().toISOString()
    };

    db.inventoryItems.unshift(newItem);
    AuditRepository.log({
      action: 'INVENTORY_CREATED',
      category: 'INVENTORY',
      details: `Created stock item ${newItem.name} (${newItem.currentStock} ${newItem.unit})`,
      username: actor
    });
    db.notify();
    return newItem;
  }

  /**
   * Something bought ready-made and sold as it is (ice-cream cups, cold drinks, water bottles, packaged snacks): one step
   * creates the stock item, the menu item, and the one-piece recipe that links them. Every sale then takes one piece off
   * stock, the item goes sold out on its own at zero, and purchasing, low-stock alerts, stock counts and stock value all
   * work as for any ingredient. The owner never has to build a recipe for it.
   */
  public static createReadyToSellItem(
    input: { name: string; price: number; categoryId?: string; newCategoryName?: string; unit?: string; openingStock: number; costPerUnit: number; reorderLevel: number; supplierName?: string; dietaryType?: MenuItem['dietaryType'] },
    actor: string = 'Manager'
  ): { ok: true; item: InventoryItem; menuItem: MenuItem } | { ok: false; message: string } {
    const name = input.name.trim();
    if (!name) return { ok: false, message: 'Enter the item name.' };
    if (!Number.isFinite(input.price) || input.price <= 0) return { ok: false, message: 'Enter the selling price.' };
    if (!Number.isFinite(input.openingStock) || input.openingStock < 0) return { ok: false, message: 'Enter how many you have now (0 or more).' };
    if (!Number.isFinite(input.costPerUnit) || input.costPerUnit < 0) return { ok: false, message: 'Enter what one costs you (0 or more).' };
    if (db.inventoryItems.some((i) => i.name.trim().toLowerCase() === name.toLowerCase())) return { ok: false, message: `${name} is already in your stock list.` };
    const unit = input.unit?.trim() || 'pcs';
    const categoryId = input.newCategoryName?.trim()
      ? (db.categories.find((c) => c.name.trim().toLowerCase() === input.newCategoryName!.trim().toLowerCase()) ?? MenuRepository.createCategory({ name: input.newCategoryName.trim() })).id
      : input.categoryId || db.categories[0]?.id;
    if (!categoryId) return { ok: false, message: 'Choose or type a menu category.' };
    let sku = `RTS-${Math.floor(1000 + Math.random() * 9000)}`;
    while (db.inventoryItems.some((i) => i.sku === sku)) sku = `RTS-${Math.floor(1000 + Math.random() * 9000)}`;
    const menuItem = MenuRepository.createMenuItem({ name, price: input.price, categoryId, dietaryType: input.dietaryType || 'VEG', prepTimeMinutes: 1, description: '' });
    const item = this.createItem(
      { name, sku, category: 'Ready to sell', unit, currentStock: input.openingStock, minStockLevel: 0, reorderLevel: Math.max(0, input.reorderLevel || 0), costPerUnit: input.costPerUnit, supplierName: input.supplierName?.trim() || undefined, soldAsIs: { menuItemId: menuItem.id } },
      actor
    );
    if (!item) return { ok: false, message: 'Could not save this item. Check the numbers and try again.' };
    RecipeRepository.createRecipe({ menuItemId: menuItem.id, menuItemName: menuItem.name, ingredients: [{ inventoryItemId: item.id, inventoryItemName: item.name, quantityPerPortion: 1, unit, tolerancePercent: 0 }] }, actor);
    return { ok: true, item, menuItem };
  }

  public static updateItem(id: string, updates: Partial<InventoryItem>, actor: string = 'Manager'): InventoryItem | null {
    const item = db.inventoryItems.find((i) => i.id === id);
    if (!item) return null;
    // B2-044: validate the resulting merged state, not just whichever fields this particular
    // call happens to touch — editing only the supplier name must not be a backdoor around the
    // stock/cost/SKU checks a full edit would have gone through.
    const merged = { ...item, ...updates };
    if (!this.validateItemInput({ currentStock: merged.currentStock, minStockLevel: merged.minStockLevel, costPerUnit: merged.costPerUnit, sku: merged.sku, excludeId: id }, false)) {
      return null;
    }
    item.openingStock ??= item.currentStock - db.stockMovements.filter(m => m.itemId === id).reduce((sum, m) => sum + m.quantityDelta, 0);
    const difference = updates.currentStock === undefined ? 0 : updates.currentStock - item.currentStock;
    const { currentStock: _balance, openingStock: _opening, ...metadata } = updates;
    Object.assign(item, metadata);
    if (difference !== 0) this.recordMovement({ itemId: id, itemName: item.name, type: 'ADJUSTMENT', quantityDelta: difference, unit: item.unit, reason: 'Stock balance edited', performedBy: actor });
    if (typeof updates.currentStock === 'number') {
      item.status = item.currentStock <= 0 ? 'OUT_OF_STOCK' : item.currentStock <= item.minStockLevel ? 'LOW_STOCK' : 'IN_STOCK';
    }
    item.updatedAt = new Date().toISOString();
    AuditRepository.log({
      action: 'INVENTORY_UPDATED',
      category: 'INVENTORY',
      details: `Updated stock item ${item.name}`,
      username: actor
    });
    db.notify();
    return item;
  }

  public static deleteItem(id: string, actor: string = 'Manager'): boolean {
    const idx = db.inventoryItems.findIndex((i) => i.id === id);
    if (idx === -1) return false;
    const name = db.inventoryItems[idx].name;
    InventoryItemSync.recordDeletion(id);
    db.inventoryItems.splice(idx, 1);
    AuditRepository.log({
      action: 'INVENTORY_DELETED',
      category: 'INVENTORY',
      details: `Deleted stock item ${name}`,
      username: actor
    });
    db.notify();
    return true;
  }

  public static recordMovement(data: Omit<StockMovement, 'id' | 'timestamp'> & { id?: string; /** Take this stock from one delivery's batch first (a return). */ batchReceiptId?: string }): StockMovement {
    // A movement with a caller-chosen id that this device already holds (booked locally, or received from the ledger as
    // `remote:<id>`) is the same movement: it is not booked twice.
    if (data.id) {
      const held = db.stockMovements.find((m) => m.id === data.id || m.id === `remote:${data.id}`);
      if (held) return held;
    }
    const movement: StockMovement = {
      id: data.id ?? uniqueStockId('sm'),
      itemId: data.itemId,
      itemName: data.itemName,
      type: data.type,
      quantityDelta: data.quantityDelta,
      unit: data.unit,
      costImpact: data.costImpact,
      orderId: data.orderId,
      transferId: data.transferId,
      transferPeerItemId: data.transferPeerItemId,
      reason: data.reason,
      wastageReasonCode: data.wastageReasonCode,
      photoUrl: data.photoUrl,
      performedBy: data.performedBy,
      timestamp: new Date().toISOString()
    };

    db.stockMovements.unshift(movement);

    const item = db.inventoryItems.find((i) => i.id === data.itemId);
    const statusBefore = item?.status;
    const stockBefore = item?.currentStock ?? 0;
    if (item) {
      // BUG-045: no Math.max(0, ...) - overselling shows up as a NEGATIVE balance (the real
      // shortfall) instead of silently vanishing.
      // Rounded to a millionth of a unit: adding decimals otherwise leaves tails such as -1.2000000000000004 kg.
      item.currentStock = Math.round((item.currentStock + data.quantityDelta) * 1e6) / 1e6;
      item.status = item.currentStock <= 0 ? 'OUT_OF_STOCK' : item.currentStock <= item.minStockLevel ? 'LOW_STOCK' : 'IN_STOCK';
      if (data.type === 'RESTOCK' || data.type === 'PURCHASE' || data.type === 'TRANSFER_IN') {
        item.lastRestockedAt = movement.timestamp;
      }
      if (data.type === 'RESTOCK' || data.type === 'PURCHASE') {
        // The order has now actually arrived -- a stale "already ordered" mark would misreport a
        // future shortage of the same item as already handled when it is not.
        item.reorderMarkedAt = undefined;
      }
      item.updatedAt = movement.timestamp;
      if (data.quantityDelta < 0) this.consumeBatches(item.id, -data.quantityDelta, data.batchReceiptId);
      else if (data.type === 'SALE_REVERSAL') this.refillBatches(item.id, data.quantityDelta);
      this.syncDishAvailability(item.id);
      this.alertIfLow(item, statusBefore);
      this.alertIfNegative(item, stockBefore);
    }

    AuditRepository.log({
      action: `STOCK_${data.type}`,
      category: 'INVENTORY',
      details: `${data.type} ${data.quantityDelta > 0 ? '+' : ''}${data.quantityDelta} ${data.unit} of ${data.itemName} (${data.reason})`,
      username: data.performedBy
    });

    db.notify();
    return movement;
  }

  /** Sells from the batch that expires first (BUG-046); batches without a date go in the order they arrived. */
  private static consumeBatches(itemId: string, quantity: number, preferReceiptId?: string): void {
    let remaining = quantity;
    const batches = db.inventoryBatches
      .filter((b) => b.itemId === itemId && b.quantityRemaining > 1e-9)
      .sort((a, b) => {
        if (preferReceiptId && (a.receiptId === preferReceiptId) !== (b.receiptId === preferReceiptId)) return a.receiptId === preferReceiptId ? -1 : 1;
        if (a.expiryDate && b.expiryDate) return a.expiryDate.localeCompare(b.expiryDate);
        if (a.expiryDate) return -1;
        if (b.expiryDate) return 1;
        return a.receivedAt.localeCompare(b.receivedAt);
      });
    for (const batch of batches) {
      if (remaining <= 1e-9) break;
      const taken = Math.min(batch.quantityRemaining, remaining);
      batch.quantityRemaining = Math.round((batch.quantityRemaining - taken) * 1e6) / 1e6;
      remaining -= taken;
    }
  }

  /** A sale given back returns its stock to the batches it came from (FX-13): first-expiry batches were used first, so
   *  they are refilled first, never above what each batch originally received. */
  private static refillBatches(itemId: string, quantity: number): void {
    let remaining = quantity;
    const batches = db.inventoryBatches
      .filter((b) => b.itemId === itemId && b.quantityRemaining < b.quantityReceived - 1e-9)
      .sort((a, b) => {
        if (a.expiryDate && b.expiryDate) return a.expiryDate.localeCompare(b.expiryDate);
        if (a.expiryDate) return -1;
        if (b.expiryDate) return 1;
        return a.receivedAt.localeCompare(b.receivedAt);
      });
    for (const batch of batches) {
      if (remaining <= 1e-9) break;
      const room = batch.quantityReceived - batch.quantityRemaining;
      const put = Math.min(room, remaining);
      batch.quantityRemaining = Math.round((batch.quantityRemaining + put) * 1e6) / 1e6;
      remaining -= put;
    }
  }

  /** Tells the manager when an item drops to low stock, and again when it runs out, but not on every sale after that. */
  private static alertIfLow(item: InventoryItem, before: InventoryItem['status'] | undefined): void {
    if (item.status === before) return;
    const out = item.status === 'OUT_OF_STOCK';
    if (!out && !(item.status === 'LOW_STOCK' && before === 'IN_STOCK')) return;
    NotificationRepository.createNotification({
      type: 'LOW_STOCK',
      title: out ? `Out of stock: ${item.name}` : `Low stock: ${item.name}`,
      message: `${item.name} is down to ${Math.round(item.currentStock * 100) / 100} ${item.unit}${out ? '' : ` (reorder level ${item.reorderLevel} ${item.unit})`}.`,
      priority: out ? 'HIGH' : 'NORMAL',
      targetRoles: ['POS_ADMIN'],
      meta: { itemId: item.id }
    });
  }

  /** A balance that goes below zero is a real shortfall being oversold, not a data error (BUG-045)
   *  -- but unlike OUT_OF_STOCK (which just means "at or under zero"), nobody is told it actually
   *  went negative unless this fires. Only once per crossing, same shape as alertIfLow. */
  private static alertIfNegative(item: InventoryItem, stockBefore: number): void {
    if (stockBefore >= 0 && item.currentStock < 0) {
      NotificationRepository.createNotification({
        type: 'NEGATIVE_STOCK',
        title: `Negative stock: ${item.name}`,
        message: `${item.name} is now ${Math.round(Math.abs(item.currentStock) * 100) / 100} ${item.unit} below zero -- count this shelf to find the real balance.`,
        priority: 'HIGH',
        targetRoles: ['POS_ADMIN'],
        meta: { itemId: item.id }
      });
    }
  }

  // ── Reorder tracking ──────────────────────────────────────────────────────────────────────
  // A lightweight "already ordered" flag on Reorder Suggestions, so a manager who ordered stock
  // this morning doesn't order it again this afternoon just because it still shows up on the
  // list (which it correctly does -- the shortage is still real until the delivery arrives).

  public static markReorderOrdered(itemId: string): void {
    const item = db.inventoryItems.find((i) => i.id === itemId);
    if (!item) return;
    item.reorderMarkedAt = new Date().toISOString();
    item.updatedAt = item.reorderMarkedAt;
    db.notify();
  }

  public static unmarkReorderOrdered(itemId: string): void {
    const item = db.inventoryItems.find((i) => i.id === itemId);
    if (!item) return;
    item.reorderMarkedAt = undefined;
    item.updatedAt = new Date().toISOString();
    db.notify();
  }

  /**
   * BUG-043: POS showed dishes as available even when an ingredient had run out, because the two
   * kinds of "stock" (ingredients vs dishes) were unrelated. A dish now switches itself off when
   * any ingredient of its recipe is at or below zero, and back on when restocked - but only
   * ever undoes its own switch-off, never one the owner made by hand.
   */
  private static syncDishAvailability(inventoryItemId: string): void {
    db.recipes
      .filter((r) => r.isActive && r.ingredients.some((ing) => ing.inventoryItemId === inventoryItemId))
      .forEach((recipe) => {
        const dish = db.menuItems.find((m) => m.id === recipe.menuItemId);
        if (!dish) return;
        // Off when an ingredient cannot cover even one more portion (FX-16), not only once it reaches zero. An
        // ingredient whose recipe unit cannot be converted falls back to the old "at or below zero" rule.
        const short = recipe.ingredients
          .map((ing) => {
            const item = db.inventoryItems.find((i) => i.id === ing.inventoryItemId);
            if (!item) return null;
            const perPortion = convertQuantity(ing.quantityPerPortion, ing.unit, item.unit);
            return (perPortion !== null && perPortion > 0 ? item.currentStock < perPortion - 1e-9 : item.currentStock <= 0) ? item : null;
          })
          .find((i) => i);
        this.applyAutoAvailability(dish, short ? `Out of stock: ${short.name}` : null);
      });
  }

  private static applyAutoAvailability(dish: MenuItem, blockReason: string | null): void {
    const AUTO = 'Out of stock';
    if (blockReason) {
      if (dish.isAvailable) {
        dish.isAvailable = false;
        dish.soldOutReason = blockReason;
      }
    } else if (!dish.isAvailable && dish.soldOutReason?.startsWith(AUTO)) {
      dish.isAvailable = true;
      dish.soldOutReason = undefined;
    }
  }

  /** A dish that has its own counted stock (MenuItem.stockQuantity) goes down when sold, up on reversal, and switches off at zero. */
  private static applyDishStockChange(menuItemId: string, delta: number): void {
    const dish = db.menuItems.find((m) => m.id === menuItemId);
    if (!dish || typeof dish.stockQuantity !== 'number') return;
    dish.stockQuantity = dish.stockQuantity + delta;
    this.applyAutoAvailability(dish, dish.stockQuantity <= 0 ? 'Out of stock' : null);
  }

  /**
   * I-01: what one portion of an order line uses, per stock item, in each stock item's own unit: the base recipe
   * (scaled by a chosen size option) plus whatever the chosen add-on options add or take off. Ingredients whose
   * recipe unit cannot be converted come back with perPortion null, so callers can audit instead of guessing.
   */
  public static lineRequirements(recipe: Recipe, modifiers: Array<{ optionId: string }> = []): Array<{ inventoryItemId: string; inventoryItemName: string; perPortion: number | null; stockItem?: InventoryItem; unit: string }> {
    const chosen = new Set(modifiers.map((m) => m.optionId));
    const scale = Object.entries(recipe.sizeMultipliers ?? {}).filter(([optionId, f]) => chosen.has(optionId) && Number.isFinite(f) && f > 0).reduce((acc, [, f]) => acc * f, 1);
    const lines = [
      ...recipe.ingredients.map((ing) => ({ ...ing, quantityPerPortion: ing.quantityPerPortion * scale })),
      ...(recipe.modifierIngredients ?? []).filter((m) => chosen.has(m.optionId))
    ];
    const byItem = new Map<string, { inventoryItemId: string; inventoryItemName: string; perPortion: number | null; stockItem?: InventoryItem; unit: string }>();
    for (const ing of lines) {
      const stockItem = db.inventoryItems.find((i) => i.id === ing.inventoryItemId);
      const converted = stockItem ? convertQuantity(ing.quantityPerPortion, ing.unit, stockItem.unit) : null;
      const prev = byItem.get(ing.inventoryItemId);
      if (!prev) byItem.set(ing.inventoryItemId, { inventoryItemId: ing.inventoryItemId, inventoryItemName: ing.inventoryItemName, perPortion: converted, stockItem, unit: ing.unit });
      else prev.perPortion = prev.perPortion === null || converted === null ? null : prev.perPortion + converted;
    }
    // A removal can never take a portion below zero of an ingredient.
    return [...byItem.values()].map((r) => (r.perPortion !== null && r.perPortion < 0 ? { ...r, perPortion: 0 } : r));
  }

  /**
   * Brings an order's consumed stock in line with what the order contains right now: consumes
   * only what has not been consumed yet (so calling it again, or after an add-on round, never
   * double-deducts) and gives back anything that was reduced. BUG-044: this used to deduct the
   * whole order every time it was created and never again.
   */
  public static reconcileOrder(order: Order): void {
    if (!order.items || ['DRAFT', 'CANCELLED', 'REFUNDED'].includes(order.orderStatus)) return;
    const consumed = (order.stockConsumedQty = order.stockConsumedQty || {});
    const actor = order.cashierName || order.captainName || 'System';

    order.items.forEach((it) => {
      const already = consumed[it.id] || 0;
      const delta = it.quantity - already;
      if (delta === 0) return;
      const recipe = db.recipes.find((r) => r.menuItemId === it.menuItemId && r.isActive);
      if (recipe) {
        this.lineRequirements(recipe, it.modifiers).forEach((ing) => {
          const stockItem = ing.stockItem;
          const perPortion = ing.perPortion;
          if (!stockItem || perPortion === null) {
            AuditRepository.log({
              action: 'STOCK_UNIT_MISMATCH',
              category: 'INVENTORY',
              details: `Could not deduct ${ing.inventoryItemName} for ${it.name}: recipe unit "${ing.unit}" cannot be converted to stock unit "${stockItem?.unit ?? 'n/a'}" (Order #${order.orderNumber}). Stock was NOT changed.`,
              username: actor
            });
            return;
          }
          if (perPortion === 0) return;
          const qty = perPortion * Math.abs(delta);
          this.recordMovement({
            // Derived from the order, the line, the ingredient and the step (already -> now), so two consoles reconciling the
            // same order produce the same movement and the ledger counts it once.
            id: `sale:${order.id}:${it.id}:${ing.inventoryItemId}:${already}>${it.quantity}`,
            itemId: ing.inventoryItemId,
            itemName: ing.inventoryItemName,
            type: delta > 0 ? 'SALE' : 'SALE_REVERSAL',
            quantityDelta: delta > 0 ? -qty : qty,
            // The ingredient's cost at the moment of sale, so consumption is valued at what it really cost then (FX-14).
            costImpact: Math.round((delta > 0 ? -qty : qty) * stockItem.costPerUnit * 100) / 100,
            unit: stockItem.unit,
            orderId: order.id,
            reason: `${delta > 0 ? 'Recipe deduct' : 'Recipe give-back'} for ${Math.abs(delta)}x ${it.name} (Order #${order.orderNumber})`,
            performedBy: actor
          });
        });
      }
      if(!order.serverDishStockConsumed?.[it.id])this.applyDishStockChange(it.menuItemId, -delta);
      consumed[it.id] = it.quantity;
    });
  }

  /** Puts back everything this order consumed (void, cancel, full refund). Safe to call twice. */
  public static restoreForOrder(order: Order, reason: string = 'Order reversed'): void {
    const consumed = order.stockConsumedQty;
    if (!consumed) return;
    const actor = order.cashierName || order.captainName || 'System';
    const cookedIsWaste = this.getSettings().cancelledAfterPrepIsWaste === true;
    order.items.forEach((it) => {
      const qtyConsumed = consumed[it.id] || 0;
      if (qtyConsumed <= 0) return;
      // I-08: a dish the kitchen already started is not back on the shelf -- with the setting on, its ingredients are
      // put back and immediately written off as waste, so stock stays right and the loss shows in the wastage report.
      const cooked = cookedIsWaste && (!!it.readyAt || it.kitchenStatus === 'PREPARING' || it.kitchenStatus === 'READY' || it.kitchenStatus === 'SERVED');
      const recipe = db.recipes.find((r) => r.menuItemId === it.menuItemId && r.isActive);
      if (recipe) {
        this.lineRequirements(recipe, it.modifiers).forEach((ing) => {
          const stockItem = ing.stockItem;
          const perPortion = ing.perPortion;
          if (!stockItem || perPortion === null || perPortion === 0) return;
          this.recordMovement({
            // Derived like reconcileOrder's ids (order, line, ingredient, step), so two devices reversing the
            // same cancelled order -- the one that cancelled it and the one that received the cancellation by
            // sync -- produce one give-back in the ledger, not two.
            id: `restore:${order.id}:${it.id}:${ing.inventoryItemId}:${qtyConsumed}>0`,
            itemId: ing.inventoryItemId,
            itemName: ing.inventoryItemName,
            type: 'SALE_REVERSAL',
            quantityDelta: perPortion * qtyConsumed,
            costImpact: Math.round(perPortion * qtyConsumed * stockItem.costPerUnit * 100) / 100,
            unit: stockItem.unit,
            orderId: order.id,
            reason: `${reason}: ${qtyConsumed}x ${it.name} (Order #${order.orderNumber})`,
            performedBy: actor
          });
          if (cooked) {
            this.recordMovement({
              id: `cancel-waste:${order.id}:${it.id}:${ing.inventoryItemId}:${qtyConsumed}`,
              itemId: ing.inventoryItemId,
              itemName: ing.inventoryItemName,
              type: 'WASTE',
              quantityDelta: -perPortion * qtyConsumed,
              costImpact: Math.round(perPortion * qtyConsumed * stockItem.costPerUnit * 100) / 100,
              unit: stockItem.unit,
              orderId: order.id,
              wastageReasonCode: 'CUSTOMER_RETURN',
              reason: `Cooked before it was cancelled: ${qtyConsumed}x ${it.name} (Order #${order.orderNumber})`,
              performedBy: actor
            });
          }
        });
      }
      if(!order.serverDishStockConsumed?.[it.id])this.applyDishStockChange(it.menuItemId, qtyConsumed);
      consumed[it.id] = 0;
    });
  }

  /** Kept for callers that deduct a fresh order: same as reconcileOrder. */
  public static deductForOrder(order: Order): void {
    this.reconcileOrder(order);
  }

  /** Which ingredients would run short if these dishes were sold - lets a screen warn BEFORE selling out of stock. */
  public static getShortages(lines: Array<{ menuItemId: string; quantity: number; modifiers?: Array<{ optionId: string }> }>): Array<{ itemName: string; needed: number; available: number; unit: string }> {
    const needed = new Map<string, { itemName: string; needed: number; unit: string }>();
    lines.forEach((line) => {
      const recipe = db.recipes.find((r) => r.menuItemId === line.menuItemId && r.isActive);
      if (!recipe) return;
      this.lineRequirements(recipe, line.modifiers).forEach((ing) => {
        const stockItem = ing.stockItem;
        const perPortion = ing.perPortion;
        if (!stockItem || perPortion === null) return;
        const prev = needed.get(stockItem.id) || { itemName: stockItem.name, needed: 0, unit: stockItem.unit };
        prev.needed += perPortion * line.quantity;
        needed.set(stockItem.id, prev);
      });
    });
    const shortages: Array<{ itemName: string; needed: number; available: number; unit: string }> = [];
    needed.forEach((n, id) => {
      const available = db.inventoryItems.find((i) => i.id === id)!.currentStock;
      if (n.needed > available + 1e-9) shortages.push({ itemName: n.itemName, needed: n.needed, available, unit: n.unit });
    });
    return shortages;
  }

  // ── Configurable categories, units & approval limit ───────────────────────────────────────
  // A tenant-wide settings record (one per restaurant, synced like LoyaltyProgramSettings) so the
  // Add-Ingredient form's category/unit pickers and the stock-count approval limit are the
  // owner's own lists, not a hardcoded dropdown baked into the app.

  private static readonly DEFAULT_INVENTORY_CATEGORIES = [
    'Vegetables', 'Dairy & Cheese', 'Meat & Poultry', 'Seafood', 'Grains & Flour',
    'Spices & Masalas', 'Oils & Fats', 'Beverages', 'Bakery', 'Packaging', 'General'
  ];

  public static getSettings(): InventorySettings {
    const stored = db.inventorySettings[0];
    return {
      id: 'default',
      stockAdjustmentApprovalLimit: stored?.stockAdjustmentApprovalLimit ?? db.restaurant.stockAdjustmentApprovalLimit,
      categories: stored?.categories?.length ? stored.categories : this.DEFAULT_INVENTORY_CATEGORIES,
      units: stored?.units ?? [],
      customWastageReasons: stored?.customWastageReasons ?? [],
      purchaseTaxRecoverable: stored?.purchaseTaxRecoverable,
      cancelledAfterPrepIsWaste: stored?.cancelledAfterPrepIsWaste,
      defaultTolerancePercent: stored?.defaultTolerancePercent
    };
  }

  public static updateSettings(updates: Partial<Omit<InventorySettings, 'id'>>): InventorySettings {
    if (updates.stockAdjustmentApprovalLimit !== undefined && (!Number.isFinite(updates.stockAdjustmentApprovalLimit) || updates.stockAdjustmentApprovalLimit < 0)) {
      throw new Error('The approval limit must be zero or a positive rupee amount.');
    }
    if (updates.defaultTolerancePercent !== undefined && (!Number.isFinite(updates.defaultTolerancePercent) || updates.defaultTolerancePercent < 0 || updates.defaultTolerancePercent > 50)) {
      throw new Error('Give or take must be between 0 and 50 percent.');
    }
    const current = this.getSettings();
    const updated: InventorySettings = { ...current, ...updates, id: 'default', updatedAt: new Date().toISOString() };
    db.inventorySettings = [updated];
    AuditRepository.log({ action: 'INVENTORY_SETTINGS_UPDATED', category: 'INVENTORY', details: 'Updated inventory categories, units or the stock-count approval limit', username: 'Manager' });
    db.notify();
    return updated;
  }

  public static addCategory(name: string): InventorySettings {
    const trimmed = name.trim();
    if (!trimmed) throw new Error('Enter a category name.');
    const current = this.getSettings();
    if (current.categories.some((c) => c.toLowerCase() === trimmed.toLowerCase())) return current;
    return this.updateSettings({ categories: [...current.categories, trimmed] });
  }

  /** Remembers a free-text "Other" wastage reason (capped at 30, oldest dropped) so a repeated
   *  one-off cause (a power cut, a delivery accident) can be picked again instead of retyped. */
  public static addCustomWastageReason(reason: string): InventorySettings {
    const trimmed = reason.trim();
    if (!trimmed) return this.getSettings();
    const current = this.getSettings();
    const existing = current.customWastageReasons ?? [];
    if (existing.some((r) => r.toLowerCase() === trimmed.toLowerCase())) return current;
    return this.updateSettings({ customWastageReasons: [trimmed, ...existing].slice(0, 30) });
  }

  public static addUnit(unit: InventoryUnitDefinition): InventorySettings {
    const name = unit.name.trim();
    if (!name) throw new Error('Enter a unit name.');
    const current = this.getSettings();
    if (current.units.some((u) => u.name.toLowerCase() === name.toLowerCase()) || UNIT_FACTORS[name.toLowerCase()]) {
      throw new Error(`"${name}" already exists as a unit.`);
    }
    if (unit.baseUnit && (!unit.factor || unit.factor <= 0)) throw new Error('A unit linked to a base unit needs a positive conversion factor.');
    return this.updateSettings({ units: [...current.units, { name, baseUnit: unit.baseUnit, factor: unit.factor }] });
  }

  // ── Warehouses (stock locations) ──────────────────────────────────────────────────────────
  // One extra, optional scoping level under the outlet -- an item with no warehouseId is simply
  // unassigned to the restaurant's single implicit location, never broken by this feature existing.

  public static getWarehouses(options: { includeInactive?: boolean } = {}): Warehouse[] {
    return db.warehouses.filter((w) => options.includeInactive || w.isActive).sort((a, b) => a.name.localeCompare(b.name));
  }

  public static createWarehouse(name: string, outletId?: string): Warehouse {
    const trimmed = name.trim();
    if (!trimmed) throw new Error('Enter a location name.');
    if (db.warehouses.some((w) => w.isActive && w.name.toLowerCase() === trimmed.toLowerCase())) {
      throw new Error(`A location called "${trimmed}" already exists.`);
    }
    const now = new Date().toISOString();
    const warehouse: Warehouse = { id: uniqueStockId('wh'), outletId: outletId ?? db.outlet.id, name: trimmed, isActive: true, createdAt: now, updatedAt: now };
    db.warehouses.push(warehouse);
    AuditRepository.log({ action: 'WAREHOUSE_CREATED', category: 'INVENTORY', details: `Added stock location "${trimmed}"`, username: 'Manager' });
    db.notify();
    return warehouse;
  }

  public static updateWarehouse(id: string, updates: Partial<Omit<Warehouse, 'id' | 'createdAt'>>): Warehouse {
    const warehouse = db.warehouses.find((w) => w.id === id);
    if (!warehouse) throw new Error('Stock location not found.');
    Object.assign(warehouse, updates, { updatedAt: new Date().toISOString() });
    db.notify();
    return warehouse;
  }

  /**
   * BUG-045: a fresh install shipped with seeded ingredients, prices and stock (e.g. Malai Paneer
   * 18.5 kg at Rs 340). A real restaurant starts with none and enters its own.
   */
  public static startFresh(): void {
    db.inventoryItems = [];
    db.recipes = [];
    db.stockMovements = [];
    db.suppliers = [];
    db.goodsReceipts = [];
    db.inventoryBatches = [];
    db.stockCounts = [];
    db.purchaseOrders = [];
    db.purchaseReturns = [];
    db.supplierPayments = [];
    InventoryItemSync.reset(); RecipeSync.reset(); SupplierSync.reset(); GoodsReceiptSync.reset(); PurchaseOrderSync.reset(); StockCountSync.reset(); PurchaseReturnSync.reset(); SupplierPaymentSync.reset();
    AuditRepository.log({
      action: 'INVENTORY_CLEARED_ON_ACTIVATION',
      category: 'INVENTORY',
      details: 'Demo seed ingredients, recipes and stock history cleared on first device activation.',
      username: 'System'
    });
    db.notify();
  }
}

export class RecipeRepository {
  public static getAllRecipes(): Recipe[] {
    return db.recipes;
  }

  public static getRecipeById(id: string): Recipe | undefined {
    return db.recipes.find((r) => r.id === id);
  }

  public static getRecipeByMenuItemId(itemId: string): Recipe | undefined {
    return db.recipes.find((r) => r.menuItemId === itemId);
  }

  /** How many prior ingredient lists a recipe's own history keeps -- an audit trail, not a dataset; not consulted by stock deduction or costing, which always use the live recipe. */
  private static readonly MAX_RECIPE_HISTORY = 20;

  public static createRecipe(recipe: Partial<Recipe> & { menuItemId: string; menuItemName: string; ingredients: Recipe['ingredients'] }, changedBy = 'Manager'): Recipe {
    // Give or take per line is optional: keep a sensible 0-50 value, drop anything else so the line uses the restaurant default.
    recipe = {
      ...recipe,
      ingredients: recipe.ingredients.map((ing) => {
        if (ing.tolerancePercent === undefined) return ing;
        const { tolerancePercent, ...rest } = ing;
        return Number.isFinite(tolerancePercent) && tolerancePercent >= 0 ? { ...rest, tolerancePercent: Math.min(50, tolerancePercent) } : rest;
      })
    };
    const existing = db.recipes.findIndex((r) => r.menuItemId === recipe.menuItemId);
    const prior = existing !== -1 ? db.recipes[existing] : undefined;
    // Only worth a history entry when the ingredient list actually changed -- re-saving the same
    // recipe unedited (e.g. toggling isActive) shouldn't pad the history with identical copies.
    const ingredientsChanged = prior && (JSON.stringify(prior.ingredients) !== JSON.stringify(recipe.ingredients) || (recipe.modifierIngredients !== undefined && JSON.stringify(prior.modifierIngredients ?? []) !== JSON.stringify(recipe.modifierIngredients)));
    const history = prior && ingredientsChanged
      ? [{ at: new Date().toISOString(), ingredients: prior.ingredients, changedBy: prior.lastChangedBy }, ...(prior.history ?? [])].slice(0, this.MAX_RECIPE_HISTORY)
      : prior?.history;
    const newRecipe: Recipe = {
      id: recipe.id || prior?.id || `rec-${Date.now()}`,
      menuItemId: recipe.menuItemId,
      menuItemName: recipe.menuItemName,
      ingredients: recipe.ingredients,
      preparationNotes: recipe.preparationNotes ?? prior?.preparationNotes,
      modifierIngredients: recipe.modifierIngredients ?? prior?.modifierIngredients,
      sizeMultipliers: recipe.sizeMultipliers ?? prior?.sizeMultipliers,
      isActive: recipe.isActive ?? true,
      history,
      lastChangedBy: changedBy
    };
    if (existing !== -1) {
      db.recipes[existing] = newRecipe;
    } else {
      db.recipes.push(newRecipe);
    }
    AuditRepository.log({
      action: 'RECIPE_SAVED',
      category: 'INVENTORY',
      details: `Saved recipe for ${newRecipe.menuItemName} with ${newRecipe.ingredients.length} ingredients`,
      username: changedBy
    });
    db.notify();
    return newRecipe;
  }

  public static deleteRecipe(id: string, actor: string = 'Manager'): boolean {
    const idx = db.recipes.findIndex((r) => r.id === id);
    if (idx === -1) return false;
    const name = db.recipes[idx].menuItemName;
    RecipeSync.recordDeletion(id);
    db.recipes.splice(idx, 1);
    AuditRepository.log({
      action: 'RECIPE_DELETED',
      category: 'INVENTORY',
      details: `Deleted recipe for ${name}`,
      username: actor
    });
    db.notify();
    return true;
  }
}

// security-audit MED-07: verifyPin() used to have no attempt limit at all —
// every terminal (POS login/unlock, manager override, Captain, KDS, Kiosk
// discount override) let a walk-up attacker try all 10,000 PINs with no
// slowdown. A PIN doesn't identify who's guessing (verifyPin searches every
// active user for a hash match), so the lockout is per-terminal-process, not
// per-account — same shape as the LAN-pairing-PIN lockout (MED-09).
const PIN_LOCKOUT_AFTER_FAILURES = 5;
const PIN_LOCKOUT_MS = 30_000;
// security-audit LOW-pos-admin-01: these two counters used to be plain module-level `let`s,
// so restarting the app (trivial for anyone with the physical access this lockout is meant to
// slow down) reset the lockout to zero. Persisted through KeyValueStore -- the same durable
// store/localStorage every other per-device value in this file goes through -- so the lockout
// survives a restart. Global (not per-user/restaurant), matching the lockout's own design: a PIN
// doesn't identify who's guessing, so there is only one counter per terminal.
const PIN_LOCKOUT_KEY = 'jamanvaar_pin_lockout_state';

interface PinLockoutState {
  failureCount: number;
  lockedUntil: number;
}

// Fallback for a runtime with neither a durable store nor `localStorage` attached (e.g. this
// test suite's plain-Node environment) -- without it, KeyValueStore.set() silently no-ops and
// the lockout would never engage at all. Whenever KeyValueStore does have a backing, its value
// is authoritative (it's what actually survives a restart); this cache only covers its absence.
let inMemoryLockoutFallback: PinLockoutState = { failureCount: 0, lockedUntil: 0 };

function readPinLockoutState(): PinLockoutState {
  try {
    const raw = KeyValueStore.get(PIN_LOCKOUT_KEY);
    if (!raw) return inMemoryLockoutFallback;
    const parsed = JSON.parse(raw) as Partial<PinLockoutState>;
    return { failureCount: Number(parsed.failureCount) || 0, lockedUntil: Number(parsed.lockedUntil) || 0 };
  } catch {
    return inMemoryLockoutFallback;
  }
}

function writePinLockoutState(state: PinLockoutState): void {
  inMemoryLockoutFallback = state;
  KeyValueStore.set(PIN_LOCKOUT_KEY, JSON.stringify(state));
}

export class StaffRepository {
  /** How long the caller must still wait, in ms, or 0 if verifyPin isn't currently locked out. */
  public static pinLockoutRemainingMs(): number {
    return Math.max(0, readPinLockoutState().lockedUntil - Date.now());
  }

  public static getAllUsers(): User[] {
    return db.users;
  }

  public static getUserById(id: string): User | undefined {
    return db.users.find((u) => u.id === id);
  }

  // A synced employee can have a salted hash but no local fingerprint. Check
  // those records too, without changing staff sign-in lockout counters.
  private static async preparePin(restaurantId: string, chosen?: string) {
    if (chosen !== undefined && (!/^[0-9]{4}$/.test(chosen) || weakStaffPin(chosen))) {
      throw new Error('Choose four digits without simple sequences or repeated patterns.');
    }
    const users = db.users.slice() as (User & { pinHash?: string; pinScope?: string; pinFingerprint?: string })[];
    const taken = users.flatMap(u => u.pinFingerprint ? [u.pinFingerprint] : []);
    for (;;) {
      const pin = chosen ?? generateUniquePin(restaurantId, taken);
      const fingerprint = pinFingerprint(pin, restaurantId);
      let duplicate = taken.includes(fingerprint);
      for (const user of users) {
        if (duplicate) break;
        if (!user.pinHash || user.pinFingerprint && !user.pinScope && user.restaurantId === restaurantId) continue;
        duplicate = await verifyPinHash(pin, user.pinScope || user.restaurantId || restaurantId, user.pinHash);
      }
      if (!duplicate) {
        const pinHash = await hashPin(pin, restaurantId);
        return { pin, pinHash, fingerprint, users };
      }
      if (chosen !== undefined) throw new Error('Choose a different PIN. Each employee needs a unique PIN.');
      taken.push(fingerprint);
    }
  }

  private static checkRoster(users: User[]) {
    if (users.length !== db.users.length || users.some((u, i) => db.users[i] !== u)) {
      throw new Error('The staff list changed. Please retry.');
    }
  }

  public static async createUser(
    userData: Partial<User> & { username: string; fullName: string; roleId: string; email?: string },
    chosenPin?: string
  ): Promise<User & { issuedPin?: string }> {
    const restaurantId = userData.restaurantId || db.restaurant.id;
    const { pin, pinHash, fingerprint, users } = await StaffRepository.preparePin(restaurantId, chosenPin);
    StaffRepository.checkRoster(users);
    const newUser: User & { pinHash: string; pinFingerprint: string } = {
      id: userData.id || `usr-${Date.now()}`,
      restaurantId,
      username: userData.username.toLowerCase().replace(/\s+/g, ''),
      fullName: userData.fullName,
      // No fake "@jamanvaar.local"/"@jamanvaar.com" default (BUG-009) — empty until the owner enters a real one.
      email: userData.email ?? '',
      phone: userData.phone || '',
      roleId: userData.roleId,
      isActive: userData.isActive ?? true,
      pinHash,
      pinFingerprint: fingerprint,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    db.users.push(newUser);
    AuditRepository.log({
      action: 'STAFF_CREATED',
      category: 'STAFF',
      details: `Created staff member ${newUser.fullName} (@${newUser.username}, Role: ${newUser.roleId})`,
      username: 'Manager'
    });
    db.notify();
    return { ...newUser, issuedPin: pin };
  }

  /** Issues a fresh PIN for an existing staff member and invalidates the old one, once. */
  public static async resetPin(id: string, chosenPin?: string): Promise<(User & { issuedPin: string }) | null> {
    const idx = db.users.findIndex((u) => u.id === id);
    if (idx === -1) return null;
    const restaurantId = db.users[idx].restaurantId || db.restaurant.id;
    const { pin, pinHash, fingerprint, users } = await StaffRepository.preparePin(restaurantId, chosenPin);
    StaffRepository.checkRoster(users);
    db.users[idx] = {
      ...db.users[idx],
      pinScope: restaurantId,
      pinHash,
      pinFingerprint: fingerprint,
      updatedAt: new Date().toISOString()
    } as User;
    AuditRepository.log({
      action: 'STAFF_PIN_RESET',
      category: 'STAFF',
      details: `PIN reset for @${db.users[idx].username}`,
      username: 'Manager'
    });
    db.notify();
    return { ...(db.users[idx] as User), issuedPin: pin };
  }

  /**
   * The one place every login surface (POS, Captain, KDS, Kiosk, manager override) verifies a
   * PIN. Centralised so none of them compare a PIN to `User.pinHash` directly. Checks every
   * active user's hash concurrently (PBKDF2 is deliberately slow per B2-014 — sequential
   * `await`s here would multiply that cost by staff count) and returns whichever one matches.
   * The lockout below is MED-07 (see the constants' own comment above this class).
   *
   * `opts.countFailure: false` lets a caller probe once without spending one of the 5 lockout
   * strikes — used by `verifyPinWithSync` (packages/sync/src/staff_sync.ts) for its silent
   * pre-sync attempt, so a PIN that merely hasn't synced to this device yet doesn't cost the
   * cashier a real attempt (see BUG-019/034/035's follow-up: the record syncs fine, but only on
   * this device's own ~15s poll tick — a PIN tried in that window looked like a wrong PIN).
   */
  public static async verifyPin(pin: string, restaurantId?: string, opts?: { countFailure?: boolean; userId?: string }): Promise<{ user: User; isManager: boolean } | null> {
    const lockout = readPinLockoutState();
    if (Date.now() < lockout.lockedUntil) return null;
    if (lockout.lockedUntil !== 0) writePinLockoutState({ failureCount: lockout.failureCount, lockedUntil: 0 });

    const scopedRestaurantId = restaurantId || db.restaurant.id;
    // A PIN only opens the person it was issued to: when the caller names the staff member, nobody else's PIN matches.
    const activeUsers = (db.users as (User & { pinHash?: string; pinScope?: string })[]).filter((u) => u.isActive && (!opts?.userId || u.id === opts.userId));
    // A PIN is hashed under a restaurant id. Normally that is this restaurant's; a staff member made before the console was bound to
    // its real restaurant carries the placeholder id instead. Try the likely ids one round at a time (each round checks every
    // person at once), so the common case costs a single round.
    const scopeRounds: Array<(u: (typeof activeUsers)[number]) => string | undefined> = [
      (u) => u.pinScope || u.restaurantId || scopedRestaurantId,
      (u) => scopedRestaurantId,
      (u) => u.restaurantId,
      () => SEED_RESTAURANT.id
    ];
    let user: (typeof activeUsers)[number] | undefined;
    const tried = new Set<string>();
    for (const scopeOf of scopeRounds) {
      const round = activeUsers.map((u) => ({ u, scope: scopeOf(u) })).filter((x): x is { u: (typeof activeUsers)[number]; scope: string } => !!x.scope && !tried.has(`${x.u.id}|${x.scope}`));
      round.forEach((x) => tried.add(`${x.u.id}|${x.scope}`));
      const matches = await Promise.all(round.map((x) => verifyPinHash(pin, x.scope, x.u.pinHash)));
      const hit = matches.findIndex(Boolean);
      if (hit >= 0) {
        user = round[hit].u;
        break;
      }
    }

    if (!user) {
      if (opts?.countFailure !== false) {
        let failureCount = readPinLockoutState().failureCount + 1;
        let lockedUntil = 0;
        if (failureCount >= PIN_LOCKOUT_AFTER_FAILURES) {
          lockedUntil = Date.now() + PIN_LOCKOUT_MS;
          failureCount = 0;
        }
        writePinLockoutState({ failureCount, lockedUntil });
      }
      return null;
    }

    writePinLockoutState({ failureCount: 0, lockedUntil: 0 });
    const isManager = user.roleId === 'role-manager' || user.roleId === 'role-super-admin';
    return { user, isManager };
  }

  /**
   * Which terminals a role works on (BUG-118). Owners and managers work everywhere; the floor roles
   * only where they do their job. A custom role the restaurant created is never locked out.
   */
  private static readonly TERMINAL_ROLES: Record<string, ReadonlyArray<'POS' | 'KDS' | 'CAPTAIN' | 'KIOSK'>> = {
    'role-super-admin': ['POS', 'KDS', 'CAPTAIN', 'KIOSK'],
    'role-manager': ['POS', 'KDS', 'CAPTAIN', 'KIOSK'],
    'role-cashier': ['POS', 'KIOSK'],
    'role-captain': ['CAPTAIN'],
    'role-chef': ['KDS']
  };

  public static canUseTerminal(roleId: string | undefined, terminal: 'POS' | 'KDS' | 'CAPTAIN' | 'KIOSK'): boolean {
    const allowed = roleId ? StaffRepository.TERMINAL_ROLES[roleId] : undefined;
    return allowed ? allowed.includes(terminal) : true;
  }

  public static terminalDeniedMessage(roleId: string | undefined, terminal: 'POS' | 'KDS' | 'CAPTAIN' | 'KIOSK'): string {
    const where = { POS: 'the POS counter', KDS: 'the kitchen screen', CAPTAIN: 'the Captain app', KIOSK: 'the kiosk' }[terminal];
    return `This PIN belongs to a ${StaffRepository.getRoleName(roleId)} and can't open ${where}.`;
  }

  /** A role's display name for a raw id like `role-cashier` (BUG-010/011: chips showed the raw id). */
  public static getRoleName(roleId: string | undefined): string {
    if (!roleId) return 'Staff';
    return db.roles.find((r) => r.id === roleId)?.name || SEED_ROLES.find((r) => r.id === roleId)?.name || 'Staff';
  }

  public static updateUser(id: string, updates: Partial<User>): User | null {
    const idx = db.users.findIndex((u) => u.id === id);
    if (idx === -1) return null;
    db.users[idx] = { ...db.users[idx], ...updates, updatedAt: new Date().toISOString() };
    AuditRepository.log({
      action: 'STAFF_UPDATED',
      category: 'STAFF',
      details: `Updated staff profile @${db.users[idx].username}`,
      username: 'Manager'
    });
    db.notify();
    return db.users[idx];
  }

  /**
   * security-audit MED-12: this used to `splice` the user out of the local array —
   * which is invisible to entity-sync (STAFF_USER has no delete/tombstone semantics,
   * only create/update, see `applyRemoteUser` below), so a terminated employee's PIN
   * kept working on every OTHER terminal that had already synced their record, forever.
   * "Remove" now deactivates instead (`isActive: false`), the one STAFF_USER field that
   * *does* propagate through the normal sync path — every terminal that pulls this
   * update correctly refuses that PIN from then on (see StaffRepository.verifyPin's
   * `isActive` check). The row is kept, not deleted, so it can still sync at all.
   */
  public static deleteUser(id: string): boolean {
    const idx = db.users.findIndex((u) => u.id === id);
    if (idx === -1) return false;
    const name = db.users[idx].fullName;
    db.users[idx] = { ...db.users[idx], isActive: false, updatedAt: new Date().toISOString() };
    AuditRepository.log({
      action: 'STAFF_DELETED',
      category: 'STAFF',
      details: `Deactivated (removed) staff member ${name}`,
      username: 'Manager'
    });
    db.notify();
    return true;
  }

  /**
   * The record shape pushed to the cloud entity-sync bridge as a STAFF_USER (BUG-019/034/035): a PIN
   * issued here previously worked only on this one device, because staff records were never synced —
   * unlike the menu and CRM, which already have a real cloud copy every terminal pulls. Carries the
   * restaurant-keyed PIN hash (see pin.ts), never the plaintext PIN.
   */
  public static toSyncPayload(user: User): Record<string, unknown> {
    const { id, username, fullName, email, phone, roleId, isActive, createdAt, updatedAt } = user;
    // `pinScope` is the restaurant id this PIN was hashed under. A staff member created before this console was bound to its real
    // restaurant (under the placeholder id) would otherwise fail to verify on the POS, which hashes under its own id.
    return { id, username, fullName, email, phone, roleId, isActive, createdAt, updatedAt, branchId: user.branchId, pinHash: (user as User & { pinHash?: string }).pinHash, pinScope: (user as User & { pinScope?: string }).pinScope || user.restaurantId };
  }

  /** Applies one STAFF_USER record pulled from the cloud: creates it locally, or updates it in place by id. */
  public static applyRemoteUser(remote: Record<string, unknown>): void {
    const id = remote.id;
    // A transfer sends the old branch only this redacted removal, never the new branch's PIN or profile.
    if(typeof id==='string'&&remote.removedFromBranch===true){
      const index=db.users.findIndex(u=>u.id===id);
      if(index>=0){db.users.splice(index,1);db.notify();}
      return;
    }
    const pinHash = remote.pinHash;
    if (typeof id !== 'string' || !id || typeof pinHash !== 'string' || !pinHash) return;
    const incoming = {
      id,
      restaurantId: db.restaurant.id,
      username: typeof remote.username === 'string' ? remote.username : id,
      branchId: typeof remote.branchId === 'string' ? remote.branchId : undefined,
      fullName: typeof remote.fullName === 'string' ? remote.fullName : 'Staff',
      email: typeof remote.email === 'string' ? remote.email : '',
      phone: typeof remote.phone === 'string' ? remote.phone : '',
      roleId: typeof remote.roleId === 'string' ? remote.roleId : 'role-cashier',
      isActive: remote.isActive !== false,
      pinHash,
      pinScope: typeof remote.pinScope === 'string' && remote.pinScope ? remote.pinScope : undefined,
      createdAt: typeof remote.createdAt === 'string' ? remote.createdAt : new Date().toISOString(),
      updatedAt: typeof remote.updatedAt === 'string' ? remote.updatedAt : new Date().toISOString()
    } as User & { pinHash: string };

    const idx = db.users.findIndex((u) => u.id === id);
      if (idx >= 0 && Date.parse(db.users[idx].updatedAt) > Date.parse(incoming.updatedAt)) return;
    if (idx >= 0) db.users[idx] = { ...db.users[idx], ...incoming, pinFingerprint: undefined } as User;
    else db.users.push(incoming);
    db.notify();
  }

  public static getAllRoles(): Role[] {
    return db.roles;
  }

  public static updateRole(id: string, updates: Partial<Role>): Role | null {
    const idx = db.roles.findIndex((r) => r.id === id);
    if (idx === -1) return null;
    db.roles[idx] = { ...db.roles[idx], ...updates };
    db.notify();
    return db.roles[idx];
  }
}

/**
 * Staff work rosters and daily attendance — previously nonexistent.
 * StaffRepository only ever managed login accounts (username/role/PIN), not
 * who is scheduled to work when, or whether they actually clocked in.
 */
export class StaffScheduleRepository {
  public static getSchedules(): StaffShiftSchedule[] {
    return [...db.staffSchedules].sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime));
  }

  public static getSchedulesForRange(startDate: string, endDate: string): StaffShiftSchedule[] {
    return this.getSchedules().filter((s) => s.date >= startDate && s.date <= endDate);
  }

  public static createSchedule(data: Omit<StaffShiftSchedule, 'id' | 'createdAt'>): StaffShiftSchedule {
    const shift: StaffShiftSchedule = { id: `sched-${Date.now()}`, createdAt: new Date().toISOString(), ...data };
    db.staffSchedules.push(shift);
    AuditRepository.log({
      action: 'STAFF_SHIFT_SCHEDULED',
      category: 'STAFF',
      details: `Scheduled ${shift.userName} for ${shift.date} ${shift.startTime}-${shift.endTime}`,
      username: 'Manager'
    });
    db.notify();
    return shift;
  }

  public static updateSchedule(id: string, updates: Partial<StaffShiftSchedule>): StaffShiftSchedule | null {
    const idx = db.staffSchedules.findIndex((s) => s.id === id);
    if (idx === -1) return null;
    db.staffSchedules[idx] = { ...db.staffSchedules[idx], ...updates };
    db.notify();
    return db.staffSchedules[idx];
  }

  public static deleteSchedule(id: string): boolean {
    const idx = db.staffSchedules.findIndex((s) => s.id === id);
    if (idx === -1) return false;
    db.staffSchedules.splice(idx, 1);
    db.notify();
    return true;
  }

  // ── Attendance ─────────────────────────────────────────────────────────

  public static getAttendanceForDate(date: string): AttendanceRecord[] {
    return db.attendanceRecords.filter((a) => a.date === date);
  }

  public static getAttendanceForUser(userId: string, days = 30): AttendanceRecord[] {
    return db.attendanceRecords
      .filter((a) => a.userId === userId)
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, days);
  }

  private static findOrCreateToday(userId: string, userName: string): AttendanceRecord {
    const today = formatRestaurantDate(new Date(), 'ISO_DATE');
    let record = db.attendanceRecords.find((a) => a.userId === userId && a.date === today);
    if (!record) {
      record = { id: `att-${Date.now()}`, userId, userName, date: today, status: 'PRESENT' };
      db.attendanceRecords.push(record);
    }
    return record;
  }

  public static clockIn(userId: string, userName: string): AttendanceRecord {
    const record = this.findOrCreateToday(userId, userName);
    record.clockInAt = new Date().toISOString();
    record.status = 'PRESENT';
    AuditRepository.log({ action: 'STAFF_CLOCK_IN', category: 'STAFF', details: `${userName} clocked in`, username: userName });
    db.notify();
    return record;
  }

  public static clockOut(userId: string, userName: string): AttendanceRecord | null {
    const today = formatRestaurantDate(new Date(), 'ISO_DATE');
    const record = db.attendanceRecords.find((a) => a.userId === userId && a.date === today);
    if (!record) return null;
    record.clockOutAt = new Date().toISOString();
    AuditRepository.log({ action: 'STAFF_CLOCK_OUT', category: 'STAFF', details: `${userName} clocked out`, username: userName });
    db.notify();
    return record;
  }

  /** Hourly pay for one person, in rupees. Zero or blank removes it. Never leaves this device. */
  public static setPayRate(userId: string, rate: number | undefined): void {
    if (!rate || !Number.isFinite(rate) || rate <= 0) delete db.staffPayRates[userId];
    else db.staffPayRates[userId] = Math.round(rate * 100) / 100;
    db.notify();
  }

  public static getPayRates(): Record<string, number> {
    return { ...db.staffPayRates };
  }

  public static markAttendance(userId: string, userName: string, date: string, status: AttendanceStatus, notes?: string): AttendanceRecord {
    let record = db.attendanceRecords.find((a) => a.userId === userId && a.date === date);
    if (!record) {
      record = { id: `att-${Date.now()}`, userId, userName, date, status };
      db.attendanceRecords.push(record);
    } else {
      record.status = status;
    }
    if (notes !== undefined) record.notes = notes;
    AuditRepository.log({ action: 'STAFF_ATTENDANCE_MARKED', category: 'STAFF', details: `${userName} marked ${status} on ${date}`, username: 'Manager' });
    db.notify();
    return record;
  }
}

export class PrinterRepository {
  /**
   * BUG-025: called once when a terminal first activates against a real restaurant. The local
   * db ships with fixed demo printers (a "counter" USB printer and kitchen printers at made-up
   * LAN addresses) that are all permanently READY - a real restaurant starts with none and adds
   * its own, so nothing claims to be a working printer that does not exist.
   */
  public static startFresh(): void {
    db.configuredPrinters = [];
    AuditRepository.log({
      action: 'PRINTERS_CLEARED_ON_ACTIVATION',
      category: 'HARDWARE',
      details: 'Demo seed printers cleared on first device activation - add the real printers for this restaurant.',
      username: 'System'
    });
    db.notify();
  }

  public static getAllPrinters(): PrinterDevice[] {
    return db.configuredPrinters;
  }

  public static getPrinterById(id: string): PrinterDevice | undefined {
    return db.configuredPrinters.find((p) => p.id === id);
  }

  public static createPrinter(data: Partial<PrinterDevice> & { name: string; paperSize: PrinterDevice['paperSize'] }): PrinterDevice {
    const newPrn: PrinterDevice = {
      id: data.id || `prn-${Date.now()}`,
      name: data.name,
      driverName: data.driverName || 'Generic / ESC-POS',
      interfaceType: data.interfaceType || 'USB',
      port: data.port || 'USB001',
      // BUG: these three used to be dropped here even when the caller passed them --
      // the only fields the real print dispatch (print_transport.ts) actually reads for
      // NETWORK_LAN / USB / WINDOWS_DRIVER / SERIAL, so every printer this created could
      // never really print no matter what the admin form sent.
      ipAddress: data.ipAddress,
      systemPrinterName: data.systemPrinterName,
      baudRate: data.baudRate,
      paperSize: data.paperSize || '80mm',
      status: data.status || 'READY',
      isDefault: data.isDefault || false,
      isKioskBuiltIn: data.isKioskBuiltIn || false,
      modelName: data.modelName || 'ESC/POS Thermal Line 80mm',
      manufacturer: data.manufacturer || 'JAMANVAAR Hardware Integration HAL',
      lastTestAt: new Date().toISOString()
    };
    if (newPrn.isDefault) {
      db.configuredPrinters.forEach((p) => (p.isDefault = false));
    }
    db.configuredPrinters.push(newPrn);
    AuditRepository.log({
      action: 'PRINTER_CREATED',
      category: 'HARDWARE',
      details: `Configured new printer ${newPrn.name} (${newPrn.paperSize}, ${newPrn.interfaceType})`,
      username: 'Manager'
    });
    db.notify();
    return newPrn;
  }

  public static updatePrinter(id: string, updates: Partial<PrinterDevice>): PrinterDevice | null {
    const idx = db.configuredPrinters.findIndex((p) => p.id === id);
    if (idx === -1) return null;
    if (updates.isDefault) {
      db.configuredPrinters.forEach((p) => (p.isDefault = false));
    }
    db.configuredPrinters[idx] = { ...db.configuredPrinters[idx], ...updates };
    AuditRepository.log({
      action: 'PRINTER_UPDATED',
      category: 'HARDWARE',
      details: `Updated printer configuration ${db.configuredPrinters[idx].name}`,
      username: 'Manager'
    });
    db.notify();
    return db.configuredPrinters[idx];
  }

  public static deletePrinter(id: string): boolean {
    const idx = db.configuredPrinters.findIndex((p) => p.id === id);
    if (idx === -1) return false;
    const name = db.configuredPrinters[idx].name;
    db.configuredPrinters.splice(idx, 1);
    AuditRepository.log({
      action: 'PRINTER_DELETED',
      category: 'HARDWARE',
      details: `Removed printer configuration ${name}`,
      username: 'Manager'
    });
    db.notify();
    return true;
  }
}

/** The one printer physically plugged into THIS Kiosk terminal, kept entirely on this device. */
export interface KioskLocalPrinterConfig {
  name: string;
  interfaceType: PrinterDevice['interfaceType'];
  port?: string;
  ipAddress?: string;
  systemPrinterName?: string;
  baudRate?: number;
  paperSize: PrinterDevice['paperSize'];
}

const KIOSK_LOCAL_PRINTER_KEY = 'jamanvaar_kiosk_local_printer';

/**
 * A Kiosk's own receipt printer, stored only in this device's local storage -- never synced
 * over the LAN mesh like db.configuredPrinters is. That shared list has no notion of which
 * physical machine a printer is actually plugged into (PrinterService.getActivePrinter() does
 * not filter by terminal), so a Kiosk resolving its printer from it could pick up -- or try to
 * print to -- a USB/driver printer that is really sitting on the Restaurant Admin laptop. See
 * PrinterService.printReceiptOnPrinter, which this repository's config is handed to directly.
 */
export class KioskLocalPrinterRepository {
  public static get(): KioskLocalPrinterConfig | null {
    try {
      const raw = KeyValueStore.get(KIOSK_LOCAL_PRINTER_KEY);
      return raw ? (JSON.parse(raw) as KioskLocalPrinterConfig) : null;
    } catch {
      return null;
    }
  }

  public static set(config: KioskLocalPrinterConfig): void {
    KeyValueStore.set(KIOSK_LOCAL_PRINTER_KEY, JSON.stringify(config));
    AuditRepository.log({
      action: 'PRINTER_UPDATED',
      category: 'HARDWARE',
      details: `Configured this Kiosk's own local printer: ${config.name}`,
      username: 'Staff'
    });
  }

  public static clear(): void {
    KeyValueStore.remove(KIOSK_LOCAL_PRINTER_KEY);
  }
}

export class BusinessDayRepository {
  /**
   * Calculates the canonical restaurant business date with 5:00 AM cutoff
   */
  /**
   * B2-017: this used to read `date.getHours()`/`getDate()`/`getMonth()`/`getFullYear()` — the
   * *device's own* system clock/timezone, not the restaurant's. Two devices with different OS
   * timezone settings (or a server running in UTC) computed different business-day ids for the
   * exact same real-world moment, so one screen's "today" excluded an order another screen's
   * "today" included. Every other business-date computation in this codebase already goes through
   * `formatRestaurantDate`/`Intl.DateTimeFormat` pinned to Asia/Kolkata (see B2-013) — this is now
   * the same, so every device agrees on which business day a given instant belongs to.
   */
  public static getCanonicalBusinessDate(date: Date = new Date()): { dateKey: string; dayId: string; displayDate: string } {
    // A record with a missing/malformed createdAt must not crash a business-day computation —
    // `Intl.DateTimeFormat` throws on an invalid date where the old raw `Date` getters just
    // produced NaN/"Invalid Date" harmlessly; keep that same lenient, non-throwing behavior.
    if (isNaN(date.getTime())) {
      return { dateKey: 'Invalid Date', dayId: 'BD-InvalidDate', displayDate: 'Invalid Date' };
    }
    // Restaurant shifts before 5:00 AM (the restaurant's own local time) belong to yesterday's
    // business day. Going back a fixed 24h in absolute time — rather than mutating a local Date's
    // day-of-month — keeps this correct regardless of the device's own timezone or DST rules.
    if (typeof configureRestaurantTimezone === 'function') configureRestaurantTimezone(() => resolveOperatingProfile(db.restaurant, db.outlet).timezone);
    const profile = resolveOperatingProfile(db.restaurant, db.outlet, date);
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: profile.timezone, hour: '2-digit', hourCycle: 'h23' }).format(date));
    const calendarKey = localDateKey(date, profile.timezone);
    const calendarDate = new Date(`${calendarKey}T12:00:00Z`);
    if (hour < profile.cutoffHour) calendarDate.setUTCDate(calendarDate.getUTCDate() - 1);
    const dateKey = calendarDate.toISOString().slice(0,10);
    return {
      dateKey,
      dayId: `BD-${dateKey.replace(/-/g, '')}`,
      displayDate: calendarDate.toLocaleDateString('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' })
    };
  }

  public static getActiveBusinessDay(): BusinessDay {
    const currentCanonical = this.getCanonicalBusinessDate();

    // Rollover is an operational date change, never a counted settlement.
    let rolled = false;
    for (const day of db.businessDays) {
      if (['OPEN', 'REOPENED'].includes(day.status) && day.businessDate < currentCanonical.dateKey) {
        day.status = 'CLOSING';
        day.updatedAt = new Date().toISOString();
        this.recalculateMetrics(day.id);
        rolled = true;
      }
    }
    let active = [...db.businessDays].sort((a, b) => b.businessDate.localeCompare(a.businessDate)).find(
      d => ['OPEN', 'REOPENED', 'CLOSING'].includes(d.status) && d.businessDate >= currentCanonical.dateKey
    );
    if (rolled) db.notify(true);

    if (!active) {
      const now = new Date();
      const openingCash = 0; // Registers explicitly count their next float; yesterday's takings are not opening cash.

      active = {
        id: currentCanonical.dayId,
        businessDate: currentCanonical.dateKey,
        displayDate: currentCanonical.displayDate,
        openedAt: now.toISOString(),
        openedBy: 'System (business-date rollover)',
        status: 'OPEN',
        openingCash: openingCash,
        cashIn: 0,
        cashOut: 0,
        grossSales: 0,
        discounts: 0,
        netSales: 0,
        tax: 0,
        totalCollected: 0,
        cashSales: 0,
        upiSales: 0,
        cardSales: 0,
        otherPayments: 0,
        orderCount: 0,
        completedOrderCount: 0,
        cancelledOrderCount: 0,
        refundedOrderCount: 0,
        dineInCount: 0,
        takeawayCount: 0,
        deliveryCount: 0,
        tokenCount: 0,
        terminalId: getTerminalId('POS'),
        createdAt: now.toISOString(),
        updatedAt: now.toISOString()
      };
      db.businessDays.unshift(active);
      db.notify(true);
    }
    return active;
  }

  public static getAllBusinessDays(): BusinessDay[] {
    return [...db.businessDays].sort(
      (a, b) => new Date(b.openedAt).getTime() - new Date(a.openedAt).getTime()
    );
  }

  public static getBusinessDayById(id: string): BusinessDay | undefined {
    return db.businessDays.find((d) => d.id === id);
  }

  /** Imported orders retain their originating terminal's day ID; local session IDs are not a cross-device date. */
  public static recordedBusinessDate(order: Order): string | undefined {
    const known = order.businessDayId ? db.businessDays.find(day => day.id === order.businessDayId)?.businessDate : undefined;
    if (known) return known;
    const match = /^BD-(\d{4})(\d{2})(\d{2})$/.exec(order.businessDayId || '');
    if (!match) return undefined;
    const date = `${match[1]}-${match[2]}-${match[3]}`;
    const parsed = new Date(`${date}T12:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0,10) === date ? date : undefined;
  }

  public static orderBelongsToBusinessDay(order: Order, day: BusinessDay): boolean {
    if (order.businessDayId === day.id) return true;
    const recorded = this.recordedBusinessDate(order);
    if (recorded) return recorded === day.businessDate;
    if (order.businessDayId && order.kioskId !== 'CLOUD-SYNC') return false;
    return this.getCanonicalBusinessDate(new Date(order.createdAt)).dateKey === day.businessDate;
  }

  public static getOrdersForBusinessDay(businessDayId: string): Order[] {
    const day = this.getBusinessDayById(businessDayId);
    return db.orders.filter(o => day ? this.orderBelongsToBusinessDay(o, day) : o.businessDayId === businessDayId);
  }

  public static recalculateMetrics(businessDayId: string): BusinessDay | null {
    const idx = db.businessDays.findIndex((d) => d.id === businessDayId);
    if (idx === -1) return null;
    const day = db.businessDays[idx];

    if (day.status === 'CLOSED' && day.snapshot) return day;
    const orders = this.getOrdersForBusinessDay(businessDayId);

    let grossSales = 0;
    let discounts = 0;
    let tax = 0;
    let netSales = 0;
    let refunds = 0;
    let cashSales = 0;
    let upiSales = 0;
    let cardSales = 0;
    let otherPayments = 0;

    let completedOrderCount = 0;
    let cancelledOrderCount = 0;
    let refundedOrderCount = 0;
    let dineInCount = 0;
    let takeawayCount = 0;
    let deliveryCount = 0;
    let tokenCount = 0;

    orders.forEach((o) => {
      if (o.orderStatus === 'CANCELLED') {
        cancelledOrderCount++;
        return;
      }
      // Sent to the kitchen but not paid yet: not a sale, not collected money (BUG-151/161).
      if (orderPaymentPosition(o).collectedPaise === 0) return;
      if (o.orderStatus === 'REFUNDED' || (o.refundAmount ?? 0) > 0) {
        refundedOrderCount++;
      }
      if (o.orderStatus === 'COMPLETED') {
        completedOrderCount++;
      }

      grossSales += o.subtotal || o.totalAmount;
      discounts += o.discountAmount || 0;
      tax += o.taxAmount || 0;
      netSales += o.totalAmount;

      refunds += Math.min(o.totalAmount, o.refundAmount ?? (o.paymentStatus === 'REFUNDED' ? o.totalAmount : 0));
      const journalAmount = (o.refundEvents ?? []).reduce((sum, event) => sum + event.amountPaise / 100, 0);
      const legacyRefund = Math.max(0, (o.refundAmount ?? 0) - journalAmount);
      const position = orderPaymentPosition(o);
      const tenders = journalAmount ? orderPaymentPosition({ ...o, refundAmount: legacyRefund, paymentStatus: 'SUCCESS' }).netTenders : position.netTenders;
      cashSales += tenders.cash;
      upiSales += tenders.upi;
      cardSales += tenders.card;
      otherPayments += tenders.wallet + tenders.houseAccount + tenders.other;

      if (o.orderType === 'DINE_IN') dineInCount++;
      else if (o.orderType === 'TAKEAWAY') takeawayCount++;
      else if (o.orderType === 'DELIVERY') deliveryCount++;
      else tokenCount++;
    });

    const dayShiftIds = new Set(db.shifts.filter(shift => shift.businessDayId === day.id || (!shift.businessDayId && this.getCanonicalBusinessDate(new Date(shift.openedAt)).dateKey === day.businessDate)).map(shift => shift.id));
    const movements = db.cashMovements.filter(movement => dayShiftIds.has(movement.shiftId));
    if (movements.length) {
      day.cashIn = movements.filter(m => m.type === 'CASH_IN').reduce((sum, m) => sum + m.amount, 0);
      day.cashOut = movements.filter(m => m.type === 'CASH_OUT').reduce((sum, m) => sum + m.amount, 0);
    }
    day.grossSales = grossSales;
    day.discounts = discounts;
    day.tax = tax;
    day.netSales = netSales;
    const laterReturns = orders.flatMap(order => order.refundEvents ?? []).filter(event => event.businessDayId !== day.id).reduce((sum,event) => sum + event.amountPaise / 100,0);
    const externalReturns = db.orders.filter(order => !this.orderBelongsToBusinessDay(order,day)).flatMap(order => order.refundEvents ?? []).filter(event => event.businessDayId === day.id).reduce((sum,event) => sum + event.amountPaise / 100,0);
    day.totalCollected = Math.round((orders.reduce((sum, order) => sum + orderPaymentPosition(order).netCollectedPaise / 100, 0) + laterReturns - externalReturns) * 100) / 100;
    day.cashSales = cashSales;
    day.upiSales = upiSales;
    day.cardSales = cardSales;
    day.otherPayments = otherPayments;
    day.orderCount = orders.length;
    day.completedOrderCount = completedOrderCount;
    day.cancelledOrderCount = cancelledOrderCount;
    day.refundedOrderCount = refundedOrderCount;
    day.dineInCount = dineInCount;
    day.takeawayCount = takeawayCount;
    day.deliveryCount = deliveryCount;
    day.tokenCount = tokenCount;
    day.updatedAt = new Date().toISOString();

    db.notify();
    return day;
  }

  public static startDayClosing(businessDayId: string): {
    day: BusinessDay;
    activeOrdersCount: number;
    pendingKotCount: number;
    unpaidOrdersCount: number;
  } {
    const day = this.recalculateMetrics(businessDayId) || this.getActiveBusinessDay();
    const orders = this.getOrdersForBusinessDay(day.id);

    const activeOrdersCount = orders.filter(
      (o) => o.orderStatus !== 'COMPLETED' && o.orderStatus !== 'CANCELLED' && o.orderStatus !== 'REFUNDED'
    ).length;

    const unpaidOrdersCount = orders.filter(
      (o) => o.paymentStatus !== 'SUCCESS' && o.orderStatus !== 'CANCELLED'
    ).length;

    const pendingKotCount = db.kots.filter(
      (k) => k.status !== 'SERVED' && k.status !== 'CANCELLED'
    ).length;

    day.status = 'CLOSING';
    db.notify();

    return {
      day,
      activeOrdersCount,
      pendingKotCount,
      unpaidOrdersCount
    };
  }

  public static closeBusinessDay(
    businessDayId: string,
    actualCash: number,
    closedBy: string,
    varianceReason?: string
  ): BusinessDay {
    const day = this.recalculateMetrics(businessDayId) || this.getActiveBusinessDay();
    const expectedCash = (day.openingCash || 0) + day.cashSales + (day.cashIn || 0) - (day.cashOut || 0);
    const variance = actualCash - expectedCash;

    // Snapshot top items
    const orders = this.getOrdersForBusinessDay(day.id);
    orders.forEach((o) => {
      if (!o.businessDayId) o.businessDayId = day.id;
    });

    const itemMap: Record<string, { name: string; qty: number; revenue: number }> = {};
    orders.forEach((o) => {
      if (o.orderStatus === 'CANCELLED') return;
      o.items.forEach((it) => {
        if (!itemMap[it.name]) itemMap[it.name] = { name: it.name, qty: 0, revenue: 0 };
        itemMap[it.name].qty += it.quantity;
        itemMap[it.name].revenue += it.totalPrice;
      });
    });
    const topItemsSnapshot = Object.values(itemMap)
      .sort((a, b) => b.qty - a.qty)
      .slice(0, 10)
      .map((it) => ({ name: it.name, quantity: it.qty, revenue: it.revenue }));

    const snapshot: BusinessDaySnapshot = {
      grossSalesSnapshot: day.grossSales,
      discountSnapshot: day.discounts,
      taxSnapshot: day.tax,
      netSalesSnapshot: day.netSales,
      paymentSnapshot: {
        cash: day.cashSales,
        upi: day.upiSales,
        card: day.cardSales,
        split: day.otherPayments,
        other: 0
      },
      orderCountSnapshot: day.orderCount,
      completedOrderCountSnapshot: day.completedOrderCount,
      cancelledOrderCountSnapshot: day.cancelledOrderCount,
      refundedOrderCountSnapshot: day.refundedOrderCount,
      cashDrawerSnapshot: {
        openingCash: day.openingCash,
        cashSales: day.cashSales,
        cashIn: day.cashIn || 0,
        cashOut: day.cashOut || 0,
        expectedCash,
        actualCash,
        variance,
        varianceReason
      },
      topItemsSnapshot
    };

    day.status = 'CLOSED';
    day.closedAt = new Date().toISOString();
    day.closedBy = closedBy;
    day.closingCash = actualCash;
    day.expectedCash = expectedCash;
    day.cashVariance = variance;
    day.varianceReason = varianceReason || (variance === 0 ? 'Balanced' : undefined);
    day.snapshot = snapshot;
    day.updatedAt = new Date().toISOString();

    AuditRepository.log({
      action: 'DAY_CLOSED',
      category: 'SHIFT',
      details: `Business Day ${day.displayDate} (${day.id}) closed by ${closedBy}. Net Sales: ₹${day.netSales}, Closing Cash: ₹${actualCash}, Variance: ₹${variance}`,
      username: closedBy
    });

    db.notify();
    return day;
  }

  public static openNewBusinessDay(openedBy: string, initialCash?: number, targetDateKey?: string): BusinessDay {
    // Idempotency: If there is already an OPEN/REOPENED business day, return it
    const existingOpen = db.businessDays.find((d) => d.status === 'OPEN' || d.status === 'REOPENED');
    if (existingOpen) {
      return existingOpen;
    }

    // Determine target business date
    let dateKey = targetDateKey;
    let displayDateStr = '';

    if (!dateKey) {
      // Find the most recently closed business day by businessDate — the
      // array is not guaranteed to be in chronological order (older seed
      // days can sit ahead of a day closed just now), so a plain .find()
      // here previously grabbed whichever CLOSED day happened to appear
      // first, silently reusing a stale historical date instead of
      // yesterday's real close and corrupting which orders the new day's
      // date-fallback matching (getOrdersForBusinessDay) picks up.
      const lastClosed = [...db.businessDays]
        .filter((d) => d.status === 'CLOSED' && d.businessDate)
        .sort((a, b) => b.businessDate.localeCompare(a.businessDate))[0];
      if (lastClosed && lastClosed.businessDate) {
        const [y, m, d] = lastClosed.businessDate.split('-').map(Number);
        const nextDt = new Date(y, m - 1, d + 1, 8, 0, 0);
        const ny = nextDt.getFullYear();
        const nm = String(nextDt.getMonth() + 1).padStart(2, '0');
        const nd = String(nextDt.getDate()).padStart(2, '0');
        dateKey = `${ny}-${nm}-${nd}`;
        displayDateStr = nextDt.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
      } else {
        const now = new Date();
        const yyyy = now.getFullYear();
        const mm = String(now.getMonth() + 1).padStart(2, '0');
        const dd = String(now.getDate()).padStart(2, '0');
        dateKey = `${yyyy}-${mm}-${dd}`;
        displayDateStr = now.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
      }
    } else {
      const [y, m, d] = dateKey.split('-').map(Number);
      const dt = new Date(y, m - 1, d, 8, 0, 0);
      displayDateStr = dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
    }

    const dayId = `BD-${dateKey.replace(/-/g, '')}`;
    const openedAtIso = new Date().toISOString();

    const newDay: BusinessDay = {
      id: dayId,
      businessDate: dateKey,
      displayDate: displayDateStr,
      openedAt: openedAtIso,
      openedBy,
      status: 'OPEN',
      openingCash: initialCash ?? 0,
      cashIn: 0,
      cashOut: 0,
      grossSales: 0,
      discounts: 0,
      netSales: 0,
      tax: 0,
      totalCollected: 0,
      cashSales: 0,
      upiSales: 0,
      cardSales: 0,
      otherPayments: 0,
      orderCount: 0,
      completedOrderCount: 0,
      cancelledOrderCount: 0,
      refundedOrderCount: 0,
      dineInCount: 0,
      takeawayCount: 0,
      deliveryCount: 0,
      tokenCount: 0,
      terminalId: getTerminalId('POS'),
      createdAt: openedAtIso,
      updatedAt: openedAtIso
    };

    db.businessDays.unshift(newDay);

    AuditRepository.log({
      action: 'DAY_OPENED',
      category: 'SHIFT',
      details: `Opened new Business Day ${newDay.displayDate} (${newDay.id}) with float ₹${newDay.openingCash}`,
      username: openedBy
    });

    db.notify();
    return newDay;
  }

  public static reopenBusinessDay(businessDayId: string, adminUser: string, reason: string): BusinessDay | null {
    const idx = db.businessDays.findIndex((d) => d.id === businessDayId);
    if (idx === -1) return null;
    const day = db.businessDays[idx];

    day.status = 'REOPENED';
    day.reopenedAt = new Date().toISOString();
    day.reopenedBy = adminUser;
    day.reopenReason = reason;
    day.updatedAt = new Date().toISOString();

    AuditRepository.log({
      action: 'DAY_REOPENED',
      category: 'SECURITY',
      details: `Reopened Business Day ${day.displayDate} (${day.id}) by Admin ${adminUser}. Reason: ${reason}`,
      username: adminUser
    });

    db.notify();
    return day;
  }
}

export class NotificationRepository {
  public static createNotification(notif: Partial<AppNotification>): AppNotification {
    // The same event can arrive twice (LAN and cloud); one id means one notification.
    const already = notif.id ? db.notifications.find((n) => n.id === notif.id) : undefined;
    if (already) return already;
    const newNotif: AppNotification = {
      id: notif.id || `notif-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      type: notif.type || 'MANAGER_ALERT',
      title: notif.title || 'System Notification',
      message: notif.message || '',
      timestamp: notif.timestamp || new Date().toISOString(),
      isRead: notif.isRead ?? false,
      priority: notif.priority || 'NORMAL',
      targetRoles: notif.targetRoles || ['ALL'],
      tableNumber: notif.tableNumber,
      meta: notif.meta || {}
    };

    db.notifications.unshift(newNotif);
    if (db.notifications.length > 200) {
      db.notifications = db.notifications.slice(0, 200);
    }
    db.notify();
    return newNotif;
  }

  public static getNotifications(role?: NotificationRole, unreadOnly?: boolean): AppNotification[] {
    return db.notifications.filter((n) => {
      if (unreadOnly && n.isRead) return false;
      if (!role || role === 'ALL') return true;
      if (!n.targetRoles || n.targetRoles.includes('ALL') || n.targetRoles.includes(role)) return true;
      return false;
    });
  }

  public static getUnreadCount(role?: NotificationRole): number {
    return this.getNotifications(role, true).length;
  }

  public static markAsRead(id: string): void {
    const notif = db.notifications.find((n) => n.id === id);
    if (notif) {
      notif.isRead = true;
      db.notify();
    }
  }

  public static markAllAsRead(role?: NotificationRole): void {
    db.notifications.forEach((n) => {
      if (!role || role === 'ALL' || !n.targetRoles || n.targetRoles.includes('ALL') || n.targetRoles.includes(role)) {
        n.isRead = true;
      }
    });
    db.notify();
  }

  public static clearAll(): void {
    db.notifications = [];
    db.notify();
  }
}

/**
 * SEC-010 fix: table QR tokens used to be `jv_qr_{restaurantId}_{branchId}_tbl_{tableNumber}`
 * — fully derivable from public IDs, so anyone who knew (or guessed) a table
 * number could construct a "valid" token without ever scanning the physical
 * QR code. This generates a high-entropy random suffix instead; the table
 * number stays in the string only for human debuggability, not as the secret.
 */
/**
 * Kiosk Admin/Super Admin-configurable customer-kiosk behavior — which
 * languages the kiosk offers, the idle-timeout thresholds, and the welcome
 * screen's tagline/logo size. These previously lived as literal constants
 * inside the kiosk app itself; this is the real config surface those
 * constants now read from, mirroring QrOrderingRepository's own
 * get/update-with-audit-log shape below.
 */
export class KioskDisplaySettingsRepository {
  public static getSettings(): KioskDisplaySettings {
    // Reads occur during render; initialization must not notify other mounted components.
    return db.kioskDisplaySettings ?? { ...DEFAULT_KIOSK_DISPLAY_SETTINGS };
  }

  public static updateSettings(partial: Partial<KioskDisplaySettings>, actor: string = 'Kiosk Admin'): KioskDisplaySettings {
    const current = this.getSettings();
    if (partial.allowedOrderTypes && (!partial.allowedOrderTypes.length || partial.allowedOrderTypes.some(t => t !== 'DINE_IN' && t !== 'TAKEAWAY'))) throw new Error('Enable at least one supported ordering mode.');
    if (partial.defaultTableId && !db.tables.some(t => t.id === partial.defaultTableId && t.isActive !== false && t.status !== 'BLOCKED')) throw new Error('Choose an active, unblocked table.');
    for (const override of Object.values(partial.orderingOverrides ?? {})) {
      if (override.allowedOrderTypes && (!override.allowedOrderTypes.length || override.allowedOrderTypes.some(t => t !== 'DINE_IN' && t !== 'TAKEAWAY'))) throw new Error('Enable at least one supported ordering mode for each kiosk.');
      if (override.defaultTableId && !db.tables.some(t => t.id === override.defaultTableId && t.isActive !== false && t.status !== 'BLOCKED')) throw new Error('Choose an active, unblocked table for each kiosk.');
    }

    // A restaurant with no enabled languages, or a default that isn't in
    // the enabled list, would leave the kiosk unable to render a language
    // screen at all — reject rather than silently produce that state.
    const nextEnabled = partial.enabledLanguages ?? current.enabledLanguages;
    if (nextEnabled.length === 0) {
      throw new Error('At least one language must remain enabled.');
    }
    const nextDefault = partial.defaultLanguage ?? current.defaultLanguage;
    if (!nextEnabled.includes(nextDefault)) {
      throw new Error(`Default language "${nextDefault}" must be one of the enabled languages.`);
    }

    db.kioskDisplaySettings = { ...current, ...partial };
    KioskConfigurationRepository.markChanged();
    AuditRepository.log({
      action: 'SETTINGS_UPDATE',
      category: 'BUSINESS',
      details: `Updated kiosk display settings: ${Object.keys(partial).join(', ')}`,
      username: actor
    });
    db.notify();
    return db.kioskDisplaySettings;
  }
}

export class WelcomeScreenSettingsRepository {
  public static getSettings(): WelcomeScreenSettings {
    if (!db.welcomeScreenSettings) {
      db.welcomeScreenSettings = { ...DEFAULT_WELCOME_SCREEN_SETTINGS };
    }
    return db.welcomeScreenSettings;
  }

  public static updateSettings(partial: Partial<WelcomeScreenSettings>, actor: string = 'Kiosk Admin'): WelcomeScreenSettings {
    const current = this.getSettings();
    db.welcomeScreenSettings = { ...current, ...partial };
    KioskConfigurationRepository.markChanged();
    AuditRepository.log({
      action: 'SETTINGS_UPDATE',
      category: 'BUSINESS',
      details: `Updated welcome screen settings: ${Object.keys(partial).join(', ')}`,
      username: actor
    });
    db.notify();
    return db.welcomeScreenSettings;
  }
}







