import { Prisma } from '@prisma/client';

/** Words a composition-scheme restaurant must print at the top of every bill (CGST Rules, rule 5(1)(f)). */
export const COMPOSITION_DECLARATION = 'Composition taxable person, not eligible to collect tax on supplies';

/** GST allows a bill number of at most 16 characters (CGST Rules, rule 46(b)). */
export const MAX_BILL_NUMBER = 16;

/** 20261225 -> "6CP": last digit of the year, then month and day in base 36. Mirrors packages/database/src/number_allocator.ts. */
const compactDate = (businessDate: string): string =>
  businessDate[3] + Number(businessDate.slice(4, 6)).toString(36).toUpperCase() + Number(businessDate.slice(6, 8)).toString(36).toUpperCase();

/** Branch code in at most 6 letters/digits. A shortened code carries a hash, so two similar branch codes stay different. */
export function shortBranchCode(code: string): string {
  const upper = code.toUpperCase();
  if (/^[A-Z0-9]{1,6}$/.test(upper)) return upper;
  let hash = 7;
  for (const ch of upper) hash = (hash * 31 + ch.charCodeAt(0)) % 46656;
  return upper.replace(/[^A-Z0-9]/g, '').slice(0, 3) + hash.toString(36).toUpperCase().padStart(3, '0');
}

/** Bill number for an order the server itself creates, e.g. "AHD-6CP-Q12": never repeats on another day or in another branch. */
export const serverBillNumber = (branchCode: string, businessDate: string, series: string, n: number): string =>
  `${shortBranchCode(branchCode)}-${compactDate(businessDate)}-${series}${n}`;

/** The number printed on the paper bill; older orders without one keep the shortened reference they have always shown. */
export function printedBillNumber(meta: unknown, externalOrderId: string): string {
  const stored = (meta as Record<string, unknown> | null | undefined)?.orderNumber;
  return typeof stored === 'string' && stored.trim() ? stored.trim() : externalOrderId.slice(-10).toUpperCase();
}

/** True when the restaurant's default tax setting is "Composition scheme". */
export async function isCompositionRestaurant(tx: Prisma.TransactionClient, restaurantId: string): Promise<boolean> {
  const rows = await tx.syncedEntity.findMany({ where: { restaurantId, entityType: 'TAX_GROUP' }, select: { payload: true } });
  const active = rows
    .map((r) => r.payload as Record<string, unknown> | null)
    .filter((p): p is Record<string, unknown> => !!p && p.deleted !== true && p.isActive !== false);
  const standard = active.find((p) => p.isDefault === true) ?? (active.length === 1 ? active[0] : undefined);
  return standard?.isComposition === true;
}
