import { db, PrintQueueRepository, ReceiptRepository, AuditRepository, PrinterRepository } from '@jamanvaar/database';
import { detectPrinters, describeDiscovered, isAlreadyConfigured, sendRawToPrinter, type DetectionResult, type DiscoveredPrinter } from '@jamanvaar/api';
import { Order, KOTRecord, PrintJob, ReceiptPaperSize, PrinterDevice, PrinterRole } from '@jamanvaar/types';
import { stripControlCharsForPrint, escPosQrBitmapBytes, buildReceiptLayout, receiptLayoutToText, receiptLayoutToEscPos, loadLogoRaster, receiptColumns } from '@jamanvaar/utils';

export class PosPrinterService {
  /**
   * Discovers all physical, network, and driver printers configured on this terminal
   */
  public static discoverPrinters(): PrinterDevice[] {
    return db.configuredPrinters;
  }

  /**
   * BUG-025: this used to set every already-configured printer to READY and report
   * "Found N printers (USB, LAN, Serial, Windows drivers)" without scanning anything. There is
   * no native code yet that can enumerate real printers (Windows spooler, USB, LAN port 9100),
   * so this reports only what is configured, changes no status, and says so plainly.
   */
  public static scanForPrinters(): {
    totalFound: number;
    printers: PrinterDevice[];
    canDetectNewHardware: boolean;
    note: string;
  } {
    return {
      totalFound: db.configuredPrinters.length,
      printers: db.configuredPrinters,
      canDetectNewHardware: false,
      note: 'Automatic printer detection is not available yet: add printers manually in Restaurant Admin. Statuses shown are the last known ones, not a live check.'
    };
  }

  /**
   * Real hardware detection (BUG-025/026), inside the desktop app: what Windows has installed (USB and
   * driver printers), what answers on the network's raw-print port, and what serial ports exist.
   * Returns `available: false` with an explanation in a browser tab, where none of this can be asked.
   */
  public static async detectHardwarePrinters(): Promise<DetectionResult> {
    return detectPrinters();
  }

  /** True when a discovered printer is not one of this restaurant's configured printers yet. */
  public static isNewDiscovery(found: DiscoveredPrinter): boolean {
    return !isAlreadyConfigured(db.configuredPrinters, found);
  }

  /** Adds a printer found by detection, with a role and paper size the operator chose for it. */
  public static addDiscoveredPrinter(found: DiscoveredPrinter, role: PrinterRole, paperSize: ReceiptPaperSize): PrinterDevice {
    const described = describeDiscovered(found);
    return PrinterRepository.createPrinter({ ...described, name: described.name || 'New printer', role, paperSize });
  }

  /**
   * Retrieves configured physical printer for a specific operational role
   */
  public static getPrinterForRole(role: PrinterRole): PrinterDevice {
    const found = db.configuredPrinters.find((p) => p.role === role && p.status === 'READY')
      || db.configuredPrinters.find((p) => p.role === role)
      || db.configuredPrinters.find((p) => p.isDefault)
      || db.configuredPrinters[0];
    return found;
  }

  /**
   * Automatically resolves the physical printer based on kitchen station routing
   */
  public static getPrinterForStation(station: string = 'Main Kitchen'): PrinterDevice {
    const norm = station.toLowerCase().trim();

    if (norm.includes('tandoor')) {
      return this.getPrinterForRole('TANDOOR');
    }
    if (norm.includes('bar') || norm.includes('beverage') || norm.includes('drink') || norm.includes('coffee')) {
      return this.getPrinterForRole('BAR');
    }
    if (norm.includes('dessert') || norm.includes('sweet') || norm.includes('ice cream')) {
      return this.getPrinterForRole('DESSERT');
    }
    if (norm.includes('curry') || norm.includes('main') || norm.includes('kitchen') || norm.includes('biryani')) {
      return this.getPrinterForRole('KITCHEN');
    }

    return this.getPrinterForRole('KITCHEN');
  }

  /** The bill as plain text: the same lines the printer and the preview draw. */
  public static generateReceiptText(order: Order, paperSize: ReceiptPaperSize = '80mm'): string {
    return receiptLayoutToText(buildReceiptLayout(order, ReceiptRepository.getConfig(), paperSize));
  }

