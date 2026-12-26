import { describe, expect, it } from 'vitest';
import { buildReceiptLayout, receiptLayoutToEscPos, receiptLayoutToText } from '../packages/utils/src/receipt_layout';
import { buildThermalReceiptHtml } from '../packages/ui/src/ThermalReceiptView';
import type { Order } from '@jamanvaar/types';

const item = (name: string, unitPrice: number) => ({ name, quantity: 1, unitPrice, totalPrice: unitPrice, modifiers: [{ optionName: 'Regular', priceDelta: 0 }] });
const order = {
  id: 'o1', orderNumber: 'MAIN-6CP-205', tokenNumber: '105', orderType: 'TAKEAWAY', tableNumber: 'TT6', cashierName: 'Manager',
  items: [item('Paneer Tikka Pizza', 229), item('Farmhouse Pizza', 199), item('Peri Peri Paneer Pizza', 249)],
  subtotal: 644.76, discountAmount: 0, taxAmount: 32.24, cgstAmount: 16.12, sgstAmount: 16.12, roundOffAmount: 0, totalAmount: 677,
  paymentMethod: 'CASH', paymentStatus: 'SUCCESS', orderStatus: 'COMPLETED', createdAt: '2026-12-25T12:45:00.000Z'
} as unknown as Order;
const config = { restaurantName: 'Newwwwwz', thankYouMessage: 'Thank you for dining at NEWWWWWZ! Please visit again.', footerMessage: 'Freshly Prepared • Zero Preservatives • Pure Heritage Taste', upiId: 'shop@upi', showUpiQrOnReceipt: true };
const find = (bytes: Uint8Array, seq: number[]) => bytes.reduce<number[]>((at, _, i) => (seq.every((b, j) => bytes[i + j] === b) ? [...at, i] : at), []);

describe('one bill layout for preview and printer', () => {
  const blocks = buildReceiptLayout(order, config, '80mm');
  const text = receiptLayoutToText(blocks);

  it('fills the full 80mm width and never overflows it', () => {
    expect(blocks.filter((b) => b.kind === 'line').every((b) => b.kind === 'line' && b.text.length <= 48)).toBe(true);
    expect(text).toContain('INVOICE: MAIN-6CP-205'.padEnd(37) + 'TOKEN: #105');
    expect(text).toContain('1 x Rs.229');
    expect(text).toContain('GRAND TOTAL:' + ' '.repeat(30) + 'Rs.677');
    expect(blocks.some((b) => b.kind === 'banner' && b.text === 'PARCEL')).toBe(true);
  });

  it('prints every line the preview page shows', () => {
    const html = buildThermalReceiptHtml(order, '80mm', config);
    const printed = new TextDecoder().decode(receiptLayoutToEscPos(blocks, '80mm'));
    for (const block of blocks) {
      if (block.kind !== 'line' || block.text.includes('•')) continue;
      expect(printed).toContain(block.text);
      expect(html).toContain(block.text.replace(/'/g, '&#39;'));
    }
  });

  it('ends a bill in a partial cut, so a ticket sent after it stays attached', () => {
    const bytes = receiptLayoutToEscPos(blocks, '80mm');
    expect(find(bytes, [0x1d, 0x56, 0x42, 0x00])).toEqual([bytes.length - 4]);
  });
});
