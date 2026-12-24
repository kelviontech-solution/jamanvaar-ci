import { Prisma, SyncedOrder } from '@prisma/client';
import { nextSyncSequence } from '../../common/sync-sequence';
import { isValidIndianPhone, normalizeIndianPhone } from '../../common/validation/phone';
import { CustomerAccount, initializeLoyaltyLedger, refreshLoyaltyBalance } from '../entity-sync/customer-loyalty-merge';

/** Same welcome balance a profile gets when POS or the CRM creates it (CustomerRepository.getOrCreateAccount). */
const WELCOME_POINTS = 50;
const CANCELLED = ['CANCELLED', 'VOID', 'VOIDED'];

type Tx = Prisma.TransactionClient;
interface Rate { earnPoints: number; perRupeesSpent: number; enabled: boolean; minBillToEarn: number }
interface Tier { minLifetimeSpend: number; pointsMultiplier: number }

function readRate(payload: unknown): Rate {
  const p = (payload ?? {}) as Record<string, unknown>;
  const earnPoints = typeof p.earnPoints === 'number' && Number.isFinite(p.earnPoints) && p.earnPoints >= 0 ? p.earnPoints : 1;
  const perRupeesSpent = typeof p.perRupeesSpent === 'number' && Number.isFinite(p.perRupeesSpent) && p.perRupeesSpent > 0 ? p.perRupeesSpent : 10;
  const minBillToEarn = typeof p.minBillToEarn === 'number' && Number.isFinite(p.minBillToEarn) && p.minBillToEarn > 0 ? p.minBillToEarn : 0;
  return { earnPoints, perRupeesSpent, enabled: p.enabled !== false && p.deleted !== true, minBillToEarn };
}

/**
 * A kiosk is a public device: it may neither read nor write customer records (entity-authority.ts), so it cannot
 * book loyalty itself. The guest's typed phone number travels on the order instead, and the points are booked here,
 * once, when the order is fully paid, using the restaurant's own earn rate and tiers -- the same rule POS applies
 * (CustomerRepository.earnPointsForOrder). The event key `earn:<orderId>` is the same one POS would use, so a
 * device that later merges this customer can never count it twice. A refund takes back the matching share of the
 * points (spend and visits are reversed by the device that books the refund, exactly as for a POS order).
 */
export async function reconcileKioskLoyalty(
  tx: Tx,
  order: SyncedOrder,
  balance: { collectedPaise: number; refundedPaise: number }
): Promise<void> {
  if (order.source !== 'KIOSK') return;
  const meta = (order.meta as Record<string, unknown> | null) ?? {};
  const rawPhone = typeof meta.customerPhone === 'string' ? meta.customerPhone : '';
  if (!rawPhone || !isValidIndianPhone(rawPhone)) return;
  const phone = normalizeIndianPhone(rawPhone);
  const paid = balance.collectedPaise >= order.totalAmount && order.totalAmount > 0 && !CANCELLED.includes(order.status);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'entity:' + order.restaurantId}))`;
  const key = (entityType: string, externalId: string) => ({ restaurantId_entityType_externalId: { restaurantId: order.restaurantId, entityType, externalId } });
  const row = await tx.syncedEntity.findUnique({ where: key('CUSTOMER', phone) });
  const existing = row?.payload as unknown as CustomerAccount | undefined;
  if (existing && (existing as { deleted?: unknown }).deleted === true && !paid) return;
  const at = new Date().toISOString();
  const earnKey = 'earn:' + order.externalOrderId;

  let account: CustomerAccount;
  if (existing && (existing as { deleted?: unknown }).deleted !== true) {
    account = structuredClone(existing);
  } else {
    if (!paid) return; // only a real, paid visit creates a profile
    account = { phone, name: typeof meta.customerName === 'string' && meta.customerName.trim() ? meta.customerName.trim().slice(0, 120) : 'Valued Guest', loyaltyPoints: WELCOME_POINTS, favoriteItemIds: [], recentOrderIds: [], createdAt: at };
  }
  initializeLoyaltyLedger(account);
  refreshLoyaltyBalance(account);
  const ledger = account.loyaltyLedger!;
  let changed = !existing || (existing as { deleted?: unknown }).deleted === true;

  if (paid && !ledger[earnKey]) {
    const settings = await tx.syncedEntity.findUnique({ where: key('LOYALTY_PROGRAM_SETTINGS', 'default'), select: { payload: true } });
    const rate = readRate(settings?.payload);
    const tierRows = await tx.syncedEntity.findMany({ where: { restaurantId: order.restaurantId, entityType: 'LOYALTY_TIER' }, select: { payload: true } });
    const tiers: Tier[] = tierRows
      .map((t) => t.payload as Record<string, unknown>)
      .filter((t) => t && t.deleted !== true && typeof t.minLifetimeSpend === 'number')
      .map((t) => ({ minLifetimeSpend: t.minLifetimeSpend as number, pointsMultiplier: typeof t.pointsMultiplier === 'number' && t.pointsMultiplier > 0 ? t.pointsMultiplier : 1 }))
      .sort((a, b) => a.minLifetimeSpend - b.minLifetimeSpend);
    const totalRupees = order.totalAmount / 100;
    const tier = tiers.filter((t) => (account.totalSpend ?? 0) + totalRupees >= t.minLifetimeSpend).pop();
    const base = rate.enabled && totalRupees >= rate.minBillToEarn ? Math.floor(totalRupees / rate.perRupeesSpent) * rate.earnPoints : 0;
    ledger[earnKey] = { points: Math.max(0, Math.floor(base * (tier?.pointsMultiplier ?? 1))), spend: totalRupees, visits: 1, at };
    account.recentOrderIds = [order.externalOrderId, ...(account.recentOrderIds ?? []).filter((id) => id !== order.externalOrderId)].slice(0, 20);
    (account as Record<string, unknown>).lastVisitAt = at;
    changed = true;
  }

  const earned = ledger[earnKey];
  if (earned && earned.points > 0 && balance.refundedPaise > 0) {
    const prefix = 'kiosk-refund-earned:' + order.externalOrderId + ':';
    const reversed = Object.entries(ledger).filter(([k]) => k.startsWith(prefix)).reduce((n, [, e]) => n - e.points, 0);
    const target = Math.floor(earned.points * Math.min(1, balance.refundedPaise / Math.max(1, order.totalAmount)));
    const refundKey = prefix + balance.refundedPaise;
    if (target > reversed && !ledger[refundKey]) {
      ledger[refundKey] = { points: -(target - reversed), spend: 0, visits: 0, at };
      changed = true;
    }
  }

  if (!changed) return;
  refreshLoyaltyBalance(account);
  account.updatedAt = at;
  const seq = await nextSyncSequence(tx, order.restaurantId);
  const payload = account as unknown as Prisma.InputJsonValue;
  if (row) {
    await tx.syncedEntity.update({ where: { id: row.id }, data: { payload, syncVersion: { increment: 1 }, seq } });
  } else {
    await tx.syncedEntity.create({ data: { restaurantId: order.restaurantId, deviceId: order.deviceId, entityType: 'CUSTOMER', externalId: phone, payload, seq } });
  }
}