  /** The bytes for a bill, logo included. */
  private static async receiptBytes(order: Order, paperSize: ReceiptPaperSize): Promise<Uint8Array> {
    const config = ReceiptRepository.getConfig();
    const blocks = buildReceiptLayout(order, config, paperSize);
    const logo = config.logoUrl ? await loadLogoRaster(config.logoUrl, paperSize === '58mm' ? 240 : 320) : null;
    return receiptLayoutToEscPos(blocks, paperSize, logo);
  }

  /**
   * Format ESC/POS plain text KOT Kitchen Ticket
   */
  public static generateKOTText(kot: KOTRecord, width: number = 48): string {
    const divider = '-'.repeat(width);
    const doubleDivider = '='.repeat(width);

    const pad = (left: string, right: string) => {
      const space = Math.max(1, width - left.length - right.length);
      return left + ' '.repeat(space) + right;
    };

    const center = (text: string) => {
      const padLen = Math.max(0, Math.floor((width - text.length) / 2));
      return ' '.repeat(padLen) + text;
    };

    const lines: string[] = [
      center('*** KITCHEN ORDER TICKET ***'),
      center(`STATION: [ ${kot.station.toUpperCase()} ]`),
      doubleDivider,
      pad(`KOT #: ${kot.kotNumber}`, `TYPE: ${kot.type}`),
      pad(`ORDER #: ${kot.orderNumber}`, `TOKEN: #${kot.tokenNumber}`),
      pad(kot.tableNumber ? `TABLE: ${kot.tableNumber}` : `TYPE: ${kot.orderType}`, `TIME: ${new Date(kot.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`),
      pad(`SERVER / POS: ${kot.cashierName}`, ''),
      divider,
      pad('ITEM NAME', 'QTY'),
      divider
    ];

    kot.items.forEach((it) => {
      lines.push(pad(it.name, `[ x ${it.quantity} ]`));
      if (it.modifiers && it.modifiers.length > 0) {
        it.modifiers.forEach((m) => {
          lines.push(`  * ${m.optionName}`);
        });
      }
      if (it.specialInstructions) {
        lines.push(`  NOTE: >> ${it.specialInstructions.toUpperCase()} <<`);
      }
    });

    lines.push(doubleDivider);
    lines.push(center('--- Please prepare with priority ---'));

    return lines.join('\n');
  }

  /**
   * True only inside an actual compiled Tauri desktop app — mirrors
   * PrinterService's identical check in packages/api/src/printer.ts.
   */
  private static isTauriRuntime(): boolean {
    return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  }

  /**
   * A reverse-video (white-on-black), double-size "PARCEL" banner, printed above the receipt
   * body for a Takeaway or Delivery order -- the paper copy has no color, so this is the one
   * thing that makes "this needs to be packed, not served" catch the eye at the counter the
   * same way a highlighted dine-in table number used to be the only cue either way existed.
   */
  private static parcelBannerBytes(): Uint8Array {
    const encoder = new TextEncoder();
    const centerOn = new Uint8Array([0x1b, 0x61, 0x01]);
    const centerOff = new Uint8Array([0x1b, 0x61, 0x00]);
    const reverseOn = new Uint8Array([0x1d, 0x42, 0x01]);
    const reverseOff = new Uint8Array([0x1d, 0x42, 0x00]);
    const doubleSizeOn = new Uint8Array([0x1d, 0x21, 0x11]);
    const doubleSizeOff = new Uint8Array([0x1d, 0x21, 0x00]);
    const label = encoder.encode(' PARCEL \n');
    const spacer = encoder.encode('\n');
    const bytes = new Uint8Array(
      centerOn.length + reverseOn.length + doubleSizeOn.length + label.length +
      doubleSizeOff.length + reverseOff.length + centerOff.length + spacer.length
    );
    let offset = 0;
    for (const chunk of [centerOn, reverseOn, doubleSizeOn, label, doubleSizeOff, reverseOff, centerOff, spacer]) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
  }

