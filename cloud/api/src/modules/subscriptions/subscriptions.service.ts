import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PlatformUser, SubscriptionStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AssignSubscriptionDto } from './dto/subscription.dto';
import { InvoicesService } from '../billing/invoices.service';
import { ApplicationEntitlementsService } from '../application-entitlements/application-entitlements.service';

@Injectable()
export class SubscriptionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly invoices: InvoicesService,
    private readonly appEntitlements: ApplicationEntitlementsService
  ) {}

  list() {
    return this.prisma.runAsPlatform((tx) =>
      tx.subscription.findMany({
        // A deleted restaurant's subscription has no live tenant behind it any more -- it kept
        // showing here as a normal, seemingly-active row (counted in the status tabs, "Suspend"
        // still offered) with nothing to tell a Super Admin apart a live subscription from a
        // dead restaurant's leftover one. The restaurant's own data (its subscription history
        // included) is still fully visible from the Deleted Restaurants page -- this just stops
        // it from also cluttering the live, day-to-day Subscriptions list.
        where: { restaurant: { deletedAt: null } },
        orderBy: { createdAt: 'desc' },
        include: { plan: true, restaurant: { select: { id: true, name: true, status: true, deletedAt: true } } }
      })
    );
  }

  async getById(id: string) {
    const sub = await this.prisma.runAsPlatform((tx) =>
      tx.subscription.findUnique({
        where: { id },
        include: { plan: true, restaurant: { select: { id: true, name: true, status: true, deletedAt: true } } }
      })
    );
    if (!sub) throw new NotFoundException('Subscription not found');
    return sub;
  }

  /**
   * One active-lifecycle subscription per (restaurant, product family) — a restaurant may
   * hold a RESTAURANT-family subscription and a KIOSK-family one concurrently (Phase 2), but
   * not two of the same family; a restaurant that already has one in this plan's family must
   * use change-plan/renew instead.
   */
  async assign(dto: AssignSubscriptionDto, actor: PlatformUser) {
    return this.prisma.runAsPlatform(async (tx) => {
      const restaurant = await tx.restaurant.findFirst({ where: { id: dto.restaurantId, deletedAt: null } });
      if (!restaurant) throw new NotFoundException('Restaurant not found');

      const plan = await tx.plan.findUnique({ where: { id: dto.planId } });
      if (!plan) throw new NotFoundException('Plan not found');

      const existing = await tx.subscription.findFirst({
        where: {
          restaurantId: dto.restaurantId,
          status: { in: ['TRIAL', 'ACTIVE', 'PAST_DUE'] },
          plan: { productFamily: plan.productFamily }
        }
      });
      if (existing) {
        throw new ConflictException(
          `Restaurant already has an active ${plan.productFamily} subscription — use change-plan or renew`
        );
      }

      const sub = await tx.subscription.create({
        data: {
          restaurantId: dto.restaurantId,
          planId: dto.planId,
          status: dto.status,
          expiresAt: dto.expiresAt,
          trialEndsAt: dto.trialEndsAt
        },
        include: { plan: true }
      });

      // One ApplicationEntitlement row per AppCode, right away — a
      // subscription that exists but has never been given an explicit
      // application selection still needs a real, queryable answer to
      // "is Kiosk enabled here", not an absent row that every caller has
      // to interpret for itself.
      await this.appEntitlements.ensureRowsForSubscription(
        tx,
        dto.restaurantId,
        sub.id,
        plan.productFamily,
        plan.tier,
        dto.applications,
        plan.entitlements
      );

      // Automatically generate first invoice for this subscription if plan price > 0 or status is ACTIVE.
      // security-audit critical #2: a hardcoded "+30 days" fallback used to run regardless of
      // which cycle this plan actually bills on, so a yearly-priced plan with no explicit
      // expiresAt got a 30-day invoice period charged at the full yearly amount. The fallback now
      // matches whatever createInitialSubscriptionInvoice is about to actually charge.
      const fallbackDays = this.invoices.billingCycleDaysFor(plan);
      await this.invoices.createInitialSubscriptionInvoice(
        tx,
        sub.restaurantId,
        sub.id,
        plan.id,
        sub.expiresAt ?? new Date(Date.now() + fallbackDays * 86400000),
        new Date()
      );

      await this.audit.log(
        {
          actorType: 'PLATFORM',
          actorId: actor.id,
          restaurantId: dto.restaurantId,
          action: 'SUBSCRIPTION_ASSIGNED',
          category: 'SUBSCRIPTION',
          details: { subscriptionId: sub.id, planId: plan.id, planName: plan.name }
        },
        tx
      );

      return sub;
    });
  }

  /** Same question changePlan() answers before committing — exposed so the UI can show it first. */
  async previewChangePlan(id: string, planId: string) {
    return this.prisma.runAsPlatform(async (tx) => {
      const existing = await tx.subscription.findUnique({ where: { id }, include: { plan: true } });
      if (!existing) throw new NotFoundException('Subscription not found');
      const newPlan = await tx.plan.findUnique({ where: { id: planId } });
      if (!newPlan) throw new NotFoundException('Plan not found');
      return this.appEntitlements.previewPlanChangeImpact(tx, existing.restaurantId, id, newPlan);
    });
  }

  async changePlan(id: string, planId: string, actor: PlatformUser, acknowledgeImpact = false) {
    return this.prisma.runAsPlatform(async (tx) => {
      const existing = await tx.subscription.findUnique({ where: { id }, include: { plan: true } });
      if (!existing) throw new NotFoundException('Subscription not found');

      const newPlan = await tx.plan.findUnique({ where: { id: planId } });
      if (!newPlan) throw new NotFoundException('Plan not found');
      if (newPlan.status !== 'ACTIVE') {
        throw new ConflictException(`${newPlan.name} is not an active plan and cannot be assigned`);
      }
      // One active subscription per product family (see assign()): an ordinary plan change
      // stays inside the current family (e.g. Restaurant Core -> Restaurant Pro). Moving a
      // subscription to a different family here used to silently create a second active
      // subscription in that family instead of being rejected like assign() already is —
      // a deliberate family migration needs its own reviewed transaction, not this endpoint.
      if (newPlan.productFamily !== existing.plan.productFamily) {
        throw new ConflictException(
          `${existing.plan.name} is a ${existing.plan.productFamily} plan; ${newPlan.name} is ${newPlan.productFamily}. ` +
          `Changing product family isn't supported from here — assign a new ${newPlan.productFamily} subscription instead.`
        );
      }

      // A downgrade used to silently disable apps active devices depend on, with no preview and
      // no acknowledgement — the first anyone heard of it was the device breaking.
      if (!acknowledgeImpact) {
        const impact = await this.appEntitlements.previewPlanChangeImpact(tx, existing.restaurantId, id, newPlan);
        if (impact.deviceImpact.length > 0) {
          const summary = impact.deviceImpact.map((d) => `${d.activeDevices} ${d.appCode} device${d.activeDevices === 1 ? '' : 's'}`).join(', ');
          throw new ConflictException(`This plan change will disable: ${summary}. Resend with acknowledgeImpact: true to confirm.`);
        }
      }

      const updated = await tx.subscription.update({ where: { id }, data: { planId }, include: { plan: true } });

      // Resync application access to the new tier's defaults. This is a
      // deliberate reset, not a merge: a downgrade must actually turn off
      // apps the new plan doesn't include (that's the whole point of
      // enforcing entitlements at all — see assertAppEnabled), and an
      // upgrade should light up the new apps automatically rather than
      // leaving the operator to remember to flip six switches by hand. A
      // restaurant-specific deviceQuota/config override on an existing row
      // is untouched either way (see ensureRowsForSubscription).
      await this.appEntitlements.ensureRowsForSubscription(tx, existing.restaurantId, id, newPlan.productFamily, newPlan.tier, undefined, newPlan.entitlements);

      await this.audit.log(
        {
          actorType: 'PLATFORM',
          actorId: actor.id,
          restaurantId: existing.restaurantId,
          action: 'SUBSCRIPTION_PLAN_CHANGED',
          category: 'SUBSCRIPTION',
          details: { subscriptionId: id, fromPlan: existing.plan.name, toPlan: newPlan.name }
        },
        tx
      );

      return updated;
    });
  }

  /**
   * Super Admin feature request: bulk plan/feature changes -- "move every restaurant on Kiosk
   * Standard to Kiosk Pro" instead of opening each one's Subscription tab individually. Reuses
   * changePlan() per restaurant so every side effect (entitlement resync, audit log) stays
   * identical to the single-restaurant flow; this only resolves which subscription row each
   * restaurant's change applies to, and keeps going past a restaurant that doesn't qualify instead
   * of failing the whole batch.
   */
  async bulkChangePlan(restaurantIds: string[], targetPlanId: string, actor: PlatformUser) {
    const targetPlan = await this.prisma.runAsPlatform((tx) => tx.plan.findUnique({ where: { id: targetPlanId } }));
    if (!targetPlan) throw new NotFoundException('Plan not found');

    const results: Array<{ restaurantId: string; status: 'changed' | 'skipped'; reason?: string }> = [];
    for (const restaurantId of restaurantIds) {
      const existing = await this.prisma.runAsPlatform((tx) =>
        tx.subscription.findFirst({
          where: {
            restaurantId,
            status: { in: ['TRIAL', 'ACTIVE', 'PAST_DUE'] },
            plan: { productFamily: targetPlan.productFamily }
          }
        })
      );
      if (!existing) {
        results.push({ restaurantId, status: 'skipped', reason: `No active ${targetPlan.productFamily} subscription` });
        continue;
      }
      if (existing.planId === targetPlanId) {
        results.push({ restaurantId, status: 'skipped', reason: 'Already on this plan' });
        continue;
      }
      try {
        // Bulk never auto-acknowledges device impact: a batch downgrade that would knock out
        // active devices skips that restaurant with a reason, same as any other disqualifying
        // condition here, rather than acknowledging on the operator's behalf sight unseen.
        await this.changePlan(existing.id, targetPlanId, actor);
        results.push({ restaurantId, status: 'changed' });
      } catch (err) {
        results.push({ restaurantId, status: 'skipped', reason: err instanceof Error ? err.message : 'Plan change failed' });
      }
    }
    return { changed: results.filter((r) => r.status === 'changed').length, skipped: results.filter((r) => r.status === 'skipped').length, results };
  }

  async renew(id: string, expiresAt: Date, actor: PlatformUser) {
    return this.prisma.runAsPlatform(async (tx) => {
      const existing = await tx.subscription.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException('Subscription not found');
      // Mirrors extend()'s own guard: a suspension is a deliberate admin action (for cause),
      // and renewing the expiry date must not silently undo it. Reactivate first, on purpose.
      if (existing.status === 'SUSPENDED') {
        throw new ConflictException('This subscription is suspended. Reactivate it first, then renew it.');
      }

      const updated = await tx.subscription.update({
        where: { id },
        data: { expiresAt, status: 'ACTIVE' },
        include: { plan: true }
      });

      await this.audit.log(
        {
          actorType: 'PLATFORM',
          actorId: actor.id,
          restaurantId: existing.restaurantId,
          action: 'SUBSCRIPTION_RENEWED',
          category: 'SUBSCRIPTION',
          details: { subscriptionId: id, expiresAt: expiresAt.toISOString() }
        },
        tx
      );

      return updated;
    });
  }

  /**
   * Adds `days` to the later of the current expiry and now. Unlike `renew` it does not
   * force the status to ACTIVE: a trial stays a trial, and a lapsed one is revived to what
   * it was (trial if it had a trial end, otherwise active). A suspended subscription must
   * be reactivated on purpose, not by an extension.
   *
   * PAST_DUE is revived too: the renewal scan flips an ACTIVE subscription to PAST_DUE once it is
   * 3+ days past expiry, and the terminals' device-auth guard only admits ACTIVE/TRIAL. Extending
   * such a subscription used to move the date but leave it PAST_DUE, so every terminal stayed
   * locked ("subscription expired") and the button looked like it did nothing. Paying an invoice
   * already revives PAST_DUE the same way (invoices.service.ts).
   */
  async extend(id: string, days: number, actor: PlatformUser) {
    return this.prisma.runAsPlatform(async (tx) => {
      const existing = await tx.subscription.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException('Subscription not found');
      if (existing.status === 'SUSPENDED') {
        throw new ConflictException('This subscription is suspended. Reactivate it first, then extend it.');
      }

      const addMs = days * 24 * 60 * 60 * 1000;
      const base = Math.max(existing.expiresAt.getTime(), Date.now());
      const expiresAt = new Date(base + addMs);
      const revivedStatus: SubscriptionStatus = existing.trialEndsAt ? 'TRIAL' : 'ACTIVE';

      const updated = await tx.subscription.update({
        where: { id },
        data: {
          expiresAt,
          ...(existing.status === 'EXPIRED' || existing.status === 'PAST_DUE' ? { status: revivedStatus } : {}),
          ...(existing.trialEndsAt ? { trialEndsAt: new Date(Math.max(existing.trialEndsAt.getTime(), Date.now()) + addMs) } : {})
        },
        include: { plan: true }
      });

      await this.audit.log(
        {
          actorType: 'PLATFORM',
          actorId: actor.id,
          restaurantId: existing.restaurantId,
          action: 'SUBSCRIPTION_EXTENDED',
          category: 'SUBSCRIPTION',
          details: {
            subscriptionId: id,
            days,
            previousExpiresAt: existing.expiresAt.toISOString(),
            expiresAt: expiresAt.toISOString(),
            previousStatus: existing.status
          }
        },
        tx
      );

      return updated;
    });
  }

  async setStatus(id: string, status: SubscriptionStatus, actor: PlatformUser) {
    return this.prisma.runAsPlatform(async (tx) => {
      const existing = await tx.subscription.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException('Subscription not found');
      if (existing.status === status) throw new ConflictException(`Subscription is already ${status}`);

      const updated = await tx.subscription.update({ where: { id }, data: { status }, include: { plan: true } });

      // Keep the restaurant in step: suspending its last running subscription suspends the restaurant, and reactivating a
      // subscription brings a suspended restaurant back (the owner and terminals follow the restaurant).
      if (status === 'SUSPENDED') {
        const running = await tx.subscription.count({ where: { restaurantId: existing.restaurantId, id: { not: id }, status: { in: ['ACTIVE', 'TRIAL', 'PAST_DUE'] } } });
        if (running === 0) await tx.restaurant.updateMany({ where: { id: existing.restaurantId, status: 'ACTIVE' }, data: { status: 'SUSPENDED' } });
      } else if (status === 'ACTIVE' || status === 'TRIAL') {
        await tx.restaurant.updateMany({ where: { id: existing.restaurantId, status: 'SUSPENDED' }, data: { status: 'ACTIVE' } });
      }

      await this.audit.log(
        {
          actorType: 'PLATFORM',
          actorId: actor.id,
          restaurantId: existing.restaurantId,
          action: `SUBSCRIPTION_${status}`,
          category: 'SUBSCRIPTION',
          details: { subscriptionId: id, previousStatus: existing.status }
        },
        tx
      );

      return updated;
    });
  }
}
