import { BadRequestException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { hashOpaqueToken } from '../../common/security/token.util';
import { BCRYPT_COST } from '../../common/security/password-cost';
import { AuditService } from '../audit/audit.service';

export interface FirstPasswordRequired {
  status: 'PASSWORD_CHANGE_REQUIRED';
  setupToken: string;
  message: string;
}
const ISSUER = 'jamanvaar-owner-setup';
const AUDIENCE = 'owner-first-password';

@Injectable()
export class FirstLoginService {
  constructor(private readonly prisma: PrismaService, private readonly jwt: JwtService, private readonly config: ConfigService, private readonly audit: AuditService) {}

  /** Called only after the matching activation key has passed validation, before consuming it. */
  async beforeActivation(tx: Prisma.TransactionClient, restaurantId: string, keyId: string, deviceType: string, activationSessionToken?: string): Promise<FirstPasswordRequired | null> {
    const owner = await tx.user.findFirst({ where: { restaurantId, role: 'OWNER', mustChangePassword: true } });
    if (!owner) return null;
    let proof: { sub: string; restaurantId: string; type: string; deviceType?: string; credentialVersion?: string; requestedProduct?: string };
    try { proof = this.jwt.verify(activationSessionToken || '', { secret: this.config.get<string>('JWT_ACCESS_SECRET') }); }
    catch { throw new UnauthorizedException('Sign in with your email or Jaman ID and temporary password before activating this device.'); }
    if (proof.type !== 'DEVICE_ACTIVATION' || proof.sub !== owner.id || proof.restaurantId !== restaurantId || proof.credentialVersion !== hashOpaqueToken(owner.passwordHash || '') || (proof.deviceType && proof.deviceType !== deviceType)) throw new UnauthorizedException('Sign in again for this restaurant and application.');
    if (owner.status !== 'ACTIVE') throw new ForbiddenException('Owner account is not active.');
    const nonce = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 15 * 60_000);
    const updated = await tx.user.updateMany({ where: { id: owner.id, mustChangePassword: true }, data: { firstLoginChallengeHash: hashOpaqueToken(nonce), firstLoginChallengeExpiresAt: expiresAt } });
    if (!updated.count) throw new UnauthorizedException('Your password setup changed. Please sign in again.');
    const setupToken = this.jwt.sign({ sub: owner.id, restaurantId, keyId, deviceType, nonce, ...(proof.requestedProduct ? { requestedProduct: proof.requestedProduct } : {}) }, { secret: this.config.get<string>('JWT_ACCESS_SECRET'), issuer: ISSUER, audience: AUDIENCE, expiresIn: '15m' });
    return { status: 'PASSWORD_CHANGE_REQUIRED', setupToken, message: 'Activation key verified. Choose your restaurant password once for all applications.' };
  }

  async complete(setupToken: string, newPassword: string): Promise<{ success: true; activationSessionToken: string }> {
    let proof: { sub: string; restaurantId: string; keyId: string; nonce: string; deviceType: string; requestedProduct?: string };
    try { proof = this.jwt.verify(setupToken, { secret: this.config.get<string>('JWT_ACCESS_SECRET'), issuer: ISSUER, audience: AUDIENCE }); }
    catch { throw new UnauthorizedException('Password setup expired. Sign in and verify your activation key again.'); }
    if (!proof.sub || !proof.restaurantId || !proof.keyId || !proof.nonce || !proof.deviceType) throw new UnauthorizedException('Invalid password setup.');
    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_COST);
    await this.prisma.runAsPlatform(async tx => {
      const user = await tx.user.findFirst({ where: { id: proof.sub, restaurantId: proof.restaurantId, role: 'OWNER', status: 'ACTIVE', mustChangePassword: true }, include: { restaurant: { select: { status: true, deletedAt: true } } } });
      const key = await tx.activationKey.findFirst({ where: { id: proof.keyId, restaurantId: proof.restaurantId, status: 'ACTIVE' } });
      if (!user || user.restaurant.status !== 'ACTIVE' || user.restaurant.deletedAt || !key || (!key.neverExpires && key.expiresAt <= new Date())) throw new UnauthorizedException('Password setup is no longer valid. Sign in again.');
      if (user.passwordHash && await bcrypt.compare(newPassword, user.passwordHash)) throw new BadRequestException('Choose a new password different from your temporary phone-number password.');
      const changed = await tx.user.updateMany({ where: { id: user.id, mustChangePassword: true, firstLoginChallengeHash: hashOpaqueToken(proof.nonce), firstLoginChallengeExpiresAt: { gt: new Date() } }, data: { passwordHash, mustChangePassword: false, firstLoginChallengeHash: null, firstLoginChallengeExpiresAt: null, activationTokenHash: null, activationTokenExpiresAt: null, failedLoginAttempts: 0, lockedUntil: null } });
      if (changed.count !== 1) throw new UnauthorizedException('Password setup was already completed or replaced. Sign in with your new password.');
      await tx.tenantRefreshToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit.log({ actorType: 'TENANT', actorId: user.id, restaurantId: user.restaurantId, action: 'OWNER_FIRST_PASSWORD_COMPLETED', category: 'AUTH' }, tx);
    });
    const activationSessionToken = this.jwt.sign({ sub: proof.sub, restaurantId: proof.restaurantId, type: 'DEVICE_ACTIVATION', deviceType: proof.deviceType, activationKeyId: proof.keyId, credentialVersion: hashOpaqueToken(passwordHash), ...(proof.requestedProduct ? { requestedProduct: proof.requestedProduct } : {}) }, { secret: this.config.get<string>('JWT_ACCESS_SECRET'), expiresIn: '15m' });
    return { success: true, activationSessionToken };
  }
}
