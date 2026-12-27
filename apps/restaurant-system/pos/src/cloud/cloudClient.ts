import { KeyValueStore } from '@jamanvaar/database';
import { stopRealtime } from '@jamanvaar/sync';
import { StaffSession } from '@jamanvaar/sync';
import { fetchWithDeadline } from '@jamanvaar/api';
/**
 * POS's only connection to cloud/api. Single-call activation, same pattern
 * as kiosk-user's Phase 3 cloudClient.ts: the activation-key redeem
 * response's own deviceToken is used directly, no second login step.
 */

import { AiConfig, refreshAiConfigIfStale, reportAiQuery } from '@jamanvaar/business';
import { DeviceGate, EndpointResolver, CloudApiError, parseJsonResponse, createDeviceCloudClient, isOwnTerminalUnverified, TERMINAL_NOT_VERIFIED_MESSAGE, getDevicePublicKeyJwk, signDeviceRequest } from '@jamanvaar/sync';
import { MenuRepository, PrinterRepository, InventoryRepository, RestaurantIdentityRepository, TenantIsolation } from '@jamanvaar/database';

export const API_BASE = import.meta.env.VITE_CLOUD_API_BASE_URL ?? 'http://localhost:4000';
// Operational traffic goes to the restaurant's Branch Core when one is configured and reachable; the cloud otherwise.
EndpointResolver.setTransport((url, init) => DeviceGate.gatedFetch(url, init));
EndpointResolver.configure({ cloudBase: API_BASE, coreUrl: import.meta.env.VITE_BRANCH_CORE_URL });

const client = createDeviceCloudClient({
  keyPrefix: 'jamanvaar_pos',
  apiBase: API_BASE,
  appVersion: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.0',
  // The platform's decision about JAMAN AI for this restaurant rides on the heartbeat (cached 5 minutes).
  onBeforeHeartbeat: ({ apiBase, deviceToken }) => void refreshAiConfigIfStale({ apiBase, deviceToken })
});
const { restaurantId: RESTAURANT_ID_KEY, deviceId: DEVICE_ID_KEY, deviceToken: DEVICE_TOKEN_KEY } = client.keys;

export { CloudApiError };

export const isPosDeviceConnected = client.isDeviceConnected;
export const getPosDeviceToken = client.getDeviceToken;
export const resolvePosDeviceToken = client.resolveDeviceToken;
export const getPosRestaurantId = client.getRestaurantId;
export const getPosDeviceId = (): string | null => { try { return localStorage.getItem(DEVICE_ID_KEY); } catch { return null; } };

export const {
  deviceFetch,
  pushOrderSync,
  pullOrderSync,
  pushEntitySync,
  pullEntitySync,
  reportHeartbeat,
  syncRestaurantIdentity,
  leaseNumberBlock,
  pushDeviceBackup
} = client;

/**
 * POS audit Phase 1 #3: run once at app boot (see usePosDeviceSync.ts). Migrates an
 * already-activated device's legacy localStorage token to the httpOnly cookie, or recovers
 * a new-style activation's token into memory after a reload — see
 * createDeviceCloudClient's own primeDeviceToken doc comment for the full reasoning.
 */
export const primeDeviceToken = client.primeDeviceToken;

/**
 * Unbinds this terminal (BUG-145 follow-up): a device the cloud no longer recognises, or has revoked, was
 * stuck forever behind the lock screen with no way back to activation. Clears the saved restaurant id and
 * device credential and forgets the lock state, so the app falls back to asking for a fresh activation key.
 */
export function resetTerminal(): void {
  AiConfig.reset();
  stopRealtime();
  client.setDeviceTokenInMemory(null);
  try {
    localStorage.removeItem(RESTAURANT_ID_KEY);
    localStorage.removeItem(DEVICE_ID_KEY);
    localStorage.removeItem(DEVICE_TOKEN_KEY);
  } catch {
    // Storage unavailable - nothing to clear, but the gate reset below still lets a reload retry cleanly.
  }
  DeviceGate.reset();
}

