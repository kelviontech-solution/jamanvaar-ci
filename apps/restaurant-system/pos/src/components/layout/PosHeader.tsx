import { useSeesMoney } from '../common/useSeesMoney';
import { BackupProtection, useStaffLanguage } from '@jamanvaar/ui';
import React, { useState, useEffect, useRef } from 'react';
import { usePosStore } from '../../store/posStore';
import { JAMANVAAR_LOGOS, NotificationDrawerModal, sound, useAiAccess, ConnectionBadge } from '@jamanvaar/ui';
import {
  db,
  ShiftRepository,
  NotificationRepository,
  BusinessDayRepository,
  BusinessDayAccountingService,
  BusinessDaySummary
} from '@jamanvaar/database';
import { PosCloseDayModal } from '../days/PosCloseDayModal';
import { BusinessDayService } from '@jamanvaar/business';
import { formatINR } from '@jamanvaar/utils';
import { lanMeshSync } from '@jamanvaar/sync';
import { getTerminalLabel } from '@jamanvaar/database';
import { Search, Wifi, WifiOff, Server, Printer, ChefHat, Lock, LogOut, HelpCircle, Clock, CircleDollarSign, PlusCircle, UtensilsCrossed, ShoppingBag, Bike, Activity, Bell, Calendar, Sparkles } from 'lucide-react';
import { useConfirm } from '@jamanvaar/ui';

