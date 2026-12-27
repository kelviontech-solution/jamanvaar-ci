import { qrApi, request } from './cloudClient';

/** Restaurant Admin's view of QR ordering. Every call is the console's own device credential; there is no restaurant id anywhere. */

export interface QrEntitlementView {
  enabled: boolean;
  reason: string;
  source: 'PLAN' | 'MANUAL_OVERRIDE' | null;
  limits: Record<string, unknown>;
  validUntil: string | null;
  planName: string | null;
  lockedMessage: string | null;
}

export interface QrTableRow {
  tableId: string;
  displayNumber: string;
  capacity: number | null;
  zone: string | null;
  isActive: boolean;
  branchId: string | null;
  qr: null | {
    id: string;
    status: 'ACTIVE' | 'DISABLED' | 'REVOKED';
    version: number;
    branchId: string | null;
    branchName: string | null;
    lastScannedAt: string | null;
    url: string | null;
  };
}

export interface QrReservationRow {
  id: string;
  branchId: string;
  name: string;
  phone: string;
  date: string;
  time: string;
  guests: number;
  note: string;
  status: 'PENDING' | 'CONFIRMED' | 'DECLINED' | 'SEATED' | 'CANCELLED';
  createdAt: string;
}

export interface QrBranch {
  id: string;
  name: string;
  status: string;
  timezone?: string;
  restaurantTimezone?: string;
}

export interface QrCodeView {
  id: string;
  status: 'ACTIVE' | 'DISABLED' | 'REVOKED';
  mode: 'TABLE_ORDER' | 'MENU_ONLY';
  version: number;
  tableId: string | null;
  displayNumber: string | null;
  branchId: string | null;
  url: string | null;
}
export interface QrMenuCodeRow extends QrCodeView { branchName: string; createdAt: string }
export interface QrMenuCodePage { rows: QrMenuCodeRow[]; total: number; nextCursor: string | null; menuOnlyEnabled: boolean; publicBaseUrlConfigured: boolean }

export interface QrOverview {
  tablesWithoutActiveCode?: number;
  entitlement: QrEntitlementView;
  tables: number;
  activeTables: number;
  codesGenerated: number;
  activeCodes: number;
  today: {
    scans: number;
    menuViews: number;
    ordersPlaced: number;
    ordersPending: number;
    ordersCompleted: number;
    failedAttempts: number;
    sales: number;
    paidSales: number;
    averageOrderValue: number;
    ordersByTable: Array<{ table: string; orders: number }>;
  };
  publicBaseUrlConfigured: boolean;
}

export interface QrOrderRow {
  pickupAt?:string;pickupTimezone?:string;pickupInstructions?:string;
  id: string;
  version: number;
  items: Array<{ name: string; quantity: number; lineTotal: number; modifiers?: string[]; specialInstructions?: string }>;
  notes?: string;
  history: Array<{action:string;at:string;reason?:string}>;
  customerName?: string;
  customerPhone?: string;
  customerEmail?: string;
  orderType?: string;
  sharedGuests?: Array<{label:string;lines:Array<{itemId:string;quantity:number;note?:string}>}>;
  orderNumber: string | null;
  table: string | null;
  branchId: string | null;
  status: string;
  paymentStatus: string | null;
  paymentMethod: string | null;
  total: number;
  balance?: {collectedPaise:number;outstandingPaise:number;refundedPaise:number};
  placedAt: string;
  itemCount: number;
}

