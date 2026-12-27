import { create } from 'zustand';
import { CaptainProfile, CaptainNotification, FoodReadyItem, DiningTable, MenuItem, Category, Order, KOT, SelectedModifier, CustomerAccount } from '@jamanvaar/types';
import {
  captainDb,
  OrderRepository,
  KOTRepository,
  TableRepository,
  isPaidTableAwaitingRelease,
  AuditRepository,
  InventoryRepository,
  db,
  StaffRepository,
  ServiceMessages,
  projectTableBillState,
  CustomerRepository,
  getTerminalId,
  KeyValueStore,
  financialRequestFingerprint,
  type ServiceMessage
} from '@jamanvaar/database';
import type { User } from '@jamanvaar/types';
import { lanMeshSync, StaffSession, SyncOutboxEngine, syncDiningTables, pushServiceMessages, verifyPinWithSync } from '@jamanvaar/sync';

/** Sends what this tablet just changed to the cloud now, not at the next 4 s timer tick, so the kitchen and counter see it within a second. */
function pushNow(): void {
  SyncOutboxEngine.flush();
  void syncDiningTables();
  void pushServiceMessages();
}
import { deviceFetch as captainDeviceFetch } from '../cloud/cloudClient';
import { alertWaiter, isMyTable } from '../alerts';
import { SessionPersistence, AuthStatus, type PersistedSession, priceOrderLines, priceSavedUnpaidOrder, resolveModifierGroups, dishNeedsChoiceBeforeAdd, clampItemQuantity, validateModifiers } from '@jamanvaar/business';

export type Course = 'COURSE_1' | 'COURSE_2' | 'COURSE_3';
export const COURSES: ReadonlyArray<{ id: Course; label: string; short: string }> = [
  { id: 'COURSE_1', label: 'Starters', short: '1st' },
  { id: 'COURSE_2', label: 'Mains', short: '2nd' },
  { id: 'COURSE_3', label: 'Dessert', short: '3rd' }
];

export interface CartItemEntry {
  id: string;
  menuItem: MenuItem;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  selectedModifiers: SelectedModifier[];
  specialNotes?: string;
  course?: Course;
  /** Which guest at the table the dish is for, so the bill can be split by seat. */
  seat?: number;
  isFired: boolean;
  kotId?: string;
  /** The order line this dish became when it was fired; needed to cancel it. */
  orderItemId?: string;
  cancelReason?: string;
  status: 'PENDING' | 'PREPARING' | 'READY' | 'SERVED' | 'CANCELLED';
}

/**
 * Dishes taken but not yet sent to the kitchen (a course held back, or a table opened and closed again) belong to the table,
 * not to the open screen: they are kept per table so closing the workspace, or a reload, does not lose them.
 */
// Table numbers repeat across restaurants and branches. Unknown legacy drafts
// remain untouched for support recovery; they cannot safely be assigned here.
function heldKey(): string | null {
  const tenant = KeyValueStore.get('jamanvaar_tenant_id');
  const branch = KeyValueStore.get('jamanvaar_bound_branch_id');
  return tenant && branch ? `jamanvaar_captain_held_v2:${JSON.stringify([tenant, branch])}` : null;
}
function readHeld(): Record<string, CartItemEntry[]> {
  try {
    const key = heldKey();
    if (!key) return {};
    const parsed: unknown = JSON.parse(KeyValueStore.get(key) ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, items]) => Array.isArray(items)).map(([table, items]) => [table, (items as unknown[]).filter((item): item is CartItemEntry => {
      if (!item || typeof item !== 'object') return false;
      const line = item as Partial<CartItemEntry>;
      return typeof line.id === 'string' && !!line.menuItem && typeof line.menuItem.id === 'string' && typeof line.quantity === 'number' && Number.isFinite(line.quantity) && line.quantity > 0 && Array.isArray(line.selectedModifiers) && line.isFired === false && line.status !== 'CANCELLED';
    })]));
  } catch {
    return {};
  }
}
function writeHeld(all: Record<string, CartItemEntry[]>): void {
  try {
    const key = heldKey();
    if (key) KeyValueStore.set(key, JSON.stringify(all));
  } catch {
    // Storage unavailable: held dishes last until the screen is closed.
  }
}
export function heldForTable(tableNumber: string): CartItemEntry[] {
  return (readHeld()[tableNumber] ?? []).filter((ci) => !ci.isFired);
}
function saveHeld(tableNumber: string, items: CartItemEntry[]): void {
  const all = readHeld();
  if (items.length === 0) delete all[tableNumber];
  else all[tableNumber] = items;
  writeHeld(all);
}
function moveHeld(from: string, to: string): void {
  const all = readHeld();
  if (!all[from]?.length) return;
  all[to] = [...(all[to] ?? []), ...all[from]];
  delete all[from];
  writeHeld(all);
}

export interface InternalMessage {
  id: string;
  senderName: string;
  senderRole: 'CAPTAIN' | 'KITCHEN' | 'POS' | 'MANAGER';
  recipient: 'CAPTAIN' | 'KITCHEN' | 'POS' | 'MANAGER' | 'ALL';
  tableNumber?: string;
  presetText: string;
  customNote?: string;
  status: 'SENT' | 'DELIVERED' | 'SEEN' | 'ACKNOWLEDGED' | 'RESOLVED';
  createdAt: string;
  updatedAt: string;
}

export interface CustomerRequest {
  id: string;
  tableNumber: string;
  /** HELP: a guest tapped "Call Staff" at a self-order kiosk — no table-service type fits, and it needs its own icon. */
  type: 'WATER' | 'PLATES' | 'CUTLERY' | 'TISSUE' | 'CLEANING' | 'MANAGER' | 'BILL' | 'HELP' | 'OTHER';
  notes?: string;
  createdAt: string;
  isAcknowledged: boolean;
  isResolved: boolean;
}

const CAPTAIN_PERMISSIONS: CaptainProfile['permissions'] = {
  CAN_REQUEST_BILL: true,
  CAN_VIEW_BILL: true,
  CAN_PRINT_BILL: false,
  CAN_ACCEPT_CASH: false,
  CAN_ACCEPT_UPI: false,
  CAN_ACCEPT_CARD: false,
  CAN_SETTLE_ORDER: false,
  CAN_APPLY_DISCOUNT: false,
  CAN_VOID_ITEM: false,
  CAN_TRANSFER_TABLE: true,
  CAN_MERGE_TABLE: true
};

/** The signed-in waiter, built from their real staff record (never a made-up profile). */
function profileFromUser(user: User): CaptainProfile {
  return {
    id: user.id,
    employeeId: user.username,
    name: user.fullName,
    pin: '',
    role: 'CAPTAIN',
    // Tables are not pre-assigned to a waiter: every table is open to everyone, and "my tables"
    // means the tables this waiter seated.
    assignedTableIds: [],
    assignedTableNumbers: [],
    activeShiftId: '',
    permissions: CAPTAIN_PERMISSIONS
  };
}

/** Guest counts a table can actually seat. */
export function guestCountOptions(capacity: number): number[] {
  const max = Math.max(1, Math.min(Math.floor(capacity) || 1, 12));
  return Array.from({ length: max }, (_, i) => i + 1);
}

/** Tables this waiter seated. */
export function selectMyTables(tables: DiningTable[], captain: CaptainProfile | null): DiningTable[] {
  if (!captain) return [];
  // A table freed at the counter can still carry the waiter's name; it is only "mine" while it is in use.
  return tables.filter((t) => !!t.openedById && t.openedById === captain.id && (t.status !== 'AVAILABLE' || !!t.currentOrderId));
}

export const PRESET_MESSAGES = [
  'Customer waiting for order',
  'Extra water required',
  'Extra plates required',
  'Extra cutlery required',
  'Tissue / Napkins required',
  'Table cleaning required',
  'Food taking too long',
  'Customer complaint regarding food',
  'Manager assistance required at table',
  'Bill clarification required',
  'Item unavailable in kitchen',
  'Special customer allergy / diet request',
  'Kitchen clarification needed',
  'Order modification requested by guest'
];

interface CaptainState {
  // Authentication & Shift
  currentCaptain: CaptainProfile | null;
  /** Formal auth state machine — never use raw boolean for guard logic */
  authStatus: AuthStatus;
  /** Backward-compat shim */
  isLoggedIn: boolean;
  activeShiftStartTime: string | null;

  // Active Floor & Table
  tables: DiningTable[];
  selectedTable: DiningTable | null;
  draftScope: string | null;
  selectedTableOrder: Order | null;
  tableFilter: 'MY_TABLES' | 'ALL_TABLES' | 'OCCUPIED' | 'FOOD_READY' | 'BILL_REQUESTED';
  selectedZone: string;
  guestCount: number;
  /** The guest attached to the current table's order (CRM record, loyalty points) — redemption itself
   *  still happens at the till in POS, where the manager-approval discount gate already lives. */
  attachedCustomer: CustomerAccount | null;

  // Operational Messages & Customer Requests
  messages: InternalMessage[];
  customerRequests: CustomerRequest[];

