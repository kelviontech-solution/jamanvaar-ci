import React from 'react';
import { Order, ReceiptConfig, KOTRecord, recordedOrderBalance } from '@jamanvaar/types';
import { billKind, formatDate, formatTime, splitTax, buildUpiPaymentUri, generateQrDataUrl } from '@jamanvaar/utils';
import { JAMANVAAR_LOGOS } from './assets';
import 'lucide-react';

export interface ThermalReceiptViewProps {
  order: Order;
  config?: Partial<ReceiptConfig>;
  paperSize?: '80mm' | '75mm' | '58mm';
  onPrint?: () => void | Promise<void>;
  onWhatsApp?: () => void | Promise<void>;
  onDownload?: () => void | Promise<void>;
  showActions?: boolean;
  className?: string;
}

// B2-023: a kiosk order's `kioskId` is the real activation UUID (needed internally for device
// tracking), which used to print verbatim on the guest's own receipt ("POS: 11ea4a8b-e9a4-...") —
// meaningless and faintly alarming to a customer. Friendly labels (POS-01, KIOSK-01, ...) already
// print fine as-is; only a raw UUID gets swapped for a neutral label.
// F22: a cloud-activated terminal's own device id is ALSO a bare UUID whichever app it is — this
// used to assume any UUID meant Kiosk, so a POS terminal's receipt said "POS: Self-Order Kiosk".
// The order's own source distinguishes them.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SOURCE_LABEL: Record<string, string> = { KIOSK: 'Self-Order Kiosk', POS: 'Counter POS', CAPTAIN: 'Captain App', QR_TABLE: 'Table QR', ONLINE: 'Online Order' };
function friendlyTerminalLabel(kioskId: string | undefined, sourceType?: string): string {
  if (!kioskId) return SOURCE_LABEL[sourceType ?? ''] ?? 'POS-01';
  return UUID_RE.test(kioskId) ? (SOURCE_LABEL[sourceType ?? ''] ?? 'Self-Order Kiosk') : kioskId;
}


