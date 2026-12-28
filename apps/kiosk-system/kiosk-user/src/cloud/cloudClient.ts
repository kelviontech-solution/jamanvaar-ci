import { KioskVault, checkKioskStorage } from '@jamanvaar/sync';
import { AiConfig, refreshAiConfigIfStale, reportAiQuery } from '@jamanvaar/business';
import { KioskConfigurationRepository } from '@jamanvaar/database';
import { stopRealtime } from '@jamanvaar/sync';
import { fetchWithDeadline } from '@jamanvaar/api';
/**
 * kiosk-user's only connection to cloud/api. Unlike every other app in this
 * monorepo's activation flow, this one is deliberately a single call: a
 * walk-up customer kiosk has no staff credentials to layer a login step on
 * top of, so the activation-key redeem response's own deviceToken (which
 * cloud/api's activation-keys.service.ts already returns, unused by any
 * other app's frontend) is used directly.
 */

import { DeviceGate, sendHeartbeat, pullRestaurantIdentity, orderSyncPullQuery, EndpointResolver, getDevicePublicKeyJwk, signDeviceRequest } from '@jamanvaar/sync';
import { MenuRepository, PrinterRepository, RestaurantIdentityRepository, TenantIsolation } from '@jamanvaar/database';

const API_BASE = import.meta.env.VITE_CLOUD_API_BASE_URL ?? 'http://localhost:4000';
// Operational traffic goes to the restaurant's Branch Core when one is configured and reachable; the cloud otherwise.
EndpointResolver.setTransport((url, init) => DeviceGate.gatedFetch(url, init));
EndpointResolver.configure({ cloudBase: API_BASE, coreUrl: import.meta.env.VITE_BRANCH_CORE_URL });

const RESTAURANT_ID_KEY = 'jamanvaar_kiosk_user_restaurant_id';
const DEVICE_ID_KEY = 'jamanvaar_kiosk_user_device_id';
const DEVICE_TOKEN_KEY = 'jamanvaar_kiosk_user_device_token';

/** Mirrors cloud/api's restaurant-code.util.ts RESTAURANT_CODE_RE exactly — "JM" + a mobile
 * number starting 6-9 + 9 more digits. Checked client-side so a malformed entry never reaches
 * the network as a wasted round trip. */
export const RESTAURANT_CODE_RE = /^JM[6-9][0-9]{9}$/;

export class CloudApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string
  ) {
    super(message);
  }
}

async function parseJsonResponse(res: Response): Promise<any> {
  const contentType = res.headers.get('content-type') ?? '';
  const data = contentType.includes('application/json') ? await res.json() : undefined;
  if (data && typeof data === 'object' && !Array.isArray(data)) data.serverKey = EndpointResolver.responderFor(res);
  return data;
}

const deviceCredential = new KioskVault(DEVICE_TOKEN_KEY);
const paymentRecovery = new KioskVault('jamanvaar.kiosk.pendingPayment');

export async function openKioskStorage() {
  const restaurant = getKioskRestaurantId();
  const device = getKioskDeviceId();
  if (restaurant && device) {
    await deviceCredential.open(restaurant, device);
    await paymentRecovery.open(restaurant, device);
  }
}

export function isKioskDeviceConnected(): boolean { return !!deviceCredential.get(); }
export function getKioskDeviceToken(): string | null { return deviceCredential.get(); }

export function getKioskRestaurantId(): string | null {
  try {
    return localStorage.getItem(RESTAURANT_ID_KEY);
  } catch {
    return null;
  }
}

export function getKioskDeviceId(): string | null {
  try {
    return localStorage.getItem(DEVICE_ID_KEY);
  } catch {
    return null;
  }
}

/**
 * Unbinds this terminal (BUG-145 follow-up): a device the cloud no longer recognises, or has revoked, was
 * stuck forever behind the lock screen with no way back to activation. Clears the saved restaurant id and
 * device credential and forgets the lock state, so the app falls back to asking for a fresh activation key.
 */
export function resetTerminal(): void {
  AiConfig.reset();
  stopRealtime();
  try {
    localStorage.removeItem(RESTAURANT_ID_KEY);
    localStorage.removeItem(DEVICE_ID_KEY);
    deviceCredential.clear();
    paymentRecovery.clear();
  } catch {
    // Storage unavailable - nothing to clear, but the gate reset below still lets a reload retry cleanly.
  }
  DeviceGate.reset();
}

export interface ActivationRestaurantBranding {
  name: string;
  gstin: string | null;
  address: string | null;
}

