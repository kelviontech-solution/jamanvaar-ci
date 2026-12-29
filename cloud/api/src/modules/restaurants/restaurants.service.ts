import { BackupsService } from '../backups/backups.service';
import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomInt, randomBytes, randomUUID, pbkdf2Sync } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { PlatformUser, RestaurantStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { CreateRestaurantDto } from './dto/create-restaurant.dto';
import { UpdateRestaurantDto } from './dto/update-restaurant.dto';
import { generateOpaqueToken, hashOpaqueToken } from '../../common/security/token.util';
import { EmailService } from '../notifications/email.service';
import { ownerInviteEmail, staffPinResetEmail } from '../notifications/email-templates';
import * as bcrypt from 'bcryptjs';
import { BCRYPT_COST } from '../../common/security/password-cost';
import { EntitySyncService } from '../entity-sync/entity-sync.service';
import { ImportMenuDto } from './dto/import-menu.dto';
import { redactActivationKeyCode } from '../../common/security/activation-key-presentation';
import { hasDevicesArea, PlatformRoleName, permissionsForRole } from '../../common/rbac/access';
import { generateRestaurantCode } from './restaurant-code.util';
import { normalizeIndianPhone } from '../../common/validation/phone';

const ACTIVATION_TOKEN_TTL_DAYS = 7;

/**
 * Must stay byte-for-byte compatible with packages/database/src/pin.ts's `hashPin` (the format
 * every terminal's local PIN check writes) and staff-approval.service.ts's `matches` (the format
 * the server verifies): "pinv2:<16-byte salt hex>:<32-byte PBKDF2-HMAC-SHA256 hash hex>", keyed
 * on `${restaurantId}:${pin}`, 100,000 iterations. Server-side only (Node's sync pbkdf2, not the
 * client's async Web Crypto) because this writes a staff record directly into the cloud's
 * SyncedEntity table (at restaurant creation, and again on a Super Admin PIN reset) -- no device
 * has pushed anything yet to hash it for us.
 */
function hashStaffPin(pin: string, restaurantId: string): string {
  const salt = randomBytes(16);
  const hash = pbkdf2Sync(`${restaurantId}:${pin}`, salt, 100_000, 32, 'sha256');
  return `pinv2:${salt.toString('hex')}:${hash.toString('hex')}`;
}

/** Same "don't hand out a guessable PIN" rule as the client's `generateUniquePin` (packages/database/src/pin.ts) --
 *  all-same-digit or 4-in-a-row sequential -- just without that function's existing-fingerprint check, since this
 *  is always issued without visibility into every other staff member's PIN. */
function isObviousStaffPin(pin: string): boolean {
  if (/^(\d)\1{3}$/.test(pin)) return true;
  const d = pin.split('').map(Number);
  const ascending = d.every((v, i) => i === 0 || v === d[i - 1] + 1);
  const descending = d.every((v, i) => i === 0 || v === d[i - 1] - 1);
  return ascending || descending;
}

function generateStaffPin(): string {
  for (let attempt = 0; attempt < 32; attempt++) {
    const pin = String(randomInt(0, 10_000)).padStart(4, '0');
    if (!isObviousStaffPin(pin) && pin !== '1212' && pin !== '0001') return pin;
  }
  // Astronomically unlikely (32 draws all landing on one of ~22 banned patterns out of 10,000) --
  // one further draw without the weak-pattern filter rather than fail the caller over it.
  return String(randomInt(0, 10_000)).padStart(4, '0');
}

@Injectable()
export class RestaurantsService {
  private readonly logger = new Logger(RestaurantsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly email: EmailService,
    private readonly entitySync: EntitySyncService,
    private readonly backups: BackupsService,
    private readonly config: ConfigService
  ) {}

  /**
   * Creates Restaurant -> default Branch -> pending Owner User atomically, all
   * inside one platform-context transaction, with the audit row in the same
   * transaction so a partial failure never leaves an unaudited restaurant.
   */
  async createRestaurant(dto: CreateRestaurantDto, actor: PlatformUser) {
    const initialPassword = dto.usePhoneAsInitialPassword ? normalizeIndianPhone(dto.ownerPhone || dto.mobile || '') : dto.ownerPassword;
    const result = await this.prisma.runAsPlatform(async (tx) => {
      let generatedCode: string | undefined;
      if (!dto.mobile) {
        // Must match the Restaurant ID accepted by every terminal and lookup API.
        do { generatedCode = `JM${randomInt(6_000_000_000,10_000_000_000)}`; }
        while (await tx.restaurant.findUnique({where:{restaurantCode:generatedCode}}));
      }
      let restaurant;
      try {
        restaurant = await tx.restaurant.create({
          data: {
            name: dto.name,
            legalName: dto.legalName,
            gstin: dto.gstin,
            fssaiNumber: dto.fssaiNumber,
            address: dto.address,
            city: dto.city,
            state: dto.state,
            country: dto.country,
            timezone: dto.timezone,
            currency: dto.currency,
            defaultLanguage: dto.defaultLanguage,
            ...(dto.mobile
              ? { mobile: normalizeIndianPhone(dto.mobile), restaurantCode: generateRestaurantCode(dto.mobile) }
              : {restaurantCode:generatedCode})
          }
        });
      } catch (err) {
        if (err instanceof Error && 'code' in err && (err as { code?: string }).code === 'P2002') {
          throw new ConflictException(dto.mobile ? `A restaurant is already registered with mobile number ${normalizeIndianPhone(dto.mobile)}` : 'Restaurant identity conflict. Retry creating this restaurant.');
        }
        throw err;
      }

      const branch = await tx.branch.create({
        data: {
          restaurantId: restaurant.id,
          name: dto.branchName || `${dto.name} — Main Branch`,
          code: dto.branchCode || 'MAIN',
          address: dto.address,
          timezone: dto.timezone
        }
      });

      // Without this, a brand-new restaurant has zero staff records anywhere, so Staff Mode on a
      // freshly activated kiosk (or any manager-override prompt on POS/Captain/KDS) is unusable
      // until someone manually opens Staff & Roles and creates a staff member first. Seeded here so
      // it works on day one; the PIN is real and random (never a guessable default like 1111 --
      // see generateStaffPin's comment), shown once in the owner's welcome email below. A Kiosk-only
      // restaurant has no console allowed to write STAFF_USER (security-audit CRIT-01 -- see
      // entity-authority.ts), so it can't be reset from Staff & Roles there; Super Admin's
      // resetStaffPin() below is the one place that can reset it on the owner's behalf.
      const defaultStaffPin = generateStaffPin();
      const defaultStaffId = `usr-${randomUUID()}`;
      await tx.syncedEntity.create({
        data: {
          restaurantId: restaurant.id,
          entityType: 'STAFF_USER',
          externalId: defaultStaffId,
          payload: {
            id: defaultStaffId,
            username: 'manager',
            fullName: 'Manager',
            email: '',
            phone: '',
            roleId: 'role-manager',
            isActive: true,
            branchId: branch.id,
            pinHash: hashStaffPin(defaultStaffPin, restaurant.id),
            pinScope: restaurant.id,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          },
          syncVersion: 1
        }
      });

      // Restaurant service is 5% GST (2.5% CGST + 2.5% SGST), added on top of menu prices. Seeded so a new
      // restaurant's dishes are never sold untaxed by accident; the owner can change it under GST & Tax.
      await tx.syncedEntity.create({
        data: {
          restaurantId: restaurant.id,
          entityType: 'TAX_GROUP',
          externalId: 'tax-gst-5',
          payload: {
            id: 'tax-gst-5', name: 'GST 5%', cgstPercent: 2.5, sgstPercent: 2.5, igstPercent: 5,
            isInclusive: false, isActive: true, isDefault: true, updatedAt: new Date().toISOString()
          },
          syncVersion: 1
        }
      });

      // SEC-001 fix: a PENDING_ACTIVATION owner can no longer set their password with
      // just restaurantId + email. A one-time invitation token is minted here, its hash
      // stored on the User row, and the plaintext returned exactly once (never persisted,
      // never logged) — the same pattern already used for ActivationKey.code and the
      // seeded Super Admin password below.
      const activationToken = generateOpaqueToken();
      const activationTokenExpiresAt = new Date(Date.now() + ACTIVATION_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);

      const passwordHash = initialPassword ? await bcrypt.hash(initialPassword, BCRYPT_COST) : null;
      const ownerStatus = initialPassword ? 'ACTIVE' : 'PENDING_ACTIVATION';
      const activatedAt = initialPassword ? new Date() : null;

      const owner = await tx.user.create({
        data: {
          restaurantId: restaurant.id,
          branchId: branch.id,
          email: dto.ownerEmail,
          phone: dto.ownerPhone,
          fullName: dto.ownerName,
          role: 'OWNER',
          passwordHash,
          mustChangePassword: Boolean(dto.usePhoneAsInitialPassword),
          status: ownerStatus,
          invitedAt: new Date(),
          activatedAt,
          activationTokenHash: hashOpaqueToken(activationToken),
          activationTokenExpiresAt
        },
        // passwordHash and activationTokenHash are always excluded by shape
        // (not just value) so this response can never leak a credential.
        select: {
          id: true,
          restaurantId: true,
          branchId: true,
          email: true,
          phone: true,
          fullName: true,
          role: true,
          status: true,
          invitedAt: true,
          activatedAt: true,
          createdAt: true,
          updatedAt: true
        }
      });

      await this.audit.log(
        {
          actorType: 'PLATFORM',
          actorId: actor.id,
          restaurantId: restaurant.id,
          action: 'RESTAURANT_CREATED',
          category: 'RESTAURANT',
          details: { name: restaurant.name, ownerEmail: owner.email, branchId: branch.id }
        },
        tx
      );

      // Returned once, out-of-band from the audited detail payload above, so it
      // never ends up in the audit log — the operator must relay it to the owner now.
      return { restaurant, branch, owner, activationToken, activationTokenExpiresAt, defaultStaffPin };
    });

    // Sent after the transaction commits — a slow/unreachable SMTP server
    // must never hold the DB transaction open or roll back a successful
    // restaurant creation. If this fails or isn't configured, the operator
    // still has the token above to relay manually (emailSent tells them so).
    let emailSent = false;
    if (!dto.skipInviteEmail) {
      try {
        const { subject, html } = ownerInviteEmail({
          restaurantName: result.restaurant.name,
          ownerName: result.owner.fullName,
          email: result.owner.email,
          restaurantCode: result.restaurant.restaurantCode,
          defaultStaffPin: result.defaultStaffPin,
          phonePasswordSetup: Boolean(dto.usePhoneAsInitialPassword),
          // A password Super Admin chose is mailed as the first-time password; otherwise the owner gets the token to set their own.
          ...(initialPassword
            ? { initialPassword }
            : {
                activationToken: result.activationToken,
                setupLink: this.ownerSetupLink(result.restaurant.restaurantCode, result.owner.email, result.activationToken),
                expiresAt: result.activationTokenExpiresAt
              })
        });
        emailSent = await this.email.send(result.owner.email, subject, html);
      } catch (err) {
        this.logger.error(`Owner invite email failed to send to ${result.owner.email}`, err instanceof Error ? err.stack : err);
      }
    }

    return { ...result, emailSent };
  }

  private ownerSetupLink(restaurantCode: string | null, email: string, token: string): string | undefined {
    const base = this.config.get<string>('RESTAURANT_ADMIN_URL')?.trim().replace(/\/+$/, '');
    if (!base || !restaurantCode) return undefined;
    const query = new URLSearchParams({ activate: '1', code: restaurantCode, email, token });
    return `${base}/?${query.toString()}`;
  }

  /** The restaurant's kiosk/POS Staff Mode PINs -- never the hash, just who exists and whether they're active. */
  async listStaff(restaurantId: string) {
    const rows = await this.prisma.runAsPlatform((tx) =>
      tx.syncedEntity.findMany({ where: { restaurantId, entityType: 'STAFF_USER' }, orderBy: { createdAt: 'asc' } })
    );
    return rows.map((r) => {
      const p = (r.payload ?? {}) as Record<string, unknown>;
      return {
        id: r.externalId,
        fullName: typeof p.fullName === 'string' && p.fullName ? p.fullName : 'Staff',
        roleId: typeof p.roleId === 'string' ? p.roleId : null,
        isActive: p.isActive !== false,
        updatedAt: r.updatedAt
      };
    });
  }

  /**
   * Issues a fresh PIN for one staff member on the owner's behalf. Exists because a Kiosk-only
   * restaurant has no console of its own allowed to write STAFF_USER (security-audit CRIT-01 --
   * see entity-authority.ts: Kiosk/KDS/Captain/Kiosk Admin were all barred after a kiosk-class
   * device was once able to mint a fleet-wide manager PIN). Super Admin resetting it here doesn't
   * reopen that hole -- it's the same elevated trust level that already resets owner passwords
   * and issues activation keys, acting through the platform's own write path, never a device's.
   */
  async resetStaffPin(restaurantId: string, staffId: string, actor: PlatformUser) {
    const pin = generateStaffPin();
    const result = await this.prisma.runAsPlatform(async (tx) => {
      const existing = await tx.syncedEntity.findUnique({
        where: { restaurantId_entityType_externalId: { restaurantId, entityType: 'STAFF_USER', externalId: staffId } }
      });
      if (!existing) throw new NotFoundException('Staff member not found');
      const payload = (existing.payload ?? {}) as Record<string, unknown>;
      if (payload.isActive === false) throw new ConflictException('This staff member is inactive and cannot be issued a new PIN');

      const updatedPayload = { ...payload, pinHash: hashStaffPin(pin, restaurantId), updatedAt: new Date().toISOString() };
      await tx.syncedEntity.update({
        where: { id: existing.id },
        data: { payload: updatedPayload as any, syncVersion: existing.syncVersion + 1 }
      });

      const restaurant = await tx.restaurant.findUnique({ where: { id: restaurantId }, select: { name: true } });
      const owner = await tx.user.findFirst({
        where: { restaurantId, role: 'OWNER' },
        select: { email: true, fullName: true },
        orderBy: { createdAt: 'asc' }
      });

      await this.audit.log(
        {
          actorType: 'PLATFORM',
          actorId: actor.id,
          restaurantId,
          action: 'STAFF_PIN_RESET_BY_PLATFORM',
          category: 'ACTIVATION',
          details: { staffId, fullName: typeof payload.fullName === 'string' ? payload.fullName : null }
        },
        tx
      );

      return {
        staffName: typeof payload.fullName === 'string' && payload.fullName ? payload.fullName : 'Staff',
        restaurantName: restaurant?.name ?? '',
        ownerEmail: owner?.email ?? null,
        ownerName: owner?.fullName ?? ''
      };
    });

    let emailSent = false;
    if (result.ownerEmail) {
      try {
        const { subject, html } = staffPinResetEmail({
          restaurantName: result.restaurantName,
          ownerName: result.ownerName,
          staffName: result.staffName,
          pin
        });
        emailSent = await this.email.send(result.ownerEmail, subject, html);
      } catch (err) {
        this.logger.error(`Staff PIN reset email failed to send to ${result.ownerEmail}`, err instanceof Error ? err.stack : err);
      }
    }

    return { issuedPin: pin, staffName: result.staffName, ownerEmail: result.ownerEmail, emailSent };
  }

  async listRestaurants() {
    return this.prisma.runAsPlatform((tx) =>
      tx.restaurant.findMany({
        where: { deletedAt: null },
        orderBy: { createdAt: 'desc' },
        include: {
          _count: { select: { branches: true, devices: true } },
          users: {
            where: { role: 'OWNER' },
            take: 1,
            select: { id: true, fullName: true, email: true, phone: true }
          },
          subscriptions: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            include: { plan: true }
          }
        }
      })
    );
  }

  /**
   * B2-053 / security-audit HIGH-01/HIGH-02: this used to always embed `devices` (full rows,
   * including each terminal's `deviceTokenHash`) and `activationKeys` (full, unredacted `code`)
   * regardless of who was asking. The deny-by-default guard on this route only checks the
   * `restaurants` area — which Finance, Support and Read-Only all have — so a caller explicitly
   * refused 403 on the direct `/devices` and `/activation-keys` endpoints got the exact same
   * data back anyway, just nested one level down. `actorRole` now gates both relations the same
   * way the direct endpoints do (see `hasDevicesArea`); the `devices` relation is also fetched
   * through an explicit field `select` rather than `true`, so `deviceTokenHash` is never even
   * read out of the database for this endpoint, and any code included is redacted by the one
   * shared rule (`redactActivationKeyCode`) every endpoint that can return one agrees on.
   */
  async getRestaurantById(id: string, actorRole: PlatformRoleName = 'READ_ONLY') {
    const canSeeDevices = hasDevicesArea(actorRole);
    const restaurant = await this.prisma.runAsPlatform((tx) =>
      tx.restaurant.findFirst({
        where: { id, deletedAt: null },
        include: {
          branches: true,
          users: {
            orderBy: { createdAt: 'asc' },
            select: {
              id: true,
              restaurantId: true,
              branchId: true,
              email: true,
              phone: true,
              fullName: true,
              role: true,
              status: true,
              invitedAt: true,
              activatedAt: true,
              createdAt: true,
              updatedAt: true
            }
          },
          // security-audit HIGH-01/HIGH-02: `devices: true` used to return the raw row,
          // including `deviceTokenHash` — a device's bearer credential's hash. An explicit
          // `select` means it's never even read out of the database for this endpoint,
          // regardless of `canSeeDevices` below. `false` (no relation at all) when the
          // caller's role has no devices area — same as `/devices` returning 403 directly.
          devices: canSeeDevices
            ? {
                orderBy: { createdAt: 'desc' },
                select: {
                  id: true, restaurantId: true, branchId: true, type: true, appVersion: true, status: true,
                  lastSeenAt: true, lastSyncAt: true, lastBackupAt: true, syncStatus: true, activatedAt: true,
                  createdAt: true, updatedAt: true, name: true, ipAddress: true, macAddress: true, osPlatform: true,
                  isLocked: true, lockReason: true, lockedAt: true, pendingSyncCount: true, syncError: true
                }
              }
            : false,
          subscriptions: { orderBy: { createdAt: 'desc' }, include: { plan: true } },
          activationKeys: canSeeDevices ? { orderBy: { createdAt: 'desc' } } : false
        }
      })
    );

    if (!restaurant) {
      throw new NotFoundException('Restaurant not found');
    }
    if (!canSeeDevices) {
      // Prisma still puts the keys on the object as `false`/omitted depending on relation
      // shape; make the contract explicit rather than relying on that.
      return { ...restaurant, devices: [], activationKeys: [] };
    }
    const canSeeFullCode = permissionsForRole(actorRole).devices === 'write';
    const now = new Date();
    return {
      ...restaurant,
      devices: restaurant.devices ?? [],
      activationKeys: (restaurant.activationKeys ?? []).map((k) => redactActivationKeyCode(k, now, canSeeFullCode))
    };
  }

  /**
   * Resolves a customer-facing Restaurant ID to its internal id/name — used by login,
   * forgot-password and Kiosk activation screens (Phases 3/4/8) before any credential is
   * checked. A Restaurant ID is not itself a secret (same footing as the raw UUID already
   * was — see tenant-auth.service.ts's login() comment on restaurantId being "effectively
   * public"), so a plain 404 for an unknown code is fine; only the account's *password* needs
   * a generic/constant-time response.
   */
  async resolveByCode(restaurantCode: string): Promise<{ restaurantId: string; name: string }> {
    const restaurant = await this.prisma.runAsPlatform((tx) =>
      tx.restaurant.findFirst({ where: { restaurantCode, deletedAt: null }, select: { id: true, name: true } })
    );
    if (!restaurant) throw new NotFoundException('Restaurant not found');
    return { restaurantId: restaurant.id, name: restaurant.name };
  }

  async update(id: string, dto: UpdateRestaurantDto, actor: PlatformUser) {
    return this.prisma.runAsPlatform(async (tx) => {
      const existing = await tx.restaurant.findFirst({ where: { id, deletedAt: null } });
      if (!existing) throw new NotFoundException('Restaurant not found');

      // A restaurant created before it had a mobile number has no Restaurant ID; the first mobile given to it assigns one, once.
      // After that the code never follows the mobile (a changed phone must not change the ID printed on keys and QR codes).
      const { branding, ...rest } = dto;
      const data: Record<string, unknown> = !existing.restaurantCode && dto.mobile
        ? { ...rest, restaurantCode: generateRestaurantCode(dto.mobile) }
        : { ...rest };
      // Merge, never replace wholesale -- see the schema comment on `branding` for why.
      if (branding) data.brandingProfile = { ...((existing.brandingProfile as object) ?? {}), ...branding };
      let updated;
      try {
        updated = await tx.restaurant.update({ where: { id }, data });
      } catch (err) {
        if (err instanceof Error && 'code' in err && (err as { code?: string }).code === 'P2002') {
          throw new ConflictException('A restaurant is already registered with that mobile number');
        }
        throw err;
      }

      await this.audit.log(
        {
          actorType: 'PLATFORM',
          actorId: actor.id,
          restaurantId: id,
          action: 'RESTAURANT_UPDATED',
          category: 'RESTAURANT',
          details: { fields: Object.keys(dto) }
        },
        tx
      );

      return updated;
    });
  }

  async setStatus(id: string, status: RestaurantStatus, actor: PlatformUser, reason?: string) {
    return this.prisma.runAsPlatform(async (tx) => {
      const existing = await tx.restaurant.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new NotFoundException('Restaurant not found');
      }
      if (existing.status === status) {
        throw new ConflictException(`Restaurant is already ${status}`);
      }

      const updated = await tx.restaurant.update({ where: { id }, data: { status } });

      // The restaurant and its subscriptions move together, so no screen shows "suspended" beside "active". Suspending puts every
      // running subscription on hold; reactivating resumes the ones that were on hold (a trial stays a trial).
      if (status === 'SUSPENDED') {
        await tx.subscription.updateMany({ where: { restaurantId: id, status: { in: ['ACTIVE', 'TRIAL', 'PAST_DUE'] } }, data: { status: 'SUSPENDED' } });
      } else if (status === 'ACTIVE') {
        const held = await tx.subscription.findMany({ where: { restaurantId: id, status: 'SUSPENDED' }, select: { id: true, trialEndsAt: true, expiresAt: true } });
        for (const sub of held) {
          await tx.subscription.update({ where: { id: sub.id }, data: { status: sub.expiresAt.getTime() < Date.now() ? 'EXPIRED' : sub.trialEndsAt && sub.trialEndsAt.getTime() > Date.now() ? 'TRIAL' : 'ACTIVE' } });
        }
      }

      await this.audit.log(
        {
          actorType: 'PLATFORM',
          actorId: actor.id,
          restaurantId: id,
          action: `RESTAURANT_${status}`,
          category: 'RESTAURANT',
          // security-audit medium: Suspend used to record no reason at all -- weak audit trail
          // for an action that immediately blocks every terminal login, backup and order sync.
          details: { previousStatus: existing.status, ...(reason ? { reason } : {}) }
        },
        tx
      );

      return updated;
    });
  }

  /**
   * Soft delete only -- sets `deletedAt`, which every real code path already treats as "this
   * restaurant is gone" (login, billing, device auth, sync, dashboards: see the many
   * `deletedAt: null` filters throughout this codebase, all written long before this method
   * existed). Nothing is removed and nothing cascades: branches, orders, subscriptions, invoices
   * and users all stay exactly as they were, so `restore` below is a complete, lossless undo --
   * the "full history" a deleted restaurant keeps is simply all of that, still there, once restored
   * or viewed through `listDeleted`/`getDeletedRestaurantById`.
   */
  async softDelete(id: string, reason: string | undefined, actor: PlatformUser) {
    const active=await this.prisma.runAsPlatform(tx=>tx.restaurant.findFirst({where:{id,deletedAt:null},select:{id:true}}));
    if (!active) throw new NotFoundException('Restaurant not found');
    const final=await this.backups.triggerForRestaurant(id,90);
    const checked=await this.backups.verifyBackup(final.id,actor);
    if (checked.verificationStatus!=='VERIFIED') throw new ConflictException('Deletion stopped because the final snapshot failed verification');
    return this.prisma.runAsPlatform(async (tx) => {
      const existing = await tx.restaurant.findFirst({ where: { id, deletedAt: null } });
      if (!existing) throw new NotFoundException('Restaurant not found');

      const updated = await tx.restaurant.update({ where: { id,deletedAt:null }, data: { deletedAt: new Date() } });

      await this.audit.log(
        {
          actorType: 'PLATFORM',
          actorId: actor.id,
          restaurantId: id,
          action: 'RESTAURANT_DELETED',
          category: 'RESTAURANT',
          details: { finalBackupId:final.id, name: existing.name, restaurantCode: existing.restaurantCode, previousStatus: existing.status, reason: reason || undefined }
        },
        tx
      );

      return updated;
    });
  }

  async restore(id: string, actor: PlatformUser) {
    return this.prisma.runAsPlatform(async (tx) => {
      const existing = await tx.restaurant.findFirst({ where: { id, deletedAt: { not: null } } });
      if (!existing) throw new NotFoundException('Deleted restaurant not found');

      const updated = await tx.restaurant.update({ where: { id }, data: { deletedAt: null } });

      await this.audit.log(
        {
          actorType: 'PLATFORM',
          actorId: actor.id,
          restaurantId: id,
          action: 'RESTAURANT_RESTORED',
          category: 'RESTAURANT',
          details: { name: existing.name, restaurantCode: existing.restaurantCode, deletedForMs: Date.now() - existing.deletedAt!.getTime() }
        },
        tx
      );

      return updated;
    });
  }

  /** The history page: every soft-deleted restaurant, most recently deleted first. */
  async listDeleted() {
    return this.prisma.runAsPlatform((tx) =>
      tx.restaurant.findMany({
        where: { deletedAt: { not: null } },
        orderBy: { deletedAt: 'desc' },
        include: {
          _count: { select: { branches: true, devices: true } },
          users: { where: { role: 'OWNER' }, take: 1, select: { id: true, fullName: true, email: true, phone: true } },
          subscriptions: { orderBy: { createdAt: 'desc' }, take: 1, include: { plan: true } }
        }
      })
    );
  }

  /**
   * Same shape as `getRestaurantById`, for a restaurant's full detail while it's in the deleted
   * list -- deliberately not that method with a flag threaded through it: this endpoint is only
   * ever reached from the deleted-restaurants history page, so it is simpler and safer to keep
   * its own small, read-only query than to add a rarely-used branch to the heavily-audited,
   * permission-sensitive device/activation-key redaction logic above.
   */
  async getDeletedRestaurantById(id: string) {
    const restaurant = await this.prisma.runAsPlatform((tx) =>
      tx.restaurant.findFirst({
        where: { id, deletedAt: { not: null } },
        include: {
          branches: true,
          users: { orderBy: { createdAt: 'asc' }, select: { id: true, email: true, phone: true, fullName: true, role: true, status: true, createdAt: true } },
          subscriptions: { orderBy: { createdAt: 'desc' }, include: { plan: true } }
        }
      })
    );
    if (!restaurant) throw new NotFoundException('Deleted restaurant not found');
    return restaurant;
  }

  /**
   * BUG-015: the restaurant's real menu — the same SyncedEntity rows a device's own
   * MENU_ITEM/MENU_CATEGORY entity-sync push/pull already reads and writes.
   */
  async getMenu(id: string) {
    const restaurant = await this.prisma.runAsPlatform((tx) =>
      tx.restaurant.findFirst({ where: { id, deletedAt: null }, select: { selfMenuUploadEnabled: true } })
    );
    if (!restaurant) throw new NotFoundException('Restaurant not found');

    const [categories, items] = await Promise.all([
      this.entitySync.catchUpForRestaurant(id, 'MENU_CATEGORY', new Date(0).toISOString()),
      this.entitySync.catchUpForRestaurant(id, 'MENU_ITEM', new Date(0).toISOString())
    ]);

    // A deleted dish or category stays in the store as a tombstone so it cannot come back; it is not part of the menu.
    const live = <E extends { payload: unknown }>(rows: E[]) => rows.filter((r) => !(r.payload && typeof r.payload === 'object' && (r.payload as Record<string, unknown>).deleted === true));

    return {
      categories: live(categories.entities),
      items: live(items.entities),
      selfUploadEnabled: restaurant.selfMenuUploadEnabled
    };
  }

  async importMenu(id: string, dto: ImportMenuDto, actor: PlatformUser) {
    const restaurant = await this.prisma.runAsPlatform((tx) => tx.restaurant.findFirst({ where: { id, deletedAt: null } }));
    if (!restaurant) throw new NotFoundException('Restaurant not found');

    // An import is a deliberate edit made now: stamp it so it is newer than what terminals last wrote (BUG-149),
    // otherwise a terminal's older copy of a dish would win over the imported one.
    const stampedAt = new Date().toISOString();
    const stamp = <E extends { payload: Record<string, unknown> }>(events: E[]) => events.map((e) => ({ ...e, payload: { ...e.payload, updatedAt: stampedAt } }));
    const [categoryResult, itemResult] = await Promise.all([
      this.entitySync.pushEventsForRestaurant(id, 'MENU_CATEGORY', stamp(dto.categories)),
      this.entitySync.pushEventsForRestaurant(id, 'MENU_ITEM', stamp(dto.items))
    ]);

    await this.audit.log({
      actorType: 'PLATFORM',
      actorId: actor.id,
      restaurantId: id,
      action: 'RESTAURANT_MENU_IMPORTED',
      category: 'MENU',
      details: { categoriesImported: categoryResult.results.length, itemsImported: itemResult.results.length }
    });

    return { categoriesImported: categoryResult.results.length, itemsImported: itemResult.results.length };
  }

  async setMenuPermission(id: string, enabled: boolean, actor: PlatformUser) {
    const restaurant = await this.prisma.runAsPlatform((tx) => tx.restaurant.findFirst({ where: { id, deletedAt: null } }));
    if (!restaurant) throw new NotFoundException('Restaurant not found');

    const updated = await this.prisma.runAsPlatform((tx) =>
      tx.restaurant.update({ where: { id }, data: { selfMenuUploadEnabled: enabled } })
    );

    await this.audit.log({
      actorType: 'PLATFORM',
      actorId: actor.id,
      restaurantId: id,
      action: 'RESTAURANT_MENU_PERMISSION_CHANGED',
      category: 'MENU',
      details: { enabled }
    });

    return { selfUploadEnabled: updated.selfMenuUploadEnabled };
  }
}
