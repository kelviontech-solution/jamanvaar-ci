import { Request, Response } from 'express';
import { ConfigService } from '@nestjs/config';
import { DeviceType } from '@prisma/client';

/**
 * POS audit Phase 1 #3: a device's bearer token used to live only as plaintext
 * JSON the client persisted to localStorage, readable by any script on the
 * page. This cookie carries the exact same token value, but httpOnly (never
 * readable by JS at all) -- DeviceAuthGuard accepts either. The JSON body
 * still returns the raw token too, for backward compatibility with any
 * already-shipped client build that hasn't picked up the client-side change
 * yet; only the client's own choice to stop writing it to localStorage closes
 * the gap. Lifecycle mirrors the token itself (set once at activation, no
 * separate expiry/rotation): a device re-activating or being renewed gets a
 * fresh cookie the same way it gets a fresh token today.
 *
 * Follow-up: the cookie name is scoped per device type. Two device types
 * (say POS and KDS) can be activated in the same browser's cookie jar -- the
 * real per-app Tauri webview keeps each terminal's storage isolated, but a
 * browser/PWA deployment against the same PUBLIC_ORIGIN shares one jar -- and
 * an unscoped name meant the second activation silently overwrote the
 * first's cookie. A device activated before this change still carries the
 * old, unscoped name below; it is accepted forever (see
 * extractDeviceTokenCandidates) and is simply replaced by a scoped one the
 * next time this device's cookie is set (migrate-token-cookie, a fresh
 * activation, or a renewed token).
 */
export const LEGACY_DEVICE_TOKEN_COOKIE = 'jamanvaar_device_token';
const DEVICE_TOKEN_COOKIE_PREFIX = 'jamanvaar_device_token_';

export function deviceTokenCookieName(deviceType: DeviceType | string): string {
  return `${DEVICE_TOKEN_COOKIE_PREFIX}${deviceType}`;
}

export function setDeviceTokenCookie(res: Response, config: ConfigService, token: string, deviceType: DeviceType | string): void {
  res.cookie(deviceTokenCookieName(deviceType), token, {
    httpOnly: true,
    secure: config.get('NODE_ENV') === 'production',
    sameSite: 'lax',
    // Ten years: this is a long-lived device credential, not a user session --
    // the same lifetime the plaintext token itself already had in localStorage.
    maxAge: 10 * 365 * 24 * 60 * 60 * 1000,
    path: '/api/v1'
  });
}

/**
 * Every credential this request could be authenticating with, header first (an
 * already-known in-memory token), then every cookie that could possibly be a device
 * token -- the legacy unscoped name and every per-device-type name actually present.
 * Which device type is making the request is exactly what authentication has not
 * determined yet, so DeviceAuthGuard tries each candidate by hash in turn; several
 * device types can each hold their own cookie in the same jar without clashing, and
 * trying every candidate is what makes that safe.
 */
export function extractDeviceTokenCandidates(req: Request): string[] {
  const candidates: string[] = [];
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    const fromHeader = header.slice('Bearer '.length).trim();
    if (fromHeader) candidates.push(fromHeader);
  }
  const cookies = (req as Request & { cookies?: Record<string, string> }).cookies ?? {};
  const legacy = cookies[LEGACY_DEVICE_TOKEN_COOKIE];
  if (typeof legacy === 'string' && legacy) candidates.push(legacy);
  for (const [name, value] of Object.entries(cookies)) {
    if (name.startsWith(DEVICE_TOKEN_COOKIE_PREFIX) && typeof value === 'string' && value) candidates.push(value);
  }
  return [...new Set(candidates)];
}