export interface QrSettings {
  orderingEnabled: boolean;
  tableOrderingEnabled: boolean;
  menuOnlyEnabled: boolean;
  allowCustomerNotes: boolean;
  allowModifiers: boolean;
  allowCash: boolean;
  allowOnlinePayment: boolean;
  showOrderStatus: boolean;
  autoAccept: boolean;
  requireCustomerName: boolean;
  requireCustomerPhone: boolean;
  rules?: QrRules;
}
export interface QrRules { hours: Array<{day:number;open:string;close:string}>; pausedUntil:string|null; minimumOrderPaise:number; preparationMinutes:number; maxPendingOrders:number; maxOrdersPerWindow:number; windowMinutes:number; customerInstructions:string; paymentInstructions:string; orderingModes:Array<'DINE_IN'|'TAKEAWAY'> }
export interface QrAnalytics { timezone: string; from: string; to: string; byCode:Array<{codeId:string;table:string;branchId:string|null;version:number;status:string;scans:number;orders:number;sales:number}>; metrics: Record<string,number>; byBranch:Array<{branchId:string;orders:number;sales:number}>; trend:Array<{date:string;orders:number;sales:number}>; popular:Array<{name:string;quantity:number}>; payments:Array<{status:string;amount:number;createdAt:string;failureReason?:string;providerPaymentId?:string}> }
export interface QrPrintDesign { template: 'minimal'|'premium'|'colorful'|'cafe'|'fine-dining'|'family'|'casual'|'takeaway'|'table'|'lounge'|'rooftop'|'bakery'|'festival'|'website'|'website-minimal'|'website-cafe'; accent:string; instruction:string; footer:string; showLogo:boolean; layout:'CARD'|'TENT'|'LABEL' }

export interface QrPrintData {
  logoUrl?: string | null;
  design?: QrPrintDesign;
  restaurantName: string;
  branchName: string | null;
  tableLabel: string;
  url: string | null;
  tagline: string;
}

export interface QrMenuStatus {
  branchId: string; branchName: string; checkedAt: string; publishedAt: string | null; publishedVersion: number;
  counts: { draft: number; live: number; afterPublish: number };
  review: { checksum: string; publishedVersion: number; hasUnpublishedChanges: boolean; errors: string[]; warnings: string[];
    changes: Record<'added'|'updated'|'removed'|'optionGroups', Array<{id:string;name:string}>> };
  notices: string[];
  rows: Array<{id:string;name:string;categoryId:string;livePrice:number|null;state:'LIVE'|'LIVE_WITH_CHANGES'|'DRAFT_ONLY'|'HIDDEN';live:boolean;afterPublishVisible:boolean;reason:string;afterPublishReason:string;canRestoreBranchPause:boolean}>;
  liveItems: Array<{id:string;name:string;categoryId:string;price:number;imageUrl?:string}>;
  removedSinceDraft: Array<{id:string;name:string}>;
}

const base = '/api/v1/restaurant/qr';
const branchQuery = (branch?:string) => branch ? `?branchId=${encodeURIComponent(branch)}` : '';
export interface QrBrandingView { welcomeTitle: string | null; welcomeMessage: string | null; footerMessage: string | null; orderButtonLabel: string | null; accentColor: string | null; logoUrl: string | null }

const json = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

