import { Prisma } from '@prisma/client';
import { normalizeIndianPhone } from '../../common/validation/phone';

/** Over ₹500, or over a quarter of the bill, needs a manager. */
export function isHighDiscount(discountPaise: number, bill: { subtotal: number; taxAmount: number; items: unknown[] }): boolean {
  if (discountPaise > 50_000) return true;
  // With prices that include GST the subtotal is stored without the tax, so an allowed 25% off looked like 25.9%.
  // The dishes' own prices are the real base, never counted as more than subtotal + tax.
  const dishes = (bill.items as Array<{ lineTotal?: number }>).reduce((sum, line) => sum + (Number(line?.lineTotal) || 0), 0);
  const base = Math.max(bill.subtotal, Math.min(dishes, bill.subtotal + bill.taxAmount));
  return base > 0 && discountPaise > base * 0.25 + 1; // one paisa for rounding
}

/**
 * A loyalty reward is a discount the owner already approved by adding it to the rewards catalogue, so a cashier may give it.
 * That holds only when the whole discount is that reward, at the catalogue's price, for a guest whose points paid for it.
 */
export async function isCatalogueReward(tx: Prisma.TransactionClient, restaurantId: string, orderId: string, discountPaise: number, meta: unknown): Promise<boolean> {
  const { loyaltyRedemption: used, customerPhone } = (meta ?? {}) as { loyaltyRedemption?: { rewardId: string; pointsCost: number; discountAmount?: number }; customerPhone?: string };
  if (!used || !customerPhone || !(used.pointsCost > 0) || Math.round((used.discountAmount ?? 0) * 100) !== discountPaise) return false;
  const rows = await tx.syncedEntity.findMany({
    where: { restaurantId, OR: [
      { entityType: 'LOYALTY_REWARD', externalId: used.rewardId },
      { entityType: 'LOYALTY_PROGRAM_SETTINGS' },
      { entityType: 'CUSTOMER', externalId: { in: [customerPhone, normalizeIndianPhone(customerPhone)] } }
    ] },
    select: { entityType: true, payload: true }
  });
  const live = (type: string) => rows.map((row) => ({ type: row.entityType, p: row.payload as any })).filter((row) => row.type === type && row.p?.deleted !== true).map((row) => row.p);
  const [reward] = live('LOYALTY_REWARD');
  const [settings] = live('LOYALTY_PROGRAM_SETTINGS');
  if (!reward || reward.pointsCost !== used.pointsCost) return false;
  if (discountPaise > Math.round((reward.discountAmount ?? (reward.id === 'reward-100off' ? 100 : 0)) * 100)) return false;
  if (settings?.redemptionApprovalAbovePoints > 0 && used.pointsCost > settings.redemptionApprovalAbovePoints) return false; // the owner wants a manager here
  // Points already taken for this very bill, or a reward still on offer that the guest can afford.
  const onOffer = settings?.enabled !== false && reward.isActive === true && !(reward.expiresAt && Date.parse(reward.expiresAt) <= Date.now());
  return live('CUSTOMER').some((guest) => guest.loyaltyLedger?.[`redeem:${orderId}`]?.points === -used.pointsCost || (onOffer && (guest.loyaltyPoints ?? 0) >= used.pointsCost));
}

type CouponRecord = { deleted?: boolean; isActive?: boolean; customerPhone?: string; discountType?: string; discountValue?: number; maxDiscountAmount?: number; minOrderValue?: number; usageLimit?: number; usageCount?: number; validFrom?: string; validUntil?: string };
const DAY = 86_400_000;

/** What this coupon takes off, in paise, worked out the way the kiosk does (calculateCart). 0 when it did not apply at that time. */
const lastTen = (phone: string | null | undefined) => (phone ?? '').replace(/\D/g, '').slice(-10);

function couponPaise(coupon: CouponRecord, dishes: number, orderedAt: number, guestPhone?: string | null): number {
  if (coupon.deleted === true || coupon.isActive !== true || dishes < Math.round((coupon.minOrderValue ?? 0) * 100)) return 0;
  // A coupon made for one customer counts only on that customer's own order.
  if (coupon.customerPhone && lastTen(coupon.customerPhone) !== lastTen(guestPhone)) return 0;
  // An hour's grace: the guest may enter a coupon just before midnight and order just after.
  if ((coupon.validFrom && orderedAt < Date.parse(coupon.validFrom)) || (coupon.validUntil && orderedAt > Date.parse(coupon.validUntil) + DAY / 24)) return 0;
  // The kiosk counts this order's own use before the order arrives, so "used up" here may be this very order.
  if (coupon.usageLimit && (coupon.usageCount ?? 0) > coupon.usageLimit) return 0;
  const value = Number(coupon.discountValue) || 0;
  const off = coupon.discountType === 'PERCENTAGE' ? Math.round((dishes * value) / 100) : Math.round(value * 100);
  return Math.min(dishes, coupon.discountType === 'PERCENTAGE' && coupon.maxDiscountAmount ? Math.min(off, Math.round(coupon.maxDiscountAmount * 100)) : off);
}

/**
 * A self-order kiosk has no manager to ask, and a coupon is a discount the owner already approved. Its discount is accepted
 * when it adds up exactly from what a kiosk can give: one live coupon, a catalogue reward, and the 10% staff discount.
 * Kiosks do not say which coupon was used, so every live one is tried. Anything that does not add up still needs a manager.
 */
export async function isKioskOffer(
  tx: Prisma.TransactionClient,
  restaurantId: string,
  order: { externalOrderId: string; discountAmount: number; subtotal: number; items: Array<{ lineTotal?: number }>; updatedAt: string; meta?: unknown; customerPhone?: string | null }
): Promise<boolean> {
  const meta = (order.meta ?? {}) as { createdAt?: string; loyaltyRedemption?: { discountAmount?: number } };
  const dishes = order.items.reduce((sum, line) => sum + (Number(line.lineTotal) || 0), 0);
  // An order taken offline is judged by when it was placed, but a kiosk clock cannot reach back further than a week.
  const now = Date.now();
  const placed = Date.parse(meta.createdAt ?? '') || Date.parse(order.updatedAt) || now;
  const orderedAt = Math.min(now, Math.max(placed, now - 7 * DAY));
  const coupons = await tx.syncedEntity.findMany({ where: { restaurantId, entityType: 'COUPON' }, select: { payload: true } });
  const couponParts = [0, ...coupons.map((row) => couponPaise(row.payload as CouponRecord, dishes, orderedAt, order.customerPhone ?? (meta as { customerPhone?: string }).customerPhone)).filter((off) => off > 0)];
  const claimedReward = Math.round((meta.loyaltyRedemption?.discountAmount ?? 0) * 100);
  const reward = claimedReward > 0 && (await isCatalogueReward(tx, restaurantId, order.externalOrderId, claimedReward, meta)) ? claimedReward : 0;
  const staff = Math.round(order.subtotal / 1000) * 100; // 10% to the nearest rupee
  return couponParts.some((coupon) => (coupon > 0 || reward > 0) && [0, staff].some((extra) => Math.abs(order.discountAmount - coupon - reward - extra) <= 1));
}