  // Menu & Cart
  categories: Category[];
  menuItems: MenuItem[];
  searchQuery: string;
  selectedCategory: string;
  dietaryFilter: 'ALL' | 'VEG' | 'JAIN' | 'NON_VEG';
  quickFilter: 'ALL' | 'POPULAR' | 'FAST_PREP' | 'BREADS';
  cartItems: CartItemEntry[];

  // Navigation & Modals
  activeTab: 'TABLES' | 'ORDERS' | 'FOOD_READY' | 'KOTS' | 'MESSAGES' | 'CUSTOMERS' | 'SHIFT' | 'REQUESTS';
  isTableWorkspaceOpen: boolean;
  tableWorkspaceTab: 'ORDER' | 'CART' | 'KOTS' | 'CUSTOMER' | 'BILL';
  customizingItem: MenuItem | null;
  isTransferModalOpen: boolean;
  isMergeModalOpen: boolean;
  isCustomerModalOpen: boolean;
  isNewMessageModalOpen: boolean;

  // Live Queues
  kots: KOT[];
  foodReadyItems: FoodReadyItem[];
  notifications: CaptainNotification[];
  shiftStats: {
    tablesServed: number;
    ordersTaken: number;
    kotsSent: number;
    foodServed: number;
    billsRequested: number;
  };
  // Actions
  /** Why the last sign-in was refused, in words for the person at the keypad (BUG-147). Null when there is nothing to say. */
  loginError: string | null;
  login: (pin: string) => Promise<boolean>;
  /** The owner/manager password escape hatch: signs that person into the terminal directly, no local PIN involved. */
  loginAsOwnerOrManager: (fullName: string, role: 'OWNER' | 'MANAGER') => void;
  logout: () => boolean;
  /** Signs the saved staff member back in once the local database has loaded (the store is created before it has). */
  restoreSession: () => void;
  handover: (pin: string, note: string) => Promise<boolean>;
  setActiveTab: (tab: 'TABLES' | 'ORDERS' | 'FOOD_READY' | 'KOTS' | 'MESSAGES' | 'CUSTOMERS' | 'SHIFT' | 'REQUESTS') => void;
  setTableWorkspaceTab: (tab: 'ORDER' | 'CART' | 'KOTS' | 'CUSTOMER' | 'BILL') => void;
  openTableWorkspace: (table: DiningTable) => void;
  closeTableWorkspace: () => void;
  setTableFilter: (filter: 'MY_TABLES' | 'ALL_TABLES' | 'OCCUPIED' | 'FOOD_READY' | 'BILL_REQUESTED') => void;
  setSelectedZone: (zone: string) => void;
  setSearchQuery: (q: string) => void;
  setSelectedCategory: (catId: string) => void;
  setDietaryFilter: (f: 'ALL' | 'VEG' | 'JAIN' | 'NON_VEG') => void;
  setQuickFilter: (qf: 'ALL' | 'POPULAR' | 'FAST_PREP' | 'BREADS') => void;
  setCustomizingItem: (item: MenuItem | null) => void;
  setAttachedCustomer: (cust: CustomerAccount | null) => void;
  setIsCustomerModalOpen: (open: boolean) => void;
  setIsNewMessageModalOpen: (open: boolean) => void;

  // Table Management
  selectTable: (table: DiningTable | null) => void;
  openTable: (tableNumber: string, guests?: number) => void;
  setGuestCount: (count: number) => void;
  transferTable: (fromTable: string, toTable: string) => boolean;
  mergeTables: (primaryTable: string, secondaryTable: string) => boolean;
  closeTable: (tableNumber: string) => boolean;

  // Ordering & Cart
  addItemToCart: (
    item: MenuItem,
    modifiers?: SelectedModifier[],
    notes?: string,
    course?: 'COURSE_1' | 'COURSE_2' | 'COURSE_3',
    quantity?: number
  ) => void;
  updateCartQuantity: (itemId: string, delta: number) => void;
  removeCartItem: (itemId: string) => void;
  /** Moves a dish that has not been sent yet to another course (1st starters, 2nd mains, 3rd dessert). */
  setCartItemCourse: (itemId: string, course: Course) => void;
  clearCart: () => void;
  repeatPreviousOrder: (tableNumber: string) => boolean;
  /** Sends the dishes not yet sent to the kitchen: all of them, or only those of the given courses (the rest stay held). */
  sendKOT: (courses?: Course[]) => KOT[] | null;
  sendKOTDurably: (courses?: Course[]) => Promise<KOT[] | null>;
  /**
   * Cancels a dish that was already sent. Needs a manager: pass the manager's PIN unless the signed-in person is one.
   * The dish stays on the bill at no charge and the kitchen screen shows it cancelled.
   */
  cancelDish: (orderItemId: string, reason: string, managerPin?: string) => Promise<{ ok: true } | { ok: false; error: string }>;

  // Food Ready & Bill Actions
  markItemServed: (foodReadyId: string) => void;
  /** The waiter delivered everything the kitchen finished for one table (BUG-148). Returns how many dishes were marked served. */
  serveReadyForTable: (tableNumber: string) => number;
  markEntireKotServed: (kotId: string) => void;
  requestBill: (tableNumber: string, splitNote?: string) => boolean;
  /** Confirms a paid table is ready for the next guests. */
  releaseTable: (tableNumber: string) => boolean;
  setCartItemSeat: (itemId: string, seat: number | undefined) => void;

  // Messaging & Requests
  sendMessage: (
    recipient: 'CAPTAIN' | 'KITCHEN' | 'POS' | 'MANAGER' | 'ALL',
    presetText: string,
    customNote?: string,
    tableNumber?: string
  ) => void;
  /** Messages delivered from other devices (manager, counter...) — shown in the inbox once. */
  receiveMessages: (incoming: ServiceMessage[]) => void;
  acknowledgeMessage: (id: string) => void;
  resolveMessage: (id: string) => void;
  addCustomerRequest: (
    tableNumber: string,
    type: 'WATER' | 'PLATES' | 'CUTLERY' | 'TISSUE' | 'CLEANING' | 'MANAGER' | 'BILL' | 'OTHER',
    notes?: string
  ) => void;
  acknowledgeCustomerRequest: (id: string) => void;
  resolveCustomerRequest: (id: string) => void;

  // Notifications & State Refresh
  markNotificationRead: (id: string) => void;
  clearAllNotifications: () => void;
  refreshState: () => void;
}

/** The first refresh after opening the app only loads what is already ready, without announcing it. */
let readyListPrimed = false;

