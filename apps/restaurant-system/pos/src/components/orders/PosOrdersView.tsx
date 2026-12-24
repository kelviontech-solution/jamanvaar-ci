import { QrServiceInbox, ModalBackdrop } from '@jamanvaar/ui';
import {deviceFetch} from '../../cloud/cloudClient';
const qrRequestsApi=async<T,>(path:string,method='GET',body?:unknown):Promise<T>=>{const r=await deviceFetch('/api/v1/restaurant/qr/operations'+path,{method,headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});const d=await r.json();if(!r.ok)throw new Error(d.message||'Request unavailable');return d;};
import React, { useState, useMemo } from 'react';
import { usePosStore } from '../../store/posStore';
import { commitOrderReturn, commitVerifiedOnlineCollection } from '../../services/financialActions';
import { db, OrderRepository, BusinessDayRepository, summarizeStations, RiderRepository } from '@jamanvaar/database';
import { SyncOutboxEngine } from '@jamanvaar/sync';
import { Order, OrderStatus } from '@jamanvaar/types';
import { formatINR, getOrderSource, restaurantGstRate, taxLabels } from '@jamanvaar/utils';
import { getPaymentStatus } from '../../cloud/cloudClient';
import { QrOrdersInbox } from './QrOrdersInbox';
import { outstandingBillAmount } from '@jamanvaar/utils';
import { LicenseRepository } from '@jamanvaar/database';
import { ShoppingBag, Search, CheckCircle2, Clock, Printer, CreditCard, ChefHat, Eye, Sparkles, History, Flame, Undo2, Ban, QrCode, Smartphone, Monitor } from 'lucide-react';
import { useConfirm, OrderActivityView, type CanonicalOrderActivity } from '@jamanvaar/ui';
const loadOrderActivity = async (id: string): Promise<CanonicalOrderActivity> => { const response = await deviceFetch(`/api/v1/orders/sync/${encodeURIComponent(id)}/activity`); if (!response.ok) throw new Error('Order activity unavailable'); return response.json(); };