  /**
   * Wraps already-formatted receipt/KOT text in real ESC/POS init + cut
   * command bytes.
   */
  private static wrapEscPos(text: string, qrPayload?: string, parcelBanner?: boolean): Uint8Array {
    // B2-063: every free-text field that ends up on a receipt/KOT (dish name, customer name,
    // Chef Notes, ...) is concatenated into `text` upstream with no filtering — a name
    // containing a raw ESC/GS control-byte sequence (e.g. the standard "kick cash drawer"
    // command, 0x1B 0x70 0x00 0x19 0xFA) would be sent to the printer as a real command, not
    // just printed as text. This is the one place every receipt/KOT byte stream passes through
    // before hitting hardware (mirrors the identical fix in packages/api/src/printer.ts), so
    // stripping control characters here catches every current and future field.
    const encoder = new TextEncoder();
    const bannerBytes = parcelBanner ? this.parcelBannerBytes() : new Uint8Array(0);
    const textBytes = encoder.encode(stripControlCharsForPrint(text) + '\n\n');
    const qrBytes = qrPayload ? escPosQrBitmapBytes(qrPayload) : new Uint8Array(0);
    const trailerBytes = encoder.encode(qrPayload ? 'Scan to pay via UPI\n\n\n' : '\n\n\n');
    const initCmd = new Uint8Array([0x1b, 0x40]);
    const cutCmd = new Uint8Array([0x1d, 0x56, 0x42, 0x00]);
    const fullPayload = new Uint8Array(initCmd.length + bannerBytes.length + textBytes.length + qrBytes.length + trailerBytes.length + cutCmd.length);
    let offset = 0;
    fullPayload.set(initCmd, offset); offset += initCmd.length;
    fullPayload.set(bannerBytes, offset); offset += bannerBytes.length;
    fullPayload.set(textBytes, offset); offset += textBytes.length;
    fullPayload.set(qrBytes, offset); offset += qrBytes.length;
    fullPayload.set(trailerBytes, offset); offset += trailerBytes.length;
    fullPayload.set(cutCmd, offset);
    return fullPayload;
  }


  /**
   * Sends already-formatted text to a real NETWORK_LAN printer over raw TCP
   * via the send_escpos_bytes Tauri command.
   */
  private static async dispatchToPrinter(printer: PrinterDevice, text: string, qrPayload?: string, parcelBanner?: boolean): Promise<void> {
    await sendRawToPrinter(printer, this.wrapEscPos(text, qrPayload, parcelBanner));
  }

  /**
   * A freshly activated real restaurant has no printers until the owner adds one (BUG-025).
   * Printing must fail cleanly with that reason - recorded as a FAILED job the cashier can
   * see and retry later - rather than crash the sale on `undefined.lastPrintAt`.
   */
  private static noPrinterJob(
    type: PrintJob['type'],
    payload: string,
    ref: { orderId?: string; orderNumber?: string; tokenNumber?: string; kotId?: string; kotNumber?: string; targetStation?: string }
  ): PrintJob {
    const job = PrintQueueRepository.addJob({
      type,
      printerId: 'no-printer',
      printerName: 'No printer configured',
      rawPayload: payload,
      ...ref
    });
    return PrintQueueRepository.updateJobStatus(job.id, 'FAILED', 'No printer is configured. Add one in Restaurant Admin → Printers.') || job;
  }

  /**
   * BUG-024/026: the one place every print job's real outcome is decided. `addJob` creates a
   * job PENDING (not SUCCESS) precisely so this is the only path that can mark it otherwise.
   * NETWORK_LAN inside the desktop app is the one real transport today; VIRTUAL_EMULATOR is an
   * explicit, dev-only simulator. Every other case — USB/SERIAL/WINDOWS_DRIVER (no native
   * driver exists yet) or NETWORK_LAN outside the desktop app — used to "simulate success"
   * and is now a real, explained failure instead.
   */
  private static async dispatchAndFinalize(job: PrintJob, printer: PrinterDevice, payload: string, qrPayload?: string, parcelBanner?: boolean, bytes?: Uint8Array): Promise<PrintJob> {
    const stored = db.printJobs.find((j) => j.id === job.id);
    if (stored) stored.attempts += 1;
    try {
      // Real transports for network, USB / Windows printers and serial, in the desktop app; only the
      // developer simulator sends nothing.
      if (bytes) await sendRawToPrinter(printer, bytes);
      else await this.dispatchToPrinter(printer, payload, qrPayload, parcelBanner);
      return PrintQueueRepository.updateJobStatus(job.id, 'PRINTED') || job;
    } catch (err: any) {
      return PrintQueueRepository.updateJobStatus(job.id, 'FAILED', err?.message || 'Printer communication failed') || job;
    }
  }

