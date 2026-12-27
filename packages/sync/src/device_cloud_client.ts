/**
 * The device-to-cloud request layer shared by the POS, KDS and Captain apps.
 *
 * Each app used to carry its own copy of these functions, differing only in the localStorage key prefix and a
 * few app-specific extras (activation side effects, payments, AI). The factory holds the identical part;
 * each app's cloudClient.ts keeps its own activation/extras and re-exports what the factory returns.
 */

import { EndpointResolver } from './endpoint_resolver';
import { sendHeartbeat } from './heartbeat';
import { pullRestaurantIdentity } from './restaurant_identity';
import { orderSyncPullQuery } from './sync_protocol';
import { StaffSession } from './staff_session';
import type { OrderSyncPushEvent, OrderSyncPushResult, CloudSyncedOrder } from './outbox';
import type { EntitySyncEvent, EntitySyncPushResult, CloudSyncedEntity } from './entity_sync';

/** Mirrors cloud/api's entity-sync.controller.ts MENU_MANAGER_SESSION_REQUIRED_ENTITY_TYPES.
 * These also need the approval token (not just the session token) -- the Menu Manager is
 * normally unlocked by a cashier entering a manager's PIN as a one-off override, which issues
 * an approval, not a full session switch (see entity-sync.controller.ts for why). */
const MENU_MANAGER_ENTITY_TYPES = new Set(['MENU_ITEM', 'MENU_CATEGORY', 'MODIFIER_GROUP', 'TAX_GROUP']);

export class CloudApiError extends Error {
  constructor(
    message: string,
    public status: number
  ) {
    super(message);
  }
}

export type NumberLeaseKind = 'ORDER' | 'KOT';

export interface NumberLease {
  kind: NumberLeaseKind;
  prefix: string;
  businessDate: string;
  start: number;
  count: number;
}

export interface DeviceCloudClientOptions {
  /** Storage key prefix, e.g. `jamanvaar_pos`; keys are `<prefix>_restaurant_id`, `_device_id`, `_device_token`. */
  keyPrefix: string;
  apiBase: string;
  appVersion: string;
  /** Runs before each heartbeat is sent (fire-and-forget); used by apps that refresh extra config. */
  onBeforeHeartbeat?: (ctx: { apiBase: string; deviceToken: string; restaurantId: string | null; deviceId: string | null }) => void;
}

/** Parses a JSON body (undefined when the response is not JSON) and tags objects with the server that answered. */
export async function parseJsonResponse(res: Response): Promise<any> {
  const contentType = res.headers.get('content-type') ?? '';
  const data = contentType.includes('application/json') ? await res.json() : undefined;
  if (data && typeof data === 'object' && !Array.isArray(data)) data.serverKey = EndpointResolver.responderFor(res);
  return data;
}