export const PosOrdersView: React.FC = () => {
  const { notify, confirm, confirmDialog } = useConfirm();
  const {
    setSelectedTable,
    loadOrderFromTable,
    setActiveTab,
    setLastCompletedOrder,
    setIsReceiptOpen,
    setIsPaymentOpen,
    requestManagerOverride,
    currentUser,
    orderInboxMode,
    setOrderInboxMode
  } = usePosStore();

  const [scopeFilter, setScopeFilter] = useState<'ACTIVE_DAY' | 'ALL_DAYS'>('ACTIVE_DAY');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [sourceFilter, setSourceFilter] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [checkingOrderId, setCheckingOrderId] = useState<string | null>(null);
  const [qrServiceOpen, setQrServiceOpen] = useState(false);
  const [refundVoidMode, setRefundVoidMode] = useState<'REFUND' | 'VOID' | null>(null);
  const [refundVoidReason, setRefundVoidReason] = useState('');
  const [refundAmountInput, setRefundAmountInput] = useState('');
  const [refundVoidError, setRefundVoidError] = useState('');

  const activeDay = BusinessDayRepository.getActiveBusinessDay();
  const allOrders = db.orders;

  // Filter orders according to active business day vs historical archive
  const scopedOrders = (() => {
    if (scopeFilter === 'ALL_DAYS' || orderInboxMode === 'COLLECTIONS') {
      return allOrders;
    }
    // ACTIVE_DAY: Show orders belonging to the currently open business day
    return allOrders.filter(o => BusinessDayRepository.orderBelongsToBusinessDay(o, activeDay));
  })();

  const filteredOrders = useMemo(() => {
    return scopedOrders.filter((o) => {
      if (orderInboxMode === 'COLLECTIONS' && outstandingBillAmount(o) === 0) return false;
      if (statusFilter !== 'ALL' && o.orderStatus !== statusFilter) return false;
      if (sourceFilter !== 'ALL') {
        const orderSrc = getOrderSource(o);
        if (orderSrc !== sourceFilter) return false;
      }

      if (search.trim()) {
        const q = search.toLowerCase();
        const matchNum = o.orderNumber.toLowerCase().includes(q);
        const matchToken = o.tokenNumber.toLowerCase().includes(q);
        const matchCust = o.customerName?.toLowerCase().includes(q) || o.customerPhone?.includes(q) || o.customerNotes?.toLowerCase().includes(q);
        return matchNum || matchToken || matchCust;
      }
      return true;
    });
  }, [scopedOrders, statusFilter, sourceFilter, search, orderInboxMode]);

  // Session KPIs
  const sessionStats = useMemo(() => {
    const total = scopedOrders.length;
    const completed = scopedOrders.filter((o) => o.orderStatus === 'COMPLETED').length;
    const active = scopedOrders.filter((o) => o.orderStatus === 'PREPARING' || o.orderStatus === 'READY' || o.orderStatus === 'CONFIRMED' || o.orderStatus === 'NEW').length;
    const totalSales = scopedOrders
      .filter((o) => o.paymentStatus === 'SUCCESS' && !['CANCELLED','REFUNDED'].includes(o.orderStatus))
      .reduce((sum, o) => sum + o.totalAmount, 0);

    return { total, completed, active, totalSales };
  }, [scopedOrders]);

  // BUG: this always called OrderRepository.settleOrder(order.id, 'CASH', ...) directly -- Live
  // Orders offered no way to settle a bill with UPI, card, split payment, or anything but cash,
  // unlike the normal Billing/Menu checkout flow (PosPaymentModal) which offers all of them. Now
  // loads the order into the cart (same mechanism a bill-request notification already uses) and
  // opens that same full payment modal, instead of a one-click cash-only shortcut.
  const handleSettleOrder = async (order: Order) => {
    if (order.orderStatus === 'CANCELLED' || order.orderStatus === 'REFUNDED') {
      await notify({ title: 'Order cannot be settled', message: 'This order is cancelled or refunded and cannot be settled.' });
      return;
    }
    if (order.source_type === 'QR_TABLE' && order.orderStatus === 'DRAFT') {
      await notify({ title: 'Waiting for online payment', message: 'This QR order is awaiting online payment verification. Ask the guest to continue payment on their phone.' });
      return;
    }
    const isUnconfirmedKioskUpi = order.paymentMethod === 'UPI' && order.paymentStatus === 'PENDING';
    // A UPI attempt may have landed at Razorpay moments after the kiosk gave
    // up waiting — check the real cloud status before trusting the customer's
    // word, so the counter is never asked to collect a payment method on top
    // of one that already went through.
    if (isUnconfirmedKioskUpi && order.paymentTransactionId) {
      setCheckingOrderId(order.id);
      let serverConfirmed = false;
      try {
        const result = await getPaymentStatus(order.paymentTransactionId);
        setCheckingOrderId(null);
        if (result.status === 'SUCCESS') {
          serverConfirmed = true;
          const saved = await commitVerifiedOnlineCollection(order.id, order.paymentTransactionId);
          void SyncOutboxEngine.flush();
          setLastCompletedOrder(saved.order);
          setIsReceiptOpen(true);
          await db.acknowledgeFinancialMutation(saved.operationId);
          await notify({ title: 'Already paid via UPI', message: 'Do not collect payment again. The receipt reflects the online payment.', confirmLabel: 'Got it' });
          return;
        }
        if (!['FAILED', 'USER_DROPPED', 'CANCELLED', 'EXPIRED'].includes(result.status)) {
          await notify({ title: 'Online payment is still pending', message: 'Keep the original reference and check again. Do not collect cash or start another payment while this attempt is unresolved.' });
          return;
        }
        // result.status is a definite, server-verified answer (e.g. FAILED) — not an exception —
        // so it is safe to fall through to manual settlement below.
      } catch {
        if (serverConfirmed) {
          setCheckingOrderId(null);
          await notify({ title: 'Online payment verified; local save needs recovery', message: 'The server confirmed the original payment. Do not collect again. Retry this same bill to recover its local receipt.' });
          return;
        }
        // F25: "could not verify" (network/device-auth failure) is NOT the same thing as "verified
        // unpaid", and must not silently fall through to the same manual settlement screen as a
        // genuine failure — that risks charging the guest twice for a payment that actually went
        // through moments earlier. Offer a retry, and otherwise require an audited manager
        // override before settling this specific order without a verified status.
        setCheckingOrderId(null);
        const retry = await confirm({
          title: 'Could not verify UPI payment status',
          message: 'A connection or device issue stopped us from confirming whether this payment already went through. Collecting cash or card now could charge the guest twice. Retry the check, or ask a manager to approve settling without verification.',
          confirmLabel: 'Retry check',
          cancelLabel: 'Ask manager to proceed',
          tone: 'danger'
        });
        if (retry) { void handleSettleOrder(order); return; }
        requestManagerOverride(
          'SETTLE_UNVERIFIED_PAYMENT',
          `Settle Order #${order.orderNumber} without a verified payment status`,
          `${currentUser?.fullName || 'Cashier'} could not verify this order's UPI payment status (connection/device issue) and requests to proceed to manual settlement without that verification.`,
          () => {
            const settleResult = usePosStore.getState().loadOrderForSettlement(order.id);
            if (settleResult.ok) setIsPaymentOpen(true);
          }
        );
        return;
      }
    }

    const settleResult = usePosStore.getState().loadOrderForSettlement(order.id);
    if (!settleResult.ok) {
      await notify({ title: 'Cannot settle this order yet', message: settleResult.reason });
      return;
    }
    setIsPaymentOpen(true);
  };

  const handleAdvanceStatus = (orderId: string, nextStatus: OrderStatus) => {
    OrderRepository.updateOrderStatus(orderId, nextStatus, 'POS Cashier');
  };

  const openRefundVoid = (mode: 'REFUND' | 'VOID') => {
    if (!selectedOrder) return;
    setRefundVoidMode(mode);
    setRefundVoidReason('');
    setRefundAmountInput(selectedOrder.totalAmount.toString());
    setRefundVoidError('');
  };

  const submitRefundVoid = () => {
    if (!selectedOrder || !refundVoidMode) return;
    if (!refundVoidReason.trim()) {
      setRefundVoidError('Please enter a reason.');
      return;
    }

    const orderId = selectedOrder.id;
    const mode = refundVoidMode;
    const reason = refundVoidReason.trim();
    const amount = Number(refundAmountInput);
    if (mode === 'REFUND' && selectedOrder.paymentMethod === 'UPI' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(selectedOrder.paymentTransactionId ?? '')) {
      void notify({ title: 'Record the online-payment return in Bills & Invoices', message: 'Return the money to the guest by cash or your own UPI, then record it in Bills & Invoices. This system records the return; it does not send money through Razorpay.' }); return;
    }

    requestManagerOverride(
      mode === 'REFUND' ? 'REFUND' : 'VOID_ORDER',
      mode === 'REFUND' ? `Refund Order #${selectedOrder.orderNumber}` : `Void Order #${selectedOrder.orderNumber}`,
      `${currentUser?.fullName || 'Cashier'} requested a ${mode === 'REFUND' ? `₹${amount} refund` : 'void'} — ${reason}`,
      async (managerName: string) => {
        try {
          const savedReturn = await commitOrderReturn({ kind: mode, orderId, amount: mode === 'REFUND' ? amount : undefined, reason, actor: managerName });
          setSelectedOrder(savedReturn.order);
          setRefundVoidMode(null);
          try { await db.acknowledgeFinancialMutation(savedReturn.operationId); }
          catch { await notify({ title: 'Return saved', message: 'Local acknowledgement needs recovery. Do not issue another return for this operation.' }); }
        } catch (err: any) {
          setRefundVoidError(err?.message || 'Action failed.');
        }
      }
    );
  };

  return (
    <>
    <div className="flex-1 flex flex-col h-full bg-jaman-cream p-4 sm:p-6 overflow-hidden select-none">
      {(LicenseRepository.getLicense()?.entitlements.qrTableOrdering || allOrders.some(o => o.source_type === 'QR_TABLE')) && <>
        {orderInboxMode !== 'COLLECTIONS' && <QrOrdersInbox actor={currentUser?.fullName || 'Cashier'}/>}
        <details className="mb-3 shrink-0 rounded-xl border border-jaman-border bg-white" onToggle={e => setQrServiceOpen(e.currentTarget.open)}><summary className="min-h-11 p-3 text-sm font-bold cursor-pointer">Table service requests</summary>{qrServiceOpen && <QrServiceInbox api={qrRequestsApi}/>}</details>
      </>}
      {/* Header & Session Scope Indicator */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4 shrink-0">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-extrabold text-jaman-navy flex items-center gap-2">
              <ShoppingBag className="w-6 h-6 text-jaman-saffronText" />
              <span>{orderInboxMode === 'COLLECTIONS' ? 'Outstanding bills' : 'Live Restaurant Orders'}</span>
            </h1>
            <span className="text-xs font-black bg-emerald-100 text-emerald-800 px-2.5 py-0.5 rounded-full flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
              {orderInboxMode === 'COLLECTIONS' ? 'All business dates' : activeDay.status === 'OPEN' ? 'Session Active' : 'Session Closing'}
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            {orderInboxMode === 'COLLECTIONS' ? 'Collect outstanding balances from kiosk, QR, captain and counter orders. Completed service does not mean paid.' : scopeFilter === 'ACTIVE_DAY'
              ? `Showing real-time orders for current business session: ${activeDay.displayDate} (${activeDay.id})`
              : 'Viewing complete database order archive across all past and closed business sessions.'}
          </p>
        </div>

        {/* Scope Pill Selector: Active Session vs Complete History */}
        <div className="flex items-center gap-1.5 bg-white border border-jaman-border p-1 rounded-2xl shadow-2xs">
          <button
            type="button"
            onClick={() => {setScopeFilter('ACTIVE_DAY');setOrderInboxMode('ALL');}}
            className={`px-3 py-1.5 rounded-xl text-xs font-black flex items-center gap-1.5 transition-all cursor-pointer ${
              scopeFilter === 'ACTIVE_DAY'
                ? 'bg-jaman-saffron text-white shadow-xs'
                : 'text-slate-600 hover:text-jaman-navy hover:bg-slate-50'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Active Session ({activeDay.orderCount || scopedOrders.length})</span>
          </button>

          <button
            type="button"
            onClick={() => {setScopeFilter('ALL_DAYS');setOrderInboxMode('ALL');}}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
              scopeFilter === 'ALL_DAYS'
                ? 'bg-jaman-navy text-white shadow-xs'
                : 'text-slate-600 hover:text-jaman-navy hover:bg-slate-50'
            }`}
            title="View complete historical orders across all past days"
          >
            <History className="w-3.5 h-3.5" />
            <span>All History ({allOrders.length})</span>
          </button>
        </div>
      </div>

      {/* Filter Controls & Search */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4 shrink-0">
        {/* Search */}
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search orders" placeholder="Search order #, token, table, customer..."
            className="w-full bg-white border border-jaman-border rounded-xl pl-9 pr-3 py-2 text-xs font-semibold text-jaman-navy placeholder:text-slate-500 focus:outline-none focus:border-jaman-saffron"
          />
        </div>

        <div className="flex gap-2" aria-label="Order workspace">
          <button type="button" onClick={() => {setOrderInboxMode('ALL');setStatusFilter('ALL');}} className="min-h-11 px-3 rounded-xl border border-jaman-border font-bold text-sm">All orders</button>
          <button type="button" onClick={() => {setOrderInboxMode('COLLECTIONS');setStatusFilter('ALL');}} className={`min-h-11 px-3 rounded-xl font-bold text-sm ${orderInboxMode === 'COLLECTIONS' ? 'bg-jaman-saffron text-white' : 'bg-amber-50 text-amber-900'}`}>Outstanding bills · {allOrders.filter(o => outstandingBillAmount(o) > 0).length} · {formatINR(allOrders.reduce((sum,o) => sum+outstandingBillAmount(o),0))}</button>
        </div>
        {/* Source Pills */}
        <div className="flex items-center gap-1 bg-white border border-jaman-border p-1 rounded-xl shadow-2xs overflow-x-auto">
          {[
            { id: 'ALL', label: 'All Sources' },
            { id: 'QR_TABLE', label: 'QR Table' },
            { id: 'POS', label: 'Counter POS' },
            { id: 'KIOSK', label: 'Self-Order Kiosk' },
            { id: 'CAPTAIN', label: 'Floor Captain' }
          ].map((src) => (
            <button
              key={src.id}
              type="button"
              onClick={() => setSourceFilter(src.id)}
              className={`px-3 py-1 rounded-lg text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                sourceFilter === src.id
                  ? 'bg-jaman-navy text-white shadow-xs font-black'
                  : 'text-slate-600 hover:text-jaman-navy'
              }`}
            >
              {src.label}
            </button>
          ))}
        </div>

        {/* Status Pills */}
        <div className="flex items-center gap-1 bg-white border border-jaman-border p-1 rounded-xl shadow-2xs">
          {['ALL', 'NEW', 'CONFIRMED', 'PREPARING', 'READY', 'SERVED', 'COMPLETED'].map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold capitalize transition-colors cursor-pointer ${
                statusFilter === st
                  ? 'bg-jaman-saffron text-white shadow-xs font-black'
                  : 'text-slate-600 hover:text-jaman-navy'
              }`}
            >
              {st.toLowerCase()}
            </button>
          ))}
        </div>
      </div>

      {/* Orders List & Preview Pane */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-4 overflow-hidden">
        {/* Left: Orders Table */}
        <div className="lg:col-span-8 bg-white border border-jaman-border rounded-2xl overflow-y-auto shadow-2xs divide-y divide-slate-100">
          {filteredOrders.length > 0 ? (
            filteredOrders.map((order) => {
              const isQr = order.source_type === 'QR_TABLE' || order.orderType === 'QR_TABLE';
              const isKiosk =
                !isQr &&
                (order.source_type === 'KIOSK' ||
                  (order.kioskId?.startsWith('KIOSK') && order.source_type !== 'POS' && order.source_type !== 'CAPTAIN'));
              const isCaptain = !isQr && order.source_type === 'CAPTAIN';
              // Any PENDING order can be settled with cash at the counter —
              // not just ones the customer picked "Cash" for upfront. A
              // kiosk order whose UPI attempt failed or timed out still
              // carries paymentMethod: 'UPI' with paymentStatus: 'PENDING',
              // and staff need to be able to collect cash for it too.
              const isPendingOnlineQr = order.source_type === 'QR_TABLE' && order.orderStatus === 'DRAFT';
              const isCounterCashPending = outstandingBillAmount(order) > 0 && !isPendingOnlineQr;
              // This specific order attempted a real UPI payment first —
              // Razorpay's webhook (or this kiosk's own background
              // reconciliation) may still confirm it after the visible
              // countdown gave up, so staff should check with the customer
              // before accepting cash for exactly this case.
              const isUnconfirmedKioskUpi = isKiosk && order.paymentMethod === 'UPI' && order.paymentStatus === 'PENDING';

              return (
                <div
                  key={order.id}
                  onClick={() => setSelectedOrder(order)}
                  className={`p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 cursor-pointer transition-colors ${
                    selectedOrder?.id === order.id
                      ? 'bg-amber-50/60 border-l-4 border-l-jaman-saffron'
                      : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-black text-sm text-jaman-navy">
                        #{order.orderNumber}
                      </span>
                      <span className="text-xs font-black bg-jaman-saffron text-white px-2 py-0.5 rounded-md font-mono">
                        Token #{order.tokenNumber}
                      </span>
                      <span className="text-[10px] font-bold bg-slate-100 text-slate-600 px-2 py-0.5 rounded uppercase">
                        {order.orderType}
                      </span>
                      {isQr ? (
                        <span className="text-[10px] font-black bg-amber-100 text-amber-900 border border-amber-300 px-2 py-0.5 rounded">
                          <QrCode className="w-3 h-3 inline -mt-0.5 mr-1" />QR Table {order.tableNumber ? `(T-${order.tableNumber})` : ''}
                        </span>
                      ) : isKiosk ? (
                        <span className="text-[10px] font-bold bg-purple-50 text-purple-700 border border-purple-200 px-1.5 py-0.5 rounded">
                          <Smartphone className="w-3 h-3 inline -mt-0.5 mr-1" />Kiosk ({order.kioskId || 'KIOSK-01'})
                        </span>
                      ) : isCaptain ? (
                        <span className="text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 px-1.5 py-0.5 rounded">
                          <ChefHat className="w-3 h-3 inline -mt-0.5 mr-1" />Captain {order.tableNumber ? `(T-${order.tableNumber})` : ''}
                        </span>
                      ) : (
                        <span className="text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200 px-1.5 py-0.5 rounded">
                          <Monitor className="w-3 h-3 inline -mt-0.5 mr-1" />Counter POS
                        </span>
                      )}
                    </div>

                    <div className="text-xs text-slate-500 flex items-center gap-2">
                      <Clock className="w-3.5 h-3.5 text-slate-500" />
                      <span>
                        {new Date(order.createdAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit'
                        })}
                      </span>
                      <span>•</span>
                      <span>{order.items.length} items</span>
                      {order.customerName && (
                        <>
                          <span>•</span>
                          <span>{order.customerName}</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-3 self-end sm:self-center">
                    <div className="text-right">
                      <div className="font-mono font-black text-base text-jaman-navy">
                        {formatINR(order.totalAmount)}
                      </div>
                      <span
                        className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full inline-block ${
                          order.orderStatus === 'COMPLETED'
                            ? 'bg-emerald-100 text-emerald-800'
                            : order.orderStatus === 'PREPARING'
                            ? 'bg-amber-100 text-amber-800'
                            : order.orderStatus === 'READY'
                            ? 'bg-blue-100 text-blue-800'
                            : 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {order.orderStatus}
                      </span>
                      {/* POS audit Phase 2 #3: orderStatus flips to COMPLETED the moment payment
                          settles, regardless of whether the kitchen has actually finished the
                          dishes -- paymentStatus and kitchen progress are genuinely separate
                          facts the single badge above was hiding. Shown only when they disagree,
                          so the common case (both actually done) stays uncluttered. */}
                      {order.orderStatus === 'COMPLETED' &&
                        order.items.some((it) => it.kitchenStatus === 'PENDING' || it.kitchenStatus === 'PREPARING') && (
                          <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full inline-block bg-amber-100 text-amber-800 mt-1">
                            Kitchen: preparing
                          </span>
                        )}
                    </div>

                    {isPendingOnlineQr && <p className="text-xs font-bold text-amber-700">Online payment pending — awaiting verification</p>}
                    {outstandingBillAmount(order) > 0 && <span className="rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-xs font-bold text-amber-900">Payment due {formatINR(outstandingBillAmount(order))}</span>}
                    {/* Settle Action — opens the same Payment & Settlement modal (cash/UPI/card/split/etc.) the normal checkout flow uses */}
                    {isCounterCashPending && (
                      <div className="flex flex-col items-end gap-1">
                        {isUnconfirmedKioskUpi && (
                          <p className="text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-1 rounded max-w-[220px] text-right">
                            Attempted UPI first — confirm with the customer they haven't already paid online before settling another way.
                          </p>
                        )}
                        <button
                          type="button"
                          disabled={checkingOrderId === order.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleSettleOrder(order);
                          }}
                          className="min-h-11 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 disabled:cursor-wait text-white font-extrabold text-xs flex items-center gap-1 shadow-sm active:scale-95 cursor-pointer"
                          title={isUnconfirmedKioskUpi ? 'Checks the real UPI payment status, then opens Cash / UPI / Card / Split settlement' : 'Opens Cash / UPI / Card / Split settlement'}
                        >
                          <CreditCard className="w-3.5 h-3.5" />
                          <span>{checkingOrderId === order.id ? 'Checking…' : 'Settle'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          ) : (
            <div className="p-12 text-center text-slate-500 space-y-3">
              <CheckCircle2 className="w-12 h-12 text-emerald-500 mx-auto" />
              <h3 className="font-black text-base text-jaman-navy">
                {scopeFilter === 'ACTIVE_DAY'
                  ? `Active Session Ready • 0 Live Orders`
                  : 'No Orders Found in Archive'}
              </h3>
              <p className="text-xs text-slate-500 max-w-sm mx-auto leading-relaxed">
                {scopeFilter === 'ACTIVE_DAY'
                  ? `Business Day ${activeDay.displayDate} is open and ready. New orders from Kiosk, Captain, or Counter POS will appear here automatically.`
                  : 'No orders match your active search or status filters.'}
              </p>
              {scopeFilter === 'ACTIVE_DAY' && allOrders.length > 0 && (
                <button
                  type="button"
                  onClick={() => setScopeFilter('ALL_DAYS')}
                  className="px-4 py-2 bg-white border border-jaman-border hover:border-jaman-saffron text-jaman-navy rounded-xl text-xs font-bold transition-all shadow-2xs cursor-pointer active:scale-95 inline-flex items-center gap-1.5"
                >
                  <History className="w-3.5 h-3.5 text-jaman-saffronText" />
                  <span>View Past Orders History ({allOrders.length})</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Right: Selected Order Detail Preview Pane */}
        <div className={`lg:col-span-4 bg-white border border-jaman-border rounded-2xl p-5 shadow-2xs ${selectedOrder ? 'flex' : 'hidden lg:flex'} flex-col justify-between overflow-y-auto`}>
          {selectedOrder ? (
            <div className="space-y-4">
              <div className="border-b border-slate-100 pb-3">
                <div className="flex items-center justify-between">
                  <span className="font-mono font-black text-lg text-jaman-navy">
                    #{selectedOrder.orderNumber}
                  </span>
                  <span className="text-xs font-black bg-jaman-saffron text-white px-2 py-0.5 rounded-md font-mono">
                    Token #{selectedOrder.tokenNumber}
                  </span>
                </div>
                <span className="text-xs text-slate-500 block mt-0.5">
                  {new Date(selectedOrder.createdAt).toLocaleString('en-IN', {
                    dateStyle: 'medium',
                    timeStyle: 'short'
                  })}
                </span>
              </div>

              {/* Customer Details */}
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 text-xs space-y-1">
                <div className="flex justify-between">
                  <span className="text-slate-500">Order Type:</span>
                  <strong className="text-jaman-navy uppercase">{selectedOrder.orderType}</strong>
                </div>
                {selectedOrder.tableNumber && (
                  <div className="flex justify-between">
                    <span className="text-slate-500">Table:</span>
                    <strong className="text-jaman-navy">Table {selectedOrder.tableNumber}</strong>
                  </div>
                )}
                {selectedOrder.customerName && (
                  <div className="flex justify-between">
                    <span className="text-slate-500">Customer:</span>
                    <strong className="text-jaman-navy">{selectedOrder.customerName}</strong>
                  </div>
                )}
                {selectedOrder.customerPhone && (
                  <div className="flex justify-between">
                    <span className="text-slate-500">Phone:</span>
                    <span className="font-mono text-slate-600">{selectedOrder.customerPhone}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-slate-500">Payment:</span>
                  <span className="font-bold text-jaman-navy">
                    {selectedOrder.paymentMethod || 'CASH'} ({selectedOrder.paymentStatus})
                  </span>
                </div>
              </div>

              {/* Delivery Dispatch — previously a DELIVERY order had an
                  orderType and nothing else: no rider, no status tracking. */}
              <OrderActivityView order={selectedOrder} loadActivity={loadOrderActivity} />
              {selectedOrder.orderType === 'DELIVERY' && (
                <div className="p-3 rounded-xl bg-blue-50 border border-blue-200 text-xs space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-black text-blue-900 uppercase tracking-wide text-[11px]">Delivery Dispatch</span>
                    <span className="font-bold text-blue-800">{selectedOrder.deliveryStatus || 'UNASSIGNED'}</span>
                  </div>
                  <select
                    value={selectedOrder.riderId || ''}
                    onChange={(e) => {
                      if (!e.target.value) return;
                      const updated = RiderRepository.assignRider(selectedOrder.id, e.target.value);
                      if (updated) setSelectedOrder(updated);
                    }}
                    className="w-full bg-white border border-blue-200 rounded-lg px-2 py-1.5 text-xs font-bold cursor-pointer"
                  >
                    <option value="">Assign a rider…</option>
                    {RiderRepository.getActiveRiders().map((r) => (
                      <option key={r.id} value={r.id}>{r.name} ({r.vehicleType})</option>
                    ))}
                  </select>
                  {selectedOrder.riderId && (
                    <div className="flex gap-1.5">
                      <button
                        onClick={() => {
                          const updated = RiderRepository.updateDeliveryStatus(selectedOrder.id, 'OUT_FOR_DELIVERY');
                          if (updated) setSelectedOrder(updated);
                        }}
                        className="flex-1 px-2 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[10px] font-bold cursor-pointer"
                      >
                        Out for Delivery
                      </button>
                      <button
                        onClick={() => {
                          const updated = RiderRepository.updateDeliveryStatus(selectedOrder.id, 'DELIVERED');
                          if (updated) setSelectedOrder(updated);
                        }}
                        className="flex-1 px-2 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-bold cursor-pointer"
                      >
                        Delivered
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Special Instructions / Notes Banner */}
              {selectedOrder.customerNotes && (
                <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 font-medium">
                  <strong>Guest Note:</strong> &ldquo;{selectedOrder.customerNotes}&rdquo;
                </div>
              )}

              {/* Kitchen Station Routing Breakdown */}
              <div className="p-2.5 rounded-xl bg-jaman-cream border border-jaman-border text-xs space-y-1">
                <div className="flex items-center justify-between font-black text-jaman-navy">
                  <span className="flex items-center gap-1.5">
                    <ChefHat className="w-3.5 h-3.5 text-jaman-saffronText" />
                    <span>Kitchen Station Dispatch</span>
                  </span>
                  <span className="text-[10px] font-bold bg-purple-100 text-purple-800 px-1.5 py-0.2 rounded">
                    DEMO SYNC
                  </span>
                </div>
                <p className="text-[11px] text-slate-600">
                  {selectedOrder.kitchenRouting?.summaryText ||
                    summarizeStations(selectedOrder.items).summaryText}
                </p>
              </div>

              {/* Items List */}
              <div className="space-y-2">
                <span className="text-xs font-black text-slate-500 uppercase tracking-wider block">
                  Ordered Items ({selectedOrder.items.length})
                </span>
                <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                  {selectedOrder.items.map((item, i) => (
                    <div
                      key={i}
                      className="p-2 rounded-lg bg-slate-50 border border-slate-100 flex items-center justify-between text-xs"
                    >
                      <div>
                        <span className="font-bold text-jaman-navy block">
                          {item.quantity}x {item.name}
                        </span>
                        {item.modifiers && item.modifiers.length > 0 && (
                          <span className="text-[10px] text-slate-500 block">
                            + {item.modifiers.map((m) => m.optionName || (m as any).name).join(', ')}
                          </span>
                        )}
                        {item.specialInstructions && (
                          <span className="text-[10px] text-amber-700 italic block">
                            &ldquo;{item.specialInstructions}&rdquo;
                          </span>
                        )}
                      </div>
                      <span className="font-mono font-bold text-jaman-navy">
                        {formatINR(item.totalPrice)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Bill Totals */}
              <div className="border-t border-slate-100 pt-3 space-y-1 text-xs">
                <div className="flex justify-between text-slate-500">
                  <span>Subtotal:</span>
                  <span className="font-mono">{formatINR(selectedOrder.subtotal)}</span>
                </div>
                {selectedOrder.discountAmount > 0 && (
                  <div className="flex justify-between text-emerald-700 font-bold">
                    <span>Discount:</span>
                    <span className="font-mono">- {formatINR(selectedOrder.discountAmount)}</span>
                  </div>
                )}
                <div className="flex justify-between text-slate-500">
                  <span>{taxLabels(restaurantGstRate(db.taxGroups)).total}:</span>
                  <span className="font-mono">{formatINR(selectedOrder.taxAmount)}</span>
                </div>
                <div className="flex justify-between text-sm font-black text-jaman-navy pt-1 border-t border-dashed border-slate-200">
                  <span>Total Payable:</span>
                  <span className="font-mono text-jaman-saffronText">{formatINR(selectedOrder.totalAmount)}</span>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="space-y-2 pt-2">
                {selectedOrder.orderStatus === 'NEW' && (
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => handleAdvanceStatus(selectedOrder.id, 'ACCEPTED')}
                      className="py-2 bg-jaman-navy hover:bg-[#123959] text-white font-bold text-xs rounded-xl shadow-xs transition-colors cursor-pointer"
                    >
                      Accept Order
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAdvanceStatus(selectedOrder.id, 'PREPARING')}
                      className="py-2 bg-jaman-saffron hover:bg-[#EA580C] text-white font-black text-xs rounded-xl shadow-xs transition-colors cursor-pointer flex items-center justify-center gap-1"
                    >
                      <Flame className="w-3.5 h-3.5" />
                      <span>Send to KOT</span>
                    </button>
                  </div>
                )}

                {selectedOrder.orderStatus === 'CONFIRMED' && (
                  <button
                    type="button"
                    onClick={() => handleAdvanceStatus(selectedOrder.id, 'PREPARING')}
                    className="w-full py-2 bg-jaman-saffron hover:bg-[#EA580C] text-white font-black text-xs rounded-xl shadow-xs transition-colors cursor-pointer flex items-center justify-center gap-1"
                  >
                    <Flame className="w-3.5 h-3.5" />
                    <span>Send to Kitchen (KOT)</span>
                  </button>
                )}

                {selectedOrder.orderStatus === 'PREPARING' && (
                  <button
                    type="button"
                    onClick={() => handleAdvanceStatus(selectedOrder.id, 'READY')}
                    className="w-full py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-xl shadow-xs transition-colors cursor-pointer"
                  >
                    Mark Order Prepared & Ready
                  </button>
                )}

                {selectedOrder.orderStatus === 'READY' && (
                  <button
                    type="button"
                    onClick={() => handleAdvanceStatus(selectedOrder.id, 'SERVED')}
                    className="w-full py-2 bg-purple-600 hover:bg-purple-700 text-white font-bold text-xs rounded-xl shadow-xs transition-colors cursor-pointer"
                  >
                    Mark Served at Table
                  </button>
                )}

                {(selectedOrder.orderStatus === 'SERVED' || selectedOrder.orderStatus === 'READY') && (
                  <button
                    type="button"
                    onClick={() => handleAdvanceStatus(selectedOrder.id, 'COMPLETED')}
                    className="w-full py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-xs transition-colors cursor-pointer"
                  >
                    Complete & Deliver Order
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setLastCompletedOrder(selectedOrder);
                    setIsReceiptOpen(true);
                  }}
                  className="w-full py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5 text-jaman-saffronText" />
                  <span>Print Thermal Receipt</span>
                </button>

                {selectedOrder.orderStatus !== 'CANCELLED' && selectedOrder.orderStatus !== 'REFUNDED' && !(selectedOrder.source_type === 'QR_TABLE' && selectedOrder.orderStatus === 'DRAFT') && (
                  <>
                    {selectedOrder.paymentStatus === 'SUCCESS' ? (
                      <button
                        type="button"
                        onClick={() => openRefundVoid('REFUND')}
                        className="w-full py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold text-xs rounded-xl flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <Undo2 className="w-3.5 h-3.5" />
                        <span>Refund Order</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => openRefundVoid('VOID')}
                        className="w-full py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold text-xs rounded-xl flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <Ban className="w-3.5 h-3.5" />
                        <span>Void Order</span>
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="h-full flex flex-col items-center justify-center text-center text-slate-500 p-6 space-y-2">
              <Eye className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-xs">Select an order from the list to view full itemized breakdown and print receipt.</p>
            </div>
          )}
        </div>
      </div>
    </div>

    {refundVoidMode && selectedOrder && (
      <ModalBackdrop className="flex items-center justify-center p-4 select-none animate-in fade-in duration-150">
        <div className="bg-white border border-jaman-border rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-4">
          <div className="flex items-center gap-2.5">
            {refundVoidMode === 'REFUND' ? (
              <Undo2 className="w-5 h-5 text-rose-600" />
            ) : (
              <Ban className="w-5 h-5 text-rose-600" />
            )}
            <h2 className="text-base font-extrabold text-jaman-navy">
              {refundVoidMode === 'REFUND' ? 'Refund Order' : 'Void Order'} #{selectedOrder.orderNumber}
            </h2>
          </div>

          {refundVoidMode === 'REFUND' && (
            <div>
              <label className="text-xs font-bold text-slate-700 block mb-1.5">Refund Amount (₹)</label>
              <input
                type="number"
                min={1}
                max={selectedOrder.totalAmount}
                value={refundAmountInput}
                onChange={(e) => setRefundAmountInput(e.target.value)}
                className="w-full bg-jaman-cream border border-jaman-border focus:border-rose-400 rounded-2xl px-4 py-2.5 text-sm font-mono font-bold text-jaman-navy focus:outline-hidden"
              />
              <span className="text-[11px] text-slate-500">Order total: {formatINR(selectedOrder.totalAmount)}</span>
            </div>
          )}

          <div>
            <label className="text-xs font-bold text-slate-700 block mb-1.5">Reason *</label>
            <textarea
              value={refundVoidReason}
              onChange={(e) => setRefundVoidReason(e.target.value)}
              placeholder={refundVoidMode === 'REFUND' ? 'e.g. Wrong item billed, customer complaint' : 'e.g. Kitchen error, customer left'}
              rows={3}
              className="w-full bg-jaman-cream border border-jaman-border focus:border-rose-400 rounded-2xl px-4 py-2.5 text-sm text-jaman-navy focus:outline-hidden resize-none"
            />
          </div>

          {refundVoidError && (
            <div className="text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 px-3.5 py-2 rounded-xl text-center">
              {refundVoidError}
            </div>
          )}

          <div className="flex gap-2 pt-1">
            <button
              type="button"
              onClick={submitRefundVoid}
              className="flex-1 py-3 rounded-2xl bg-rose-600 hover:bg-rose-700 text-white font-black text-xs uppercase tracking-wider transition-all cursor-pointer"
            >
              {refundVoidMode === 'REFUND' ? 'Continue to Manager Approval' : 'Continue to Manager Approval'}
            </button>
            <button
              type="button"
              onClick={() => setRefundVoidMode(null)}
              className="px-5 py-3 rounded-2xl bg-slate-100 text-slate-600 font-bold text-xs hover:bg-slate-200 cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      </ModalBackdrop>
    )}
    {confirmDialog}
    </>
  );
};
