import { UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
export const ADMIN_IDLE_MS = 7 * 24 * 60 * 60 * 1000;
export interface AdminSessionClaims { sub: string; restaurantId: string; did?: string; asid?: string }
/** A cached device token never substitutes for a current personal Admin session. */
export async function assertAdminSession(prisma: PrismaService, claims: AdminSessionClaims, deviceId?: string): Promise<Date> {
  const startedAt = new Date(claims.asid || '');
  if (!claims.did || (deviceId && claims.did !== deviceId) || !Number.isFinite(startedAt.getTime())) throw new UnauthorizedException({ code: 'ADMIN_SESSION_REQUIRED', message: 'Sign in to Restaurant Admin again.' });
  const valid = await prisma.runAsTenant(claims.restaurantId, tx => tx.tenantRefreshToken.findFirst({ where: { userId: claims.sub, deviceId: claims.did, restaurantId: claims.restaurantId, adminSession: true, sessionStartedAt: startedAt, revokedAt: null, expiresAt: { gt: new Date() } }, select: { expiresAt: true } }));
  if (!valid) throw new UnauthorizedException({ code: 'ADMIN_SESSION_REQUIRED', message: 'Your Restaurant Admin session ended. Sign in again.' });
  return valid.expiresAt;
}