export const QrAdminApi = {
  entitlement: () => qrApi<QrEntitlementView>(`${base}/entitlement`),
  requestFeature: (featureCode: string, featureLabel: string, note?: string) =>
    qrApi<{ ticketNumber: number; ticketId: string }>(`${base}/feature-request`, json({ featureCode, featureLabel, ...(note ? { note } : {}) })),
  overview: () => qrApi<QrOverview>(`${base}/overview`),
  branches: () => qrApi<QrBranch[]>(`${base}/branches`),
  tables: () => qrApi<QrTableRow[]>(`${base}/tables`),
  orders: (branchId?: string) => qrApi<QrOrderRow[]>(`${base}/orders${branchId ? `?branchId=${encodeURIComponent(branchId)}` : ''}`),
  orderPage: (query:Record<string,string>={}) => qrApi<{rows:QrOrderRow[];total:number;nextCursor:string|null}>(`${base}/order-list?${new URLSearchParams(query)}`),
  settings: (branch?:string) => qrApi<QrSettings>(`${base}/settings${branchQuery(branch)}`),
  paymentReadiness: (branch?:string) => qrApi<{ available: boolean; enabled: boolean; guestAvailable: boolean; code: string; message: string; provider?:string; mode?:string; checkout?:string; planAllowed?:boolean; gatewayReady?:boolean; collectionStatus?:string; bankVerificationStatus?:string; ticketNumber?:number|null; commissionBps?:number; collectionAccount?:string; payoutMode?:string }>(`${base}/settings/payment-readiness${branchQuery(branch)}`),
  requestPaymentActivation: (branch?:string) => qrApi<{ticketId:string;ticketNumber:number;commissionBps:number}>(`${base}/payment-activation-request${branchQuery(branch)}`, json({acknowledgeCommission:true})),
  saveSettings: (changes: Partial<QrSettings>,branch?:string) => qrApi<QrSettings>(`${base}/settings${branchQuery(branch)}`, { method: 'PUT', body: JSON.stringify(changes) }),
  inheritSettings: (branch:string) => qrApi<QrSettings>(`${base}/settings/inherit${branchQuery(branch)}`,json({})),
  orderAction: (id:string,action:string,version:number,reason?:string) => qrApi(`${base}/orders/${encodeURIComponent(id)}/action`,json({action,version,...(reason?{reason}:{})})),
  analytics: (from:string,to:string,branch?:string) => qrApi<QrAnalytics>(`${base}/analytics?from=${from}&to=${to}${branch?`&branchId=${encodeURIComponent(branch)}`:''}`),
  printDesign: () => qrApi<QrPrintDesign>(`${base}/print-design`),
  savePrintDesign: (design:QrPrintDesign) => qrApi<QrPrintDesign>(`${base}/print-design`,{method:'PUT',body:JSON.stringify(design)}),
  menuPreview: (branch?:string) => qrApi<{categories:Array<{id:string;name:string}>;items:Array<{id:string;name:string;price:number}>;hidden:Array<{itemId:string;name:string;reason:string}>}>(`/api/v1/menu/preview${branchQuery(branch)}`),
  menuStatus: (branch?:string) => qrApi<QrMenuStatus>(`${base}/menu-status${branchQuery(branch)}`),
  publishMenu: (expected?: {expectedChecksum:string;expectedVersion:number}) => qrApi<{version:number;warnings:string[]}>('/api/v1/menu/publish',json({note:'Published from QR Admin',...expected})),
  branchAvailability: (branchId:string,itemId:string,isAvailable:boolean) => qrApi('/api/v1/menu/branch-overrides',{method:'PUT',body:JSON.stringify({branchId,itemId,isAvailable})}),
  branding: () => qrApi<QrBrandingView>(`${base}/branding`),
  updateBranding: (body: Partial<Record<'welcomeTitle' | 'welcomeMessage' | 'footerMessage' | 'orderButtonLabel' | 'accentColor', string>> & { logo?: string | null }) => qrApi<QrBrandingView>(`${base}/branding`, { method: 'PUT', body: JSON.stringify(body) }),
  createTable: (body: { tableNumber: string; capacity: number; branchId?: string; zone?: string }) => qrApi<{ id: string }>(`${base}/tables`, json(body)),
  updateTable: (tableId: string, body: { tableNumber?: string; capacity?: number; isActive?: boolean }) => qrApi<unknown>(`${base}/tables/${encodeURIComponent(tableId)}`, { method: 'PUT', body: JSON.stringify(body) }),
  generate: (tableId: string, branchId?: string) => qrApi<{ id: string; url: string | null }>(`${base}/tables/${encodeURIComponent(tableId)}/generate`, json(branchId ? { branchId } : {})),
  menuCode: (branchId: string, label: string) => qrApi<QrCodeView>(`${base}/menu-codes`, json({ branchId, label })),
  menuCodes: (branchId: string, cursor?: string) => qrApi<QrMenuCodePage>(`${base}/menu-codes?${new URLSearchParams({ branchId, ...(cursor ? { cursor } : {}) })}`),
  reservations: () => qrApi<QrReservationRow[]>(`${base}/reservations`),
  reservationAction: (id: string, status: QrReservationRow['status']) =>
    qrApi<QrReservationRow>(`${base}/reservations/${encodeURIComponent(id)}/action`, json({ status })),
  regenerate: (codeId: string) => qrApi<QrCodeView>(`${base}/codes/${codeId}/regenerate`, json({})),
  revoke: (codeId: string) => qrApi<unknown>(`${base}/codes/${codeId}/revoke`, json({})),
  disable: (codeId: string) => qrApi<unknown>(`${base}/codes/${codeId}/disable`, json({})),
  enable: (codeId: string) => qrApi<unknown>(`${base}/codes/${codeId}/enable`, json({})),
  printData: (codeId: string) => qrApi<QrPrintData>(`${base}/codes/${codeId}/print-data`),
  websitePrintData: (scope = 'restaurant') => request<QrPrintData>(`/api/v1/tenant/qr-page/print-data?scope=${encodeURIComponent(scope)}`)
};
