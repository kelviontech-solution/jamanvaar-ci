import React from 'react';
import { Order, ReceiptConfig, KOTRecord } from '@jamanvaar/types';
import { buildReceiptLayout, receiptColumns, generateQrDataUrl, type ReceiptBlock } from '@jamanvaar/utils';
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

export { paymentLabelFor, receiptPaymentSummary } from '@jamanvaar/utils';

/** Is this a cash bill that should carry the watermark? Off unless the restaurant turns it on in Kiosk Admin. */
export function cashWatermarkFor(order: { paymentMethod?: string }, config?: Partial<ReceiptConfig>): string | null {
  const isCash = order.paymentMethod === 'CASH_AT_COUNTER' || order.paymentMethod === 'CASH';
  if (!isCash || config?.showCashWatermark !== true) return null;
  return (config?.cashWatermarkText || 'CASH').trim().toUpperCase().slice(0, 12) || 'CASH';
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
  const cols = receiptColumns(paperSize);
  const blocks = buildReceiptLayout(order, config, paperSize);
  const watermark = cashWatermarkFor(order, config);

  // Drawn from the same blocks the printer gets, line for line.
  return (
    <div className={`flex flex-col items-center select-none ${className}`}>
      <div
        className="bg-white rounded-xl border border-[#D5CEC2] shadow-2xl px-4 py-5 text-black font-mono relative overflow-hidden max-w-full"
        style={{ boxShadow: '0 15px 35px -10px rgba(11, 37, 58, 0.15), 0 0 0 1px rgba(213, 206, 194, 0.6)' }}
      >
        {watermark && <WatermarkRows word={watermark} color="rgba(0, 0, 0, 0.09)" />}
        <div style={{ position: 'relative', zIndex: 1, width: `${cols}ch`, fontSize: '11px', lineHeight: 1.45 }}>
          {blocks.map((block, index) => (
            <ReceiptBlockView key={index} block={block} cols={cols} />
          ))}
        </div>
      </div>
    </div>
  );
};

const ReceiptBlockView: React.FC<{ block: ReceiptBlock; cols: number }> = ({ block, cols }) => {
  switch (block.kind) {
    case 'logo':
      return <img src={block.url} alt="" style={{ display: 'block', margin: '0 auto 4px', maxWidth: '55%', maxHeight: '80px', filter: 'grayscale(1) contrast(1.4)' }} />;
    case 'title':
      return (
        <div style={{ textAlign: 'center', fontWeight: 900, fontSize: block.text.length <= cols / 2 ? '2em' : '1.4em', lineHeight: 1.3 }}>
          {block.text}
        </div>
      );
    case 'banner':
      return <div style={{ textAlign: 'center', fontWeight: 900, fontSize: '1.3em', background: '#000', color: '#fff', margin: '3px 0' }}>{block.text}</div>;
    case 'line':
      return <div style={{ whiteSpace: 'pre', fontWeight: block.text.startsWith('GRAND TOTAL:') ? 900 : 400 }}>{block.text}</div>;
    case 'gap':
      return <div style={{ height: '4px' }} />;
    case 'qr':
      return (
        <div style={{ textAlign: 'center', paddingTop: '8px' }}>
          <img src={generateQrDataUrl(block.payload, { size: cols < 48 ? 110 : 140 })} alt={block.caption} style={{ display: 'block', margin: '0 auto 4px' }} />
          {block.caption}
        </div>
      );
  }
};

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** The same blocks as a printable page, for printing through the system print dialog. */
export function buildThermalReceiptHtml(order: Order, paperWidth: '80mm' | '75mm' | '58mm' = '80mm', config: Partial<ReceiptConfig> = {}): string {
  const cols = receiptColumns(paperWidth);
  const printable = paperWidth === '58mm' ? 48 : paperWidth === '75mm' ? 66 : 72;
  const body = buildReceiptLayout(order, config, paperWidth).map((block) => {
    switch (block.kind) {
      case 'logo': return `<img class="logo" src="${escapeHtml(block.url)}" alt="" />`;
      case 'title': return `<div class="title" style="font-size: ${block.text.length <= cols / 2 ? '2em' : '1.4em'}">${escapeHtml(block.text)}</div>`;
      case 'banner': return `<div class="banner">${escapeHtml(block.text)}</div>`;
      case 'line': return `<div class="line${block.text.startsWith('GRAND TOTAL:') ? ' strong' : ''}">${escapeHtml(block.text)}</div>`;
      case 'gap': return '<div style="height: 4px"></div>';
      case 'qr': return `<div class="qr"><img src="${generateQrDataUrl(block.payload, { size: cols < 48 ? 110 : 140 })}" alt="" /><div>${escapeHtml(block.caption)}</div></div>`;
    }
  }).join('');
  const watermark = cashWatermarkFor(order, config);
  const watermarkHtml = watermark
    ? `<div style="position: fixed; top: 50%; left: -60%; width: 220%; transform: rotate(-28deg); color: #d4d4d4; font-weight: 900; font-size: 28px; text-align: center; line-height: 2.4; z-index: -1;">${[0, 1, 2, 3].map(() => escapeHtml(`${watermark} ${watermark} ${watermark}`)).join('<br/>')}</div>`
    : '';

  return `<!DOCTYPE html><html><head><title></title><style>
    @page { size: ${paperWidth} auto; margin: 0; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { background: #fff; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    body { font-family: 'Courier New', Courier, monospace; font-size: calc(${printable}mm / ${cols} / 0.6); line-height: 1.35; width: ${printable}mm; margin: 0 auto; }
    .line { white-space: pre; }
    .strong, .title, .banner { font-weight: 900; }
    .title, .banner, .qr { text-align: center; }
    .banner { background: #000; color: #fff; font-size: 1.3em; margin: 3px 0; }
    .logo { display: block; margin: 0 auto 4px; max-width: 55%; max-height: 22mm; filter: grayscale(1) contrast(1.4); }
    .qr img { display: block; margin: 8px auto 4px; }
  </style></head><body>${watermarkHtml}${body}</body></html>`;
}

export function printThermalReceipt(
  order: Order,
  paperWidth: '80mm' | '75mm' | '58mm' = '80mm',
  config?: Partial<ReceiptConfig>
): void {
  if (typeof window === 'undefined') return;
  const html = buildThermalReceiptHtml(order, paperWidth, config);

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

