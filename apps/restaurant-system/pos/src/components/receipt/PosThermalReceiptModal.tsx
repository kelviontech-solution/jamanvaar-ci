import { ModalBackdrop } from '@jamanvaar/ui';
import React, { useState, useEffect, useRef } from 'react';
import { usePosStore } from '../../store/posStore';
import { ReceiptRepository, db } from '@jamanvaar/database';
import { PosPrinterService } from '../../services/printerService';
import { EBillService } from '@jamanvaar/api';
import { sendReceipt, whatsappReceipt } from '../../cloud/cloudClient';
import { ThermalReceiptView } from '@jamanvaar/ui';
import { X, Printer, Phone, Mail, CheckCircle2, AlertTriangle, Download, RotateCcw, ChevronDown, ChevronUp, UserPlus } from 'lucide-react';
import { PosReceiptCustomer } from './PosReceiptCustomer';

export const PosThermalReceiptModal: React.FC = () => {
  const {
    isReceiptOpen,
    setIsReceiptOpen,
    lastCompletedOrder,
    lastPrintError,
    setIsPrintQueueOpen,
    setActiveTab
  } = usePosStore();

  const [paperWidth, setPaperWidth] = useState<'80mm' | '58mm'>('80mm');
  // This screen appears after every single sale, so it defaults to a calm, compact summary
  // instead of the full itemized thermal mock — the full receipt is one tap away for anyone who
  // wants to check it before printing, not forced on every cashier for every bill.
  const [showFullReceipt, setShowFullReceipt] = useState(false);
  const [printStatus, setPrintStatus] = useState<'IDLE' | 'SUCCESS' | 'FAILED'>('IDLE');
  const [errorMessage, setErrorMessage] = useState('');
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [shareToast, setShareToast] = useState('');
  const [sendError, setSendError] = useState('');
  const [phonePromptOpen, setPhonePromptOpen] = useState(false);
  const [customerOpen, setCustomerOpen] = useState(false);
  const [inputPhone, setInputPhone] = useState('');
  const [isSendingDigital, setIsSendingDigital] = useState(false);
  const [pendingChannel, setPendingChannel] = useState<'WHATSAPP' | 'SMS'>('WHATSAPP');
  const hasInteracted = useRef(false);

  // The actual print already fired automatically at settlement (before this
  // modal ever opened), so this screen is a review/share surface, not a
  // required step — auto-dismiss it so the cashier can start the next sale
  // immediately, unless they're actively using it (share/reprint/download).
  useEffect(() => {
    if (!isReceiptOpen || !lastCompletedOrder) return;
    hasInteracted.current = false;
    setShowFullReceipt(false);
    setCustomerOpen(false);
    setPrintStatus('IDLE');
    setErrorMessage('');
  }, [isReceiptOpen, lastCompletedOrder?.id]);

  // The automatic print dispatch above is async, so its real result (often the printer being off,
  // out of paper, or disconnected) can arrive after this modal is already on screen. Without this,
  // the modal auto-closed a few seconds later with no sign the paper never came out — the cashier
  // just saw "Payment Successful" and assumed billing worked, not that the printer had silently failed.
  useEffect(() => {
    if (!isReceiptOpen || !lastCompletedOrder) return;
    if (lastPrintError) {
      hasInteracted.current = true;
      setPrintStatus('FAILED');
      setErrorMessage(lastPrintError);
      return;
    }
    const timer = setTimeout(() => {
      if (!hasInteracted.current) setIsReceiptOpen(false);
    }, 6000);
    return () => clearTimeout(timer);
  }, [isReceiptOpen, lastCompletedOrder?.id, lastPrintError]);

  if (!isReceiptOpen || !lastCompletedOrder) return null;

  const config = ReceiptRepository.getConfig();
  const order = lastCompletedOrder;
  // With no printer set up there is nothing to retry: setting one up is the useful action.
  const noPrinter = db.configuredPrinters.length === 0;
  const setUpPrinter = () => { hasInteracted.current = true; setIsReceiptOpen(false); setActiveTab('SETTINGS'); };

  const handlePrint = async () => {
    hasInteracted.current = true;
    try {
      const job = await PosPrinterService.printOrderReceipt(order, paperWidth);
      setActiveJobId(job.id);

      // Check if printer is simulated as offline/warning, or a real
      // NETWORK_LAN dispatch genuinely failed.
      if (job.status !== 'PRINTED') {
        setPrintStatus('FAILED');
        setErrorMessage(job.errorMessage || 'Hardware printer offline or paper out');
      } else {
        setPrintStatus('SUCCESS');
        setTimeout(() => setPrintStatus('IDLE'), 3000);
      }
    } catch (err: any) {
      setPrintStatus('FAILED');
      setErrorMessage(err?.message || 'Failed to dispatch ESC/POS command');
    }
  };

  const handleRetryPrint = async () => {
    hasInteracted.current = true;
    if (activeJobId) {
      const retried = await PosPrinterService.retryJob(activeJobId);
      if (retried && retried.status === 'PRINTED') {
        setPrintStatus('SUCCESS');
        setTimeout(() => setPrintStatus('IDLE'), 3000);
      } else {
        setPrintStatus('FAILED');
        setErrorMessage(retried?.errorMessage || 'The printer did not accept the job');
      }
    } else {
      handlePrint();
    }
  };

  const handleWhatsAppClick = () => {
    hasInteracted.current = true;
    // No number on the order, or one that isn't a real mobile number: ask the cashier for it
    // (pre-filled) rather than firing a send that is bound to fail.
    if (!order.customerPhone || !EBillService.validateIndianPhone(order.customerPhone)) {
      setPendingChannel('WHATSAPP');
      setInputPhone(EBillService.sanitizePhoneInput(order.customerPhone ?? ''));
      setPhonePromptOpen(true);
    } else {
      dispatchDigitalReceipt('WHATSAPP', order.customerPhone);
    }
  };

  const dispatchDigitalReceipt = async (channel: 'WHATSAPP' | 'SMS', targetPhone: string) => {
    hasInteracted.current = true;
    if (isSendingDigital) return;
    if (!EBillService.validateIndianPhone(targetPhone)) {
      setSendError('Enter a valid 10-digit Indian mobile number');
      setTimeout(() => setSendError(''), 4000);
      return;
    }
    setPhonePromptOpen(false);
    setIsSendingDigital(true);
    let res;
    try {
      res =
        channel === 'WHATSAPP'
          ? await EBillService.sendWhatsAppBill(order, targetPhone, whatsappReceipt)
          : await EBillService.sendSmsEBill(order, targetPhone, sendReceipt);
    } finally {
      setIsSendingDigital(false);
    }
    ReceiptRepository.addRecord(res.record);
    if (res.success) {
      setShareToast(res.message);
      setTimeout(() => setShareToast(''), 3000);
    } else {
      setSendError(res.message);
      setTimeout(() => setSendError(''), 4000);
    }
  };

  const handleDownloadTxt = () => {
    hasInteracted.current = true;
    const rawText = PosPrinterService.generateReceiptText(order, paperWidth);
    const blob = new Blob([rawText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `jamanvaar_receipt_${order.orderNumber}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setShareToast('Receipt plain text downloaded!');
    setTimeout(() => setShareToast(''), 2500);
  };

  return (
    <ModalBackdrop className="flex items-center justify-center p-3 sm:p-4 select-none animate-in fade-in duration-150">
      <div className="bg-jaman-cream border border-jaman-border rounded-3xl max-w-xl w-full max-h-[92vh] flex flex-col shadow-2xl overflow-hidden">
        {/* POS audit "what can be better" #1: a clear, unmistakable payment-success headline,
            separate from the print/share chrome below it, so staff see "paid" before "receipt". */}
        <div className="bg-emerald-600 text-white px-4 sm:px-5 py-3 flex items-center gap-2.5 shrink-0">
          <CheckCircle2 className="w-6 h-6 shrink-0" aria-hidden="true" />
          <div>
            <p className="text-sm font-extrabold leading-tight">Payment Successful — ₹{order.totalAmount} collected via {order.paymentMethod}</p>
            <p className="text-xs text-emerald-100">Order #{order.orderNumber} • Token #{order.tokenNumber}</p>
          </div>
        </div>

        {/* Top Header */}
        <div className="bg-white border-b border-jaman-border text-jaman-navy p-4 sm:p-5 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <Printer className="w-5 h-5 text-jaman-saffronText" />
            <div>
              <h2 className="text-base font-bold text-jaman-navy leading-tight">Print or send the receipt</h2>
              <span className="text-xs text-slate-500">Choose an option below, or tap Done to start the next order.</span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Paper size only matters once the actual receipt layout is on screen. */}
            {showFullReceipt && (
              <div className="bg-jaman-ivory border border-jaman-border rounded-xl p-0.5 flex text-xs">
                <button
                  onClick={() => setPaperWidth('80mm')}
                  className={`px-2.5 py-1 rounded-lg font-bold transition-colors ${
                    paperWidth === '80mm'
                      ? 'bg-jaman-saffron text-white shadow-xs'
                      : 'text-slate-500 hover:text-jaman-navy'
                  }`}
                >
                  80mm
                </button>
                <button
                  onClick={() => setPaperWidth('58mm')}
                  className={`px-2.5 py-1 rounded-lg font-bold transition-colors ${
                    paperWidth === '58mm'
                      ? 'bg-jaman-saffron text-white shadow-xs'
                      : 'text-slate-500 hover:text-jaman-navy'
                  }`}
                >
                  58mm
                </button>
              </div>
            )}

            <button
              onClick={() => setIsReceiptOpen(false)}
              aria-label="Close receipt"
              className="p-1.5 rounded-xl hover:bg-slate-100 text-slate-500 hover:text-jaman-navy transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Receipt Body: a calm, compact summary by default (this screen appears after every
            sale) — the full itemized thermal mock is one tap away via "View full receipt", not
            forced on screen for every bill. */}
        <div className="flex-1 overflow-y-auto">
          {!showFullReceipt ? (
            <div className="p-4 sm:p-6 space-y-3">
              <ul className="divide-y divide-slate-100 bg-white rounded-2xl border border-jaman-border overflow-hidden">
                {order.items.map((item, idx) => (
                  <li key={idx} className="flex items-center justify-between px-4 py-2.5 text-sm">
                    <span className="text-jaman-navy font-semibold truncate pr-2">
                      {item.quantity} × {item.name}
                      {item.modifiers?.length ? <span className="font-normal text-slate-500"> · {item.modifiers.map((m) => m.optionName).join(' · ')}</span> : null}
                    </span>
                    <span className="text-slate-600 font-mono shrink-0">₹{item.totalPrice}</span>
                  </li>
                ))}
              </ul>
              <div className="bg-white rounded-2xl border border-jaman-border px-4 py-3 space-y-1 text-sm">
                <div className="flex items-center justify-between text-slate-600">
                  <span>Subtotal</span>
                  <span className="font-mono">₹{order.subtotal}</span>
                </div>
                {order.taxAmount > 0 && (
                  <div className="flex items-center justify-between text-slate-600">
                    <span>Tax</span>
                    <span className="font-mono">₹{order.taxAmount}</span>
                  </div>
                )}
                <div className="flex items-center justify-between text-jaman-navy font-bold pt-1 border-t border-slate-100">
                  <span>Total</span>
                  <span className="font-mono">₹{order.totalAmount}</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => { hasInteracted.current = true; setShowFullReceipt(true); }}
                className="w-full h-10 rounded-xl border border-jaman-border text-jaman-navy text-xs font-bold flex items-center justify-center gap-1.5 hover:bg-white transition-colors"
              >
                <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                <span>View full receipt</span>
              </button>
            </div>
          ) : (
            <div className="p-4 sm:p-6 bg-slate-200/70 flex flex-col items-center justify-start gap-3">
              <ThermalReceiptView
                order={order}
                config={config}
                paperSize={paperWidth}
              />
              <button
                type="button"
                onClick={() => { hasInteracted.current = true; setShowFullReceipt(false); }}
                className="text-xs font-bold text-slate-600 hover:text-jaman-navy flex items-center gap-1"
              >
                <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Hide full receipt</span>
              </button>
            </div>
          )}
        </div>

        {/* Status Banners */}
        {shareToast && (
          <div className="p-2.5 bg-emerald-50 text-emerald-800 text-xs font-bold text-center border-t border-emerald-200">
            {shareToast}
          </div>
        )}

        {sendError && (
          <div className="p-2.5 bg-rose-50 text-rose-900 text-xs font-bold text-center border-t border-rose-200">
            {sendError}
          </div>
        )}

        {printStatus === 'SUCCESS' && (
          <div className="p-2.5 bg-emerald-500 text-white text-xs font-bold text-center flex items-center justify-center gap-1.5">
            <CheckCircle2 className="w-4 h-4" />
            <span>Receipt printed ({paperWidth}).</span>
          </div>
        )}

        {printStatus === 'FAILED' && (
          <div className="p-3 bg-rose-50 border-t border-rose-200 text-rose-900 text-xs flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-bold">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{noPrinter ? 'No printer is set up, so nothing was printed. The receipt is kept in the print queue.' : `Printer unavailable (${errorMessage || 'Check USB/LAN connection'}). The receipt has not printed.`}</span>
            </div>
            <div className="flex items-center gap-1.5">
              {!noPrinter && (
                <button
                  onClick={handleRetryPrint}
                  className="px-2.5 py-1 bg-rose-600 text-white font-bold rounded-lg hover:bg-rose-700 flex items-center gap-1"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Retry Print</span>
                </button>
              )}
              <button
                onClick={noPrinter ? setUpPrinter : () => setIsPrintQueueOpen(true)}
                className={noPrinter ? 'px-3 py-1 bg-rose-600 text-white font-bold rounded-lg hover:bg-rose-700' : 'px-2.5 py-1 bg-white border border-rose-300 text-rose-800 font-bold rounded-lg hover:bg-rose-100'}
              >
                {noPrinter ? 'Set Up Printer' : 'Choose Printer'}
              </button>
              <button
                onClick={() => setIsReceiptOpen(false)}
                className="px-2.5 py-1 bg-white border border-slate-300 text-slate-700 font-bold rounded-lg hover:bg-slate-100"
              >
                Print Later
              </button>
            </div>
          </div>
        )}

        {/* Customer Phone Prompt for WhatsApp/SMS Share */}
        {phonePromptOpen && (
          <div className="p-3 bg-jaman-navy text-white border-t border-jaman-darkBorder flex items-center justify-between gap-2">
            <span className="text-xs font-semibold">Enter Customer {pendingChannel === 'WHATSAPP' ? 'WhatsApp' : 'Mobile'} #:</span>
            <div className="flex items-center gap-1.5">
              <input
                type="tel"
                inputMode="numeric"
                maxLength={10}
                autoFocus
                placeholder="10-digit mobile"
                value={inputPhone}
                onChange={(e) => setInputPhone(EBillService.sanitizePhoneInput(e.target.value))}
                onKeyDown={(e) => { if (e.key === 'Enter') dispatchDigitalReceipt(pendingChannel, inputPhone); }}
                className="bg-jaman-deepNavy border border-jaman-darkBorder rounded-lg px-2 py-1 text-xs text-white w-36 font-mono focus:outline-hidden focus:border-jaman-saffron"
              />
              <button
                onClick={() => dispatchDigitalReceipt(pendingChannel, inputPhone)}
                disabled={isSendingDigital || !EBillService.validateIndianPhone(inputPhone)}
                className="px-3 py-1 bg-jaman-saffron text-white rounded-lg font-bold text-xs disabled:opacity-50"
              >
                Send
              </button>
              <button
                onClick={() => setPhonePromptOpen(false)}
                className="px-2 py-1 bg-white/10 text-slate-300 rounded-lg text-xs"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {customerOpen && !order.customerPhone && (
          <PosReceiptCustomer
            order={order}
            onAttached={(updated) => { usePosStore.getState().setLastCompletedOrder(updated); setCustomerOpen(false); }}
            onClose={() => setCustomerOpen(false)}
          />
        )}

        {/* Bottom Actions Bar */}
        <div className="bg-white border-t border-jaman-border p-4 flex flex-wrap items-center justify-between gap-3 shrink-0">
          {/* Digital Receipt Options */}
          <div className="flex items-center gap-1.5">
            <button
              onClick={handleWhatsAppClick}
              className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 hover:bg-emerald-100 text-xs font-bold flex items-center gap-1.5 transition-colors"
              title="Share E-Bill via WhatsApp"
            >
              <Phone className="w-3.5 h-3.5" />
              <span>WhatsApp</span>
            </button>

            <button
              onClick={() => {
                if (order.customerPhone) {
                  dispatchDigitalReceipt('SMS', order.customerPhone);
                } else {
                  setPendingChannel('SMS');
                  setPhonePromptOpen(true);
                }
              }}
              className="p-2.5 rounded-xl bg-blue-50 border border-blue-200 text-blue-700 hover:bg-blue-100 text-xs font-bold flex items-center gap-1.5 transition-colors"
            >
              <Mail className="w-3.5 h-3.5" />
              <span>SMS</span>
            </button>

            <button
              onClick={handleDownloadTxt}
              className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 hover:bg-slate-100 text-xs font-bold flex items-center gap-1.5 transition-colors"
              title="Download Plain ESC/POS TXT"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Save TXT</span>
            </button>

            <button
              type="button"
              disabled={!!order.customerPhone}
              aria-expanded={customerOpen}
              onClick={() => { hasInteracted.current = true; setPhonePromptOpen(false); setCustomerOpen((open) => !open); }}
              className="p-2.5 rounded-xl bg-white border border-jaman-border text-jaman-navy hover:border-jaman-saffron text-xs font-bold flex items-center gap-1.5 transition-colors disabled:bg-jaman-cream disabled:hover:border-jaman-border max-w-[160px]"
              title={order.customerPhone ? 'Customer on this bill' : 'Add this customer to CRM'}
            >
              <UserPlus className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{order.customerPhone ? order.customerName || order.customerPhone : 'CRM'}</span>
            </button>
          </div>

          {/* Primary & Done Actions */}
          <div className="flex items-center gap-2">
            <button
              onClick={() => setIsReceiptOpen(false)}
              className="px-5 py-2.5 rounded-xl border border-slate-300 font-bold text-xs text-slate-700 hover:bg-slate-100 transition-colors flex items-center gap-1"
            >
              <CheckCircle2 className="w-4 h-4 text-emerald-700" />
              <span>Done</span>
            </button>

            <button
              onClick={noPrinter ? setUpPrinter : handlePrint}
              className="px-6 py-2.5 rounded-xl bg-jaman-saffron hover:bg-jaman-orange text-white font-extrabold text-xs uppercase tracking-wider flex items-center gap-2 shadow-lg shadow-jaman-saffron/25 transition-transform active:scale-95"
            >
              <Printer className="w-4 h-4" />
              <span>{noPrinter ? 'Set Up Printer' : 'Print Receipt'}</span>
            </button>
          </div>
        </div>
      </div>
    </ModalBackdrop>
  );
};