  /**
   * Dispatch Receipt Print Job to Configured Receipt Printer
   */
  public static async printOrderReceipt(order: Order, paperSize?: ReceiptPaperSize): Promise<PrintJob> {
    const printer = this.getPrinterForRole('RECEIPT');
    if (!printer) {
      return this.noPrinterJob(
        paperSize === '58mm' ? 'RECEIPT_58MM' : 'RECEIPT_80MM',
        this.generateReceiptText(order, paperSize || '80mm'),
        { orderId: order.id, orderNumber: order.orderNumber, tokenNumber: order.tokenNumber }
      );
    }
    const effectivePaperSize = paperSize || printer.paperSize || ReceiptRepository.getConfig().paperSize || '80mm';
    const job = this.queueReceiptJob(order, printer, effectivePaperSize);
    return this.dispatchAndFinalize(job, printer, job.rawPayload || '', undefined, false, await this.receiptBytes(order, effectivePaperSize));
  }

  private static queueReceiptJob(order: Order, printer: PrinterDevice, paperSize: ReceiptPaperSize): PrintJob {
    printer.lastPrintAt = new Date().toISOString();
    db.notify();
    return PrintQueueRepository.addJob({
      type: paperSize === '58mm' ? 'RECEIPT_58MM' : 'RECEIPT_80MM',
      printerId: printer.id,
      printerName: printer.name,
      orderId: order.id,
      orderNumber: order.orderNumber,
      tokenNumber: order.tokenNumber,
      rawPayload: this.generateReceiptText(order, paperSize),
      paperSize
    });
  }

  private static queueKotJob(kot: KOTRecord, printer: PrinterDevice): PrintJob {
    printer.lastPrintAt = new Date().toISOString();
    db.notify();
    return PrintQueueRepository.addJob({
      type: 'KOT_TICKET',
      printerId: printer.id,
      printerName: printer.name,
      targetStation: kot.station,
      orderId: kot.orderId,
      orderNumber: kot.orderNumber,
      tokenNumber: kot.tokenNumber,
      kotId: kot.id,
      kotNumber: kot.kotNumber,
      rawPayload: this.generateKOTText(kot, receiptColumns(printer.paperSize || '80mm')),
      paperSize: printer.paperSize || '80mm'
    });
  }

  /**
   * Bill and kitchen tickets as one strip: the bill, a partial cut, then each ticket, so the slips stay joined
   * until someone tears them apart. A ticket routed to a different physical printer is printed there on its own.
   */
  public static async printBillWithKOTs(order: Order, kots: KOTRecord[], paperSize?: ReceiptPaperSize): Promise<PrintJob> {
    const printer = this.getPrinterForRole('RECEIPT');
    const here = printer ? kots.filter((kot) => this.getPrinterForStation(kot.station)?.id === printer.id) : [];
    for (const kot of kots) if (!here.includes(kot)) void this.printKOT(kot);
    if (!printer || here.length === 0) return this.printOrderReceipt(order, paperSize);

    const effectivePaperSize = paperSize || printer.paperSize || ReceiptRepository.getConfig().paperSize || '80mm';
    const bill = this.queueReceiptJob(order, printer, effectivePaperSize);
    const tickets = here.map((kot) => this.queueKotJob(kot, printer));
    const parts = [await this.receiptBytes(order, effectivePaperSize), ...tickets.map((t) => this.wrapEscPos(t.rawPayload || ''))];
    const strip = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    parts.reduce((offset, p) => (strip.set(p, offset), offset + p.length), 0);

    const result = await this.dispatchAndFinalize(bill, printer, bill.rawPayload || '', undefined, false, strip);
    for (const ticket of tickets) {
      PrintQueueRepository.updateJobStatus(ticket.id, result.status === 'PRINTED' ? 'PRINTED' : 'FAILED', result.status === 'PRINTED' ? undefined : result.lastError);
    }
    return result;
  }

  /**
   * Dispatch KOT Print Job to Station Printer
   */
  public static async printKOT(kot: KOTRecord): Promise<PrintJob> {
    const printer = this.getPrinterForStation(kot.station);
    if (!printer) {
      return this.noPrinterJob('KOT_TICKET', this.generateKOTText(kot), {
        orderId: kot.orderId, orderNumber: kot.orderNumber, tokenNumber: kot.tokenNumber,
        kotId: kot.id, kotNumber: kot.kotNumber, targetStation: kot.station
      });
    }
    const job = this.queueKotJob(kot, printer);
    return this.dispatchAndFinalize(job, printer, job.rawPayload || '');
  }