export interface ActivationResult {
  restaurantId: string;
  deviceId: string;
  branding: ActivationRestaurantBranding | null;
}

export interface ResolvedRestaurant {
  restaurantId: string;
  name: string;
}

export async function resolveRestaurantByCode(code: string): Promise<ResolvedRestaurant> {
  const res = await fetchWithDeadline(`${API_BASE}/api/v1/restaurant-lookup/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ restaurantCode: code.trim().toUpperCase() })
  });
  const data = await parseJsonResponse(res);
  if (!res.ok) {
    throw new CloudApiError(
      res.status === 404
        ? "We couldn't find a restaurant with that ID. Double-check it with your Super Admin."
        : data?.message ?? `Lookup failed (${res.status})`,
      res.status
    );
  }
  return data;
}

/** The API this kiosk talks to (for the shared owner sign-in step in @jamanvaar/ui). */
export const TERMINAL_API_BASE = API_BASE;

export async function activateKioskDevice(code: string, expectedRestaurantId?:string, expectedBranchId?:string): Promise<ActivationResult> {
  try { await checkKioskStorage(); }
  catch { throw new CloudApiError('Secure device storage is unavailable. Open the kiosk over HTTPS and allow site storage.', 503); }
  // Generated (or loaded, if this profile already has one) before the request, so the server can bind the device
  // to it from the very first activation — see deviceKeys.ts for why only the public half is ever sent.
  const publicKeyJwk = await getDevicePublicKeyJwk('KIOSK').catch(() => null);
  const res = await fetchWithDeadline(`${API_BASE}/api/v1/activation/redeem`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // BUG: this used to hardcode '1.0.0' regardless of the real build -- the very first thing the
    // server ever learns about a freshly-activated terminal was a lie, visible in Super Admin's
    // device list until the next heartbeat happened to overwrite it.
    body: JSON.stringify({
      code: code.trim(),
      deviceType: 'KIOSK',
      ...(expectedRestaurantId ? {expectedRestaurantId} : {}),
      ...(expectedBranchId ? {expectedBranchId} : {}),
      appVersion: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.0',
      ...(publicKeyJwk ? { publicKeyJwk } : {})
    })
  });

  const data = await parseJsonResponse(res);
  if (!res.ok) {
    throw new CloudApiError(data?.message ?? `Activation failed (${res.status})`, res.status);
  }

  try {
    TenantIsolation.enter(data.restaurantId);
    KioskConfigurationRepository.bindBranch(data.device?.branchId);
    localStorage.setItem(RESTAURANT_ID_KEY, data.restaurantId);
    localStorage.setItem(DEVICE_ID_KEY, data.device.id);
    await openKioskStorage();
    await deviceCredential.set(data.deviceToken);
    DeviceGate.reportSuccess(); // a fresh activation starts unlocked
    MenuRepository.startFreshMenu(); // BUG-013: a real restaurant starts with no menu until one is uploaded
    RestaurantIdentityRepository.startFreshOperations(); // BUG-115: ...and no demo combos, coupons, offers or tables
    PrinterRepository.startFresh(); // BUG-025: ...and no printers until real ones are added
  } catch {
    throw new CloudApiError('Activation was accepted but setup could not finish. Reopen the kiosk and check its activation before trying again.', 503);
  }

  // Real branding, so the welcome screen stops showing db.ts's local seed
  // placeholder ("My Restaurant") the moment this terminal is activated.
  return { restaurantId: data.restaurantId, deviceId: data.device.id, branding: data.restaurant ?? null };
}

/**
 * The owner/manager password escape hatch (design:
 * docs/superpowers/specs/2026-12-22-terminal-login-and-rebinding-design.md): same `tenant-auth
 * login-owner` endpoint every other app uses, `deviceType: 'KIOSK'`. The kiosk's own manager PIN
 * (verifyManagerPin above) only proves someone has that PIN, never a real cloud session — it
 * cannot authorize a server-side release by itself, so releasing still needs this real owner
 * login even when reached from the manager-PIN-gated Staff Mode menu.
 */
export async function kioskOwnerLogin(
  restaurantCode: string,
  password: string
): Promise<
  | { matchesThisRestaurant: true; accessToken: string; user: { fullName: string; role: string } }
  | { matchesThisRestaurant: false }
> {
  const res = await fetchWithDeadline(`${API_BASE}/api/v1/tenant-auth/login-owner`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      restaurantCode,
      password,
      deviceId: localStorage.getItem(DEVICE_ID_KEY) || undefined,
      deviceToken: getKioskDeviceToken() || undefined,
      deviceType: 'KIOSK',
      adminOnly: true
    })
  });
  const data = await parseJsonResponse(res);
  if (!res.ok) throw new CloudApiError(data?.message ?? `Sign-in failed (${res.status})`, res.status);
  if (data.status !== 'LOGIN_SUCCESS') return { matchesThisRestaurant: false };
  return { matchesThisRestaurant: true, accessToken: data.accessToken, user: data.user };
}

/** Releases this kiosk from its current restaurant, then clears its local pairing. */
export async function releaseKioskTerminal(accessToken: string): Promise<void> {
  const deviceId = localStorage.getItem(DEVICE_ID_KEY);
  if (!deviceId) throw new CloudApiError('This kiosk is not activated', 400);
  const res = await fetchWithDeadline(`${API_BASE}/api/v1/tenant/me/devices/${deviceId}/release`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` }
  });
  const data = await parseJsonResponse(res);
  if (!res.ok) throw new CloudApiError(data?.message ?? `Could not release this kiosk (${res.status})`, res.status);
  resetTerminal();
}