function prepareCaptainTickets(state: Pick<CaptainState, 'cartItems' | 'selectedTable' | 'selectedTableOrder' | 'currentCaptain' | 'guestCount' | 'attachedCustomer'>, courses?: Course[]) {
    const heldBack = (ci: CartItemEntry) => !!courses && !courses.includes(ci.course ?? 'COURSE_1');
    const unFiredItems = state.cartItems.filter((ci) => !ci.isFired && !heldBack(ci));
    if (unFiredItems.length === 0) return null;
    // Restored drafts and repeat-order callers must pass the same rules as the visible Add flow.
    if (unFiredItems.some(line => {
      const item = db.menuItems.find(item => item.id === line.menuItem.id);
      if (!item || item.isAvailable === false || clampItemQuantity(item, line.quantity) !== line.quantity) return true;
      const groups = resolveModifierGroups(item, db.modifierGroups);
      return !validateModifiers(groups, line.selectedModifiers).isValid || line.selectedModifiers.some(modifier =>
        !groups.some(group => group.id === modifier.groupId && group.options.some(option => option.id === modifier.optionId)));
    })) return null;
    // Each fired dish becomes exactly one order line; the ticket line and the cart entry keep that line's id.
    const stamp = Date.now();
    const lineIdOf = new Map(unFiredItems.map((ci, idx) => [ci.id, `oi-${stamp}-${idx}-${Math.random().toString(36).slice(2, 6)}`] as const));

    // A ticket must say which table it is for: never guess one (used to default to table 1).
    const table = state.selectedTable ? db.tables.find(table => table.id === state.selectedTable!.id) : undefined;
    if (!table) return null;
    const tableNumber = table.tableNumber;
    const captain = state.currentCaptain;

    // 1. Create or Update Order in Database
    let order = table.currentOrderId ? db.orders.find(order => order.id === table.currentOrderId) : undefined;
    if (table.currentOrderId && !order) throw new Error('This table order is unavailable. Refresh before sending dishes.');
    if ((order?.id || null) !== (state.selectedTableOrder?.id || null) ||
        (order && state.selectedTableOrder && order.updatedAt !== state.selectedTableOrder.updatedAt)) throw new Error('This table bill changed on another device. Refresh and review before sending dishes.');
    if (order && (order.paymentStatus === 'SUCCESS' || ['CANCELLED', 'REFUNDED', 'COMPLETED'].includes(order.orderStatus))) throw new Error('This table bill is paid or closed. Open a new table session before sending dishes.');
    if (!order) {
      const orderItems = unFiredItems.map((ci) => ({
        id: lineIdOf.get(ci.id)!,
        orderId: '',
        menuItemId: ci.menuItem.id,
        name: ci.menuItem.name,
        sku: ci.menuItem.sku,
        quantity: ci.quantity,
        unitPrice: ci.unitPrice,
        modifiers: ci.selectedModifiers,
        specialInstructions: ci.specialNotes,
        course: ci.course ?? 'COURSE_1',
        ...(ci.seat ? { seat: ci.seat } : {}),
        totalPrice: ci.totalPrice,
        kitchenStatus: 'PREPARING' as const
      }));

      // Same pricing rules as POS (CGST + SGST, round-off), so both show the same bill (BUG-102).
      const priced = priceOrderLines(orderItems.map((i) => ({ unitPrice: i.unitPrice, quantity: i.quantity, menuItemId: i.menuItemId })), { menuItems: db.menuItems, taxGroups: db.taxGroups });

      order = OrderRepository.createOrder({
        orderType: 'DINE_IN',
        tableId: table.id,
        tableNumber,
        guestCount: state.guestCount,
        captainName: captain?.name,
        customerPhone: state.attachedCustomer?.phone,
        customerName: state.attachedCustomer?.name,
        items: orderItems,
        ...priced,
        paymentMethod: 'CASH',
        paymentStatus: 'PENDING',
        orderStatus: 'PREPARING',
        source_type: 'CAPTAIN',
        syncStatus: 'SAVED_LOCALLY'
      });

      table.currentOrderId = order.id;
      table.status = 'OCCUPIED';
      if (!table.openedById) {
        table.openedById = captain?.id;
        table.openedByName = captain?.name;
      }
    } else {
      const newItems = unFiredItems.map((ci) => ({
        id: lineIdOf.get(ci.id)!,
        orderId: order!.id,
        menuItemId: ci.menuItem.id,
        name: ci.menuItem.name,
        sku: ci.menuItem.sku,
        quantity: ci.quantity,
        unitPrice: ci.unitPrice,
        modifiers: ci.selectedModifiers,
        specialInstructions: ci.specialNotes,
        course: ci.course ?? 'COURSE_1',
        ...(ci.seat ? { seat: ci.seat } : {}),
        totalPrice: ci.totalPrice,
        kitchenStatus: 'PREPARING' as const
      }));

      order.items = [...(order.items || []), ...newItems];
      // Cancelled dishes are at no charge, so they add nothing to the bill.
      Object.assign(order, priceOrderLines(order.items.filter((i) => i.kitchenStatus !== 'CANCELLED').map((i) => ({ unitPrice: i.unitPrice, quantity: i.quantity, menuItemId: i.menuItemId })), { menuItems: db.menuItems, taxGroups: db.taxGroups }));
      order.captainName = order.captainName || captain?.name;
      order.orderStatus = 'PREPARING';
      order.updatedAt = new Date().toISOString();
      // Without this, adding items to an already-existing table order from
      // Captain would never reach the cloud sync bridge — only a brand-new
      // order's creation would (BUG-009's Captain-specific gap).
      order.syncStatus = 'SAVED_LOCALLY';
    }

    InventoryRepository.reconcileOrder(order);

    // 2. Generate KOT strictly for newly fired items
    const kotItems = unFiredItems.map((ci, idx) => ({
      id: `koti-${stamp}-${idx}`,
      menuItemId: ci.menuItem.id,
      name: ci.menuItem.name,
      quantity: ci.quantity,
      modifiers: ci.selectedModifiers,
      specialInstructions: ci.specialNotes,
      kitchenStation: ci.menuItem.kitchenStation || 'Main Kitchen',
      status: 'PREPARING' as const,
      orderItemId: lineIdOf.get(ci.id)!,
      course: ci.course ?? 'COURSE_1',
      ...(ci.seat ? { seat: ci.seat } : {})
    }));

    const generatedKots = KOTRepository.generateKOT({
      orderId: order.id,
      orderNumber: order.orderNumber,
      tokenNumber: order.tokenNumber,
      tableNumber,
      orderType: 'DINE_IN',
      items: kotItems,
      cashierName: captain?.name || '',
      serverName: captain?.name
    });

    return { order, generatedKots, lineIdOf, tableNumber, unFiredItems };
}

/**
 * Who a saved session names, if they may still use this tablet (BUG-106): a real staff member who still exists and is
 * active, or the owner/manager who signed in with the restaurant ID and password. SessionPersistence.load() has already
 * refused a session older than its limits, so after 2 hours unused this returns nothing and the PIN is asked.
 */
function restoredCaptainFrom(session: PersistedSession | null): CaptainProfile | null {
  if (!session) return null;
  const user = db.users.find((u) => u.id === session.userId && u.isActive !== false);
  if (user) return profileFromUser(user);
  if (!session.userId.startsWith('cloud-session-')) return null;
  const at = new Date().toISOString();
  return profileFromUser({ id: session.userId, restaurantId: session.restaurantId, username: session.fullName, fullName: session.fullName, email: '', roleId: session.roleId, isActive: true, createdAt: at, updatedAt: at });
}

