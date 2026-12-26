import { recordedOrderBalance, type Order, type ReceiptConfig, type ReceiptPaperSize } from '@jamanvaar/types';
import { billKind, wrapReceiptText } from './tax_rate';
import { splitTax } from './currency';
import { stripControlCharsForPrint } from './print_safety';
import { buildUpiPaymentUri } from './upi';
import { escPosQrBitmapBytes } from './escpos_qr';

/**
 * The one description of a restaurant bill. The printer bytes, the on-screen preview and the browser print
 * are all drawn from these blocks, so a layout change made here shows up in all of them together.
 */
export type ReceiptBlock =
  | { kind: 'logo'; url: string }
  | { kind: 'title'; text: string }
  | { kind: 'banner'; text: string }
  | { kind: 'line'; text: string }
  | { kind: 'gap' }
  | { kind: 'qr'; payload: string; caption: string };

/** Characters across one line in the printer's standard font. */
export function receiptColumns(paperSize: ReceiptPaperSize | undefined): number {
  return paperSize === '58mm' ? 32 : paperSize === '75mm' ? 42 : 48;
}

/** How a payment reads on a bill: a plain name, never the internal code. */
export function paymentLabelFor(method: string | undefined): string {
  switch (method) {
    case 'CASH':
    case 'CASH_AT_COUNTER':
      return 'CASH';
    case 'UPI':
    case 'UPI_QR':
      return 'UPI';
    case 'CARD':
    case 'CARD_TERMINAL':
      return 'CARD';
    case 'NET_BANKING':
      return 'NET BANKING';
    case 'WALLET':
      return 'WALLET';
    default:
      return method ? method.replace(/_/g, ' ') : 'NOT SPECIFIED';
  }
}

/** Amounts come from confirmed allocations; choosing a tender is not a collection. */
export function receiptPaymentSummary(order: Pick<Order, 'totalAmount' | 'paymentStatus' | 'paymentMethod' | 'paymentAllocationSummary'> & Partial<Pick<Order, 'orderStatus' | 'refundAmount'>>) {
  const balance = recordedOrderBalance(order);
  const collected = balance.collectedPaise, outstanding = balance.outstandingPaise;
  const confirmed = !['DRAFT', 'CANCELLED'].includes(order.orderStatus ?? '') && ['SUCCESS', 'PAID', 'REFUNDED', 'PARTIALLY_REFUNDED', 'REFUND_PENDING'].includes(order.paymentStatus || '');
  const label = outstanding > 0 ? (order.paymentMethod === 'CASH_AT_COUNTER' || order.paymentMethod === 'CASH' ? 'PAYMENT DUE AT COUNTER' : 'PAYMENT PENDING') : confirmed || collected > 0 ? 'PAID VIA' : 'PAYMENT STATUS';
  return { collected: collected / 100, outstanding: outstanding / 100, refunded: balance.refundedPaise / 100, label };
}

/** Printer-safe text: "₹" becomes "Rs." here, before any padding, so columns line up. The bullet is kept. */
function safe(text: string): string {
  return String(text ?? '').split('•').map(stripControlCharsForPrint).join('•').replace(/[\n\t]/g, ' ');
}

const money = (n: number | undefined) => `Rs.${Number.isInteger(n ?? 0) ? n ?? 0 : (n as number).toFixed(2)}`;