export const PosHeader: React.FC = () => {
  const { t: tr } = useStaffLanguage();
  const { confirm, notify, confirmDialog } = useConfirm();
  const ai = useAiAccess();
  const seesMoney = useSeesMoney();
  const {
    currentUser,
    isOnline,
    hardwareStatus,
    toggleNetworkStatus,
    lockTerminal,
    logout,
    setActiveTab,
    startNewBill,
    cart,
    clearCart,
    setIsGlobalSearchOpen,
    setIsShortcutsOpen,
    setIsShiftModalOpen,
    setIsCashDrawerModalOpen,
    setIsPrintQueueOpen,
    setIsChatbotOpen,
    isChatbotOpen
  } = usePosStore();

  const [profileDropdownOpen, setProfileDropdownOpen] = useState(false);
  const [newOrderDropdownOpen, setNewOrderDropdownOpen] = useState(false);
  const [isNotifDrawerOpen, setIsNotifDrawerOpen] = useState(false);
  const [isBusinessDayPanelOpen, setIsBusinessDayPanelOpen] = useState(false);
  const [isCloseDayModalOpen, setIsCloseDayModalOpen] = useState(false);
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const [isBillRequestsOpen, setIsBillRequestsOpen] = useState(false);

  // Refs for click outside handling
  const profileRef = useRef<HTMLDivElement>(null);
  const businessDayRef = useRef<HTMLDivElement>(null);
  const newOrderRef = useRef<HTMLDivElement>(null);
  const billRequestsRef = useRef<HTMLDivElement>(null);

  // Subscribe to db mutations
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const unsub = db.subscribe(() => setTick((n) => n + 1));
    return unsub;
  }, []);

  // Click Outside & Escape Key Listeners
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (profileRef.current && !profileRef.current.contains(target)) {
        setProfileDropdownOpen(false);
      }
      if (businessDayRef.current && !businessDayRef.current.contains(target)) {
        setIsBusinessDayPanelOpen(false);
      }
      if (newOrderRef.current && !newOrderRef.current.contains(target)) {
        setNewOrderDropdownOpen(false);
      }
      if (billRequestsRef.current && !billRequestsRef.current.contains(target)) {
        setIsBillRequestsOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setProfileDropdownOpen(false);
        setIsBusinessDayPanelOpen(false);
        setNewOrderDropdownOpen(false);
        setIsBillRequestsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  // Real KDS mesh connectivity — getConnectedPeers() drops a peer after a
  // missed heartbeat, so this genuinely reflects whether the kitchen
  // display is actually reachable, instead of a permanently-green badge.
  const [kdsConnected, setKdsConnected] = useState(
    lanMeshSync.getConnectedPeers().some((p) => p.role === 'KDS')
  );
  useEffect(() => {
    const interval = setInterval(() => {
      setKdsConnected(lanMeshSync.getConnectedPeers().some((p) => p.role === 'KDS'));
    }, 3000);
    return () => clearInterval(interval);
  }, []);

  // Single authoritative business day summary
  const [dayState, setDayState] = useState<{ day: ReturnType<typeof BusinessDayAccountingService.getActiveBusinessDay>; summary: BusinessDaySummary } | null>(null);
  useEffect(() => {
    // Opening/rolling a business day can write to the database; do it after render, never while another component renders.
    const day = BusinessDayAccountingService.getActiveBusinessDay();
    setDayState({ day, summary: BusinessDayAccountingService.getBusinessDaySummary(day.id) });
  }, [tick]);
  if (!dayState) return null;
  const activeDay = dayState.day;
  const daySummary = dayState.summary;
  const activeShift = ShiftRepository.getActiveShift();
  const unreadNotifsCount = NotificationRepository.getUnreadCount('POS');
  // BUG: a Captain's bill request only ever reached the cashier as a transient toast/notification —
  // missing it meant leaving Billing/Menu entirely, going to Live Orders, and hunting for it there,
  // with no persistent on-screen trace in the meantime. This surfaces every still-unsettled request
  // as a standing pill, visible from any tab (the header is shared across all of them), until it's
  // actually settled.
  const billRequestedOrders = db.orders
    .filter((o) => o.billRequestedAt && o.paymentStatus === 'PENDING' && o.orderStatus !== 'CANCELLED' && o.orderStatus !== 'REFUNDED')
    .sort((a, b) => new Date(a.billRequestedAt!).getTime() - new Date(b.billRequestedAt!).getTime());
  const failedJobsCount = db.printJobs.filter((j) => j.status === 'FAILED').length;
  const isPrinterOffline = !hardwareStatus.printer || failedJobsCount > 0;
  const allSystemsOk = hardwareStatus.localDb && !isPrinterOffline && isOnline;

  // AI badge alerts
  const delayedKotCount = (db.kots || []).filter((k) => {
    if (k.status !== 'PENDING' && k.status !== 'PREPARING') return false;
    const elapsed = (Date.now() - new Date(k.createdAt).getTime()) / 60000;
    return elapsed > 15;
  }).length;
  const lowStockCount = (db.inventoryItems || []).filter(
    (i) => i.currentStock <= i.reorderLevel
  ).length;
  const aiAlertCount = delayedKotCount + lowStockCount;

  const handleStartNewOrder = async (type: 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY') => {
    setNewOrderDropdownOpen(false);
    // An in-progress cart used to be discarded with zero confirmation here,
    // in direct contrast to the cart's own "Clear Cart" button, which
    // correctly asks first.
    if (cart.items.length > 0 && !(await confirm({
      title: tr('Start a new order?'),
      message: `The ${cart.items.length} item(s) in the current cart will be discarded.`,
      confirmLabel: tr('Discard & start new'),
      cancelLabel: tr('Keep cart'),
      tone: 'danger'
    }))) {
      return;
    }
    startNewBill(type);
    if (type === 'DINE_IN') {
      setActiveTab('TABLES');
    } else {
      setActiveTab('MENU');
    }
  };

  const handleStartNewBusinessDay = async () => {
    if (cart.items.length > 0 && !(await confirm({
      title: tr('Start a new business day?'),
      message: `The ${cart.items.length} item(s) in the current cart will be discarded.`,
      confirmLabel: tr('Discard & start day'),
      cancelLabel: tr('Keep cart'),
      tone: 'danger'
    }))) {
      return;
    }
    BusinessDayRepository.openNewBusinessDay(currentUser?.fullName || 'Cashier', 2000);
    setIsBusinessDayPanelOpen(false);
    startNewBill();
    setActiveTab('MENU');
  };

  return (
    <>
    <header className="pos-header w-full min-h-14 bg-white border border-jaman-border rounded-2xl px-3 sm:px-4 py-2 flex flex-wrap gap-2 items-center justify-between text-jaman-navy select-none shrink-0 z-30 shadow-2xs max-w-full overflow-visible">
      {/* Left: Brand Header & New Order */}
      <div className="pos-header-brand flex items-center gap-2 sm:gap-3 min-w-0 max-w-full shrink-0">
        <img src={JAMANVAAR_LOGOS.horizontal} alt="JAMANVAAR by KELVIONTECH" title={db.restaurant.name} className="h-12 w-auto shrink-0 select-none" draggable={false} />

        {/* Quick Action: + NEW ORDER Dropdown */}
        <div ref={newOrderRef} className="relative">
          <button
            type="button"
            onClick={() => setNewOrderDropdownOpen((prev) => !prev)}
            className="h-11 pl-3.5 pr-4 rounded-full bg-jaman-saffron hover:bg-[#C95A12] text-white flex items-center justify-center gap-2 text-sm font-bold whitespace-nowrap shadow-sm transition-colors cursor-pointer shrink-0"
            title={tr('New order')} aria-label={tr('New order')}
          >
            <PlusCircle className="w-5 h-5" aria-hidden="true" />
            <span>{tr('New order')}</span>
          </button>

          {newOrderDropdownOpen && (
            <div className="absolute left-0 mt-2 w-52 bg-white border border-jaman-border rounded-2xl shadow-xl p-1.5 text-xs text-jaman-navy z-50 animate-in fade-in zoom-in-95 duration-100">
              <button
                type="button"
                onClick={() => handleStartNewOrder('DINE_IN')}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-jaman-cream text-left transition-colors font-bold text-jaman-navy cursor-pointer"
              >
                <UtensilsCrossed className="w-4 h-4 text-jaman-saffronText" />
                <span>{tr('Dine-In (Floor Table)')}</span>
              </button>
              <button
                type="button"
                onClick={() => handleStartNewOrder('TAKEAWAY')}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-jaman-cream text-left transition-colors font-bold text-jaman-navy cursor-pointer"
              >
                <ShoppingBag className="w-4 h-4 text-emerald-700" />
                <span>{tr('Quick Takeaway')}</span>
              </button>
              <button
                type="button"
                onClick={() => handleStartNewOrder('DELIVERY')}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-jaman-cream text-left transition-colors font-bold text-jaman-navy cursor-pointer"
              >
                <Bike className="w-4 h-4 text-blue-600" />
                <span>{tr('Delivery Order')}</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Right: Interactive Controls */}
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 ml-auto">
        <button
          type="button"
          onClick={() => setIsGlobalSearchOpen(true)}
          className="w-11 h-11 rounded-full bg-jaman-cream hover:bg-[#F5F0E8] border border-jaman-border text-slate-700 flex items-center justify-center cursor-pointer shrink-0"
          title={tr('Search dishes, SKU, tables, bills, customers')} aria-label={tr('Search dishes, tables, bills and customers')}
        >
          <Search className="w-4 h-4" />
        </button>
        {/* Printer alert — only rendered when something needs attention.
            Healthy printer status now lives inside the profile menu's
            System Health section instead of taking permanent header space. */}
        <ConnectionBadge iconOnly className="hidden lg:inline-flex" />
        {billRequestedOrders.length > 0 && (
          <div ref={billRequestsRef} className="relative">
            <button
              type="button"
              onClick={() => setIsBillRequestsOpen((v) => !v)}
              className="relative w-11 h-11 flex items-center justify-center rounded-full border transition-all shadow-2xs cursor-pointer shrink-0 bg-amber-50 border-amber-200 text-amber-800 hover:bg-amber-100 animate-pulse"
              title={tr('Bills requested by Captain / QR tables, waiting to be settled')} aria-label={tr('Bills requested')}
            >
              <CircleDollarSign className="w-4 h-4 text-amber-700" />
              <span className="absolute -top-1 -right-1 min-w-4 h-4 px-1 bg-amber-600 text-white font-bold text-[10px] rounded-full flex items-center justify-center">
                {billRequestedOrders.length}
              </span>
            </button>
            {isBillRequestsOpen && (
              <div className="absolute right-0 top-[calc(100%+6px)] w-72 bg-white border border-jaman-border rounded-2xl shadow-xl z-50 overflow-hidden">
                <div className="px-3 py-2 border-b border-jaman-border bg-amber-50 text-[11px] font-bold text-amber-800 uppercase tracking-wide">
                  {billRequestedOrders.length} {tr('bill')}{billRequestedOrders.length === 1 ? '' : 's'} {tr('requested')}
                </div>
                <div className="max-h-72 overflow-y-auto">
                  {billRequestedOrders.map((order) => (
                    <button
                      key={order.id}
                      type="button"
                      onClick={async () => {
                        setIsBillRequestsOpen(false);
                        const result = usePosStore.getState().loadOrderForSettlement(order.id);
                        if (result.ok) {
                          usePosStore.getState().setIsPaymentOpen(true);
                        } else {
                          await notify({ title: tr('Cannot settle this order yet'), message: result.reason });
                        }
                      }}
                      className="w-full flex items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-jaman-cream transition-colors border-b border-jaman-border last:border-b-0 cursor-pointer"
                    >
                      <span>
                        <span className="block text-xs font-bold text-jaman-navy">
                          {order.tableNumber ? `Table ${order.tableNumber}` : `Token #${order.tokenNumber}`}
                        </span>
                        <span className="block text-[10px] text-slate-500">#{order.orderNumber} · requested {Math.max(0, Math.round((Date.now() - new Date(order.billRequestedAt!).getTime()) / 60000))} {tr('min ago')}</span>
                      </span>
                      <span className="text-xs font-extrabold text-jaman-saffronText shrink-0">{formatINR(order.totalAmount)}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
        {isPrinterOffline && (
          <button
            type="button"
            onClick={() => setIsPrintQueueOpen(true)}
            className="relative w-11 h-11 flex items-center justify-center rounded-full border transition-all shadow-2xs cursor-pointer shrink-0 bg-rose-50 border-rose-200 text-rose-700 hover:bg-rose-100"
            title={tr('Thermal Print Queue & Spooler — printer needs attention')} aria-label={tr('Printer offline: open print queue')}
          >
            <Printer className="w-4 h-4 text-rose-600" />
            {failedJobsCount > 0 && (
              <span className="absolute -top-1 -right-1 min-w-4 h-4 px-1 bg-rose-500 text-white font-bold text-[10px] rounded-full flex items-center justify-center">
                {failedJobsCount}
              </span>
            )}
          </button>
        )}

        {/* ── AUTHORITATIVE BUSINESS DAY + SHIFT CONTROL (merged) ── */}
        <div ref={businessDayRef} className="relative hidden lg:block">
          <button
            type="button"
            onClick={() => setIsBusinessDayPanelOpen((prev) => !prev)}
            className={`relative w-11 h-11 flex items-center justify-center rounded-full border transition-colors cursor-pointer shadow-2xs ${
              daySummary.status === 'OPEN'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                : 'bg-rose-50 border-rose-300 text-rose-800 hover:bg-rose-100'
            }`}
            title={`${daySummary.status === 'OPEN' ? 'Day open' : 'Day closed'}${seesMoney ? ` · ${activeShift ? formatINR(activeShift.totalSales ?? 0) : 'No shift'}` : ''}`}
            aria-label={`Business day and shift: ${daySummary.status === 'OPEN' ? 'day open' : 'day closed'}`}
          >
            <Calendar className="w-4 h-4" />
            <span className={`absolute top-1 right-1 w-2.5 h-2.5 rounded-full border border-white ${daySummary.status === 'OPEN' ? 'bg-emerald-500' : 'bg-rose-500'}`} />
          </button>

          {/* Business Day + Shift Popover */}
          {isBusinessDayPanelOpen && (
            <div className="absolute right-0 mt-2 w-80 bg-white border border-jaman-border rounded-2xl shadow-2xl p-4 text-xs text-jaman-navy z-50 animate-in fade-in zoom-in-95 duration-100 space-y-3">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                <div>
                  <p className="text-[11px] font-bold uppercase text-slate-500 tracking-wider">{tr('Accounting Business Day')}</p>
                  <p className="font-bold text-sm text-jaman-navy">{daySummary.display_date}</p>
                  <span className="text-[11px] font-mono text-slate-500">{daySummary.business_day_id}</span>
                </div>
                <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${
                  daySummary.status === 'OPEN'
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-rose-100 text-rose-800'
                }`}>
                  {daySummary.status === 'OPEN' ? tr('OPEN') : tr('CLOSED')}
                </span>
              </div>

              {/* Day Metrics */}
              <div className="space-y-1.5 text-xs">
                <div className="flex justify-between p-2 bg-slate-50 rounded-xl">
                  <span className="text-slate-500">{tr('Opened At:')}</span>
                  <span className="font-bold">{daySummary.opened_at ? new Date(daySummary.opened_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '–'}</span>
                </div>
{seesMoney && (
                <div className="flex justify-between p-2 bg-slate-50 rounded-xl">
                  <span className="text-slate-500">{tr('Billed (incl. GST):')}</span>
                  <span className="font-bold text-emerald-700 font-mono">{formatINR(daySummary.net_sales)}</span>
                </div>
)}
                <div className="flex justify-between p-2 bg-slate-50 rounded-xl">
                  <span className="text-slate-500">{tr('Orders:')}</span>
                  <span className="font-bold font-mono">{daySummary.completed_orders} {tr('completed /')} {daySummary.total_orders} {tr('total')}</span>
                </div>
                <div className="flex justify-between p-2 bg-slate-50 rounded-xl">
                  <span className="text-slate-500">{tr('Active Tables:')}</span>
                  <span className={`font-bold ${
                    db.tables.filter((t) => t.status !== 'AVAILABLE').length > 0 ? 'text-amber-600' : 'text-emerald-700'
                  }`}>
                    {db.tables.filter((t) => t.status !== 'AVAILABLE').length} {tr('occupied')}
                  </span>
                </div>
              </div>

              {/* Actions */}
              <div className="border-t border-jaman-border pt-2.5 space-y-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsBusinessDayPanelOpen(false);
                    setActiveTab('DAYS');
                  }}
                  className="w-full py-2 rounded-xl bg-jaman-cream hover:bg-[#F5F0E8] border border-jaman-border text-xs font-bold text-jaman-navy transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Calendar className="w-3.5 h-3.5 text-jaman-saffronText" />
                  <span>{tr('View Day History & Reports')}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setIsBusinessDayPanelOpen(false);
                    setActiveTab('SHIFTS');
                  }}
                  className={`w-full py-2 rounded-xl border text-xs font-bold transition-colors flex items-center justify-center gap-1.5 cursor-pointer ${
                    activeShift
                      ? 'bg-jaman-cream hover:bg-[#F5F0E8] border-jaman-border text-jaman-navy'
                      : 'bg-amber-50 hover:bg-amber-100 border-amber-300 text-amber-900'
                  }`}
                >
                  <Clock className={`w-3.5 h-3.5 ${activeShift ? 'text-jaman-saffronText' : 'text-amber-700'}`} />
                  <span>{activeShift ? `Shift #${activeShift.shiftNumber ?? activeShift.id.slice(-2) ?? '01'} — Open Drawer` : tr('Shift Closed — Open New Shift')}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setIsBusinessDayPanelOpen(false);
                    setIsCashDrawerModalOpen(true);
                  }}
                  className="w-full py-2 rounded-xl bg-jaman-cream hover:bg-[#F5F0E8] border border-jaman-border text-xs font-bold text-amber-700 transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <CircleDollarSign className="w-3.5 h-3.5 text-amber-600" />
                  <span>{tr('Cash In / Out (Float Adjustment)')}</span>
                </button>

                {daySummary.status === 'OPEN' ? (
                  <button
                    type="button"
                    onClick={() => {
                      setIsBusinessDayPanelOpen(false);
                      setIsCloseDayModalOpen(true);
                    }}
                    className="w-full py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition-colors flex items-center justify-center gap-1.5 shadow-sm cursor-pointer"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>{tr('Close Business Day (EOD)')}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleStartNewBusinessDay}
                    className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors flex items-center justify-center gap-1.5 shadow-sm cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>{tr('Start New Business Day')}</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Notification Bell */}
        <button
          type="button"
          onClick={() => { sound.play('notification'); setIsNotifDrawerOpen(true); }}
          className="relative w-11 h-11 rounded-full bg-jaman-cream hover:bg-[#F5F0E8] border border-jaman-border text-slate-700 flex items-center justify-center transition-colors shadow-2xs cursor-pointer shrink-0"
          title={tr('Notifications & System Events')}
        >
          <Bell className="w-4 h-4" />
          {unreadNotifsCount > 0 && (
            <span className="absolute -top-1 -right-1 w-4 h-4 bg-rose-500 text-white rounded-full text-[10px] font-bold flex items-center justify-center shadow-xs">
              {unreadNotifsCount}
            </span>
          )}
        </button>

        {/* Quick Help — the icon this button uses sat imported but unused
            for a while; this is a real touch-only orientation popover for a
            new cashier, not keyboard shortcuts (POS is touch-first and
            tests/pos_touch_first_no_shortcuts_ui.test.ts enforces that no
            shortcut hints appear anywhere in this file). */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setIsHelpOpen((v) => !v)}
            className="w-11 h-11 rounded-full bg-jaman-cream hover:bg-[#F5F0E8] border border-jaman-border text-slate-700 flex items-center justify-center transition-colors shadow-2xs cursor-pointer shrink-0"
            title={tr('Quick Help')} aria-label={tr('Quick Help')}
          >
            <HelpCircle className="w-4 h-4" />
          </button>
          {isHelpOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setIsHelpOpen(false)} />
              <div className="absolute right-0 mt-2 w-72 bg-white border border-jaman-border rounded-2xl shadow-xl p-4 z-50 text-xs text-jaman-navy space-y-2.5">
                <h3 className="font-bold text-sm text-jaman-navy">{tr('Quick Help')}</h3>
                <ul className="space-y-2 text-[#4A5568]">
                  <li>{tr('• Tap a dish to add it. Dishes with options show a')} <strong>{tr('Customize')}</strong> {tr('button first.')}</li>
                  <li>• <strong>{tr('Hold Order')}</strong> {tr('parks a bill — find it again from the')} <strong>Held Carts</strong> {tr('indicator in the sidebar.')}</li>
                  <li>• <strong>Send KOT</strong> {tr('fires the ticket to the kitchen.')} <strong>{tr('Instant Bill')}</strong> {tr('skips that for quick takeaway sales.')}</li>
                  <li>{tr('• Use the search button above to jump straight to a table, bill, or customer.')}</li>
                </ul>
              </div>
            </>
          )}
        </div>

        {/* JAMAN AI Button — hidden when this restaurant has opted out via
            Restaurant Admin's "Show JAMAN AI Assistant" setting. Previously
            unconditional: the only real on/off control was a platform-wide
            entitlement, with no per-restaurant preference at all. */}
        {ai.showButton(db.restaurant?.showJamanAI !== false) && (
        <button
          type="button"
          onClick={() => setIsChatbotOpen(true)}
          className={`w-11 h-11 relative items-center justify-center rounded-full border transition-all shadow-2xs cursor-pointer shrink-0 ${seesMoney ? 'flex' : 'hidden'} ${
            isChatbotOpen
              ? 'bg-jaman-navy text-white border-jaman-navy'
              : aiAlertCount > 0
              ? 'bg-[#FFF4ED] hover:bg-[#FFE8D6] border-[#FDBA74] text-jaman-saffronText'
              : 'bg-white hover:bg-[#FFF4ED] border-jaman-border hover:border-[#FDBA74] text-jaman-navy hover:text-jaman-saffronText'
          }`}
          title={tr('JAMAN AI — Offline Restaurant Intelligence (Ctrl+J)')}
          aria-label={tr('Open JAMAN AI Assistant')}
          hidden={!seesMoney}
        >
          <Sparkles className="w-4 h-4 text-jaman-saffronText" />
          {ai.locked && <Lock className="absolute bottom-1 right-1 w-3 h-3 text-slate-500" aria-label={tr('Locked')}><title>{tr('Not enabled for your restaurant')}</title></Lock>}
          {aiAlertCount > 0 && !isChatbotOpen && (
            <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] bg-rose-600 text-white text-[10px] font-bold px-1 rounded-full border-2 border-white flex items-center justify-center shadow-sm">
              {aiAlertCount}
            </span>
          )}
        </button>
        )}

        {/* ── CASHIER PROFILE MENU (AMIT DAVE ▼) ── */}
        <div ref={profileRef} className="relative shrink-0">
          <button
            type="button"
            onClick={() => setProfileDropdownOpen((prev) => !prev)}
            className="w-11 h-11 flex items-center justify-center bg-jaman-cream hover:bg-[#F5F0E8] border border-jaman-border rounded-full transition-colors shadow-2xs cursor-pointer"
            aria-label={`Profile: ${currentUser?.fullName || 'Staff'}`}
            title={allSystemsOk ? tr('User Profile & Session Options — All Systems OK') : tr('User Profile & Session Options — Hardware needs attention')}
          >
            <div className="relative w-8 h-8 rounded-full bg-jaman-saffron text-white flex items-center justify-center font-bold text-xs">
              {currentUser?.fullName?.charAt(0) || '?'}
              <span
                className={`absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full border border-white ${
                  allSystemsOk ? 'bg-emerald-500' : 'bg-amber-500 animate-pulse'
                }`}
              />
            </div>
          </button>

          {/* Profile Dropdown Popover */}
          {profileDropdownOpen && (
            <div className="absolute right-0 mt-2 w-64 bg-white border border-jaman-border rounded-2xl shadow-2xl p-2 text-xs text-jaman-navy z-50 animate-in fade-in zoom-in-95 duration-100 space-y-1">
              <div className="p-2.5 border-b border-jaman-border bg-jaman-cream rounded-xl space-y-1">
                <div className="flex items-center justify-between">
                  <p className="font-bold text-sm text-jaman-navy">{currentUser?.fullName || tr('Staff')}</p>
                  <span className="text-[11px] font-bold bg-jaman-saffron/10 text-jaman-saffron px-1.5 py-0.5 rounded">
                    {getTerminalLabel('POS')}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500">{currentUser?.email || tr('No email on file')}</p>
                <div className={`flex items-center gap-1.5 text-[11px] font-bold pt-0.5 ${isOnline ? 'text-emerald-700' : 'text-amber-700'}`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${isOnline ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                  <span>{isOnline ? tr('Online') : tr('Offline')} {tr('• Local Database Active')}</span>
                </div>
                <BackupProtection compact/>
              </div>

              {/* Current Shift Snapshot */}
              <div className="px-3 py-2 border-b border-jaman-border space-y-1 text-xs">
                <div className="flex justify-between font-bold">
                  <span className="text-slate-500">{tr('Current Shift:')}</span>
                  <span className="text-jaman-navy">{activeShift ? `Shift #${activeShift.shiftNumber ?? activeShift.id.slice(-2) ?? '01'} (Active)` : tr('No Active Shift')}</span>
                </div>
                {seesMoney && (<div className="flex justify-between font-bold">
                  <span className="text-slate-500">{tr('Opening Float:')}</span>
                  <span className="font-mono text-jaman-navy">{formatINR(activeShift?.openingCash ?? 0)}</span>
                </div>)}
              </div>

              {/* System Health — moved here from the standalone header
                  dropdown to cut a permanently-visible button that was
                  almost always showing "System Ready" with nothing to act on. */}
              <div className="px-3 py-2 border-b border-jaman-border space-y-2 text-xs">
                <div className="flex items-center gap-1.5 font-bold text-slate-500 pb-0.5">
                  <Activity className="w-3 h-3" />
                  <span>{tr('System Health')}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-slate-600">
                    <Server className={`w-3 h-3 ${hardwareStatus.localDb ? 'text-emerald-700' : 'text-rose-600'}`} />
                    {tr('Local Database')}
                  </span>
                  <span className={`font-bold ${hardwareStatus.localDb ? 'text-emerald-700' : 'text-rose-700'}`}>
                    {hardwareStatus.localDb ? tr('ACTIVE') : tr('UNAVAILABLE')}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setProfileDropdownOpen(false);
                    setIsPrintQueueOpen(true);
                  }}
                  className="w-full flex items-center justify-between cursor-pointer rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-jaman-saffron/60"
                >
                  <span className="flex items-center gap-1.5 text-slate-600">
                    <Printer className={`w-3 h-3 ${isPrinterOffline ? 'text-rose-600' : 'text-emerald-700'}`} />
                    {tr('Thermal Printer')}
                  </span>
                  <span className={`font-bold ${isPrinterOffline ? 'text-rose-700' : 'text-emerald-700'}`}>
                    {isPrinterOffline ? tr('OFFLINE') : tr('READY')}
                  </span>
                </button>
                {/* POS audit "what can be better" #4: a bare "NOT CONNECTED" chip told staff
                    something was wrong but never what to do about it. Clickable only when it
                    actually needs attention, like Thermal Printer and LAN/Cloud Sync beside it. */}
                {kdsConnected ? (
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-slate-600">
                      <ChefHat className="w-3 h-3 text-emerald-700" />
                      {tr('KDS Kitchen Sync')}
                    </span>
                    <span className="font-bold text-emerald-700">{tr('SYNCED')}</span>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setProfileDropdownOpen(false);
                      void notify({
                        title: tr('No Kitchen Display connected'),
                        message: tr('No KDS terminal is reporting in for this restaurant right now. Make sure a Kitchen Display device is activated and powered on, then check Settings → Local DB & Sync for connection diagnostics.'),
                        confirmLabel: tr('Open Settings')
                      }).then(() => setActiveTab('SETTINGS'));
                    }}
                    className="w-full flex items-center justify-between cursor-pointer rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-jaman-saffron/60"
                  >
                    <span className="flex items-center gap-1.5 text-slate-600">
                      <ChefHat className="w-3 h-3 text-amber-600" />
                      {tr('KDS Kitchen Sync')}
                    </span>
                    <span className="font-bold text-amber-700">{tr('NOT CONNECTED')}</span>
                  </button>
                )}
                <button type="button" onClick={toggleNetworkStatus} className="w-full flex items-center justify-between cursor-pointer rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-jaman-saffron/60">
                  <span className="flex items-center gap-1.5 text-slate-600">
                    {isOnline ? <Wifi className="w-3 h-3 text-emerald-700" /> : <WifiOff className="w-3 h-3 text-amber-600" />}
                    {tr('LAN / Cloud Sync')}
                  </span>
                  <span className={`font-bold ${isOnline ? 'text-emerald-700' : 'text-amber-700'}`}>
                    {isOnline ? 'ONLINE' : tr('OFFLINE')}
                  </span>
                </button>
              </div>

              <div className="space-y-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setProfileDropdownOpen(false);
                    setActiveTab('SHIFTS');
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-jaman-cream text-left font-semibold text-jaman-navy cursor-pointer"
                >
                  <Clock className="w-3.5 h-3.5 text-slate-500" />
                  <span>{tr('Current Shift & Drawer')}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setProfileDropdownOpen(false);
                    setIsNotifDrawerOpen(true);
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-jaman-cream text-left font-semibold text-jaman-navy cursor-pointer"
                >
                  <Bell className="w-3.5 h-3.5 text-slate-500" />
                  <span>{tr('System Notifications')}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setProfileDropdownOpen(false);
                    setIsPrintQueueOpen(true);
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-jaman-cream text-left font-semibold text-jaman-navy cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5 text-slate-500" />
                  <span>{tr('Thermal Printer & Queue')}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setProfileDropdownOpen(false);
                    lockTerminal();
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-jaman-cream text-left font-semibold text-jaman-navy cursor-pointer"
                >
                  <Lock className="w-3.5 h-3.5 text-slate-500" />
                  <span>{tr('Lock Screen (PIN)')}</span>
                </button>
              </div>

              <div className="border-t border-jaman-border" />

              <button
                type="button"
                onClick={() => {
                  setProfileDropdownOpen(false);
                  logout();
                }}
                className="w-full flex items-center gap-2 px-3 py-2 rounded-xl hover:bg-rose-50 text-rose-600 text-left transition-colors font-bold cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5 text-rose-500" />
                <span>{tr('Logout Cashier Session')}</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Global Notification Drawer Modal */}
      <NotificationDrawerModal
        isOpen={isNotifDrawerOpen}
        onClose={() => setIsNotifDrawerOpen(false)}
        role="POS"
        onSelectNotification={async (notif) => {
          // A bill notification opens that table's bill: the items and the amount to collect are in the cart, ready for payment.
          const orderId = notif.meta?.orderId as string | undefined;
          const table = orderId ? db.tables.find((t) => t.currentOrderId === orderId) : undefined;
          if (table) {
            const result = usePosStore.getState().loadOrderFromTable(table);
            if (!result.ok) await notify({ title: tr('Cannot open this table yet'), message: result.reason });
          }
          setIsNotifDrawerOpen(false);
        }}
      />

      {/* Close Business Day Modal */}
      {isCloseDayModalOpen && (
        <PosCloseDayModal
          businessDay={activeDay}
          isOpen={isCloseDayModalOpen}
          onClose={() => setIsCloseDayModalOpen(false)}
          onClosedSuccess={() => {
            setIsCloseDayModalOpen(false);
            setActiveTab('DAYS');
          }}
          onStartNewOrder={() => {
            setIsCloseDayModalOpen(false);
            clearCart();
            setActiveTab('MENU');
          }}
          onViewEodReport={() => {
            setIsCloseDayModalOpen(false);
            setActiveTab('DAYS');
          }}
        />
      )}
    </header>
    {confirmDialog}
    </>
  );
};
