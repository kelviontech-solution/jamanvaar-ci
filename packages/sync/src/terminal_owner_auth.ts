/**
 * Owner/manager identity for staff terminals (POS, KDS, Captain, Kiosk).
 *
 * Daily use of a terminal is a staff PIN. The restaurant's Restaurant ID and owner/manager password are asked for
 * only twice in a terminal's life: once when it is first connected (so the person setting it up sees WHICH
 * restaurant they are connecting it to before spending an activation key on it), and when it is deliberately logged
 * out of that restaurant. Nothing here is stored: the owner session lives only for the one step it authorises.
 */

export type TerminalDeviceType = 'POS' | 'KDS' | 'CAPTAIN' | 'KIOSK';

export interface TerminalRestaurant {
  id: string;
  name: string;
  city?: string | null;
  restaurantCode?: string | null;
}

export type TerminalOwnerCheck =
  /** A terminal not yet connected: the owner is verified, the restaurant is known, an activation key comes next. */
  | { kind: 'NEW_TERMINAL'; restaurant: TerminalRestaurant; user: { fullName: string }; activationSessionToken?: string }
  /** This terminal is already connected to the signed-in restaurant: the short-lived access token can authorise one action. */
  | { kind: 'THIS_TERMINAL'; restaurant: TerminalRestaurant; user: { fullName: string; role: string }; accessToken: string }
  /** The credentials are right, but this terminal is connected to a different restaurant. */
  | { kind: 'OTHER_RESTAURANT' };

export class TerminalOwnerAuthError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'TerminalOwnerAuthError';
  }
}

const TERMINAL_ROLES = new Set(['OWNER', 'MANAGER']);

function restaurantOf(raw: unknown): TerminalRestaurant {
  const r = (raw ?? {}) as Record<string, unknown>;
  return {
    id: String(r.id ?? ''),
    name: typeof r.name === 'string' && r.name.trim() ? r.name : 'your restaurant',
    city: typeof r.city === 'string' ? r.city : null,
    restaurantCode: typeof r.restaurantCode === 'string' ? r.restaurantCode : null
  };
}

/** Pure interpretation of the cloud's login-owner answer, kept separate so it can be tested without a network. */
export function interpretOwnerLogin(status: number, data: any): TerminalOwnerCheck {
  if (status === 401 || status === 403) throw new TerminalOwnerAuthError(data?.message || 'The Restaurant ID or password is not correct.', status);
  if (status >= 400) throw new TerminalOwnerAuthError(data?.message || `Sign-in failed (${status}). Please try again.`, status);
  const role = String(data?.user?.role ?? '');
  if (data?.status === 'ACTIVATION_REQUIRED') {
    return { kind: 'NEW_TERMINAL', restaurant: restaurantOf(data.restaurant), user: { fullName: String(data?.user?.fullName ?? 'Owner') }, ...(typeof data.activationSessionToken === 'string' ? { activationSessionToken: data.activationSessionToken } : {}) };
  }
  if (data?.status === 'LOGIN_SUCCESS') {
    if (role && !TERMINAL_ROLES.has(role)) throw new TerminalOwnerAuthError('Only an owner or a manager can set up or log out a terminal.', 403);
    if (typeof data.accessToken !== 'string') throw new TerminalOwnerAuthError('Sign-in did not complete. Please try again.');
    return { kind: 'THIS_TERMINAL', restaurant: restaurantOf(data.restaurant), user: { fullName: String(data.user?.fullName ?? 'Owner'), role }, accessToken: data.accessToken };
  }
  return { kind: 'OTHER_RESTAURANT' };
}

/**
 * For an already-connected terminal's "use ID & password" sign-in. The cloud answers ACTIVATION_REQUIRED both when
 * the owner belongs to another restaurant and when it could not verify this terminal's own credential, so the two
 * are told apart by the restaurant this terminal is connected to; only the first is "a different restaurant".
 */
export function isOwnTerminalUnverified(data: any, boundRestaurantId: string | null | undefined): boolean {
  return data?.status === 'ACTIVATION_REQUIRED' && !!boundRestaurantId && data?.restaurant?.id === boundRestaurantId;
}

export const TERMINAL_NOT_VERIFIED_MESSAGE =
  'The Restaurant ID and password are correct, but this terminal\u2019s connection could not be verified. Check the internet connection and try again. If it keeps happening, release this terminal in Restaurant Admin and activate it again.';

/**
 * Checks a Restaurant ID + owner/manager password from a terminal. `deviceId`/`deviceToken` identify this terminal when
 * it is already connected (then the answer says whether it belongs to the signed-in restaurant).
 */
export async function checkTerminalOwner(input: {
  apiBase: string;
  deviceType: TerminalDeviceType;
  restaurantCode: string;
  password: string;
  deviceId?: string | null;
  deviceToken?: string | null;
}): Promise<TerminalOwnerCheck> {
  let res: Response;
  try {
    res = await fetch(`${input.apiBase}/api/v1/tenant-auth/login-owner`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        restaurantCode: input.restaurantCode.trim(),
        password: input.password,
        deviceType: input.deviceType,
        deviceId: input.deviceId || undefined,
        deviceToken: input.deviceToken || undefined,
        adminOnly: true
      })
    });
  } catch {
    throw new TerminalOwnerAuthError('Could not reach JAMANVAAR. Check this device\u2019s internet connection and try again.');
  }
  const data = (res.headers.get('content-type') ?? '').includes('application/json') ? await res.json().catch(() => null) : null;
  return interpretOwnerLogin(res.status, data);
}

/** Releases this terminal from its restaurant on the server (owner-authorised). The caller then clears its local pairing. */
/** Recorded with who and when in the release audit entry; the server requires a reason for every release. */
export const TERMINAL_LOGOUT_REASON = 'Logged out on the terminal by the owner or manager';

export async function releaseTerminalOnServer(input: { apiBase: string; deviceId: string; accessToken: string; reason?: string }): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${input.apiBase}/api/v1/tenant/me/devices/${encodeURIComponent(input.deviceId)}/release`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${input.accessToken}` },
      body: JSON.stringify({ reason: input.reason ?? TERMINAL_LOGOUT_REASON })
    });
  } catch {
    throw new TerminalOwnerAuthError('Could not reach JAMANVAAR. Check this device\u2019s internet connection and try again.');
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new TerminalOwnerAuthError(data?.message || `Could not log this terminal out (${res.status}).`, res.status);
  }
}
