import { describe, it, expect } from 'vitest';
import { PosPrinterService } from '../printerService';
import { Order } from '@jamanvaar/types';

function makeOrder(overrides: Partial<Order>): Order {
  return {
    id: 'order-1',
    orderNumber: 'MAIN-TEST-001',
    tokenNumber: '1',
    restaurantId: 'r1',
    outletId: 'o1',
    kioskId: 'k1',
    sessionId: 's1',
    idempotencyKey: 'idem-1',
    orderType: 'DINE_IN',
    items: [],
    subtotal: 100,
    discountAmount: 0,
    cgstAmount: 2.5,
    sgstAmount: 2.5,
    taxAmount: 5,
    serviceChargeAmount: 0,
    tipAmount: 0,
    roundOffAmount: 0,
    totalAmount: 105,
    paymentMethod: 'CASH',
    paymentStatus: 'SUCCESS',
    orderStatus: 'COMPLETED',
    estimatedWaitMinutes: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides
  } as Order;
}

describe('JAMANVAAR POS — printed receipt shows its order type', () => {
  // Follow-up from the pasted thermal-receipt photo: a dine-in bill with a table number printed
  // only "TABLE: TT1" and never said DINE-IN anywhere on the paper -- the only receipts that ever
  // named their type were takeaway/delivery, because a table number used to replace that slot
  // entirely instead of sitting alongside it.
  it('prints TYPE: DINE IN on a dine-in bill, alongside its table number', () => {
    const text = PosPrinterService.generateReceiptText(makeOrder({ orderType: 'DINE_IN', tableNumber: 'TT1' }));
    expect(text).toContain('TABLE: TT1');
    expect(text).toContain('TYPE: DINE IN');
  });

  it('still prints the order type for takeaway and delivery, which never had a table to steal the slot', () => {
    expect(PosPrinterService.generateReceiptText(makeOrder({ orderType: 'TAKEAWAY' }))).toContain('TYPE: TAKEAWAY');
    expect(PosPrinterService.generateReceiptText(makeOrder({ orderType: 'DELIVERY' }))).toContain('TYPE: DELIVERY');
  });

  // The reverse-ink "PARCEL" banner is built from real ESC/POS bytes (GS B 1 / GS B 0), not a
  // marker inside the printed text -- it must appear in the bytes actually sent to the printer
  // for a Takeaway/Delivery order, and never for Dine-In.
  describe('reverse-ink PARCEL banner on the actual printed bytes', () => {
    const wrap = (PosPrinterService as unknown as { wrapEscPos: (text: string, qrPayload?: string, parcelBanner?: boolean) => Uint8Array }).wrapEscPos.bind(PosPrinterService);
    const containsReverseOn = (bytes: Uint8Array) => {
      for (let i = 0; i < bytes.length - 2; i++) if (bytes[i] === 0x1d && bytes[i + 1] === 0x42 && bytes[i + 2] === 0x01) return true;
      return false;
    };
    const asText = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

    it('includes the reverse-video command and the word PARCEL when asked for', () => {
      const bytes = wrap('body text', undefined, true);
      expect(containsReverseOn(bytes)).toBe(true);
      expect(asText(bytes)).toContain('PARCEL');
    });

    it('omits the reverse-video command entirely when not a parcel order', () => {
      const bytes = wrap('body text', undefined, false);
      expect(containsReverseOn(bytes)).toBe(false);
      expect(asText(bytes)).not.toContain('PARCEL');
    });
  });
});