  /**
   * BUG-024: Retry for a failed/pending job that actually re-sends it (the repository's
   * retryJob only re-queues; it used to just flip the job to SUCCESS).
   */
  public static async retryJob(jobId: string): Promise<PrintJob | null> {
    const queued = PrintQueueRepository.retryJob(jobId);
    if (!queued) return null;
    const printer = db.configuredPrinters.find((p) => p.id === queued.printerId) || this.getPrinterForRole('RECEIPT');
    if (!printer) {
      // A job that failed because no printer exists has no printerId to look up, so a retry used to hand
      // `undefined` to the transport and surface "Cannot read properties of undefined (reading 'interfaceType')".
      return PrintQueueRepository.updateJobStatus(queued.id, 'FAILED', 'No printer is configured. Add one in Restaurant Admin → Printers.') || queued;
    }
    const sourceOrder = queued.orderId ? db.orders.find((o) => o.id === queued.orderId) : undefined;
    const bytes = sourceOrder && queued.type?.startsWith('RECEIPT')
      ? await this.receiptBytes(sourceOrder, queued.type === 'RECEIPT_58MM' ? '58mm' : printer.paperSize || '80mm')
      : undefined;
    return this.dispatchAndFinalize(queued, printer, queued.rawPayload || queued.formattedText || '', queued.qrPayload, false, bytes);
  }

  /**
   * Dispatch Manual Reprint with Audit Logging
   */
  public static async reprintReceipt(order: Order, reason?: string, username: string = 'Cashier'): Promise<PrintJob> {
    const printer = this.getPrinterForRole('RECEIPT');
    if (!printer) {
      return this.noPrinterJob('RECEIPT_80MM', this.generateReceiptText(order, '80mm'), {
        orderId: order.id, orderNumber: order.orderNumber, tokenNumber: order.tokenNumber
      });
    }
    const effectivePaperSize = printer.paperSize || ReceiptRepository.getConfig().paperSize || '80mm';
    let job = this.queueReceiptJob(order, printer, effectivePaperSize);
    job.isReprint = true;
    job = { ...(await this.dispatchAndFinalize(job, printer, job.rawPayload || '', undefined, false, await this.receiptBytes(order, effectivePaperSize))), isReprint: true };

    AuditRepository.log({
      action: 'RECEIPT_REPRINT',
      category: 'HARDWARE',
      details: `Reprinted receipt for Invoice #${order.orderNumber} (Reason: ${reason || 'Customer request'}) on ${printer.name}`,
      username
    });

    db.notify();
    return job;
  }

  /**
   * Dispatch Diagnostic Test Slip to Selected Printer
   */
  public static async printTestSlip(printerId: string, paperSize: ReceiptPaperSize = '80mm'): Promise<PrintJob> {
    const printer = db.configuredPrinters.find((p) => p.id === printerId) || this.getPrinterForRole('RECEIPT');
    if (!printer) return this.noPrinterJob('TEST_PAGE', 'JAMANVAAR diagnostic test slip', {});

    // BUG-027: this used to bake a fixed "STATUS: READY (COMMUNICATION OK)" line into the
    // slip itself, sent to the printer before anything was actually attempted — nonsensical
    // (if communication weren't OK, the printer would never receive it to print it), and it
    // made the real result (the job's status, below) irrelevant to what the slip claimed.
    const rawPayload = [
      '========================================',
      '            JAMANVAAR POS',
      '----------------------------------------',
      'HARDWARE DIAGNOSTIC TEST SLIP',
      `DEVICE: ${printer.name}`,
      `ROLE: ${printer.role || 'GENERAL'}`,
      `INTERFACE: ${printer.interfaceType} ${printer.port || printer.ipAddress || ''}`,
      `PAPER SIZE: ${paperSize}`,
      `TIMESTAMP: ${new Date().toLocaleString('en-IN')}`,
      '========================================'
    ].join(String.fromCharCode(10));

    printer.lastTestAt = new Date().toISOString();
    printer.lastPrintAt = new Date().toISOString();
    db.notify();

    const job = PrintQueueRepository.addJob({
      type: 'TEST_PAGE',
      printerId: printer.id,
      printerName: printer.name,
      rawPayload,
      paperSize
    });

    return this.dispatchAndFinalize(job, printer, rawPayload);
  }
}