export function buildReceiptLayout(order: Order, config: Partial<ReceiptConfig> = {}, paperSize: ReceiptPaperSize = '80mm'): ReceiptBlock[] {
  const cols = receiptColumns(paperSize);
  const blocks: ReceiptBlock[] = [];
  const line = (text: string) => blocks.push({ kind: 'line', text });
  const rule = (ch: '-' | '=') => line(ch.repeat(cols));
  const center = (text: string) => {
    for (const part of wrapReceiptText(safe(text), cols)) line(' '.repeat(Math.max(0, Math.floor((cols - part.length) / 2))) + part);
  };
  const row = (left: string, right: string) => {
    const l = safe(left), r = safe(right);
    if (l.length + r.length < cols || !r) {
      line(r ? l + ' '.repeat(cols - l.length - r.length) + r : l.slice(0, cols));
      return;
    }
    const parts = wrapReceiptText(l, cols - r.length - 1);
    line(parts[0] + ' '.repeat(Math.max(1, cols - parts[0].length - r.length)) + r);
    for (const part of parts.slice(1)) line(part);
  };

  const bill = billKind({ gstin: config.gstin, taxAmount: order.taxAmount, compositionScheme: config.compositionScheme });
  if (config.logoUrl) blocks.push({ kind: 'logo', url: config.logoUrl });
  if (config.restaurantName) blocks.push({ kind: 'title', text: safe(config.restaurantName.toUpperCase()) });
  if (config.address) center(config.address);
  if (config.phone) center(`Phone: ${config.phone}`);
  if (order.orderType === 'TAKEAWAY' || order.orderType === 'DELIVERY') blocks.push({ kind: 'banner', text: 'PARCEL' });
  center(config.gstin ? `GSTIN: ${config.gstin}` : 'GSTIN: Not registered');
  if (config.fssaiNumber) center(`FSSAI Lic: ${config.fssaiNumber}`);
  if (bill.declaration) {
    center(bill.title);
    center(bill.declaration);
  }

  rule('=');
  const created = new Date(order.createdAt);
  const type = (order.orderType || '').replace(/_/g, ' ');
  row(`INVOICE: ${order.orderNumber}`, `TOKEN: #${order.tokenNumber}`);
  row(`DATE: ${created.toLocaleDateString('en-IN')}`, `TIME: ${created.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`);
  row(`CASHIER: ${order.cashierName || order.captainName || 'Unassigned'}`, order.tableNumber ? `TABLE: ${order.tableNumber}` : `TYPE: ${type}`);
  // A parcel already says so in the banner; a dine-in bill with a table still names its type.
  if (order.tableNumber && order.orderType !== 'TAKEAWAY' && order.orderType !== 'DELIVERY') center(`TYPE: ${type}`);
  if (order.customerName) row(`GUEST: ${order.customerName}`, order.customerPhone || '');
  rule('-');
  row('ITEM', 'QTY    AMT');
  rule('-');

  (order.items || []).forEach((item, index) => {
    if (index > 0) blocks.push({ kind: 'gap' });
    row(item.name, `${item.quantity} x ${money(item.unitPrice)}`);
    for (const m of item.modifiers || []) row(`  + ${m.optionName} (${m.priceDelta > 0 ? `+${money(m.priceDelta)}` : 'Free'})`, '');
    if (item.specialInstructions) for (const part of wrapReceiptText(safe(`Note: ${item.specialInstructions}`), cols - 2)) line(`  ${part}`);
  });

  rule('-');
  row('Subtotal:', money(order.subtotal));
  if ((order.discountAmount || 0) > 0) row('Discount:', `-${money(order.discountAmount)}`);
  if (order.loyaltyPointsRedeemed) {
    row('Loyalty points used:', String(order.loyaltyPointsRedeemed));
    if (order.loyaltyRedemption) row(order.loyaltyRedemption.name, '');
  }
  if (order.loyaltyPointsEarned !== undefined) row('Loyalty points earned:', String(order.loyaltyPointsEarned));
  if ((order.taxAmount || 0) > 0) {
    if (config.showTaxBreakup === false) row('GST:', `Rs.${order.taxAmount.toFixed(2)}`);
    else {
      const taxable = Math.max(0, (order.subtotal || 0) - (order.discountAmount || 0));
      const rate = (amount: number) => (taxable && amount ? String(Math.round((amount / taxable) * 10000) / 100) : '0');
      const cgst = order.cgstAmount ?? splitTax(order.taxAmount || 0).cgst;
      const sgst = order.sgstAmount ?? splitTax(order.taxAmount || 0).sgst;
      row(`CGST (${rate(cgst)}%):`, `Rs.${cgst.toFixed(2)}`);
      row(`SGST (${rate(sgst)}%):`, `Rs.${sgst.toFixed(2)}`);
    }
  }
  if (order.roundOffAmount) row('Round Off:', `${order.roundOffAmount > 0 ? '+' : ''}${money(order.roundOffAmount)}`);
  rule('=');
  row('GRAND TOTAL:', money(order.totalAmount));
  rule('=');

  const payment = receiptPaymentSummary(order);
  line(payment.label);
  row('Payment Method:', paymentLabelFor(order.paymentMethod));
  if (order.paymentTransactionId && paymentLabelFor(order.paymentMethod) !== 'CASH') row('Payment ref:', order.paymentTransactionId);
  row('Amount collected:', payment.collected.toFixed(2));
  if (payment.refunded > 0) row('Refunded:', payment.refunded.toFixed(2));
  row('Balance due:', payment.outstanding.toFixed(2));
  rule('-');
  center(config.thankYouMessage || 'Thank you for dining with us!');
  if (config.footerMessage) center(config.footerMessage);
  center({ BILL: '*** End of Bill ***', 'TAX INVOICE': '*** End of Tax Invoice ***', 'BILL OF SUPPLY': '*** End of Bill of Supply ***' }[bill.title]);

  if (config.showUpiQrOnReceipt && config.upiId) {
    blocks.push({
      kind: 'qr',
      payload: buildUpiPaymentUri({ vpa: config.upiId, payeeName: config.upiPayeeName || config.restaurantName || 'Restaurant', amount: order.totalAmount ?? 0 }),
      caption: 'Scan to pay via UPI'
    });
  }
  return blocks;
}

