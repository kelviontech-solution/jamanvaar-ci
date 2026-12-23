import { Request, Response } from 'express';
import { ConfigService } from '@nestjs/config';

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
 */
export const DEVICE_TOKEN_COOKIE = 'jamanvaar_device_token';

export function setDeviceTokenCookie(res: Response, config: ConfigService, token: string): void {
  res.cookie(DEVICE_TOKEN_COOKIE, token, {
    httpOnly: true,
    secure: config.get('NODE_ENV') === 'production',
    sameSite: 'lax',
    // Ten years: this is a long-lived device credential, not a user session --
    // the same lifetime the plaintext token itself already had in localStorage.
    maxAge: 10 * 365 * 24 * 60 * 60 * 1000,
    path: '/api/v1'
  });
}

/** Whichever credential actually authenticated the request -- header first (an already-known
 *  in-memory token), then the cookie -- so a caller that needs the raw value (not just "am I
 *  authenticated") gets exactly what DeviceAuthGuard itself would have accepted. */
export function extractDeviceToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    const fromHeader = header.slice('Bearer '.length).trim();
    if (fromHeader) return fromHeader;
  }
  const fromCookie = (req as Request & { cookies?: Record<string, string> }).cookies?.[DEVICE_TOKEN_COOKIE];
  return typeof fromCookie === 'string' && fromCookie ? fromCookie : null;
}