/**
 * The owner/manager password escape hatch (design:
 * docs/superpowers/specs/2026-12-22-terminal-login-and-rebinding-design.md): reuses the exact
 * `tenant-auth login-owner` endpoint `pos-admin` already uses, with `deviceType: 'POS'` instead
 * of `'POS_ADMIN'`. `matchesThisRestaurant: false` means the credential is valid but belongs to a
 * restaurant this physical terminal has never been activated for — the caller shows a refusal,
 * never activates anything from it.
 */
export async function posOwnerLogin(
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
      deviceToken: (await client.resolveDeviceToken()) || undefined,
      deviceType: 'POS',
      adminOnly: true
    })
  });
  const data = await parseJsonResponse(res);
  if (!res.ok) throw new CloudApiError(data?.message ?? `Sign-in failed (${res.status})`, res.status);
  if (isOwnTerminalUnverified(data, client.getRestaurantId())) throw new CloudApiError(TERMINAL_NOT_VERIFIED_MESSAGE, 409);
  if (data.status !== 'LOGIN_SUCCESS') return { matchesThisRestaurant: false };
  return { matchesThisRestaurant: true, accessToken: data.accessToken, user: data.user };
}

/**
 * Releases this terminal from its current restaurant (an owner/manager who just signed in via
 * `posOwnerLogin` authorizing it), then clears its local pairing — any restaurant's activation key
 * can claim it next. `accessToken` is the one `posOwnerLogin` just returned; it is used for this one
 * follow-up call and never persisted.
 */
export async function releasePosTerminal(accessToken: string, reason: string): Promise<void> {
  const deviceId = localStorage.getItem(DEVICE_ID_KEY);
  if (!deviceId) throw new CloudApiError('This terminal is not activated', 400);
  const res = await fetchWithDeadline(`${API_BASE}/api/v1/tenant/me/devices/${deviceId}/release`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ reason })
  });
  const data = await parseJsonResponse(res);
  if (!res.ok) throw new CloudApiError(data?.message ?? `Could not release this terminal (${res.status})`, res.status);
  resetTerminal();
}

/** The API this terminal talks to (for the shared owner sign-in / log-out steps in @jamanvaar/ui). */
export const TERMINAL_API_BASE = API_BASE;
let activationRestaurantId: string | null = null;
/** Set by the one-time owner sign-in step: the next activation key must belong to this restaurant. */
export function setActivationRestaurant(id: string | null): void {
  activationRestaurantId = id;
}