/** The bill as plain text, for the saved receipt record and the print queue. */
export function receiptLayoutToText(blocks: ReceiptBlock[]): string {
  return blocks
    .map((b) => (b.kind === 'line' || b.kind === 'title' || b.kind === 'banner' ? b.text : ''))
    .filter(Boolean)
    .join('\n');
}

function concatBytes(chunks: Array<Uint8Array | number[]>): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * ESC/POS bytes for one bill, ending in a partial cut. Sending this followed by a kitchen ticket's bytes in
 * one job leaves the two slips hanging together, to be torn apart when needed.
 */
export function receiptLayoutToEscPos(blocks: ReceiptBlock[], paperSize: ReceiptPaperSize = '80mm', logoRaster?: Uint8Array | null): Uint8Array {
  const cols = receiptColumns(paperSize);
  const encoder = new TextEncoder();
  // The bullet is 0xF9 in the printer's default code page.
  const text = (value: string) => {
    const parts = value.split('•').map((p) => encoder.encode(p));
    return concatBytes(parts.flatMap((p, i) => (i ? [[0xf9], p] : [p])));
  };
  const centerOn = [0x1b, 0x61, 0x01], leftOn = [0x1b, 0x61, 0x00];
  const boldOn = [0x1b, 0x45, 0x01], boldOff = [0x1b, 0x45, 0x00];
  const chunks: Array<Uint8Array | number[]> = [[0x1b, 0x40]];

  for (const block of blocks) {
    if (block.kind === 'logo') {
      if (logoRaster) chunks.push(centerOn, logoRaster, [0x0a], leftOn);
    } else if (block.kind === 'title') {
      const wide = block.text.length <= cols / 2;
      chunks.push(centerOn, boldOn, [0x1d, 0x21, wide ? 0x11 : 0x01]);
      for (const part of wrapReceiptText(block.text, wide ? cols / 2 : cols)) chunks.push(text(part), [0x0a]);
      chunks.push([0x1d, 0x21, 0x00], boldOff, leftOn);
    } else if (block.kind === 'banner') {
      const label = block.text.padStart(Math.floor((cols + block.text.length) / 2)).padEnd(cols);
      chunks.push([0x1d, 0x42, 0x01], boldOn, [0x1d, 0x21, 0x01], text(label), [0x0a], [0x1d, 0x21, 0x00], boldOff, [0x1d, 0x42, 0x00]);
    } else if (block.kind === 'line') {
      const strong = block.text.startsWith('GRAND TOTAL:');
      chunks.push(...(strong ? [boldOn, text(block.text), boldOff] : [text(block.text)]), [0x0a]);
    } else if (block.kind === 'gap') {
      chunks.push([0x1b, 0x4a, 0x08]);
    } else {
      chunks.push(centerOn, [0x0a], escPosQrBitmapBytes(block.payload, cols < 48 ? 5 : 6), text(block.caption), [0x0a], leftOn);
    }
  }
  chunks.push([0x0a, 0x0a, 0x0a], [0x1d, 0x56, 0x42, 0x00]);
  return concatBytes(chunks);
}

/**
 * The restaurant's logo as a 1-bit raster (GS v 0). Needs a browser canvas; returns null when there is none or
 * the picture cannot be read, so a bill is never held up by its logo.
 */
export async function loadLogoRaster(url: string, maxWidth = 320, maxHeight = 160): Promise<Uint8Array | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return null;
  const image = new Image();
  image.crossOrigin = 'anonymous';
  const loaded = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 3000);
    image.onload = () => { clearTimeout(timer); resolve(true); };
    image.onerror = () => { clearTimeout(timer); resolve(false); };
    image.src = url;
  });
  if (!loaded || !image.width || !image.height) return null;
  try {
    const scale = Math.min(maxWidth / image.width, maxHeight / image.height);
    const width = Math.max(8, Math.floor((image.width * scale) / 8) * 8);
    const height = Math.max(1, Math.round(image.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height).data;
    const bytesPerRow = width / 8;
    const bits = new Uint8Array(bytesPerRow * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        if (pixels[i] * 0.299 + pixels[i + 1] * 0.587 + pixels[i + 2] * 0.114 < 160) bits[y * bytesPerRow + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
    return concatBytes([[0x1d, 0x76, 0x30, 0x00, bytesPerRow & 0xff, bytesPerRow >> 8, height & 0xff, height >> 8], bits]);
  } catch {
    return null; // a remote picture without permission to read its pixels
  }
}
