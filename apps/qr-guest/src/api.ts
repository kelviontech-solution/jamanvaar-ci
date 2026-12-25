import { resolveMenuImage } from '../../../packages/utils/src/menu_image';
import type {RestaurantPageContent,RestaurantPageView,RestaurantPageDish} from '../../../packages/ui/src/restaurant-page/types';
import { guestErrorMessage } from './guestErrors';
import {readGuestSession} from './guestSession';
import { menuDishImage, isMenuPlaceholder } from '../../../packages/utils/src/dish_photos';

/**
 * The public QR API, and nothing else. No credentials, no cookies: the token in the address is the whole identity,
 * and the server derives restaurant, branch and table from it.
 */
export interface OperationsOptions {serviceEnabled:boolean;requestTypes:Array<{id:string;label:string}>;pickupEnabled:boolean;asapEnabled:boolean;pickupInstructions:string}
export interface Branding {coverUrl?:string|null;backgroundColor?:string;layout?:string;contactMessage?:string; welcomeTitle: string | null; welcomeMessage: string | null; footerMessage: string | null; orderButtonLabel: string | null; accentColor: string | null; logoUrl: string | null }

export interface Describe {
  restaurantPage?: {content:RestaurantPageContent;publishedAt:string;trackingSlug?:string|null}|null;
  advanced?: { loyaltyEnabled:boolean; promotionsEnabled:boolean; feedbackEnabled:boolean; historyEnabled:boolean; groupEnabled:boolean; languages:string[]; defaultLanguage:string; recommendationIds:string[]; workload:{estimateMinutes:number;atCapacity:boolean} };
  currency?: string;
  branding?: Branding;
  restaurant: { name: string; address?: string; city?: string };
  branch: { name: string };
  mode: 'TABLE_ORDER' | 'MENU_ONLY';
  table: { displayNumber: string; capacity?: number } | null;
  ordering: {
    enabled: boolean;
    availability?: { available: boolean; message: string };
    menuReady: boolean;
    menuVersion: number;
    onlinePayment?: { available: boolean; message: string };
    settings: { allowCustomerNotes: boolean; allowModifiers: boolean; allowCash: boolean; allowOnlinePayment: boolean; showOrderStatus: boolean; requireCustomerName: boolean; requireCustomerPhone: boolean; preparationMinutes?: number; minimumOrder?: number; customerInstructions?: string; paymentInstructions?: string; orderingModes?: Array<'DINE_IN' | 'TAKEAWAY'> };
  };
}

export interface MenuItem { allergens?: string[]; translations?: Record<string, {name: string; description?: string}>; id: string; name: string; description?: string; categoryId: string; price: number; imageUrl?: string; dietaryType?: string; modifierGroupIds: string[]; sortOrder?: number; minQuantity?: number; maxQuantity?: number; allowInstructions?: boolean }
export interface MenuGroup { id: string; name: string; description?: string; isRequired: boolean; minSelections: number; maxSelections: number; options: Array<{ id: string; name: string; description?: string; imageUrl?: string; priceDelta: number; isDefault?: boolean }> }
export interface Menu { languages?:string[]; defaultLanguage?:string; menuVersion: number; etag: string; categories: Array<{ translations?: Record<string, {name: string; description?: string}>; id: string; name: string; description?: string; imageUrl?: string; sortOrder: number }>; items: MenuItem[]; modifierGroups: MenuGroup[] }

export interface Quote { discount?:number; menuVersion?: number; lines: Array<{ itemId: string; name: string; quantity: number; unitPrice: number; lineTotal: number; options: string[] }>; subtotal: number; tax: number; total: number }
export interface Placed {pickupAt?:string;pickupTimezone?:string; publicOrderId: string; restaurantName?: string; branchName?: string; currency?: string; orderNumber: string | null; billNumber?: string | null; compositionScheme?: boolean; status: 'PENDING_PAYMENT' | 'RECEIVED' | 'PREPARING' | 'READY' | 'COMPLETED' | 'CANCELLED'; total: number; table: string | null; placedAt: string;
  receiptDesign?:{heading:string;thankYou:string;footer:string;contact:string;accent:string;showTaxBreakup:boolean;showCustomer:boolean;showNotes:boolean};
  customer?:{name?:string|null;phone?:string|null;email?:string|null};notes?:string|null;
  balance?:{totalPaise:number;collectedPaise:number;refundedPaise:number;outstandingPaise:number;settlement:string};
  paymentStatus?: string; paymentMethod?: string; preparationMinutes?: number; allowCounterPayment?: boolean; subtotal?: number; cgst?:number; sgst?:number; tax?: number; discount?: number;
  items?: Array<{name:string;quantity:number;unitPrice:number;lineTotal:number;options:string[];note?:string}>;
  payment?: {status:string;url:string|null;expiresAt:string|null;checkoutMode?:string;checkout?: {key:string;orderId:string;amount:number;currency:string}} | null }

