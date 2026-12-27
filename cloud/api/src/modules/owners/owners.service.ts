import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PlatformUser, TenantUserStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { EmailService } from '../notifications/email.service';
import { UpdateOwnerDto } from './dto/owner.dto';
import * as bcrypt from 'bcryptjs';
import { BCRYPT_COST } from '../../common/security/password-cost';

/** Never selects passwordHash — matches the same shape restaurants.service.ts already uses for owner rows. */
const OWNER_SELECT = {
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
} as const;

@Injectable()
export class OwnersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly email: EmailService
  ) {}

  /**
   * An owner whose restaurant is suspended or archived cannot operate, so the console shows them as suspended (DISABLED) too,
   * instead of "active" beside a suspended restaurant. Their own stored status is untouched, so reactivating the restaurant
   * brings them back exactly as they were (including a still-pending invitation).
   */
  private effective<T extends { status: TenantUserStatus; restaurant: { status: string } }>(owner: T): T {
    return owner.restaurant.status !== 'ACTIVE' && owner.status === 'ACTIVE' ? { ...owner, status: TenantUserStatus.DISABLED } : owner;
  }

  async list() {
    const owners = await this.prisma.runAsPlatform((tx) =>
      tx.user.findMany({
        // A deleted restaurant's owner kept showing here as ACTIVE with nothing to tell a Super
        // Admin the restaurant behind them was gone -- the Restaurant Owners page never synced
        // with a restaurant delete. The owner's own record is still fully visible from the
        // Deleted Restaurants page; this just stops them from also appearing in the live,
        // day-to-day Owners list.
        where: { role: 'OWNER', restaurant: { deletedAt: null } },
        orderBy: { createdAt: 'desc' },
        select: { ...OWNER_SELECT, restaurant: { select: { id: true, name: true, status: true } } },
        // Grows one-for-one with restaurant count, platform-wide, with no filter -- a safety
        // cap, not real pagination (callers still get a plain array, not a page token). Keeps
        // this from ever becoming an unbounded query as the tenant base grows; real cursor
        // pagination (and the Super Admin UI change it needs) is a separate, larger task for
        // whenever the owner count is actually approaching this.
        take: 2000
      })
    );
    return owners.map((o) => this.effective(o));
  }

  async getById(id: string) {
    const owner = await this.prisma.runAsPlatform((tx) =>
      tx.user.findFirst({
        where: { id, role: 'OWNER' },
        select: { ...OWNER_SELECT, restaurant: { select: { id: true, name: true, status: true } } }
      })
    );
    if (!owner) throw new NotFoundException('Owner not found');
    return this.effective(owner);
  }

  async update(id: string, dto: UpdateOwnerDto, actor: PlatformUser) {
    return this.prisma.runAsPlatform(async (tx) => {
      const existing = await tx.user.findFirst({ where: { id, role: 'OWNER' } });
      if (!existing) throw new NotFoundException('Owner not found');

      const updated = await tx.user.update({ where: { id }, data: dto, select: OWNER_SELECT });

      await this.audit.log(
        {
          actorType: 'PLATFORM',
          actorId: actor.id,
          restaurantId: existing.restaurantId,
          action: 'OWNER_UPDATED',
          category: 'OWNER',
          details: { ownerId: id }
        },
        tx
      );

      return updated;
    });
  }

  async setStatus(id: string, status: TenantUserStatus, actor: PlatformUser) {
    return this.prisma.runAsPlatform(async (tx) => {
      const existing = await tx.user.findFirst({ where: { id, role: 'OWNER' } });
      if (!existing) throw new NotFoundException('Owner not found');
      if (existing.status === status) throw new ConflictException(`Owner is already ${status}`);

      const updated = await tx.user.update({ where: { id }, data: { status }, select: OWNER_SELECT });

      await this.audit.log(
        {
          actorType: 'PLATFORM',
          actorId: actor.id,
          restaurantId: existing.restaurantId,
          action: `OWNER_${status}`,
          category: 'OWNER',
          details: { ownerId: id, previousStatus: existing.status }
        },
        tx
      );

      return updated;
    });
  }

  // security-audit high: this silently changed an owner's real login credential with no reason
  // recorded and no notice to the account holder -- indistinguishable, from the owner's side,
  // from someone else taking over their account. `reason` is now required (enforced by the DTO)
  // and logged, and the owner is emailed that this happened (best-effort: a failed send never
  // blocks the actual support action, which is the real operation here).
  async resetPassword(id: string, newPassword: string, reason: string, actor: PlatformUser) {
    const { updated, existing } = await this.prisma.runAsPlatform(async (tx) => {
      // Scoped to OWNER like every sibling method above -- without this, "reset an owner's
      // password" could reset any tenant user's (MANAGER/STAFF/ACCOUNTANT) credential by id,
      // while the audit action below still says OWNER_PASSWORD_RESET regardless of who it hit.
      const existing = await tx.user.findFirst({ where: { id, role: 'OWNER' } });
      if (!existing) throw new NotFoundException('Owner not found');

      const passwordHash = await bcrypt.hash(newPassword, BCRYPT_COST);
      const updated = await tx.user.update({
        where: { id },
        data: {
          passwordHash,
          status: TenantUserStatus.ACTIVE,
          activatedAt: existing.activatedAt ?? new Date(),
          activationTokenHash: null,
          activationTokenExpiresAt: null
        },
        select: OWNER_SELECT
      });

      await this.audit.log(
        {
          actorType: 'PLATFORM',
          actorId: actor.id,
          restaurantId: existing.restaurantId,
          action: 'OWNER_PASSWORD_RESET',
          category: 'AUTH',
          details: { userId: id, email: existing.email, reason }
        },
        tx
      );

      return { updated, existing };
    });

    if (existing.email) {
      void this.email.send(
        existing.email,
        'Your JAMANVAAR password was reset by platform support',
        `<p>Hello ${updated.fullName || ''},</p>
         <p>A JAMANVAAR platform administrator reset the password on your account just now. If you requested this through support, no action is needed.</p>
         <p><strong>If you did not request this</strong>, contact support immediately so we can secure your account.</p>`
      ).catch(() => {});
    }

    return updated;
  }
}
