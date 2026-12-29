import { assertSessionStillAllowed } from '../../common/security/session-state';
import { randomBytes, createHash, randomInt, timingSafeEqual } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  NotFoundException,
  UnauthorizedException
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { BCRYPT_COST } from '../../common/security/password-cost';
import { User, TenantUserStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { hashOpaqueToken, generateOpaqueToken, hashLowEntropySecret, maskEmail } from '../../common/security/token.util';
import { CreateTenantStaffUserDto, TenantLoginDto, ActivateDeviceDto, LoginOwnerDto } from './dto/login.dto';
import { ApplicationEntitlementsService } from '../application-entitlements/application-entitlements.service';
import { AppCode } from '@prisma/client';
import { EmailService } from '../notifications/email.service';
import { passwordResetOtpEmail, restaurantIdRecoveryEmail, recoveryEmailOtpEmail } from '../notifications/email-templates';
import { RestaurantsService } from '../restaurants/restaurants.service';
import { FirstLoginService, FirstPasswordRequired } from '../first-login/first-login.service';
import { ADMIN_IDLE_MS } from '../../common/security/admin-session';

/** A restaurant with a single active branch has an obvious answer for which branch a new terminal belongs to. */
export async function onlyActiveBranchId(tx: { branch: { findMany: (args: any) => Promise<Array<{ id: string }>> } }, restaurantId: string): Promise<string | null> {
  const branches = await tx.branch.findMany({ where: { restaurantId, status: 'ACTIVE' }, select: { id: true }, take: 2 });
  return branches.length === 1 ? branches[0].id : null;
}

export const TENANT_JWT_ISSUER = 'jamanvaar-tenant';
export const TENANT_JWT_AUDIENCE = 'jamanvaar-tenant';

export interface TenantAccessTokenPayload {
  sub: string; // User.id
  restaurantId: string;
  email: string;
  impersonatedBy?: string; // PlatformUser.id — set only on a support-issued impersonation token
  did?: string; // Device.id - the terminal this session was created on (revoking it ends the session)
  asid?: string;
}

export interface TenantLoginResult {
  accessToken: string;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
  user: Pick<User, 'id' | 'restaurantId' | 'branchId' | 'email' | 'fullName' | 'role' | 'status'>;
}

/**
 * What a terminal learns about its restaurant when it signs in (BUG-158): the real name and the legal details the
 * platform holds. Without them a new restaurant's Restaurant Admin kept showing the demo install's GSTIN, address
 * and phone, which could be printed on a legal tax invoice.
 */
export interface RestaurantProfile {
  id: string;
  name: string;
  legalName?: string | null;
  gstin?: string | null;
  fssaiNumber?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
}

export function restaurantProfile(r: RestaurantProfile): RestaurantProfile {
  return { id: r.id, name: r.name, legalName: r.legalName ?? null, gstin: r.gstin ?? null, fssaiNumber: r.fssaiNumber ?? null, address: r.address ?? null, city: r.city ?? null, state: r.state ?? null };
}

/** RestaurantProfile plus the two fields authenticateAndRespond checks before minting a session — not part of the public profile shape any response returns. */
interface RestaurantAuthCheck extends RestaurantProfile {
  status: string;
  deletedAt: Date | null;
}

export interface TenantLoginSuccess {
  status: 'LOGIN_SUCCESS';
  requiresActivation: false;
  accessToken: string;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
  user: TenantLoginResult['user'];
  restaurant: RestaurantProfile;
  deviceId?: string;
  deviceToken?: string;
  branchId?: string | null;
}

export interface TenantActivationRequired {
  status: 'ACTIVATION_REQUIRED';
  requiresActivation: true;
  activationSessionToken: string;
  restaurant: RestaurantProfile;
  user: { id: string; email: string; fullName: string };
  message: string;
}

export type TenantAuthResponse = TenantLoginSuccess | TenantActivationRequired;

function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function publicUser(user: User): TenantLoginResult['user'] {
  return {
    id: user.id,
    restaurantId: user.restaurantId,
    branchId: user.branchId,
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    status: user.status
  };
}

@Injectable()
export class TenantAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
    private readonly appEntitlements: ApplicationEntitlementsService,
    private readonly email: EmailService,
    private readonly restaurants: RestaurantsService,
    private readonly firstLogin: FirstLoginService
  ) {}

  private signAccessToken(user: User, deviceId?: string, adminStartedAt?: Date): string {
    const payload: TenantAccessTokenPayload = {
      sub: user.id,
      restaurantId: user.restaurantId,
      email: user.email,
      ...(deviceId ? { did: deviceId } : {}),
      ...(adminStartedAt ? { asid: adminStartedAt.toISOString() } : {})
    };
    return this.jwt.sign(payload, {
      secret: this.config.get<string>('JWT_ACCESS_SECRET'),
      issuer: TENANT_JWT_ISSUER,
      audience: TENANT_JWT_AUDIENCE,
      expiresIn: (this.config.get<string>('JWT_ACCESS_TTL') ?? '15m') as import('@nestjs/jwt').JwtSignOptions['expiresIn']
    });
  }

  /**
   * Support-issued impersonation token — a real, valid tenant access token
   * for the restaurant's OWNER, scoped to 15 minutes and stamped with
   * `impersonatedBy` so it's distinguishable from an ordinary login if
   * decoded later. No refresh token is issued: once it expires, the support
   * agent must re-request (and re-justify) another one. Callers (the
   * support/platform-side endpoint) are responsible for the audit log entry
   * and the actor-role check — this method only knows how to mint the token
   * once a caller has already decided it's authorized.
   */
  async impersonateOwner(restaurantId: string, impersonatingPlatformUserId: string): Promise<{ accessToken: string; expiresAt: Date; owner: TenantLoginResult['user'] }> {
    const owner = await this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.user.findFirst({ where: { restaurantId, role: 'OWNER', status: TenantUserStatus.ACTIVE } })
    );
    if (!owner) throw new NotFoundException('No active owner account found for this restaurant');

    const ttlSeconds = 15 * 60;
    const payload: TenantAccessTokenPayload = {
      sub: owner.id,
      restaurantId: owner.restaurantId,
      email: owner.email,
      impersonatedBy: impersonatingPlatformUserId
    };
    const accessToken = this.jwt.sign(payload, {
      secret: this.config.get<string>('JWT_ACCESS_SECRET'),
      issuer: TENANT_JWT_ISSUER,
      audience: TENANT_JWT_AUDIENCE,
      expiresIn: ttlSeconds
    });

    return {
      accessToken,
      expiresAt: new Date(Date.now() + ttlSeconds * 1000),
      owner: publicUser(owner)
    };
  }

  /**
   * `sessionStartedAt`, when given (always from `refresh()` rotating an existing session),
   * carries the ORIGINAL session's start time forward instead of resetting it to now -- see
   * `maxSessionAgeMs` above for why that matters. A fresh login (every other caller) passes
   * nothing, so the new row's own default (now()) correctly marks a brand-new session.
   */
  private async issueRefreshToken(userId: string, restaurantId: string, deviceId?: string, transaction?: Prisma.TransactionClient, sessionStartedAt?: Date, adminSession = false, keepExpiresAt?: Date): Promise<{ token: string; expiresAt: Date }> {
    const token = randomBytes(48).toString('base64url');
    const ttlDays = Number(this.config.get<string>('JWT_REFRESH_TTL_DAYS') ?? 30);
    const expiresAt = keepExpiresAt ?? new Date(Date.now() + (adminSession ? ADMIN_IDLE_MS : ttlDays * 24 * 60 * 60 * 1000));

    const create = (tx: Prisma.TransactionClient) => tx.tenantRefreshToken.create({
      data: { userId, restaurantId, tokenHash: hashRefreshToken(token), expiresAt, deviceId, adminSession, ...(sessionStartedAt ? { sessionStartedAt } : {}) }
    });
    if (transaction) await create(transaction);
    else await this.prisma.runAsTenant(restaurantId, create);

    return { token, expiresAt };
  }

  /**
   * One-time bootstrap for a PENDING_ACTIVATION user (passwordHash is null until this runs).
   * SEC-001 fix: requires the invitation token minted by RestaurantsService.createRestaurant —
   * restaurantId + email alone are not a credential (a restaurant ID is effectively public,
   * discoverable from the Super Admin restaurant list). The comparison is against a stored
   * hash, never the plaintext, and the token is single-use and time-limited.
   */
  async setInitialPassword(
    restaurantId: string,
    email: string,
    activationToken: string,
    newPassword: string
  ): Promise<void> {
    await this.prisma.runAsTenant(restaurantId, async (tx) => {
      const user = await tx.user.findFirst({ where: { restaurantId, email } });
      if (!user) throw new NotFoundException('User not found');
      if (user.passwordHash !== null) {
        throw new ConflictException('Password already set — use login, not initial setup');
      }
      if (!user.activationTokenHash || !user.activationTokenExpiresAt) {
        throw new UnauthorizedException('No pending invitation for this account — ask Super Admin to re-invite');
      }
      if (user.activationTokenExpiresAt < new Date()) {
        throw new GoneException('Invitation link has expired — ask Super Admin to re-invite');
      }
      if (hashOpaqueToken(activationToken) !== user.activationTokenHash) {
        throw new UnauthorizedException('Invalid invitation token');
      }

      await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash: await bcrypt.hash(newPassword, BCRYPT_COST),
          status: TenantUserStatus.ACTIVE,
          activatedAt: new Date(),
          activationTokenHash: null,
          activationTokenExpiresAt: null
        }
      });

      await this.audit.log(
        {
          actorType: 'TENANT',
          actorId: user.id,
          restaurantId,
          action: 'TENANT_USER_ACTIVATED',
          category: 'AUTH',
          details: { email: user.email }
        },
        tx
      );
    });
  }

  /**
   * Universal Tenant / Restaurant Admin Login:
   * 1. Resolves tenant user by email and validates bcrypt password.
   * 2. Checks whether this physical device is already registered and ACTIVE.
   * 3. If registered and active -> returns LOGIN_SUCCESS with session tokens.
   * 4. If not registered/active -> returns ACTIVATION_REQUIRED with an activationSessionToken.
   */
  async login(dto: TenantLoginDto): Promise<TenantAuthResponse> {
    const { email, password, restaurantId } = dto;

    // Look up user(s) matching this email across candidate tenants
    const candidates = await this.prisma.runAsPlatform(async (tx) => {
      return tx.user.findMany({
        where: {
          email,
          ...(restaurantId ? { restaurantId } : {}),
          status: { not: TenantUserStatus.DISABLED }
        },
        include: {
          restaurant: {
            select: { id: true, name: true, status: true, deletedAt: true, legalName: true, gstin: true, fssaiNumber: true, address: true, city: true, state: true }
          }
        }
      });
    });

    return this.authenticateAndRespond(candidates, password, {
      deviceId: dto.deviceId,
      deviceToken: dto.deviceToken,
      deviceType: dto.deviceType,
      appVersion: dto.appVersion,
      adminOnly: dto.adminOnly, requestedProduct: dto.requestedProduct,
      publicKeyJwk: dto.publicKeyJwk
    });
  }

  /**
   * The shared core of every tenant login entry point (email-based `login()` and, from
   * Phase 3, owner-only restaurant-code `loginOwner()`): given an already-resolved list of
   * candidate users, checks the password against each (respecting per-account lockout),
   * then runs the same device-activation branching (Case 1/2/3) and audit logging either
   * entry point relies on. `candidates` may be a one-element list (owner-only login) or
   * several (email login across a shared email address) — the logic is identical either way.
   */
  private async authenticateAndRespond(
    candidates: Array<User & { restaurant: RestaurantAuthCheck }>,
    password: string,
    opts: { deviceId?: string; deviceToken?: string; deviceType?: string; appVersion?: string; adminOnly?: boolean; requestedProduct?: 'QR_ORDERING'; requireUniqueMatch?: boolean; publicKeyJwk?: Record<string, unknown> }
  ): Promise<TenantAuthResponse> {
    const { deviceId, deviceToken, deviceType, appVersion } = opts;
    const now = new Date();
    let matchedUser: (typeof candidates)[0] | null = null;
    let sawLockedCandidate = false;
    const triedButWrong: (typeof candidates)[0][] = [];
    for (const cand of candidates) {
      if (!cand.passwordHash) continue;
      if (cand.lockedUntil && cand.lockedUntil > now) {
        // Locked — don't spend a bcrypt compare on it, and it can't match while locked anyway.
        sawLockedCandidate = true;
        continue;
      }
      if (await bcrypt.compare(password, cand.passwordHash)) {
        if (matchedUser && opts.requireUniqueMatch) throw new BadRequestException('This email matches more than one restaurant. Use your Jaman ID to choose the restaurant.');
        matchedUser = cand;
        if (!opts.requireUniqueMatch) break;
        continue;
      }
      triedButWrong.push(cand);
    }

    if (!matchedUser || matchedUser.status !== TenantUserStatus.ACTIVE) {
      // B2-030: every candidate whose password was actually checked and was wrong gets its
      // counter bumped; enough in a row locks that account regardless of IP or how the
      // attempts were spread out.
      for (const cand of triedButWrong) {
        const attempts = cand.failedLoginAttempts + 1;
        const locked = attempts >= TenantAuthService.LOGIN_MAX_ATTEMPTS;
        await this.prisma.runAsPlatform((tx) =>
          tx.user.update({
            where: { id: cand.id },
            data: {
              failedLoginAttempts: attempts,
              lockedUntil: locked ? new Date(now.getTime() + TenantAuthService.LOGIN_LOCKOUT_MINUTES * 60_000) : cand.lockedUntil
            }
          })
        );
        await this.audit.log({ actorType: 'TENANT', actorId: cand.id, restaurantId: cand.restaurantId, action: locked ? 'TENANT_ACCOUNT_LOCKED' : 'TENANT_LOGIN_FAILED', category: 'AUTH', details: { attempts } });
      }
      if (sawLockedCandidate || triedButWrong.some((c) => c.failedLoginAttempts + 1 >= TenantAuthService.LOGIN_MAX_ATTEMPTS)) {
        throw new UnauthorizedException(`Too many failed attempts. Try again in ${TenantAuthService.LOGIN_LOCKOUT_MINUTES} minutes.`);
      }
      throw new UnauthorizedException('Invalid email or password');
    }

    if (matchedUser.failedLoginAttempts > 0 || matchedUser.lockedUntil) {
      await this.prisma.runAsPlatform((tx) =>
        tx.user.update({ where: { id: matchedUser!.id }, data: { failedLoginAttempts: 0, lockedUntil: null } })
      );
    }

    if (matchedUser.restaurant.status !== 'ACTIVE' || matchedUser.restaurant.deletedAt !== null) {
      throw new ForbiddenException('Restaurant account is suspended or archived. Please contact Super Admin.');
    }

    // security-audit HIGH-04: `dto.adminOnly` is client-supplied and was the ONLY thing
    // gating this — pos-admin's own client never sent it, so any tenant role (including
    // STAFF) got a full admin-console session. POS_ADMIN is the one device type with a
    // real staff/PIN/billing/backup admin console behind it (KIOSK_ADMIN was retired as
    // its own device type — that console now lives inside pos-admin, gated by the
    // KIOSK_ADMIN entitlement instead, see activateDevice below), so the OWNER/MANAGER
    // requirement is enforced server-side for it unconditionally — the client can no
    // longer opt out of it by omitting the flag.
    const isAdminConsoleDevice = deviceType === 'POS_ADMIN';
    // ACCOUNTANT is also an admin-console login -- pos-admin itself renders it a fixed,
    // read-only collections/refunds/taxes/exports view (see completeLogin in App.tsx) rather
    // than the normal owner/manager console, so letting it through here is safe.
    if ((opts.adminOnly || isAdminConsoleDevice) && !['OWNER', 'MANAGER', 'ACCOUNTANT'].includes(matchedUser.role)) {
      throw new ForbiddenException('This login is restricted to restaurant owners, managers and accountants.');
    }

    if (opts.requestedProduct === 'QR_ORDERING') {
      if (deviceType !== 'POS_ADMIN' || !['OWNER','MANAGER'].includes(matchedUser.role)) throw new ForbiddenException('QR Admin requires an owner or manager account');
      await this.prisma.runAsTenant(matchedUser.restaurantId, tx => this.appEntitlements.assertAppEnabled(tx, matchedUser.restaurantId, 'QR_ORDERING'));
    }

    // Check device activation state
    let isDeviceActive = false;
    let activeDevice: { id: string; type: string; status: string; branchId: string | null; deviceTokenHash: string | null } | null = null;

    if (deviceId) {
      activeDevice = await this.prisma.runAsTenant(matchedUser.restaurantId, async (tx) => {
        return tx.device.findFirst({
          where: {
            id: deviceId,
            restaurantId: matchedUser.restaurantId,
            status: 'ACTIVE'
          },
          select: { id: true, type: true, status: true, branchId: true, deviceTokenHash: true }
        });
      });

      // security-audit MED-13: the old `else { isDeviceActive = true }` branch trusted
      // `deviceId` alone whenever `deviceToken` was omitted (or the device row somehow
      // had no stored hash) — a caller who merely knew an EXISTING device's id (device
      // ids are not secret; they're visible in Super Admin's fleet list and API
      // responses) could bind a session to that device's identity (the `did` JWT claim,
      // trusted by audit trails and by `assertSessionStillAllowed`/`DeviceAuthGuard`
      // downstream) without ever proving possession of its actual bearer token. A
      // session may only claim an existing device's identity by presenting a token that
      // hashes to that device's stored hash — no token, or a device row with no hash
      // yet, both fall through to the ACTIVATION_REQUIRED path below instead.
      if (activeDevice && deviceToken && activeDevice.deviceTokenHash && hashOpaqueToken(deviceToken) === activeDevice.deviceTokenHash) {
        isDeviceActive = true;
      }
    }

    // If a device type or deviceId was passed (e.g. from POS, pos-admin, captain, kds):
    if (isDeviceActive && activeDevice && deviceType && activeDevice.type !== deviceType) throw new ForbiddenException('Device belongs to a different application');
    if (isAdminConsoleDevice && !matchedUser.mustChangePassword) {
      const browserLogin = await this.loginActivatedAdmin(matchedUser, isDeviceActive ? activeDevice : null, opts.appVersion, opts.publicKeyJwk);
      if (browserLogin) return browserLogin;
    }
    const isDeviceFlow = Boolean(deviceType || deviceId);
    if (matchedUser.mustChangePassword && !isDeviceFlow) throw new ForbiddenException('Complete your first activation and choose a new password before accessing your restaurant.');

    // Case 1: Device is registered and active -> LOGIN_SUCCESS
    if (isDeviceActive && activeDevice && !matchedUser.mustChangePassword) {
      if (deviceType && activeDevice.type !== deviceType) throw new ForbiddenException('Device belongs to a different application');
      if (matchedUser.role !== 'OWNER' && matchedUser.branchId && activeDevice.branchId !== matchedUser.branchId) throw new ForbiddenException('Sign in on a device assigned to your branch');
      const accessToken = this.signAccessToken(matchedUser, activeDevice.id);
      const { token: refreshToken, expiresAt } = await this.issueRefreshToken(matchedUser.id, matchedUser.restaurantId, activeDevice.id);

      await this.prisma.runAsTenant(matchedUser.restaurantId, (tx) =>
        tx.device.update({
          where: { id: activeDevice.id },
          data: { lastSeenAt: new Date(), ...(appVersion ? { appVersion } : {}) }
        })
      );

      await this.audit.log({
        actorType: 'TENANT',
        actorId: matchedUser.id,
        restaurantId: matchedUser.restaurantId,
        action: 'TENANT_LOGIN',
        category: 'AUTH',
        details: { email: matchedUser.email, deviceId: activeDevice.id }
      });

      if (isAdminConsoleDevice || opts.adminOnly) void this.email.notifySignIn(matchedUser.email, 'Restaurant Admin');
      return {
        status: 'LOGIN_SUCCESS',
        requiresActivation: false,
        accessToken,
        refreshToken,
        refreshTokenExpiresAt: expiresAt,
        user: publicUser(matchedUser),
        restaurant: restaurantProfile(matchedUser.restaurant),
        deviceId: activeDevice.id
      };
    }

    // Case 2: First-time login on this terminal device -> ACTIVATION_REQUIRED
    if (isDeviceFlow) {
      const activationPayload = {
        sub: matchedUser.id,
        restaurantId: matchedUser.restaurantId,
        email: matchedUser.email,
        type: 'DEVICE_ACTIVATION',
        deviceType,
        credentialVersion: hashOpaqueToken(matchedUser.passwordHash || ''),
        ...(opts.requestedProduct ? { requestedProduct: opts.requestedProduct } : {})
      };
      const activationSessionToken = this.jwt.sign(activationPayload, {
        secret: this.config.get<string>('JWT_ACCESS_SECRET'),
        expiresIn: '15m'
      });

      return {
        status: 'ACTIVATION_REQUIRED',
        requiresActivation: true,
        activationSessionToken,
        restaurant: restaurantProfile(matchedUser.restaurant),
        user: {
          id: matchedUser.id,
          email: matchedUser.email,
          fullName: matchedUser.fullName
        },
        message: 'First-time device activation required. Please enter the activation key from your Super Admin Welcome Kit.'
      };
    }

    // Case 3: Direct API / non-terminal login
    const accessToken = this.signAccessToken(matchedUser);
    const { token: refreshToken, expiresAt } = await this.issueRefreshToken(matchedUser.id, matchedUser.restaurantId);

    await this.audit.log({
      actorType: 'TENANT',
      actorId: matchedUser.id,
      restaurantId: matchedUser.restaurantId,
      action: 'TENANT_LOGIN',
      category: 'AUTH',
      details: { email: matchedUser.email, isDirectApi: true }
    });

    if (['OWNER', 'MANAGER', 'ACCOUNTANT'].includes(matchedUser.role)) void this.email.notifySignIn(matchedUser.email, 'Restaurant Admin');
    return {
      status: 'LOGIN_SUCCESS',
      requiresActivation: false,
      accessToken,
      refreshToken,
      refreshTokenExpiresAt: expiresAt,
      user: publicUser(matchedUser),
      restaurant: restaurantProfile(matchedUser.restaurant)
    };
  }

  private async loginActivatedAdmin(user: User & { restaurant: RestaurantAuthCheck }, connectedDevice: { id: string; branchId: string | null } | null, appVersion?: string, publicKeyJwk?: Record<string, unknown>): Promise<TenantLoginSuccess | null> {
    const result = await this.prisma.runAsTenant<TenantLoginSuccess | null>(user.restaurantId, async tx => {
      const restaurant = await tx.restaurant.findUnique({ where: { id: user.restaurantId }, select: { adminActivatedAt: true, adminActivationKeyId: true } });
      if (!restaurant?.adminActivatedAt) return null;
      if (restaurant.adminActivationKeyId) {
        const grant = await tx.activationKey.findUnique({ where: { id: restaurant.adminActivationKeyId }, select: { status: true } });
        if (!grant || grant.status === 'REVOKED') return null;
      }
      const branchId = connectedDevice?.branchId ?? user.branchId ?? await onlyActiveBranchId(tx, user.restaurantId);
      if (user.role !== 'OWNER' && user.branchId && branchId !== user.branchId) throw new ForbiddenException('Sign in on your assigned branch');
      if (branchId && !await tx.branch.findFirst({ where: { id: branchId, restaurantId: user.restaurantId, status: 'ACTIVE' }, select: { id: true } })) throw new ForbiddenException('This branch is not active');
      let enabled = false;
      for (const app of ['POS_ADMIN','KIOSK_ADMIN','QR_ORDERING'] as AppCode[]) if (await this.appEntitlements.isAppEnabled(tx, user.restaurantId, app, branchId)) { enabled=true;break; }
      if (!enabled) throw new ForbiddenException('Your subscription does not enable Restaurant Admin');
      const deviceToken = connectedDevice ? undefined : generateOpaqueToken();
      const device = connectedDevice
        ? await tx.device.update({ where: { id: connectedDevice.id }, data: { adminSessionRequired: true, lastSeenAt: new Date(), ...(appVersion ? { appVersion } : {}) } })
        : await tx.device.create({ data: { restaurantId: user.restaurantId, branchId, type: 'POS_ADMIN', status: 'ACTIVE', name: 'Personal Restaurant Admin browser', activatedAt: new Date(), lastSeenAt: new Date(), adminSessionRequired: true, deviceTokenHash: hashOpaqueToken(deviceToken!), publicKey: publicKeyJwk ? JSON.stringify(publicKeyJwk) : null, appVersion } });
      const startedAt = new Date();
      const { token, expiresAt } = await this.issueRefreshToken(user.id, user.restaurantId, device.id, tx, startedAt, true);
      const accessToken = this.signAccessToken(user, device.id, startedAt);
      await this.audit.log({ actorType: 'TENANT', actorId: user.id, restaurantId: user.restaurantId, action: 'TENANT_LOGIN', category: 'AUTH', details: { adminBrowser: true, deviceId: device.id } }, tx);
      return { status: 'LOGIN_SUCCESS', requiresActivation: false, accessToken, refreshToken: token, refreshTokenExpiresAt: expiresAt, user: publicUser(user), restaurant: restaurantProfile(user.restaurant), deviceId: device.id, ...(deviceToken ? { deviceToken } : {}), branchId };
    });
    if (result) void this.email.notifySignIn(user.email, 'Restaurant Admin');
    return result;
  }

  /**
   * Owner-only restaurant-code login (spec section 5/33): no email, just the restaurant's
   * customer-facing ID + the owner's password. Delegates to the exact same
   * authenticateAndRespond core as email-login — lockout, device-activation branching and
   * audit logging are all identical, applied to a one-candidate list instead of an
   * email-matched one.
   */
  async loginOwner(dto: LoginOwnerDto): Promise<TenantAuthResponse> {
    const email = dto.restaurantCode?.includes('@') ? dto.restaurantCode.trim().toLowerCase() : undefined;
    const restaurantId = dto.restaurantId ?? (email ? undefined : (await this.restaurants.resolveByCode(dto.restaurantCode!)).restaurantId);

    const candidates = await this.prisma.runAsPlatform((tx) =>
      tx.user.findMany({
        where: { ...(restaurantId ? { restaurantId } : {}), ...(email ? { email } : {}), role: 'OWNER', status: { not: TenantUserStatus.DISABLED } },
        include: {
          restaurant: {
            select: { id: true, name: true, status: true, deletedAt: true, legalName: true, gstin: true, fssaiNumber: true, address: true, city: true, state: true }
          }
        }
      })
    );

    return this.authenticateAndRespond(candidates, dto.password, {
      deviceId: dto.deviceId,
      deviceToken: dto.deviceToken,
      deviceType: dto.deviceType,
      appVersion: dto.appVersion, requestedProduct: dto.requestedProduct,
      requireUniqueMatch: Boolean(email && !restaurantId),
      publicKeyJwk: dto.publicKeyJwk
    });
  }

  /**
   * Completes device onboarding when an activation key is entered.
   * Atomically validates the key, binds the device, and mints access credentials.
   */
  async activateDevice(dto: ActivateDeviceDto): Promise<(TenantLoginSuccess & { deviceToken: string }) | FirstPasswordRequired> {
    let decoded: { sub: string; restaurantId: string; email?: string; type: string; requestedProduct?: string; credentialVersion?: string; activationKeyId?: string; deviceType?: string };
    try {
      decoded = this.jwt.verify(dto.activationSessionToken, {
        secret: this.config.get<string>('JWT_ACCESS_SECRET')
      });
    } catch {
      throw new UnauthorizedException('Activation session has expired or is invalid. Please sign in again.');
    }

    if (decoded.type !== 'DEVICE_ACTIVATION') {
      throw new UnauthorizedException('Invalid activation session');
    }

    return this.prisma.runAsPlatform(async (tx) => {
      const code = dto.activationKey.trim().toUpperCase();
      const key = await tx.activationKey.findUnique({
        where: { code },
        include: { restaurant: true }
      });

      if (!key) {
        throw new NotFoundException('Invalid activation key. Please verify the code.');
      }
      if (key.restaurantId !== decoded.restaurantId) {
        throw new NotFoundException('Invalid activation key. Please verify the code.');
      }
      const verifiedUser = await tx.user.findFirst({ where: { id: decoded.sub, restaurantId: decoded.restaurantId, status: 'ACTIVE' } });
      if (!verifiedUser || (decoded.credentialVersion && decoded.credentialVersion !== hashOpaqueToken(verifiedUser.passwordHash || '')) || (decoded.activationKeyId && decoded.activationKeyId !== key.id) || (decoded.deviceType && decoded.deviceType !== dto.deviceType)) throw new UnauthorizedException('Your sign-in changed. Sign in with your current password again.');
      if (key.status === 'REVOKED') {
        throw new GoneException('This activation key has been revoked by Super Admin.');
      }
      if (key.status === 'REDEEMED') {
        throw new ConflictException('This activation key has already been redeemed.');
      }
      if (key.status === 'EXPIRED' || (!key.neverExpires && key.expiresAt < new Date())) {
        throw new GoneException('This activation key has expired. Request a new key in Super Admin.');
      }

      if (decoded.requestedProduct === 'QR_ORDERING') {
        if (dto.deviceType !== 'POS_ADMIN' || !['POS_ADMIN','ANY'].includes(key.allowedDeviceType)) throw new BadRequestException('Use a management activation key issued for QR Admin');
        const actor = await tx.user.findFirst({where:{id:decoded.sub,restaurantId:decoded.restaurantId,status:'ACTIVE',role:{in:['OWNER','MANAGER']}}});
        if (!actor || (actor.role === 'MANAGER' && (!actor.branchId || key.branchId !== actor.branchId))) throw new ForbiddenException('This account cannot activate this management device');
        await this.appEntitlements.assertAppEnabled(tx,key.restaurantId,'QR_ORDERING');
      }

      // Check device compatibility (for POS_ADMIN management console, any valid key for this restaurant is accepted)
      const isCompatible =
        (dto.deviceType === 'POS_ADMIN' && key.allowedDeviceType === 'KIOSK_ADMIN') ||
        (key.allowedDeviceType === 'ANY' && dto.deviceType !== 'POS_ADMIN') ||
        key.allowedDeviceType === (dto.deviceType as any);

      if (!isCompatible) {
        throw new BadRequestException(
          `This activation key is designated for ${key.allowedDeviceType} terminals, not ${dto.deviceType}.`
        );
      }

      // security-audit MED-02: this path claims the key with a plain `findUnique` +
      // later `update`, same as activation-keys.service.ts's `redeem` had — a race
      // window where two concurrent calls both see `status === 'ACTIVE'` and both
      // create a device from the same key. Claimed atomically here, before any device
      // is created, mirroring the fix there (see its comment for why `updateMany` with
      // a `status` guard is safe under Postgres's READ COMMITTED).
      const setup = await this.firstLogin.beforeActivation(tx, key.restaurantId, key.id, dto.deviceType, dto.activationSessionToken);
      if (setup) return setup;
      const claimed = await tx.activationKey.updateMany({
        where: { id: key.id, status: 'ACTIVE' },
        data: { status: 'REDEEMED', redeemedAt: new Date() }
      });
      if (claimed.count === 0) {
        throw new ConflictException('This activation key has already been redeemed.');
      }

      // Same real gate as activation-keys.service.ts's generate()/redeem() —
      // this is a separate device-provisioning path (the tenant-auth
      // login -> ACTIVATION_REQUIRED -> activate-device flow used by the
      // Restaurant Admin / Kiosk Admin device-connect screens) and it was
      // the one place a device could be created without ever checking the
      // restaurant's application entitlements at all, POS_ADMIN's
      // compatibility bypass above notwithstanding — compatibility with a
      // specific key's allowedDeviceType and entitlement to the app itself
      // are two different questions.
      //
      // Kiosk Admin was merged into this same console (pos-admin), which always sends
      // deviceType POS_ADMIN — but a restaurant holding only the KIOSK-family subscription
      // (no Restaurant-family plan at all) was then hard-rejected here with "POS_ADMIN is
      // not enabled", unable to open the one console it needs to manage its Kiosk Terminals
      // or Receipt settings (found via live Playwright verification). A POS_ADMIN console
      // request is now allowed through on EITHER entitlement; the device itself is still
      // recorded as type POS_ADMIN either way (one console, one device record).
      const branchId = key.branchId ?? (await onlyActiveBranchId(tx, key.restaurantId));
      const appCodeForEntitlementCheck = dto.deviceType as AppCode;
      if (appCodeForEntitlementCheck === 'POS_ADMIN') {
        const [posAdminEnabled, kioskAdminEnabled] = await Promise.all([
          this.appEntitlements.isAppEnabled(tx, key.restaurantId, 'POS_ADMIN', branchId),
          this.appEntitlements.isAppEnabled(tx, key.restaurantId, 'KIOSK_ADMIN', branchId)
        ]);
        const qrEnabled = await this.appEntitlements.isAppEnabled(tx,key.restaurantId,'QR_ORDERING',branchId);
        if (!posAdminEnabled && !kioskAdminEnabled && !qrEnabled) {
          throw new ForbiddenException(
            "No owner management module is enabled. Enable Restaurant Admin, Kiosk Admin or QR Ordering before provisioning a management device."
          );
        }
        // Quota is counted against whichever app actually grants access (POS_ADMIN takes
        // priority when a restaurant holds both, matching ApplicationEntitlementsService's
        // own "normally exactly one granting row" assumption elsewhere).
        await this.appEntitlements.assertDeviceQuotaAvailable(tx, key.restaurantId, posAdminEnabled ? 'POS_ADMIN' : kioskAdminEnabled ? 'KIOSK_ADMIN' : 'QR_ORDERING', branchId);
      } else {
        await this.appEntitlements.assertAppEnabled(tx, key.restaurantId, appCodeForEntitlementCheck, branchId);

        // security-audit MED-02 (F-013) / Phase 2: per-app quota, not one global cap shared
        // across every device type and every subscription the restaurant holds (see
        // ApplicationEntitlementsService.assertDeviceQuotaAvailable's doc comment).
        await this.appEntitlements.assertDeviceQuotaAvailable(tx, key.restaurantId, appCodeForEntitlementCheck, branchId);
      }

      const deviceToken = generateOpaqueToken();

      // Create or activate the device record
      // The terminal belongs to the branch its key was issued for, and carries the name the key was given
      // (BUG-155): this path used to leave both empty, so Restaurant Admin, Captain and Kiosk Admin showed as
      // "Unnamed terminal" with "No branch assigned", and a deactivated branch could never lock them.

      const device = await tx.device.create({
        data: {
          restaurantId: key.restaurantId,
          type: dto.deviceType,
          appVersion: dto.appVersion,
          branchId,
          name: key.label ?? dto.deviceName ?? null,
          status: 'ACTIVE',
          activatedAt: new Date(),
          lastSeenAt: new Date(),
          deviceTokenHash: hashOpaqueToken(deviceToken),
          // Device-bound key: the private half never leaves the terminal, so a copied bearer token alone cannot
          // pass DeviceSignatureGuard on payment routes once this is set.
          publicKey: dto.publicKeyJwk ? JSON.stringify(dto.publicKeyJwk) : null
        }
      });

      // status/redeemedAt were already set atomically by the claim above; only the
      // device id (unknown until now) is filled in here.
      await tx.activationKey.update({
        where: { id: key.id },
        data: { redeemedByDeviceId: device.id }
      });

      const user = await tx.user.findUnique({
        where: { id: decoded.sub }
      });
      if (!user) throw new NotFoundException('User account not found');

      const startedAt = new Date();
      const adminSession = dto.deviceType === 'POS_ADMIN';
      if (adminSession) {
        await tx.restaurant.update({ where: { id: user.restaurantId }, data: { adminActivatedAt: startedAt, adminActivationKeyId: key.id } });
        await tx.device.update({ where: { id: device.id }, data: { adminSessionRequired: true } });
      }
      const accessToken = this.signAccessToken(user, device.id, adminSession ? startedAt : undefined);
      const token = randomBytes(48).toString('base64url');
      const ttlDays = Number(this.config.get<string>('JWT_REFRESH_TTL_DAYS') ?? 30);
      const expiresAt = new Date(Date.now() + (adminSession ? ADMIN_IDLE_MS : ttlDays * 24 * 60 * 60 * 1000));

      await tx.tenantRefreshToken.create({
        data: {
          userId: user.id,
          restaurantId: user.restaurantId,
          tokenHash: hashRefreshToken(token),
          expiresAt,
          deviceId: device.id,
          adminSession,
          sessionStartedAt: startedAt
        }
      });

      await this.audit.log(
        {
          actorType: 'TENANT',
          actorId: user.id,
          restaurantId: user.restaurantId,
          action: 'DEVICE_ACTIVATED',
          category: 'ACTIVATION',
          details: {
            deviceId: device.id,
            deviceType: device.type,
            activationKeyId: key.id,
            email: user.email
          }
        },
        tx
      );

      return {
        status: 'LOGIN_SUCCESS',
        requiresActivation: false,
        accessToken,
        refreshToken: token,
        refreshTokenExpiresAt: expiresAt,
        user: publicUser(user),
        restaurant: restaurantProfile(key.restaurant),
        // A shared physical device can open a distinct product experience after activation.
        // This is a preference hint only; every request still checks active entitlements.
        activatedProduct: key.allowedDeviceType === 'KIOSK_ADMIN' ? 'KIOSK_ADMIN'
          : key.allowedDeviceType === 'POS_ADMIN' ? 'POS_ADMIN' : null,
        deviceId: device.id,
        branchId: device.branchId,
        deviceToken
      };
    });
  }

  /** See common/security/session-state.ts - shared with the request guard. */
  async assertSessionStillAllowed(restaurantId: string, deviceId?: string): Promise<void> {
    return assertSessionStillAllowed(this.prisma, restaurantId, deviceId);
  }

  /** Rotates the refresh token — the old one is consumed even if reused later (replay is rejected). */
  async refresh(refreshToken: string, userActive = false, requireAdminSession = false): Promise<TenantLoginResult> {
    const tokenHash = hashRefreshToken(refreshToken);

    // The restaurantId isn't known yet at this point, so this one lookup runs
    // as platform context (read-only, immediately re-scoped to the token's own
    // restaurantId for every subsequent operation in this method).
    const existing = await this.prisma.runAsPlatform((tx) =>
      tx.tenantRefreshToken.findUnique({ where: { tokenHash }, include: { user: true } })
    );

    if (requireAdminSession && existing && !existing.adminSession) throw new UnauthorizedException('Sign in to Restaurant Admin again.');
    if (existing && existing.revokedAt && existing.expiresAt >= new Date()) {
      // A token that was already used is being presented again: either a replay or a stolen copy. End every session of this user.
      await this.prisma.runAsTenant(existing.user.restaurantId, (tx) =>
        tx.tenantRefreshToken.updateMany({ where: { userId: existing.userId, revokedAt: null }, data: { revokedAt: new Date() } })
      );
      await this.audit.log({ actorType: 'TENANT', actorId: existing.userId, restaurantId: existing.user.restaurantId, action: 'TENANT_REFRESH_TOKEN_REUSE', category: 'AUTH' });
      throw new UnauthorizedException('Invalid refresh token');
    }
    if (!existing || existing.revokedAt || existing.expiresAt <= new Date()) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    const user = existing.user;

    if (user.status !== TenantUserStatus.ACTIVE || user.mustChangePassword) throw new UnauthorizedException('Account disabled or first-time setup required');
    // Do not consume a usable token if validation or replacement issuance fails.
    await this.assertSessionStillAllowed(user.restaurantId, existing.deviceId ?? undefined);

    // POS audit follow-up #5: this SESSION (tracked by sessionStartedAt, carried forward across
    // every rotation below) has a hard age cap, independent of how many times it has refreshed.
    // Ends every session of this user on this device the same way reuse-detection above does --
    // continuing to use it past the cap is itself the thing being refused, not just this one token.
    if (!existing.adminSession && Date.now() - existing.sessionStartedAt.getTime() > this.maxSessionAgeMs()) {
      await this.prisma.runAsTenant(user.restaurantId, (tx) =>
        tx.tenantRefreshToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } })
      );
      await this.audit.log({ actorType: 'TENANT', actorId: user.id, restaurantId: user.restaurantId, action: 'TENANT_SESSION_MAX_AGE_EXCEEDED', category: 'AUTH' });
      throw new UnauthorizedException('Session expired. Please sign in again.');
    }

    return this.prisma.runAsTenant(user.restaurantId, async (tx) => {
      const claimed = await tx.tenantRefreshToken.updateMany({ where: { id: existing.id, revokedAt: null }, data: { revokedAt: new Date() } });
      if (claimed.count === 0) throw new UnauthorizedException('Invalid refresh token');
      const accessToken = this.signAccessToken(user, existing.deviceId ?? undefined, existing.adminSession ? existing.sessionStartedAt : undefined);
      const { token: newRefreshToken, expiresAt } = await this.issueRefreshToken(user.id, user.restaurantId, existing.deviceId ?? undefined, tx, existing.sessionStartedAt, existing.adminSession, existing.adminSession && !userActive ? existing.expiresAt : undefined);
      return { accessToken, refreshToken: newRefreshToken, refreshTokenExpiresAt: expiresAt, user: publicUser(user) };
    });
  }

  async logout(refreshToken: string, restaurantId: string, actorId?: string): Promise<void> {
    const tokenHash = hashRefreshToken(refreshToken);
    await this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.tenantRefreshToken.updateMany({ where: { tokenHash, revokedAt: null }, data: { revokedAt: new Date() } })
    );

    await this.audit.log({ actorType: 'TENANT', actorId, restaurantId, action: 'TENANT_LOGOUT', category: 'AUTH' });
  }

  /**
   * The restaurant's active-subscription plan entitlements + limits — the one real
   * entitlement-check endpoint (see docs/architecture/super-admin-architecture.md §I.4).
   * Returns entitlements: null (not an error) when there's no ACTIVE/TRIAL subscription;
   * callers should treat that as "nothing entitled" rather than crash.
   *
   * Phase 2: a restaurant may hold more than one active subscription at once (one per
   * product family). Every top-level field here describes the RESTAURANT-family subscription
   * specifically (or, absent one, whichever is most recent) — unchanged in shape and value
   * from before this phase, so a restaurant with only ever one subscription sees
   * byte-identical output. `subscriptions` and `effectiveEntitlements` are new and additive,
   * for callers that need the full multi-subscription picture.
   */
  /** Every AppCode this restaurant has enabled right now — see ApplicationEntitlementsService.listEnabledAppCodesForTenant. */
  async getMyApplications(restaurantId: string): Promise<{ enabledApps: AppCode[] }> {
    const enabledApps = await this.prisma.runAsTenant(restaurantId, (tx) =>
      this.appEntitlements.listEnabledAppCodesForTenant(tx, restaurantId)
    );
    return { enabledApps };
  }

  async getEntitlements(restaurantId: string) {
    return this.prisma.runAsTenant(restaurantId, async (tx) => {
      const subscriptions = await tx.subscription.findMany({
        where: {
          restaurantId,
          status: { in: ['ACTIVE', 'TRIAL'] },
          expiresAt: { gt: new Date() }
        },
        include: { plan: true },
        orderBy: { createdAt: 'desc' }
      });

      if (subscriptions.length === 0) {
        return {
          subscriptionStatus: null, expiresAt: null, planName: null, planTier: null, entitlements: null, limits: null,
          subscriptions: [], effectiveEntitlements: {}
        };
      }

      const primary = subscriptions.find((s) => s.plan.productFamily === 'RESTAURANT') ?? subscriptions[0];

      const effectiveEntitlements: Record<string, boolean> = {};
      for (const sub of subscriptions) {
        const flags = (sub.plan.entitlements as Record<string, boolean>) ?? {};
        for (const [key, value] of Object.entries(flags)) {
          effectiveEntitlements[key] = effectiveEntitlements[key] || value;
        }
      }

      return {
        subscriptionStatus: primary.status,
        // When the current subscription ends (BUG-158: a console showed a made-up "valid until" date).
        expiresAt: primary.expiresAt,
        planName: primary.plan.name,
        planTier: primary.plan.tier,
        entitlements: primary.plan.entitlements,
        limits: {
          maxBranches: primary.plan.maxBranches,
          maxDevices: primary.plan.maxDevices,
          maxUsers: primary.plan.maxUsers
        },
        subscriptions: subscriptions.map((s) => ({
          subscriptionId: s.id,
          productFamily: s.plan.productFamily,
          planName: s.plan.name,
          planTier: s.plan.tier,
          status: s.status,
          expiresAt: s.expiresAt,
          entitlements: s.plan.entitlements,
          limits: { maxBranches: s.plan.maxBranches, maxDevices: s.plan.maxDevices, maxUsers: s.plan.maxUsers }
        })),
        effectiveEntitlements
      };
    });
  }

  private static readonly USER_LIST_SELECT = {
    id: true,
    restaurantId: true,
    email: true,
    fullName: true,
    role: true,
    status: true,
    phone: true,
    invitedAt: true,
    activatedAt: true,
    createdAt: true
  } as const;

  /** Every login this restaurant has — the owner Super Admin created plus any
   * staff/device logins the owner has since generated (see createStaffUser). */
  async listUsers(restaurantId: string) {
    return this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.user.findMany({
        where: { restaurantId },
        orderBy: { createdAt: 'asc' },
        select: TenantAuthService.USER_LIST_SELECT
      })
    );
  }

  /**
   * OWNER-only self-service login creation for other apps/devices (Captain,
   * etc.) — deliberately sets the password immediately rather than routing
   * through the invitation-token dance in setInitialPassword above: the owner
   * is choosing the credential and handing it to a device/staff member
   * directly, the same "set now" shape Super Admin's onboarding already uses.
   */
  async createStaffUser(actor: User, dto: CreateTenantStaffUserDto) {
    if (actor.role !== 'OWNER') {
      throw new ForbiddenException('Only the restaurant owner can create additional logins');
    }

    return this.prisma.runAsTenant(actor.restaurantId, async (tx) => {
      const [userCount, activeSub] = await Promise.all([
        tx.user.count({ where: { restaurantId: actor.restaurantId } }),
        tx.subscription.findFirst({
          where: { restaurantId: actor.restaurantId, status: { in: ['TRIAL', 'ACTIVE'] } },
          include: { plan: true },
          orderBy: { createdAt: 'desc' }
        })
      ]);

      if (activeSub && userCount >= activeSub.plan.maxUsers) {
        throw new ConflictException(`User limit reached: ${activeSub.plan.name} allows up to ${activeSub.plan.maxUsers} login(s)`);
      }

      const existing = await tx.user.findFirst({ where: { restaurantId: actor.restaurantId, email: dto.email } });
      if (existing) {
        throw new ConflictException('A login with this email already exists for this restaurant');
      }

      const created = await tx.user.create({
        data: {
          restaurantId: actor.restaurantId,
          email: dto.email,
          fullName: dto.fullName,
          phone: dto.phone,
          role: dto.role,
          status: TenantUserStatus.ACTIVE,
          passwordHash: await bcrypt.hash(dto.password, BCRYPT_COST),
          activatedAt: new Date()
        },
        select: TenantAuthService.USER_LIST_SELECT
      });

      await this.audit.log(
        {
          actorType: 'TENANT',
          actorId: actor.id,
          restaurantId: actor.restaurantId,
          action: 'TENANT_STAFF_USER_CREATED',
          category: 'AUTH',
          details: { userId: created.id, email: created.email, role: created.role }
        },
        tx
      );

      return created;
    });
  }

  /** OWNER-only — disable or re-enable a login this restaurant issued. Cannot target the owner's own account. */
  async setUserStatus(actor: User, userId: string, status: 'ACTIVE' | 'DISABLED') {
    if (actor.role !== 'OWNER') {
      throw new ForbiddenException('Only the restaurant owner can manage other logins');
    }
    if (userId === actor.id) {
      throw new BadRequestException('Cannot change the status of your own account here');
    }

    return this.prisma.runAsTenant(actor.restaurantId, async (tx) => {
      const target = await tx.user.findFirst({ where: { id: userId, restaurantId: actor.restaurantId } });
      if (!target) throw new NotFoundException('Login not found');

      const updated = await tx.user.update({
        where: { id: userId },
        data: { status },
        select: TenantAuthService.USER_LIST_SELECT
      });

      if (status === 'DISABLED') {
        await tx.tenantRefreshToken.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: new Date() }
        });
      }

      await this.audit.log(
        {
          actorType: 'TENANT',
          actorId: actor.id,
          restaurantId: actor.restaurantId,
          action: status === 'DISABLED' ? 'TENANT_STAFF_USER_DISABLED' : 'TENANT_STAFF_USER_REENABLED',
          category: 'AUTH',
          details: { userId }
        },
        tx
      );

      return updated;
    });
  }

  async changePassword(user: User, currentPassword: string, newPassword: string): Promise<void> {
    if (!user.passwordHash) {
      throw new BadRequestException('No password set yet — use the initial activation step first');
    }
    const currentOk = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!currentOk) {
      throw new BadRequestException('Current password is incorrect');
    }

    await this.prisma.runAsTenant(user.restaurantId, async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { passwordHash: await bcrypt.hash(newPassword, BCRYPT_COST) }
      });

      // A password change should not leave old refresh tokens still valid.
      await tx.tenantRefreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() }
      });

      await this.audit.log(
        {
          actorType: 'TENANT',
          actorId: user.id,
          restaurantId: user.restaurantId,
          action: 'TENANT_PASSWORD_CHANGED',
          category: 'AUTH'
        },
        tx
      );
    });
  }

  /** How long a reset code works, how many wrong guesses it survives, and the wait before another can be requested. */
  private static readonly RESET_CODE_MINUTES = 15;
  private static readonly RESET_MAX_ATTEMPTS = 5;
  private static readonly RESET_RESEND_SECONDS = 60;

  /**
   * B2-030: per-account login lockout. Independent of the global per-IP throttle (which stays
   * as a separate defense against request-flooding, not credential guessing) — a wrong password
   * increments this account's own counter, and 10 in a row locks it for 15 minutes, no matter
   * which IP(s) the attempts came from. This is what actually stops a guesser; the IP throttle
   * alone let 25+ wrong passwords through in a row and, worse, could lock the real owner out
   * once an attacker's flood tripped it.
   */
  private static readonly LOGIN_MAX_ATTEMPTS = 10;
  private static readonly LOGIN_LOCKOUT_MINUTES = 15;

  /**
   * POS audit follow-up #5: a refresh token's own expiresAt (JWT_REFRESH_TTL_DAYS, 30 by
   * default) is a SLIDING window -- refresh() rotates to a brand-new token with a fresh
   * expiresAt every time, so continuous use alone never actually ends the session (a terminal
   * left signed in and quietly refreshed every few minutes stays "valid for 30 more days"
   * forever). sessionStartedAt is carried forward unchanged across every rotation instead of
   * being reset, so this is a genuine hard cap on the session's total age, independent of how
   * often it refreshes. Matches StaffSession's own 12h counter-PIN session TTL by default.
   */
  private maxSessionAgeMs(): number {
    const hours = Number(this.config.get<string>('JWT_MAX_SESSION_AGE_HOURS') ?? 12);
    return (Number.isFinite(hours) && hours > 0 ? hours : 12) * 60 * 60 * 1000;
  }

  /**
   * "Forgot password" step 1 (BUG-142). Emails a 6-digit one-time code to an active user. It always answers the
   * same way, whether or not the address belongs to a user, so it cannot be used to find out who has an account.
   * Only a hash of the code is stored; a live challenge has a 60-second resend wait.
   * Expired/exhausted challenges, completed resets and failed sends do not block recovery.
   */
  async requestPasswordReset(restaurantId: string, email: string): Promise<{ retryAfterSeconds: number; expiresInSeconds: number }> {
    const found = await this.prisma.runAsTenant(restaurantId, async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "restaurantId" = ${restaurantId} AND "email" = ${email} FOR UPDATE`;
      const user = await tx.user.findFirst({ where: { restaurantId, email } });
      if (!user || user.status !== TenantUserStatus.ACTIVE || !user.passwordHash) return null;
      const now = new Date();
      const elapsed = user.passwordResetSentAt ? now.getTime() - user.passwordResetSentAt.getTime() : Infinity;
      if (user.passwordResetHash && user.passwordResetExpiresAt && user.passwordResetExpiresAt > now &&
          user.passwordResetAttempts < TenantAuthService.RESET_MAX_ATTEMPTS && elapsed < TenantAuthService.RESET_RESEND_SECONDS * 1000) {
        return {
          cooldown: true as const,
          retryAfterSeconds: Math.ceil((TenantAuthService.RESET_RESEND_SECONDS * 1000 - elapsed) / 1000),
          expiresInSeconds: Math.ceil((user.passwordResetExpiresAt.getTime() - now.getTime()) / 1000)
        };
      }

      const otp = String(randomInt(0, 1_000_000)).padStart(6, '0');
      await tx.user.update({
        where: { id: user.id },
        data: {
          // security-audit HIGH-01: HMAC-keyed, not a bare hash — see hashLowEntropySecret's doc comment.
          passwordResetHash: hashLowEntropySecret(otp, this.config.get<string>('JWT_ACCESS_SECRET')!),
          passwordResetExpiresAt: new Date(now.getTime() + TenantAuthService.RESET_CODE_MINUTES * 60_000),
          passwordResetSentAt: now,
          passwordResetAttempts: 0
        }
      });
      await this.audit.log(
        { actorType: 'TENANT', actorId: user.id, restaurantId, action: 'TENANT_PASSWORD_RESET_REQUESTED', category: 'AUTH', details: { email: user.email } },
        tx
      );
      return { cooldown: false as const, user, otp };
    });
    const timing = { retryAfterSeconds: TenantAuthService.RESET_RESEND_SECONDS, expiresInSeconds: TenantAuthService.RESET_CODE_MINUTES * 60 };
    if (!found) return timing;
    if (found.cooldown) return { retryAfterSeconds: found.retryAfterSeconds, expiresInSeconds: found.expiresInSeconds };

    // B2-047: this used to `await` the SMTP round trip inside the request — 5.1s for a real
    // account (mail actually sent) vs 0.01s for one that doesn't exist (nothing to send),
    // a ~400x timing difference that let an attacker enumerate every valid email at a
    // restaurant just by timing requests, despite both paths returning the identical generic
    // message. Firing the send without awaiting it means both paths now return as soon as the
    // (comparably fast) database write finishes, regardless of how slow the mail server is.
    const mail = passwordResetOtpEmail({ fullName: found.user.fullName, otp: found.otp, minutesValid: TenantAuthService.RESET_CODE_MINUTES });
    const addresses = [found.user.email, ...(found.user.recoveryEmail && found.user.recoveryEmailVerifiedAt ? [found.user.recoveryEmail] : [])];
    // Keep response timing independent of SMTP. Failed delivery must release this request's
    // cooldown and code; compare its hash so a late failure cannot erase a newer request.
    void Promise.allSettled(addresses.map((address) => this.email.send(address, mail.subject, mail.html))).then(async (results) => {
      if (results.some(result => result.status === 'fulfilled' && result.value)) return;
      await this.prisma.runAsTenant(restaurantId, async (tx) => {
        await tx.user.updateMany({
          where: { id: found.user.id, passwordResetHash: hashLowEntropySecret(found.otp, this.config.get<string>('JWT_ACCESS_SECRET')!) },
          data: { passwordResetHash: null, passwordResetExpiresAt: null, passwordResetSentAt: null }
        });
        await this.audit.log({
          actorType: 'TENANT', actorId: found.user.id, restaurantId,
          action: 'TENANT_PASSWORD_RESET_DELIVERY_FAILED', category: 'AUTH', details: { retryAllowed: true }
        }, tx);
      });
    }).catch(() => undefined);
    return timing;
  }

  /**
   * "Forgot password" step 2 (BUG-142): the code plus a new password. A wrong, expired or already-used code all
   * get the same answer; after too many wrong guesses the code is dropped and a new one must be requested. A
   * successful reset signs the user out everywhere.
   */
  async resetPassword(restaurantId: string, email: string, otp: string, newPassword: string, resetToken?: string): Promise<void> {
    // The wrong-guess count and the dropped code must be saved even though the request fails, so the checks run in
    // a transaction that returns the outcome, and the refusal is thrown only after it has committed.
    const outcome = await this.prisma.runAsTenant(restaurantId, async (tx): Promise<'ok' | 'invalid'> => {
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "restaurantId" = ${restaurantId} AND "email" = ${email} FOR UPDATE`;
      const user = await tx.user.findFirst({ where: { restaurantId, email } });
      if (!user || user.status !== TenantUserStatus.ACTIVE || !user.passwordResetHash || !user.passwordResetExpiresAt) return 'invalid';
      if (user.passwordResetExpiresAt <= new Date() || user.passwordResetAttempts >= TenantAuthService.RESET_MAX_ATTEMPTS) {
        await tx.user.update({ where: { id: user.id }, data: { passwordResetHash: null, passwordResetExpiresAt: null } });
        return 'invalid';
      }

      const given = Buffer.from(resetToken ? `verified:${hashOpaqueToken(resetToken)}` : hashLowEntropySecret(otp, this.config.get<string>('JWT_ACCESS_SECRET')!));
      const stored = Buffer.from(user.passwordResetHash);
      if (given.length !== stored.length || !timingSafeEqual(given, stored)) {
        await tx.user.update({ where: { id: user.id }, data: { passwordResetAttempts: { increment: 1 } } });
        return 'invalid';
      }

      await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash: await bcrypt.hash(newPassword, BCRYPT_COST),
          passwordResetHash: null,
          passwordResetExpiresAt: null,
          passwordResetAttempts: 0,
          passwordResetSentAt: null,
          failedLoginAttempts: 0,
          lockedUntil: null
        }
      });
      // Whoever knew the old password (or had a stolen session) is signed out.
      await tx.tenantRefreshToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit.log(
        { actorType: 'TENANT', actorId: user.id, restaurantId, action: 'TENANT_PASSWORD_RESET', category: 'AUTH', details: { email: user.email } },
        tx
      );
      return 'ok';
    });
    if (outcome !== 'ok') throw new BadRequestException('That code is not valid or has expired. Ask for a new one.');
  }

  /** Same shape as the password-reset OTP: 15 minutes, 5 attempts, 60s resend cooldown. */
  private static readonly RECOVERY_EMAIL_OTP_MINUTES = 15;
  private static readonly RECOVERY_EMAIL_MAX_ATTEMPTS = 5;
  private static readonly RECOVERY_EMAIL_RESEND_SECONDS = 60;

  /**
   * #16: step 1 of verifying an alternate recovery mailbox. Requires the caller's current
   * session (set from the signed-in owner/manager, not an arbitrary user id) so this can never
   * be used to probe or overwrite someone else's recovery address. Mirrors requestPasswordReset's
   * security shape exactly (hash-only storage, expiry, resend cooldown) rather than inventing a
   * second one.
   */
  async requestRecoveryEmailVerification(actor: User, recoveryEmail: string): Promise<void> {
    const normalized = recoveryEmail.trim().toLowerCase();
    if (normalized === actor.email.trim().toLowerCase()) {
      throw new BadRequestException('Recovery email must be different from your login email.');
    }
    const found = await this.prisma.runAsTenant(actor.restaurantId, async (tx) => {
      const user = await tx.user.findUnique({ where: { id: actor.id } });
      if (!user) return null;
      const now = new Date();
      if (user.recoveryEmailOtpSentAt && now.getTime() - user.recoveryEmailOtpSentAt.getTime() < TenantAuthService.RECOVERY_EMAIL_RESEND_SECONDS * 1000) {
        throw new BadRequestException('A code was already sent recently. Wait a moment before asking for another.');
      }
      const otp = String(randomInt(0, 1_000_000)).padStart(6, '0');
      await tx.user.update({
        where: { id: user.id },
        data: {
          // Not yet verified: stored alongside the pending address until confirmed, same as passwordResetHash.
          recoveryEmailOtpHash: hashLowEntropySecret(otp, this.config.get<string>('JWT_ACCESS_SECRET')!),
          recoveryEmailOtpExpiresAt: new Date(now.getTime() + TenantAuthService.RECOVERY_EMAIL_OTP_MINUTES * 60_000),
          recoveryEmailOtpSentAt: now,
          recoveryEmailOtpAttempts: 0,
          recoveryEmail: normalized
        }
      });
      await this.audit.log(
        { actorType: 'TENANT', actorId: user.id, restaurantId: actor.restaurantId, action: 'TENANT_RECOVERY_EMAIL_REQUESTED', category: 'AUTH', details: { recoveryEmail: normalized } },
        tx
      );
      return { user, otp };
    });
    if (!found) return;
    const mail = recoveryEmailOtpEmail({ fullName: found.user.fullName, otp: found.otp, minutesValid: TenantAuthService.RECOVERY_EMAIL_OTP_MINUTES });
    void this.email.send(normalized, mail.subject, mail.html).catch(() => {});
  }

  /** #16: step 2 — the code emailed to the pending recovery address confirms the owner actually controls it. */
  async confirmRecoveryEmail(actor: User, otp: string): Promise<void> {
    const outcome = await this.prisma.runAsTenant(actor.restaurantId, async (tx): Promise<'ok' | 'invalid'> => {
      const user = await tx.user.findUnique({ where: { id: actor.id } });
      if (!user || !user.recoveryEmailOtpHash || !user.recoveryEmailOtpExpiresAt || !user.recoveryEmail) return 'invalid';
      if (user.recoveryEmailOtpExpiresAt < new Date() || user.recoveryEmailOtpAttempts >= TenantAuthService.RECOVERY_EMAIL_MAX_ATTEMPTS) {
        await tx.user.update({ where: { id: user.id }, data: { recoveryEmailOtpHash: null, recoveryEmailOtpExpiresAt: null, recoveryEmail: null } });
        return 'invalid';
      }
      const given = Buffer.from(hashLowEntropySecret(otp, this.config.get<string>('JWT_ACCESS_SECRET')!));
      const stored = Buffer.from(user.recoveryEmailOtpHash);
      if (given.length !== stored.length || !timingSafeEqual(given, stored)) {
        await tx.user.update({ where: { id: user.id }, data: { recoveryEmailOtpAttempts: { increment: 1 } } });
        return 'invalid';
      }
      await tx.user.update({
        where: { id: user.id },
        data: { recoveryEmailVerifiedAt: new Date(), recoveryEmailOtpHash: null, recoveryEmailOtpExpiresAt: null, recoveryEmailOtpAttempts: 0 }
      });
      await this.audit.log(
        { actorType: 'TENANT', actorId: user.id, restaurantId: actor.restaurantId, action: 'TENANT_RECOVERY_EMAIL_VERIFIED', category: 'AUTH', details: { recoveryEmail: user.recoveryEmail } },
        tx
      );
      return 'ok';
    });
    if (outcome !== 'ok') throw new BadRequestException('That code is not valid or has expired. Ask for a new one.');
  }

  /** #16: clears a verified (or pending) recovery email, e.g. before replacing it with a different one. */
  async clearRecoveryEmail(actor: User): Promise<void> {
    await this.prisma.runAsTenant(actor.restaurantId, (tx) =>
      tx.user.update({
        where: { id: actor.id },
        data: { recoveryEmail: null, recoveryEmailVerifiedAt: null, recoveryEmailOtpHash: null, recoveryEmailOtpExpiresAt: null, recoveryEmailOtpAttempts: 0 }
      })
    );
  }

  /**
   * Restaurant-code forgot-password, step 1 (spec section 6/34): resolves the code to the
   * restaurant's OWNER, masks their email for display (matching the UI's "OTP sent to
   * o***@example.com"), and reuses requestPasswordReset unmodified — every existing security
   * property (expiry, attempt limit, resend cooldown, HMAC hash, silent no-op for an
   * unactivated owner) carries over by construction, not by re-implementation.
   */
  /** Discovery never returns tenant identifiers to an unverified HTTP caller. */
  async recoverRestaurantId(email: string): Promise<{success: true}> {
    const owners = await this.prisma.runAsPlatform(tx => tx.user.findMany({
      where: { email: { equals: email.trim().toLowerCase(), mode: 'insensitive' }, role: 'OWNER', status: 'ACTIVE' },
      select: { email: true, restaurant: { select: { name: true, restaurantCode: true, status: true } } }, take: 50
    }));
    const active = owners.filter(row => row.restaurant.status === 'ACTIVE');
    if (active.length) {
      const mail = restaurantIdRecoveryEmail(active.map(row => row.restaurant));
      // Only delivery to the registered mailbox exposes IDs. SMTP latency must not enumerate owners.
      void this.email.send(active[0].email, mail.subject, mail.html).catch(() => undefined);
    }
    return {success: true};
  }

  async forgotPasswordOwner(identifier: { restaurantCode?: string; restaurantId?: string }) {
    const restaurantId = identifier.restaurantId ?? (await this.restaurants.resolveByCode(identifier.restaurantCode!)).restaurantId;
    const owner = await this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.user.findFirst({ where: { restaurantId, role: 'OWNER' } })
    );
    if (!owner) throw new NotFoundException('Restaurant not found');

    if (owner.passwordHash === null) {
      return { success: true, maskedEmail: maskEmail(owner.email), activationRequired: true };
    }
    const timing = await this.requestPasswordReset(restaurantId, owner.email);
    return { success: true, maskedEmail: maskEmail(owner.email), activationRequired: false, ...timing };
  }

  /** First-time activation for the owner, addressed by Restaurant ID instead of the internal id. */
  async activateOwner(dto: { restaurantCode: string; email: string; activationToken: string; newPassword: string }): Promise<void> {
    const { restaurantId } = await this.restaurants.resolveByCode(dto.restaurantCode);
    await this.setInitialPassword(restaurantId, dto.email, dto.activationToken, dto.newPassword);
  }

  /** Restaurant-code forgot-password, step 2: the emailed code and the new password. */
  async resetPasswordOwner(identifier: { restaurantCode?: string; restaurantId?: string }, otp: string, newPassword: string, resetToken?: string): Promise<void> {
    const restaurantId = identifier.restaurantId ?? (await this.restaurants.resolveByCode(identifier.restaurantCode!)).restaurantId;
    const owner = await this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.user.findFirst({ where: { restaurantId, role: 'OWNER' } })
    );
    if (!owner) throw new NotFoundException('Restaurant not found');

    await this.resetPassword(restaurantId, owner.email, otp, newPassword, resetToken);
  }

  /** Exchange the email code for a short-lived, one-use password-change credential. */
  async verifyPasswordResetOwner(identifier: { restaurantCode?: string; restaurantId?: string }, otp: string) {
    const restaurantId = identifier.restaurantId ?? (await this.restaurants.resolveByCode(identifier.restaurantCode!)).restaurantId;
    const result = await this.prisma.runAsTenant(restaurantId, async tx => {
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "restaurantId" = ${restaurantId} AND "role" = 'OWNER' FOR UPDATE`;
      const user = await tx.user.findFirst({ where: { restaurantId, role: 'OWNER', status: 'ACTIVE' } });
      if (!user?.passwordResetHash || !user.passwordResetExpiresAt) return null;
      if (user.passwordResetExpiresAt.getTime() <= Date.now() || user.passwordResetAttempts >= TenantAuthService.RESET_MAX_ATTEMPTS) return null;
      const given = Buffer.from(hashLowEntropySecret(otp, this.config.get<string>('JWT_ACCESS_SECRET')!)), stored = Buffer.from(user.passwordResetHash);
      if (given.length !== stored.length || !timingSafeEqual(given, stored)) {
        await tx.user.update({ where: { id: user.id }, data: { passwordResetAttempts: { increment: 1 } } });
        return null;
      }
      const resetToken = generateOpaqueToken();
      const expiresAt = new Date(Math.min(user.passwordResetExpiresAt.getTime(), Date.now() + 5 * 60_000));
      await tx.user.update({ where: { id: user.id }, data: { passwordResetHash: `verified:${hashOpaqueToken(resetToken)}`, passwordResetExpiresAt: expiresAt, passwordResetAttempts: 0 } });
      return { resetToken, expiresInSeconds: Math.max(1, Math.floor((expiresAt.getTime() - Date.now()) / 1000)) };
    });
    if (!result) throw new BadRequestException('That code is not valid or has expired. Request a new code and use the latest email.');
    return result;
  }
}