export class ApiError extends Error {
  constructor(message: string, public status: number, public code?: string) {
    super(message);
  }
}

/** The API address is configuration. There is no built-in production default and none for a real restaurant. */
export function apiBase(): string | null {
  const configured = (import.meta.env.VITE_CLOUD_API_BASE_URL as string | undefined)?.trim().replace(/\/+$/, '');
  if (configured) return configured;
  return import.meta.env.DEV ? 'http://localhost:4000' : null;
}

/** Pictures the restaurant uploaded are served by the API (cached for a year); web addresses are used as they are. */
export function imageSrc(url: string | undefined, dishName?: string): string | undefined {
  return resolveMenuImage(menuDishImage(url, dishName), { apiBase: apiBase() ?? undefined });
}

async function call<T>(path: string, init: RequestInit & { session?: string } = {}): Promise<{ data: T | null; status: number; etag: string | null }> {
  const base = apiBase();
  if (!base) throw new ApiError('This ordering page is not configured.', 0, 'NOT_CONFIGURED');
  // Order status/payment routes are session-bound too. Returning from checkout
  // must carry the same server-signed browser proof as order creation.
  let session=init.session;
  if(!session) session = readGuestSession() || undefined;
  let res: Response;
  try {
    res = await fetch(`${base}/api/v1/public/qr${path}`, {
      cache: 'no-store',
      ...init,
      signal: init.signal ?? AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json', ...(session ? { 'X-QR-Session': session } : {}), ...(init.headers ?? {}) }
    });
  } catch {
    throw new ApiError('No connection. Please check your internet and try again.', 0, 'NETWORK');
  }
  if (res.status === 304) return { data: null, status: 304, etag: res.headers.get('etag') };
  const body = (await res.json().catch(() => null)) as (T & { message?: string; code?: string }) | null;
  if (!res.ok) throw new ApiError(guestErrorMessage(body?.message, body?.code), res.status, body?.code);
  if (!body || typeof body !== 'object') throw new ApiError('The ordering service returned an unreadable response. Please try again.', 502, 'BAD_RESPONSE');
  return { data: body as T, status: res.status, etag: res.headers.get('etag') };
}

