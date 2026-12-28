import {
  Activity,
  Award,
  CalendarClock,
  Coins,
  CreditCard,
  Database,
  DollarSign,
  Download,
  Flame,
  Grid,
  Heart,
  LayoutDashboard,
  LifeBuoy,
  Package,
  Percent,
  Printer,
  QrCode,
  Receipt,
  RefreshCw,
  Settings,
  ShieldCheck,
  ShoppingBag,
  Sliders,
  Tablet,
  Tag,
  TrendingUp,
  Truck,
  UtensilsCrossed,
  Users
} from 'lucide-react';
import type { GatedNavSection, NavSectionItem } from './hooks/useEntitlements';
import { PRODUCT_PAGES, type AdminProduct } from './adminProducts';

/**
 * The sidebar's nav structure, as its own module so it's directly importable by a test (proving
 * the real production data gates KIOSKS — not a fixture that merely looks like it) without
 * needing component-render test infrastructure this app doesn't have.
 */
export const NAV_SECTIONS: Array<GatedNavSection<NavSectionItem>> = [
  {
    section: 'OPERATIONS',
    items: [
      { id: 'OPERATIONS_HUB', label: 'Operations hub', icon: Activity },
      { id: 'DASHBOARD', label: 'Dashboard', icon: LayoutDashboard },
      { id: 'BILLING_SALES', label: 'Billing / Invoices', icon: DollarSign, requiresApp: 'POS_ADMIN' },
      { id: 'ORDERS', label: 'Orders', icon: ShoppingBag, requiresApp: 'POS_ADMIN' },
      { id: 'LIVE_KDS', label: 'Live Orders / KDS', icon: Flame, requiresApp: 'POS_ADMIN' },
      { id: 'TABLES', label: 'Floor / Tables', icon: Grid, requiresApp: 'POS_ADMIN' },
      { id: 'RESERVATIONS', label: 'Reservations', icon: CalendarClock, requiresApp: 'POS_ADMIN' },
      { id: 'KITCHEN_KOT', label: 'Kitchen / KOT', icon: Activity, requiresApp: 'POS_ADMIN' }
    ]
  },
  {
    section: 'DIGITAL ORDERING',
    items: [{ id: 'QR_ORDERING', label: 'QR Ordering', icon: QrCode, requiresApp: 'QR_ORDERING' }]
  },
  {
    section: 'MENU & INVENTORY',
    items: [
      { id: 'MENU', label: 'Menu & Categories', icon: UtensilsCrossed, requiresAnyApp: ['POS_ADMIN', 'KIOSK_ADMIN'] },
      { id: 'MENU_OPTIONS', label: 'Customisations', icon: Sliders, requiresAnyApp: ['POS_ADMIN', 'KIOSK_ADMIN'] },
      { id: 'GST_TAX', label: 'GST & Tax', icon: Percent, requiresAnyApp: ['POS_ADMIN', 'KIOSK_ADMIN'] },
      { id: 'INVENTORY', label: 'Inventory & Recipes', icon: Package, requiresApp: 'POS_ADMIN' },
      { id: 'INVENTORY_CONTROL', label: 'Purchasing & Stock Control', icon: Truck, requiresApp: 'POS_ADMIN' }
    ]
  },
  {
    section: 'PEOPLE & CASH',
    items: [
      { id: 'CUSTOMERS', label: 'Customers CRM', icon: Heart, requiresApp: 'POS_ADMIN' },
      { id: 'STAFF', label: 'Staff & Roles (RBAC)', icon: Users, requiresApp: 'POS_ADMIN' },
      { id: 'PAYMENTS', label: 'Payments & Split', icon: CreditCard, requiresApp: 'POS_ADMIN' },
      { id: 'COUPONS', label: 'Offers & Coupons', icon: Tag },
      { id: 'SHIFTS', label: 'Shift & Cash Drawer', icon: Coins, requiresApp: 'POS_ADMIN' }
    ]
  },
  {
    section: 'KIOSK',
    items: [{ id: 'KIOSKS', label: 'Kiosk Terminals', icon: Tablet, requiresApp: 'KIOSK_ADMIN' }, { id: 'KIOSK_DESIGN', label: 'Kiosk Appearance & Content', icon: Sliders, requiresApp: 'KIOSK_ADMIN' }, { id: 'KIOSK_COMBOS', label: 'Kiosk Combos & Deals', icon: Tag, requiresApp: 'KIOSK_ADMIN' }]
  },
  {
    section: 'ANALYTICS & SYSTEM',
    items: [
      { id: 'REPORTS', label: 'Reports & Analytics', icon: TrendingUp },
      { id: 'HARDWARE', label: 'Printers & Devices', icon: Printer },
      { id: 'RECEIPTS', label: 'Receipt & E-Bill', icon: Receipt },
      { id: 'SYNC', label: 'Sync & Devices', icon: RefreshCw },
      { id: 'SETTINGS', label: 'Restaurant Settings', icon: Settings },
      { id: 'LICENSE', label: 'Subscription Plans', icon: Award },
      { id: 'AUDIT', label: 'Audit Trail Logs', icon: ShieldCheck },
      { id: 'BACKUP', label: 'Backup & Restore', icon: Database },
      { id: 'SUPPORT', label: 'Help & Support', icon: LifeBuoy },
      { id: 'DOWNLOADS', label: 'App Downloads', icon: Download }
    ]
  }
];