export async function activatePosDevice(code: string): Promise<void> {
  // Generated (or loaded, if this profile already has one) before the request, so the server can bind the device
  // to it from the very first activation — see @jamanvaar/sync's device_identity.ts.
  const publicKeyJwk = await getDevicePublicKeyJwk('POS').catch(() => null);
  const res = await fetchWithDeadline(`${API_BASE}/api/v1/activation/redeem`, {
    method: 'POST',
    // POS audit Phase 1 #3: same-origin in production already stores the response's Set-Cookie
    // regardless, but local dev (POS and the API on different ports) needs this explicit for
    // the browser to accept and store the httpOnly device-token cookie cross-origin.
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: code.trim(),
      deviceType: 'POS',
      // The restaurant the owner signed in to on this screen: a key from any other restaurant is refused.
      ...(activationRestaurantId ? { expectedRestaurantId: activationRestaurantId } : {}),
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
    KeyValueStore.set('jamanvaar_bound_branch_id', data.device?.branchId ?? ''); // a different restaurant's local data is never carried over
    localStorage.setItem(RESTAURANT_ID_KEY, data.restaurantId);
    // BUG-021: this device used to keep showing the seeded "JAMANVAAR RESTAURANT" placeholder
    // forever, even after activating against a real restaurant with a different name.
    if (data.restaurant) {
      RestaurantIdentityRepository.adopt(data.restaurantId, data.restaurant);
    }
    localStorage.setItem(DEVICE_ID_KEY, data.device.id);
    // POS audit Phase 1 #3: never written to localStorage -- cloud/api already set the
    // equivalent httpOnly cookie on this same response (credentials: 'include' above), kept
    // in memory here only for this tab's own lifetime (LAN command signatures, realtime
    // identity); see primeDeviceToken for how a later reload recovers it.
    client.setDeviceTokenInMemory(data.deviceToken);
    DeviceGate.reportSuccess(); // a fresh activation starts unlocked
    MenuRepository.startFreshMenu(); // BUG-013: a real restaurant starts with no menu until one is uploaded
    RestaurantIdentityRepository.startFreshOperations(); // BUG-115: ...and no demo combos, coupons, offers or tables
    PrinterRepository.startFresh(); // BUG-025: ...and no printers until real ones are added
    InventoryRepository.startFresh(); // BUG-045: ...and no demo ingredients/stock
  } catch {
    // Storage unavailable — activation succeeded server-side, this terminal
    // just won't remember it across reloads.
  }
}

/** Like deviceFetch, but also signs the request with this terminal's device-bound key, for payment routes. */
async function signedDeviceFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = getPosDeviceToken();
  if (!token) return Promise.reject(new CloudApiError('Device not activated', 401));
  const method = (init.method ?? 'GET').toUpperCase();
  const body = typeof init.body === 'string' ? init.body : '';
  const signed = await signDeviceRequest('POS', method, path, body).catch((err) => {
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

export async function getPaymentStatus(paymentId: string): Promise<{ status: string; orderStatus: string }> {
  const res = await signedDeviceFetch(`/api/v1/payments/${paymentId}/status`);
  const data = await parseJsonResponse(res);
  if (!res.ok) {
    throw new CloudApiError(data?.message ?? `Payment status check failed (${res.status})`, res.status);
  }
  return data;
}

/** Records a refund the restaurant paid back by hand (cash, or UPI from the owner's account). Razorpay is not called. */
export async function createRefund(paymentId: string, amountPaise: number, reason: string, requestedBy: string, idempotencyKey?: string, method: 'CASH' | 'UPI_TO_CUSTOMER' = 'UPI_TO_CUSTOMER'): Promise<{ refundId: string; providerRefundId: string; status: string; amount: number }> {
  const scope = StaffSession.approvalScope();
  const key = idempotencyKey ?? (scope?.paymentId === paymentId && scope.amountPaise === amountPaise ? scope.idempotencyKey : crypto.randomUUID());
  const res = await signedDeviceFetch(`/api/v1/payments/${paymentId}/refund`, {
    method: 'POST',
    body: JSON.stringify({ amountPaise, reason, requestedBy, method, staffSession: StaffSession.sessionToken(), approvalSession: StaffSession.approvalToken(), idempotencyKey: key })
  });
  const data = await parseJsonResponse(res);
  if (!res.ok) {
    throw new CloudApiError(data?.message ?? `Refund failed (${res.status})`, res.status);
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

/** Tell the cloud a JAMAN AI question was answered (usage + measured latency) and honour its daily limit. */
export async function reportAiQueryNow(intent: string, latencyMs: number): Promise<void> {
  const deviceToken = localStorage.getItem(DEVICE_TOKEN_KEY);
  if (!deviceToken) return;
  await reportAiQuery({ apiBase: API_BASE, deviceToken, intent, latencyMs });
}

export async function pushInventoryMovements(movements: import('@jamanvaar/sync').PushedMovement[]): Promise<{ results: Array<{ movementId: string; status: 'ok' | 'error'; duplicate?: boolean; error?: string }> }> {
  const res = await deviceFetch('/api/v1/inventory/movements', { method: 'POST', body: JSON.stringify({ movements }) });
  const data = await parseJsonResponse(res);
  if (!res.ok) throw new CloudApiError(data?.message ?? 'Stock movement sync failed', res.status);
  return data;
}

export async function pullInventoryMovements(afterSeq: number): Promise<{ movements: import('@jamanvaar/sync').RemoteMovement[]; latestSeq: number; hasMore: boolean; serverKey?: 'cloud' | 'core' }> {
  const res = await deviceFetch(`/api/v1/inventory/movements?afterSeq=${afterSeq}`);
  const data = await parseJsonResponse(res);
  if (!res.ok) throw new CloudApiError(data?.message ?? 'Stock ledger recovery failed', res.status);
  return data;
}