export const useCaptainStore = create<CaptainState>((set, get) => {
  // Restore persisted captain session on store init (the local database may not have loaded yet: see restoreSession).
  const restoredCaptain = restoredCaptainFrom(SessionPersistence.load('captain'));
  const initialAuthStatus: AuthStatus = restoredCaptain ? 'AUTHENTICATED' : 'UNAUTHENTICATED';

  return {
  currentCaptain: restoredCaptain,
  authStatus: initialAuthStatus,
  isLoggedIn: initialAuthStatus === 'AUTHENTICATED',
  activeShiftStartTime: new Date().toISOString(),

  tables: captainDb.tables,
  selectedTable: null,
  draftScope: null,
  selectedTableOrder: null,
  tableFilter: 'ALL_TABLES',
  selectedZone: 'ALL',
  guestCount: 2,
  attachedCustomer: null,

  // A fresh captain session starts with an empty inbox/request queue — these
  // used to seed fake in-progress chatter and guest requests that made a
  // brand-new session look like it already had live activity in progress.
  messages: [],

  customerRequests: [],

  // A fresh shift starts at zero — these used to seed non-zero demo values
  // that made a brand-new shift look like it already had activity.
  shiftStats: {
    tablesServed: 0,
    ordersTaken: 0,
    kotsSent: 0,
    foodServed: 0,
    billsRequested: 0
  },

  categories: captainDb.categories,
  menuItems: captainDb.menuItems,
  searchQuery: '',
  selectedCategory: 'ALL',
  dietaryFilter: 'ALL',
  quickFilter: 'ALL',
  cartItems: [],

  activeTab: 'TABLES',
  isTableWorkspaceOpen: false,
  tableWorkspaceTab: 'ORDER',
  customizingItem: null,
  isTransferModalOpen: false,
  isMergeModalOpen: false,
  isCustomerModalOpen: false,
  isNewMessageModalOpen: false,

  kots: captainDb.kots,
  // Real food-ready items and notifications arrive from actual kitchen
  // activity (see markFoodReady/notification-pushing actions below) — a
  // fresh session has none yet, rather than two pre-baked fake tickets.
  foodReadyItems: [],
  notifications: [],

  loginError: null,

  login: async (pin: string) => {
    // Centralised, hashed PIN verification (BUG-005/006/009/011) — same path as POS/KDS/Kiosk.
    const candidate = (await verifyPinWithSync(pin))?.user;
    // A PIN for a role that does not work the floor is refused (BUG-118).
    const matchedUser = candidate && StaffRepository.canUseTerminal(candidate.roleId, 'CAPTAIN') ? candidate : undefined;
    // A correct PIN on the wrong screen is not a typo: say so, the way POS does (BUG-147).
    const deniedMessage = candidate && !matchedUser ? StaffRepository.terminalDeniedMessage(candidate.roleId, 'CAPTAIN') : null;
    set({ loginError: deniedMessage });

    if (matchedUser) {
      const captainProfile = profileFromUser(matchedUser);
      const startTime = new Date().toISOString();
      void StaffSession.signIn(pin, captainDeviceFetch); // the server names who is on the floor (best effort offline)
      SessionPersistence.save('captain', {
        userId: matchedUser.id,
        fullName: matchedUser.fullName,
        roleId: matchedUser.roleId || 'CAPTAIN',
        restaurantId: matchedUser.restaurantId || db.restaurant.id,
        terminalId: getTerminalId('CAPTAIN')
      });
      set({
        currentCaptain: captainProfile,
        authStatus: 'AUTHENTICATED',
        isLoggedIn: true,
        activeShiftStartTime: startTime
      });
      AuditRepository.log({
        action: 'CAPTAIN_LOGIN',
        category: 'AUTH',
        details: `Staff member ${matchedUser.fullName} logged in on Floor Handheld`,
        username: matchedUser.fullName
      });
      return true;
    }
    return false;
  },

  loginAsOwnerOrManager: (fullName: string, role: 'OWNER' | 'MANAGER') => {
    const roleId = role === 'OWNER' ? 'role-owner' : 'role-manager';
    const now = new Date().toISOString();
    const syntheticUser: User = {
      id: `cloud-session-${role.toLowerCase()}`,
      restaurantId: db.restaurant.id,
      username: fullName,
      fullName,
      email: '',
      roleId,
      isActive: true,
      createdAt: now,
      updatedAt: now
    };
    SessionPersistence.save('captain', {
      userId: syntheticUser.id,
      fullName: syntheticUser.fullName,
      roleId: syntheticUser.roleId,
      restaurantId: syntheticUser.restaurantId,
      terminalId: getTerminalId('CAPTAIN')
    });
    set({
      currentCaptain: profileFromUser(syntheticUser),
      authStatus: 'AUTHENTICATED',
      isLoggedIn: true,
      activeShiftStartTime: now
    });
    AuditRepository.log({
      action: 'CAPTAIN_LOGIN',
      category: 'AUTH',
      details: `${fullName} signed into Floor Handheld with the owner/manager password (not a staff PIN)`,
      username: fullName
    });
  },

  handover: async (pin, note) => {
    const outgoing = get().currentCaptain;
    if (!outgoing) return false;
    if (get().cartItems.some(item => !item.isFired && item.status !== 'CANCELLED')) {set({loginError:'Send or deliberately remove unsent dishes before handing over.'});return false;}
    const receiver = (await verifyPinWithSync(pin))?.user;
    if (!receiver || !StaffRepository.canUseTerminal(receiver.roleId, 'CAPTAIN')) {set({loginError:'The receiving captain must enter a valid floor staff PIN.'});return false;}
    if (receiver.id === outgoing.id) {set({loginError:'Ask the receiving captain to enter their own PIN.'});return false;}
    const assigned = captainDb.tables.filter(t => t.openedById === outgoing.id && (t.status !== 'AVAILABLE' || !!t.currentOrderId));
    if (!await get().login(pin)) {set({loginError:get().loginError ?? 'The receiving captain must enter a valid staff PIN.'});return false;}
    const incoming = get().currentCaptain!;
    for (const table of assigned) {
      if (table.openedById !== outgoing.id) continue;
      table.openedById = incoming.id; table.openedByName = incoming.name;
    }
    AuditRepository.log({action:'CAPTAIN_HANDOVER',category:'AUTH',username:incoming.name,details:`${incoming.name} accepted ${assigned.length} table(s) from ${outgoing.name}. ${note.trim().slice(0,500)}`});
    ServiceMessages.enqueue({kind:'MESSAGE',recipient:'MANAGER',senderName:incoming.name,presetText:`Floor handover accepted: ${outgoing.name} → ${incoming.name}`,customNote:`Tables: ${assigned.map(t => t.tableNumber).join(', ') || 'none'}. ${note.trim().slice(0,500)}`});
    captainDb.notify(); get().refreshState();pushNow();return true;
  },

  restoreSession: () => {
    const restored = get().isLoggedIn ? get().currentCaptain : restoredCaptainFrom(SessionPersistence.load('captain'));
    StaffSession.keepOnlyFor(restored?.id); // the server proof must name the person signed in on screen, or nobody
    if (restored && !get().isLoggedIn) set({ currentCaptain: restored, authStatus: 'AUTHENTICATED', isLoggedIn: true });
  },

  logout: () => {
    // Every sign-out entry point shares this guard, including future UI callers.
    if (get().cartItems.some(item => !item.isFired && item.status !== 'CANCELLED')) return false;
    SessionPersistence.clear('captain');
    StaffSession.clear();
    set({
      currentCaptain: null,
      authStatus: 'UNAUTHENTICATED',
      isLoggedIn: false,
      selectedTable: null,
      isTableWorkspaceOpen: false,
      cartItems: []
    });
    return true;
  },

  setActiveTab: (tab) => set({ activeTab: tab }),
  setTableWorkspaceTab: (tab) => set({ tableWorkspaceTab: tab }),
  openTableWorkspace: (table) => {
    get().selectTable(table);
    set({ isTableWorkspaceOpen: true, tableWorkspaceTab: 'ORDER' });
  },
  closeTableWorkspace: () => {
    set({ isTableWorkspaceOpen: false });
  },
  setTableFilter: (filter) => set({ tableFilter: filter }),
  setSelectedZone: (zone) => set({ selectedZone: zone }),
  setSearchQuery: (q) => set({ searchQuery: q }),
  setSelectedCategory: (catId) => set({ selectedCategory: catId }),
  setDietaryFilter: (f) => set({ dietaryFilter: f }),
  setQuickFilter: (qf) => set({ quickFilter: qf }),
  setCustomizingItem: (item) => set({ customizingItem: item }),
  // Attaching reaches the order immediately if one already exists (a guest giving their number partway
  // through the meal, after the first KOT) — sendKOT's own order-creation branch covers the case where
  // nothing has been ordered yet. Either way it is the real order.customerPhone that settleOrder reads
  // to actually earn points, not just something shown on this screen.
  setAttachedCustomer: (cust) => {
    set({ attachedCustomer: cust });
    const order = get().selectedTableOrder;
    if (order) {
      const updated = OrderRepository.updateOrder(order.id, { customerPhone: cust?.phone, customerName: cust?.name });
      if (updated) set({ selectedTableOrder: updated });
    }
  },
  setIsCustomerModalOpen: (open) => set({ isCustomerModalOpen: open }),
  setIsNewMessageModalOpen: (open) => set({ isNewMessageModalOpen: open }),

  // Table Selection & Management
  selectTable: (table) => {
    if (!table) {
      set({ selectedTable: null, selectedTableOrder: null, cartItems: [], attachedCustomer: null });
      return;
    }

    // Match active order for this table
    const activeOrder = table.currentOrderId
      ? captainDb.orders.find((o) => o.id === table.currentOrderId) || null
      : captainDb.orders.find(
          (o) =>
            o.tableNumber === table.tableNumber &&
            o.orderStatus !== 'COMPLETED' &&
            o.orderStatus !== 'CANCELLED'
        ) || null;

    let loadedCart: CartItemEntry[] = [];
    if (activeOrder && activeOrder.items) {
      loadedCart = activeOrder.items.map((it, idx) => {
        const foundItem = captainDb.menuItems.find((m) => m.id === it.menuItemId);
        const menuItem: MenuItem = foundItem || {
          id: it.menuItemId,
          categoryId: 'cat-1',
          name: it.name,
          sku: it.sku,
          description: '',
          price: it.unitPrice,
          isAvailable: true,
          isPopular: false,
          isNew: false,
          isFeatured: false,
          dietaryType: 'VEG',
          spiceLevel: 'MILD',
          kitchenStation: 'Main Kitchen',
          prepTimeMinutes: 15,
          allergens: [],
          modifierGroupIds: [],
          sortOrder: 1
        };

        return {
          id: it.id || `ci-${idx}`,
          menuItem,
          quantity: it.quantity,
          unitPrice: it.unitPrice,
          totalPrice: it.totalPrice,
          selectedModifiers: it.modifiers || [],
          specialNotes: it.specialInstructions,
          course: (it.course as Course | undefined),
          ...(it.seat ? { seat: it.seat } : {}),
          isFired: true,
          orderItemId: it.id,
          cancelReason: it.cancelReason,
          status: it.kitchenStatus === 'CANCELLED' ? 'CANCELLED' : 'PREPARING'
        };
      });
    }

    // A free table has nothing waiting for it; an occupied one gets back the dishes taken but not yet sent.
    let held: CartItemEntry[] = [];
    if (table.status === 'AVAILABLE' && !table.currentOrderId) saveHeld(table.tableNumber, []);
    else held = heldForTable(table.tableNumber);

    // A table switched to carries whichever guest its own order already has (set earlier this visit, by
    // this captain or another device) — never the previous table's guest left over in this screen's state.
    const tableCustomer = activeOrder?.customerPhone ? CustomerRepository.getByPhone(activeOrder.customerPhone) ?? null : null;

    set({
      selectedTable: table,
      draftScope: heldKey(),
      selectedTableOrder: activeOrder,
      guestCount: table.currentGuests || 2,
      cartItems: [...loadedCart, ...held],
      attachedCustomer: tableCustomer
    });
  },

  openTable: (tableNumber, guests = 2) => {
    saveHeld(tableNumber, []); // a new party never inherits the last one's unsent dishes
    const tbl = captainDb.tables.find((t) => t.tableNumber === tableNumber);
    if (tbl) {
      const captain = get().currentCaptain;
      tbl.status = 'OCCUPIED';
      tbl.currentGuests = Math.max(1, Math.min(guests, tbl.capacity || guests));
      if (!tbl.openedById) {
        tbl.openedById = captain?.id;
        tbl.openedByName = captain?.name;
      }
      captainDb.notify();
    }

    get().selectTable(tbl || null);
    set((s) => ({
      guestCount: guests,
      shiftStats: {
        ...s.shiftStats,
        tablesServed: s.shiftStats.tablesServed + 1
      }
    }));

    AuditRepository.log({
      action: 'TABLE_OPENED',
      category: 'ORDER',
      details: `Table #${tableNumber} opened with ${guests} guests by ${get().currentCaptain?.name}`,
      username: get().currentCaptain?.name || 'Captain'
    });

    lanMeshSync.broadcast('TABLE_OPENED', {
      tableNumber,
      guestCount: guests,
      captainName: get().currentCaptain?.name || 'Captain'
    });
    pushNow();
  },

  setGuestCount: (count) => {
    const st = get();
    if (st.selectedTable) {
      st.selectedTable.currentGuests = count;
      captainDb.notify();
      lanMeshSync.broadcast('TABLE_STATUS_CHANGED', {
        tableNumber: st.selectedTable.tableNumber,
        status: st.selectedTable.status,
        guestCount: count
      });
    }
    set({ guestCount: count });
  },

  transferTable: (fromTable, toTable) => {
    const from = captainDb.tables.find((t) => t.tableNumber === fromTable);
    const to = captainDb.tables.find((t) => t.tableNumber === toTable);

    if (!from || !to || from.id === to.id) return false;
    // Nothing to move from an empty table, and never onto a table that is already in use (BUG-111).
    if (from.status === 'AVAILABLE' && !from.currentOrderId) return false;
    if (to.status !== 'AVAILABLE' || to.currentOrderId) return false;

    const guestCount = from.currentGuests || 2;
    to.status = from.status;
    to.currentGuests = from.currentGuests;
    to.currentOrderId = from.currentOrderId;
    to.openedById = from.openedById || get().currentCaptain?.id;
    to.openedByName = from.openedByName || get().currentCaptain?.name;

    from.status = 'AVAILABLE';
    from.currentGuests = undefined;
    from.currentOrderId = undefined;
    from.openedById = undefined;
    from.openedByName = undefined;

    if (to.currentOrderId) {
      const ord = captainDb.orders.find((o) => o.id === to.currentOrderId);
      if (ord) {
        ord.tableNumber = toTable;
        ord.tableId = to.id;
        ord.updatedAt = new Date().toISOString();
        ord.syncStatus = 'SAVED_LOCALLY';
        captainDb.kots.filter((k) => k.orderId === ord.id).forEach((k) => { k.tableNumber = toTable; });
      }
    }

    captainDb.notify();
    moveHeld(fromTable, toTable);
    get().selectTable(to);

    AuditRepository.log({
      action: 'TABLE_TRANSFERRED',
      category: 'ORDER',
      details: `Table transferred from #${fromTable} to #${toTable} by ${get().currentCaptain?.name}`,
      username: get().currentCaptain?.name || 'Captain'
    });

    lanMeshSync.broadcast('TABLE_TRANSFERRED', {
      fromTable,
      toTable,
      guestCount
    });

    pushNow();
    return true;
  },

  mergeTables: (primaryTable, secondaryTable) => {
    const prim = captainDb.tables.find((t) => t.tableNumber === primaryTable);
    const sec = captainDb.tables.find((t) => t.tableNumber === secondaryTable);

    if (!prim || !sec || prim.id === sec.id) return false;
    // Both tables must be in use, and the one being kept must have an order to add to (BUG-111).
    const primaryOrder = prim.currentOrderId ? captainDb.orders.find((o) => o.id === prim.currentOrderId) : undefined;
    if (!primaryOrder) return false;
    if (sec.status === 'AVAILABLE' && !sec.currentOrderId) return false;

    const secondaryOrder = sec.currentOrderId && sec.currentOrderId !== primaryOrder.id
      ? captainDb.orders.find((o) => o.id === sec.currentOrderId)
      : undefined;

    if (secondaryOrder) {
      primaryOrder.items = [...primaryOrder.items, ...secondaryOrder.items.map((it) => ({ ...it, orderId: primaryOrder.id }))];
      const priced = priceOrderLines(primaryOrder.items.map((i) => ({ unitPrice: i.unitPrice, quantity: i.quantity, menuItemId: i.menuItemId })), { menuItems: db.menuItems, taxGroups: db.taxGroups });
      Object.assign(primaryOrder, priced, { updatedAt: new Date().toISOString(), syncStatus: 'SAVED_LOCALLY' as const });

      // The second table's dishes are still being cooked: their tickets now belong to the merged order.
      captainDb.kots.filter((k) => k.orderId === secondaryOrder.id).forEach((k) => {
        k.orderId = primaryOrder.id;
        k.orderNumber = primaryOrder.orderNumber;
      });
      secondaryOrder.orderStatus = 'CANCELLED';
      secondaryOrder.updatedAt = new Date().toISOString();
      secondaryOrder.syncStatus = 'SAVED_LOCALLY';
    }

    prim.status = 'OCCUPIED';
    prim.currentGuests = (prim.currentGuests || 2) + (sec.currentGuests || 2);
    sec.status = 'OCCUPIED';
    sec.currentOrderId = primaryOrder.id;

    captainDb.notify();
    moveHeld(secondaryTable, primaryTable);
    get().selectTable(prim);

    AuditRepository.log({
      action: 'TABLE_MERGED',
      category: 'ORDER',
      details: `Table #${secondaryTable} merged into Table #${primaryTable} by ${get().currentCaptain?.name}`,
      username: get().currentCaptain?.name || 'Captain'
    });

    lanMeshSync.broadcast('TABLE_STATUS_CHANGED', {
      tableNumber: primaryTable,
      status: 'OCCUPIED',
      guestCount: prim.currentGuests
    });

    pushNow();
    return true;
  },

  closeTable: (tableNumber: string) => {
    const tbl = captainDb.tables.find((t) => t.tableNumber === tableNumber);
    if (!tbl) return false;
    saveHeld(tableNumber, []);

    // Table occupancy, kitchen progress and money are independent lifecycles.
    if (!TableRepository.updateTableStatus(tbl.id, 'AVAILABLE')) return false;

    if (get().selectedTable?.tableNumber === tableNumber) {
      set({
        selectedTable: null,
        selectedTableOrder: null,
        cartItems: [],
        isTableWorkspaceOpen: false
      });
    }

    AuditRepository.log({
      action: 'TABLE_CLOSED',
      category: 'ORDER',
      details: `Table #${tableNumber} finalized and marked AVAILABLE by ${get().currentCaptain?.name}`,
      username: get().currentCaptain?.name || 'Captain'
    });

    lanMeshSync.broadcast('TABLE_STATUS_CHANGED', {
      tableNumber,
      status: 'AVAILABLE'
    });

    get().refreshState();
    pushNow();
    return true;
  },

  // Cart & Ordering
  addItemToCart: (item, modifiers = [], notes = '', course = 'COURSE_1', quantity = 1) => {
    if (item.allergens?.length && !notes.includes('Declared allergens:')) notes = [notes, 'Declared allergens: ' + item.allergens.join(', ')].filter(Boolean).join(' | ');
    if (item.isAvailable === false) {
      console.warn(`Cannot add unavailable dish "${item.name}" to cart.`);
      return;
    }

    const state = get();
    // EC-03: configured min/max quantity rules apply no matter which screen added the dish.
    const groups = resolveModifierGroups(item, db.modifierGroups);
    if (!validateModifiers(groups, modifiers).isValid || modifiers.some(modifier =>
      !groups.some(group => group.id === modifier.groupId && group.options.some(option => option.id === modifier.optionId)))) return;
    quantity = clampItemQuantity(item, quantity);
    const modDelta = modifiers.reduce((acc, m) => acc + (m.priceDelta || 0), 0);
    const unitPrice = item.price + modDelta;

    const existingIdx = state.cartItems.findIndex(
      (ci) =>
        ci.menuItem.id === item.id &&
        !ci.isFired &&
        ci.specialNotes === notes &&
        ci.course === course &&
        JSON.stringify(ci.selectedModifiers) === JSON.stringify(modifiers)
    );

    let updatedCart: CartItemEntry[];

    if (existingIdx !== -1) {
      updatedCart = [...state.cartItems];
      const newQty = clampItemQuantity(item, updatedCart[existingIdx].quantity + quantity);
      updatedCart[existingIdx].quantity = newQty;
      updatedCart[existingIdx].totalPrice = unitPrice * newQty;
    } else {
      const newEntry: CartItemEntry = {
        id: `citem-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        menuItem: item,
        quantity,
        unitPrice,
        totalPrice: unitPrice * quantity,
        selectedModifiers: modifiers,
        specialNotes: notes,
        course,
        isFired: false,
        status: 'PENDING'
      };
      updatedCart = [...state.cartItems, newEntry];
    }

    set({ cartItems: updatedCart });
  },

  updateCartQuantity: (itemId, delta) => {
    const state = get();
    const updated = state.cartItems
      .map((ci) => {
        if (ci.id === itemId && !ci.isFired) {
          const rawQty = ci.quantity + delta;
          // Below the dish's configured minimum (default 1) means "remove it", not an invalid
          // partial quantity — same rule as POS/Kiosk (EC-03).
          if (rawQty < (ci.menuItem.minQuantity ?? 1)) return null;
          const nextQty = clampItemQuantity(ci.menuItem, rawQty);
          return {
            ...ci,
            quantity: nextQty,
            totalPrice: ci.unitPrice * nextQty
          };
        }
        return ci;
      })
      .filter(Boolean) as CartItemEntry[];

    set({ cartItems: updated });
  },

  removeCartItem: (itemId) => {
    const state = get();
    set({
      cartItems: state.cartItems.filter((ci) => ci.id !== itemId || ci.isFired)
    });
  },

  setCartItemCourse: (itemId, course) => {
    set({ cartItems: get().cartItems.map((ci) => (ci.id === itemId && !ci.isFired ? { ...ci, course } : ci)) });
  },

  setCartItemSeat: (itemId, seat) => {
    set({ cartItems: get().cartItems.map((ci) => (ci.id === itemId && !ci.isFired ? { ...ci, seat } : ci)) });
  },

  clearCart: () => {
    set({ cartItems: [] });
  },

  repeatPreviousOrder: (tableNumber) => {
    const pastOrder = captainDb.orders.find(
      (o) => o.tableNumber === tableNumber && o.orderStatus === 'COMPLETED'
    );

    if (!pastOrder || !pastOrder.items || pastOrder.items.length === 0) return false;

    pastOrder.items.forEach((it) => {
      const mi = captainDb.menuItems.find((m) => m.id === it.menuItemId);
      if (mi) {
        get().addItemToCart(mi, it.modifiers || [], it.specialInstructions, 'COURSE_1', it.quantity);
      }
    });

    return true;
  },

  sendKOTDurably: async (courses) => {
    const current = get();
    if (!current.selectedTable || !current.cartItems.some(line => !line.isFired && (!courses || courses.includes(line.course ?? 'COURSE_1')))) return null;
    const state = { cartItems: structuredClone(current.cartItems), selectedTable: { ...current.selectedTable },
      selectedTableOrder: current.selectedTableOrder ? structuredClone(current.selectedTableOrder) : null,
      currentCaptain: current.currentCaptain ? { ...current.currentCaptain } : null,
      guestCount: current.guestCount, attachedCustomer: current.attachedCustomer ? { ...current.attachedCustomer } : null };
    const fingerprint = await financialRequestFingerprint(JSON.stringify({ operation: 'CAPTAIN_KOT_V1',
      restaurant: db.restaurant.id, branch: db.outlet.id, device: getTerminalId('CAPTAIN'),
      tableId: state.selectedTable.id, captain: state.currentCaptain?.id, guestCount: state.guestCount,
      customerPhone: state.attachedCustomer?.phone, courses: courses ? [...courses].sort() : null,
      cart: state.cartItems.filter(line => !line.isFired).map(line => ({ id: line.id, menuItemId: line.menuItem.id,
        quantity: line.quantity, unitPrice: line.unitPrice, totalPrice: line.totalPrice, selectedModifiers: line.selectedModifiers,
        specialNotes: line.specialNotes, course: line.course, seat: line.seat })) }));
    const result = await db.commitFinancialMutation(fingerprint, () => {
      const prepared = prepareCaptainTickets(state, courses);
      if (!prepared) throw new Error('Review the dish quantities and required choices before sending to the kitchen.');
      AuditRepository.log({ action: 'KOT_FIRED', category: 'ORDER', username: state.currentCaptain?.name || 'Captain',
        details: `KOT saved for Table #${prepared.tableNumber} (${prepared.unFiredItems.length} dishes)` });
      return { orderId: prepared.order.id, kotIds: prepared.generatedKots.map(kot => kot.id),
        lineIds: [...prepared.lineIdOf].map(([cartId, orderItemId]) => ({ cartId, orderItemId })) };
    });
    const order = db.orders.find(order => order.id === result.result.orderId);
    if (!order) throw new Error('Kitchen submission saved; the order needs recovery. Do not send the same dishes again.');
    const tickets = result.result.kotIds.map(id => db.kots.find(kot => kot.id === id)).filter((kot): kot is NonNullable<typeof kot> => !!kot);
    if (get().selectedTable?.id === state.selectedTable.id) {
      const links = new Map(result.result.lineIds.map(line => [line.cartId, line.orderItemId]));
      set({ selectedTableOrder: order, cartItems: get().cartItems.map(line => links.has(line.id)
        ? { ...line, isFired: true, orderItemId: links.get(line.id), status: 'PREPARING' as const } : line), kots: db.kots,
        shiftStats: { ...get().shiftStats,
          ordersTaken: get().shiftStats.ordersTaken + (result.outcome === 'COMMITTED' ? 1 : 0),
          kotsSent: get().shiftStats.kotsSent + (result.outcome === 'COMMITTED' ? tickets.length : 0) } });
      saveHeld(state.selectedTable.tableNumber, get().cartItems.filter(line => !line.isFired));
    }
    try { await db.acknowledgeFinancialMutation(result.operationId); }
    catch { console.warn('Kitchen submission saved; local acknowledgement needs recovery.'); }
    if (result.outcome === 'COMMITTED') {
      try { lanMeshSync.broadcast('ORDER_CREATED', order); lanMeshSync.broadcast('KOT_CREATED', tickets); }
      catch { console.warn('Saved kitchen submission is waiting for live notification.'); }
    }
    pushNow();
    return tickets;
  },

  sendKOT: (courses) => {
    const state = get();
    if (db.supportsFinancialCommands()) throw new Error('Use acknowledged kitchen submission before marking dishes as sent.');
    const prepared = prepareCaptainTickets(state, courses);
    if (!prepared) return null;
    const { order, generatedKots, lineIdOf, tableNumber, unFiredItems } = prepared;
    // 3. Mark cart items as fired
    const updatedCart = state.cartItems.map((ci) =>
      lineIdOf.has(ci.id) ? { ...ci, isFired: true, orderItemId: lineIdOf.get(ci.id), status: 'PREPARING' as const } : ci
    );

    set({
      selectedTableOrder: order,
      cartItems: updatedCart,
      kots: captainDb.kots,
      shiftStats: {
        ...state.shiftStats,
        ordersTaken: state.shiftStats.ordersTaken + 1,
        kotsSent: state.shiftStats.kotsSent + generatedKots.length
      }
    });

    AuditRepository.log({
      action: 'KOT_FIRED',
      category: 'ORDER',
      details: `KOT fired for Table #${tableNumber} (${unFiredItems.length} items) by ${state.currentCaptain?.name}`,
      username: state.currentCaptain?.name || 'Captain'
    });

    lanMeshSync.broadcast('ORDER_CREATED', order);
    lanMeshSync.broadcast('KOT_CREATED', generatedKots);
    lanMeshSync.broadcast('TABLE_STATUS_CHANGED', {
      tableNumber,
      status: 'OCCUPIED',
      guestCount: state.guestCount
    });

    pushNow();
    return generatedKots;
  },

  cancelDish: async (orderItemId, reason, managerPin) => {
    const state = get();
    const order = state.selectedTableOrder;
    if (!order) return { ok: false, error: 'There is no running order on this table.' };
    const line = order.items.find((i) => i.id === orderItemId);
    if (!line) return { ok: false, error: 'That dish is not on this order.' };
    const cleanReason = reason.trim();
    if (cleanReason.length < 3) return { ok: false, error: 'Choose or type a reason.' };

    // Taking a dish off a bill needs a manager: either the person signed in is one, or a manager keys in their PIN.
    const me = state.currentCaptain ? db.users.find((u) => u.id === state.currentCaptain!.id) : undefined;
    const signedInIsManager = me?.roleId === 'role-manager' || me?.roleId === 'role-super-admin';
    let approver = state.currentCaptain?.name;
    if (!signedInIsManager) {
      if (!managerPin) return { ok: false, error: 'A manager must approve cancelling a dish that was already sent.' };
      const verified = await verifyPinWithSync(managerPin);
      if (!verified?.isManager) return { ok: false, error: 'That is not a manager PIN.' };
      approver = verified.user.fullName;
      await StaffSession.approve(managerPin, captainDeviceFetch); // best effort: gives the server proof of who approved
    }

    const actor = `${approver ?? 'Manager'} (for ${state.currentCaptain?.name ?? 'Captain'})`;
    const prepare = () => {
      const current = OrderRepository.getOrderById(order.id);
      if (!current || current.paymentStatus === 'SUCCESS' || current.paymentStatus === 'REFUNDED') throw new Error('This bill is paid or closed. Ask the cashier to review it.');
      const updated = KOTRepository.cancelOrderLine(order.id, orderItemId, cleanReason, actor);
      if (!updated) throw new Error('This dish can no longer be cancelled; it may already be served or cancelled.');
      Object.assign(updated, priceSavedUnpaidOrder(updated, db.menuItems, db.taxGroups));
      const table = db.tables.find(table => table.currentOrderId === updated.id);
      if (updated.orderStatus === 'CANCELLED' && table) TableRepository.updateTableStatus(table.id, 'AVAILABLE');
      db.notify();
      return { orderId: updated.id, tableNumber: table?.tableNumber, closed: updated.orderStatus === 'CANCELLED' };
    };
    try {
      const durable = db.supportsFinancialCommands();
      const outcome = durable ? await db.commitFinancialMutation(await financialRequestFingerprint(JSON.stringify({
        operation: 'CAPTAIN_CANCEL_LINE_V1', restaurant: db.restaurant.id, branch: db.outlet.id,
        orderId: order.id, orderItemId, reason: cleanReason, actor
      })), prepare) : undefined;
      const result = outcome?.result ?? db.transaction(prepare);
      const updated = OrderRepository.getOrderById(result.orderId)!;
      // A network/save wait may outlive the selected table. Never replace another party's workspace.
      if (get().selectedTableOrder?.id === result.orderId) set({
      selectedTableOrder: updated,
      cartItems: get().cartItems.map((ci) => (ci.orderItemId === orderItemId ? { ...ci, status: 'CANCELLED' as const, totalPrice: 0, cancelReason: cleanReason } : ci)),
      kots: captainDb.kots
      });
      if (result.closed && result.tableNumber) {
        saveHeld(result.tableNumber, []);
        if (get().selectedTable?.tableNumber === result.tableNumber) set({ selectedTable: null, selectedTableOrder: null, cartItems: [], isTableWorkspaceOpen: false });
      }
      if (outcome) await db.acknowledgeFinancialMutation(outcome.operationId);
      get().refreshState();
      pushNow();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Cancellation was not confirmed. Keep this order and retry the same action.' };
    }
  },

  // Food Ready & Bill Actions
  markItemServed: (foodReadyId) => {
    const st = get();
    const targetItem = st.foodReadyItems.find((it) => it.id === foodReadyId);
    if (!targetItem || targetItem.isServed) return;
    const liveTicket = captainDb.kots.find(k => k.id === targetItem.kotId);
    const liveDish = liveTicket?.items.find(i => i.id === targetItem.itemId);
    // A kitchen Undo can arrive before this screen refreshes its ready list.
    if (!liveTicket || !liveDish || liveTicket.status === 'CANCELLED' || liveTicket.status === 'SERVED' || liveDish.status === 'CANCELLED' || liveDish.status === 'SERVED') return;
    if (liveDish.status !== 'READY' && liveTicket.status !== 'READY') return;

    // The waiter took the dish to the table: record it on the order so POS and KDS see it too.
    if (!KOTRepository.markItemServed(targetItem.kotId, targetItem.itemId)) return;
    get().refreshState();
    set((s2) => ({
      shiftStats: {
        ...s2.shiftStats,
        foodServed: s2.shiftStats.foodServed + (targetItem.quantity || 1)
      }
    }));

    AuditRepository.log({
      action: 'FOOD_SERVED',
      category: 'ORDER',
      details: `Dish "${targetItem.dishName}" served to Table #${targetItem.tableNumber} by ${st.currentCaptain?.name}`,
      username: st.currentCaptain?.name || 'Captain'
    });

    lanMeshSync.broadcast('ORDER_SERVED', {
      tableNumber: targetItem.tableNumber,
      foodReadyId,
      dishName: targetItem.dishName
    });
    pushNow();
  },

  serveReadyForTable: (tableNumber) => {
    const waiting = get().foodReadyItems.filter((it) => it.tableNumber === tableNumber && !it.isServed);
    const servedBefore = get().shiftStats.foodServed;
    waiting.forEach((it) => get().markItemServed(it.id));
    return get().shiftStats.foodServed - servedBefore;
  },

  markEntireKotServed: (kotId) => {
    const st = get();
    const ticket = captainDb.kots.find(k => k.id === kotId);
    if (!ticket || ticket.status !== 'READY') return;
    const matchingItems = st.foodReadyItems.filter((it) => it.kotId === kotId && !it.isServed);

    if (!KOTRepository.markKotServed(kotId)) return;
    get().refreshState();
    set((s2) => ({
      shiftStats: {
        ...s2.shiftStats,
        foodServed: s2.shiftStats.foodServed + matchingItems.reduce((n, it) => n + (it.quantity || 1), 0)
      }
    }));

    AuditRepository.log({
      action: 'KOT_SERVED',
      category: 'ORDER',
      details: `Entire KOT #${kotId} marked as served by ${st.currentCaptain?.name}`,
      username: st.currentCaptain?.name || 'Captain'
    });

    lanMeshSync.broadcast('ORDER_SERVED', {
      tableNumber: matchingItems[0]?.tableNumber,
      kotId
    });
    pushNow();
  },

  releaseTable: (tableNumber) => {
    const table = captainDb.tables.find((t) => t.tableNumber === tableNumber);
    const order = table?.currentOrderId ? captainDb.orders.find((o) => o.id === table.currentOrderId) : undefined;
    if (!table || !isPaidTableAwaitingRelease(table, order)) return false;
    if (!TableRepository.updateTableStatus(table.id, 'AVAILABLE')) return false;
    saveHeld(tableNumber, []);
    AuditRepository.log({
      action: 'TABLE_RELEASED',
      category: 'ORDER',
      details: `Table #${tableNumber} marked ready by ${get().currentCaptain?.name ?? 'Captain'}`,
      username: get().currentCaptain?.name || 'Captain'
    });
    get().refreshState();
    pushNow();
    return true;
  },

  requestBill: (tableNumber, splitNote) => {
    const tbl = captainDb.tables.find((t) => t.tableNumber === tableNumber);
    // There must be an order to bill. The table state travels to POS with the table sync, where the
    // counter sees it as "Billing" (BUG-099).
    const billOrder = tbl?.currentOrderId ? captainDb.orders.find((o) => o.id === tbl.currentOrderId) : undefined;
    if (!tbl || !billOrder) return false;
    // The request belongs to the order. It syncs with the order, and the table and the counter's notification are derived from it,
    // so there is no separate table flag or bill message to keep in step.
    const requestedAt = new Date().toISOString();
    billOrder.billRequestedAt = requestedAt;
    billOrder.billSplitNote = splitNote || undefined;
    billOrder.updatedAt = requestedAt;
    billOrder.syncStatus = 'SAVED_LOCALLY';
    projectTableBillState(tbl, captainDb.orders);
    captainDb.notify();

    set((s) => ({
      shiftStats: {
        ...s.shiftStats,
        billsRequested: s.shiftStats.billsRequested + 1
      }
    }));

    AuditRepository.log({
      action: 'BILL_REQUESTED',
      category: 'ORDER',
      details: `Bill requested for Table #${tableNumber} by ${get().currentCaptain?.name}${splitNote ? ` (split: ${splitNote})` : ''}`,
      username: get().currentCaptain?.name || 'Captain'
    });

    pushNow();
    return true;
  },

  // Messaging & Operational Requests
  sendMessage: (recipient, presetText, customNote = '', tableNumber) => {
    const newMsg: InternalMessage = {
      id: `msg-${Date.now()}`,
      senderName: `${get().currentCaptain?.name || 'Staff'} (Captain)`,
      senderRole: 'CAPTAIN',
      recipient,
      tableNumber,
      presetText,
      customNote,
      status: 'SENT',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    set((s) => ({
      messages: [newMsg, ...s.messages],
      isNewMessageModalOpen: false
    }));

    AuditRepository.log({
      action: 'MESSAGE_SENT',
      category: 'COMMUNICATION',
      details: `Captain sent message to ${recipient} (Table #${tableNumber || 'Floor'}): "${presetText}"`,
      username: get().currentCaptain?.name || 'Captain'
    });

    // Deliver to the other devices through the cloud (BUG-100); the LAN broadcast below only ever
    // reached tabs of the same browser.
    if (recipient !== 'CAPTAIN') {
      ServiceMessages.enqueue({
        kind: 'MESSAGE',
        recipient,
        senderName: get().currentCaptain?.name || 'Staff',
        presetText,
        customNote: customNote || undefined,
        tableNumber
      });
    }
    lanMeshSync.broadcast('INTERNAL_MESSAGE_SENT', newMsg);
    pushNow();
  },

  receiveMessages: (incoming) => {
    // A kiosk guest's "Call Staff" arrives here as a ServiceMessage the same as any staff-to-staff
    // message, but it belongs in the Guest Requests list with the other table-service requests
    // (its own accept/resolve workflow), not buried in the general staff inbox mislabeled as a
    // manager message from nobody in particular.
    const staffCalls = incoming.filter((m) => m.kind === 'CALL_STAFF');
    if (staffCalls.length) set(s => ({customerRequests:s.customerRequests.map(row => {
      const remote = staffCalls.find(message => `svc-${message.id}` === row.id);
      return remote ? {...row,isAcknowledged:row.isAcknowledged || remote.status === 'ACCEPTED' || remote.status === 'RESOLVED',isResolved:row.isResolved || remote.status === 'RESOLVED'} : row;
    })}));
    const otherMessages = incoming.filter((m) => m.kind !== 'CALL_STAFF');

    const knownMessageIds = new Set(get().messages.map((m) => m.id));
    const freshMessages = otherMessages.filter((m) => !knownMessageIds.has(m.id));

    const knownRequestIds = new Set(get().customerRequests.map((r) => r.id));
    const freshCalls = staffCalls.filter((m) => !knownRequestIds.has(`svc-${m.id}`));

    if (freshMessages.length === 0 && freshCalls.length === 0) return;
    alertWaiter(freshCalls.length > 0 ? 'GUEST_HELP' : 'MESSAGE');

    set((s) => ({
      messages: [
        ...freshMessages.map((m): InternalMessage => ({
          id: m.id,
          senderName: m.senderName,
          senderRole: 'MANAGER',
          recipient: 'CAPTAIN',
          tableNumber: m.tableNumber,
          presetText: m.presetText,
          customNote: m.customNote,
          status: 'DELIVERED',
          createdAt: m.createdAt,
          updatedAt: m.createdAt
        })),
        ...s.messages
      ],
      customerRequests: [
        ...freshCalls.map((m): CustomerRequest => ({
          id: `svc-${m.id}`,
          tableNumber: m.tableNumber || 'Kiosk',
          type: 'HELP',
          notes: m.customNote || m.presetText,
          createdAt: m.createdAt,
          isAcknowledged: m.status === 'ACCEPTED' || m.status === 'RESOLVED',
          isResolved: m.status === 'RESOLVED'
        })),
        ...s.customerRequests
      ],
      notifications: [
        ...freshMessages.map((m): CaptainNotification => ({
          id: `notif-${m.id}`,
          type: 'MANAGER_MESSAGE',
          title: `💬 ${m.senderName}${m.tableNumber ? ` — Table ${m.tableNumber}` : ''}`,
          message: m.customNote || m.presetText,
          tableNumber: m.tableNumber,
          timestamp: m.createdAt,
          isRead: false
        })),
        ...freshCalls.map((m): CaptainNotification => ({
          id: `notif-${m.id}`,
          type: 'GUEST_HELP',
          title: `🙋 Guest needs help${m.tableNumber ? ` — Table ${m.tableNumber}` : ''}`,
          message: m.customNote || m.presetText,
          tableNumber: m.tableNumber,
          timestamp: m.createdAt,
          isRead: m.status === 'ACCEPTED' || m.status === 'RESOLVED'
        })),
        ...s.notifications
      ]
    }));
  },

  acknowledgeMessage: (id) => {
    set((s) => ({
      messages: s.messages.map((m) =>
        m.id === id ? { ...m, status: 'ACKNOWLEDGED', updatedAt: new Date().toISOString() } : m
      )
    }));

    lanMeshSync.broadcast('INTERNAL_MESSAGE_UPDATED', { id, status: 'ACKNOWLEDGED' });
  },

  resolveMessage: (id) => {
    set((s) => ({
      messages: s.messages.map((m) =>
        m.id === id ? { ...m, status: 'RESOLVED', updatedAt: new Date().toISOString() } : m
      )
    }));

    lanMeshSync.broadcast('INTERNAL_MESSAGE_UPDATED', { id, status: 'RESOLVED' });
  },

  addCustomerRequest: (tableNumber, type, notes = '') => {
    const newReq: CustomerRequest = {
      id: `cr-${Date.now()}`,
      tableNumber,
      type,
      notes,
      createdAt: new Date().toISOString(),
      isAcknowledged: false,
      isResolved: false
    };

    set((s) => ({
      customerRequests: [newReq, ...s.customerRequests]
    }));

    lanMeshSync.broadcast('CUSTOMER_REQUEST_CREATED', newReq);
  },

  acknowledgeCustomerRequest: (id) => {
    if (id.startsWith('svc-') && ServiceMessages.getRequest(id.slice(4))) { ServiceMessages.acknowledgeRequest(id.slice(4), 'ACCEPTED'); void pushServiceMessages(); }
    set((s) => ({
      customerRequests: s.customerRequests.map((cr) =>
        cr.id === id ? { ...cr, isAcknowledged: true } : cr
      )
    }));

    lanMeshSync.broadcast('CUSTOMER_REQUEST_ACKNOWLEDGED', { id });
  },

  resolveCustomerRequest: (id) => {
    if (id.startsWith('svc-') && ServiceMessages.getRequest(id.slice(4))) { ServiceMessages.acknowledgeRequest(id.slice(4), 'RESOLVED'); void pushServiceMessages(); }
    set((s) => ({
      customerRequests: s.customerRequests.map((cr) =>
        cr.id === id ? { ...cr, isResolved: true } : cr
      )
    }));

    lanMeshSync.broadcast('CUSTOMER_REQUEST_RESOLVED', { id });
  },

  markNotificationRead: (id) => {
    set((s) => ({
      notifications: s.notifications.map((n) => (n.id === id ? { ...n, isRead: true } : n))
    }));
  },

  clearAllNotifications: () => {
    set({ notifications: [] });
  },

  refreshState: () => {
    // Bring this device's view in line with the orders it holds: tickets follow their order, and a
    // table whose order was settled at the counter is freed (BUG-097/098).
    TableRepository.releaseSettledTables();
    KOTRepository.reconcileWithOrders();

    const foodReady = KOTRepository.getFoodReadyItems();
    const previous = new Set(get().foodReadyItems.map((f) => f.id));
    const fresh = readyListPrimed ? foodReady.filter((f) => !previous.has(f.id)) : [];
    readyListPrimed = true;
    // A plate is ready at one of this waiter's tables: sound and buzz, so it is noticed with the phone in a pocket.
    const captainId = get().currentCaptain?.id;
    if (fresh.some((f) => isMyTable(captainDb.tables.find((t) => t.tableNumber === f.tableNumber), captainId))) alertWaiter('FOOD_READY');

    set((s) => ({
      tables: [...captainDb.tables],
      categories: [...captainDb.categories],
      menuItems: [...captainDb.menuItems],
      kots: [...captainDb.kots],
      foodReadyItems: foodReady,
      notifications: fresh.length === 0
        ? s.notifications
        : [
            ...fresh.map((f): CaptainNotification => ({
              id: `notif-${f.id}`,
              type: 'FOOD_READY',
              title: `🔥 Food Ready for Table #${f.tableNumber}`,
              message: `${f.dishName} prepared and ready for pickup!`,
              tableNumber: f.tableNumber,
              timestamp: new Date().toISOString(),
              isRead: false
            })),
            ...s.notifications
          ]
    }));
  }
  }; // end return
}); // end create

// Whatever is in the open table's cart and not yet sent is remembered for that table (see heldForTable).
useCaptainStore.subscribe((state, prev) => {
  if (state.cartItems === prev.cartItems || !state.selectedTable || state.draftScope !== heldKey()) return;
  saveHeld(state.selectedTable.tableNumber, state.cartItems.filter((ci) => !ci.isFired));
});

// =========================================================================
// REAL-TIME CLUSTER EVENT LISTENERS (CROSS-APP MESH)
// =========================================================================
if (typeof window !== 'undefined') {
  lanMeshSync.registerDevice('CAPTAIN', getTerminalId('CAPTAIN'), 'Captain Mobile App');
  lanMeshSync.setAttachedDatabase(captainDb);

  // 2. Bill Settled at POS Counter
  lanMeshSync.on('BILL_SETTLED', (event) => {
    const { tableNumber, orderId } = event.payload || {};
    const store = useCaptainStore.getState();

    const newNotification: CaptainNotification = {
      id: `notif-${Date.now()}`,
      type: 'BILL_READY',
      title: `✓ Table #${tableNumber} Settled`,
      message: `Bill has been settled at POS. Table can now be closed.`,
      tableNumber,
      timestamp: new Date().toISOString(),
      isRead: false
    };

    const targetTable = captainDb.tables.find((t) => t.tableNumber === tableNumber);
    if (targetTable) {
      targetTable.status = 'AVAILABLE';
      targetTable.currentOrderId = undefined;
      targetTable.currentGuests = undefined;
      captainDb.notify();
    }

    useCaptainStore.setState({
      notifications: [newNotification, ...store.notifications]
    });

    store.refreshState();
  });

  // 3. Inbound Internal Messages from Kitchen / POS / Manager
  lanMeshSync.on('INTERNAL_MESSAGE_SENT', (event) => {
    const store = useCaptainStore.getState();
    const msg = event.payload as InternalMessage;
    if (msg) {
      useCaptainStore.setState({
        messages: [msg, ...store.messages.filter((m) => m.id !== msg.id)]
      });
    }
  });

  lanMeshSync.on('INTERNAL_MESSAGE_UPDATED', (event) => {
    const store = useCaptainStore.getState();
    const { id, status } = event.payload || {};
    if (id && status) {
      useCaptainStore.setState({
        messages: store.messages.map((m) => (m.id === id ? { ...m, status, updatedAt: new Date().toISOString() } : m))
      });
    }
  });

  // 4. Menu & Item Availability Updates
  lanMeshSync.on('ITEM_AVAILABILITY_CHANGED', () => {
    useCaptainStore.getState().refreshState();
  });

  lanMeshSync.on('PRICE_UPDATED', () => {
    useCaptainStore.getState().refreshState();
  });

  lanMeshSync.on('MENU_UPDATED', () => {
    useCaptainStore.getState().refreshState();
  });

  // 5. Business Day Rollover
  lanMeshSync.on('BUSINESS_DAY_STARTED', (event) => {
    const { displayDate } = event.payload || {};
    const store = useCaptainStore.getState();
    const newNotification: CaptainNotification = {
      id: `notif-${Date.now()}`,
      type: 'MANAGER_MESSAGE',
      title: `☀️ New Business Day Started`,
      message: `${displayDate || 'New day'} is active. Tables and queues refreshed.`,
      timestamp: new Date().toISOString(),
      isRead: false
    };

    useCaptainStore.setState({
      foodReadyItems: [],
      notifications: [newNotification, ...store.notifications]
    });
    store.refreshState();
  });
}