export function deviceFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = getKioskDeviceToken();
  if (!token) return Promise.reject(new CloudApiError('Device not activated', 401));
  return EndpointResolver.fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(init.headers ?? {}) }
  });
}

/**
 * Like deviceFetch, but also signs the request with this terminal's device-bound key (see deviceKeys.ts) when one
 * exists. Used only for payment routes, which DeviceSignatureGuard enforces the signature on for a key-registered
 * Kiosk; every other route still works through deviceFetch alone, unsigned.
 */
async function signedDeviceFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = getKioskDeviceToken();
  if (!token) return Promise.reject(new CloudApiError('Device not activated', 401));
  const method = (init.method ?? 'GET').toUpperCase();
  const body = typeof init.body === 'string' ? init.body : '';
  const signed = await signDeviceRequest('KIOSK', method, path, body).catch((err) => {
    console.error('Could not sign device request; sending unsigned:', err);
    return null;
  });
  return EndpointResolver.fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(signed ? { 'x-device-signature': signed.signature, 'x-device-timestamp': signed.timestamp } : {}),
      ...(init.headers ?? {})
    }
  });
}

// --- Order sync bridge (POS/KDS/Captain/Kiosk share this endpoint) ---

import type { OrderSyncPushEvent, OrderSyncPushResult, CloudSyncedOrder, EntitySyncEvent, EntitySyncPushResult, CloudSyncedEntity } from '@jamanvaar/sync';

export async function pushOrderSync(
  events: OrderSyncPushEvent[]
): Promise<{ results: OrderSyncPushResult[]; serverTime: string }> {
  const res = await deviceFetch('/api/v1/orders/sync', {
    method: 'POST',
    body: JSON.stringify({ events })
  });
  const data = await parseJsonResponse(res);
  if (!res.ok) {
    throw new CloudApiError(data?.message ?? `Order sync push failed (${res.status})`, res.status);
  }
  return data;
}

export async function pullOrderSync(cursor?: string): Promise<{ orders: CloudSyncedOrder[]; serverTime: string; latestSeq?: number; hasMore?: boolean; serverKey?: 'cloud' | 'core' }> {
  const query = orderSyncPullQuery(cursor);
  const res = await deviceFetch(`/api/v1/orders/sync${query}`);
  const data = await parseJsonResponse(res);
  if (!res.ok) {
    throw new CloudApiError(data?.message ?? `Order sync pull failed (${res.status})`, res.status);
  }
  return data;
}

// BUG-016: kiosk-user had no menu sync at all — a fresh/cleared kiosk terminal fell back
// to the local seed menu instead of the restaurant's real one. Pull-only: a customer kiosk
// never edits the menu, same pattern as Captain.
export async function pushEntitySync(
  entityType: string,
  events: EntitySyncEvent[]
): Promise<{ results: EntitySyncPushResult[]; serverTime: string }> {
  const res = await deviceFetch(`/api/v1/entity-sync/${entityType}`, {
    method: 'POST',
    body: JSON.stringify({ events })
  });
  const data = await parseJsonResponse(res);
  if (!res.ok) {
    throw new CloudApiError(data?.message ?? `Entity sync push failed (${res.status})`, res.status);
  }
  return data;
}

export async function pullEntitySync(entityType: string, since?: string): Promise<{ entities: CloudSyncedEntity[]; serverTime: string; latestSeq?: number; hasMore?: boolean; serverKey?: 'cloud' | 'core' }> {
  const query = since?.startsWith('seq:') ? `?afterSeq=${encodeURIComponent(since.slice(4))}` : since ? `?since=${encodeURIComponent(since)}` : '?afterSeq=0';
  const res = await deviceFetch(`/api/v1/entity-sync/${entityType}${query}`);
  const data = await parseJsonResponse(res);
  if (!res.ok) {
    throw new CloudApiError(data?.message ?? `Entity sync pull failed (${res.status})`, res.status);
  }
  return data;
}

