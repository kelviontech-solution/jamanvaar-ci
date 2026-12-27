import type { DiningTable, KOTRecord, Order } from '@jamanvaar/types';
import { kitchenRank } from './kitchen_status';

/**
 * Payment and table availability are separate facts. A guest may pay while the food is still being cooked; the table
 * must not be offered to the next party until that food is served and someone says the table is ready.
 */

/** True while a kitchen ticket for this order still has a dish that has not been served. */
export function hasKitchenWorkPending(order: Pick<Order, 'id' | 'items'>, kots: KOTRecord[]): boolean {
  if (!kots.some((k) => k.orderId === order.id && k.status !== 'SERVED' && k.status !== 'CANCELLED')) return false;
  return order.items.some((line) => kitchenRank(line.kitchenStatus) < kitchenRank('SERVED'));
}

/**
 * What a table becomes once its bill is paid. With food still due it stays with the paid order, in the CLEANING
 * ("not ready for new guests") state, until staff release it; otherwise it is free straight away.
 */
export function freeTableAfterPayment(table: DiningTable, order: Order, kots: KOTRecord[]): void {
  if (order.orderStatus !== 'CANCELLED' && hasKitchenWorkPending(order, kots)) {
    table.status = 'CLEANING';
    table.currentOrderId = order.id;
    return;
  }
  table.status = 'AVAILABLE';
  table.currentOrderId = undefined;
  table.currentGuests = undefined;
  table.openedById = undefined;
  table.openedByName = undefined;
}

/** A paid table waiting for staff to confirm it is ready for the next guests. */
export function isPaidTableAwaitingRelease(table: DiningTable, order: Order | null | undefined): boolean {
  return table.status === 'CLEANING' && !!order && order.paymentStatus === 'SUCCESS';
}

/**
 * How a paid bill whose food is still due should read, so it is not mistaken for a finished one. `orderStatus` keeps
 * its meaning for reports and sync; this is for the screens. Null when there is nothing to add.
 */
export function paidKitchenLabel(order: Order, kots: KOTRecord[]): 'Paid · Cooking' | 'Paid · Ready to serve' | null {
  if (order.paymentStatus !== 'SUCCESS' || order.orderStatus === 'CANCELLED' || order.orderStatus === 'REFUNDED') return null;
  if (!hasKitchenWorkPending(order, kots)) return null;
  return order.items.every((line) => kitchenRank(line.kitchenStatus) >= kitchenRank('READY')) ? 'Paid · Ready to serve' : 'Paid · Cooking';
}
