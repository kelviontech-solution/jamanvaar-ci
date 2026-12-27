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