export async function reportHeartbeat(): Promise<void> {
  const deviceToken = getKioskDeviceToken();
  if (!deviceToken) return;
  void refreshAiConfigIfStale({ apiBase: API_BASE, deviceToken });
  // Real version (from package.json at build time), OS and sync backlog; also applies the answer: lock,
  // notice, update offer and any signed offline extension.
  await sendHeartbeat({
    apiBase: API_BASE,
    deviceToken,
    appVersion: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.0',
    restaurantId: localStorage.getItem(RESTAURANT_ID_KEY),
    deviceId: localStorage.getItem(DEVICE_ID_KEY)
  });
}

/** B2-054: picks up a restaurant-identity edit made on another device (or by Super Admin). */
export async function syncRestaurantIdentity(): Promise<void> {
  const deviceToken = getKioskDeviceToken();
  const restaurantId = localStorage.getItem(RESTAURANT_ID_KEY);
  if (!deviceToken || !restaurantId) return;
  await pullRestaurantIdentity({ apiBase: API_BASE, deviceToken, restaurantId });
}

// --- Real Razorpay Payment (Phase 3) ---

export interface PaymentOrderResult {
  orderId: string;
  paymentId: string;
  amount: number; // paise
  currency: string;
  status: string;
  quote: { subtotal: number; taxAmount: number; totalAmount: number; lines: Array<{ externalItemId: string; unitPrice: number; lineSubtotal: number; lineTax: number; taxRate: number; taxInclusive: boolean; taxGroupId?: string }> };
}

export interface CartLinePayload {
  externalItemId: string;
  quantity: number;
  selectedOptionIds: string[];
}

export async function createPaymentOrder(externalOrderId: string, lines: CartLinePayload[]): Promise<PaymentOrderResult> {
  const res = await signedDeviceFetch('/api/v1/payments/orders', {
    method: 'POST',
    body: JSON.stringify({ externalOrderId, lines })
  });
  const data = await parseJsonResponse(res);
  if (!res.ok) {
    throw new CloudApiError(data?.message ?? `Payment order creation failed (${res.status})`, res.status, data?.code);
  }
  return data;
}

export interface PaymentQr {
  qrPayload: string;
  contentType: string | null;
  expiresAt: string;
  /** A UPI QR from Razorpay. */
  method?: 'UPI_QR';
}

/** Asks the server (which holds the Razorpay keys) for the UPI QR of one pending payment. */
export async function createPaymentQr(paymentId: string): Promise<PaymentQr> {
  const res = await signedDeviceFetch(`/api/v1/payments/${paymentId}/qr`, { method: 'POST' });
  const data = await parseJsonResponse(res);
  if (!res.ok) {
    throw new CloudApiError(data?.message ?? `Could not create the payment QR (${res.status})`, res.status);
  }
  return data;
}

/**
 * Asks the server for the right to print this paid order's kitchen tickets. Exactly one kiosk gets claimed: true.
 * A refused claim means another terminal already printed the tickets for this payment.
 */
export async function claimKitchenTicket(paymentId: string): Promise<{ claimed: boolean; claimedAt: string | null }> {
  const res = await signedDeviceFetch(`/api/v1/payments/${paymentId}/kot-claim`, { method: 'POST' });
  const data = await parseJsonResponse(res);
  if (!res.ok) {
    throw new CloudApiError(data?.message ?? `Could not claim the kitchen ticket (${res.status})`, res.status);
  }
  return data;
}

/** Tells the server the token and KOT now exist for this paid order. Safe to repeat. */
export async function markPaymentFulfilled(paymentId: string): Promise<void> {
  const res = await signedDeviceFetch(`/api/v1/payments/${paymentId}/fulfilled`, { method: 'POST' });
  if (!res.ok) {
    const data = await parseJsonResponse(res);
    throw new CloudApiError(data?.message ?? `Could not confirm fulfilment (${res.status})`, res.status);
  }
}

// A payment that has been started but whose token/KOT are not confirmed yet is remembered on this
// terminal, so a crash, power cut or reload between "customer paid" and "token printed" is recovered
// on the next start instead of leaving a paid order with no ticket.


export interface PendingPayment {
  paymentId: string;
  localOrderId: string;
  startedAt: number;
}