/** Is this a cash bill that should carry the watermark? Off unless the restaurant turns it on in Kiosk Admin. */
export function cashWatermarkFor(order: { paymentMethod?: string }, config?: Partial<ReceiptConfig>): string | null {
  const isCash = order.paymentMethod === 'CASH_AT_COUNTER' || order.paymentMethod === 'CASH';
  if (!isCash || config?.showCashWatermark !== true) return null;
  return (config?.cashWatermarkText || 'CASH').trim().toUpperCase().slice(0, 12) || 'CASH';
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

/** Four slanted rows of the word, light enough to read the bill through it. */
const WatermarkRows: React.FC<{ word: string; color: string }> = ({ word, color }) => (
  <div
    aria-hidden="true"
    className="pointer-events-none absolute inset-0 overflow-hidden"
    style={{ zIndex: 0 }}
  >
    <div
      style={{
        position: 'absolute',
        top: '50%',
        left: '50%',
        width: '220%',
        transform: 'translate(-50%, -50%) rotate(-28deg)',
        display: 'flex',
        flexDirection: 'column',
        gap: '2rem',
        alignItems: 'center',
        color,
        fontWeight: 900,
        fontSize: '2.3rem',
        letterSpacing: '0.18em',
        whiteSpace: 'nowrap',
        userSelect: 'none'
      }}
    >
      {[0, 1, 2, 3].map((i) => (
        <span key={i} style={{ marginLeft: i % 2 ? '3rem' : 0 }}>{`${word} ${word} ${word}`}</span>
      ))}
    </div>
  </div>
);

export const ThermalReceiptView: React.FC<ThermalReceiptViewProps> = ({
  order,
  config = {},
  paperSize = '80mm',
  className = ''
}) => {
  // Only what this restaurant has entered is printed; a missing detail is left out, never invented.
  const restaurantName = config.restaurantName || '';
  const address = config.address || '';
  const phone = config.phone || '';
  const gstin = config.gstin || '';
  const fssaiNumber = config.fssaiNumber || '';
  const thankYouMessage = config.thankYouMessage || 'Thank you for dining with us!';
  const footerMessage = config.footerMessage || '';
  const is80mm = paperSize !== '58mm'; // 75mm reuses 80mm's visual sizing (no hard column math here, unlike the raw ESC/POS path)
  // Receipts are standard black and white on screen and on paper; the restaurant cannot change their colours.
  const watermark = cashWatermarkFor(order, config);
  // Mirrors printerService.ts's isParcelOrder(): the real printed receipt (raw ESC/POS reverse-
  // video bytes) got this banner on Takeaway/Delivery bills; this on-screen preview -- shown in
  // Restaurant Admin's live receipt preview and used elsewhere -- never did, so what an owner
  // configured and saw there never matched what actually came out of the printer.
  const isParcelOrder = order.orderType === 'TAKEAWAY' || order.orderType === 'DELIVERY';
  const bill = billKind({ gstin: config?.gstin, taxAmount: order.taxAmount, compositionScheme: config?.compositionScheme });
  const upiQrDataUrl =
    config.showUpiQrOnReceipt && config.upiId
      ? generateQrDataUrl(
          buildUpiPaymentUri({
            vpa: config.upiId,
            payeeName: config.upiPayeeName || restaurantName || 'Restaurant',
            amount: order.totalAmount ?? 0
          }),
          { size: is80mm ? 140 : 110 }
        )
      : null;

  return (
    <div className={`flex flex-col items-center select-none ${className}`}>
      {/* Physical Thermal Slip Simulation */}
      <div
        className={`bg-white rounded-xl border border-[#D5CEC2] shadow-2xl p-5 sm:p-6 text-[#1A202C] font-mono text-xs relative overflow-hidden transition-all ${
          is80mm ? 'w-full max-w-[380px]' : 'w-full max-w-[300px]'
        }`}
        style={{
          boxShadow: '0 15px 35px -10px rgba(11, 37, 58, 0.15), 0 0 0 1px rgba(213, 206, 194, 0.6)'
        }}
      >
        {watermark && <WatermarkRows word={watermark} color="rgba(0, 0, 0, 0.09)" />}
        {/* Header: this restaurant's own identity. The product brand appears only in the footer. */}
        <div className="text-center pb-3 border-b border-dashed border-[#A0AEC0] space-y-1.5" style={{ position: 'relative', zIndex: 1 }}>
          {config.logoUrl && (
            <div className="flex justify-center items-center py-1">
              <img
                src={config.logoUrl}
                alt={restaurantName}
                className="object-contain mx-auto"
                style={{ maxHeight: is80mm ? '60px' : '46px', maxWidth: is80mm ? '180px' : '140px', width: 'auto', height: 'auto', display: 'block' }}
              />
            </div>
          )}

          <div className="space-y-0.5">
            {restaurantName && (
              <h2 className="font-black text-sm sm:text-base tracking-wider uppercase text-black">{restaurantName}</h2>
            )}
            {address && <p className="text-[10px] text-[#718096] leading-tight max-w-[280px] mx-auto">{address}</p>}
            {phone && <p className="text-[10px] text-[#718096]">Phone: {phone}</p>}
          </div>

          {isParcelOrder && (
            <div className="bg-black text-white font-black text-sm tracking-[0.3em] uppercase py-1 -mx-5 sm:-mx-6">
              Parcel
            </div>
          )}

          <div className="flex flex-wrap justify-center gap-x-2 text-[9px] text-[#4A5568] pt-1 font-semibold">
            {gstin && <span>GSTIN: {gstin}</span>}
            {fssaiNumber && <span>• FSSAI: {fssaiNumber}</span>}
          </div>
        </div>

        {/* Tax Invoice & Token Info */}
        <div className="py-2.5 border-b border-dashed border-[#A0AEC0] space-y-1 text-[11px]">
          {bill.declaration && <p className="text-center text-[10px] font-semibold text-black">{bill.declaration}</p>}
          <div className="flex justify-between items-center pb-1 border-b border-slate-100">
            <span className="font-black text-xs text-black uppercase tracking-wide">
              {bill.declaration ? bill.title : gstin ? 'TAX INVOICE / RECEIPT' : 'BILL / RECEIPT'}
            </span>
            <span className="px-2 py-0.5 rounded font-black text-xs" style={{ backgroundColor: '#fff', color: '#000', border: '1.5px solid #000' }}>
              TOKEN #{order.tokenNumber}
            </span>
          </div>

          <div className="flex justify-between text-[#4A5568] pt-1">
            <span>Invoice No:</span>
            <span className="font-bold text-black">{order.orderNumber}</span>
          </div>

          <div className="flex justify-between text-[#4A5568]">
            <span>Order Type:</span>
            <span className="font-bold text-black">
              {order.orderType} {order.tableNumber ? `(TABLE ${order.tableNumber})` : ''}
            </span>
          </div>

          <div className="flex justify-between text-[#718096] text-[10px]">
            <span>Date: {formatDate(order.createdAt)}</span>
            <span>Time: {formatTime(order.createdAt)}</span>
          </div>

          <div className="flex justify-between text-[#718096] text-[10px]">
            <span>{order.kioskId !== 'CLOUD-SYNC' ? `POS: ${friendlyTerminalLabel(order.kioskId, order.source_type)}` : ''}</span>
            <span>{order.cashierName ? `Cashier: ${order.cashierName}` : order.captainName ? `Captain: ${order.captainName}` : ''}</span>
          </div>

          {order.customerName && (
            <div className="flex justify-between text-[#4A5568] text-[10px] pt-0.5">
              <span>Customer:</span>
              <span className="font-semibold">{order.customerName} {order.customerPhone ? `(${order.customerPhone})` : ''}</span>
            </div>
          )}
        </div>

        {/* Itemized Table */}
        <div className="py-2.5 border-b border-dashed border-[#A0AEC0]">
          <div className="flex justify-between font-bold text-[10px] text-[#718096] uppercase pb-1 border-b border-[#EDF2F7]">
            <span className="flex-1">ITEM</span>
            <span className="w-10 text-center">QTY</span>
            <span className="w-14 text-right">RATE</span>
            <span className="w-14 text-right">AMT</span>
          </div>

          <div className="space-y-1.5 pt-1.5">
            {(order.items || []).map((it, idx) => (
              <div key={idx} className="text-[11px] leading-tight">
                <div className="flex justify-between items-start">
                  <span className="flex-1 font-semibold text-[#1A202C]">{it.name}</span>
                  <span className="w-10 text-center font-bold">{it.quantity || 1}</span>
                  <span className="w-14 text-right">₹{it.unitPrice}</span>
                  <span className="w-14 text-right font-bold">₹{it.totalPrice ?? (it.unitPrice * (it.quantity || 1))}</span>
                </div>
                {it.modifiers && it.modifiers.length > 0 && (
                  <div className="text-[9px] text-[#718096] pl-2 pt-0.5 space-y-0.2">
                    {it.modifiers.map((m, mIdx) => (
                      <div key={mIdx}>+ {m.optionName} {m.priceDelta > 0 ? `(+₹${m.priceDelta})` : ''}</div>
                    ))}
                  </div>
                )}
                {it.specialInstructions && (
                  <div className="text-[9px] text-neutral-600 pl-2 font-medium">
                    Note: {it.specialInstructions}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Subtotal, Discounts, GST Tax Breakdown & Round Off */}
        <div className="py-2.5 border-b border-dashed border-[#A0AEC0] space-y-1 text-[11px]">
          <div className="flex justify-between text-[#4A5568]">
            <span>Subtotal</span>
            <span className="font-semibold">₹{order.subtotal ?? 0}</span>
          </div>

          {(order.discountAmount || 0) > 0 && (
            <div className="flex justify-between text-black font-semibold">
              <span className="truncate max-w-[200px]">
                Discount
                {order.discountReason
                  ? ` (${order.discountReason})`
                  : order.couponCode
                  ? ` (${order.couponCode})`
                  : ''}
              </span>
              <span>-₹{order.discountAmount}</span>
            </div>
          )}

          {!bill.declaration && (
            <>
              <div className="flex justify-between text-[#718096] text-[10px]">
                <span>CGST</span>
                <span>₹{(order.cgstAmount ?? splitTax(order.taxAmount || 0).cgst).toFixed(2)}</span>
              </div>

              <div className="flex justify-between text-[#718096] text-[10px]">
                <span>SGST</span>
                <span>₹{(order.sgstAmount ?? splitTax(order.taxAmount || 0).sgst).toFixed(2)}</span>
              </div>
            </>
          )}

          {order.roundOffAmount !== undefined && order.roundOffAmount !== 0 && (
            <div className="flex justify-between text-[#718096] text-[10px]">
              <span>Round Off</span>
              <span>{order.roundOffAmount > 0 ? `+₹${order.roundOffAmount.toFixed(2)}` : `-₹${Math.abs(order.roundOffAmount).toFixed(2)}`}</span>
            </div>
          )}

          <div className="flex justify-between items-center text-sm font-black pt-1.5 border-t-2 text-black" style={{ borderColor: '#000' }}>
            <span>TOTAL</span>
            <span className="text-base">₹{order.totalAmount ?? 0}</span>
          </div>
        </div>

        {/* Payment Confirmation — cash is marked by a heavier border than digital payments, so a
            cashier scanning a stack of receipts can tell which need to be reconciled against the
            cash drawer at a glance (on-screen/WhatsApp only; the printed slip is monochrome). */}
        <div className="py-2 border-b border-dashed border-[#A0AEC0] space-y-1 text-[11px]">
          <div className="flex justify-between items-center">
            <span className="font-bold text-[#4A5568]">{receiptPaymentSummary(order).label}:</span>
            <span className="font-black uppercase px-2 py-0.5 rounded border-2 border-black text-black bg-white">
              {paymentLabelFor(order.paymentMethod)}
            </span>
          </div>
          {order.paymentTransactionId && (
            <div className="flex justify-between text-[10px] text-[#718096]">
              <span>Payment ref:</span>
              <span className="font-mono break-all text-right">{order.paymentTransactionId}</span>
            </div>
          )}
          <div className="flex justify-between"><span>Amount collected:</span><span>₹{receiptPaymentSummary(order).collected.toFixed(2)}</span></div>
          <div className="flex justify-between font-bold"><span>Balance due:</span><span>₹{receiptPaymentSummary(order).outstanding.toFixed(2)}</span></div>
        </div>

        {upiQrDataUrl && (
          <div className="py-3 border-b border-dashed border-[#A0AEC0] flex flex-col items-center gap-1.5" style={{ position: 'relative', zIndex: 1 }}>
            <img src={upiQrDataUrl} alt="Scan to pay via UPI" width={is80mm ? 140 : 110} height={is80mm ? 140 : 110} />
            <span className="text-[10px] font-bold text-black">Scan to pay ₹{order.totalAmount ?? 0} via UPI</span>
          </div>
        )}

        {/* Footer with Optional QR and Brand Credits */}
        <div className="text-center pt-3 text-[10px] space-y-1.5 text-[#718096]">
          <div className="font-bold text-[#2D3748]">{thankYouMessage}</div>
          <div>{footerMessage}</div>

          <div className="pt-1 border-t border-slate-100">
            <span className="text-[9px] font-black text-black tracking-wider">
              Powered by JAMANVAAR
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};

/**
 * Isolated browser printer function that prints ONLY the 80mm/58mm thermal slip
 * inside a sandboxed iframe without printing the main page background, dashboards or modals.
 */
export function printThermalReceipt(
  order: Order,
  paperWidth: '80mm' | '75mm' | '58mm' = '80mm',
  config?: Partial<ReceiptConfig>
): void {
  if (typeof window === 'undefined') return;

  const is80mm = paperWidth !== '58mm'; // 75mm reuses 80mm's visual sizing
  const restaurantName = config?.restaurantName || '';
  const address = config?.address || '';
  const phone = config?.phone || '';
  const gstin = config?.gstin || '';
  const fssaiNumber = config?.fssaiNumber || '';
  const thankYouMessage = config?.thankYouMessage || 'Thank you for dining with us!';
  const footerMessage = config?.footerMessage || '';

  const watermark = cashWatermarkFor(order, config);
  // See the same flag in the ThermalReceiptView component above, and printerService.ts's
  // isParcelOrder(): kept in sync across all three receipt renderers.
  const isParcelOrder = order.orderType === 'TAKEAWAY' || order.orderType === 'DELIVERY';
  const bill = billKind({ gstin: config?.gstin, taxAmount: order.taxAmount, compositionScheme: config?.compositionScheme });
  const upiQrHtml =
    config?.showUpiQrOnReceipt && config.upiId
      ? `<div class="divider"></div><div class="text-center" style="padding: 6px 0;">
          <img src="${generateQrDataUrl(
            buildUpiPaymentUri({
              vpa: config.upiId,
              payeeName: config.upiPayeeName || restaurantName || 'Restaurant',
              amount: order.totalAmount ?? 0
            }),
            { size: is80mm ? 140 : 110 }
          )}" width="${is80mm ? 140 : 110}" height="${is80mm ? 140 : 110}" />
          <div style="font-size: 10px; font-weight: bold; margin-top: 4px;">Scan to pay ₹${(order.totalAmount ?? 0).toFixed(2)} via UPI</div>
        </div>`
      : '';
  const watermarkHtml = watermark
    ? `<div style="position: fixed; inset: 0; overflow: hidden; pointer-events: none; z-index: 0;"><div style="position: absolute; top: 50%; left: 50%; width: 220%; transform: translate(-50%, -50%) rotate(-28deg); display: flex; flex-direction: column; gap: ${is80mm ? 26 : 18}px; align-items: center; color: #d4d4d4; font-weight: 900; font-size: ${is80mm ? 30 : 22}px; letter-spacing: 0.18em; white-space: nowrap;">${[0, 1, 2, 3].map((i) => `<span style="margin-left: ${i % 2 ? 24 : 0}px;">${watermark} ${watermark} ${watermark}</span>`).join('')}</div></div>`
    : '';

  const itemsHtml = (order.items || []).map((it) => `
    <tr style="border-bottom: 1px dotted #ccc;">
      <td style="padding: 4px 0; font-weight: bold;">${it.name}${it.specialInstructions ? `<br/><span style="font-size: 9px; color: #666;">(${it.specialInstructions})</span>` : ''}</td>
      <td style="padding: 4px 0; text-align: center;">${it.quantity}</td>
      <td style="padding: 4px 0; text-align: right;">₹${it.unitPrice.toFixed(2)}</td>
      <td style="padding: 4px 0; text-align: right; font-weight: bold;">₹${it.totalPrice.toFixed(2)}</td>
    </tr>
  `).join('');

  const html = `
    <!DOCTYPE html>
    <html>
      <head>
        <title></title>
        <style>
          @page {
            size: ${paperWidth} auto;
            margin: 0 !important;
          }
          @media print {
            @page {
              size: ${paperWidth} auto;
              margin: 0 !important;
            }
            html, body {
              margin: 0 !important;
              padding: 4px !important;
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
            }
            header, footer, nav {
              display: none !important;
            }
          }
          * {
            box-sizing: border-box;
            margin: 0;
            padding: 0;
          }
          body {
            font-family: 'Courier New', Courier, monospace, system-ui;
            font-size: ${is80mm ? '12px' : '10px'};
            line-height: 1.3;
            color: #000;
            background: #fff;
            width: ${paperWidth};
            max-width: ${paperWidth};
            margin: 0 auto;
            padding: 8px;
          }
          .text-center { text-align: center; }
          .text-right { text-align: right; }
          .bold { font-weight: bold; }
          .divider {
            border-top: 1px dashed #000;
            margin: 6px 0;
          }
          .double-divider {
            border-top: 2px dashed #000;
            margin: 6px 0;
          }
          .row {
            display: flex;
            justify-content: space-between;
            margin: 2px 0;
          }
          table {
            width: 100%;
            border-collapse: collapse;
            margin: 4px 0;
            font-size: inherit;
          }
          th {
            border-bottom: 1px dashed #000;
            padding: 4px 0;
            text-align: left;
          }
          .token-badge {
            display: inline-block;
            font-size: 14px;
            font-weight: 900;
            padding: 2px 8px;
            border: 1px solid #000;
            margin: 4px 0;
          }
        </style>
      </head>
      <body>
        ${watermarkHtml}
        <div class="text-center">
          ${config?.logoUrl ? `<img src="${config.logoUrl}" style="max-height: 50px; max-width: 200px; margin: 0 auto 4px; display: block; filter: grayscale(1) contrast(1.4);" />` : ''}
          ${restaurantName ? `<div style="font-size: 16px; font-weight: 900; letter-spacing: 1px;">${restaurantName}</div>` : ''}
          ${address ? `<div style="font-size: 10px; color: #333;">${address}</div>` : ''}
          ${phone ? `<div style="font-size: 10px;">Phone: ${phone}</div>` : ''}
        </div>
        ${isParcelOrder ? `<div style="background: #000; color: #fff; font-weight: 900; font-size: 13px; letter-spacing: 4px; text-transform: uppercase; text-align: center; padding: 3px 0; margin: 4px -8px;">Parcel</div>` : ''}
        <div class="text-center">
          ${gstin || fssaiNumber ? `<div style="font-size: 9px;">${[gstin && `GSTIN: ${gstin}`, fssaiNumber && `FSSAI: ${fssaiNumber}`].filter(Boolean).join(' | ')}</div>` : ''}
        </div>

        <div class="divider"></div>

        <div class="text-center">
          ${bill.declaration ? `<div style="font-size: 10px;">${bill.declaration}</div>` : ''}
          <div class="bold" style="font-size: 11px;">${bill.declaration ? bill.title : gstin ? 'TAX INVOICE / RECEIPT' : 'BILL / RECEIPT'}</div>
          <div class="token-badge">TOKEN #${order.tokenNumber}</div>
        </div>

        <div class="row"><span>Invoice No:</span><span class="bold">${order.orderNumber}</span></div>
        <div class="row"><span>Date & Time:</span><span>${new Date(order.createdAt).toLocaleDateString()} ${new Date(order.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span></div>
        <div class="row"><span>Order Type:</span><span class="bold">${order.orderType}${order.tableNumber ? ` (TABLE ${order.tableNumber})` : ''}</span></div>
        ${order.customerName ? `<div class="row"><span>Customer:</span><span>${order.customerName} (${order.customerPhone || ''})</span></div>` : ''}
        ${order.cashierName ? `<div class="row"><span>Cashier:</span><span>${order.cashierName}</span></div>` : order.captainName ? `<div class="row"><span>Captain:</span><span>${order.captainName}</span></div>` : ''}

        <div class="divider"></div>

        <table>
          <thead>
            <tr>
              <th style="width: 45%;">Item</th>
              <th style="width: 15%; text-align: center;">Qty</th>
              <th style="width: 20%; text-align: right;">Rate</th>
              <th style="width: 20%; text-align: right;">Amt</th>
            </tr>
          </thead>
          <tbody>
            ${itemsHtml}
          </tbody>
        </table>

        <div class="divider"></div>

        <div class="row"><span>Subtotal:</span><span>₹${(order.subtotal || 0).toFixed(2)}</span></div>
        ${(order.discountAmount || 0) > 0 ? `<div class="row"><span>Discount:</span><span>-₹${order.discountAmount.toFixed(2)}</span></div>` : ''}
        ${bill.declaration ? '' : `<div class="row"><span>CGST:</span><span>₹${(order.cgstAmount ?? splitTax(order.taxAmount || 0).cgst).toFixed(2)}</span></div>
        <div class="row"><span>SGST:</span><span>₹${(order.sgstAmount ?? splitTax(order.taxAmount || 0).sgst).toFixed(2)}</span></div>`}
        ${(order.roundOffAmount || 0) !== 0 ? `<div class="row"><span>Round Off:</span><span>₹${order.roundOffAmount.toFixed(2)}</span></div>` : ''}

        <div class="double-divider"></div>

        <div class="row" style="font-size: ${is80mm ? '14px' : '12px'}; font-weight: 900;">
          <span>GRAND TOTAL:</span>
          <span>₹${order.totalAmount.toFixed(2)}</span>
        </div>

        <div class="divider"></div>

        <div class="row">
          <span>${receiptPaymentSummary(order).label}:</span>
          <span class="bold">${paymentLabelFor(order.paymentMethod)}</span>
        </div>
        <div class="row"><span>Amount collected:</span><span>${receiptPaymentSummary(order).collected.toFixed(2)}</span></div>
        <div class="row"><span>Balance due:</span><span>${receiptPaymentSummary(order).outstanding.toFixed(2)}</span></div>
        ${order.paymentTransactionId ? `<div class="row" style="font-size: 9px;"><span>Payment ref:</span><span>${order.paymentTransactionId}</span></div>` : ''}
        ${upiQrHtml}
        <div class="divider"></div>

        <div class="text-center" style="font-size: 10px; margin-top: 6px;">
          <div class="bold">${thankYouMessage}</div>
          <div>${footerMessage}</div>
          <div style="font-size: 8px; margin-top: 6px; color: #555;">Powered by JAMANVAAR</div>
        </div>
      </body>
    </html>
  `;

  // Create an invisible iframe to isolate print strictly to the receipt slip
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0px';
  iframe.style.height = '0px';
  iframe.style.border = 'none';
  document.body.appendChild(iframe);

  const doc = iframe.contentWindow?.document;
  if (doc) {
    doc.open();
    doc.write(html);
    doc.close();

    iframe.contentWindow?.focus();
    setTimeout(() => {
      iframe.contentWindow?.print();
      setTimeout(() => {
        if (document.body.contains(iframe)) {
          document.body.removeChild(iframe);
        }
      }, 1000);
    }, 250);
  }
}

/**
 * Isolated browser printer function that prints ONLY the 80mm/58mm kitchen KOT ticket
 * inside a sandboxed iframe without printing the main page background, dashboards or modals.
 */
function escapeKotHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

export function buildThermalKotTicketHtml(
  kot: KOTRecord,
  paperWidth: '80mm' | '75mm' | '58mm' = '80mm',
  options: { reprint?: boolean } = {}
): string {

  const is80mm = paperWidth !== '58mm'; // 75mm reuses 80mm's visual sizing
  const itemsHtml = (kot.items || []).map((it) => `
    <tr style="border-bottom: 1px dotted #ccc;">
      <td style="padding: 6px 0; font-size: ${is80mm ? '14px' : '12px'}; font-weight: 900;">
        ${escapeKotHtml(it.name)}
        ${it.status === 'CANCELLED' ? '<br/><strong>CANCELLED — DO NOT COOK</strong>' : ''}
        ${it.modifiers?.length ? `<br/><span style="font-size: 11px;">${escapeKotHtml(it.modifiers.map(m => m.optionName).join(', '))}</span>` : ''}
        ${it.course || it.seat ? `<br/><span style="font-size: 11px;">${escapeKotHtml([it.course, it.seat && `Seat ${it.seat}`].filter(Boolean).join(' · '))}</span>` : ''}
        ${it.specialInstructions ? `<br/><span style="font-size: 10px; font-weight: bold; color: #000;">NOTE: ${escapeKotHtml(it.specialInstructions)}</span>` : ''}
      </td>
      <td style="padding: 6px 0; text-align: right; font-size: ${is80mm ? '16px' : '14px'}; font-weight: 900;">
        x${escapeKotHtml(it.quantity)}
      </td>
    </tr>
  `).join('');

  const html = `
    <!DOCTYPE html>
    <html>
      <head>
        <title></title>
        <style>
          @page {
            size: ${paperWidth} auto;
            margin: 0 !important;
          }
          @media print {
            @page {
              size: ${paperWidth} auto;
              margin: 0 !important;
            }
            html, body {
              margin: 0 !important;
              padding: 4px !important;
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
            }
            header, footer, nav {
              display: none !important;
            }
          }
          * { box-sizing: border-box; margin: 0; padding: 0; }
          body {
            font-family: 'Courier New', Courier, monospace, system-ui;
            font-size: ${is80mm ? '12px' : '10px'};
            line-height: 1.3;
            color: #000;
            background: #fff;
            width: ${paperWidth};
            max-width: ${paperWidth};
            margin: 0 auto;
            padding: 8px;
          }
          .text-center { text-align: center; }
          .bold { font-weight: bold; }
          .divider { border-top: 1px dashed #000; margin: 6px 0; }
          .double-divider { border-top: 2px dashed #000; margin: 6px 0; }
          .row { display: flex; justify-content: space-between; margin: 2px 0; }
          table { width: 100%; border-collapse: collapse; margin: 4px 0; }
          th { border-bottom: 1px dashed #000; padding: 4px 0; text-align: left; }
          .kot-title { font-size: 18px; font-weight: 900; }
          .table-badge { font-size: 16px; font-weight: 900; padding: 2px 6px; border: 2px solid #000; }
        </style>
      </head>
      <body>
        <div class="text-center">
          <div class="kot-title">KITCHEN ORDER TICKET</div>
          ${options.reprint ? '<div style="font-weight: bold; border: 2px solid #000; margin: 5px 0; padding: 4px;">REPRINT — EXISTING KOT COPY</div>' : ''}
          ${kot.status === 'CANCELLED' ? '<div style="font-weight: bold;">CANCELLED — DO NOT COOK</div>' : ''}
          <div style="font-size: 11px; font-weight: bold; margin-top: 2px;">STATION: ${escapeKotHtml(kot.station || 'MAIN_KITCHEN')}</div>
        </div>

        <div class="divider"></div>

        <div class="row">
          <span>KOT #: <strong style="font-size: 14px;">${escapeKotHtml(kot.kotNumber || kot.id.slice(-6))}</strong></span>
          <span class="table-badge">TBL: ${escapeKotHtml(kot.tableNumber || 'N/A')}</span>
        </div>
        <div class="row">
          <span>Order #: <strong>${escapeKotHtml(kot.orderNumber || '')}</strong></span>
          <span>Token: <strong>#${escapeKotHtml(kot.tokenNumber || '')}</strong></span>
        </div>
        <div class="row">
          <span>Time: <strong>${new Date(kot.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</strong></span>
          <span>Type: <strong>${escapeKotHtml(kot.orderType || 'DINE_IN')}</strong></span>
        </div>

        <div class="divider"></div>

        ${kot.orderNotes ? `<div style="font-weight: bold; padding: 6px 0;">ORDER NOTE: ${escapeKotHtml(kot.orderNotes)}</div>` : ''}
        <table>
          <thead>
            <tr>
              <th>Item Name</th>
              <th style="text-align: right;">Qty</th>
            </tr>
          </thead>
          <tbody>
            ${itemsHtml}
          </tbody>
        </table>

        <div class="double-divider"></div>

        <div class="text-center" style="font-size: 10px; margin-top: 4px;">
          <div>JAMANVAAR Restaurant Ecosystem</div>
        </div>
      </body>
    </html>
  `;

  return html;
}

export function printThermalKotTicket(kot: KOTRecord, paperWidth: '80mm' | '75mm' | '58mm' = '80mm', options: { reprint?: boolean } = {}): void {
  if (typeof window === 'undefined') return;
  const html = buildThermalKotTicketHtml(kot, paperWidth, options);
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0px';
  iframe.style.height = '0px';
  iframe.style.border = 'none';
  document.body.appendChild(iframe);

  const doc = iframe.contentWindow?.document;
  if (doc) {
    doc.open();
    doc.write(html);
    doc.close();

    iframe.contentWindow?.focus();
    setTimeout(() => {
      iframe.contentWindow?.print();
      setTimeout(() => {
        if (document.body.contains(iframe)) {
          document.body.removeChild(iframe);
        }
      }, 1000);
    }, 250);
  }
}

