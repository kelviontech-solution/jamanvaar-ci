import type { Request, Response, NextFunction } from 'express';
import { INestApplication } from '@nestjs/common';
import helmet from 'helmet';

/**
 * HTTP security headers (SEC-012). Shared by main.ts's real bootstrap and test/helpers.ts's
 * createTestApp() so the e2e suite exercises the exact same middleware stack as production --
 * a header fix that only `main.ts` applies is only ever proven by hand, not by a test.
 *
 * The clickjacking exploit the audit demonstrated was against the super-admin-web HTML page
 * itself, already fixed at the nginx layer that serves it (X-Frame-Options: DENY,
 * frame-ancestors 'none' -- see cloud/super-admin-web/nginx.conf). This API's own JSON
 * responses were still only on helmet's defaults (X-Frame-Options: SAMEORIGIN, frame-ancestors
 * 'self') -- not exploitable the same way (there's no clickable UI in a JSON body), but
 * tightened to match for defense in depth: this API has no legitimate reason to ever be framed.
 */
export function applySecurityHeaders(app: INestApplication): void {
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      frameguard: { action: 'deny' },
      contentSecurityPolicy: {
        directives: {
          ...helmet.contentSecurityPolicy.getDefaultDirectives(),
          'frame-ancestors': ["'none'"]
        }
      }
    })
  );
}