export async function savePendingPayment(p: PendingPayment): Promise<void> {
  await paymentRecovery.set(JSON.stringify(p));
}

export function loadPendingPayment(): PendingPayment | null {
  try {
    const raw = paymentRecovery.get();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return typeof parsed?.paymentId === 'string' && typeof parsed?.localOrderId === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

export function clearPendingPayment(): void {
  try {
    paymentRecovery.clear();
  } catch {
    // ignore
  }
}

export async function getPaymentOrderStatus(paymentId: string): Promise<{ status: string; orderStatus: string }> {
  const res = await signedDeviceFetch(`/api/v1/payments/${paymentId}/status`);
  const data = await parseJsonResponse(res);
  if (!res.ok) {
    throw new CloudApiError(data?.message ?? `Payment status check failed (${res.status})`, res.status);
  }
  return data;
}

export async function sendReceipt(
  channel: 'WHATSAPP' | 'SMS',
  orderId: string,
  phoneNumber: string,
  templateParams: string[]
): Promise<{ success: boolean; providerMessageId?: string; errorMessage?: string }> {
  const res = await deviceFetch('/api/v1/receipts/send', {
    method: 'POST',
    body: JSON.stringify({ channel, orderId, phoneNumber, templateParams })
  });
  const data = await parseJsonResponse(res);
  if (!res.ok) {
    throw new CloudApiError(data?.message ?? `Receipt send failed (${res.status})`, res.status);
  }
  return data;
}

/**
 * Emails the guest their own order's real bill as a PDF, generated and sent server-side. `orderId`
 * is the kiosk's own local order id (same one every order already has, online or cash-at-counter) —
 * the server resolves it to either the online payment or the cash order's synced record.
 */
export async function emailReceipt(orderId: string, email: string): Promise<{ success: boolean }> {
  const res = await deviceFetch('/api/v1/receipts/email', {
    method: 'POST',
    body: JSON.stringify({ orderId, email })
  });
  const data = await parseJsonResponse(res);
  if (!res.ok) {
    throw new CloudApiError(data?.message ?? `Emailing the bill failed (${res.status})`, res.status);
  }
  return data;
}

/**
 * Sends the guest/customer their real bill on WhatsApp. The server builds the bill from its own
 * order rows (never from text sent here) and the restaurant's connected WhatsApp number sends it.
 * `errorMessage` carries the reason when WhatsApp itself refused; HTTP errors throw.
 */
export async function whatsappReceipt(orderId: string, phone: string): Promise<{ success: boolean; errorMessage?: string }> {
  const res = await deviceFetch('/api/v1/receipts/whatsapp', {
    method: 'POST',
    body: JSON.stringify({ orderId, phone })
  });
  const data = await parseJsonResponse(res);
  if (!res.ok) {
    throw new CloudApiError(data?.message ?? `Sending the bill on WhatsApp failed (${res.status})`, res.status);
  }
  return data;
}

/** Reserves a block of human order/KOT numbers for this device so offline terminals never issue the same number. */
export async function leaseNumberBlock(kind: 'ORDER' | 'KOT', count: number): Promise<{ kind: 'ORDER' | 'KOT'; prefix: string; businessDate: string; start: number; count: number }> {
  const res = await deviceFetch('/api/v1/sync/number-leases', { method: 'POST', body: JSON.stringify({ kind, count }) });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error((data && data.message) || `Number lease failed (${res.status})`);
  return data;
}


/**
 * Is this a manager PIN? Asked of the server: a public kiosk holds no PIN hashes, so it cannot check one itself.
 * Resolves to the manager's name, or null for a wrong PIN; throws when the server cannot be reached or the PIN is locked out.
 */
export async function verifyManagerPin(pin: string): Promise<{ staffName: string } | null> {
  const res = await deviceFetch('/api/v1/staff/verify-manager-pin', { method: 'POST', body: JSON.stringify({ pin }) });
  if (res.status === 403) return null;
  const data = await parseJsonResponse(res);
  if (res.status === 429) throw new CloudApiError(data?.message ?? 'Too many wrong PINs. Try again in a few minutes.', 429);
  if (!res.ok) throw new CloudApiError(data?.message ?? `Manager check failed (${res.status})`, res.status);
  return { staffName: String(data.staffName ?? 'Manager') };
}

export async function reportCustomerAiQuery(latencyMs: number): Promise<void> {
  const deviceToken = getKioskDeviceToken();
  if (deviceToken) await reportAiQuery({ apiBase: API_BASE, deviceToken, intent: "CUSTOMER_MENU", latencyMs });
}