/** Product shells share components, not one combined list of tasks. */
export function productNavSections(product: AdminProduct): Array<GatedNavSection<NavSectionItem>> {
  if (product === 'POS_ADMIN') {
    const items = new Map(NAV_SECTIONS.flatMap(g => g.items).map(i => [i.id,i]));
    // Regrouped to the owner's detailed redesign spec's 13-group architecture (Today / Orders &
    // Service / Menu Management / Inventory / Billing & Payments / Customers / Online Ordering /
    // Kiosk Management / Reports & Analytics / Staff & Team / Settings / Data Backup / Help &
    // Support). Every id below already existed in the previous 6-group layout — this only changes
    // which group header each sits under; no route, permission, test or label-override removed.
    const groups: Array<[string,string[]]> = [
      ['TODAY',['DASHBOARD']],
      // KITCHEN_KOT ('Kitchen tickets') used to sit here too, as its own sidebar entry -- but
      // App.tsx renders LIVE_KDS and KITCHEN_KOT to the exact same screen (confirmed: the owner
      // audit's screenshots of both are byte-identical). One real page does not need two
      // sidebar buttons that look like different features. KITCHEN_KOT stays a working route
      // (App.tsx's render condition, the KOT deep-link alias and SHARED_PAGES are untouched) --
      // this only removes the second, redundant button from the sidebar.
      ['ORDERS & SERVICE',['ORDERS','LIVE_KDS','TABLES','RESERVATIONS','OPERATIONS_HUB']],
      ['MENU MANAGEMENT',['MENU','MENU_OPTIONS','TEMPLATES','KIOSK_COMBOS']],
      ['INVENTORY',['INVENTORY','INVENTORY_CONTROL']],
      ['BILLING & PAYMENTS',['BILLING_SALES','PAYMENTS','SHIFTS']],
      ['CUSTOMERS',['CUSTOMERS','COUPONS','FEEDBACK']],
      ['ONLINE ORDERING',['QR_ORDERING']],
      // KIOSK_WELCOME ('Welcome screens') is not a separate sidebar button: Customer experience's
      // own "Welcome & language" tab renders the exact same KioskWelcomeScreenPanel (owner audit,
      // page 17) — same duplicate-route pattern as the earlier Kitchen progress/tickets dedup.
      // The route itself (App.tsx's KIOSK_WELCOME tab, its items.set() entry below) stays live for
      // any existing deep link; only the second sidebar button is removed.
      ['KIOSK MANAGEMENT',['KIOSKS','KIOSK_EXPERIENCE','KIOSK_PAYMENTS']],
      ['REPORTS & ANALYTICS',['REPORTS']],
      ['STAFF & TEAM',['STAFF']],
      ['SETTINGS',['GST_TAX','HARDWARE','RECEIPTS','SYNC','SETTINGS','LICENSE','AUDIT']],
      ['DATA BACKUP',['BACKUP']],
      ['HELP & SUPPORT',['SUPPORT','DOWNLOADS']],
    ];
    items.set('KIOSK_EXPERIENCE',{id:'KIOSK_EXPERIENCE',label:'Customer experience',icon:Sliders,requiresApp:'KIOSK_ADMIN'});
    items.set('KIOSK_WELCOME',{id:'KIOSK_WELCOME',label:'Welcome screens',icon:Tablet,requiresApp:'KIOSK_ADMIN'});
    items.set('TEMPLATES',{id:'TEMPLATES',label:'Menu templates',icon:UtensilsCrossed,requiresApp:'POS_ADMIN'});
    items.set('KIOSK_PAYMENTS',{id:'KIOSK_PAYMENTS',label:'Kiosk payment settings',icon:CreditCard,requiresApp:'KIOSK_ADMIN'});
    items.set('FEEDBACK',{id:'FEEDBACK',label:'Kiosk feedback',icon:Heart,requiresApp:'KIOSK_ADMIN'});
    const labels: Record<string,string> = {DASHBOARD:'Today',MENU:'Menu',STAFF:'Team & permissions',CUSTOMERS:'Customers & loyalty',LIVE_KDS:'Kitchen',SYNC:'Devices & sync',AUDIT:'Activity history',SHIFTS:'Register shifts & cash'};
    return groups.map(([section,ids]) => ({section,items:ids.filter(id => items.has(id) && Object.hasOwn(PRODUCT_PAGES.POS_ADMIN,id)).map(id => ({...items.get(id)!,label:labels[id] ?? items.get(id)!.label}))}));
  }
  const existing = new Map(NAV_SECTIONS.flatMap(group => group.items).map(item => [item.id, item]));
  // Same 13-group architecture as POS_ADMIN above, restricted to the ids this product actually
  // has (no Inventory or Billing & Payments group here, same as before — kiosk-admin never had
  // those ids). Every id kept, nothing added or removed, only regrouped.
  const sections = [
    ['TODAY', ['DASHBOARD']],
    ['ORDERS & SERVICE', ['ORDERS', 'LIVE_KDS', 'TABLES', 'OPERATIONS_HUB']],
    ['MENU MANAGEMENT', ['MENU', 'MENU_OPTIONS', 'TEMPLATES', 'KIOSK_COMBOS']],
    ['CUSTOMERS', ['COUPONS', 'FEEDBACK']],
    ['ONLINE ORDERING', ['QR_ORDERING']],
    // KIOSK_WELCOME removed as its own sidebar entry — same duplicate as above; reachable via
    // Customer experience's "Welcome & language" tab, and the route itself is untouched.
    ['KIOSK MANAGEMENT', ['KIOSKS', 'KIOSK_EXPERIENCE', 'KIOSK_PAYMENTS']],
    ['REPORTS & ANALYTICS', ['REPORTS']],
    ['STAFF & TEAM', ['STAFF']],
    ['SETTINGS', ['GST_TAX', 'HARDWARE', 'RECEIPTS', 'SYNC', 'SETTINGS', 'LICENSE', 'AUDIT']],
    ['DATA BACKUP', ['BACKUP']],
    ['HELP & SUPPORT', ['SUPPORT', 'DOWNLOADS']]
  ] as const;
  const additions: Record<string, NavSectionItem> = {
    KIOSK_EXPERIENCE: {id:'KIOSK_EXPERIENCE',label:'Customer experience',icon:Sliders},
    KIOSK_WELCOME: { id: 'KIOSK_WELCOME', label: 'Kiosk Welcome Screen', icon: Tablet },
    TEMPLATES: { id: 'TEMPLATES', label: 'Menu Templates', icon: UtensilsCrossed },
    KIOSK_PAYMENTS: { id: 'KIOSK_PAYMENTS', label: 'Payments & Payouts', icon: CreditCard },
    FEEDBACK: { id: 'FEEDBACK', label: 'Customer Feedback', icon: Heart }
  };
  return sections.map(([section, ids]) => ({ section, items: ids.map(id => {
    const item = existing.get(id) || additions[id];
    return { ...item, label: id === 'SETTINGS' ? 'Kiosk Settings' : id === 'DASHBOARD' ? 'Today' : id === 'SYNC' ? 'Devices & sync' : id === 'MENU' ? 'Menu' : id === 'TABLES' ? 'Tables' : item.label,
      requiresApp: id === 'QR_ORDERING' ? 'QR_ORDERING' as const : 'KIOSK_ADMIN' as const, requiresAnyApp: undefined };
  }) }));
}