/** Query string for an entity-sync pull: a `seq:` cursor, a timestamp, or from the beginning. */
export function entitySyncPullQuery(since?: string): string {
  if (since?.startsWith('seq:')) return `?afterSeq=${encodeURIComponent(since.slice(4))}`;
  return since ? `?since=${encodeURIComponent(since)}` : '?afterSeq=0';
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * True inside the installed app (Windows exe, Android APK). Tauri serves the app from its own origin
 * (http://tauri.localhost or tauri://localhost), a different site from the cloud API, so the httpOnly
 * SameSite=Lax device cookie is never stored or sent there. A token kept only in memory was therefore lost
 * on every close and reopen: the cloud answered INVALID_DEVICE_CREDENTIAL and the terminal asked for the
 * owner ID, password and a new activation key each time. The installed app keeps the token on the device,
 * as KDS, Captain and Kiosk already do; its CSP allows only its own bundled scripts.
 */
export function isInstalledAppShell(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    if ('__TAURI_INTERNALS__' in window) return true;
    const { protocol, hostname } = window.location;
    return protocol === 'tauri:' || hostname === 'tauri.localhost';
  } catch {
    return false;
  }
}

export function createDeviceCloudClient(options: DeviceCloudClientOptions) {
  const { apiBase, appVersion, onBeforeHeartbeat } = options;
  const RESTAURANT_ID_KEY = `${options.keyPrefix}_restaurant_id`;
  const DEVICE_ID_KEY = `${options.keyPrefix}_device_id`;
  const DEVICE_TOKEN_KEY = `${options.keyPrefix}_device_token`;

  // POS audit Phase 1 #3: the device token used to be the plaintext value stored under
  // DEVICE_TOKEN_KEY above, readable by any script on the page, indefinitely. A device
  // activated after this fix keeps it here instead -- memory only, for this tab's own
  // lifetime -- while cloud/api's DeviceAuthGuard also accepts the same credential via an
  // httpOnly cookie set at activation (device-cookie.ts), so a request still authenticates
  // after a reload even before this variable is repopulated. readStorage(DEVICE_TOKEN_KEY)
  // is kept only as a READ fallback, for an already-activated device whose client hasn't
  // migrated yet (see migrateLegacyToken below) -- never written to again by this file.
  let deviceTokenMemory: string | null = null;

  const getDeviceToken = () => deviceTokenMemory ?? readStorage(DEVICE_TOKEN_KEY) ?? '';
  const getRestaurantId = () => readStorage(RESTAURANT_ID_KEY);
  // "Has this terminal ever activated" independent of whether a bearer string happens to be
  // known right now -- DEVICE_ID_KEY is not a secret (it's an identifier, like a serial
  // number, never flagged by the audit) and is written once at activation and never cleared
  // until resetTerminal(), so its presence is a reliable signal even for a new-style
  // activation whose token lives only in memory (and is gone after a reload) or only behind
  // the httpOnly cookie.
  const isActivated = () => deviceTokenMemory !== null || readStorage(DEVICE_ID_KEY) !== null;

  function deviceFetch(path: string, init: RequestInit = {}): Promise<Response> {
    if (!isActivated()) return Promise.reject(new CloudApiError('Device not activated', 401));
    const token = getDeviceToken();
    return EndpointResolver.fetch(path, {
      ...init,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(init.headers ?? {}) }
    });
  }

  async function request(path: string, failure: string, init?: RequestInit): Promise<any> {
    const res = await deviceFetch(path, init);
    const data = await parseJsonResponse(res);
    if (!res.ok) throw new CloudApiError(data?.message ?? `${failure} (${res.status})`, res.status);
    return data;
  }

  async function primeDeviceToken(): Promise<void> {
    if (deviceTokenMemory !== null) return;
    const legacy = readStorage(DEVICE_TOKEN_KEY);
    if (legacy && isInstalledAppShell()) {
      // The installed app has no working cookie (see isInstalledAppShell), so the stored token is its only credential.
      deviceTokenMemory = legacy;
      return;
    }
    if (legacy) {
      try {
        const res = await EndpointResolver.fetch('/api/v1/devices/me/migrate-token-cookie', {
          method: 'POST',
          headers: { Authorization: `Bearer ${legacy}` }
        });
        deviceTokenMemory = legacy;
        if (res.ok) {
          try { localStorage.removeItem(DEVICE_TOKEN_KEY); } catch { /* retried next call */ }
        }
      } catch {
        deviceTokenMemory = legacy; // offline: keep working this session via the header, retry the migration later
      }
      return;
    }
    if (!isActivated()) return;
    try {
      const res = await EndpointResolver.fetch('/api/v1/devices/me/token');
      if (res.ok) {
        const data = (await res.json().catch(() => null)) as { deviceToken?: string } | null;
        if (data?.deviceToken) deviceTokenMemory = data.deviceToken;
      }
    } catch {
      // Offline, or the cookie itself is gone (e.g. cleared) -- ordinary authenticated
      // calls keep working via the cookie regardless; only the in-memory-string uses stay
      // degraded until this succeeds on a later call.
    }
  }

  return {
    keys: { restaurantId: RESTAURANT_ID_KEY, deviceId: DEVICE_ID_KEY, deviceToken: DEVICE_TOKEN_KEY },
    isDeviceConnected: (): boolean => {
      try {
        return isActivated();
      } catch {
        return false;
      }
    },
    getDeviceToken,
    getRestaurantId,
    deviceFetch,

    /**
     * The token for a call that must PROVE which terminal is asking (owner sign-in, terminal log-out). After a
     * reload, or once primeDeviceToken has moved a stored token into the httpOnly cookie, the value is not in
     * storage any more, so reading storage directly sends nothing and the server treats this terminal as unknown.
     */
    async resolveDeviceToken(): Promise<string> {
      if (deviceTokenMemory === null) await primeDeviceToken();
      return getDeviceToken();
    },

    /**
     * Call once, right after a fresh activation succeeds, instead of ever writing the raw
     * token to localStorage (POS audit Phase 1 #3) -- the cloud already set the equivalent
     * httpOnly cookie in the same response, so this tab keeps working this session and a
     * later reload authenticates via that cookie. `null` clears it (resetTerminal()).
     * The installed app (exe/APK) also keeps it on the device, because the cookie does not work there.
     */
    setDeviceTokenInMemory(token: string | null): void {
      deviceTokenMemory = token;
      if (!isInstalledAppShell()) return;
      try {
        if (token) localStorage.setItem(DEVICE_TOKEN_KEY, token);
        else localStorage.removeItem(DEVICE_TOKEN_KEY);
      } catch {
        /* storage unavailable: this session still works from memory */
      }
    },

    /**
     * Call at app boot. Two jobs, both best-effort: a no-op (and safe to call again) once
     * deviceTokenMemory is set.
     *  - an already-activated device whose only credential is still the legacy localStorage
     *    value gets the same cookie set server-side, then that value is cleared from storage
     *    for good -- this is what actually closes the gap for every device activated before
     *    this fix shipped.
     *  - a device that activated under the new, memory-only scheme but has no token in
     *    memory right now (a reload) recovers the real string via the cookie alone, needed
     *    for the couple of call sites that use the value itself (a LAN command's signature
     *    key, the realtime channel's identity) rather than just making an authenticated call.
     * Also retried once per heartbeat (reportHeartbeat, below) in case this first call
     * doesn't land -- e.g. EndpointResolver racing its own configure() at boot -- so it is
     * self-healing within the next ~15-30s rather than only "next full app restart".
     */
    primeDeviceToken,

    pushOrderSync: (events: OrderSyncPushEvent[]): Promise<{ results: OrderSyncPushResult[]; serverTime: string }> =>
      request('/api/v1/orders/sync', 'Order sync push failed', { method: 'POST', body: JSON.stringify({ events }) }),

    pullOrderSync: (
      cursor?: string
    ): Promise<{ orders: CloudSyncedOrder[]; serverTime: string; latestSeq?: number; hasMore?: boolean; serverKey?: 'cloud' | 'core' }> =>
      request(`/api/v1/orders/sync${orderSyncPullQuery(cursor)}`, 'Order sync pull failed'),

    pushEntitySync: (entityType: string, events: EntitySyncEvent[]): Promise<{ results: EntitySyncPushResult[]; serverTime: string }> => {
      // security-audit MEDIUM pos-money-controls-01: menu/tax entity types now need manager
      // proof too -- see entity-sync.controller.ts's MENU_MANAGER_SESSION_REQUIRED_ENTITY_TYPES.
      const headers: Record<string, string> = {};
      if (entityType === 'STAFF_USER' && StaffSession.sessionToken()) headers['x-staff-session'] = StaffSession.sessionToken()!;
      if (MENU_MANAGER_ENTITY_TYPES.has(entityType)) {
        if (StaffSession.sessionToken()) headers['x-staff-session'] = StaffSession.sessionToken()!;
        if (StaffSession.approvalToken()) headers['x-staff-approval'] = StaffSession.approvalToken()!;
      }
      return request(`/api/v1/entity-sync/${entityType}`, 'Entity sync push failed', { method: 'POST', body: JSON.stringify({ events }), ...(Object.keys(headers).length ? { headers } : {}) });
    },

    pullEntitySync: (
      entityType: string,
      since?: string
    ): Promise<{ entities: CloudSyncedEntity[]; serverTime: string; latestSeq?: number; hasMore?: boolean; serverKey?: 'cloud' | 'core' }> =>
      request(`/api/v1/entity-sync/${entityType}${entitySyncPullQuery(since)}`, 'Entity sync pull failed'),

    async reportHeartbeat(): Promise<void> {
      if (!isActivated()) return;
      if (deviceTokenMemory === null) void primeDeviceToken(); // retried every heartbeat until it lands
      void StaffSession.renewIfDue(deviceFetch); // a long shift never loses the server's proof of who is signed in
      const deviceToken = getDeviceToken();
      const restaurantId = localStorage.getItem(RESTAURANT_ID_KEY);
      const deviceId = localStorage.getItem(DEVICE_ID_KEY);
      onBeforeHeartbeat?.({ apiBase, deviceToken, restaurantId, deviceId });
      // Real version, OS and sync backlog; also applies the answer: lock, notice, update offer, offline extension.
      // deviceToken may be '' here (activated, but the value isn't in memory yet) -- the
      // resulting "Authorization: Bearer " is harmless, and cloud/api's DeviceAuthGuard falls
      // back to the httpOnly cookie, which DeviceGate.gatedFetch always sends.
      await sendHeartbeat({ apiBase, deviceToken, appVersion, restaurantId, deviceId });
    },

    /**
     * Pushes this terminal's own local-only data (today's not-yet-synced orders, local settings) to the
     * cloud as an automatic, silent backup — so a restaurant owner never has to manage a passphrase or
     * remember to download anything. The server stores and encrypts it on its own; this terminal only
     * ever uploads, never reads it back. A quiet no-op while offline or not yet activated.
     */
    async pushDeviceBackup(data: unknown): Promise<void> {
      if (!isActivated()) return;
      await request('/api/v1/devices/me/backups', 'Backup upload failed', { method: 'POST', body: JSON.stringify({ data }) });
    },

    /** Picks up a restaurant-identity edit made on another device (or by Super Admin). */
    async syncRestaurantIdentity(): Promise<void> {
      const restaurantId = localStorage.getItem(RESTAURANT_ID_KEY);
      if (!isActivated() || !restaurantId) return;
      await pullRestaurantIdentity({ apiBase, deviceToken: getDeviceToken(), restaurantId });
    },

    /** Reserves a block of human order/KOT numbers for this device so offline terminals never issue the same number. */
    async leaseNumberBlock(kind: NumberLeaseKind, count: number): Promise<NumberLease> {
      const res = await deviceFetch('/api/v1/sync/number-leases', { method: 'POST', body: JSON.stringify({ kind, count }) });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error((data && data.message) || `Number lease failed (${res.status})`);
      return data;
    }
  };
}