export const QrApi = {
  receipt: async (id:string) => {
    const base=apiBase();if(!base)throw new Error('The ordering service is not configured.');
    const session=readGuestSession();
    const response=await fetch(`${base}/api/v1/public/qr/orders/${encodeURIComponent(id)}/receipt.pdf`,{headers:session?{'X-QR-Session':session}:{},cache:'no-store',signal:AbortSignal.timeout(25000)});
    if(!response.ok){const body=await response.json().catch(()=>null);throw new Error(body?.message||'Could not download your bill. Please try again.');}
    if(!response.headers.get('content-type')?.includes('application/pdf'))throw new Error('The bill could not be downloaded. Please try again.');
    return response.blob();
  },
  pageEvent:async(slug:string,type:string)=>call(`/sites/${encodeURIComponent(slug)}/events`,{method:'POST',body:JSON.stringify({type})}),
  site:async(slug:string)=>(await call<RestaurantPageView&{items:RestaurantPageDish[];menuReady:boolean;reservationsEnabled:boolean}>(`/sites/${encodeURIComponent(slug)}`)).data!,
  reservation:async(slug:string,body:{name:string;phone:string;date:string;time:string;guests:number;note:string})=>(await call<{id:string;status:string}>(`/sites/${encodeURIComponent(slug)}/reservations`,{method:'POST',body:JSON.stringify(body)})).data!,
  operations:async<T>(token:string,path:string,session:string,method='GET',body?:unknown)=>(await call<T>(`/${encodeURIComponent(token)}/operations${path}`,{method,session,...(body?{body:JSON.stringify(body)}:{})})).data!,
  loyalty: async <T>(token:string,path:string,session:string,method='GET',body?:unknown)=>(await call<T>(`/${encodeURIComponent(token)}/loyalty${path}`,{method,session,...(body?{body:JSON.stringify(body)}:{})})).data!,
  siteLoyalty: async <T>(slug:string,path:string,session:string,method='GET',body?:unknown)=>(await call<T>(`/sites/${encodeURIComponent(slug)}/loyalty${path}`,{method,session,...(body?{body:JSON.stringify(body)}:{})})).data!,
  group: async <T>(token:string,path:string,session:string,method='GET',body?:unknown)=>(await call<T>(`/${encodeURIComponent(token)}/groups${path}`,{method,session,...(body?{body:JSON.stringify(body)}:{})})).data!,
  history: async (token:string,session:string) => (await call<Array<{publicOrderId:string;orderNumber:string;total:number;status:string;paymentStatus:string;createdAt:string;items:Array<{itemId:string;name:string;quantity:number;optionIds:string[];note?:string}>}>>(`/${encodeURIComponent(token)}/history`,{session})).data!,
  feedback: async (id:string,rating:number,comment:string) => (await call(`/orders/${encodeURIComponent(id)}/feedback`,{method:'POST',body:JSON.stringify({rating,comment})})).data,
  event: async (token: string, type: string, session: string,itemId?:string) => call(`/${encodeURIComponent(token)}/events`, { method: 'POST', body: JSON.stringify({ type,...(itemId?{itemId}:{}) }), session }),
  verifyPayment: async (publicOrderId: string, paymentId: string, signature: string) => (await call<Placed>(`/orders/${encodeURIComponent(publicOrderId)}/verify-payment`, { method: 'POST', body: JSON.stringify({ paymentId, signature }), signal: AbortSignal.timeout(25000) })).data as Placed,
  session: async () => (await call<{ session: string }>('/session', { method: 'POST' })).data as { session: string },
  describe: async (token: string, session: string) => (await call<Describe>(`/${encodeURIComponent(token)}`, { session })).data as Describe,
  menu: async (token: string, session: string, etag?: string | null): Promise<{ menu: Menu | null; etag: string | null }> => {
    const r = await call<Menu>(`/${encodeURIComponent(token)}/menu`, { session, headers: etag ? { 'If-None-Match': etag } : {} });
    if (!r.data) return { menu: null, etag: r.etag };
    const items = r.data.items.map(item => ({ ...item, imageUrl: menuDishImage(item.imageUrl, item.name) }));
    const categories = r.data.categories.map(c => ({
      ...c,
      imageUrl: !isMenuPlaceholder(c.imageUrl) ? c.imageUrl : items.find(i => i.categoryId === c.id && !isMenuPlaceholder(i.imageUrl))?.imageUrl
    }));
    return { menu: { ...r.data, items, categories }, etag: r.etag };
  },
  quote: async (token: string, items: Array<{ itemId: string; quantity: number; optionIds: string[]; note?: string }>, extras: {couponCode?:string;loyaltyRewardId?:string}={}, session?:string) =>
    (await call<Quote>(`/${encodeURIComponent(token)}/quote`, { method: 'POST', body: JSON.stringify({ items, ...extras }), session })).data as Quote,
  place: async (token: string, body: Record<string, unknown>, session: string) =>
    (await call<Placed>(`/${encodeURIComponent(token)}/orders`, { method: 'POST', body: JSON.stringify(body), session })).data as Placed,
  status: async (publicOrderId: string) => (await call<Placed>(`/orders/${encodeURIComponent(publicOrderId)}`)).data as Placed,
  retryPayment: async (publicOrderId: string) => (await call<Placed>(`/orders/${encodeURIComponent(publicOrderId)}/payment`, { method: 'POST' })).data as Placed,
  switchToCounter: async (publicOrderId: string) => (await call<Placed>(`/orders/${encodeURIComponent(publicOrderId)}/counter-payment`, { method: 'POST', signal: AbortSignal.timeout(25000) })).data as Placed
};
